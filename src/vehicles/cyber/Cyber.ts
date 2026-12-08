/**
 * The Cyber truck (kind 'cyber', issue 450): a folded-steel pickup on oversized tyres, four-wheel
 * drive and four-wheel steering, with four live configurations:
 *   0  Standard     Oversized all-terrain tyres, 4x4, 4WS, cold-gas thrusters
 *   1  Baja Knobby  Massive deeply-lugged knobby tyres + lifted long-travel Baja suspension, 4x4, thrusters
 *   2  Tracks       Articulated triangular rubber-track pods (podRock + animated treads), boosted grip, thrusters
 *   3  Leviathan    Stretched 6x6 mega-chassis with triple axle, tandem rear steer, heavy torque, NO thrusters
 *
 * Built on MiraBuggy's shared multi-axle chassis engine so every suspension, tyre and liquid
 * fix reaches both, and #451 (Omega) stacks straight on top.
 *
 * In preview behind vehicles.newTrucks (src/vehicles/available.ts): on in beta, off in
 * production until the owner signs it off.
 */
import type * as THREE from 'three/webgpu'
import type { Game } from '../../core/Game'
import type { Terrain } from '../../world/Terrain'
import { MiraBuggy, axlePair, type ChassisSpec, type SkinFactory, type WheelSpec } from '../MiraBuggy'
import { registerVehicleConfigs, resolveVehicleConfig } from '../configs'
import { CYBER_CONFIG, CYBER_REST_HEIGHT, LEVIATHAN_REST_HEIGHT, cyberSuspensionLift, cyberTireScale, type CyberConfigId } from './params'
import { CYBER_SHAPE, LEVIATHAN_SHAPE, cyberHullPoints, cyberShapeFor, levelRun, type CyberShape } from './shape'

/** 4x4 layout: front left, front right, rear left, rear right. */
export const CYBER_WHEELS: readonly WheelSpec[] = [...axlePair(1, true), ...axlePair(-1, false)]

/**
 * 6x6 Leviathan layout: front steering axle (+1), mid rear tandem (-0.48, 45% rear steer share),
 * and trailing rear tandem (-1.26, full rear steer share) so both rear axles track one circle.
 */
export const LEVIATHAN_WHEELS: readonly WheelSpec[] = [
  ...axlePair(1, true),
  ...axlePair(-0.48, false, 0.45),
  ...axlePair(-1.26, false, 1),
]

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
  liftOffset: number,
  gripScale: number,
  powerScale: number,
  restHeight: number,
): ChassisSpec {
  const { ground, sill, stations, hub, wheelRadius } = shape
  const nose = stations[0].z, tail = stations[stations.length - 1].z
  const run = levelRun(shape)
  return {
    mass,
    wheelRadius,
    wheel: { x: hub.x, y: 0.1, z: hub.z },
    hull: cyberHullPoints(shape),
    hullCut,
    skid: {
      half: { x: sill[0] - 0.05, y: 0.12, z: (run.to - run.from) / 2 - 0.1 },
      center: { x: 0, y: sill[1] - ground + 0.1, z: (run.from + run.to) / 2 },
    },
    float: { halfWidth: floatHalfWidth, halfLength: (tail - nose) / 2, low: sill[1] - ground, high: floatHigh },
    rideHeight,
    comZ,
    standIn,
    tyreSize: () => cyberTireScale.value * tyreScaleMul,
    wings: false,
    lift: () => cyberSuspensionLift.value + liftOffset,
    gripScale,
    powerScale,
    restHeight,
  }
}

/**
 * Twice the buggy's mass: about 3,100 kg against the buggy's 1,500, in the game's units (~1,200 hp
 * AWD electric torque). Leviathan scales mass to 105 (~5,250 kg) with extra torque to match.
 */
const CYBER_MASS = 62
const LEVIATHAN_MASS = 105

export const CYBER_CHASSIS: ChassisSpec = buildChassis(
  CYBER_SHAPE, CYBER_MASS, 0.3, 0.6, -0.1, 1.2, 0.2,
  { x: 2.3, y: 0.8, z: 5.6 }, 1, 0, 1, 1.05, CYBER_REST_HEIGHT,
)

export const CYBER_KNOBBY_CHASSIS: ChassisSpec = buildChassis(
  CYBER_SHAPE, CYBER_MASS, 0.3, 0.6, -0.1, 1.2, 0.2,
  { x: 2.3, y: 0.8, z: 5.6 }, 1.28, 0.24, 1.15, 1.12, CYBER_REST_HEIGHT,
)

export const CYBER_TRACKS_CHASSIS: ChassisSpec = buildChassis(
  CYBER_SHAPE, CYBER_MASS + 4, 0.3, 0.6, -0.1, 1.2, 0.2,
  { x: 2.3, y: 0.8, z: 5.6 }, 1.04, 0.08, 1.45, 1.15, CYBER_REST_HEIGHT,
)

export const LEVIATHAN_CHASSIS: ChassisSpec = buildChassis(
  LEVIATHAN_SHAPE, LEVIATHAN_MASS, 0.42, 0.78, 0.12, 1.42, 0.3,
  { x: 2.8, y: 1.0, z: 7.2 }, 1, 0, 1.25, 1.4, LEVIATHAN_REST_HEIGHT,
)

export interface CyberConfigBuild {
  readonly config: CyberConfigId
  readonly wheels: readonly WheelSpec[]
  readonly chassis: ChassisSpec
  readonly shape: CyberShape
  readonly hasThrusters: boolean
}

export function cyberBuildFor(rawConfig: number): CyberConfigBuild {
  const config = resolveVehicleConfig('cyber', rawConfig) as CyberConfigId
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
    this.hasThrusters = build.hasThrusters
  }
}

registerVehicleConfigs('cyber', [
  { id: CYBER_CONFIG.standard, name: 'Standard', about: 'Oversized all-terrain tyres, four-wheel drive, four-wheel steering and cold-gas thrusters.' },
  { id: CYBER_CONFIG.knobby, name: 'Baja Knobby', about: 'Deeply-lugged off-road tyres on lifted long-travel suspension, with cold-gas thrusters.' },
  { id: CYBER_CONFIG.tracks, name: 'Tracks', about: 'Articulated triangular rubber-track pods for snow, sand and steep climbs, with cold-gas thrusters.' },
  { id: CYBER_CONFIG.leviathan, name: 'Leviathan', about: 'Stretched six-wheel mega-chassis with tandem rear steering and heavy torque. Thrusters disabled.' },
])
