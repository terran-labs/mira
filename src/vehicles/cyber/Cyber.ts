/**
 * The Cyber truck (kind 'cyber', issues 450, 570): a first-class standalone `Vehicle` composing
 * `src/vehicles/chassis/` directly (`WheelSuspension`, `BrushDrivetrain`, `SteeringRig`,
 * `ChassisStability`, and `ThrusterPack`), with four live configurations:
 *   0  Standard     Oversized all-terrain tyres, 4x4, 4WS, cold-gas thrusters
 *   1  Behemoth     Deeply-lugged off-road tyres + long-travel Baja suspension, 4x4
 *   2  Tracks       Articulated triangular rubber-track pods (podRock, wall climbing, crab walk)
 *   3  Leviathan    Stretched 6x6 mega-chassis with triple axle, tandem rear steer, solar canopy
 *
 * Nothing here extends `MiraBuggy` or reads `buggyParams`. In preview behind `vehicles.newTrucks`.
 */
import * as THREE from 'three/webgpu'
import type { Game } from '../../core/Game'
import { GROUP_ALL, GROUP_TERRAIN, RAPIER, WHEEL_CLIMB_GROUPS, WHEEL_GROUND_GROUPS, groups } from '../../core/physics'
import type { Terrain } from '../../world/Terrain'
import type { CockpitVolume } from '../../world/water/vehicleCutout'
import { headlightLevel } from '../../world/headlightDaylight'
import { headlightDrl, sampleBodyHeadlight } from '../effects/headlights'
import { registerVehicleConfigs, resolveVehicleConfig } from '../configs'
import { RayCaster, ShapeCaster } from '../rayCast'
import { WheelRenderSupport } from '../skins/wheelRenderSupport'
import { reactAt, supportingVehicle, vehicleLoad } from '../chassis/VehicleContact'
import { ContactNormalSmoother, DEFAULT_GROUND_MIN, castWheelVolume, createWheelVolumeHit, type WheelVolumeQuery } from '../chassis/WheelContact'
import { OMNI_SUSPENSION_HANDOFF, createOmniTireResult, createOmniTireWheels, omniSuspensionGroundMin, solveOmniTireContacts, type OmniTireContext, type OmniTireWheel } from '../chassis/OmniTireContact'
import { gripAt } from '../surfaceGrip'
import { inHullBand } from '../lava'
import { BrakeSpinState, type SpinTyreOut } from '../chassis/BrakeSpin'
import { DriftTrialState, driftForceProbe, type DriftBuild } from '../chassis/DriftTrial'
import { LAUNCH_UPRIGHT, LaunchState, launchSpringOffset, stepLaunch, type LaunchInput } from '../chassis/LaunchControl'
import { TRACK_POD_LIFT, TRACK_POD_MAX_STEER_DEG, TRACK_POD_TARGET_LENGTH } from '../trackPod'
import { trackUnseenBody } from '../unseenBody'
import { Vehicle, createWaterWheels, createWheelEffects, type WaterWheel, type WheelEffect } from '../Vehicle'
import type { ChassisSpec, SkinFactory, WheelSpec } from '../MiraBuggy'
import {
  DEFAULT_SUSPENSION, droopLoad, springRates, suspensionLoad, tyreProbe,
  type SpringRates, type SuspensionTune, type TyreSample,
} from '../chassis/WheelSuspension'
import {
  AIR_GYRO_GRACE, AIR_ROLL_CLEARANCE_HI, AIR_ROLL_CLEARANCE_LO, DEFAULT_BRUSH, DEFAULT_MOTOR, DEFAULT_ROLL_ASSIST,
  airborneGyro, brushForce, createAirGyroState, frictionCircle, lateralPriorityBrake, motorForce, resetAirGyroState,
  rollAssist, stepAirGyroState, armedAirInput, stepAirArming, type AirArmInput, type AirGyroState,
  type AirGyroInput, type AirGyroOut, type BrakeSteerOut, type RollAssistInput, type RollAssistState, type RollAssistTune,
} from '../chassis/BrushDrivetrain'
import { LEGACY_TURN_SHARE, smoothWheelSteer, steerRig, wheelYaw, type SteerLimits, type SteerOut } from '../chassis/SteeringRig'
import { finStability, reliefArm, type FinOut, type FinState, type FinTune } from '../chassis/ChassisStability'
import { DEFAULT_THRUSTERS, ThrusterPack, type ThrusterInput, type ThrusterTune } from '../chassis/ThrusterPack'
import {
  CYBER_CONFIG, CYBER_REST_HEIGHT, LEVIATHAN_REST_HEIGHT,
  THRUST_PITCH_ACCEL, THRUST_ROLL_ACCEL, THRUST_RATE_DAMP,
  cyberCornerGrip, cyberLeviathanCornerGrip, cyberRearSteerFade, cyberSteerFloor, cyberSteerRate, cyberTurnShare,
  cyberAirRoll, cyberFrontBrakeBias, cyberLandingRebound, cyberPower, cyberSuspensionLift, cyberThrusterAccel, cyberThrusterBoost,
  cyberThrusterBurn, cyberThrusterRecharge, cyberThrusterSteer, cyberTireScale, cyberTopSpeed,
  type CyberConfigId,
} from './params'
import {
  BAJA_WHEEL_OUTSET, CYBER_BAJA_TYRE_HALF_WIDTH, CYBER_SHAPE, LEVIATHAN_SHAPE, OFFROAD_SHAPE, CYBER_FRONT, CYBER_REAR, CYBER_HALF_LENGTH,
  BAJA_LIFT, BAJA_LIP, BAJA_TYRE_SCALE, TRACK_CHASSIS_LIFT, TRACK_WHEEL_OUTSET, LEVIATHAN_WHEEL_OUTSET,
  cyberArches, cyberHullPoints, cyberMaxHubY, cyberShapeFor, levelRun, type ArchOutline, type CyberShape,
} from './shape'
import { LEVIATHAN_CARRY } from './leviathanCarry'
import { coverFrame, cyberSolarArray, cyberSolarDelay, solarReach } from './solarTonneau'
import { mountSkin } from '../skins/mountSkin'
import type { CyberSkin } from './CyberSkin'

function cyberAxlePair(axle: number, front: boolean, steerShare = 1): [WheelSpec, WheelSpec] {
  return [
    { side: -1, axle, front, steerShare },
    { side: 1, axle, front, steerShare },
  ]
}

/**
 * Sealed cabin water cutout volumes (issue 424), keeping water out of the stainless cockpit and
 * enclosed vault in Boat Mode while leaving the exterior body and fenders meeting the waterline.
 */
export const CYBER_COCKPIT: CockpitVolume = { centre: [0, 0.38, -0.26], half: [0.83, 0.52, 1.16], radius: 0.20 }
export const OFFROAD_COCKPIT: CockpitVolume = { ...CYBER_COCKPIT }
const carry = LEVIATHAN_CARRY.elements
export const LEVIATHAN_COCKPIT: CockpitVolume = {
  centre: [0, (CYBER_COCKPIT.centre[1] + CYBER_SHAPE.ground) * carry[5] - LEVIATHAN_SHAPE.ground,
    carry[14] + CYBER_COCKPIT.centre[2] * carry[10]],
  half: [CYBER_COCKPIT.half[0] * carry[0], CYBER_COCKPIT.half[1] * carry[5], CYBER_COCKPIT.half[2] * carry[10]], radius: 0.24,
}

export const CYBER_WHEELS: readonly WheelSpec[] = [
  ...cyberAxlePair(CYBER_FRONT / CYBER_SHAPE.hub.z, true),
  ...cyberAxlePair(-CYBER_REAR / CYBER_SHAPE.hub.z, false),
]
export const OFFROAD_WHEELS: readonly WheelSpec[] = [...cyberAxlePair(1.04, true), ...cyberAxlePair(-0.96, false)]

/**
 * 6x6 Leviathan layout with a shared rear well: front steering axle
 * (+0.866 -> z = -2.061), mid rear tandem (-0.6859 -> z = +1.6325, 45% rear steer share), and
 * trailing rear tandem (-1.1901 -> z = +2.8325, full rear steer share) centered in the rear well.
 */
export const LEVIATHAN_WHEELS: readonly WheelSpec[] = [
  ...cyberAxlePair(0.866, true),
  ...cyberAxlePair(-0.6859, false, 0.45),
  ...cyberAxlePair(-1.1901, false, 1),
]

interface CyberChassisTuning {
  readonly wheelMountY: number
  readonly wheelOutset?: number
  readonly liftOffset: number
  readonly speedRideHeight: number
  readonly comY: number
  readonly rollRelief: number
  readonly springScale?: number
  readonly shockScale?: number
  readonly reboundScale?: number
  readonly bumpScale?: number
  readonly maxSteerDeg?: number
  readonly dualRayReach?: number
  readonly wallClimb?: boolean
}

function buildChassis(
  shape: CyberShape,
  mass: number,
  hullCut: number,
  rideHeight: number,
  comZ: number,
  floatHalfWidth: number,
  floatHigh: number,
  standIn: { readonly x: number; readonly y: number; readonly z: number },
  tyreScaleMul: number,
  gripScale: number,
  powerScale: number,
  speedShare: number,
  restHeight: number,
  tuning: CyberChassisTuning,
): ChassisSpec {
  const { ground, sill, stations, hub, wheelRadius } = shape
  const nose = stations[0].z, tail = stations[stations.length - 1].z
  const run = levelRun(shape)
  return {
    mass,
    wheelRadius,
    wheel: { x: hub.x + (tuning.wheelOutset ?? 0), y: tuning.wheelMountY, z: hub.z },
    hull: cyberHullPoints(shape),
    hullCut,
    skid: {
      half: { x: sill[0] - 0.05, y: 0.12, z: (run.to - run.from) / 2 - 0.1 },
      center: { x: 0, y: sill[1] - ground + 0.1, z: (run.from + run.to) / 2 },
    },
    float: { halfWidth: floatHalfWidth, halfLength: (tail - nose) / 2, low: sill[1] - ground, high: floatHigh },
    rideHeight,
    comZ,
    comY: tuning.comY,
    standIn,
    tyreSize: () => cyberTireScale.value * tyreScaleMul,
    wings: false,
    lift: () => cyberSuspensionLift.value + tuning.liftOffset,
    speedRideHeight: tuning.speedRideHeight,
    rollRelief: tuning.rollRelief,
    springScale: tuning.springScale,
    shockScale: tuning.shockScale,
    reboundScale: tuning.reboundScale,
    bumpScale: tuning.bumpScale,
    maxSteerDeg: tuning.maxSteerDeg,
    dualRayReach: tuning.dualRayReach,
    reverseBrakeG: 2.4,
    wallClimb: tuning.wallClimb,
    gripScale,
    powerScale,
    topSpeed: () => cyberTopSpeed.value * speedShare,
    power: () => cyberPower.value,
    restHeight,
  }
}

/** Mass in game units (~3,100 kg on 4x4; ~5,250 kg on 6x6 Leviathan). */
const CYBER_MASS = 62
const LEVIATHAN_MASS = 105

export const CYBER_CHASSIS: ChassisSpec = buildChassis(
  CYBER_SHAPE, CYBER_MASS, 0.34, 0.54, -0.08, 1.0158, 0.24,
  { x: 2.0316, y: 0.8, z: 2 * CYBER_HALF_LENGTH }, 1, 1, 1.0, 1.0, CYBER_REST_HEIGHT,
  { wheelMountY: 0.10, liftOffset: 0, speedRideHeight: 0.32, comY: -0.20, rollRelief: 0.74, shockScale: 1.15, reboundScale: 1.25 },
)

const CYBER_BAJA_REST_HEIGHT = CYBER_REST_HEIGHT + BAJA_LIFT

export const CYBER_KNOBBY_CHASSIS: ChassisSpec = buildChassis(
  cyberShapeFor(CYBER_CONFIG.knobby), CYBER_MASS, 0.34, 0.54, -0.06, 1.14, 0.24,
  { x: 2 * BAJA_LIP, y: 0.85, z: 5.95 }, BAJA_TYRE_SCALE, 1.24, 1.10, 0.88, CYBER_BAJA_REST_HEIGHT,
  { wheelMountY: -0.054, wheelOutset: BAJA_WHEEL_OUTSET, liftOffset: 0, speedRideHeight: 0.40, comY: -0.22, rollRelief: 0.76, springScale: 0.84, shockScale: 1.48, reboundScale: 1.75, bumpScale: 1.1 },
)

export const CYBER_TRACKS_CHASSIS: ChassisSpec = buildChassis(
  OFFROAD_SHAPE, CYBER_MASS + 4, 0.34, 0.54, 0.0, 1.14, 0.24,
  { x: 2.30, y: 0.85, z: 5.70 }, 1.0, 1.35, 1.1, 0.78, CYBER_REST_HEIGHT + TRACK_CHASSIS_LIFT,
  {
    wheelMountY: -0.09,
    wheelOutset: TRACK_WHEEL_OUTSET,
    liftOffset: TRACK_POD_LIFT,
    speedRideHeight: 0.36,
    comY: -0.22,
    rollRelief: 0.78,
    springScale: 0.92,
    shockScale: 1.30,
    reboundScale: 1.20,
    maxSteerDeg: TRACK_POD_MAX_STEER_DEG,
    dualRayReach: 0.52,
    wallClimb: true,
  },
)

export const LEVIATHAN_CHASSIS: ChassisSpec = buildChassis(
  LEVIATHAN_SHAPE, LEVIATHAN_MASS, 0.42, 0.68, 0.72, 1.28, 0.30,
  { x: 2.68, y: 0.95, z: 7.20 }, 1, 1.25, 1.15, 0.85, LEVIATHAN_REST_HEIGHT,
  { wheelMountY: 0.057, wheelOutset: LEVIATHAN_WHEEL_OUTSET, liftOffset: 0, speedRideHeight: 0.28, comY: -0.24, rollRelief: 0.76, springScale: 0.95, shockScale: 1.25, reboundScale: 1.35, maxSteerDeg: 27 },
)

export { CYBER_THRUSTER_SPEC } from './shape'

export interface CyberConfigBuild {
  readonly config: CyberConfigId
  readonly wheels: readonly WheelSpec[]
  readonly chassis: ChassisSpec
  readonly shape: CyberShape
  readonly hasThrusters: boolean
  readonly tyreMul: number
  readonly baseRadius: number
  readonly baseRest: number
  readonly restHubY: number
  readonly travel: number
  readonly droop: number
  readonly damping: number
  readonly grip: number
  readonly speedShare: number
  readonly powerScale: number
  readonly maxSteerDeg: number
  readonly rearSteerDeg: number
  readonly contactRays: 2 | 3 | 5
  readonly tyreHalfWidth: number
  readonly isTracks: boolean
  readonly is6x6: boolean
}

export function cyberBuildFor(rawConfig: number): CyberConfigBuild {
  const config = resolveVehicleConfig('cyber', rawConfig, { includeLabOnly: true }) as CyberConfigId
  switch (config) {
    case CYBER_CONFIG.knobby: {
      const shape = cyberShapeFor(config)
      const tyreMul = BAJA_TYRE_SCALE
      const baseRadius = shape.wheelRadius * tyreMul
      // Drawing stance: Baja stands on 0.527 m tyres with 0.31 m hub offset over standard ground (0.8615 m).
      const baseRest = CYBER_BAJA_REST_HEIGHT + (baseRadius - shape.wheelRadius)
      return {
        config, wheels: OFFROAD_WHEELS, chassis: CYBER_KNOBBY_CHASSIS, shape, hasThrusters: false,
        tyreMul, baseRadius, baseRest, restHubY: baseRadius - baseRest,
        travel: 0.44, droop: 0.18, damping: 0.82, grip: 1.85, speedShare: 0.88, powerScale: 1.10,
        maxSteerDeg: 30, rearSteerDeg: 10, contactRays: 5, tyreHalfWidth: CYBER_BAJA_TYRE_HALF_WIDTH,
        isTracks: false, is6x6: false,
      }
    }
    case CYBER_CONFIG.tracks: {
      const shape = cyberShapeFor(config)
      const baseRadius = shape.wheelRadius
      const baseRest = CYBER_REST_HEIGHT + TRACK_CHASSIS_LIFT + TRACK_POD_LIFT
      return {
        config, wheels: OFFROAD_WHEELS, chassis: CYBER_TRACKS_CHASSIS, shape, hasThrusters: false,
        tyreMul: 1, baseRadius, baseRest, restHubY: baseRadius - baseRest,
        travel: 0.38, droop: 0.16, damping: 0.72, grip: 2.05, speedShare: 0.78, powerScale: 1.10,
        maxSteerDeg: TRACK_POD_MAX_STEER_DEG, rearSteerDeg: TRACK_POD_MAX_STEER_DEG,
        contactRays: 2, tyreHalfWidth: 0.22, isTracks: true, is6x6: false,
      }
    }
    case CYBER_CONFIG.leviathan: {
      const shape = cyberShapeFor(config)
      const baseRadius = shape.wheelRadius
      const baseRest = LEVIATHAN_REST_HEIGHT
      return {
        config, wheels: LEVIATHAN_WHEELS, chassis: LEVIATHAN_CHASSIS, shape, hasThrusters: false,
        tyreMul: 1, baseRadius, baseRest, restHubY: baseRadius - baseRest,
        travel: 0.38, droop: 0.16, damping: 0.72, grip: 1.85, speedShare: 0.85, powerScale: 1.15,
        maxSteerDeg: 27, rearSteerDeg: 9, contactRays: 3, tyreHalfWidth: shape.tyreHalfWidth,
        isTracks: false, is6x6: true,
      }
    }
    case CYBER_CONFIG.standard:
    default: {
      const shape = cyberShapeFor(0)
      const baseRadius = shape.wheelRadius
      const baseRest = CYBER_REST_HEIGHT
      return {
        config: CYBER_CONFIG.standard, wheels: CYBER_WHEELS, chassis: CYBER_CHASSIS, shape, hasThrusters: true,
        tyreMul: 1, baseRadius, baseRest, restHubY: baseRadius - baseRest,
        travel: 0.34, droop: 0.14, damping: 0.68, grip: 1.60, speedShare: 1.0, powerScale: 1.0,
        maxSteerDeg: 32, rearSteerDeg: 10, contactRays: 3, tyreHalfWidth: shape.tyreHalfWidth,
        isTracks: false, is6x6: false,
      }
    }
  }
}

export type CyberThrusterMode = 'off' | 'boost' | 'lift' | 'retro' | 'attitude'

const clamp = THREE.MathUtils.clamp
const moveToward = (v: number, to: number, step: number): number => v < to ? Math.min(to, v + step) : Math.max(to, v - step)

const G0 = 9.81
const DEADZONE = 0.05
const INPUT_SMOOTHING = 10
const STANCE_RATE = 1.5
const HOLD_SPEED = 0.5
/** Self-contained Cyber precision-creep speed (m/s) under Shift + throttle (no buggyParams dependency). */
const CYBER_CREEP_SPEED = 2.5
const HANDBRAKE_STOP = 5.0
const HANDBRAKE_GRIP = 0.36
const HANDBRAKE_EASE = 0.45
const HANDBRAKE_RECOVERY_ANGLE = 35 * Math.PI / 180
/** Each configuration's own drift trial tune (#550); Tracks (lab only) stays stock. */
const CYBER_DRIFT_BUILD: Partial<Record<CyberConfigId, DriftBuild>> = {
  [CYBER_CONFIG.standard]: 'cyber.standard', [CYBER_CONFIG.knobby]: 'cyber.behemoth', [CYBER_CONFIG.leviathan]: 'cyber.leviathan',
}
/** Specific electric motor power (W/kg = m^2/s^3 at cyber.power = 1; ~1,200 hp / 3,100 kg Cyberbeast). */
const BASE_SPECIFIC_POWER = 290
const REVERSE_BRAKE_G = 2.4
const AIR_GYRO_STRENGTH = 2.2
const AIR_STEER_REACH = 1.0
const FIN_COEFF = 0.016
const YAW_STABILITY = 3.0
/** Seconds after last wheel contact that still counts as near the ground for boost/crab. */
const NEAR_GROUND_S = 0.3
/** Hard landing rebound limiter (soaks 100 m drops cleanly on Earth and Mars). */
const HARD_LANDING = 7
const LANDING_WINDOW = 0.8
const MIN_REBOUND = 1.5
/** Side-lying tyre omni-contact & roll assist gates (matches Omega's chassis contract). */
const SHOULDER_TILT = 0.42
const SHOULDER_STEER = 0.25
const ROLL_ASSIST_STRENGTH = 18
const ROLL_ASSIST_CHARGE = 1.2
/** Attitude-thruster base angular accelerations, RCS fuel cost, and rate damping (#778). */
const THRUST_YAW_ACCEL = 6.2
const THRUST_YAW_ROLL = 0
const THRUST_ATTITUDE_COST = 0.15
// Passive damping lives in Rapier alone, so a released rotation coasts through a flip.
const THRUST_SAS_DAMP = 0.16
const GROUND_DAMP = 0.35
const FLARE_HEIGHT = 13

const RAY_GROUPS = WHEEL_GROUND_GROUPS
const CLIMB_GROUPS = WHEEL_CLIMB_GROUPS
/** What the body itself rests on or clears, roof down or in the air: timber counts (issue 1011). */
const BODY_GROUPS = groups(GROUP_ALL, GROUP_TERRAIN)
const CLIMB_REACH = 1.15
const CLIMB_SLOT = 7
const UP_AXIS = new THREE.Vector3(0, 1, 0)

// Reused scratch structs: zero per-step allocations.
const ORIGIN = { x: 0, y: 0, z: 0 }
const CYBER_VOL_HIT = createWheelVolumeHit()
const CYBER_VOL_Q = {} as WheelVolumeQuery
const DOWN = { x: 0, y: -1, z: 0 }
const FWD = { x: 0, y: 0, z: -1 }
const SIDE = { x: 1, y: 0, z: 0 }
const NORMAL = { x: 0, y: 1, z: 0 }
const SLOPE_NORMAL = new THREE.Vector3()
const POINT = { x: 0, y: 0, z: 0 }
const FORCE = new THREE.Vector3()
const TORQUE = new THREE.Vector3()
const ARM = { x: 0, y: 0, z: 0 }
const BRAKE_OUT: BrakeSteerOut = { side: 0, along: 0, sideKeep: 1, alongKeep: 1 }
const SPIN_OUT: SpinTyreOut = { side: 0, along: 0, drive: 0 }
const RATES: SpringRates = { spring: 0, damper: 0 }
const STEER_LIMITS: SteerLimits = {
  steerAngle: 32, rearSteer: 10, crabAngle: 15, grip: 1.6,
  turnShare: LEGACY_TURN_SHARE, floorDeg: 3, rearFadeFrom: 14, rearFadeTo: 30, airReach: 0,
}
const STEER_OUT: SteerOut = { front: 0, rear: 0, same: 0 }
const FIN_STATE: FinState = { sideSpeed: 0, yawRate: 0, speed: 0, finZ: 1.8, steer: 0, strength: 1, mass: 62, yawInertia: 200 }
const FIN_TUNE: FinTune = { finCoeff: FIN_COEFF, yawStability: YAW_STABILITY, aeroMax: 60, assistFrom: 6, assistTo: 14 }
const FIN_OUT: FinOut = { side: 0, yawTorque: 0 }
const GYRO_IN: AirGyroInput = { throttle: 0, brakes: false, steerRate: 0, wheelSpin: 0, airTime: 0, spool: 0 }
const GYRO_OUT: AirGyroOut = { pitch: 0, yaw: 0, roll: 0 }
const ARM_IN: AirArmInput = { throttle: 0, brakes: false }
const LAUNCH_IN: LaunchInput = { brakes: false, throttle: 0, human: false, ready: false, wet: false, speed: 0 }
const ARM_OUT: AirArmInput = { throttle: 0, brakes: false }
const THRUST_IN: ThrusterInput = { x: 0, y: 0, w: 0, space: false, lift: false }
const CYBER_OMNI_CTX = {} as OmniTireContext
const CYBER_OMNI_OUT = createOmniTireResult()
const ROLL_IN: RollAssistInput = { biting: false, engaged: false, into: 0, throttle: 0, upY: 1, rate: 0 }
const ROLL_TUNE: RollAssistTune = { ...DEFAULT_ROLL_ASSIST, strength: ROLL_ASSIST_STRENGTH, chargeTime: ROLL_ASSIST_CHARGE }
const BRUSH = { ...DEFAULT_BRUSH }
const MOTOR = { ...DEFAULT_MOTOR }
const SUSP_TUNE: SuspensionTune = { ...DEFAULT_SUSPENSION, sidewall: 0, hardRecover: 35, hardRecoverCap: 2.5 }
const WATER_MOTOR_DRAG = 6
const LAVA_MOTOR_DRAG = 6

export class Cyber extends Vehicle {
  static readonly WHEELS: readonly WheelSpec[] = CYBER_WHEELS
  static readonly CHASSIS: ChassisSpec = CYBER_CHASSIS

  readonly kind = 'cyber' as const
  readonly build: CyberConfigBuild
  readonly chassis: ChassisSpec
  readonly wheels: readonly WheelSpec[]
  readonly wheelCount: number
  /** Strictly Standard (config 0) Cyber carries cold-gas thrusters (#450). */
  readonly hasThrusters: boolean
  /** Cyber never has wings (kept as constant 0 for accessory/UI readers). */
  readonly wingState = 0

  /** Per-wheel steer angle (rad, +left), read by tests and wheel placement. */
  readonly steer: number[]
  private readonly lastSteer: number[]
  /** Per-wheel suspension drop below bump stop (m). */
  private readonly drop: number[]
  private readonly lastDrop: number[]
  /** Per-wheel vertical load (force units). */
  private readonly load: number[]
  /** Per-wheel brush windup along lateral & longitudinal axes. */
  private readonly windS: number[]
  private readonly windF: number[]
  /** Articulated track pod rock pitch (rad, Tracks config). */
  private readonly podRock: number[]
  private readonly lastPodRock: number[]
  private readonly wheelEffects: WheelEffect[]
  private readonly waterWheels: WaterWheel[]
  /** Cumulative wheel/track spin angle (rad; CyberSkin scrolls tracks by -spin * r). */
  spin = 0
  /** Rim linear speed along the nose (m/s), for water paddling, liquid effects, and tests. */
  motorSpeed = 0

  /** Cold-gas tank level, 0..1. Recharges when nothing fires. */
  thrusterFuel = 1
  /** Current cold-gas output 0..1, for plumes, audio and HUD. */
  thrusterActive = 0
  /** What the thrusters are doing this step. */
  thrusterMode: CyberThrusterMode = 'off'
  private readonly thrusterTune: ThrusterTune = { ...DEFAULT_THRUSTERS }
  private readonly thrusters: ThrusterPack
  /** Dedicated air-arming latch for cold-gas thrusters (#712, #778), kept separate from wheel-gyro airAttitude. */
  private readonly thrusterArming = createAirGyroState()

  /** Live tyre scale multiplier (eased toward build.tyreMul * cyber.tireScale). */
  tyre: number
  /** Live suspension lift offset (eased toward cyber.suspensionLift). */
  lift = 0
  /** High-speed Shift + throttle rear handbrake drift (issue 463). */
  handbrake = false
  get handbraking(): boolean { return this.handbrake || this.brakeSpin.active }
  /** Brake and steer spins on ice and snow (#2059). */
  private readonly brakeSpin = new BrakeSpinState()
  /** The powered drift trial's per-pull state (#550; stock unless vehicle.ebrakeDriftTrial is on). */
  private readonly driftTrial = new DriftTrialState()
  /** Launch mode (#922): the squat and the surge of a standing start. */
  readonly launch = new LaunchState()
  /** Slow-speed Shift + throttle precision creep (issue 463). */
  creep = false
  get creeping(): boolean { return this.creep }
  /** Airborne 4WS max-reach blend (0..1). */
  airReach = 0
  /** True while floating or immersed in water/lava (for Leviathan solar canopy safety). */
  private inLiquid = false
  /** Shared ECU contact gate and drivetrain spin-up envelope for airborne gyro (#570). */
  private readonly airGyro = createAirGyroState()
  override get airAttitude(): AirGyroState { return this.airGyro }
  override get unloadedWheelSpeed(): number { return this.wheelsGrounded > 0 ? 0 : this.motorSpeed }

  /** Seconds since a wheel last touched or left near-ground band (0 while grounded/near). */
  private airTime = 0
  private coasting = false
  private impactSpeed = 0
  private sinceImpact = Infinity
  private steerInput = 0
  private crabInput = 0
  private throttle = 0
  private forwardSpeed = 0
  /** Active omni-angle tire contacts and max penetration depth from the last fixed step (#1270). */
  omniTireContacts = 0
  omniTireDepth = 0
  private omniContactHold = 0
  private readonly omniWheels: OmniTireWheel[]
  private readonly rollState: RollAssistState = { charge: 0, t: 0 }

  private readonly massUnits: number
  private readonly comLocal: { x: number; y: number; z: number }
  private readonly inertia: { x: number; y: number; z: number }
  private readonly rays = new RayCaster(CLIMB_SLOT + 1)
  private readonly shapes = new ShapeCaster()
  private readonly contactNormals = new ContactNormalSmoother(8)
  private readonly probe: readonly TyreSample[]
  private readonly botProbe: readonly TyreSample[]

  override readonly ridePosition = new THREE.Object3D()
  private readonly fallback = new THREE.Group()
  private readonly fbBody: THREE.MeshBasicMaterial
  private readonly fbMaterials: THREE.MeshBasicMaterial[] = []
  private readonly fbBase: THREE.Color[] = []
  private readonly fbAccent = new THREE.Color()
  private readonly fbWheels: THREE.Group[] = []
  private readonly fbSpinners: THREE.Group[] = []
  private skin: CyberSkin | null = null
  private skinReady = false
  private disposed = false
  private lastHeadOn: boolean | null = null
  private lastBrakes: boolean | null = null
  private lastNight = NaN
  private lastHeadLevel = NaN
  private lastHeadDrl = NaN
  private readonly wheelRenderSupport = new WheelRenderSupport()
  private readonly wheelHub = new THREE.Vector3()
  private readonly arches: readonly ArchOutline[]
  private readonly archCapCache: { z: number; r: number; y: number }[] = []
  private wheelAlpha = 1

  /** Current mounted CyberSkin, if any. */
  get currentSkin(): CyberSkin | null { return this.skin }
  /** True once the real sculpted skin is mounted. */
  get bodyReady(): boolean { return this.skinReady }
  private readonly mounting?: ReturnType<typeof mountSkin>
  override get mountsUnseen(): boolean { return !!this.mounting }
  override async waitForCoveredBody(): Promise<boolean> {
    return !!(await this.mounting?.ready) && !this.disposed
  }

  /** Expose hidden mechanisms (thruster plumes, solar tonneau) for covered shader warm-up. */
  drawCoveredParts(draw: () => void): void {
    if (this.skin?.drawCoveredParts) this.skin.drawCoveredParts(draw)
    else draw()
  }

  protected override get ownsQE(): boolean { return this.hasThrusters || this.config === CYBER_CONFIG.tracks }
  protected override get wheelPlanKey(): number { return this.tyre }
  /** True on Cyber Tracks: Q or E held on the ground turns all four tracks together (crab walk). */
  get hasCrabToggle(): boolean { return this.config === CYBER_CONFIG.tracks }
  /** Active 4-track diagonal crab walk state on Cyber Tracks. */
  get crabWalk(): boolean { return this.crabWalkActive }
  private get crabWalkActive(): boolean {
    return this.config === CYBER_CONFIG.tracks && Math.abs(this.input.w) > 0.15 && !this.zorbed && this.airTime < NEAR_GROUND_S
  }
  /** Space is the thruster trigger on every Cyber that has them. */
  get thrustersOnSpace(): boolean { return this.hasThrusters }
  /** True while Cyber Standard is past the near-ground window so airborne Shift/LIFT and multi-axis thrusters apply. */
  get thrusterAirborne(): boolean { return this.hasThrusters && !this.zorbed && this.airTime >= NEAR_GROUND_S }

  /** Live tyre radius (m), scaling cleanly with `cyber.tireScale`. */
  get wheelRadius(): number { return this.build.shape.wheelRadius * this.tyre }
  /** Live hub half-track (m), widening gently as tyres grow past stock size. */
  get hubX(): number {
    const extra = Math.max(0, this.tyre / this.build.tyreMul - 1) * this.build.tyreHalfWidth * 0.65
    return this.build.chassis.wheel.x + extra
  }
  /** Reference half-wheelbase (m). */
  get hubZ(): number { return this.build.chassis.wheel.z }
  /** Wheel Z position in body local frame (-Z forward). */
  private wheelZ(wheel: WheelSpec): number { return -wheel.axle * this.build.chassis.wheel.z }
  /** Hub bump-stop height in body local frame, uncapped. */
  private get bumpY(): number { return this.build.restHubY - this.lift + this.build.travel / 2 }
  /**
   * Effective hub bump-stop height for wheel `i`, capped by its fender arch (`cyberMaxHubY`) so
   * physics stops before the drawn wheel hits `CyberSkin.maxHubY` (#2150).
   */
  bumpYFor(i: number): number {
    const raw = this.bumpY
    if (this.build.isTracks) return raw
    const z = this.wheelZ(this.wheels[i]), r = this.wheelRadius
    let c = this.archCapCache[i]
    if (!c || Math.abs(c.z - z) > 1e-3 || c.r !== r) {
      c = { z, r, y: Math.max(cyberMaxHubY(this.arches, this.build.shape.ground, z, r), this.build.restHubY) }
      this.archCapCache[i] = c
    }
    return Math.min(raw, c.y)
  }
  /** Effective suspension travel from `bumpYFor(i)` to full spring extension, preserving `restHubY`. */
  private travelFor(i: number): number {
    const downTravel = this.build.travel / 2
    const upTravel = Math.max(0.02, this.bumpYFor(i) - (this.build.restHubY - this.lift))
    return upTravel + downTravel
  }

  /** The origin's resting height above level ground, moving live with tyre size and lift. */
  override restHeight(): number {
    const extra = this.wheelRadius - this.build.baseRadius
    return this.build.baseRest + extra + this.lift
  }

  /** Sealed stainless cabin water cutout (issue 424), stretched on Leviathan 6x6. */
  cockpitCutout(): CockpitVolume {
    const is6x6 = this.build?.is6x6 ?? this.config === CYBER_CONFIG.leviathan
    return is6x6 ? LEVIATHAN_COCKPIT : this.config === CYBER_CONFIG.standard ? CYBER_COCKPIT : OFFROAD_COCKPIT
  }

  get cameraRoofHeight(): number {
    const { shape } = this.build
    return shape.stations[shape.cab[1]].top[1] - shape.ground
  }
  get cameraCabinReach(): number {
    const { shape } = this.build
    return Math.abs(shape.stations[shape.cab[0]].z)
  }
  get cameraBodyReach(): number {
    const { stations } = this.build.shape
    return Math.max(-stations[0].z, stations[stations.length - 1].z)
  }

  /** Front cord origin on the centre crease of the flush stainless nose. */
  override noseLocal(out: THREE.Vector3): THREE.Vector3 {
    const is6x6 = this.build?.is6x6 ?? this.config === CYBER_CONFIG.leviathan
    if (this.config === CYBER_CONFIG.standard) return out.set(0, 0.535 - CYBER_SHAPE.ground, -CYBER_HALF_LENGTH)
    return is6x6 ? out.set(0, 0.14, -3.02) : out.set(0, 0.14, -2.80)
  }

  /** Rear tow-hitch receiver under the tailgate bumper (issue 475), at the rear socket. */
  override towHitchLocal(out: THREE.Vector3): THREE.Vector3 {
    const is6x6 = this.build?.is6x6 ?? this.config === CYBER_CONFIG.leviathan
    if (this.config === CYBER_CONFIG.standard) return out.set(0, 0.4125 - CYBER_SHAPE.ground, CYBER_HALF_LENGTH - 0.012)
    return is6x6 ? out.set(0, -0.05, 3.88) : out.set(0, -0.025, 2.75)
  }

  override getWheelEffects(): readonly WheelEffect[] { return this.wheelEffects }

  override getWaterWheels(): readonly WaterWheel[] {
    const radius = this.wheelRadius
    const width = this.build.tyreHalfWidth * 2 * (1 + (this.tyre / this.build.tyreMul - 1) * 0.5)
    const hubX = this.hubX
    // A pod's belt on the ground, grown with the pod as its radius is (issue 708).
    const length = this.build.isTracks ? TRACK_POD_TARGET_LENGTH * radius / this.build.baseRadius : undefined
    for (let i = 0; i < this.wheelCount; i++) {
      const wheel = this.wheels[i], w = this.waterWheels[i]
      w.x = wheel.side * hubX
      w.z = this.wheelZ(wheel)
      w.y = Math.min(this.bumpYFor(i) - this.drop[i], this.skin?.maxHubY?.(i, w.z) ?? Infinity)
      w.radius = radius
      w.width = width
      w.length = length
      w.rimSpeed = this.motorSpeed
    }
    return this.waterWheels
  }

  protected override bodyMass(): number { return this.massUnits }
  protected override hasTireSolidContact(): boolean { return this.omniTireContacts > 0 }

  protected override applyColors(): void {
    this.fbBase[0]?.set(this.colors.body)
    this.fbAccent.set(this.colors.accent)
    for (let i = 0; i < this.fbMaterials.length; i++) {
      this.fbMaterials[i].color.copy(this.fbBase[i]).lerp(this.fbAccent, 0.45)
    }
    this.skin?.setColors(this.colors.body, this.colors.accent, this.colors.trim)
  }

  constructor(
    game: Game,
    terrain: Terrain,
    position: THREE.Vector3,
    heading = 0,
    skinFactory?: SkinFactory,
    config = 0,
  ) {
    super(game, terrain, position, heading)
    const build = this.build = cyberBuildFor(config)
    this.chassis = build.chassis
    this.config = build.config
    this.wheels = build.wheels
    const n = this.wheelCount = build.wheels.length
    this.hasThrusters = build.hasThrusters
    this.tyre = build.tyreMul * cyberTireScale.value
    this.lift = cyberSuspensionLift.value
    this.arches = cyberArches(build.config)
    this.thrusters = new ThrusterPack(this.thrusterTune)

    this.steer = Array.from({ length: n }, () => 0)
    this.lastSteer = Array.from({ length: n }, () => 0)
    this.drop = Array.from({ length: n }, (_, i) => this.travelFor(i) - build.travel / 2)
    this.lastDrop = Array.from({ length: n }, (_, i) => this.travelFor(i) - build.travel / 2)
    this.load = Array.from({ length: n }, () => 0)
    this.windS = Array.from({ length: n }, () => 0)
    this.windF = Array.from({ length: n }, () => 0)
    this.podRock = Array.from({ length: n }, () => 0)
    this.lastPodRock = Array.from({ length: n }, () => 0)
    this.wheelEffects = createWheelEffects(n)
    this.waterWheels = createWaterWheels(n)
    this.omniWheels = createOmniTireWheels(n)

    const chassis = build.chassis
    const world = game.world
    world.createCollider(
      RAPIER.ColliderDesc.convexHull(new Float32Array(chassis.hull))!
        .setDensity(0)
        .setFriction(0.6)
        .setRestitution(0.25)
        .setCollisionGroups(Vehicle.chassisGroups()),
      this.body,
    )
    world.createCollider(
      RAPIER.ColliderDesc.cuboid(chassis.skid.half.x, chassis.skid.half.y, chassis.skid.half.z)
        .setTranslation(chassis.skid.center.x, chassis.skid.center.y, chassis.skid.center.z)
        .setDensity(0)
        .setFriction(0)
        .setFrictionCombineRule(RAPIER.CoefficientCombineRule.Multiply)
        .setRestitution(0.2)
        .setCollisionGroups(Vehicle.chassisGroups()),
      this.body,
    )

    const m = this.massUnits = chassis.mass
    const w = chassis.standIn.x, h = chassis.standIn.y + 0.65, l = chassis.standIn.z
    this.comLocal = { x: 0, y: chassis.comY ?? -0.2, z: chassis.comZ }
    this.inertia = {
      x: (m / 12) * (h * h + l * l),
      y: (m / 12) * (w * w + l * l),
      z: (m / 12) * (w * w + h * h) * 1.4,
    }
    this.body.setAdditionalMassProperties(m, this.comLocal, this.inertia, { x: 0, y: 0, z: 0, w: 1 }, true)
    this.body.setLinearDamping(0.02)
    this.body.setAngularDamping(GROUND_DAMP)

    this.probe = tyreProbe(1, build.tyreHalfWidth * 2, build.isTracks ? build.contactRays : Math.max(5, build.contactRays))
    this.botProbe = this.probe.slice(0, Math.min(3, this.probe.length))

    // Ride camera sits at the driver's eye in the left front seat; CyberSkin tags glass/driver seat hideInRide.
    this.object.userData.cockpit = false
    const six = build.is6x6
    this.ridePosition.position.set(-0.42, CYBER_EYE_Y, -0.54)
    if (six) this.ridePosition.position.applyMatrix4(LEVIATHAN_CARRY)
    this.ridePosition.position.y -= build.shape.ground
    this.object.add(this.ridePosition)

    this.fbBody = new THREE.MeshBasicMaterial()
    this.buildFallback()
    this.object.add(this.fallback)
    if (skinFactory) this.mounting = mountSkin(this.object, skinFactory, skin => {
      this.skin = skin as CyberSkin | null
    }, skin => {
      skin.setTyreScale?.(this.tyre, 1 + (this.tyre / this.build.tyreMul - 1) * 0.5)
      this.applyColors()
      this.placeWheels(1, undefined, this.skin)
      this.skinReady = true
      this.showBody()
      this.object.userData.ridePartsVersion = ((this.object.userData.ridePartsVersion as number) || 0) + 1
    }, show => this.whenUnseen(show))
    if (this.mounting && typeof window !== 'undefined') trackUnseenBody(this.mounting.ready)
    this.placeWheels(1)
  }

  private buildFallback(): void {
    const ch = this.build.chassis
    const dark = new THREE.MeshBasicMaterial()
    const body = new THREE.Mesh(new THREE.BoxGeometry(ch.standIn.x, ch.standIn.y, ch.standIn.z), this.fbBody)
    body.position.set(0, 0.45, 0)
    body.castShadow = true
    this.fallback.add(body)
    const r = this.build.baseRadius
    const tyreGeo = new THREE.CylinderGeometry(r, r, this.build.tyreHalfWidth * 2, 16)
    tyreGeo.rotateZ(Math.PI / 2)
    const rim = new THREE.MeshBasicMaterial()
    this.fbBase.push(new THREE.Color(this.colors.body), new THREE.Color(0x171b20), new THREE.Color(0x89949f))
    this.fbAccent.set(this.colors.accent)
    for (const mat of [this.fbBody, dark, rim]) {
      mat.transparent = true
      mat.depthWrite = false
      this.fbMaterials.push(mat)
    }
    this.applyColors()
    for (let i = 0; i < this.wheelCount; i++) {
      const g = new THREE.Group()
      const spinner = new THREE.Group()
      const t = new THREE.Mesh(tyreGeo, dark)
      t.castShadow = true
      spinner.add(t)
      g.add(spinner)
      this.fallback.add(g)
      this.fbWheels.push(g)
      this.fbSpinners.push(spinner)
    }
  }

  private showBody(): void {
    this.fallback.visible = !this.skinReady
  }

  private cast(maxDist: number, slot = 0): RAPIER.RayColliderIntersection | null {
    return this.rays.cast(this.game.world, ORIGIN, DOWN, maxDist, true, RAPIER.QueryFilterFlags.EXCLUDE_SENSORS, RAY_GROUPS, this.body, slot)
  }

  override fixedUpdate(dt: number): void {
    // Space and pad Y are holds on Standard. The Zorb still owns its hop toggle.
    if (this.isLocal && this.hasThrusters) this.game.input?.syncHeldSpecial?.()
    super.fixedUpdate(dt)
  }

  protected override applyForces(dt: number): void {
    const b = this.body, build = this.build, n = this.wheelCount
    const driven = !(this.stepPreReady ? this.stepKinematic : b.isKinematic())
    for (let i = 0; i < n; i++) {
      this.lastDrop[i] = this.drop[i]
      this.lastSteer[i] = this.steer[i]
      this.lastPodRock[i] = this.podRock[i]
    }
    const gravity = -this.game.world.gravity.y

    // Live stance easing for tyre scale and suspension lift (never throws the body).
    const prevTyre = this.tyre
    const targetTyre = build.tyreMul * cyberTireScale.value
    this.tyre = moveToward(this.tyre, targetTyre, STANCE_RATE * dt)
    this.lift = moveToward(this.lift, cyberSuspensionLift.value, STANCE_RATE * dt)
    if (this.tyre !== prevTyre && this.skinReady && this.skin) {
      this.skin.setTyreScale(this.tyre, 1 + (this.tyre / build.tyreMul - 1) * 0.5)
    }

    // Q and E own thruster yaw (Standard) or crab walk (Tracks): read live w directly for local humans.
    if (this.isLocal && !this.botDriven && !this.object.userData.autopilot && !this.zorbed && this.ownsQE) {
      this.input.w = this.game.input.state?.w ?? this.input.w
    }

    const ease = Math.min(1, dt * INPUT_SMOOTHING)
    const steerEase = build.isTracks ? ease : Math.min(1, dt * cyberSteerRate.value)
    this.steerInput += (clamp(this.input.x, -1, 1) - this.steerInput) * steerEase
    this.crabInput += (clamp(this.input.w, -1, 1) - this.crabInput) * ease
    const rawY = clamp(this.input.y, -1, 1)
    if (rawY !== 0 && this.throttle * rawY < 0) this.throttle = rawY * ease
    else this.throttle += (rawY - this.throttle) * ease

    const wasAirborne = this.wheelsGrounded === 0
    this.landedThisStep = false
    if (this.zorbed) {
      this.handbrake = false
      this.creep = false
      this.launch.reset()
      this.airReach = 0
      this.omniTireContacts = 0
      this.omniTireDepth = 0
      this.omniContactHold = 0
      this.contactNormals.resetAll()
      resetAirGyroState(this.airGyro)
      resetAirGyroState(this.thrusterArming)
      this.setThrust('off', 0)
      for (let i = 0; i < n; i++) {
        this.steer[i] = smoothWheelSteer(this.steer[i], 0, dt)
        this.drop[i] += (this.travelFor(i) - this.drop[i]) * Math.min(1, dt * 6)
        this.load[i] = 0
        this.windS[i] = this.windF[i] = 0
        this.wheelEffects[i].grounded = false
        this.wheelEffects[i].slip = 0
      }
      this.wheelsGrounded = 0
      return
    }

    const q = this.stepPreReady ? this.stepRot : b.rotation()
    const p = this.stepPreReady ? this.stepPos : b.translation()
    const x2 = q.x + q.x, y2 = q.y + q.y, z2 = q.z + q.z
    const xx = q.x * x2, xy = q.x * y2, xz = q.x * z2, yy = q.y * y2, yz = q.y * z2, zz = q.z * z2
    const wx = q.w * x2, wy = q.w * y2, wz = q.w * z2
    // Body right, up, and back (+Z) columns in world space.
    const r00 = 1 - (yy + zz), r10 = xy + wz, r20 = xz - wy
    const r01 = xy - wz, r11 = 1 - (xx + zz), r21 = yz + wx
    const r02 = xz + wy, r12 = yz - wx, r22 = 1 - (xx + yy)
    const v = this.stepPreReady ? this.liquidState.preV : b.linvel()
    const w = this.stepPreReady ? this.liquidState.preW : b.angvel()
    const vx = v.x, vy = v.y, vz = v.z, avx = w.x, avy = w.y, avz = w.z
    const c = this.comLocal
    const comX = p.x + r00 * c.x + r01 * c.y + r02 * c.z
    const comY = p.y + r10 * c.x + r11 * c.y + r12 * c.z
    const comZ = p.z + r20 * c.x + r21 * c.y + r22 * c.z
    const forward = this.forwardSpeed = -(vx * r02 + vy * r12 + vz * r22)
    const sideSpeed = vx * r00 + vy * r10 + vz * r20
    const yawRate = avx * r01 + avy * r11 + avz * r21

    const horizSpeedSq = vx * vx + vz * vz
    const horizSpeed = Math.sqrt(horizSpeedSq)
    const brakes = this.input.brakes
    const rawThrottle = Math.abs(this.input.y) > DEADZONE ? this.input.y : 0
    let throttle = Math.abs(this.throttle) > DEADZONE ? this.throttle : 0
    const human = !this.botDriven && !this.object.userData.autopilot
    // Launch mode (#922, chassis/LaunchControl.ts): armed by a double tap and hold of the brake at rest, it holds
    // the truck instead of creeping, squats it (launchSpringOffset) and, on release, scales the motor's pull and the tyres' bite.
    const launchLiquid = this.terrain.liquidKindAt?.(p.x, p.z) ?? null
    LAUNCH_IN.brakes = brakes; LAUNCH_IN.throttle = rawThrottle; LAUNCH_IN.human = human; LAUNCH_IN.speed = horizSpeed
    LAUNCH_IN.wet = this.inLiquid || ((launchLiquid === 'water' || launchLiquid === 'lava') && (this.terrain.liquidHeightAt?.(p.x, p.z) ?? -Infinity) > p.y - this.restHeight())
    LAUNCH_IN.ready = this.wheelsGrounded === n && r11 > LAUNCH_UPRIGHT && !LAUNCH_IN.wet && this.thrusterActive === 0
    stepLaunch(this.launch, LAUNCH_IN, dt)
    // The surge holds the pedal down for its own short life, so a tapped throttle still launches.
    if (this.launch.pedal > 0 && this.launch.pedal > throttle) {
      throttle = this.launch.pedal
      this.throttle = Math.max(this.throttle, throttle)
    }
    const handbrakeGate = this.creep ? Math.max(HANDBRAKE_STOP, CYBER_CREEP_SPEED + 1) : HANDBRAKE_STOP
    this.handbrake = brakes && human && Math.abs(rawThrottle) > DEADZONE && horizSpeedSq > handbrakeGate * handbrakeGate
    this.creep = brakes && !this.handbrake && !this.launch.holding && human && Math.abs(rawThrottle) > DEADZONE
    this.brakeSpin.step(brakes && human && !this.creep && !this.launch.holding, this.input.x, horizSpeed, yawRate, dt)
    const handbrakeEase = (this.handbrake ? 1 - HANDBRAKE_EASE : 1) * this.brakeSpin.assist
    this.driftTrial.step(CYBER_DRIFT_BUILD[build.config] ?? null, this.handbrake, brakes && !this.handbrake && !this.creep, dt)
    const driftLock = this.driftTrial.lock()
    const driftFront = this.driftTrial.frontSteer()

    const grip = build.grip
    const crabbing = this.crabWalkActive
    const crabCmd = crabbing ? this.crabInput : 0
    this.airReach = moveToward(this.airReach, wasAirborne ? AIR_STEER_REACH : 0, dt * 6)

    const fullBrake = brakes && !this.handbrake && !this.creep
    const serviceBrake = fullBrake && human && horizSpeed > HOLD_SPEED
    const brakeLock = fullBrake && human && horizSpeed < CYBER_CREEP_SPEED + 1

    // Steering via shared SteeringRig (with creep / stopped-on-brake full steering lock on wheeled builds; #463, #550).
    const wheelbase = build.is6x6 ? 4.4 : 3.7
    const lockCapDeg = (this.creep || brakeLock) && !build.isTracks
      ? (build.is6x6 ? Math.min(31, build.maxSteerDeg + 4) : 42)
      : build.maxSteerDeg
    STEER_LIMITS.steerAngle = lockCapDeg
    STEER_LIMITS.rearSteer = (this.creep || brakeLock) && !build.isTracks ? Math.min(20, build.rearSteerDeg + 6) : build.rearSteerDeg
    STEER_LIMITS.crabAngle = build.maxSteerDeg
    STEER_LIMITS.grip = grip
    STEER_LIMITS.turnShare = build.isTracks ? LEGACY_TURN_SHARE : cyberTurnShare.value
    STEER_LIMITS.floorDeg = (this.creep || brakeLock) ? lockCapDeg : build.isTracks ? 3.5 : cyberSteerFloor.value
    STEER_LIMITS.rearFadeTo = build.isTracks ? 30 : cyberRearSteerFade.value
    STEER_LIMITS.airReach = this.airReach
    // On Cyber Tracks, Q/E puts all four pods in pure in-phase diagonal crab walk at full TRACK_POD_MAX_STEER_DEG.
    const trackMaxYaw = build.isTracks ? build.maxSteerDeg * (Math.PI / 180) : Infinity
    if (build.isTracks && crabbing) {
      const crabYaw = clamp(-crabCmd * trackMaxYaw, -trackMaxYaw, trackMaxYaw)
      for (let i = 0; i < n; i++) this.steer[i] = smoothWheelSteer(this.steer[i], crabYaw, dt)
    } else {
      const rig = steerRig(this.steerInput, crabCmd, horizSpeed, wheelbase, Math.max(1, gravity), STEER_LIMITS, STEER_OUT)
      // Side-lying omni-tire cooperative steering (#1270): align rear wheels in-phase with the fronts
      // (up to crab-steer reach, held across brief climbing hops) so all biting tyres roll upright together.
      if (!build.isTracks && r11 < OMNI_SUSPENSION_HANDOFF + 0.04 && (this.omniTireContacts > 0 || this.omniContactHold > 0)) {
        const rearLim = (build.is6x6 ? build.rearSteerDeg : Math.min(22, build.maxSteerDeg)) * (Math.PI / 180)
        rig.rear = clamp(rig.front, -rearLim, rearLim)
      }
      for (let i = 0; i < n; i++) {
        const wheel = this.wheels[i]
        const targetYaw = clamp(wheelYaw(wheel.front, wheel.steerShare, rig), -trackMaxYaw, trackMaxYaw) * (wheel.front ? driftFront : 1)
        this.steer[i] = smoothWheelSteer(this.steer[i], targetYaw, dt)
      }
    }

    // Suspension & wheel ground contacts via shared WheelSuspension + BrushDrivetrain.
    const m = this.massUnits, share = m / n
    const baseTravel = build.travel, droop = build.droop
    const radius = this.wheelRadius, hubX = this.hubX
    const top = Math.max(5, cyberTopSpeed.value * build.speedShare)
    const power = Math.max(0.2, cyberPower.value) * build.powerScale * BASE_SPECIFIC_POWER * share
    SUSP_TUNE.damping = build.damping
    springRates(share, baseTravel, Math.max(1, gravity), SUSP_TUNE, 1, RATES)
    // The launch squat (#922): while armed the rear springs sit this much lower in their own travel and the front
    // holds or rises (launch.squatFront), so the truck rakes back as a loaded start does.
    const launchDrop = this.launch.drop(baseTravel), launchFront = this.launch.frontDrop(baseTravel)

    const freeRoll = this.thrusterMode === 'boost'
    const creepBaseTarget = this.creep ? Math.sign(rawThrottle) * CYBER_CREEP_SPEED : 0
    // At full lock the tyres already saturate. Widen only the lateral axis of the
    // friction circle at road speed, retaining the motor and brake force limits.
    const cornerGrip = build.is6x6 ? cyberLeviathanCornerGrip.value : cyberCornerGrip.value
    const blend = build.isTracks || brakes ? 0 : THREE.MathUtils.smoothstep(forward, 10, 28)
    const extraGrip = (cornerGrip / grip - 1) * blend
    const staticLoad = share * Math.max(1, gravity)
    const creepCurvature = this.creep && this.hubZ > 1e-4
      ? (Math.tan(this.steer[0]) - Math.tan(this.steer[n - 1])) / (2 * this.hubZ)
      : 0

    DOWN.x = -r01; DOWN.y = -r11; DOWN.z = -r21
    const podReach = build.isTracks ? (build.chassis.dualRayReach ?? 0.52) * this.tyre : 0
    const cyberWidthScale = 1 + (this.tyre / build.tyreMul - 1) * 0.5
    const cyberHalfWidth = build.tyreHalfWidth * cyberWidthScale
    const sideClimbing = !build.isTracks && (this.omniTireContacts > 0 || this.omniContactHold > 0)
    const suspGroundMin = build.isTracks ? DEFAULT_GROUND_MIN : omniSuspensionGroundMin(DEFAULT_GROUND_MIN, sideClimbing)
    let grounded = 0
    let fx = 0, fy = 0, fz = 0, tx = 0, ty = 0, tz = 0

    for (let i = 0; i < n; i++) {
      const wheel = this.wheels[i]
      const bumpY = this.bumpYFor(i)
      const travel = this.travelFor(i)
      const lx = wheel.side * hubX, lz = this.wheelZ(wheel)
      const yaw = this.steer[i], cy = Math.cos(yaw), sy = Math.sin(yaw)
      const wfx = -(r02 * cy + r00 * sy), wfy = -(r12 * cy + r10 * sy), wfz = -(r22 * cy + r20 * sy)
      const wsx = r00 * cy - r02 * sy, wsy = r10 * cy - r12 * sy, wsz = r20 * cy - r22 * sy
      FWD.x = wfx; FWD.y = wfy; FWD.z = wfz
      SIDE.x = wsx; SIDE.y = wsy; SIDE.z = wsz

      const bx = p.x + r00 * lx + r01 * bumpY + r02 * lz
      const by = p.y + r10 * lx + r11 * bumpY + r12 * lz
      const bz = p.z + r20 * lx + r21 * bumpY + r22 * lz

      let bestDrop = Infinity
      let groundedWheel = false
      let target: RAPIER.RigidBody | null = null

      if (podReach > 0) {
        // Dual-ray + centre ground sampling for triangular track pods, recording winning ray origin (#639).
        const maxD = travel + droop + radius
        let bestHit: RAPIER.RayColliderIntersection | null = null
        let hitOx = bx, hitOy = by, hitOz = bz
        for (let s = 0; s < 3; s++) {
          const offset = s === 0 ? 0 : (s === 1 ? podReach : -podReach)
          const ox = bx + wfx * offset, oy = by + wfy * offset, oz = bz + wfz * offset
          ORIGIN.x = ox; ORIGIN.y = oy; ORIGIN.z = oz
          const hit = this.cast(maxD, s)
          if (!hit) continue
          const d = hit.timeOfImpact - radius
          if (d < bestDrop) {
            bestDrop = d; bestHit = hit
            hitOx = ox; hitOy = oy; hitOz = oz
          }
        }
        if (bestHit) {
          groundedWheel = true
          target = supportingVehicle(bestHit.collider)
          const toi = bestHit.timeOfImpact
          POINT.x = hitOx + DOWN.x * toi
          POINT.y = hitOy + DOWN.y * toi
          POINT.z = hitOz + DOWN.z * toi
          NORMAL.x = bestHit.normal.x; NORMAL.y = bestHit.normal.y; NORMAL.z = bestHit.normal.z
        }
      } else {
        // Swept RoundCylinder wheel-volume contact with steered multi-ray fallback (also fixes
        // lateral sample.dx width scaling and wall-normal filtering, #691).
        CYBER_VOL_Q.world = this.game.world
        CYBER_VOL_Q.body = b
        CYBER_VOL_Q.rays = this.rays
        CYBER_VOL_Q.shapes = this.shapes
        CYBER_VOL_Q.bx = bx; CYBER_VOL_Q.by = by; CYBER_VOL_Q.bz = bz
        CYBER_VOL_Q.qx = q.x; CYBER_VOL_Q.qy = q.y; CYBER_VOL_Q.qz = q.z; CYBER_VOL_Q.qw = q.w
        CYBER_VOL_Q.downX = DOWN.x; CYBER_VOL_Q.downY = DOWN.y; CYBER_VOL_Q.downZ = DOWN.z
        CYBER_VOL_Q.wsx = wsx; CYBER_VOL_Q.wsy = wsy; CYBER_VOL_Q.wsz = wsz
        CYBER_VOL_Q.wfx = wfx; CYBER_VOL_Q.wfy = wfy; CYBER_VOL_Q.wfz = wfz
        CYBER_VOL_Q.yaw = yaw
        CYBER_VOL_Q.radius = radius
        CYBER_VOL_Q.halfWidth = cyberHalfWidth
        CYBER_VOL_Q.reach = travel + droop
        CYBER_VOL_Q.probe = this.botDriven ? this.botProbe : this.probe
        CYBER_VOL_Q.widthScale = cyberWidthScale
        CYBER_VOL_Q.filterGroups = RAY_GROUPS
        CYBER_VOL_Q.groundMin = suspGroundMin
        CYBER_VOL_Q.botDriven = this.botDriven
        CYBER_VOL_Q.smoother = this.contactNormals
        CYBER_VOL_Q.wheelIndex = i
        CYBER_VOL_Q.dt = dt
        if (castWheelVolume(CYBER_VOL_Q, CYBER_VOL_HIT)) {
          groundedWheel = true
          target = supportingVehicle(CYBER_VOL_HIT.collider)
          bestDrop = CYBER_VOL_HIT.drop
          POINT.x = CYBER_VOL_HIT.px; POINT.y = CYBER_VOL_HIT.py; POINT.z = CYBER_VOL_HIT.pz
          NORMAL.x = CYBER_VOL_HIT.nx; NORMAL.y = CYBER_VOL_HIT.ny; NORMAL.z = CYBER_VOL_HIT.nz
        }
      }

      const eff = this.wheelEffects[i]
      if (!groundedWheel) {
        this.drop[i] = moveToward(this.drop[i], travel + droop * 0.5, dt * 3)
        this.load[i] = 0
        this.windS[i] = this.windF[i] = 0
        this.podRock[i] += (0 - this.podRock[i]) * Math.min(1, dt * 6)
        eff.grounded = false
        eff.slip = 0
        continue
      }

      grounded++
      if (target) this.wheelSupportBody = target
      const dropNow = clamp(bestDrop, 0, travel + droop)
      this.drop[i] = dropNow
      // Only the spring sees the launch offset. The drawn wheel keeps its actual contact.
      if (driven && launchDrop > 0) bestDrop += launchSpringOffset(bestDrop, travel, wheel.front ? launchFront : launchDrop)
      const squeeze = travel - bestDrop

      eff.grounded = true
      eff.point.set(POINT.x, POINT.y, POINT.z)
      eff.normal.set(NORMAL.x, NORMAL.y, NORMAL.z)

      if (build.isTracks) {
        const nDotF = NORMAL.x * wfx + NORMAL.y * wfy + NORMAL.z * wfz
        const nDotU = NORMAL.x * r01 + NORMAL.y * r11 + NORMAL.z * r21
        const targetRock = clamp(Math.atan2(nDotF, Math.max(0.2, nDotU)), -0.45, 0.45)
        this.podRock[i] += (targetRock - this.podRock[i]) * Math.min(1, dt * 12)
      }

      const rx = POINT.x - comX, ry = POINT.y - comY, rz = POINT.z - comZ
      const surface = target?.velocityAtPoint(POINT)
      const pvx = vx + avy * rz - avz * ry - (surface?.x ?? 0)
      const pvy = vy + avz * rx - avx * rz - (surface?.y ?? 0)
      const pvz = vz + avx * ry - avy * rx - (surface?.z ?? 0)
      const vN = pvx * NORMAL.x + pvy * NORMAL.y + pvz * NORMAL.z
      const vF = pvx * wfx + pvy * wfy + pvz * wfz
      const vS = pvx * wsx + pvy * wsy + pvz * wsz
      eff.slip = Math.abs(vS)

      if (!driven) {
        this.load[i] = squeeze > 0 ? share * G0 : 0
        continue
      }

      const load = squeeze >= 0
        ? suspensionLoad(squeeze, travel, vN, RATES, share, radius, dt, SUSP_TUNE)
        : droopLoad(-squeeze, droop, share, G0)
      const support = vehicleLoad(target, load, vN, m, n, dt, G0)
      this.load[i] = support

      const rearLoose = this.handbrake && !wheel.front
      let recovery = 0
      if (rearLoose) {
        const slipAngle = Math.atan2(Math.abs(vS), Math.abs(vF))
        this.driftTrial.noteRearSlip(slipAngle)
        const u = clamp(slipAngle / HANDBRAKE_RECOVERY_ANGLE, 0, 1)
        recovery = u * u * (3 - 2 * u)
      }

      let side = brushForce(this.windS, i, vS, dt, share, BRUSH)
      let along: number
      const hold = this.standHold || (!freeRoll && (fullBrake || rearLoose || (!this.creep && throttle === 0 && Math.abs(vF) < HOLD_SPEED)))
      if (this.creep) {
        const diffScale = creepCurvature !== 0
          ? clamp((1 + creepCurvature * lx) * cy + (creepCurvature * -lz) * sy, 0.1, 2.2)
          : 1
        along = brushForce(this.windF, i, vF - creepBaseTarget * diffScale, dt, share, BRUSH)
      } else if (hold) {
        along = brushForce(this.windF, i, rearLoose ? vF * (1 - recovery) * driftLock : vF, dt, share, BRUSH)
      } else if (freeRoll && throttle === 0) {
        this.windF[i] = 0
        along = 0
      } else {
        this.windF[i] = 0
        // Snappy counter-torque electric braking when reversing direction against travel.
        if (rawThrottle !== 0 && rawThrottle * vF < -0.5) {
          along = Math.sign(rawThrottle) * share * G0 * REVERSE_BRAKE_G
        } else {
          along = motorForce(throttle, vF, share, G0, top, power, MOTOR) * this.launch.forceScale
        }
      }

      const hbBase = n > 4
        ? HANDBRAKE_GRIP + (1 - HANDBRAKE_GRIP) * (wheel.steerShare < 1 ? 0.5 : 0.35)
        : HANDBRAKE_GRIP
      const hbFloor = rearLoose ? this.driftTrial.rearGrip(this.brakeSpin.rearGrip(hbBase)) : hbBase
      const wheelGrip = rearLoose ? grip * (hbFloor + (1 - hbFloor) * recovery) : wheel.front ? grip : grip * this.driftTrial.releaseGrip(hbBase)
      const ground = gripAt(this.terrain, POINT.x, POINT.z, POINT.y)
      this.brakeSpin.feel(ground)
      const cap = wheelGrip * this.launch.gripScale * ground * support
      if (serviceBrake) {
        const brakeShare = wheel.front ? cyberFrontBrakeBias.value : 1
        const sideCap = wheel.front ? 0.72 : 0.58
        lateralPriorityBrake(side, along, cap, brakeShare, sideCap, BRAKE_OUT)
        side = BRAKE_OUT.side
        along = BRAKE_OUT.along
        this.windS[i] *= BRAKE_OUT.sideKeep
        this.windF[i] *= BRAKE_OUT.alongKeep
      } else {
        // A landing can put many times the wheel's weight through the bump stop.
        // Only the normal running load earns extra bite, never the impact impulse.
        const sideScale = 1 + extraGrip * (staticLoad / Math.max(staticLoad, support))
        const keep = frictionCircle(side / sideScale, along, cap)
        if (keep < 1) {
          side *= keep; along *= keep
          this.windS[i] *= keep; this.windF[i] *= keep
        }
      }

      if (this.brakeSpin.weight > 0) {
        SPIN_OUT.side = side; SPIN_OUT.along = along; SPIN_OUT.drive = 0
        const pull = rawThrottle !== 0 ? motorForce(rawThrottle, vF, share, G0, top, power, MOTOR) : 0
        this.brakeSpin.tyre(SPIN_OUT, lx - c.x, lz - c.z, cy, sy, vS, vF, share, dt, pull, grip * this.launch.gripScale * ground * support)
        side = SPIN_OUT.side; along = SPIN_OUT.along
      }
      const sx = NORMAL.x * support, syF = NORMAL.y * support, sz = NORMAL.z * support
      fx += sx; fy += syF; fz += sz
      tx += ry * sz - rz * syF; ty += rz * sx - rx * sz; tz += rx * syF - ry * sx

      const arm = reliefArm(rx, ry, rz, r01, r11, r21, build.chassis.rollRelief ?? 0.74, ARM)
      const gx = wfx * along + wsx * side
      const gy = wfy * along + wsy * side
      const gz = wfz * along + wsz * side
      if (driftForceProbe) driftForceProbe(wheel.front, gx, gz, wfx * along, wfz * along)
      reactAt(target, POINT, sx + gx, syF + gy, sz + gz, dt)
      fx += gx; fy += gy; fz += gz
      tx += arm.y * gz - arm.z * gy; ty += arm.z * gx - arm.x * gz; tz += arm.x * gy - arm.y * gx
    }

    this.wheelsGrounded = grounded
    if (grounded === 0) this.creep = false
    this.landedThisStep = wasAirborne && grounded > 0
    if (this.landedThisStep) this.landingImpact = Math.max(0, -vy)

    // Rim speed + liquid state coupling (feeds Boat Mode water paddling, lava crawl, and generic water FX).
    const liqKind = this.terrain.liquidKindAt?.(p.x, p.z) ?? null
    const liqY = this.terrain.liquidHeightAt?.(p.x, p.z, p.y) ?? -Infinity
    const inLiquidNow = (liqKind === 'water' || liqKind === 'lava') && liqY > p.y - this.restHeight()
    const recentContact = this.liquidState.hull.mean > 0 || this.liquidState.wasImmersed
    this.inLiquid = inLiquidNow || (recentContact && liqKind !== null && inHullBand(p.y, liqY))

    if (grounded > 0) {
      if (serviceBrake) this.motorSpeed = forward * (1 - 0.18 * cyberFrontBrakeBias.value)
      else if (this.standHold || fullBrake) this.motorSpeed = 0
      else if (rawThrottle > DEADZONE) this.motorSpeed = Math.max(0, forward)
      else if (rawThrottle < -DEADZONE) this.motorSpeed = Math.min(0, forward)
      else this.motorSpeed = forward
    } else if (this.inLiquid) {
      const targetPaddle = rawThrottle * top * 0.45
      const drag = liqKind === 'lava' ? LAVA_MOTOR_DRAG : WATER_MOTOR_DRAG
      this.motorSpeed += (targetPaddle - this.motorSpeed) * Math.min(1, drag * dt)
    } else {
      if (Math.abs(rawThrottle) > DEADZONE) {
        this.motorSpeed = moveToward(this.motorSpeed, rawThrottle * top, 35 * dt)
      } else if (brakes) {
        this.motorSpeed = moveToward(this.motorSpeed, 0, 50 * dt)
      } else {
        this.motorSpeed *= Math.max(0, 1 - 0.45 * dt)
      }
    }
    this.liquidState.wheelSpeed = this.motorSpeed
    this.liquidState.wheel.x = hubX
    this.liquidState.wheel.z = this.hubZ
    this.liquidState.wheel.radius = radius
    this.liquidState.wheel.steerFront = this.steer[0]
    this.liquidState.wheel.steerRear = this.steer[n - 1]

    // Track airborne time for near-ground cold-gas thruster & crab-walk switching.
    this.airTime = grounded > 0 || this.nearSurface(p.x, p.y, p.z) ? 0 : this.airTime + dt

    const coasting = this.thrusterAirborne
    if (coasting !== this.coasting) {
      b.setAngularDamping(coasting ? THRUST_SAS_DAMP : GROUND_DAMP)
      this.coasting = coasting
    }
    // Only a descending, upright truck receives a flare. Holding Space still costs gas.
    let flare = 0
    if (this.hasThrusters && this.input.special && grounded === 0 && vy < 0 && r11 > 0) {
      const gap = p.y - this.terrain.heightAt(p.x, p.z) - this.restHeight()
      flare = 0.3 * clamp(1 - gap / FLARE_HEIGHT, 0, 1) * Math.min(1, -vy / 8) * r11
    }

    if (!driven) {
      this.stepThrusters(dt, true, r00, r10, r20, r01, r11, r21, r02, r12, r22, avx, avy, avz, rawThrottle, brakes, flare)
      return
    }

    // Front track wall & vehicle climbing (Cyber Tracks): protruding leading front track pods bite vertical faces.
    if (build.chassis.wallClimb && !brakes && rawThrottle > DEADZONE) {
      const climbDirX = -r02 * 0.98 + r01 * 0.2
      const climbDirY = -r12 * 0.98 + r11 * 0.2
      const climbDirZ = -r22 * 0.98 + r21 * 0.2
      const frontZ = this.wheelZ(this.wheels[0]) - podReach
      const probeY = this.bumpYFor(0) - this.travelFor(0) * 0.45
      for (let i = 0; i < 2; i++) {
        const lx = this.wheels[i].side * hubX
        ORIGIN.x = p.x + r00 * lx + r01 * probeY + r02 * frontZ
        ORIGIN.y = p.y + r10 * lx + r11 * probeY + r12 * frontZ
        ORIGIN.z = p.z + r20 * lx + r21 * probeY + r22 * frontZ
        FWD.x = climbDirX; FWD.y = climbDirY; FWD.z = climbDirZ
        const wall = this.rays.cast(this.game.world, ORIGIN, FWD, CLIMB_REACH, true, RAPIER.QueryFilterFlags.EXCLUDE_SENSORS, CLIMB_GROUPS, b, CLIMB_SLOT)
        if (!wall || wall.normal.y > 0.85) continue
        const bite = rawThrottle * (1 - (wall.timeOfImpact / CLIMB_REACH) * 0.35)
        const liftF = m * G0 * 0.95 * bite
        const pressF = m * G0 * 0.35 * bite
        const wxF = -r02 * pressF - wall.normal.x * pressF * 0.2
        const wyF = liftF + Math.max(0, -r12) * pressF
        const wzF = -r22 * pressF - wall.normal.z * pressF * 0.2
        const hrx = ORIGIN.x + climbDirX * wall.timeOfImpact - comX
        const hry = ORIGIN.y + climbDirY * wall.timeOfImpact - comY
        const hrz = ORIGIN.z + climbDirZ * wall.timeOfImpact - comZ
        POINT.x = hrx + comX; POINT.y = hry + comY; POINT.z = hrz + comZ
        reactAt(supportingVehicle(wall.collider), POINT, wxF, wyF, wzF, dt)
        fx += wxF; fy += wyF; fz += wzF
        tx += (hry * wzF - hrz * wyF) * 0.45
        ty += (hrz * wxF - hrx * wzF) * 0.45
        tz += (hrx * wyF - hry * wxF) * 0.45
      }
    }

    // Omni-angle tire-to-terrain collision and spinning-tread rotational torque (#1270) + roll assist.
    const tilted = r11 < SHOULDER_TILT && r11 > -SHOULDER_TILT * 0.7
    const asking = human && Math.abs(rawThrottle) > DEADZONE && Math.abs(this.steerInput) > SHOULDER_STEER
    this.omniTireContacts = 0
    this.omniTireDepth = 0
    let shoulderBit = false
    if (!build.isTracks && driven && (this.isLocal || this.botDriven) && !this.isFlipping) {
      for (let i = 0; i < n; i++) {
        const wheel = this.wheels[i], ow = this.omniWheels[i]
        ow.lx = wheel.side * hubX
        ow.ly = this.bumpYFor(i) - this.drop[i]
        ow.lz = this.wheelZ(wheel)
        ow.side = wheel.side
        ow.steer = this.steer[i]
        ow.radius = radius
        ow.halfWidth = cyberHalfWidth
        ow.groundedBySuspension = this.wheelEffects[i].grounded
      }
      CYBER_OMNI_CTX.world = this.game.world
      CYBER_OMNI_CTX.body = b
      CYBER_OMNI_CTX.rays = this.rays
      CYBER_OMNI_CTX.terrain = this.terrain
      CYBER_OMNI_CTX.px = p.x; CYBER_OMNI_CTX.py = p.y; CYBER_OMNI_CTX.pz = p.z
      CYBER_OMNI_CTX.r00 = r00; CYBER_OMNI_CTX.r10 = r10; CYBER_OMNI_CTX.r20 = r20
      CYBER_OMNI_CTX.r01 = r01; CYBER_OMNI_CTX.r11 = r11; CYBER_OMNI_CTX.r21 = r21
      CYBER_OMNI_CTX.r02 = r02; CYBER_OMNI_CTX.r12 = r12; CYBER_OMNI_CTX.r22 = r22
      CYBER_OMNI_CTX.comX = comX; CYBER_OMNI_CTX.comY = comY; CYBER_OMNI_CTX.comZ = comZ
      CYBER_OMNI_CTX.vx = vx; CYBER_OMNI_CTX.vy = vy; CYBER_OMNI_CTX.vz = vz
      CYBER_OMNI_CTX.avx = avx; CYBER_OMNI_CTX.avy = avy; CYBER_OMNI_CTX.avz = avz
      CYBER_OMNI_CTX.mass = m
      CYBER_OMNI_CTX.ix = this.inertia.x; CYBER_OMNI_CTX.iy = this.inertia.y; CYBER_OMNI_CTX.iz = this.inertia.z
      CYBER_OMNI_CTX.gravity = Math.max(1, gravity)
      CYBER_OMNI_CTX.grip = grip
      CYBER_OMNI_CTX.dt = dt
      CYBER_OMNI_CTX.throttle = human ? rawThrottle : throttle
      CYBER_OMNI_CTX.brakes = brakes
      CYBER_OMNI_CTX.botDriven = this.botDriven
      CYBER_OMNI_CTX.inLiquid = inLiquidNow
      CYBER_OMNI_CTX.groundMin = suspGroundMin
      CYBER_OMNI_CTX.chassisSafeX = 0.55
      CYBER_OMNI_CTX.chassisSafeY = 0.10
      CYBER_OMNI_CTX.raySlot = CLIMB_SLOT
      CYBER_OMNI_CTX.wheelCount = n
      CYBER_OMNI_CTX.wheels = this.omniWheels
      const omni = solveOmniTireContacts(CYBER_OMNI_CTX, CYBER_OMNI_OUT)
      this.omniTireContacts = omni.contacts
      this.omniTireDepth = omni.maxDepth
      this.omniContactHold = omni.contacts > 0 ? 0.4 : Math.max(0, this.omniContactHold - dt)
      if (omni.contacts > 0) {
        fx += omni.fx; fy += omni.fy; fz += omni.fz
        tx += omni.tx; ty += omni.ty; tz += omni.tz
        shoulderBit = !inLiquidNow && tilted && asking && omni.drivenBite > 0
      }
    } else {
      this.omniContactHold = 0
    }
    const downSide = r10 > 0 ? 1 : -1
    const intoRoll = this.steerInput * downSide
    const bodyRollRate = (avx * r02 + avy * r12 + avz * r22) * downSide
    ROLL_IN.biting = shoulderBit
    ROLL_IN.engaged = tilted && asking && !inLiquidNow
    ROLL_IN.into = intoRoll
    ROLL_IN.throttle = rawThrottle
    ROLL_IN.upY = r11
    ROLL_IN.rate = bodyRollRate
    const rollAcc = rollAssist(this.rollState, ROLL_IN, dt, ROLL_TUNE)
    if (rollAcc > 0) {
      const rt = this.inertia.z * rollAcc * downSide
      tx += r02 * rt; ty += r12 * rt; tz += r22 * rt
    }

    // Tail-fin and yaw stability via shared ChassisStability (catches high-speed handbrake drifts cleanly).
    const stab = crabbing ? 0 : handbrakeEase
    if (stab > 0 && grounded >= 2 && horizSpeed > 1) {
      const finZ = build.is6x6 ? 2.4 : 1.8
      FIN_STATE.sideSpeed = sideSpeed
      FIN_STATE.yawRate = yawRate
      FIN_STATE.speed = horizSpeed
      FIN_STATE.finZ = finZ
      FIN_STATE.steer = this.steerInput
      FIN_STATE.strength = stab
      FIN_STATE.mass = m
      FIN_STATE.yawInertia = this.inertia.y
      const fin = finStability(FIN_STATE, FIN_TUNE, FIN_OUT)
      const ffx = r00 * fin.side, ffy = r10 * fin.side, ffz = r20 * fin.side
      const arx = r02 * finZ - (r00 * c.x + r01 * c.y + r02 * c.z)
      const ary = r12 * finZ - (r10 * c.x + r11 * c.y + r12 * c.z)
      const arz = r22 * finZ - (r20 * c.x + r21 * c.y + r22 * c.z)
      fx += ffx; fy += ffy; fz += ffz
      tx += ary * ffz - arz * ffy; ty += arz * ffx - arx * ffz; tz += arx * ffy - ary * ffx
      tx += r01 * fin.yawTorque; ty += r11 * fin.yawTorque; tz += r21 * fin.yawTorque
    }

    let roofGrounded = false
    if (grounded === 0 && r11 < 0.25) {
      if (p.y - this.terrain.heightAt(p.x, p.z) <= 1.6) {
        roofGrounded = true
      } else {
        ORIGIN.x = p.x; ORIGIN.y = p.y; ORIGIN.z = p.z
        FWD.x = 0; FWD.y = -1; FWD.z = 0
        roofGrounded = this.rays.cast(this.game.world, ORIGIN, FWD, 1.6, true, RAPIER.QueryFilterFlags.EXCLUDE_SENSORS, BODY_GROUPS, b, CLIMB_SLOT) !== null
      }
    }
    // Dedicated air-arming latch (#712, #778) for cold-gas thrusters so throttle or brakes held
    // unchanged across a jump lip (including from ground creep) never trigger unwanted nose-dive or
    // belly lift, while allowing deliberate mid-air Shift lift + W/S pitch at any horizontal speed.
    const airArmable = grounded === 0 && this.omniTireContacts === 0 && !this.inLiquid && !roofGrounded && !shoulderBit && this.rollState.charge === 0
    const heldThrottle = rawThrottle !== 0 ? rawThrottle : throttle
    ARM_IN.throttle = rawThrottle
    ARM_IN.brakes = brakes
    stepAirArming(this.thrusterArming, airArmable, dt, ARM_IN)
    const thrArmed = armedAirInput(this.thrusterArming, ARM_IN, ARM_OUT)
    const armedThrThrottle = thrArmed.throttle !== 0 ? heldThrottle : 0

    // Cold-gas thrusters via shared chassis ThrusterPack (Standard config 0 only).
    const thr = this.stepThrusters(dt, false, r00, r10, r20, r01, r11, r21, r02, r12, r22, avx, avy, avz, armedThrThrottle, thrArmed.brakes, flare)
    fx += thr.fx; fy += thr.fy; fz += thr.fz
    tx += thr.tx; ty += thr.ty; tz += thr.tz

    // Both controllers pitch the same way. Let only one apply torque, keeping the
    // wheel gyro for builds without thrusters and for an empty tank.
    const thrusterControlled = this.hasThrusters && this.thrusterFuel > 0
    const gyroAirborne = airArmable && !thrusterControlled
    stepAirArming(this.airGyro, gyroAirborne, dt, ARM_IN)
    const armed = armedAirInput(this.airGyro, ARM_IN, ARM_OUT)
    const armedThrottle = armed.throttle !== 0 ? heldThrottle : 0
    const gyroCommand = armed.brakes || Math.abs(armedThrottle) > DEADZONE
    stepAirGyroState(this.airGyro, gyroAirborne, dt, !brakes && armedThrottle !== 0)
    // An armed command acts inside the airtime grace too (#712); the grace still keeps coasting roll quiet.
    if (gyroAirborne && (this.airGyro.airTime > AIR_GYRO_GRACE || gyroCommand)) {
      GYRO_IN.throttle = armedThrottle
      GYRO_IN.brakes = armed.brakes
      GYRO_IN.steerRate = (this.steer[0] - this.lastSteer[0]) / dt
      GYRO_IN.wheelSpin = build.isTracks ? 0 : this.motorSpeed / Math.max(0.25, radius)
      GYRO_IN.airTime = this.airGyro.airTime
      GYRO_IN.armed = gyroCommand
      GYRO_IN.spool = this.airGyro.spool
      GYRO_IN.steer = this.steerInput
      GYRO_IN.rightY = r10
      GYRO_IN.upY = r11
      GYRO_IN.rollRate = avx * r02 + avy * r12 + avz * r22
      GYRO_IN.airRollStrength = cyberAirRoll.value
      if (cyberAirRoll.value > 0) {
        const restH = this.restHeight()
        let clearance = p.y - this.terrain.heightAt(p.x, p.z) - restH
        if (clearance > AIR_ROLL_CLEARANCE_LO) {
          ORIGIN.x = p.x; ORIGIN.y = p.y; ORIGIN.z = p.z
          FWD.x = 0; FWD.y = -1; FWD.z = 0
          const hit = this.rays.cast(this.game.world, ORIGIN, FWD, restH + AIR_ROLL_CLEARANCE_HI, true, RAPIER.QueryFilterFlags.EXCLUDE_SENSORS, BODY_GROUPS, b, CLIMB_SLOT)
          if (hit) clearance = Math.min(clearance, hit.timeOfImpact - restH)
        }
        GYRO_IN.groundClearance = clearance
      } else {
        GYRO_IN.groundClearance = undefined
      }
      const g = airborneGyro(GYRO_IN, AIR_GYRO_STRENGTH, GYRO_OUT, undefined, 4.5)
      this.airGyro.pitch = g.pitch
      if (g.pitch !== 0 || g.yaw !== 0 || g.roll !== 0) {
        const ix = this.inertia.x * g.pitch, iy = this.inertia.y * g.yaw, iz = this.inertia.z * g.roll
        tx += r00 * ix + r01 * iy + r02 * iz
        ty += r10 * ix + r11 * iy + r12 * iz
        tz += r20 * ix + r21 * iy + r22 * iz
      }
    }

    // Hard landing rebound limiter (soaks 100 m drops without pinning the truck into uphill slopes, #2150).
    let atBumpStop = false
    for (let i = 0; i < n; i++) if (this.load[i] > 0 && this.drop[i] <= 0.005) { atBumpStop = true; break }
    let vySlope = 0
    if (grounded > 0) {
      this.terrain.normalAt(p.x, p.z, SLOPE_NORMAL)
      if (SLOPE_NORMAL.y > 0.25) vySlope = Math.max(0, -(SLOPE_NORMAL.x * vx + SLOPE_NORMAL.z * vz) / SLOPE_NORMAL.y)
    }
    fy += this.limitLandingRebound(dt, vy, m, grounded, vySlope, atBumpStop)

    if (fx !== 0 || fy !== 0 || fz !== 0) b.addForce(FORCE.set(fx, fy, fz), true)
    if (tx !== 0 || ty !== 0 || tz !== 0) b.addTorque(TORQUE.set(tx, ty, tz), true)
  }

  private readonly thrusterStepOut = { fx: 0, fy: 0, fz: 0, tx: 0, ty: 0, tz: 0 }

  /**
   * Drive Cyber's cold-gas thrusters through shared `src/vehicles/chassis/ThrusterPack.ts`.
   */
  private stepThrusters(
    dt: number,
    kinematic: boolean,
    r00: number, r10: number, r20: number,
    r01: number, r11: number, r21: number,
    r02: number, r12: number, r22: number,
    avx: number, avy: number, avz: number,
    armedAirY: number,
    armedAirLift: boolean,
    flare: number,
  ): { fx: number; fy: number; fz: number; tx: number; ty: number; tz: number } {
    const out = this.thrusterStepOut
    out.fx = out.fy = out.fz = out.tx = out.ty = out.tz = 0
    if (!this.hasThrusters || this.zorbed) {
      this.setThrust('off', 0)
      return out
    }
    const space = this.input.special
    const near = this.airTime < NEAR_GROUND_S
    const steerX = clamp(this.input.x, -1, 1)
    const steerY = clamp(this.input.y, -1, 1)
    const airY = clamp(armedAirY, -1, 1)
    const yaw = clamp(this.input.w, -1, 1)

    // Sync ThrusterPack tuning live from the Cyber parameter registry.
    const cap = Math.max(0.2, cyberThrusterBurn.value)
    const rechargeTime = Math.max(0.2, cyberThrusterRecharge.value)
    const auth = Math.max(0, cyberThrusterSteer.value)
    const prevCap = this.thrusterTune.capacity
    if (cap !== prevCap && prevCap > 0) {
      this.thrusters.fuel = clamp((this.thrusters.fuel / prevCap) * cap, 0, cap)
    }
    this.thrusterTune.capacity = cap
    this.thrusterTune.recharge = (cap / rechargeTime) * (this.wheelsGrounded > 0 ? 1 : 0.45)
    this.thrusterTune.rechargeDelay = 0.25
    this.thrusterTune.boost = cyberThrusterBoost.value
    this.thrusterTune.pop = cyberThrusterAccel.value
    this.thrusterTune.lift = cyberThrusterAccel.value
    this.thrusterTune.pitch = THRUST_PITCH_ACCEL * auth
    this.thrusterTune.yaw = THRUST_YAW_ACCEL * auth
    this.thrusterTune.roll = THRUST_ROLL_ACCEL * auth
    this.thrusterTune.yawRoll = THRUST_YAW_ROLL
    this.thrusterTune.attitudeCost = THRUST_ATTITUDE_COST

    THRUST_IN.space = space
    // Chords read the held throttle, even before a jump has armed deliberate pitch.
    THRUST_IN.lift = !near && armedAirLift
    THRUST_IN.y = space ? (Math.abs(steerY) > 0.15 ? steerY : 0) : (!near && Math.abs(airY) > 0.1 ? airY : 0)
    THRUST_IN.x = !near && Math.abs(steerX) > 0.1 && auth > 0 ? steerX : 0
    THRUST_IN.w = !near && Math.abs(yaw) > 0.1 && auth > 0 ? yaw : 0
    if (!space && auth === 0) THRUST_IN.y = 0
    THRUST_IN.forwardSpeed = this.forwardSpeed
    THRUST_IN.flare = flare
    const tOut = this.thrusters.step(THRUST_IN, this.wheelsGrounded > 0, dt, this.massUnits, this.inertia, kinematic)
    this.thrusterFuel = this.thrusters.level

    let ltx = tOut.tx, lty = tOut.ty, ltz = tOut.tz
    if (!near && this.thrusterFuel > 0) {
      // Limit rotation rate only on the axes actively driven by the pilot.
      const wx = avx * r00 + avy * r10 + avz * r20
      const wy = avx * r01 + avy * r11 + avz * r21
      const wz = avx * r02 + avy * r12 + avz * r22
      if (tOut.pitch) ltx -= wx * THRUST_RATE_DAMP * this.inertia.x
      if (tOut.yaw) lty -= wy * THRUST_RATE_DAMP * this.inertia.y
      if (tOut.roll) ltz -= wz * THRUST_RATE_DAMP * this.inertia.z
    }
    out.tx = r00 * ltx + r01 * lty + r02 * ltz
    out.ty = r10 * ltx + r11 * lty + r12 * ltz
    out.tz = r20 * ltx + r21 * lty + r22 * ltz

    if (tOut.firing <= 0) {
      this.setThrust('off', 0)
      return out
    }

    // Transform ThrusterPack body-frame linear forces into world space.
    out.fx = r00 * tOut.fx + r01 * tOut.fy + r02 * tOut.fz
    out.fy = r10 * tOut.fx + r11 * tOut.fy + r12 * tOut.fz
    out.fz = r20 * tOut.fx + r21 * tOut.fy + r22 * tOut.fz

    const mode = tOut.boost ? 'boost' : tOut.retro ? 'retro' : tOut.belly ? 'lift' : 'attitude'
    this.setThrust(mode, Math.min(1, tOut.belly + tOut.boost + tOut.retro || 0.45 * tOut.firing))
    return out
  }

  private nearSurface(px: number, py: number, pz: number): boolean {
    const liquid = this.terrain.liquidHeightAt?.(px, pz, py) ?? -Infinity
    const under = Math.max(this.terrain.heightAt(px, pz), Number.isFinite(liquid) ? liquid : -Infinity)
    return py - under < this.restHeight() + 1
  }

  private setThrust(mode: CyberThrusterMode, level: number): void {
    this.thrusterMode = level > 0 ? mode : 'off'
    this.thrusterActive = level
    this.object.userData.thrusterLoad = level
    this.object.userData.thrusterJets = level ? this.thrusters.out : null
  }

  /**
   * Hard landing rebound limiter: caps post-impact upward rebound above the local terrain slope to
   * `cyber.landingRebound` of airborne impact speed so a 100 m drop on Earth or Mars settles
   * smoothly without pogoing, while never arming during grounded downhill driving or pinning the
   * truck into rising uphill slopes (#2150).
   */
  private limitLandingRebound(
    dt: number, vy: number, mass: number, grounded: number, vySlope: number, atBumpStop: boolean,
  ): number {
    if (grounded === 0 && vy < -HARD_LANDING) {
      this.impactSpeed = Math.max(this.impactSpeed, -vy)
      this.sinceImpact = 0
      return 0
    }
    this.sinceImpact += dt
    if (this.sinceImpact > LANDING_WINDOW) { this.impactSpeed = 0; return 0 }
    if (atBumpStop || this.thrusterMode === 'lift' || (this.input.special && this.hasThrusters)) return 0
    const cap = Math.max(MIN_REBOUND, this.impactSpeed * Math.max(0, cyberLandingRebound.value))
    const vyRebound = vy - vySlope
    if (vyRebound > cap && dt > 0) return -mass * (vyRebound - cap) / dt
    return 0
  }

  /** Place each drawn wheel or track pod at its blended suspension pose, optionally seated on drawn ground. */
  private placeWheels(alpha: number, support?: WheelRenderSupport, skin = this.skinReady ? this.skin : null): void {
    const hubX = this.hubX
    const radius = this.wheelRadius
    if (skin) skin.setSuspensionRestY(this.build.restHubY - this.lift)
    for (let i = 0; i < this.wheelCount; i++) {
      const wheel = this.wheels[i]
      const bumpY = this.bumpYFor(i)
      const minY = bumpY - this.travelFor(i) - this.build.droop
      const drop = this.lastDrop[i] + (this.drop[i] - this.lastDrop[i]) * alpha
      const steer = this.lastSteer[i] + (this.steer[i] - this.lastSteer[i]) * alpha
      const rock = this.lastPodRock[i] + (this.podRock[i] - this.lastPodRock[i]) * alpha
      const hub = this.wheelHub.set(wheel.side * hubX, bumpY - drop, this.wheelZ(wheel))
      if (skin) {
        if (this.build.isTracks) skin.setPodRock(i, rock)
        const eff = this.wheelEffects[i]
        if (support) {
          const targetY = support.seatHubY(
            hub, eff.grounded && this.load[i] > 0, eff.point, eff.normal, this.terrain, radius,
            n => skin.treadReach(i, n),
          )
          if (targetY !== null) hub.y = clamp(targetY, minY, bumpY)
        }
        skin.setWheel(i, hub, steer, this.spin)
      } else {
        const g = this.fbWheels[i]
        if (g) {
          g.position.copy(hub)
          g.rotation.y = steer
          const sp = this.fbSpinners[i]
          if (sp) sp.rotation.x = this.spin
        }
      }
    }
  }

  /**
   * True when the mounted CyberSkin reports a valid treadReach for its drawn tyres or track pods (#592, #639).
   */
  override seatsDrawnTyres(): boolean {
    return Boolean(this.skinReady && this.skin?.treadReach && this.skin.treadReach(0, UP_AXIS) !== null)
  }

  /** Seat each grounded or approaching drawn wheel/track pod onto drawn ground before rendering (#592, #639, #2150). */
  prepareWorldDraw(): void {
    if (!this.skinReady || !this.skin?.treadReach || !this.object.visible || this.object.userData.materializing) return
    const anyGrounded = this.load.some(l => l > 0)
    if (!anyGrounded) {
      const p = this.object.position
      if (!this.terrain.renderHeightAt || p.y - this.terrain.heightAt(p.x, p.z) > this.restHeight() + 1.5) return
    }
    this.wheelRenderSupport.setFrame(this.object)
    this.placeWheels(this.wheelAlpha, this.wheelRenderSupport)
  }

  override update(dt: number, alpha: number): void {
    super.update(dt, alpha)
    this.showBody()
    if (!this.object.visible && !this.isLocal) return
    this.wheelAlpha = alpha

    // Advance cumulative wheel/track spin angle (CyberSkin computes trackScroll = -spin * r).
    const r = Math.max(0.2, this.wheelRadius)
    const rawY = Math.abs(this.input.y) > DEADZONE ? this.input.y : 0
    let spinSpeed = this.motorSpeed
    if (rawY > 0) spinSpeed = Math.max(0, spinSpeed)
    else if (rawY < 0) spinSpeed = Math.min(0, spinSpeed)
    this.spin -= (spinSpeed / r) * dt

    this.placeWheels(alpha)

    if (this.zorbed || !this.hasThrusters) this.setThrust('off', 0)
    const skin = this.skin
    if (skin) {
      const brakes = this.launch.lamp(this.input.brakes)
      // Launch mode (#922): the drawn body trembles while the armed motor spins up. The picture only.
      skin.object.position.y += this.launch.trembleStep(this.game.time)
      const headOn = !this.zorbed
      const night = headlightLevel(this.game.scene)
      const drl = headlightDrl.value
      const headLevel = sampleBodyHeadlight(this.object, dt) ?? night
      if (brakes !== this.lastBrakes || headOn !== this.lastHeadOn || headLevel !== this.lastHeadLevel || night !== this.lastNight || drl !== this.lastHeadDrl) {
        this.lastBrakes = brakes; this.lastHeadOn = headOn; this.lastHeadLevel = headLevel; this.lastNight = night; this.lastHeadDrl = drl
        skin.setLights(brakes, headOn, night, headLevel)
      }
      skin.setThrusters(this.thrusterActive ? this.thrusters.out : null, dt, this.terrain)
      const deploy = this.solarDeploy(dt)
      this.solarDeploying = deploy
      skin.setSolar(deploy, dt)
    } else {
      const deploy = this.solarDeploy(dt)
      this.solarDeploying = deploy
    }
  }

  private resetTransientState(): void {
    this.contactNormals.resetAll()
    this.thrusters.refill()
    this.thrusterFuel = 1
    this.handbrake = false
    this.driftTrial.reset()
    this.brakeSpin.reset()
    this.creep = false
    this.launch.reset()
    this.airReach = 0
    this.airTime = 0
    if (this.coasting) this.body.setAngularDamping(GROUND_DAMP)
    this.coasting = false
    this.impactSpeed = 0
    this.sinceImpact = Infinity
    this.inLiquid = false
    this.parkedTime = 0
    this.solarDeploying = false
    this.sideCheckIn = 0
    this.sidesClear = false
    this.lastPos.set(NaN, 0, 0)
    this.motorSpeed = 0
    this.forwardSpeed = 0
    this.steerInput = this.crabInput = this.throttle = 0
    this.omniTireContacts = 0
    this.omniTireDepth = 0
    this.omniContactHold = 0
    this.rollState.charge = 0; this.rollState.t = 0
    this.windS.fill(0); this.windF.fill(0)
    for (let i = 0; i < this.wheelCount; i++) {
      const restDrop = this.travelFor(i) - this.build.travel / 2
      this.drop[i] = restDrop
      this.lastDrop[i] = restDrop
    }
    this.steer.fill(0); this.lastSteer.fill(0)
    this.podRock.fill(0); this.lastPodRock.fill(0)
    this.load.fill(0)
    this.wheelsGrounded = 0
    for (let i = 0; i < this.wheelEffects.length; i++) {
      this.wheelEffects[i].grounded = false
      this.wheelEffects[i].slip = 0
    }
    resetAirGyroState(this.airGyro)
    resetAirGyroState(this.thrusterArming)
    this.setThrust('off', 0)
    this.skin?.setThrusters(null, 0, this.terrain)
  }

  override setParked(parked: boolean): void {
    super.setParked(parked)
    if (parked) this.resetTransientState()
  }

  override resetForWorld(): void {
    super.resetForWorld()
    this.tyre = this.build.tyreMul * cyberTireScale.value
    this.lift = cyberSuspensionLift.value
    this.resetTransientState()
    if (this.skinReady && this.skin) {
      this.skin.setTyreScale(this.tyre, 1 + (this.tyre / this.build.tyreMul - 1) * 0.5)
    }
  }

  override teleport(position: THREE.Vector3, heading = 0): void {
    this.tyre = this.build.tyreMul * cyberTireScale.value
    this.lift = cyberSuspensionLift.value
    const extra = this.wheelRadius - this.build.baseRadius
    // The ground beneath the position asked for: in a cavern its floor, not the hill above (#947).
    const floor = extra === 0 && this.lift === 0 ? -Infinity : this.groundUnder(position.x, position.y, position.z) + this.restHeight()
    super.teleport(new THREE.Vector3(position.x, Math.max(position.y, floor), position.z), heading)
    this.resetTransientState()
    if (this.skinReady && this.skin) {
      this.skin.setTyreScale(this.tyre, 1 + (this.tyre / this.build.tyreMul - 1) * 0.5)
    }
  }

  override dispose(): void {
    this.disposed = true
    this.mounting?.cancel()
    this.rays.dispose()
    this.shapes.dispose()
    this.skin?.dispose()
    this.skin = null
    for (const m of this.fbMaterials) m.dispose()
    this.fallback.traverse(o => { if (o instanceof THREE.Mesh) o.geometry.dispose() })
    super.dispose()
  }

  // ---- Leviathan 3x3 deployable solar tonneau ------------------------------------------

  /** Parked seconds banked before opening. */
  parkedTime = 0
  private solarDeploying = false

  /** Current unfold progress of the Leviathan's 3x3 solar canopy, 0 stowed .. 1 deployed. */
  get solarFold(): number {
    return this.skin?.solarFold ?? (this.solarDeploying ? 1 : 0)
  }

  /** True while this Cyber Leviathan's solar canopy is actively deployed (past lift, wings opening). */
  get solarActive(): boolean {
    return this.build.is6x6 && this.solarDeploying && this.solarFold >= 0.35
  }

  private readonly lastPos = new THREE.Vector3(NaN, 0, 0)

  protected override onShiftBy(dx: number, dz: number): void {
    for (let i = 0; i < this.wheelEffects.length; i++) {
      this.wheelEffects[i].point.x += dx
      this.wheelEffects[i].point.z += dz
    }
    if (Number.isFinite(this.lastPos.x)) {
      this.lastPos.x += dx
      this.lastPos.z += dz
    }
  }

  protected override onTeleportPose(_linvel: THREE.Vector3): void {
    for (let i = 0; i < this.wheelEffects.length; i++) {
      this.wheelEffects[i].grounded = false
      this.wheelEffects[i].slip = 0
    }
    this.lastPos.set(NaN, 0, 0)
  }
  private sideCheckIn = 0
  private sidesClear = false
  private readonly sideRay = new RAPIER.Ray({ x: 0, y: 0, z: 0 }, { x: 1, y: 0, z: 0 })
  private readonly sideTmp = new THREE.Vector3()
  private readonly sideDir = new THREE.Vector3()

  /**
   * Whether the Leviathan's solar array should be out: stood still on its wheels for
   * `cyber.solarDelay` seconds with clear room on both sides and behind the tailgate;
   * brake-held precision creep keeps it open while aligning.
   */
  solarDeploy(dt: number): boolean {
    const on = this.build.is6x6 && cyberSolarArray.value >= 1
    const p = this.object.position
    const moved = Number.isNaN(this.lastPos.x) ? 0 : this.lastPos.distanceTo(p)
    this.lastPos.copy(p)
    const speed = dt > 0 ? moved / dt : Infinity
    const safe = this.wheelsGrounded > 0 && !this.zorbed && !this.inLiquid && this.thrusterActive === 0
    const neutral = Math.abs(this.input.y) < 0.05
    const still = speed < 0.3 && neutral
    const aligning = this.input.brakes && (this.creeping || neutral) &&
      speed <= CYBER_CREEP_SPEED + 1 &&
      this.parkedTime >= cyberSolarDelay.value && this.sidesClear
    if (!on || !safe || (!still && !aligning)) {
      this.parkedTime = 0
      this.sideCheckIn = 0
      this.sidesClear = false
      return false
    }
    if (still) this.parkedTime += dt
    if (this.parkedTime < cyberSolarDelay.value) return false
    this.sideCheckIn -= dt
    if ((aligning && !still) || this.sideCheckIn <= 0) {
      this.sideCheckIn = 0.25
      this.sidesClear = this.checkSides()
    }
    return this.sidesClear
  }

  private checkSides(): boolean {
    const cover = coverFrame(this.build.is6x6)
    const span = solarReach(cover)
    const ground = this.build.is6x6 ? LEVIATHAN_SHAPE.ground : CYBER_SHAPE.ground
    const q = this.object.quaternion
    const clear = (x: number, y: number, z: number, dx: number, dz: number, reach: number): boolean => {
      const o = this.sideTmp.set(x, y, z).applyQuaternion(q).add(this.object.position)
      this.sideRay.origin = { x: o.x, y: o.y, z: o.z }
      const d = this.sideDir.set(dx, 0, dz).applyQuaternion(q)
      this.sideRay.dir = { x: d.x, y: d.y, z: d.z }
      if (this.game.world?.castRay?.(this.sideRay, reach, true, undefined, undefined, undefined, this.body)) return false
      return this.terrain.heightAt(o.x + d.x * reach, o.z + d.z * reach) <= o.y - 0.1
    }
    for (const f of [0.15, 0.5, 0.85]) {
      const z = cover.z0 + (cover.z1 - cover.z0) * f
      const y = cover.y0 + (cover.y1 - cover.y0) * f - ground + 0.05
      const half = cover.half0 + (cover.half1 - cover.half0) * f
      for (const side of [-1, 1]) if (!clear(side * half, y, z, side, 0, span.side + 0.3)) return false
      if (!clear((2 * f - 1) * cover.half1 * 0.8, cover.y1 - ground + 0.05, cover.z1, 0, 1, span.aft + 0.3)) return false
    }
    return true
  }
}

/** The driver's eye over the drawing's ground on the 4x4 (cyber_build.py ANCHOR driver_eye). */
export const CYBER_EYE_Y = 1.40

registerVehicleConfigs('cyber', [
  { id: CYBER_CONFIG.standard, name: 'Standard', about: 'Fastest top speed and sharpest turning: oversized all-terrain tyres, 4WS, and cold-gas thrusters.' },
  { id: CYBER_CONFIG.knobby, name: 'Behemoth', about: 'Deeply-lugged oversized off-road tyres on long-travel suspension: slightly lower top speed, built to climb anything.' },
  { id: CYBER_CONFIG.tracks, name: 'Tracks', labOnly: true, about: 'Articulated industrial rubber-track pods with 4-track steering, Q or E crab walk, and steep wall climbing.' },
  { id: CYBER_CONFIG.leviathan, name: 'Leviathan', about: 'Stretched six-wheel mega-chassis with tandem rear steering, wider turning circle, heavy torque, and deployable solar canopy.' },
])
