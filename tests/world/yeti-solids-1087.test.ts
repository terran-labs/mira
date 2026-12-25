import { beforeAll, describe, expect, it } from 'vitest'
import { Vector3 } from 'three/webgpu'
import { Input } from '../../src/core/Input'
import { FIXED_DT, initPhysics, RAPIER } from '../../src/core/physics'
import { createVehicle } from '../../src/vehicles'
import { LEVIATHAN_ENVELOPE } from '../../src/world/architecture/grammar'
import type { YetiGathering } from '../../src/world/creatures/glacialFauna/yetiLife'
import { campSolids } from '../../src/world/yetiCamp/solids'
import { CAMP_COOLDOWN, campContact, cushionCampBounce } from '../../src/world/creatures/glacialFauna/yetiPassage'
import { YETI } from '../../src/world/creatures/glacialFauna/yetiSpecies'
import { chassisGap } from '../../src/world/terrain/sceneryContact'
import { createCreatureShieldState, createShieldBounce, SHIELD_BOUNCE_COOLDOWN, stepCreatureShield } from '../../src/world/creatures/shield'
import { harness } from '../vehicles2/harness'

beforeAll(initPhysics)
const flat = () => 0
const site: YetiGathering = {
  seed: 1, phase: 0, stop: 0, hearth: { x: 0, y: 0, z: 0 }, seats: [],
  approach: { x: 0, z: 1 }, parking: { x: 0, z: 12 },
}
const upright = { x: 0, y: 0, z: 0, w: 1 }

describe('A solid Yeti camp', () => {
  it('leaves an aisle beside a long chassis but still protects a Yeti in its path across the seam', () => {
    const { world } = harness(0, false)
    try {
      const body = world.createRigidBody(RAPIER.RigidBodyDesc.dynamic().setTranslation(0, 1, 499))
      world.createCollider(RAPIER.ColliderDesc.cuboid(1.4, .9, 3.2), body)
      world.step()
      const car = { id: 1, ...body.translation(), chassis: body, radius: 2.8, vz: .4 }
      const beside = { x: 3.48, y: 1, z: 499 }
      const ahead = { x: .98, y: 1, z: -498 }
      const acrossSeam = { ...site, hearth: { x: 0, y: 0, z: -495 } }
      expect(campContact(car, beside, .6, 2, acrossSeam, 1000)).toBe(false)
      expect(campContact(car, ahead, .6, 2, acrossSeam, 1000)).toBe(true)
      car.vz = 0
      expect(campContact(car, ahead, .6, 2, acrossSeam, 1000)).toBe(false)
      // Braking in the middle of an already committed crossing cannot
      // disable the field of the walker occupying that space.
      expect(campContact(car, ahead, .6, 2, acrossSeam, 1000, true)).toBe(true)
      expect(campContact({ ...car, chassis: undefined }, ahead, .6, 2, acrossSeam, 1000)).toBe(true)
    } finally { world.free() }
  })

  it('protects a child under a lifted chassis, beside its tyres and at seats without a spare place', () => {
    const { world } = harness(0, false)
    try {
      const body = world.createRigidBody(RAPIER.RigidBodyDesc.dynamic().setTranslation(0, 1.42, -2))
      world.createCollider(RAPIER.ColliderDesc.cuboid(1.4, .5, 3.2), body)
      world.step()
      const car = { id: 1, ...body.translation(), chassis: body, radius: 2.8, vz: .4 }
      const hits = (x: number) => campContact(car, { x, y: 0, z: -2 }, .7 * .44, 1.1, site, 1000)
      expect(hits(.98)).toBe(true)
      expect(hits(2)).toBe(true)
      expect(hits(3.48)).toBe(false)
      car.vz = 0
      expect(hits(.98)).toBe(true)
    } finally { world.free() }
  })

  it('keeps a braking buggy clear of the next sitter after a child deflects it', () => {
    // Public camp at dusk. The buggy backed towards the shelter while
    // the child was walking in. The first rebound reached the adult opposite.
    const h = harness()
    const input = new Input(new EventTarget() as unknown as Window)
    Object.assign(h.game, { input, time: 0 })
    const buggy = createVehicle(h.game, h.terrain, 'buggy', new Vector3(0, 1.3, -.81), Math.PI, 0, false)
    buggy.isLocal = true
    try {
      input.state.brakes = true
      h.step(buggy, 60)
      const car = { id: 1, ...buggy.body.translation(), chassis: buggy.body, radius: 2.8, vx: 0, vz: -2.6 }
      const child = { x: -1.82, y: car.y, z: -2.94, radius: .4, naturalEscape: false }
      const adult = { x: 2.69, y: 0, z: -2.69 }
      const bounce = createShieldBounce()
      expect(stepCreatureShield(createCreatureShieldState(), child, [car], 1, 1, bounce)).toBe(true)
      cushionCampBounce(bounce, [car])
      const { vx, vy, vz } = bounce
      expect(vx * bounce.hitX + vz * bounce.hitZ).toBeGreaterThan(0)
      buggy.body.setLinvel({ x: vx, y: vy, z: vz }, true)
      for (let t = 0; t < SHIELD_BOUNCE_COOLDOWN; t += FIXED_DT) {
        h.step(buggy)
        Object.assign(car, buggy.body.translation())
        expect(campContact(car, adult, .6, 2, site, 1000)).toBe(false)
      }
    } finally { buggy.dispose(); h.world.free() }
  })

  it.each([false, true])('keeps a walker clear of a braked buggy (sitter opposite %s)', opposite => {
    const h = harness()
    const input = new Input(new EventTarget() as unknown as Window)
    Object.assign(h.game, { input, time: 0 })
    const buggy = createVehicle(h.game, h.terrain, 'buggy', new Vector3(-2.2, 1.3, 0), Math.PI, 0, false)
    buggy.isLocal = true
    try {
      input.state.brakes = true
      h.step(buggy, 60)
      const walker = { x: -5.6, y: 0, z: 0 }
      const other = { x: 3.67, y: 0, z: .98 }
      const bodies = (opposite ? [walker, other] : [walker]).map(p => ({ p, state: createCreatureShieldState() }))
      const cooldowns = new Map<number, number>(), bounce = createShieldBounce()
      let closest = Infinity
      // The walker finishes on the car's original centre, then stands still.
      for (let tick = 0; tick < 250; tick++) {
        const t = tick * FIXED_DT, v = buggy.body.linvel()
        const car = { id: 1, ...buggy.body.translation(), chassis: buggy.body, radius: 1.5, vx: v.x, vy: v.y, vz: v.z }
        walker.x = Math.min(-2.2, -5.6 + YETI.walk.speed * t)
        for (const { p, state } of bodies) {
          const actor = { ...p, y: car.y, radius: YETI.radius, naturalEscape: false }
          closest = Math.min(closest, chassisGap(buggy.body, actor) - actor.radius)
          if (!campContact(car, p, actor.radius, 2, site, 1000)) continue
          const lastPulse = state.impactTime
          if (!stepCreatureShield(state, actor, [car], t, 1, bounce, undefined, cooldowns, 1000, CAMP_COOLDOWN)) continue
          if (state.impactTime !== lastPulse) expect(t - lastPulse).toBeGreaterThanOrEqual(SHIELD_BOUNCE_COOLDOWN)
          cushionCampBounce(bounce, [car])
          buggy.body.setLinvel({ x: bounce.vx, y: bounce.vy, z: bounce.vz }, true)
        }
        h.step(buggy)
      }
      expect(closest).toBeGreaterThan(0)
    } finally { buggy.dispose(); h.world.free() }
  })

  it('lets the buggy cross the hearth and enter the arch, but stops it at the back', () => {
    const h = harness()
    const input = new Input(new EventTarget() as unknown as Window)
    Object.assign(h.game, { input, time: 0 })
    const camp = campSolids(h.world, site, 1000, flat)
    const car = createVehicle(h.game, h.terrain, 'buggy', new Vector3(0, 1.6, 12), 0, 0, false)
    car.isLocal = true
    try {
      let furthest = Infinity
      for (let i = 0; i < 450; i++) {
        camp.syncColliders(car.body, [])
        input.state.y = i >= 50 && car.body.linvel().z > -5 ? 1 : 0
        h.step(car)
        furthest = Math.min(furthest, car.body.translation().z)
      }
      expect(furthest).toBeLessThan(-5)
      expect(furthest).toBeGreaterThan(-8.58)
      input.state.y = -1
      for (let i = 0; i < 250 && car.body.translation().z < 3; i++) {
        camp.syncColliders(car.body, [])
        h.step(car)
      }
      expect(car.body.translation().z).toBeGreaterThan(2)
    } finally { car.dispose(); camp.dispose(); h.world.free() }
  })

  it('keeps the visitor stops and the road around the camp clear for the largest chassis', () => {
    const { world } = harness(0, false)
    const camp = campSolids(world, site, 1000, flat)
    try {
      const { length, width, height } = LEVIATHAN_ENVELOPE
      const hull = new RAPIER.Cuboid(width / 2, height / 2, length / 2)
      const check = (x: number, z: number, yaw: number) => {
        const at = { x, y: height / 2, z }, q = { ...upright, y: Math.sin(yaw / 2), w: Math.cos(yaw / 2) }
        world.forEachCollider(c => {
          if (c.intersectsShape(hull, at, q)) throw Error('Blocked at ' + x + ', ' + z)
        })
      }
      for (const z of [8, 10, site.parking.z]) check(0, z, 0)
      for (let i = 0; i < 96; i++) {
        const a = i * Math.PI / 48
        check(12 * Math.cos(a), -12 * Math.sin(a), a)
      }
    } finally { camp.dispose(); world.free() }
  })

  it('keeps the wall under a bumper resting against it and tells bots about the same obstacles', () => {
    const { world } = harness(0, false)
    const camp = campSolids(world, site, 1000, flat)
    try {
      const car = world.createRigidBody(RAPIER.RigidBodyDesc.dynamic().setTranslation(0, 1, -7.59))
      world.createCollider(RAPIER.ColliderDesc.cuboid(.55, .55, .9), car)
      camp.syncColliders(car, [])
      const back = camp.obstacles?.find(o => o.x === 0 && o.z < -8)
      expect(back?.radius).toBeGreaterThan(2)
      world.forEachCollider(c => {
        if (!c.parent()) {
          expect(c.isEnabled()).toBe(true)
          const p = c.translation()
          expect(camp.obstacles?.some(o => Math.hypot(o.x - p.x, o.z - p.z) < .001 && o.radius > 0)).toBe(true)
        }
      })
      world.step()
      expect(car.translation().z).toBeGreaterThanOrEqual(-7.591)
    } finally { camp.dispose(); world.free() }
  })

  it('defers only occupied pieces on reload, then keeps them solid across the seam for both drivers', () => {
    const { world } = harness(0, false)
    const camp = campSolids(world, { ...site, hearth: { x: 499, y: 0, z: 0 } }, 1000, flat)
    try {
      const car = (x: number, z: number) => {
        const b = world.createRigidBody(RAPIER.RigidBodyDesc.dynamic().setTranslation(x, 1, z))
        world.createCollider(RAPIER.ColliderDesc.cuboid(.55, .55, .9), b)
        return b
      }
      const player = car(499, 12), parked = car(499, -8.58)
      const active = (x: number, z: number) => {
        let touched = false
        world.forEachCollider(c => {
          if (!c.parent() && c.isEnabled() && c.intersectsShape(new RAPIER.Ball(.04), { x, y: 1, z }, upright)) touched = true
        })
        return touched
      }
      camp.syncColliders(player, [parked])
      world.step()
      expect(active(499, -8.58)).toBe(false)
      expect(active(501.42, -7.32)).toBe(true)
      expect(parked.linvel()).toMatchObject({ x: 0, y: 0, z: 0 })
      parked.setTranslation({ x: 499, y: 1, z: -5 }, true)
      camp.syncColliders(player, [parked])
      expect(active(499, -8.58)).toBe(true)
      for (const b of [player, parked]) b.setTranslation({ ...b.translation(), x: -501 }, true)
      camp.syncColliders(player, [parked])
      expect(active(-501, -8.58)).toBe(true)
      expect(active(499, -8.58)).toBe(false)
      camp.dispose()
      expect(world.colliders.len()).toBe(2)
    } finally { world.free() }
  })
})
