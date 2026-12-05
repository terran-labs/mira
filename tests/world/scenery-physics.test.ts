import { expect, it } from 'vitest'
import { contact, newLean, recover, vehicleContact, applyContact } from '../../src/world/terrain/sceneryContact'
import { FIXED_DT, initPhysics, RAPIER } from '../../src/core/physics'
import { scenerySpringPhysics } from '../../shared/previewParams'
import { SceneryCatalog } from '../../src/world/terrain/sceneryCatalog'
import { SceneryOccupancy } from '../../src/world/terrain/sceneryOccupancy'

const dt = FIXED_DT

it('finds the same hinge across both images of a world seam', () => {
  const index = new SceneryOccupancy(256)
  const stem = { x: 127, z: 0, radius: 1, clearance: 4, category: 'mushroom' }
  index.register(stem)
  expect(index.candidates(-127, 0)).toContain(stem)
  expect(index.candidates(129, 0)).toContain(stem)
  expect(index.candidates(0, 0)).not.toContain(stem)
})

it('has a finite contact normal at exact overlap and ignores invalid velocities', () => {
  const stem = SceneryCatalog.mushroom.parts.stem
  const hit = contact(stem, 2, 0, 0, 1, 0, 0, dt)!
  expect(Object.values(hit).every(Number.isFinite)).toBe(true)
  expect(contact(stem, 2, 0, 0, 1, NaN, 0, dt)).toBeUndefined()
})

it('keeps contact off in production and on in beta', () => {
  expect(scenerySpringPhysics.def.default).toBe(0)
  expect(scenerySpringPhysics.def.betaDefault).toBe(1)
})

it('detects the nose of a moving chassis before the elder core and applies an outward impulse', async () => {
  await initPhysics()
  const world = new RAPIER.World({ x: 0, y: 0, z: 0 })
  try {
    world.timestep = dt
    const body = world.createRigidBody(RAPIER.RigidBodyDesc.dynamic().setTranslation(-5, 0, 0).setCcdEnabled(true))
    world.createCollider(RAPIER.ColliderDesc.cuboid(1.5, 0.5, 1), body)
    world.createCollider(RAPIER.ColliderDesc.capsule(2, 0.5))
    body.setLinvel({ x: 8, y: 0, z: 0 }, true)
    let contactBeforeCore = false
    for (let i = 0; i < 120; i++) {
      const at = body.translation(), velocity = body.linvel()
      const hit = vehicleContact(body, SceneryCatalog.mushroom.parts.stem, 3, at.x, at.z, 1, velocity.x, velocity.z, dt)
      if (hit) {
        contactBeforeCore ||= at.x < -2
        applyContact(body, hit)
        if (velocity.x > 0) expect(body.linvel().x).toBeLessThan(velocity.x)
      }
      world.step()
      expect(body.translation().x).toBeLessThan(0)
    }
    expect(contactBeforeCore).toBe(true)
  } finally { world.free() }
})

it('bends young stems farther while elders resist more, then settles upright', () => {
  const stem = SceneryCatalog.mushroom.parts.stem
  if (stem.tier !== 'springy') throw Error('Missing mushroom spring')
  const impacts = [0.5, 1, 3].map(scale => {
    const hit = contact(stem, scale, 0.6, 0, 1, -4, 0, dt)!
    const lean = newLean()
    lean.vx = hit.bendX
    let peak = 0
    for (let i = 0; i < 600; i++) {
      recover(lean, dt, stem.stiffness * (1 + scale), stem.damping, stem.maxBendRadians)
      peak = Math.max(peak, Math.abs(lean.x))
    }
    expect(lean).toEqual(newLean())
    expect(hit.x).toBeGreaterThan(0)
    return { peak, push: hit.x }
  })
  expect(impacts[0].peak).toBeGreaterThan(impacts[1].peak)
  expect(impacts[1].peak).toBeGreaterThan(impacts[2].peak)
  expect(impacts[2].push).toBeGreaterThan(impacts[1].push)
  expect(impacts[1].push).toBeGreaterThan(impacts[0].push)
})

it.each([SceneryCatalog.staghornCoral.parts.branches, SceneryCatalog.tubeCoral.parts.stems,
  SceneryCatalog.kelp.parts.stipes])('slows and deflects a crossing without trapping it', part => {
  let x = -1, vx = 4
  const hit = contact(part, 1, x, 0.2, 2, vx, 0, dt)!
  expect(hit.x).toBeLessThan(0)
  expect(hit.z).toBeGreaterThan(0)
  expect(hit.y).toBeGreaterThan(0)
  expect(hit.bendX).toBeGreaterThan(0)
  for (let i = 0; i < 180; i++) {
    vx += contact(part, 1, x, 0.2, 2, vx, 0, dt)?.x ?? 0
    x += vx * dt
  }
  expect(x).toBeGreaterThan(2)
  expect(contact(part, 1, 0, 0, 2, 0, 0, dt)).toBeUndefined()
})
