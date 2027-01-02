/**
 * Carry matching vehicle loadout/configuration names across vehicle switches (#544).
 *
 * When switching from vehicle A to vehicle B (e.g. Cyber Leviathan -> Omega), if vehicle B
 * offers a configuration with the same display name (case-insensitive, plus Stock/Standard/Rocketman
 * equivalence), select it automatically; otherwise fall back to vehicle B's saved or default build.
 */
import type { VehicleKind } from '../vehicles'
import { resolveVehicleConfig, vehicleConfigs, type VehicleConfigOptions } from '../vehicles/configs'

const BASE_NAMES = new Set(['stock', 'standard', 'rocketman'])
const normName = (name: string): string => name.trim().toLowerCase()

function canonicalVehicleKind(kind: VehicleKind | string): VehicleKind {
  return kind === 'buggy-syn3h' ? 'buggy' : (kind as VehicleKind)
}

/**
 * Resolve the target configuration id when switching from `(fromKind, fromConfig)` to `toKind`.
 * Preserves matching loadout names (e.g. Leviathan, Tracks, Stock/Standard/Rocketman) and falls back to
 * `savedToConfig` (or 0) when no match exists on the target vehicle.
 */
export function carryOverVehicleConfig(
  fromKind: VehicleKind | string,
  fromConfig: number,
  toKind: VehicleKind | string,
  savedToConfig: unknown,
  options?: VehicleConfigOptions,
): number {
  const srcKind = canonicalVehicleKind(fromKind)
  const dstKind = canonicalVehicleKind(toKind)
  const fallback = resolveVehicleConfig(dstKind, savedToConfig, options)
  if (srcKind === dstKind) return fallback

  const srcList = vehicleConfigs(srcKind, options)
  const dstList = vehicleConfigs(dstKind, options)
  if (!srcList.length || !dstList.length) return fallback

  const active = srcList.find((c) => c.id === fromConfig)
  if (!active) return fallback

  const want = normName(active.name)
  const exact = dstList.find((c) => normName(c.name) === want)
  if (exact) return exact.id

  if (BASE_NAMES.has(want)) {
    const base = dstList.find((c) => BASE_NAMES.has(normName(c.name)))
    if (base) return base.id
  }

  return fallback
}
