/**
 * A root that works as a ramp, or a plant a vehicle is left standing on (issue 1011): every
 * registered vehicle is driven at a root cage and at a standing plant, and must be tilted and lifted
 * no more than a plain upright wall of the same stuff tilts and lifts it, and must end level.
 *
 * Why a wall and not open ground: the Buggy kicks its nose up at any upright wall it meets at speed
 * (#1121), so open ground asks a root to be gentler than a wall can be. A wall is the most a plant
 * that "looks solid" may do to a vehicle; more than that is the plant lifting it.
 *
 * The owner's rule: "If it looks solid and it's taller than the vehicle, it shouldn't just bend
 * over easily." And his bug: a Buggy driven straight through a mangrove's roots.
 *
 * The box hull in tests/world/vegetation-hard-extent-1011.test.ts covers every plant kind. This
 * covers every vehicle, with its real colliders, wheels and throttle. The two plants that ask the
 * most of it get the full drive below, picked by their numbers, never by name: the kind with the
 * most roots, planted as a streamed tree, and the tallest standing kind, planted on its spring.
 * Every other standing kind is met at its trunk, turned so the trunk leans away from the vehicle,
 * which is the way round that makes a ramp of it, from close by and again at full pace. At pace the
 * middle of three approaches counts: measured over 1,584 runs, a plain upright post leaves the Buggy
 * leaning on its tail about once in sixty (#1121), and a ramp does it time after time.
 *
 * Nothing below is a typed speed, distance or angle. Each vehicle first drives its line with
 * nothing on it, which says which way it goes, how fast, how high and how far it reverses. It then
 * meets the plant on three lines: at the trunk, at the outermost root, and through the cage beside
 * the trunk, which is how the owner drove a mangrove. For each line it drives once more into a
 * plain wall standing where the plant stopped it, made of what the plant's own colliders are made
 * of (read from them, not typed here).
 *
 * The history: a real drive on the cage line found what the first form of this test let through. A
 * prop root is a ramp, and a Buggy holding its throttle against one drove up it and stood on its
 * tail at 76 degrees. Its height was honestly earned by its own speed, so a bound on energy passed
 * it. Two things now hold it: wheels and tracks do not take timber for ground (`TIMBER_GROUPS`,
 * physics.ts), and a root collides as upright fins taller than any vehicle (`rootFins`,
 * vegetationContact.ts), so a hull meets a wall and never a ramp or a step. The next real drive
 * then found a Sunscroll, whose trunk leans and thins as it rises: a Buggy reached 95 degrees on it.
 * Trunks are upright posts as high as a vehicle reaches (`trunkPosts`), and every kind is driven at.
 */
import { beforeAll, describe, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import { FIXED_DT, RAPIER, initPhysics } from '../../src/core/physics'
import { Input } from '../../src/core/Input'
import { createVehicle, VEHICLE_KINDS, type VehicleKind } from '../../src/vehicles'
import type { Vehicle } from '../../src/vehicles/Vehicle'
import { type HardShape, mainTrunk } from '../../src/world/terrain/hardParts'
import { hullOf } from '../../src/world/terrain/seaShaft'
import { vegBumperHeight, vegRootReach, vegStandTilt, vegTallHeight, vegetationContact } from '../../src/world/terrain/vegetationContact'
import { VEGETATION_KINDS } from '../../src/world/terrain/vegetationKinds'
import { type Planted, leanOf, plant, strutAt } from '../world/vegetationRig'
import { harness } from './harness'

beforeAll(initPhysics)

const KINDS: VehicleKind[] = VEHICLE_KINDS.map(vehicle => vehicle.kind)
const SETTLE_S = 3, AHEAD_S = 6, BACK_S = 5
/** The end of the hold: by then a vehicle has stopped against the plant or is still on it. */
const ENDING_S = 1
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
  /** The same, and its greatest height, over the last ENDING_S of the throttle being held. */
  endTilt: number
  endHigh: number
  /** How far it had gone a third of the way through the hold: by then a vehicle is at pace. */
  paced: number
  /** The furthest it got from where it began to reverse. */
  retreat: number
  lean: number
  /** The deepest its centre sat inside a hard part, as a share of that part's radius (0 is outside). */
  inside: number
  vehicle: Vehicle
}

interface Stuff { groups: number; friction: number; restitution: number }

/** What a subject's hard parts are made of, read from the colliders the game gives it. */
function stuffOf(subject: Subject): Stuff {
  const world = new RAPIER.World({ x: 0, y: 0, z: 0 })
  const planted = plant(world, subject.shape, subject.how)
  planted.step(world.createRigidBody(RAPIER.RigidBodyDesc.fixed()), FIXED_DT)
  let stuff: Stuff | undefined
  world.forEachCollider(c => { stuff ??= { groups: c.collisionGroups(), friction: c.friction(), restitution: c.restitution() } })
  planted.physics.dispose()
  world.free()
  if (!stuff) throw new Error(`${subject.id}: planted as a ${subject.how} plant, it has no collider to read`)
  return stuff
}

const wallTurn = new THREE.Quaternion(), wallUp = new THREE.Vector3(0, 1, 0)

/**
 * A plain upright wall square across `line`, its face `ahead` metres from `at`. It is as tall as
 * roots collide and taller than every vehicle (the test above holds that), as thick as the hull is
 * long, and wide enough that nothing slides round it within the hold.
 */
function wall(world: RAPIER.World, at: THREE.Vector3, line: THREE.Vector3, ahead: number, thick: number, wide: number, stuff: Stuff): void {
  world.createCollider(RAPIER.ColliderDesc.cuboid(thick, vegRootReach.value, wide)
    .setTranslation(at.x + line.x * (ahead + thick), 0, at.z + line.z * (ahead + thick))
    .setRotation(wallTurn.setFromAxisAngle(wallUp, Math.atan2(-line.z, line.x)))
    .setCollisionGroups(stuff.groups).setFriction(stuff.friction).setRestitution(stuff.restitution))
}

/**
 * Settle a vehicle, drive it full ahead, then full astern. `place` may plant something once the
 * vehicle is at rest and its line is known.
 */
function run(kind: VehicleKind, place?: (world: RAPIER.World, at: THREE.Vector3) => { planted: Planted; shape: HardShape; x: number; z: number } | undefined, astern = true): Run {
  const h = harness()
  const input = new Input(new EventTarget() as unknown as Window)
  ;(h.game as unknown as { input: Input }).input = input
  const vehicle = createVehicle(h.game, h.terrain, kind, new THREE.Vector3(0, 1.5, 0))
  vehicle.isLocal = true
  h.step(vehicle, Math.round(SETTLE_S / FIXED_DT))
  const t0 = vehicle.body.translation()
  const start = new THREE.Vector3(t0.x, t0.y, t0.z)
  const placed = place?.(h.world, start)
  const out: Run = { start, ahead: start.clone(), fastest: 0, fastestAt: '', highest: start.y, tilt: 0, endTilt: 0, endHigh: start.y, paced: 0, retreat: 0, lean: 0, inside: 0, vehicle }
  const turn = new THREE.Vector3()

  const phase = (seconds: number, throttle: number, each?: (p: { x: number; y: number; z: number }, tilt: number, left: number) => void) => {
    const steps = Math.round(seconds / FIXED_DT)
    for (let i = 0; i < steps; i++) {
      Object.assign(input.state, { y: throttle })
      placed?.planted.step(vehicle.body, FIXED_DT)
      h.step(vehicle)
      const p = vehicle.body.translation(), v = vehicle.body.linvel(), q = vehicle.body.rotation()
      expect(Number.isFinite(p.x + p.y + p.z + v.x + v.y + v.z + q.x + q.y + q.z + q.w), `${kind}: a non-finite pose`).toBe(true)
      // Speed over the ground. A fall off a root is its own weight at work, and `highest` bounds the climb.
      const pace = Math.hypot(v.x, v.z)
      if (pace > out.fastest) { out.fastest = pace; out.fastestAt = `${pace.toFixed(2)} m/s over the ground, ${v.y.toFixed(2)} m/s up, at height ${p.y.toFixed(2)} m` }
      const tilt = Math.acos(Math.max(-1, Math.min(1, 1 - 2 * (q.x * q.x + q.z * q.z))))
      out.highest = Math.max(out.highest, p.y)
      out.tilt = Math.max(out.tilt, tilt)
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
      each?.(p, tilt, (steps - 1 - i) * FIXED_DT)
    }
  }

  phase(AHEAD_S, 1, (p, tilt, left) => {
    if (left >= AHEAD_S * 2 / 3) out.paced = Math.hypot(p.x - start.x, p.z - start.z)
    if (left < ENDING_S) { out.endTilt = Math.max(out.endTilt, tilt); out.endHigh = Math.max(out.endHigh, p.y) }
  })
  const a = vehicle.body.translation()
  out.ahead.set(a.x, a.y, a.z)
  if (astern) phase(BACK_S, -1, p => { out.retreat = Math.max(out.retreat, turn.set(p.x - a.x, 0, p.z - a.z).length()) })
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
    // Read inside a test, once: the physics engine is not loaded while the tests are being listed.
    let made: Stuff | undefined
    for (const kind of KINDS) it(`${kind} driven at ${subject.id} (${subject.how}): stopped by it, not thrown, and backs away`, (ctx) => {
      const stuff = made ??= stuffOf(subject)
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
      // what a plain wall does to it, is a vehicle climbing the plant.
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
        // The same line into a plain wall of the plant's own stuff, its face where the plant held the
        // vehicle's nose (no further on than the target itself, for a vehicle that got past it).
        const held = Math.max(0, Math.min(distance, met.ahead.clone().sub(met.start).setY(0).dot(line)))
        const flat = run(kind, (world, at) => { wall(world, at, line, held + hull.halfLength, hull.halfLength, distance, stuff); return undefined })
        // The peak: a plant is no ramp. It tilts and lifts a vehicle no more than that wall does.
        expect(met.highest, `${target.what}: thrown up or climbed it (a plain wall there: ${flat.highest.toFixed(2)} m)`).toBeLessThanOrEqual(flat.highest + hull.halfHeight)
        expect(met.tilt, `${target.what}: reared up or tipped over on it (a plain wall there: ${flat.tilt.toFixed(2)} rad)`).toBeLessThanOrEqual(flat.tilt + pitchRoom)
        // The ending: nothing is left standing on it. Still holding its throttle, it is about as low and as level as on open ground.
        expect(met.endHigh, `${target.what}: left up on it at the end of the hold`).toBeLessThanOrEqual(free.highest + hull.halfHeight)
        expect(met.endTilt, `${target.what}: left tilted on it at the end of the hold`).toBeLessThanOrEqual(free.tilt + pitchRoom)
        if (subject.how === 'spring') expect(met.lean, `${target.what}: a standing plant folded`).toBeLessThanOrEqual(vegStandTilt.value + 0.02)
        // It can always back away: reversing moves it, as it does on open ground.
        expect(met.retreat, `${target.what}: trapped`).toBeGreaterThanOrEqual(Math.min(1, free.retreat * 0.5))
      }
    }, 60_000)
  }

  // One test a vehicle over every standing kind, so a kind drawn tomorrow is driven at without an edit.
  for (const kind of KINDS) it(`${kind} driven at the trunk of every standing kind: it is no ramp, and nothing is left up on it`, (ctx) => {
    const free = run(kind, undefined, false)
    const line = free.ahead.clone().sub(free.start).setY(0)
    const reach = line.length()
    const hull = hullOf(free.vehicle.body)
    if (reach < 2 * (hull.halfLength + RUN_UP)) return ctx.skip()
    line.divideScalar(reach)
    const pitchRoom = Math.atan2(hull.halfHeight, hull.halfLength)
    const bumper = vegBumperHeight.value
    const stuff = stuffOf(plants[0])
    const near = run(kind, (world, at) => { wall(world, at, line, hull.halfLength + RUN_UP, hull.halfLength, reach, stuff); return undefined }, false)
    const faults: string[] = []
    let met = 0
    for (const candidate of VEGETATION_KINDS) {
      const shape = candidate.hard(), trunk = mainTrunk(shape)
      if (!trunk || vegetationContact(shape, 1, 1).cls !== 'standing') continue
      const foot = strutAt(trunk, bumper), top = strutAt(trunk, Math.min(vegRootReach.value, shape.height)) ?? foot
      if (!foot || !top) continue
      met++
      // Turned so that the trunk leans the way the vehicle is going, its foot on the vehicle's line.
      const yaw = Math.atan2(-line.z, line.x) - Math.atan2(-(top.z - foot.z), top.x - foot.x)
      const fx = foot.x * Math.cos(yaw) + foot.z * Math.sin(yaw), fz = -foot.x * Math.sin(yaw) + foot.z * Math.cos(yaw)
      const meet = (gap: number) => {
        const ahead = hull.halfLength + foot.r + gap
        return run(kind, (world, from) => {
          const x = from.x + line.x * ahead - fx, z = from.z + line.z * ahead - fz
          return { planted: plant(world, shape, 'static', x, z, yaw), shape: { struts: [], height: 0 }, x, z }
        }, false)
      }
      const say = (what: string, got: number, room: number) => { if (got > room) faults.push(`${candidate.id} ${what} ${got.toFixed(2)}, allowed ${room.toFixed(2)}`) }
      const close = meet(RUN_UP)
      // From close by, no more than a plain wall does, and level at the end.
      say('close by: lifted it, metres', close.highest, near.highest + hull.halfHeight)
      say('close by: tilted it, radians', close.tilt, near.tilt + pitchRoom)
      say('close by: left it up, metres', close.endHigh, free.highest + hull.halfHeight)
      say('close by: left it tilted, radians', close.endTilt, free.tilt + pitchRoom)
      // At pace the Buggy kicks up off any upright thing (#1121), so there only the ending is held.
      const fast = [0.8, 1, 1.2].map(share => meet(free.paced * share))
      const middle = (of: (r: Run) => number) => fast.map(of).sort((a, b) => a - b)[1]
      say('at pace: left it up, metres', middle(r => r.endHigh), free.highest + hull.halfHeight)
      say('at pace: left it tilted, radians', middle(r => r.endTilt), free.tilt + pitchRoom)
    }
    expect(met, 'standing kinds driven at').toBeGreaterThan(0)
    expect(faults).toEqual([])
  }, 60_000)
})
