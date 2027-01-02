/**
 * Generic omni-angle tire-to-terrain collision and rotational contact torque solver (#1270).
 *
 * Ordinary wheel suspension rays cast strictly along chassis `-up` and reject steep normals
 * (`dot(normal, up) < groundMin`). On wide-stance vehicles (Omega Behemoth, Cyber Behemoth/Leviathan,
 * lifted Buggy, and any future wheeled build), tires extend well past the chassis rigid-body hull.
 * When rolled onto a side, banked into a cliff/slope, or inverted, those overhanging tires had zero
 * passive collision support and clipped straight through terrain.
 *
 * This module solves both halves generically from each vehicle's live wheel geometry (hub pose,
 * steer angle, radius, half-width, suspension grounded flag — zero vehicle-kind checks):
 *   1. Physical omni-angle tire collision: casts short probes from a chassis-interior anchor out to
 *      each tire's rounded-cylinder surface (outer sidewall face, 4 outer shoulder rim points, plus
 *      the exact analytical world-lowest support point on the steered `RoundCylinder`). Computes
 *      exact perpendicular penetration depth `(L - toi) * -(dir . normal)` and resolves coupled
 *      multi-contact normal support via Jacobi Delassus effective mass (`m_jacobi`), guaranteeing
 *      critically damped symplectic-Euler stability (zero bounce explosions, ~1.8 cm pneumatic
 *      deflection, zero clipping) across every vehicle mass and inertia tensor.
 *   2. Rotational self-righting traction (`r x F`): when the driver applies throttle while any tire
 *      contacts terrain at any angle, projects the real spinning-tread velocity `spinAxis x (P - H)`
 *      onto the terrain contact plane and applies bounded Coulomb traction at the true world contact
 *      offset `r = P - CoM`. Steering wheels into the ground tilts the leading shoulder down,
 *      concentrating load on that edge so `r x F` physically rolls the vehicle back onto its wheels
 *      with zero teleports or artificial upright snaps.
 *
 * Normal upright four-wheel driving is untouched: when upright (`upY > 0.55`) and suspension is
 * grounded on a wheel, only a single outward sidewall wall-scrape ray (`normal . up < groundMin`)
 * runs per wheel, producing zero force on open terrain, hills, ramps, or mushroom caps.
 */
import {
  vehicleOmniTireCollision,
  vehicleOmniTireStiffness,
  vehicleOmniTireTorque,
} from '../../../shared/params'
import { RAPIER, WHEEL_GROUND_GROUPS } from '../../core/physics'
import type { Terrain } from '../../world/Terrain'
import type { RayCaster } from '../rayCast'
import { gripAt } from '../surfaceGrip'
import { DEFAULT_MOTOR } from './BrushDrivetrain'
import { wheelCylinderDimensions } from './WheelContact'
import { reactAt, supportingSurfaceVelocity, supportingVehicle } from './VehicleContact'

const MAX_CONTACTS = 64
const INV_SQRT2 = Math.SQRT1_2
/** Minimum `-(rayDir . normal)` required to treat a ray hit as entering the surface from outside. */
const MIN_ENTER_DOT = 0.08
/** Rim crawl speed (m/s) where omni-angle traction tapers smoothly without starving during lateral slide. */
const CRAWL_RIM_SPEED = 14.0
/** Angular-speed ceiling (rad/s) along the driven torque axis so vehicles plant cleanly upright without over-rolling. */
const MAX_RIGHTING_OMEGA = 3.2
/** Maximum penetration depth clamped per step for normal spring force (prevents crash launches). */
const MAX_SPRING_DEPTH = 0.35
/** Symplectic-Euler critically damped parameters: alpha <= 0.28, beta = 0.74 -> double root ~0.5. */
const BASE_ALPHA = 0.26
const MAX_ALPHA = 0.28
const BASE_BETA = 0.74
/** Low-gear crawler hub-motor pull multiple for omni-angle tread traction (strictly capped by Coulomb grip mu * fNormal). */
const OMNI_MOTOR_PULL = DEFAULT_MOTOR.pull * 2.8
/**
 * Minimum `dot(normal, chassisUp)` where ordinary downward suspension struts own a wheel contact
 * while omni-angle tire collision is enabled (~61 deg tilt). Beyond this angle the tire sidewall
 * (not the vertical strut) contacts the ground; handing oblique contacts cleanly to
 * `solveOmniTireContacts` prevents full-bump-stop vertical strut slams at `toi = 0` during rollover
 * and self-righting while leaving all upright driving (including steep 55 deg ramps) untouched.
 */
export const OMNI_SUSPENSION_HANDOFF = 0.54

/**
 * Effective `groundMin` shared by downward suspension and omni-angle tire contacts.
 * Only raises the handoff threshold while actively climbing from a side-lying omni-tire contact
 * (`sideClimbing`), so airborne/flip landings and upright driving keep the legacy strut angle.
 */
export function omniSuspensionGroundMin(legacyGroundMin: number, sideClimbing: boolean): number {
  return vehicleOmniTireCollision.value >= 0.5 && sideClimbing
    ? Math.max(legacyGroundMin, OMNI_SUSPENSION_HANDOFF)
    : legacyGroundMin
}

/** Live geometry of one wheel in chassis local frame (+X right, +Y up, -Z forward). */
export interface OmniTireWheel {
  /** Local hub position, metres. */
  lx: number
  ly: number
  lz: number
  /** Wheel side: -1 left, +1 right. */
  side: -1 | 1
  /** Current steering angle around chassis +Y, radians (+left). */
  steer: number
  /** Outer tire radius, metres. */
  radius: number
  /** Outer tire half-width, metres. */
  halfWidth: number
  /** True when ordinary downward suspension already grounded this wheel this step. */
  groundedBySuspension: boolean
}

export function createOmniTireWheels(count: number): OmniTireWheel[] {
  return Array.from({ length: count }, () => ({
    lx: 0, ly: 0, lz: 0, side: 1, steer: 0, radius: 0.5, halfWidth: 0.2, groundedBySuspension: false,
  }))
}

/** Input state for one physics step of omni-angle tire contact resolution. */
export interface OmniTireContext {
  world: RAPIER.World
  body: RAPIER.RigidBody
  rays: RayCaster
  terrain: Terrain
  /** Body world position (m). */
  px: number; py: number; pz: number
  /** Body rotation columns (local X, Y, Z axes in world space). */
  r00: number; r10: number; r20: number
  r01: number; r11: number; r21: number
  r02: number; r12: number; r22: number
  /** Body world centre of mass (m). */
  comX: number; comY: number; comZ: number
  /** Body world linear velocity (m/s) and angular velocity (rad/s). */
  vx: number; vy: number; vz: number
  avx: number; avy: number; avz: number
  /** Body mass and principal moments of inertia in body local frame. */
  mass: number
  ix: number; iy: number; iz: number
  /** Gravity magnitude (m/s^2, positive). */
  gravity: number
  /** Base tire friction coefficient (grip). */
  grip: number
  /** Fixed physics timestep (s). */
  dt: number
  /** Driver throttle command (-1..1, already past deadzone or 0). */
  throttle: number
  /** True while service brakes are held (disables active drive traction, keeps passive friction). */
  brakes: boolean
  /** True for AI bots (uses cheaper 2-ray omni probe set). */
  botDriven: boolean
  /** True when submerged in water or lava (suppresses tangential omni forces so liquid physics owns motion). */
  inLiquid: boolean
  /** Minimum `dot(normal, chassisUp)` that normal downward suspension owns as drivable ground. */
  groundMin: number
  /** Safe chassis-interior lateral half-extent (m) where inboard ray anchors stay inside the hull. */
  chassisSafeX: number
  /** Safe chassis-interior vertical Y (m, body local) inside the hull. */
  chassisSafeY: number
  /** Optional ray slot index to avoid clobbering caller ray slots (default 0). */
  raySlot?: number
  /** Number of active wheeled entries in `wheels`. */
  wheelCount: number
  /** Per-wheel live geometry array (length >= wheelCount). */
  wheels: readonly OmniTireWheel[]
  /**
   * When true, run the full 3D rounded-cylinder contact fan even while upright (`r11 > 0.55`)
   * whenever a wheel is not grounded by downward suspension, casting from a strut-top anchor
   * above each hub so non-sprung landing gear catches angled dunes, ridges, and cross-slopes
   * smoothly on the tire shoulder (#1365).
   */
  fullFanWhenUpright?: boolean
  /**
   * Local +Y offset (m) above `w.ly` for the upright strut-top anchor and centerline-wheel
   * (`|lx| < 0.05`) anchor so probes always start safely inside the strut/fuselage.
   */
  strutAnchorLiftY?: number
  /**
   * When true, wheels are free-rolling (no hub-motor drive) and upright drivable ground hits
   * (`r11 > 0.55 && ny > 0.35`) skip isotropic passive sliding drag so landing-gear rollout,
   * braking, and hover yaw stay owned by the directional rollout controller, while oblique or
   * side-lying contacts keep full passive sidewall Coulomb friction.
   */
  freeRolling?: boolean
  /** Optional per-vehicle stiffness scale applied on top of `vehicle.omniTireStiffness` (default 1). */
  stiffnessScale?: number
}

/** Per-wheel strongest omni-angle contact summary written in place when requested (zero allocations). */
export interface OmniWheelContact {
  target: RAPIER.RigidBody | null
  collider: RAPIER.Collider | null
  hit: boolean
  depth: number
  px: number; py: number; pz: number
  nx: number; ny: number; nz: number
  normalForce: number
}

export function createOmniWheelContacts(count: number): OmniWheelContact[] {
  return Array.from({ length: count }, () => ({
    target: null, collider: null, hit: false, depth: 0, px: 0, py: 0, pz: 0, nx: 0, ny: 1, nz: 0, normalForce: 0,
  }))
}

/** Aggregated world-space force/torque output populated in place (zero allocations). */
export interface OmniTireResult {
  fx: number; fy: number; fz: number
  tx: number; ty: number; tz: number
  /** Number of active omni-angle tire contacts resolved this step. */
  contacts: number
  /** Number of distinct wheels with at least one active omni-angle contact this step. */
  activeWheels: number
  /** Total driven tangential traction magnitude applied across biting omni contacts (force units). */
  drivenBite: number
  /** Maximum penetration depth observed across active omni contacts (m). */
  maxDepth: number
  /** Optional per-wheel contact summary array (length >= wheelCount), populated in place if set. */
  wheelContacts?: readonly OmniWheelContact[]
}

export function createOmniTireResult(): OmniTireResult {
  return { fx: 0, fy: 0, fz: 0, tx: 0, ty: 0, tz: 0, contacts: 0, activeWheels: 0, drivenBite: 0, maxDepth: 0 }
}

/** Pre-allocated flat SOA contact buffer (zero per-step allocations). */
const cTarget = new Array<RAPIER.RigidBody | null>(MAX_CONTACTS)
const cCollider = new Array<RAPIER.Collider | null>(MAX_CONTACTS)
const OMNI_SURFACE_PT = { x: 0, y: 0, z: 0 }
const OMNI_SURFACE_VEL = { x: 0, y: 0, z: 0 }
const cWheel = new Int32Array(MAX_CONTACTS)
const cPx = new Float64Array(MAX_CONTACTS)
const cPy = new Float64Array(MAX_CONTACTS)
const cPz = new Float64Array(MAX_CONTACTS)
const cNx = new Float64Array(MAX_CONTACTS)
const cNy = new Float64Array(MAX_CONTACTS)
const cNz = new Float64Array(MAX_CONTACTS)
const cDepth = new Float64Array(MAX_CONTACTS)
const cHx = new Float64Array(MAX_CONTACTS)
const cHy = new Float64Array(MAX_CONTACTS)
const cHz = new Float64Array(MAX_CONTACTS)
const cTx = new Float64Array(MAX_CONTACTS)
const cTy = new Float64Array(MAX_CONTACTS)
const cTz = new Float64Array(MAX_CONTACTS)
const cSax = new Float64Array(MAX_CONTACTS)
const cSay = new Float64Array(MAX_CONTACTS)
const cSaz = new Float64Array(MAX_CONTACTS)
const cRadius = new Float64Array(MAX_CONTACTS)
const cRx = new Float64Array(MAX_CONTACTS)
const cRy = new Float64Array(MAX_CONTACTS)
const cRz = new Float64Array(MAX_CONTACTS)
const cLrx = new Float64Array(MAX_CONTACTS)
const cLry = new Float64Array(MAX_CONTACTS)
const cLrz = new Float64Array(MAX_CONTACTS)
const cILrx = new Float64Array(MAX_CONTACTS)
const cILry = new Float64Array(MAX_CONTACTS)
const cILrz = new Float64Array(MAX_CONTACTS)
const cNormalForce = new Float64Array(MAX_CONTACTS)
const cMEff = new Float64Array(MAX_CONTACTS)
const cDriveDx = new Float64Array(MAX_CONTACTS)
const cDriveDy = new Float64Array(MAX_CONTACTS)
const cDriveDz = new Float64Array(MAX_CONTACTS)
const cHasDrive = new Uint8Array(MAX_CONTACTS)
const wDriveNormalSum = new Float64Array(16)
const wActiveFlag = new Uint8Array(16)

// Scratch objects reused per probe (never exported).
const RAY_ORIGIN = { x: 0, y: 0, z: 0 }
const RAY_DIR = { x: 0, y: 0, z: 0 }
const CYL_DIMS = { coreHalfHeight: 0, coreRadius: 0, bevel: 0 }
// Up to 7 target endpoints per wheel in world space (probes 0..5 + dynamic slope-normal support probe).
const tX = new Float64Array(7)
const tY = new Float64Array(7)
const tZ = new Float64Array(7)

/** Exact supporting point on a RoundCylinder(cH, cR, b) furthest along unit direction (dx, dy, dz). */
function roundCylinderSupport(
  hx: number, hy: number, hz: number,
  ax: number, ay: number, az: number,
  cH: number, cR: number, b: number,
  dx: number, dy: number, dz: number,
  idx: number,
): void {
  const dA = dx * ax + dy * ay + dz * az
  const dPx = dx - dA * ax
  const dPy = dy - dA * ay
  const dPz = dz - dA * az
  const dPLen = Math.hypot(dPx, dPy, dPz)
  const aSign = dA >= 0 ? 1 : -1
  const invDP = dPLen > 1e-4 ? cR / dPLen : 0
  tX[idx] = hx + aSign * cH * ax + dPx * invDP + b * dx
  tY[idx] = hy + aSign * cH * ay + dPy * invDP + b * dy
  tZ[idx] = hz + aSign * cH * az + dPz * invDP + b * dz
}

/**
 * Resolve omni-angle tire-to-terrain collision and spinning-tread rotational torque for one step.
 * Writes total world-space force `(fx, fy, fz)` and torque `(tx, ty, tz)` about CoM into `out`.
 */
export function solveOmniTireContacts(ctx: OmniTireContext, out: OmniTireResult): OmniTireResult {
  out.fx = 0; out.fy = 0; out.fz = 0
  out.tx = 0; out.ty = 0; out.tz = 0
  out.contacts = 0; out.activeWheels = 0; out.drivenBite = 0; out.maxDepth = 0
  const wheelSummary = out.wheelContacts
  if (wheelSummary) {
    for (let i = 0; i < wheelSummary.length; i++) {
      const ws = wheelSummary[i]
      ws.target = null; ws.collider = null; ws.hit = false; ws.depth = 0; ws.normalForce = 0
    }
  }

  if (vehicleOmniTireCollision.value < 0.5) return out
  const dt = ctx.dt
  const mass = ctx.mass
  const wheelCount = Math.min(ctx.wheelCount, 16)
  if (!(dt > 0 && Number.isFinite(dt)) || !(mass > 0 && Number.isFinite(mass)) || wheelCount <= 0) return out

  const flags = RAPIER.QueryFilterFlags.EXCLUDE_SENSORS
  const slot = ctx.raySlot ?? 0
  const {
    world, body, rays, terrain,
    px, py, pz,
    r00, r10, r20, r01, r11, r21, r02, r12, r22,
    comX, comY, comZ,
    vx, vy, vz, avx, avy, avz,
    groundMin, chassisSafeX,
  } = ctx

  const uprightMode = r11 > 0.55
  const fullUpright = ctx.fullFanWhenUpright === true
  const freeRolling = ctx.freeRolling === true
  let count = 0
  for (let i = 0; i < wheelCount; i++) {
    wDriveNormalSum[i] = 0
    wActiveFlag[i] = 0
  }

  // Pass 1: Collect physical tire-surface contacts across all wheels.
  for (let i = 0; i < wheelCount && count < MAX_CONTACTS; i++) {
    const w = ctx.wheels[i]
    const radius = w.radius
    const hw = w.halfWidth
    if (!(radius > 0.05 && Number.isFinite(radius)) || !(hw > 0.02 && Number.isFinite(hw))) continue

    // World hub position H.
    const hx = px + r00 * w.lx + r01 * w.ly + r02 * w.lz
    const hy = py + r10 * w.lx + r11 * w.ly + r12 * w.lz
    const hz = pz + r20 * w.lx + r21 * w.ly + r22 * w.lz

    // Steered wheel basis in world space:
    //   ws = steered +X (right), wf = steered -Z (forward), u = chassis +Y (up)
    //   aOut = outward axle (`sideSign * ws`), spinAxis = `-ws` (right-hand axis for forward spin)
    const cy = Math.cos(w.steer), sy = Math.sin(w.steer)
    const wsx = r00 * cy - r02 * sy
    const wsy = r10 * cy - r12 * sy
    const wsz = r20 * cy - r22 * sy
    const wfx = -(r02 * cy + r00 * sy)
    const wfy = -(r12 * cy + r10 * sy)
    const wfz = -(r22 * cy + r20 * sy)
    const centerWheel = Math.abs(w.lx) < 0.05
    // A centerline nose wheel has symmetric left/right sidewalls: when side-lying, point its
    // sidewall probes toward the downward side of its axle.
    const sideSign = centerWheel && !uprightMode && wsy > 0 ? -1 : w.side
    const ax = sideSign * wsx, ay = sideSign * wsy, az = sideSign * wsz
    const sax = -wsx, say = -wsy, saz = -wsz

    // Fast path during normal upright driving (whether grounded or mid-jump/drop landing):
    // floor contacts (`normal . up >= groundMin`) belong strictly to downward suspension so
    // high-speed landings, slides, and bumps stay bit-for-bit untouched. Cast only a single short
    // outward sidewall ray from hub H to catch vertical cliff/boulder scrapes (`normal . up < groundMin`).
    if (uprightMode && (!fullUpright || w.groundedBySuspension)) {
      RAY_ORIGIN.x = hx; RAY_ORIGIN.y = hy; RAY_ORIGIN.z = hz
      RAY_DIR.x = ax; RAY_DIR.y = ay; RAY_DIR.z = az
      const hit = rays.cast(world, RAY_ORIGIN, RAY_DIR, hw, true, flags, WHEEL_GROUND_GROUPS, body, slot)
      if (!hit) continue
      const nx = hit.normal.x, ny = hit.normal.y, nz = hit.normal.z
      if (nx * r01 + ny * r11 + nz * r21 >= groundMin) continue
      const into = -(ax * nx + ay * ny + az * nz)
      if (into < MIN_ENTER_DOT) continue
      const depth = (hw - hit.timeOfImpact) * into
      if (depth <= 1e-5) continue
      const toi = hit.timeOfImpact
      cCollider[count] = hit.collider
      cTarget[count] = supportingVehicle(hit.collider)
      cWheel[count] = i
      cPx[count] = hx + ax * toi; cPy[count] = hy + ay * toi; cPz[count] = hz + az * toi
      cNx[count] = nx; cNy[count] = ny; cNz[count] = nz
      cDepth[count] = depth
      cHx[count] = hx; cHy[count] = hy; cHz[count] = hz
      cTx[count] = hx + ax * hw; cTy[count] = hy + ay * hw; cTz[count] = hz + az * hw
      cSax[count] = sax; cSay[count] = say; cSaz[count] = saz
      cRadius[count] = radius
      wActiveFlag[i] = 1
      count++
      continue
    }

    const uprightStrutFan = uprightMode && fullUpright && !w.groundedBySuspension
    const anchorLift = Math.max(radius * 1.15, ctx.strutAnchorLiftY ?? radius * 1.35)
    // Upright landing-gear fan casts from the strut-top anchor `(w.lx, w.ly + anchorLift, w.lz)`
    // straight above the hub so both upslope and downslope cross-slopes enter cleanly (`into > 0.7`).
    // Side-lying/oblique poses cast straight inboard along the axle line `(inX, w.ly, w.lz)` (or
    // above the hub for a centerline nose wheel) so rays stay inside the tire radius and out of terrain.
    const inX = uprightStrutFan || centerWheel ? w.lx : w.side * Math.min(Math.abs(w.lx) * 0.45, chassisSafeX)
    const inY = uprightStrutFan || centerWheel ? w.ly + anchorLift : w.ly
    const inZ = w.lz
    const ix = px + r00 * inX + r01 * inY + r02 * inZ
    const iy = py + r10 * inX + r11 * inY + r12 * inZ
    const iz = pz + r20 * inX + r21 * inY + r22 * inZ

    wheelCylinderDimensions(radius, hw, CYL_DIMS)
    const cH = CYL_DIMS.coreHalfHeight
    const cR = CYL_DIMS.coreRadius
    const b = CYL_DIMS.bevel
    const bDiag = b * INV_SQRT2
    const shA = cH + bDiag
    const shR = cR + bDiag

    let probeCount = 0
    if (uprightStrutFan) {
      // Probe 0: Bottom tread center (-U) for level ground and shallow slopes.
      tX[probeCount] = hx - r01 * radius
      tY[probeCount] = hy - r11 * radius
      tZ[probeCount] = hz - r21 * radius
      probeCount++

      // Probe 1: Front-lower 45 deg tread shoulder (+F, -U) for angled upslope dunes and ridges.
      const rDiag = radius * INV_SQRT2
      tX[probeCount] = hx + (wfx - r01) * rDiag
      tY[probeCount] = hy + (wfy - r11) * rDiag
      tZ[probeCount] = hz + (wfz - r21) * rDiag
      probeCount++

      if (!ctx.botDriven) {
        // Probe 2: Rear-lower 45 deg tread shoulder (-F, -U) for tail-first or downslope touchdowns.
        tX[probeCount] = hx + (-wfx - r01) * rDiag
        tY[probeCount] = hy + (-wfy - r11) * rDiag
        tZ[probeCount] = hz + (-wfz - r21) * rDiag
        probeCount++

        // Probe 3: Outer-lower beveled shoulder (+A, -U) for cross-slope touchdowns.
        tX[probeCount] = hx + ax * shA - r01 * shR
        tY[probeCount] = hy + ay * shA - r11 * shR
        tZ[probeCount] = hz + az * shA - r21 * shR
        probeCount++

        // Probe 4: Inner-lower beveled shoulder (-A, -U) for symmetric cross-slopes & nose wheel.
        tX[probeCount] = hx - ax * shA - r01 * shR
        tY[probeCount] = hy - ay * shA - r11 * shR
        tZ[probeCount] = hz - az * shA - r21 * shR
        probeCount++
      }
    } else {
      // Probe 0: Outer sidewall center (exact flat outer face at +hw along axle).
      tX[probeCount] = hx + ax * hw
      tY[probeCount] = hy + ay * hw
      tZ[probeCount] = hz + az * hw
      probeCount++

      if (!ctx.botDriven) {
        // Probe 1: Outer shoulder front (+F) — primary biting edge when steered into ground.
        tX[probeCount] = hx + ax * shA + wfx * shR
        tY[probeCount] = hy + ay * shA + wfy * shR
        tZ[probeCount] = hz + az * shA + wfz * shR
        probeCount++

        // Probe 2: Outer shoulder rear (-F) — primary biting edge when steered away or reversing.
        tX[probeCount] = hx + ax * shA - wfx * shR
        tY[probeCount] = hy + ay * shA - wfy * shR
        tZ[probeCount] = hz + az * shA - wfz * shR
        probeCount++

        // Probe 3: Outer shoulder top (+U) — catches rolling past 90 deg / inverted roof poses.
        tX[probeCount] = hx + ax * shA + r01 * shR
        tY[probeCount] = hy + ay * shA + r11 * shR
        tZ[probeCount] = hz + az * shA + r21 * shR
        probeCount++

        // Probe 4: Outer shoulder bottom (-U) — catches 60-90 deg transition once suspension releases.
        if (!w.groundedBySuspension) {
          tX[probeCount] = hx + ax * shA - r01 * shR
          tY[probeCount] = hy + ay * shA - r11 * shR
          tZ[probeCount] = hz + az * shA - r21 * shR
          probeCount++
        }
      }
    }

    // Probe 5: Exact analytical world-lowest support point on the RoundCylinder for D = (0, -1, 0).
    // Automatically tracks the lowest beveled shoulder edge at any roll, pitch, or steer angle,
    // as well as the top tread crown when inverted 180 deg.
    if (!w.groundedBySuspension || !uprightMode) {
      roundCylinderSupport(hx, hy, hz, ax, ay, az, cH, cR, b, 0, -1, 0, probeCount)
      const lxLow = tX[probeCount], lyLow = tY[probeCount], lzLow = tZ[probeCount]
      const dupSq = (radius * 0.14) * (radius * 0.14)
      let dup = false
      for (let k = 0; k < probeCount; k++) {
        const dx = lxLow - tX[k], dy = lyLow - tY[k], dz = lzLow - tZ[k]
        if (dx * dx + dy * dy + dz * dz < dupSq) { dup = true; break }
      }
      if (!dup) probeCount++
    }

    const maxRad = uprightStrutFan || centerWheel ? Math.max(radius + 0.12, anchorLift + 0.06) : radius + 0.12
    const maxRadSq = maxRad * maxRad
    const minAx = uprightStrutFan ? -(hw + 0.08) : -(hw + 0.55)
    const maxAx = hw + 0.08
    let addedSlopeSupport = false
    for (let k = 0; k < probeCount && count < MAX_CONTACTS; k++) {
      const dx = tX[k] - ix, dy = tY[k] - iy, dz = tZ[k] - iz
      const len = Math.hypot(dx, dy, dz)
      if (len < 1e-4) continue
      const invLen = 1 / len
      const dirX = dx * invLen, dirY = dy * invLen, dirZ = dz * invLen
      RAY_ORIGIN.x = ix; RAY_ORIGIN.y = iy; RAY_ORIGIN.z = iz
      RAY_DIR.x = dirX; RAY_DIR.y = dirY; RAY_DIR.z = dirZ
      const hit = rays.cast(world, RAY_ORIGIN, RAY_DIR, len, true, flags, WHEEL_GROUND_GROUPS, body, slot)
      if (!hit) continue
      const nx = hit.normal.x, ny = hit.normal.y, nz = hit.normal.z
      if (w.groundedBySuspension && (nx * r01 + ny * r11 + nz * r21 >= groundMin)) continue
      const into = -(dirX * nx + dirY * ny + dirZ * nz)
      if (into < MIN_ENTER_DOT) continue
      const depth = (len - hit.timeOfImpact) * into
      if (depth <= 1e-5) continue

      const toi = hit.timeOfImpact
      const qx = ix + dirX * toi, qy = iy + dirY * toi, qz = iz + dirZ * toi
      // Reject hits deep inboard near the chassis center that are outside the tire's footprint.
      const relX = qx - hx, relY = qy - hy, relZ = qz - hz
      const hitAx = relX * ax + relY * ay + relZ * az
      if (hitAx < minAx || hitAx > maxAx) continue
      const hitRadSq = relX * relX + relY * relY + relZ * relZ - hitAx * hitAx
      if (hitRadSq > maxRadSq) continue

      cCollider[count] = hit.collider
      cTarget[count] = supportingVehicle(hit.collider)
      cWheel[count] = i
      cPx[count] = qx; cPy[count] = qy; cPz[count] = qz
      cNx[count] = nx; cNy[count] = ny; cNz[count] = nz
      cDepth[count] = depth
      cHx[count] = hx; cHy[count] = hy; cHz[count] = hz
      cTx[count] = tX[k]; cTy[count] = tY[k]; cTz[count] = tZ[k]
      cSax[count] = sax; cSay[count] = say; cSaz[count] = saz
      cRadius[count] = radius
      wActiveFlag[i] = 1
      count++

      // If this contact is on a tilted slope or cliff face (`ny < 0.985`), queue the exact
      // analytical RoundCylinder support point along `-normal` so tilted surfaces never slip
      // into the gap between discrete shoulder probes.
      if (!addedSlopeSupport && !ctx.botDriven && ny < 0.985 && probeCount < 7) {
        addedSlopeSupport = true
        roundCylinderSupport(hx, hy, hz, ax, ay, az, cH, cR, b, -nx, -ny, -nz, probeCount)
        const sx0 = tX[probeCount], sy0 = tY[probeCount], sz0 = tZ[probeCount]
        const dupSq = (radius * 0.14) * (radius * 0.14)
        let dup = false
        for (let m = 0; m < probeCount; m++) {
          const ddx = sx0 - tX[m], ddy = sy0 - tY[m], ddz = sz0 - tZ[m]
          if (ddx * ddx + ddy * ddy + ddz * ddz < dupSq) { dup = true; break }
        }
        if (!dup) probeCount++
      }
    }
  }

  if (count === 0) return out

  // Pass 2: Precompute CoM levers and local-frame angular compliance vectors for Jacobi Delassus.
  const invMass = 1 / mass
  const invIx = ctx.ix > 1e-5 ? 1 / ctx.ix : 0
  const invIy = ctx.iy > 1e-5 ? 1 / ctx.iy : 0
  const invIz = ctx.iz > 1e-5 ? 1 / ctx.iz : 0
  for (let c = 0; c < count; c++) {
    const rx = cPx[c] - comX, ry = cPy[c] - comY, rz = cPz[c] - comZ
    cRx[c] = rx; cRy[c] = ry; cRz[c] = rz
    const nx = cNx[c], ny = cNy[c], nz = cNz[c]
    const rnx = ry * nz - rz * ny
    const rny = rz * nx - rx * nz
    const rnz = rx * ny - ry * nx
    // Rotate angular lever into body local frame where principal inertia is diagonal.
    const lrx = r00 * rnx + r10 * rny + r20 * rnz
    const lry = r01 * rnx + r11 * rny + r21 * rnz
    const lrz = r02 * rnx + r12 * rny + r22 * rnz
    cLrx[c] = lrx; cLry[c] = lry; cLrz[c] = lrz
    cILrx[c] = lrx * invIx; cILry[c] = lry * invIy; cILrz[c] = lrz * invIz
  }

  const stiffScale = ctx.stiffnessScale !== undefined && Number.isFinite(ctx.stiffnessScale) ? ctx.stiffnessScale : 1
  const stiffMul = Math.max(0.4, Math.min(2.0, (Number.isFinite(vehicleOmniTireStiffness.value) ? vehicleOmniTireStiffness.value : 1) * stiffScale))
  const alpha = Math.min(MAX_ALPHA, BASE_ALPHA * stiffMul)
  const cScale = BASE_BETA / dt
  const baumgarteRate = alpha / (BASE_BETA * dt)
  const gRef = Math.max(2.5, Number.isFinite(ctx.gravity) ? ctx.gravity : 9.81)
  // Cap position-correction separation speed (Baumgarte velocity clamp) so rapid steering sweeps
  // into the ground lift heavy tires smoothly onto the surface instead of vaulting the chassis
  // into the air, while impact arrest (`-vN` when approaching) remains completely uncapped.
  const maxCorrSpeed = Math.max(0.70, 0.075 * gRef) * Math.sqrt(stiffMul)
  const weightCap = mass * gRef * 4

  // Pass 3: Solve coupled normal support forces and precompute per-contact tread drive direction
  // so 100% of each wheel's motor pull allocates across contacts with real tread radius arm.
  const torqueGain = Math.max(0, Math.min(2.5, Number.isFinite(vehicleOmniTireTorque.value) ? vehicleOmniTireTorque.value : 1))
  const throttleCmd = !freeRolling && !ctx.brakes && !ctx.inLiquid && torqueGain > 0 && Math.abs(ctx.throttle) > 0.05 ? ctx.throttle : 0
  let maxDepth = 0
  for (let c = 0; c < count; c++) {
    const nx = cNx[c], ny = cNy[c], nz = cNz[c]
    const lrx = cLrx[c], lry = cLry[c], lrz = cLrz[c]
    const target = cTarget[c]
    const invTargetMass = target?.invMass() ?? 0
    let gSum = 0
    for (let k = 0; k < count; k++) {
      const nDot = nx * cNx[k] + ny * cNy[k] + nz * cNz[k]
      const sharedMass = target && target === cTarget[k] ? invTargetMass : 0
      const gck = nDot * (invMass + sharedMass) + lrx * cILrx[k] + lry * cILry[k] + lrz * cILrz[k]
      if (gck > 0) gSum += gck
    }
    const mEff = gSum > 1e-8 ? 1 / gSum : 0
    cMEff[c] = mEff

    const rx = cRx[c], ry = cRy[c], rz = cRz[c]
    OMNI_SURFACE_PT.x = cPx[c]; OMNI_SURFACE_PT.y = cPy[c]; OMNI_SURFACE_PT.z = cPz[c]
    const hasSurface = supportingSurfaceVelocity(cCollider[c], OMNI_SURFACE_PT, OMNI_SURFACE_VEL, target)
    const pvx = vx + avy * rz - avz * ry - (hasSurface ? OMNI_SURFACE_VEL.x : 0)
    const pvy = vy + avz * rx - avx * rz - (hasSurface ? OMNI_SURFACE_VEL.y : 0)
    const pvz = vz + avx * ry - avy * rx - (hasSurface ? OMNI_SURFACE_VEL.z : 0)
    const vN = pvx * nx + pvy * ny + pvz * nz
    const depth = cDepth[c]
    if (depth > maxDepth) maxDepth = depth

    const pen = depth < MAX_SPRING_DEPTH ? depth : MAX_SPRING_DEPTH
    const vTarget = Math.min(maxCorrSpeed, baumgarteRate * pen)
    const rawN = mEff * cScale * (vTarget - vN)
    const maxN = mEff * cScale * (maxCorrSpeed + 0.85 * Math.max(0, -vN)) + weightCap
    const fNormal = rawN > 0 ? (rawN < maxN ? rawN : maxN) : 0
    cNormalForce[c] = fNormal
    cHasDrive[c] = 0

    if (wheelSummary) {
      const wi = cWheel[c]
      if (wi >= 0 && wi < wheelSummary.length) {
        const ws = wheelSummary[wi]
        ws.normalForce += fNormal
        if (!ws.hit || depth > ws.depth) {
          ws.target = target
          ws.collider = cCollider[c]
          ws.hit = true
          ws.depth = depth
          ws.px = cPx[c]; ws.py = cPy[c]; ws.pz = cPz[c]
          ws.nx = nx; ws.ny = ny; ws.nz = nz
        }
      }
    }

    if (fNormal > 0 && throttleCmd !== 0) {
      // Spinning tread velocity at exact tire rim point T: `tSpin = spinAxis x (T - H)`,
      // projected onto the terrain contact plane (avoids ray-angle skew into spurious +Z thrust).
      const ux = cTx[c] - cHx[c], uy = cTy[c] - cHy[c], uz = cTz[c] - cHz[c]
      const sax = cSax[c], say = cSay[c], saz = cSaz[c]
      const tsx = say * uz - saz * uy
      const tsy = saz * ux - sax * uz
      const tsz = sax * uy - say * ux
      const tsDotN = tsx * nx + tsy * ny + tsz * nz
      const tpx = tsx - tsDotN * nx
      const tpy = tsy - tsDotN * ny
      const tpz = tsz - tsDotN * nz
      const tpLen = Math.hypot(tpx, tpy, tpz)
      if (tpLen > cRadius[c] * 0.08) {
        const signT = throttleCmd > 0 ? -1 : 1
        const invTp = signT / tpLen
        cDriveDx[c] = tpx * invTp
        cDriveDy[c] = tpy * invTp
        cDriveDz[c] = tpz * invTp
        cHasDrive[c] = 1
        wDriveNormalSum[cWheel[c]] += fNormal
      }
    }
  }

  // Pass 4: Apply normal forces + passive Coulomb friction + active spinning-tread traction (`r x F`).
  const share = mass / wheelCount
  const wheelMotorBudget = Math.abs(throttleCmd) * OMNI_MOTOR_PULL * share * gRef * torqueGain
  const baseGrip = Math.max(0, Number.isFinite(ctx.grip) ? ctx.grip : 1)

  let fx = 0, fy = 0, fz = 0, tx = 0, ty = 0, tz = 0
  let drivenBite = 0

  for (let c = 0; c < count; c++) {
    const fN = cNormalForce[c]
    const target = cTarget[c]
    const collider = cCollider[c]
    cTarget[c] = null
    cCollider[c] = null
    if (!(fN > 0)) continue

    const nx = cNx[c], ny = cNy[c], nz = cNz[c]
    const rx = cRx[c], ry = cRy[c], rz = cRz[c]
    let cfx = nx * fN
    let cfy = ny * fN
    let cfz = nz * fN

    if (!ctx.inLiquid && !(freeRolling && uprightMode && ny > 0.35)) {
      OMNI_SURFACE_PT.x = cPx[c]; OMNI_SURFACE_PT.y = cPy[c]; OMNI_SURFACE_PT.z = cPz[c]
      const hasSurface = supportingSurfaceVelocity(collider, OMNI_SURFACE_PT, OMNI_SURFACE_VEL, target)
      const pvx = vx + avy * rz - avz * ry - (hasSurface ? OMNI_SURFACE_VEL.x : 0)
      const pvy = vy + avz * rx - avx * rz - (hasSurface ? OMNI_SURFACE_VEL.y : 0)
      const pvz = vz + avx * ry - avy * rx - (hasSurface ? OMNI_SURFACE_VEL.z : 0)
      const vN = pvx * nx + pvy * ny + pvz * nz
      const vtx = pvx - vN * nx
      const vty = pvy - vN * ny
      const vtz = pvz - vN * nz

      const mu = baseGrip * gripAt(terrain, cPx[c], cPz[c], cPy[c])
      const fCap = mu * fN
      const mTang = cMEff[c] * 0.72

      if (fCap > 1e-6) {
        if (cHasDrive[c]) {
          const dx = cDriveDx[c], dy = cDriveDy[c], dz = cDriveDz[c]
          const vAlong = vtx * dx + vty * dy + vtz * dz
          const slipScale = Math.max(0, Math.min(1, (CRAWL_RIM_SPEED - vAlong) / CRAWL_RIM_SPEED))
          // Smooth angular-rate taper along this contact's `r x d` torque axis so righting stays weighty and never over-rolls.
          const rdx = ry * dz - rz * dy, rdy = rz * dx - rx * dz, rdz = rx * dy - ry * dx
          const rdLen = Math.hypot(rdx, rdy, rdz)
          const spinAlong = rdLen > 1e-4 ? (avx * rdx + avy * rdy + avz * rdz) / rdLen : 0
          const rateScale = Math.max(0, Math.min(1, (MAX_RIGHTING_OMEGA - spinAlong) / MAX_RIGHTING_OMEGA))
          const wSum = wDriveNormalSum[cWheel[c]]
          const loadShare = wSum > 1e-6 ? fN / wSum : 1
          const fDrive = Math.min(wheelMotorBudget * loadShare * slipScale * rateScale, fCap)

          // Lateral resistance perpendicular to drive direction prevents skating while climbing.
          const vpx = vtx - vAlong * dx
          const vpy = vty - vAlong * dy
          const vpz = vtz - vAlong * dz
          const kPerp = (0.45 / dt) * mTang
          let lfx = -vpx * kPerp
          let lfy = -vpy * kPerp
          let lfz = -vpz * kPerp
          const maxPerp = Math.sqrt(Math.max(0, fCap * fCap - fDrive * fDrive))
          const perpMag = Math.hypot(lfx, lfy, lfz)
          if (perpMag > maxPerp && perpMag > 1e-8) {
            const s = maxPerp / perpMag
            lfx *= s; lfy *= s; lfz *= s
          }

          cfx += dx * fDrive + lfx
          cfy += dy * fDrive + lfy
          cfz += dz * fDrive + lfz
          drivenBite += fDrive
        } else {
          // Passive static/sliding sidewall friction opposing contact-plane slip.
          const kFric = (0.55 / dt) * mTang
          let ftx = -vtx * kFric
          let fty = -vty * kFric
          let ftz = -vtz * kFric
          const ftMag = Math.hypot(ftx, fty, ftz)
          if (ftMag > fCap && ftMag > 1e-8) {
            const s = fCap / ftMag
            ftx *= s; fty *= s; ftz *= s
          }
          cfx += ftx; cfy += fty; cfz += ftz
        }
      }
    }

    if (Number.isFinite(cfx + cfy + cfz)) {
      if (target) reactAt(target, { x: cPx[c], y: cPy[c], z: cPz[c] }, cfx, cfy, cfz, dt)
      fx += cfx; fy += cfy; fz += cfz
      tx += ry * cfz - rz * cfy
      ty += rz * cfx - rx * cfz
      tz += rx * cfy - ry * cfx
    }
  }

  let activeWheels = 0
  for (let i = 0; i < wheelCount; i++) if (wActiveFlag[i]) activeWheels++

  out.fx = Number.isFinite(fx) ? fx : 0
  out.fy = Number.isFinite(fy) ? fy : 0
  out.fz = Number.isFinite(fz) ? fz : 0
  out.tx = Number.isFinite(tx) ? tx : 0
  out.ty = Number.isFinite(ty) ? ty : 0
  out.tz = Number.isFinite(tz) ? tz : 0
  out.contacts = count
  out.activeWheels = activeWheels
  out.drivenBite = drivenBite
  out.maxDepth = maxDepth
  return out
}
