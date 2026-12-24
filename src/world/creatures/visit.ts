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
import { legOn, sideTrip, turnOnSpot, type CreatureGroup, type CreatureLeg, type CreaturePath, type MemberSpec } from './plan'
import {
  ASIDE_WALK, ASIDE_WALK_PER_SCALE, CREATURE_ASIDE, CREATURE_TRIP_LIMITS, CREATURE_VISIT, VISIT_FAR, VISIT_KEEPS, VISIT_NEAR,
} from '../../../shared/creatureEvents'
import { pathSeat, settlePose, standPose, walkPose, type CreatureGround, type CreaturePose, type CreatureSeat, type CreatureStep } from './pose'

export interface CreatureVisit {
  member: number
  /** Room time it steps off, and the time it is back on its seat. */
  start: number
  end: number
  /** Where it stood, where it walks to, and where it faces when it comes back. */
  home: CreatureSeat
  far: CreatureSeat
  returned: CreatureSeat
  out: CreatureLeg
  /** Seconds it stands looking. */
  hold: number
  /** The turn on the spot it makes before it sets off back, where there is no room to walk round, and how it stands after it. */
  about?: { leg: CreatureLeg; seat: CreatureSeat }
  back: CreatureLeg
  /** The turn that brings it round to its old heading, when it needs one. */
  face?: CreatureLeg
  /** Whether it looks at the person it walked toward. An animal stepping aside does not. */
  gaze: boolean
  /** The seat of its round it ends on, when that is not `home`: its group has moved on (makeWay.ts). */
  rejoin?: CreatureSeat
  /** What it was in the middle of when this trip began, and pulls up from first. */
  halt?: CreatureStep
  /** The trip this one broke off, which is what it was doing until `start`. */
  prior?: CreatureVisit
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
 * hair of that already, the path is made to arrive on it exactly, so its feet land where they stood.
 */
export function arriveFacing(path: CreaturePath, spec: MemberSpec, seat: CreatureSeat, returned: CreatureSeat): CreatureLeg | undefined {
  const face = turnOnSpot(spec, seat.x, seat.z, returned.hx, returned.hz, seat.hx, seat.hz, 0)
  if (!face) {
    path.hx[path.n - 1] = returned.hx = seat.hx; path.hz[path.n - 1] = returned.hz = seat.hz
  }
  return face
}

/**
 * Plan a walk for member `index` from the seat `home` to (tx, tz) and back, starting at room
 * time `start` with `spare` seconds before it must be standing on `home` again. It stands at
 * the far end for up to `rest` seconds and no fewer than `least`.
 */
export function planTrip(group: CreatureGroup, index: number, home: CreatureSeat, start: number,
  tx: number, tz: number, rest: number, least: number, spare: number, gaze: boolean): CreatureVisit | undefined {
  const member = group.members[index], spec = member.spec, scale = spec.scale
  const outPath = sideTrip(group, index, home.x, home.z, home.hx, home.hz, tx, tz)
  if (!outPath) return
  const far = pathSeat(outPath, true, { x: 0, z: 0, hx: 1, hz: 0 })
  const backPath = sideTrip(group, index, far.x, far.z, far.hx, far.hz, home.x, home.z)
  if (!backPath) return
  const returned = pathSeat(backPath, true, { x: 0, z: 0, hx: 1, hz: 0 })
  const gait = spec.species.walk, pace = .9 * gait.speed * scale
  const out = legOn(outPath, gait, scale, pace, 0), back = legOn(backPath, gait, scale, pace, 0)
  const face = arriveFacing(backPath, spec, home, returned)
  const moving = span(out) + span(back) + (face ? span(face) : 0)
  const hold = Math.min(rest, spare - moving)
  if (hold < least) return
  return {
    member: index, start, end: start + moving + hold, gaze,
    home: { x: home.x, z: home.z, hx: home.hx, hz: home.hz }, far, returned, out, hold, back, face,
  }
}

/**
 * A visit toward a person at (px, pz) who has waited quietly. The animal stops well short of
 * them and stands looking.
 */
export function planVisit(group: CreatureGroup, index: number, home: CreatureSeat, start: number,
  px: number, pz: number, spare: number, opts?: VisitOptions): CreatureVisit | undefined {
  const rest = opts?.rest ?? VISIT_TRIP.rest
  const least = opts?.least ?? VISIT_TRIP.least
  // As far as it would like to come, or less where the ground between them will not let it.
  for (const share of VISIT_SHARES) {
    const target = visitTarget(group, index, home, px, pz, share, opts)
    if (!target) return
    const trip = planTrip(group, index, home, start, target[0], target[1], rest, least, spare, VISIT_TRIP.gaze)
    if (trip) return trip
  }
}

/** The shares of its wished walk a visit tries in turn, until one plans. */
export const VISIT_SHARES = [1, .7, .45] as const

/**
 * Where a visit from `home` toward a person at (px, pz) walks to at `share` of the walk it would
 * like, on the quarter metre, or nothing when the person is too near, too far, or the walk would
 * be too short to read.
 */
export function visitTarget(group: CreatureGroup, index: number, home: CreatureSeat, px: number, pz: number, share = 1, opts?: VisitOptions): [number, number] | undefined {
  if (!Number.isFinite(px + pz + share)) return
  const spec = group.members[index].spec, scale = spec.scale
  const dx = px - home.x, dz = pz - home.z
  const distance = Math.sqrt(dx * dx + dz * dz)
  const near = opts?.near ?? VISIT_NEAR, far = opts?.far ?? VISIT_FAR
  const keeps = opts?.keeps ?? VISIT_KEEPS
  if (distance < near || distance > far) return
  const maxWalk = opts?.maxWalk ?? (2.2 + 2.2 * scale)
  const reach = Math.min(distance - keeps, maxWalk) * share
  if (reach < 1.2 * spec.species.radius * scale + (opts ? .35 : .4)) return
  // Quantised, so two clients that see the person a hand's breadth apart still agree.
  return [quarter(home.x + dx / distance * reach), quarter(home.z + dz / distance * reach)]
}

/**
 * Playful greeting intensity (0 to 1) during the middle of a curious visit's hold, once the
 * animal has arrived beside a patient player and before it turns home. Always 0 for step-asides.
 */
export function visitPlay(visit: CreatureVisit, t: number): number {
  if (!visit.gaze || !Number.isFinite(t)) return 0
  const holdStart = visit.start + span(visit.out)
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
  return target && planTrip(group, index, home, start, target[0], target[1], ASIDE_TRIP.rest, ASIDE_TRIP.least, spare, ASIDE_TRIP.gaze)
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
  if (t < visit.start) return visit.prior ? visitPose(group, visit.prior, t, ground, out) : -1
  const member = group.members[visit.member]
  out.graze = out.look = out.rest = out.drink = 0
  out.since = 0; out.until = 0
  let into = t - visit.start, alert = 0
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
  } else if ((into -= visit.hold) < (visit.about ? span(visit.about.leg) : 0)) {
    walkPose(member, visit.about!.leg, into, visit.far, ground, out)
  } else if ((into -= visit.about ? span(visit.about.leg) : 0) < span(visit.back)) {
    walkPose(member, visit.back, into, visit.about?.seat ?? visit.far, ground, out)
    alert = visit.gaze ? Math.max(0, 1 - into / 1.2) * .6 : 0
  } else if (visit.face) {
    walkPose(member, visit.face, into - span(visit.back), visit.returned, ground, out)
  } else standPose(member, visit.rejoin ?? visit.home, ground, out)
  settlePose(member, ground, out)
  return alert
}
