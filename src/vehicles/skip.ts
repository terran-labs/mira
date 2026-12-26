/**
 * Skipping across water: one planing contact for every vehicle and for the zorb's ball.
 *
 * The owner, 25 November 2026: "hitting the water fairly fast from any vehicle at a low
 * incidence angle should skip across it a few times like a stone rather than just sinking
 * immediately. The weight and size of the vehicle should, of course, factor in. Tanks probably
 * shouldn't ever bounce."
 *
 * A planing hull is held up by the water it pushes down, which grows as the square of its speed
 * along the surface. Its planing speed, where that lift carries its whole weight with its whole
 * planing patch wet, is
 *
 *   planing = water.skip.planingScale * water.<kind>.planing * sqrt(weight / planing area)
 *
 * so a heavier or smaller hull must go faster, from each vehicle's real mass and footprint, and a
 * new vehicle needs no entry. At each contact, along the surface normal:
 *
 *   lift = weight * (vt / planing)^2 * (wetted share of the patch) * fade(entry angle)
 *
 * with vt the speed along the surface. That is a spring that stiffens with speed, so a hull
 * falling onto the water fast and flat bounces; a damper sized from `water.skip.keep` makes each
 * bounce keep that share of its up-and-down energy at any speed, and friction
 * (`water.skip.friction` times the push) sheds speed along the surface each time. Buggy tyres
 * also shed speed in proportion to their surface velocity through `water.buggy.skipCoastDrag` as throttle eases. Below
 * `water.skip.minSpeed`, or steeper than `water.skip.angle`, there is no lift: the hull goes in.
 * After a few skips it is below its planing speed and settles into its ordinary water state.
 *
 * Everything is relative to the surface's own motion (current and rise) on the real wave height
 * and slope at the contact, and the water only pushes: the damper only eases the push and the
 * friction only opposes motion along the surface, so the water never gives a hull speed or
 * height. A hull with no reserve buoyancy (the tank's) is not a planing hull and gets nothing.
 *
 * Pure functions of a body's state relative to the water, so every client that built the same
 * world computes the same force from the same networked state.
 */
import * as THREE from 'three/webgpu'
import { defineParam } from '../../shared/params'

const P = { group: 'Water', scope: 'world' as const }
/**
 * Scales every vehicle's planing speed (see the header): higher needs more speed to skip. 2.05
 * keeps the zorbed buggy's planing speed at the old zorb.skipSpeed of 10 m/s, and gives the
 * buggy's own hull about the old water.buggy.planingSpeed of 10 m/s.
 *
 * Tyre contact slows the coasting buggy. At full throttle its powered skim cancels the
 * tangential friction. The zorb uses its own factors, water.zorb.skipFriction and skipKeep.
 */
export const skipPlaningScale = defineParam({ ...P, id: 'water.skip.planingScale', label: 'Skip: planing speed scale', default: 2.05, min: 0.2, max: 5, step: 0.05 })
/** Speed along the surface (m/s) below which the water gives no planing lift at all. */
export const skipMinSpeed = defineParam({ ...P, id: 'water.skip.minSpeed', label: 'Skip: entry speed needed (m/s)', default: 5, min: 0, max: 40, step: 0.5 })
/** Entry angle (degrees below the surface) past which a hull digs in rather than skipping. */
export const skipAngle = defineParam({ ...P, id: 'water.skip.angle', label: 'Skip: entry angle window (°)', default: 30, min: 0, max: 60, step: 1 })
/** Share of the up-and-down energy each bounce keeps. */
export const skipKeep = defineParam({ ...P, id: 'water.skip.keep', label: 'Skip: energy kept per skip', default: 0.7, min: 0.05, max: 0.95, step: 0.01 })
/** Drag along the surface as a share of the push: the speed each skip sheds. */
export const skipFriction = defineParam({ ...P, id: 'water.skip.friction', label: 'Skip: friction', default: 0.15, min: 0, max: 0.5, step: 0.005 })

/** The lift stops growing past this many times the planing speed squared's ratio (a spring stiff enough at 60 Hz). */
export const SKIP_MAX_RATIO = 4
/** The lift fades out over this many degrees past `water.skip.angle`. */
export const SKIP_ANGLE_FADE = 15
/** The minimum speed's lift fades in over this share of it, so a hull slowing down eases off. */
const SKIP_MIN_FADE = 0.2

/**
 * A vehicle's planing speed, m/s: where the water's dynamic lift carries its weight with its
 * whole planing patch wet. `factor` is the vehicle's own water.<kind>.planing (default 1).
 */
export function planingSpeed(mass: number, area: number, g: number, factor = 1): number {
  if (!(mass > 0) || !(area > 0) || !(g > 0)) return Infinity
  return skipPlaningScale.value * factor * Math.sqrt(mass * g / area)
}

/** Wet-contact drag left after throttle, in inverse seconds, and the physics step in seconds. */
export interface SkipCoast { drag: number; dt: number }

/** One contact of a planing patch with the water. */
export interface SkipContact {
  /** How wet this contact's part of the patch is, 0 dry to 1 wholly wet. */
  wet: number
  /** Depth (m, along the surface normal) over which this contact's part goes from dry to wet: the spring's reference. */
  full: number
  /** This contact's share of the planing patch; the shares of a hull sum to 1. */
  share: number
  /** Surface normal at the contact (unit). */
  nx: number; ny: number; nz: number
  /** Velocity at the contact relative to the water's own motion (current and the surface rising). */
  vx: number; vy: number; vz: number
  /** The hull's planing speed (`planingSpeed`), m/s. */
  planing: number
  /** Gravity, m/s², positive. */
  g: number
  /** The vehicle kind's factors on water.skip.friction and water.skip.keep (water.<kind>.skipFriction, skipKeep), default 1. */
  friction?: number
  keep?: number
  coast?: SkipCoast
  /** Optional multiplier on planing lift q (0..1, default 1): wheeled broadside slides suppress lateral hydroplaning (#1316). */
  liftScale?: number
}
/** Force per unit of the hull's whole mass, and the lift over weight it came from (0 when none). */
export interface SkipForce { x: number; y: number; z: number; q: number; /** The friction part of it, along the surface. */ fx?: number; fy?: number; fz?: number }

const RAD2DEG = 180 / Math.PI
const DEG2RAD = Math.PI / 180
const INV_SKIP_ANGLE_FADE = 1 / SKIP_ANGLE_FADE
const SIN_BOW_PITCH_LIMIT = Math.sin(0.14)
let lastKeepVal = -1
let lastKeepZeta = 0
let lastAngleVal = Number.NaN
let lastTanLo = 0
let lastTanHi = Infinity

/** The planing lift at one contact, per unit of the hull's mass. Writes into and returns `out`. */
export function skipForce(c: SkipContact, out: SkipForce): SkipForce {
  out.x = out.y = out.z = out.q = out.fx = out.fy = out.fz = 0
  if (!(c.wet > 0) || !(c.share > 0) || !(c.full > 0) || !(c.g > 0) || !(c.planing > 0) || !Number.isFinite(c.planing)) return out
  const un = c.vx * c.nx + c.vy * c.ny + c.vz * c.nz
  const tx = c.vx - un * c.nx, ty = c.vy - un * c.ny, tz = c.vz - un * c.nz
  const vtSq = tx * tx + ty * ty + tz * tz
  if (!Number.isFinite(un + vtSq)) return out
  const min = skipMinSpeed.value
  const minLo = min * (1 - SKIP_MIN_FADE)
  if (min > 0 && vtSq <= minLo * minLo) return out
  const vt = Math.sqrt(vtSq)
  let fast = 1
  if (min > 0 && vt < min) {
    const tf = (vt - minLo) / (min - minLo)
    fast = tf * tf * (3 - 2 * tf)
    if (!(fast > 0)) return out
  }
  // Only a hull moving into the water at a shallow angle planes; rising out, it is the same lift.
  let flat = 1
  if (un < 0) {
    const angLim = skipAngle.value
    if (angLim !== lastAngleVal) {
      lastAngleVal = angLim
      lastTanLo = angLim <= 0 ? 0 : (angLim >= 90 ? Infinity : Math.tan(angLim * DEG2RAD))
      const hiDeg = angLim + SKIP_ANGLE_FADE
      lastTanHi = hiDeg <= 0 ? 0 : (hiDeg >= 90 ? Infinity : Math.tan(hiDeg * DEG2RAD))
    }
    const negUn = -un
    if (negUn >= vt * lastTanHi) return out
    if (negUn > vt * lastTanLo) {
      const deg = Math.atan2(negUn, vt) * RAD2DEG
      const ta = (deg - angLim) * INV_SKIP_ANGLE_FADE
      if (ta >= 1) return out
      if (ta > 0) flat = 1 - ta * ta * (3 - 2 * ta)
    }
  }
  const ratio = Math.min(SKIP_MAX_RATIO, vt / c.planing)
  const liftScale = c.liftScale === undefined ? 1 : (c.liftScale < 0 ? 0 : c.liftScale)
  const q = ratio * ratio * fast * flat * liftScale
  if (!(q > 0)) return out
  const wet = c.wet < 1 ? c.wet : 1
  const lift = c.g * q * wet * c.share
  // Damping of the spring (lift grows by g q share over `full` of depth) for the chosen
  // restitution: a spring-damper keeps exp(-zeta pi / sqrt(1 - zeta^2)) of its speed.
  const rawKeep = skipKeep.value * (c.keep ?? 1)
  const keepArg = rawKeep < 0.01 ? 0.01 : (rawKeep > 0.99 ? 0.99 : rawKeep)
  let zeta: number
  if (keepArg === lastKeepVal) {
    zeta = lastKeepZeta
  } else {
    const le = 0.5 * Math.log(keepArg)
    zeta = -le / Math.sqrt(Math.PI * Math.PI + le * le)
    lastKeepVal = keepArg
    lastKeepZeta = zeta
  }
  // The water pushes, never pulls: the damper only eases the push as the hull leaves.
  const push = Math.max(0, lift - 2 * zeta * Math.sqrt(c.g * q / c.full) * c.share * un)
  let drag = vt > 1e-6 ? skipFriction.value * (c.friction ?? 1) * push / vt : 0
  if (c.coast && c.coast.drag > 0) {
    // Multiply surface velocity by the wet tyre's load in units of body weight.
    // Implicit damping per quarter of the mass keeps all four contacts dissipative.
    const rate = c.coast.drag * push / c.g
    drag += rate / (1 + 4 * c.coast.dt * rate)
  }
  out.x = c.nx * push - tx * drag
  out.y = c.ny * push - ty * drag
  out.z = c.nz * push - tz * drag
  out.q = q
  out.fx = -tx * drag; out.fy = -ty * drag; out.fz = -tz * drag
  return out
}

/**
 * The planing lift's share of a hull's support, from its lift over weight `q`: dynamic lift over
 * buoyancy at the same depth is about q, as both grow with the wetted patch. The bulk drag and
 * heave damping of a hull in the water give way by this share while it planes.
 */
export const skipShare = (q: number): number => q > 0 && Number.isFinite(q) ? q / (1 + q) : 0

/**
 * How much a vehicle hull's drag, heave and plough give way to its planing lift: its share
 * (`skipShare`), but only once the lift is carrying the hull, from half its weight to one and a
 * half times. A paddling hull's little planing lift leaves today's wallowing, turning and stopping
 * as they were.
 */
export const hullGiveWay = (q: number): number => {
  if (!(q > 0.5) || !Number.isFinite(q)) return 0
  const share = q / (1 + q)
  if (q >= 1.5) return share
  const t = q - 0.5
  return share * t * t * (3 - 2 * t)
}

/**
 * How much a hull's coasting plough gives way to its planing lift: wholly while the lift carries
 * the hull's weight, and back in full by a quarter of it. The plough is the water winning once a
 * hull stops trying; a hull still on its planing lift has not stopped.
 */
export const ploughGiveWay = (q: number): number => {
  if (!(q > 0.25) || !Number.isFinite(q)) return 0
  if (q >= 1) return 1
  const t = (q - 0.25) * (4 / 3)
  return t * t * (3 - 2 * t)
}

/** Surface normal from the surface's slope (rise per metre along x and z). */
export function surfaceNormal(slopeX: number, slopeZ: number, out: { x: number; y: number; z: number }): { x: number; y: number; z: number } {
  const sx = Number.isFinite(slopeX) ? slopeX : 0, sz = Number.isFinite(slopeZ) ? slopeZ : 0
  const invL = 1 / Math.sqrt(sx * sx + 1 + sz * sz)
  out.x = -sx * invL; out.y = invL; out.z = -sz * invL
  return out
}

// ---------------------------------------------------------------------------------------
// A vehicle's planing patch, from its own colliders, and its skip on the water.
// ---------------------------------------------------------------------------------------

/** Depth (m) over which a flat hull's corner goes from just touching to wholly planing. */
export const SKIP_FULL_DEPTH = 0.15
/** Depths (m) below the surface over which a hull's planing lift fades out as it goes under. */
export const SKIP_UNDER = [0.5, 1.5] as const
/** Rate (1/s) at which a planing contact damps a hull's pitch and roll, at full share. */
export const SKIP_STEADY = 10
/** Slope sample half width (m) for the surface normal at a contact. */
const SLOPE_SAMPLE = 0.5

/** The hull's planing patch in the body frame: its footprint and the height of its bottom. */
export interface PlaningPatch { minX: number; maxX: number; minZ: number; maxZ: number; bottom: number; area: number }

/** Rapier's shape types this reads (ShapeType in @dimforge/rapier3d-compat). */
const CUBOID = 1, ROUND_CUBOID = 12, CONVEX = 9, ROUND_CONVEX = 16
interface PatchCache {
  count: number
  handles: number[]
  dims: number[]
  patch: PlaningPatch | null
}
const patches = new WeakMap<object, PatchCache>()
const pv = new THREE.Vector3(), pq = new THREE.Quaternion(), pt = new THREE.Vector3()

/** Minimal slice of a Rapier rigid body this reads, so tests can pass a stand-in. */
interface PatchBody {
  numColliders(): number
  collider(i: number): {
    isSensor(): boolean; isEnabled?(): boolean; shapeType(): number; halfExtents(): { x: number; y: number; z: number } | null; vertices(): Float32Array
    translationWrtParent(): { x: number; y: number; z: number } | null; rotationWrtParent(): { x: number; y: number; z: number; w: number } | null; handle: number
  }
}

/** Quantize to 0.01 m matching the previous .toFixed(2) cache key semantics. */
const q100 = (v: number) => Math.round(v * 100)

/**
 * The footprint of a body's solid hull: every boxy or convex collider (chassis, hull, skid,
 * gear), not its wheels or a zorb's ball, in the body's own frame. Cached per body until its
 * colliders change. Null for a body with no such collider.
 */
export function planingPatch(body: PatchBody): PlaningPatch | null {
  const cached = patches.get(body)
  const total = body.numColliders()
  if (cached) {
    let active = 0
    let match = true
    for (let i = 0; i < total; i++) {
      const c = body.collider(i)
      if (c.isSensor() || (c.isEnabled && !c.isEnabled())) continue
      if (active >= cached.count || cached.handles[active] !== c.handle) { match = false; break }
      const h = c.halfExtents(), t = c.translationWrtParent()
      const d = active * 4
      const hx = h ? q100(h.x) : NaN, hy = h ? q100(h.y) : NaN, hz = h ? q100(h.z) : NaN, ty = t ? q100(t.y) : NaN
      const dh = cached.dims
      if (
        (Number.isNaN(hx) ? !Number.isNaN(dh[d]) : dh[d] !== hx) ||
        (Number.isNaN(hy) ? !Number.isNaN(dh[d + 1]) : dh[d + 1] !== hy) ||
        (Number.isNaN(hz) ? !Number.isNaN(dh[d + 2]) : dh[d + 2] !== hz) ||
        (Number.isNaN(ty) ? !Number.isNaN(dh[d + 3]) : dh[d + 3] !== ty)
      ) { match = false; break }
      active++
    }
    if (match && active === cached.count) return cached.patch
  }
  const handles: number[] = []
  const dims: number[] = []
  let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity, bottom = Infinity
  const add = (x: number, y: number, z: number, t: { x: number; y: number; z: number } | null, r: { x: number; y: number; z: number; w: number } | null) => {
    pv.set(x, y, z)
    if (r) pv.applyQuaternion(pq.set(r.x, r.y, r.z, r.w))
    if (t) pv.add(pt.set(t.x, t.y, t.z))
    minX = Math.min(minX, pv.x); maxX = Math.max(maxX, pv.x); minZ = Math.min(minZ, pv.z); maxZ = Math.max(maxZ, pv.z); bottom = Math.min(bottom, pv.y)
  }
  for (let i = 0; i < total; i++) {
    const c = body.collider(i)
    if (c.isSensor() || (c.isEnabled && !c.isEnabled())) continue
    const h0 = c.halfExtents(), t = c.translationWrtParent(), r = c.rotationWrtParent()
    handles.push(c.handle)
    dims.push(h0 ? q100(h0.x) : NaN, h0 ? q100(h0.y) : NaN, h0 ? q100(h0.z) : NaN, t ? q100(t.y) : NaN)
    const type = c.shapeType()
    if (type === CUBOID || type === ROUND_CUBOID) {
      if (!h0) continue
      for (let k = 0; k < 8; k++) add(k & 1 ? h0.x : -h0.x, k & 2 ? h0.y : -h0.y, k & 4 ? h0.z : -h0.z, t, r)
    } else if (type === CONVEX || type === ROUND_CONVEX) {
      const v = c.vertices()
      for (let k = 0; k + 2 < v.length; k += 3) add(v[k], v[k + 1], v[k + 2], t, r)
    }
  }
  const patch = Number.isFinite(minX + maxX + minZ + maxZ + bottom) && maxX > minX && maxZ > minZ
    ? { minX, maxX, minZ, maxZ, bottom, area: (maxX - minX) * (maxZ - minZ) } : null
  patches.set(body, { count: handles.length, handles, dims, patch })
  return patch
}

/** The liquid functions the skip reads. */
export interface SkipTerrain {
  liquidHeightAt?(x: number, z: number): number
  liquidKindAt?(x: number, z: number): string | null
  liquidFlowAt?(x: number, z: number, out: { x: number; z: number }): unknown
  liquidVerticalSpeedAt?(x: number, z: number): number
}
/** The body functions the skip reads and writes. */
export interface SkipBody extends PatchBody {
  isKinematic(): boolean
  mass(): number
  translation(): { x: number; y: number; z: number }
  rotation(): { x: number; y: number; z: number; w: number }
  linvel?(): { x: number; y: number; z: number }
  worldCom?(): { x: number; y: number; z: number }
  velocityAtPoint(p: { x: number; y: number; z: number }): { x: number; y: number; z: number }
  addForce(f: { x: number; y: number; z: number }, wake: boolean): void
  angvel(): { x: number; y: number; z: number }
  principalInertia(): { x: number; y: number; z: number }
  addTorque(t: { x: number; y: number; z: number }, wake: boolean): void
  addForceAtPoint?(f: { x: number; y: number; z: number }, p: { x: number; y: number; z: number }, wake: boolean): void
}
/**
 * A planing hull's keel (the buggy's tyres): a CoM centripetal steering force plus a passive aft
 * weathervane skeg behind the centre of mass, both proportional to total planing push so touching
 * on only a single corner never spins the hull over its centre of mass.
 */
export interface SkipKeel { grip: number; skeg: number; steer: number; /** Nose-lead angle on the aft skeg (radians, positive turns nose right). */ rearSteer?: number; /** The step, s. */ dt?: number }
/** Sideways slip (m/s) at the aft skeg at which its weathervane grip is full. */
export const KEEL_SLIP = 2
/** Natural frequency coefficient (1/s) of the aft skeg's critically-damped yaw alignment. */
const SKEG_WN = 5.5

// ---------------------------------------------------------------------------------------
// Each tyre skips on its own (issue 78).
// ---------------------------------------------------------------------------------------
//
// The owner, 30 November 2026: "Each tire surface should individually skip off the water and
// should apply torsion forces that rock the buggy around. You also have vastly too much
// directional stability when the buggy is skipping. When I enter the water at high speed, I
// should see it kind of walk skipping across with each tire skipping in turn, rolling it around,
// touching different waves."
//
// A wheeled hull's planing contacts are its four tyres: each tyre's lowest point (its hub, then a
// radius down in the wheel's own plane, so a rolled buggy meets the water on the tyre's side) on
// the wavy surface under that tyre, each a quarter of the patch. Each tyre's push and drag act at
// that tyre (up to `water.buggy.wheelTorque` of its share of the weight, easing off well above the
// planing speed; the rest through the centre of mass, and the drag at the body's height), so a tyre
// striking a crest alone lifts, rolls and drags its own corner: the hull rocks, rolls and yaws as
// the tyres touch in turn. Its bounce and drag are the shared spring's (`skipForce`), with the
// buggy's own water.buggy.skipKeep and water.buggy.skipFriction.

const skipTorque = { x: 0, y: 0, z: 0 }
const INV_SLOPE_SAMPLE = 1 / SLOPE_SAMPLE, INV_TWO_SLOPE_SAMPLE = 0.5 / SLOPE_SAMPLE
function sampleSlope(a: number, b: number, surface: number): number {
  return Number.isFinite(a) && Number.isFinite(b) ? (b - a) * INV_TWO_SLOPE_SAMPLE
    : Number.isFinite(b) ? (b - surface) * INV_SLOPE_SAMPLE : Number.isFinite(a) ? (surface - a) * INV_SLOPE_SAMPLE : 0
}

const WS = { group: 'Water', scope: 'world' as const }
/** Each tyre's planing lift, a factor on its quarter of the hull's (1: the four carry the hull at its planing speed). */
export const wheelSkipLift = defineParam({ ...WS, id: 'water.buggy.wheelLift', label: 'Buggy: each tyre\'s skip lift (factor)', default: 1, min: 0, max: 3, step: 0.05 })
/**
 * How much of each tyre's skip push (with its drag) acts at the tyre itself, in its share of the
 * hull's weight: up to this much pushes there, rocking, rolling and yawing the hull by where the
 * tyre struck; the rest goes through the centre of mass. A cap rather than a share, so a strike
 * at 100 m/s (lift many times the weight) rocks the hull about as hard as one at 30 m/s instead of
 * throwing it over. 0 is the old level bounce.
 */
export const wheelSkipTorque = defineParam({ ...WS, id: 'water.buggy.wheelTorque', label: 'Buggy: tyre skip torque (× its share of the weight)', default: 1, min: 0, max: 8, step: 0.1 })
/**
 * Rate (1/s) at which the tyres' planing damps the hull's pitch and roll while it skips. The
 * shared SKIP_STEADY (10) held a buggy level through every strike; low lets each tyre rock it.
 */
export const wheelSkipSteady = defineParam({ ...WS, id: 'water.buggy.skipSteady', label: 'Buggy: pitch and roll damping while skipping (1/s)', default: 3, min: 0, max: 10, step: 0.1 })
/**
 * Broadside water-catch strength for wheeled vehicles (#1316): suppresses lateral hydroplane lift
 * and applies lower-side hydrodynamic catch drag below the centre of mass so a high-speed sideways
 * slide digs in and rolls over sideways instead of smoothly skipping laterally. 0 disables it.
 */
export const waterSideCatch = defineParam({ ...WS, id: 'water.skip.sideCatch', label: 'Skip: sideways water catch & rollover', default: 1, min: 0, max: 3, step: 0.05 })
/** Sine of yaw-slip angle where wheeled broadside catch begins (~33 deg) and reaches full (~58 deg). */
const SIDE_CATCH_SLIP_LO = 0.55
const SIDE_CATCH_SLIP_HI = 0.85
/** Lateral water-catch drag coefficients at full broadside catch: linear (1/s) and quadratic (1/m). */
const SIDE_CATCH_LIN = 0.45
const SIDE_CATCH_QUAD = 0.055
/** Lower-sidewall catch drop below `bottom` in tyre radii, bridging hullBottom to the suspended tyre sidewall/tread. */
const SIDE_CATCH_DROP_RADII = 0.55
/** Multiple of the planing speed above which each tyre's torque cap eases off (as the square of planing over speed). */
export const TYRE_TORQUE_SPEED = 3
/** Seconds a tyre must be clear of the water before touching it again counts as a new strike (splash and sound). */
export const WHEEL_STRIKE_DRY = 0.12
/** Least speed (m/s) into the surface for a tyre's touch to count as a strike. */
export const WHEEL_STRIKE_SPEED = 0.6

/** A wheeled hull's tyres as its planing contacts: hub half track and half wheelbase (body frame), tyre radius. */
export interface SkipWheels { x: number; z: number; radius: number }
/**
 * Each tyre's strikes on the water, written by `applySkip` and read by the splashes and sounds:
 * `seq[i]` counts tyre i's strikes (front left, front right, rear left, rear right), and the rest
 * hold its latest: where it struck (world), how fast into the surface and along it (m/s).
 */
export interface WheelSkips {
  seq: Uint32Array; x: Float32Array; y: Float32Array; z: Float32Array; into: Float32Array; along: Float32Array
  /** Seconds each tyre has been clear of the water: the liquid step adds its time (`ageWheelSkips`), a touch clears it. */
  dry: Float32Array
}
/** Count one step's time clear of the water on every tyre (a touch this step clears it again). */
export function ageWheelSkips(s: WheelSkips, dt: number): void {
  if (!(dt > 0)) return
  const d = s.dry
  if (d[0] >= 10 && d[1] >= 10 && d[2] >= 10 && d[3] >= 10) return
  for (let i = 0; i < 4; i++) if (d[i] < 10) d[i] = Math.min(10, d[i] + dt)
}
export const createWheelSkips = (): WheelSkips => ({ seq: new Uint32Array(4), x: new Float32Array(4), y: new Float32Array(4), z: new Float32Array(4), into: new Float32Array(4), along: new Float32Array(4), dry: new Float32Array(4).fill(1) })
const tyreDown = new THREE.Vector3(), tyreAxle = new THREE.Vector3(), tyreUp = new THREE.Vector3(), tyreBeside = new THREE.Vector3(), atWheel = { x: 0, y: 0, z: 0 }

const corner = new THREE.Vector3(), n = { x: 0, y: 1, z: 0 }, flow = { x: 0, z: 0 }
const meanN = new THREE.Vector3(), meanFlow = { x: 0, z: 0 }
const contact: SkipContact = { wet: 0, full: SKIP_FULL_DEPTH, share: 0.25, nx: 0, ny: 1, nz: 0, vx: 0, vy: 0, vz: 0, planing: Infinity, g: 9.81 }
const force: Required<SkipForce> = { x: 0, y: 0, z: 0, q: 0, fx: 0, fy: 0, fz: 0 }
const fsum = { x: 0, y: 0, z: 0 }
/** The friction along the surface `applySkip` applied in its last call, N (zero when none). */
export const skipFrictionApplied = { x: 0, y: 0, z: 0 }

/** Surface height at (x, z) when it is water there, else NaN. */
function waterAt(terrain: SkipTerrain, x: number, z: number): number {
  if (terrain.liquidKindAt && terrain.liquidKindAt(x, z) !== 'water') return NaN
  const h = terrain.liquidHeightAt?.(x, z)
  return h === undefined ? NaN : h
}

/**
 * Planing lift on a vehicle at the water: its patch's four bottom corners, each a quarter of
 * the patch, on the real surface at each. `buoyancy` is the vehicle's reserve buoyancy over
 * weight: none, and it is not a planing hull (the tank). `factor` is its water.<kind>.planing.
 * `bottom` (body frame, m) overrides the patch's bottom where a hull meets the water below its
 * solid colliders: the buggy's tyres, which are not colliders. `atSurface` (0..1), when given,
 * replaces the depth fade below with the hull's own measure of being at the surface (the buggy's
 * lagged lift from effort and motion, which already fades as it goes under or gives up).
 * `kindFactors` are the vehicle kind's factors on the shared friction and energy kept.
 * Returns the largest lift over weight at any corner this step, 0 when it is not planing.
 */
export interface SkipKnown {
  pos?: { x: number; y: number; z: number }
  rot?: { x: number; y: number; z: number; w: number }
  lin?: { x: number; y: number; z: number }
  mass?: number
  kinematic?: boolean
}

const INV_SKIP_FULL_DEPTH = 1 / SKIP_FULL_DEPTH
export function applySkip(body: SkipBody, terrain: SkipTerrain, g: number, buoyancy: number, factor = 1, bottom?: number, atSurface?: number, kindFactors?: { friction: number; keep: number }, keel?: SkipKeel, wheels?: SkipWheels, strikes?: WheelSkips, bowPitch = 0, knownPatch?: PlaningPatch | null, known?: SkipKnown, coast?: SkipCoast): number {
  skipFrictionApplied.x = skipFrictionApplied.y = skipFrictionApplied.z = 0
  if (!(buoyancy > 0 && Number.isFinite(buoyancy)) || !(g > 0 && Number.isFinite(g)) || (known?.kinematic ?? body.isKinematic())) return 0
  if (atSurface !== undefined && !(atSurface > 0) && !strikes) return 0
  const patch = knownPatch !== undefined ? knownPatch : planingPatch(body)
  if (!patch) return 0
  const mass = known?.mass ?? body.mass()
  if (!(mass > 0 && Number.isFinite(mass))) return 0
  const planing = planingSpeed(mass, patch.area, g, factor)
  if (!Number.isFinite(planing)) return 0
  const p = known?.pos ?? body.translation(), r = known?.rot ?? body.rotation()
  if (!Number.isFinite(p.x + p.y + p.z + r.x + r.y + r.z + r.w)) return 0
  const tyres = wheels && wheels.radius > 0 && body.addForceAtPoint ? wheels : undefined
  contact.planing = planing; contact.g = g; contact.full = SKIP_FULL_DEPTH; contact.share = tyres ? 0.25 * wheelSkipLift.value : 0.25
  contact.friction = kindFactors?.friction ?? 1; contact.keep = kindFactors?.keep ?? 1
  contact.coast = coast
  // Push (per unit of the hull's mass) a tyre may apply at itself: water.buggy.wheelTorque of its quarter of the weight.
  const tyreCap = tyres ? Math.max(0, wheelSkipTorque.value) * g * 0.25 : 0
  const tyreLimSq = (TYRE_TORQUE_SPEED * planing) ** 2
  // Precompute body orthonormal basis (X=tyreAxle, Y=tyreUp, Z=fwd) directly from r without rq.set + 2x applyQuaternion.
  const rx2 = r.x + r.x, ry2 = r.y + r.y, rz2 = r.z + r.z
  const rxx = r.x * rx2, rxy = r.x * ry2, rxz = r.x * rz2
  const ryy = r.y * ry2, ryz = r.y * rz2, rzz = r.z * rz2
  const rwx = r.w * rx2, rwy = r.w * ry2, rwz = r.w * rz2
  tyreAxle.set(1 - (ryy + rzz), rxy + rwz, rxz - rwy)
  tyreUp.set(rxy - rwz, 1 - (rxx + rzz), ryz + rwx)
  const bzX = rxz + rwy, bzY = ryz - rwx, bzZ = 1 - (rxx + ryy)
  if (tyres) {
    // Each tyre's lowest point: down in the wheel's own plane (across its axle, the body's x).
    tyreDown.set(0, -1, 0).addScaledVector(tyreAxle, tyreAxle.y)
    if (tyreDown.lengthSq() < 1e-6) tyreDown.set(-tyreUp.x, -tyreUp.y, -tyreUp.z); else tyreDown.normalize()
  }
  const canFuse = Boolean(body.worldCom && body.linvel)
  let wCom: { x: number; y: number; z: number } | null = null
  let lin: { x: number; y: number; z: number } | null = known?.lin ?? null
  let ang: { x: number; y: number; z: number } | null = null
  let bodyInertia: { x: number; y: number; z: number } | null = null
  let most = 0, totalPushN = 0, hasCatch = false
  let netFx = 0, netFy = 0, netFz = 0
  let netTx = 0, netTy = 0, netTz = 0
  const sideCatch = tyres ? Math.max(0, waterSideCatch.value) : 0
  const catchDt = Math.max(1e-3, Number.isFinite(keel?.dt) && keel!.dt! > 0 ? keel!.dt! : (Number.isFinite(coast?.dt) && coast!.dt! > 0 ? coast!.dt! : 1 / 60))
  const vCatchLo = Math.max(skipMinSpeed.value, 0.7 * planing)
  const vCatchHi = Math.max(vCatchLo + 4, 1.6 * planing)
  let catchUpright = 0
  if (sideCatch > 0) {
    if (tyreUp.y >= 0.35) catchUpright = 1
    else if (tyreUp.y > -0.15) {
      const tu = (tyreUp.y + 0.15) * 2
      catchUpright = tu * tu * (3 - 2 * tu)
    }
  }
  meanN.set(0, 0, 0); meanFlow.x = 0; meanFlow.z = 0
  const baseY = tyres ? (bottom ?? patch.bottom) + tyres.radius : (bottom ?? patch.bottom)
  const upBaseX = p.x + tyreUp.x * baseY + (tyres ? tyreDown.x * tyres.radius : 0)
  const upBaseY = p.y + tyreUp.y * baseY + (tyres ? tyreDown.y * tyres.radius : 0)
  const upBaseZ = p.z + tyreUp.z * baseY + (tyres ? tyreDown.z * tyres.radius : 0)
  for (let i = 0; i < 4; i++) {
    const lx = tyres ? (i & 1 ? tyres.x : -tyres.x) : (i & 1 ? patch.maxX : patch.minX)
    const lz = tyres ? (i < 2 ? -tyres.z : tyres.z) : (i & 2 ? patch.maxZ : patch.minZ)
    const cx = upBaseX + tyreAxle.x * lx + bzX * lz
    const cy = upBaseY + tyreAxle.y * lx + bzY * lz
    const cz = upBaseZ + tyreAxle.z * lx + bzZ * lz
    const surface = waterAt(terrain, cx, cz)
    if (!Number.isFinite(surface) || !(surface > cy)) continue
    // Wet now: a strike needs the tyre to have been clear for a moment before this touch.
    const wasDry = strikes ? strikes.dry[i] >= WHEEL_STRIKE_DRY : false
    if (strikes) strikes.dry[i] = 0
    // Deeply submerged hulls (or zero hull surface-lift) cannot plane: skip 4 finite-difference wave queries per corner.
    if ((atSurface !== undefined && !(atSurface > 0)) || (atSurface === undefined && surface - cy > SKIP_UNDER[1] * 2)) continue
    const lo = waterAt(terrain, cx - SLOPE_SAMPLE, cz), hi = waterAt(terrain, cx + SLOPE_SAMPLE, cz)
    const bk = waterAt(terrain, cx, cz - SLOPE_SAMPLE), fw = waterAt(terrain, cx, cz + SLOPE_SAMPLE)
    surfaceNormal(sampleSlope(lo, hi, surface), sampleSlope(bk, fw, surface), n)
    const depth = (surface - cy) * n.y
    if (!(depth > 0)) continue
    // Planing is a surface effect: a hull gone under does not plane. The lift fades as its lowest
    // point goes from SKIP_UNDER[0] to SKIP_UNDER[1] below the surface: past where a floating
    // hull's bottom sits, until the hull itself is under (the old planing term faded within a
    // metre below the hull's middle).
    let surfaceShare: number
    if (atSurface !== undefined) {
      surfaceShare = atSurface
    } else if (depth >= SKIP_UNDER[1]) {
      continue
    } else if (depth <= SKIP_UNDER[0]) {
      surfaceShare = 1
    } else {
      const tu = (depth - SKIP_UNDER[0]) / (SKIP_UNDER[1] - SKIP_UNDER[0])
      surfaceShare = 1 - tu * tu * (3 - 2 * tu)
    }
    if (!(surfaceShare > 0)) continue
    contact.wet = Math.min(1, depth * INV_SKIP_FULL_DEPTH) * surfaceShare
    flow.x = flow.z = 0
    terrain.liquidFlowAt?.(cx, cz, flow)
    const rise = terrain.liquidVerticalSpeedAt?.(cx, cz) ?? 0
    let vx: number, vy: number, vz: number
    let r1x = 0, r1y = 0, r1z = 0
    if (canFuse) {
      if (!wCom) { wCom = body.worldCom!(); if (!lin) lin = body.linvel!(); ang = body.angvel() }
      r1x = cx - wCom.x; r1y = cy - wCom.y; r1z = cz - wCom.z
      vx = lin!.x + (ang!.y * r1z - ang!.z * r1y)
      vy = lin!.y + (ang!.z * r1x - ang!.x * r1z)
      vz = lin!.z + (ang!.x * r1y - ang!.y * r1x)
    } else {
      corner.set(cx, cy, cz)
      const v = body.velocityAtPoint(corner)
      vx = v.x; vy = v.y; vz = v.z
    }
    contact.nx = n.x; contact.ny = n.y; contact.nz = n.z
    const fx = Number.isFinite(flow.x) ? flow.x : 0, fz = Number.isFinite(flow.z) ? flow.z : 0
    const safeRise = Number.isFinite(rise) ? rise : 0
    contact.vx = vx - fx
    contact.vy = vy - safeRise
    contact.vz = vz - fz
    let liftScale = 1
    if (tyres && sideCatch > 0) {
      // Decompose surface-tangential velocity into chassis forward and lateral axes along the water
      // plane. Forward and moderate-drift entries (|vSide|/vt <= 0.55, ~33 deg) leave liftScale = 1
      // and add zero catch force, preserving forward skipping verbatim (#1316).
      const un = contact.vx * n.x + contact.vy * n.y + contact.vz * n.z
      const tx = contact.vx - un * n.x, ty = contact.vy - un * n.y, tz = contact.vz - un * n.z
      const vtSq = tx * tx + ty * ty + tz * tz
      const bn = -bzX * n.x - bzY * n.y - bzZ * n.z
      const fhx = -bzX - n.x * bn, fhy = -bzY - n.y * bn, fhz = -bzZ - n.z * bn
      const fhSq = fhx * fhx + fhy * fhy + fhz * fhz
      if (vtSq > 1e-4 && fhSq > 1e-4) {
        const invFh = 1 / Math.sqrt(fhSq)
        const ufx = fhx * invFh, ufy = fhy * invFh, ufz = fhz * invFh
        // Horizontal lateral right axis in the water surface plane: uSide = uf x n.
        const usx = ufy * n.z - ufz * n.y
        const usy = ufz * n.x - ufx * n.z
        const usz = ufx * n.y - ufy * n.x
        const vt = Math.sqrt(vtSq)
        const vSide = tx * usx + ty * usy + tz * usz
        const absSide = Math.abs(vSide)
        const sinSlip = absSide / vt
        let broadside = 0
        if (sinSlip >= SIDE_CATCH_SLIP_HI) broadside = 1
        else if (sinSlip > SIDE_CATCH_SLIP_LO) {
          const tb = (sinSlip - SIDE_CATCH_SLIP_LO) / (SIDE_CATCH_SLIP_HI - SIDE_CATCH_SLIP_LO)
          broadside = tb * tb * (3 - 2 * tb)
        }
        if (broadside > 0) {
          liftScale = Math.max(0, 1 - broadside * Math.min(1, sideCatch))
          if (catchUpright > 0 && absSide > vCatchLo) {
            let speedFactor = 1
            if (absSide < vCatchHi) {
              const ts = (absSide - vCatchLo) / (vCatchHi - vCatchLo)
              speedFactor = ts * ts * (3 - 2 * ts)
            }
            const inDepth = Math.min(1, depth / Math.max(0.1, tyres.radius * 0.45))
            const dOutLo = tyres.radius * 2.0 + 0.3, dOutHi = tyres.radius * 3.5 + 0.8
            let outDepth = 1
            if (depth >= dOutHi) outDepth = 0
            else if (depth > dOutLo) {
              const td = (depth - dOutLo) / (dOutHi - dOutLo)
              outDepth = 1 - td * td * (3 - 2 * td)
            }
            const catchBand = inDepth * outDepth * surfaceShare
            if (speedFactor > 0 && catchBand > 0) {
              const drop = SIDE_CATCH_DROP_RADII * tyres.radius
              const pcx = cx - tyreUp.x * drop, pcy = cy - tyreUp.y * drop, pcz = cz - tyreUp.z * drop
              let rcx = 0, rcy = 0, rcz = 0
              let vCatchSide = vSide
              if (canFuse) {
                rcx = pcx - wCom!.x; rcy = pcy - wCom!.y; rcz = pcz - wCom!.z
                const vcx = lin!.x + (ang!.y * rcz - ang!.z * rcy) - fx
                const vcy = lin!.y + (ang!.z * rcx - ang!.x * rcz) - safeRise
                const vcz = lin!.z + (ang!.x * rcy - ang!.y * rcx) - fz
                vCatchSide = vcx * usx + vcy * usy + vcz * usz
              } else {
                tyreBeside.set(pcx, pcy, pcz)
                const vc = body.velocityAtPoint(tyreBeside)
                vCatchSide = (vc.x - fx) * usx + (vc.y - safeRise) * usy + (vc.z - fz) * usz
                rcx = pcx - p.x; rcy = pcy - p.y; rcz = pcz - p.z
              }
              if (vCatchSide * vSide > 0 && Number.isFinite(vCatchSide)) {
                if (!bodyInertia) bodyInertia = body.principalInertia()
                const crx = rcy * usz - rcz * usy
                const cry = rcz * usx - rcx * usz
                const crz = rcx * usy - rcy * usx
                const cbx = crx * tyreAxle.x + cry * tyreAxle.y + crz * tyreAxle.z
                const cby = crx * tyreUp.x + cry * tyreUp.y + crz * tyreUp.z
                const cbz = crx * bzX + cry * bzY + crz * bzZ
                const invMeff = (1 / mass) +
                  (cbx * cbx) / Math.max(1e-3, bodyInertia.x) +
                  (cby * cby) / Math.max(1e-3, bodyInertia.y) +
                  (cbz * cbz) / Math.max(1e-3, bodyInertia.z)
                const absCatch = Math.abs(vCatchSide)
                const maxCatchF = (0.42 * absCatch) / (invMeff * catchDt * 4)
                const sideWeight = lx * vSide > 0 ? 0.37 : 0.13
                const rawCatchF = mass * sideWeight * sideCatch * broadside * speedFactor * catchUpright * catchBand * (SIDE_CATCH_LIN + SIDE_CATCH_QUAD * absCatch) * absCatch
                const catchF = Math.min(maxCatchF, rawCatchF)
                if (catchF > 0 && Number.isFinite(catchF)) {
                  const sgn = vCatchSide > 0 ? -1 : 1
                  const cfx = usx * sgn * catchF, cfy = usy * sgn * catchF, cfz = usz * sgn * catchF
                  if (canFuse) {
                    netFx += cfx; netFy += cfy; netFz += cfz
                    netTx += rcy * cfz - rcz * cfy
                    netTy += rcz * cfx - rcx * cfz
                    netTz += rcx * cfy - rcy * cfx
                  } else {
                    atWheel.x = cfx; atWheel.y = cfy; atWheel.z = cfz
                    body.addForceAtPoint!(atWheel, tyreBeside, true)
                  }
                  hasCatch = true
                  if (strikes && wasDry && absSide > WHEEL_STRIKE_SPEED) {
                    strikes.seq[i]++
                    strikes.x[i] = cx; strikes.y[i] = surface; strikes.z[i] = cz
                    strikes.into[i] = Math.max(WHEEL_STRIKE_SPEED, -un); strikes.along[i] = vt
                  }
                }
              }
            }
          }
        }
      }
    }
    contact.liftScale = liftScale
    skipForce(contact, force)
    contact.liftScale = 1
    if (!(force.q > 0) || !Number.isFinite(force.x + force.y + force.z)) continue
    // A hull's corners push through the centre of mass, as the zorb's skim does: a skip is a
    // bounce, not a wheelie. Tyres push partly at themselves (`water.buggy.wheelTorque`), so each
    // strike rocks and rolls the hull by where it lands; their drag acts beside them at the body's
    // own height, so a tyre dragging alone yaws the hull without tripping it end over end.
    const tyreN = force.x * n.x + force.y * n.y + force.z * n.z
    // Faster than TYRE_TORQUE_SPEED times its planing speed a tyre skims over a crest rather than
    // digging into it, and the cap eases off with speed: each hop is longer, so spin from a strike
    // has longer to build, and at top speed a full cap threw the buggy onto its roof.
    let atTyre = 0
    if (tyreCap > 0 && tyreN > 0) {
      const vSq = contact.vx * contact.vx + contact.vy * contact.vy + contact.vz * contact.vz
      const ratioSq = vSq > tyreLimSq ? tyreLimSq / vSq : 1
      atTyre = Math.min(1, tyreCap * ratioSq / tyreN)
    }
    if (atTyre > 0) {
      const mAt = mass * atTyre, mRem = mass - mAt
      const pfx = (force.x - force.fx) * mAt, pfy = (force.y - force.fy) * mAt, pfz = (force.z - force.fz) * mAt
      const dfx = force.fx * mAt, dfy = force.fy * mAt, dfz = force.fz * mAt
      const upShift = (p.x - cx) * tyreUp.x + (p.y - cy) * tyreUp.y + (p.z - cz) * tyreUp.z
      if (canFuse) {
        netFx += force.x * mass; netFy += force.y * mass; netFz += force.z * mass
        const r2x = r1x + tyreUp.x * upShift, r2y = r1y + tyreUp.y * upShift, r2z = r1z + tyreUp.z * upShift
        netTx += (r1y * pfz - r1z * pfy) + (r2y * dfz - r2z * dfy)
        netTy += (r1z * pfx - r1x * pfz) + (r2z * dfx - r2x * dfz)
        netTz += (r1x * pfy - r1y * pfx) + (r2x * dfy - r2y * dfx)
      } else {
        tyreBeside.set(cx + tyreUp.x * upShift, cy + tyreUp.y * upShift, cz + tyreUp.z * upShift)
        atWheel.x = pfx; atWheel.y = pfy; atWheel.z = pfz
        body.addForceAtPoint!(atWheel, corner, true)
        atWheel.x = dfx; atWheel.y = dfy; atWheel.z = dfz
        body.addForceAtPoint!(atWheel, tyreBeside, true)
        netFx += force.x * mRem; netFy += force.y * mRem; netFz += force.z * mRem
      }
    } else { netFx += force.x * mass; netFy += force.y * mass; netFz += force.z * mass }
    if (strikes) {
      // A strike: the tyre touching again after a moment clear, moving into the surface.
      const into = -(contact.vx * n.x + contact.vy * n.y + contact.vz * n.z)
      if (wasDry && into > WHEEL_STRIKE_SPEED) {
        strikes.seq[i]++
        strikes.x[i] = cx; strikes.y[i] = surface; strikes.z[i] = cz
        strikes.into[i] = into; strikes.along[i] = Math.sqrt(contact.vx * contact.vx + contact.vz * contact.vz)
      }
    }
    if (tyreN > 0) {
      totalPushN += tyreN
      meanN.x += n.x * tyreN; meanN.y += n.y * tyreN; meanN.z += n.z * tyreN
      meanFlow.x += fx * tyreN; meanFlow.z += fz * tyreN
    }
    skipFrictionApplied.x += force.fx * mass; skipFrictionApplied.y += force.fy * mass; skipFrictionApplied.z += force.fz * mass
    most = Math.max(most, force.q)
  }
  if (most > 0) {
    // A planing surface steadies the hull: it resists pitching and rolling once it carries the
    // hull, so a skipping hull leaves each contact about level instead of tumbling (the hull's
    // own righting needs it wet, and planing it is mostly not). Damping only: it never spins it.
    const w = ang ?? body.angvel(), I = bodyInertia ?? body.principalInertia()
    let steadyBlend = 0
    if (most >= 1.5) steadyBlend = 1
    else if (most > 0.5) { const ts = most - 0.5; steadyBlend = ts * ts * (3 - 2 * ts) }
    // Only when the lift is carrying the hull (a skip or a plane), not a paddling hull's little lift.
    // A tyred hull's own, much lower (`water.buggy.skipSteady`): each tyre's strike rocks it.
    const k = (tyres ? wheelSkipSteady.value : SKIP_STEADY) * steadyBlend * (I.x + I.z) * 0.5
    if (Number.isFinite(k + w.x + w.z) && k > 0) {
      netTx += -w.x * k; netTz += -w.z * k
    }
    if (!tyres && bowPitch > 0 && totalPushN > 0 && steadyBlend > 0 && -bzY < SIN_BOW_PITCH_LIMIT) {
      const clampedY = -bzY < -1 ? -1 : -bzY
      const nosePitch = Math.asin(clampedY)
      const tauMag = bowPitch * steadyBlend * Math.min(0.35, 0.14 - nosePitch) * I.x * 18
      if (Number.isFinite(tauMag) && tauMag > 0) {
        netTx += tyreAxle.x * tauMag; netTy += tyreAxle.y * tauMag; netTz += tyreAxle.z * tauMag
      }
    }
    if (keel && totalPushN > 0) {
      const nl = meanN.length()
      const mnx = nl > 1e-6 ? meanN.x / nl : 0, mny = nl > 1e-6 ? meanN.y / nl : 1, mnz = nl > 1e-6 ? meanN.z / nl : 0
      const invPush = 1 / totalPushN
      const flx = meanFlow.x * invPush, flz = meanFlow.z * invPush
      const vc = lin ?? (body.linvel ? body.linvel() : body.velocityAtPoint(p))
      const keelDt = keel.dt
      const step = Number.isFinite(keelDt) && keelDt! > 1e-3 ? keelDt! : 1 / 60, invStep = 1 / step
      const vrx = vc.x - flx, vry = vc.y, vrz = vc.z - flz
      const vn = vrx * mnx + vry * mny + vrz * mnz
      const vtx = vrx - mnx * vn, vty = vry - mny * vn, vtz = vrz - mnz * vn
      const vtSq = vtx * vtx + vty * vty + vtz * vtz
      if (vtSq > 1) {
        const vt = Math.sqrt(vtSq), invVt = 1 / vt
        const utx = vtx * invVt, uty = vty * invVt, utz = vtz * invVt
        // ur = ut x meanN
        const urx = uty * mnz - utz * mny, ury = utz * mnx - utx * mnz, urz = utx * mny - uty * mnx
        // Aft passive skeg: bounded overdamped yaw alignment toward travel + optional turn lead
        // (scaled by weight-bounded contact so high-g bounces never inject rotational impulses).
        if (keel.skeg > 0) {
          const fn = -bzX * mnx - bzY * mny - bzZ * mnz
          const fhx = -bzX - mnx * fn, fhy = -bzY - mny * fn, fhz = -bzZ - mnz * fn
          const fhSq = fhx * fhx + fhy * fhy + fhz * fhz
          if (fhSq > 1e-6) {
            const invFh = 1 / Math.sqrt(fhSq)
            const ufx = fhx * invFh, ufy = fhy * invFh, ufz = fhz * invFh
            // latH = fwdH x meanN
            const lhx = ufy * mnz - ufz * mny, lhy = ufz * mnx - ufx * mnz, lhz = ufx * mny - ufy * mnx
            const beta = keel.rearSteer ?? 0, cb = beta === 0 ? 1 : Math.cos(beta), sb = beta === 0 ? 0 : Math.sin(beta)
            const ddx = utx * cb + urx * sb, ddy = uty * cb + ury * sb, ddz = utz * cb + urz * sb
            const err = Math.atan2(ddx * lhx + ddy * lhy + ddz * lhz, ddx * ufx + ddy * ufy + ddz * ufz)
            const wy = w.x * mnx + w.y * mny + w.z * mnz
            const c = Math.min(1.5, totalPushN / contact.g)
            const wn = SKEG_WN * keel.skeg, kd = 2.2 * wn
            const absErr = Math.abs(err), absWy = Math.abs(wy)
            const maxRestore = 0.4 * I.y * absErr * invStep * invStep
            const maxDamp = 0.45 * I.y * absWy * invStep
            const tauRestore = -Math.sign(err) * Math.min(maxRestore, I.y * c * wn * wn * absErr)
            const tauDamp = -Math.sign(wy) * Math.min(maxDamp, I.y * c * kd * absWy)
            const tauN = tauRestore + tauDamp
            if (Number.isFinite(tauN) && tauN !== 0) {
              netTx += mnx * tauN; netTy += mny * tauN; netTz += mnz * tauN
            }
          }
        }
        // CoM steered centripetal keel: turns the velocity vector without destabilizing attitude.
        if (keel.grip > 0 && keel.steer !== 0) {
          const s = Math.sign(keel.steer), sa = Math.min(Math.PI / 3, Math.abs(keel.steer))
          const sinA = Math.sin(sa), cosA = Math.cos(sa), sc = s * cosA
          const fT = Math.min(0.45 * mass * vt * sinA * invStep, keel.grip * totalPushN * mass * sinA)
          if (Number.isFinite(fT) && fT > 0) {
            netFx += (urx * sc - utx * sinA) * fT
            netFy += (ury * sc - uty * sinA) * fT
            netFz += (urz * sc - utz * sinA) * fT
          }
        }
      }
    }
  }
  if (most > 0 || hasCatch) {
    if ((netFx !== 0 || netFy !== 0 || netFz !== 0) && Number.isFinite(netFx + netFy + netFz)) {
      fsum.x = netFx; fsum.y = netFy; fsum.z = netFz
      body.addForce(fsum, true)
    }
    if ((netTx !== 0 || netTy !== 0 || netTz !== 0) && Number.isFinite(netTx + netTy + netTz)) {
      skipTorque.x = netTx; skipTorque.y = netTy; skipTorque.z = netTz
      body.addTorque(skipTorque, true)
    }
  }
  return most
}

// ---------------------------------------------------------------------------------------
// Wet tyres grip the water sideways: steering a buggy on the water.
// ---------------------------------------------------------------------------------------
//
// The owner, 26 November 2026: "If it's skipping on the top of the tires or if it's wallowing,
// it should have good directional control as I turn the wheels left and right. Right now the
// skip has essentially no directional control." The planing contact above drags equally in every
// direction along the surface, so a skipping buggy's steered wheels turned its nose and not its
// path. A wet tyre is a keel: the water resists it moving sideways, along its own axle, in
// proportion to how much of it is wet. The steered wheels' axles turn with them, so lock turns the
// path. Strong while paddling (`wetGripWallow`, by wet depth); while the planing lift carries the hull
// the tyres grip by their planing push instead (`SkipKeel`, `wetGripSkip`: the owner, tight
// turns wallowing, wide arcs skipping), the two handing over by that lift's share (`hullGiveWay`).
//
// It only opposes the tyre's sideways slip, so it can turn and slow the hull but never give it
// speed. A pure function of the body's state, its wheels' steer and the water, as the skip is.

const WG = { group: 'Water', scope: 'world' as const }
/** Sideways grip of a wholly wet tyre while paddling (1/s): how quickly it kills its sideways slip. */
export const wetGripWallow = defineParam({ ...WG, id: 'water.buggy.wallowGrip', label: 'Buggy: wet tyre side grip, wallowing (1/s)', default: 5, min: 0, max: 20, step: 0.1 })
/**
 * Sideways grip of the tyres while the planing lift carries the hull (a skip or a skim), over
 * their planing push (`SkipKeel`): about 4.2 carves wide arcs without spinning.
 */
export const wetGripSkip = defineParam({ ...WG, id: 'water.buggy.skipGrip', label: 'Buggy: tyre side grip while skipping (× planing push)', default: 4.2, min: 0, max: 6, step: 0.1 })
/**
 * Aft skeg weathervane grip over planing push (`SkipKeel`), turning the nose toward the path. 0.8
 * until issue 78, which held a skipping buggy's heading rigidly ("vastly too much directional
 * stability", the owner, 30 November 2026); 0.2 lets each tyre's strike yaw it and only eases it back.
 */
export const wetSkeg = defineParam({ ...WG, id: 'water.buggy.skegGrip', label: 'Buggy: aft skeg weathervane grip while skipping (× planing push)', default: 0.2, min: 0, max: 3, step: 0.05 })

/**
 * The rear tyres' share of the skeg nose lead on water: positive aligns the aft skeg slightly into
 * the turn so the hull tracks nose-first along its curved path.
 */
export const wetGripRear = defineParam({ ...WG, id: 'water.buggy.keelRear', label: 'Buggy: rear tyres\' counter-steer on water (share of the lock)', default: 0.2, min: 0, max: 1, step: 0.05 })
export const wetGripFront = defineParam({ ...WG, id: 'water.buggy.keelFront', label: 'Buggy: front tyres\' share of the wet side grip', default: 0.4, min: 0, max: 1.5, step: 0.05 })

/** A wheeled hull's wheels for the wet grip: hub half track and half wheelbase, tyre radius, steer (radians, about up; front and rear axles). */
export interface WetWheels { x: number; z: number; radius: number; steerFront?: number; steerRear?: number }

const wp = new THREE.Vector3(), hub = new THREE.Vector3(), frontLat = new THREE.Vector3(), rearLat = new THREE.Vector3(), wflow = { x: 0, z: 0 }, wetForce = { x: 0, y: 0, z: 0 }
/**
 * Sideways grip of each wet tyre while wallowing (see above). `bottom` is the tyres' bottom in
 * the body frame (liquidHull.ts `hullBottom`), `skipping` this step's planing lift over weight
 * (`applySkip`), and `planing` fades wallow grip cleanly out at speed so brief zero-skip steps on
 * waves cannot slam full tyre grip onto a single wheel.
 */
export function applyWetGrip(body: SkipBody & { addForceAtPoint(f: { x: number; y: number; z: number }, p: { x: number; y: number; z: number }, wake: boolean): void }, terrain: SkipTerrain, wheels: WetWheels, bottom: number, skipping: number, dt: number, planing = Infinity, known?: SkipKnown): void {
  if (!(dt > 0 && Number.isFinite(dt)) || (known?.kinematic ?? body.isKinematic())) return
  const p = known?.pos ?? body.translation()
  if (!Number.isFinite(p.x + p.y + p.z)) return
  const vc = known?.lin ?? (body.linvel ? body.linvel() : body.velocityAtPoint(p))
  if (!Number.isFinite(vc.x + vc.y + vc.z)) return
  let slow = 1
  if (Number.isFinite(planing)) {
    const spSq = vc.x * vc.x + vc.z * vc.z
    const lo = 0.75 * planing, hi = 1.25 * planing
    if (spSq >= hi * hi) slow = 0
    else if (spSq > lo * lo) {
      const ts = (Math.sqrt(spSq) - lo) / (hi - lo)
      slow = 1 - ts * ts * (3 - 2 * ts)
    }
  }
  const step = Math.max(dt, 1e-3)
  const k = Math.min(0.5 / step, wetGripWallow.value * (1 - hullGiveWay(skipping)) * slow)
  if (!(k > 0) || !(wheels.radius > 0)) return
  const r = known?.rot ?? body.rotation()
  // Precompute orthonormal body basis (bx, by, bz) directly from r.
  const rx2 = r.x + r.x, ry2 = r.y + r.y, rz2 = r.z + r.z
  const rxx = r.x * rx2, rxy = r.x * ry2, rxz = r.x * rz2
  const ryy = r.y * ry2, ryz = r.y * rz2, rzz = r.z * rz2
  const rwx = r.w * rx2, rwy = r.w * ry2, rwz = r.w * rz2
  const bxX = 1 - (ryy + rzz), bxY = rxy + rwz, bxZ = rxz - rwy
  const byX = rxy - rwz, byY = 1 - (rxx + rzz), byZ = ryz + rwx
  const bzX = rxz + rwy, bzY = ryz - rwx, bzZ = 1 - (rxx + ryy)
  const invRadius = 1 / wheels.radius
  const canFuse = Boolean(body.worldCom && body.linvel)
  // Defer principalInertia() WASM call, mass, steer trig, and hub setup until at least one wheel is wet.
  let wetInit = false
  let share = 0, capCoeff = 0, frontGrip = 1
  let wCom: { x: number; y: number; z: number } | null = null
  let ang: { x: number; y: number; z: number } | null = null
  let netFx = 0, netFy = 0, netFz = 0
  let netTx = 0, netTy = 0, netTz = 0
  let hasForce = false
  const baseX = p.x + byX * bottom, baseY = p.y + byY * bottom, baseZ = p.z + byZ * bottom
  for (let i = 0; i < 4; i++) {
    const front = i < 2
    const lx = i & 1 ? wheels.x : -wheels.x, lz = front ? -wheels.z : wheels.z
    const bx = baseX + bxX * lx + bzX * lz
    const by = baseY + bxY * lx + bzY * lz
    const bz = baseZ + bxZ * lx + bzZ * lz
    const surface = waterAt(terrain, bx, bz)
    if (!Number.isFinite(surface)) continue
    // Wet from the tyre's bottom up to its hub, then wholly.
    const rawWet = (surface - by) * invRadius
    if (!(rawWet > 0)) continue
    const wet = rawWet < 1 ? rawWet : 1
    if (!wetInit) {
      wetInit = true
      const mass = known?.mass ?? body.mass()
      if (!(mass > 0 && Number.isFinite(mass))) return
      share = mass * 0.25
      const I = body.principalInertia()
      const mEff = 1 / (1 / mass + (wheels.x * wheels.x + wheels.z * wheels.z) / Math.max(1e-3, I.y))
      capCoeff = (0.45 * mEff) / (step * 4)
      hub.set(byX * wheels.radius, byY * wheels.radius, byZ * wheels.radius)
      frontGrip = wetGripFront.value
      const af = wheels.steerFront ?? 0, ar = wheels.steerRear ?? 0
      if (af === 0) frontLat.set(bxX, bxY, bxZ)
      else { const cf = Math.cos(af), sf = Math.sin(af); frontLat.set(bxX * cf - bzX * sf, bxY * cf - bzY * sf, bxZ * cf - bzZ * sf) }
      if (ar === af) rearLat.copy(frontLat)
      else if (ar === 0) rearLat.set(bxX, bxY, bxZ)
      else { const cr = Math.cos(ar), sr = Math.sin(ar); rearLat.set(bxX * cr - bzX * sr, bxY * cr - bzY * sr, bxZ * cr - bzZ * sr) }
    }
    const lat = front ? frontLat : rearLat
    // At the hub: a tyre radius up the body's own up axis from its bottom.
    const hx = bx + hub.x, hy = by + hub.y, hz = bz + hub.z
    let vx: number, vy: number, vz: number
    let rx = 0, ry = 0, rz = 0
    if (canFuse) {
      if (!wCom) { wCom = body.worldCom!(); ang = body.angvel() }
      rx = hx - wCom.x; ry = hy - wCom.y; rz = hz - wCom.z
      vx = vc.x + (ang!.y * rz - ang!.z * ry)
      vy = vc.y + (ang!.z * rx - ang!.x * rz)
      vz = vc.z + (ang!.x * ry - ang!.y * rx)
    } else {
      wp.set(hx, hy, hz)
      const v = body.velocityAtPoint(wp)
      vx = v.x; vy = v.y; vz = v.z
    }
    wflow.x = wflow.z = 0
    terrain.liquidFlowAt?.(hx, hz, wflow)
    const slip = (vx - (Number.isFinite(wflow.x) ? wflow.x : 0)) * lat.x + vy * lat.y + (vz - (Number.isFinite(wflow.z) ? wflow.z : 0)) * lat.z
    const absSlip = Math.abs(slip)
    const capW = capCoeff * absSlip
    const f = -Math.sign(slip) * Math.min(capW, k * (front ? frontGrip : 1) * absSlip * wet * share)
    if (!Number.isFinite(f) || f === 0) continue
    const fx = lat.x * f, fy = lat.y * f, fz = lat.z * f
    if (canFuse) {
      hasForce = true
      netFx += fx; netFy += fy; netFz += fz
      netTx += ry * fz - rz * fy; netTy += rz * fx - rx * fz; netTz += rx * fy - ry * fx
    } else {
      wetForce.x = fx; wetForce.y = fy; wetForce.z = fz
      body.addForceAtPoint(wetForce, wp, true)
    }
  }
  if (hasForce && Number.isFinite(netFx + netFy + netFz)) {
    wetForce.x = netFx; wetForce.y = netFy; wetForce.z = netFz
    body.addForce(wetForce, true)
    if ((netTx !== 0 || netTy !== 0 || netTz !== 0) && Number.isFinite(netTx + netTy + netTz)) {
      skipTorque.x = netTx; skipTorque.y = netTy; skipTorque.z = netTz
      body.addTorque(skipTorque, true)
    }
  }
}
