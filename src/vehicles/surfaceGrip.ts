/**
 * Tyre grip by what the wheel is on: a multiplier on each tyre's friction limit, read at the
 * contact from `terrain.surfaceAt` (the same classification that draws tyre marks), so ice
 * slides, a wet shallow is a little slicker than the dry beach, and everything else is as tuned.
 */
import { defineParam, surfaceIceGrip, surfaceIceSlabGrip, surfaceSeaIceGrip, type Param } from '../../shared/params'
import { SURFACE_KINDS, type SurfaceKind } from '../world/terrain/surface'
import type { Terrain } from '../world/Terrain'

const P = { group: 'Surfaces', scope: 'world' as const, min: 0.05, max: 1.5, step: 0.05 }
/** Land ice includes Glacial snow and frozen lakes. Sea ice and floating slabs have their own controls. */
const DEFAULTS: Partial<Record<SurfaceKind, number>> = { ice: surfaceIceGrip.def.default }
export const surfaceGrip = Object.fromEntries(SURFACE_KINDS.map((kind) => [kind, defineParam({
  ...P, id: `surface.grip.${kind}`, label: `Tyre grip on ${kind}`, default: DEFAULTS[kind] ?? 1,
})])) as Record<SurfaceKind, Param<number>>
/** Tyre grip on the frozen sea. */
export const seaIceGrip = surfaceSeaIceGrip
/** Under shallow water the same ground grips this much less. */
export const wetGrip = defineParam({ ...P, id: 'surface.grip.wet', label: 'Tyre grip when wet', default: 0.85 })

/** Margin above water surface where a wheel contact still gets wet-tyre grip. */
const WET_CONTACT_MARGIN = 0.15

/** Read the surface at tyre height so decks and cave floors keep their own grip. */
export function gripAt(terrain: Terrain, x: number, z: number, y?: number): number {
  // Asked here and not inside isSeaIceAt, which also places Search's marks: those must not follow a slab.
  const slab = y !== undefined && terrain.slabGripAt !== undefined ? terrain.slabGripAt(x, y, z) : 0
  // Water below a slab can be within the wet margin even when the tyre is on solid ice.
  if (Number.isFinite(slab) && slab > 0) return surfaceIceSlabGrip.value * slab
  let raw: number | undefined
  let underSheet = false
  if (terrain.isSeaIceAt?.(x, z, y)) {
    raw = seaIceGrip.value
  } else {
    const groundAt = y !== undefined ? terrain.groundAt : undefined
    const surfaceAt = terrain.surfaceAt
    const kind = groundAt !== undefined ? groundAt.call(terrain, x, y!, z) : surfaceAt !== undefined ? surfaceAt.call(terrain, x, z) : undefined
    raw = kind !== undefined ? surfaceGrip[kind]?.value : 1
    // Surface queries hide water under an intact sheet. Only the submerged bed gets wet.
    underSheet = (kind === 'sand' || kind === 'rock') && y !== undefined && y < (terrain.iceSurfaceLevel ?? -Infinity)
  }
  let g = Number.isFinite(raw) && raw > 0 ? raw : 1
  const liquid = terrain.liquidKindAt?.(x, z)
  let wet = underSheet && liquid === null
  if (liquid === 'water') {
    wet = true
    if (y !== undefined && Number.isFinite(y) && typeof terrain.liquidHeightAt === 'function') {
      const waterY = terrain.liquidHeightAt(x, z, y)
      wet = Number.isFinite(waterY) && y <= waterY + WET_CONTACT_MARGIN
    }
  }
  if (wet) {
    const w = wetGrip.value
    if (Number.isFinite(w) && w > 0) g *= w
  }
  return g
}
