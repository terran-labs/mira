/**
 * Buggy liquid hull: forces only, never a velocity write, so the buggy's own wheels, suspension
 * and wings keep working in lava and water and everything they do adds up with the liquid.
 *
 * The hull is four corner columns. Each one, independently:
 *  - floats: buoyancy in proportion to how much of its column is under the surface there, so the
 *    body pitches and rolls on the liquid and on its waves. The force follows the submergence
 *    with a small lag (`porpoise`), which is what turns a steady push into a rhythmic pitch: the
 *    bow digs in, lift arrives a moment late and throws it up, and it slaps back down.
 *  - drags: linear plus quadratic in its speed through the liquid, horizontally and (more
 *    gently) vertically, so a bob decays but still bounces.
 *  - paddles: a spinning wheel in the liquid pushes the hull forward (and a little upward)
 *    by how much of the wheel is wet and how much faster it turns than the hull moves. The left
 *    and right wheels bite alternately (`waddle`), a gait driven by the wheels' own spin, so at
 *    full throttle the buggy walks from side to side; off throttle the paddling stops and the
 *    rhythm fades with it.
 *  - planes: at speed the bow rides up on dynamic lift, so a fast entry skims and throws its
 *    nose before it settles.
 *
 * Wheels that reach the bed still grip it through the controller, softened by the buoyancy that
 * unloads them, so shallows give purchase and deep liquid leaves only the paddles. A gentle
 * righting torque keeps a flipped hull from staying flipped.
 */
import * as THREE from 'three/webgpu'
import type { RAPIER } from '../core/physics'
import type { Terrain } from '../world/Terrain'

export interface HullProfile {
  /** Buoyancy at full submergence over weight. Above 1 floats; 2 rides half in. */
  buoyancy: number
  /** Scales every drag term. */
  thickness: number
  /** Horizontal drag: linear (1/s) and quadratic (1/m) at thickness 1, per fully wet column. */
  linear: number
  quadratic: number
  /** Vertical drag (1/s): how quickly a bob dies. Not scaled by thickness, so thick goo still bounces. */
  heave: number
  /** Paddle thrust at full throttle, m/s² of the whole buggy when every wheel is wet. */
  paddle: number
  /** Speed (m/s) at which paddling stops adding thrust: the wheels' grip on the liquid. */
  paddleSpeed: number
  /** 0..1: lag in the buoyancy and the bow's dynamic lift, which make it porpoise. */
  porpoise: number
  /** 0..1: how unevenly the left and right wheels bite, which make it waddle. */
  waddle: number
  /** Gait frequency (Hz) at full throttle. */
  gait: number
  /** Speed (m/s) at which the bow's dynamic lift carries a quarter of the weight. */
  planing: number
  /** Horizontal drag multiplier while planing (skimming wets less hull). */
  skim: number
  /** Dynamic lift on the whole hull at planing speed, over weight: how it rides up and skips. */
  planeLift: number
  /** Extra vertical drag (1/s) once a column is wholly under: how slowly a sunk hull rises. */
  deep: number
  /** Steering: how far the front paddles turn with the wheels (1 about 30 degrees at full lock). */
  steer: number
  /**
   * Lift from effort (water): when set, the hull only floats while it works to. Buoyancy over
   * weight falls from `buoyancy` to `sink` as the buggy stops and the throttle is released.
   */
  sink?: number
  /** Speed (m/s) below which lift from motion is lost. */
  liftSpeed?: number
  /** Extra drag (1/s, growing with speed) when not paddling: water wins once you stop trying. */
  coast?: number
  /**
   * Vertical drag (1/s) on a column wholly under, in place of `heave` (water). Lower lets a sunk
   * hull fall at a believable rate; the bob and the skip at the surface keep `heave`. Unset, a
   * column under keeps `heave`, as lava's does.
   */
  sunkHeave?: number
  /**
   * Tyres skimming the surface (water): lift over weight and forward pull (m/s²) at full effect,
   * per wheel whose tyre is at the surface (part wet, neither dry nor under), at full throttle,
   * with the hull and the wheels both past `tyreSpeed` (m/s). A slow or sinking hull gets none.
   */
  tyreLift?: number
  tyrePull?: number
  tyreSpeed?: number
  /**
   * Paddle wheels (water): wheels spinning faster than the hull moves churn the water and lift
   * their corner, `paddleLift` over weight at `paddleSpin` m/s of churn, so at full throttle the
   * buggy rides up on its tyres. `paddleBob` (0..1) of that lift rises and falls with the churn's
   * own rhythm, so it bobs as it goes, faster and harder the harder the wheels spin; easing off
   * settles it back down. Unset, no paddle lift (lava).
   */
  paddleLift?: number
  paddleSpin?: number
  paddleBob?: number
}

export interface HullState {
  /** Lagged submergence of each corner. */
  wet: Float32Array
  /** Gait phase, radians. */
  phase: number
  /** Liquid this state last saw, so a change of liquid resets the lag. */
  liquid: string
  /** Mean wetness of the drier axle's two columns after the last step. */
  axle: number
  /** Vortex shedding phase of each wing. */
  shed: Float32Array
  /** Mean wetness of all four columns after the last step. */
  mean: number
  /** Lift from effort and motion, 0..1, lagged: what keeps a water hull up. */
  lift: number
}

export const createHullState = (): HullState => ({ wet: new Float32Array(4), phase: 0, liquid: '', axle: 0, shed: Float32Array.of(0, 2.1), mean: 0, lift: 1 })

/** Corner columns in the body frame: x half width, z half length, bottom and height. */
/**
 * Steering in a liquid: front paddle angle at full lock (radians, at steer setting 1), how much
 * harder the outside wheels bite, and the steered wheels' rudder effect (per second).
 */
export const STEER = { angle: 0.5, differential: 0.35, rudder: 1 }

/** Shape constants of the model, shared by both liquids. Settings scale these. */
export const HULL_TUNING = { lagBase: 0.02, lagScale: 0.12, bowLift: 0.5, waddleLift: 0.6, pitchLift: 0.8, plough: 0.35 }

export const HULL = { x: 1.0, z: 1.5, bottom: -0.35, height: 0.85 }

/**
 * The righting moment of a capsized hull: below `below` (the up axis's height) the liquid's lift
 * acts `arm` metres off the centre of mass, rolling it back over. See applyHull.
 */
export const CAPSIZE = { below: 0.3, arm: 0.6 }

const fwd = new THREE.Vector3(), up = new THREE.Vector3(), side = new THREE.Vector3(), waveNormal = new THREE.Vector3(0, 1, 0)
const flow = { x: 0, z: 0 }
const f = { x: 0, y: 0, z: 0 }
const forceScratch = { x: 0, y: 0, z: 0 }
const torqueScratch = { x: 0, y: 0, z: 0 }
let lastLagDt = NaN, lastLagPorpoise = NaN, lastLagVal = 0
let lastLiftDt = NaN, lastLiftAlpha = 0

export interface HullInput {
  /** Throttle, -1..1. */
  throttle: number
  /** Wheel surface speed along the nose, m/s (the motor speed). */
  wheelSpeed: number
  /** Live wheel geometry (buggy.tyreSize): hub half track and half wheelbase, and tyre radius, m. */
  wheel?: { x: number; z: number; radius: number }
  /** Steering input, -1 full left to 1 full right. */
  steer?: number
  /** Brakes held: the coasting drag bites harder. */
  brakes?: boolean
  /**
   * 0..1, default 1: how much of the hull's drag, plough, heave damping, bow lift and tyre skim
   * act. Planing on the
   * water (skip.ts) carries the hull on its lift, wetting little of it: they give way by the
   * lift's share of the support, as the zorb's bulk drag does.
   */
  bulk?: number
  /**
   * 0..1, default `bulk`: how much of the coasting plough acts. It is the drag of a hull that has
   * stopped trying, so it stays off while the planing lift still carries the hull (skip.ts
   * `ploughGiveWay`): without that, a coasting skip dug in on its second touchdown.
   */
  plough?: number
  /**
   * 0..1, default 1: how much of the steered wheels' rudder acts. In water the wet tyres' own
   * sideways grip steers instead (skip.ts `applyWetGrip`): the rudder pushes by speed times lock
   * whatever the tyre's slip, so at skipping speed each touch spun the nose and not the path.
   */
  rudder?: number
}
/** Body-frame height of the buggy hull's lowest point in a liquid: its tyres, reaching down with their size (as the columns do). */
export function hullBottom(wheel?: { radius: number }): number {
  return HULL.bottom - 1.2 * Math.max(0, (wheel?.radius ?? STANDARD_WHEEL.radius) - STANDARD_WHEEL.radius)
}
/** The standard tyre the HULL columns were drawn around. */
const STANDARD_WHEEL = { x: 1.1, z: 1.3, radius: 0.5 }

export interface HullKnown {
  pos?: { x: number; y: number; z: number }
  rot?: { x: number; y: number; z: number; w: number }
  lin?: { x: number; y: number; z: number }
  mass?: number
  kinematic?: boolean
}

/**
 * Apply the liquid's forces to a buggy body. Returns the wetness of its drier axle (0 when
 * either pair of wheels is clear), which is zero, with no force applied, when no column is wet.
 */
export function applyHull(body: RAPIER.RigidBody, world: RAPIER.World, terrain: Terrain, liquid: 'lava' | 'water', p: HullProfile, s: HullState, input: HullInput, dt: number, known?: HullKnown): number {
  if (!(dt > 0 && Number.isFinite(dt)) || (known?.kinematic ?? body.isKinematic())) return 0
  if (s.liquid !== liquid) { s.wet.fill(0); s.liquid = liquid }
  const pos = known?.pos ?? body.translation(), r = known?.rot ?? body.rotation()
  if (!Number.isFinite(pos.x + pos.y + pos.z + r.x + r.y + r.z + r.w)) return 0
  const rx = r.x, ry = r.y, rz = r.z, rw = r.w
  const rx2 = rx + rx, ry2 = ry + ry, rz2 = rz + rz
  const xx = rx * rx2, yy = ry * ry2, zz = rz * rz2
  const xy = rx * ry2, xz = rx * rz2, yz = ry * rz2
  const wx = rw * rx2, wy = rw * ry2, wz = rw * rz2
  side.set(1 - (yy + zz), xy + wz, xz - wy)
  up.set(xy - wz, 1 - (xx + zz), yz + wx)
  fwd.set(-(xz + wy), -(yz - wx), -(1 - (xx + yy)))
  const c = body.localCom()
  const comX = c.x, comZ = c.z
  const m = known?.mass ?? body.mass(), g = -world.gravity.y
  if (!(m > 0 && Number.isFinite(m)) || !Number.isFinite(g)) return 0
  const share = m * 0.25
  const lin = known?.lin ?? body.linvel()
  if (!Number.isFinite(lin.x + lin.y + lin.z)) return 0
  let angVel: { x: number; y: number; z: number } | null = null
  let wCom: { x: number; y: number; z: number } | null = null
  let ryPos = 0
  let netFx = 0, netFy = 0, netFz = 0
  let netTx = 0, netTy = 0, netTz = 0
  let hasForce = false
  const forward = lin.x * fwd.x + lin.y * fwd.y + lin.z * fwd.z
  // Lag time constant for buoyancy: a slower answer is a livelier porpoise.
  if (dt !== lastLagDt || p.porpoise !== lastLagPorpoise) {
    lastLagDt = dt; lastLagPorpoise = p.porpoise
    lastLagVal = 1 - Math.exp(-dt / (HULL_TUNING.lagBase + HULL_TUNING.lagScale * p.porpoise))
  }
  const lag = lastLagVal
  const throttle = Number.isFinite(input.throttle) ? THREE.MathUtils.clamp(input.throttle, -1, 1) : 0
  const wheelSpeed = Number.isFinite(input.wheelSpeed) ? input.wheelSpeed : 0
  // Gait: the wheels' own spin sets the rhythm, so it fades as they stop.
  const effort = Math.abs(throttle)
  // Churn: how much faster the wheels turn than the hull moves (paddle wheels, water).
  const churn = p.paddleLift ? THREE.MathUtils.clamp((wheelSpeed - forward) / Math.max(0.5, p.paddleSpin ?? 10), 0, 1) * (throttle > 0 ? 1 : 0) : 0
  // The gait follows the wheels' own spin where they paddle, else the throttle.
  s.phase = (s.phase + 2 * Math.PI * p.gait * (p.paddleLift ? churn : effort) * dt) % (2 * Math.PI)
  // Compute gait trig only when paddling or paddle-wheel bob is active.
  const sway = effort > 0 ? Math.sin(s.phase) : 0
  const surge = effort > 0 ? Math.cos(s.phase) : 0
  // Paddles push by the wheels' slip through the liquid, never past their grip speed.
  // Thrust fades to nothing as the hull reaches the paddles' own speed through the liquid.
  const slip = THREE.MathUtils.clamp(throttle - forward / Math.max(1, p.paddleSpeed), -1, 1)
  // Bow dynamic lift: planing in water, the nose riding up on thick lava.
  const fwdRatio = forward / p.planing
  const plane = THREE.MathUtils.clamp(fwdRatio * fwdRatio, 0, 1) * Math.sign(forward)
  // Lift from effort: paddling, or still moving fast, holds the hull up; stopped, it sinks.
  // Only at the surface: once wholly under, paddles and speed no longer lift it, so it drives
  // along the bed (open wings float it up).
  let buoyancy = p.buoyancy, coasting = -1, lifted = 1
  const needsCoasting = p.sink !== undefined && effort < 1 && (p.coast ?? 0) > 0
  if (p.sink !== undefined) {
    const ls = Math.max(0.5, p.liftSpeed ?? 3)
    const minS = 0.4 * ls
    const speedSq = lin.x * lin.x + lin.z * lin.z
    let moving: number
    if (speedSq <= minS * minS) moving = 0
    else if (speedSq >= ls * ls) moving = 1
    else {
      const u = (Math.sqrt(speedSq) - minS) / (ls - minS)
      moving = u * u * (3 - 2 * u)
    }
    let atSurface = 1
    if (s.mean >= 1) atSurface = 0
    else if (s.mean > 0.92) {
      const ts = (s.mean - 0.92) * 12.5
      atSurface = 1 - ts * ts * (3 - 2 * ts)
    }
    // Part throttle holds most of the lift: easing off settles lower; letting go sinks.
    const effRoot = effort <= 0 ? 0 : effort >= 1 ? 1 : Math.sqrt(effort)
    const wantLift = Math.max(effRoot, moving) * atSurface
    if (s.lift !== wantLift) {
      if (dt !== lastLiftDt) { lastLiftDt = dt; lastLiftAlpha = 1 - Math.exp(-dt * (1 / 0.3)) }
      s.lift += (wantLift - s.lift) * lastLiftAlpha
    }
    lifted = s.lift
    buoyancy = p.sink + (p.buoyancy - p.sink) * lifted
  }
  // Big tyres are big floats and big paddles: the columns spread with the hubs and reach down
  // with the tyres, and the paddles push in proportion to the tyre's reach.
  const wheel = input.wheel ?? STANDARD_WHEEL
  const hx = HULL.x + Math.max(0, wheel.x - STANDARD_WHEEL.x), hz = HULL.z + Math.max(0, wheel.z - STANDARD_WHEEL.z)
  const extra = Math.max(0, wheel.radius - STANDARD_WHEEL.radius)
  const colBottom = HULL.bottom - 1.2 * extra, colHeight = HULL.height + 1.2 * extra
  const reach = wheel.radius === STANDARD_WHEEL.radius ? 1 : Math.sqrt(Math.max(0.5, wheel.radius * (1 / STANDARD_WHEEL.radius)))
  const rawSteer = input.steer ?? 0
  const steer = Number.isFinite(rawSteer) ? (rawSteer < -1 ? -1 : rawSteer > 1 ? 1 : rawSteer) : 0
  const angle = STEER.angle * p.steer * steer
  const steerCos = angle === 0 ? 1 : Math.cos(angle), steerSin = angle === 0 ? 0 : Math.sin(angle)
  // Hoist loop-invariant hull drag, skim, tyre, and paddle constants outside the 4-corner loop.
  const skim = 1 - (1 - p.skim) * Math.min(1, Math.abs(plane)) * (p.sink !== undefined ? Math.max(effort, 0.7) : 1)
  const rawBulk = input.bulk ?? 1
  const bulk = rawBulk < 0 ? 0 : rawBulk > 1 ? 1 : rawBulk
  const rawPlough = input.plough ?? bulk
  const ploughScale = rawPlough < 0 ? 0 : rawPlough > 1 ? 1 : rawPlough
  const maxDrag = 0.9 / dt
  const rudderScale = STEER.rudder * (input.rudder ?? 1) * p.steer * share * forward * steerSin
  const tyreFrom = p.tyreSpeed ?? 12
  let tyreFastBelow = 0
  if (p.tyreLift !== undefined && throttle > 0 && forward > tyreFrom && input.wheelSpeed > tyreFrom && forward < p.planing && bulk > 0) {
    let tf = 1
    if (forward < tyreFrom + 8) { const u = (forward - tyreFrom) * 0.125; tf = u * u * (3 - 2 * u) }
    let tw = 1
    if (input.wheelSpeed < tyreFrom + 8) { const u = (input.wheelSpeed - tyreFrom) * 0.125; tw = u * u * (3 - 2 * u) }
    let tp = 1
    const p80 = 0.8 * p.planing
    if (forward > p80) { const u = (forward - p80) / (p.planing - p80); tp = 1 - u * u * (3 - 2 * u) }
    tyreFastBelow = throttle * tf * tw * bulk * tp
  }
  const gShare = g * share
  const buoyGShare = buoyancy * gShare
  const bowLiftBase = forward > 0 ? p.porpoise * HULL_TUNING.bowLift * gShare * plane * lifted * bulk : 0
  const planeLiftBase = forward > 0 ? p.planeLift * gShare * plane * lifted : 0
  const tyreLiftBase = (p.tyreLift ?? 0) * gShare
  const tyrePullBase = (p.tyrePull ?? 0) * share
  const paddleBase = effort > 0 ? p.paddle * share * slip * reach : 0
  const steerDiff = STEER.differential * p.steer * steer
  const pitchLiftBase = effort > 0 ? p.porpoise * HULL_TUNING.pitchLift * gShare * (p.paddleLift ? churn : effort) * bulk * surge : 0
  // sin(2 * phase) === 2 * sin(phase) * cos(phase); churn > 0 implies throttle > 0 implies effort > 0.
  const paddleBobFactor = churn > 0 ? (p.paddleLift ?? 0) * gShare * churn * bulk * (1 + (p.paddleBob ?? 0) * (2 * sway * surge)) : 0
  const upColX = up.x * colBottom, upColY = up.y * colBottom, upColZ = up.z * colBottom
  const upColHeight = up.y * colHeight
  const invColSpan = 1 / Math.max(0.2, Math.abs(upColHeight))
  // During a high-speed sideways water slide (#1316), fade hydrostatic capsize righting and any
  // above-COM drag/plough lever arm so hull drag does not generate phantom anti-roll torque
  // against the lower-sidewall water catch. At <= 6 m/s sideways (all forward travel, wading,
  // and post-roll recovery) staticRighting is 1, leaving forward physics bit-for-bit unchanged.
  let staticRighting = 1
  if (liquid === 'water') {
    const fHorz = Math.hypot(fwd.x, fwd.z)
    const sideSpd = fHorz > 1e-4 ? Math.abs((-lin.x * fwd.z + lin.z * fwd.x) / fHorz) : 0
    if (sideSpd >= 16) staticRighting = 0
    else if (sideSpd > 6) {
      const ts = (sideSpd - 6) * 0.1
      staticRighting = 1 - ts * ts * (3 - 2 * ts)
    }
  }
  let avgWaveNx = 0, avgWaveNy = 0, avgWaveNz = 0, waveWeight = 0
  let total = 0
  for (let i = 0; i < 4; i++) {
    const sx = i & 1 ? 1 : -1, front = i < 2
    const lx = comX + sx * hx, lz = comZ + (front ? -hz : hz)
    // Rotate (lx, colBottom, lz) directly with already-computed orthonormal basis (side, up, -fwd).
    const bx = pos.x + side.x * lx + upColX - fwd.x * lz
    const bottom = pos.y + side.y * lx + upColY - fwd.y * lz
    const bz = pos.z + side.z * lx + upColZ - fwd.z * lz
    // Query liquidKindAt before liquidHeightAt so dry or mismatched corners skip wave evaluation.
    const kind = terrain.liquidKindAt ? terrain.liquidKindAt(bx, bz) : 'lava'
    let sub = 0, lo = bottom, hi = bottom
    if (kind === liquid) {
      const surface = terrain.liquidHeightAt?.(bx, bz, bottom) ?? -Infinity
      if (Number.isFinite(surface)) {
        const top = bottom + upColHeight
        if (bottom < top) { lo = bottom; hi = top } else { lo = top; hi = bottom }
        const rawSub = (surface - lo) * invColSpan
        sub = rawSub <= 0 ? 0 : rawSub >= 1 ? 1 : rawSub
      }
    }
    s.wet[i] += (sub - s.wet[i]) * lag
    if (sub <= 0 && s.wet[i] < 0.01) { s.wet[i] = 0; continue }
    total += sub
    if (!wCom) { wCom = body.worldCom(); ryPos = pos.y - wCom.y }
    const rx = bx - wCom.x, rz = bz - wCom.z
    if (sub <= 0) {
      // Corner is dry with lagged wetness: only buoyancy and front bow lift remain non-zero.
      let fy = buoyGShare * s.wet[i]
      if (front && bowLiftBase !== 0) fy += bowLiftBase * Math.min(1, s.wet[i] * 2)
      hasForce = true
      netFy += fy
      netTx += -rz * fy
      netTz += rx * fy
      continue
    }
    // Force at the column's centre of buoyancy, half way up its wet part.
    const cy = lo + sub * (hi - lo) * 0.5
    if (!angVel) angVel = body.angvel()
    const ry = cy - wCom.y
    const vpx = lin.x + (angVel.y * rz - angVel.z * ry)
    const vpy = lin.y + (angVel.z * rx - angVel.x * rz)
    const vpz = lin.z + (angVel.x * ry - angVel.y * rx)
    flow.x = 0; flow.z = 0
    terrain.liquidFlowAt?.(bx, bz, flow)
    const vx = vpx - flow.x, vz = vpz - flow.z, vhSq = vx * vx + vz * vz, vh = vhSq > 0 ? Math.sqrt(vhSq) : 0
    // Planing wets less hull, but only under power: coasting, the bow ploughs in.
    const drag = Math.min(maxDrag, p.thickness * (p.linear + p.quadratic * vh) * sub * skim * bulk)
    // Lazily query bed height for coasting drag only once at least one corner is wet.
    if (coasting < 0) {
      if (needsCoasting) {
        const clearance = pos.y + colBottom - terrain.heightAt(pos.x, pos.z)
        let onBed = 0
        if (clearance <= 0.6) onBed = 1
        else if (clearance < 1.2) { const u = (clearance - 0.6) * (1 / 0.6); onBed = 1 - u * u * (3 - 2 * u) }
        coasting = (p.coast ?? 0) * (1 - effort) * (input.brakes ? 2.5 : 1) * (1 - onBed)
      } else {
        coasting = 0
      }
    }
    // Coasting drag acts low on the hull, so letting go pitches the nose down into it.
    const plough = coasting > 0 && ploughScale > 0 ? Math.min(maxDrag - drag, coasting * (1 + vh * 0.0625) * Math.min(1, sub * 2) * ploughScale) : 0
    // Wholly under, a column falls or rises through the liquid with `sunkHeave` instead of the
    // surface's `heave`; the two blend over the last tenth of its height.
    let under = 0
    if (p.sunkHeave !== undefined && sub > 0.9) {
      if (sub >= 1) under = 1
      else { const u = (sub - 0.9) * 10; under = u * u * (3 - 2 * u) }
    }
    const heave = Math.min(maxDrag, ((p.heave * (1 - under) + (p.sunkHeave ?? 0) * under) * sub + p.deep * Math.max(0, sub - 0.9) * 10) * bulk)
    let surfFace = 0, surfDragScale = 1, waveSlopeSq = 0
    if (liquid === 'water' && terrain.liquidNormalAt) {
      terrain.liquidNormalAt(bx, bz, waveNormal)
      avgWaveNx += waveNormal.x * sub
      avgWaveNy += waveNormal.y * sub
      avgWaveNz += waveNormal.z * sub
      waveWeight += sub
      waveSlopeSq = waveNormal.x * waveNormal.x + waveNormal.z * waveNormal.z
      if (waveSlopeSq > 0.02) {
        const u = Math.min(1, (waveSlopeSq - 0.02) / 0.12)
        surfFace = u * u * (3 - 2 * u)
        // Riding down a steep wave face keeps the hull gliding in the moving water frame instead of braking on flat drag.
        const downSlope = vx * waveNormal.x + vz * waveNormal.z
        if (downSlope > 0) surfDragScale = 1 - 0.58 * surfFace * Math.min(1, downSlope * 0.2)
      }
    }
    const effDrag = drag * surfDragScale
    f.x = -vx * effDrag * share
    f.z = -vz * effDrag * share
    const rise = heave > 0 ? (terrain.liquidVerticalSpeedAt?.(bx, bz) ?? 0) : 0
    f.y = buoyGShare * s.wet[i] - (vpy - (Number.isFinite(rise) ? rise : 0)) * heave * share
    if (liquid === 'water' && terrain.liquidNormalAt && waveSlopeSq > 1e-4) {
      // Full horizontal buoyancy slope component lets hulls catch and slide down steep wave faces below planing speed.
      const surfPush = buoyGShare * s.wet[i]
      f.x += waveNormal.x * surfPush
      f.z += waveNormal.z * surfPush
      // Anti-pearling bow flare lift resists digging the nose into steep wave troughs.
      if (front && forward > 2 && waveSlopeSq > 0.02) {
        f.y += gShare * Math.min(1.1, Math.sqrt(waveSlopeSq) * 2.2) * Math.min(1, forward * 0.1) * Math.min(1, sub * 2) * (1 - sub * 0.45)
      }
    }
    // Turned wheels moving through the liquid act as a rudder too, a little, even coasting.
    if (front && steerSin !== 0) {
      const rudder = rudderScale * Math.min(1, sub * 1.5)
      f.x += side.x * rudder
      f.z += side.z * rudder
    }
    // Bow dynamic lift on the front columns only, carried by their lagged wetness.
    // Like the drag, it gives way to the planing contact (`bulk`): a hull up on its planing lift
    // has little bow in the water, and kept at full it pitched a skimming buggy nose up.
    if (front && bowLiftBase !== 0) f.y += bowLiftBase * Math.min(1, s.wet[i] * 2)
    // Planing: the whole hull rides up on its speed, wetting less and so lifting less: a skip.
    if (planeLiftBase !== 0) f.y += planeLiftBase * Math.min(1, sub * 3)
    // Tyres skimming: a fast-spinning tyre at the surface planes on it and throws water back,
    // lifting and pulling its corner. Only at the surface (a band of wetness, nothing when the
    // tyre is clear or under), only under throttle, and only with the hull and the wheels both
    // fast: a buggy that has slowed or begun to sink is not rescued by it.
    if (tyreFastBelow > 0 && sub > 0.02 && sub < 0.8) {
      let band = 1
      if (sub < 0.15) { const u = (sub - 0.02) * (1 / 0.13); band = u * u * (3 - 2 * u) }
      else if (sub > 0.5) { const u = (sub - 0.5) * (1 / 0.3); band = 1 - u * u * (3 - 2 * u) }
      const k = band * tyreFastBelow
      if (k > 0) {
        f.y += tyreLiftBase * k
        f.x += fwd.x * tyrePullBase * k
        f.z += fwd.z * tyrePullBase * k
      }
    }
    // Paddle wheels: churning tyres lift their corner during wallow, bobbing with the churn's rhythm.
    if (paddleBobFactor > 0) f.y += paddleBobFactor * Math.min(1, sub * 3) * (1 - THREE.MathUtils.smoothstep(sub, 0.85, 1))
    // Paddle: rear and front wheels alike, alternating left and right bite.
    if (effort > 0) {
      // In a turn the outside wheels dig in harder and the inside ones ease off.
      const bite = (1 + p.waddle * sway * sx) * (1 - steerDiff * sx)
      const effPaddle = throttle > 0 && slip < 0 && surfFace > 0 ? paddleBase * (1 - surfFace) : paddleBase
      const push = effPaddle * Math.min(1, sub * 1.5) * bite
      // Steered front wheels throw their wash where they point, so lock turns the bow.
      const dx = front ? steerCos : 1, dy = front ? steerSin : 0
      f.x += (fwd.x * dx + side.x * dy) * push
      f.z += (fwd.z * dx + side.z * dy) * push
      // The wheel throws liquid back and down: a little lift on the side that bites.
      f.y += Math.abs(push) * HULL_TUNING.waddleLift * p.waddle * (1 + sway * sx)
      // Front and rear strokes alternate too: follow churn where paddle-wheel lift applies so skipping at zero churn never freezes a nose-up pitch torque.
      f.y += pitchLiftBase * (front ? 1 : -1) * Math.min(1, sub * 2)
    }
    // Buoyancy and paddling act at the column; drag at the body's own height, so a hard stop
    // slows the hull without tipping it end over end. Accumulate net force and torque about
    // worldCom into one addForce + one addTorque instead of 8-12 per-corner WASM FFI calls.
    hasForce = true
    netFx += f.x; netFy += f.y; netFz += f.z
    // (rx, ry, rz) x (0, f.y, 0) + (rx, dragRy, rz) x (f.x, 0, f.z)
    const dragRy = ryPos > 0 ? ryPos * staticRighting : ryPos
    netTx += dragRy * f.z - rz * f.y
    netTy += rz * f.x - rx * f.z
    netTz += rx * f.y - dragRy * f.x
    if (plough > 0) {
      // Water piles over the bow as it digs in: the nose goes down, and the hull ploughs.
      const dig = front ? -HULL_TUNING.plough * plough * Math.min(vh, 8) * share : 0
      const px = -vx * plough * share, pz = -vz * plough * share
      netFx += px; netFy += dig; netFz += pz
      // (rx, ploughRy, rz) x (px, dig, pz)
      const ploughRy = ry > 0 ? ry * staticRighting : ry
      netTx += ploughRy * pz - rz * dig
      netTy += rz * px - rx * pz
      netTz += rx * dig - ploughRy * px
    }
  }
  const mean = total * 0.25
  s.mean = mean
  if (hasForce && Number.isFinite(netFx + netFy + netFz)) {
    forceScratch.x = netFx; forceScratch.y = netFy; forceScratch.z = netFz
    body.addForce(forceScratch, true)
  }
  if (total <= 0) {
    s.axle = 0
    if (hasForce && (netTx !== 0 || netTy !== 0 || netTz !== 0) && Number.isFinite(netTx + netTy + netTz)) {
      torqueScratch.x = netTx; torqueScratch.y = netTy; torqueScratch.z = netTz
      body.addTorque(torqueScratch, true)
    }
    return 0
  }
  // Report the drier axle's wetness: once either pair of wheels is on the bank, it may climb.
  s.axle = Math.min(s.wet[0] + s.wet[1], s.wet[2] + s.wet[3]) * 0.5
  // Righting: a buoyant hull floats right way up (aligned slightly to local water wave slope). Weak, so it rocks; enough to undo a flip.
  // up x targetUp.
  const rightScale = m * 6 * mean * (up.y < 0.3 ? 3 * staticRighting : 1)
  let rtx = -up.z * rightScale, rty = 0, rtz = up.x * rightScale
  if (liquid === 'water' && waveWeight > 0 && up.y >= CAPSIZE.below) {
    const invW = 1 / waveWeight
    const blend = 0.72
    let tx = avgWaveNx * invW * blend
    let ty = 1 - blend + avgWaveNy * invW * blend
    let tz = avgWaveNz * invW * blend
    const tLen = Math.hypot(tx, ty, tz)
    if (tLen > 1e-4) {
      tx /= tLen; ty /= tLen; tz /= tLen
      rtx = (up.y * tz - up.z * ty) * rightScale
      rty = (up.z * tx - up.x * tz) * rightScale
      rtz = (up.x * ty - up.y * tx) * rightScale
    }
  }
  // Capsized: the buggy's weight sits low in its chassis, so upside down its centre of mass
  // rides above the hull's centre of buoyancy and the liquid rolls it back over, harder the
  // more the liquid lifts it. Without this a flipped hull in lava, which floats high, rested
  // on its roof for good (the owner's report, 18 November 2026). It does not vanish on the
  // roof itself, where the lean above does: there it rolls over sideways, about the nose.
  if (up.y < CAPSIZE.below && staticRighting > 0) {
    const sign = Math.sign(-up.z * fwd.x + up.x * fwd.z) || 1
    const rx = -up.z + fwd.x * (sign * 0.3), ry = fwd.y * (sign * 0.3), rz = up.x + fwd.z * (sign * 0.3)
    const rLen = Math.sqrt(rx * rx + ry * ry + rz * rz)
    if (rLen > 0) {
      const capScale = (buoyancy * m * g * mean * CAPSIZE.arm * staticRighting) / rLen
      rtx += rx * capScale; rty += ry * capScale; rtz += rz * capScale
    }
  }
  const w = angVel ?? body.angvel()
  torqueScratch.x = netTx + rtx - w.x * m * 1.2 * mean
  torqueScratch.y = netTy + rty - w.y * m * 0.3 * mean * Math.min(2, p.thickness)
  torqueScratch.z = netTz + rtz - w.z * m * 1.2 * mean
  if (Number.isFinite(torqueScratch.x + torqueScratch.y + torqueScratch.z)) body.addTorque(torqueScratch, true)
  return s.axle
}

/**
 * Open wings in a liquid: two large, light plates, one each side.
 *
 * Each wing floats (`buoyancy`, over weight, shared by the two) in proportion to how much of it
 * is under the surface, at the wing itself, so a tilted buggy rights itself unevenly and, at the
 * surface, the wings are outriggers. Each wing is also a flat plate in a dense flow: the liquid
 * pushes on it along its normal, by the square of the speed through it. That push is lift when
 * the plate is inclined to the flow and drag when it meets it flat. It acts ahead of the wing's
 * middle when the flow runs along the plate and at the middle when it hits it square, which is
 * what makes a plate flutter, swoop and tumble as it rises, like a leaf falling upward.
 * The pilot's pitch and roll keys tilt the plates, so a rise can be steered toward shore.
 *
 * Every force here is scaled by how wet the wing is: none of them can act above the surface.
 */
export interface WingProfile {
  /** Wings' buoyancy at full submergence, over the buggy's weight. */
  buoyancy: number
  /** Plate force scale: 1 for water; heavier liquids push harder and slow everything. */
  authority: number
  /** Liquid density relative to water. */
  density: number
}
export const WING = { span: 2.6, back: 0.15, up: 0.15, chord: 1.2, control: 1.6, plate: 3.5, shed: 0.9, shedBase: 0.6, strouhal: 0.3, cap: 0.04 }
const normal = new THREE.Vector3()

export function applyWings(body: RAPIER.RigidBody, world: RAPIER.World, terrain: Terrain, liquid: 'lava' | 'water', p: WingProfile, s: HullState, input: { x: number; y: number }, dt: number, known?: HullKnown): number {
  if (!(dt > 0 && Number.isFinite(dt)) || (known?.kinematic ?? body.isKinematic())) return 0
  const pos = known?.pos ?? body.translation(), r = known?.rot ?? body.rotation()
  if (!Number.isFinite(pos.x + pos.y + pos.z + r.x + r.y + r.z + r.w)) return 0
  const rx = r.x, ry = r.y, rz = r.z, rw = r.w
  const rx2 = rx + rx, ry2 = ry + ry, rz2 = rz + rz
  const xx = rx * rx2, yy = ry * ry2, zz = rz * rz2
  const xy = rx * ry2, xz = rx * rz2, yz = ry * rz2
  const wx = rw * rx2, wy = rw * ry2, wz = rw * rz2
  side.set(1 - (yy + zz), xy + wz, xz - wy)
  normal.set(xy - wz, 1 - (xx + zz), yz + wx)
  fwd.set(-(xz + wy), -(yz - wx), -(1 - (xx + yy)))
  const m = known?.mass ?? body.mass(), g = -world.gravity.y
  if (!(m > 0 && Number.isFinite(m)) || !Number.isFinite(g)) return 0
  const halfM = m * 0.5, invDt = 1 / dt
  const inX = Number.isFinite(input.x) ? input.x : 0, inY = Number.isFinite(input.y) ? input.y : 0
  const wingBaseX = pos.x + normal.x * WING.up - fwd.x * WING.back
  const wingBaseY = pos.y + normal.y * WING.up - fwd.y * WING.back
  const wingBaseZ = pos.z + normal.z * WING.up - fwd.z * WING.back
  const spanX = side.x * WING.span, spanY = side.y * WING.span, spanZ = side.z * WING.span
  const capPlate = WING.cap * m * invDt, capSkin = 0.02 * m * invDt
  const buoyBase = p.buoyancy * halfM * g
  const authDensHalfM = p.authority * p.density * halfM
  let wet = 0
  let lin: { x: number; y: number; z: number } | null = null
  let angVel: { x: number; y: number; z: number } | null = null
  let wCom: { x: number; y: number; z: number } | null = null
  let netFx = 0, netFy = 0, netFz = 0
  let netTx = 0, netTy = 0, netTz = 0
  for (let k = 0; k < 2; k++) {
    const sgn = k ? 1 : -1
    const wx = wingBaseX + spanX * sgn
    const wy = wingBaseY + spanY * sgn
    const wz = wingBaseZ + spanZ * sgn
    // Check liquidKindAt before liquidHeightAt so dry or mismatched wings skip wave evaluation.
    const kind = terrain.liquidKindAt ? terrain.liquidKindAt(wx, wz) : 'lava'
    if (kind !== liquid) continue
    const surface = terrain.liquidHeightAt?.(wx, wz, wy) ?? -Infinity
    if (!Number.isFinite(surface)) continue
    // The plate is thin: it goes from dry to wholly wet over a hand's breadth of depth.
    const x = THREE.MathUtils.clamp((surface - wy + 0.15) * (1 / 0.3), 0, 1)
    const sub = x * x * (3 - 2 * x)
    if (sub <= 0) continue
    wet += sub * 0.5
    flow.x = 0; flow.z = 0
    terrain.liquidFlowAt?.(wx, wz, flow)
    const rise = terrain.liquidVerticalSpeedAt?.(wx, wz) ?? 0
    if (!angVel) { lin = known?.lin ?? body.linvel(); angVel = body.angvel(); wCom = body.worldCom() }
    const drx = wx - wCom!.x, dry = wy - wCom!.y, drz = wz - wCom!.z
    const vx = lin!.x + (angVel.y * drz - angVel.z * dry) - flow.x
    const vy = lin!.y + (angVel.z * drx - angVel.x * drz) - (Number.isFinite(rise) ? rise : 0)
    const vz = lin!.z + (angVel.x * dry - angVel.y * drx) - flow.z
    const speed = Math.sqrt(vx * vx + vy * vy + vz * vz)
    // Pilot: pitch tilts both plates, roll tilts them oppositely, as flaps do.
    const tilt = THREE.MathUtils.clamp(-inY * 0.35 + sgn * inX * 0.35, -0.6, 0.6)
    // normal and fwd are orthonormal, so |normal + fwd * tilt| === sqrt(1 + tilt^2).
    let unx: number, uny: number, unz: number
    if (tilt === 0) {
      unx = normal.x; uny = normal.y; unz = normal.z
    } else {
      const invNl = 1 / Math.sqrt(1 + tilt * tilt)
      unx = (normal.x + fwd.x * tilt) * invNl
      uny = (normal.y + fwd.y * tilt) * invNl
      unz = (normal.z + fwd.z * tilt) * invNl
    }
    const vn = vx * unx + vy * uny + vz * unz
    // Vortices shed off alternate edges as the plate moves (a Strouhal number of about 0.2), so
    // the push wavers and its centre wanders fore and aft: the flutter of a falling leaf. Each
    // wing sheds on its own phase, set by how it has moved, so no two rises are the same.
    s.shed[k] = (s.shed[k] + 2 * Math.PI * (WING.strouhal * speed / WING.chord + WING.shedBase * Math.min(1, speed)) * dt) % (2 * Math.PI)
    const waver = Math.sin(s.shed[k])
    // Normal pressure: quadratic in the speed, plus a little linear so a slow drift still feels it.
    // Never more than the wing tip's share of the body can take in one step without reversing.
    const padHalfM = authDensHalfM * sub
    const c = Math.min(padHalfM * (WING.plate * speed + 0.6), capPlate)
    const push = -c * vn * (1 + WING.shed * waver)
    // Skin friction along the plate, small.
    const skin = -Math.min(padHalfM * 0.04 * speed, capSkin)
    // Centre of pressure: forward of the middle when the flow runs along the plate (edge on),
    // back to the middle as it meets it square.
    const vnRatio = speed > 0.05 ? vn / speed : 0
    const along = speed > 0.05 ? Math.sqrt(Math.max(0, 1 - vnRatio * vnRatio)) : 0
    const cpOff = WING.chord * (0.3 * along + 0.25 * Math.sin(s.shed[k] + 1))
    const crx = drx + fwd.x * cpOff, cry = dry + fwd.y * cpOff, crz = drz + fwd.z * cpOff
    const buoy = buoyBase * sub
    const pushMinusVnSkin = push - vn * skin
    const fx = unx * pushMinusVnSkin + vx * skin
    const fy = uny * pushMinusVnSkin + vy * skin + buoy
    const fz = unz * pushMinusVnSkin + vz * skin
    netFx += fx; netFy += fy; netFz += fz
    netTx += cry * fz - crz * fy
    netTy += crz * fx - crx * fz
    netTz += crx * fy - cry * fx
  }
  if (wet > 0) {
    if (Number.isFinite(netFx + netFy + netFz)) {
      forceScratch.x = netFx; forceScratch.y = netFy; forceScratch.z = netFz
      body.addForce(forceScratch, true)
    }
    // The flaps also bite when barely moving: a little direct authority, so a slow rise can be steered.
    if (inX !== 0 || inY !== 0) {
      const scale = m * WING.control * wet * p.authority
      const lx = -inY, lz = -inX
      // Rotate (lx, 0, lz) by q using basis columns (side, normal, -fwd).
      torqueScratch.x = netTx + (side.x * lx - fwd.x * lz) * scale
      torqueScratch.y = netTy + (side.y * lx - fwd.y * lz) * scale
      torqueScratch.z = netTz + (side.z * lx - fwd.z * lz) * scale
    } else {
      torqueScratch.x = netTx; torqueScratch.y = netTy; torqueScratch.z = netTz
    }
    if (Number.isFinite(torqueScratch.x + torqueScratch.y + torqueScratch.z)) body.addTorque(torqueScratch, true)
  }
  return wet
}
