import * as THREE from 'three/webgpu'
import { params } from '../../shared/params'
import { qualityLevel } from '../../src/core/quality'
import { Trees } from '../../src/world/terrain/trees'
import { buildGrottoContactShape, GROTTO_HEIGHT } from '../../src/world/terrain/grottoShapes'
import { Grottos } from '../../src/world/terrain/Grottos'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { currentTerrainSettings } from '../../src/world/terrain/settings'
import { sharedTerrain } from './sharedTerrain'
import { SPECIES } from '../../src/world/terrain/forest'
import { expect, it } from 'vitest'
import { FIXED_DT, RAPIER } from '../../src/core/physics'
import { spawn } from '../vehicles/miraScenarios'
import { SpringFlora, mushroomShapes, reefShapes, shrubShapes } from '../../src/world/terrain/springFlora'
import { buildReefShape, REEF_KIND } from '../../src/world/terrain/reefShapes'
import { floraBend, mushroomSpringUpgrade } from '../../shared/previewParams'
import { bendMushroomColliders, mushroomColliders, type MushroomContact } from '../../src/world/terrain/mushroomContact'
import { sampleMushroomBend } from '../../src/world/terrain/mushroomBend'

const shapes = {
  mushroom: () => mushroomShapes(2.2, 0.26, 1),
  coral: () => reefShapes(buildReefShape(REEF_KIND.tubeCoral, 1).hulls, 0.7, 0.65),
  bush: () => shrubShapes(1.5, 1.1),
}

const young: MushroomContact = { scale: .65, height: 1.95, stem: .18, cap: .75, neckHeight: 1.3 }
const mature: MushroomContact = { scale: 1.4, height: 4.2, stem: .4, cap: 1.6, neckHeight: 2.9 }

async function crossMushroom(mushroom: MushroomContact, upgraded: boolean, copies = 1) {
  const { bed, b } = await spawn(), world = bed.game.world
  const old = mushroomSpringUpgrade.value, flora = new SpringFlora(world, 1024)
  let bend = 0, lastBend = 0, rise = 0, turn = 0, kicks = 0
  try {
    mushroomSpringUpgrade.value = Number(upgraded)
    bed.run(1)
    const rest = b.body.translation().y
    for (let i = 0; i < copies; i++) flora.register({ x: .22 + .02*i, y: 0, z: -8, yaw: .7, radius: mushroom.height + mushroom.cap,
      mushroom, visible: () => true, shapes: () => mushroomShapes(mushroom.height, mushroom.stem, mushroom.cap),
      draw(q) { lastBend = 2*Math.acos(q.w); bend = Math.max(bend, lastBend) } })
    b.body.setLinvel({ x: 0, y: 0, z: -16 }, true)
    bed.run(2, () => {
      const before = b.body.linvel().y
      flora.step(b.body, FIXED_DT)
      if (b.body.linvel().y > before + .001) kicks++
      const p = b.body.translation(), q = b.body.rotation()
      rise = Math.max(rise, p.y - rest); turn = Math.max(turn, Math.hypot(q.x, q.z))
    })
    const z = b.body.translation().z
    bed.run(2, () => flora.step(b.body, FIXED_DT))
    return { bend, lastBend, rise, turn, kicks, z, rest }
  } finally { mushroomSpringUpgrade.value = old; flora.dispose(); b.dispose(); world.free() }
}

it('a grounded buggy drives into a planted young cap, leaves the ground and clears the stand', async () => {
  const { bed, b } = await spawn(), world = bed.game.world
  const before = mushroomSpringUpgrade.value, previousQuality = qualityLevel.value
  qualityLevel.value = 5 // Draw every young plant selected by the layout.
  mushroomSpringUpgrade.value = 1
  const data = sharedTerrain(1, currentTerrainSettings())
  // Flat dry ground isolates the response from a terrain jump. Production Grottos
  // still chooses the sites, plant ages, model variants, species and colliders.
  const sampler = Object.assign(new HeightSampler(data), {
    heightAt: () => 0, normalAt: (_x: number, _z: number, out: THREE.Vector3) => out.set(0, 1, 0),
  })
  const camera = new THREE.PerspectiveCamera()
  const grottos = new Grottos(bed.game.scene, world, sampler, camera, () => -10, () => false)
  try {
    const sites = grottos.layout()
    // Enter the stand from outside on its unobstructed side.
    const site = sites.find(s => s.plants.some(p => p.scale <= .9 && p.z === Math.max(...s.plants.map(p => p.z))))!
    const plant = site.plants.reduce((front, p) => p.z > front.z ? p : front)
    expect(plant.scale).toBeLessThanOrEqual(.9)
    b.isLocal = true
    b.teleport(new THREE.Vector3(plant.x + .15, 1.5, plant.z + 9), 0)
    camera.position.set(plant.x, 3, plant.z + 6)
    grottos.update()
    bed.run(1, () => grottos.interact(b.body, FIXED_DT))
    expect(grottos.drawn().plants.some(p => p.x === plant.x && p.z === plant.z)).toBe(true)
    expect(b.wheelsGrounded).toBe(4)
    let kick = false, airborne = false, cleared = false
    bed.game.input.state.y = 1
    bed.run(3, () => {
      const prior = b.body.linvel().y, z = b.body.translation().z
      grottos.interact(b.body, FIXED_DT)
      if (!cleared && b.body.linvel().y > prior + .01) kick = true
      if (kick && !b.wheelsGrounded) airborne = true
      if (z < plant.z - 2) cleared = true
    })
    expect({ kick, airborne, cleared }).toEqual({ kick: true, airborne: true, cleared: true })
  } finally { grottos.dispose(); qualityLevel.value = previousQuality; mushroomSpringUpgrade.value = before; b.dispose(); world.free() }
})

it("a driven buggy flexes an elder less than a mature stem and stays upright", async () => {
  const { profile } = buildGrottoContactShape(0, 2, 1)
  const before = mushroomSpringUpgrade.value
  const bends: number[] = []
  try {
    mushroomSpringUpgrade.value = 1
    for (const scale of [1.58, 2.58]) {
      const { bed, b } = await spawn(), world = bed.game.world
      const flora = new SpringFlora(world, 1024)
      try {
        const mushroom = { profile, scale, height: scale * GROTTO_HEIGHT, stem: scale * profile.stemRadius,
          cap: scale * profile.capRadius, neckHeight: scale * profile.neck[1] }
        let peak = 0, minimumUp = 1
        flora.register({ x: 0, y: 0, z: -9, yaw: 0, radius: mushroom.height + mushroom.cap,
          mushroom, shapes: () => [], visible: () => true,
          draw(q) { peak = Math.max(peak, 2 * Math.acos(q.w)) } })
        b.isLocal = true
        bed.run(1, () => flora.step(b.body, FIXED_DT))
        expect(b.wheelsGrounded).toBe(4)
        bed.game.input.state.y = 1
        bed.run(2, () => {
          flora.step(b.body, FIXED_DT)
          const q = b.body.rotation()
          minimumUp = Math.min(minimumUp, 1 - 2 * (q.x * q.x + q.z * q.z))
        })
        expect(peak).toBeGreaterThan(0)
        expect(minimumUp).toBeGreaterThan(0)
        bends.push(peak)
      } finally { flora.dispose(); b.dispose(); world.free() }
    }
    expect(bends[1]).toBeLessThan(bends[0])
  } finally { mushroomSpringUpgrade.value = before }
})

it('catches a complete fixed-step crossing of a yielding stem and leaves a near miss alone', async () => {
  const { bed, b } = await spawn(), world = bed.game.world, flora = new SpringFlora(world, 1024)
  const before = mushroomSpringUpgrade.value
  try {
    mushroomSpringUpgrade.value = 1
    flora.register({ x: 0, y: 0, z: 0, yaw: 0, radius: young.cap + young.height, mushroom: young,
      shapes: () => [], visible: () => true, draw() {} })
    const shot = world.createRigidBody(RAPIER.RigidBodyDesc.dynamic().setTranslation(2, .8, 3))
    world.createCollider(RAPIER.ColliderDesc.ball(.1), shot)
    // Both ends are outside the mushroom. A distance-only test misses the crossing;
    // a prediction based only on distance would also kick the parallel near miss.
    for (const x of [2, 0]) {
      shot.setTranslation({ x, y: .8, z: 3 }, true)
      shot.setLinvel({ x: 0, y: 0, z: -6 / FIXED_DT }, true)
      world.propagateModifiedBodyPositionsToColliders()
      flora.step(shot, FIXED_DT)
      expect(shot.linvel().y > 0).toBe(x === 0)
    }
  } finally { mushroomSpringUpgrade.value = before; flora.dispose(); b.dispose(); world.free() }
})

it('an elder crown outside the stem arrests a CCD body crossing from above or below', async () => {
  const { bed, b } = await spawn(), world = bed.game.world
  try {
    const { profile } = buildGrottoContactShape(2, 1, 37)
    const scale = 2.6
    const m = { profile, scale, height: scale * GROTTO_HEIGHT, stem: scale * profile.stemRadius,
      cap: scale * profile.capRadius, neckHeight: scale * profile.neck[1] }
    const body = world.createRigidBody(RAPIER.RigidBodyDesc.kinematicPositionBased())
    for (const desc of mushroomColliders(m)) world.createCollider(desc, body)
    const x = m.cap / 2
    for (const direction of [-1, 1]) {
      const start = direction < 0 ? m.height + 3 : m.neckHeight - 3
      const shot = world.createRigidBody(RAPIER.RigidBodyDesc.dynamic().setCcdEnabled(true).setTranslation(x, start, 0))
      world.createCollider(RAPIER.ColliderDesc.ball(.12), shot)
      shot.setLinvel({ x: 0, y: direction * 12 / FIXED_DT, z: 0 }, true)
      world.step()
      const y = shot.translation().y
      expect(direction < 0 ? y > m.neckHeight : y < m.height).toBe(true)
      world.removeRigidBody(shot)
    }
  } finally { b.dispose(); world.free() }
})

it('a mature mushroom resists an impact, flexes and springs back', async () => {
  const previous = await crossMushroom(mature, false), current = await crossMushroom(mature, true)
  expect(current.bend).toBeGreaterThan(0)
  expect(current.bend).toBeLessThan(previous.bend)
  expect(current.z).toBeGreaterThan(previous.z)
  expect(current.lastBend).toBeLessThan(.05)
})

it('the curved collision stem meets the cap at its drawn neck and tangent', async () => {
  const { bed, b } = await spawn(), world = bed.game.world
  try {
    const root = world.createRigidBody(RAPIER.RigidBodyDesc.kinematicPositionBased())
    for (const shape of mushroomColliders(mature)) world.createCollider(shape, root)
    const neck = { offset: 0, height: 0, angle: 0 }, halfCap = (mature.height - mature.neckHeight) / 2
    for (const angle of [floraBend.value, 0]) {
      bendMushroomColliders(root, mature, 0, angle, angle)
      sampleMushroomBend(mature.neckHeight, angle, 1, neck)
      const cap = root.collider(2), q = new THREE.Quaternion().copy(cap.rotationWrtParent()!)
      const normal = new THREE.Vector3(0, 1, 0).applyQuaternion(q)
      const base = new THREE.Vector3().copy(cap.translationWrtParent()!).addScaledVector(normal, -halfCap)
      expect(base.distanceTo(new THREE.Vector3(0, neck.height, neck.offset))).toBeLessThan(1e-5)
      expect(Math.atan2(normal.z, normal.y)).toBeCloseTo(neck.angle)
      if (angle > 0) expect(root.collider(0).rotationWrtParent()!.x).toBeLessThan(root.collider(1).rotationWrtParent()!.x)
    }
  } finally { b.dispose(); world.free() }
})

it('switches the active cap between solid and yielding without replacing its neighbouring shrub', async () => {
  const { bed, b } = await spawn(), world = bed.game.world, flora = new SpringFlora(world, 1024)
  const previous = mushroomSpringUpgrade.value
  try {
    let shrubBuilds = 0
    const base = { x: 3, y: 0, z: 2, yaw: 0, radius: 3, visible: () => true, draw() {} }
    flora.register({ ...base, mushroom: young, shapes: () => mushroomShapes(young.height, young.stem, young.cap) })
    flora.register({ ...base, x: 5, shapes: () => { shrubBuilds++; return shrubShapes(2, 1) } })
    for (const flag of [0, 1, 0]) {
      mushroomSpringUpgrade.value = flag
      flora.step(b.body, FIXED_DT)
      let yielding = false
      world.forEachCollider(c => { if (c.parent()?.isKinematic() && c.isSensor()) yielding = true })
      expect(yielding).toBe(Boolean(flag))
      expect(shrubBuilds).toBe(1)
    }
  } finally { mushroomSpringUpgrade.value = previous; flora.dispose(); b.dispose(); world.free() }
})

it('a buggy rolls over overlapping young caps with one upward kick and rotation', async () => {
  const single = await crossMushroom(young, true), overlapping = await crossMushroom(young, true, 2)
  for (const result of [single, overlapping]) {
    expect(result.kicks).toBe(1)
    expect(result.rise).toBeGreaterThan(result.rest)
    expect(result.turn).toBeGreaterThan(.1)
    expect(result.z).toBeLessThan(-8 - young.cap)
  }
})

it('a parked buggy cannot pump a young cap and can pop it again after driving clear', async () => {
  const { bed, b } = await spawn(), world = bed.game.world
  const old = mushroomSpringUpgrade.value, flora = new SpringFlora(world, 1024)
  try {
    mushroomSpringUpgrade.value = 1
    bed.run(1)
    const y = b.body.translation().y
    flora.register({ x: 0, y: 0, z: -1.5, yaw: 0, radius: 3, mushroom: young,
      visible: () => true, shapes: () => mushroomShapes(young.height, young.stem, young.cap), draw() {} })
    const contact = (z: number, forwardSpeed: number) => {
      b.body.setTranslation({ x: 0, y, z }, true)
      b.body.setLinvel({ x: 0, y: 0, z: -forwardSpeed }, true)
      world.propagateModifiedBodyPositionsToColliders()
      flora.step(b.body, FIXED_DT)
      return b.body.linvel().y
    }
    expect(contact(0, 0)).toBe(0)
    expect(contact(0, 8)).toBe(0)
    for (let pass = 0; pass < 2; pass++) {
      expect(contact(8, 0)).toBe(0)
      expect(contact(0, 8)).toBeGreaterThan(0)
      for (let i = 0; i < 30; i++) expect(contact(0, 8)).toBe(0)
    }
  } finally { mushroomSpringUpgrade.value = old; flora.dispose(); b.dispose(); world.free() }
})

it.each(Object.entries(shapes))('a buggy bends and clears a physical %s', async (_, makeShapes) => {
  const { bed, b } = await spawn()
  const flora = new SpringFlora(bed.game.world, 1024)
  let peakBend = 0, peakRise = 0, peakPitchRoll = 0
  try {
    bed.run(1)
    const restY = b.body.translation().y
    flora.register({ x: 0.15, y: 0, z: -8, yaw: 0, radius: 6, visible: () => true, shapes: makeShapes,
      draw: q => { peakBend = Math.max(peakBend, 2 * Math.acos(q.w)) } })
    b.body.setLinvel({ x: 0, y: 0, z: -16 }, true)
    bed.run(2, () => {
      flora.step(b.body, FIXED_DT)
      const p = b.body.translation(), v = b.body.linvel(), q = b.body.rotation(), w = b.body.angvel()
      expect([p.x,p.y,p.z,v.x,v.y,v.z,q.x,q.y,q.z,q.w,w.x,w.y,w.z].every(Number.isFinite)).toBe(true)
      expect(p.y).toBeGreaterThan(0)
      peakRise = Math.max(peakRise, p.y - restY)
      peakPitchRoll = Math.max(peakPitchRoll, Math.hypot(q.x, q.z))
    })
    expect(peakBend).toBeGreaterThan(floraBend.value / 2)
    expect(peakRise).toBeGreaterThan(restY)
    expect(peakPitchRoll).toBeGreaterThan(0.1)
    expect(b.body.translation().z).toBeLessThan(-8)
  } finally { flora.dispose(); b.dispose(); bed.game.world.free() }
})

it('keeps bushes passable with spring physics off and removes their colliders when switched back', async () => {
  const { bed, b } = await spawn()
  const data = { ...sharedTerrain(1, currentTerrainSettings(), { resolution: 33 }),
    trees: new Float32Array([0, 0, -4, 1, SPECIES.bush]) }
  const setting = 'world.scenerySpringPhysics', saved = params.get(setting)!.value
  params.set(setting, 0)
  const world = bed.game.world, baseline = world.colliders.len()
  const trees = new Trees(bed.game.scene, new HeightSampler(data), new THREE.PerspectiveCamera(), world)
  try {
    for (const enabled of [0, 1, 0]) {
      params.set(setting, enabled)
      trees.syncColliders(0, 0)
      trees.interact(b.body, FIXED_DT)
      // Off, passable: none of its own. On, solid: one or more (a bush on chains has one a band, issue 710).
      if (enabled) expect(world.colliders.len()).toBeGreaterThan(baseline)
      else expect(world.colliders.len()).toBe(baseline)
    }
  } finally {
    trees.dispose()
    params.set(setting, saved)
    b.dispose()
    world.free()
  }
})

// The large plants' wind (#864, terrain/plantWind.ts). plantSway is the shader's own expression run over
// numbers (one function, swayOf), so this holds the arithmetic; it does not prove the shader compiles. A root that moved would tear a plant off the
// ground, a non-finite sway would throw its vertices away, and a wind that ran while paused would
// move a still (#796).
it('wind never moves a plant at its root, and stays finite at its strongest', async () => {
  const { PLANT_FLEX, plantSway } = await import('../../src/world/terrain/plantWind')
  const flexes = [0, ...Object.values(PLANT_FLEX), 3]
  // The strongest the registry allows: a gale (1.6) at flora.windStrength 3.
  const amp = 1.6 * 3
  for (const flex of flexes) for (let k = 0; k < 40; k++) {
    const phase = k * 0.31, clock = k * 3.7, rx = k * 97.3 - 1900, rz = 1300 - k * 61.1
    for (const leaf of [0, 1]) {
      let out = plantSway(0, 0, leaf, flex, amp, 0.6, 0.8, rx, rz, phase, clock)
      expect(Math.hypot(out.x, out.y, out.z)).toBe(0)
      // A branch tip at ground level is still rooted.
      out = plantSway(0, 6, leaf, flex, amp, 0.6, 0.8, rx, rz, phase, clock)
      expect(Math.hypot(out.x, out.y, out.z)).toBe(0)
      for (const h of [0.5, 4, 20, 60]) for (const reach of [0, 1, 8]) {
        out = plantSway(h, reach, leaf, flex, amp, 0.6, 0.8, rx, rz, phase, clock)
        expect(Number.isFinite(out.x + out.y + out.z)).toBe(true)
        // It sways; it does not fold: never further than its own height.
        expect(Math.hypot(out.x, out.y, out.z)).toBeLessThan(h)
      }
    }
  }
})

it('wind holds still while the game is paused', async () => {
  const { plantWindState, stepPlantWind } = await import('../../src/world/terrain/plantWind')
  stepPlantWind(1 / 60)
  stepPlantWind(1 / 60)
  const before = plantWindState()
  for (let i = 0; i < 30; i++) stepPlantWind(0)
  expect(plantWindState()).toEqual(before)
  stepPlantWind(1 / 60)
  expect(Number.isFinite(plantWindState().gustPhase + plantWindState().swingClock)).toBe(true)
})

it('every large plant material sways, once, and the planet curve keeps the sway', async () => {
  const { applyPlantWind } = await import('../../src/world/terrain/plantWind')
  const { applyCurve } = await import('../../src/world/curve')
  const material = new THREE.MeshStandardNodeMaterial() as THREE.MeshStandardNodeMaterial & { setupPositionView: unknown; windSwayed?: boolean }
  applyPlantWind(material)
  const swayed = material.setupPositionView
  applyPlantWind(material)
  expect(material.setupPositionView).toBe(swayed)
  applyCurve(material, 'instance')
  // The curve wraps the sway instead of replacing it.
  expect(material.setupPositionView).not.toBe(swayed)
  expect(material.windSwayed).toBe(true)
})
