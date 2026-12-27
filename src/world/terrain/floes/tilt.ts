/**
 * How an ice floe rides and tips under load (issue #1019): three degrees of freedom per floe,
 * heave and the slope of its top along world x and z, each a damped spring.
 *
 * The stiffness is TUNED, not hydrostatic (shared/seaFloeParams.ts says why): a vehicle of the
 * reference mass parked on the rim leans the slab a stated angle, whatever the slab's size. A load
 * twice as heavy leans it twice as far, until the low rim is awash (HARD_SLOPE), where the spring
 * stiffens steeply: the more of a slab is under water the harder it pushes back, so nothing can
 * turn a floe over.
 *
 * Loads are points: a weight in newtons at a place on the slab (a wheel, a track pod, a corner of
 * a hull, a cushion). This file knows nothing of vehicles; world code turns each vehicle into
 * points through its wheel contract.
 *
 * State is six numbers per floe, in a flat array a simulator can send and a follower can adopt:
 * heave (m, up), slope x, slope z (rise per metre toward +x and +z), and their three rates.
 */
import { FLOE_FREEBOARD, HELD, TONGUE_HINGE, type FloeMooring, type FloePlan, type FloePose } from './plan'
import { TONGUE, floeArea, floeInside } from './shape'

export const FLOE_STATE = 6
/** Past this slope (about 12 degrees) the low rim is awash and the slab stiffens. */
const HARD_SLOPE = 0.2126
/** No floe leans or sinks past these, whatever is done to it. */
export const MAX_SLOPE = 0.36
export const MAX_HEAVE = 0.6
/** Below these a floe counts as level and still. */
const REST_SLOPE = 2e-4, REST_HEAVE = 2e-3
/** The longest step integrated at once, seconds: longer steps are cut into these. */
const MAX_STEP = 1 / 120
const RAD = Math.PI / 180

export interface FloeTuning {
  /** Lean at the rim under the reference mass, degrees: a giant's, and the smallest floe's. */
  tipGiant: number
  tipSmall: number
  /** The same for a moored slab. Absent: as one adrift. */
  tipMoored?: number
  refMass: number
  /** Seconds a giant takes to rock once. */
  period: number
  /** Damping as a share of critical. */
  damping: number
  /** A giant's radius, metres: sizes are judged against it. */
  giantRadius: number
  /** Gravity, m/s², positive. */
  gravity: number
  /** How much a heavier vehicle presses more: load mass = refMass * (mass / refMass) ^ massShare. Absent: 1, its true weight. */
  massShare?: number
}

/**
 * The mass a vehicle presses a floe with. The game's vehicle masses are not real and span 30 to several
 * hundred, so the true weight would have a Jet throw every floe to its limit and a Buggy barely move
 * one. Heavier still means further, by a power less than one (shared/seaFloeParams.ts massShare).
 */
export function floeLoadMass(mass: number, t: FloeTuning): number {
  const ref = t.refMass > 0 ? t.refMass : 1, share = t.massShare ?? 1
  return mass > 0 ? ref * Math.pow(mass / ref, share) : 0
}

/** A moored slab is so much slower to rock than one adrift of its size. */
const MOORED_SLOW = 1.6
/**
 * How far a moored slab leans across the way out to sea, as a share of how far the same load leans it along that way.
 * It is held on its shore side and turns about it. Its tongue lies level from side to side, so this lean is a sheer step
 * where the two join. With a Buggy and an Omega at one side rim this share makes it about 3 cm, 3 m off the middle. At a
 * fifth it was 10: the Jet's gear is a hard box 4.5 cm off the ice, and struck it. At 8 m/s that threw the Jet 65 cm up.
 * A lip over the step is no way out: under a car at the far rim the joint bends by 0.23, and a gentler lip would stand proud.
 */
const ACROSS = 0.06

/** Each floe's spring, worked out once from the tuning: tilt and heave stiffness, inertia and damping. */
export interface FloeSprings {
  kTilt: Float64Array
  jTilt: Float64Array
  cTilt: Float64Array
  kHeave: Float64Array
  mHeave: Float64Array
  cHeave: Float64Array
  /** For a moored slab the way out to sea, a unit vector. 0, 0 for one adrift, which leans alike in every direction. */
  wayX: Float64Array
  wayZ: Float64Array
}

export function floeSprings(plan: FloePlan, t: FloeTuning): FloeSprings {
  const n = plan.count
  const s: FloeSprings = { kTilt: new Float64Array(n), jTilt: new Float64Array(n), cTilt: new Float64Array(n), kHeave: new Float64Array(n), mHeave: new Float64Array(n), cHeave: new Float64Array(n), wayX: new Float64Array(n), wayZ: new Float64Array(n) }
  for (const m of plan.moorings ?? []) { s.wayX[m.slab] = m.x; s.wayZ[m.slab] = m.z }
  const g = t.gravity > 0 ? t.gravity : 9.81
  const big = Math.max(1, t.giantRadius), small = big * 0.2
  const zeta = Math.max(0.05, t.damping)
  for (let i = 0; i < n; i++) {
    const r = plan.radius[i]
    const u = Math.min(1, Math.max(0, (r - small) / (big - small)))
    const moored = plan.held?.[i] === HELD.moored
    const tip = (moored && t.tipMoored !== undefined ? t.tipMoored : t.tipSmall + (t.tipGiant - t.tipSmall) * u) * RAD
    // The reference weight on the rim holds the slab at `tip`: K * tan(tip) = m g r. No lean asked for: rigid.
    const slope = Math.tan(Math.min(tip, 1.2))
    // The stiffening is counted in, so the stated lean is the lean a player gets.
    // The rim is taken at the outline's mean radius (the circle of the same area), since the outline is
    // narrower than its bounding circle: so the lean is met on an average rim, a little more on a long
    // axis and a little less on a short one.
    const rim = r * Math.sqrt(floeArea(plan.shape[i]) / Math.PI)
    const k = slope > 1e-4 ? t.refMass * g * rim / (slope * (1 + slope * slope / (HARD_SLOPE * HARD_SLOPE))) : Infinity
    const w = 2 * Math.PI / Math.max(1.2, t.period * Math.sqrt(r / big) * (moored ? MOORED_SLOW : 1))
    s.kTilt[i] = k; s.jTilt[i] = k / (w * w); s.cTilt[i] = 2 * zeta * k / w
    // Heave: the reference weight settles a giant about 4 cm and a small floe more, and it bobs faster than it rocks.
    const sink = Math.min(0.2, 0.04 * big / r)
    const kh = t.refMass * g / sink, wh = w * 1.6
    s.kHeave[i] = kh; s.mHeave[i] = kh / (wh * wh); s.cHeave[i] = 2 * zeta * kh / wh
  }
  return s
}

/** What presses on one floe this step: total weight (N) and its moments about the floe's centre. */
export interface FloeLoad { force: number; momentX: number; momentZ: number; impulse: number; impulseX: number; impulseZ: number }
export const newFloeLoad = (): FloeLoad => ({ force: 0, momentX: 0, momentZ: 0, impulse: 0, impulseX: 0, impulseZ: 0 })
export function clearFloeLoad(l: FloeLoad): void { l.force = 0; l.momentX = 0; l.momentZ = 0; l.impulse = 0; l.impulseX = 0; l.impulseZ = 0 }

const wrapDelta = (d: number, size: number): number => d - size * Math.round(d / size)

/** A point this far below the top, metres, is still on it (a wheel pressed into a step); deeper is under the slab. */
const UNDER_REACH = 1.2

/** The share of a floe's radius its rim lies at, on average over its outline. */
export const FLOE_RIM = 0.9

/**
 * How far a leaning floe's middle rises, metres. A slab leans about its low edge, which the water
 * holds near the surface while the far side lifts out: without this an 80 m slab leaning 8 degrees
 * would push its low rim five metres under, and a vehicle parked there would be sunk where it
 * stood instead of sliding off (seen in the first browser run, 24 December 2026). Smooth through
 * level, and a pure function of the slopes, so it adds nothing to what the room carries. A tongue
 * does not float: it is held at both ends (tongueRide).
 */
export function floeLift(plan: FloePlan, state: ArrayLike<number>, i: number): number {
  if (plan.held?.[i] === HELD.tongue) return 0
  const k = i * FLOE_STATE
  const dip = Math.hypot(state[k + 1], state[k + 2]) * plan.radius[i] * FLOE_RIM
  return Math.sqrt(dip * dip + FLOE_FREEBOARD * FLOE_FREEBOARD) - FLOE_FREEBOARD
}

/**
 * How floe `i` lies, written into `out` (the same layout as `state`): its lean under load plus
 * the slope the swell gives it now (plan.ts floeSwellAt). Everything that shows a floe or stands on one reads this; the
 * springs and the network keep to `state`, so the swell is never integrated or sent. The swell
 * fades as the load leans a slab toward its limit, so the two together never pass MAX_SLOPE. A moored slab takes
 * no more of it across its way out than of a load (ACROSS), which its springs tell.
 */
export function floeRide(state: ArrayLike<number>, i: number, swell: { x: number; z: number }, out: Float64Array, springs?: FloeSprings): Float64Array {
  const k = i * FLOE_STATE
  for (let n = 0; n < FLOE_STATE; n++) out[k + n] = state[k + n]
  const room = 1 - Math.min(1, Math.hypot(state[k + 1], state[k + 2]) / MAX_SLOPE)
  const ux = springs ? springs.wayX[i] : 0, uz = springs ? springs.wayZ[i] : 0, held = (1 - ACROSS) * (swell.z * ux - swell.x * uz)
  out[k + 1] += (swell.x + held * uz) * room; out[k + 2] += (swell.z - held * ux) * room
  return out
}

/**
 * How a tongue lies, written into `ride` from how its slab does there: level across, from the firm ice where it turns
 * up or down to the slab's rim. It is the slab's lean seen from the shore, so it needs no spring and no word in the
 * room, and its two ends are flush with what they meet on every screen.
 */
export function tongueRide(plan: FloePlan, ride: Float64Array, m: FloeMooring): void {
  const s = m.slab * FLOE_STATE, k = m.tongue * FLOE_STATE
  const joint = FLOE_FREEBOARD + ride[s] + floeLift(plan, ride, m.slab) + ride[s + 1] * m.jointX + ride[s + 2] * m.jointZ
  const slope = (joint - TONGUE_HINGE) / (TONGUE.joint - TONGUE.hinge)
  ride[k] = TONGUE_HINGE - slope * TONGUE.hinge - FLOE_FREEBOARD
  ride[k + 1] = slope * m.x; ride[k + 2] = slope * m.z
  ride[k + 3] = ride[k + 4] = ride[k + 5] = 0
}

/** Pass what presses on a tongue on to its slab: the firm ice bears the share nearer the shore, the slab's rim the rest. */
export function passToSlab(m: FloeMooring, tongue: FloeLoad, slab: FloeLoad): void {
  const share = (force: number, x: number, z: number): number => Math.max(0, (x * m.x + z * m.z - force * TONGUE.hinge) / (TONGUE.joint - TONGUE.hinge))
  const force = share(tongue.force, tongue.momentX, tongue.momentZ), impulse = share(tongue.impulse, tongue.impulseX, tongue.impulseZ)
  slab.force += force; slab.momentX += force * m.jointX; slab.momentZ += force * m.jointZ
  slab.impulse += impulse; slab.impulseX += impulse * m.jointX; slab.impulseZ += impulse * m.jointZ
}

/** The height of the middle of floe `i`'s top, metres: its freeboard, its heave and its lift. */
export function floeMiddleY(plan: FloePlan, state: ArrayLike<number>, i: number): number {
  return plan.sea + FLOE_FREEBOARD + state[i * FLOE_STATE] + floeLift(plan, state, i)
}

/** The floe's top at a world point, metres: the middle of its top, and its slope from there. */
export function floeTopAt(plan: FloePlan, state: ArrayLike<number>, i: number, pose: FloePose, x: number, z: number): number {
  const k = i * FLOE_STATE
  return floeMiddleY(plan, state, i) + state[k + 1] * wrapDelta(x - pose.x, plan.size) + state[k + 2] * wrapDelta(z - pose.z, plan.size)
}

/** Metres (x, z) lies inside floe `i`'s outline at `pose`; below 0 outside it. */
export function insideFloe(plan: FloePlan, i: number, pose: FloePose, x: number, z: number): number {
  const dx = wrapDelta(x - pose.x, plan.size), dz = wrapDelta(z - pose.z, plan.size), r = plan.radius[i]
  const c = Math.cos(pose.yaw), s = Math.sin(pose.yaw)
  return floeInside(plan.shape[i], (dx * c + dz * s) / r, (-dx * s + dz * c) / r) * r
}

/** True when (x, z) is over floe `i` at `pose` (inside its outline). */
export function overFloe(plan: FloePlan, i: number, pose: FloePose, x: number, z: number): boolean {
  const dx = wrapDelta(x - pose.x, plan.size), dz = wrapDelta(z - pose.z, plan.size), r = plan.radius[i]
  if (dx * dx + dz * dz > r * r) return false
  const c = Math.cos(pose.yaw), s = Math.sin(pose.yaw)
  return floeInside(plan.shape[i], (dx * c + dz * s) / r, (-dx * s + dz * c) / r) >= 0
}

/**
 * A point load: `weight` newtons pressing down at world (x, y, z), counted if the point is over
 * the floe and within `reach` metres of its top (a wheel's bottom, a hull's underside, a cushion's
 * skirt height). `sink` is the point's downward speed onto the slab, m/s, and `mass` the mass
 * behind it: a landing adds its momentum once, on the step it arrives (`arriving`). Returns
 * whether the point is carried by the floe.
 */
export function addFloeLoad(load: FloeLoad, plan: FloePlan, state: ArrayLike<number>, i: number, pose: FloePose,
  x: number, y: number, z: number, weight: number, reach: number, arriving = false, mass = 0, sink = 0): boolean {
  if (!(weight > 0) || !overFloe(plan, i, pose, x, z)) return false
  const top = floeTopAt(plan, state, i, pose, x, z)
  if (!(y - top <= reach && top - y <= UNDER_REACH)) return false
  const dx = wrapDelta(x - pose.x, plan.size), dz = wrapDelta(z - pose.z, plan.size)
  load.force += weight; load.momentX += weight * dx; load.momentZ += weight * dz
  if (arriving && mass > 0 && sink > 0) {
    const p = mass * Math.min(sink, 30)
    load.impulse += p; load.impulseX += p * dx; load.impulseZ += p * dz
  }
  return true
}

/**
 * Advance floe `i` by `dt` seconds under `load` (null: nothing on it). Semi-implicit steps of at
 * most MAX_STEP, so it is stable at any frame rate. A state that is not finite is set level: a
 * floe never carries a bad number into the physics world.
 */
export function stepFloe(state: Float64Array, springs: FloeSprings, i: number, dt: number, load: FloeLoad | null): void {
  if (!(dt > 0) || !Number.isFinite(dt)) return
  const k = i * FLOE_STATE
  const K = springs.kTilt[i], J = springs.jTilt[i], C = springs.cTilt[i]
  const Kh = springs.kHeave[i], M = springs.mHeave[i], Ch = springs.cHeave[i]
  let y = state[k], gx = state[k + 1], gz = state[k + 2], vy = state[k + 3], vx = state[k + 4], vz = state[k + 5]
  // A moored slab: what would lean it across its way out counts for ACROSS of itself, and that lean stiffens as the full one would.
  const ux = springs.wayX[i], uz = springs.wayZ[i], stiff = 1 / (ACROSS * ACROSS) - 1
  const F = load ? load.force : 0, held = load ? (1 - ACROSS) * (load.momentZ * ux - load.momentX * uz) : 0
  const mx = load ? load.momentX + held * uz : 0, mz = load ? load.momentZ - held * ux : 0
  if (load && load.impulse > 0) {
    vy -= load.impulse / M
    const jolt = (1 - ACROSS) * (load.impulseZ * ux - load.impulseX * uz)
    if (Number.isFinite(K)) { vx -= (load.impulseX + jolt * uz) / J; vz -= (load.impulseZ - jolt * ux) / J }
  }
  const steps = Math.min(64, Math.max(1, Math.ceil(dt / MAX_STEP))), h = dt / steps
  for (let n = 0; n < steps; n++) {
    // Heave, stiffening as the top nears the water.
    const deepY = y / MAX_HEAVE
    vy += h * (-Kh * y * (1 + 3 * deepY * deepY) - Ch * vy - F) / M
    y += h * vy
    if (Number.isFinite(K)) {
      const across = gz * ux - gx * uz, hard = 1 + (gx * gx + gz * gz + stiff * across * across) / (HARD_SLOPE * HARD_SLOPE)
      // A weight at +x pushes the top down there: the slope toward +x falls.
      vx += h * (-K * gx * hard - C * vx - mx) / J
      vz += h * (-K * gz * hard - C * vz - mz) / J
      gx += h * vx; gz += h * vz
    } else { gx = 0; gz = 0; vx = 0; vz = 0 }
  }
  // Hard limits: a stop, not a bounce.
  if (y > MAX_HEAVE) { y = MAX_HEAVE; if (vy > 0) vy = 0 } else if (y < -MAX_HEAVE) { y = -MAX_HEAVE; if (vy < 0) vy = 0 }
  const g2 = gx * gx + gz * gz
  if (g2 > MAX_SLOPE * MAX_SLOPE) {
    const f = MAX_SLOPE / Math.sqrt(g2)
    gx *= f; gz *= f
    // Drop the rate that points further out.
    const out = (vx * gx + vz * gz) / (MAX_SLOPE * MAX_SLOPE)
    if (out > 0) { vx -= out * gx; vz -= out * gz }
  }
  if (!Number.isFinite(y + gx + gz + vy + vx + vz)) { y = 0; gx = 0; gz = 0; vy = 0; vx = 0; vz = 0 }
  state[k] = y; state[k + 1] = gx; state[k + 2] = gz; state[k + 3] = vy; state[k + 4] = vx; state[k + 5] = vz
}

/** True when floe `i` is level and still: nothing to send, nothing to integrate until it is loaded. */
export function floeAtRest(state: ArrayLike<number>, i: number): boolean {
  const k = i * FLOE_STATE
  return Math.abs(state[k]) < REST_HEAVE && Math.abs(state[k + 1]) < REST_SLOPE && Math.abs(state[k + 2]) < REST_SLOPE
    && Math.abs(state[k + 3]) < REST_HEAVE && Math.abs(state[k + 4]) < REST_SLOPE && Math.abs(state[k + 5]) < REST_SLOPE
}

/** Set floe `i` level and still. */
export function levelFloe(state: Float64Array, i: number): void { state.fill(0, i * FLOE_STATE, (i + 1) * FLOE_STATE) }

/**
 * The floe's rotation as a quaternion (x, y, z, w) into `out`: its heading about the vertical, then
 * the lean that lays its top along the two slopes. Its top's normal is (-slopeX, 1, -slopeZ).
 */
export function floeRotation(state: ArrayLike<number>, i: number, yaw: number, out: { x: number; y: number; z: number; w: number }): typeof out {
  const k = i * FLOE_STATE
  let nx = -state[k + 1], nz = -state[k + 2]
  const inv = 1 / Math.sqrt(nx * nx + 1 + nz * nz)
  nx *= inv; nz *= inv
  const ny = inv
  // Shortest turn taking +y to the normal: axis (nz, 0, -nx), w = 1 + ny, normalised.
  let lx = nz, lz = -nx, lw = 1 + ny
  const l = 1 / Math.sqrt(lx * lx + lz * lz + lw * lw)
  lx *= l; lz *= l; lw *= l
  // Heading about +y: positive yaw turns +x toward +z, the sense floePoseAt and overFloe use.
  const hy = -Math.sin(yaw / 2), hw = Math.cos(yaw / 2)
  // lean * heading (heading applied first).
  out.x = lx * hw - lz * hy
  out.y = lw * hy
  out.z = lz * hw + lx * hy
  out.w = lw * hw
  return out
}
