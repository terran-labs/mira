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
import { registerVehicleConfigs, resolveVehicleConfig } from '../configs'
import {
  CYBER_CONFIG, CYBER_REST_HEIGHT, LEVIATHAN_REST_HEIGHT,
  cyberPower, cyberSuspensionLift, cyberThrusterAccel, cyberThrusterBurn, cyberThrusterRecharge, cyberThrusterSteer, cyberTireScale, cyberTopSpeed,
  type CyberConfigId,
} from './params'
import { CYBER_SHAPE, LEVIATHAN_SHAPE, cyberHullPoints, cyberShapeFor, levelRun, type CyberShape } from './shape'
import { TRACK_POD_LIFT, TRACK_POD_MAX_STEER_DEG } from '../trackPod'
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

// Lowering the wheel mount ray origin from +0.10 to -0.06/-0.10 gives true lifted off-road
// wheel-well clearance while keeping spring rates taut; Baja gets race-tuned trophy-truck
// damping and extra clearance, Tracks gets dual-ray pod bridging + zero-clip outset + wall
// climbing, and Leviathan centers CoM over its 6-wheel axle centroid (+0.72) so all 6 wheels
// share weight evenly instead of skipping.
export const CYBER_CHASSIS: ChassisSpec = buildChassis(
  CYBER_SHAPE, CYBER_MASS, 0.34, 0.54, -0.08, 1.12, 0.24,
  { x: 2.26, y: 0.8, z: 5.64 }, 1, 1, 1.0, 1.0, CYBER_REST_HEIGHT,
  { wheelMountY: -0.06, liftOffset: 0, speedRideHeight: 0.32, comY: -0.18, rollRelief: 0.72, shockScale: 1.1, reboundScale: 1.1 },
)

export const CYBER_KNOBBY_CHASSIS: ChassisSpec = buildChassis(
  CYBER_SHAPE, CYBER_MASS, 0.34, 0.54, -0.06, 1.14, 0.24,
  { x: 2.38, y: 0.85, z: 5.95 }, 1.17, 1.18, 1.06, 0.92, CYBER_REST_HEIGHT,
  { wheelMountY: -0.10, wheelOutset: 0.14, liftOffset: 0.22, speedRideHeight: 0.44, comY: -0.20, rollRelief: 0.74, springScale: 0.88, shockScale: 1.45, reboundScale: 1.35, bumpScale: 1.6 },
)

export const CYBER_TRACKS_CHASSIS: ChassisSpec = buildChassis(
  CYBER_SHAPE, CYBER_MASS + 4, 0.34, 0.54, 0.0, 1.14, 0.24,
  { x: 2.30, y: 0.85, z: 5.70 }, 1.0, 1.35, 1.1, 0.78, CYBER_REST_HEIGHT,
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
  { x: 2.68, y: 0.95, z: 7.20 }, 1, 1.25, 1.12, 0.86, LEVIATHAN_REST_HEIGHT,
  { wheelMountY: -0.07, wheelOutset: 0.04, liftOffset: 0.04, speedRideHeight: 0.28, comY: -0.24, rollRelief: 0.76, springScale: 0.95, shockScale: 1.25, reboundScale: 1.20 },
)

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
      return { config, wheels: CYBER_WHEELS, chassis: CYBER_KNOBBY_CHASSIS, shape: cyberShapeFor(config), hasThrusters: true }
    case CYBER_CONFIG.tracks:
      return { config, wheels: CYBER_WHEELS, chassis: CYBER_TRACKS_CHASSIS, shape: cyberShapeFor(config), hasThrusters: true }
    case CYBER_CONFIG.leviathan:
      return { config, wheels: LEVIATHAN_WHEELS, chassis: LEVIATHAN_CHASSIS, shape: cyberShapeFor(config), hasThrusters: false }
    case CYBER_CONFIG.standard:
    default:
      return { config: CYBER_CONFIG.standard, wheels: CYBER_WHEELS, chassis: CYBER_CHASSIS, shape: cyberShapeFor(0), hasThrusters: true }
  }
}

export class Cyber extends MiraBuggy {
  static override readonly WHEELS: readonly WheelSpec[] = CYBER_WHEELS
  static override readonly CHASSIS: ChassisSpec = CYBER_CHASSIS

  /** Standard, Baja Knobby and Tracks carry cold-gas thrusters; Leviathan 6x6 does not. */
  readonly hasThrusters: boolean
  /** Cold-gas tank level, 0..1. Recharges automatically when not firing. */
  thrusterFuel = 1
  /** Current cold-gas output 0..1, for plumes, audio and HUD. */
  thrusterActive = 0
  /** Current thruster firing mode ('launch' on E, 'trim' on Q, 'off' idle). */
  thrusterMode: 'off' | 'launch' | 'trim' = 'off'
  private readonly thrustForce = new THREE.Vector3()
  private readonly thrustWorld = new THREE.Vector3()

  protected override get ownsQE(): boolean { return this.hasThrusters }
  /** True on Cyber Tracks: Space toggles 4-track diagonal crab walk while Q/E remain Cold-Gas Thrusters. */
  get hasCrabToggle(): boolean { return this.config === CYBER_CONFIG.tracks }
  /** Active 4-track diagonal crab walk state on Cyber Tracks. */
  get crabWalk(): boolean { return this.crabWalkActive }
  protected override get crabWalkActive(): boolean {
    return this.config === CYBER_CONFIG.tracks && this.input.special && !this.zorbed
  }
  protected override get freeRoll(): boolean {
    return this.hasThrusters && !this.zorbed && this.input.w < -0.15 && this.thrusterFuel > 0
  }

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
    // The ride camera sits at the driver's eye: in the left front seat, ahead of the pillar between the doors,
    // looking over the dash and the yoke. The buggy's default is the middle of the body at ride height, which
    // in this cabin is between the front seat backs, with the pillars' trim either side like a tunnel (seen in
    // a browser, 8 December 2026). Heights are over the ground, less the body's own; the Leviathan's cabin is
    // the same one made wider, taller and a little further forward (blender/cyber_build.py, `wide`, `tall`, `ys`).
    // Not a whole cockpit: from the seat the glass is left out (CyberSkin tags its panes) and everything else stays.
    this.object.userData.cockpit = false
    const six = build.config === CYBER_CONFIG.leviathan
    this.ridePosition.position.set(six ? -0.517 : -0.42, (six ? 1.466 : 1.28) - build.shape.ground, six ? 0.017 : -0.36)
    this.hasThrusters = build.hasThrusters
  }

  protected override applyExtraForces(dt: number, kinematic: boolean): void {
    if (!this.hasThrusters || this.zorbed) {
      this.thrusterActive = 0
      this.thrusterMode = 'off'
      this.object.userData.thrusterLoad = 0
      return
    }
    const wCmd = this.input.w
    const launch = wCmd > 0.15
    const trim = wCmd < -0.15
    if (kinematic) {
      this.thrusterMode = launch ? 'launch' : trim ? 'trim' : 'off'
      this.thrusterActive = launch ? 1 : trim ? 0.6 : 0
      this.object.userData.thrusterLoad = this.thrusterActive
      return
    }
    const burn = Math.max(0.2, cyberThrusterBurn.value)
    const ub = this.ub
    const mass = ub.mass
    const g = -ub.world.gravity.y
    const steerAuth = Math.max(0, cyberThrusterSteer.value)
    const steerX = THREE.MathUtils.clamp(this.input.x, -1, 1)
    const steerY = THREE.MathUtils.clamp(this.input.y, -1, 1)

    // Horizontal forward (-Z) and right (+X) in world space from the body's orientation.
    let fx = -ub.r02, fz = -ub.r22
    const fLen = Math.hypot(fx, fz)
    if (fLen > 1e-4) { fx /= fLen; fz /= fLen } else { fx = 0; fz = -1 }
    const rx = -fz, rz = fx

    if (launch) {
      if (this.thrusterFuel > 0) {
        const need = dt / burn
        const frac = Math.min(1, this.thrusterFuel / need)
        this.thrusterFuel = Math.max(0, this.thrusterFuel - need)
        this.thrusterMode = 'launch'
        this.thrusterActive = frac
        const tilt = 0.42 * steerAuth
        let tx = ub.r01 * 0.5 + (fx * steerY + rx * steerX * 0.7) * tilt
        let ty = Math.max(0.65, ub.r11 * 0.5 + 0.5)
        let tz = ub.r21 * 0.5 + (fz * steerY + rz * steerX * 0.7) * tilt
        const len = Math.hypot(tx, ty, tz)
        const fMag = (mass * cyberThrusterAccel.value * frac) / (len > 1e-4 ? len : 1)
        ub.addForce(this.thrustForce.set(tx * fMag, ty * fMag, tz * fMag))
        this.applyThrusterAttitude(dt, steerX, steerY, steerAuth, frac)
      } else {
        // Tank spent while E stays held: shut off cleanly instead of pulse-recharging in midair.
        this.thrusterMode = 'off'
        this.thrusterActive = 0
      }
    } else if (trim) {
      if (this.thrusterFuel > 0) {
        const need = (0.45 * dt) / burn
        const frac = Math.min(1, this.thrusterFuel / need)
        this.thrusterFuel = Math.max(0, this.thrusterFuel - need)
        this.thrusterMode = 'trim'
        this.thrusterActive = 0.6 * frac
        if (this.wheelsGrounded === 0) {
          // Airborne precision cushion / hover trim: damp sink rate and steer gently with WASD.
          const vy = ub.linvel.y
          const lift = g * 1.15 + THREE.MathUtils.clamp(-vy * 1.5, -4, 12)
          const horizY = steerY * 9 * steerAuth
          const horizX = steerX * 7 * steerAuth
          ub.addForce(this.thrustForce.set(
            mass * (fx * horizY + rx * horizX) * frac,
            mass * lift * frac,
            mass * (fz * horizY + rz * horizX) * frac,
          ))
          this.applyThrusterAttitude(dt, steerX, steerY, steerAuth, 0.7 * frac)
        } else {
          // Grounded cold-gas surge boost along the nose with gentle downforce.
          ub.addForce(this.thrustForce.set(mass * fx * 15 * frac, -mass * g * 0.25 * frac, mass * fz * 15 * frac))
        }
      } else {
        this.thrusterMode = 'off'
        this.thrusterActive = 0
      }
    } else {
      const recharge = Math.max(0.2, cyberThrusterRecharge.value)
      const rate = (this.wheelsGrounded > 0 ? 1 : 0.45) / recharge
      this.thrusterFuel = Math.min(1, this.thrusterFuel + dt * rate)
      this.thrusterMode = 'off'
      this.thrusterActive = 0
    }
    this.object.userData.thrusterLoad = this.thrusterActive
  }

  /** Keep the truck upright and smoothly responsive to WASD pitch/roll/yaw while thrusting. */
  private applyThrusterAttitude(dt: number, steerX: number, steerY: number, steerAuth: number, gain: number): void {
    const ub = this.ub
    // World up (0,1,0) expressed in body-local right-handed frame = row 1: (r10, r11, r12).
    // Positive curPitch means nose-down (tail up -> r12 > 0); positive curRoll means roll-left (right up -> r10 > 0).
    const curPitch = Math.atan2(ub.r12, Math.max(0.15, ub.r11))
    const curRoll = Math.atan2(ub.r10, Math.max(0.15, ub.r11))
    const targetPitch = steerY * 0.34 * steerAuth
    const targetRoll = -steerX * 0.28 * steerAuth
    const av = ub.angvel
    // Body-local angular velocity in our native right-handed frame (+X right, +Y up, +Z rear).
    const wx = av.x * ub.r00 + av.y * ub.r10 + av.z * ub.r20
    const wy = av.x * ub.r01 + av.y * ub.r11 + av.z * ub.r21
    const wz = av.x * ub.r02 + av.y * ub.r12 + av.z * ub.r22
    // Nose-down is negative rotation around +X; yaw-right is negative around +Y; roll-left is positive around +Z.
    const ax = (-(targetPitch - curPitch) * 14 - wx * 4.5) * gain
    const ay = (-steerX * 3.2 * steerAuth - wy * 2.4) * gain
    const az = ((targetRoll - curRoll) * 14 - wz * 4.5) * gain
    this.thrustWorld.set(
      ub.r00 * ax + ub.r01 * ay + ub.r02 * az,
      ub.r10 * ax + ub.r11 * ay + ub.r12 * az,
      ub.r20 * ax + ub.r21 * ay + ub.r22 * az,
    )
    ub.addTorqueAcceleration(this.thrustWorld, dt)
  }

  override teleport(position: THREE.Vector3, heading = 0): void {
    super.teleport(position, heading)
    this.thrusterFuel = 1
    this.thrusterActive = 0
    this.thrusterMode = 'off'
    this.object.userData.thrusterLoad = 0
  }

  override update(dt: number, alpha: number): void {
    super.update(dt, alpha)
    if (this.zorbed || !this.hasThrusters) {
      this.thrusterActive = 0
      this.thrusterMode = 'off'
      this.object.userData.thrusterLoad = 0
    }
    const skin = this.currentSkin as CyberSkin | null
    skin?.setThrusters?.(this.thrusterActive, this.thrusterMode, this.input.x, this.input.y, dt, this.terrain)
  }
}

registerVehicleConfigs('cyber', [
  { id: CYBER_CONFIG.standard, name: 'Standard', about: 'Oversized all-terrain tyres, four-wheel drive, four-wheel steering and cold-gas thrusters.' },
  { id: CYBER_CONFIG.knobby, name: 'Baja', about: 'Deeply-lugged off-road tyres on extra-clearance race-tuned Baja suspension, with cold-gas thrusters.' },
  { id: CYBER_CONFIG.tracks, name: 'Tracks', labOnly: true, about: 'Articulated industrial rubber-track pods with 4-track steering, Space crab walk, steep climbing and cold-gas thrusters.' },
  { id: CYBER_CONFIG.leviathan, name: 'Leviathan', about: 'Stretched six-wheel mega-chassis with tandem rear steering and heavy torque. Thrusters disabled.' },
])
