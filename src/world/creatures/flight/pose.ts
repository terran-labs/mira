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

/** The eased fraction of segment `i` at circuit time `t`. */
function eased(knots: readonly Knot[], i: number, t: number): number {
  const a = knots[i], b = knots[i + 1], h = b.t - a.t
  const s = h > 0 ? Math.min(1, Math.max(0, (t - a.t) / h)) : 0
  return s * s * (3 - 2 * s)
}

// ------------------------------------------------------------------------------------------
// A companion: the lead's finished curve, to one side (#863)
// ------------------------------------------------------------------------------------------

/** Seconds of the lead's curve each way the companion takes its sideways direction from. */
const CHORD = 2
/** Seconds each way it looks for a tight turn, one-second chords. */
const LOOK = 3
const leadX = new Float64Array(LOOK * 2 + 2), leadZ = new Float64Array(LOOK * 2 + 2)
const leadSample = {} as FlightSample, leadNow = {} as FlightSample
const at = { x: 0, y: 0, z: 0 }

/**
 * Where a companion is at circuit time `t`. Its sideways offset is taken square to the lead's line over four seconds,
 * not to one instant, and falls to nothing before any turn the lead makes tighter than twice the offset: there it
 * flies the lead's own line, a moment later, so its turn is never sharper than the lead's. On a seat it sits on its
 * own, beside the lead's.
 */
function companionAt(path: FlightPath, t: number): typeof at {
  const f = path.follow!, lead = f.lead, knots = lead.knots
  t = within(lead, t)
  const i = segmentAt(knots, t)
  const p = sampleSegment(knots, i, t, leadNow)
  for (let k = -LOOK; k <= LOOK + 1; k++) {
    const q = sampleSegment(knots, segmentAt(knots, within(lead, t + k)), within(lead, t + k), leadSample)
    leadX[k + LOOK] = q.x; leadZ[k + LOOK] = q.z
  }
  // Square to the line from two seconds back to two on. Sitting still there is no line: the heading the plan gives.
  const a = knots[i], b = knots[i + 1], e = eased(knots, i, t)
  const ya = Math.atan2(-a.fz, a.fx), planned = ya + shortest(Math.atan2(-b.fz, b.fx) - ya) * e
  let ux = leadX[LOOK + CHORD] - leadX[LOOK - CHORD] + Math.cos(planned), uz = leadZ[LOOK + CHORD] - leadZ[LOOK - CHORD] - Math.sin(planned)
  const ul = Math.sqrt(ux * ux + uz * uz) || 1
  ux /= ul; uz /= ul
  // Closer in near a seat, as the plan sets the companion's knots.
  let near = Infinity
  for (const s of path.perches) { const d = (s.x - p.x) ** 2 + (s.z - p.z) ** 2; if (d < near) near = d }
  const o = Math.min(1, Math.sqrt(near) / 120), open = o * o * (3 - 2 * o)
  const close = Math.min(1.1, Math.abs(f.side))
  let side = close + (Math.abs(f.side) - close) * open
  // The tightest turn within three seconds either way, from the circle through three points a second apart.
  let tight = Infinity
  for (let k = 1; k <= LOOK * 2; k++) {
    const ax = leadX[k] - leadX[k - 1], az = leadZ[k] - leadZ[k - 1], bx = leadX[k + 1] - leadX[k], bz = leadZ[k + 1] - leadZ[k]
    const la = Math.sqrt(ax * ax + az * az), lb = Math.sqrt(bx * bx + bz * bz)
    if (la < .5 || lb < .5) continue
    const cx = ax + bx, cz = az + bz, cross = Math.abs(ax * bz - az * bx)
    if (cross < 1e-9) continue
    const r = la * lb * Math.sqrt(cx * cx + cz * cz) / (2 * cross)
    if (r < tight) tight = r
  }
  const g = Math.min(1, Math.max(0, (tight - 2 * side) / (2 * side)))
  side *= g * g * (3 - 2 * g) * (f.side < 0 ? -1 : 1)
  let x = p.x - uz * side, z = p.z + ux * side
  const under = f.surface(p.x, p.z), here = f.surface(x, z)
  let y = p.y - f.below * open + Math.max(0, here - under)
  y = Math.max(y, here + requiredClearance(f.canopy, path.perches, x, z))
  // On and over a seat, its own seat beside the lead's: the companion's knot there.
  const perched = (a.mode === MODE_PERCH ? 1 - e : 0) + (b.mode === MODE_PERCH ? e : 0)
  if (perched > 0) {
    const j = a.mode === MODE_PERCH ? i : i + 1, own = path.knots[j], theirs = knots[j]
    x += (p.x + own.x - theirs.x - x) * perched
    z += (p.z + own.z - theirs.z - z) * perched
    y += (p.y + own.y - theirs.y - y) * perched
  }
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
  // With speed, face the way it is going; without, the way the plan says it sits or hangs.
  const w = Math.min(1, Math.max(0, (hv - .4) / 2.6))
  // Blend headings as angles, the short way round: blending the vectors would pass through
  // nothing and flip when a bird leaves a perch the way it came.
  const ya = Math.atan2(-a.fz, a.fx)
  const planned = ya + shortest(Math.atan2(-b.fz, b.fx) - ya) * e
  const yaw = hv > 1e-6 ? planned + shortest(Math.atan2(-p.vz, p.vx) - planned) * w : planned
  const dx = Math.cos(yaw), dz = -Math.sin(yaw)
  out.yaw = Math.atan2(-dz, dx)
  out.pitch = Math.atan2(p.vy, Math.max(hv, 1.5)) * w
  // Sideways pull to the bird's right is acceleration along (-dz, dx) rotated: right = (sin yaw.., ) = (-(-dz)... ) kept explicit below.
  const rx = -dz, rz = dx
  const side = p.ax * rx + p.az * rz
  let roll = Math.atan2(side, G) * w
  if (roll > 1.15) roll = 1.15
  else if (roll < -1.15) roll = -1.15
  // Wings close for a stoop only as the bird falls into it, and open again as it pulls out. The
  // stretch before a stoop can be a long level glide: blended by time alone, an eagle crossed it
  // for eight seconds with its wings shut (#863).
  const fall = Math.min(1, Math.max(0, (-out.pitch - .15) / .35)), shut = fall * fall * (3 - 2 * fall)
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
  return out
}
