/**
 * Vehicle configurations (issue 450): a vehicle kind may come in several builds, chosen live by
 * its driver: other tyres, tracks, a longer chassis. A configuration is a small whole number,
 * 0 being the kind's standard build, so a kind with no entry here has exactly one.
 *
 * The number travels with the player's profile (`vcfg` on hello, profile and PlayerInfo in
 * shared/protocol.ts), never in the 68-byte state packet. The room only checks that it is a
 * small whole number (protocol.ts cleanVehicleConfig): it does not know which kinds have which
 * builds, so a new configuration needs no room change. Each client resolves the number here,
 * and one this build does not know is drawn as the standard build.
 */
import type { VehicleKind } from './index'
import { cleanVehicleConfig } from '../../shared/protocol'

export interface VehicleConfig {
  /** The number announced to the room. 0 is the standard build. */
  readonly id: number
  /** Shown in the Game card's configuration picker. */
  readonly name: string
  /** One line for the picker's tip. */
  readonly about?: string
  /** When true (#482), hidden from in-game selectors and available only in the Solar Laboratory (?forge=). */
  readonly labOnly?: boolean
}

export interface VehicleConfigOptions {
  /** Include Solar Laboratory-only configurations (e.g. Tracks on Cyber and Omega). Defaults to false. */
  readonly includeLabOnly?: boolean
}

/** Fallback list of lab-only config ids so storage sanitization stays safe even before vehicle modules register. */
const LAB_ONLY_IDS: Readonly<Record<string, readonly number[]>> = {
  cyber: [2],
  omega: [2],
}

const EMPTY_CONFIGS: readonly VehicleConfig[] = []
const REGISTRY = new Map<VehicleKind, readonly VehicleConfig[]>()
const IN_GAME_REGISTRY = new Map<VehicleKind, readonly VehicleConfig[]>()

/** Declare a kind's configurations, the standard build (id 0) first. Called by the kind's own module. */
export function registerVehicleConfigs(kind: VehicleKind, configs: readonly VehicleConfig[]): void {
  if (!configs.length || configs[0].id !== 0) throw new Error(`${kind}: the first configuration must be the standard build, id 0`)
  if (new Set(configs.map(c => c.id)).size !== configs.length) throw new Error(`${kind}: configuration ids must be distinct`)
  for (const c of configs) if (cleanVehicleConfig(c.id) !== c.id) throw new Error(`${kind}: configuration id ${c.id} cannot be sent to the room`)
  REGISTRY.set(kind, configs)
  IN_GAME_REGISTRY.set(kind, configs.filter(c => !c.labOnly))
}

/** The configurations a kind offers (in-game by default; pass `{ includeLabOnly: true }` for Solar Laboratory). */
export function vehicleConfigs(kind: VehicleKind, options?: VehicleConfigOptions): readonly VehicleConfig[] {
  const list = options?.includeLabOnly ? REGISTRY.get(kind) : IN_GAME_REGISTRY.get(kind)
  return list ?? EMPTY_CONFIGS
}

/** The configuration to build for `kind` from an announced or saved number: one it offers, else the standard build. */
export function resolveVehicleConfig(kind: VehicleKind, raw: unknown, options?: VehicleConfigOptions): number {
  const id = cleanVehicleConfig(raw)
  return id !== 0 && vehicleConfigs(kind, options).some(c => c.id === id) ? id : 0
}

/** Sanitize a persisted/in-game config id for `kind`, coercing lab-only configs (such as Tracks = 2) back to 0. */
export function sanitizeInGameConfig(kind: string, raw: unknown): number {
  const id = cleanVehicleConfig(raw)
  if (id === 0) return 0
  if (REGISTRY.has(kind as VehicleKind)) return resolveVehicleConfig(kind as VehicleKind, id)
  return LAB_ONLY_IDS[kind]?.includes(id) ? 0 : id
}

// Pre-register Cyber and Omega configurations so pickers and storage resolution work before
// those lazy vehicle chunks are downloaded. Their own modules still call registerVehicleConfigs
// with the exact same metadata when loaded.
registerVehicleConfigs('cyber', [
  { id: 0, name: 'Standard', about: 'Fastest top speed and sharpest turning: oversized all-terrain tyres, 4WS, and cold-gas thrusters.' },
  { id: 1, name: 'Behemoth', about: 'Deeply-lugged oversized off-road tyres on long-travel suspension: slightly lower top speed, built to climb anything.' },
  { id: 2, name: 'Tracks', labOnly: true, about: 'Articulated industrial rubber-track pods with 4-track steering, Q or E crab walk, and steep wall climbing.' },
  { id: 3, name: 'Leviathan', about: 'Stretched six-wheel mega-chassis with tandem rear steering, wider turning circle, heavy torque, and deployable solar canopy.' },
])

registerVehicleConfigs('omega', [
  { id: 0, name: 'Standard', about: 'Fastest top speed and sharpest turning: four driven, four steered wheels on road tyres.' },
  { id: 1, name: 'Behemoth', about: 'Lifted on oversized knobbly tyres: slightly lower top speed than Standard, built to conquer rough terrain.' },
  { id: 2, name: 'Tracks', labOnly: true, about: 'Four industrial rubber track pods with +/-15 deg 4-track steering, crab walk, and wall-climbing traction.' },
  { id: 3, name: 'Leviathan', about: 'A third axle under a longer bay: six driven wheels, tandem rear steering, wider turning circle, and all-terrain power.' },
])
