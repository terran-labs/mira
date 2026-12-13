/**
 * Flexible sea plant shafts (issue 417), what must stay true: a shaft bends where it is
 * touched, at mid height and near its top, in a curve with no kink and nothing non-finite; a
 * vehicle brushing one is pushed off it softly and slowed, never lifted, never sped up and
 * never held; and a plant that is not drawn does not touch.
 */
import { describe, expect, it } from 'vitest'
import {
  SHAFT_DRAG_MOST, SHAFT_EASE_SPEED, SHAFT_KINDS, SHAFT_PUSH_MOST, SHAFT_TIP_KEEPS, SHAFT_TOUCH_LEAST, SeaShafts, type SeaShaft, type ShaftKind,
  hullOf, shaftBend, shaftContact, shaftPush, shaftReach,
} from '../../src/world/terrain/seaShaft'
import { waterShaftContact } from '../../shared/previewParams'
import { KELP_FOOT_TOP } from '../../src/world/terrain/kelpFoot'
import { SeaWake } from '../../src/world/terrain/seaWake'

const KINDS = Object.keys(SHAFT_KINDS) as ShaftKind[]

/** A vehicle for the grid's step: one round chassis, moved by the impulses it is given. */
function vehicle(x: number, y: number, z: number, vx: number, vy: number, vz: number, radius = 0.9, mass = 600) {
  const p = { x, y, z }, v = { x: vx, y: vy, z: vz }
  const collider = {
    isSensor: () => false,
    projectPoint(point: { x: number; y: number; z: number }) {
      const dx = point.x - p.x, dy = point.y - p.y, dz = point.z - p.z, d = Math.hypot(dx, dy, dz)
      const inside = d < radius, k = d > 1e-9 ? radius / d : 0
      return { point: { x: p.x + dx * k, y: p.y + dy * k, z: p.z + dz * k }, isInside: inside }
    },
  }
  let impulses = 0
  let point: { x: number; y: number; z: number } | undefined
  const body = {
    translation: () => p, linvel: () => v, mass: () => mass, isDynamic: () => true, numColliders: () => 1, collider: () => collider,
    applyImpulse(j: { x: number; y: number; z: number }) { v.x += j.x / mass; v.y += j.y / mass; v.z += j.z / mass; impulses++ },
    applyImpulseAtPoint(j: { x: number; y: number; z: number }, at: { x: number; y: number; z: number }) {
      point = { ...at }
      this.applyImpulse(j)
    },
  }
  return { body: body as never, p, v, move(dt: number) { p.x += v.x * dt; p.y += v.y * dt; p.z += v.z * dt }, get impulses() { return impulses }, get point() { return point } }
}
const kelp = (over: Partial<SeaShaft> = {}): SeaShaft => ({ x: 0, y: -20, z: 0, height: 12, scale: 1.2, kind: 'kelp', from: 0.1, ...over })

describe('flexible sea plant shafts', () => {
  it('is on in production and beta, as a world setting', () => {
    expect(waterShaftContact.def.default).toBe(1)
    expect(waterShaftContact.def.betaDefault).toBeUndefined()
    expect(waterShaftContact.def.scope).toBe('world')
  })

  it('bends a shaft in one smooth curve at a mid or an upper touch', () => {
    for (const at of [0.2, 0.5, 0.9, 1]) {
      expect(shaftBend(0, at)).toBe(0)
      // Upright where it leaves the bed: no slope at the root.
      expect(shaftBend(0.001, at)).toBeLessThan(0.001)
      expect(shaftBend(at, at)).toBeCloseTo(1, 9)
      expect(shaftBend(1, at)).toBeCloseTo(at >= 1 ? 1 : SHAFT_TIP_KEEPS, 9)
      // No kink and no jump anywhere up the shaft, and it never swings past the push or back through the root.
      let last = 0
      for (let i = 1; i <= 400; i++) {
        const u = i / 400, bend = shaftBend(u, at)
        expect(bend).toBeGreaterThanOrEqual(0)
        expect(bend).toBeLessThanOrEqual(1 + 1e-9)
        expect(Math.abs(bend - last)).toBeLessThan(0.03)
        if (u <= at) expect(bend).toBeGreaterThanOrEqual(last - 1e-9)
        last = bend
      }
    }
    // Below the touch the shaft has moved less than at it: a touch high up leaves the foot standing.
    expect(shaftBend(0.2, 0.9)).toBeLessThan(0.15)
    expect(shaftBend(0.45, 0.9)).toBeGreaterThan(0.4)
    // A touch at the bed still has length to curve in.
    expect(shaftBend(SHAFT_TOUCH_LEAST, 0)).toBeCloseTo(1, 9)
    // Nothing not finite comes out, whatever goes in.
    for (const u of [NaN, Infinity, -Infinity, -3, 7]) for (const at of [NaN, Infinity, -1, 0, 0.5, 9]) {
      expect(Number.isFinite(shaftBend(u, at))).toBe(true)
      expect(Number.isFinite(shaftPush(u, at))).toBe(true)
    }
    // A taller plant and a higher touch move further.
    expect(shaftPush(14, 0.9)).toBeGreaterThan(shaftPush(4, 0.9))
    expect(shaftPush(14, 0.9)).toBeGreaterThan(shaftPush(14, 0.3))
  })

  it('pushes a vehicle out of a shaft at mid and upper height, softer the higher it is', () => {
    const dt = 1 / 60
    for (const kind of KINDS) {
      const root = shaftContact(kind, 0.05, 0.3, 0.5, 1, 0, 0, 0, 0, dt, 1, { x: 0, y: 0, z: 0 }).x
      const mid = shaftContact(kind, 0.5, 0.3, 0.5, 1, 0, 0, 0, 0, dt, 1, { x: 0, y: 0, z: 0 }).x
      const top = shaftContact(kind, 0.95, 0.3, 0.5, 1, 0, 0, 0, 0, dt, 1, { x: 0, y: 0, z: 0 }).x
      // Out of the shaft at every height, and there is a push at the top: the upper shaft is not a ghost.
      expect(top).toBeGreaterThan(0)
      expect(mid).toBeGreaterThan(top)
      expect(root).toBeGreaterThan(mid)
      // Gentle: never more than the most, at any depth or strength.
      for (const depth of [0.01, 0.4, 5, 500]) for (const strength of [0.5, 1, 2, 50]) {
        const f = shaftContact(kind, 0, depth, 0.5, 0, 1, 0, 0, 0, dt, strength)
        expect(Math.hypot(f.x, f.z)).toBeLessThanOrEqual(SHAFT_PUSH_MOST * 2 * dt + 1e-12)
        expect(Math.hypot(f.x, f.z)).toBeLessThanOrEqual(SHAFT_EASE_SPEED + 1e-12)
      }
    }
    // A reach that widens up a kelp's shaft, where its blades are.
    expect(shaftReach(kelp(), 0.9)).toBeGreaterThan(shaftReach(kelp(), 0.1))
  })

  it('never lifts, never speeds up and never returns anything not finite', () => {
    const dt = 1 / 60
    for (const kind of KINDS) for (const u of [0, 0.5, 0.9, 1]) for (let a = 0; a < 16; a++) for (let b = 0; b < 16; b++) {
      const n = (a / 16) * Math.PI * 2, w = (b / 16) * Math.PI * 2
      for (const speed of [0, 0.5, 8, 40]) for (const vy of [-6, 0, 6]) {
        const vx = Math.cos(w) * speed, vz = Math.sin(w) * speed
        const f = shaftContact(kind, u, 0.35, 0.5, Math.cos(n), Math.sin(n), vx, vy, vz, dt, 1)
        expect(Number.isFinite(f.x + f.y + f.z)).toBe(true)
        // Up and down it only slows: no lift out of a plant and no pull into the bed.
        expect(f.y * vy).toBeLessThanOrEqual(0)
        expect(Math.abs(f.y)).toBeLessThanOrEqual(Math.abs(vy) * SHAFT_DRAG_MOST + 1e-12)
        // It is never left faster than it was, past walking pace.
        expect(Math.hypot(vx + f.x, vz + f.z)).toBeLessThanOrEqual(Math.max(speed, SHAFT_EASE_SPEED) + 1e-9)
      }
    }
    // Broken input: nothing, not a non-finite force.
    for (const bad of [NaN, Infinity, -Infinity]) {
      for (const args of [[bad, 0.3, 0.5, 1, 0, 1, 0, 1], [0.5, bad, 0.5, 1, 0, 1, 0, 1], [0.5, 0.3, bad, 1, 0, 1, 0, 1], [0.5, 0.3, 0.5, bad, 0, 1, 0, 1], [0.5, 0.3, 0.5, 1, 0, bad, 0, 1], [0.5, 0.3, 0.5, 1, 0, 1, bad, 1]] as const) {
        const [u, depth, reach, nx, nz, vx, vy, vz] = args
        expect(shaftContact('kelp', u, depth, reach, nx, nz, vx, vy, vz, 1 / 60, 1)).toEqual({ x: 0, y: 0, z: 0 })
      }
      expect(shaftContact('kelp', 0.5, 0.3, 0.5, 1, 0, 1, 0, 1, bad, 1)).toEqual({ x: 0, y: 0, z: 0 })
      expect(shaftContact('kelp', 0.5, 0.3, 0.5, 1, 0, 1, 0, 1, 1 / 60, bad)).toEqual({ x: 0, y: 0, z: 0 })
    }
    // No touch, no force: outside the shaft, or with the setting at 0.
    expect(shaftContact('kelp', 0.5, 0, 0.5, 1, 0, 3, 0, 0, 1 / 60, 1)).toEqual({ x: 0, y: 0, z: 0 })
    expect(shaftContact('kelp', 0.5, 0.3, 0.5, 1, 0, 3, 0, 0, 1 / 60, 0)).toEqual({ x: 0, y: 0, z: 0 })
  })

  // A submarine, a jet and a buggy brushing a tall kelp at its middle and near its top.
  for (const [name, height, speed] of [['mid shaft', 0.5, 7], ['upper shaft', 0.9, 7], ['upper shaft, fast', 0.92, 22], ['mid shaft, crawling', 0.5, 0.6]] as const) {
    it(`lets a vehicle through a kelp at its ${name}, slowed and turned a little, never held`, () => {
      const shafts = new SeaShafts(2048)
      const plant = kelp()
      shafts.add(plant)
      // Offset a little from the axis, so it is a brush and not a dead-centre hit.
      const car = vehicle(-6, plant.y + plant.height * height, 0.25, speed, 0, 0)
      const dt = 1 / 60
      let touchedSteps = 0, fastest: number = speed, mostTurn = 0
      for (let i = 0; i < 60 * 40 && car.p.x < 6; i++) {
        const before = Math.hypot(car.v.x, car.v.z)
        if (shafts.step(car.body, dt, 1, 1)) touchedSteps++
        const after = Math.hypot(car.v.x, car.v.z)
        // A step among the shafts never adds speed, past the walking pace it may ease a slow vehicle to.
        expect(after).toBeLessThanOrEqual(Math.max(before, SHAFT_EASE_SPEED) + 1e-9)
        fastest = Math.max(fastest, after)
        mostTurn = Math.max(mostTurn, Math.abs(car.v.z))
        expect(Number.isFinite(car.p.x + car.p.z + car.v.x + car.v.y + car.v.z)).toBe(true)
        car.move(dt)
      }
      // It touched, it came out the far side, and it was not thrown: no lift, a small turn aside, most of its speed kept.
      expect(touchedSteps).toBeGreaterThan(0)
      if (speed < 2) {
        // A drifting vehicle with no thrust may be slowed to a stop in the plant and eased out of it: it is not held.
        expect(Math.hypot(car.p.x, car.p.z)).toBeGreaterThan(shaftReach(plant, height))
        return
      }
      // It was never turned back the way it came: a plant parts, it does not bounce.
      expect(car.v.x).toBeGreaterThan(0)
      expect(car.p.x).toBeGreaterThanOrEqual(6)
      expect(car.v.y).toBe(0)
      expect(car.p.y).toBe(plant.y + plant.height * height)
      expect(fastest).toBeLessThanOrEqual(Math.max(speed, SHAFT_EASE_SPEED) + 1e-9)
      expect(mostTurn).toBeGreaterThan(0)
      expect(mostTurn).toBeLessThan(Math.max(SHAFT_EASE_SPEED, speed * 0.35) + 1e-9)
      expect(Math.hypot(car.v.x, car.v.z)).toBeGreaterThan(speed * 0.5)
    })
  }

  it('lets a vehicle at rest inside a shaft drift out, and holds nothing still', () => {
    for (const kind of KINDS) {
      const shafts = new SeaShafts(2048)
      const plant = kelp({ kind, height: kind === 'kelp' ? 12 : 3, scale: 1.2 })
      shafts.add(plant)
      const car = vehicle(0.05, plant.y + plant.height * 0.6, 0.02, 0, 0, 0)
      const dt = 1 / 60
      for (let i = 0; i < 60 * 20; i++) { shafts.step(car.body, dt, 1, 1); car.move(dt) }
      // Out of the shaft and at walking pace or less: eased out, not fired out.
      const away = Math.hypot(car.p.x, car.p.z)
      expect(away).toBeGreaterThan(shaftReach(plant, 0.6))
      expect(Math.hypot(car.v.x, car.v.z)).toBeLessThanOrEqual(SHAFT_EASE_SPEED + 1e-9)
      expect(car.v.y).toBe(0)
    }
  })

  it('touches only plants that are drawn, within their height, round the world\'s edge too', () => {
    const shafts = new SeaShafts(2048)
    shafts.add(kelp({ from: 0.6 }))
    const dt = 1 / 60
    const at = (y: number, density: number, strength = 1) => { const car = vehicle(0, y, 0.3, 3, 0, 0); return shafts.step(car.body, dt, strength, density) }
    expect(at(-14, 1)).toBe(1)
    // Seabed life drawn thinner than this plant's share: it is not there.
    expect(at(-14, 0.5)).toBe(0)
    // The setting at 0: the sea as shipped, nothing from the shafts.
    expect(at(-14, 1, 0)).toBe(0)
    // Well over its top, and under the bed: no touch.
    expect(at(-8 + 4, 1)).toBe(0)
    expect(at(-30, 1)).toBe(0)
    // Just over the top the chassis still brushes the tip.
    expect(at(-8 + 0.4, 1)).toBe(1)
    // A plant at the tile's edge touches a vehicle just across it.
    const edge = new SeaShafts(2048)
    edge.add(kelp({ x: 1023.9, z: 10 }))
    const car = vehicle(-1023.8, -14, 10.3, 0, 0, 3)
    expect(edge.step(car.body, dt, 1, 1)).toBe(1)
    // Broken plants are not kept.
    const none = new SeaShafts(2048)
    none.add(kelp({ height: NaN })); none.add(kelp({ x: Infinity })); none.add(kelp({ height: 0 }))
    expect(none.count).toBe(0)
  })

  it('couples a rooted kelp brush to the hull contact and releases back into the wake', () => {
    const shafts = new SeaShafts(2048), wake = new SeaWake(), plant = kelp()
    const dt = 1 / 60
    const move = () => wake.update(dt, 0, 0, [], 0)
    move()
    shafts.add(plant)
    const belowFoot = vehicle(0, plant.y, 0, 3, 0, 0)
    const nearMiss = vehicle(-2, plant.y + plant.height * 0.7, 0, 0, 0, 1)
    const touch = wake.contact.bind(wake)
    expect(shafts.step(belowFoot.body, dt, 1, 1, true, touch)).toBe(0)
    expect(shafts.step(nearMiss.body, dt, 1, 1, true, touch)).toBe(0)
    move()
    expect(wake.hasActive).toBe(false)

    const rubbing = vehicle(-1, plant.y + plant.height * 0.7, 0.3, 0, 0, 1)
    for (let i = 0; i < 60; i++) {
      expect(shafts.step(rubbing.body, dt, 1, 1, true, touch)).toBe(1)
      move()
    }
    expect(rubbing.point).toBeDefined()
    const point = rubbing.point!
    expect(Math.hypot(point.x - rubbing.p.x, point.y - rubbing.p.y, point.z - rubbing.p.z)).toBeCloseTo(0.9)
    expect(wake.touchAt(0, 0)).toBeGreaterThan(plant.y + plant.height * KELP_FOOT_TOP)
    expect(wake.leanAt(0, 0).x).toBeGreaterThan(0)
    move()
    expect(wake.hasActive).toBe(true)
    for (let i = 0; i < 60 * 20; i++) move()
    expect(wake.hasActive).toBe(false)
    wake.dispose()
  })
})

// Issue 465: a hull is as tall and as long as it is, and a meadow is felt.
describe('a whole hull among the plants', () => {
  it('measures a hull from its colliders, and calls one it cannot measure ordinary', () => {
    const box = (hx: number, hy: number, hz: number) => ({
      translation: () => ({ x: 5, y: 2, z: -3 }), rotation: () => ({ x: 0, y: 0, z: 0, w: 1 }), numColliders: () => 1,
      collider: () => ({ isSensor: () => false, shape: { halfExtents: { x: hx, y: hy, z: hz } }, translation: () => ({ x: 5, y: 2, z: -3 }), rotation: () => ({ x: 0, y: 0, z: 0, w: 1 }) }),
    })
    const truck = hullOf(box(1.1, 0.9, 2.9) as never)
    expect(truck.halfLength).toBeCloseTo(2.9); expect(truck.halfWidth).toBeCloseTo(1.1); expect(truck.halfHeight).toBeCloseTo(0.9)
    const broken = hullOf(box(NaN, 1, 1) as never)
    expect(Number.isFinite(broken.halfLength + broken.halfWidth + broken.halfHeight)).toBe(true)
    const none = hullOf({ numColliders: () => 0, translation: () => ({ x: 0, y: 0, z: 0 }), rotation: () => ({ x: 0, y: 0, z: 0, w: 1 }) } as never)
    expect(none.halfWidth).toBeGreaterThan(0.5)
  })

  it('a meadow slows a hull down in it, a little, and never one above it; it never speeds one up or lifts it', () => {
    const shafts = new SeaShafts(2048)
    for (let i = 0; i < 80; i++) shafts.addMeadow(i % 9, -20, Math.floor(i / 9), 1)
    const dt = 1 / 60
    const low = vehicle(4, -18.6, 4, 6, -1, 2), high = vehicle(4, -12, 4, 6, -1, 2)
    const before = Math.hypot(low.v.x, low.v.y, low.v.z)
    for (let i = 0; i < 120; i++) shafts.step(low.body, dt, 1, 1)
    const after = Math.hypot(low.v.x, low.v.y, low.v.z)
    expect(after).toBeLessThan(before)
    // Gentle: two seconds in a full meadow leave it most of its speed.
    expect(after).toBeGreaterThan(before * 0.3)
    // The same direction: a drag does not turn a vehicle or lift it.
    expect(low.v.x).toBeGreaterThan(0); expect(low.v.z).toBeGreaterThan(0); expect(low.v.y).toBeLessThanOrEqual(0)
    expect(shafts.step(high.body, dt, 1, 1)).toBe(0)
    expect(high.v.x).toBe(6)
    // Not drawn, or the setting off: not there.
    expect(shafts.meadowDrag(4, -19.5, 4, dt, 1, 0)).toBe(0)
    expect(shafts.meadowDrag(4, -19.5, 4, dt, 0, 1)).toBe(0)
    expect(shafts.meadowDrag(4, NaN, 4, dt, 1, 1)).toBe(0)
  })
})
