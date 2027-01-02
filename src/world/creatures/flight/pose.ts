/**
 * Flying animals (issue #863): a plan and the room clock in, one bird's place and wings out.
 *
 * Everything here is a pure function of the circuit and the time, so two clients with the same
 * clock draw the same bird. Heading and pitch follow the velocity along the curve; bank is the
 * angle whose tangent is sideways acceleration over gravity, which is what makes a soaring turn
 * look held up by air instead of slid along a rail. Wing shape comes from what the bird is doing
 * on each side of the moment, blended across the stretch between two knots.
 */
import {
  MODE_FLAP, MODE_GLIDE, MODE_KITE, MODE_PERCH, MODE_ROLL, MODE_SOAR, MODE_STOOP,
  requiredClearance, sampleSegment, type FlightPath, type FlightSample, type Knot,
} from './plan'

export interface FlightPose {
  x: number; y: number; z: number
  /** Heading about +Y (model +X is forward), pitch about +Z (nose up positive), roll about +X (right wing down positive). Apply in the order Y, Z, X. */
  yaw: number; pitch: number; roll: number
  /** Metres a second. */
  speed: number
  /** 0 folded .. 1 spread. */
  spread: number
  /** 0 straight .. 1 wrist drawn back. */
  flex: number
  /** 0 .. 1 tucked for a dive. */
  tuck: number
  /** How hard it is flapping, 0 .. 1. */
  flapping: number
  /** 0 tail closed .. 1 fanned. */
  tail: number
  /** 0 legs away .. 1 legs down. */
  legs: number
  /** 0 upright on a perch .. 1 level in flight. */
  level: number
  /** 1 while sitting on a perch, falling to 0 as it leaves. */
  perched: number
  /** Signed seconds from the push or the first contact, on the stretches adjoining a seat. */
  launch?: number
  landing?: number
  /** Index of the knot the bird last passed. */
  knot: number
}

export function newFlightPose(): FlightPose {
  return { x: 0, y: 0, z: 0, yaw: 0, pitch: 0, roll: 0, speed: 0, spread: 0, flex: 0, tuck: 0, flapping: 0, tail: 0, legs: 1, level: 0, perched: 1, knot: 0 }
}

// spread, flex, tuck, flapping, tail, legs, level
const SHAPES: readonly (readonly number[])[] = []
;(SHAPES as number[][])[MODE_PERCH] = [0, 0, 0, 0, 0, 1, 0]
;(SHAPES as number[][])[MODE_FLAP] = [1, .15, 0, 1, .35, 0, 1]
;(SHAPES as number[][])[MODE_SOAR] = [1, 0, 0, 0, .8, 0, 1]
;(SHAPES as number[][])[MODE_GLIDE] = [1, .5, 0, 0, .2, 0, 1]
;(SHAPES as number[][])[MODE_KITE] = [1, .22, 0, .18, 1, .25, 1]
;(SHAPES as number[][])[MODE_STOOP] = [.25, 1, 1, 0, 0, 0, 1]
;(SHAPES as number[][])[MODE_ROLL] = [1, .4, 0, 0, .3, 0, 1]

/** One part of the shape between two knots, `e` of the way along. A stoop is a glide until the bird falls (`shut`). */
function shapeAt(a: number, b: number, k: number, e: number, shut: number): number {
  const glide = SHAPES[MODE_GLIDE][k]
  const from = a === MODE_STOOP ? glide + (SHAPES[a][k] - glide) * shut : SHAPES[a][k]
  const to = b === MODE_STOOP ? glide + (SHAPES[b][k] - glide) * shut : SHAPES[b][k]
  return from + (to - from) * e
}

const G = 9.81
const scratch = {} as FlightSample

/** An angle brought into (-pi, pi]. */
function shortest(a: number): number {
  a %= Math.PI * 2
  return a > Math.PI ? a - Math.PI * 2 : a <= -Math.PI ? a + Math.PI * 2 : a
}

/** The segment of the circuit that holds time `t` (already within one period). */
function segmentAt(knots: readonly Knot[], t: number): number {
  let lo = 0, hi = knots.length - 2
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1
    if (knots[mid].t <= t) lo = mid
    else hi = mid - 1
  }
  return lo
}

/** Time `t` brought within one circuit. */
function within(path: FlightPath, t: number): number {
  t %= path.period
  return t < 0 ? t + path.period : t
}

function ease(fraction: number) {
  const s = Math.min(1, Math.max(0, fraction))
  return s * s * (3 - 2 * s)
}

/** The eased fraction of segment `i` at circuit time `t`. */
function eased(knots: readonly Knot[], i: number, t: number): number {
  const a = knots[i], b = knots[i + 1], h = b.t - a.t
  return h > 0 ? ease((t - a.t) / h) : 0
}

// ------------------------------------------------------------------------------------------
// A companion: the lead's finished curve, to one side (#863)
// ------------------------------------------------------------------------------------------

/** Seconds of the lead's curve each way the companion takes its sideways direction from. */
const CHORD = 2
/** A turn of the lead's within this many seconds keeps the companion in close, fading out over as many again. */
const NEAR = 3, FADE = 3
const leadSample = {} as FlightSample, leadNow = {} as FlightSample
const at = { x: 0, y: 0, z: 0 }

/** The radius of the lead's turn at knot `k`, from the chords in and out of it (wrapping at the loop's join). */
function turnAt(knots: readonly Knot[], k: number): number {
  const n = knots.length - 1, i = k === 0 || k === n ? 0 : k
  const a = knots[i === 0 ? n - 1 : i - 1], m = knots[i], b = knots[i + 1]
  const ax = m.x - a.x, az = m.z - a.z, bx = b.x - m.x, bz = b.z - m.z
  const la = Math.sqrt(ax * ax + az * az), lb = Math.sqrt(bx * bx + bz * bz)
  if (la < .5 || lb < .5) return Infinity
  const cx = ax + bx, cz = az + bz, cl = Math.sqrt(cx * cx + cz * cz), cross = Math.abs(ax * bz - az * bx)
  // Past a right angle a doubling back is the tightest turn there is: half the chord across, nothing as it reverses.
  if (ax * bx + az * bz <= 0) return cl / 2
  return cross < 1e-9 ? Infinity : la * lb * cl / (2 * cross)
}

/**
 * Where a companion is at circuit time `t`. Its sideways offset is taken square to the lead's line over four seconds,
 * not to one instant, and falls to nothing before any turn the lead makes tighter than twice the offset: there it
 * flies the lead's own line, a moment later, so its turn is never sharper than the lead's. On a seat it sits on its
 * own, beside the lead's.
 *
 * How tight the lead turns is read at the lead's own knots, each faded in and out by time. Read from points of the
 * curve a second apart, the radius changed as the points slid past the knots, and the companion weaved once a second
 * on a straight glide (#863).
 */
function companionAt(path: FlightPath, t: number): typeof at {
  const f = path.follow!, lead = f.lead, knots = lead.knots, period = lead.period
  t = within(lead, t)
  const i = segmentAt(knots, t)
  const p = sampleSegment(knots, i, t, leadNow)
  const back = within(lead, t - CHORD), on = within(lead, t + CHORD)
  const q = sampleSegment(knots, segmentAt(knots, back), back, leadSample), bx0 = q.x, bz0 = q.z
  const r = sampleSegment(knots, segmentAt(knots, on), on, leadSample)
  // Square to the line from two seconds back to two on. Sitting still there is no line: the heading the plan gives.
  const a = knots[i], b = knots[i + 1], e = eased(knots, i, t)
  const ya = Math.atan2(-a.fz, a.fx), planned = ya + shortest(Math.atan2(-b.fz, b.fx) - ya) * e
  let ux = r.x - bx0 + Math.cos(planned), uz = r.z - bz0 - Math.sin(planned)
  const ul = Math.sqrt(ux * ux + uz * uz) || 1
  ux /= ul; uz /= ul
  // Closer in near a seat, as the plan sets the companion's knots.
  let near = Infinity
  for (const s of lead.perches) { const d = (s.x - p.x) ** 2 + (s.z - p.z) ** 2; if (d < near) near = d }
  const o = Math.min(1, Math.sqrt(near) / 120), open = o * o * (3 - 2 * o)
  const close = Math.min(1.1, Math.abs(f.side))
  let side = close + (Math.abs(f.side) - close) * open
  // Out to one side only where no knot of the lead's within reach turns tighter than twice the offset.
  const full = Math.abs(f.side)
  let gate = 1
  for (let k = 0; k < knots.length - 1; k++) {
    let d = Math.abs(knots[k].t - t)
    if (d > period / 2) d = period - d
    if (d >= NEAR + FADE) continue
    const g0 = Math.min(1, Math.max(0, (turnAt(knots, k) - 2 * full) / (4 * full))), g = g0 * g0 * (3 - 2 * g0)
    const wd = Math.min(1, Math.max(0, (NEAR + FADE - d) / FADE)), w = wd * wd * (3 - 2 * wd)
    const kept = 1 - w * (1 - g)
    if (kept < gate) gate = kept
  }
  side *= gate * (f.side < 0 ? -1 : 1)
  let x = p.x - uz * side, z = p.z + ux * side
  let y = p.y - f.below * open
  // On and over a seat, its own seat beside the lead's: the companion's knot there.
  const perched = (a.mode === MODE_PERCH ? 1 - e : 0) + (b.mode === MODE_PERCH ? e : 0)
  if (perched > 0) {
    const j = a.mode === MODE_PERCH ? i : i + 1, own = path.knots[j], theirs = knots[j]
    x += (p.x + own.x - theirs.x - x) * perched
    z += (p.z + own.z - theirs.z - z) * perched
    y += (p.y + own.y - theirs.y - y) * perched
  }
  // Never into the clear air the ground under the companion itself asks for.
  y = Math.max(y, f.surface(x, z) + requiredClearance(f.canopy, path.perches, x, z))
  at.x = x; at.y = y; at.z = z
  return at
}

const STEP = .05
/** A companion's place, velocity and acceleration at circuit time `t`, by differences over a twentieth of a second. */
function companionSample(path: FlightPath, t: number, out: FlightSample): FlightSample {
  const b = companionAt(path, t - STEP), bx = b.x, by = b.y, bz = b.z
  const n = companionAt(path, t + STEP), nx = n.x, ny = n.y, nz = n.z
  const c = companionAt(path, t)
  out.x = c.x; out.y = c.y; out.z = c.z
  out.vx = (nx - bx) / (2 * STEP); out.vy = (ny - by) / (2 * STEP); out.vz = (nz - bz) / (2 * STEP)
  out.ax = (nx - 2 * c.x + bx) / (STEP * STEP); out.ay = (ny - 2 * c.y + by) / (STEP * STEP); out.az = (nz - 2 * c.z + bz) / (STEP * STEP)
  return out
}

/** Maximum bank change in radians per second, before the raven’s planned spin. */
export const BANK_RATE = 1.2

// The two flight cubics share velocity but can disagree sharply on sideways
// acceleration. Lean into the turn from both sides. Smoothstep's steepest
// slope is 1.5, so even a short approach has time to reach its allowed bank.
const MAX_BANK = 1.15
const BANK_REACH = MAX_BANK * 1.5 / BANK_RATE

const WALK = 1.4, YAW_RATE = 4.5
const turnSample = {} as FlightSample

/** Below walking speed a bearing taken from velocity is unreliable. */
function bearing(p: FlightSample, planned: number) {
  const speed = Math.hypot(p.vx, p.vz)
  if (speed <= WALK) return planned
  const weight = Math.min(1, (speed - WALK) / (3 - WALK))
  return planned + shortest(Math.atan2(-p.vz, p.vx) - planned) * weight
}

function heading(path: FlightPath, i: number, p: FlightSample, e: number, t: number) {
  const a = path.knots[i], b = path.knots[i + 1]
  let from = Math.atan2(-a.fz, a.fx), to = Math.atan2(-b.fz, b.fx)
  if (!a.still && !b.still) return bearing(p, from + shortest(to - from) * e)

  // Turn once between fixed bearings on launch and landing. Following the
  // changing tangent from a stop could switch sides halfway round a U-turn.
  if (!a.still || !b.still) {
    const edge = a.still ? b.t : a.t
    const end = sampleSegment(path.knots, i, edge, turnSample)
    if (a.still) to = bearing(end, to)
    else from = bearing(end, from)
  }
  const turn = shortest(to - from)
  const seconds = b.t - a.t
  // Smoothstep peaks at 1.5 times the mean rate. On the shortest hops
  // spend less time easing at either end to keep the peak below the limit.
  if (Math.abs(turn) * 1.5 <= seconds * YAW_RATE) return from + turn * e
  const ease = Math.max(0, 2 * (YAW_RATE * seconds / Math.abs(turn) - 1))
  return from + turn * (ease * e + (1 - ease) * (t - a.t) / seconds)
}

// A tight bend can still turn the tangent too fast on the approach to
// a moving knot. Face along the two tangents either side of the bend,
// with enough time for even a half turn. Shorter bends meet halfway.
const YAW_REACH = Math.PI / (2 * YAW_RATE)
const directionSample = {} as FlightSample

function directionAt(path: FlightPath, i: number, t: number) {
  const p = sampleSegment(path.knots, i, t, directionSample)
  return heading(path, i, p, eased(path.knots, i, t), t)
}

function turnHeading(path: FlightPath, i: number, p: FlightSample, e: number, t: number) {
  const knots = path.knots
  const k = t - knots[i].t < knots[i + 1].t - t ? i : i + 1
  const edge = knots[k]
  if (edge.still || k === 0 || k === knots.length - 1 || Math.abs(t - edge.t) >= YAW_REACH) return heading(path, i, p, e, t)
  const before = Math.min(YAW_REACH, (edge.t - knots[k - 1].t) / 2)
  const after = Math.min(YAW_REACH, (knots[k + 1].t - edge.t) / 2)
  const from = directionAt(path, k - 1, edge.t - before)
  const to = directionAt(path, k, edge.t + after)
  return from + shortest(to - from) * ((t - edge.t + before) / (before + after))
}

function bankAt(knots: readonly Knot[], i: number, t: number, reach: number) {
  const p = sampleSegment(knots, i, t, leadSample)
  const speed = Math.hypot(p.vx, p.vz)
  if (speed <= WALK) return 0
  const w = Math.min(1, (speed - WALK) / (3 - WALK))
  const from = Math.atan2(-knots[i].fz, knots[i].fx)
  const to = Math.atan2(-knots[i + 1].fz, knots[i + 1].fx)
  const yaw = bearing(p, from + shortest(to - from) * eased(knots, i, t))
  const pull = p.ax * Math.sin(yaw) + p.az * Math.cos(yaw)
  const tilt = Math.atan2(pull, G) * w
  const limit = Math.min(MAX_BANK, BANK_RATE * reach / 1.5)
  return Math.max(-limit, Math.min(limit, tilt))
}

function turnBank(knots: readonly Knot[], i: number, t: number) {
  const a = knots[i], b = knots[i + 1]
  const start = t - a.t < b.t - t
  const gap = start ? t - a.t : b.t - t
  if (gap >= BANK_REACH) return bankAt(knots, i, t, BANK_REACH)
  const k = start ? i : i + 1
  const left = k ? k - 1 : knots.length - 2
  const right = k === knots.length - 1 ? 0 : k
  const before = Math.min(BANK_REACH, (knots[left + 1].t - knots[left].t) / 2)
  const after = Math.min(BANK_REACH, (knots[right + 1].t - knots[right].t) / 2)
  const stopped = knots[k].still
  const from = stopped && start ? 0 : bankAt(knots, left, knots[left + 1].t - before, before)
  const to = stopped && !start ? 0 : bankAt(knots, right, knots[right].t + after, after)
  const s = stopped ? (start ? gap / after : 1 - gap / before) : (before + (t - knots[k].t)) / (before + after)
  return from + (to - from) * s * s * (3 - 2 * s)
}

// Sample the slope on a clock fixed to the circuit. A steep pull up
// begins a little before the bend, even on a seek straight into the turn.
const PITCH_RATE = 4.5
/** How many looks at the slope one circuit has. A curve that stands in for part of another shares them. */
export const pitchSteps = (period: number) => Math.max(1, Math.floor(period * 4 * PITCH_RATE / Math.PI))
const pitchSample = {} as FlightSample
const pitchCache = new WeakMap<FlightPath, { index: number; start: number; end: number }>()

function slope(p: FlightSample, horizontal = Math.hypot(p.vx, p.vz)) {
  return Math.atan2(p.vy, Math.max(horizontal, 1.5)) * Math.min(1, Math.max(0, (horizontal - .4) / 2.6))
}

// Each nearby slope sets an upper and lower bound on how far the nose
// can turn in the intervening time. Both envelopes obey the rate limit.
// Their mean keeps an unhurried slope and shares a sharp change equally.
function pitchAt(path: FlightPath, index: number, step: number) {
  let upper = Infinity, lower = -Infinity
  for (let d = -3; d <= 3; d++) {
    const t = within(path, (index + d) * step)
    const p = path.follow ? companionSample(path, t, pitchSample)
      : sampleSegment(path.knots, segmentAt(path.knots, t), t, pitchSample)
    const value = slope(p), reach = PITCH_RATE * step * Math.abs(d)
    upper = Math.min(upper, value + reach)
    lower = Math.max(lower, value - reach)
  }
  return (upper + lower) / 2
}

function climbPitch(path: FlightPath, t: number) {
  // Four steps allow a full half turn, the largest possible slope difference.
  const count = pitchSteps(path.period)
  const step = path.period / count, at = t / step, i = Math.min(count - 1, Math.floor(at))
  let cell = pitchCache.get(path)
  if (!cell) {
    cell = { index: -2, start: 0, end: 0 }
    pitchCache.set(path, cell)
  }
  if (cell.index !== i) {
    cell.start = cell.index + 1 === i ? cell.end : pitchAt(path, i, step)
    cell.end = pitchAt(path, (i + 1) % count, step)
    cell.index = i
  }
  return cell.start + (cell.end - cell.start) * (at - i)
}

/** Where a bird is and how it holds itself at room time `seconds`. */
export function flightPose(path: FlightPath, seconds: number, out: FlightPose): FlightPose {
  const knots = path.knots
  const t = within(path, seconds + path.phase)
  const i = segmentAt(knots, t)
  const a = knots[i], b = knots[i + 1]
  const p = path.follow ? companionSample(path, t, scratch) : sampleSegment(knots, i, t, scratch)
  const e = eased(knots, i, t)
  out.x = p.x; out.y = p.y; out.z = p.z
  out.knot = i
  const hv = Math.hypot(p.vx, p.vz)
  out.speed = Math.hypot(hv, p.vy)
  // Fly the bend together, each at its own circuit time. Closing the gap
  // to the lead moves a companion sideways, but must not swing its nose
  // around or roll it onto its side. Its own velocity still sets the pitch.
  const turn = path.follow?.lead ?? path
  const tangent = path.follow ? sampleSegment(turn.knots, i, t, leadSample) : p
  let yaw = turnHeading(turn, i, tangent, e, t)
  // Turn to face the group only after landing, then line up before departure.
  if (path.follow?.seatYaw && a.mode === MODE_PERCH && b.mode === MODE_PERCH) {
    const s = Math.min(1, t - a.t, b.t - t)
    yaw += path.follow.seatYaw * s * s * (3 - 2 * s)
  }
  const dx = Math.cos(yaw), dz = -Math.sin(yaw)
  out.yaw = Math.atan2(-dz, dx)
  out.pitch = climbPitch(path, t)
  let roll = turnBank(turn.knots, i, t)
  // Wings close for a stoop only as the bird falls into it, and open again as it pulls out. The
  // stretch before a stoop can be a long level glide: blended by time alone, an eagle crossed it
  // for eight seconds with its wings shut (#863).
  // The actual descent still sets the peregrine's tuck.
  const fall = Math.min(1, Math.max(0, (-slope(p, hv) - .15) / .35)), shut = fall * fall * (3 - 2 * fall)
  out.spread = shapeAt(a.mode, b.mode, 0, e, shut)
  out.flex = shapeAt(a.mode, b.mode, 1, e, shut)
  out.tuck = shapeAt(a.mode, b.mode, 2, e, shut)
  out.flapping = shapeAt(a.mode, b.mode, 3, e, shut)
  out.tail = shapeAt(a.mode, b.mode, 4, e, shut)
  out.legs = shapeAt(a.mode, b.mode, 5, e, shut)
  out.level = shapeAt(a.mode, b.mode, 6, e, shut)
  // One whole roll across a stretch that ends in a roll knot, for no reason but joy.
  if (b.mode === MODE_ROLL) roll += e * Math.PI * 2
  out.roll = roll
  out.perched = (a.mode === MODE_PERCH ? 1 - e : 0) + (b.mode === MODE_PERCH ? e : 0)
  // Each rest is a pair of knots. Open on the rock before the second,
  // and brake through the first, including when the circuit wraps.
  const from = a.mode === MODE_PERCH, to = b.mode === MODE_PERCH
  out.launch = from ? t - (to ? b.t : a.t) : undefined
  out.landing = to ? t - (from ? a.t : b.t) : undefined
  if (from && to) out.spread = Math.max(ease((t - b.t + .47) / .37), 1 - ease((t - a.t - .12) / .48))
  else if (from || to) out.spread = 1
  return out
}
