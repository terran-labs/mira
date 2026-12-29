/**
 * Ground animals (issue #762): a visit. A standing animal that has noticed a patient person
 * walks a few steps toward them, stands and looks, then ambles back to the spot it left and
 * turns to face the way it was facing, all before its group moves on.
 *
 * A visit is a pure function of a few numbers: which animal, when it starts on the room clock,
 * and the point it walks to. Any client given the same numbers and the same world builds the
 * same paths and draws the same footfalls, which is what will let a room agree on a visit by
 * sending those numbers alone. It ends on the exact seat it began on, so the shared round
 * carries on as if nothing had happened.
 *
 * It is curiosity, never alarm: the animal walks at its ordinary pace, stops well short of the
 * person and is in no hurry to leave. Nothing here can make an animal run.
 */
import { drain } from '../../core/sliced'
import { bodiesOverlap, legDistance, legOn, sideTrip, turnOnSpot, type CreatureGroup, type CreatureLeg, type CreaturePath, type MemberSpec } from './plan'
import {
  ASIDE_WALK, ASIDE_WALK_PER_SCALE, CREATURE_ASIDE, CREATURE_TRIP_LIMITS, CREATURE_VISIT, VISIT_FAR, VISIT_KEEPS, VISIT_NEAR,
} from '../../../shared/creatureEvents'
import { pathSeat, roundStep, seatOnPath, settlePose, standPose, walkPose, type CreatureGround, type CreaturePose, type CreatureSeat, type CreatureStep } from './pose'

export interface CreatureVisit {
  member: number
  /** The room's start time and the time it is back on its seat. */
  start: number
  end: number
  /** A few extra seconds on the original prints while a companion passes. */
  delay?: number
  /** Where it stood, where it walks to, and where it faces when it comes back. */
  home: CreatureSeat
  far: CreatureSeat
  returned: CreatureSeat
  out: CreatureLeg
  /** Seconds it stands looking. */
  hold: number
  back: CreatureLeg
  /** The turn that brings it round to its old heading, when it needs one. */
  face?: CreatureLeg
  /** Whether it looks at the person it walked toward. An animal stepping aside does not. */
  gaze: boolean
  /** The seat of its round it ends on, when that is not `home`: its group has moved on (makeWay.ts). */
  rejoin?: CreatureSeat
  /** A step to finish first, including turning in place before walking out. */
  halt?: CreatureStep
  /** The trip this one broke off, which is what it was doing until `start`. */
  prior?: CreatureVisit
  /** First departure in this chain, retained after the prior motion is released. */
  chainStart?: number
}

// How close a visiting animal comes to the person it is curious about, and the nearest and
// furthest a person may stand for it to come over: shared with the room, which checks them.
export { VISIT_FAR, VISIT_KEEPS, VISIT_NEAR }

export interface VisitOptions {
  near?: number
  far?: number
  keeps?: number
  maxWalk?: number
  rest?: number
  least?: number
}

const span = (leg: CreatureLeg) => leg.pre + leg.move + leg.post
const quarter = (v: number) => Math.round(v * 4) / 4

/**
 * How long each kind of trip stands at its far end (up to `rest`, no fewer than `least` seconds)
 * and whether it looks at the person concerned. A room record names the kind and the target, and
 * every client rebuilds the trip from these (src/world/creatures/events.ts).
 */
export const VISIT_TRIP = { rest: 7, least: CREATURE_TRIP_LIMITS[CREATURE_VISIT].least, gaze: true } as const
export const ASIDE_TRIP = { rest: 5, least: CREATURE_TRIP_LIMITS[CREATURE_ASIDE].least, gaze: false } as const

/**
 * The turn that brings an animal at the end of `path` round to the way it faces on `seat`. Within a
 * hair of that already, the path is made to arrive on it exactly, so its feet land where they stood,
 * the one it had ahead at the water included.
 */
export function arriveFacing(path: CreaturePath, spec: MemberSpec, seat: CreatureSeat, returned: CreatureSeat): CreatureLeg | undefined {
  const face = turnOnSpot(spec, seat.x, seat.z, returned.hx, returned.hz, seat.hx, seat.hz, 0)
  if (!face) {
    path.hx[path.n - 1] = returned.hx = seat.hx; path.hz[path.n - 1] = returned.hz = seat.hz
  }
  if (seat.ahead) (face?.path ?? path).ahead = seat.ahead
  return face
}

/**
 * Plan a walk for member `index` from the seat `home` to (tx, tz) and back, starting at room
 * time `start` with `spare` seconds before it must be standing on `home` again. It stands at
 * the far end for up to `rest` seconds and no fewer than `least`.
 */
export function planTrip(group: CreatureGroup, index: number, home: CreatureSeat, start: number,
  tx: number, tz: number, rest: number, least: number, spare: number, gaze: boolean,
  timetable: CreatureSeat[] = []): CreatureVisit | undefined {
  return drain(tripSteps(group, index, home, start, tx, tz, rest, least, spare, gaze, timetable))
}

function* tripSteps(group: CreatureGroup, index: number, home: CreatureSeat, start: number,
  tx: number, tz: number, rest: number, least: number, spare: number, gaze: boolean,
  timetable: CreatureSeat[]): Generator<void, CreatureVisit | undefined> {
  // A record carries the chosen stop and clock. Rebuild the same curve
  // and wait from those two alone, including for a late arrival.
  for (const bend of group.tripNeighbours ? [0, 1, -1] : [0]) {
    if (group.tripNeighbours) yield
    const trip = yield* excursion(group, index, home, start, tx, tz, rest, least, spare, gaze, bend, timetable)
    if (trip) return trip
  }
}

function* excursion(group: CreatureGroup, index: number, home: CreatureSeat, start: number,
  tx: number, tz: number, rest: number, least: number, spare: number, gaze: boolean, bend: number,
  timetable: CreatureSeat[]): Generator<void, CreatureVisit | undefined> {
  const member = group.members[index], spec = member.spec, scale = spec.scale
  // Turn on the existing prints first. A walking turn in a resting
  // herd can take the fawn into a parent before it faces the gap.
  const gait = spec.species.walk, pace = .9 * gait.speed * scale
  const x = tx - home.x, z = tz - home.z
  // Even a straight walk has two starts and stops. Reject it cheaply
  // if it cannot fit before the herd moves off.
  const distance = Math.hypot(x, z)
  if (group.tripNeighbours && 2 * (distance / pace + Math.min(gait.ramp ?? 1.1, distance / pace)) + least > spare) return
  const across = bend * Math.min(.5, 1 / Math.max(.1, distance))
  const dx = x * .5 - z * across, dz = z * .5 + x * across
  const via = bend ? { x: home.x + dx, z: home.z + dz } : undefined
  const d = Math.hypot(dx, dz)
  const turn = group.tripNeighbours && d > .01
    ? turnOnSpot(spec, home.x, home.z, home.hx, home.hz, dx/d, dz/d, 0) : undefined
  const launch = turn ? pathSeat(turn.path, true, { ...home }) : home
  const outPath = sideTrip(group, index, home.x, home.z, launch.hx, launch.hz, tx, tz, Infinity, via)
  if (!outPath) return
  const far = pathSeat(outPath, true, { x: 0, z: 0, hx: 1, hz: 0 })
  if (group.tripNeighbours) yield
  const backPath = sideTrip(group, index, far.x, far.z, far.hx, far.hz, home.x, home.z, Infinity, via)
  if (!backPath) return
  if (group.tripNeighbours) yield
  const returned = pathSeat(backPath, true, { x: 0, z: 0, hx: 1, hz: 0 })
  const out = legOn(outPath, gait, scale, pace, 0), back = legOn(backPath, gait, scale, pace, 0)
  const face = arriveFacing(backPath, spec, home, returned)
  const moving = (turn ? span(turn) : 0) + span(out) + span(back) + (face ? span(face) : 0)
  const hold = Math.min(rest, spare - moving)
  if (hold < least) return
  const trip: CreatureVisit = {
    member: index, start, end: start + moving + hold, gaze,
    home: { x: home.x, z: home.z, hx: home.hx, hz: home.hz, ahead: home.ahead }, far, returned, out, hold, back, face,
  }
  if (turn) {
    trip.halt = { leg: turn, into: 0, from: trip.home }
    trip.home = launch
  }
  if (!group.tripNeighbours || (yield* tripFits(group, group.tripNeighbours, trip, timetable))) return trip
  if (gaze && spare - moving >= least + 2) {
    trip.delay = 2
    trip.hold = Math.min(rest, spare - moving - trip.delay)
    trip.end = start + trip.delay + moving + trip.hold
    if (yield* tripFits(group, group.tripNeighbours, trip, timetable)) return trip
  }
}

/** Check both walks and the entire stop. The others can arrive or leave
 * during the visit. Use their timetables, even for a visitor joining late
 * or a family out of view. A blocked walk tries a shorter visit or waits. */
function* tripFits(herd: CreatureGroup, neighbours: CreatureGroup | undefined, trip: CreatureVisit, timetable: CreatureSeat[]): Generator<void, boolean> {
  const visitor = herd.members[trip.member].spec
  const a = { ...trip.home }
  const launch = trip.halt?.leg, off = launch ? span(launch) : 0
  const left = off + span(trip.out) + trip.hold, home = left + span(trip.back)
  const reach = (m: MemberSpec) => 1.1 * m.scale * m.species.radius + .06
  const front = .18 * visitor.scale
  const around = neighbours ? [herd, neighbours] : [herd]
  const departure = trip.start + (trip.delay ?? 0)
  const stride = herd.members.length + (neighbours?.members.length ?? 0)
  for (let i = 0; i <= Math.ceil((trip.end - departure) * 10); i++) {
    if (i % 16 === 0) yield
    const elapsed = Math.min(i / 10, trip.end - departure)
    const turning = trip.face && elapsed >= home
    const leg = turning ? trip.face! : elapsed < off ? launch! : elapsed < left ? trip.out : trip.back
    const into = elapsed - (turning ? home : elapsed < off ? 0 : elapsed < left ? off : left)
    seatOnPath(leg.path, legDistance(leg, into - leg.pre), a)
    // All the alternatives see the same neighbours at the same tenths
    // of a second. Share those samples for this one decision only.
    let slot = (i + (trip.delay ?? 0) * 10) * stride
    for (const group of around) for (let j = 0; j < group.members.length; j++, slot++) {
      if (group === herd && j === trip.member) continue
      const exact = elapsed === i / 10
      let b = exact ? timetable[slot] : undefined
      if (!b) {
        b = { x: 0, z: 0, hx: 1, hz: 0 }
        const step = roundStep(group, j, departure + elapsed, b)
        if (step) seatOnPath(step.leg.path, legDistance(step.leg, step.into - step.leg.pre), b)
        if (exact) timetable[slot] = b
      }
      const other = group.members[j].spec
      // The deer's muzzle reaches further forward than the rump reaches
      // back. The beaver has the opposite proportions because of its tail.
      const lead = group === herd ? .18 * other.scale : -.12
      const length = group === herd ? reach(other) : .64
      if (bodiesOverlap(a.x + front*a.hx, a.z + front*a.hz, a.hx, a.hz, reach(visitor),
        b.x + lead*b.hx, b.z + lead*b.hz, b.hx, b.hz, length)) return false
    }
  }
  return true
}

/** A short turn near home can take the visitor into another member of the same family. */
export function clearsHerd(herd: CreatureGroup, trip: CreatureVisit): boolean {
  return drain(tripFits(herd, undefined, trip, []))
}

/**
 * A visit toward a person at (px, pz) who has waited quietly. The animal stops well short of
 * them and stands looking.
 */
export function planVisit(group: CreatureGroup, index: number, home: CreatureSeat, start: number,
  px: number, pz: number, spare: number, opts?: VisitOptions, parked?: VisitParked): CreatureVisit | undefined {
  return drain(visitSteps(group, index, home, start, px, pz, spare, opts, parked))
}

/** The same search, paused between walks and short stretches of the
 * timetable. No clock reading or live position enters the decision. */
export function* visitSteps(group: CreatureGroup, index: number, home: CreatureSeat, start: number,
  px: number, pz: number, spare: number, opts?: VisitOptions, parked?: VisitParked): Generator<void, CreatureVisit | undefined> {
  const timetable: CreatureSeat[] = []
  const rest = opts?.rest ?? VISIT_TRIP.rest
  const least = opts?.least ?? VISIT_TRIP.least
  // As far as it would like to come, or less where the ground between them will not let it.
  for (const share of VISIT_SHARES) {
    const straight = visitTarget(group, index, home, px, pz, share, opts)
    if (!straight) {
      if (share === 1) return
      break
    }
    // Beside the nose first; straight at the person, as before, where the ground there will not have it.
    const beside = parked && visitTarget(group, index, home, px, pz, share, opts, parked)
    for (const target of beside && (beside[0] !== straight[0] || beside[1] !== straight[1]) ? [beside, straight] : [straight]) {
      const trip = yield* tripSteps(group, index, home, start, target[0], target[1], rest, least, spare, VISIT_TRIP.gaze, timetable)
      if (trip) return trip
    }
  }
  if (!group.tripNeighbours) return

  // Look round the vehicle from the same side of it as home. Intersect
  // each wider stop circle with the fawn's ordinary walking range. It
  // still comes closer, and never has to walk through the vehicle.
  const dx = home.x - px, dz = home.z - pz, d = Math.hypot(dx, dz)
  const walk = Math.min(d - VISIT_KEEPS, 2.2 + 2.2 * group.members[index].spec.scale)
  for (const extra of [1, 2, 2.75]) {
    if (walk - extra < .4) break
    const r = d - walk + extra
    const range = Math.min(walk, Math.hypot(walk - extra, 1.25))
    const along = Math.max(0, (d*d + r*r - range*range) / (2*d))
    const across = Math.sqrt(Math.max(0, r*r - along*along))
    for (const side of [1, -1]) {
      const x = quarter(px + (dx*along - side*dz*across) / d)
      const z = quarter(pz + (dz*along + side*dx*across) / d)
      const trip = yield* tripSteps(group, index, home, start, x, z, rest, least, spare, VISIT_TRIP.gaze, timetable)
      if (trip) return trip
    }
  }
}

/** Only the amount of work done this frame depends on the machine.
 * Leave room in the millisecond for the last piece to finish. */
export function advanceVisit(search: ReturnType<typeof visitSteps>) {
  // Coarse clocks can report the same time for a whole frame of work.
  const until = performance.now() + .2
  let step = search.next()
  for (let i = 1; i < 24 && !step.done && performance.now() < until; i++) step = search.next()
  return step
}

/**
 * A parked vehicle a visit is paid to: the way it faces (radians about +Y, 0 facing -Z, as a
 * spawn heading) and the radius of its hull seen from above (`WorldPerson.hull`).
 */
export interface VisitParked {
  heading: number
  hull?: number
}

/**
 * A visitor to a parked vehicle stops at least this far to one side of the line through its
 * nose, metres, or `VISIT_BESIDE_ROOM` outside the circle round its hull where that is wider
 * (#1065). An animal that stops dead ahead is hidden from the driver by the hull: the chase
 * camera looks along that line from behind.
 */
export const VISIT_BESIDE = 3
const VISIT_BESIDE_ROOM = .4
/** An animal within this of the line through the nose is dead ahead: it goes to the left. Metres. */
const VISIT_DEAD_AHEAD = .5

/**
 * The stop wide of a parked vehicle's nose for an animal that would have stopped at (sx, sz) on
 * its straight walk from `home` to the vehicle at (px, pz), or nothing where that stop needs no
 * moving: it is behind the vehicle, or wide of it already. The stop is on the side the animal
 * comes from, as near the place it would have stopped as a walk no longer than `maxWalk` allows.
 */
function stopBeside(home: CreatureSeat, px: number, pz: number, sx: number, sz: number, maxWalk: number, parked: VisitParked): [number, number] | undefined {
  const h = parked.heading
  if (!Number.isFinite(h)) return
  const hull = Number.isFinite(parked.hull) ? Math.max(0, parked.hull!) : 0
  // The vehicle's own right and forward, on the ground.
  const rx = Math.cos(h), rz = -Math.sin(h), fx = -Math.sin(h), fz = -Math.cos(h)
  const across = (sx - px) * rx + (sz - pz) * rz, ahead = (sx - px) * fx + (sz - pz) * fz
  const wide = Math.max(VISIT_BESIDE, hull + VISIT_BESIDE_ROOM)
  if (ahead < -hull || Math.abs(across) >= wide) return
  const from = (home.x - px) * rx + (home.z - pz) * rz, along = (home.x - px) * fx + (home.z - pz) * fz
  let side = (from > VISIT_DEAD_AHEAD ? 1 : -1) * wide, at: number
  const over = side - from, spare = maxWalk * maxWalk - over * over
  if (spare > 0) {
    // It can reach that line: the place on it nearest where it would have stopped.
    const k = Math.sqrt(spare)
    at = Math.min(Math.max(ahead, along - k), along + k)
  } else {
    // Too far across for its walk: as far toward the place as it goes.
    const d = Math.hypot(over, ahead - along)
    side = from + over / d * maxWalk
    at = along + (ahead - along) / d * maxWalk
  }
  return [px + rx * side + fx * at, pz + rz * side + fz * at]
}

/** The shares of its wished walk a visit tries in turn, until one plans. */
export const VISIT_SHARES = [1, .7, .45] as const

/**
 * Where a visit from `home` toward a person at (px, pz) walks to at `share` of the walk it would
 * like, on the quarter metre, or nothing when the person is too near, too far, or the walk would
 * be too short to read. With `parked`, the vehicle that person sits in, the animal stops wide of
 * its nose instead of in front of it (`stopBeside`), where that walk is long enough to read.
 */
export function visitTarget(group: CreatureGroup, index: number, home: CreatureSeat, px: number, pz: number, share = 1, opts?: VisitOptions, parked?: VisitParked): [number, number] | undefined {
  if (!Number.isFinite(px + pz + share)) return
  const spec = group.members[index].spec, scale = spec.scale
  const dx = px - home.x, dz = pz - home.z
  const distance = Math.sqrt(dx * dx + dz * dz)
  const near = opts?.near ?? VISIT_NEAR, far = opts?.far ?? VISIT_FAR
  const keeps = opts?.keeps ?? VISIT_KEEPS
  if (distance < near || distance > far) return
  const maxWalk = opts?.maxWalk ?? (2.2 + 2.2 * scale)
  const reach = Math.min(distance - keeps, maxWalk) * share
  const least = 1.2 * spec.species.radius * scale + (opts ? .35 : .4)
  if (reach < least) return
  if (parked && share > 0) {
    const whole = reach / share
    const beside = stopBeside(home, px, pz, home.x + dx / distance * whole, home.z + dz / distance * whole, maxWalk, parked)
    if (beside) {
      const bx = (beside[0] - home.x) * share, bz = (beside[1] - home.z) * share
      if (Math.hypot(bx, bz) >= least) return [quarter(home.x + bx), quarter(home.z + bz)]
    }
  }
  // Quantised, so two clients that see the person a hand's breadth apart still agree.
  return [quarter(home.x + dx / distance * reach), quarter(home.z + dz / distance * reach)]
}

/**
 * Playful greeting intensity (0 to 1) during the middle of a curious visit's hold, once the
 * animal has arrived beside a patient player and before it turns home. Always 0 for step-asides.
 */
export function visitPlay(visit: CreatureVisit, t: number): number {
  if (!visit.gaze || !Number.isFinite(t)) return 0
  const holdStart = visit.start + (visit.delay ?? 0) + (visit.halt ? span(visit.halt.leg) - visit.halt.into : 0) + span(visit.out)
  const into = t - holdStart
  if (into <= 0 || into >= visit.hold) return 0
  const edge = Math.min(1.0, visit.hold * 0.35)
  const rampIn = Math.min(1, into / edge)
  const rampOut = Math.min(1, (visit.hold - into) / edge)
  const s = Math.min(rampIn, rampOut)
  return s * s * (3 - 2 * s)
}

/**
 * An unhurried step aside from a vehicle passing close and fast at (vx, vz): a few paces away
 * from it at the ordinary walk, a pause that pays the vehicle no attention, and back. This is
 * the most an animal ever does about a vehicle. It is making room, not taking fright.
 */
export function planStepAside(group: CreatureGroup, index: number, home: CreatureSeat, start: number,
  vx: number, vz: number, spare: number): CreatureVisit | undefined {
  const target = asideTarget(group, index, home, vx, vz)
  if (!target) return
  const timetable: CreatureSeat[] = []
  const walk = (x: number, z: number) => planTrip(group, index, home, start, x, z,
    ASIDE_TRIP.rest, ASIDE_TRIP.least, spare, ASIDE_TRIP.gaze, timetable)
  const direct = walk(...target)
  if (direct || !group.tripNeighbours) return direct
  // Even with a parent behind it, the fawn can often take a shorter
  // diagonal away from a passing car. Never take a step toward the car.
  const dx = target[0] - home.x, dz = target[1] - home.z
  for (const side of [0, .45, -.45]) {
    const trip = walk(quarter(home.x + .4*dx - side*dz), quarter(home.z + .4*dz + side*dx))
    if (trip) return trip
  }
}

/** Where a step aside from `home` away from a vehicle at (vx, vz) walks to, on the quarter metre. */
export function asideTarget(group: CreatureGroup, index: number, home: CreatureSeat, vx: number, vz: number): [number, number] | undefined {
  if (!Number.isFinite(vx + vz)) return
  const scale = group.members[index].spec.scale
  const dx = home.x - vx, dz = home.z - vz
  const distance = Math.sqrt(dx * dx + dz * dz)
  if (!(distance > .5)) return
  const walk = ASIDE_WALK + ASIDE_WALK_PER_SCALE * scale
  return [quarter(home.x + dx / distance * walk), quarter(home.z + dz / distance * walk)]
}

/**
 * Fill `out` for a visiting animal at room time `t`. Returns how alert it is (1 while it
 * stands looking), or -1 when `t` is outside the visit and the shared round applies.
 */
export function visitPose(group: CreatureGroup, visit: CreatureVisit, t: number, ground: CreatureGround, out: CreaturePose): number {
  if (!Number.isFinite(t) || t >= visit.end) return -1
  const departure = visit.start + (visit.delay ?? 0)
  if (t < departure) return visit.prior ? visitPose(group, visit.prior, t, ground, out) : -1
  const member = group.members[visit.member]
  out.graze = out.look = out.rest = out.drink = 0
  out.since = 0; out.until = 0
  let into = t - departure, alert = 0
  if (visit.halt) {
    const { leg, into: begun, from } = visit.halt
    if (into < span(leg) - begun) {
      walkPose(member, leg, begun + into, from, ground, out)
      settlePose(member, ground, out)
      return 0
    }
    into -= span(leg) - begun
  }
  if (into < span(visit.out)) {
    walkPose(member, visit.out, into, visit.home, ground, out)
    alert = visit.gaze ? Math.min(1, into / 1.5) * .6 : 0
  } else if ((into -= span(visit.out)) < visit.hold) {
    standPose(member, visit.far, ground, out)
    // Standing aside, it goes back to grazing as though nothing had passed.
    if (visit.gaze) alert = 1
    else out.graze = Math.min(1, into / 1.2, (visit.hold - into) / 1.2)
  } else if ((into -= visit.hold) < span(visit.back)) {
    walkPose(member, visit.back, into, visit.far, ground, out)
    alert = visit.gaze ? Math.max(0, 1 - into / 1.2) * .6 : 0
  } else if (visit.face) {
    walkPose(member, visit.face, into - span(visit.back), visit.returned, ground, out)
  } else standPose(member, visit.rejoin ?? visit.home, ground, out)
  settlePose(member, ground, out)
  return alert
}
