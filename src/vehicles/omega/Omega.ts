/**
 * The Omega, driven (issue 451): a heavy four-wheel-drive, four-wheel-steer truck, on the body
 * of omegaBody.ts and the wheels of omegaWheels.ts.
 *
 * It is its own vehicle, not a buggy: no wings, no flight, and it does not float. It shares the
 * buggy's wheel layout (`WheelSpec`, MiraBuggy.ts), so the suspension, tyres, steering, drive
 * and wheel effects below loop over four wheels or six.
 *
 * The physics is the shared chassis (src/vehicles/chassis/), which the Cyber plugs into next:
 *   Wheels    Rays laid under each tyre's circle (WheelSuspension tyreProbe: three, or seven
 *             under the Behemoth's 1.36 m tyres; two under a track pod) carry a spring, a
 *             damper and a hard stop, under a bump stop no higher than the arch over the
 *             wheel allows. The tyre is a brush (BrushDrivetrain): slip winds up a stiff
 *             spring in the ground plane, capped at grip times load, so the truck parks on a
 *             slope and corners without creeping.
 *   Drive     Every wheel is a hub motor. The real figures (omega.power in kilowatts over 3,930 kg)
 *             are scaled to the game's mass units, where the truck weighs MASS. In the air the
 *             spinning wheels pitch and roll the body (#513, omega.airGyro).
 *   Steering  SteeringRig: fronts, rears against them when slow, and crab steer on Q and E,
 *             where every wheel turns the same way. How far the fronts turn at speed is on the
 *             registry (omega.turnShare, omega.steerFloor); in the air every wheel reaches its
 *             full lock (#513, omega.airSteerReach).
 *   Stability ChassisStability: roll relief and the tail fin (omega.finCoeff).
 *   Looks     In the browser the procedural body and wheels follow the authored Omega sculpt,
 *             mounted over the box build when ready. Headless tests keep the box build.
 *             The body takes the player's paint (Neptune Blue until they choose), its lamps
 *             follow the shared headlight level and the brake, and other players see it at
 *             three detail levels. Every build's running gear is kept, hidden, under the
 *             vehicle, so the entry warm-up compiles all of them and a change of build in
 *             play builds nothing in view.
 *   Roof      Space slides the four Sky Panels back under the rear roof and drops the glass
 *             (`roofOpen`, 0 to 1); in or about to go into water or lava it all closes
 *             (omegaSeal.ts, omega.sealLookahead). `wingsOpen` stays false: other systems
 *             read it as flight.
 *   Water     No reserve lift (buoyancy.ts `water.omega.buoyancy`, 0): it sinks to the bed,
 *             keeps its weight on its tyres there and drives out. Lava is the shared crawl
 *             every vehicle without a hull of its own gets (lava.ts).
 *
 * Nothing here moves the truck except forces (AGENTS.md: nothing but physics moves a player).
 */
import * as THREE from 'three/webgpu'
import type { Game } from '../../core/Game'
import { emptyInput } from '../../core/Input'
import { GROUP_ALL, GROUP_TERRAIN, RAPIER, WHEEL_CLIMB_GROUPS, WHEEL_GROUND_GROUPS, groups } from '../../core/physics'
import { RayCaster, ShapeCaster } from '../rayCast'
import { WheelRenderSupport } from '../skins/wheelRenderSupport'
import { reactAt, supportingVehicle, vehicleLoad } from '../chassis/VehicleContact'
import { ContactNormalSmoother, castWheelVolume, createWheelVolumeHit, type WheelVolumeQuery } from '../chassis/WheelContact'
import { OMNI_SUSPENSION_HANDOFF, createOmniTireResult, createOmniTireWheels, omniSuspensionGroundMin, solveOmniTireContacts, type OmniTireContext, type OmniTireWheel } from '../chassis/OmniTireContact'
import type { Terrain } from '../../world/Terrain'
import {
  omegaCrabAngle, omegaCrabFast, omegaCreepSpeed, omegaCreepSteerScale, omegaDriftStability, omegaFrontBrakeBias, omegaGrip, omegaHandbrakeEase, omegaHandbrakeGrip,
  omegaHandbrakeStop, omegaPower, omegaRearSteer, omegaSpeed, omegaSteerAngle, omegaSteerFollow, omegaSuspensionLift,
  omegaTireScale, omegaTurnShare, omegaSteerFloor, omegaRearSteerFade, omegaFinCoeff, omegaAirGyro, omegaAirRoll, omegaAirSteerReach,
  omegaGravityPreload, omegaSealLookahead, omegaRollAssist, omegaRollAssistCharge, omegaPitchAssist, omegaPitchAssistCharge,
} from '../../../shared/omegaParams'
import { DEFAULT_SUSPENSION, droopLoad, springRates, suspensionLoad, tyreProbe, effectiveBumpY, type SpringRates, type TyreSample } from '../chassis/WheelSuspension'
import {
  AIR_GYRO_GRACE, AIR_ROLL_CLEARANCE_HI, AIR_ROLL_CLEARANCE_LO, DEFAULT_BRUSH, DEFAULT_MOTOR, DEFAULT_PITCH_ROCK, DEFAULT_ROLL_ASSIST,
  airborneGyro, brushForce, createAirGyroState, frictionCircle, lateralPriorityBrake, motorForce, pitchRockAssist, resetAirGyroState, rollAssist,
  stepAirGyroState, armedAirInput, stepAirArming, type AirArmInput, type AirGyroState, type AirGyroInput, type AirGyroOut, type BrakeSteerOut, type PitchRockInput, type PitchRockTune,
  type RollAssistInput, type RollAssistState, type RollAssistTune,
} from '../chassis/BrushDrivetrain'
import { smoothWheelSteer, steerRig, wheelYaw, type SteerLimits, type SteerOut } from '../chassis/SteeringRig'
import { finStability, reliefArm, type FinOut, type FinState, type FinTune } from '../chassis/ChassisStability'
import { secondsToSubmerge, shouldSealAhead, type SealPath } from './omegaSeal'
import type { CockpitVolume } from '../../world/water/vehicleCutout'
import { gripAt } from '../surfaceGrip'
import { BrakeSpinState, type SpinTyreOut } from '../chassis/BrakeSpin'
import { DriftTrialState, driftBuildOf, driftForceProbe } from '../chassis/DriftTrial'
import { LAUNCH_UPRIGHT, LaunchState, launchSpringOffset, stepLaunch, type LaunchInput } from '../chassis/LaunchControl'
import { Vehicle, type WaterWheel, type WheelEffect, createWaterWheels, createWheelEffects } from '../Vehicle'
import type { WheelSpec } from '../MiraBuggy'
// The merged bodies' shared palette shader (sharedPlain.ts), as the jet's and the hover's.
import { applySharedPlainShowroom } from '../skins/sharedPlain'
import { setTyreBumpScale } from '../skins/showroom'
import { detailLevel, registerVehicleDetail } from '../skins/mergeStatic'
import { headlightDrl, sampleBodyHeadlight } from '../effects/headlights'
import { rideAuthoredMaterials } from '../effects/arrivalLook'
import { headlightLevel } from '../../world/headlightDaylight'
import { OMEGA, OMEGA_COLOURS, OMEGA_EYE, OmegaBody } from './omegaBody'
import { LEGACY_REAR_FADE, OMEGA_BUILDS, OMEGA_HUB_Z, OMEGA_KIND, omegaBuild, omegaContactHull, omegaMainCollider, omegaSkidWedges, omegaSpareCollider, wheelZ, type OmegaBuild } from './omegaChassis'
import { OmegaWheels, POD_RADIUS } from './omegaWheels'
import { OmegaLinkage, type LinkWheel } from './omegaLinkage'
import { downloadOmegaShape, generatedOmegaShape, loadOmegaShape } from './stockBase'
import { stockTrackPod } from '../tracks/stockTrackPod'
import { loadOmegaGlb, omegaGlbNodes } from './omegaGlb'
import { delivered, trackUnseenBody } from '../unseenBody'
import { beginVehicleShell, shellRetryDelayMs, ShellRetryTimer, type VehicleShellHandle } from '../../core/vehicleShellStatus'
import { TRACK_POD_TARGET_LENGTH } from '../trackPod'

/** Ride and arrival own their silhouettes. Keep them out of both disposal and the
 * next showroom, which otherwise adopts the hidden Ride warm copies as paint. */
function detachOverlays(root: THREE.Object3D): () => void {
  const overlays: [THREE.Mesh, THREE.Mesh, THREE.Mesh['material'] | undefined][] = []
  root.traverse(child => {
    if (!child.userData.arrivalGhost || !(child instanceof THREE.Mesh) || !(child.parent instanceof THREE.Mesh)) return
    const source = child.parent
    // The warm copy wears the exact borrowed fade. A tier change may already
    // have replaced it on the source, in which case the new tier must stay.
    const original = source.material === child.material ? rideAuthoredMaterials.get(source) : undefined
    if (original) source.material = original
    overlays.push([source, child, original])
  })
  for (const [source, child] of overlays) {
    rideAuthoredMaterials.delete(source)
    child.removeFromParent()
  }
  return () => {
    for (const [source, child, original] of overlays) {
      let parent = source.parent
      while (parent && parent !== root) parent = parent.parent
      if (!parent) continue
      source.add(child)
      // Keep the fade on a surviving part. Ride refreshes any changed parts.
      if (original && source.material === original) {
        source.material = child.material
        rideAuthoredMaterials.set(source, original)
      }
    }
  }
}

/** The standard build's weight in the game's mass units (the buggy is 30, the tank 241), and in kilograms. */
export const OMEGA_MASS = 118
const REAL_KG = 3930
/** Hub height in the body's frame at rest on standard tyres: the body's ground line plus a wheel radius. */
const HUB_Y = OMEGA.groundY + OMEGA.wheelRadius
/** The spring is rated for standard gravity (and omega.gravityPreload blends it toward the world's). */
const G0 = 9.81
/** The suspension, the brush and the hub motors: the shared chassis's (src/vehicles/chassis/), as the first truck had them. */
const SUSPENSION = DEFAULT_SUSPENSION
/** Start damping above the normal wheel load, reaching full strength at the spring limit. */
const LANDING_LOAD = 1.5
/** At full compression dissipate about half the pitch rate per physics step. */
const LANDING_DAMPING = 26
/** Static bumper grip for rocking off a prop. The front skid slides at driving speed. */
const SKID_GRIP = 0.35
const PROP_SPEED = 3
const BRUSH = DEFAULT_BRUSH
const MOTOR = DEFAULT_MOTOR
/** A ray that hits something steeper than this (the up axis's share of the normal) has found a wall, not ground. */
const GROUND_MIN = 0.2
/** Below this speed (m/s) with no throttle, the tyres hold the truck where it is. */
const HOLD_SPEED = 1.5
const DEADZONE = 0.05
/** Maximum per-axle steering angle (rad) during precision creep (48 deg). */
const CREEP_MAX_STEER = 48 * Math.PI / 180
/** Speed band (m/s) over which counter-steer and drift stability assists ramp in. */
const ASSIST_SPEED_MIN = 6, ASSIST_SPEED_FULL = 14
/** Slip-angle deadband, max front counter-steer assist (rad), and filter time constant (s). */
const FOLLOW_DEAD = 4 * Math.PI / 180, FOLLOW_MAX = 36 * Math.PI / 180, FOLLOW_TAU = 0.06
/** Slip angle (rad) over which handbrake rear tyres recover full lateral grip and roll free. */
const HANDBRAKE_RECOVERY_ANGLE = 35 * Math.PI / 180
/** Tail-fin and yaw damper (chassis finStability); the fin's coefficient is live (omega.finCoeff, 0.04 the first truck's). */
const FIN_TUNE: FinTune = { finCoeff: 0.04, yawStability: 3.0, aeroMax: 50, assistFrom: ASSIST_SPEED_MIN, assistTo: ASSIST_SPEED_FULL }
const FIN_STATE: FinState = { sideSpeed: 0, yawRate: 0, speed: 0, finZ: 0, steer: 0, strength: 0, mass: 0, yawInertia: 0 }
const FIN_OUT: FinOut = { side: 0, yawTorque: 0 }
/** How fast (per second) the wheels reach for their airborne lock once off the ground (#513). */
const AIR_REACH_RATE = 3
/** The cabin's sill under the origin: a liquid above it is in the cabin (the auto-seal's line, #451). */
const SEAL_SILL = OMEGA.groundY + 0.35
/** Closed-cabin water/lava cutout volumes (issue 424 / 451 / 477), synced to omega-*.glb v4 cabin-box. */
export const OMEGA_COCKPIT_4X4: CockpitVolume = { centre: [0, 0.22, 0.64], half: [0.78, 0.66, 1.56], radius: 0.24 }
export const OMEGA_COCKPIT_6X6: CockpitVolume = { centre: [0, 0.22, 1.28], half: [0.78, 0.66, 2.18], radius: 0.24 }
/** Tyre forces act this share of the way up from the contact to the centre of mass: a tall truck leans, not rolls. */
const ROLL_RELIEF = 0.78
/** How fast input eases (1/s), and how fast the tyre size and lift settings take effect (per second). */
const INPUT_SMOOTHING = 8
const STANCE_RATE = 0.6
/** The shoulder catch / omni-tire side-bite telemetry gates: heavily tilted on dry ground with steering and throttle held. */
const SHOULDER_TILT = 0.45, SHOULDER_STEER = 0.2
/** A wheel's last droop past its travel, as a share of the travel, on a light spring (chassis droopLoad). */
const DROOP_EXTRA = 0.5
/** Clearance kept between a tyre's top and the arch over it, metres (the audit's figures are already to contact). */
const ARCH_MARGIN = 0.002
/** Seconds the roof takes to come off or go back. */
const ROOF_TIME = 1.4
const RAY_GROUPS = WHEEL_GROUND_GROUPS
const CLIMB_GROUPS = WHEEL_CLIMB_GROUPS
/** What the body itself rests on or clears, roof down or in the air: timber counts (issue 1011). */
const BODY_GROUPS = groups(GROUP_ALL, GROUP_TERRAIN)
/** A pod's two rays stand this far either side of its hub, at size 1 (matched to 1.65 m chamfer-a pods). */
const POD_REACH = 0.52
/** Forward reach (m) of the protruding front track pods when climbing vertical walls or vehicles. */
const CLIMB_REACH = 1.15

const moveToward = (v: number, target: number, step: number): number => v > target ? Math.max(target, v - step) : Math.min(target, v + step)
const clamp = (v: number, lo: number, hi: number): number => v < lo ? lo : v > hi ? hi : v

const CLIMB_SLOT = 7
const ORIGIN = new THREE.Vector3(), DOWN = new THREE.Vector3(), POINT = new THREE.Vector3(), NORMAL = new THREE.Vector3()
const OMEGA_VOL_HIT = createWheelVolumeHit()
const OMEGA_VOL_Q = {} as WheelVolumeQuery
const FWD = new THREE.Vector3(), SIDE = new THREE.Vector3(), FORCE = new THREE.Vector3(), TORQUE = new THREE.Vector3()
const STEER: SteerOut = { front: 0, rear: 0, same: 0 }
const AIR_STEER: SteerOut = { front: 0, rear: 0, same: 0 }
const LIMITS: SteerLimits = { steerAngle: 0, rearSteer: 0, crabAngle: 0, grip: 0, turnShare: 1.15, floorDeg: 0, rearFadeFrom: 14, rearFadeTo: 30, airReach: 0 }
const RATES: SpringRates = { spring: 0, damper: 0 }
const ARM = { x: 0, y: 0, z: 0 }
const BRAKE_OUT: BrakeSteerOut = { side: 0, along: 0, sideKeep: 1, alongKeep: 1 }
const SPIN_OUT: SpinTyreOut = { side: 0, along: 0, drive: 0 }
const GYRO_IN: AirGyroInput = { throttle: 0, brakes: false, steerRate: 0, wheelSpin: 0 }
const GYRO_OUT: AirGyroOut = { pitch: 0, yaw: 0, roll: 0 }
const ARM_IN: AirArmInput = { throttle: 0, brakes: false }
const LAUNCH_IN: LaunchInput = { brakes: false, throttle: 0, human: false, ready: false, wet: false, speed: 0 }
const ARM_OUT: AirArmInput = { throttle: 0, brakes: false }
const ROLL_IN: RollAssistInput = { biting: false, engaged: false, into: 0, throttle: 0, upY: 1, rate: 0 }
const ROLL_TUNE: RollAssistTune = { ...DEFAULT_ROLL_ASSIST }
const PITCH_IN: PitchRockInput = { engaged: false, throttle: 0, pitchSin: 0, rate: 0 }
const PITCH_TUNE: PitchRockTune = { ...DEFAULT_PITCH_ROCK }
/** On a side, not its roof: the body's right axis this far from level. */
const ROLL_SIDE = 0.3
const OMEGA_OMNI_CTX = {} as OmniTireContext
const OMEGA_OMNI_OUT = createOmniTireResult()
const LINK: LinkWheel = { x: 0, y: 0, z: 0, restY: 0, steer: 0, knuckleIn: 0.13, hubInset: 0.04 }
const SEAL: SealPath = { x: 0, y: 0, z: 0, vx: 0, vy: 0, vz: 0, grounded: true, gravity: 9.81, restHeight: 0, sillY: 0 }

/** True on a Solar Laboratory visit (`?forge=`), where the lab-only builds are offered. */
function solarLaboratoryVisit(): boolean {
  try { return typeof location !== 'undefined' && new URLSearchParams(location.search).has('forge') } catch { return false }
}

/** Sculpted shapes already loaded, by build id. They are shared sources: a mount copies from them. */
const loadedShapes = new Map<number, readonly [THREE.Object3D, THREE.Object3D | null]>()

export class Omega extends Vehicle {
  readonly kind = OMEGA_KIND
  readonly subLavaCamera = true
  readonly build: OmegaBuild
  readonly wheels: readonly WheelSpec[]
  readonly wheelCount: number
  override readonly ridePosition = new THREE.Object3D()
  /** The body and its driver, and the wheels. */
  readonly craft: OmegaBody
  readonly gear: OmegaWheels
  /** Control arms, drop-subframe cradle, coilovers, knuckles, tie-rods and half-shafts (omegaLinkage.ts), mounted on every build including Tracks (#1269). */
  readonly linkage: OmegaLinkage | null
  /** 0 the roof on, 1 all four panels off and stowed. Eased; Space sets where it is going (auto-seals underwater, #451). */
  roofOpen = 0
  /** True while Omega is in water or lava and automatically rolling up its windows and sealing the roof (#451, #477). */
  underwaterSeal = false
  /** Smoothed crab-steer command (-1..1), exposed for HUD and OmegaVoice audio. */
  get crabLevel(): number { return this.crabInput }
  /** Q and E belong exclusively to crab steer on the Omega; ThrottleLatch uses R/F. */
  protected override get ownsQE(): boolean { return true }
  protected override get wheelPlanKey(): number { return this.tyre }

  // Per wheel, in layout order.
  /** Steering angle, radians about +Y. */
  readonly steer: number[]
  /** How far the hub hangs below its bump stop, metres: 0 fully compressed, `travel` at full droop. */
  readonly drop: number[]
  /** How far the wheel has turned about its axle, radians; for a pod, how far it rocks. */
  readonly spin: number[]
  /** The load on each tyre this step, in force units. */
  readonly load: number[]
  private readonly lastDrop: number[]
  private readonly lastSteer: number[]
  private readonly lastSpin: number[]
  /** How far each track pod has run over the ground, metres: its belt's place. Doubles: it only grows. */
  readonly run: Float64Array
  private readonly lastRun: Float64Array
  private readonly windS: number[]
  private readonly windF: number[]
  private readonly wheelEffects: readonly WheelEffect[]
  getWheelEffects(): readonly WheelEffect[] { return this.wheelEffects }
  /** Each wheel's (or pod's belt's) rim speed from the last step, m/s, forward positive: for the liquid effects. */
  private readonly rimSpeed: number[]
  private readonly waterWheels: WaterWheel[]
  /** Vehicle.getWaterWheels: every wheel or track pod of this build (four or six), updated in place (issue 498). */
  override getWaterWheels(): readonly WaterWheel[] {
    const radius = this.wheelRadius, width = OMEGA.wheelWidth * this.build.width, hubX = this.hubX
    // A pod's belt on the ground, scaled with the pod as its rays are (issue 708).
    const length = this.build.gear === 'tracks' ? TRACK_POD_TARGET_LENGTH * this.tyre : undefined
    for (let i = 0; i < this.wheels.length; i++) {
      const wheel = this.wheels[i], w = this.waterWheels[i]
      w.x = wheel.side * hubX; w.z = wheelZ(wheel); w.y = this.bumpYFor(wheel) - this.drop[i]
      w.radius = radius; w.width = width; w.length = length; w.rimSpeed = this.rimSpeed[i]
    }
    return this.waterWheels
  }

  /** Tyre size and lift in effect, eased toward the build's and the live settings. */
  tyre: number
  lift: number
  private readonly chassis: RAPIER.Collider
  private readonly spare: RAPIER.Collider
  private readonly frontSkid: RAPIER.Collider
  private skidGrip = SKID_GRIP
  private readonly massUnits: number
  private readonly comLocal: { x: number; y: number; z: number }
  /** Wheel and climb rays: a tyre's samples (or a pod's fore and aft) in slots 0 to 6, the climb probe in CLIMB_SLOT. */
  private readonly rays = new RayCaster(CLIMB_SLOT + 1)
  /** Zero-garbage swept RoundCylinder wheel contact caster (#691). */
  private readonly shapes = new ShapeCaster()
  /** Per-wheel contact normal smoother to suppress heightfield/mushroom-wedge seam spikes (#691). */
  private readonly contactNormals = new ContactNormalSmoother(8)
  /** The rays under each tyre, at radius 1 (chassis tyreProbe): scaled by the tyre's radius at use. */
  private readonly probe: readonly TyreSample[]
  private readonly botProbe: readonly TyreSample[]
  /** Moments of inertia about the body's X, Y and Z, mass units times m^2: for the airborne gyro and the yaw damper. */
  private readonly inertia: { x: number; y: number; z: number }
  private get yawInertia(): number { return this.inertia.y }
  /** 0 on the ground, rising to omega.airSteerReach in the air: how far the wheels reach for full lock (#513). */
  airReach = 0
  /** Shared ECU contact grace and drivetrain spin-up envelope for airborne gyro (#570). */
  private readonly airGyro = createAirGyroState()
  override get airAttitude(): AirGyroState { return this.airGyro }
  /** Current unloaded drivetrain spin-up charge (0..1) while airborne (#570, #555). */
  get airSpool(): number { return this.airGyro.spool }
  /** Peak unloaded wheel rim speed (m/s) across hanging wheels while airborne, 0 when grounded (#555). */
  override get unloadedWheelSpeed(): number {
    if (this.wheelsGrounded > 0) return 0
    let peak = 0
    for (let i = 0; i < this.wheelCount; i++) {
      const s = Math.abs(this.rimSpeed[i])
      if (s > peak) peak = s
    }
    return peak
  }
  /** The shoulders' drive this step, force units: how hard the tyres bite while the truck is on its side. */
  shoulderBite = 0
  /** Active omni-angle tire contacts and max penetration depth from the last fixed step (#1270). */
  omniTireContacts = 0
  omniTireDepth = 0
  private omniContactHold = 0
  private readonly omniWheels: OmniTireWheel[]
  /** The roll assist's charge, 0 to 1 (chassis rollAssist), for the engine note and tests. */
  rollCharge = 0
  private readonly rollState: RollAssistState = { charge: 0, t: 0 }
  /** The pitch rock-back assist's charge, 0 to 1 (chassis pitchRockAssist, #642). */
  pitchCharge = 0
  private readonly pitchState: RollAssistState = { charge: 0, t: 0 }
  /** True while the truck is about to go under and is closing up ahead of it (omega.sealLookahead). */
  sealAhead = false
  private steerInput = 0
  private crabInput = 0
  private throttle = 0
  private followPast = 0
  /** High-speed Shift + throttle rear handbrake drift (issue 463). */
  handbrake = false
  get handbraking(): boolean { return this.handbrake || this.brakeSpin.active }
  /** Brake and steer spins on ice and snow (#2059). */
  private readonly brakeSpin = new BrakeSpinState()
  /** The powered drift trial's per-pull state (#550; stock unless vehicle.ebrakeDriftTrial is on). */
  private readonly driftTrial = new DriftTrialState()
  /** Launch mode (#922): the squat and the surge of a standing start. */
  readonly launch = new LaunchState()
  /** Slow-speed / stopped Shift + throttle precision creep (issue 463). */
  creep = false
  get creeping(): boolean { return this.creep }
  /** Forward speed, m/s, and how hard the body is being pushed along itself, for the driver's sway. */
  private forwardSpeed = 0
  private accel = 0
  /** Applied wheel propulsion as a share of the drivetrain's nominal launch force. */
  private instrumentDrive = 0
  /** Read-only live traction share (0 to 1) mirroring the in-cabin DRIVE bar (#788). */
  get driveReadout(): number { return this.instrumentDrive }
  private bump = 0
  private sentRoof = NaN
  private detachShowroom: ((reason?: 'remount') => void) | undefined
  private detachDetail: () => void = () => {}
  /** The other builds' running gear: never shown in play, there so every look is compiled before it can be needed. */
  private readonly spares: OmegaWheels[] = []
  private level: 0 | 1 | 2 = 0
  private lastBrakes: boolean | null = null
  private lastHeadOn: boolean | null = null
  private lastHeadLevel = NaN
  private lastNight = NaN
  private lastHeadDrl = NaN
  /** The body and running gear are one reveal. The optional sculpt may miss that deadline. */
  private readonly sculpting: Promise<boolean>
  private finishSculpting?: (ok: boolean) => void
  private readonly retryTimer = new ShellRetryTimer()
  private readonly shellStatus?: VehicleShellHandle
  private retryFailures = 0
  private retryingBody = false
  private gone = false

  constructor(game: Game, terrain: Terrain, position: THREE.Vector3, heading = 0, config = 0) {
    super(game, terrain, position, heading)
    const build = this.build = omegaBuild(config)
    this.config = build.id
    this.wheels = build.wheels
    const n = this.wheelCount = build.wheels.length
    const zeros = () => build.wheels.map(() => 0)
    this.steer = zeros(); this.spin = zeros(); this.load = zeros(); this.windS = zeros(); this.windF = zeros()
    this.lastSteer = zeros(); this.lastSpin = zeros()
    this.run = new Float64Array(n); this.lastRun = new Float64Array(n)
    this.drop = build.wheels.map(() => build.travel / 2); this.lastDrop = [...this.drop]
    this.wheelEffects = createWheelEffects(n)
    this.rimSpeed = zeros()
    this.waterWheels = createWaterWheels(n)
    this.omniWheels = createOmniTireWheels(n)
    this.tyre = build.tyre * omegaTireScale.value
    this.lift = build.lift + omegaSuspensionLift.value

    // Shaped main hull (issues 578, 656: +1.025 m cab roof, continuous flat sides from -0.42 m sill
    // to +0.91 m rail), bevelled front/rear bumper-skid wedges (-0.56 / -0.52 m), and tailgate
    // spare-tyre carrier. Every collider has density 0; mass/CoM/inertia come solely from
    // setAdditionalMassProperties below. Min friction combine lets dry rock grip while ice keeps 0.06.
    const extra = build.is6x6 ? OMEGA.stretch : 0
    const mainSpec = omegaMainCollider(extra)
    this.chassis = game.world.createCollider(
      (RAPIER.ColliderDesc.convexHull(omegaContactHull(extra)) ??
        RAPIER.ColliderDesc.cuboid(mainSpec.half[0], mainSpec.half[1], mainSpec.half[2])
          .setTranslation(mainSpec.center[0], mainSpec.center[1], mainSpec.center[2]))
        .setDensity(0)
        .setFriction(1)
        .setFrictionCombineRule(RAPIER.CoefficientCombineRule.Min)
        .setRestitution(0.15)
        .setCollisionGroups(Vehicle.chassisGroups()),
      this.body,
    )
    const [front, rear] = omegaSkidWedges(extra)
    const addSkid = (wedge: Float32Array, bounce: number) => game.world.createCollider(
      RAPIER.ColliderDesc.convexHull(wedge)!
        .setDensity(0)
        .setFriction(SKID_GRIP)
        .setFrictionCombineRule(RAPIER.CoefficientCombineRule.Min)
        .setRestitution(bounce)
        .setCollisionGroups(Vehicle.chassisGroups()),
      this.body,
    )
    this.frontSkid = addSkid(front, 0)
    addSkid(rear, 0.15)
    const spareSpec = omegaSpareCollider(extra)
    this.spare = game.world.createCollider(
      RAPIER.ColliderDesc.cuboid(spareSpec.half[0], spareSpec.half[1], spareSpec.half[2])
        .setTranslation(spareSpec.center[0], spareSpec.center[1], spareSpec.center[2])
        .setDensity(0)
        .setFriction(1)
        .setFrictionCombineRule(RAPIER.CoefficientCombineRule.Min)
        .setRestitution(0.15)
        .setCollisionGroups(Vehicle.chassisGroups()),
      this.body,
    )
    // The weight sits low, between the axles (batteries in the floor), over the middle of the wheels.
    let centre = 0
    for (const wheel of build.wheels) centre += wheelZ(wheel) / n
    const m = this.massUnits = OMEGA_MASS * build.weight
    const long = OMEGA.length + extra
    this.comLocal = { x: 0, y: -0.28, z: centre }
    this.inertia = {
      x: m / 12 * (1.6 * 1.6 + long * long), y: m / 12 * (OMEGA.width * OMEGA.width + long * long), z: m / 12 * (OMEGA.width * OMEGA.width + 1.6 * 1.6) * 1.5,
    }
    this.body.setAdditionalMassProperties(m, this.comLocal, this.inertia, { x: 0, y: 0, z: 0, w: 1 }, true)
    this.probe = tyreProbe(1, OMEGA.wheelWidth, build.contactRays)
    this.botProbe = this.probe.slice(0, Math.min(3, this.probe.length))
    this.body.setLinearDamping(0.02)
    this.body.setAngularDamping(0.6)

    this.craft = new OmegaBody({
      is6x6: build.is6x6,
      wheels: { radius: this.wheelRadius, width: OMEGA.wheelWidth * build.width, hubX: this.hubX, hubY: HUB_Y - this.lift, pods: build.gear === 'tracks' },
    })
    this.object.add(this.craft.object)
    this.gear = new OmegaWheels(build.gear, n)
    this.object.add(this.gear.object)
    this.linkage = new OmegaLinkage(n)
    this.object.add(this.linkage.object)
    // A spare of each other running gear, hidden, for the covered warm-up (drawCoveredRunningGear): after
    // it, changing build compiles nothing. Not for a gear only lab builds use (Tracks, #482) outside
    // the Solar Laboratory: no one can drive it there, and its 70 KB track shader was compiled on
    // every cold entry for nothing.
    const lab = build.labOnly === true || solarLaboratoryVisit()
    for (const other of OMEGA_BUILDS) {
      if (other.gear === build.gear || this.spares.some(spare => spare.gear === other.gear)) continue
      if (!lab && !OMEGA_BUILDS.some(b => b.gear === other.gear && !b.labOnly)) continue
      const spare = new OmegaWheels(other.gear, 1)
      spare.object.visible = false
      this.spares.push(spare)
      this.object.add(spare.object)
    }
    this.ridePosition.position.set(...OMEGA_EYE)
    this.object.add(this.ridePosition)
    // A cabin modelled to be sat in: from the seat the ride camera keeps the bonnet, the dashboard, the wheel
    // and the roof, and hides only the driver, whose head the eye would otherwise sit inside (ChaseCamera
    // hideInRide). So the vehicle is not flagged `cockpit`, which would keep the driver too. Everyone else,
    // and the chase view, still see the gecko. The lamps are faces of the body.
    this.craft.driver.object.userData.hideInRide = true
    this.object.userData.ownLamps = true
    // Neptune Blue until whoever spawns it gives it its player's paint.
    this.setColors(OMEGA_COLOURS.paint, this.colors.accent)
    if (typeof window !== 'undefined') this.detachShowroom = this.attachFallbackShowroom()
    // Other players' trucks step down with distance; a player's own is always the close build.
    this.detachDetail = registerVehicleDetail(this.craft.object, (distance, remote) => {
      const next = detailLevel(distance, remote, this.level)
      if (next === this.level) return
      this.level = next
      this.craft.setLevel(next)
      this.gear.object.visible = next === 0
      if (this.linkage) this.linkage.object.visible = next === 0
    })
    this.placeWheels(1)
    if (typeof window === 'undefined') {
      this.sculpting = Promise.resolve(false)
    } else {
      this.shellStatus = beginVehicleShell('omega')
      let settled = false
      let resolveSculpting!: (ok: boolean) => void
      this.sculpting = new Promise<boolean>(resolve => { resolveSculpting = resolve })
      this.finishSculpting = (ok: boolean) => {
        if (settled) return
        settled = true
        resolveSculpting(ok)
      }
      void this.prepareBody().catch(error => {
        console.error('Omega generated body could not be mounted', error)
        this.scheduleBodyRetry(error)
      })
      trackUnseenBody(this.sculpting)
    }
  }

  private scheduleBodyRetry(error: unknown): void {
    if (this.gone || this.bodyReady) return
    this.retryingBody = true
    this.retryFailures++
    console.warn(`Omega shell failed to load (attempt ${this.retryFailures}); retrying`, error)
    this.shellStatus?.markRetrying(error)
    // Settle the initial covered-body wait so callers without a timeout never hang during an outage;
    // capped-backoff retries continue in the background until mounted or disposed (#2085).
    this.finishSculpting?.(false)
    this.retryTimer.schedule(shellRetryDelayMs(this.retryFailures), () => {
      if (!this.gone && !this.bodyReady) void this.retryBody()
    })
  }

  private async retryBody(): Promise<void> {
    if (this.gone || this.bodyReady) return
    const id = this.build.id
    try {
      let shape = loadedShapes.get(id)
      if (!shape) {
        await downloadOmegaShape(id)
        if (this.gone || this.bodyReady) return
        const loaded = await loadOmegaShape(id)
        if (this.gone || this.bodyReady) return
        if (loaded[0].name === 'omega-hybrid-source') loadedShapes.set(id, loaded)
        shape = loaded
      }
      if (this.gone || this.bodyReady) return
      const target = shape
      const ran = await this.whenUnseen(() => {
        if (!this.gone && !this.bodyReady) this.mountSculpted(target[0], undefined, target[1])
      })
      if (this.gone) return
      if (!ran && !this.bodyReady) {
        this.scheduleBodyRetry(new Error('Held Omega shell mount failed'))
      }
    } catch (error) {
      loadedShapes.delete(id)
      this.scheduleBodyRetry(error)
    }
  }

  private async prepareBody(): Promise<void> {
    const id = this.build.id
    const cached = loadedShapes.get(id)
    let hadError = false
    let loadError: unknown
    if (cached) {
      // Yield one turn so callers (e.g. BotManager setting botDriven/unmounted) finish configuring visibility first.
      await Promise.resolve()
    } else {
      let here = false
      const download = downloadOmegaShape(id).then(() => { here = true }, error => {
        hadError = true
        loadError = error
      })
      const work = loadOmegaShape(id).then(shape => {
        if (shape[0].name === 'omega-hybrid-source') loadedShapes.set(id, shape)
      }, error => {
        hadError = true
        loadError ??= error
      })
      // Bound the wait for the optional sculpt's files, including its decoder and URL chunks. A late
      // result can supply another truck but must never replace a truck already on screen.
      await delivered(Promise.race([work, download]))
      // With the files here only our own building is left, which gives way to the page and always ends.
      // It has no limit: a busy page must not cost a player the sculpted body (#866).
      if (here) await work
    }
    if (this.gone) {
      this.finishSculpting?.(false)
      return
    }
    const shape = loadedShapes.get(id)
    if (hadError && !shape) {
      this.scheduleBodyRetry(loadError)
      return
    }
    if (!this.bodyReady && shape && !this.seen) {
      try {
        this.mountSculpted(shape[0], undefined, shape[1])
      } catch (error) {
        loadedShapes.delete(id)
        this.scheduleBodyRetry(error)
        return
      }
    }
    if (!this.bodyReady) {
      try {
        this.ensureBody()
      } catch (error) {
        this.scheduleBodyRetry(error)
        return
      }
    }
    if (this.bodyReady) this.finishSculpting?.(true)
  }

  /** Also called before the first visible update if a cover ends early or a direct swap skips preparation. */
  private ensureBody(): void {
    if (this.gone || this.bodyReady) return
    const [base, delta] = generatedOmegaShape(this.build.id)
    this.mountSculpted(base, undefined, delta)
  }

  /** The sculpted body arrives after the truck is built, and never replaces the box build in view (#1025). */
  override get mountsUnseen(): boolean { return typeof window !== 'undefined' }

  /**
   * Mount the sculpted body while the truck cannot be seen: at once when it is parked, covered or
   * culled, otherwise the first moment it is. True once mounted; false if the truck went first.
   * The bug this prevents: a hitch and a pop when a Behemoth first appears in play.
   */
  mountSculptedUnseen(baseScene: THREE.Object3D, trackPodScene?: THREE.Object3D, deltaScene?: THREE.Object3D | null): Promise<boolean> {
    if (this.gone) return Promise.resolve(false)
    // The mount validates required nodes before replacing the fallback.
    return this.whenUnseen(() => { if (!this.gone) this.mountSculpted(baseScene, trackPodScene, deltaScene) })
      .then(ran => ran && !this.gone)
  }

  private attachFallbackShowroom(): (reason?: 'remount') => void {
    // The spare wheels and linkage survive the body mount. Remember their stock
    // sources before a plain draw can give them a generated emission node.
    const stock = new Map<THREE.Mesh, THREE.MeshStandardMaterial>()
    const nonEmissive = (m: THREE.MeshStandardMaterial) =>
      !Reflect.has(m, 'emissiveNode') && !m.emissiveMap && m.emissive.r === 0 && m.emissive.g === 0 && m.emissive.b === 0
    if (this.linkage) {
      const parts: THREE.Mesh[] = []
      for (const spare of this.spares) if (spare.gear !== 'tracks') parts.push(...spare.meshes)
      for (const mesh of parts) {
        const source = mesh.material
        if (source instanceof THREE.MeshStandardMaterial && source.userData.noScales
          && !source.userData.sharedShowroom && !source.userData.lavaGlow && nonEmissive(source)) stock.set(mesh, source)
      }
    }
    const detach = applySharedPlainShowroom(this.object, { metallicPaint: true })
    if (!stock.size) return detach
    return reason => {
      // Plain conversion shares userData with its source. Restore before detach counts
      // live materials so the next showroom won't mistake generated glow for authored
      // lighting. Leave any live emission (including night fill) alone.
      if (reason === 'remount') for (const [mesh, source] of stock) {
        if (!source.userData.lavaGlow || !nonEmissive(source)) continue
        if (!Array.isArray(mesh.material) && mesh.material.userData.sharedShowroom) mesh.material = source
      }
      stock.clear()
      detach()
    }
  }

  private replaceModel(change: () => void, reason?: 'remount'): void {
    const restoreOverlays = detachOverlays(this.object)
    try {
      this.detachShowroom?.(reason)
      this.detachShowroom = undefined
      try { change() } finally {
        if (typeof window !== 'undefined') this.detachShowroom = applySharedPlainShowroom(this.object, { metallicPaint: true })
        this.applyColors()
        if (reason === 'remount') {
          this.craft.setLevel(this.level)
          this.gear.object.visible = this.level === 0
          if (this.linkage) this.linkage.object.visible = this.level === 0
        }
        this.placeWheels(1)
        this.object.userData.ridePartsVersion = ((this.object.userData.ridePartsVersion as number) || 0) + 1
      }
    } finally { restoreOverlays() }
  }

  /**
   * Mount the procedural base and optional configuration delta over the box build: the
   * body's close and distant builds, road/offroad wheels, and (for Tracks) the shared industrial
   * track pod when supplied. The showroom comes off first and goes back on after, so every
   * new surface gets its look. The vehicle tests exercise the same mount path.
   */
  mountSculpted(baseScene: THREE.Object3D, trackPodScene?: THREE.Object3D, deltaScene?: THREE.Object3D | null): void {
    if (this.gone || this.bodyReady) return
    // Resolve all inputs before detaching the showroom or retiring any geometry.
    const { wheel } = omegaGlbNodes(baseScene, deltaScene)
    const pod = this.build.gear === 'tracks' ? trackPodScene ?? stockTrackPod('compact') : null
    if (pod && !pod.getObjectByName('Track_Belt')) throw new Error('Omega track pod has no belt')
    this.replaceModel(() => {
      if (!pod) {
        this.gear.adoptGlb(wheel, this.build.width, name => this.craft.glbMaterial(name) ?? this.craft.glbMaterial('gloss')!)
      } else {
        this.gear.adoptTrackPodGlb(
          pod,
          name => this.craft.trackPodMaterial(name),
          this.wheels.map(w => w.side),
          mat => this.craft.isTrackBeltMaterial(mat),
        )
      }
      this.craft.attachGlb(baseScene, deltaScene)
    }, 'remount')
    this.retryingBody = false
    this.retryTimer.cancel()
    this.notifyBodyReady()
    this.shellStatus?.markMounted()
    this.finishSculpting?.(true)
  }

  /** Swap only the wheel mesh (e.g. for in-engine tire preview comparisons) with showroom re-applied cleanly. */
  swapWheelGlb(wheelScene: THREE.Object3D): void {
    if (this.build.gear === 'tracks') return
    const wheel = wheelScene.getObjectByName('omega-wheel') ?? wheelScene
    this.replaceModel(() => {
      this.gear.adoptGlb(wheel, this.build.width, name => this.craft.glbMaterial(name) ?? this.craft.glbMaterial('gloss')!, true)
    })
  }

  /** Load a wheel GLB URL and swap it onto this truck's hubs (used for in-engine tire comparison previews). */
  async swapWheelGlbUrl(url: string): Promise<void> {
    const gltf = await loadOmegaGlb(url)
    if (!this.gone) this.swapWheelGlb(gltf.scene)
  }

  /** Set the shared procedural tyre bump amplitude (0 disables procedural tread relief when previewing sculpted lugs). */
  setTyreBumpScale(scale: number): void { setTyreBumpScale(scale) }

  /** True once the sculpted meshes show. */
  override get bodyReady(): boolean { return this.craft.sculpted && this.gear.mounted }
  override waitForCoveredBody(): Promise<boolean> {
    return this.bodyReady ? Promise.resolve(!this.gone) : this.sculpting.then(ok => ok && !this.gone)
  }

  protected override bodyMass(): number { return this.massUnits }
  protected override hasTireSolidContact(): boolean { return this.omniTireContacts > 0 }
  protected override applyColors(): void { this.craft?.setColors(this.colors.body, this.colors.accent, this.colors.trim, this.colors.skin) }

  /** A wheel's radius now; for a track pod, from its hub down to the bottom of its belt. */
  get wheelRadius(): number { return (this.build.gear === 'tracks' ? POD_RADIUS : OMEGA.wheelRadius) * this.tyre }
  /** Half the track at the hubs. */
  get hubX(): number { return OMEGA.track + this.build.outset }
  /** Hub height in the body's frame at the bump stop, as the suspension has it. */
  private get bumpY(): number { return HUB_Y - this.lift + this.build.travel / 2 }
  /**
   * A wheel's bump stop in effect: the suspension's, or lower where the arch over it would meet
   * the tyre (chassis effectiveBumpY), so neither the physics nor the drawn wheel ever rides up
   * through a fender, whatever the tyre size setting.
   */
  bumpYFor(wheel: WheelSpec): number {
    return effectiveBumpY(this.bumpY, wheel.front ? this.build.archTop[0] : this.build.archTop[1], this.wheelRadius, ARCH_MARGIN)
  }

  /** The origin's height over level ground at rest, which moves with the tyres, the lift and the arches. */
  override restHeight(): number {
    let bumpY = this.bumpY
    for (const wheel of this.wheels) bumpY = Math.min(bumpY, this.bumpYFor(wheel))
    return -(bumpY - this.build.travel / 2) + this.wheelRadius
  }

  /** Dynamic water cutout (issue 424 / 451): ALWAYS keeps Omega's cabin dry in water while windows and roof auto-seal. */
  cockpitCutout(): CockpitVolume {
    return this.build.is6x6 ? OMEGA_COCKPIT_6X6 : OMEGA_COCKPIT_4X4
  }

  /** The foremost point of the sculpted front bumper: where static/flora winches tie (issue 452 / 474, synced to omega-*.glb v4). */
  override noseLocal(out: THREE.Vector3): THREE.Vector3 { return out.set(0, -0.26, -2.48) }

  /** Rear tow-hitch receiver under the rear bumper: auto-attached when towing another vehicle (issue 475, synced to omega-*.glb v4). */
  override towHitchLocal(out: THREE.Vector3): THREE.Vector3 { return out.set(0, -0.34, this.craft.rear + 0.04) }

  /**
   * Draw with every roof panel in place, the driver showing and every build's running gear
   * out, for a covered warm-up: after it, taking the roof off or changing build compiles nothing.
   */
  drawCoveredRunningGear(draw: () => void): void {
    const restore = this.craft.exposeAllForWarm()
    for (const spare of this.spares) spare.object.visible = true
    try { draw() } finally {
      for (const spare of this.spares) spare.object.visible = false
      restore()
    }
  }

  /** Down from ORIGIN, without per-ray garbage (rayCast.ts). A hit lasts until the next cast into its slot. */
  private cast(maxDist: number, slot = 0): RAPIER.RayColliderIntersection | null {
    return this.rays.cast(this.game.world, ORIGIN, DOWN, maxDist, true, RAPIER.QueryFilterFlags.EXCLUDE_SENSORS, RAY_GROUPS, this.body, slot)
  }

  /** Only the driver is absent. Keep suspension and liquid physics running
   * throughout arrival without letting a held throttle move the boarding step. */
  boarding = false
  protected override get holdLocked(): boolean { return this.boarding }
  private readonly boardingControls = emptyInput()
  private readonly neutralControls = emptyInput()

  override fixedUpdate(dt: number): void {
    if (!this.boarding || !this.isLocal) return super.fixedUpdate(dt)
    const controls = this.game.input
    Object.assign(this.boardingControls, controls.state)
    Object.assign(controls.state, this.neutralControls)
    try {
      controls.takeThrottlePresses?.()
      super.fixedUpdate(dt)
    } finally {
      Object.assign(controls.state, this.boardingControls)
    }
  }

  protected applyForces(dt: number): void {
    const b = this.body, build = this.build, n = this.wheelCount
    const driven = !(this.stepPreReady ? this.stepKinematic : b.isKinematic())
    for (let i = 0; i < n; i++) { this.lastDrop[i] = this.drop[i]; this.lastSteer[i] = this.steer[i]; this.lastSpin[i] = this.spin[i]; this.lastRun[i] = this.run[i] }
    const gravity = -this.game.world.gravity.y

    // Space takes the roof off and puts it back. Auto-seal (#451, #477) rolls the windows up and
    // shuts the roof whenever Omega is in water or lava, and (omega.sealLookahead) before it gets
    // there: along its path down a bank or through the air, so the cabin is shut as it goes under.
    const posNow = b.translation()
    const liqKind = this.terrain.liquidKindAt?.(posNow.x, posNow.z) ?? null
    this.underwaterSeal = (liqKind === 'water' || liqKind === 'lava')
      && (this.terrain.liquidHeightAt?.(posNow.x, posNow.z, posNow.y) ?? -Infinity) > posNow.y + SEAL_SILL
    this.sealAhead = false
    const lookahead = omegaSealLookahead.value
    if (lookahead > 0 && this.roofOpen > 0 && !this.underwaterSeal && this.terrain.liquidHeightAt) {
      const vel = b.linvel()
      SEAL.x = posNow.x; SEAL.y = posNow.y; SEAL.z = posNow.z; SEAL.vx = vel.x; SEAL.vy = vel.y; SEAL.vz = vel.z
      SEAL.grounded = this.wheelsGrounded > 0; SEAL.gravity = Math.max(0, gravity); SEAL.restHeight = this.restHeight()
      this.sealAhead = shouldSealAhead(secondsToSubmerge(SEAL, this.terrain, lookahead), this.roofOpen, ROOF_TIME)
    }
    const wantRoof = this.input.special && !this.zorbed && !this.underwaterSeal && !this.sealAhead ? 1 : 0
    this.roofOpen = moveToward(this.roofOpen, wantRoof, dt / ROOF_TIME)
    // The live tyre size and lift ease in, so a slider does not throw the truck.
    this.tyre = moveToward(this.tyre, build.tyre * omegaTireScale.value, STANCE_RATE * dt)
    this.lift = moveToward(this.lift, build.lift + omegaSuspensionLift.value, STANCE_RATE * dt)

    // Q and E are crab steer. The shared throttle latch clears `w` on the copy of the input a
    // person's keys arrive in, so a person's crab steer is read from the controls themselves
    // and written back, which also sends it to the other players' copies of this truck.
    if (this.isLocal && !this.botDriven && !this.object.userData.autopilot && !this.zorbed) this.input.w = this.game.input.state?.w ?? this.input.w
    const ease = Math.min(1, dt * INPUT_SMOOTHING)
    this.steerInput += (clamp(this.input.x, -1, 1) - this.steerInput) * ease
    this.crabInput += (clamp(this.input.w, -1, 1) - this.crabInput) * ease
    const rawY = clamp(this.input.y, -1, 1)
    // Reversing direction snaps throttle across zero immediately so counter-torque braking and track
    // direction respond on frame 1 without lingering in the opposite sign.
    if (rawY !== 0 && this.throttle * rawY < 0) this.throttle = rawY * ease
    else this.throttle += (rawY - this.throttle) * ease

    const wasAirborne = this.wheelsGrounded === 0
    this.landedThisStep = false
    if (this.zorbed) {
      // In the ball the wheels hang and nothing is driven.
      this.instrumentDrive = 0
      this.handbrake = false
      this.creep = false
      this.launch.reset()
      this.airReach = 0
      this.omniTireContacts = 0
      this.omniTireDepth = 0
      this.omniContactHold = 0
      this.contactNormals.resetAll()
      resetAirGyroState(this.airGyro)
      this.rimSpeed.fill(0)
      for (let i = 0; i < n; i++) {
        this.steer[i] = smoothWheelSteer(this.steer[i], 0, dt)
        this.drop[i] += (build.travel - this.drop[i]) * Math.min(1, dt * 6)
        this.load[i] = 0; this.windS[i] = this.windF[i] = 0
        this.wheelEffects[i].grounded = false; this.wheelEffects[i].slip = 0
      }
      this.wheelsGrounded = 0
      return
    }

    const q = this.stepPreReady ? this.stepRot : b.rotation(), p = this.stepPreReady ? this.stepPos : b.translation()
    const x2 = q.x + q.x, y2 = q.y + q.y, z2 = q.z + q.z
    const xx = q.x * x2, xy = q.x * y2, xz = q.x * z2, yy = q.y * y2, yz = q.y * z2, zz = q.z * z2, wx = q.w * x2, wy = q.w * y2, wz = q.w * z2
    // Columns: the body's right, up and back in the world.
    const r00 = 1 - (yy + zz), r10 = xy + wz, r20 = xz - wy
    const r01 = xy - wz, r11 = 1 - (xx + zz), r21 = yz + wx
    const r02 = xz + wy, r12 = yz - wx, r22 = 1 - (xx + yy)
    const v = this.stepPreReady ? this.liquidState.preV : b.linvel(), w = this.stepPreReady ? this.liquidState.preW : b.angvel()
    const vx = v.x, vy = v.y, vz = v.z, avx = w.x, avy = w.y, avz = w.z
    const c = this.comLocal
    const comX = p.x + r00 * c.x + r01 * c.y + r02 * c.z, comY = p.y + r10 * c.x + r11 * c.y + r12 * c.z, comZ = p.z + r20 * c.x + r21 * c.y + r22 * c.z
    const forward = this.forwardSpeed = -(vx * r02 + vy * r12 + vz * r22)
    const sideSpeed = vx * r00 + vy * r10 + vz * r20
    const yawRate = avx * r01 + avy * r11 + avz * r21

    const grip = omegaGrip.value * build.grip
    const horizSpeedSq = vx * vx + vz * vz
    const horizSpeed = Math.sqrt(horizSpeedSq)
    // Keep the bumper planted while propped (#642). As the truck picks up speed
    // the nose can slide over a bank like the Buggy's skid. Ignore vertical falls.
    const glide = clamp((horizSpeed - PROP_SPEED) / PROP_SPEED, 0, 1)
    const skidGrip = SKID_GRIP * (1 - glide)
    if (skidGrip !== this.skidGrip) {
      this.frontSkid.setFriction(skidGrip)
      this.skidGrip = skidGrip
    }
    const brakes = this.input.brakes
    const rawThrottle = Math.abs(this.input.y) > DEADZONE ? this.input.y : 0
    let throttle = Math.abs(this.throttle) > DEADZONE ? this.throttle : 0
    const human = !this.botDriven && !this.object.userData.autopilot
    // Launch mode (#922, chassis/LaunchControl.ts): armed by a double tap and hold of the brake at rest, it holds
    // the truck instead of creeping, squats it (launchSpringOffset) and, on release, scales the motor's pull and the tyres' bite.
    LAUNCH_IN.brakes = brakes; LAUNCH_IN.throttle = rawThrottle; LAUNCH_IN.human = human; LAUNCH_IN.speed = horizSpeed
    LAUNCH_IN.wet = (liqKind === 'water' || liqKind === 'lava') && (this.terrain.liquidHeightAt?.(p.x, p.z) ?? -Infinity) > p.y - this.restHeight()
    LAUNCH_IN.ready = this.wheelsGrounded === n && r11 > LAUNCH_UPRIGHT && !LAUNCH_IN.wet
    stepLaunch(this.launch, LAUNCH_IN, dt)
    // The surge holds the pedal down for its own short life, so a tapped throttle still launches.
    if (this.launch.pedal > 0 && this.launch.pedal > throttle) {
      throttle = this.launch.pedal
      this.throttle = Math.max(this.throttle, throttle)
    }
    const handbrakeGate = this.creep ? Math.max(omegaHandbrakeStop.value, omegaCreepSpeed.value + 1) : omegaHandbrakeStop.value
    this.handbrake = brakes && human && omegaHandbrakeGrip.value > 0 && Math.abs(rawThrottle) > DEADZONE && horizSpeedSq > handbrakeGate * handbrakeGate
    this.creep = brakes && !this.handbrake && !this.launch.holding && human && omegaCreepSpeed.value > 0 && Math.abs(rawThrottle) > DEADZONE
    this.brakeSpin.step(brakes && human && !this.creep && !this.launch.holding, this.input.x, horizSpeed, yawRate, dt)
    const handbrakeEase = (this.handbrake ? 1 - omegaHandbrakeEase.value : 1) * this.brakeSpin.assist
    this.driftTrial.step(this.build.gear === 'tracks' ? null : driftBuildOf('omega', this.build.name), this.handbrake, brakes && !this.handbrake && !this.creep, dt)
    const driftLock = this.driftTrial.lock()
    const driftFront = this.driftTrial.frontSteer()

    // Steering (chassis/SteeringRig.ts). In the air every wheel reaches for its slow-speed lock
    // (#513, omega.airSteerReach); the step a wheel lands it takes the ground's angle again.
    const isTracks = build.gear === 'tracks'
    const steerCap = build.maxSteerDeg !== undefined ? Math.min(omegaSteerAngle.value, build.maxSteerDeg) : omegaSteerAngle.value
    // Tracks get full symmetric +/-15 deg counter-phase rear steering & +/-15 deg 4-track crab walk.
    const rearCapDeg = isTracks
      ? (build.maxRearSteerDeg !== undefined ? Math.min(steerCap, build.maxRearSteerDeg) : steerCap)
      : (build.maxRearSteerDeg !== undefined ? Math.min(omegaRearSteer.value, build.maxRearSteerDeg) : omegaRearSteer.value)
    const crabCapDeg = build.maxRearSteerDeg !== undefined ? Math.min(omegaCrabAngle.value, steerCap, build.maxRearSteerDeg) : Math.min(omegaCrabAngle.value, steerCap)
    this.airReach = moveToward(this.airReach, wasAirborne ? omegaAirSteerReach.value : 0, dt * AIR_REACH_RATE)
    LIMITS.steerAngle = steerCap; LIMITS.rearSteer = rearCapDeg; LIMITS.crabAngle = crabCapDeg; LIMITS.grip = grip
    LIMITS.crabFast = omegaCrabFast.value
    LIMITS.turnShare = omegaTurnShare.value; LIMITS.floorDeg = omegaSteerFloor.value
    LIMITS.rearFadeFrom = LEGACY_REAR_FADE[0]; LIMITS.rearFadeTo = Math.max(LEGACY_REAR_FADE[0] + 1, omegaRearSteerFade.value)
    LIMITS.airReach = 0
    steerRig(this.steerInput, this.crabInput, forward, 2 * OMEGA_HUB_Z, Math.max(1, gravity), LIMITS, STEER)
    // Creeping, or stopped on the brake with or without throttle (the owner, 9 December 2026: brake and
    // steer at a stop turns the wheels all the way), the fronts go to the full creep lock.
    const brakeLock = brakes && human && !this.handbrake && horizSpeed < omegaCreepSpeed.value + 1
    if ((this.creep || brakeLock) && omegaCreepSteerScale.value > 1) {
      const creepCap = build.maxSteerDeg !== undefined
        ? (isTracks ? build.maxSteerDeg * Math.PI / 180 : Math.min(CREEP_MAX_STEER, (build.maxSteerDeg + 4) * Math.PI / 180))
        : CREEP_MAX_STEER
      const rearCreepCap = build.maxRearSteerDeg !== undefined ? Math.min(creepCap, build.maxRearSteerDeg * Math.PI / 180) : creepCap
      const scale = omegaCreepSteerScale.value
      STEER.front = clamp(-this.steerInput * creepCap, -creepCap, creepCap) + 0
      const rearBoost = scale * (1 + (scale - 1) * 1.4)
      STEER.rear = clamp(STEER.rear * rearBoost, -rearCreepCap, rearCreepCap)
    }
    if (build.maxRearSteerDeg !== undefined) {
      const maxRearRad = build.maxRearSteerDeg * Math.PI / 180
      STEER.rear = clamp(STEER.rear, -maxRearRad, maxRearRad)
    }
    // Counter-steer assist (issue 473): once the tail steps out, swing the front wheels toward the
    // front axle's velocity vector so high-speed e-brake drifts stay catchable instead of snapping
    // 180 degrees. Disabled during intentional crab steer and fades out above 50% driver steering.
    const crabbing = Math.abs(this.crabInput) > DEADZONE || Math.abs(STEER.same) > 1e-4
    let followTarget = 0
    if (!this.creep && !crabbing && omegaSteerFollow.value > 0 && forward > ASSIST_SPEED_MIN * 0.5 && this.wheelsGrounded > 0) {
      const override = human ? Math.min(1, Math.abs(this.steerInput) / 0.5) : 0
      const u = clamp((horizSpeed - ASSIST_SPEED_MIN) / (ASSIST_SPEED_FULL - ASSIST_SPEED_MIN), 0, 1)
      const assistVel = u * u * (3 - 2 * u)
      const follow = omegaSteerFollow.value * handbrakeEase * assistVel * (1 - override) * (this.wheelsGrounded / n)
      if (follow > 0) {
        // Front axle sits at z = -OMEGA_HUB_Z, so its lateral velocity is sideSpeed - OMEGA_HUB_Z * yawRate.
        const travel = Math.atan2(-(sideSpeed - OMEGA_HUB_Z * yawRate), forward)
        const mag = Math.max(0, Math.abs(travel) - FOLLOW_DEAD)
        if (mag > 0) followTarget = follow * Math.min(FOLLOW_MAX, mag) * Math.sign(travel)
      }
    }
    const followGoal = crabbing ? 0 : followTarget
    this.followPast = this.followPast + (followGoal - this.followPast) * (1 - Math.exp(-dt / FOLLOW_TAU))
    if (Math.abs(this.followPast) < 1e-6 && followGoal === 0) this.followPast = 0
    if (this.followPast !== 0) STEER.front = clamp(STEER.front + this.followPast, -CREEP_MAX_STEER, CREEP_MAX_STEER)
    // The airborne reach: the same rig with every limit blended to its slow-speed angle.
    if (this.airReach > 0) {
      LIMITS.airReach = this.airReach
      steerRig(this.steerInput, this.crabInput, forward, 2 * OMEGA_HUB_Z, Math.max(1, gravity), LIMITS, AIR_STEER)
      if (build.maxRearSteerDeg !== undefined) {
        const maxRearRad = build.maxRearSteerDeg * Math.PI / 180
        AIR_STEER.rear = clamp(AIR_STEER.rear, -maxRearRad, maxRearRad)
      }
    }
    // Side-lying omni-tire cooperative steering (#1270): when lying on a side in tire contact
    // (with brief hold across climbing hops), steer rear wheels in-phase up to the crab-steer cap
    // so front and rear tyres exert symmetric righting torque without spinning the truck in yaw.
    if (!isTracks && r11 < OMNI_SUSPENSION_HANDOFF + 0.04 && (this.omniTireContacts > 0 || this.omniContactHold > 0)) {
      const rearLim = crabCapDeg * Math.PI / 180
      STEER.rear = clamp(STEER.front, -rearLim, rearLim)
      if (this.airReach > 0) AIR_STEER.rear = clamp(AIR_STEER.front, -rearLim, rearLim)
    }

    const m = this.massUnits, share = m / n
    const travel = build.travel, radius = this.wheelRadius, hubX = this.hubX
    springRates(share, travel, gravity, SUSPENSION, omegaGravityPreload.value, RATES)
    const top = omegaSpeed.value * build.speed
    const power = omegaPower.value * 1000 * (m / REAL_KG) / n
    const pods = build.gear === 'tracks', reach = POD_REACH * this.tyre
    const probe = this.probe
    // A wheel's last droop, on a light spring, so it reaches the ground over a crest (chassis droopLoad).
    const droop = pods ? 0 : travel * DROOP_EXTRA
    const trackMaxYaw = pods && build.maxSteerDeg !== undefined ? build.maxSteerDeg * Math.PI / 180 : Infinity
    const creepFrontYaw = this.creep
      ? smoothWheelSteer(this.steer[0], clamp(wheelYaw(true, this.wheels[0].steerShare, STEER), -trackMaxYaw, trackMaxYaw), dt)
      : 0
    const creepRearYaw = this.creep
      ? smoothWheelSteer(this.steer[n - 1], clamp(wheelYaw(false, this.wheels[n - 1].steerShare, STEER), -trackMaxYaw, trackMaxYaw), dt)
      : 0
    const creepCurvature = this.creep && Math.abs(STEER.same) < 0.05
      ? (Math.tan(creepFrontYaw) - Math.tan(creepRearYaw)) / (2 * OMEGA_HUB_Z)
      : 0
    const creepBaseTarget = this.creep
      ? Math.sign(throttle || rawThrottle) * omegaCreepSpeed.value * Math.min(1, Math.abs(throttle || rawThrottle))
      : 0
    const driveDirection = Math.sign(this.creep ? creepBaseTarget : throttle)
    let appliedDrive = 0
    DOWN.set(-r01, -r11, -r21)

    const sideClimbing = !pods && (this.omniTireContacts > 0 || this.omniContactHold > 0)
    const suspGroundMin = pods ? GROUND_MIN : omniSuspensionGroundMin(GROUND_MIN, sideClimbing)
    // The launch squat (#922): while armed the rear springs sit this much lower in their own travel and the front
    // holds or rises (launch.squatFront), so the truck rakes back as a loaded start does.
    const launchDrop = this.launch.drop(travel), launchFront = this.launch.frontDrop(travel)
    let grounded = 0, frontGrounded = 0, rearGrounded = 0, fx = 0, fy = 0, fz = 0, tx = 0, ty = 0, tz = 0, pushed = 0, bump = 0, peakLoad = 0
    for (let i = 0; i < n; i++) {
      const wheel = this.wheels[i], eff = this.wheelEffects[i]
      const groundYaw = clamp(wheelYaw(wheel.front, wheel.steerShare, STEER), -trackMaxYaw, trackMaxYaw) * (wheel.front ? driftFront : 1)
      const airYaw = this.airReach > 0 ? clamp(wheelYaw(wheel.front, wheel.steerShare, AIR_STEER), -trackMaxYaw, trackMaxYaw) : groundYaw
      const lx = wheel.side * hubX, lz = wheelZ(wheel)
      // The hub at its bump stop: the suspension's own, or lower where the arch over it demands (chassis fenderHubCap).
      const bumpY = this.bumpYFor(wheel)
      // A pod stands on two rays, fore and aft, and takes the higher ground of the two. A wheel
      // sweeps a steered RoundCylinder volume (with steered multi-ray fallback for bots/wall scrapes, #691).
      let dist = Infinity, rock = 0, groundedWheel = false
      let target: RAPIER.RigidBody | null = null
      if (pods) {
        let fore = Infinity, aft = Infinity, hit: RAPIER.RayColliderIntersection | null = null, hitZ = lz, rayDist = Infinity
        for (let end = -1; end <= 1; end += 2) {
          const z = lz + end * reach
          ORIGIN.set(p.x + r00 * lx + r01 * bumpY + r02 * z, p.y + r10 * lx + r11 * bumpY + r12 * z, p.z + r20 * lx + r21 * bumpY + r22 * z)
          // Fore and aft into their own slots: the fore hit may be the one kept.
          const found = this.cast(travel + radius + reach, end < 0 ? 0 : 1)
          if (!found) continue
          if (end < 0) fore = found.timeOfImpact; else aft = found.timeOfImpact
          if (found.timeOfImpact < dist) { dist = found.timeOfImpact; hit = found; hitZ = z }
        }
        if (Number.isFinite(fore) && Number.isFinite(aft)) rock = clamp(Math.atan2(aft - fore, 2 * reach), -0.5, 0.5)
        if (dist > travel + radius) hit = null
        rayDist = dist
        if (hit && hit.normal.x * r01 + hit.normal.y * r11 + hit.normal.z * r21 < GROUND_MIN) hit = null
        if (hit) {
          groundedWheel = true
          target = supportingVehicle(hit.collider)
          NORMAL.set(hit.normal.x, hit.normal.y, hit.normal.z)
          POINT.set(
            p.x + r00 * lx + r01 * bumpY + r02 * hitZ + DOWN.x * rayDist,
            p.y + r10 * lx + r11 * bumpY + r12 * hitZ + DOWN.y * rayDist,
            p.z + r20 * lx + r21 * bumpY + r22 * hitZ + DOWN.z * rayDist,
          )
        }
      } else {
        const probeYaw = this.steer[i], pcy = Math.cos(probeYaw), psy = Math.sin(probeYaw)
        OMEGA_VOL_Q.world = this.game.world
        OMEGA_VOL_Q.body = b
        OMEGA_VOL_Q.rays = this.rays
        OMEGA_VOL_Q.shapes = this.shapes
        OMEGA_VOL_Q.bx = p.x + r00 * lx + r01 * bumpY + r02 * lz
        OMEGA_VOL_Q.by = p.y + r10 * lx + r11 * bumpY + r12 * lz
        OMEGA_VOL_Q.bz = p.z + r20 * lx + r21 * bumpY + r22 * lz
        OMEGA_VOL_Q.qx = q.x; OMEGA_VOL_Q.qy = q.y; OMEGA_VOL_Q.qz = q.z; OMEGA_VOL_Q.qw = q.w
        OMEGA_VOL_Q.downX = DOWN.x; OMEGA_VOL_Q.downY = DOWN.y; OMEGA_VOL_Q.downZ = DOWN.z
        OMEGA_VOL_Q.wsx = r00 * pcy - r02 * psy; OMEGA_VOL_Q.wsy = r10 * pcy - r12 * psy; OMEGA_VOL_Q.wsz = r20 * pcy - r22 * psy
        OMEGA_VOL_Q.wfx = -(r02 * pcy + r00 * psy); OMEGA_VOL_Q.wfy = -(r12 * pcy + r10 * psy); OMEGA_VOL_Q.wfz = -(r22 * pcy + r20 * psy)
        OMEGA_VOL_Q.yaw = probeYaw
        OMEGA_VOL_Q.radius = radius
        OMEGA_VOL_Q.halfWidth = OMEGA.wheelWidth * build.width * 0.5
        OMEGA_VOL_Q.reach = travel + droop
        OMEGA_VOL_Q.probe = this.botDriven ? this.botProbe : probe
        OMEGA_VOL_Q.widthScale = build.width
        OMEGA_VOL_Q.filterGroups = RAY_GROUPS
        OMEGA_VOL_Q.groundMin = suspGroundMin
        OMEGA_VOL_Q.botDriven = this.botDriven
        OMEGA_VOL_Q.smoother = this.contactNormals
        OMEGA_VOL_Q.wheelIndex = i
        OMEGA_VOL_Q.dt = dt
        if (castWheelVolume(OMEGA_VOL_Q, OMEGA_VOL_HIT)) {
          groundedWheel = true
          target = supportingVehicle(OMEGA_VOL_HIT.collider)
          dist = OMEGA_VOL_HIT.drop + radius
          NORMAL.set(OMEGA_VOL_HIT.nx, OMEGA_VOL_HIT.ny, OMEGA_VOL_HIT.nz)
          POINT.set(OMEGA_VOL_HIT.px, OMEGA_VOL_HIT.py, OMEGA_VOL_HIT.pz)
        }
      }
      if (!groundedWheel) {
        // Off the ground the wheel hangs and carries its rolling momentum unless driven or braked (#555, #1371).
        this.steer[i] = smoothWheelSteer(this.steer[i], airYaw, dt)
        this.drop[i] += (travel - this.drop[i]) * Math.min(1, dt * 8)
        const airCmd = brakes ? 0 : (Math.abs(rawThrottle) > DEADZONE ? rawThrottle : throttle)
        if (pods) {
          this.spin[i] += (0 - this.spin[i]) * Math.min(1, dt * 6)
          this.run[i] += airCmd * top * dt
          this.rimSpeed[i] = airCmd * top
        } else {
          if (brakes) this.rimSpeed[i] = 0
          else if (Math.abs(rawThrottle) > DEADZONE) this.rimSpeed[i] = moveToward(this.rimSpeed[i], rawThrottle * top, 160 * dt)
          else this.rimSpeed[i] *= Math.max(0, 1 - 0.45 * dt)
          this.spin[i] -= this.rimSpeed[i] / radius * dt
        }
        this.load[i] = 0; this.windS[i] = this.windF[i] = 0
        eff.grounded = false; eff.slip = 0
        continue
      }
      const yaw = this.steer[i] = smoothWheelSteer(this.steer[i], groundYaw, dt)
      if (target) this.wheelSupportBody = target
      grounded++
      if (wheel.front) frontGrounded++; else rearGrounded++
      this.drop[i] = clamp(dist - radius, 0, travel + droop)
      eff.grounded = true; eff.point.copy(POINT); eff.normal.copy(NORMAL); eff.width = build.width

      // The contact's velocity over the ground.
      const rx = POINT.x - comX, ry = POINT.y - comY, rz = POINT.z - comZ
      const surface = target?.velocityAtPoint(POINT)
      const cvx = vx + avy * rz - avz * ry - (surface?.x ?? 0)
      const cvy = vy + avz * rx - avx * rz - (surface?.y ?? 0)
      const cvz = vz + avx * ry - avy * rx - (surface?.z ?? 0)
      // The wheel's heading on the ground: the body's forward turned by the steering, laid on the surface.
      const cos = Math.cos(yaw), sin = Math.sin(yaw)
      FWD.set(-r02 * cos - r00 * sin, -r12 * cos - r10 * sin, -r22 * cos - r20 * sin)
      FWD.addScaledVector(NORMAL, -FWD.dot(NORMAL))
      if (FWD.lengthSq() < 1e-8) { eff.slip = 0; continue }
      FWD.normalize()
      SIDE.crossVectors(FWD, NORMAL)
      const vF = cvx * FWD.x + cvy * FWD.y + cvz * FWD.z
      const vS = cvx * SIDE.x + cvy * SIDE.y + cvz * SIDE.z
      const vN = cvx * NORMAL.x + cvy * NORMAL.y + cvz * NORMAL.z
      eff.slip = Math.abs(vS)
      const rearLoose = this.handbrake && !wheel.front
      const fullBrake = brakes && !this.handbrake && !this.creep
      // Rear-first ABS service braking (#550): when a person brakes without throttle while moving,
      // the rear axle brakes first (full remaining longitudinal traction) with anti-spin lateral
      // stability, while the front axle reserves more lateral steering authority and rolls smoothly.
      const serviceBrake = fullBrake && human && horizSpeed > HOLD_SPEED
      const serviceBrakeFront = serviceBrake && wheel.front
      const frontBrakeBias = omegaFrontBrakeBias.value
      // Visual belt/wheel motion: under forward throttle tracks NEVER roll backwards; under reverse
      // throttle they NEVER roll forwards; under rear handbrake or standstill brake they lock,
      // while ABS-regulated service braking keeps fronts rolling and rears visibly biting harder.
      let beltSpeed = vF
      if (serviceBrakeFront) beltSpeed = vF * (1 - 0.18 * frontBrakeBias)
      else if (serviceBrake) beltSpeed = vF * 0.35
      else if (this.standHold || fullBrake || rearLoose) beltSpeed = 0
      else if (rawThrottle > DEADZONE) beltSpeed = Math.max(vF, rawThrottle * 4)
      else if (rawThrottle < -DEADZONE) beltSpeed = Math.min(vF, rawThrottle * 4)
      // A pod rocks to lie along the ground and its belt runs with the driven traction; a wheel turns.
      if (pods) { this.spin[i] += (rock - this.spin[i]) * Math.min(1, dt * 12); this.run[i] += beltSpeed * dt }
      else this.spin[i] -= beltSpeed / radius * dt
      this.rimSpeed[i] = beltSpeed
      if (!driven) continue

      // Only the spring sees the launch offset. The drawn wheel keeps its actual contact.
      if (launchDrop > 0) dist += launchSpringOffset(dist - radius, travel, wheel.front ? launchFront : launchDrop)

      // Suspension (chassis suspensionLoad): the spring over its travel, stiffer past the bump stop,
      // the damper, and the hard stop that keeps the tyre out of the ground on any landing.
      const squeeze = travel - (dist - radius)
      const load = squeeze >= 0
        ? suspensionLoad(squeeze, travel, vN, RATES, share, radius, dt, SUSPENSION)
        : droopLoad(-squeeze, droop, share, G0)
      const support = vehicleLoad(target, load, vN, m, n, dt, G0)
      this.load[i] = support
      peakLoad = Math.max(peakLoad, support)
      if (squeeze > travel) bump = Math.max(bump, Math.min(1, (squeeze - travel) * 6))

      // The tyre (chassis brushForce). Sideways it is always a brush; along itself it drives, creeps, drifts, coasts or holds.
      let side = brushForce(this.windS, i, vS, dt, share, BRUSH)
      let along: number
      // One unified standing hold (#1345) covers both standing switches and Rey's boarding climb,
      // keeping all tyres braked across the drop and landing until the driver touches a control.
      const hold = this.standHold || fullBrake || rearLoose || (!this.creep && throttle === 0 && Math.abs(vF) < HOLD_SPEED)
      // As the tail steps out under rear handbrake, progressively recover rear grip and let the
      // rear tyres roll again so the drift catches smoothly instead of whipping into a 180 spinout.
      let recovery = 0
      if (rearLoose) {
        const slipAngle = Math.atan2(Math.abs(vS), Math.abs(vF))
        this.driftTrial.noteRearSlip(slipAngle)
        const u = clamp(slipAngle / HANDBRAKE_RECOVERY_ANGLE, 0, 1)
        recovery = u * u * (3 - 2 * u)
      }
      if (this.creep) {
        // 4/6-motor electric differential along the 4WS turning circle so tyres never scrub in tight circles.
        const diffScale = creepCurvature !== 0
          ? clamp((1 + creepCurvature * lx) * cos + (creepCurvature * -lz) * sin, 0.1, 2.2)
          : 1
        along = brushForce(this.windF, i, vF - creepBaseTarget * diffScale, dt, share, BRUSH)
      } else if (hold) {
        along = brushForce(this.windF, i, rearLoose ? vF * (1 - recovery) * driftLock : vF, dt, share, BRUSH)
      } else {
        this.windF[i] = 0
        along = motorForce(throttle, vF, share, G0, top, power, MOTOR) * this.launch.forceScale
      }
      // Never more than the ground gives: grip times load, shared between the two directions.
      // On 6x6 (4 rear wheels vs 2 front), keep a higher rear-grip floor so tapping the e-brake
      // does not dump two-thirds of the truck's total lateral stability at once.
      const hbBase = n > 4 ? omegaHandbrakeGrip.value + (1 - omegaHandbrakeGrip.value) * (wheel.steerShare < 1 ? 0.5 : 0.35) : omegaHandbrakeGrip.value
      const hbFloor = rearLoose ? this.driftTrial.rearGrip(this.brakeSpin.rearGrip(hbBase)) : hbBase
      const wheelGrip = rearLoose ? grip * (hbFloor + (1 - hbFloor) * recovery) : wheel.front ? grip : grip * this.driftTrial.releaseGrip(hbBase)
      const ground = gripAt(this.terrain, POINT.x, POINT.z, POINT.y)
      this.brakeSpin.feel(ground)
      const cap = wheelGrip * this.launch.gripScale * ground * support
      if (serviceBrake) {
        const brakeShare = wheel.front ? frontBrakeBias : 1
        const sideCap = wheel.front ? 0.72 : 0.58
        lateralPriorityBrake(side, along, cap, brakeShare, sideCap, BRAKE_OUT)
        side = BRAKE_OUT.side
        along = BRAKE_OUT.along
        this.windS[i] *= BRAKE_OUT.sideKeep
        this.windF[i] *= BRAKE_OUT.alongKeep
      } else {
        const keep = frictionCircle(side, along, cap)
        if (keep < 1) {
          side *= keep; along *= keep
          // A sliding tyre does not wind up further than it holds.
          this.windS[i] *= keep; this.windF[i] *= keep
        }
      }
      if (this.brakeSpin.weight > 0) {
        SPIN_OUT.side = side; SPIN_OUT.along = along; SPIN_OUT.drive = 0
        const pull = rawThrottle !== 0 ? motorForce(rawThrottle, vF, share, G0, top, power, MOTOR) : 0
        this.brakeSpin.tyre(SPIN_OUT, lx - c.x, lz - c.z, cos, sin, vS, vF, share, dt, pull, grip * this.launch.gripScale * ground * support)
        side = SPIN_OUT.side; along = SPIN_OUT.along
      }
      pushed += along
      // Count traction in the commanded direction, after the grip limit. Service braking,
      // holding, coasting and motor counter-torque do not contribute to the DRIVE gauge.
      if (this.creep || (!hold && vF * driveDirection >= -0.5)) {
        appliedDrive += Math.max(0, along * driveDirection)
      }

      // The spring pushes at the contact; the tyre's force acts part of the way up to the centre of mass (chassis reliefArm).
      const sx = NORMAL.x * support, sy = NORMAL.y * support, sz = NORMAL.z * support
      fx += sx; fy += sy; fz += sz
      tx += ry * sz - rz * sy; ty += rz * sx - rx * sz; tz += rx * sy - ry * sx
      const arm = reliefArm(rx, ry, rz, r01, r11, r21, ROLL_RELIEF, ARM)
      const gx = FWD.x * along + SIDE.x * side, gy = FWD.y * along + SIDE.y * side, gz = FWD.z * along + SIDE.z * side
      if (driftForceProbe) driftForceProbe(wheel.front, gx, gz, FWD.x * along, FWD.z * along)
      reactAt(target, POINT, sx + gx, sy + gy, sz + gz, dt)
      fx += gx; fy += gy; fz += gz
      tx += arm.y * gz - arm.z * gy; ty += arm.z * gx - arm.x * gz; tz += arm.x * gy - arm.y * gx
    }
    // A hard landing can bounce the tail off its stops and tip the truck over
    // its nose, or sideways if one wheel takes the hit (#1369). Dampen pitch
    // and roll in the truck's frame, leaving yaw, flight and recovery alone.
    if (driven && grounded && glide > 0 && r11 > OMNI_SUSPENSION_HANDOFF) {
      const load = peakLoad / (share * G0)
      const compression = Math.max(bump, clamp((load - LANDING_LOAD) / (SUSPENSION.loadMax - LANDING_LOAD), 0, 1))
      const damping = glide * compression * Math.min(LANDING_DAMPING, 1 / dt)
      const pitch = (avx * r00 + avy * r10 + avz * r20) * this.inertia.x * damping
      // Half as much in roll lets one tire settle without catching the opposite skid corner.
      const roll = (avx * r02 + avy * r12 + avz * r22) * this.inertia.z * damping * 0.5
      tx -= r00 * pitch + r02 * roll
      ty -= r10 * pitch + r12 * roll
      tz -= r20 * pitch + r22 * roll
    }
    this.wheelsGrounded = grounded
    this.landedThisStep = wasAirborne && grounded > 0
    if (this.landedThisStep) this.landingImpact = Math.max(0, -vy)
    this.accel = pushed / m
    this.instrumentDrive = appliedDrive / (m * G0 * MOTOR.pull)
    this.bump = bump
    const inLiquid = (liqKind === 'water' || liqKind === 'lava') && (this.terrain.liquidHeightAt?.(p.x, p.z, p.y) ?? -Infinity) > p.y + OMEGA.groundY
    const roofGrounded = grounded === 0 && r11 < 0.25 && (
      p.y - this.terrain.heightAt(p.x, p.z) <= 1.6
      || this.rays.cast(this.game.world, ORIGIN.set(p.x, p.y, p.z), FWD.set(0, -1, 0), 1.6, true, RAPIER.QueryFilterFlags.EXCLUDE_SENSORS, BODY_GROUPS, b, CLIMB_SLOT) !== null
    )
    if (!driven) {
      const remAirborne = grounded === 0 && !this.creep && !inLiquid && !roofGrounded
      ARM_IN.throttle = rawThrottle
      ARM_IN.brakes = brakes
      stepAirArming(this.airGyro, remAirborne, dt, ARM_IN)
      const remArmed = armedAirInput(this.airGyro, ARM_IN, ARM_OUT)
      stepAirGyroState(this.airGyro, remAirborne, dt, !brakes && remArmed.throttle !== 0)
      return
    }
    // Front track wall & vehicle climbing (issue 451): oversized front track pods protrude past the
    // bumper, so driving nose-first into a vertical wall, steep rock, or another vehicle bites and climbs.
    if (pods && throttle > DEADZONE && !brakes) {
      const climbDirX = -r02 * 0.98 + r01 * 0.2, climbDirY = -r12 * 0.98 + r11 * 0.2, climbDirZ = -r22 * 0.98 + r21 * 0.2
      const frontZ = wheelZ(this.wheels[0]) - reach
      const probeY = this.bumpYFor(this.wheels[0]) - travel * 0.45
      for (let i = 0; i < 2; i++) {
        const side = this.wheels[i].side
        const lx = side * hubX
        ORIGIN.set(p.x + r00 * lx + r01 * probeY + r02 * frontZ, p.y + r10 * lx + r11 * probeY + r12 * frontZ, p.z + r20 * lx + r21 * probeY + r22 * frontZ)
        const wall = this.rays.cast(this.game.world, ORIGIN, FWD.set(climbDirX, climbDirY, climbDirZ), CLIMB_REACH, true, RAPIER.QueryFilterFlags.EXCLUDE_SENSORS, CLIMB_GROUPS, b, CLIMB_SLOT)
        if (!wall || wall.normal.y > 0.85) continue
        // Bite into the obstacle face: lift upward along the wall while pressing gently forward to maintain contact.
        const bite = throttle * (1 - wall.timeOfImpact / CLIMB_REACH * 0.35)
        const liftF = m * G0 * 0.95 * bite
        const pressF = m * G0 * 0.35 * bite
        const wx = -r02 * pressF + wall.normal.x * (-pressF * 0.2)
        const wy = liftF + Math.max(0, -r12) * pressF
        const wz = -r22 * pressF + wall.normal.z * (-pressF * 0.2)
        const hrx = (ORIGIN.x + climbDirX * wall.timeOfImpact) - comX
        const hry = (ORIGIN.y + climbDirY * wall.timeOfImpact) - comY
        const hrz = (ORIGIN.z + climbDirZ * wall.timeOfImpact) - comZ
        reactAt(supportingVehicle(wall.collider), POINT.set(hrx + comX, hry + comY, hrz + comZ), wx, wy, wz, dt)
        fx += wx; fy += wy; fz += wz
        // Keep climbing torque moderate so the nose climbs cleanly up onto the wall or vehicle hood.
        tx += (hry * wz - hrz * wy) * 0.45
        ty += (hrz * wx - hrx * wz) * 0.45
        tz += (hrx * wy - hry * wx) * 0.45
      }
    }
    // Omni-angle tire-to-terrain collision and spinning-tread rotational torque (#1270):
    // Supports overhanging tires physically at any angle (zero side-lying / slope / wall clipping)
    // and applies real contact-plane tread traction at `r = P - CoM` (`r x F`) when throttled.
    const tilted = r11 < SHOULDER_TILT && r11 > -SHOULDER_TILT * 0.7
    const asking = human && Math.abs(rawThrottle) > DEADZONE && Math.abs(this.steerInput) > SHOULDER_STEER
    this.shoulderBite = 0
    this.omniTireContacts = 0
    this.omniTireDepth = 0
    if (!pods && driven && (this.isLocal || this.botDriven) && !this.isFlipping) {
      const hw = OMEGA.wheelWidth * build.width * (1 + (omegaTireScale.value - 1) * 0.5) * 0.5
      for (let i = 0; i < n; i++) {
        const wheel = this.wheels[i], ow = this.omniWheels[i]
        ow.lx = wheel.side * hubX
        ow.ly = this.bumpYFor(wheel) - this.drop[i]
        ow.lz = wheelZ(wheel)
        ow.side = wheel.side
        ow.steer = this.steer[i]
        ow.radius = radius
        ow.halfWidth = hw
        ow.groundedBySuspension = this.wheelEffects[i].grounded
      }
      OMEGA_OMNI_CTX.world = this.game.world
      OMEGA_OMNI_CTX.body = b
      OMEGA_OMNI_CTX.rays = this.rays
      OMEGA_OMNI_CTX.terrain = this.terrain
      OMEGA_OMNI_CTX.px = p.x; OMEGA_OMNI_CTX.py = p.y; OMEGA_OMNI_CTX.pz = p.z
      OMEGA_OMNI_CTX.r00 = r00; OMEGA_OMNI_CTX.r10 = r10; OMEGA_OMNI_CTX.r20 = r20
      OMEGA_OMNI_CTX.r01 = r01; OMEGA_OMNI_CTX.r11 = r11; OMEGA_OMNI_CTX.r21 = r21
      OMEGA_OMNI_CTX.r02 = r02; OMEGA_OMNI_CTX.r12 = r12; OMEGA_OMNI_CTX.r22 = r22
      OMEGA_OMNI_CTX.comX = comX; OMEGA_OMNI_CTX.comY = comY; OMEGA_OMNI_CTX.comZ = comZ
      OMEGA_OMNI_CTX.vx = vx; OMEGA_OMNI_CTX.vy = vy; OMEGA_OMNI_CTX.vz = vz
      OMEGA_OMNI_CTX.avx = avx; OMEGA_OMNI_CTX.avy = avy; OMEGA_OMNI_CTX.avz = avz
      OMEGA_OMNI_CTX.mass = m
      OMEGA_OMNI_CTX.ix = this.inertia.x; OMEGA_OMNI_CTX.iy = this.inertia.y; OMEGA_OMNI_CTX.iz = this.inertia.z
      OMEGA_OMNI_CTX.gravity = Math.max(1, gravity)
      OMEGA_OMNI_CTX.grip = grip
      OMEGA_OMNI_CTX.dt = dt
      OMEGA_OMNI_CTX.throttle = human ? rawThrottle : throttle
      OMEGA_OMNI_CTX.brakes = brakes
      OMEGA_OMNI_CTX.botDriven = this.botDriven
      OMEGA_OMNI_CTX.inLiquid = inLiquid
      OMEGA_OMNI_CTX.groundMin = suspGroundMin
      OMEGA_OMNI_CTX.chassisSafeX = 0.55
      OMEGA_OMNI_CTX.chassisSafeY = 0.15
      OMEGA_OMNI_CTX.raySlot = CLIMB_SLOT
      OMEGA_OMNI_CTX.wheelCount = n
      OMEGA_OMNI_CTX.wheels = this.omniWheels
      const omni = solveOmniTireContacts(OMEGA_OMNI_CTX, OMEGA_OMNI_OUT)
      this.omniTireContacts = omni.contacts
      this.omniTireDepth = omni.maxDepth
      this.omniContactHold = omni.contacts > 0 ? 0.4 : Math.max(0, this.omniContactHold - dt)
      if (omni.contacts > 0) {
        fx += omni.fx; fy += omni.fy; fz += omni.fz
        tx += omni.tx; ty += omni.ty; tz += omni.tz
        if (!inLiquid && tilted && asking) this.shoulderBite = omni.drivenBite
      }
    } else {
      this.omniContactHold = 0
    }
    // The roll assist over it (chassis rollAssist; the owner's choice, 9 December 2026): steering into the side the
    // truck lies on and revving while a shoulder bites builds a charge, and the charge rocks the body toward upright
    // until it goes over its wheels. Off on letting go, off in water or lava, fading out as the truck comes up.
    const sideDown = Math.abs(r10) > ROLL_SIDE ? Math.sign(r10) : 0
    ROLL_IN.biting = this.shoulderBite > 0
    ROLL_IN.engaged = human && !inLiquid && !pods && sideDown !== 0 && r11 < ROLL_TUNE.fadeTo
    ROLL_IN.into = Math.max(0, Math.min(1, -this.steerInput * sideDown))
    ROLL_IN.throttle = Math.abs(rawThrottle) > DEADZONE ? rawThrottle : 0
    ROLL_IN.upY = r11
    {
      const axX = -r21, axZ = r01, axLen = Math.hypot(axX, axZ)
      ROLL_IN.rate = axLen > 1e-4 ? (avx * axX + avz * axZ) / axLen : 0
    }
    ROLL_TUNE.strength = omegaRollAssist.value; ROLL_TUNE.chargeTime = omegaRollAssistCharge.value
    const rollAccel = rollAssist(this.rollState, ROLL_IN, dt, ROLL_TUNE)
    if (rollAccel > 0) {
      // About the axis that turns the body's up toward the world's: (up x Y), normalised.
      const axX = -r21, axZ = r01, axLen = Math.hypot(axX, axZ)
      if (axLen > 1e-4) {
        const k = rollAccel * this.inertia.z / axLen
        tx += axX * k; tz += axZ * k
      }
    }
    this.rollCharge = this.rollState.charge
    // Pitch rock-back assist (#642): counterpart of rollAssist when propped steeply on the tail
    // (rear axle off the ground) or nose (front axle off the ground) past the departure angle.
    // Strictly driven by player throttle, never active in water/lava or midair, and fades out past
    // the departure angle so gravity and the newly grounded tyres finish the recovery naturally.
    const noseY = -r12
    const pitchSin = Math.abs(noseY)
    const proppedEnd = (noseY > PITCH_TUNE.fadeTo && rearGrounded === 0)
      || (noseY < -PITCH_TUNE.fadeTo && frontGrounded === 0)
      || (pitchSin > 0.64 && grounded <= 2)
    let endResting = false
    if (human && !inLiquid && grounded < n && proppedEnd && horizSpeed < PROP_SPEED && Math.abs(vy) < PROP_SPEED) {
      const endZ = noseY > 0 ? 2.5 + (this.build.is6x6 ? 1.05 : 0) : -2.5
      const endY = -0.42
      const ex = p.x + r01 * endY + r02 * endZ
      const ey = p.y + r11 * endY + r12 * endZ
      const ez = p.z + r21 * endY + r22 * endZ
      endResting = ey - this.terrain.heightAt(ex, ez) <= 1.2
        || this.rays.cast(this.game.world, ORIGIN.set(ex, ey + 0.5, ez), FWD.set(0, -1, 0), 1.7, true, RAPIER.QueryFilterFlags.EXCLUDE_SENSORS, BODY_GROUPS, b, CLIMB_SLOT) !== null
    }
    const pitchDir = noseY >= 0 ? -1 : 1
    PITCH_IN.engaged = endResting
    PITCH_IN.throttle = Math.abs(rawThrottle) > DEADZONE ? rawThrottle : 0
    PITCH_IN.pitchSin = pitchSin
    PITCH_IN.rate = (avx * r00 + avy * r10 + avz * r20) * pitchDir
    PITCH_TUNE.strength = omegaPitchAssist.value; PITCH_TUNE.chargeTime = omegaPitchAssistCharge.value
    const pitchAccel = pitchRockAssist(this.pitchState, PITCH_IN, dt, PITCH_TUNE)
    if (pitchAccel > 0) {
      const k = pitchAccel * this.inertia.x * pitchDir
      tx += r00 * k; ty += r10 * k; tz += r20 * k
      // Horizontal un-wedge reaction along the chassis length toward the resting end so static
      // bumper friction breaks cleanly as the truck rocks back down onto all wheels.
      const hLen = Math.hypot(r02, r22)
      if (hLen > 1e-4) {
        const awaySign = noseY >= 0 ? 1 : -1
        const rockPush = m * G0 * 0.65 * Math.min(1, pitchAccel / Math.max(1e-3, PITCH_TUNE.strength))
        fx += (r02 / hLen) * awaySign * rockPush
        fz += (r22 / hLen) * awaySign * rockPush
      }
    }
    this.pitchCharge = this.pitchState.charge
    // High-speed drift stability (issue 473, chassis finStability): tail-fin restoring force and a
    // yaw-rate damper, eased while the handbrake is held so slides initiate crisply and settle
    // straight back down when released. The fin's strength is on the registry (omega.finCoeff).
    const stab = crabbing ? 0 : omegaDriftStability.value * handbrakeEase
    if (stab > 0 && grounded >= 2 && horizSpeed > 1) {
      const finZ = this.build.is6x6 ? 2.2 : 1.6
      FIN_TUNE.finCoeff = omegaFinCoeff.value
      FIN_STATE.sideSpeed = sideSpeed; FIN_STATE.yawRate = yawRate; FIN_STATE.speed = horizSpeed; FIN_STATE.finZ = finZ
      FIN_STATE.steer = this.steerInput; FIN_STATE.strength = stab; FIN_STATE.mass = m; FIN_STATE.yawInertia = this.yawInertia
      const fin = finStability(FIN_STATE, FIN_TUNE, FIN_OUT)
      const ffx = r00 * fin.side, ffy = r10 * fin.side, ffz = r20 * fin.side
      const arx = r02 * finZ - (r00 * c.x + r01 * c.y + r02 * c.z)
      const ary = r12 * finZ - (r10 * c.x + r11 * c.y + r12 * c.z)
      const arz = r22 * finZ - (r20 * c.x + r21 * c.y + r22 * c.z)
      fx += ffx; fy += ffy; fz += ffz
      tx += ary * ffz - arz * ffy; ty += arz * ffx - arx * ffz; tz += arx * ffy - ary * ffx
      tx += r01 * fin.yawTorque; ty += r11 * fin.yawTorque; tz += r21 * fin.yawTorque
    }
    // In the air, forward lowers the nose and reverse lifts it (#1361).
    // Steering the spinning front wheels rolls the truck a little.
    // A banked truck can steer in free air. Only a shoulder that actually met
    // the ground or an active recovery assist takes precedence over the gyro.
    const creepBlocked = this.creep && (p.y - this.terrain.heightAt(p.x, p.z) - this.restHeight()) <= AIR_ROLL_CLEARANCE_LO
    const gyroAirborne = grounded === 0 && this.omniTireContacts === 0 && !creepBlocked && !inLiquid && !roofGrounded && this.rollState.charge === 0 && this.pitchState.charge === 0
    // Arming (#712): input held unchanged from takeoff reads as coasting; an input changed with the
    // wheels off the ground reaches the gyro on that step.
    const heldThrottle = rawThrottle !== 0 ? rawThrottle : throttle
    // The pedal itself decides held or released; the smoothed throttle lingers after a release.
    ARM_IN.throttle = rawThrottle
    ARM_IN.brakes = brakes
    stepAirArming(this.airGyro, gyroAirborne, dt, ARM_IN)
    const armed = armedAirInput(this.airGyro, ARM_IN, ARM_OUT)
    const armedThrottle = armed.throttle !== 0 ? heldThrottle : 0
    const gyroCommand = armed.brakes || Math.abs(armedThrottle) > DEADZONE
    stepAirGyroState(this.airGyro, gyroAirborne, dt, !brakes && armedThrottle !== 0)
    // An armed command acts inside the airtime grace too (#712); the grace still keeps coasting roll quiet.
    if (gyroAirborne && (omegaAirGyro.value > 0 || omegaAirRoll.value > 0) && (this.airGyro.airTime > AIR_GYRO_GRACE || gyroCommand)) {
      GYRO_IN.throttle = armedThrottle
      GYRO_IN.brakes = armed.brakes
      GYRO_IN.steerRate = (this.steer[0] - this.lastSteer[0]) / dt
      GYRO_IN.wheelSpin = pods ? 0 : -(this.spin[0] - this.lastSpin[0]) / dt
      GYRO_IN.airTime = this.airGyro.airTime
      GYRO_IN.armed = gyroCommand
      GYRO_IN.spool = this.airGyro.spool
      GYRO_IN.steer = this.steerInput
      GYRO_IN.rightY = r10
      GYRO_IN.upY = r11
      GYRO_IN.rollRate = avx * r02 + avy * r12 + avz * r22
      GYRO_IN.airRollStrength = omegaAirRoll.value
      if (omegaAirRoll.value > 0) {
        const restH = this.restHeight()
        let clearance = p.y - this.terrain.heightAt(p.x, p.z) - restH
        if (clearance > AIR_ROLL_CLEARANCE_LO) {
          const hit = this.rays.cast(this.game.world, ORIGIN.set(p.x, p.y, p.z), FWD.set(0, -1, 0), restH + AIR_ROLL_CLEARANCE_HI, true, RAPIER.QueryFilterFlags.EXCLUDE_SENSORS, BODY_GROUPS, b, CLIMB_SLOT)
          if (hit) clearance = Math.min(clearance, hit.timeOfImpact - restH)
        }
        GYRO_IN.groundClearance = clearance
      } else {
        GYRO_IN.groundClearance = undefined
      }
      const g = airborneGyro(GYRO_IN, omegaAirGyro.value, GYRO_OUT, undefined, 4.5)
      this.airGyro.pitch = g.pitch
      if (g.pitch !== 0 || g.yaw !== 0 || g.roll !== 0) {
        const ix = this.inertia.x * g.pitch, iy = this.inertia.y * g.yaw, iz = this.inertia.z * g.roll
        tx += r00 * ix + r01 * iy + r02 * iz
        ty += r10 * ix + r11 * iy + r12 * iz
        tz += r20 * ix + r21 * iy + r22 * iz
      }
    }
    if (fx !== 0 || fy !== 0 || fz !== 0) b.addForce(FORCE.set(fx, fy, fz), true)
    if (tx !== 0 || ty !== 0 || tz !== 0) b.addTorque(TORQUE.set(tx, ty, tz), true)
  }

  /** Put each drawn wheel where the suspension has it, blended between the last two steps. */
  private readonly wheelRenderSupport = new WheelRenderSupport()
  private readonly wheelHub = new THREE.Vector3()
  private wheelAlpha = 1

  private placeWheels(alpha: number, support?: WheelRenderSupport): void {
    const hubX = this.hubX, width = this.build.width * (1 + (omegaTireScale.value - 1) * 0.5)
    for (let i = 0; i < this.wheelCount; i++) {
      const wheel = this.wheels[i], bumpY = this.bumpYFor(wheel)
      const drop = this.lastDrop[i] + (this.drop[i] - this.lastDrop[i]) * alpha
      const steer = this.lastSteer[i] + (this.steer[i] - this.lastSteer[i]) * alpha
      const spin = this.lastSpin[i] + (this.spin[i] - this.lastSpin[i]) * alpha
      const run = this.lastRun[i] + (this.run[i] - this.lastRun[i]) * alpha
      const hub = this.wheelHub.set(wheel.side * hubX, bumpY - drop, wheelZ(wheel))
      const effect = this.wheelEffects[i]
      if (support && effect.grounded && this.load[i] > 0 && support.setPlane(effect.point, effect.normal)) {
        const reach = this.gear.treadReach(i, support.normal, hub.x, steer, spin, this.tyre, width, run)
        if (reach !== null) hub.y = clamp(support.height(hub, reach), bumpY - this.build.travel * (1 + DROOP_EXTRA), bumpY)
      }
      this.gear.set(i, hub.x, hub.y, hub.z, steer, spin, this.tyre, width, run)
      if (this.linkage) {
        LINK.x = hub.x; LINK.y = hub.y; LINK.z = hub.z; LINK.restY = bumpY - this.build.travel / 2
        LINK.steer = steer
        LINK.knuckleIn = this.build.gear === 'tracks' ? 0.21 : this.build.gear === 'offroad' ? 0.18 : this.build.is6x6 ? 0.14 : 0.13
        LINK.hubInset = this.build.gear === 'tracks' ? 0.16 : 0.04
        this.linkage.set(i, wheel.side, LINK)
      }
    }
    this.gear.commit()
    this.linkage?.commit()
  }

  override seatsDrawnTyres(): boolean { return this.gear.seatsTyres }

  prepareWorldDraw(): void {
    // Every build seats its drawn tyres or track pods on the drawn ground, its middle axle
    // included (issues 592, 639). Only at full detail: the farther levels hide the wheels (`gear.object`).
    if (!this.gear.seatsTyres || this.level !== 0 || !this.object.visible || this.object.userData.materializing ||
        !this.load.some(load => load > 0)) return
    this.wheelRenderSupport.setFrame(this.object)
    this.placeWheels(this.wheelAlpha, this.wheelRenderSupport)
  }

  override update(dt: number, alpha: number): void {
    // Local/non-bot Omega falls back cleanly to generatedOmegaShape when seen even during GLB retries;
    // bots stay hidden via VehicleHidden.unmounted (`seen === false`) until their shell mounts (#2085).
    if (typeof window !== 'undefined' && !this.bodyReady && this.seen && (!this.retryingBody || !this.botDriven)) {
      try { this.ensureBody() } catch (error) { this.scheduleBodyRetry(error) }
    }
    super.update(dt, alpha)
    if (!this.object.visible && !this.isLocal) return
    this.wheelAlpha = alpha
    this.placeWheels(alpha)
    // Remote drivers and bots must never follow this screen's camera.
    this.craft.update(this.steerInput, clamp(this.accel / G0, -1, 1), dt, this.bump,
      this.isLocal ? this.game.camera : undefined)
    // Launch mode (#922): the drawn body trembles while the armed motor spins up. The picture only.
    this.craft.object.position.y += this.launch.trembleStep(this.game.time)
    if (this.craft.instrumentsVisible) {
      const velocity = this.body.linvel()
      this.craft.updateInstruments(Math.hypot(velocity.x, velocity.y, velocity.z), this.instrumentDrive)
    }
    if (this.roofOpen !== this.sentRoof) { this.sentRoof = this.roofOpen; this.craft.setRoofOpen(this.roofOpen) }
    // The lamps on the body: the shared headlight level (dusk to dawn, with its fade), off in a Zorb; tail lamps brighten under the brake.
    const brakes = this.launch.lamp(this.input.brakes), headOn = !this.zorbed, night = headlightLevel(this.game.scene), drl = headlightDrl.value
    const headLevel = sampleBodyHeadlight(this.object, dt) ?? night
    if (brakes !== this.lastBrakes || headOn !== this.lastHeadOn || headLevel !== this.lastHeadLevel || night !== this.lastNight || drl !== this.lastHeadDrl) {
      this.lastBrakes = brakes; this.lastHeadOn = headOn; this.lastHeadLevel = headLevel; this.lastNight = night; this.lastHeadDrl = drl
      this.craft.setLights(brakes, headOn, night, headLevel)
    }
  }

  private resetTransientState(closeRoof = false): void {
    this.contactNormals.resetAll()
    this.handbrake = false
    this.driftTrial.reset()
    this.brakeSpin.reset()
    this.creep = false
    this.launch.reset()
    this.followPast = 0
    this.airReach = 0
    resetAirGyroState(this.airGyro)
    this.rimSpeed.fill(0)
    this.underwaterSeal = false
    this.sealAhead = false
    this.shoulderBite = 0
    this.omniTireContacts = 0
    this.omniTireDepth = 0
    this.omniContactHold = 0
    this.rollState.charge = 0; this.rollState.t = 0; this.rollCharge = 0
    this.pitchState.charge = 0; this.pitchState.t = 0; this.pitchCharge = 0
    this.windS.fill(0); this.windF.fill(0)
    this.drop.fill(this.build.travel / 2); this.lastDrop.fill(this.build.travel / 2)
    this.load.fill(0)
    this.wheelsGrounded = 0
    for (let i = 0; i < this.wheelEffects.length; i++) {
      this.wheelEffects[i].grounded = false
      this.wheelEffects[i].slip = 0
    }
    this.steer.fill(0); this.lastSteer.fill(0)
    this.steerInput = this.crabInput = this.throttle = 0
    this.forwardSpeed = 0
    this.accel = 0
    this.bump = 0
    this.instrumentDrive = 0
    if (closeRoof) {
      this.roofOpen = 0
      this.sentRoof = 0
      this.craft.setRoofOpen(0)
    }
  }

  protected override onShiftBy(dx: number, dz: number): void {
    for (let i = 0; i < this.wheelEffects.length; i++) {
      this.wheelEffects[i].point.x += dx
      this.wheelEffects[i].point.z += dz
    }
  }

  protected override onTeleportPose(_linvel: THREE.Vector3): void {
    for (let i = 0; i < this.wheelEffects.length; i++) {
      this.wheelEffects[i].grounded = false
      this.wheelEffects[i].slip = 0
    }
  }

  override setParked(parked: boolean): void {
    super.setParked(parked)
    if (parked) this.resetTransientState()
  }

  onBoardingReset?: () => void

  override resetForWorld(): void {
    this.onBoardingReset?.()
    super.resetForWorld()
    this.resetTransientState(true)
    this.tyre = this.build.tyre * omegaTireScale.value
    this.lift = this.build.lift + omegaSuspensionLift.value
  }

  override teleport(position: THREE.Vector3, heading = 0): void {
    super.teleport(position, heading)
    this.resetTransientState()
    this.tyre = this.build.tyre * omegaTireScale.value
    this.lift = this.build.lift + omegaSuspensionLift.value
  }

  override dispose(): void {
    this.onBoardingReset = undefined
    this.gone = true
    this.retryTimer.cancel()
    this.shellStatus?.dispose()
    this.finishSculpting?.(false)
    this.detachDetail()
    detachOverlays(this.object)
    this.detachShowroom?.()
    for (const spare of this.spares) spare.dispose()
    this.rays.dispose()
    this.shapes.dispose()
    this.gear.dispose()
    this.linkage?.dispose()
    this.craft.dispose()
    super.dispose()
  }
}
