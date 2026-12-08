// Vehicle contacts for rams and rub sounds (src/net/ramContacts.ts) against asking the physics
// engine about every collider pair of every two vehicles. Bugs it catches: a real ram dropped
// because a bounding sphere was too small (a jet scaled long enough that two touch with their
// centres far apart, two big Zorbs, a ball swelling or a gear box reshaped and moved after the
// vehicle was made, a collider replaced), or a contact reported that is not there.
import RAPIER from '@dimforge/rapier3d-compat'
import { beforeAll, describe, expect, it } from 'vitest'
import { RamContacts, colliderReach, type RamMotion, type RamWorld } from '../../src/net/ramContacts'

beforeAll(async () => { await RAPIER.init() })

const WITHIN = 0.05
type V = { body: RAPIER.RigidBody }
const readMotion = (v: V, out: RamMotion) => {
  const p = v.body.translation(), l = v.body.linvel()
  out.x = p.x; out.y = p.y; out.z = p.z; out.speed = Math.hypot(l.x, l.y, l.z)
}
const make = () => new RamContacts<V>(WITHIN, readMotion)

/** The old check: every collider of `a` against every collider of `b`. */
function bruteTouching(world: RAPIER.World, a: V, b: V): boolean {
  let touching = false
  for (let i = 0; i < a.body.numColliders(); i++) for (let j = 0; j < b.body.numColliders(); j++) {
    world.contactPair(a.body.collider(i), b.body.collider(j), (m) => {
      for (let k = 0; k < m.numContacts(); k++) if (m.contactDist(k) < WITHIN) touching = true
    })
  }
  return touching
}

/** A long, thin convex hull along z: a jet's hull at `length` metres. */
function jetHull(length: number): Float32Array {
  const h = length / 2, w = length * 0.12, t = length * 0.05
  return new Float32Array([0, 0, -h, -w, 0, 0, w, 0, 0, 0, t, 0, 0, -t, 0, 0, 0, h])
}

type Kind = 'buggy' | 'jet' | 'zorb' | 'odd'
const IDENTITY = { x: 0, y: 0, z: 0, w: 1 }
function vehicle(world: RAPIER.World, x: number, y: number, z: number, kind: Kind, size = 1, rotation = IDENTITY): V {
  const body = world.createRigidBody(RAPIER.RigidBodyDesc.dynamic().setTranslation(x, y, z).setRotation(rotation))
  if (kind === 'odd') {
    // Every other shape this bounds, offset and rounded.
    world.createCollider(RAPIER.ColliderDesc.capsule(1.2 * size, 0.5).setTranslation(0, 0.5, 1), body)
    world.createCollider(RAPIER.ColliderDesc.cylinder(0.4, 1.1 * size).setTranslation(1, 0, 0), body)
    world.createCollider(RAPIER.ColliderDesc.cone(0.8 * size, 0.6).setTranslation(-1, 0, -1), body)
    world.createCollider(RAPIER.ColliderDesc.roundCuboid(0.5, 0.3, 0.9 * size, 0.2).setTranslation(0, -0.4, 0), body)
    world.createCollider(RAPIER.ColliderDesc.roundConvexHull(jetHull(3 * size), 0.15)!.setTranslation(0, 1, 0), body)
  } else if (kind === 'jet') {
    world.createCollider(RAPIER.ColliderDesc.convexHull(jetHull(6 * size))!, body)
    world.createCollider(RAPIER.ColliderDesc.cuboid(1.75 * size, 0.5 * size, 1.75 * size).setTranslation(0, -0.8 * size, -0.3 * size), body)
  } else if (kind === 'zorb') {
    world.createCollider(RAPIER.ColliderDesc.cuboid(0.9, 0.4, 1.6), body)
    world.createCollider(RAPIER.ColliderDesc.ball(size), body)
  } else {
    world.createCollider(RAPIER.ColliderDesc.cuboid(0.9, 0.4, 1.6), body)
    world.createCollider(RAPIER.ColliderDesc.cuboid(0.8, 0.2, 1.4).setTranslation(0, 0.6, -0.2), body)
  }
  return { body }
}

/** Both checks agree on every pair, and return how many pairs touch. */
function agree(world: RAPIER.World, contacts: RamContacts<V>, list: V[]): number {
  contacts.begin(world as unknown as RamWorld, list)
  let touching = 0
  for (let i = 0; i < list.length; i++) for (let j = 0; j < list.length; j++) {
    if (i === j) continue
    const want = bruteTouching(world, list[i], list[j])
    expect(contacts.touching(list[i], list[j]), `pair ${i} ${j}`).toBe(want)
    if (want && i < j) touching++
  }
  return touching
}

describe('vehicle contacts behind bounding spheres', () => {
  it('finds exactly the touching pairs among a crowd of buggies, jets of any length and Zorbs', () => {
    const world = new RAPIER.World({ x: 0, y: 0, z: 0 })
    const contacts = make()
    let seed = 7
    const rand = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647 }
    const kinds = ['buggy', 'jet', 'zorb', 'odd'] as const
    const list: V[] = []
    for (let i = 0; i < 20; i++) {
      const kind = kinds[i % 4]
      const q = { x: rand() - 0.5, y: rand() - 0.5, z: rand() - 0.5, w: rand() + 0.2 }, n = Math.hypot(q.x, q.y, q.z, q.w)
      const rotation = { x: q.x / n, y: q.y / n, z: q.z / n, w: q.w / n }
      list.push(vehicle(world, rand() * 30, rand() * 4, rand() * 30, kind, kind === 'jet' ? 0.7 + rand() * 2.3 : kind === 'zorb' ? 0.5 + rand() * 4 : kind === 'odd' ? 0.5 + rand() * 2 : 1, rotation))
    }
    let touchingPairs = 0
    try {
      for (let step = 0; step < 30; step++) {
        world.step()
        touchingPairs += agree(world, contacts, list)
      }
      expect(touchingPairs).toBeGreaterThan(10) // the crowd really does touch
    } finally { world.free() }
  })

  it('keeps a ram between two long jets whose centres are farther apart than any fixed cut-off', () => {
    const world = new RAPIER.World({ x: 0, y: 0, z: 0 })
    const contacts = make()
    // Two 30 m hulls nose to nose: their centres 29.9 m apart, their noses overlapping.
    const a = vehicle(world, 0, 0, 0, 'jet', 5), b = vehicle(world, 0, 0, 29.9, 'jet', 5)
    try {
      world.step()
      contacts.begin(world as unknown as RamWorld, [a, b])
      expect(bruteTouching(world, a, b)).toBe(true)
      expect(contacts.touching(a, b)).toBe(true)
      expect(contacts.touching(b, a)).toBe(true)
    } finally { world.free() }
  })

  it('sees a Zorb ball swell into a neighbour, and a collider added after the vehicle was made', () => {
    const world = new RAPIER.World({ x: 0, y: 0, z: 0 })
    const contacts = make()
    const zorb = vehicle(world, 0, 0, 0, 'zorb', 0.5), other = vehicle(world, 9, 0, 0, 'buggy')
    try {
      world.step()
      expect(agree(world, contacts, [zorb, other])).toBe(0)
      const ball = zorb.body.collider(1)
      for (const r of [2, 4, 6, 8.5]) {
        ball.setRadius(r)
        world.step()
        agree(world, contacts, [zorb, other])
      }
      contacts.begin(world as unknown as RamWorld, [zorb, other])
      expect(contacts.touching(zorb, other)).toBe(true)
      // A third body gains a collider that reaches the buggy: found with no notice given.
      const at = other.body.translation()
      const late = { body: world.createRigidBody(RAPIER.RigidBodyDesc.dynamic().setTranslation(at.x, at.y, at.z + 4)) }
      world.step()
      expect(agree(world, contacts, [zorb, other, late])).toBeGreaterThan(0)
      world.createCollider(RAPIER.ColliderDesc.cuboid(1, 1, 3), late.body)
      world.step()
      contacts.begin(world as unknown as RamWorld, [zorb, other, late])
      expect(contacts.touching(late, other)).toBe(true)
      agree(world, contacts, [zorb, other, late])
    } finally { world.free() }
  })

  it('follows a collider removed and another made in its place, as a tank rebuilds its chassis', () => {
    const world = new RAPIER.World({ x: 0, y: 0, z: 0 })
    const contacts = make()
    const tank = vehicle(world, 0, 0, 0, 'buggy'), other = vehicle(world, 0, 0, 6, 'buggy')
    try {
      world.step()
      expect(agree(world, contacts, [tank, other])).toBe(0)
      // Same number of colliders, one of them new and long enough to reach the other.
      world.removeCollider(tank.body.collider(0), true)
      world.createCollider(RAPIER.ColliderDesc.cuboid(1, 0.4, 5), tank.body)
      world.step()
      expect(agree(world, contacts, [tank, other])).toBe(1)
      world.removeCollider(tank.body.collider(1), true)
      world.createCollider(RAPIER.ColliderDesc.cuboid(0.5, 0.4, 0.5).setTranslation(0, 0, -3), tank.body)
      world.step()
      agree(world, contacts, [tank, other])
    } finally { world.free() }
  })

  it('keeps a ram between two Zorbs at the largest ball size, centres 17.9 m apart', () => {
    const world = new RAPIER.World({ x: 0, y: 0, z: 0 })
    const contacts = make()
    const a = vehicle(world, 0, 0, 0, 'zorb', 9), b = vehicle(world, 17.9, 0, 0, 'zorb', 9)
    try {
      world.step()
      expect(agree(world, contacts, [a, b])).toBe(1)
    } finally { world.free() }
  })

  it('follows a jet gear box reshaped and moved as it folds (Jet.ts setShape, setTranslationWrtParent)', () => {
    const world = new RAPIER.World({ x: 0, y: 0, z: 0 })
    const contacts = make()
    const jet = vehicle(world, 0, 0, 0, 'jet', 1), below = vehicle(world, 0, -6, 0, 'buggy')
    try {
      world.step()
      expect(agree(world, contacts, [jet, below])).toBe(0)
      const gear = jet.body.collider(1)
      for (const k of [1, 2, 3, 4]) {
        gear.setShape(new RAPIER.Cuboid(1.75 * k, 0.5 * k, 1.75))
        gear.setTranslationWrtParent({ x: 0, y: -0.8 - 0.7 * k, z: -0.3 })
        world.step()
        agree(world, contacts, [jet, below])
      }
      contacts.begin(world as unknown as RamWorld, [jet, below])
      expect(contacts.touching(jet, below)).toBe(true)
    } finally { world.free() }
  })

  it('bounds each collider by its live shape and offset', () => {
    const world = new RAPIER.World({ x: 0, y: 0, z: 0 })
    const body = world.createRigidBody(RAPIER.RigidBodyDesc.dynamic())
    try {
      const ball = world.createCollider(RAPIER.ColliderDesc.ball(1).setTranslation(3, 4, 0), body)
      expect(colliderReach(ball)).toBeCloseTo(6.01)
      ball.setRadius(2)
      expect(colliderReach(ball)).toBeCloseTo(7.01)
      const box = world.createCollider(RAPIER.ColliderDesc.cuboid(1, 2, 2), body)
      expect(colliderReach(box)).toBeCloseTo(3.01)
    } finally { world.free() }
  })

  it('answers false for a vehicle not given this step, and for a vehicle with itself', () => {
    const world = new RAPIER.World({ x: 0, y: 0, z: 0 })
    const contacts = make()
    const a = vehicle(world, 0, 0, 0, 'buggy'), b = vehicle(world, 0, 0, 2, 'buggy')
    try {
      world.step()
      contacts.begin(world as unknown as RamWorld, [a])
      expect(contacts.touching(a, b)).toBe(false)
      contacts.begin(world as unknown as RamWorld, [a, b])
      expect(contacts.touching(a, b)).toBe(true)
      expect(contacts.touching(a, a)).toBe(false)
    } finally { world.free() }
  })
})
