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
}

const REGISTRY = new Map<VehicleKind, readonly VehicleConfig[]>()

/** Declare a kind's configurations, the standard build (id 0) first. Called by the kind's own module. */
export function registerVehicleConfigs(kind: VehicleKind, configs: readonly VehicleConfig[]): void {
  if (!configs.length || configs[0].id !== 0) throw new Error(`${kind}: the first configuration must be the standard build, id 0`)
  if (new Set(configs.map(c => c.id)).size !== configs.length) throw new Error(`${kind}: configuration ids must be distinct`)
  for (const c of configs) if (cleanVehicleConfig(c.id) !== c.id) throw new Error(`${kind}: configuration id ${c.id} cannot be sent to the room`)
  REGISTRY.set(kind, configs)
}

/** The configurations a kind offers; empty for a kind with one build. */
export function vehicleConfigs(kind: VehicleKind): readonly VehicleConfig[] {
  return REGISTRY.get(kind) ?? []
}

/** The configuration to build for `kind` from an announced or saved number: one it offers, else the standard build. */
export function resolveVehicleConfig(kind: VehicleKind, raw: unknown): number {
  const id = cleanVehicleConfig(raw)
  return id !== 0 && vehicleConfigs(kind).some(c => c.id === id) ? id : 0
}
