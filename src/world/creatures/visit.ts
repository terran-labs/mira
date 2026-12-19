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
import { legOn, sideTrip, turnOnSpot, type CreatureGroup, type CreatureLeg } from './plan'
import { pathSeat, settlePose, standPose, walkPose, type CreatureGround, type CreaturePose, type CreatureSeat } from './pose'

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
  back: CreatureLeg
  /** The turn that brings it round to its old heading, when it needs one. */
  face?: CreatureLeg
}

/** How close a visiting animal comes to the person it is curious about, metres. */
export const VISIT_KEEPS = 3.2
/** The nearest and furthest a person may stand for an animal to come over. */
export const VISIT_NEAR = 4.5, VISIT_FAR = 14

const span = (leg: CreatureLeg) => leg.pre + leg.move + leg.post
const quarter = (v: number) => Math.round(v * 4) / 4

/**
 * Plan a visit for member `index` standing on `home`, toward a person at (px, pz), starting at
 * room time `start` with `spare` seconds before it must be standing on `home` again.
 */
export function planVisit(group: CreatureGroup, index: number, home: CreatureSeat, start: number,
  px: number, pz: number, spare: number): CreatureVisit | undefined {
  const member = group.members[index], spec = member.spec, scale = spec.scale
  const dx = px - home.x, dz = pz - home.z
  const distance = Math.sqrt(dx * dx + dz * dz)
  if (distance < VISIT_NEAR || distance > VISIT_FAR) return
  const walk = Math.min(distance - VISIT_KEEPS, 2.2 + 2.2 * scale)
  if (walk < 1.2 * spec.species.radius * scale + .4) return
  // Quantised, so two clients that see the person a hand's breadth apart still agree.
  const tx = quarter(home.x + dx / distance * walk), tz = quarter(home.z + dz / distance * walk)
  const outPath = sideTrip(group, index, home.x, home.z, home.hx, home.hz, tx, tz)
  if (!outPath) return
  const far = pathSeat(outPath, true, { x: 0, z: 0, hx: 1, hz: 0 })
  const backPath = sideTrip(group, index, far.x, far.z, far.hx, far.hz, home.x, home.z)
  if (!backPath) return
  const returned = pathSeat(backPath, true, { x: 0, z: 0, hx: 1, hz: 0 })
  const gait = spec.species.walk, pace = .9 * gait.speed * scale
  const out = legOn(outPath, gait, scale, pace, 0), back = legOn(backPath, gait, scale, pace, 0)
  const face = turnOnSpot(spec, home.x, home.z, returned.hx, returned.hz, home.hx, home.hz, 0)
  const moving = span(out) + span(back) + (face ? span(face) : 0)
  const hold = Math.min(7, spare - moving)
  if (hold < 2.5) return
  return {
    member: index, start, end: start + moving + hold,
    home: { x: home.x, z: home.z, hx: home.hx, hz: home.hz }, far, returned, out, hold, back, face,
  }
}

/**
 * Fill `out` for a visiting animal at room time `t`. Returns how alert it is (1 while it
 * stands looking), or -1 when `t` is outside the visit and the shared round applies.
 */
export function visitPose(group: CreatureGroup, visit: CreatureVisit, t: number, ground: CreatureGround, out: CreaturePose): number {
  if (t < visit.start || t >= visit.end) return -1
  const member = group.members[visit.member]
  out.graze = out.look = out.rest = out.drink = 0
  out.since = 0; out.until = 0
  let into = t - visit.start, alert = 0
  if (into < span(visit.out)) {
    walkPose(member, visit.out, into, visit.home, ground, out)
    alert = Math.min(1, into / 1.5) * .6
  } else if ((into -= span(visit.out)) < visit.hold) {
    standPose(member, visit.far, ground, out)
    alert = 1
  } else if ((into -= visit.hold) < span(visit.back)) {
    walkPose(member, visit.back, into, visit.far, ground, out)
    alert = Math.max(0, 1 - into / 1.2) * .6
  } else if (visit.face) {
    walkPose(member, visit.face, into - span(visit.back), visit.returned, ground, out)
  } else standPose(member, visit.home, ground, out)
  settlePose(member, ground, out)
  return alert
}
