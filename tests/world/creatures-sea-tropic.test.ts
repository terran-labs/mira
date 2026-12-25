/**
 * Tropic lagoon cast (#863): what must stay true on real worlds.
 *
 * Bugs these catch: a dolphin, turtle or fish inside the ground or out of the water when no
 * leap or breath is planned; a cast planned on a lava, frozen, dry, barren or freshwater sea;
 * two players seeing the pod in different places; animals moving while the game is paused;
 * a family left registered after its world is gone; a model over its triangle budget.
 */
import { afterEach, describe, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import type { Game } from '../../src/core/Game'
import { applyPlanet } from '../../src/world/planets'
import { seaLevel, snapSeaLevel } from '../../src/world/seaLevel'
import { seaFrozen } from '../../src/world/terrain/seaIce'
import { currentTerrainSettings, worldSeaKind } from '../../src/world/terrain/settings'
import { setVehicleDeflector, setWorldVehicles } from '../../src/world/people'
import { wildlifeSourceCount } from '../../src/world/wildlifeRegistry'
import { forEachWildlifeMark, wildlifeMarkSourceCount } from '../../src/world/wildlifeMarks'
import { setDayClock } from '../../src/world/sky/dayCycle'
import { dwellerPose, newSwimPose, podCentreAt, podPose, schoolFishPose, SURFACE_CLEAR } from '../../src/world/creatures/swim/pose'
import { colonyEels, eelExposure, poseOctopus, pufferSpot } from '../../src/world/creatures/seaFauna/dwellers'
import { OCTOPUS_ARM, octopusJoints } from '../../src/world/creatures/seaFauna/models'
import { TROPIC_SEA_FAMILY, createTropicSeaFauna } from '../../src/world/creatures/seaFauna'
import { DOLPHIN_POD, isTropicSea, planTropicSea, type TropicSeaPlan } from '../../src/world/creatures/seaFauna/world'
import { sharedTerrain } from './sharedTerrain'

// Two real worlds: each costs seconds to generate, and the swim core's own file covers four seeds.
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
})

describe('the lagoon cast lives only in a liquid salt sea', () => {
  it.each(SEEDS)('archipelago seed %i has a pod, turtles and all three schools', seed => {
    const plan = lagoon(seed)
    expect(plan.dolphins.members.length).toBe(DOLPHIN_POD.members)
    expect(plan.dolphins.stops.length).toBeGreaterThan(1)
    expect(plan.turtles.length).toBeGreaterThan(0)
    for (const species of plan.schools) expect(species.schools.length).toBeGreaterThan(0)
  })

  it.each(['volcanic', 'ice', 'moon', 'ares'] as const)('%s plans nothing', planet => {
    const { data, sea } = worldFor(planet, 373048)
    const plan = planTropicSea(data, sea)
    expect(plan.dolphins.members.length).toBe(0)
    expect(plan.turtles.length).toBe(0)
    for (const species of plan.schools) expect(species.schools.length).toBe(0)
    expect(isTropicSea(data)).toBe(false)
    expect(TROPIC_SEA_FAMILY.matches(data)).toBe(false)
  })
})

describe('everything stays in the water it was given', () => {
  it.each(SEEDS)('seed %i: dolphins and turtles are finite, over open sea, above the bed, below the surface except a planned leap or look', seed => {
    const plan = lagoon(seed), sea = plan.sea
    const pose = newSwimPose()
    for (const pod of [plan.dolphins, ...plan.turtles]) {
      for (let m = 0; m < pod.members.length; m++) {
        for (let t = 0; t < pod.path.period; t += 2.7) {
          podPose(pod, sea, m, 86400 + t, pose)
          for (const v of [pose.x, pose.y, pose.z, pose.yaw, pose.pitch, pose.roll, pose.speed, pose.spin]) expect(Number.isFinite(v)).toBe(true)
          const depth = sea.oceanDepthAt(pose.x, pose.z)
          expect(depth).toBeGreaterThan(0)
          expect(pose.y).toBeGreaterThanOrEqual(sea.sea - depth)
          if (pose.air > 0 || pose.upright > 0) expect(pose.y).toBeLessThan(sea.sea + 4)
          else expect(pose.y).toBeLessThanOrEqual(sea.sea - SURFACE_CLEAR + 1e-9)
        }
      }
    }
  })

  it.each(SEEDS)('seed %i: a turtle settles for its rest, on a shelf or afloat, and moves off again without a jump or a snap of the head', seed => {
    const plan = lagoon(seed), sea = plan.sea
    // Every turtle rests: on a clear shallow shelf where its round has one, afloat at the surface
    // where it has none (this lagoon's bed lies 50 m down and its shelves are narrow).
    for (const t of plan.turtles) expect(t.resting.some(k => k > 0)).toBe(true)
    const pod = plan.turtles.find(t => t.resting.includes(1)) ?? plan.turtles[0]
    expect(pod).toBeTruthy()
    const v = pod.resting.findIndex(k => k > 0), afloat = pod.resting[v] === 2
    const from = pod.path.at[v], to = pod.path.at[v + 1]
    const pose = newSwimPose()
    let settled = 0, px = NaN, py = NaN, pz = NaN, hx = NaN, hz = NaN
    for (let t = from - 15; t <= to + 15; t += 0.25) {
      podPose(pod, sea, 0, pod.path.period * 3 + t, pose)
      const depth = sea.oceanDepthAt(pose.x, pose.z)
      expect(depth).toBeGreaterThan(0)
      expect(pose.y).toBeGreaterThanOrEqual(sea.sea - depth)
      if (pose.rest > 0.99) {
        settled++
        expect(pose.mood).toBe('resting')
        expect(pose.breath).toBeLessThan(0.01)
        if (afloat) expect(sea.sea - pose.y).toBeLessThan(0.5)
        else expect(pose.y - (sea.sea - depth)).toBeLessThan(0.45)
        expect(pose.speed).toBeLessThan(0.1)
      }
      if (Number.isFinite(px)) {
        // What moved, should it ever move too far: which axis, how settled, and the bed under each end.
        const why = `t=${(t - from).toFixed(2)}s after the rest began (it lasts ${(to - from).toFixed(0)}s) rest=${pose.rest.toFixed(3)} breath=${pose.breath.toFixed(3)} mood=${pose.mood}`
          + ` dx=${(pose.x - px).toFixed(3)} dy=${(pose.y - py).toFixed(3)} dz=${(pose.z - pz).toFixed(3)}`
          + ` bed here=${(sea.sea - depth).toFixed(2)} bed before=${(sea.sea - sea.oceanDepthAt(px, pz)).toFixed(2)} ground here=${(sea.sea - plan.bed.oceanDepthAt(pose.x, pose.z)).toFixed(2)}`
          + ` y=${pose.y.toFixed(2)} heading=(${pose.hx.toFixed(2)},${pose.hz.toFixed(2)}) was (${hx.toFixed(2)},${hz.toFixed(2)})`
        expect(Math.hypot(pose.x - px, pose.y - py, pose.z - pz), why).toBeLessThan(1)
        expect(pose.hx * hx + pose.hz * hz, why).toBeGreaterThan(0.8)
      }
      px = pose.x; py = pose.y; pz = pose.z; hx = pose.hx; hz = pose.hz
    }
    expect(settled).toBeGreaterThan(100)
  })

  it.each(SEEDS)('seed %i: every fish of every school is over open sea, above the bed and under the surface', seed => {
    const plan = lagoon(seed), sea = plan.sea
    const pose = newSwimPose()
    for (const species of plan.schools) for (const school of species.schools) {
      for (let t = 0; t < school.path.period; t += 9.3) {
        for (let f = 0; f < school.fish.length; f++) {
          schoolFishPose(school, sea.sea, f, 86400 + t, pose)
          expect(Number.isFinite(pose.x + pose.y + pose.z + pose.yaw + pose.pitch)).toBe(true)
          const depth = sea.oceanDepthAt(pose.x, pose.z)
          expect(depth).toBeGreaterThan(0)
          expect(pose.y).toBeGreaterThan(sea.sea - depth)
          expect(pose.y).toBeLessThan(sea.sea)
        }
      }
    }
  })

  // Arms dipped under a sloping bed and their tips showed as loose pieces beside the animal.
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

  it.each(SEEDS)('seed %i: the octopus, the eels and the pufferfish live on the bed of the open sea', seed => {
    const plan = lagoon(seed), sea = plan.bed
    expect(plan.octopuses.dwellers.length).toBeGreaterThan(0)
    expect(plan.eels.dwellers.length).toBeGreaterThan(0)
    expect(plan.puffers.dwellers.length).toBeGreaterThan(0)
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
    const spot = { x: 0, y: 0, z: 0, working: 0 }
    for (const d of plan.puffers.dwellers) {
      let px = NaN, py = NaN, pz = NaN
      for (let t = 0; t < 120; t += 0.1) {
        pufferSpot(d.seed, 86400 + t, spot)
        expect(Number.isFinite(spot.x + spot.y + spot.z)).toBe(true)
        // Always over its own circle, always off the sand, never far above it.
        expect(Math.hypot(spot.x, spot.z)).toBeLessThan(1.2)
        expect(spot.y).toBeGreaterThan(0.05)
        expect(spot.y).toBeLessThan(0.6)
        if (Number.isFinite(px)) expect(Math.hypot(spot.x - px, spot.y - py, spot.z - pz)).toBeLessThan(0.12)
        px = spot.x; py = spot.y; pz = spot.z
      }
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

  it('two clients that plan the same world see the same pod and the same fish', () => {
    const a = worldFor('archipelago', 4242), b = worldFor('archipelago', 4242)
    const pa = planTropicSea(a.data, a.sea), pb = planTropicSea(b.data, b.sea)
    const x = newSwimPose(), y = newSwimPose()
    for (let t = 100; t < 5000; t += 331) {
      for (let m = 0; m < pa.dolphins.members.length; m++) expect(podPose(pa.dolphins, pa.sea, m, t, x)).toEqual(podPose(pb.dolphins, pb.sea, m, t, y))
      pa.turtles.forEach((round, i) => expect(podPose(round, pa.sea, 0, t, x)).toEqual(podPose(pb.turtles[i], pb.sea, 0, t, y)))
      pa.schools.forEach((species, s) => species.schools.forEach((school, k) => {
        expect(schoolFishPose(school, pa.sea.sea, 3, t, x)).toEqual(schoolFishPose(pb.schools[s].schools[k], pb.sea.sea, 3, t, y))
      }))
    }
  })
})

describe('the family in a game', () => {
  function mount(seed: number) {
    const { data } = worldFor('archipelago', seed)
    const scene = new THREE.Scene()
    const camera = new THREE.PerspectiveCamera()
    const game = { scene, camera, isPaused: false }
    const family = createTropicSeaFauna({ data, game: game as unknown as Game })
    return { data, scene, camera, game, family }
  }
  const places = (scene: THREE.Scene): number[] => {
    const out: number[] = []
    scene.traverse(node => {
      if (/^(Spinner dolphin|Green sea turtle)/.test(node.name)) out.push(node.position.x, node.position.y, node.position.z, node.rotation.x, node.rotation.y, node.rotation.z)
      if (/^(chest|tail1|fluke|foreL|neck)$/.test(node.name)) out.push(node.rotation.x, node.rotation.y, node.rotation.z)
    })
    return out
  }

  it('draws its animals near the camera, holds every pose while paused, and leaves nothing behind', () => {
    const before = wildlifeSourceCount()
    const { scene, camera, game, family } = mount(373048)
    expect(wildlifeSourceCount()).toBe(before + 1)
    const marksBefore = wildlifeMarkSourceCount()
    const plan = family.plan()
    // A room clock the test holds, and the camera over the pod's middle at that second.
    let room = 500000
    setDayClock(() => room)
    const c = { x: 0, z: 0 }
    podCentreAt(plan.dolphins, room, c)
    camera.position.set(c.x, plan.sea.sea + 2, c.z)
    camera.updateMatrixWorld(true)
    family.update(10)
    room += 0.05
    family.update(10.05)
    const moving = places(scene)
    // The whole pod is on the minimap, each mark a finite place in one group.
    let marks = 0
    forEachWildlifeMark(m => { if (m.kind === 'dolphin' && Number.isFinite(m.x + m.z + (m.heading ?? 0))) marks++ })
    expect(marks).toBe(DOLPHIN_POD.members)
    expect(moving.length).toBeGreaterThan(0)
    for (const v of moving) expect(Number.isFinite(v)).toBe(true)
    expect(moving.some(v => v !== 0)).toBe(true)
    room += 0.05
    family.update(10.1)
    expect(places(scene)).not.toEqual(moving)
    // Paused: time is asked for again and again, later and later, and nothing moves.
    const held = places(scene)
    game.isPaused = true
    room += 0.05; family.update(10.15)
    room += 2; family.update(12)
    room += 18; family.update(30)
    expect(places(scene)).toEqual(held)
    game.isPaused = false
    setDayClock(() => Date.now() / 1000)
    family.dispose()
    expect(wildlifeSourceCount()).toBe(before)
    expect(wildlifeMarkSourceCount()).toBe(marksBefore - 1)
    expect(scene.children.length).toBe(0)
  })

  it('a hull that reaches a dolphin at speed is turned aside, and the dolphin carries on along its plan', () => {
    const { scene, camera, family } = mount(4242)
    const plan = family.plan()
    let room = 700000
    setDayClock(() => room)
    const c = { x: 0, z: 0 }
    podCentreAt(plan.dolphins, room, c)
    camera.position.set(c.x, plan.sea.sea + 2, c.z)
    camera.updateMatrixWorld(true)
    family.update(20)
    const dolphin = scene.getObjectByName('Spinner dolphin 0')!
    expect(dolphin.visible).toBe(true)
    const at = dolphin.position.clone()
    const turned: number[] = []
    setVehicleDeflector(id => { turned.push(id); return true })
    setWorldVehicles(() => [{ id: 9, x: at.x - 0.4, y: at.y, z: at.z, vx: 12, vy: 0, vz: 0, radius: 1.5 }])
    try {
      room += 0.05
      family.update(20.05)
      expect(turned).toContain(9)
      // Where the plan alone puts it a twentieth of a second on: the contact moved it nowhere.
      const planned = podPose(plan.dolphins, plan.sea, 0, room, newSwimPose())
      expect(Math.hypot(dolphin.position.x - planned.x, dolphin.position.y - planned.y, dolphin.position.z - planned.z)).toBeLessThan(0.05)
    } finally {
      setWorldVehicles(() => [])
      setVehicleDeflector(() => false)
      setDayClock(() => Date.now() / 1000)
      family.dispose()
    }
  })

  it('keeps every model inside its triangle budget at each level', () => {
    const { family } = mount(373048)
    const { animals, fish, eel } = family.triangles()
    // Seven dolphins, four turtles and the strand share the batch with two each of octopus, den,
    // pufferfish and sand circle: the sum of their budgets.
    const bed = [2 * (10000 + 1200 + 2600 + 2400), 2 * (4000 + 500 + 900 + 900), 2 * (1000 + 250 + 400 + 400)]
    expect(animals[0]).toBeLessThanOrEqual(7 * 9000 + 4 * 8000 + 400 + bed[0])
    expect(animals[1]).toBeLessThanOrEqual(7 * 4000 + 4 * 3500 + 400 + bed[1])
    expect(animals[2]).toBeLessThanOrEqual(7 * 1200 + 4 * 900 + 400 + bed[2])
    expect(eel[0]).toBeLessThanOrEqual(400)
    expect(eel[2]).toBeLessThanOrEqual(40)
    for (const levels of fish) {
      expect(levels[0]).toBeLessThanOrEqual(300)
      expect(levels[1]).toBeLessThanOrEqual(120)
      expect(levels[2]).toBeLessThanOrEqual(40)
    }
    family.dispose()
  })
})
