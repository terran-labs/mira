import { afterEach, describe, expect, it, vi } from 'vitest'
import * as THREE from 'three/webgpu'
import type { Game } from '../../src/core/Game'
import { BOT_ID_BASE } from '../../shared/protocol'
import { setWorldPeople, setWorldVehicles } from '../../src/world/people'
import { applyPlanet } from '../../src/world/planets'
import { seaLevel, snapSeaLevel } from '../../src/world/seaLevel'
import { seaFrozen } from '../../src/world/terrain/seaIce'
import { currentTerrainSettings, worldSeaKind } from '../../src/world/terrain/settings'
import { setDayClock } from '../../src/world/sky/dayCycle'
import { forEachWildlife, wildlifeSourceCount } from '../../src/world/wildlifeRegistry'
import { dwellerPose, newSwimPose } from '../../src/world/creatures/swim/pose'
import { colonyEels, eelResponse, poseOctopus, ReefDwellers } from '../../src/world/creatures/seaFauna/dwellers'
import { seaSkin } from '../../src/world/creatures/seaFauna/skin'
import { FaunaBatch } from '../../src/world/creatures/worldFauna/batch'
import { randomStream } from '../../src/world/creatures/worldFauna/sculpt'
import { validateShaderMesh } from '../lib/shaderScope'
import { OCTOPUS_ARM, octopusJoints } from '../../src/world/creatures/seaFauna/models/octopus'
import { octopusBlush } from '../../src/world/creatures/seaFauna/models/reefPaint'
import { createTropicSea } from '../../src/world/creatures/seaFauna'
import { vec3 } from 'three/tsl'
import type { TerrainMaterial } from '../../src/world/terrain/material'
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
  it('blushes only for a quiet visitor, even off camera, and holds the colour across a pause and a change of coat', () => {
    const { data } = worldFor('archipelago', 373048)
    const scene = new THREE.Scene(), camera = new THREE.PerspectiveCamera()
    const game = { scene, camera, isPaused: false }
    const family = createTropicSea({ data, game: game as unknown as Game }, [reef])
    try {
      const den = family.plan().octopuses.dwellers[0]
      const close = { id: 2, x: den.x + data.size, y: den.y + 1, z: den.z + 4 }
      const moving = { ...close, vx: 10 }, bot = { ...close, id: BOT_ID_BASE, vx: 0 }
      const waiting = { ...close, id: 3, vx: 0 }
      const drivers = [moving, bot]
      setWorldVehicles(() => drivers)
      setWorldPeople(() => drivers.filter(v => v !== bot).map(({ id, x, y, z }) => ({ id, x, y, z })))
      const amount = (name = 'Day octopus 0, near coat') => octopusBlush(scene.getObjectByName(name))
      let seconds = 0
      setDayClock(() => den.leaves - 10 + seconds)
      const advance = (ticks: number) => {
        for (let i = 0; i < ticks; ++i) {
          seconds += .125
          family.update(seconds)
        }
      }
      camera.position.set(den.x, den.y + 2, den.z)
      family.update(0)
      advance(8)
      expect(amount()).toBe(0)
      drivers.push(waiting)
      camera.position.y = 10000
      advance(8)
      const half = amount()
      expect(half).toBeGreaterThan(0)
      expect(half).toBeLessThan(1)
      game.isPaused = true
      camera.position.y = den.y + 2
      advance(1)
      expect(amount()).toBe(half)
      game.isPaused = false
      drivers.reverse()
      advance(8)
      expect(amount()).toBeGreaterThan(half)
      for (const level of ['middle', 'far']) expect(amount('Day octopus 0, ' + level + ' coat')).toBe(amount())
      for (const other of ['Day octopus 1', 'Octopus den 0', 'Pufferfish 0']) {
        const mesh = scene.getObjectByName(other + ', near coat')
        expect(mesh).toBeDefined()
        expect(octopusBlush(mesh)).toBe(0)
      }
      drivers.length = 0
      const peak = amount()
      advance(4)
      expect(amount()).toBeGreaterThan(0)
      expect(amount()).toBeLessThan(peak)
      advance(16)
      expect(amount()).toBe(0)
    } finally {
      setWorldPeople(() => [])
      setWorldVehicles(() => [])
      family.dispose()
    }
  })

  it.each([false, true])('seats every den stone and the contact shade on sloping sand (mobile %s)', mobile => {
    const group = new THREE.Group(), palette = seaSkin(mobile), batch = new FaunaBatch()
    const cast = new ReefDwellers(group, { mobile, batch, palette, random: randomStream(1) }, mobile)
    try {
      batch.build(group, palette.fur, palette.polished, !mobile)
      cast.built()
      const shade = group.getObjectByName('Octopus shade') as THREE.InstancedMesh
      expect(validateShaderMesh(shade)).toEqual([])
      // The offline builder has no device to ask how many bones fit in a uniform buffer.
      const builder = THREE.NodeBuilder.prototype as THREE.NodeBuilder & { getUniformBufferLimit(): number }
      const limit = vi.spyOn(builder, 'getUniformBufferLimit').mockReturnValue(65536)
      try {
        expect(validateShaderMesh(group.getObjectByName('Day octopus 0, near coat') as THREE.Mesh)).toEqual([])
      } finally { limit.mockRestore() }
      const plan = lagoon(373048), d = plan.octopuses.dwellers[0]
      const view = { x: d.x, y: d.y + 2, z: d.z, size: plan.bed.size, reach: 1 }
      const ground = (x: number, z: number) => d.y + .35*(x-d.x) - .27*(z-d.z)
      const bed = { ...plan.bed, oceanDepthAt: (x: number, z: number) => plan.bed.sea - ground(x,z) }
      const homes = { ...plan, bed, octopuses: { ...plan.octopuses, dwellers: [d] } }
      const frame = { t: d.leaves, dt: 0, now: d.leaves, view, bodies: [], people: [], vehicles: [] }
      cast.update(frame, homes)
      group.updateMatrixWorld(true)
      for (const level of ['near', 'middle', 'far']) {
        const mesh = group.getObjectByName(`Octopus den 0, ${level} coat`) as THREE.SkinnedMesh
        checkDenStones(mesh, ground)
      }
      expect(shade.visible).toBe(true)
      const matrix = new THREE.Matrix4(), p = new THREE.Vector3()
      for (let i = 0; i < shade.count; i++) {
        shade.getMatrixAt(i, matrix)
        if (!matrix.determinant()) continue
        for (const x of [-1, 1]) for (const z of [-1, 1]) {
          p.set(x, 0, z).applyMatrix4(matrix)
          expect(p.y - ground(p.x,p.z)).toBeGreaterThan(0)
          expect(p.y - ground(p.x,p.z)).toBeLessThan(.025)
        }
      }
      cast.update(frame, { ...homes, octopuses: { ...homes.octopuses, dwellers: [] } })
      expect(shade.visible).toBe(false)
    } finally {
      cast.dispose()
      batch.dispose()
      palette.dispose()
    }
  })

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
    expect(eelResponse(2, 0, 0, 0, hull).up).toBe(0)
    expect(eelResponse(30, 0, 0, 0, hull)).toEqual({ up: 1, yaw: 0 })
    expect(eelResponse(30, 0, 0, 0, [])).toEqual({ up: 1, yaw: 0 })
    let last = 0
    for (let x = 2; x < 12; x += .1) {
      const { up } = eelResponse(x, 0, 0, 0, hull)
      expect(up).toBeGreaterThanOrEqual(last)
      expect(up - last).toBeLessThan(.12)
      last = up
    }
  })

  it('keeps feeding and looks toward a passing buggy without snapping between visitors', () => {
    const side = { x: 0, y: 0, z: -6, radius: 1.5 }
    const response = eelResponse(0, 0, 0, 0, [side])
    expect(response.up).toBe(1)
    expect(response.yaw).toBeGreaterThan(0)
    const other = { ...side, z: 6 }
    const look = (z: number) => eelResponse(0, 0, z, 0, [side, other]).yaw
    expect(look(0)).toBeCloseTo(0)
    expect(Math.abs(look(-.001) - look(.001))).toBeLessThan(.01)
  })

  it('finds each animal beyond drawing range, follows the octopus and holds its place on pause', () => {
    const { data } = worldFor('archipelago', 373048)
    const camera = new THREE.PerspectiveCamera(), scene = new THREE.Scene()
    camera.position.y = 10000
    const game = { scene, camera, isPaused: false }
    let now = 1_800_000_000
    setDayClock(() => now)
    const before = wildlifeSourceCount()
    const groundBedColour = vi.fn(() => vec3(.82,.79,.68))
    const look = { groundBedColour } as unknown as TerrainMaterial
    const family = createTropicSea({ data, look, game: game as unknown as Game }, [reef])
    // Solid sand writes depth with the opaque floor before the transparent
    // water surface from above. The phone's lean effects skip the moving light.
    const circle = scene.getObjectByName('Pufferfish circle 0, near coat') as THREE.Mesh
    const ground = circle.material as THREE.MeshStandardNodeMaterial
    expect(groundBedColour).toHaveBeenCalled()
    expect(ground.transparent).toBe(false)
    expect(ground.depthWrite).toBe(true)
    expect(ground.userData.leanFog).not.toBe('fx')
    expect(ground).not.toBe((scene.getObjectByName('Pufferfish 0, near coat') as THREE.Mesh).material)
    expect(validateShaderMesh(circle)).toEqual([])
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
      expect(at.pufferfish).toHaveLength(plan.puffers.dwellers.length)
      const fish = family.whereabouts('pufferfish', now)!
      expect(at.pufferfish[0].slice(0, 3)).toEqual([fish.x, fish.y, fish.z])
      expect(at.pufferfish[0][3]).toBeGreaterThan(0)
      family.update(1)
      expect(places()).toEqual(at)
      now += 1
      family.update(2)
      const moved = places()
      expect(moved.pufferfish).not.toEqual(at.pufferfish)
      const [fx, fy, fz] = moved.pufferfish[0]
      camera.position.set(fx, fy + 1, fz)
      game.isPaused = true
      family.update(2)
      const puffer = scene.getObjectByName('Pufferfish 0')!
      expect(puffer.visible).toBe(true)
      expect(puffer.position.toArray()).toEqual([fx, fy, fz])
      family.whereabouts('pufferfish', now + 7200)
      expect(places().pufferfish).toEqual(moved.pufferfish)
      expect(moved['day-octopus']).not.toEqual(at['day-octopus'])
      const [x, y, z] = moved['day-octopus'][0]
      camera.position.set(x, y + 1, z)
      game.isPaused = true
      now += 10
      family.update(3)
      expect(scene.getObjectByName('Day octopus 0')?.visible).toBe(true)
      expect(places()['day-octopus'][0]).toEqual(moved['day-octopus'][0])
      const cost = family.triangles()
      // The den has seven weathered stones. Count their geometry separately
      // so a change to the shore cannot spend the octopus's allowance.
      for (const [i, level] of ['near', 'middle', 'far'].entries()) {
        let stones = 0, circles = 0, puffers = 0
        scene.traverse(node => {
          if (node instanceof THREE.SkinnedMesh && node.name.includes(', ' + level + ' ')) {
            if (node.name.startsWith('Pufferfish circle ')) circles += node.geometry.index!.count / 3
            else if (node.name.startsWith('Pufferfish ')) puffers += node.geometry.index!.count / 3
          }
          if (node instanceof THREE.SkinnedMesh && node.name.startsWith('Octopus den ') && node.name.endsWith(level + ' coat')) {
            stones += node.geometry.index!.count / 3
          }
        })
        expect(stones).toBeGreaterThan(0)
        expect(stones).toBeLessThanOrEqual(2 * [6000, 2500, 800][i])
        expect(circles).toBeGreaterThan(0)
        expect(circles).toBeLessThanOrEqual(2 * [4000, 1600, 900][i])
        expect(puffers).toBeGreaterThan(0)
        expect(puffers).toBeLessThanOrEqual(2 * [3000, 1200, 300][i])
        expect(cost[i] - stones - circles - puffers).toBeLessThanOrEqual(2 * [10000, 4000, 1000][i])
      }
    } finally {
      family.dispose()
    }
    expect(wildlifeSourceCount()).toBe(before)
  })
})

// The seven lofts have the same topology. Through the middle half of
// each one, the sand must meet stone, not air above or below it.
function checkDenStones(mesh: THREE.SkinnedMesh, ground: (x: number, z: number) => number) {
  const points = Array.from({ length: mesh.geometry.attributes.position.count }, (_, i) =>
    mesh.getVertexPosition(i, new THREE.Vector3()).applyMatrix4(mesh.matrixWorld))
  const faces = mesh.geometry.index!.array, stride = faces.length / 7
  const ray = new THREE.Ray(new THREE.Vector3(), new THREE.Vector3(0, 1, 0)), hit = new THREE.Vector3()
  for (let i = 0; i < 7; ++i) {
    const start = i * stride, end = start + stride, box = new THREE.Box3()
    for (let j = start; j < end; ++j) box.expandByPoint(points[faces[j]])
    for (const [u, v] of [[.5, .5], [.25, .5], [.75, .5], [.5, .25], [.5, .75]]) {
      const x = THREE.MathUtils.lerp(box.min.x, box.max.x, u)
      const z = THREE.MathUtils.lerp(box.min.z, box.max.z, v)
      ray.origin.set(x, box.min.y - 1, z)
      const sand = ground(x, z)
      let low = Infinity, high = -Infinity
      for (let j = start; j < end; j += 3) {
        if (!ray.intersectTriangle(points[faces[j]], points[faces[j+1]], points[faces[j+2]], false, hit)) continue
        low = Math.min(low, hit.y)
        high = Math.max(high, hit.y)
      }
      expect(low).toBeLessThanOrEqual(sand)
      expect(high).toBeGreaterThan(sand)
    }
  }
}
