/**
 * Every registered vehicle against a root cage and a standing plant (issue 1011).
 *
 * The owner's rule: "If it looks solid and it's taller than the vehicle, it shouldn't just bend
 * over easily." And his bug: a Buggy driven straight through a mangrove's roots.
 *
 * The box hull in tests/world/vegetation-hard-extent-1011.test.ts covers every plant kind. This
 * covers every vehicle, with its real colliders, wheels and throttle, against the two plants that
 * ask the most of it. They are picked by their numbers, never by name: the kind with the most
 * roots, planted as a streamed tree, and the tallest standing kind, planted on its spring.
 *
 * Each vehicle first drives the same line with no plant on it. That run says which way it goes,
 * how fast and how high, how far it pitches and how far it reverses, so nothing below is a typed
 * speed, distance or angle.
 *
 * It is driven at the trunk, at the outermost root, and on a line through the cage beside the
 * trunk, which is how the owner drove a mangrove. A real drive on that line found what an earlier
 * form of this test let through: a prop root is a ramp, and a Buggy holding its throttle against
 * one drove up it and stood on its tail at 76 degrees. Its height was honestly earned by its own
 * speed, so a bound on energy passed it. The bound here is on what the driver saw: a vehicle
 * pushing at a plant stays about as level and as low as it does on open ground.
 *
 * Two things hold it: wheels and tracks do not take timber for ground (`TIMBER_GROUPS`,
 * physics.ts), and a root collides as upright fins taller than any vehicle (`rootFins`,
 * vegetationContact.ts), so a hull meets a wall and never a ramp or a step.
 */
import { beforeAll, describe, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import { FIXED_DT, initPhysics } from '../../src/core/physics'
import { Input } from '../../src/core/Input'
import { createVehicle, VEHICLE_KINDS, type VehicleKind } from '../../src/vehicles'
import type { Vehicle } from '../../src/vehicles/Vehicle'
import { type HardShape, mainTrunk } from '../../src/world/terrain/hardParts'
import { hullOf } from '../../src/world/terrain/seaShaft'
import { vegStandTilt, vegTallHeight, vegetationContact } from '../../src/world/terrain/vegetationContact'
import { VEGETATION_KINDS } from '../../src/world/terrain/vegetationKinds'
import { type Planted, leanOf, plant, strutAt } from '../world/vegetationRig'
import { harness } from './harness'

beforeAll(initPhysics)

const KINDS: VehicleKind[] = VEHICLE_KINDS.map(vehicle => vehicle.kind)
const SETTLE_S = 3, AHEAD_S = 6, BACK_S = 5
/** The run-up before the plant, metres past the hull's own length. */
const RUN_UP = 3

interface Subject { id: string; shape: HardShape; how: 'static' | 'spring' }

/** The two plants that ask the most of a vehicle, picked from the registry by their numbers. */
function subjects(): Subject[] {
  let cage: Subject | undefined, roots = 0, stander: Subject | undefined, tallest = 0
  for (const kind of VEGETATION_KINDS) {
    const shape = kind.hard()
    if (!mainTrunk(shape)) continue
    const contact = vegetationContact(shape, 1, 1)
    if (contact.cls === 'soft') continue
    const count = shape.struts.filter(s => s.role === 'root').length
    if (count > roots) { roots = count; cage = { id: kind.id, shape, how: 'static' } }
    if (contact.cls === 'standing' && shape.height > tallest) { tallest = shape.height; stander = { id: kind.id, shape, how: 'spring' } }
  }
  return [cage, stander].filter((s): s is Subject => !!s)
}

interface Run {
  /** Where it stood before the throttle opened. */
  start: THREE.Vector3
  /** Where it was when the throttle closed. */
  ahead: THREE.Vector3
  /** The fastest it went over the ground, metres a second, and the moment it did. */
  fastest: number
  fastestAt: string
  highest: number
  /** The furthest its up axis leaned from vertical, radians. */
  tilt: number
  /** The furthest it got from where it began to reverse. */
  retreat: number
  lean: number
  /** The deepest its centre sat inside a hard part, as a share of that part's radius (0 is outside). */
  inside: number
  vehicle: Vehicle
}

/**
 * Settle a vehicle, drive it full ahead, then full astern. `place` may plant something once the
 * vehicle is at rest and its line is known.
 */
function run(kind: VehicleKind, place?: (world: Parameters<typeof plant>[0], at: THREE.Vector3) => { planted: Planted; shape: HardShape; x: number; z: number }): Run {
  const h = harness()
  const input = new Input(new EventTarget() as unknown as Window)
  ;(h.game as unknown as { input: Input }).input = input
  const vehicle = createVehicle(h.game, h.terrain, kind, new THREE.Vector3(0, 1.5, 0))
  vehicle.isLocal = true
  h.step(vehicle, Math.round(SETTLE_S / FIXED_DT))
  const t0 = vehicle.body.translation()
  const start = new THREE.Vector3(t0.x, t0.y, t0.z)
  const placed = place?.(h.world, start)
  const out: Run = { start, ahead: start.clone(), fastest: 0, fastestAt: '', highest: start.y, tilt: 0, retreat: 0, lean: 0, inside: 0, vehicle }
  const turn = new THREE.Vector3()

  const phase = (seconds: number, throttle: number, each?: (p: { x: number; y: number; z: number }) => void) => {
    for (let i = 0; i < Math.round(seconds / FIXED_DT); i++) {
      Object.assign(input.state, { y: throttle })
      placed?.planted.step(vehicle.body, FIXED_DT)
      h.step(vehicle)
      const p = vehicle.body.translation(), v = vehicle.body.linvel(), q = vehicle.body.rotation()
      expect(Number.isFinite(p.x + p.y + p.z + v.x + v.y + v.z + q.x + q.y + q.z + q.w), `${kind}: a non-finite pose`).toBe(true)
      // Speed over the ground. A fall off a root is its own weight at work, and `highest` bounds the climb.
      const pace = Math.hypot(v.x, v.z)
      if (pace > out.fastest) { out.fastest = pace; out.fastestAt = `${pace.toFixed(2)} m/s over the ground, ${v.y.toFixed(2)} m/s up, at height ${p.y.toFixed(2)} m` }
      out.highest = Math.max(out.highest, p.y)
      out.tilt = Math.max(out.tilt, Math.acos(Math.max(-1, Math.min(1, 1 - 2 * (q.x * q.x + q.z * q.z)))))
      if (placed) {
        out.lean = Math.max(out.lean, leanOf(placed.planted.tilt))
        // Its centre is never inside a trunk or root at the centre's own height.
        for (const strut of placed.shape.struts) {
          const at = strutAt(strut, p.y)
          if (!at || at.r <= 0) continue
          const gap = Math.hypot(p.x - (placed.x + at.x), p.z - (placed.z + at.z))
          out.inside = Math.max(out.inside, 1 - gap / at.r)
        }
      }
      each?.(p)
    }
  }

  phase(AHEAD_S, 1)
  const a = vehicle.body.translation()
  out.ahead.set(a.x, a.y, a.z)
  phase(BACK_S, -1, p => { out.retreat = Math.max(out.retreat, turn.set(p.x - a.x, 0, p.z - a.z).length()) })
  placed?.planted.physics.dispose()
  return out
}

describe('every vehicle meets a solid plant as a solid thing (#1011)', () => {
  const plants = subjects()

  it('finds a root cage and a standing plant to drive at', () => {
    expect(plants.map(s => s.how).sort()).toEqual(['spring', 'static'])
  })

  it.each(KINDS)('%s at rest is shorter than the height above which a solid plant never folds', (kind) => {
    const h = harness()
    const vehicle = createVehicle(h.game, h.terrain, kind, new THREE.Vector3(0, 1.5, 0))
    h.step(vehicle, Math.round(SETTLE_S / FIXED_DT))
    // "Taller than the vehicle" is the owner's line between a plant that may lie down and one that stands.
    expect(vehicle.body.translation().y + hullOf(vehicle.body).halfHeight).toBeLessThanOrEqual(vegTallHeight.value)
  })

  for (const subject of plants) {
    for (const kind of KINDS) it(`${kind} driven at ${subject.id} (${subject.how}): stopped by it, not thrown, and backs away`, (ctx) => {
      const free = run(kind)
      const line = free.ahead.clone().sub(free.start).setY(0)
      const reach = line.length()
      const hull = hullOf(free.vehicle.body)
      const trunk = mainTrunk(subject.shape)!
      // The trunk where this vehicle's centre meets it, and the outermost root that crosses that height.
      const targets = [{ ...(strutAt(trunk, free.start.y) ?? { x: trunk.points[0], z: trunk.points[2], r: trunk.points[3] }), what: 'trunk' }]
      let far = 0
      for (const strut of subject.shape.struts) {
        if (strut.role !== 'root') continue
        const at = strutAt(strut, free.start.y)
        if (at && Math.hypot(at.x, at.z) > far) { far = Math.hypot(at.x, at.z); targets[1] = { ...at, what: 'outermost root' } }
      }
      const footprint = Math.max(...targets.map(t => Math.hypot(t.x, t.z) + t.r))
      const distance = hull.halfLength + RUN_UP + footprint
      // A vehicle that does not drive that far on open ground under throttle alone (a jet waiting to fly) has no line to test.
      if (reach < distance + footprint + hull.halfLength) return ctx.skip()
      line.divideScalar(reach)
      // Through the cage beside the trunk: the line passes the trunk at half the reach of its roots.
      if (far > 0) targets.push({ x: -line.z * far * 0.5, z: line.x * far * 0.5, r: 0, what: 'through the cage' })
      // Standing its nose on something half its own height: more pitch or more height than that, beyond
      // what the open run shows, is a vehicle climbing the plant.
      const pitchRoom = Math.atan2(hull.halfHeight, hull.halfLength)

      for (const target of targets) {
        const met = run(kind, (world, at) => {
          // The plant stands so that the target lies on the vehicle's own line, `distance` ahead of it.
          const x = at.x + line.x * distance - target.x, z = at.z + line.z * distance - target.z
          return { planted: plant(world, subject.shape, subject.how, x, z), shape: subject.shape, x, z }
        })
        // Stopped or turned aside: its centre never sat inside a trunk or a root.
        expect(met.inside, `${target.what}: drove through a hard part`).toBeLessThanOrEqual(0.25)
        // No energy from a plant: no faster than the open run.
        expect(met.fastest, `${target.what}: sped up on contact (${met.fastestAt}; open ground ${free.fastestAt})`).toBeLessThanOrEqual(free.fastest + 1)
        // Nor is it thrown or does it climb the plant: it stays about as low and as level as on open ground.
        expect(met.highest, `${target.what}: thrown up or climbed it`).toBeLessThanOrEqual(free.highest + hull.halfHeight)
        expect(met.tilt, `${target.what}: reared up or tipped over on it`).toBeLessThanOrEqual(free.tilt + pitchRoom)
        if (subject.how === 'spring') expect(met.lean, `${target.what}: a standing plant folded`).toBeLessThanOrEqual(vegStandTilt.value + 0.02)
        // It can always back away: reversing moves it, as it does on open ground.
        expect(met.retreat, `${target.what}: trapped`).toBeGreaterThanOrEqual(Math.min(1, free.retreat * 0.5))
      }
    }, 60_000)
  }
})
