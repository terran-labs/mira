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
}

const axle = (z: number) => -z / OMEGA_HUB_Z
const FOUR: readonly WheelSpec[] = [...axlePair(axle(FRONT_Z), true), ...axlePair(axle(REAR_Z), false)]
/** The tandem: the leading rear axle turns less than the trailing one, so both follow one circle. */
const SIX: readonly WheelSpec[] = [...axlePair(axle(FRONT_Z), true), ...axlePair(axle(REAR_Z), false, 0.55), ...axlePair(axle(THIRD_Z), false)]

export const OMEGA_BUILDS: readonly OmegaBuild[] = [
  { id: 0, name: 'Stock', about: 'The standard truck: four driven, four steered wheels on road tyres.',
    gear: 'road', wheels: FOUR, is6x6: false, tyre: 1, width: 1, lift: 0.06, outset: 0.02, travel: 0.24, grip: 1, speed: 1, weight: 1 },
  { id: 1, name: 'Behemoth', about: 'Lifted, on oversized knobbly tyres: slower, and over anything.',
    gear: 'offroad', wheels: FOUR, is6x6: false, tyre: 1.45, width: 1.3, lift: 0.26, outset: 0.26, travel: 0.30, grip: 1.15, speed: 0.82, weight: 1.08 },
  { id: 2, name: 'Tracks', labOnly: true, about: 'Four industrial rubber track pods with +/-15 deg 4-track steering, crab walk, and wall-climbing traction.',
    gear: 'tracks', wheels: FOUR, is6x6: false, tyre: 1.0, width: 1.0, lift: TRACK_POD_LIFT, outset: 0.04, travel: 0.28, grip: 1.4, speed: 0.6, weight: 1.12, maxSteerDeg: TRACK_POD_MAX_STEER_DEG, maxRearSteerDeg: TRACK_POD_MAX_STEER_DEG },
  { id: 3, name: 'Leviathan', about: 'A third axle under a longer bay: six driven wheels, the rear pair steering in tandem.',
    gear: 'road', wheels: SIX, is6x6: true, tyre: 1.08, width: 1.05, lift: 0.10, outset: 0.06, travel: 0.26, grip: 1.05, speed: 0.92, weight: 1.18, maxRearSteerDeg: 17 },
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

const RAD = Math.PI / 180
const smooth = (x: number, a: number, b: number): number => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t) }
/** Speeds (m/s) over which the rear wheels stop steering against the fronts. */
const REAR_FADE = [14, 30] as const
/** Speeds over which crab steer eases to CRAB_FAST of its angle: at speed a small angle is already a lane change. */
const CRAB_FADE = [12, 30] as const
const CRAB_FAST = 0.3
/** Share of the tyres' grip a full steering input may ask for in a steady turn. */
const TURN_SHARE = 1.15

export interface OmegaSteerLimits { steerAngle: number; rearSteer: number; crabAngle: number; grip: number }
/** `front` and `rear` are each end's steering; `same` is crab steer, added to every wheel whole. */
export interface OmegaSteer { front: number; rear: number; same: number }

/**
 * The steering angle of each end, radians about +Y (positive turns the wheel to the left).
 *   steer  -1 left to 1 right
 *   crab   -1 left to 1 right: every wheel turns the same way
 *   speed  m/s over the ground
 * The fronts turn as far as `steerAngle` at walking pace, and less with speed: never further
 * than the angle whose steady turn would ask TURN_SHARE of the tyres' grip. The rears turn
 * against them, fading out by REAR_FADE. Crab steer is one angle for every wheel (a tandem
 * axle's share applies to its steering only), so with no steering all wheels are exactly in phase.
 */
export function omegaSteering(steer: number, crab: number, speed: number, wheelbase: number, gravity: number, limits: OmegaSteerLimits, out: OmegaSteer): OmegaSteer {
  const v = Math.abs(speed)
  const hold = v > 1 ? Math.atan(wheelbase * limits.grip * gravity * TURN_SHARE / (v * v)) : Math.PI / 2
  const front = Math.min(limits.steerAngle * RAD, hold)
  const rear = Math.min(limits.rearSteer * RAD, front) * (1 - smooth(v, REAR_FADE[0], REAR_FADE[1]))
  const same = -crab * limits.crabAngle * RAD * (1 - (1 - CRAB_FAST) * smooth(v, CRAB_FADE[0], CRAB_FADE[1]))
  out.front = -steer * front + 0
  out.rear = steer * rear + 0
  out.same = same + 0
  return out
}
