import * as THREE from 'three/webgpu'
import { params } from '../../shared/params'
import { Trees } from '../../src/world/terrain/trees'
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
      expect(world.colliders.len()).toBe(baseline + enabled)
    }
  } finally {
    trees.dispose()
    params.set(setting, saved)
    b.dispose()
    world.free()
  }
})
