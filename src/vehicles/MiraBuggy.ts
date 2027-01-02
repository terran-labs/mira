import type { VehicleSurfaceResponse } from './wetBounce'
import { BUGGY_HULL as HULL, BUGGY_NOSE, SKID_LIP, SKID_ROCKER } from './buggyHull'
import { sampleBodyHeadlight } from './effects/headlights'
import { headlightLevel } from '../world/headlightDaylight'
/**
 * The Mira buggy (kinds 'buggy' and 'buggy-syn3h', the default), ported from the Syn3h Unity
 * client: `_Actors/Packages/Buggy/Components/Scripts/VhiclBuggy.cs` (cited "VB NNN"), with the
 * shared behaviour of `_Core/Scripts/Vhicl.cs` ("Vhicl NNN") and `VhiclMe.cs` ("Me NNN"), and
 * the serialized values of `_Actors/terra.buggy.prefab` ("prefab").
 *
 * Mira grew out of the Mars Explorer buggy (see ClassicBuggy.ts) but is a different machine:
 * 0.5 m wheels on a 2.6 x 2.6 m footprint, smoothed input, friction 13, softer shocks, a lerped
 * wing state, brakes that only bite when the wheels are loaded, auto brake at rest, and a
 * dedicated low friction skid plate instead of friction switching.
 *
 * Unity semantics (forces, drag, ForceMode, euler angles, handedness) live in unityBody.ts.
 */
import * as THREE from 'three/webgpu'
import {
  buggyAirGyroPitch, buggyAirGyroRoll, buggyAirMaxSteer, buggyAirRoll, buggyBumpDamp, buggyRoughGroundAssist, buggySpringRate, buggyTravel, worldAtmosphere,
} from '../../shared/params'
import { buggyCornerDownforce } from '../../shared/previewParams'
import { seaLevel } from '../world/seaLevel'
import { BUGGY_EYE } from '../core/chaseStand'
import { levelNumber, qualityLevel, resolvedQualityProfile } from '../core/quality'
import type { Game } from '../core/Game'
import { GROUP_TERRAIN, GROUP_VEHICLE, GROUP_WHEEL, RAPIER, WHEEL_CLIMB_GROUPS, WHEEL_GROUND_GROUPS, bankedSurfaces, groups, loopSurfaces } from '../core/physics'
import type { Terrain } from '../world/Terrain'
import {
  buggyBumpStop, buggyCG, buggyCoastDrag, buggyDownforce, buggyFin, buggyFinAir, buggyFlightAgility, buggyFlightDrag, buggyFlightLooPower, buggyFlightModel, buggyFlightSlip, buggyFrontBrakeBias, buggyGrip,
  buggyGripFade, buggyIdleHold, buggyNextGen, buggyPower, buggyRebound, buggyRegen, buggyRideHeight, buggyRearSteerFast, buggyShocks, buggySideGrip, buggySideHold, buggySlide, buggySpeed, buggyStability, buggyStallPitch, buggySteerFollow, buggySteerLimit, buggySteerOverride, buggyFollowSmoothing, buggyFollowMax, buggyHandbrakeGrip, buggyHandbrakeStop, buggyHandbrakeEase, buggyCreepSpeed, buggyCreepSteerScale,
  buggyTraction, buggyTyreSize, buggyRoofGrip, buggyBodyGrip, buggySelfRightSpeed, buggySelfRightSpin,
} from './buggyParams'
import { applyLava, floatPoints, inHullBand, lavaThickness, liquidKind } from './lava'
import { hasWaterContact, waterSinking } from './buoyancy'
import { gripAt } from './surfaceGrip'
import { unwindFollow, type FollowUnwindInput, type FollowUnwindOut } from './buggyCounterSteer'
import { mountSkin } from './skins/mountSkin'
import type { BuggySkin } from './skins/BuggySkin'
import { WheelRenderSupport } from './skins/wheelRenderSupport'
import { type MotorDriveInput, type MotorLoadInput, motorDrive, motorLoad, motorSparkLoad, smoothEffort, smoothSparks, sparkLevel } from './skins/motorDrive'
import { DEG, UnityBody, lerp, signedAngle, unityEulerAngles } from './unityBody'
import { Vehicle, type WaterWheel, type WheelEffect, createWaterWheels, createWheelEffects } from './Vehicle'
import { RayCaster, ShapeCaster } from './rayCast'
import { zorbMorph } from './zorb'
import {
  AIR_GYRO_GRACE, AIR_ROLL_CLEARANCE_HI, AIR_ROLL_CLEARANCE_LO, airborneGyro, armedAirInput, brushForce, createAirGyroState, frictionCircle, lateralPriorityBrake, resetAirGyroState, stepAirArming, stepAirGyroState,
  type AirArmInput, type AirGyroInput, type AirGyroOut, type AirGyroState, type BrakeSteerOut,
} from './chassis/BrushDrivetrain'
import { finStability, type FinOut, type FinState, type FinTune } from './chassis/ChassisStability'
import { DEFAULT_WHEEL_STEER_SMOOTH, smoothWheelSteer } from './chassis/SteeringRig'
import { BrakeSpinState, type SpinTyreOut } from './chassis/BrakeSpin'
import { DriftTrialState, driftForceProbe } from './chassis/DriftTrial'
import { ContactNormalSmoother, castWheelGround, castWheelVolume, createWheelVolumeHit, type WheelVolumeQuery } from './chassis/WheelContact'
import { addWheelSurface, reactAt, supportingVehicle, vehicleLoad } from './chassis/VehicleContact'
import { OMNI_SUSPENSION_HANDOFF, createOmniTireResult, createOmniTireWheels, omniSuspensionGroundMin, solveOmniTireContacts, type OmniTireContext, type OmniTireWheel } from './chassis/OmniTireContact'
import { progressiveSuspensionLoad, tyreProbe, type BajaShockOptions } from './chassis/WheelSuspension'

// ---- prefab (terra.buggy.prefab) and VhiclBuggy.cs constants ----------------------------

/** Buggy steering-rack slew ceiling without double-filtering inputSmoothed/followPast (#674). */
const BUGGY_RACK_TUNE = { tau: 0, maxRateRad: DEFAULT_WHEEL_STEER_SMOOTH.maxRateRad } as const

/** Rigidbody m_Mass, m_Drag, m_AngularDrag. VB 180 no longer forces the mass in code. */
const MASS = 30
const PREFAB_DRAG = 0.01
const PREFAB_ANGULAR_DRAG = 2
/** VB 40-44. */
const WHEEL_RADIUS = 0.5
const MOTOR_MASS = 1
const MOTOR_DRAG = 1
const MAX_ACCELERATION = 60
/** Prefab WheelPos and AxelPos (Unity local). VB 73 moves the ray origin 0.22 further out. */
const WHEEL_POS = { x: 1.1, y: 0.1, z: 1.3 }
const RAY_OUTSET = 0.22
/**
 * Tyre size (buggy.tyreSize). The visible tyre (smoothBuggyWheel) is 0.52 m in radius and 0.49 m
 * wide; its inner face is TYRE_INNER from the centre line. Width grows at TYRE_WIDTH_RATE of the
 * radius's rate, so big tyres stay tyres and not discs. The hub moves out by the extra width, so
 * the inner face stays where it is and the tyre grows outward, clear of the fenders; and back
 * from the centre once front and rear tyres would come closer than TYRE_GAP, so they never
 * overlap. Both move the ray origins: a big tyred buggy has a wider track and, past about 2.4,
 * a longer wheelbase, as a monster truck does.
 */
const TYRE_VISUAL_RADIUS = 0.52
const TYRE_HALF_WIDTH = 0.245
const TYRE_WIDTH_RATE = 0.5
const TYRE_GAP = 0.15
/** Steered multi-ray fallback probes for wheeled Buggy (5-ray player fallback, 3-ray fast bot probe, #691). */
const BUGGY_PROBE = tyreProbe(1, 2 * TYRE_HALF_WIDTH, 5)
const BUGGY_BOT_PROBE = tyreProbe(1, 2 * TYRE_HALF_WIDTH, 3)
const BUGGY_VOL_HIT = createWheelVolumeHit()
const BUGGY_VOL_Q = {} as WheelVolumeQuery
const BUGGY_OMNI_CTX = {} as OmniTireContext
const BUGGY_OMNI_OUT = createOmniTireResult()
/**
 * Share of the extra radius by which the centre of mass sits lower than the body's lift. Big
 * tyres and the hubs and axles that carry them are heavy and low, so the buggy's weight does
 * not rise as far as its body does. Measured 16 November 2026: with none, size 2 rolled over
 * at full lock at any speed; with all of it, size 3 was launched 47 m by a 0.4 m bump.
 */
const TYRE_COM_DROP = 0.5
/** Fastest the tyres grow or shrink, in tyre size units per second; see updateTyres(). */
const TYRE_GROW_RATE = 1.5

/** Wheel geometry at tyre size `k` (see buggy.tyreSize), in metres in the buggy's frame. */
export function tyreGeometry(k: number, chassis: ChassisSpec = BUGGY_CHASSIS): { radius: number; widthScale: number; x: number; z: number } {
  const widthScale = 1 + (k - 1) * TYRE_WIDTH_RATE
  // A chassis on bigger standard wheels has proportionally bigger and wider tyres.
  const wheelScale = chassis.wheelRadius / WHEEL_RADIUS
  return {
    radius: chassis.wheelRadius * k,
    widthScale,
    x: chassis.wheel.x + (widthScale - 1) * (TYRE_HALF_WIDTH * wheelScale),
    z: Math.max(chassis.wheel.z, TYRE_VISUAL_RADIUS * wheelScale * k + TYRE_GAP / 2),
  }
}
export const AXEL_POS = { x: 0.55, y: 0.15, z: 1.2 }
/**
 * The driver's eye above the origin, raised toward the Unity prefab's RideCam (0.95) for clearer
 * forward visibility in cockpit view while remaining clear of the canopy.
 */
const RIDE_HEIGHT = BUGGY_EYE
/** Prefab WingOpenSpeed. */
const WING_OPEN_SPEED = 12
/** In a fast Zorb morph the drawn wings ease by e to this power over `zorb.morphTime`. */
const WING_FOLD_TURNS = 3.5
/** Vhicl prefab InputSmoothingFactor. */
const INPUT_SMOOTHING = 10
const BRAKE_OUT: BrakeSteerOut = { side: 0, along: 0, sideKeep: 1, alongKeep: 1 }
/** VhiclMe.AutoBrakeMaxVelocitySquared (component default; VhiclMe is added at runtime). */
const AUTO_BRAKE_V2 = 1

/**
 * The hull is split by a level cut at HULL_CUT (m, body frame) into a roof (above) and a lower
 * hull (below), so each can have its own friction (buggy.roofGrip, buggy.bodyGrip). The pieces
 * are the hull clipped by the plane: its points on each side, plus where every segment between
 * two points crosses the plane, whose convex hull is the section. The ridge runs at 0.95 to
 * 1.07 m and the side edges at 0.35 to 0.43 m, so the roof spans the cabin's top.
 */
const HULL_CUT = 0.55
const roofPeak = Math.max(...HULL.filter((_, i) => i % 3 === 1))
function splitHull(points: readonly number[], cut: number): { lower: Float32Array; upper: Float32Array } {
  const lower: number[] = [], upper: number[] = []
  const n = points.length / 3
  for (let i = 0; i < n; i++) {
    const y = points[i * 3 + 1]
    if (y <= cut) lower.push(points[i * 3], y, points[i * 3 + 2])
    if (y >= cut) upper.push(points[i * 3], y, points[i * 3 + 2])
    for (let j = i + 1; j < n; j++) {
      const yj = points[j * 3 + 1]
      if ((y - cut) * (yj - cut) >= 0) continue
      const t = (cut - y) / (yj - y)
      const x = points[i * 3] + (points[j * 3] - points[i * 3]) * t
      const z = points[i * 3 + 2] + (points[j * 3 + 2] - points[i * 3 + 2]) * t
      lower.push(x, cut, z); upper.push(x, cut, z)
    }
  }
  return { lower: new Float32Array(lower), upper: new Float32Array(upper) }
}
/** Skid plate BoxCollider: size (2.5, 0.45, 3.481158), centre (0, 0.13976786, 0.090771556). */
const SKID_HALF = { x: 1.25, y: 0.225, z: 1.740579 }
const SKID_CENTER = { x: 0, y: 0.13976786, z: -0.090771556 }

/**
 * What a wheeled vehicle's class is built on besides its wheel layout (issue 450): everything
 * that was a constant of the buggy and differs on a bigger truck. The forces all scale with the
 * body's mass, so a heavier chassis rides the same springs in proportion.
 */
export interface ChassisSpec {
  /** Body mass in the game's units (the buggy is 30). */
  readonly mass: number
  /** The standard wheel's radius, at tyre size 1. */
  readonly wheelRadius: number
  /** Hub position at tyre size 1: half track, height, half wheelbase. */
  readonly wheel: { readonly x: number; readonly y: number; readonly z: number }
  /** The body's convex hull, xyz triples in the body frame (nose at -Z), and the level it is cut at into lower hull and roof. */
  readonly hull: readonly number[]
  readonly hullCut: number
  /** The slick skid plate under the hull. */
  readonly skid: { readonly half: { x: number; y: number; z: number }; readonly center: { x: number; y: number; z: number } }
  /** Half width and half length of the footprint that floats, and the band of the body's height its float points span. */
  readonly float: { readonly halfWidth: number; readonly halfLength: number; readonly low: number; readonly high: number }
  /** The driver's eye above the origin. */
  readonly rideHeight: number
  /** The centre of mass along the body (ours: -Z forward). */
  readonly comZ: number
  /** The stand-in body shown while the real one builds: width, height, length. */
  readonly standIn: { readonly x: number; readonly y: number; readonly z: number }
  /** The live tyre size setting this chassis follows. */
  readonly tyreSize: () => number
  /** Whether Space opens wings. A truck has none. */
  readonly wings: boolean
  /** Extra suspension travel in metres, live: a lifted truck stands this much taller on longer springs. */
  readonly lift: () => number
  /**
   * High-speed suspension ride height (metres, default uses buggy.rideHeight = 0.1).
   * Lifted trucks like Cyber set this higher so they keep off-road wheel-well clearance at speed.
   */
  readonly speedRideHeight?: number
  /**
   * Share of the vertical distance from tyre contact to body origin lifted toward the roll centre
   * (default 0 on low-slung Buggy; ~0.72 on lifted Cyber trucks, matching Omega's ROLL_RELIEF
   * anti-roll geometry so a lifted truck corners flat without inside-wheel lift or spinouts).
   */
  readonly rollRelief?: number
  /** Vertical centre-of-mass offset in metres (negative lowers the EV battery pack). */
  readonly comY?: number
  /** Suspension spring, compression damper, rebound damper, and bump-stop multipliers (default 1). */
  readonly springScale?: number
  readonly shockScale?: number
  readonly reboundScale?: number
  readonly bumpScale?: number
  /** Optional front/rear steering angle cap (degrees) so wide/long track pods never clip body panels. */
  readonly maxSteerDeg?: number
  /** Fore/aft dual-ray pod reach (m) for tracked configurations so triangular pods bridge bumps smoothly. */
  readonly dualRayReach?: number
  /** Electric reverse counter-torque braking deceleration (g) for snappy skidding direction reversals. */
  readonly reverseBrakeG?: number
  /** Enable front-track leading-edge wall and vehicle climbing traction. */
  readonly wallClimb?: boolean
  /** Multiplier on tyre grip (default 1). Tracked and knobby off-road builds raise it. */
  readonly gripScale?: number
  /** Multiplier on motor torque and acceleration (default 1). Heavy 6x6 builds raise it. */
  readonly powerScale?: number
  /** Optional governed top speed (m/s) for EV truck chassis; when absent, uses classic buggySpeed curve. */
  readonly topSpeed?: () => number
  /** Optional live power multiplier paired with topSpeed. */
  readonly power?: () => number
  /** Base resting height on standard tyres with no lift (defaults to REST_HEIGHT[kind]). */
  readonly restHeight?: number
}
export const BUGGY_CHASSIS: ChassisSpec = {
  mass: MASS, wheelRadius: WHEEL_RADIUS, wheel: WHEEL_POS, hull: HULL, hullCut: HULL_CUT,
  skid: { half: SKID_HALF, center: SKID_CENTER }, float: { halfWidth: 1.37, halfLength: 2.1, low: 0, high: 0.5 },
  rideHeight: RIDE_HEIGHT, comZ: -0.2, standIn: { x: 2.1, y: 0.7, z: 4 }, tyreSize: () => buggyTyreSize.value,
  wings: true, lift: () => 0,
}

interface ChassisParts {
  readonly pieces: { lower: Float32Array; upper: Float32Array }
  readonly toboggan: Float32Array
  readonly inertia: { x: number; y: number; z: number }
  readonly frame: { x: number; y: number; z: number; w: number }
  readonly floatPoints: ReturnType<typeof floatPoints>
}

/**
 * Build the waxed-toboggan underbody convex hull for a buggy chassis (#697):
 * a flat central gliding sole at the skid floor (`y = center.y - half.y`) with beveled side
 * chines, progressive multi-station upturned bow/tail rockers that shield the protruding lower
 * hull chin and tail across 0 to 45 deg ramp transitions, and a buried central CCD cap inside
 * the lower hull waist keeping vertical thickness >= 0.385 m (above `this.hull`'s 0.378 m) so
 * Rapier CCD thickness and upper side/roof tumbling stay unchanged.
 */
export function buildTobogganSkidPoints(
  skid: ChassisSpec['skid'],
  hull: readonly number[] = HULL,
  hullCut = HULL_CUT,
): Float32Array {
  const { half, center } = skid
  const yFloor = center.y - half.y
  const yTop = Math.min(hullCut - 0.15, center.y + half.y * 0.55)
  // Buried central cap keeps the collider's vertical span >= 0.385 m (above this.hull's 0.378 m)
  // so Rapier CCD's minimum rigid-body thickness stays unchanged without altering outer faces (#697).
  const yCap = Math.min(hullCut - 0.12, Math.max(yTop, yFloor + 0.385))
  const skidFront = center.z - half.z
  const skidRear = center.z + half.z

  let lowerMinZ = skidFront
  let lowerMaxZ = skidRear
  let lowerMaxX = half.x
  let lowerMinY = yTop
  for (let i = 0; i + 2 < hull.length; i += 3) {
    const x = Math.abs(hull[i])
    const y = hull[i + 1]
    const z = hull[i + 2]
    if (y <= yTop) {
      if (z < lowerMinZ) lowerMinZ = z
      if (z > lowerMaxZ) lowerMaxZ = z
      if (x > lowerMaxX) lowerMaxX = x
      if (y < lowerMinY) lowerMinY = y
    }
  }

  const zBowTip = Math.min(skidFront, lowerMinZ - SKID_ROCKER)
  const zTailTip = Math.max(skidRear, lowerMaxZ + SKID_ROCKER)
  const chineX = Math.max(half.x, lowerMaxX + 0.016)
  // Keep full original skid width across the wheelbase so uneven-camber cornering retains its
  // lateral anti-roll outrigger lever arm (#4, #688), curving smoothly upward fore and aft (#697).
  const soleX = half.x
  const topX = Math.max(soleX, chineX - 0.03)
  const rise = Math.max(0.18, Math.min(yTop - 0.09, lowerMinY - 0.017) - yFloor)
  const yChine = yFloor + rise

  const zSoleF = Math.min(center.z - half.z * 0.72, skidFront + 0.41)
  const zSoleR = Math.max(center.z + half.z * 0.72, skidRear - 0.30)
  const zBow1 = lerp(zSoleF, zBowTip, 0.49)
  const zBow2 = lerp(zSoleF, zBowTip, 0.83)
  const zTail1 = lerp(zSoleR, zTailTip, 0.59)
  const zChineF = Math.min(skidFront + 0.11, zBow1)

  const yBow1 = yFloor + rise * 0.29
  const yBow2 = yFloor + rise * 0.655
  const yTail1 = yFloor + rise * 0.375

  const rows: readonly (readonly [number, number, number])[] = [
    // Flat central gliding sole (full skid width across both axles)
    [soleX, yFloor, zSoleF],
    [soleX, yFloor, zSoleR],
    // Progressive upturned front toboggan bow rocker (13 -> 22 -> 38 deg)
    [soleX, yBow1, zBow1],
    [half.x * 0.672, yBow2, zBow2],
    [half.x * 0.272, yChine, zBowTip],
    [half.x * 0.208, yTop, zBowTip - SKID_LIP],
    // Beveled outer front chine and top shoulder
    [chineX, yChine, zChineF],
    [topX, yTop, zChineF + 0.07],
    // Buried central CCD cap strictly inside the lower hull waist
    [half.x * 0.4, yCap, center.z - half.z * 0.48],
    [half.x * 0.4, yCap, center.z + half.z * 0.48],
    // Progressive upturned rear departure rocker and rear chine (17 -> 35 deg)
    [soleX, yTail1, zTail1],
    [chineX, yChine, zTailTip],
    [topX, yTop, zTailTip + SKID_LIP],
  ]

  const pts = new Float32Array(rows.length * 2 * 3)
  let o = 0
  for (const [x, y, z] of rows) {
    pts[o++] = -x; pts[o++] = y; pts[o++] = z
    pts[o++] = x; pts[o++] = y; pts[o++] = z
  }
  return pts
}

const chassisPartsCache = new WeakMap<ChassisSpec, ChassisParts>()
/**
 * A chassis's split hull, waxed toboggan skid hull, float points and principal inertia, worked
 * out once. The inertia is measured from the unsplit hull and skid at uniform density scaled to
 * the chassis's mass, so splitting the hull or shaping the skid does not perturb the wheels-down
 * inertia.
 */
function chassisParts(chassis: ChassisSpec): ChassisParts {
  const cached = chassisPartsCache.get(chassis)
  if (cached) return cached
  const w = new RAPIER.World({ x: 0, y: 0, z: 0 })
  try {
    const body = w.createRigidBody(RAPIER.RigidBodyDesc.dynamic())
    const { half, center } = chassis.skid
    w.createCollider(RAPIER.ColliderDesc.convexHull(new Float32Array(chassis.hull))!.setDensity(1), body)
    w.createCollider(RAPIER.ColliderDesc.cuboid(half.x, half.y, half.z).setTranslation(center.x, center.y, center.z).setDensity(1), body)
    body.recomputeMassPropertiesFromColliders()
    const s = chassis.mass / body.mass(), pi = body.principalInertia(), pf = body.principalInertiaLocalFrame()
    const parts: ChassisParts = {
      pieces: splitHull(chassis.hull, chassis.hullCut),
      toboggan: buildTobogganSkidPoints(chassis.skid, chassis.hull, chassis.hullCut),
      inertia: { x: pi.x * s, y: pi.y * s, z: pi.z * s },
      frame: { x: pf.x, y: pf.y, z: pf.z, w: pf.w },
      floatPoints: floatPoints(chassis.float.halfWidth, chassis.float.halfLength, chassis.float.low, chassis.float.high),
    }
    chassisPartsCache.set(chassis, parts)
    return parts
  } finally {
    w.free()
  }
}

/**
 * Next-gen tyre contact (not from Mira). Each wheel is a brush: while it holds, slip winds up a
 * stiff spring-damper in the wheel plane, so the buggy truly parks on a slope and corners
 * without sideslip. The force is capped at mu x load, where mu goes from buggy.grip at rest to
 * buggy.slide (grip at speed) by the grip fade speed, and drops to SLIDE_RATIO of that as the
 * slip speed rises (SLIP_GRIP to SLIP_SLIDE). tyreMass (the mass over the wheel count) is the
 * share of the body one wheel acts on; TYRE_DAMP cancels half the slip per 50 Hz step; TYRE_OMEGA (rad/s) sets the
 * spring, which holds a 30 degree slope with about 2 cm of wind up.
 */
const TYRE_DAMP = 0.5
const TYRE_OMEGA = 15
const TYRE_K = TYRE_OMEGA * TYRE_OMEGA
const TYRE_BRUSH = { k: TYRE_K, damp: TYRE_DAMP }
const BUGGY_GYRO_IN: AirGyroInput = { throttle: 0, brakes: false, steerRate: 0, wheelSpin: 0, wheelAccel: 0, steerAngle: 0, airTime: 0, spool: 0, pitchRate: 0, rollRate: 0 }
const BUGGY_GYRO_OUT: AirGyroOut = { pitch: 0, yaw: 0, roll: 0 }
const BUGGY_ARM_IN: AirArmInput = { throttle: 0, brakes: false }
const BUGGY_ARM_OUT: AirArmInput = { throttle: 0, brakes: false }
const BUGGY_FIN_TUNE: FinTune = { finCoeff: 0, yawStability: 0, aeroMax: 35, assistFrom: 6, assistTo: 18 }
const BUGGY_FIN_STATE: FinState = { sideSpeed: 0, yawRate: 0, speed: 0, finZ: 1.8, steer: 0, strength: 0, mass: 30, yawInertia: 1 }
const BUGGY_FIN_OUT: FinOut = { side: 0, yawTorque: 0 }
const SPIN_OUT: SpinTyreOut = { side: 0, along: 0, drive: 0 }
const BAJA_BUMP_REBOUND = 0.55
/** Reusable Baja hydraulic shock options scratch passed into progressiveSuspensionLoad (#688). */
const BAJA_SHOCK_OPTS: BajaShockOptions = {
  vN: 0,
  share: 7.5,
  dt: 1 / 60,
  gravity: 9.81,
  blowOffSpeed: 2.5,
  bumpRebound: BAJA_BUMP_REBOUND,
}
const INV_DEG = 1 / DEG
const INV_90 = 1 / 90
/** Slip speeds (m/s) over which friction falls from its peak to SLIDE_RATIO of it. */
const SLIP_GRIP = 1
const SLIP_SLIDE = 4
const SLIDE_RATIO = 0.8
/** Tyre slip angles (degrees) between which grip falls to buggy.sideGrip; see tyre(). */
const SIDE_ANGLE_GRIP = 40
const TAN_SIDE_ANGLE_GRIP = Math.tan(SIDE_ANGLE_GRIP * INV_DEG)
const SIDE_ANGLE_SLIDE = 70
/** Speeds (m/s) over which that takes effect, so low speed handling keeps its grip. */
const SIDE_SPEED_MIN = 6
const SIDE_SPEED_FULL = 14
/**
 * Wing flight model 1, Catch (see buggy.flightModel): for CATCH_TIME seconds after the wings
 * open, the motion turns toward the nose at CATCH_START degrees a second, rising with the
 * square of the time to CATCH_END.
 */
const CATCH_TIME = 1.5
const CATCH_START = 30
const CATCH_END = 360
/**
 * Wing flight model 2, Glide: the motion turns toward the nose at GLIDE_LIFT radians a second
 * per m/s of speed (a centripetal pull of GLIDE_LIFT v squared, as lift gives), never pulling
 * more than GLIDE_G g, and trades speed for height at GLIDE_GRAVITY of free fall.
 */
const GLIDE_LIFT = 0.07
const MIN_WING_AUTHORITY = 0.7
const GLIDE_G = 5
const GLIDE_GRAVITY = 0.6
/**
 * Winged stall nose-down pitch recovery tuning (#687). When forward airspeed along the nose drops
 * below `recoverSpeed`, an aerodynamic center-of-pressure restoring moment pitches the nose smoothly
 * and aggressively toward `targetPitchRad` (~-45 deg dive) so gravity accelerates the buggy back to
 * flying speed and hands off seamlessly into locked-in glide with zero porpoising.
 */
export const BUGGY_STALL_TUNE = {
  /** Forward airspeed (m/s at 1 atm) at or below which stall recovery reaches full authority. */
  fullSpeed: 6,
  /** Forward airspeed (m/s at 1 atm) at or above which wings are locked in (zero stall torque). */
  recoverSpeed: 14,
  /** Target recovery dive pitch (rad, negative = nose down; -0.78 rad is ~-45 deg). */
  targetPitchRad: -0.78,
  /** Nose-down aerodynamic restoring stiffness (rad/s^2 per rad above target dive pitch). */
  pitchK: 14,
  /** Aerodynamic pitch-rate damping during stall recovery (1/s) for critically damped settling. */
  pitchDamp: 5,
  /** Maximum nose-down angular acceleration (rad/s^2) so steep stalls stay smooth, never snappy. */
  maxDownAlpha: 18,
  /** Maximum arresting angular acceleration (rad/s^2) when braking excess downward pitch rate. */
  maxDampAlpha: 8,
  /** Minimum |up.y| for full pitch projection; tapers linearly through 0 at knife-edge roll. */
  upFull: 0.25,
  /** Rotational damping in deep stall; blends smoothly into cruise angular drag as stall fades. */
  stallAngularDrag: 1.8,
} as const

export interface WingStallOut {
  /** Smooth stall severity in [0, 1] (0 = locked-in flight, 1 = deep stall). */
  stall: number
  /** Body-local Unity X angular acceleration (rad/s^2, positive = nose toward belly). */
  pitchAlpha: number
}

const BUGGY_STALL_OUT: WingStallOut = { stall: 0, pitchAlpha: 0 }

/**
 * Pure aerodynamic stall nose-down pitching moment for winged buggy flight (#687).
 * Uses gimbal-lock-free world pitch (`asin(fwdY)`) and projects onto the body's pitch axis via
 * `upY` so both upright and inverted stalls pitch the nose world-down without flat-spinning at
 * knife-edge roll. Returns strictly `{ stall: 0, pitchAlpha: 0 }` above `recoverSpeed` or in vacuum.
 */
export function buggyWingStallRecovery(
  vFwd: number,
  fwdY: number,
  upY: number,
  pitchDownRate: number,
  air: number,
  wingState: number,
  gain = 1,
  out: WingStallOut = { stall: 0, pitchAlpha: 0 },
): WingStallOut {
  out.stall = 0
  out.pitchAlpha = 0
  if (!(air > 0) || !(wingState > 0) || !(gain > 0)) return out
  if (!Number.isFinite(vFwd) || !Number.isFinite(fwdY) || !Number.isFinite(upY) || !Number.isFinite(pitchDownRate)) return out
  const airScale = air > 1 ? 1 / Math.sqrt(air) : 1
  const fullSpeed = BUGGY_STALL_TUNE.fullSpeed * airScale
  const recoverSpeed = BUGGY_STALL_TUNE.recoverSpeed * airScale
  if (vFwd >= recoverSpeed) return out
  const span = Math.max(1e-4, recoverSpeed - fullSpeed)
  const u = vFwd <= fullSpeed ? 1 : (recoverSpeed - vFwd) / span
  const stall = u * u * (3 - 2 * u)
  out.stall = stall

  const clampedFwdY = Math.max(-1, Math.min(1, fwdY))
  const pitchRad = Math.asin(clampedFwdY)
  const pitchErr = pitchRad - BUGGY_STALL_TUNE.targetPitchRad
  const upAlign = Math.abs(upY) >= BUGGY_STALL_TUNE.upFull
    ? Math.sign(upY)
    : upY / BUGGY_STALL_TUNE.upFull
  const worldDownRate = pitchDownRate * upAlign
  let worldDownAlpha = 0
  if (pitchErr > 0) {
    worldDownAlpha = pitchErr * BUGGY_STALL_TUNE.pitchK - worldDownRate * BUGGY_STALL_TUNE.pitchDamp
    if (worldDownAlpha > BUGGY_STALL_TUNE.maxDownAlpha) worldDownAlpha = BUGGY_STALL_TUNE.maxDownAlpha
    else if (worldDownAlpha < -BUGGY_STALL_TUNE.maxDampAlpha) worldDownAlpha = -BUGGY_STALL_TUNE.maxDampAlpha
  } else if (worldDownRate > 0) {
    // At or steeper than the recovery dive angle: damp excess downward tumble without pulling up.
    worldDownAlpha = Math.max(-BUGGY_STALL_TUNE.maxDampAlpha, -worldDownRate * BUGGY_STALL_TUNE.pitchDamp)
  }
  const airAuthority = Math.min(1, air)
  const envelope = stall * airAuthority * Math.min(1, wingState) * gain
  out.pitchAlpha = worldDownAlpha * upAlign * envelope
  return out
}
/** A change of velocity in one step (m/s) that counts as a blow, for the force fields' absorb effect. */
const BLOW_MIN = 4
/** The change that shows at full strength, and the shortest time (s) between two blows shown. */
const BLOW_FULL = 14
const BLOW_GAP = 0.12
/** Body slide (degrees) the front wheels ignore before they follow the travel direction. */
const FOLLOW_DEAD = 3
/** Furthest (degrees) the front wheels swing to follow it. */
const FOLLOW_MAX = 45
const FOLLOW_UNWIND_IN: FollowUnwindInput = { target: 0, travel: 0, lastTravel: 0, prevRate: 0, dt: 0, tau: 0, held: 0, follow: 0, dead: 0, max: 0, handbrake: false }
const FOLLOW_UNWIND_OUT: FollowUnwindOut = { target: 0, tau: 0, rate: 0 }
/** Speeds (m/s) over which the counter-steer and stability assists come in. */
const ASSIST_SPEED_MIN = 10
const ASSIST_SPEED_FULL = 20
/** How long (s) after its wheels touch down a landing counts as one; see buggy.sideHold. */
const LANDING_SLIDE = 0.7
const INV_LANDING_HALF = 1 / (LANDING_SLIDE * 0.5)
/** Speed (m/s) at which buggy.downforce is quoted, and the speed past which it stops growing. */
const AERO_SPEED = 40
const INV_AERO_SPEED = 1 / AERO_SPEED
const AERO_SPEED_MAX = 60
/** Tail fin: side acceleration per (m/s sideways at the tail) per (m/s of speed) at buggy.fin 1. */
const FIN = 0.005
/** Where the fin acts, behind the origin (m). */
const FIN_Z = 1.8
/** Next-gen steering limit at rest, as a multiple of grip; see buggy.steerLimit. */
const STEER_LIMIT_SLOW = 1.1
/** Next-gen drivetrain (see drivetrain()): below HOLD_SPEED (m/s) with no throttle it parks. */
const HOLD_SPEED = 1.5
/** How fast (m/s^2) the hold eases the wheels to a stop, so it settles instead of snapping. */
const HOLD_DECEL = 3
/** Below this speed the reverse key reverses instead of regenerating. */
const REVERSE_SPEED = 0.5
const THROTTLE_DEADZONE = 0.05
/** Slowest the wheels turn under full throttle (m/s at the tread); see driveFloor(). */
const DRIVE_FLOOR = 3
/** Smooth acceleration/deceleration rate (m/s^2) toward the precision creep target speed. */
const CREEP_ACCEL = 10
/** Maximum per-axle steering angle (rad) during precision creep (48 deg; stays clear of 90 deg lock). */
const CREEP_MAX_STEER = 48 * INV_DEG
/** Soft angular rate ceiling (rad/s) for mid-air wheel-gyro pitch and roll control (#513). */
const AIR_GYRO_MAX_RATE = 4.2
/** Regen force allowed beyond its nominal deceleration, to cover slopes and bumps. */
const REGEN_TORQUE_MARGIN = 1.25
/** A contact point closer than this (m) is touching; further ones are only predicted. */
const CONTACT_TOUCH = 0.01
const WALL_NORMAL_Y = 0.1
/** How fast (1/s) water drags the wheels toward the body's speed while floating. */
const WATER_MOTOR_DRAG = 6
/** The same for thick lava, at lava.thickness 1. */
const LAVA_MOTOR_DRAG = 6
/** Fastest a kinematic copy is carried (m/s); see carriedVelocity(). */
const CARRIED_MAX = 200
/**
 * Next-gen bump stop (see suspensionForce()). The skid plate meets flat ground when a wheel ray
 * is about 0.185 m long, so the stop works over ray lengths BUMP_START down to BUMP_END, and
 * multiplies the damper by up to 1 + BUMP_DAMP there to soak up the hit instead of returning it.
 */
const BUMP_START = 0.4
const BUMP_END = 0.2
const INV_BUMP_SPAN = 1 / (BUMP_START - BUMP_END)
const BUMP_DAMP = 3

function moveToward(v: number, target: number, step: number): number {
  return v > target ? Math.max(target, v - step) : Math.min(target, v + step)
}

const UP = new THREE.Vector3(0, 1, 0)
const RAY_GROUPS = WHEEL_GROUND_GROUPS

/**
 * One wheel of a wheeled vehicle's layout (issue 450). The suspension, tyres, steering, drive
 * and wheel effects all loop over a layout, so the same code carries four wheels or six.
 *   side        -1 left, 1 right
 *   axle        where the hub sits along the body, as a share of the half wheelbase (hubZ):
 *               1 is the front axle, -1 the rear, and a tandem pair straddles -1
 *   front       a front wheel: the wings' stiffer springs act on these, and the handbrake
 *               loosens the others
 *   steerShare  the share of its end's steering angle this wheel takes (1 on a single axle; a
 *               leading tandem axle takes less, so both follow one turning circle)
 */
export interface WheelSpec { readonly side: -1 | 1; readonly axle: number; readonly front: boolean; readonly steerShare: number }
/** An axle's two wheels, left then right. */
export const axlePair = (axle: number, front: boolean, steerShare = 1): WheelSpec[] => [
  { side: -1, axle, front, steerShare }, { side: 1, axle, front, steerShare },
]
/** The buggy: 0 FL, 1 FR, 2 RL, 3 RR (VB 71-73: i%2 is right, i<2 is front). */
export const BUGGY_WHEELS: readonly WheelSpec[] = [...axlePair(1, true), ...axlePair(-1, false)]

/**
 * A wheel's ray origin; z flipped to our -Z forward. Hub at (x, z) from tyreGeometry; the outset
 * grows with the tyre's width, so the contact stays at the same place on the tread.
 */
function rayOrigin(wheel: WheelSpec, out: THREE.Vector3, x: number, z: number, widthScale: number, y: number): THREE.Vector3 {
  return out.set(wheel.side * (x + RAY_OUTSET * widthScale), y, -z * wheel.axle)
}

export interface SkinFactory {
  (): BuggySkin
}

export class MiraBuggy extends Vehicle {
  /** The front-most tip of the cage: the bumper winch (issue 452). */
  override noseLocal(out: THREE.Vector3): THREE.Vector3 { return out.set(0, 0.28, -1.96) }
  override towHitchLocal(out: THREE.Vector3): THREE.Vector3 { return out.set(0, 0.30, 1.96) }
  /**
   * On a computer from High up, as far as every other vehicle. It stopped at 20 m there, so the car just ahead
   * floated over the ground (#1015). Phones keep the 14 m they had, and below High it casts none, as before.
   */
  protected override shadowReach(): number {
    if (levelNumber(qualityLevel.value) < 3) return 0
    return resolvedQualityProfile() === 'mobile' ? Math.min(14, super.shadowReach()) : super.shadowReach()
  }
  readonly kind: 'buggy' | 'buggy-syn3h'
  /** The lower hull, below the roof (HULL_CUT). */
  readonly hull: RAPIER.Collider
  /** The hull above HULL_CUT: roof, cage and upper body. */
  readonly roof: RAPIER.Collider
  readonly skid: RAPIER.Collider
  readonly ub: UnityBody

  /** The wheel layout a class is built on. A subclass with more axles overrides it (issue 450). */
  static readonly WHEELS: readonly WheelSpec[] = BUGGY_WHEELS
  /** This vehicle's wheels, from its instance spec or class. */
  readonly wheels: readonly WheelSpec[]
  readonly wheelCount: number
  /** The chassis a class is built on; a bigger truck or configuration overrides it (issue 450). */
  static readonly CHASSIS: ChassisSpec = BUGGY_CHASSIS
  readonly chassis: ChassisSpec
  private readonly parts: ChassisParts
  /** One wheel's share of anything the wheels divide between them. */
  private readonly wheelShare: number
  /** The share of the body one wheel's tyre acts on (see TYRE_DAMP). */
  private readonly tyreMass: number
  private readonly invTyreMass: number
  /** The first wheel of each end and of each side, for what reads one wheel as its end's or side's. */
  private readonly firstFront: number
  private readonly firstRear: number
  /** This step's steering angle of each end, before a wheel's own share. */
  private steerFront = 0
  private steerRear = 0
  /** Smooth 0..1 blend for slow-speed creep / brake-lock steering amplification (#674). */
  private creepSteerBlend = 0
  /** Remaining seconds of brief bump-unload continuity for rough-ground assist (#4). */
  private bumpGroundHold = 0
  /** Grounded wheel share recorded before a brief bump unload (#4). */
  private peakGroundShare = 0

  // VhiclBuggy registers (VB 14-47). Buggy wheels: 0 FL, 1 FR, 2 RL, 3 RR.
  suspensionRange = 0
  motorSpeed = 0
  motorTorque = 0
  motorAccel = MAX_ACCELERATION
  motorInputSmoothed = 0
  brakePower = 0
  wingState = 0
  shouldWingsBeOpen = false
  areWingsOpen = false
  isInverted = false
  totalSuspensionCompression = 0
  /** Floating in water this step, or immersed in lava (set by the base class). */
  inLiquid = false
  /** Vhicl.InputSmoothed and the mapped raw Input (Me 9-20). */
  readonly inputSmoothed = new THREE.Vector4()
  readonly inputRaw = new THREE.Vector4()
  /** Effective brake flag this step: the player's brakes or the idle auto brake. */
  brakes = false
  /** Shift + throttle as a rear handbrake this step (buggy.handbrakeGrip): rear wheels locked, fronts driven. */
  handbrake = false
  get handbraking(): boolean { return this.handbrake || this.brakeSpin.active }
  /** Brake and steer spins on ice and snow (#2059). */
  private readonly brakeSpin = new BrakeSpinState()
  /** The powered drift trial's per-pull state (#550; stock unless vehicle.ebrakeDriftTrial is on). */
  private readonly driftTrial = new DriftTrialState()
  /** This step's share of the stock rear handbrake drag (1 is stock). */
  private driftLock = 1
  /** Off-throttle service braking for a person: rear brakes first, front keeps ABS steering (#550). */
  private serviceBrake = false
  /** Slow-speed / stopped brake + throttle precision creep (issue 463). */
  creep = false
  get creeping(): boolean { return this.creep }
  readonly hitDistance: number[]
  readonly hitCompress: number[]
  private readonly suspForce: number[]
  /** Per-wheel dwell time (s) held in the bump stop under phantom non-extending rebound (#776). */
  private readonly stuckBumpTime: Float32Array
  /** Mount velocity in wheel space, Unity components (z forward). */
  readonly hitVelocity: THREE.Vector3[]
  /** Steering yaw per wheel, radians about our +Y. */
  readonly steer: number[]
  private readonly lastSteer: number[]
  private wheelAlpha = 1
  /** Track pod pitch per wheel, radians about local +X, eased toward the slope under each corner. */
  readonly podRock: number[]
  /** The counter-steer assist's front-wheel swing, degrees, smoothed (buggy.followSmoothing). */
  private followPast = 0
  /** Previous step's front-axle travel angle (deg) and smoothed closing rate (deg/s) for lead-and-unwind counter-steer (#4). */
  private lastFollowTravel = 0
  private followTravelRate = 0
  /** Next-gen tyres: sliding flag and brush wind up (wheel frame, Unity x lateral, z forward). */
  readonly sliding: boolean[]
  private readonly windX: number[]
  private readonly windZ: number[]
  /** Next-gen drivetrain state this step (see drivetrain()). */
  drive: 'drive' | 'coast' | 'regen' | 'hold' = 'hold'
  private regenForce = 0
  /** Motor speed at the start of this step's wheel pass (next-gen). */
  private motorStep = 0
  /** Seconds left in which a touchdown still counts as a landing (see LANDING_SLIDE). */
  private landingSlide = 0
  /** Seconds the wings have been asked open, for the Catch flight model. */
  private wingTime = 0
  /** Shared ECU contact grace and drivetrain spin-up envelope for airborne gyro (#570). */
  private readonly airGyro = createAirGyroState()
  /** Active omni-angle tire contacts and max penetration depth from the last fixed step (#1270). */
  omniTireContacts = 0
  omniTireDepth = 0
  private omniContactHold = 0
  private readonly omniWheels: OmniTireWheel[]
  override get airAttitude(): AirGyroState { return this.airGyro }
  override get unloadedWheelSpeed(): number { return this.wheelsGrounded > 0 ? 0 : this.motorSpeed }


  /** The driver's eye, for the ride camera (see RIDE_HEIGHT). */
  override readonly ridePosition = new THREE.Object3D()

  /** Vehicle.getWheelEffects: one persistent entry per wheel, in layout order, from the last fixed step. */
  readonly wheelEffects: readonly WheelEffect[]
  /** Camera hint from real tyre support, cleared before the next suspension pass. */
  onLoop = false
  onBank = false
  getWheelEffects(): readonly WheelEffect[] {
    return this.wheelEffects
  }

  private readonly origins: THREE.Vector3[]
  /**
   * Tyre size in effect (buggy.tyreSize, eased toward it; see updateTyres()), its wheel radius,
   * the radius beyond the standard 0.5 m, and the hub positions (half track, half wheelbase).
   */
  tyreSize = 1
  wheelRadius: number
  private tyreExtra = 0
  private hubX: number
  private hubZ: number
  private readonly inertia: RAPIER.Vector
  private readonly inertiaFrame: RAPIER.Rotation
  private readonly comLocal: THREE.Vector3
  private comY = Number.NaN

  // Visuals.
  private skin: BuggySkin | null = null
  protected get currentSkin(): BuggySkin | null { return this.skin }
  private readonly fallback = new THREE.Group()
  private readonly fbWheels: THREE.Group[] = []
  private readonly fbSpinners: THREE.Object3D[] = []
  private readonly fbBody: THREE.MeshBasicMaterial
  private readonly fbMaterials: THREE.MeshBasicMaterial[] = []
  /** Each ghost material's own colour, which its drawn colour mixes with the accent glow. */
  private readonly fbBase: THREE.Color[] = []
  private readonly fbAccent = new THREE.Color()
  private fbPulse = 0.5
  private spin = 0
  private skinReady = false
  private readonly mounting?: ReturnType<typeof mountSkin>
  private disposed = false
  private ghostClock = 0

  constructor(
    game: Game,
    terrain: Terrain,
    position: THREE.Vector3,
    heading = 0,
    kind: 'buggy' | 'buggy-syn3h' = 'buggy',
    skinFactory?: SkinFactory,
    spec?: { wheels?: readonly WheelSpec[]; chassis?: ChassisSpec },
  ) {
    super(game, terrain, position, heading)
    this.kind = kind
    this.wheels = spec?.wheels ?? (this.constructor as typeof MiraBuggy).WHEELS
    this.wheelCount = this.wheels.length
    this.chassis = spec?.chassis ?? (this.constructor as typeof MiraBuggy).CHASSIS
    this.parts = chassisParts(this.chassis)
    this.wheelShare = 1 / this.wheelCount
    this.tyreMass = this.chassis.mass / this.wheelCount
    this.invTyreMass = 1 / this.tyreMass
    this.firstFront = Math.max(0, this.wheels.findIndex(w => w.front))
    this.firstRear = Math.max(0, this.wheels.findIndex(w => !w.front))
    this.hitDistance = this.wheels.map(() => -1)
    this.waterWheels = createWaterWheels(this.wheels.length)
    this.omniWheels = createOmniTireWheels(this.wheels.length)
    this.hitCompress = this.wheels.map(() => 0)
    this.suspForce = this.wheels.map(() => 0)
    this.stuckBumpTime = new Float32Array(this.wheelCount)
    this.hitVelocity = this.wheels.map(() => new THREE.Vector3())
    this.steer = this.wheels.map(() => 0)
    this.lastSteer = this.wheels.map(() => 0)
    this.podRock = this.wheels.map(() => 0)
    this.sliding = this.wheels.map(() => false)
    this.windX = this.wheels.map(() => 0)
    this.windZ = this.wheels.map(() => 0)
    this.wheelEffects = createWheelEffects(this.wheelCount)
    this.origins = this.wheels.map((wheel) => rayOrigin(wheel, new THREE.Vector3(), this.chassis.wheel.x, this.chassis.wheel.z, 1, this.chassis.wheel.y))
    this.worldOrigins = this.wheels.map(() => new THREE.Vector3())
    this.motorEffort = this.wheels.map(() => 0)
    this.motorSparks = this.wheels.map(() => 0)
    this.wheelRadius = this.chassis.wheelRadius
    this.hubX = this.chassis.wheel.x
    this.hubZ = this.chassis.wheel.z
    this.comLocal = new THREE.Vector3(0, 0, this.chassis.comZ)
    const world = game.world
    // Physic material "Vehicle Body": lower body keeps buggyBodyGrip (0.6 default) for side
    // tumbling and Min restitution combine rule so it never bounces off 0-restitution terrain or
    // ramps while preserving vehicle-to-vehicle bumper-car bounce (#697). The grippy roof
    // (buggyRoofGrip, Max rule) tumbles an upside-down buggy back onto its wheels.
    this.hull = world.createCollider(
      RAPIER.ColliderDesc.convexHull(this.parts.pieces.lower)!
        .setDensity(0)
        .setFriction(buggyBodyGrip.value)
        .setRestitution(0.5)
        .setRestitutionCombineRule(RAPIER.CoefficientCombineRule.Min)
        .setCollisionGroups(Vehicle.chassisGroups()),
      this.body,
    )
    this.roof = world.createCollider(
      RAPIER.ColliderDesc.convexHull(this.parts.pieces.upper)!
        .setDensity(0)
        .setFriction(buggyRoofGrip.value)
        .setFrictionCombineRule(RAPIER.CoefficientCombineRule.Max)
        .setRestitution(0.5)
        .setCollisionGroups(Vehicle.chassisGroups()),
      this.body,
    )
    // Waxed toboggan underbody (#697): smooth upturned bow/tail/chine convex hull with zero
    // friction (Multiply) and zero bounce (Min) so ramp entries and multi-angle facet transitions
    // glide smoothly without hitching or pogo-bouncing.
    const skidShape = RAPIER.ColliderDesc.convexHull(this.parts.toboggan)
      ?? RAPIER.ColliderDesc.cuboid(this.chassis.skid.half.x, this.chassis.skid.half.y, this.chassis.skid.half.z)
        .setTranslation(this.chassis.skid.center.x, this.chassis.skid.center.y, this.chassis.skid.center.z)
    this.skid = world.createCollider(
      skidShape
        .setDensity(0)
        .setFriction(0)
        .setFrictionCombineRule(RAPIER.CoefficientCombineRule.Multiply)
        .setRestitution(0)
        .setRestitutionCombineRule(RAPIER.CoefficientCombineRule.Min)
        .setCollisionGroups(Vehicle.chassisGroups()),
      this.body,
    )
    // The original contact hull has a single ridge down the middle. Span
    // the shoulders of the force field too (buggygen/parts/canopy.ts).
    if (this.chassis === BUGGY_CHASSIS) addWheelSurface(world, this.body, new Float32Array([
      -.42, .67, -.8, .42, .67, -.8,
      -.36, .92, -.32, .36, .92, -.32,
      -.3, 1.02, .08, .3, 1.02, .08,
      -.36, .92, .65, .36, .92, .65,
      0, .87, .98, 0, .56, 0,
    ]))
    // Unity derives the inertia tensor from the original unsplit hull + skid at uniform density
    // scaled to 30 kg, keeping wheels-down inertia identical to the unsplit chassis.
    this.inertia = { ...this.parts.inertia }
    this.inertiaFrame = { ...this.parts.frame }
    if (buggyNextGen.value && this.chassis === BUGGY_CHASSIS) {
      this.suspensionRange = buggyTravel.value + this.chassis.lift()
    } else if (this.chassis.lift() > 0 || this.chassis.speedRideHeight !== undefined) {
      this.suspensionRange = 0.4 + this.chassis.lift()
    }
    this.updateMassProperties()

    this.ub = new UnityBody(this.body, world, PREFAB_DRAG, PREFAB_ANGULAR_DRAG, this.state)
    this.ridePosition.position.set(0, this.chassis.rideHeight, 0)
    this.object.add(this.ridePosition)
    // A vehicle with a cockpit: the ride camera sits in it and hides nothing (PATTERN.md rule 3).
    this.object.userData.cockpit = true

    this.fbBody = new THREE.MeshBasicMaterial()
    this.buildFallback()
    this.object.add(this.fallback)
    if (skinFactory) this.mounting = mountSkin(this.object, skinFactory, skin => {
      this.skin = skin
    }, skin => {
      skin.setTyreScale?.(this.tyreSize, tyreGeometry(this.tyreSize, this.chassis).widthScale)
      skin.setColors(this.colors.body, this.colors.accent, this.colors.trim)
      this.skinReady = true
      this.showBody()
    })
    // Start on tyres of the size set: teleport takes it at once and stands the body higher.
    if (this.chassis.tyreSize() !== this.tyreSize) this.teleport(position, heading)
  }

  /**
   * True once the real body is showing. Until then the vehicle draws its primitive stand in,
   * as a translucent pulsing ghost so it never passes for the final look.
   */
  get bodyReady(): boolean {
    return this.skinReady
  }

  override get mountsUnseen(): boolean { return !!this.mounting }
  override async waitForCoveredBody(): Promise<boolean> {
    return !!(await this.mounting?.ready) && !this.disposed
  }

  /** A freshly spawned buggy can draw its stand-in until its generated skin attaches. */
  drawCoveredStandIn(draw: () => void): void {
    const visible = this.fallback.visible
    this.fallback.visible = true
    try { draw() } finally { this.fallback.visible = visible }
  }

  *precompileMeshes(): Iterable<THREE.Mesh> {
    if (this.skin?.motorSparksMesh) yield this.skin.motorSparksMesh
    if (this.skin?.coveredWingMeshes) yield* this.skin.coveredWingMeshes
    if (this.skin?.coveredExtraMeshes) yield* this.skin.coveredExtraMeshes
  }

  // First throttle and first wing deploy can follow a switch to the reduced post target.
  precompileQualityMeshes(): Iterable<THREE.Mesh> { return this.precompileMeshes() }
  precompileFirstMeshes(): Iterable<THREE.Mesh> { return this.precompileMeshes() }

  drawCoveredMotorSparks(draw: () => void): void {
    if (this.skin?.drawCoveredMotorSparks) this.skin.drawCoveredMotorSparks(draw)
    else draw()
  }

  drawCoveredParts(draw: () => void): void {
    if (this.skin?.drawCoveredParts) this.skin.drawCoveredParts(draw)
    else draw()
  }

  drawCoveredWings(deploy: boolean, draw: () => void): void {
    const skin = this.skin
    if (!this.skinReady || !skin) return
    if (!deploy) {
      if (skin.drawCoveredWings) skin.drawCoveredWings(draw)
      else draw()
      return
    }
    const [amount, steer, pitch] = this.lastWings
    try {
      skin.setWings(1, 0, 0)
      draw()
    } finally {
      skin.setWings(amount, steer, pitch)
    }
  }

  /**
   * Hide the stand in once the body has loaded. Applied again every frame, so anything that
   * saved and restored visibility around the load cannot bring the box back over the body.
   */
  private showBody(): void {
    this.fallback.visible = !this.skinReady
  }

  protected override applyColors(): void {
    this.fbBase[0]?.set(this.colors.body)
    this.fbAccent.set(this.colors.accent)
    this.shadeGhost(this.fbPulse)
    this.skin?.setColors(this.colors.body, this.colors.accent, this.colors.trim)
  }

  /** VB 178-179. Only touches Rapier when the centre of mass moved. */
  private updateMassProperties(): void {
    const y = buggyCG.value * this.suspensionRange * 0.5 - TYRE_COM_DROP * this.tyreExtra + (this.chassis.comY ?? 0)
    if (Math.abs(y - this.comY) < 1e-5) return
    this.comY = y
    // Unity (x, y, 0.2): z forward, ours -0.2.
    this.comLocal.set(0, y, this.chassis.comZ)
    this.setMassProperties()
    this.body.recomputeMassPropertiesFromColliders()
    this.ub?.syncCom()
  }

  /**
   * body.setAdditionalMassProperties(mass, comLocal, inertia, inertiaFrame, true), without its
   * per-call garbage: the centre of mass moves with the ride height every step, and each call made
   * three wasm objects, registered and freed them again. The same call on the world's rigid body
   * set (public, as `world.bodies.raw`) with a vector of its own for the centre, and the inertia
   * and its frame made once (again only if they ever change): the same f32 values reach Rapier.
   */
  private massRaw: { com: ReturnType<typeof RAPIER.VectorOps.intoRaw>; inertia: ReturnType<typeof RAPIER.VectorOps.intoRaw>; frame: ReturnType<typeof RAPIER.RotationOps.intoRaw>; i: number[] } | null = null
  private setMassProperties(): void {
    const set = (this.game.world as Partial<RAPIER.World>).bodies?.raw
    if (!set) {
      this.body.setAdditionalMassProperties(this.chassis.mass, this.comLocal, this.inertia, this.inertiaFrame, true)
      return
    }
    const i = this.inertia, f = this.inertiaFrame
    let raw = this.massRaw
    const k = raw?.i
    if (!raw || !k || k[0] !== i.x || k[1] !== i.y || k[2] !== i.z || k[3] !== f.x || k[4] !== f.y || k[5] !== f.z || k[6] !== f.w) {
      raw = this.massRaw = { com: RAPIER.VectorOps.intoRaw(this.comLocal), inertia: RAPIER.VectorOps.intoRaw(i), frame: RAPIER.RotationOps.intoRaw(f), i: [i.x, i.y, i.z, f.x, f.y, f.z, f.w] }
    }
    const c = raw.com
    c.x = this.comLocal.x; c.y = this.comLocal.y; c.z = this.comLocal.z
    set.rbSetAdditionalMassProperties(this.body.handle, this.chassis.mass, c, raw.inertia, raw.frame, true)
    // As the body's own setter does (bodyState.ts); the recompute that follows marks it too.
    this.state.invalidate()
  }

  private lastBodyGrip = NaN
  private lastRoofGrip = NaN
  private readonly liquidAtBound = (x: number, z: number) => this.liquidAt(x, z)
  private readonly lavaInput = { x: 0, y: 0, wingsOpen: false }
  private readonly worldOrigins: THREE.Vector3[]

  private readonly ray = new RAPIER.Ray({ x: 0, y: 0, z: 0 }, { x: 0, y: -1, z: 0 })
  /** The wheel rays, without per-ray garbage. Slots 0 to 4: steered fallback / track pods; 3/7 climb & roof probes. */
  private readonly rays = new RayCaster(8)
  /** Zero-garbage swept RoundCylinder wheel contact caster (#691). */
  private readonly shapes = new ShapeCaster()
  /** Per-wheel contact normal smoother to filter heightfield/mushroom-wedge micro-seam spikes (#691). */
  private readonly contactNormals = new ContactNormalSmoother(8)
  /** A hit stays valid until the next cast into the same `slot`. */
  private raycast(origin: THREE.Vector3, dir: THREE.Vector3, maxDist: number, slot = 0): RAPIER.RayColliderIntersection | null {
    if (this.chassis === BUGGY_CHASSIS) return castWheelGround(this.rays, this.game.world, origin, dir, maxDist, this.body, slot)
    return this.rays.cast(this.game.world, origin, dir, maxDist, true, RAPIER.QueryFilterFlags.EXCLUDE_SENSORS, RAY_GROUPS, this.body, slot)
  }

  /** Surface height of the lava or water at a point (Unity layer 4 raycasts). */
  private liquidAt(x: number, z: number): number {
    return this.terrain.liquidHeightAt?.(x, z) ?? seaLevel()
  }

  // ---- input: Vhicl.FixedUpdate smoothing and VhiclMe mapping ----------------------------

  private updateInput(dt: number, speedSq: number, horizSpeedSq: number): void {
    const i = this.input
    const raw = this.inputRaw.set(i.x, i.y, i.z, i.w)
    // Me 15-20: with wings shut, the throttle and yaw axes stand in for vertical and horizontal,
    // except on vehicles that own Q/E exclusively (e.g. Cyber cold-gas thrusters).
    if (!this.areWingsOpen) {
      if (!this.ownsQE && raw.x > -0.1 && raw.x < 0.1) raw.x = raw.w
      if (raw.y > -0.1 && raw.y < 0.1) raw.y = raw.z
    } else {
      raw.z = (raw.z + 1) * 0.5
    }
    // Me 22-30: the Interact button brakes, and so does doing nothing at walking pace.
    const idle = raw.x === 0 && raw.y === 0 && raw.z === 0 && raw.w === 0
    // Next-gen replaces the auto brake with the drivetrain hold (see drivetrain()).
    this.shouldWingsBeOpen = this.chassis.wings && i.special
    // Next-gen, for a person: above walking pace Shift + throttle is a rear handbrake drift; below it,
    // holding Shift together with throttle enters precision creep (issue 463); holding Shift alone
    // enters rear-first ABS service braking (#550) so steering stays crisp without triggering handbraking.
    const humanNextGen = buggyNextGen.value && !this.shouldWingsBeOpen && !this.botDriven && !this.object.userData.autopilot
    const handbrakeGate = this.creep ? Math.max(buggyHandbrakeStop.value, buggyCreepSpeed.value + 1) : buggyHandbrakeStop.value
    const hasThrottle = Math.abs(raw.y) > THROTTLE_DEADZONE
    this.handbrake = i.brakes && humanNextGen && buggyHandbrakeGrip.value > 0 && hasThrottle && horizSpeedSq > handbrakeGate * handbrakeGate
    this.creep = i.brakes && !this.handbrake && humanNextGen && buggyCreepSpeed.value > 0 && hasThrottle
    this.serviceBrake = i.brakes && humanNextGen && !this.handbrake && !this.creep
    this.brakes = (i.brakes && !this.handbrake && !this.creep) || (!buggyNextGen.value && (this.standHold || (buggyIdleHold.value && idle && speedSq < AUTO_BRAKE_V2)))
    this.driftTrial.step(this.chassis === BUGGY_CHASSIS ? 'buggy' : null, this.handbrake, this.serviceBrake, dt)
    this.driftLock = this.driftTrial.lock()
    // Vhicl 266-270.
    this.inputSmoothed.lerp(raw, Math.min(1, dt * INPUT_SMOOTHING))
  }

  // ---- FixedUpdate, VB 153-542 -------------------------------------------------------

  private readonly up = new THREE.Vector3()
  private readonly down = new THREE.Vector3()
  private readonly origin = new THREE.Vector3()
  private readonly hitPoint = new THREE.Vector3()
  private readonly v1 = new THREE.Vector3()
  private readonly v2 = new THREE.Vector3()
  private readonly euler = new THREE.Vector3()
  private readonly vLocal = new THREE.Vector3()
  private readonly v3 = new THREE.Vector3()
  private readonly v4 = new THREE.Vector3()
  /** The drift probe's own scratch (#550), so a probed run reuses no other temporary. */
  private readonly vProbe = new THREE.Vector3()
  private readonly vFly = new THREE.Vector3()

  protected override bodyMass(): number { return this.ub.mass || this.body.mass() }
  protected override hasTireSolidContact(): boolean { return this.omniTireContacts > 0 }

  protected applyForces(dt: number): void {
    for (let i = 0; i < this.wheelCount; i++) this.lastSteer[i] = this.steer[i]
    const ub = this.ub
    const b = this.body
    const kinematic = this.stepPreReady ? this.stepKinematic : b.isKinematic()
    this.onLoop = this.onBank = false
    const tyreMoved = this.updateTyres(dt, kinematic)
    if (this.stepPreReady) ub.begin(this.liquidState.preV, this.liquidState.preW, tyreMoved ? undefined : this.stepPos, this.stepRot)
    else ub.begin()
    if (tyreMoved) {
      this.stepPos.x = ub.pos.x; this.stepPos.y = ub.pos.y; this.stepPos.z = ub.pos.z
    }
    const pos = ub.pos
    this.up.set(ub.r01, ub.r11, ub.r21)
    this.down.set(-ub.r01, -ub.r11, -ub.r21)
    const lv = kinematic ? this.carriedVelocity(pos, dt) : ub.linvel
    if (!kinematic) this.carriedValid = false
    this.feelBlow(lv, pos, dt, kinematic)
    const horizSpeedSq = lv.x * lv.x + lv.z * lv.z
    const speedSq = horizSpeedSq + lv.y * lv.y
    const myVelocity = Math.sqrt(speedSq)
    const S = buggySpeed.value
    const smoothed = this.inputSmoothed

    this.updateInput(dt, speedSq, horizSpeedSq)
    if (this.zorbed) {
      this.isInverted = false
      resetAirGyroState(this.airGyro)
      this.contactNormals.resetAll()
      this.brakes = false
      this.handbrake = false
      this.serviceBrake = false
      this.creep = false
      this.creepSteerBlend = 0
      this.stuckSteps = 0
      this.wheelsGrounded = 0
      this.omniTireContacts = 0
      this.omniTireDepth = 0
      this.omniContactHold = 0
      this.hitDistance.fill(-1)
      this.stuckBumpTime.fill(0)
      this.sliding.fill(false)
      this.steerFront = smoothWheelSteer(this.steerFront, 0, dt)
      this.steerRear = smoothWheelSteer(this.steerRear, 0, dt)
      for (let i = 0; i < this.wheelCount; i++) {
        this.wheelEffects[i].grounded = false
        this.wheelEffects[i].slip = 0
        const wheel = this.wheels[i]
        this.steer[i] = (wheel.front ? this.steerFront : this.steerRear) * wheel.steerShare
      }
      this.brakePower = 0
      this.regenForce = 0
      this.drive = 'hold'
      this.motorSpeed = Math.abs(this.motorSpeed) < 1e-4 ? 0 : this.motorSpeed * Math.max(0, 1 - MOTOR_DRAG * dt)
      this.wingTime = 0
      // The fast morph (zorb.morph 1 to 3, #226) folds the wings away within its own time, and
      // on the way out with Space held over (Input.pressSpecial) draws them unfolding from the
      // closing shell. Drawn only: they carry nothing until the ball is gone.
      const fast = zorbMorph.value > 0, fold = fast ? WING_FOLD_TURNS / Math.max(dt, this.zorb.transitionTime) : 8
      if (fast && !this.zorb.on && this.zorb.raw.special) this.wingState = this.wingState > 0.95 ? 1 : lerp(this.wingState, 1, Math.min(1, dt * fold))
      else this.wingState = this.wingState < 0.05 ? 0 : this.wingState * Math.max(0, 1 - fold * dt)
      this.areWingsOpen = this.wingsOpen = false
      // Keep the bare hull's vertical air resistance during an unsupported morph.
      if (fast && this.zorb.morphDir && !this.zorb.carried && !kinematic) {
        const vy = lv.y - (lv.y + this.ub.world.gravity.y * dt) * PREFAB_DRAG * dt
        b.setLinvel(this.v2.set(lv.x, vy, lv.z), true)
      }
      return
    }
    this.wingTime = this.shouldWingsBeOpen ? this.wingTime + dt : 0
    // Buggy.js 488 (Mars Explorer): no self righting inside a zorb ball.
    this.selfRight(dt, speedSq)
    // Body friction follows its settings live (cached in JS to skip per-step Rapier FFI calls).
    const bodyGrip = buggyBodyGrip.value
    if (bodyGrip !== this.lastBodyGrip) { this.lastBodyGrip = bodyGrip; this.hull.setFriction(bodyGrip) }
    const roofGrip = buggyRoofGrip.value
    if (roofGrip !== this.lastRoofGrip) { this.lastRoofGrip = roofGrip; this.roof.setFriction(roofGrip) }

    let wheelsAreTouchingGround = false
    this.totalSuspensionCompression = 0

    // Smart suspension, VB 160-176. Always on in Mira, driven by body speed, lerp rate 1.
    const invS = 1 / S
    const vOverS = myVelocity * invS
    const restTravel = this.chassis === BUGGY_CHASSIS ? buggyTravel.value : 0.4
    let desired = 0.5
    if (this.areWingsOpen) {
      if (!this.raycast(pos, this.v1.set(0, -1, 0), 5)) desired = 0
    } else {
      const fastRide = this.chassis.speedRideHeight ?? (buggyNextGen.value ? Math.min(restTravel, buggyRideHeight.value) : 0.1)
      desired = lerp(restTravel, fastRide, Math.min(1, vOverS)) + this.chassis.lift()
    }
    this.suspensionRange = lerp(this.suspensionRange, desired, dt * 1)
    this.updateMassProperties()
    // The rays reach the bottom of the tyre; the spring is measured as for the standard wheel,
    // over its travel above the hub (see springLength), so its rate per metre is unchanged.
    const rayLength = this.suspensionRange + this.wheelRadius
    const springLength = this.suspensionRange + this.chassis.wheelRadius
    const invSpringLength = 1 / springLength

    // Wing state, VB 199-213.
    if (this.shouldWingsBeOpen && this.wingState > 0.95) this.wingState = 1
    else if (!this.shouldWingsBeOpen && this.wingState < 0.05) this.wingState = 0
    else this.wingState = lerp(this.wingState, this.shouldWingsBeOpen ? 1 : 0, dt * WING_OPEN_SPEED)
    this.areWingsOpen = this.wingState > 0.01
    this.wingsOpen = this.areWingsOpen

    // Four wheel steering, VB 215-221. LookRotation((s, 0, 1 - |s|)) is a yaw of
    // atan2(s, 1 - |s|) toward Unity +X; turning right is negative yaw in our frame.
    const nextGen = buggyNextGen.value
    const gripFade = buggyGripFade.value
    const fast = myVelocity / gripFade
    const crabbing = this.crabWalkActive
    // While airborne with wings folded (and clear of water skipping or Cyber thrusters), unlock
    // 4WS to full steering reach at all speeds (#513) so spinning wheels provide smooth gyroscopic
    // roll and pitch authority for landings.
    // The shared liquid pass runs after the driver. Sample water at this pose
    // and reject old hull/skim flags on the first dry step, before latching input.
    const liquid = kinematic ? null : liquidKind(this.terrain, pos.x, pos.z)
    const waterNow = waterSinking.value && liquid === 'water' && hasWaterContact(b, this.terrain, pos, ub.q)
    const recentContact = this.lavaDepth > 0 || this.liquidState.skipping > 0 || this.liquidState.skimT > 0 ||
      this.liquidState.hullWet > 0 || this.liquidState.hull.mean > 0 || (!waterSinking.value && this.inLiquid)
    const onLiquidSurface = waterNow || (recentContact && liquid !== null &&
      inHullBand(pos.y, this.terrain.liquidHeightAt?.(pos.x, pos.z) ?? -Infinity, this.wingsOpen))
    const thrusterControlled = this.ownsQE && Math.abs(this.input.w) > 0.05
    const roughAssist = this.chassis === BUGGY_CHASSIS ? buggyRoughGroundAssist.value : 0
    // Lazily computed at most once per step while airborne (zero grounded cost; #4, #555).
    let stepClearance = NaN
    const getClearance = () => (Number.isNaN(stepClearance) ? (stepClearance = this.groundClearance(pos)) : stepClearance)
    // On rough ground (#4), delay airborne 4WS full-lock unlock until the vehicle clears a real jump
    // (past ECU grace and above low-bump-hop clearance) so brief bump hops do not land at +/-22.5 deg.
    const lowBumpHop = this.wheelsGrounded === 0 && roughAssist > 0 && (
      this.airGyro.airTime <= AIR_GYRO_GRACE ||
      getClearance() <= AIR_ROLL_CLEARANCE_LO
    )
    const airborne4ws = this.wheelsGrounded === 0 && !lowBumpHop && !this.areWingsOpen && !this.shouldWingsBeOpen &&
      !crabbing && !onLiquidSurface && !thrusterControlled
    let targetFront = 0
    let targetRear = 0
    if (smoothed.x === 0) {
      targetFront = targetRear = 0
    } else if (crabbing) {
      // 4-track diagonal crab walk: every corner steers in phase up to maxSteerDeg (e.g. +/-15 deg).
      const lim = (this.chassis.maxSteerDeg ?? 15) * INV_DEG
      targetFront = targetRear = -smoothed.x * lim
    } else if (airborne4ws) {
      const airMaxRad = Math.min(buggyAirMaxSteer.value, this.chassis.maxSteerDeg ?? 90) * INV_DEG
      targetFront = -smoothed.x * airMaxRad
      targetRear = smoothed.x * airMaxRad
    } else {
      let s = smoothed.x * (lerp(30, 25, vOverS) * INV_90)
      targetFront = -Math.atan2(s, 1 - Math.abs(s))
      s = -smoothed.x * (lerp(30, 10, vOverS) * INV_90)
      // Next-gen: the rear wheels steer against the fronts when slow, then fade earlier (8 to
      // 18 m/s at default gripFade = 30) into buggy.rearSteerFast so highway speed transitions
      // cleanly into subtle in-phase 4WS instead of lingering counter-phase (#2091). During an
      // active Shift handbrake drift or ice/snow brake-spin (#2059), keep the stock 15 to 30 m/s
      // counter-phase fade and release in-phase rear stabilization so the tail steps out cleanly.
      if (nextGen) {
        const spinning = this.handbrake || this.brakeSpin.active
        const rsFrom = spinning ? gripFade * 0.5 : gripFade * (8 / 30)
        const rsTo = spinning ? gripFade : gripFade * (18 / 30)
        let rsFade = 0
        if (myVelocity >= rsTo) rsFade = 1
        else if (myVelocity > rsFrom) { const u = (myVelocity - rsFrom) / (rsTo - rsFrom); rsFade = u * u * (3 - 2 * u) }
        // Rear wheels that steer with the fronts would hold the tail in a spin (#2059) or handbrake drift (#2091).
        const rearFast = buggyRearSteerFast.value
        const effRearFast = rearFast < 0 ? (this.handbrake ? 0 : rearFast * this.brakeSpin.assist) : rearFast
        s *= lerp(1, effRearFast, rsFade)
      }
      targetRear = -Math.atan2(s, 1 - Math.abs(s))
      // Precision creep (issue 463) and stopped-on-brake full steering lock (#550): ease the
      // amplification smoothly (#674) so toggling brake at slow speed never snaps the wheels.
      const creepRange = buggyCreepSpeed.value + 1
      const brakeLock = this.serviceBrake && horizSpeedSq < creepRange * creepRange
      const wantCreepBlend = nextGen && (this.creep || brakeLock) && buggyCreepSteerScale.value > 1 ? 1 : 0
      const blendAlpha = 1 - Math.exp(-dt / DEFAULT_WHEEL_STEER_SMOOTH.tau)
      this.creepSteerBlend += (wantCreepBlend - this.creepSteerBlend) * blendAlpha
      if (Math.abs(this.creepSteerBlend - wantCreepBlend) < 1e-5) this.creepSteerBlend = wantCreepBlend
      if (this.creepSteerBlend > 0 && buggyCreepSteerScale.value > 1) {
        const scale = lerp(1, buggyCreepSteerScale.value, this.creepSteerBlend)
        targetFront = THREE.MathUtils.clamp(targetFront * scale, -CREEP_MAX_STEER, CREEP_MAX_STEER)
        targetRear = THREE.MathUtils.clamp(targetRear * scale, -CREEP_MAX_STEER, CREEP_MAX_STEER)
      }
    }
    // Body velocity and turn rate in the body's frame (Unity: x right, z forward; yaw left
    // positive), for the steering assist and the aerodynamics below.
    const vl = ub.inverseTransformDirectionUnity(lv, this.vLocal)
    const wv = ub.angvel
    const yawRate = wv.x * this.up.x + wv.y * this.up.y + wv.z * this.up.z
    const gripScale = this.chassis.gripScale ?? 1
    const powerScale = this.chassis.powerScale ?? 1
    const nextGenGrip = nextGen ? lerp(buggyGrip.value, buggySlide.value, Math.min(1, fast)) * gripScale : 0
    this.brakeSpin.step(this.input.brakes && nextGen && !this.creep && !this.shouldWingsBeOpen && !this.botDriven && !this.object.userData.autopilot, this.inputRaw.x, Math.sqrt(horizSpeedSq), yawRate, dt)
    const handbrakeEase = (this.handbrake ? 1 - buggyHandbrakeEase.value : 1) * this.brakeSpin.assist
    if (nextGen) {
      // Opposite front and rear angles turn on a radius of about WHEELBASE / (tan f + tan r).
      // Cap that sum so full lock asks for buggy.steerLimit times the grip the tyres have.
      // Skip speed-clamping while airborne so 4WS stays at max reach for mid-air attitude control (#513).
      if (!airborne4ws && (targetFront !== 0 || targetRear !== 0)) {
        const v2 = Math.max(speedSq, 1)
        // Precise up to half the grip fade speed (STEER_LIMIT_SLOW times the grip), easing to
        // buggy.steerLimit by the fade speed for planted roadway cornering (#2091). During an
        // active Shift handbrake pull, relax the cap so deliberate drifts still kick the tail out.
        const grip = nextGenGrip
        const loose = THREE.MathUtils.clamp(fast * 2 - 1, 0, 1)
        const highLimit = this.handbrake || this.brakeSpin.active ? Math.max(buggySteerLimit.value, 4) : buggySteerLimit.value
        const limit = lerp(Math.min(STEER_LIMIT_SLOW, highLimit), highLimit, loose)
        const cap = (this.hubZ * 2 * grip * buggyTraction.value * 9.81 * limit) / v2
        // Front minus rear: they add when opposed and cancel when the rear steers with the front.
        const tanF = Math.tan(targetFront), tanR = Math.tan(targetRear)
        const sum = Math.abs(tanF - tanR)
        if (sum > cap) {
          const f = cap / sum
          targetFront = Math.atan(tanF * f)
          targetRear = Math.atan(tanR * f)
        }
      }
      // Counter-steer assist (buggy.steerFollow). The limit above is measured from the body, so
      // once the body has slid further than that from its direction of travel no steering
      // could point the front wheels back along it: every tyre slid alike and the wheel did
      // nothing. Past FOLLOW_DEAD the front wheels swing to the direction the front axle is
      // travelling, and the driver's capped steering is added to that, so it always works the
      // front tyres either side of rolling free.
      // The driver wins: the assist fades as the steering input rises to buggy.steerOverride,
      // and it weakens with each wheel off the ground (last step's count), so a bounce over
      // rough ground does not swing the wheels while they cannot grip.
      // People only: bot pilots hold heavy lock and lean on the assist to come out of a spin.
      let override = !this.botDriven && buggySteerOverride.value > 0 ? Math.min(1, Math.abs(smoothed.x) / buggySteerOverride.value) : 0
      let followVel = 0
      if (myVelocity >= ASSIST_SPEED_FULL) followVel = 1
      else if (myVelocity > ASSIST_SPEED_MIN) { const u = (myVelocity - ASSIST_SPEED_MIN) / (ASSIST_SPEED_FULL - ASSIST_SPEED_MIN); followVel = u * u * (3 - 2 * u) }
      const rawGroundShare = this.wheelsGrounded * this.wheelShare
      const holdFrac = roughAssist > 0 && this.bumpGroundHold > 0 ? Math.min(1, this.bumpGroundHold / 0.18) : 0
      const groundShare = Math.max(rawGroundShare, rawGroundShare + (this.peakGroundShare - rawGroundShare) * holdFrac * roughAssist)
      const baseFollow = crabbing ? 0 : buggySteerFollow.value * handbrakeEase * followVel * groundShare
      let target = 0
      let followTravel = 0
      let effFollow = 0
      const isBuggyChassis = this.chassis === BUGGY_CHASSIS
      // Keep counter-steer alive smoothly down to low forward speed (0.5 m/s) during deep slides
      // instead of dropping abruptly to 0 at vl.z = 5 m/s while the vehicle still slides fast (#4).
      const minFollowFwd = isBuggyChassis ? 0.5 : ASSIST_SPEED_MIN * 0.5
      if (baseFollow > 0 && vl.z > minFollowFwd) {
        const fwdFade = isBuggyChassis ? Math.min(1, (vl.z - 0.5) / 2.5) : 1
        const travel = Math.atan2(-(vl.x - this.hubZ * yawRate), Math.max(vl.z, 1)) * DEG
        // When a rough-ground bump kicks the tail past 12 deg while holding turn lock (never during
        // Shift handbrake), ease steer override so counter-steer catches the slide on 1-2 wheels (#4).
        if (roughAssist > 0 && !this.handbrake && override > 0 && Math.abs(travel) > 12) {
          const excess = Math.min(1, (Math.abs(travel) - 12) / 18)
          override *= 1 - 0.65 * excess * roughAssist
        }
        const follow = baseFollow * fwdFade * (1 - override)
        if (follow > 0) {
          target = follow * Math.min(Math.min(FOLLOW_MAX, buggyFollowMax.value), Math.max(0, Math.abs(travel) - FOLLOW_DEAD)) * Math.sign(travel)
        }
        followTravel = travel
        effFollow = follow
      }
      let tau = buggyFollowSmoothing.value
      if (isBuggyChassis) {
        FOLLOW_UNWIND_IN.target = target
        FOLLOW_UNWIND_IN.travel = followTravel
        FOLLOW_UNWIND_IN.lastTravel = this.lastFollowTravel
        FOLLOW_UNWIND_IN.prevRate = this.followTravelRate
        FOLLOW_UNWIND_IN.dt = dt
        FOLLOW_UNWIND_IN.tau = tau
        FOLLOW_UNWIND_IN.held = this.followPast
        FOLLOW_UNWIND_IN.follow = effFollow
        FOLLOW_UNWIND_IN.dead = FOLLOW_DEAD
        FOLLOW_UNWIND_IN.max = Math.min(FOLLOW_MAX, buggyFollowMax.value)
        FOLLOW_UNWIND_IN.handbrake = this.handbrake
        const unwound = unwindFollow(FOLLOW_UNWIND_IN, FOLLOW_UNWIND_OUT)
        target = unwound.target
        tau = unwound.tau
        this.followTravelRate = unwound.rate
      }
      this.lastFollowTravel = followTravel
      let followAlpha = 1
      if (tau > 0) {
        if (dt !== this.lastFollowDt || tau !== this.lastFollowTau) {
          this.lastFollowDt = dt
          this.lastFollowTau = tau
          this.lastFollowAlpha = 1 - Math.exp(-dt / tau)
        }
        followAlpha = this.lastFollowAlpha
      }
      const followGoal = crabbing ? 0 : target
      this.followPast = this.followPast + (followGoal - this.followPast) * followAlpha
      if (Math.abs(this.followPast) < 1e-6 && followGoal === 0) this.followPast = 0
      if (this.followPast !== 0) targetFront = targetFront + this.followPast * INV_DEG
    }
    // Side-lying omni-tire cooperative steering (#1270): when lying on a side in tire contact
    // (wings folded, non-tracked), align rear wheels in-phase with the fronts so all 4 wheels
    // exert righting torque in the same roll direction instead of cancelling out in yaw.
    if (ub.r11 < OMNI_SUSPENSION_HANDOFF + 0.04 && (this.omniTireContacts > 0 || this.omniContactHold > 0) && !this.areWingsOpen && !crabbing && (this.chassis.dualRayReach ?? 0) === 0) {
      targetRear = targetFront
    }
    if (this.chassis.maxSteerDeg !== undefined) {
      const lim = this.chassis.maxSteerDeg * INV_DEG
      targetFront = THREE.MathUtils.clamp(targetFront, -lim, lim)
      targetRear = THREE.MathUtils.clamp(targetRear, -lim, lim)
    }
    // Enforce the shared steering-rack slew ceiling without double-filtering Buggy's already
    // smoothed inputSmoothed and followPast at 30 m/s (#674, preserving #4 real-ground stability).
    this.steerFront = smoothWheelSteer(this.steerFront, targetFront, dt, BUGGY_RACK_TUNE)
    this.steerRear = smoothWheelSteer(this.steerRear, targetRear, dt, BUGGY_RACK_TUNE)
    // Every wheel takes its end's angle; a tandem axle takes its share of it (WheelSpec.steerShare).
    for (let i = 0; i < this.wheelCount; i++) {
      const wheel = this.wheels[i]
      this.steer[i] = (wheel.front ? this.steerFront : this.steerRear) * wheel.steerShare
    }

    // VB 185-197: kinematic copies only place their wheels. Ours are remote players beyond
    // net.proxyRadius, carried along their owner's snapshots with the owner's input (see
    // RemotePlayer.steer). They take no forces, but the wings and steering above follow that
    // input, and the wheels here roll and slip with the body's motion over the ground, so a
    // distant buggy flies with its wings out and corners with its wheels turned.
    if (kinematic) {
      let grounded = 0, rolling = 0
      this.lastSteerQ = NaN
      for (let i = 0; i < this.wheelCount; i++) {
        ub.transformPointLocal(this.origins[i], this.origin)
        const hit = this.raycast(this.origin, this.down, rayLength)
        const eff = this.wheelEffects[i]
        eff.grounded = !!hit
        this.windX[i] = this.windZ[i] = 0
        this.sliding[i] = false
        if (!hit) {
          this.hitDistance[i] = -1
          eff.slip = 0
          continue
        }
        this.mountVelocity(i, lv)
        const toi = hit.timeOfImpact
        this.hitDistance[i] = toi
        this.hitCompress[i] = 1 - (toi - this.tyreExtra) * invSpringLength
        eff.point.set(
          this.origin.x + this.down.x * toi,
          this.origin.y + this.down.y * toi,
          this.origin.z + this.down.z * toi,
        )
        eff.normal.set(hit.normal.x, hit.normal.y, hit.normal.z)
        eff.slip = Math.abs(this.hitVelocity[i].x)
        rolling += this.hitVelocity[i].z
        grounded++
      }
      // Grounded wheels turn with the ground; in the air they spin down like a free motor.
      if (grounded) this.motorSpeed = rolling / grounded
      else this.motorSpeed -= this.motorSpeed * MOTOR_DRAG * dt
      this.wheelsGrounded = grounded
      // For the brake lamps, which light for regeneration (see update()).
      this.drive = buggyNextGen.value ? this.driveMode(smoothed.y, this.motorSpeed) : 'hold'
      this.applyExtraForces(dt, true)
      return
    }

    // Motor, VB 280-285.
    const prevMotorSpeed = this.motorSpeed
    if (this.chassis.topSpeed) {
      // Governed EV drivetrain (used by Cyber): mass-scaled low-end torque for brutal launch,
      // tapering smoothly to zero at the chassis's governed top speed. Buggy does not set topSpeed.
      const maxSpd = Math.max(5, this.chassis.topSpeed())
      const pwr = Math.max(0.2, (this.chassis.power?.() ?? 1) * powerScale)
      const dir = smoothed.y >= 0 ? 1 : -1
      const ratio = THREE.MathUtils.clamp((this.motorSpeed * dir) / maxSpd, 0, 1)
      const fade = 1 - ratio * ratio
      const massRatio = this.chassis.mass / MASS
      this.motorTorque = Math.max(
        1,
        13.2 * massRatio * pwr * (0.25 + 0.75 * fade) * Math.abs(this.areWingsOpen ? 0 : smoothed.y),
      )
      this.motorAccel = 39 * pwr * fade
    } else {
      const invTop = 0.1 * invS
      const speedRatio = this.motorSpeed * invTop
      this.motorTorque = Math.max(
        1,
        lerp(buggyPower.value * 5 * powerScale, 0, speedRatio) * Math.abs(this.areWingsOpen ? 0 : smoothed.y),
      )
      this.motorAccel = lerp(MAX_ACCELERATION * powerScale, 0, speedRatio)
    }
    const mass = ub.mass
    if (nextGen) this.drivetrain(dt, smoothed.y, vl.z)
    else {
      this.motorSpeed += (smoothed.y * this.motorAccel) / MOTOR_MASS * dt
      this.motorSpeed += (-this.motorSpeed * (this.brakes ? 50 : MOTOR_DRAG)) / this.motorTorque * dt
    }
    // Lava (liquidHull.ts) paddles the buggy along with its wheels, but they churn in thick goo:
    // drag the motor toward the body's speed so it cannot spin up unloaded and lurch when the
    // tyres bite again at the shore.
    // Water does the same more gently, so the wheels are not at full speed when they touch
    // the beach. inLiquid is last step's value here.
    const hull = this.liquidState.hull
    if (this.lavaDepth > 0 || this.inLiquid || hull.mean > 0) {
      const vf = vl.z
      const drag = this.lavaDepth > 0 || (hull.mean > 0 && hull.liquid === 'lava') ? LAVA_MOTOR_DRAG * Math.max(0.5, lavaThickness.value) : WATER_MOTOR_DRAG
      if (dt !== this.lastLiqDragDt || drag !== this.lastLiqDragVal) {
        this.lastLiqDragDt = dt
        this.lastLiqDragVal = drag
        this.lastLiqDragExp = Math.exp(-drag * dt)
      }
      this.motorSpeed = vf + (this.motorSpeed - vf) * this.lastLiqDragExp
    }
    // Next-gen updates the motor from all the wheels at once (Jacobi). Updating it wheel by
    // wheel, as VB 323 does, favours the left wheels and pulls the buggy right.
    this.motorStep = this.motorSpeed
    this.liquidState.wheelSpeed = this.motorSpeed
    this.liquidState.wheel.x = this.hubX
    this.liquidState.wheel.z = this.hubZ
    this.liquidState.wheel.radius = this.wheelRadius
    // The wheels' steer, for their sideways grip on water (skip.ts applyWetGrip).
    this.liquidState.wheel.steerFront = this.steer[this.firstFront]
    this.liquidState.wheel.steerRear = this.steer[this.firstRear]

    // Wheels, VB 288-332.
    const wasAirborne = this.wheelsGrounded === 0
    this.landingSlide = wasAirborne ? LANDING_SLIDE : Math.max(0, this.landingSlide - dt)
    let grounded = 0
    this.lastSteerQ = NaN
    const damp = TYRE_DAMP / dt
    const invMotorTorque = 1 / this.motorTorque
    const traction = buggyTraction.value * gripScale
    const landing = Math.min(1, this.landingSlide * INV_LANDING_HALF)
    const freeLongMass = 1 / (this.invTyreMass + this.wheelCount * invMotorTorque)
    const inverted = this.isInverted
    const shocksVal = buggyShocks.value
    const reboundVal = buggyRebound.value
    const bumpVal = buggyBumpStop.value
    const sideGripVal = buggySideGrip.value
    const sideHoldVal = buggySideHold.value
    const handbrakeGripVal = buggyHandbrakeGrip.value
    const share = this.wheelShare
    const creepCurvature = this.creep && this.hubZ > 1e-4
      ? (Math.tan(this.steerFront) - Math.tan(this.steerRear)) / (2 * this.hubZ)
      : 0
    const serviceBrakeMoving = this.serviceBrake && horizSpeedSq > HOLD_SPEED * HOLD_SPEED
    // Body broadside angle for axle-symmetric broadside grip reduction (#4): when the chassis is
    // sliding past SIDE_ANGLE_GRIP (40 deg) and the front wheels counter-steer into the slide,
    // keeping front tyres at 100% grip while rear tyres drop to 50% (or 13% after a landing hop)
    // inverts yaw balance and torque-spins the Buggy into an upright 180.
    const bodyHorizSq = vl.x * vl.x + vl.z * vl.z
    const bodyBroadsideAngle = this.chassis === BUGGY_CHASSIS &&
      bodyHorizSq > SIDE_SPEED_MIN * SIDE_SPEED_MIN &&
      Math.abs(vl.x) > Math.abs(vl.z) * TAN_SIDE_ANGLE_GRIP
      ? Math.atan2(Math.abs(vl.x), Math.abs(vl.z)) * DEG
      : 0
    const podReach = (this.chassis.dualRayReach ?? 0) * this.tyreSize
    const widthScale = (1 + (this.tyreSize - 1) * TYRE_WIDTH_RATE) * (this.chassis.wheelRadius / WHEEL_RADIUS)
    const wheelHalfWidth = TYRE_HALF_WIDTH * widthScale
    const buggyGroups = this.chassis === BUGGY_CHASSIS ? undefined : RAY_GROUPS
    // A blocked nose leaves the driven tyres slipping. Retain pressure against
    // the wall without letting rear traction jack up the front axle.
    const driveShare = this.chassis === BUGGY_CHASSIS && ub.r11 > OMNI_SUSPENSION_HANDOFF &&
      smoothed.y > THROTTLE_DEADZONE && !this.brakes && this.absorbWallImpact(dt) ? 0.15 : 1
    for (let i = 0; i < this.wheelCount; i++) {
      const worldOrigin = ub.transformPointLocal(this.origins[i], this.worldOrigins[i])
      const eff = this.wheelEffects[i]
      let toi = -1
      let effPx = 0, effPy = 0, effPz = 0
      let hitNormalX = 0, hitNormalY = 1, hitNormalZ = 0
      let hitCollider: RAPIER.Collider | null = null
      if (podReach > 0) {
        // Dual-ray track pod ground sampling: cast fore & aft under the triangular pod and take the
        // higher ground so tracks bridge ruts/bumps smoothly like Omega Tracks. Track the winning
        // ray's origin so `hitPoint` (`wheelEffects[i].point`) lies on the true ground plane (#639).
        let hit = this.raycast(worldOrigin, this.down, rayLength)
        let hitOx = worldOrigin.x, hitOy = worldOrigin.y, hitOz = worldOrigin.z
        const fx = -ub.r02 * podReach, fy = -ub.r12 * podReach, fz = -ub.r22 * podReach
        const foreOrigin = this.v1.set(worldOrigin.x + fx, worldOrigin.y + fy, worldOrigin.z + fz)
        const foreHit = this.raycast(foreOrigin, this.down, rayLength, 1)
        const aftOrigin = this.v2.set(worldOrigin.x - fx, worldOrigin.y - fy, worldOrigin.z - fz)
        const aftHit = this.raycast(aftOrigin, this.down, rayLength, 2)
        if (foreHit && (!hit || foreHit.timeOfImpact < hit.timeOfImpact)) {
          hit = foreHit
          hitOx = foreOrigin.x; hitOy = foreOrigin.y; hitOz = foreOrigin.z
        }
        if (aftHit && (!hit || aftHit.timeOfImpact < hit.timeOfImpact)) {
          hit = aftHit
          hitOx = aftOrigin.x; hitOy = aftOrigin.y; hitOz = aftOrigin.z
        }
        if (hit) {
          toi = hit.timeOfImpact
          effPx = hitOx + this.down.x * toi
          effPy = hitOy + this.down.y * toi
          effPz = hitOz + this.down.z * toi
          this.hitPoint.set(effPx, effPy, effPz)
          hitNormalX = hit.normal.x; hitNormalY = hit.normal.y; hitNormalZ = hit.normal.z
          hitCollider = hit.collider
        }
      } else {
        // Swept RoundCylinder wheel-volume contact centered at the true visual hub (steered multi-ray
        // fallback for bots, wall scrapes, or ray-only worlds, #691). Preserves `worldOrigin` as the
        // suspension spring lever arm so flat-ground roll stiffness stays identical.
        const wheel = this.wheels[i]
        const lx = wheel.side * this.hubX, ly = this.chassis.wheel.y, lz = -this.hubZ * wheel.axle
        const yaw = this.steer[i], cy = Math.cos(yaw), sy = Math.sin(yaw)
        BUGGY_VOL_Q.world = this.game.world
        BUGGY_VOL_Q.body = this.body
        BUGGY_VOL_Q.rays = this.rays
        BUGGY_VOL_Q.shapes = this.shapes
        BUGGY_VOL_Q.bx = pos.x + ub.r00 * lx + ub.r01 * ly + ub.r02 * lz
        BUGGY_VOL_Q.by = pos.y + ub.r10 * lx + ub.r11 * ly + ub.r12 * lz
        BUGGY_VOL_Q.bz = pos.z + ub.r20 * lx + ub.r21 * ly + ub.r22 * lz
        BUGGY_VOL_Q.qx = ub.q.x; BUGGY_VOL_Q.qy = ub.q.y; BUGGY_VOL_Q.qz = ub.q.z; BUGGY_VOL_Q.qw = ub.q.w
        BUGGY_VOL_Q.downX = this.down.x; BUGGY_VOL_Q.downY = this.down.y; BUGGY_VOL_Q.downZ = this.down.z
        BUGGY_VOL_Q.wsx = ub.r00 * cy - ub.r02 * sy; BUGGY_VOL_Q.wsy = ub.r10 * cy - ub.r12 * sy; BUGGY_VOL_Q.wsz = ub.r20 * cy - ub.r22 * sy
        BUGGY_VOL_Q.wfx = -(ub.r02 * cy + ub.r00 * sy); BUGGY_VOL_Q.wfy = -(ub.r12 * cy + ub.r10 * sy); BUGGY_VOL_Q.wfz = -(ub.r22 * cy + ub.r20 * sy)
        BUGGY_VOL_Q.yaw = yaw
        BUGGY_VOL_Q.radius = this.wheelRadius
        BUGGY_VOL_Q.halfWidth = wheelHalfWidth
        BUGGY_VOL_Q.reach = this.suspensionRange
        BUGGY_VOL_Q.probe = this.botDriven ? BUGGY_BOT_PROBE : BUGGY_PROBE
        BUGGY_VOL_Q.widthScale = widthScale
        BUGGY_VOL_Q.filterGroups = buggyGroups
        // A nose-up impact turns chassis down toward the wall. Reject vertical faces before
        // choosing among the tread hits so the wheel can still find the floor below it (#1121).
        BUGGY_VOL_Q.minNormalY = this.chassis === BUGGY_CHASSIS && ub.r11 > 0 ? WALL_NORMAL_Y : -Infinity
        BUGGY_VOL_Q.groundMin = omniSuspensionGroundMin(0.2, this.omniTireContacts > 0 || this.omniContactHold > 0)
        BUGGY_VOL_Q.botDriven = this.botDriven
        BUGGY_VOL_Q.smoother = this.contactNormals
        BUGGY_VOL_Q.wheelIndex = i
        BUGGY_VOL_Q.dt = dt
        if (castWheelVolume(BUGGY_VOL_Q, BUGGY_VOL_HIT)) {
          toi = BUGGY_VOL_HIT.drop + this.wheelRadius
          // Keep tyre force application aligned with `worldOrigin` (VB 73 RAY_OUTSET) so cornering
          // roll/yaw lever arms match flat-ground tuning, while `eff.point` uses the true tread contact.
          this.hitPoint.set(
            worldOrigin.x + this.down.x * toi,
            worldOrigin.y + this.down.y * toi,
            worldOrigin.z + this.down.z * toi,
          )
          effPx = BUGGY_VOL_HIT.px; effPy = BUGGY_VOL_HIT.py; effPz = BUGGY_VOL_HIT.pz
          hitNormalX = BUGGY_VOL_HIT.nx; hitNormalY = BUGGY_VOL_HIT.ny; hitNormalZ = BUGGY_VOL_HIT.nz
          hitCollider = BUGGY_VOL_HIT.collider
        }
      }
      if (toi < 0 || !hitCollider) {
        this.hitDistance[i] = -1
        this.stuckBumpTime[i] = 0
        eff.grounded = false
        eff.slip = 0
        this.windX[i] = this.windZ[i] = 0
        this.sliding[i] = false
        continue
      }
      wheelsAreTouchingGround = true
      grounded++
      // Match free-air wheel spin to ground speed on first touchdown when wheels were spun opposite
      // to forward travel (e.g. after pulling the nose up with S in mid-air) so landing never slams
      // reverse brakes when coasting or resuming forward throttle (#692).
      if (wasAirborne && grounded === 1 && nextGen && vl.z > 2 && this.motorSpeed < 0) {
        this.motorSpeed = this.motorStep = vl.z
      }
      const prevToi = this.hitDistance[i]
      this.hitDistance[i] = toi
      this.hitCompress[i] = 1 - (toi - this.tyreExtra) * invSpringLength
      this.totalSuspensionCompression += this.hitCompress[i]

      const loop = loopSurfaces.has(hitCollider)
      const bank = !loop && bankedSurfaces.has(hitCollider)
      if (loop) this.onLoop = true
      if (bank) this.onBank = true
      const target = supportingVehicle(hitCollider)
      if (target) this.wheelSupportBody = target
      const pv = ub.velocityAtPoint(worldOrigin, this.v3)
      if (target) {
        this.hitPoint.set(effPx, effPy, effPz)
        const surface = target.velocityAtPoint(this.hitPoint)
        pv.x -= surface.x; pv.y -= surface.y; pv.z -= surface.z
      }
      this.mountVelocity(i, pv)
      const hitVel = this.hitVelocity[i]
      // Sustained bump-stop phantom-rebound bleed (#776). On a nose-down chassis moving forward,
      // forward speed leaks `+speed * sin(pitch)` into `hitVel.y`. When a wheel stays pinned in
      // the bump stop without actually extending (`extRate < 0.5 * hitVel.y`), Baja's asymmetric
      // rebound (`2.4x`) plus bump-stop bleed (`2.925x`) creates negative effective stiffness and
      // self-locks the chassis onto its skid plate for seconds. Dwell-gating (`0.10..0.24 s`) keeps
      // transient bumps, whoops, drops, and cornering roll swings untouched while guaranteeing
      // smooth recovery from any sustained bottom-out tuck.
      const bumpStart = this.chassis.wheelRadius + (BUMP_START - WHEEL_RADIUS)
      const inBump = toi - this.tyreExtra < bumpStart - 0.02
      const extRate = prevToi >= 0 && dt > 0 ? (toi - prevToi) / dt : (pv.x * hitNormalX + pv.y * hitNormalY + pv.z * hitNormalZ)
      // On the circuit a small chassis pitch at speed can look like several
      // m/s of rebound even when travel is stationary. Damp actual travel
      // on the continuous deck, using the contact normal on touchdown.
      const deck = this.chassis === BUGGY_CHASSIS && (loop || bank)
      if (nextGen && deck) hitVel.y = extRate
      const fastStraight = Math.abs(vl.z) > 14 && Math.abs(vl.x) <= Math.abs(vl.z) * 0.22
      if (nextGen && inBump && fastStraight && hitVel.y > 0.3 && extRate < hitVel.y * 0.5) {
        this.stuckBumpTime[i] = Math.min(0.4, this.stuckBumpTime[i] + dt)
      } else {
        this.stuckBumpTime[i] = Math.max(0, this.stuckBumpTime[i] - dt * 4)
      }
      const stuckBlend = this.stuckBumpTime[i] > 0.10 ? Math.min(1, (this.stuckBumpTime[i] - 0.10) / 0.14) : 0
      const realReboundShare = stuckBlend > 0 && hitVel.y > 1e-4
        ? 1 - stuckBlend * (1 - (extRate > 0 ? Math.min(1, extRate / hitVel.y) : 0))
        : 1
      // Keep the #691 plunge guard when actively compressing into the bump stop with false positive hitVel.y.
      if (
        nextGen && reboundVal > 1 && ub.r11 > 0.7 && prevToi >= 0 && toi < prevToi &&
        pv.y < -0.5 && hitVel.y > 0 && Math.abs(hitVel.x) < Math.abs(hitVel.z) && toi - this.tyreExtra < bumpStart
      ) {
        hitVel.y = 0
      }
      eff.grounded = true
      eff.point.set(effPx, effPy, effPz)
      eff.normal.set(hitNormalX, hitNormalY, hitNormalZ)
      eff.slip = Math.abs(hitVel.x)

      // Preserve the classic carry assist for loose scenery only. Vehicle slip and
      // damping already use relative velocity and exchange impulses at the tread.
      const other = target ? null : hitCollider.parent()
      if (other && other.isDynamic()) {
        const ov = other.velocityAtPoint(this.hitPoint)
        this.v2.set((ov.x - pv.x) * share, (ov.y - pv.y) * share, (ov.z - pv.z) * share)
        ub.addVelocityChangeAtPosition(this.v2, this.hitPoint)
      }

      if (nextGen) {
        const load = this.tyre(i, dt, nextGenGrip, mass, damp, invMotorTorque, traction, landing, freeLongMass, inverted, shocksVal, reboundVal, bumpVal, sideGripVal, sideHoldVal, handbrakeGripVal, creepCurvature, serviceBrakeMoving, realReboundShare, bodyBroadsideAngle, target, driveShare, deck)
        if (!inverted && load !== 0) ub.addForceAtPosition(this.v2.set(this.up.x * load, this.up.y * load, this.up.z * load), worldOrigin)
        continue
      }
      const friction =
        traction * 13 * lerp(0.5, 1, this.hitCompress[i]) * Math.max(1, (20 - hitVel.length()) * 0.25) *
        gripAt(this.terrain, this.hitPoint.x, this.hitPoint.z, this.hitPoint.y)
      // Vector3.Min against (1000, 1000, 1000): an upper clamp only, as in the source.
      const fx = Math.min(-hitVel.x * friction, 1000) // Sideslip
      // As with the classic force clamp, limit what reaches the road. Keep the
      // motor's slip damping intact so a stalled wheel cannot wind up indefinitely.
      const fz = Math.min(-(hitVel.z - this.motorSpeed) * friction, 1000) * (this.motorSpeed > hitVel.z ? driveShare : 1)
      if (this.lastSteerQ === 0) ub.transformDirectionUnity(fx, 0, fz, this.v2)
      else ub.transformDirectionUnity(fx * this.steerCos - fz * this.steerSin, 0, fx * this.steerSin + fz * this.steerCos, this.v2)
      ub.addForceAtPosition(this.v2, this.hitPoint)
      reactAt(target, this.hitPoint, this.v2.x, this.v2.y, this.v2.z, dt)
      this.motorSpeed += (hitVel.z - this.motorSpeed) * friction * dt * invMotorTorque
      if (!inverted) {
        const spring = this.suspensionForce(i, dt, mass, false, shocksVal, reboundVal, bumpVal)
        const f = vehicleLoad(target, spring, hitVel.y, mass, this.wheelCount, dt, 9.81)
        reactAt(target, this.hitPoint, this.up.x * f, this.up.y * f, this.up.z * f, dt)
        ub.addForceAtPosition(this.v2.set(this.up.x * f, this.up.y * f, this.up.z * f), worldOrigin)
      }
    }
    if (nextGen && grounded > 0 && this.drive === 'drive' && !this.brakes && !this.creep && Math.abs(smoothed.y) > THROTTLE_DEADZONE) this.driveFloor(smoothed.y)
    this.wheelsGrounded = grounded
    if (grounded >= 3) {
      this.bumpGroundHold = 0.18
      this.peakGroundShare = grounded * this.wheelShare
    } else {
      this.bumpGroundHold = Math.max(0, this.bumpGroundHold - dt)
    }
    this.landedThisStep = wasAirborne && grounded > 0
    if (this.landedThisStep) this.landingImpact = Math.max(0, -lv.y)

    // Omni-angle tire-to-terrain collision and spinning-tread rotational torque (#1270).
    const buggySuspGroundMin = omniSuspensionGroundMin(0.2, this.omniTireContacts > 0 || this.omniContactHold > 0)
    this.omniTireContacts = 0
    this.omniTireDepth = 0
    const rawThrottle = Math.abs(this.input.y) > THROTTLE_DEADZONE ? this.input.y : 0
    if (podReach === 0 && !this.areWingsOpen && (this.isLocal || this.botDriven) && !this.isFlipping) {
      for (let i = 0; i < this.wheelCount; i++) {
        const wheel = this.wheels[i], ow = this.omniWheels[i]
        const hitD = this.hitDistance[i]
        ow.lx = wheel.side * this.hubX
        ow.ly = this.chassis.wheel.y - (hitD >= 0 ? hitD - this.wheelRadius : this.suspensionRange)
        ow.lz = -this.hubZ * wheel.axle
        ow.side = wheel.side
        ow.steer = this.steer[i]
        ow.radius = this.wheelRadius
        ow.halfWidth = wheelHalfWidth
        ow.groundedBySuspension = hitD >= 0
      }
      const buggyOmniGrip = (nextGen ? nextGenGrip : buggyGrip.value * gripScale) * traction
      BUGGY_OMNI_CTX.world = this.game.world
      BUGGY_OMNI_CTX.body = b
      BUGGY_OMNI_CTX.rays = this.rays
      BUGGY_OMNI_CTX.terrain = this.terrain
      BUGGY_OMNI_CTX.px = pos.x; BUGGY_OMNI_CTX.py = pos.y; BUGGY_OMNI_CTX.pz = pos.z
      BUGGY_OMNI_CTX.r00 = ub.r00; BUGGY_OMNI_CTX.r10 = ub.r10; BUGGY_OMNI_CTX.r20 = ub.r20
      BUGGY_OMNI_CTX.r01 = ub.r01; BUGGY_OMNI_CTX.r11 = ub.r11; BUGGY_OMNI_CTX.r21 = ub.r21
      BUGGY_OMNI_CTX.r02 = ub.r02; BUGGY_OMNI_CTX.r12 = ub.r12; BUGGY_OMNI_CTX.r22 = ub.r22
      BUGGY_OMNI_CTX.comX = ub.com.x; BUGGY_OMNI_CTX.comY = ub.com.y; BUGGY_OMNI_CTX.comZ = ub.com.z
      BUGGY_OMNI_CTX.vx = lv.x; BUGGY_OMNI_CTX.vy = lv.y; BUGGY_OMNI_CTX.vz = lv.z
      BUGGY_OMNI_CTX.avx = wv.x; BUGGY_OMNI_CTX.avy = wv.y; BUGGY_OMNI_CTX.avz = wv.z
      BUGGY_OMNI_CTX.mass = mass
      BUGGY_OMNI_CTX.ix = this.inertia.x; BUGGY_OMNI_CTX.iy = this.inertia.y; BUGGY_OMNI_CTX.iz = this.inertia.z
      BUGGY_OMNI_CTX.gravity = Math.max(1, -ub.world.gravity.y)
      BUGGY_OMNI_CTX.grip = buggyOmniGrip
      BUGGY_OMNI_CTX.dt = dt
      BUGGY_OMNI_CTX.throttle = rawThrottle !== 0 ? rawThrottle : smoothed.y
      BUGGY_OMNI_CTX.brakes = this.brakes
      BUGGY_OMNI_CTX.botDriven = this.botDriven
      BUGGY_OMNI_CTX.inLiquid = onLiquidSurface
      BUGGY_OMNI_CTX.groundMin = buggySuspGroundMin
      BUGGY_OMNI_CTX.chassisSafeX = Math.min(0.55, this.chassis.skid.half.x * 0.45)
      BUGGY_OMNI_CTX.chassisSafeY = this.chassis.skid.center.y + 0.15
      BUGGY_OMNI_CTX.raySlot = 7
      BUGGY_OMNI_CTX.wheelCount = this.wheelCount
      BUGGY_OMNI_CTX.wheels = this.omniWheels
      const omni = solveOmniTireContacts(BUGGY_OMNI_CTX, BUGGY_OMNI_OUT)
      this.omniTireContacts = omni.contacts
      this.omniTireDepth = omni.maxDepth
      this.omniContactHold = omni.contacts > 0 ? 0.4 : Math.max(0, this.omniContactHold - dt)
      if (omni.contacts > 0) {
        ub.addForce(this.v2.set(omni.fx, omni.fy, omni.fz))
        ub.addTorque(this.v3.set(omni.tx, omni.ty, omni.tz))
      }
    } else {
      this.omniContactHold = 0
    }

    if (nextGen && !this.shouldWingsBeOpen && !this.isInverted) this.aero(dt, mass, myVelocity, grounded, vl.x, yawRate, smoothed.x, pos, crabbing ? 0 : handbrakeEase)
    const roofGrounded = grounded === 0 && ub.r11 < 0.25 && (
      pos.y - this.terrain.heightAt(pos.x, pos.z) <= 1.4
      || this.rays.cast(ub.world, this.v1.set(pos.x, pos.y, pos.z), this.v2.set(0, -1, 0), 1.4, true, RAPIER.QueryFilterFlags.EXCLUDE_SENSORS, groups(GROUP_VEHICLE, GROUP_TERRAIN), this.body, 3) !== null
    )
    const creepBlocked = this.creep && getClearance() <= AIR_ROLL_CLEARANCE_LO
    const gyroAirborne = grounded === 0 && this.omniTireContacts === 0 && !creepBlocked && !roofGrounded && this.wingState < 0.5 && !this.shouldWingsBeOpen && !onLiquidSurface && !thrusterControlled
    // Arming (#712): the raw pedals decide what is held; an input changed with the wheels off the
    // ground reaches the gyro on that step. Held unchanged from takeoff, it reads as coasting.
    BUGGY_ARM_IN.throttle = rawThrottle
    BUGGY_ARM_IN.brakes = this.brakes || this.handbrake
    stepAirArming(this.airGyro, gyroAirborne, dt, BUGGY_ARM_IN)
    const armed = armedAirInput(this.airGyro, BUGGY_ARM_IN, BUGGY_ARM_OUT)
    const armedThrottle = armed.throttle
    const gyroCommand = armed.brakes || Math.abs(armedThrottle) > THROTTLE_DEADZONE
    // The tire solver needed a provisional motor speed before probing the road.
    // With no tire load, start from the same wheel speed and use the accepted
    // pedal instead. Ground smoothing can still be driving forward on reversal.
    if (nextGen && gyroAirborne && !this.input.brakes && this.airGyro.forwardArmed && (armedThrottle !== 0 || this.input.z === 0)) {
      this.motorSpeed = prevMotorSpeed
      this.drivetrain(dt, armedThrottle, vl.z)
      this.motorStep = this.liquidState.wheelSpeed = this.motorSpeed
    }
    stepAirGyroState(this.airGyro, gyroAirborne, dt, !this.input.brakes && armedThrottle !== 0)
    // An armed command acts inside the airtime grace too; the grace still keeps coasting roll quiet.
    if (gyroAirborne && (this.airGyro.airTime > AIR_GYRO_GRACE || gyroCommand)) {
      this.applyAirborneGyro(dt, smoothed, armedThrottle, armed.brakes, prevMotorSpeed, wv, getClearance)
    }
    if (this.shouldWingsBeOpen) this.fly(dt, myVelocity, smoothed, grounded, onLiquidSurface)
    else if (nextGen) {
      // The tyres do the braking and the parking, so only the free rolling drag remains.
      ub.maxAngularVelocity = 7
      ub.angularDrag = 0.2
      ub.drag = 0.01
    } else {
      // Brakes and drag, VB 483-520. Brakes only bite with the wheels down and not bottomed out.
      const eligible = wheelsAreTouchingGround && this.totalSuspensionCompression <= 1
      ub.maxAngularVelocity = 7
      if (this.brakes && eligible && Math.abs(smoothed.y) > 0.01) {
        ub.drag = 2
        ub.angularDrag = 1
      } else if (this.brakes && eligible && myVelocity < 1.5) {
        ub.drag = 50
        ub.maxAngularVelocity = 0
        this.motorSpeed = 0
      } else if (this.brakes && eligible && myVelocity < 10) {
        ub.drag = 10
      } else {
        ub.angularDrag = 0.2
        ub.drag = 0.01
      }
    }

    // Water: float and paddle (Mars Explorer Buggy.js 435-475, see lava.ts), after drag like the
    // original. applyLava does nothing in lava, which is sticky instead: the base class applies
    // that after this controller and sets inLiquid, lavaDepth and stuck.
    this.lavaInput.x = smoothed.x
    this.lavaInput.y = smoothed.y
    this.lavaInput.wingsOpen = this.areWingsOpen
    this.inLiquid = waterSinking.value ? waterNow : applyLava(ub, this.parts.floatPoints, this.liquidAtBound, this.lavaInput)

    // With both wheels on one side unloaded, the remaining suspension resists
    // roll relative to its contact plane. A banked road is the local reference.
    const downSide = nextGen && grounded * 2 === this.wheelCount && !inverted && !this.areWingsOpen ? this.oneSideDown() : 0
    if (downSide !== 0) {
      // The contact plane of the side that is down: its wheels' normals, front to rear.
      const normal = this.v2.set(0, 0, 0)
      for (let i = 0; i < this.wheelCount; i++) if (this.wheels[i].side === downSide) normal.add(this.wheelEffects[i].normal)
      normal.normalize()
      const lean = normal.x * ub.r00 + normal.y * ub.r10 + normal.z * ub.r20
      const rollRate = ub.angvel.x * ub.r02 + ub.angvel.y * ub.r12 + ub.angvel.z * ub.r22
      ub.addRelativeTorqueAcceleration(0, 0, -80 * lean - 12 * rollRate, dt)
    }
    this.applyExtraForces(dt, false)
    // Front track wall & vehicle climbing (Cyber Tracks): protruding leading front track pods bite
    // vertical walls, steep rocks, and other vehicles under forward throttle.
    if (this.chassis.wallClimb && !this.zorbed && !this.brakes && smoothed.y > THROTTLE_DEADZONE) {
      const climbGroups = WHEEL_CLIMB_GROUPS
      const climbReach = 1.15
      const dir = this.v1.set(-ub.r02 * 0.98 + ub.r01 * 0.2, -ub.r12 * 0.98 + ub.r11 * 0.2, -ub.r22 * 0.98 + ub.r21 * 0.2)
      const g = -ub.world.gravity.y
      const reachZ = (this.chassis.dualRayReach ?? 0.4) * this.tyreSize
      for (let i = 0; i < 2; i++) {
        const o = this.origins[i]
        const lx = o.x, ly = o.y - this.suspensionRange * 0.45, lz = o.z - reachZ
        const ox = pos.x + ub.r00 * lx + ub.r01 * ly + ub.r02 * lz
        const oy = pos.y + ub.r10 * lx + ub.r11 * ly + ub.r12 * lz
        const oz = pos.z + ub.r20 * lx + ub.r21 * ly + ub.r22 * lz
        this.ray.origin.x = ox; this.ray.origin.y = oy; this.ray.origin.z = oz
        const wall = this.rays.cast(ub.world, this.ray.origin, dir, climbReach, true, RAPIER.QueryFilterFlags.EXCLUDE_SENSORS, climbGroups, this.body, 3)
        if (!wall || wall.normal.y > 0.85) continue
        const bite = smoothed.y * (1 - (wall.timeOfImpact / climbReach) * 0.35)
        const liftF = mass * g * 0.95 * bite
        const pressF = mass * g * 0.35 * bite
        const wx = -ub.r02 * pressF - wall.normal.x * pressF * 0.2
        const wy = liftF + Math.max(0, -ub.r12) * pressF
        const wz = -ub.r22 * pressF - wall.normal.z * pressF * 0.2
        const hitAt = this.v2.set(ox + dir.x * wall.timeOfImpact, oy + dir.y * wall.timeOfImpact, oz + dir.z * wall.timeOfImpact)
        reactAt(supportingVehicle(wall.collider), hitAt, wx, wy, wz, dt)
        // Blend force partly at contact (nose-up climb) and partly at body centre to avoid flipping back.
        ub.addForce(this.v3.set(wx * 0.55, wy * 0.55, wz * 0.55))
        ub.addForceAtPosition(this.v3.set(wx * 0.45, wy * 0.45, wz * 0.45), hitAt)
      }
    }
    ub.flush(dt)
  }

  /** True when a subclass toggles 4-corner in-phase diagonal crab walk (e.g. Cyber Tracks Space toggle). */
  protected get crabWalkActive(): boolean { return false }
  /** True when a vehicle-specific booster (e.g. Cyber Q grounded boost) wants tyres to roll freely instead of parking-hold. */
  protected get freeRoll(): boolean { return false }
  /** Subclass hook for vehicle-specific actuators (e.g. Cyber cold-gas thrusters, Omega crab-walk). */
  protected applyExtraForces(_dt: number, _kinematic: boolean): void {}

  /** A tall tyre reaches a wall before the skid. If the hull takes the entire
   * impact above the centre of mass, the rear tyres can lever the nose over it
   * even without any front traction (#1121). Resolve the closing speed along
   * the wall normal over two physics ticks, leaving steering and grip alone. */
  private absorbWallImpact(dt: number): boolean {
    const { pos, linvel, r02, r22, world, mass } = this.ub
    const dir = this.v1.set(-r02, 0, -r22).normalize()
    const speed = dir.dot(linvel)
    const nose = Math.max(BUGGY_NOSE, this.hubZ + this.wheelRadius)
    const from = this.v2.set(pos.x, pos.y + HULL_CUT, pos.z)
    const reach = nose + Math.max(WHEEL_RADIUS, speed * 2 * dt)
    const hit = this.rays.cast(world, from, dir, reach, true,
      RAPIER.QueryFilterFlags.EXCLUDE_SENSORS, groups(GROUP_WHEEL, GROUP_TERRAIN), this.body, 3)
    if (!hit || Math.abs(hit.normal.y) >= WALL_NORMAL_Y || hit.collider.parent()?.isDynamic()) return false
    const n = hit.normal
    const facing = -(dir.x * n.x + dir.z * n.z)
    if (facing < 0.5) return false
    const gap = Math.max(0, hit.timeOfImpact - nose) * facing
    const closing = -(linvel.x * n.x + linvel.z * n.z)
    const excess = closing - gap / (2 * dt)
    if (excess > 0) this.ub.addForce(this.v2.set(n.x, 0, n.z).multiplyScalar(excess * mass / dt))
    return true
  }

  /** Vertical clearance above terrain or decks minus rest ride height (m), used to gate low bump hops (#4, #555). */
  private groundClearance(pos: THREE.Vector3): number {
    const restH = this.restHeight()
    let clearance = pos.y - this.terrain.heightAt(pos.x, pos.z) - restH
    if (clearance > AIR_ROLL_CLEARANCE_LO) {
      const hit = this.rays.cast(
        this.ub.world,
        this.v1.set(pos.x, pos.y, pos.z),
        this.v2.set(0, -1, 0),
        restH + AIR_ROLL_CLEARANCE_HI,
        true,
        RAPIER.QueryFilterFlags.EXCLUDE_SENSORS,
        groups(GROUP_VEHICLE, GROUP_TERRAIN),
        this.body,
        3,
      )
      if (hit) clearance = Math.min(clearance, hit.timeOfImpact - restH)
    }
    return clearance
  }

  /**
   * Mid-air wheel rotational inertia and 4WS gyroscopic attitude control (#513, #570):
   * routed through shared BrushDrivetrain.airborneGyro with airtime grace gating so brief bump
   * unloading never pops wheelies while real jumps retain crisp pitch and roll authority.
   */
  private applyAirborneGyro(dt: number, smoothed: THREE.Vector4, gyroThrottle: number, gyroBrakes: boolean, prevMotorSpeed: number, wv: THREE.Vector3, getClearance: () => number): void {
    const pitchGain = buggyAirGyroPitch.value
    const rollGain = buggyAirGyroRoll.value
    const airRollGain = buggyAirRoll.value
    if (pitchGain <= 0 && rollGain <= 0 && airRollGain <= 0) return
    const ub = this.ub
    const invRadius = 1 / Math.max(0.25, this.wheelRadius)
    const cosSteer = Math.cos(this.steerFront)
    const deltaOmega = THREE.MathUtils.clamp((this.motorSpeed - prevMotorSpeed) * invRadius, -30, 30)
    BUGGY_GYRO_IN.throttle = gyroThrottle
    // Braking spinning wheels in mid-air arrests wheel angular momentum and tugs the nose down,
    // but holding brakes on already-stopped wheels must not invent continuous pitch torque and
    // front-flip an airborne buggy onto its roof.
    const wheelsSpinning = Math.abs(prevMotorSpeed) > 1 || Math.abs(this.motorSpeed) > 1
    BUGGY_GYRO_IN.brakes = gyroBrakes && wheelsSpinning
    BUGGY_GYRO_IN.steerRate = 0
    BUGGY_GYRO_IN.steerAngle = this.steerFront
    BUGGY_GYRO_IN.wheelSpin = this.motorSpeed * invRadius
    BUGGY_GYRO_IN.wheelAccel = deltaOmega / Math.max(dt, 1e-3)
    BUGGY_GYRO_IN.airTime = this.airGyro.airTime
    BUGGY_GYRO_IN.armed = gyroBrakes || gyroThrottle !== 0
    BUGGY_GYRO_IN.spool = this.airGyro.spool
    BUGGY_GYRO_IN.pitchRate = wv.x * ub.r00 + wv.y * ub.r10 + wv.z * ub.r20
    BUGGY_GYRO_IN.rollRate = wv.x * ub.r02 + wv.y * ub.r12 + wv.z * ub.r22
    BUGGY_GYRO_IN.steer = smoothed.x
    BUGGY_GYRO_IN.rightY = ub.r10
    BUGGY_GYRO_IN.upY = ub.r11
    BUGGY_GYRO_IN.airRollStrength = airRollGain
    BUGGY_GYRO_IN.groundClearance = airRollGain > 0 ? getClearance() : undefined
    const g = airborneGyro(BUGGY_GYRO_IN, pitchGain * (0.65 + 0.35 * cosSteer), BUGGY_GYRO_OUT, rollGain, AIR_GYRO_MAX_RATE)
    this.airGyro.pitch = g.pitch
    if (g.pitch !== 0 || g.roll !== 0) {
      // Pitch reaction torque (+g.pitch = nose UP about local +X; Unity addRelativeTorqueAcceleration negates X).
      ub.addRelativeTorqueAcceleration(-g.pitch, 0, g.roll, dt)
    }
  }

  /**
   * Ease the tyre size toward buggy.tyreSize at TYRE_GROW_RATE and move the hubs and rays with
   * it. A tyre grows from where it touches the ground: with any wheel down, the body is lifted
   * by the change in radius (along its own up axis, without touching its velocity), so the
   * springs see the same compression and nothing is thrown upward. A kinematic copy takes its
   * height from its owner's snapshots, which already include the lift.
   */
  private updateTyres(dt: number, kinematic: boolean, snap = false): boolean {
    const target = this.chassis.tyreSize()
    if (this.tyreSize === target) return false
    const next = snap ? target : moveToward(this.tyreSize, target, TYRE_GROW_RATE * dt)
    const g = tyreGeometry(next, this.chassis)
    const lift = g.radius - this.wheelRadius
    this.tyreSize = next
    this.wheelRadius = g.radius
    this.tyreExtra = g.radius - this.chassis.wheelRadius
    this.hubX = g.x
    this.hubZ = g.z
    this.updateMassProperties()
    for (let i = 0; i < this.wheelCount; i++) rayOrigin(this.wheels[i], this.origins[i], g.x, g.z, g.widthScale, this.chassis.wheel.y)
    this.skin?.setTyreScale?.(next, g.widthScale)
    for (const eff of this.wheelEffects) eff.width = g.widthScale
    for (const w of this.fbWheels) w.scale.set(g.widthScale, next, next)
    if (!snap && !kinematic && this.wheelsGrounded > 0) {
      const t = this.stepPreReady ? this.stepPos : this.body.translation()
      const r = this.stepPreReady ? this.stepRot : this.body.rotation()
      const up = this.v3.copy(UP).applyQuaternion(this.qDrive.set(r.x, r.y, r.z, r.w)).multiplyScalar(lift)
      this.body.setTranslation({ x: t.x + up.x, y: t.y + up.y, z: t.z + up.z }, true)
      return true
    }
    return false
  }

  /** -1 or 1 when every wheel of that side is on the ground and none of the other side is; else 0. */
  private oneSideDown(): -1 | 0 | 1 {
    let side: -1 | 0 | 1 = 0
    for (let i = 0; i < this.wheelCount; i++) {
      if (!this.wheelEffects[i].grounded) continue
      if (side === 0) side = this.wheels[i].side
      else if (side !== this.wheels[i].side) return 0
    }
    return side
  }

  private readonly blowLast = new THREE.Vector3()
  private blowValid = false
  private blowWait = 0
  /**
   * Tell the skin's force fields when the buggy takes a blow: any sudden change of velocity,
   * whether from the ground, another vehicle, a shove, or the wings taking the whole load of
   * a buggy that was moving across them. The fields flash at the side the blow came from and
   * a ring runs across them (BuggySkin.fieldHit). Visual only.
   */
  private feelBlow(lv: RAPIER.Vector, pos: THREE.Vector3, dt: number, kinematic: boolean): void {
    this.blowWait = Math.max(0, this.blowWait - dt)
    // A fast Zorb morph lifting or lowering the car on its ball is not a blow (zorb.ts `carry`).
    if (this.blowValid && !kinematic && !this.zorb.carried && this.blowWait === 0 && this.skin?.fieldHit) {
      const dv = this.v1.set(lv.x - this.blowLast.x, lv.y - this.blowLast.y, lv.z - this.blowLast.z)
      const feltSq = dv.lengthSq()
      if (feltSq > BLOW_MIN * BLOW_MIN) {
        const felt = Math.sqrt(feltSq)
        // The body was pushed along dv, so the blow landed on the side facing against it.
        this.skin.fieldHit(this.v2.copy(pos).addScaledVector(dv, -1.2 / felt), THREE.MathUtils.clamp(felt / BLOW_FULL, 0.2, 1.2))
        this.blowWait = BLOW_GAP
      }
    }
    this.blowLast.set(lv.x, lv.y, lv.z)
    this.blowValid = !kinematic
  }

  private readonly carriedLast = new THREE.Vector3()
  private readonly carried = new THREE.Vector3()
  private carriedValid = false
  /**
   * Velocity of a kinematic copy, from how far it was carried since the last step. Rapier
   * reports none for a remote copy in the game (the same reason Vehicle.postPhysics measures
   * a kinematic zorb this way). A move faster than CARRIED_MAX is a teleport or a whole tile
   * shift at the world seam, not motion.
   */
  private carriedVelocity(pos: THREE.Vector3, dt: number): THREE.Vector3 {
    const v = this.carried
    if (this.carriedValid) v.subVectors(pos, this.carriedLast).divideScalar(dt)
    else v.set(0, 0, 0)
    if (v.lengthSq() > CARRIED_MAX * CARRIED_MAX) v.set(0, 0, 0)
    this.carriedLast.copy(pos)
    this.carriedValid = true
    return v
  }

  /**
   * Wheel i's frame (body turned by its steering yaw about +Y) and its mount's world velocity `pv`
   * in that frame as Unity components (x lateral, z forward), into hitVelocity[i]. Returns `pv`.
   */
  private lastSteerQ = NaN
  private steerCos = 1
  private steerSin = 0
  private mountVelocity<V extends RAPIER.Vector>(i: number, pv: V): V {
    const steer = this.steer[i]
    const hv = this.ub.inverseTransformDirectionUnity(pv, this.hitVelocity[i])
    if (steer === 0) {
      this.lastSteerQ = 0
      this.steerCos = 1
      this.steerSin = 0
      return pv
    }
    if (i === 0 || steer !== this.lastSteerQ) {
      this.steerCos = Math.cos(steer)
      this.steerSin = Math.sin(steer)
      this.lastSteerQ = steer
    }
    const bx = hv.x, bz = hv.z
    hv.x = bx * this.steerCos + bz * this.steerSin
    hv.z = -bx * this.steerSin + bz * this.steerCos
    return pv
  }

  /**
   * Suspension force along the body's up axis for grounded wheel i. Classic is VB 340: a damper
   * on the mount's vertical speed plus a spring on compression, stiffer with wings open.
   * Next-gen adds a progressive bump stop near full compression (wings shut): the spring rises
   * with the square of the depth into the stop, then linearly, and the damper stiffens with it,
   * so a hard hit is absorbed before the body strikes the ground and bounces off it. The damper
   * is also firmer on rebound than on compression (buggy.rebound). Next-gen never pulls: a wheel cannot hold the body down to the ground.
   */
  private suspensionForce(i: number, dt: number, mass: number, nextGen: boolean, shocks: number, rebound: number, bump: number, realReboundShare = 1, deck = false): number {
    const wings = this.areWingsOpen
    const isBuggy = this.chassis === BUGGY_CHASSIS
    // Scale spring stiffness by (4 / wheelCount) and shock damping by (tyreMass / (MASS / 4)) so
    // heavier 4x4 and 6x6 trucks keep the exact same damping ratio as the 4-wheel Buggy (Buggy = 1.0x).
    const springMult = isBuggy ? buggySpringRate.value : 1
    const springBase = 20 * mass * (4 / this.wheelCount) * (this.chassis.springScale ?? 1) * springMult
    const dampMassScale = this.tyreMass / (MASS * 0.25)
    let damper = -this.hitVelocity[i].y * shocks * 0.8 * dampMassScale * (this.chassis.shockScale ?? 1) * (wings ? 3 : 1)
    let spring = this.hitCompress[i] * springBase * (wings && this.wheels[i].front ? 8 : 1)
    if (!nextGen) return damper + spring
    if (!wings) {
      // Rebound: the wheel is extending. Damping it harder keeps a compressed spring from
      // flinging the body up and pitching it as it leaves a crest.
      const reboundScale = rebound * (this.chassis.reboundScale ?? 1)
      const effBump = bump * (this.chassis.bumpScale ?? 1)
      const bumpDamp = isBuggy ? buggyBumpDamp.value : BUMP_DAMP
      const bumpStart = this.chassis.wheelRadius + (BUMP_START - WHEEL_RADIUS)
      const x = effBump > 0 || bumpDamp > 0 ? Math.max(0, (bumpStart - (this.hitDistance[i] - this.tyreExtra)) * INV_BUMP_SPAN) : 0
      if (isBuggy) {
        BAJA_SHOCK_OPTS.vN = this.hitVelocity[i].y
        BAJA_SHOCK_OPTS.share = this.tyreMass
        BAJA_SHOCK_OPTS.dt = dt
        const gravity = Math.max(1, -this.ub.world.gravity.y)
        BAJA_SHOCK_OPTS.gravity = gravity
        BAJA_SHOCK_OPTS.bumpRebound = BAJA_BUMP_REBOUND * realReboundShare
        const effRebound = 1 + (reboundScale - 1) * realReboundShare
        // At 90 m/s a 50 m loop needs 162 m/s² of normal acceleration.
        // Six lunar g would cap the spring at just 9.72 m/s². Reserve
        // the last 20 cm for a progressive mechanical stop, still using
        // the shock's damping and stability limits.
        const stop = deck ? this.tyreMass * 180 : 0
        BAJA_SHOCK_OPTS.loadMax = deck ? 24 * 9.81 / gravity : 6
        return progressiveSuspensionLoad(spring, damper, effRebound, x, effBump * springBase + stop, bumpDamp, BAJA_SHOCK_OPTS)
      }
      if (damper < 0) damper *= reboundScale
      if (x > 0) {
        spring += effBump * springBase * (x < 1 ? x * x : 2 * x - 1)
        damper *= 1 + bumpDamp * Math.min(1, x)
      }
    }
    return Math.max(0, damper + spring)
  }

  /**
   * Next-gen tyre force for grounded wheel i (see tyreMass). Uses this step's ray hit:
   * hitVelocity (mount velocity in wheel space), hitCompress, hitPoint and cached steer trig.
   * Returns the suspension load computed for this wheel so the caller can apply it directly.
   */
  private tyre(
    i: number,
    dt: number,
    grip: number,
    mass: number,
    damp: number,
    invMotorTorque: number,
    traction: number,
    landing: number,
    freeLongMass: number,
    inverted: boolean,
    shocks: number,
    rebound: number,
    bump: number,
    sideGrip: number,
    sideHold: number,
    handbrakeGrip: number,
    creepCurvature: number,
    serviceBrakeMoving: boolean,
    realReboundShare = 1,
    bodyBroadsideAngle = 0,
    target: RAPIER.RigidBody | null = null,
    driveShare = 1,
    deck = false,
  ): number {
    const hv = this.hitVelocity[i]
    const eff = this.wheelEffects[i]
    // Load is the force the suspension pass applies at this wheel; cache for the suspension pass.
    const spring = inverted ? 0 : this.suspensionForce(i, dt, mass, true, shocks, rebound, bump, realReboundShare, deck)
    const load = vehicleLoad(target, spring, hv.y, mass, this.wheelCount, dt, 9.81)
    this.suspForce[i] = load
    // Longitudinal slip acts on the body and the motor together; locked brakes make the motor
    // immovable. Mass terms follow the classic motor reaction (VB 323): dv = F dt / torque.
    const slipX = hv.x
    // Throttle-on handbrake drift loosens the rear wheels (2 and 3 on 4x4; tandem rear axles on
    // 6x6 with a higher rear-grip floor so 4 rear wheels do not dump two-thirds of lateral stability at once).
    // Off-throttle service braking (#550) brakes the rear axle first at full grip while keeping
    // front ABS lateral steering priority so the vehicle both slows down and turns cleanly.
    const isFront = this.wheels[i].front
    const rearLoose = this.handbrake && !isFront
    const serviceAbs = this.serviceBrake && serviceBrakeMoving
    const travelSq = slipX * slipX + hv.z * hv.z
    const fastTravel = travelSq > SIDE_SPEED_MIN * SIDE_SPEED_MIN
    // Skip Math.atan2 and Math.sqrt during normal driving where neither handbrake recovery nor >40 deg broadside runs.
    const absSlipX = Math.abs(slipX), absHvZ = Math.abs(hv.z)
    const needSlipAngle = rearLoose || (fastTravel && absSlipX > absHvZ * TAN_SIDE_ANGLE_GRIP)
    const slipAngle = needSlipAngle ? Math.atan2(absSlipX, absHvZ) * DEG : 0
    // As the tail steps out, let the rear tyres roll again. This leaves more of
    // their friction budget available to catch the slide under steering.
    let recovery = 0
    if (rearLoose && slipAngle > 0) {
      if (slipAngle >= SIDE_ANGLE_GRIP) recovery = 1
      else { const u = slipAngle / SIDE_ANGLE_GRIP; recovery = u * u * (3 - 2 * u) }
    }
    // During precision creep (issue 463), give each wheel its exact geometric arc speed on the
    // 4WS turning circle (4/6-motor electric differential) so inner and outer tyres never fight.
    let wheelTarget = this.motorStep
    if (this.creep && creepCurvature !== 0) {
      const o = this.origins[i]
      const scale = (1 + creepCurvature * o.x) * this.steerCos + (creepCurvature * -o.z) * this.steerSin
      wheelTarget = this.motorStep * THREE.MathUtils.clamp(scale, 0.1, 2.2)
    }
    const slipZ = rearLoose ? hv.z * (1 - recovery) * this.driftLock : this.serviceBrake ? hv.z : hv.z - wheelTarget
    // Each wheel drives its share of the motor; all of them see the same motor speed this step.
    const locked = rearLoose || this.serviceBrake || this.brakes || this.creep || this.drive === 'regen' || this.drive === 'hold'
    const longMass = locked ? this.tyreMass : freeLongMass
    let fx: number, fz: number
    if (this.chassis === BUGGY_CHASSIS) {
      fx = brushForce(this.windX, i, slipX, dt, this.tyreMass, TYRE_BRUSH)
      fz = brushForce(this.windZ, i, slipZ, dt, longMass, TYRE_BRUSH)
    } else {
      this.windX[i] += slipX * dt
      this.windZ[i] += slipZ * dt
      fx = -this.tyreMass * (slipX * damp + this.windX[i] * TYRE_K)
      fz = -longMass * (slipZ * damp + this.windZ[i] * TYRE_K)
    }
    // Friction falls to SLIDE_RATIO of its peak as the contact patch slips faster (a Stribeck curve),
    // so a tyre that has let go keeps most of its bite while it is only just sliding. ABS
    // keeps braking at the peak.
    const slipSq = slipX * slipX + slipZ * slipZ
    let slip = -1
    let mu: number
    if (locked) {
      mu = grip
    } else if (slipSq <= SLIP_GRIP * SLIP_GRIP) {
      mu = grip
    } else if (slipSq >= SLIP_SLIDE * SLIP_SLIDE) {
      mu = grip * SLIDE_RATIO
    } else {
      slip = Math.sqrt(slipSq)
      const u = (slip - SLIP_GRIP) / (SLIP_SLIDE - SLIP_GRIP)
      mu = grip * lerp(1, SLIDE_RATIO, u * u * (3 - 2 * u))
    }
    const hbBase = this.wheelCount > 4
      ? lerp(handbrakeGrip, 1, this.wheels[i].steerShare < 1 ? 0.6 : 0.45)
      : handbrakeGrip
    const rearShare = rearLoose ? lerp(this.driftTrial.rearGrip(this.brakeSpin.rearGrip(hbBase)), 1, recovery)
      : !isFront && !serviceAbs ? this.driftTrial.releaseGrip(hbBase) : 1
    mu *= rearShare
    // A tyre dragged sideways lets go. Steering works the tyre at a modest angle to its travel
    // (the buggy drifts at 20 to 40 degrees), and there it keeps its full grip. Past that, as
    // when the buggy lands or spins broadside, friction falls to buggy.sideGrip, so it slides
    // and bounces on instead of stopping dead. Only at speed: a parked or crawling tyre holds.
    // On Buggy, include bodyBroadsideAngle so counter-steered front wheels never retain full
    // friction while the rear axle drops into broadside slide (#4 front/rear grip inversion).
    const broadsideAngle = bodyBroadsideAngle > slipAngle ? bodyBroadsideAngle : slipAngle
    if (fastTravel && broadsideAngle > SIDE_ANGLE_GRIP) {
      const travel = Math.sqrt(travelSq)
      let ba = 1
      if (broadsideAngle < SIDE_ANGLE_SLIDE) { const u = (broadsideAngle - SIDE_ANGLE_GRIP) / (SIDE_ANGLE_SLIDE - SIDE_ANGLE_GRIP); ba = u * u * (3 - 2 * u) }
      let bt = 1
      if (travel < SIDE_SPEED_FULL) { const u = (travel - SIDE_SPEED_MIN) / (SIDE_SPEED_FULL - SIDE_SPEED_MIN); bt = u * u * (3 - 2 * u) }
      const broadside = ba * bt
      // On the ground a slide keeps buggy.sideHold of the tyre's grip, so it can be caught;
      // the full drop to buggy.sideGrip is for the moments after a landing.
      const floor = lerp(Math.max(sideGrip, sideHold * mu), sideGrip, landing)
      mu = Math.min(mu, lerp(mu, floor, broadside))
    }
    // What the wheel is on: ice slides, wet shallows a little (surfaceGrip.ts).
    const ground = gripAt(this.terrain, this.hitPoint.x, this.hitPoint.z, this.hitPoint.y)
    this.brakeSpin.feel(ground)
    const cap = load === 0 ? 0 : mu * traction * load * ground
    // Regen is torque limited: past its force the wheel turns with the ground, not the motor.
    const regenCap = this.drive === 'regen' && !this.brakes && !rearLoose && !this.serviceBrake ? this.regenForce * this.wheelShare : Infinity
    let sliding: boolean
    if (serviceAbs) {
      const brakeShare = isFront ? buggyFrontBrakeBias.value : 1
      const sideCap = isFront ? 0.74 : 0.64
      lateralPriorityBrake(fx, fz, cap, brakeShare, sideCap, BRAKE_OUT)
      fx = BRAKE_OUT.side
      fz = BRAKE_OUT.along
      this.windX[i] *= BRAKE_OUT.sideKeep
      this.windZ[i] *= BRAKE_OUT.alongKeep
      sliding = BRAKE_OUT.sideKeep < 1 || BRAKE_OUT.alongKeep < 1
    } else {
      const fCircle = this.chassis === BUGGY_CHASSIS ? frictionCircle(fx, fz, cap) : (fx * fx + fz * fz > cap * cap ? cap / Math.hypot(fx, fz) : 1)
      sliding = fCircle < 1
      if (sliding) {
        // Saturated: the brush cannot wind up any further than the friction it can carry.
        fx *= fCircle
        fz *= fCircle
        this.windX[i] *= fCircle
        this.windZ[i] *= fCircle
      }
    }
    this.sliding[i] = sliding
    if (Math.abs(fz) > regenCap) {
      const f = regenCap / Math.abs(fz)
      fz *= f
      this.windZ[i] *= f
    }
    let spinDrive = 0
    if (this.brakeSpin.weight > 0) {
      const o = this.origins[i]
      SPIN_OUT.side = fx; SPIN_OUT.along = fz; SPIN_OUT.drive = 0
      // With the throttle held the motor pulls on the outside wheels, and feels it.
      const pull = this.handbrake ? -freeLongMass * (hv.z - this.motorStep) * damp : 0
      this.brakeSpin.tyre(SPIN_OUT, o.x, o.z - this.chassis.comZ, this.lastSteerQ === 0 ? 1 : this.steerCos, this.lastSteerQ === 0 ? 0 : this.steerSin,
        slipX, hv.z, this.tyreMass, dt, pull, rearShare > 0.05 ? cap / rearShare : cap)
      fx = SPIN_OUT.side; fz = SPIN_OUT.along
      spinDrive = SPIN_OUT.drive
    }
    if (fz > 0) fz *= driveShare
    if (this.lastSteerQ === 0) this.ub.transformDirectionUnity(fx, 0, fz, this.v2)
    else this.ub.transformDirectionUnity(fx * this.steerCos - fz * this.steerSin, 0, fx * this.steerSin + fz * this.steerCos, this.v2)
    if (driftForceProbe) {
      const fx2 = this.v2.x, fz2 = this.v2.z
      if (this.lastSteerQ === 0) this.ub.transformDirectionUnity(0, 0, fz, this.vProbe)
      else this.ub.transformDirectionUnity(-fz * this.steerSin, 0, fz * this.steerCos, this.vProbe)
      driftForceProbe(isFront, fx2, fz2, this.vProbe.x, this.vProbe.z)
    }
    const relief = this.chassis.rollRelief ?? 0
    if (relief > 0) {
      const p = this.body.translation()
      const drop = (p.x - this.hitPoint.x) * this.up.x + (p.y - this.hitPoint.y) * this.up.y + (p.z - this.hitPoint.z) * this.up.z
      const lift = relief * Math.max(0, drop)
      this.v1.set(this.hitPoint.x + this.up.x * lift, this.hitPoint.y + this.up.y * lift, this.hitPoint.z + this.up.z * lift)
      this.ub.addForceAtPosition(this.v2, this.v1)
    } else {
      this.ub.addForceAtPosition(this.v2, this.hitPoint)
    }
    reactAt(target, this.hitPoint, this.v2.x + this.up.x * load, this.v2.y + this.up.y * load, this.v2.z + this.up.z * load, dt)
    const reaction = (locked ? 0 : fz) * this.brakeSpin.assist + spinDrive
    if (reaction !== 0) this.motorSpeed -= reaction * dt * invMotorTorque
    eff.slip = sliding ? (slip >= 0 ? slip : Math.sqrt(slipSq)) : 0
    return load
  }

  /**
   * Next-gen aerodynamics with the wings shut (not from Mira), all growing with speed:
   * - downforce (buggy.downforce) along the body's down axis, only in proportion to the wheels
   *   on the ground, so it adds grip at speed without shortening a jump;
   * - a tail fin (buggy.fin): a side force at the tail against its sideways motion, which
   *   turns the buggy to point where it is going, on the ground, and in the air only with
   *   buggy.finAir;
   * - the stability assist (buggy.stability): a damper on the turn rate while the steering is
   *   let go, at speed, with at least two wheels down.
   * `side` is the body's rightward speed and `yawRate` its turn rate, left positive.
   */
  private aero(dt: number, mass: number, speed: number, grounded: number, side: number, yawRate: number, steerInput: number, pos: THREE.Vector3, handbrakeEase: number): void {
    const ub = this.ub
    const absSteer = Math.abs(steerInput)
    const down = buggyDownforce.value + buggyCornerDownforce.value * absSteer
    if (down > 0 && grounded > 0) {
      const k = Math.min(speed, AERO_SPEED_MAX) * INV_AERO_SPEED
      const df = down * 9.81 * mass * k * k * (grounded * this.wheelShare)
      ub.addForce(this.v2.set(this.down.x * df, this.down.y * df, this.down.z * df))
    }
    // The fin and the stability damper exist to catch slides; the handbrake eases them (buggy.handbrakeEase).
    const fin = buggyFin.value * handbrakeEase
    if (this.chassis === BUGGY_CHASSIS) {
      const finZ = FIN_Z * (this.hubZ / WHEEL_POS.z)
      if (fin > 0 && speed > 1 && (grounded > 0 || buggyFinAir.value)) {
        BUGGY_FIN_TUNE.finCoeff = FIN; BUGGY_FIN_TUNE.yawStability = 0
        BUGGY_FIN_TUNE.aeroMax = AERO_SPEED_MAX; BUGGY_FIN_TUNE.assistFrom = ASSIST_SPEED_MIN; BUGGY_FIN_TUNE.assistTo = ASSIST_SPEED_FULL
        BUGGY_FIN_STATE.sideSpeed = side; BUGGY_FIN_STATE.yawRate = yawRate; BUGGY_FIN_STATE.speed = speed
        BUGGY_FIN_STATE.finZ = finZ; BUGGY_FIN_STATE.steer = absSteer; BUGGY_FIN_STATE.strength = fin
        BUGGY_FIN_STATE.mass = mass; BUGGY_FIN_STATE.yawInertia = 1
        const fOut = finStability(BUGGY_FIN_STATE, BUGGY_FIN_TUNE, BUGGY_FIN_OUT)
        const right = this.v2.set(ub.r00 * fOut.side, ub.r10 * fOut.side, ub.r20 * fOut.side)
        ub.addForceAtPosition(right, this.v1.set(pos.x + ub.r02 * finZ, pos.y + ub.r12 * finZ, pos.z + ub.r22 * finZ))
      }
      const roughAssist = buggyRoughGroundAssist.value
      const stabilityGrounded = grounded >= 2 || (roughAssist > 0 && grounded >= 1 && this.bumpGroundHold > 0)
      // Keep mild yaw-rate damping smoothly active during normal cornering (retaining 50% at full
      // steering input) so the rear stays planted on high-speed roadway turns, while letting the
      // Shift handbrake ease it out cleanly via handbrakeEase and full steering fade (#2091).
      const stabSteer = this.handbrake || this.brakeSpin.active ? absSteer : absSteer * 0.5
      if (stabilityGrounded && speed > ASSIST_SPEED_MIN && stabSteer < 1 && buggyStability.value > 0 && handbrakeEase > 0) {
        BUGGY_FIN_TUNE.finCoeff = 0; BUGGY_FIN_TUNE.yawStability = buggyStability.value
        BUGGY_FIN_TUNE.aeroMax = AERO_SPEED_MAX; BUGGY_FIN_TUNE.assistFrom = ASSIST_SPEED_MIN; BUGGY_FIN_TUNE.assistTo = ASSIST_SPEED_FULL
        BUGGY_FIN_STATE.sideSpeed = side; BUGGY_FIN_STATE.yawRate = yawRate; BUGGY_FIN_STATE.speed = speed
        BUGGY_FIN_STATE.finZ = finZ; BUGGY_FIN_STATE.steer = stabSteer; BUGGY_FIN_STATE.strength = handbrakeEase
        BUGGY_FIN_STATE.mass = mass; BUGGY_FIN_STATE.yawInertia = 1
        const yOut = finStability(BUGGY_FIN_STATE, BUGGY_FIN_TUNE, BUGGY_FIN_OUT)
        if (yOut.yawTorque !== 0) {
          ub.addTorqueAcceleration(this.v2.set(this.up.x * yOut.yawTorque, this.up.y * yOut.yawTorque, this.up.z * yOut.yawTorque), dt)
        }
      }
      // Mid-turn crest yaw-rate damping (#4): when an Assisted/Balanced/Planted buggy launches off
      // a rough-ground crest while turning (grounded === 0, finAir off), gently damp residual yaw
      // rate so it does not spin 60+ deg sideways in midair before touchdown. Strictly yaw-rate
      // only: zero torque when yawRate === 0 (no artificial weathervaning), zero pitch/roll
      // auto-level, and off while skipping/skimming liquid or lying on a door (ub.r11 <= 0.25).
      const hasAssist = buggyFin.value > 0 || buggyStability.value > 0 || buggySteerFollow.value > 0
      const liquidFree = !this.inLiquid && this.lavaDepth <= 0 &&
        this.liquidState.skipping <= 0 && this.liquidState.skimT <= 0 &&
        this.liquidState.hullWet <= 0 && this.liquidState.hull.mean <= 0
      if (roughAssist > 0 && grounded === 0 && hasAssist && liquidFree && ub.r11 > 0.25 && !this.handbrake && !buggyFinAir.value && speed > ASSIST_SPEED_MIN && handbrakeEase > 0 && Math.abs(yawRate) > 1e-4) {
        let airSpeedScale = 1
        if (speed < ASSIST_SPEED_FULL) {
          const u = (speed - ASSIST_SPEED_MIN) / (ASSIST_SPEED_FULL - ASSIST_SPEED_MIN)
          airSpeedScale = u * u * (3 - 2 * u)
        }
        const ay = -3.2 * roughAssist * handbrakeEase * airSpeedScale * yawRate
        ub.addTorqueAcceleration(this.v2.set(this.up.x * ay, this.up.y * ay, this.up.z * ay), dt)
      }
      return
    }
    if (fin > 0 && speed > 1 && (grounded > 0 || buggyFinAir.value)) {
      // Scale the tail-fin arm with wheelbase (equals FIN_Z identically on Buggy) so longer,
      // higher-inertia trucks like Cyber 4x4 and Leviathan 6x6 get proportional yaw damping.
      const finZ = FIN_Z * (this.hubZ / WHEEL_POS.z)
      // The tail (our +Z) moves right when the body does, and left of that as it yaws left.
      const tailSide = side + finZ * yawRate
      const scale = -fin * FIN * mass * tailSide * Math.min(speed, AERO_SPEED_MAX)
      const right = this.v2.set(ub.r00 * scale, ub.r10 * scale, ub.r20 * scale)
      ub.addForceAtPosition(right, this.v1.set(pos.x + ub.r02 * finZ, pos.y + ub.r12 * finZ, pos.z + ub.r22 * finZ))
    }
    if (grounded >= 2 && speed > ASSIST_SPEED_MIN && absSteer < 1) {
      let assistVel = 1
      if (speed < ASSIST_SPEED_FULL) { const u = (speed - ASSIST_SPEED_MIN) / (ASSIST_SPEED_FULL - ASSIST_SPEED_MIN); assistVel = u * u * (3 - 2 * u) }
      const assist = buggyStability.value * handbrakeEase * assistVel * (1 - absSteer)
      if (assist > 0) {
        const ay = -assist * yawRate
        ub.addTorqueAcceleration(this.v2.set(this.up.x * ay, this.up.y * ay, this.up.z * ay), dt)
      }
    }
  }

  /**
   * Next-gen electric drivetrain, modelled on a one-pedal EV but with coasting at speed so a
   * tapped throttle holds a speed:
   * - drive: throttle along the direction of travel (or from rest) runs the classic motor.
   * - coast: no throttle above HOLD_SPEED. The motor freewheels with buggy.coastDrag.
   * - regen: the reverse key while rolling forward. The motor decelerates the wheels at
   *   buggy.regen g, torque limited, until the buggy is nearly stopped; then the key reverses.
   *   The forward key never regenerates: it always drives (see driveFloor()).
   * - hold: no throttle below HOLD_SPEED. The motor eases to zero and stays there, and the
   *   tyres' static friction parks the buggy, slopes included. No brake drag freeze.
   * In regen and hold the motor is a fixed reference the tyres pull the body toward.
   */
  private drivetrain(dt: number, y: number, vf: number): void {
    this.drive = this.driveMode(y, vf)
    if (this.serviceBrake && this.wheelsGrounded > 0) {
      this.motorSpeed = Math.abs(vf) > HOLD_SPEED ? vf * (1 - 0.18 * buggyFrontBrakeBias.value) : 0
      return
    }
    if (this.brakes) {
      // On the ground the hubs lock immediately; in free air calipers bleed off unloaded wheel
      // momentum smoothly so braking arrests spinning wheels (nose-down gyro) without inventing
      // perpetual pitch torque once the wheels have stopped.
      this.motorSpeed = this.wheelsGrounded > 0 ? 0 : moveToward(this.motorSpeed, 0, 32 * dt)
      return
    }

    if (this.drive === 'hold') {
      this.motorSpeed = this.standHold ? 0 : moveToward(this.motorSpeed, 0, HOLD_DECEL * dt)
    } else if (this.drive === 'regen') {
      const brakeG = Math.max(buggyRegen.value, this.chassis.reverseBrakeG ?? 0)
      const decel = brakeG * 9.81 * Math.abs(y)
      // Start from the wheels' actual speed so a motor still spinning from wheelspin cannot
      // read as regen, then pull it toward zero.
      if (Math.sign(this.motorSpeed) !== Math.sign(vf) || Math.abs(this.motorSpeed) > Math.abs(vf)) this.motorSpeed = vf
      this.motorSpeed = moveToward(this.motorSpeed, 0, decel * dt)
      this.regenForce = this.chassis.mass * decel * REGEN_TORQUE_MARGIN
    } else if (this.drive === 'coast') {
      this.motorTorque = 1
      this.motorSpeed -= this.motorSpeed * buggyCoastDrag.value * dt
    } else if (this.creep) {
      const target = Math.sign(y) * buggyCreepSpeed.value * Math.min(1, Math.abs(y))
      this.motorSpeed = moveToward(this.motorSpeed, target, CREEP_ACCEL * dt)
    } else {
      this.motorSpeed += (y * this.motorAccel) / MOTOR_MASS * dt
      this.motorSpeed -= (this.motorSpeed * MOTOR_DRAG) / this.motorTorque * dt
      if (this.wheelsGrounded > 0) this.driveFloor(y)
    }
  }

  /** Which drivetrain state throttle `y` asks for at forward speed `vf` (see drivetrain()). */
  private driveMode(y: number, vf: number): MiraBuggy['drive'] {
    if (this.brakes || this.standHold) return 'hold'
    if (Math.abs(y) <= THROTTLE_DEADZONE) {
      return !this.freeRoll && buggyIdleHold.value && Math.abs(vf) < HOLD_SPEED && this.wheelsGrounded > 0 ? 'hold' : 'coast'
    }
    // Only the reverse key regenerates, and only with wheels grounded: in free air the reverse
    // key brakes and reverses the unloaded wheels directly for mid-air attitude control (#692).
    return y < 0 && vf > REVERSE_SPEED && this.wheelsGrounded > 0 ? 'regen' : 'drive'
  }

  /**
   * Under throttle the wheels always turn the way the driver asked, at DRIVE_FLOOR or faster:
   * the motor has torque to spare, so the ground can never drag it backward. On a hill too
   * steep to grip the tyres spin and the buggy slides, instead of the wheels being wound
   * backward as it falls. Called after the motor update and again after the tyres react on it.
   */
  private driveFloor(y: number): void {
    const dir = Math.sign(y)
    const floor = DRIVE_FLOOR * Math.min(1, Math.abs(y))
    if (this.motorSpeed * dir < floor) this.motorSpeed = dir * floor
  }

  /** Flight, VB 389-480. Runs on the wish to fly (`_shouldWingsBeOpen`), as in the source. */
  private fly(dt: number, myVelocity: number, smoothed: THREE.Vector4, grounded: number, onLiquidSurface: boolean): void {
    const ub = this.ub
    const q = ub.q
    this.motorInputSmoothed = lerp(
      smoothed.y,
      THREE.MathUtils.clamp(this.motorInputSmoothed + (this.brakes ? -0.8 : 0), -1.2, 1),
      0.8,
    )
    const mis = this.motorInputSmoothed
    // Open wings steer and catch a fall even in vacuum. Blend the assistance
    // out by Earth density and leave passive drag and surface handling alone.
    const density = worldAtmosphere.value
    const air = grounded === 0 && !onLiquidSurface && density < 1
      ? lerp(MIN_WING_AUTHORITY, 1, density) : density
    const stallSpeed = air > 1 ? 16 / air : 16
    const aeroTorque = air <= 1 ? air : 1 + (air - 1) * 0.45
    const vel = ub.getVelocity(this.vFly)
    vel.y -= this.thermalAirspeed
    const locVel = ub.inverseTransformDirectionUnity(vel, this.v1)
    const e = unityEulerAngles(q, this.euler)
    const roll = signedAngle(e.z)
    const pitch = signedAngle(e.x)
    const agility = buggyFlightAgility.value
    const locVelSq = locVel.lengthSq()
    const stallGain = buggyStallPitch.value
    const airborneStallEligible = grounded === 0 && !onLiquidSurface && !this.brakes && air > 0 && stallGain > 0
    const pitchDownRate = -(ub.angvel.x * ub.r00 + ub.angvel.y * ub.r10 + ub.angvel.z * ub.r20)
    const stallOut = airborneStallEligible
      ? buggyWingStallRecovery(locVel.z, -ub.r12, ub.r11, pitchDownRate, air, this.wingState, stallGain, BUGGY_STALL_OUT)
      : (BUGGY_STALL_OUT.stall = 0, BUGGY_STALL_OUT.pitchAlpha = 0, BUGGY_STALL_OUT)
    if (locVelSq > stallSpeed) {
      ub.drag = (myVelocity / buggyFlightDrag.value) * 0.3 * density

      if (this.brakes) {
        // Airbrakes, VB 402-408.
        if (this.brakePower < 1) this.brakePower += dt * 0.15
        const m = -this.brakePower * 2 * air
        ub.addRelativeForce(locVel.x * m * 5, locVel.y * m * 100, locVel.z * 150 * m)
        ub.addRelativeTorque((pitch + smoothed.y * -100) * -2 * aeroTorque, smoothed.x * 280 * aeroTorque, roll * -1 * aeroTorque)
      } else {
        // Standard flight, VB 411-434: velocity follows the nose.
        this.brakePower = 0
        const fwd = ub.transformDirectionUnity(0, 0, 1, this.v2)
        const velLen = Math.sqrt(locVelSq)
        const off = Math.acos(THREE.MathUtils.clamp(locVel.z / velLen, -1, 1))
        const angDelta = off * DEG
        if (angDelta > 10 && buggyFlightSlip.value) {
          ub.setVelocity(ub.transformDirectionUnity(
            locVel.x * 0.95, locVel.y * 0.95,
            locVel.z + (Math.abs(locVel.x) + Math.abs(locVel.y)) * 0.1 * (angDelta / 360),
            this.v2,
          ))
        } else {
          const boost = buggyFlightLooPower.value
            ? Math.abs(mis) / 10
            : mis < 0.999 && mis > -0.999 ? Math.abs(mis) / 10 : 0
          const speed = velLen + dt * 50 * boost
          const model = Math.round(buggyFlightModel.value)
          // How far (radians) the wings may turn the motion toward the nose this step.
          const turn = model === 1 && this.wingTime < CATCH_TIME
            ? ((CATCH_START + (CATCH_END - CATCH_START) * (this.wingTime / CATCH_TIME) ** 2) * INV_DEG) * dt
            : model === 2 ? Math.min(GLIDE_LIFT * Math.min(air, 2.5) * myVelocity, (GLIDE_G * 9.81) / Math.max(myVelocity, 1)) * dt : Infinity
          if (off <= turn) {
            // Classic, and the other models once the motion has come round: straight down the nose.
            if (model === 2) ub.setVelocity(this.v3.copy(fwd).multiplyScalar(Math.max(0, speed - GLIDE_GRAVITY * 9.81 * fwd.y * dt)))
            else ub.setVelocity(ub.transformDirectionUnity(0, 0, speed, this.v2))
          } else {
            // Swing the motion toward the nose by `turn`, about the axis between them (the
            // body's up when they are opposed and that axis is undefined).
            const invVelLen = 1 / velLen
            const dir = this.v3.set(vel.x * invVelLen, vel.y * invVelLen, vel.z * invVelLen)
            const axis = this.v4.crossVectors(dir, fwd)
            if (axis.lengthSq() < 1e-10) axis.copy(this.up)
            dir.applyAxisAngle(axis.normalize(), turn)
            ub.setVelocity(dir.multiplyScalar(model === 2 ? Math.max(0, speed - GLIDE_GRAVITY * 9.81 * dir.y * dt) : speed))
          }
        }
        // Thinner air: the wings turn the motion only part of the way toward the nose.
        if (air < 1) ub.setVelocity(this.v2.copy(ub.linvel).lerp(vel, 1 - air))
        if (this.thermalAirspeed > 0) {
          const groundVelocity = this.v2.copy(ub.linvel)
          groundVelocity.y += this.thermalAirspeed
          ub.setVelocity(groundVelocity)
        }
        ub.addRelativeTorqueAcceleration(mis * 10 * agility * aeroTorque + stallOut.pitchAlpha, 0, smoothed.x * -13 * agility * aeroTorque, dt)
      }

      // Dihedral, VB 436-451.
      if (Math.abs(smoothed.x) < 0.01 && (e.z < 90 || e.z > 270)) {
        ub.addRelativeTorque(0, roll * -0.6 * aeroTorque, e.z < 20 || e.z > 340 ? roll * -0.5 * aeroTorque : 0)
      } else if (Math.abs(smoothed.x) < 0.01) {
        ub.addRelativeTorque(0, (e.z - 180) * 0.4 * aeroTorque, 0)
      }

      const cruiseAngularDrag = 5 * (air > 1 ? 1 + (air - 1) * 0.35 : 1)
      ub.angularDrag = stallOut.stall > 0
        ? lerp(cruiseAngularDrag, BUGGY_STALL_TUNE.stallAngularDrag, stallOut.stall)
        : cruiseAngularDrag
    } else {
      // Deep low-speed stall, VB 474-479. Airborne stalls use the unified smooth aerodynamic
      // nose-down recovery (#687); grounded or disabled recovery retains the legacy low-speed fall.
      ub.drag = (myVelocity / buggyFlightDrag.value) * 9 * density
      if (airborneStallEligible) {
        ub.angularDrag = BUGGY_STALL_TUNE.stallAngularDrag
        const airAuthority = Math.min(1, air)
        ub.addRelativeTorqueAcceleration(smoothed.y * 4 * agility * airAuthority + stallOut.pitchAlpha, 0, 0, dt)
        ub.addRelativeTorque(0, 0, smoothed.x * -30 * aeroTorque)
      } else {
        ub.angularDrag = 1
        ub.addRelativeTorque((smoothed.y + 0.5 * 100) * aeroTorque, 0, smoothed.x * -30 * aeroTorque)
      }
    }
  }

  /**
   * Self righting, VB 545-562, over the contacts Rapier kept from the last step. Unity's contact
   * normal points into this body. Rapier's points from the pair's first collider to its second
   * and tells us when that order is swapped. Only contacts that actually touch count: the
   * manifold also lists points still inside the prediction margin. numSolverContacts() reads 0
   * against a triangle mesh, which is what the terrain is, so count the geometric contacts.
   *
   * Not in the source: the flag only sets while the body is actually past 90 degrees from world
   * up. A contact on the roof side of an upright buggy (another vehicle ramming or landing on
   * it) would otherwise switch the suspension and tyres off until a ground contact cleared it.
   */
  private bodyColliders?: readonly RAPIER.Collider[]
  private selfRight(dt: number, speedSq: number): void {
    // Upright buggies (up.y >= 0 and not inverted) can neither set nor clear isInverted; skip all 3 Rapier contact queries.
    if (!this.isInverted && this.up.y >= 0) return
    const world = this.game.world
    const n = this.v1
    const w = this.ub.angvel
    const angSq = w.x * w.x + w.y * w.y + w.z * w.z
    const rightSpeed = buggySelfRightSpeed.value, rightSpin = buggySelfRightSpin.value
    const colliders = this.bodyColliders ?? (this.bodyColliders = [this.hull, this.roof, this.skid])
    for (let ci = 0; ci < colliders.length; ci++) {
      const collider = colliders[ci]
      world.contactPairsWith(collider, (other) => {
        world.contactPair(collider, other, (manifold, flipped) => {
          let count = 0
          for (let c = manifold.numContacts() - 1; c >= 0; c--) if (manifold.contactDist(c) < CONTACT_TOUCH) count++
          if (count === 0) return
          const mn = manifold.normal()
          n.set(mn.x, mn.y, mn.z)
          if (!flipped) n.negate()
          const angle = this.up.angleTo(n) * DEG
          for (let c = 0; c < count; c++) {
            if (this.isInverted && angle < 50) this.isInverted = false
            else if (!this.isInverted && angle > 90 && this.up.y < 0) this.isInverted = true
            if (this.isInverted && angSq < rightSpin * rightSpin && speedSq < rightSpeed * rightSpeed) {
              this.v2.crossVectors(this.up, UP).multiplyScalar(this.up.angleTo(UP) * DEG * 0.5)
              this.ub.addTorqueAcceleration(this.v2, dt)
            }
          }
        })
      })
    }
  }

  /** The standard stance plus the extra tyre radius, so arrival and the height readout follow the tyres. */
  override restHeight(): number {
    return (this.chassis.restHeight ?? super.restHeight()) + this.tyreExtra + this.chassis.lift()
  }

  /**
   * A teleport is a fresh start: besides the pose and velocities the base clears, drop every
   * piece of drivetrain, suspension and tyre state, so nothing from before (a spinning motor,
   * the inverted flag, wound up tyres, open wings) acts on the buggy where it lands.
   */
  private resetTransientState(): void {
    this.contactNormals.resetAll()
    this.isInverted = false
    this.inLiquid = false
    this.brakes = false
    this.handbrake = false
    this.driftTrial.reset()
    this.brakeSpin.reset()
    this.driftLock = 1
    this.serviceBrake = false
    this.creep = false
    this.stuckSteps = 0
    this.motorSpeed = this.motorStep = 0
    this.motorTorque = 0
    this.motorInputSmoothed = 0
    this.brakePower = 0
    this.regenForce = 0
    this.drive = 'hold'
    this.inputSmoothed.set(0, 0, 0, 0)
    this.steerFront = this.steerRear = this.creepSteerBlend = 0
    this.steer.fill(0)
    this.lastSteer.fill(0)
    this.wingState = 0
    this.shouldWingsBeOpen = false
    this.areWingsOpen = this.wingsOpen = false
    // Rest length, so it lands on its wheels and not on its skid plate.
    this.suspensionRange = (this.chassis === BUGGY_CHASSIS ? buggyTravel.value : 0.4) + this.chassis.lift()
    this.totalSuspensionCompression = 0
    this.updateMassProperties()
    this.wheelsGrounded = 0
    this.omniTireContacts = 0
    this.omniTireDepth = 0
    this.omniContactHold = 0
    this.bumpGroundHold = 0
    this.peakGroundShare = 0
    this.followPast = 0
    this.lastFollowTravel = 0
    this.followTravelRate = 0
    this.landingSlide = 0
    this.wingTime = 0
    resetAirGyroState(this.airGyro)
    this.blowValid = false
    this.carriedValid = false
    for (let i = 0; i < this.wheelCount; i++) {
      this.windX[i] = this.windZ[i] = 0
      this.sliding[i] = false
      this.hitDistance[i] = -1
      this.hitCompress[i] = 0
      this.suspForce[i] = 0
      this.podRock[i] = 0
      this.hitVelocity[i].set(0, 0, 0)
      this.stuckBumpTime[i] = 0
      this.wheelEffects[i].grounded = false
      this.wheelEffects[i].slip = 0
    }
  }

  override setParked(parked: boolean): void {
    super.setParked(parked)
    if (parked) this.resetTransientState()
  }

  override resetForWorld(): void {
    super.resetForWorld()
    this.resetTransientState()
  }

  override teleport(position: THREE.Vector3, heading = 0): void {
    if (!Number.isFinite(position.x + position.y + position.z)) return
    // Take the new tyre size at once. With non-standard tyres, never place the body lower than
    // it rests on them (restHeight), so it cannot start with its tyres in the ground and be
    // thrown up by its springs. Spawn points are already higher than that; a resumed or held
    // position is about at it. The ground is the one beneath the position asked for (#947):
    // in a cavern that is its floor, where `heightAt` is the hill above and would put a
    // vehicle resumed or rebuilt inside the cavern on top of it.
    this.updateTyres(0, false, true)
    const floor = this.tyreExtra === 0 ? -Infinity : this.groundUnder(position.x, position.y, position.z) + this.restHeight()
    super.teleport(this.v4.copy(position).setY(Math.max(position.y, floor)), heading)
    this.resetTransientState()
  }

  protected override onShiftBy(dx: number, dz: number): void {
    for (let i = 0; i < this.wheelEffects.length; i++) {
      this.wheelEffects[i].point.x += dx
      this.wheelEffects[i].point.z += dz
    }
    if (this.carriedValid) {
      this.carriedLast.x += dx
      this.carriedLast.z += dz
    }
  }

  protected override onTeleportPose(linvel: THREE.Vector3): void {
    for (let i = 0; i < this.wheelEffects.length; i++) {
      this.wheelEffects[i].grounded = false
      this.wheelEffects[i].slip = 0
    }
    this.blowLast.copy(linvel)
    this.blowValid = false
    this.carriedValid = false
  }

  // ---- visuals -------------------------------------------------------------------------

  private buildFallback(): void {
    // Unlit: a stand in shown for a moment needs no lit shader of its own (about 75 KB of WGSL
    // compiled on a cold entry). Its own colour, half strength, plus the accent's glow.
    const dark = new THREE.MeshBasicMaterial()
    const body = new THREE.Mesh(new THREE.BoxGeometry(this.chassis.standIn.x, this.chassis.standIn.y, this.chassis.standIn.z), this.fbBody)
    body.position.set(0, 0.45, 0)
    body.castShadow = true
    this.fallback.add(body)
    const fbRadius = this.chassis.wheelRadius
    const tyre = new THREE.CylinderGeometry(fbRadius, fbRadius, 0.48, 18)
    tyre.rotateZ(Math.PI / 2)
    const spoke = new THREE.BoxGeometry(0.5, fbRadius * 1.4, 0.08)
    const rim = new THREE.MeshBasicMaterial()
    // The stand in is shown only while the real body loads: a translucent ghost glowing in the
    // accent colour (pulsed in update), so it reads as arriving, never as the vehicle itself.
    this.fbBase.push(new THREE.Color(this.colors.body), new THREE.Color(0x171b20), new THREE.Color(0x89949f))
    this.fbAccent.set(this.colors.accent)
    for (const m of [this.fbBody, dark, rim]) {
      m.transparent = true
      m.depthWrite = false
      this.fbMaterials.push(m)
    }
    this.shadeGhost(this.fbPulse)
    for (let i = 0; i < this.wheelCount; i++) {
      const g = new THREE.Group()
      const spinner = new THREE.Group()
      const t = new THREE.Mesh(tyre, dark)
      t.castShadow = true
      spinner.add(t, new THREE.Mesh(spoke, rim))
      g.add(spinner)
      this.fallback.add(g)
      this.fbWheels.push(g)
      this.fbSpinners.push(spinner)
    }
  }

  /** The ghost at a point of its pulse (0 to 1): fainter and dimmer at 0, as the lit one was. */
  private shadeGhost(pulse: number): void {
    this.fbPulse = pulse
    const glow = 0.4 + 0.8 * pulse
    for (let i = 0; i < this.fbMaterials.length; i++) {
      const m = this.fbMaterials[i]
      m.opacity = 0.35 + 0.3 * pulse
      m.color.copy(this.fbBase[i]).multiplyScalar(0.5)
      m.color.r += this.fbAccent.r * glow; m.color.g += this.fbAccent.g * glow; m.color.b += this.fbAccent.b * glow
    }
  }

  private lastFollowDt = -1
  private lastFollowTau = -1
  private lastFollowAlpha = 1
  private lastLiqDragDt = -1
  private lastLiqDragVal = -1
  private lastLiqDragExp = 1
  private readonly wheelPos = new THREE.Vector3()
  private readonly wheelRenderSupport = new WheelRenderSupport()
  private readonly lastWings = [0, 0, 0]
  /** Smoothed hub motor effort per wheel, for the skin's glow and sparks (visual only). */
  readonly motorEffort: number[]
  /** Eased motor spark level per wheel, 0..1 (see motorLoad and sparkLevel; visual only). */
  readonly motorSparks: number[]
  private readonly loadIn: MotorLoadInput = { throttle: 0, forwardSpeed: 0, topSpeed: 1, brakes: false, wingsOpen: false, grounded: false, afloat: false }
  private readonly driveIn: MotorDriveInput = {
    throttle: 0, forwardSpeed: 0, motorSpeed: 0, topSpeed: 1, brakes: false, wingsOpen: false, grounded: false, sliding: false,
  }
  private readonly driveOut = { effort: 0, regen: false }
  private readonly vDrive = new THREE.Vector3()
  private readonly qDrive = new THREE.Quaternion()

  /** Fill `driveIn` for wheel `i` from this buggy's public state. */
  private motorDriveInput(i: number): MotorDriveInput {
    const d = this.driveIn
    if (i === 0) {
      // Body speed along the nose (Unity sign, forward positive), once per frame.
      // -(q^-1 * v).z = -dot(v, q * (0,0,1))
      const v = this.body.linvel(), r = this.body.rotation()
      const rx = r.x, ry = r.y, rz = r.z, rw = r.w
      d.forwardSpeed = -(v.x * 2 * (rx * rz + rw * ry) + v.y * 2 * (ry * rz - rw * rx) + v.z * (1 - 2 * (rx * rx + ry * ry)))
      d.throttle = this.inputSmoothed.y
      d.motorSpeed = this.motorSpeed
      d.topSpeed = buggySpeed.value * 10
      d.brakes = this.brakes
      d.wingsOpen = this.areWingsOpen
    }
    d.grounded = this.hitDistance[i] !== -1
    d.sliding = this.sliding[i]
    return d
  }

  protected override get wheelPlanKey(): number { return this.tyreSize }

  get drawnTyreRadius(): number {
    return TYRE_VISUAL_RADIUS * (this.chassis.wheelRadius / WHEEL_RADIUS) * this.tyreSize
  }

  drawnSteer(i: number): number {
    return this.lastSteer[i] + (this.steer[i] - this.lastSteer[i]) * this.wheelAlpha
  }

  /** Vehicle.getWaterWheels: every wheel of this build (four or six), updated in place (issue 498). */
  private readonly waterWheels: WaterWheel[]
  override getWaterWheels(): readonly WaterWheel[] {
    const radius = this.wheelRadius, width = 2 * TYRE_HALF_WIDTH * (1 + (this.tyreSize - 1) * TYRE_WIDTH_RATE)
    for (let i = 0; i < this.wheels.length; i++) {
      const wheel = this.wheels[i], w = this.waterWheels[i], hit = this.hitDistance[i]
      w.x = wheel.side * this.hubX
      w.z = -wheel.axle * this.hubZ
      // The hub hangs from its ray's origin by the ray's hit less a radius (at full droop when nothing is under it).
      w.y = this.chassis.wheel.y - (hit === -1 ? this.suspensionRange : hit - radius)
      w.radius = radius; w.width = width; w.rimSpeed = this.motorSpeed
    }
    return this.waterWheels
  }

  protected override sampleWetFootprint(response: VehicleSurfaceResponse) {
    const q = this.object.quaternion
    const axleY = Math.min(1, Math.abs(2 * (q.x * q.y + q.w * q.z)))
    const radius = TYRE_VISUAL_RADIUS * this.tyreSize
    const reach = radius * Math.sqrt(1 - axleY * axleY) + TYRE_HALF_WIDTH * (1 + (this.tyreSize - 1) * TYRE_WIDTH_RATE) * axleY
    // Every wheel of the build, the middle axle of a six-wheeler included.
    const wheels = this.getWaterWheels()
    for (let i = 0; i < wheels.length; i++) { const w = wheels[i]; response.sample(w.x, w.y, w.z, reach) }
    response.sample(0, SKID_CENTER.y - SKID_HALF.y, SKID_CENTER.z)
    if (q.x * q.x + q.z * q.z > .5) response.sample(0, roofPeak, 0)
  }

  /** Effects consume vehicle-local anchors from the current visible skin geometry. */
  override getWingTip(side: -1 | 1, out: THREE.Vector3): boolean {
    if (!this.skin?.getWingTip?.(side, out)) return false
    this.skin.object.updateMatrix()
    out.applyMatrix4(this.skin.object.matrix)
    return true
  }

  /**
   * Seat each grounded drawn wheel or track pod on the drawn ground just before the world draws
   * (issues 592, 639): render only, along the wheel's own suspension axis, with the reach of the
   * tyre or track belt the skin draws (BuggySkin.treadReach). A skin that seats nothing keeps the
   * suspension's placement from update().
   */
  private static readonly UP = new THREE.Vector3(0, 1, 0)
  override seatsDrawnTyres(): boolean {
    return this.skinReady && (this.skin?.treadReach?.(0, MiraBuggy.UP) ?? null) !== null
  }

  prepareWorldDraw(): void {
    const skin = this.skin
    if (!this.skinReady || !skin?.treadReach || !this.object.visible ||
        this.object.userData.materializing || !this.hitDistance.some(d => d >= 0)) return
    const support = this.wheelRenderSupport
    support.setFrame(this.object)
    const base = this.chassis.wheel.y
    // The same drawn radius update() hangs the wheels by.
    const visualRadius = this.drawnTyreRadius
    for (let i = 0; i < this.wheelCount; i++) {
      const hit = this.hitDistance[i], wheel = this.wheels[i], effect = this.wheelEffects[i]
      if (hit < 0 || !effect.grounded || !support.setPlane(effect.point, effect.normal)) continue
      const reach = skin.treadReach(i, support.normal)
      if (reach === null || !Number.isFinite(reach)) continue
      this.wheelPos.set(this.hubX * wheel.side, base + visualRadius - hit, -this.hubZ * wheel.axle)
      const height = support.height(this.wheelPos, reach)
      this.wheelPos.y = THREE.MathUtils.clamp(height, base - this.suspensionRange, base + visualRadius)
      skin.setWheel(i, this.wheelPos, this.drawnSteer(i), this.spin)
    }
  }

  override update(dt: number, alpha: number): void {
    super.update(dt, alpha)
    this.showBody()
    this.wheelAlpha = alpha
    // Advance wheel/track spin even while culled so wheels resume smoothly when re-entering view.
    // Hard invariant: under forward throttle tracks/wheels NEVER roll backward; under reverse
    // throttle they NEVER roll forward (during counter-braking they lock/skid or spin in reverse);
    // under full brake they lock cleanly.
    let spinSpeed = this.motorSpeed
    if (this.brakes) spinSpeed = 0
    else if (this.input.y > THROTTLE_DEADZONE) spinSpeed = Math.max(0, spinSpeed)
    else if (this.input.y < -THROTTLE_DEADZONE) spinSpeed = Math.min(0, spinSpeed)
    this.spin -= (spinSpeed / this.wheelRadius) * dt * 0.5
    // Hidden non-local bots (behind camera or over horizon) skip purely-visual skin/wheel/drive/wing updates.
    if (!this.object.visible && !this.isLocal) return
    if (!this.skinReady) {
      this.ghostClock += dt
      const pulse = 0.5 + 0.5 * Math.sin(this.ghostClock * 6)
      this.shadeGhost(pulse)
    }
    // VB 135-149: wheels hang at full travel in the air; graphics spin at half the motor rate.
    // A grounded wheel is drawn with its tread on the contact (TYRE_VISUAL_RADIUS), 2 cm above
    // the 0.5 m physics radius at size 1, which used to leave the tyre sunk into the ground.
    // The motor is geared to the tread (m/s), so bigger tyres turn slower at the same speed.
    const visualTyreR = this.drawnTyreRadius
    const skin = this.skin
    const setDrive = skin?.setDrive
    const fallbackVisible = this.fallback.visible
    const sparkLoadThreshold = setDrive ? motorSparkLoad.value : 0
    const buggyTopSpeed = setDrive ? buggySpeed.value : 0
    if (setDrive) {
      const l = this.loadIn
      l.throttle = this.input.y
      l.topSpeed = buggyTopSpeed
      l.brakes = this.brakes
      l.wingsOpen = this.areWingsOpen
      l.afloat = this.inLiquid
    }
    const podEase = Math.min(1, dt * 14)
    for (let i = 0; i < this.wheelCount; i++) {
      const d = this.hitDistance[i]
      this.wheelPos.set(
        this.hubX * this.wheels[i].side,
        this.chassis.wheel.y - (d === -1 ? this.suspensionRange : d - visualTyreR),
        -this.hubZ * this.wheels[i].axle,
      )
      // Articulated track-pod pitch: follow the ground slope under each corner, or droop slightly airborne.
      let targetRock = 0.12
      if (d !== -1) {
        const n = this.wheelEffects[i].normal
        const localY = n.x * this.ub.r01 + n.y * this.ub.r11 + n.z * this.ub.r21
        const localZ = n.x * this.ub.r02 + n.y * this.ub.r12 + n.z * this.ub.r22
        targetRock = THREE.MathUtils.clamp(Math.atan2(localZ, Math.max(0.2, localY)), -0.42, 0.42)
      }
      this.podRock[i] += (targetRock - this.podRock[i]) * podEase
      const steer = this.drawnSteer(i)
      skin?.setWheel(i, this.wheelPos, steer, this.spin)
      skin?.setPodRock?.(i, this.podRock[i])
      if (setDrive) {
        const drive = motorDrive(this.motorDriveInput(i), this.driveOut)
        this.motorEffort[i] = smoothEffort(this.motorEffort[i], drive.effort, dt)
        // Sparks only at the motor's hardest work, from the same body speed and throttle, the
        // threshold a share of the effort at buggy.speed (motorLoad), eased so they build and die.
        const l = this.loadIn, di = this.driveIn
        if (i === 0) l.forwardSpeed = di.forwardSpeed
        l.grounded = di.grounded
        this.motorSparks[i] = smoothSparks(this.motorSparks[i], sparkLevel(motorLoad(l), sparkLoadThreshold), dt)
        skin.setDrive!(i, this.motorEffort[i], drive.regen, this.motorSparks[i])
      }
      if (fallbackVisible) {
        const g = this.fbWheels[i]
        g.position.copy(this.wheelPos)
        g.rotation.y = steer
        this.fbSpinners[i].rotation.x = this.spin
      }
    }
    // An EV lights its brake lamps for regeneration as well as the brakes.
    if (skin?.setLights) skin.setLights(this.brakes || this.handbrake || this.creep || this.drive === 'regen', !this.zorbed, headlightLevel(this.game.scene), sampleBodyHeadlight(this.object, dt))
    // The skin rewrites every wing vertex, so only call it when something visible changed.
    const w = this.lastWings
    const ws = this.wingState, wx = this.inputSmoothed.x, wp = this.motorInputSmoothed
    if (this.skin && (Math.abs(ws - w[0]) > 1e-3 || (ws > 0 && (Math.abs(wx - w[1]) > 1e-3 || Math.abs(wp - w[2]) > 1e-3)))) {
      this.skin.setWings(ws, wx, wp)
      w[0] = ws; w[1] = wx; w[2] = wp
    }
  }

  override dispose(): void {
    this.disposed = true
    this.mounting?.cancel()
    this.rays.dispose()
    this.shapes.dispose()
    this.skin?.dispose()
    super.dispose()
  }
}
