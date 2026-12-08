/**
 * The Cyber truck (kind 'cyber', issue 450): a folded-steel pickup on oversized tyres, four-wheel
 * drive and four-wheel steering. It is the buggy's wheeled chassis code (MiraBuggy: ray
 * suspension, brush tyres, hub motors, liquid hull) on its own wheel layout and chassis, so
 * every fix to that code reaches both. What differs is here: a longer, heavier body, bigger
 * standard wheels, no wings, and its own tyre and suspension settings.
 *
 * In preview behind vehicles.newTrucks (src/vehicles/available.ts): on in beta, off in
 * production until the owner signs it off.
 */
import type * as THREE from 'three/webgpu'
import type { Game } from '../../core/Game'
import type { Terrain } from '../../world/Terrain'
import { MiraBuggy, axlePair, type ChassisSpec, type SkinFactory, type WheelSpec } from '../MiraBuggy'
import { registerVehicleConfigs } from '../configs'
import { cyberSuspensionLift, cyberTireScale } from './params'
import { CYBER_SHAPE, cyberHullPoints, levelRun } from './shape'

/** Front left, front right, rear left, rear right. */
export const CYBER_WHEELS: readonly WheelSpec[] = [...axlePair(1, true), ...axlePair(-1, false)]

const { ground, sill, stations, hub, wheelRadius } = CYBER_SHAPE
const nose = stations[0].z, tail = stations[stations.length - 1].z
const run = levelRun(CYBER_SHAPE)
/**
 * Twice the buggy's mass: about 3,100 kg against the buggy's 1,500, in the game's units. The
 * springs, tyres, motors and liquid forces all act in proportion to mass, so it rides and pulls
 * like the buggy and only its collisions and its inertia know the difference.
 */
const CYBER_MASS = 62

export const CYBER_CHASSIS: ChassisSpec = {
  mass: CYBER_MASS,
  wheelRadius,
  // The suspension's top mount, as high above the origin as the buggy's.
  wheel: { x: hub.x, y: 0.1, z: hub.z },
  hull: cyberHullPoints(CYBER_SHAPE),
  // Above the belt line is the cab and the vault's cover: the grippy roof that rolls it back over.
  hullCut: 0.3,
  // A slick plate just under the tub's level run, a little inside its edges.
  skid: { half: { x: sill[0] - 0.05, y: 0.12, z: (run.to - run.from) / 2 - 0.1 }, center: { x: 0, y: sill[1] - ground + 0.1, z: (run.from + run.to) / 2 } },
  float: { halfWidth: 1.2, halfLength: (tail - nose) / 2, low: sill[1] - ground, high: 0.2 },
  // The driver's eye: under the roof's slope, above the dash.
  rideHeight: 0.6,
  comZ: -0.1,
  standIn: { x: 2.3, y: 0.8, z: 5.6 },
  tyreSize: () => cyberTireScale.value,
  wings: false,
  lift: () => cyberSuspensionLift.value,
}

export class Cyber extends MiraBuggy {
  static override readonly WHEELS: readonly WheelSpec[] = CYBER_WHEELS
  static override readonly CHASSIS: ChassisSpec = CYBER_CHASSIS

  constructor(game: Game, terrain: Terrain, position: THREE.Vector3, heading = 0, skinFactory?: SkinFactory) {
    super(game, terrain, position, heading, 'cyber', skinFactory)
  }
}

registerVehicleConfigs('cyber', [
  { id: 0, name: 'Standard', about: 'Oversized all-terrain tyres, four-wheel drive and four-wheel steering.' },
])
