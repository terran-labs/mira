/**
 * Whale shark poses (issue #717): each animal's place, heading and swimming at a moment.
 *
 * The itinerary is a function of the plan, room clock and optional curious
 * visitor. Live traffic can keep a breach submerged. The itinerary cache
 * stays independent of traffic, including for the meeting link.
 *
 * Heading, pitch, turn and speed come from the path itself (differences over `H` seconds),
 * so a shark always faces the way it moves and turns as smoothly as its route does.
 */
import { wrapCoord, wrapDelta } from '../../../../shared/wrap'
import { drain, type SliceStep } from '../../../core/sliced'
import { passingDepth, warmPassingSteps } from './passing'
import type { SharkTraffic } from './traffic'
import { hash2 } from '../../terrain/noise'
import {
  BED_CLEARANCE, CURIOUS_SECONDS, MEET_LAG, RING_BLEND, cellOf,
  type WhaleSharkEvent, type WhaleSharkFamily, type WhaleSharkLeg, type WhaleSharkMood, type WhaleSharkPlan,
} from './plan'

export interface WhaleSharkPose {
  x: number
  y: number
  z: number
  /** Velocity, m/s (true motion, before any display clock catch-up). */
  vx: number
  vy: number
  vz: number
  /** Heading about +y: forward is (sin yaw, 0, cos yaw). */
  yaw: number
  /** Nose up, radians. */
  pitch: number
  /** Roll, radians: leans into turns, and rolls onto its side falling back from a breach. */
  bank: number
  /** Spine vertical arch (-1 concave takeoff pull-up .. +1 convex cresting whale arch), #1150. */
  arch: number
  speed: number
  /** Turn rate: d(yaw)/dt, radians a second. */
  turn: number
  /** Tail beat phase, radians; continuous in the room clock. */
  tail: number
  mood: WhaleSharkMood
}

export function newPose(): WhaleSharkPose {
  return { x: 0, y: 0, z: 0, vx: 0, vy: 0, vz: 0, yaw: 0, pitch: 0, bank: 0, arch: 0, speed: 0, turn: 0, tail: 0, mood: 'migrating' }
}

/** A point a curious adult visits, or null to roam a lazy lobe instead. */
export interface WhaleSharkInterest { x: number; y: number; z: number }

/**
 * Seconds either side for heading and turn: long enough that a giant comes round a corner with
 * its weight, never snapping to a new heading.
 */
const H = 1.6
/**
 * Seconds either side for velocity: short enough to follow a breach's launch (which climbs in
 * under two seconds), so the cord's damping and the drawn pitch see the true speed.
 */
const HV = 0.1
const TAU = 6.283185307179586

const smooth = (a: number, b: number, x: number): number => {
  const u = Math.min(1, Math.max(0, (x - a) / (b - a)))
  return u * u * (3 - 2 * u)
}
/** A bell on [0, 1] with zero slope at both ends. */
const bell = (u: number): number => {
  const v = Math.min(1, Math.max(0, u))
  const b = 4 * v * (1 - v)
  return b * b
}
const posMod = (a: number, m: number): number => ((a % m) + m) % m

export function cycleTime(plan: WhaleSharkPlan, fam: WhaleSharkFamily, t: number): number {
  return posMod(t + fam.phase, plan.cycle)
}

function legIndexAt(fam: WhaleSharkFamily, tau: number): number {
  const legs = fam.legs
  for (let k = legs.length - 1; k >= 0; k--) if (tau >= legs[k].start) return k
  return 0
}

interface Frame {
  /** Unwrapped centre (near the canonical stop of the leg). */
  cx: number
  cy: number
  cz: number
  /** Formation forward, unit, horizontal. */
  fx: number
  fz: number
}

/** Point at arc length `s` along a travel leg's path (clamped to the path). */
function pathPoint(leg: WhaleSharkLeg, s: number, out: { x: number; z: number }): void {
  const cum = leg.cum, p = leg.path, nv = cum.length
  const t = Math.min(leg.length, Math.max(0, s))
  let lo = 0, hi = nv - 1
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1
    if (cum[mid] <= t) lo = mid
    else hi = mid
  }
  const seg = cum[hi] - cum[lo]
  const a = seg > 1e-9 ? (t - cum[lo]) / seg : 0
  out.x = p[2 * lo] + (p[2 * hi] - p[2 * lo]) * a
  out.z = p[2 * lo + 1] + (p[2 * hi + 1] - p[2 * lo + 1]) * a
}

/** Metres either side along the route over which the formation's heading is taken. */
const HEADING_SPAN = 15
const hA = { x: 0, z: 0 }, hB = { x: 0, z: 0 }

/**
 * The formation's heading at arc length `s`: the route from `HEADING_SPAN` behind to as far
 * ahead. A route turns at its vertices; this turns smoothly through them, so the formation
 * swings round a corner rather than snapping.
 */
function headingAt(leg: WhaleSharkLeg, s: number, out: { fx: number; fz: number }): void {
  pathPoint(leg, s - HEADING_SPAN, hA)
  pathPoint(leg, s + HEADING_SPAN, hB)
  const dx = hB.x - hA.x, dz = hB.z - hA.z, n = Math.sqrt(dx * dx + dz * dz)
  if (n > 1e-9) { out.fx = dx / n; out.fz = dz / n } else { out.fx = 0; out.fz = 1 }
}

/** Family centre on a travel leg at time u into it. */
function travelAt(leg: WhaleSharkLeg, u: number, out: Frame): void {
  const D = leg.duration, Tr = Math.min(leg.ramp, D / 3), L = leg.length
  const v = L / Math.max(1e-6, D - Tr)
  let s: number
  if (u <= 0) s = 0
  else if (u < Tr) s = v * u * u / (2 * Tr)
  else if (u > D - Tr) s = L - v * (D - u) * (D - u) / (2 * Tr)
  else s = v * (u - Tr / 2)
  s = Math.min(L, Math.max(0, s))
  const cum = leg.cum, p = leg.path, py = leg.pathY
  const nv = cum.length
  let lo = 0, hi = nv - 1
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1
    if (cum[mid] <= s) lo = mid
    else hi = mid
  }
  const seg = cum[hi] - cum[lo]
  const a = seg > 1e-9 ? (s - cum[lo]) / seg : 0
  const dx = p[2 * hi] - p[2 * lo], dz = p[2 * hi + 1] - p[2 * lo + 1]
  out.cx = p[2 * lo] + dx * a
  out.cz = p[2 * lo + 1] + dz * a
  out.cy = py[lo] + (py[hi] - py[lo]) * a
  void dx; void dz
  headingAt(leg, s, out)
}

/** Direction a travel leg leaves its first stop or reaches its last, by the same rule as `headingAt`. */
function travelEnd(leg: WhaleSharkLeg, end: boolean): [number, number] {
  const h = { fx: 0, fz: 1 }
  headingAt(leg, end ? leg.length : 0, h)
  return [h.fx, h.fz]
}

/** How much of the ring a linger leg's window gives at cycle time tau (wrapping). */
function ringWindow(plan: WhaleSharkPlan, fam: WhaleSharkFamily, leg: WhaleSharkLeg, tau: number): number {
  let d = tau - leg.start
  if (d < -plan.cycle / 2) d += plan.cycle
  else if (d > plan.cycle / 2) d -= plan.cycle
  // Two neighbouring stops can be less than a pair of blends apart.
  // Finish leaving the first ring before joining the second.
  const k = fam.legs.indexOf(leg), n = fam.legs.length
  const enter = Math.min(RING_BLEND, fam.legs[(k + n - 1) % n].duration * .5)
  const leave = Math.min(RING_BLEND, fam.legs[(k + 1) % n].duration * .5)
  return smooth(-enter, enter, d) * (1 - smooth(leg.duration - leave, leg.duration + leave, d))
}

/** Ring centre of a linger leg at cycle time tau: the stop, or for a meeting, its side of the stop as the two rings orbit. */
function ringCentre(plan: WhaleSharkPlan, fam: WhaleSharkFamily, leg: WhaleSharkLeg, tau: number, out: { x: number; z: number }): void {
  out.x = leg.x
  out.z = leg.z
  if (leg.partner < 0) return
  const other = plan.families[leg.partner]
  const theirs = other?.legs.find(l => l.partner === fam.index)
  // Only a confined inlet needs both rings to orbit one waypoint.
  if (theirs && (theirs.x !== leg.x || theirs.z !== leg.z)) return
  const sep = (leg.ringR + (theirs?.ringR ?? leg.ringR) + 8) / 2
  let d = tau - leg.start
  if (d < -plan.cycle / 2) d += plan.cycle
  else if (d > plan.cycle / 2) d -= plan.cycle
  // One slow turn of the pair about the stop through the meeting; both partners see the same angle.
  if (leg.side < 0) d += MEET_LAG
  const theta = TAU * d / Math.max(60, leg.duration) + (leg.side > 0 ? 0 : Math.PI)
  // placeAt already blends this centre into the travelling formation.
  out.x += Math.cos(theta) * sep
  out.z += Math.sin(theta) * sep
}

const frame: Frame = { cx: 0, cy: 0, cz: 0, fx: 0, fz: 1 }
const ringC = { x: 0, z: 0 }

/** Member position at cycle time tau (unwrapped near the leg's frame), without the derivative terms. */
interface Placed { x: number; y: number; z: number; mood: WhaleSharkMood; bank: number; pitch: number; arch: number; fx: number; fz: number }

function placeAt(
  plan: WhaleSharkPlan, fam: WhaleSharkFamily, mi: number, tau: number, t: number,
  interest: WhaleSharkInterest | null, out: Placed, omitLeap = false,
): void {
  const m = fam.members[mi]
  const legs = fam.legs
  const k = legIndexAt(fam, tau)
  const leg = legs[k]
  const L = legs.length
  // Formation frame.
  if (leg.kind === 'travel') {
    travelAt(leg, tau - leg.start, frame)
    // Depth is continuous across the stops: leave at the depth of the stop behind and arrive at
    // the depth of the stop ahead, easing to and from the route's cruising depth on the ramps.
    const prev = legs[(k - 1 + L) % L], next = legs[(k + 1) % L]
    // On a short leg the old stop's depth must reach zero weight by
    // arrival, or the family jumps vertically as the new ring takes over.
    const u = tau - leg.start, ramp = Math.min(leg.duration, Math.max(10, 2 * leg.ramp))
    const pv = leg.pathY, last = pv.length - 1
    if (prev.kind === 'linger') frame.cy += (prev.y - pv[0]) * (1 - smooth(0, ramp, u))
    if (next.kind === 'linger') frame.cy += (next.y - pv[last]) * smooth(leg.duration - ramp, leg.duration, u)
  } else {
    frame.cx = leg.x; frame.cz = leg.z; frame.cy = leg.y
    // Turning by angle through the stop, from the way it arrived to the way it will leave, so the
    // family's heading never snaps.
    const prevLeg = legs[(k - 1 + L) % L], nextLeg = legs[(k + 1) % L]
    const [ax, az] = prevLeg.kind === 'travel' ? travelEnd(prevLeg, true) : [0, 1]
    const [bx, bz] = nextLeg.kind === 'travel' ? travelEnd(nextLeg, false) : [ax, az]
    const a0 = Math.atan2(ax, az)
    let da = Math.atan2(bx, bz) - a0
    if (da > Math.PI) da -= TAU
    else if (da < -Math.PI) da += TAU
    const turnAng = a0 + da * smooth(0.25, 0.75, (tau - leg.start) / Math.max(1, leg.duration))
    frame.fx = Math.sin(turnAng); frame.fz = Math.cos(turnAng)
  }
  // Formation slot: right is (fz, -fx) in a right-handed y-up world looking along forward.
  const rx = frame.fz, rz = -frame.fx
  const sw = TAU * (m.swayRate * t + m.sway)
  // A slow breathing sway, small against the formation's spacing so neighbours never meet.
  const slotX = m.slotX + Math.sin(sw) * 0.6
  const slotY = m.slotY + Math.sin(sw * 1.37 + 1.1) * 0.4
  let fxp = frame.cx + rx * slotX - frame.fx * m.slotZ
  let fzp = frame.cz + rz * slotX - frame.fz * m.slotZ
  let fyp = frame.cy + slotY
  // Ring: the linger leg this time belongs to, or the neighbouring one blending in.
  let ring = 0
  let ringLeg: WhaleSharkLeg | null = null
  if (leg.kind === 'linger') { ringLeg = leg; ring = ringWindow(plan, fam, leg, tau) }
  else {
    const prev = legs[(k - 1 + L) % L], next = legs[(k + 1) % L]
    const wp = prev.kind === 'linger' ? ringWindow(plan, fam, prev, tau) : 0
    const wn = next.kind === 'linger' ? ringWindow(plan, fam, next, tau) : 0
    if (wp >= wn && wp > 0) { ringLeg = prev; ring = wp } else if (wn > 0) { ringLeg = next; ring = wn }
  }
  out.mood = leg.mood
  out.fx = frame.fx; out.fz = frame.fz
  if (ringLeg && ring > 0) {
    ringCentre(plan, fam, ringLeg, tau, ringC)
    // Bring the ring centre into the formation's unwrapped frame.
    const ccx = fxp + wrapDelta(fxp, ringC.x, plan.size)
    const ccz = fzp + wrapDelta(fzp, ringC.z, plan.size)
    let d = tau - ringLeg.start
    if (d < -plan.cycle / 2) d += plan.cycle
    else if (d > plan.cycle / 2) d -= plan.cycle
    const slots = ringSlots(fam, ringLeg)
    const a = TAU * (slots.start[mi] + slots.spin * d)
    const R = ringLeg.ringR * m.ringR
    const ry = ringLeg.y + m.ringY + Math.sin(sw * 0.8) * 0.5
    const px = ccx + Math.cos(a) * R, pz = ccz + Math.sin(a) * R
    fxp += (px - fxp) * ring
    fzp += (pz - fzp) * ring
    fyp += (ry - fyp) * ring
    // Heading: the ring's tangent, the way it turns, blended with the formation's.
    const turn = slots.spin >= 0 ? 1 : -1
    const hx = frame.fx + (-Math.sin(a) * turn - frame.fx) * ring
    const hz = frame.fz + (Math.cos(a) * turn - frame.fz) * ring
    const hl = Math.sqrt(hx * hx + hz * hz) || 1
    out.fx = hx / hl; out.fz = hz / hl
  }
  out.x = fxp; out.y = fyp; out.z = fzp
  out.bank = 0
  out.pitch = 0
  out.arch = 0
  // Events on top.
  for (const e of fam.events) {
    if (e.member !== mi) continue
    let d = tau - e.start
    if (d < 0) d += plan.cycle
    if (d < 0 || d > e.duration) continue
    const u = d / e.duration
    if (e.mood === 'solo') solo(plan, fam, e, u, out)
    else if (e.mood === 'breach') breach(plan, m.length, e, u, out, frame.fx, frame.fz, omitLeap)
    else curious(plan, e, u, interest, out)
  }
}

/** The family's formation forward at the middle of an event, fixed for the event. */
function eventFrame(plan: WhaleSharkPlan, fam: WhaleSharkFamily, e: WhaleSharkEvent): [number, number] {
  const mid = posMod(e.start + e.duration / 2, plan.cycle)
  const leg = fam.legs[legIndexAt(fam, mid)]
  if (leg.kind === 'travel') {
    const f = { cx: 0, cy: 0, cz: 0, fx: 0, fz: 1 }
    travelAt(leg, mid - leg.start, f)
    return [f.fx, f.fz]
  }
  return [0, 1]
}

function solo(plan: WhaleSharkPlan, fam: WhaleSharkFamily, e: WhaleSharkEvent, u: number, out: { x: number; z: number; mood: WhaleSharkMood }): void {
  const [fx, fz] = eventFrame(plan, fam, e)
  // dirX is rightward, dirZ backward, in the family frame at the event's middle.
  const rx = fz, rz = -fx
  const ox = rx * e.dirX - fx * e.dirZ, oz = rz * e.dirX - fz * e.dirZ
  // Out along the lobe and back by a slightly different way, so a rejoin reads as a loop.
  const out1 = e.reach * bell(u)
  const side = e.reach * 0.35 * bell(u) * (1 - 2 * u) * 2
  out.x += ox * out1 + (-oz) * side
  out.z += oz * out1 + ox * side
  out.mood = 'solo'
}

/**
 * Fluid arched whale-style breach profile (#1150), shared between scheduled breaches (`pose.ts`)
 * and live towed breaches (`interaction.ts`).
 *
 * Returns vertical height `y`, horizontal forward carry fraction `surge01` (0..1), spine arch
 * (`-1` takeoff pull-up to `+1` convex airborne crest), roll `bank`, and small nose-lead pitch
 * offset `pitchLead` so the shark arcs smoothly forward rather than rising vertically like a
 * submarine missile.
 */
export function archedBreachSample(
  u: number, length: number, sea: number, baseY: number, rollSign = 1, topScale = BREACH_TOP,
): { y: number; arch: number; bank: number; pitchLead: number; airborne: number } {
  const y0 = Math.min(baseY, sea - 1 - 0.12 * length)
  const top = sea + topScale * length
  // Gathering dive (u = 0..0.28) to build power before breaking the surface.
  const dip = gatheringDip(u)
  // Ballistic arching leap (u = 0.18..0.74): smooth takeoff, high forward crest at u = 0.46, angled entry dive.
  const s = Math.min(1, Math.max(0, (u - 0.18) / 0.56))
  const arc = s > 0 && s < 1 ? Math.pow(Math.sin(Math.PI * s), 1.35) : 0
  const y = y0 + (top - y0) * arc - dip
  // Spine flex: slight upward pull-up as it accelerates out, then lush convex whale arch over the crest and entry.
  const pullUp = -0.32 * bell((u - 0.12) / 0.22)
  const crestArch = 1.0 * bell((u - 0.24) / 0.54)
  const arch = pullUp + crestArch
  // Subtle, graceful whale lean (~24 deg) keeping the luminous spotted back facing skyward over the arc.
  const bank = 0.42 * bell((u - 0.30) / 0.52) * rollSign
  // Subtle nose-lead matching the spine flex (main pitch follows the real velocity tangent).
  const pitchLead = 0.12 * bell((u - 0.16) / 0.24) - 0.08 * bell((u - 0.56) / 0.22)
  const airborne = Math.max(0, Math.min(1, (y - sea) / Math.max(1, top - sea)))
  return { y, arch, bank, pitchLead, airborne }
}

const gatheringDip = (u: number) => 2.2 * bell(u / .28)

/**
 * A breach is a fluid, forward-momentum arched whale-style leap (#1150, #717): a gathering dip,
 * a brisk forward-angled climb lifting the whole body clear above the sea, a curving convex crest
 * rolling onto its side, and an angled nose-first plunge back underwater.
 */
function breach(plan: WhaleSharkPlan, length: number, e: WhaleSharkEvent, u: number,
  out: { x: number; y: number; z: number; mood: WhaleSharkMood; pitch: number; bank: number; arch: number },
  fx: number, fz: number, omitLeap: boolean): void {
  // Forward carry through takeoff, crest, and descent; eases gently underwater after splashdown.
  const cruiseScale = Math.min(1, Math.max(0.2, plan.cruise / 5))
  // A late cancellation keeps the gathering dip and the distance
  // already travelled. Ease back onto the route under the boat.
  const carry = omitLeap ? smooth(.08, .62, Math.min(.18, u)) * (1 - smooth(.18, .46, u))
    : smooth(.08, .62, u) - smooth(.68, 1, u)
  const surge = BREACH_SURGE * length * cruiseScale * carry
  out.x += fx * surge
  out.z += fz * surge
  if (omitLeap) {
    out.y = Math.min(out.y, plan.sea - 1 - .12 * length) - gatheringDip(u)
    return
  }
  const rollSign = (e.member & 1) === 0 ? 1 : -1
  const sample = archedBreachSample(u, length, plan.sea, out.y, rollSign, BREACH_TOP)
  out.y = sample.y
  out.pitch = sample.pitchLead
  out.bank = sample.bank
  out.arch = sample.arch
  out.mood = 'breach'
}

/** How high a breach lifts the body's centre above the surface, as a share of its length. */
export const BREACH_TOP = 0.45
/** How far ahead of its place a scheduled breach carries the body, as a share of its length. */
export const BREACH_SURGE = 0.76

function curious(
  plan: WhaleSharkPlan, e: WhaleSharkEvent, u: number, interest: WhaleSharkInterest | null,
  out: { x: number; y: number; z: number; mood: WhaleSharkMood },
): void {
  out.mood = 'curious'
  const w = smooth(0, 0.2, u) * (1 - smooth(0.8, 1, u))
  if (!interest) {
    // No one to visit: a lazy lobe out to the side and back.
    out.x += 22 * bell(u)
    return
  }
  // Hold about 12 m off the player, circling once across the visit.
  const ix = out.x + wrapDelta(out.x, interest.x, plan.size)
  const iz = out.z + wrapDelta(out.z, interest.z, plan.size)
  const a = TAU * 0.8 * u + Math.atan2(out.z - iz, out.x - ix)
  let tx = ix + Math.cos(a) * 12, tz = iz + Math.sin(a) * 12
  let dx = tx - out.x, dz = tz - out.z
  const d = Math.sqrt(dx * dx + dz * dz)
  if (d > e.reach) { tx = out.x + dx * e.reach / d; tz = out.z + dz * e.reach / d; dx = tx - out.x; dz = tz - out.z }
  const ty = Math.min(interest.y, plan.sea - 3)
  out.x += dx * w
  out.z += dz * w
  out.y += (Math.max(out.y - 10, ty) - out.y) * w
}

const newPlaced = (): Placed => ({ x: 0, y: 0, z: 0, mood: 'migrating', bank: 0, pitch: 0, arch: 0, fx: 0, fz: 1 })
const p0 = newPlaced(), qm = newPlaced(), qp = newPlaced(), pm = newPlaced(), pp = newPlaced()

// The undisturbed route. The same coordinates drive the pass planner and
// the poses, including when a family meets an unscheduled neighbour.
const familyCaches = new WeakMap<WhaleSharkFamily, Map<string, Placed[]>>()
/**
 * Each member's place round a stop's ring, as a fraction of a turn: dealt in the order the
 * members arrive round the stop in their travelling formation, and turned as a whole to the
 * least total move, so the family closes into its ring without anyone crossing it. The adults
 * share the outer ring evenly, the young the inner. Cached per stop.
 */
interface Orbit { start: Float64Array; spin: number }
const slotCache = new WeakMap<WhaleSharkLeg, Orbit>()
function ringSlots(fam: WhaleSharkFamily, leg: WhaleSharkLeg): Orbit {
  const cached = slotCache.get(leg)
  if (cached) return cached
  const k = fam.legs.indexOf(leg), L = fam.legs.length
  const prev = fam.legs[(k - 1 + L) % L]
  const [fx, fz] = prev.kind === 'travel' ? travelEnd(prev, true) : [0, 1]
  const rx = fz, rz = -fx
  const n = fam.members.length
  const start = new Float64Array(n)
  for (const adult of [true, false]) {
    const group: { mi: number; bearing: number }[] = []
    fam.members.forEach((m, mi) => {
      if (m.adult !== adult) return
      const ox = rx * m.slotX - fx * m.slotZ, oz = rz * m.slotX - fz * m.slotZ
      group.push({ mi, bearing: posMod(Math.atan2(oz, ox) / TAU, 1) })
    })
    if (!group.length) continue
    group.sort((p, q) => p.bearing - q.bearing || p.mi - q.mi)
    // The common turn: the circular mean of each member's bearing less its even slot.
    let sx = 0, sz = 0
    group.forEach((g, i) => { const off = TAU * (g.bearing - i / group.length); sx += Math.cos(off); sz += Math.sin(off) })
    const turn = Math.atan2(sz, sx) / TAU
    group.forEach((g, i) => { start[g.mi] = posMod(turn + i / group.length, 1) })
  }
  // Finish facing the outgoing route. An arbitrary final angle can
  // swap the two leaders through the centre as they form up. Change
  // the total by at most half a turn, shared over the entire stop.
  const next = fam.legs[(k + 1) % L]
  const [nx, nz] = next.kind === 'travel' ? travelEnd(next, false) : [fx, fz]
  const bend = (Math.atan2(fx, fz) - Math.atan2(nx, nz)) / TAU
  const turns = Math.round(leg.spin * leg.duration - bend) + bend
  const orbit = { start, spin: turns / leg.duration }
  slotCache.set(leg, orbit)
  return orbit
}

function familyAt(plan: WhaleSharkPlan, fam: WhaleSharkFamily, tau: number, t: number, interest: WhaleSharkInterest | null): Placed[] {
  // Keyed by the family object itself, so two plans (two worlds, the same seed) never share.
  let familyCache = familyCaches.get(fam)
  if (!familyCache) familyCaches.set(fam, (familyCache = new Map()))
  const key = `${t}|${interest ? `${interest.x},${interest.y},${interest.z}` : '-'}`
  let all = familyCache.get(key)
  if (all) return all
  if (familyCache.size > 128) familyCache.clear()
  all = fam.members.map(() => newPlaced())
  for (let mi = 0; mi < fam.members.length; mi++) placeAt(plan, fam, mi, tau, t, interest, all[mi])
  // Only a breach leaves the water.
  for (let i = 0; i < all.length; i++) {
    if (all[i].mood === 'breach') continue
    const top = plan.sea - 1 - 0.12 * fam.members[i].length
    if (all[i].y > top) all[i].y = top
  }
  familyCache.set(key, all)
  return all
}

export function warmSharkPoses(plan: WhaleSharkPlan, t: number): Generator<void> {
  return warmPassingSteps(plan, t, (f, time) => familyAt(plan, f, cycleTime(plan, f, time), time, null))
}

// Reserve the undisturbed route before adding the room's optional visit.
// The route check below runs on the itinerary, before this chart is built.
function passUnder(plan: WhaleSharkPlan, fam: WhaleSharkFamily, mi: number, t: number, p: Placed): number {
  const drop = passingDepth(plan, fam.index, mi, t, (f, time) => familyAt(plan, f, cycleTime(plan, f, time), time, null))
  if (!drop) return 0
  if (drop < 0) {
    const top = plan.sea - 1 - .12 * fam.members[mi].length
    return Math.max(drop, Math.min(0, p.y - top))
  }
  const bed = plan.sea - plan.grid.depth[cellOf(plan.grid, plan.size, p.x, p.z)]
  return Math.min(drop, Math.max(0, p.y - bed - .12 * fam.members[mi].length - BED_CLEARANCE * .25 - .01))
}

/** Borrow the same separated positions as the drawn poses, without sampling velocity or turn. */
export function familyPositions(plan: WhaleSharkPlan, fi: number, t: number, interest: WhaleSharkInterest | null = null): readonly Readonly<Placed>[] {
  const family = plan.families[fi]
  const at = familyAt(plan, family, cycleTime(plan, family, t), t, interest)
  return at.map((p, i) => {
    const drop = passUnder(plan, family, i, t, p)
    return drop ? { ...p, y: p.y - drop } : p
  })
}

/** Copy one sample. Derivatives use their own copies of the cached route. */
function placeClear(plan: WhaleSharkPlan, fam: WhaleSharkFamily, mi: number, tau: number, t: number, interest: WhaleSharkInterest | null, out: Placed, omitLeap: boolean): void {
  Object.assign(out, familyAt(plan, fam, tau, t, interest)[mi])
  if (omitLeap && out.mood === 'breach') {
    placeAt(plan, fam, mi, tau, t, interest, out, true)
    out.y = Math.min(out.y, plan.sea - 1 - .12 * fam.members[mi].length)
  }
}

/**
 * Where member `mi` of family `fi` is at room time `t`, and how it moves. Writes `out` and
 * returns it. `interest` is the point a curious adult visits (see `curiousTarget`).
 */
export function whaleSharkPose(
  plan: WhaleSharkPlan, fi: number, mi: number, t: number, out: WhaleSharkPose,
  interest: WhaleSharkInterest | null = null,
  traffic?: SharkTraffic,
): WhaleSharkPose {
  return samplePose(plan, fi, mi, t, out, interest, true, traffic)
}

function samplePose(plan: WhaleSharkPlan, fi: number, mi: number, t: number, out: WhaleSharkPose,
  interest: WhaleSharkInterest | null, passing: boolean, traffic?: SharkTraffic): WhaleSharkPose {
  const fam = plan.families[fi]
  const tau = cycleTime(plan, fam, t)
  let skip = false
  // All five samples have to agree about the launch, including the
  // heading samples outside the event and across the cycle boundary.
  if (traffic) for (const e of fam.events) {
    if (e.mood !== 'breach' || e.member !== mi) continue
    const elapsed = posMod(tau - e.start + H, plan.cycle) - H
    if (elapsed > e.duration + H) continue
    skip = traffic.skip(plan, e, fam.members[mi].length, t, t - elapsed,
      at => familyAt(plan, fam, cycleTime(plan, fam, at), at, null)[mi])
    break
  }
  placeClear(plan, fam, mi, posMod(tau - H, plan.cycle), t - H, interest, pm, skip)
  placeClear(plan, fam, mi, posMod(tau + H, plan.cycle), t + H, interest, pp, skip)
  placeClear(plan, fam, mi, posMod(tau - HV, plan.cycle), t - HV, interest, qm, skip)
  placeClear(plan, fam, mi, posMod(tau + HV, plan.cycle), t + HV, interest, qp, skip)
  placeClear(plan, fam, mi, tau, t, interest, p0, skip)
  if (passing) {
    p0.y -= passUnder(plan, fam, mi, t, p0)
    qm.y -= passUnder(plan, fam, mi, t - HV, qm)
    qp.y -= passUnder(plan, fam, mi, t + HV, qp)
  }
  const size = plan.size
  // Heading and turn over the long window, on the wrapping world.
  const ax = wrapDelta(p0.x, pm.x, size), az = wrapDelta(p0.z, pm.z, size)
  const bx = wrapDelta(p0.x, pp.x, size), bz = wrapDelta(p0.z, pp.z, size)
  const sx = (bx - ax) / (2 * H), sz = (bz - az) / (2 * H)
  const accx = (bx + ax) / (H * H), accz = (bz + az) / (H * H)
  const hs = Math.sqrt(sx * sx + sz * sz)
  // Velocity over the short window.
  const vx = (wrapDelta(p0.x, qp.x, size) - wrapDelta(p0.x, qm.x, size)) / (2 * HV)
  const vz = (wrapDelta(p0.z, qp.z, size) - wrapDelta(p0.z, qm.z, size)) / (2 * HV)
  const vy = (qp.y - qm.y) / (2 * HV)
  const hv = Math.sqrt(vx * vx + vz * vz)
  out.x = wrapCoord(p0.x, size)
  out.y = p0.y
  out.z = wrapCoord(p0.z, size)
  out.vx = vx; out.vy = vy; out.vz = vz
  out.speed = Math.sqrt(hv * hv + vy * vy)
  // A drifting shark keeps the heading of its formation rather than spinning on noise.
  if (hs > 0.05) out.yaw = Math.atan2(sx, sz)
  else {
    const leg = fam.legs[legIndexAt(fam, tau)]
    out.yaw = leg.kind === 'travel' ? Math.atan2(...travelEnd(leg, false)) : 0
  }
  // d(yaw)/dt for yaw = atan2(vx, vz).
  out.turn = hs > 0.3 ? (sz * accx - sx * accz) / (hs * hs) : 0
  // Follow the climb all the way through a pass. As for yaw, a nearly
  // stationary swimmer needn't turn on small changes in the swell.
  // The nose leads the centre and the tail follows it. At low speed
  // take at least a body length over the same interval used for yaw.
  const run = p0.mood === 'breach' ? 2.0 : fam.members[mi].length / (2 * H)
  const pitch = Math.atan2(vy, Math.max(hv, run)) + p0.pitch
  out.pitch = Math.max(-1.1, Math.min(1.1, pitch))
  // A visible roll into every turn, as a heavy body leans on the water.
  out.bank = Math.max(-0.6, Math.min(0.6, out.turn * hs * 0.25)) + p0.bank
  out.arch = p0.arch
  const m = fam.members[mi]
  // Beat rate is the animal's own; the stroke's size follows speed in the shader.
  out.tail = TAU * m.beat * t + (m.spotSeed & 1023) / 163
  out.mood = p0.mood
  return out
}

/**
 * Whom a curious adult visits: the room player whose id ranks first for this visit's key and
 * this cycle. Every client in the room holds the same roster, so every client picks the same
 * player. Players who are not in the water near the family are skipped by the caller.
 */
export function curiousPick(plan: WhaleSharkPlan, fi: number, t: number, ids: readonly number[]): number {
  const fam = plan.families[fi]
  const visit = fam.events.find(e => e.mood === 'curious')
  if (!visit || !ids.length) return -1
  const round = Math.floor((t + fam.phase) / plan.cycle)
  let best = -1, bestH = -1
  for (const id of ids) {
    const h = hash2(id, round, visit.key) >>> 0
    if (h > bestH || (h === bestH && id < best)) { bestH = h; best = id }
  }
  return best
}

/** The curious visit active for a family at time t, or null. */
export function activeCurious(plan: WhaleSharkPlan, fi: number, t: number): WhaleSharkEvent | null {
  const fam = plan.families[fi]
  const tau = cycleTime(plan, fam, t)
  for (const e of fam.events) {
    if (e.mood !== 'curious') continue
    const d = tau - e.start
    if (d >= 0 && d <= CURIOUS_SECONDS) return e
  }
  return null
}

/**
 * The clock a client draws sharks by. It follows the room clock, but never jumps while this
 * client is towed by a shark: after a pause, a backgrounded tab or a clock change it runs up to
 * half as fast again until it has caught up, so the anchor's velocity stays continuous. When
 * not towed it snaps across a large gap at once (the sharks are simply where they now are).
 */
export class WhaleSharkClock {
  t = Number.NaN
  /** The current rate against real time: 1 when caught up. Scale anchor velocities by it. */
  rate = 1
  static readonly SNAP_GAP = 20
  static readonly MAX_RATE = 1.5
  static readonly MIN_RATE = 0.5

  step(dt: number, room: number, towed: boolean): number {
    const step = Math.min(0.25, Math.max(0, Number.isFinite(dt) ? dt : 0))
    if (!Number.isFinite(room)) return this.t
    if (!Number.isFinite(this.t)) { this.t = room; this.rate = 1; return this.t }
    // Never snap to a live room clock on a zero-dt paused or capture frame (#796).
    if (step <= 0) return this.t
    const gap = room - (this.t + step)
    if (!towed && Math.abs(gap) > WhaleSharkClock.SNAP_GAP) { this.t = room; this.rate = 1; return this.t }
    // Close the gap over about eight seconds, within the rate limits.
    const rate = Math.min(WhaleSharkClock.MAX_RATE, Math.max(WhaleSharkClock.MIN_RATE, 1 + gap / 8))
    // Ease the rate itself so the anchor's acceleration stays bounded too.
    this.rate += (rate - this.rate) * Math.min(1, step * 2)
    this.t += step * this.rate
    return this.t
  }
}

/**
 * A hook point on a shark: world position and velocity of a point fixed in its body frame
 * (`along` forward from the body centre, `side` to its right, `up`). The body's bend is
 * ignored; the hook rides the shark's back near the dorsal fin, where the bend is least.
 */
export function anchorOf(pose: WhaleSharkPose, along: number, side: number, up: number, rate: number,
  out: { x: number; y: number; z: number; vx: number; vy: number; vz: number }): void {
  const cy = Math.cos(pose.yaw), sy = Math.sin(pose.yaw)
  const cp = Math.cos(pose.pitch), sp = Math.sin(pose.pitch)
  const cb = Math.cos(pose.bank), sb = Math.sin(pose.bank)
  // Forward, right and up of the body.
  const fx = sy * cp, fy = sp, fz = cy * cp
  const r0x = cy, r0z = -sy
  const u0x = -sy * sp, u0y = cp, u0z = -cy * sp
  const rx = r0x * cb + u0x * sb, ry = u0y * sb, rz = r0z * cb + u0z * sb
  const ux = -r0x * sb + u0x * cb, uy = u0y * cb, uz = -r0z * sb + u0z * cb
  out.x = pose.x + fx * along + rx * side + ux * up
  out.y = pose.y + fy * along + ry * side + uy * up
  out.z = pose.z + fz * along + rz * side + uz * up
  out.vx = pose.vx * rate
  out.vy = pose.vy * rate
  out.vz = pose.vz * rate
}

/** Inverse of `anchorOf`'s position: a world point in a shark's body frame. */
export function bodyPointOf(pose: WhaleSharkPose, x: number, y: number, z: number, size: number): { along: number; side: number; up: number } {
  const dx = size > 0 ? wrapDelta(pose.x, x, size) : x - pose.x
  const dy = y - pose.y
  const dz = size > 0 ? wrapDelta(pose.z, z, size) : z - pose.z
  const cy = Math.cos(pose.yaw), sy = Math.sin(pose.yaw)
  const cp = Math.cos(pose.pitch), sp = Math.sin(pose.pitch)
  const cb = Math.cos(pose.bank), sb = Math.sin(pose.bank)
  const fx = sy * cp, fy = sp, fz = cy * cp
  const r0x = cy, r0z = -sy
  const u0x = -sy * sp, u0y = cp, u0z = -cy * sp
  const rx = r0x * cb + u0x * sb, ry = u0y * sb, rz = r0z * cb + u0z * sb
  const ux = -r0x * sb + u0x * cb, uy = u0y * cb, uz = -r0z * sb + u0z * cb
  return { along: dx * fx + dy * fy + dz * fz, side: dx * rx + dy * ry + dz * rz, up: dx * ux + dy * uy + dz * uz }
}

/**
 * Check a plan against its own water: every member, at every moment of the cycle sampled
 * each `step` seconds, sits over ocean deep enough to clear its body. A solo roam or a curious
 * visit's lazy lobe that leaves the water is dropped; a ring too wide for its stop is drawn in.
 * A curious visit to a player is checked where it is chosen: only a player over safe water is
 * visited (WhaleSharks.curiousFor). Deterministic: the same plan always
 * vets the same way.
 */
export function vetPlan(plan: WhaleSharkPlan, step = 2): WhaleSharkPlan {
  return drain(vetPlanSteps(plan, step))
}

// A swimmer travelling underneath another cannot launch straight through it.
// Find a clear stretch of travel before committing to a breach. Include the
// approach and recovery so a lower swimmer can ease out of its dive first.
function* launchWindows(plan: WhaleSharkPlan): Generator<SliceStep, void> {
  const p = newPlaced(), q = newPlaced()
  for (const fam of plan.families) {
    for (const e of fam.events.slice()) {
      if (e.mood !== 'breach') continue
      const start = e.start, length = fam.members[e.member].length
      let clear = false
      for (let attempt = 0; attempt < 24 && !clear; attempt++) {
        const when = posMod(start + attempt * plan.cycle / 24, plan.cycle)
        const leg = fam.legs[legIndexAt(fam, when)]
        if (leg.kind !== 'travel' || when < leg.start + leg.ramp || when + e.duration > leg.start + leg.duration - leg.ramp) continue
        if (fam.events.some(o => o !== e && o.member === e.member && when < o.start + o.duration + 20 && o.start < when + e.duration + 20)) continue
        e.start = when
        clear = true
        for (let i = -6; i <= e.duration + 6 && clear; i++) {
          if (i % 4 === 0) yield
          const t = when + i - fam.phase
          placeAt(plan, fam, e.member, cycleTime(plan, fam, t), t, null, p)
          const bed = plan.sea - plan.grid.depth[cellOf(plan.grid, plan.size, p.x, p.z)]
          if (p.y - .12 * length < bed + BED_CLEARANCE * .25) { clear = false; break }
          for (const f of plan.families) {
            for (let j = 0; j < f.members.length; j++) {
              if (f === fam && j === e.member) continue
              placeAt(plan, f, j, cycleTime(plan, f, t), t, null, q)
              // Include a metre of sway on each route in later cycles.
              const dx = wrapDelta(p.x, q.x, plan.size), dz = wrapDelta(p.z, q.z, plan.size)
              const span = length + f.members[j].length
              if (Math.hypot(dx, dz) >= .6 * span + 2) continue
              // In travelling formation a neighbour can be alongside
              // the launch without crossing it. Check the beam there,
              // retaining the full turning circle on crossing courses.
              if (f === fam && q.mood === 'migrating' && Math.abs(dx * p.fz - dz * p.fx) > .2 * span + 1.25) continue
              clear = false
            }
          }
        }
      }
      if (!clear) fam.events.splice(fam.events.indexOf(e), 1)
    }
    fam.events.sort((a, b) => a.start - b.start || a.member - b.member)
    familyCaches.delete(fam)
  }
}

export function* vetPlanSteps(plan: WhaleSharkPlan, step = 2): Generator<SliceStep, WhaleSharkPlan> {
  yield* launchWindows(plan)
  const pose = newPose()
  const unsound = new Set<number>()
  for (let fi = 0; fi < plan.families.length; fi++) {
    const fam = plan.families[fi]
    let sound = false
    for (let pass = 0; pass < 4; pass++) {
      const bad = yield* firstFaultSteps(plan, fi, step, pose)
      if (!bad) { sound = true; break }
      familyCaches.delete(fam)
      if (bad.event) fam.events = fam.events.filter(e => e !== bad.event)
      else if (bad.leg) {
        bad.leg.ringR *= 0.6
        if (pass >= 2 && bad.leg.partner >= 0) {
          const other = plan.families[bad.leg.partner]
          for (const l of other?.legs ?? []) if (l.partner === fi) l.partner = -1
          bad.leg.partner = -1
        }
      } else break
    }
    // A sound one has just been followed through its whole cycle, and nothing has changed since (#1113).
    if (!sound && (yield* firstFaultSteps(plan, fi, step, pose))) unsound.add(fi)
  }
  if (!unsound.size) return plan
  // A family that still leaves its water is not drawn at all: a shark is never shown over land.
  const kept = plan.families.filter((_, fi) => !unsound.has(fi))
  const remap = new Map<number, number>()
  plan.families.forEach((fam, fi) => { if (!unsound.has(fi)) remap.set(fi, kept.indexOf(fam)) })
  for (const fam of kept) {
    fam.index = remap.get(fam.index) ?? fam.index
    for (const leg of fam.legs) if (leg.partner >= 0) leg.partner = remap.get(leg.partner) ?? -1
  }
  plan.families = kept
  return plan
}

interface Fault { t: number; member: number; event: WhaleSharkEvent | null; leg: WhaleSharkLeg | null }
/** The first place a member is out of its water, with what put it there. Null when the whole cycle is sound. */
export function firstFault(plan: WhaleSharkPlan, fi: number, step: number, pose = newPose()):
  { t: number; member: number; event: WhaleSharkEvent | null; leg: WhaleSharkLeg | null } | null {
  return drain(firstFaultSteps(plan, fi, step, pose))
}

function* firstFaultSteps(plan: WhaleSharkPlan, fi: number, step: number, pose: WhaleSharkPose): Generator<SliceStep, ReturnType<typeof firstFault>> {
  const fam = plan.families[fi]
  let n = 0
  for (let t = 0; t < plan.cycle; t += step) {
    if (++n % 12 === 0) yield
    // Evaluate at room time t - phase so the cycle time runs 0..cycle.
    const room = t - fam.phase
    for (let mi = 0; mi < fam.members.length; mi++) {
      samplePose(plan, fi, mi, room, pose, null, false)
      if (soundAt(plan, pose, fam.members[mi].length)) continue
      const tau = cycleTime(plan, fam, room)
      // A roam of its own (solo, or a curious visit's lazy lobe) is dropped; a breach only rises.
      const event = fam.events.find(e => e.member === mi && e.mood !== 'breach' && posMod(tau - e.start, plan.cycle) <= e.duration) ?? null
      const leg = fam.legs[legIndexAt(fam, tau)]
      const near = leg.kind === 'linger' ? leg : (fam.legs.find(l => l.kind === 'linger' && ringWindow(plan, fam, l, tau) > 0) ?? null)
      return { t, member: mi, event, leg: event ? null : near }
    }
  }
  return null
}

/**
 * Is a shark at this pose in liquid water ocean, its body clear of the bed? A breaching shark
 * may rise through the surface; it must still be over open ocean.
 */
export function soundAt(plan: WhaleSharkPlan, pose: WhaleSharkPose, length: number): boolean {
  if (![pose.x, pose.y, pose.z, pose.vx, pose.vy, pose.vz, pose.yaw, pose.pitch, pose.bank, pose.tail].every(Number.isFinite)) return false
  const grid = plan.grid
  if (!grid.n) return false
  const depth = grid.depth[cellOf(grid, plan.size, pose.x, pose.z)]
  if (!(depth > 0)) return false
  const bed = plan.sea - depth
  const half = 0.12 * length
  return pose.y - half >= bed + BED_CLEARANCE * 0.25
}
