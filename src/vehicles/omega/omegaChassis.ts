/**
 * The Omega's builds and its steering (issue 451), as plain numbers and pure functions so the
 * tests can hold them without a physics world.
 *
 * Four builds, announced through the shared configuration number (../configs.ts): the standard
 * truck, a lifted one on oversized knobbly tyres, one on four triangular track pods, and a
 * six-wheeler with a tandem rear. Every build steers all its wheels: the rears turn against
 * the fronts at low speed for a tight circle, and under crab steer (Q and E) every wheel turns
 * the same way, so the truck moves diagonally without turning.
 */
import type { VehicleKind } from '../index'
import { registerVehicleConfigs, type VehicleConfig } from '../configs'
import { axlePair, type WheelSpec } from '../MiraBuggy'
import { TRACK_POD_LIFT, TRACK_POD_MAX_STEER_DEG } from '../trackPod'
import { CRAB_FADE, CRAB_FAST, LEGACY_TURN_SHARE, steerRig, type SteerLimits } from '../chassis/SteeringRig'

/** The kind's name. */
export const OMEGA_KIND = 'omega' as const

/** Half the standard wheelbase: a WheelSpec's `axle` is a share of this (1 the front axle). */
export const OMEGA_HUB_Z = 1.6
/** Where the standard build's axles sit along the body, front first, metres (-Z is forward), synced to omega-*.glb v4. */
const FRONT_Z = -1.6, REAR_Z = 1.694, THIRD_Z = 2.784

/** What the wheels are. `tracks` are four triangular pods on the hubs, not wheels. */
export type OmegaRunningGear = 'road' | 'offroad' | 'tracks'

export interface OmegaBuild extends VehicleConfig {
  readonly gear: OmegaRunningGear
  readonly wheels: readonly WheelSpec[]
  /** A third axle and a longer cargo bay. */
  readonly is6x6: boolean
  /** Tyre size, as a multiple of the standard 0.47 m radius. For tracks, the pod's size. */
  readonly tyre: number
  /** Tyre width as a multiple of the standard, for the tyre marks and the drawn wheel. */
  readonly width: number
  /** Ride height above the standard build's, metres. */
  readonly lift: number
  /** How far each hub stands further out than the standard track, metres. */
  readonly outset: number
  /** Suspension travel from full droop to the bump stop, metres. */
  readonly travel: number
  /** Share of the grip setting this running gear gives. */
  readonly grip: number
  /** Share of the top speed setting it reaches. */
  readonly speed: number
  /** Weight as a multiple of the standard build's. */
  readonly weight: number
  /** Optional front steering angle cap (degrees) so wide/long track pods clear the body at full lock. */
  readonly maxSteerDeg?: number
  /** Optional rear steering angle cap (degrees) so 6x6 tandem wheels clear the shared rear well at full lock. */
  readonly maxRearSteerDeg?: number
  /**
   * The underside of the arch over the front and the rear wheels, body frame y, metres, as the
   * build's omega-*.glb is modelled (blender/omega_build.py's clearance audit). The hub never rides
   * so high the tyre meets it (chassis/WheelSuspension.ts fenderHubCap). Infinity: no arch (pods).
   */
  readonly archTop: readonly [number, number]
  /** Rays laid under each tyre (chassis/WheelSuspension.ts tyreProbe): 1, 3, 5 or 7. Pods keep their two. */
  readonly contactRays: number
}

const axle = (z: number) => -z / OMEGA_HUB_Z
const FOUR: readonly WheelSpec[] = [...axlePair(axle(FRONT_Z), true), ...axlePair(axle(REAR_Z), false)]
/** The tandem: the leading rear axle turns less than the trailing one, so both follow one circle. */
const SIX: readonly WheelSpec[] = [...axlePair(axle(FRONT_Z), true), ...axlePair(axle(REAR_Z), false, 0.55), ...axlePair(axle(THIRD_Z), false)]

/**
 * Arch undersides over each axle (see OmegaBuild.archTop): the highest a tyre's top may reach before it touches the
 * body, from blender/omega_build.py's clearance audit of the shipped omega-*.glb (9 December 2026): the mesh's own
 * rest hub, plus the upward travel the audit reports before its tyre touches, plus that tyre's radius. At the game's
 * stance and tyre sizes these leave every build its full bump; they bite only for a larger tyre setting.
 */
const ARCH_STOCK_F = -0.48 + 0.072 + 0.47, ARCH_STOCK_R = -0.48 + 0.114 + 0.47
const ARCH_BEHEMOTH_F = -0.66 + 0.099 + 0.6815, ARCH_BEHEMOTH_R = -0.66 + 0.106 + 0.6815
const ARCH_LEVIATHAN_F = -0.52 + 0.074 + 0.5076, ARCH_LEVIATHAN_R = -0.52 + 0.081 + 0.5076

export const OMEGA_BUILDS: readonly OmegaBuild[] = [
  { id: 0, name: 'Standard', about: 'Fastest top speed and sharpest turning: four driven, four steered wheels on road tyres.',
    gear: 'road', wheels: FOUR, is6x6: false, tyre: 1, width: 1, lift: 0.06, outset: 0.02, travel: 0.24, grip: 1, speed: 1, weight: 1, archTop: [ARCH_STOCK_F, ARCH_STOCK_R], contactRays: 5 },
  { id: 1, name: 'Behemoth', about: 'Lifted on oversized knobbly tyres: slightly lower top speed than Standard, built to conquer rough terrain.',
    gear: 'offroad', wheels: FOUR, is6x6: false, tyre: 1.45, width: 1.3, lift: 0.26, outset: 0.26, travel: 0.34, grip: 1.22, speed: 0.88, weight: 1.08, archTop: [ARCH_BEHEMOTH_F, ARCH_BEHEMOTH_R], contactRays: 7 },
  { id: 2, name: 'Tracks', labOnly: true, about: 'Four industrial rubber track pods with +/-15 deg 4-track steering, crab walk, and wall-climbing traction.',
    gear: 'tracks', wheels: FOUR, is6x6: false, tyre: 1.0, width: 1.0, lift: TRACK_POD_LIFT, outset: 0.04, travel: 0.28, grip: 1.4, speed: 0.6, weight: 1.12, maxSteerDeg: TRACK_POD_MAX_STEER_DEG, maxRearSteerDeg: TRACK_POD_MAX_STEER_DEG, archTop: [Infinity, Infinity], contactRays: 1 },
  { id: 3, name: 'Leviathan', about: 'A third axle under a longer bay: six driven wheels, tandem rear steering, wider turning circle, and all-terrain power.',
    gear: 'road', wheels: SIX, is6x6: true, tyre: 1.08, width: 1.05, lift: 0.10, outset: 0.06, travel: 0.26, grip: 1.08, speed: 0.90, weight: 1.18, maxSteerDeg: 25, maxRearSteerDeg: 11, archTop: [ARCH_LEVIATHAN_F, ARCH_LEVIATHAN_R], contactRays: 5 },
]

/** The four builds as registered (Tracks is marked labOnly for Solar Laboratory, #482). */
export const OMEGA_CONFIGS: readonly VehicleConfig[] = OMEGA_BUILDS.map(({ id, name, about, labOnly }) => ({ id, name, about, ...(labOnly ? { labOnly } : {}) }))
registerVehicleConfigs(OMEGA_KIND, OMEGA_CONFIGS)

/** The build for a configuration number; one the Omega does not offer is the standard truck. */
export function omegaBuild(config: number): OmegaBuild {
  return OMEGA_BUILDS.find(b => b.id === config) ?? OMEGA_BUILDS[0]
}

/** Where a wheel's hub sits along the body, metres (-Z is forward). */
export const wheelZ = (wheel: WheelSpec): number => -OMEGA_HUB_Z * wheel.axle

export interface OmegaSteerLimits { steerAngle: number; rearSteer: number; crabAngle: number; grip: number }
/** `front` and `rear` are each end's steering; `same` is crab steer, added to every wheel whole. */
export interface OmegaSteer { front: number; rear: number; same: number }

/** Speeds (m/s) over which the rear wheels stopped steering against the fronts on the first truck. */
export const LEGACY_REAR_FADE = [14, 30] as const
export { CRAB_FADE, CRAB_FAST }
const RIG: SteerLimits = { steerAngle: 0, rearSteer: 0, crabAngle: 0, grip: 0, turnShare: LEGACY_TURN_SHARE, floorDeg: 0, rearFadeFrom: LEGACY_REAR_FADE[0], rearFadeTo: LEGACY_REAR_FADE[1], airReach: 0 }

/**
 * The first truck's steering, on the shared rig (chassis/SteeringRig.ts steerRig) with its
 * original curve: kept for the tests and anything that wants the old feel. Omega.ts drives the
 * rig directly with the live settings (high-speed authority, rear fade, airborne reach).
 */
export function omegaSteering(steer: number, crab: number, speed: number, wheelbase: number, gravity: number, limits: OmegaSteerLimits, out: OmegaSteer): OmegaSteer {
  RIG.steerAngle = limits.steerAngle; RIG.rearSteer = limits.rearSteer; RIG.crabAngle = limits.crabAngle; RIG.grip = limits.grip
  return steerRig(steer, crab, speed, wheelbase, gravity, RIG, out)
}
