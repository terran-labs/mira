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
  sampleSegment, type FlightPath, type FlightSample, type Knot,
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

/** Where a bird is and how it holds itself at room time `seconds`. */
export function flightPose(path: FlightPath, seconds: number, out: FlightPose): FlightPose {
  const knots = path.knots
  let t = (seconds + path.phase) % path.period
  if (t < 0) t += path.period
  const i = segmentAt(knots, t)
  const a = knots[i], b = knots[i + 1]
  const p = sampleSegment(knots, i, t, scratch)
  const h = b.t - a.t
  const s = h > 0 ? (t - a.t) / h : 0
  const e = s * s * (3 - 2 * s)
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
  const sa = SHAPES[a.mode], sb = SHAPES[b.mode]
  out.spread = sa[0] + (sb[0] - sa[0]) * e
  out.flex = sa[1] + (sb[1] - sa[1]) * e
  out.tuck = sa[2] + (sb[2] - sa[2]) * e
  out.flapping = sa[3] + (sb[3] - sa[3]) * e
  out.tail = sa[4] + (sb[4] - sa[4]) * e
  out.legs = sa[5] + (sb[5] - sa[5]) * e
  out.level = sa[6] + (sb[6] - sa[6]) * e
  // One whole roll across a stretch that ends in a roll knot, for no reason but joy.
  if (b.mode === MODE_ROLL) roll += e * Math.PI * 2
  out.roll = roll
  out.perched = (a.mode === MODE_PERCH ? 1 - e : 0) + (b.mode === MODE_PERCH ? e : 0)
  return out
}
