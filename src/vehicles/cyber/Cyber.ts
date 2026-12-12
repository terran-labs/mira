/**
 * The Cyber truck (kind 'cyber', issue 450): a folded-steel pickup on oversized tyres, four-wheel
 * drive and four-wheel steering, with four live configurations:
 *   0  Standard     Oversized all-terrain tyres, 4x4, 4WS, cold-gas thrusters
 *   1  Baja         Deeply-lugged off-road tyres + lifted race-tuned long-travel Baja suspension, 4x4, thrusters
 *   2  Tracks       Articulated triangular rubber-track pods (podRock, wall climbing, animated treads), 4x4, thrusters
 *   3  Leviathan    Stretched 6x6 mega-chassis with triple axle, tandem rear steer, heavy torque, NO thrusters
 *
 * Built on MiraBuggy's shared multi-axle chassis engine so every suspension, tyre and liquid
 * fix reaches both, and #451 (Omega) stacks straight on top.
 *
 * In preview behind vehicles.newTrucks (src/vehicles/available.ts): on in beta, off in
 * production until the owner signs it off.
 */
import * as THREE from 'three/webgpu'
import type { Game } from '../../core/Game'
import type { Terrain } from '../../world/Terrain'
import { MiraBuggy, axlePair, type ChassisSpec, type SkinFactory, type WheelSpec } from '../MiraBuggy'
import { buggyCreepSpeed } from '../buggyParams'
import { registerVehicleConfigs, resolveVehicleConfig } from '../configs'
import {
  CYBER_CONFIG, CYBER_REST_HEIGHT, LEVIATHAN_REST_HEIGHT,
  cyberLandingRebound, cyberPower, cyberSuspensionLift, cyberThrusterAccel, cyberThrusterBoost, cyberThrusterBurn, cyberThrusterRecharge,
  cyberThrusterSteer, cyberTireScale, cyberTopSpeed,
  type CyberConfigId,
} from './params'
import { BAJA_WHEEL_OUTSET, CYBER_SHAPE, LEVIATHAN_SHAPE, cyberHullPoints, cyberShapeFor, levelRun, type CyberShape } from './shape'
import { TRACK_POD_LIFT, TRACK_POD_MAX_STEER_DEG } from '../trackPod'
import { RAPIER } from '../../core/physics'
import { coverFrame, cyberSolarArray, cyberSolarDelay, solarReach } from './solarTonneau'
import type { CyberSkin } from './CyberSkin'
import type { CockpitVolume } from '../../world/water/vehicleCutout'

/**
 * Sealed cabin water cutout volumes (issue 424), keeping water out of the stainless cockpit and
 * enclosed vault in Boat Mode while leaving the exterior body and fenders meeting the waterline.
 */
export const CYBER_COCKPIT: CockpitVolume = { centre: [0, 0.34, 0.05], half: [0.80, 0.44, 1.15], radius: 0.28 }
export const LEVIATHAN_COCKPIT: CockpitVolume = { centre: [0, 0.40, 0.45], half: [0.94, 0.52, 1.75], radius: 0.32 }

/** 4x4 layout matching cyber-standard.glb arches: front z = -1.924, rear z = +1.776. */
export const CYBER_WHEELS: readonly WheelSpec[] = [...axlePair(1.04, true), ...axlePair(-0.96, false)]

/**
 * 6x6 Leviathan layout matching cyber-leviathan.glb v4.3 shared rear well: front steering axle
 * (+0.866 -> z = -2.061), mid rear tandem (-0.6859 -> z = +1.6325, 45% rear steer share), and
 * trailing rear tandem (-1.1901 -> z = +2.8325, full rear steer share) centered in the rear well.
 */
export const LEVIATHAN_WHEELS: readonly WheelSpec[] = [
  ...axlePair(0.866, true),
  ...axlePair(-0.6859, false, 0.45),
  ...axlePair(-1.1901, false, 1),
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

/**
 * Twice the buggy's mass: about 3,100 kg against the buggy's 1,500, in the game's units (~1,200 hp
 * AWD electric torque). Leviathan scales mass to 105 (~5,250 kg) with extra torque to match.
 */
const CYBER_MASS = 62
const LEVIATHAN_MASS = 105

// Every stance stands on its drawing (issue 450, 9 December 2026): the body origin rests at the
// height the GLB's own ground sits below it (CYBER_DRAWING_GROUND on the 4x4, the Baja's lifted
// drawing hub, LEVIATHAN_DRAWING_GROUND on the 6x6), so the tyres fill the arches as drawn. The
// truck once rode 13 to 30 cm above its drawing, tall, top heavy and with daylight under every
// fender. The mount ray's height (wheelMountY) sets the stance; the springs are unchanged.
export const CYBER_CHASSIS: ChassisSpec = buildChassis(
  CYBER_SHAPE, CYBER_MASS, 0.34, 0.54, -0.08, 1.12, 0.24,
  { x: 2.26, y: 0.8, z: 5.64 }, 1, 1, 1.0, 1.0, CYBER_REST_HEIGHT,
  { wheelMountY: 0.10, liftOffset: 0, speedRideHeight: 0.32, comY: -0.20, rollRelief: 0.74, shockScale: 1.15, reboundScale: 1.25 },
)

/**
 * The Baja's rest height before its bigger tyres' extra radius (MiraBuggy.restHeight adds it): its
 * drawing's hub stands 0.31 m over the standard ground with 0.527 m tyres, 0.862 m in all.
 */
const CYBER_BAJA_REST_HEIGHT = CYBER_REST_HEIGHT + 0.14

/**
 * Behemoth: wider, meatier knobbies (CYBER_BAJA_TYRE_HALF_WIDTH) on long-travel off-road suspension.
 * Slightly lower top speed than Standard, noticeably stronger off-road traction, climb, and compliance.
 * The hubs sit inboard by the tyre's extra width so the outer track is unchanged.
 */
export const CYBER_KNOBBY_CHASSIS: ChassisSpec = buildChassis(
  CYBER_SHAPE, CYBER_MASS, 0.34, 0.54, -0.06, 1.14, 0.24,
  { x: 2.38, y: 0.85, z: 5.95 }, 1.17, 1.24, 1.10, 0.88, CYBER_BAJA_REST_HEIGHT,
  { wheelMountY: -0.054, wheelOutset: BAJA_WHEEL_OUTSET, liftOffset: 0, speedRideHeight: 0.40, comY: -0.22, rollRelief: 0.76, springScale: 0.84, shockScale: 1.48, reboundScale: 1.75, bumpScale: 1.1 },
)

export const CYBER_TRACKS_CHASSIS: ChassisSpec = buildChassis(
  CYBER_SHAPE, CYBER_MASS + 4, 0.34, 0.54, 0.0, 1.14, 0.24,
  { x: 2.30, y: 0.85, z: 5.70 }, 1.0, 1.35, 1.1, 0.78, CYBER_REST_HEIGHT + 0.125,
  {
    wheelMountY: -0.09,
    wheelOutset: 0.05,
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
  { wheelMountY: 0.057, wheelOutset: 0.04, liftOffset: 0, speedRideHeight: 0.28, comY: -0.24, rollRelief: 0.76, springScale: 0.95, shockScale: 1.25, reboundScale: 1.35, maxSteerDeg: 27 },
)

/**
 * The cold-gas thruster layout, in the body frame (+X right, +Y up, -Z forward), for the shared
 * chassis engine (src/vehicles/chassis/) to take over: four rear diffuser bells push forward,
 * four belly nozzles push up along the body's own up axis. Synced to cyber-*.glb's bells and
 * lift nozzles (cyber_build.py ANCHOR lines) and to CyberSkin's plume fittings.
 */
export const CYBER_THRUSTER_SPEC = {
  rear: [-0.60, -0.20, 0.20, 0.60].map(x => ({ x, y: 0.454 - CYBER_SHAPE.ground, z: 2.64, dir: [0, 0, -1] as const })),
  lift: [[-0.60, -0.997], [0.60, -0.997], [-0.60, 0.889], [0.60, 0.889]].map(([x, z]) => ({ x, y: 0.40 - CYBER_SHAPE.ground, z, dir: [0, 1, 0] as const })),
} as const

export interface CyberConfigBuild {
  readonly config: CyberConfigId
  readonly wheels: readonly WheelSpec[]
  readonly chassis: ChassisSpec
  readonly shape: CyberShape
  readonly hasThrusters: boolean
}

export function cyberBuildFor(rawConfig: number): CyberConfigBuild {
  const config = resolveVehicleConfig('cyber', rawConfig, { includeLabOnly: true }) as CyberConfigId
  switch (config) {
    case CYBER_CONFIG.knobby:
      return { config, wheels: CYBER_WHEELS, chassis: CYBER_KNOBBY_CHASSIS, shape: cyberShapeFor(config), hasThrusters: false }
    case CYBER_CONFIG.tracks:
      return { config, wheels: CYBER_WHEELS, chassis: CYBER_TRACKS_CHASSIS, shape: cyberShapeFor(config), hasThrusters: false }
    case CYBER_CONFIG.leviathan:
      return { config, wheels: LEVIATHAN_WHEELS, chassis: LEVIATHAN_CHASSIS, shape: cyberShapeFor(config), hasThrusters: false }
    case CYBER_CONFIG.standard:
    default:
      return { config: CYBER_CONFIG.standard, wheels: CYBER_WHEELS, chassis: CYBER_CHASSIS, shape: cyberShapeFor(0), hasThrusters: true }
  }
}

/** What the cold-gas thrusters are doing: rear boost, belly lift, attitude puffs only, or nothing. */
export type CyberThrusterMode = 'off' | 'boost' | 'lift' | 'attitude'

/** Seconds after the last wheel left the ground that the truck still counts as near the ground. */
const NEAR_GROUND_S = 0.3
/** Downward speed (m/s) that counts as a hard landing for the rebound limiter. */
const HARD_LANDING = 7
/** How long after a hard landing the rebound limiter stays armed (seconds). */
const LANDING_WINDOW = 0.8
/** Floor of the rebound cap, so a hard landing still bounces a little (m/s). */
const MIN_REBOUND = 1.5
/** Attitude: target body rates (rad/s) at full input and authority 1. */
const PITCH_RATE = 2.4, ROLL_RATE = 4.6, YAW_RATE = 2.2, YAW_BANK = 1.1
/** Attitude: rate gain (1/s) and the most angular acceleration the puffs give (rad/s^2). */
const RATE_GAIN = 7, MAX_ALPHA = 16
/** Share of a full burn the attitude puffs use. */
const ATTITUDE_BURN = 0.25

/**
 * Controls (issue 450, 9 December 2026), every Cyber but the Leviathan:
 *   on or near the ground   Space + W: the rear bells push forward (boost)
 *                           Space alone: the belly nozzles pop the truck straight up its own up axis
 *   in the air              Space: lift along the truck's current up
 *                           W / S: pitch nose down / nose up;  Q / E: barrel roll;  A / D: yaw with a bank
 * Space is held, not toggled, for the thrusters (see fixedUpdate). One tank feeds all of it and
 * refills when nothing fires.
 */
export class Cyber extends MiraBuggy {
  static override readonly WHEELS: readonly WheelSpec[] = CYBER_WHEELS
  static override readonly CHASSIS: ChassisSpec = CYBER_CHASSIS

  /** Strictly Standard (config 0) Cyber carries cold-gas thrusters (#450). */
  readonly hasThrusters: boolean
  /** Cold-gas tank level, 0..1. Recharges when nothing fires. */
  thrusterFuel = 1
  /** Current cold-gas output 0..1, for plumes, audio and HUD. */
  thrusterActive = 0
  /** What the thrusters are doing this step. */
  thrusterMode: CyberThrusterMode = 'off'
  /** Seconds since a wheel last touched (0 while grounded). */
  private airTime = 0
  /** Fastest downward speed of the hard landing being absorbed, and how long ago it ended. */
  private impactSpeed = 0
  private sinceImpact = Infinity
  private spaceWasHeld = false
  private readonly thrustForce = new THREE.Vector3()
  private readonly thrustWorld = new THREE.Vector3()

  protected override get ownsQE(): boolean { return this.hasThrusters || this.config === CYBER_CONFIG.tracks }
  /** True on Cyber Tracks: Q or E held on the ground turns all four tracks together (crab walk). */
  get hasCrabToggle(): boolean { return this.config === CYBER_CONFIG.tracks }
  /** Active 4-track diagonal crab walk state on Cyber Tracks. */
  get crabWalk(): boolean { return this.crabWalkActive }
  protected override get crabWalkActive(): boolean {
    return this.config === CYBER_CONFIG.tracks && Math.abs(this.input.w) > 0.15 && !this.zorbed && this.airTime < NEAR_GROUND_S
  }
  protected override get freeRoll(): boolean {
    return this.thrusterMode === 'boost'
  }
  /** Space is the thruster trigger on every Cyber that has them. */
  get thrustersOnSpace(): boolean { return this.hasThrusters }

  /** Sealed stainless cabin water cutout (issue 424), stretched when Leviathan 6x6 is active. */
  cockpitCutout(): CockpitVolume {
    return this.config === CYBER_CONFIG.leviathan ? LEVIATHAN_COCKPIT : CYBER_COCKPIT
  }

  /** Physical front bumper nose tip (issue 474), synced to cyber-standard.glb (-2.802 m) and cyber-leviathan.glb (-3.022 m). */
  override noseLocal(out: THREE.Vector3): THREE.Vector3 {
    return this.config === CYBER_CONFIG.leviathan ? out.set(0, 0.14, -3.02) : out.set(0, 0.14, -2.80)
  }

  /** Rear tow-hitch receiver under the tailgate bumper (issue 475), synced to cyber-standard.glb (+2.745 m) and cyber-leviathan.glb (+3.881 m). */
  override towHitchLocal(out: THREE.Vector3): THREE.Vector3 {
    return this.config === CYBER_CONFIG.leviathan ? out.set(0, -0.05, 3.88) : out.set(0, -0.025, 2.75)
  }

  constructor(
    game: Game,
    terrain: Terrain,
    position: THREE.Vector3,
    heading = 0,
    skinFactory?: SkinFactory,
    config = 0,
  ) {
    const build = cyberBuildFor(config)
    super(game, terrain, position, heading, 'cyber', skinFactory, { wheels: build.wheels, chassis: build.chassis })
    this.config = build.config
    // The ride camera sits at the driver's eye in the left front seat. Raised 12 cm on 9 December
    // 2026 so the driver sees over the dash and the frunk's crease, not into the dash top (the
    // owner: the eye sat too low). Heights are over the drawing's ground, less the body's own
    // (blender/cyber_build.py ANCHOR driver_eye); the Leviathan's cabin is the same one made wider,
    // taller and a little further forward. From the seat the glass and the driver's own seat back
    // and headrest are left out (CyberSkin tags them hideInRide); everything else stays.
    this.object.userData.cockpit = false
    const six = build.config === CYBER_CONFIG.leviathan
    this.ridePosition.position.set(six ? -0.517 : -0.42, (six ? CYBER_EYE_Y * 1.145 : CYBER_EYE_Y) - build.shape.ground, six ? 0.017 : -0.36)
    this.hasThrusters = build.hasThrusters
  }

  override fixedUpdate(dt: number): void {
    // Space is a toggle in Input (wings, flight mode). For the thrusters it is held: the press
    // turns `special` on as ever, and letting go of the key turns it off. A tap on a pad or the
    // touch button still toggles; the touch THRUST button clears it on release (TouchControls).
    if (this.isLocal && this.hasThrusters) {
      const controls = this.game.input as { held?: (code: string) => boolean; state: { special: boolean } } | undefined
      const held = controls?.held?.('Space') ?? false
      if (this.spaceWasHeld && !held && controls) controls.state.special = false
      this.spaceWasHeld = held
    }
    super.fixedUpdate(dt)
  }

  protected override applyExtraForces(dt: number, kinematic: boolean): void {
    if (!kinematic) this.limitLandingRebound(dt)
    this.airTime = this.wheelsGrounded > 0 || this.nearSurface() ? 0 : this.airTime + dt
    if (!this.hasThrusters || this.zorbed) {
      this.setThrust('off', 0)
      return
    }
    const space = this.input.special
    const forward = this.input.y > 0.15
    const near = this.airTime < NEAR_GROUND_S
    const steerX = THREE.MathUtils.clamp(this.input.x, -1, 1)
    const steerY = THREE.MathUtils.clamp(this.input.y, -1, 1)
    const roll = THREE.MathUtils.clamp(this.input.w, -1, 1)
    const attitude = !near && (Math.abs(steerX) > 0.1 || Math.abs(steerY) > 0.1 || Math.abs(roll) > 0.1)
    const main: CyberThrusterMode = space ? (near && forward ? 'boost' : 'lift') : attitude ? 'attitude' : 'off'
    if (kinematic) {
      // A remote copy draws what its owner's input says; its motion comes from the snapshots.
      this.setThrust(main, main === 'off' ? 0 : main === 'attitude' ? 0.35 : 1)
      return
    }
    if (main === 'off' || this.thrusterFuel <= 0) {
      // Spent while Space stays held: shut off cleanly instead of pulse-recharging in the air.
      if (main === 'off') {
        const recharge = Math.max(0.2, cyberThrusterRecharge.value)
        this.thrusterFuel = Math.min(1, this.thrusterFuel + dt * (this.wheelsGrounded > 0 ? 1 : 0.45) / recharge)
      }
      this.setThrust('off', 0)
      return
    }
    const burn = Math.max(0.2, cyberThrusterBurn.value)
    const need = (dt / burn) * (main === 'attitude' ? ATTITUDE_BURN : 1 + (attitude ? ATTITUDE_BURN : 0))
    const frac = Math.min(1, this.thrusterFuel / need)
    this.thrusterFuel = Math.max(0, this.thrusterFuel - need)
    const ub = this.ub
    const mass = ub.mass
    if (main === 'boost') {
      // Rear bells: along the nose (the body's -Z), whatever the slope.
      const a = mass * cyberThrusterBoost.value * frac
      ub.addForce(this.thrustForce.set(-ub.r02 * a, -ub.r12 * a, -ub.r22 * a))
    } else if (main === 'lift') {
      // Belly nozzles: along the body's own up, so a tilted truck is pushed the way it leans.
      const a = mass * cyberThrusterAccel.value * frac
      ub.addForce(this.thrustForce.set(ub.r01 * a, ub.r11 * a, ub.r21 * a))
    }
    if (!near && (attitude || main === 'lift')) this.applyAttitude(dt, steerX, steerY, roll, frac)
    this.setThrust(main, main === 'attitude' ? 0.35 * frac : frac)
  }

  /**
   * Within a metre of standing height over the ground or a liquid's surface under it: afloat in
   * water or lava, or just off a bump, counts as on the ground. W there drives or paddles and
   * never pitches the nose under; attitude puffs are for real flight only.
   */
  private nearSurface(): boolean {
    const p = this.ub.pos
    const liquid = this.terrain.liquidHeightAt?.(p.x, p.z) ?? -Infinity
    const under = Math.max(this.terrain.heightAt(p.x, p.z), Number.isFinite(liquid) ? liquid : -Infinity)
    return p.y - under < this.restHeight() + 1
  }

  private setThrust(mode: CyberThrusterMode, level: number): void {
    this.thrusterMode = level > 0 ? mode : 'off'
    this.thrusterActive = level
    this.object.userData.thrusterLoad = level
  }

  /**
   * Rate-command attitude puffs: W/S pitch (W nose down), Q/E roll (E rolls right), A/D yaw with a
   * little bank into the turn. An axis with no input is damped toward still, so the truck holds
   * the attitude it was flown to.
   */
  private applyAttitude(dt: number, steerX: number, steerY: number, roll: number, gain: number): void {
    const ub = this.ub
    const auth = Math.max(0, cyberThrusterSteer.value)
    const av = ub.angvel
    // Body-local angular velocity (+X right, +Y up, +Z rear).
    const wx = av.x * ub.r00 + av.y * ub.r10 + av.z * ub.r20
    const wy = av.x * ub.r01 + av.y * ub.r11 + av.z * ub.r21
    const wz = av.x * ub.r02 + av.y * ub.r12 + av.z * ub.r22
    // Nose down is negative about +X; yaw right negative about +Y; roll right negative about +Z.
    const tx = -steerY * PITCH_RATE * auth
    const ty = -steerX * YAW_RATE * auth
    const tz = (-roll * ROLL_RATE - steerX * YAW_BANK) * auth
    const clampA = (v: number) => Math.max(-MAX_ALPHA, Math.min(MAX_ALPHA, v))
    const ax = clampA((tx - wx) * RATE_GAIN) * gain
    const ay = clampA((ty - wy) * RATE_GAIN) * gain
    const az = clampA((tz - wz) * RATE_GAIN) * gain
    this.thrustWorld.set(
      ub.r00 * ax + ub.r01 * ay + ub.r02 * az,
      ub.r10 * ax + ub.r11 * ay + ub.r12 * az,
      ub.r20 * ax + ub.r21 * ay + ub.r22 * az,
    )
    ub.addTorqueAcceleration(this.thrustWorld, dt)
  }

  /**
   * A heavy landing is soaked up, not handed back (issue 450: a Baja dropped onto Mars bounced
   * tens of metres into the air). After the body has come down faster than HARD_LANDING, its
   * upward speed for LANDING_WINDOW seconds is held to cyber.landingRebound of the impact speed by
   * a damping force, as a shock's hydraulic stop would. Ramps launch as before: they come with
   * no hard landing before them. Thrusters firing lift past it.
   */
  private limitLandingRebound(dt: number): void {
    const vy = this.ub.linvel.y
    if (vy < -HARD_LANDING) {
      this.impactSpeed = Math.max(this.impactSpeed, -vy)
      this.sinceImpact = 0
      return
    }
    this.sinceImpact += dt
    if (this.sinceImpact > LANDING_WINDOW) { this.impactSpeed = 0; return }
    if (this.thrusterMode === 'lift' || this.input.special && this.hasThrusters) return
    const cap = Math.max(MIN_REBOUND, this.impactSpeed * Math.max(0, cyberLandingRebound.value))
    if (vy > cap) {
      const mass = this.ub.mass
      this.ub.addForce(this.thrustForce.set(0, -mass * (vy - cap) / dt, 0))
    }
  }

  override teleport(position: THREE.Vector3, heading = 0): void {
    super.teleport(position, heading)
    this.thrusterFuel = 1
    this.airTime = 0
    this.impactSpeed = 0
    this.sinceImpact = Infinity
    this.parkedTime = 0
    this.solarDeploying = false
    this.setThrust('off', 0)
  }

  override update(dt: number, alpha: number): void {
    super.update(dt, alpha)
    if (this.zorbed || !this.hasThrusters) this.setThrust('off', 0)
    const skin = this.currentSkin as CyberSkin | null
    skin?.setThrusters?.(this.thrusterActive, this.thrusterMode, this.input.x, this.input.y, dt, this.terrain)
    const deploy = this.solarDeploy(dt)
    this.solarDeploying = deploy
    skin?.setSolar?.(deploy, dt)
  }

  /** Parked seconds banked before opening, and the previous drawn position. */
  parkedTime = 0
  private solarDeploying = false

  /** Current unfold progress of the Leviathan's 3x3 solar canopy, 0 stowed .. 1 deployed. */
  get solarFold(): number {
    return (this.currentSkin as CyberSkin | null)?.solarFold ?? (this.solarDeploying ? 1 : 0)
  }

  /** True while this Cyber Leviathan's solar canopy is actively deployed (past lift, wings opening). */
  get solarActive(): boolean {
    return this.config === CYBER_CONFIG.leviathan && this.solarDeploying && this.solarFold >= 0.35
  }
  private readonly lastPos = new THREE.Vector3(NaN, 0, 0)
  private sideCheckIn = 0
  private sidesClear = false
  private readonly sideRay = new RAPIER.Ray({ x: 0, y: 0, z: 0 }, { x: 1, y: 0, z: 0 })
  private readonly sideTmp = new THREE.Vector3()
  private readonly sideDir = new THREE.Vector3()

  /**
   * Whether the Leviathan's solar array should be out: the truck has stood still on its wheels for
   * cyber.solarDelay seconds, with no throttle, and both sides and the ground behind it are clear
   * for the array's reach. Once clear to deploy, brake-held precision creep keeps it open.
   * Speed is read from the drawn object's motion, so a remote truck folds the same way.
   */
  solarDeploy(dt: number): boolean {
    const on = this.config === CYBER_CONFIG.leviathan && cyberSolarArray.value >= 1
    const p = this.object.position
    const moved = Number.isNaN(this.lastPos.x) ? 0 : this.lastPos.distanceTo(p)
    this.lastPos.copy(p)
    const speed = dt > 0 ? moved / dt : Infinity
    const safe = this.wheelsGrounded > 0 && !this.zorbed && !this.inLiquid && this.thrusterActive === 0
    const neutral = Math.abs(this.input.y) < 0.05
    const still = speed < 0.3 && neutral
    const aligning = this.input.brakes && (this.creeping || neutral) &&
      buggyCreepSpeed.value > 0 && speed <= buggyCreepSpeed.value + 1 &&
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

  /**
   * Room for the array: rays straight out to each side at the deck's height from three points
   * along the cover, and straight back from three points across the tailgate, each past the
   * array's reach plus 0.3 m, find nothing (another vehicle, a rock, a wall), and the ground under
   * each tip is below it. The fore pages ride over the cab, so need nothing ahead.
   */
  private checkSides(): boolean {
    const cover = coverFrame(this.config === CYBER_CONFIG.leviathan)
    const span = solarReach(cover)
    const ground = this.config === CYBER_CONFIG.leviathan ? LEVIATHAN_SHAPE.ground : CYBER_SHAPE.ground
    const q = this.object.quaternion
    // One probe: a ray from a point on the body (its own frame) along a direction in that frame.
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
      // Behind the tailgate, across its width.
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
