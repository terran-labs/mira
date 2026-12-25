import { afterEach, describe, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import type { Game } from '../../src/core/Game'
import { applyPlanet } from '../../src/world/planets'
import { seaLevel, snapSeaLevel } from '../../src/world/seaLevel'
import { seaFrozen } from '../../src/world/terrain/seaIce'
import { currentTerrainSettings, worldSeaKind } from '../../src/world/terrain/settings'
import { setDayClock } from '../../src/world/sky/dayCycle'
import { forEachWildlife, wildlifeSourceCount } from '../../src/world/wildlifeRegistry'
import { dwellerPose, newSwimPose } from '../../src/world/creatures/swim/pose'
import { colonyEels, eelExposure, poseOctopus } from '../../src/world/creatures/seaFauna/dwellers'
import { OCTOPUS_ARM, octopusJoints } from '../../src/world/creatures/seaFauna/models/octopus'
import { createTropicSea } from '../../src/world/creatures/seaFauna'
import { reef } from '../../src/world/creatures/seaFauna/reef'
import { planTropicSea, type TropicSeaPlan } from '../../src/world/creatures/seaFauna/world'
import { sharedTerrain } from './sharedTerrain'

const SEEDS = [373048, 4242]

function worldFor(planet: string, seed: number) {
  applyPlanet(planet, seed)
  snapSeaLevel()
  const data = sharedTerrain(seed, currentTerrainSettings())
  return { data, sea: { sea: seaLevel(), seaKind: worldSeaKind.value, frozen: seaFrozen() } }
}

const plans = new Map<number, TropicSeaPlan>()
function lagoon(seed: number): TropicSeaPlan {
  let plan = plans.get(seed)
  if (!plan) {
    const { data, sea } = worldFor('archipelago', seed)
    plans.set(seed, (plan = planTropicSea(data, sea)))
  }
  return plan
}

afterEach(() => {
  applyPlanet('volcanic', 1)
  snapSeaLevel()
  setDayClock(() => Date.now() / 1000)
})

describe('the reef animals', () => {
  it('an octopus keeps every arm out of the sand, at home, walking and in between, on a slope', () => {
    const root = new THREE.Group(), joints = octopusJoints(root), pose = newSwimPose(), at = new THREE.Vector3()
    const d = { x: 0, z: 0, y: -4, scale: 0.9, seed: 3.1 } as Parameters<typeof poseOctopus>[3]
    let deepest = Infinity, highestFoot = -Infinity
    for (const [sx, sz] of [[0, 0], [0.35, 0], [-0.2, 0.3], [0.5, 0.5]]) for (const tuck of [0, 0.4, 0.9, 1]) for (let t = 0; t < 26; t += 0.37) {
      const bed = { y: -4, sx, sz }
      pose.y = bed.y + 0.085 + 0.06 * (1 - tuck); pose.yaw = t; pose.speed = 0.3 * (1 - tuck)
      poseOctopus(root, joints, pose, d, t, 10, 20, tuck, bed)
      root.updateMatrixWorld(true)
      let lowestFoot = Infinity
      for (let k = 0; k < 8; k++) for (const [i, part] of ['a', 'b', 'c', 'd', 'e'].entries()) {
        at.set(OCTOPUS_ARM.length[i], 0, 0).applyMatrix4((joints as unknown as Record<string, THREE.Object3D>)[`arm${k}${part}`].matrixWorld)
        const over = (at.y - (bed.y + sx * (at.x - 10) + sz * (at.z - 20))) / Math.hypot(sx, 1, sz)
        // The end of each link, less its own thickness: nothing but the skin may touch.
        deepest = Math.min(deepest, over - 0.6 * OCTOPUS_ARM.radius[i] * root.scale.x)
        if ((k === 3 || k === 4) && part === 'c') lowestFoot = Math.min(lowestFoot, over / root.scale.x - OCTOPUS_ARM.radius[i])
      }
      // Between glides a walker with neither rear arm on the bed floats above the sand.
      const height = at.set(10, bed.y, 20).distanceTo(root.position) / root.scale.x
      if (tuck === 0 && height < .19) highestFoot = Math.max(highestFoot, lowestFoot)
    }
    expect(deepest).toBeGreaterThan(-0.001)
    expect(Number.isFinite(highestFoot)).toBe(true)
    expect(highestFoot).toBeLessThan(.02)
  })

  it('curls its arms along the sand without flipping a link as it leaves the den', () => {
    const root = new THREE.Group(), joints = octopusJoints(root), pose = newSwimPose()
    const d = { x: 0, z: 0, y: -4, scale: .9, seed: 3.1 } as Parameters<typeof poseOctopus>[3]
    const bed = { y: d.y, sx: 0, sz: 0 }
    const last = OCTOPUS_ARM.joints.map(arm => arm.map(() => new THREE.Vector3()))
    const tip = new THREE.Vector3()
    let longest = 0
    for (let frame = 0; frame <= 4 * 60; frame++) {
      const u = frame / (4 * 60)
      poseOctopus(root, joints, pose, d, 1006 + frame / 60, 0, 0, 1 - u*u*(3 - 2*u), bed)
      root.updateMatrixWorld(true)
      for (const [k, arm] of OCTOPUS_ARM.joints.entries()) for (const [i, name] of arm.entries()) {
        const length = OCTOPUS_ARM.length[i]
        tip.set(length, 0, 0).applyMatrix4(joints[name].matrixWorld)
        if (frame) longest = Math.max(longest, tip.distanceTo(last[k][i]) / (length * root.scale.x))
        last[k][i].copy(tip)
      }
    }
    // The old floor clamp flipped an arm end across nearly two link lengths in a frame.
    expect(longest).toBeLessThan(1)
  })

  it.each(SEEDS)('seed %i: the octopus and the eels live on the bed of the open sea', seed => {
    const plan = lagoon(seed), sea = plan.bed
    expect(plan.octopuses.dwellers.length).toBeGreaterThan(0)
    expect(plan.eels.dwellers.length).toBeGreaterThan(0)
    const pose = newSwimPose()
    for (const d of plan.octopuses.dwellers) {
      let px = NaN, pz = NaN
      for (let t = 0; t < d.cycle; t += 0.5) {
        dwellerPose(d, sea, 0.06, 86400 + t, pose)
        expect(Number.isFinite(pose.x + pose.y + pose.z + pose.yaw)).toBe(true)
        const depth = sea.oceanDepthAt(pose.x, pose.z)
        expect(depth).toBeGreaterThan(0)
        expect(pose.y).toBeGreaterThanOrEqual(sea.sea - depth)
        expect(pose.y).toBeLessThan(sea.sea)
        // It walks: never a jump from one half second to the next.
        if (Number.isFinite(px)) expect(Math.hypot(pose.x - px, pose.z - pz)).toBeLessThan(0.6)
        px = pose.x; pz = pose.z
      }
    }
    for (const d of plan.eels.dwellers) {
      const eels = colonyEels(d.seed)
      expect(eels).toEqual(colonyEels(d.seed))
      let wet = 0
      for (const eel of eels) if (sea.oceanDepthAt(d.x + eel.dx, d.z + eel.dz) > 0) wet++
      expect(wet).toBeGreaterThan(eels.length / 2)
    }
  })

  it('a garden eel is down while something is beside it and up again once it has passed', () => {
    const hull = [{ x: 0, y: 0, z: 0, radius: 1.5 }]
    expect(eelExposure(2, 0, 0, hull)).toBe(0)
    expect(eelExposure(30, 0, 0, hull)).toBe(1)
    expect(eelExposure(30, 0, 0, [])).toBe(1)
    let last = 0
    for (let x = 2; x < 12; x += 0.25) {
      const e = eelExposure(x, 0, 0, hull)
      expect(e).toBeGreaterThanOrEqual(last)
      // A calm rise: no step in it.
      expect(e - last).toBeLessThan(0.12)
      last = e
    }
  })

  it('finds each animal beyond drawing range, follows the octopus and holds its place on pause', () => {
    const { data } = worldFor('archipelago', 373048)
    const camera = new THREE.PerspectiveCamera(), scene = new THREE.Scene()
    camera.position.y = 10000
    const game = { scene, camera, isPaused: false }
    let now = 1_800_000_000
    setDayClock(() => now)
    const before = wildlifeSourceCount()
    const family = createTropicSea({ data, game: game as unknown as Game }, [reef])
    const places = () => {
      const found: Record<string, number[][]> = {}
      forEachWildlife((x, y, z, _r, _b, id, _label, _watch, reach) => {
        if (id) (found[id] ??= []).push([x, y, z, reach])
      })
      return found
    }
    try {
      const plan = family.plan()
      now = plan.octopuses.dwellers[0].leaves + 3
      const at = places()
      expect(at['day-octopus']).toHaveLength(plan.octopuses.dwellers.length)
      const holes = plan.eels.dwellers.flatMap(d => colonyEels(d.seed)
        .filter(e => plan.bed.oceanDepthAt(d.x + e.dx, d.z + e.dz) > 0))
      expect(at['garden-eels']).toHaveLength(holes.length)
      family.update(1)
      expect(places()).toEqual(at)
      now += 1
      family.update(2)
      const moved = places()
      expect(moved['day-octopus']).not.toEqual(at['day-octopus'])
      const [x, y, z] = moved['day-octopus'][0]
      camera.position.set(x, y + 1, z)
      game.isPaused = true
      now += 10
      family.update(3)
      expect(scene.getObjectByName('Day octopus 0')?.visible).toBe(true)
      expect(places()['day-octopus'][0]).toEqual(moved['day-octopus'][0])
      const cost = family.triangles()
      const limits = [10000 + 1200, 4000 + 500, 1000 + 250]
      for (let i = 0; i < 3; i++) expect(cost[i]).toBeLessThanOrEqual(2 * limits[i])
    } finally {
      family.dispose()
    }
    expect(wildlifeSourceCount()).toBe(before)
  })
})
