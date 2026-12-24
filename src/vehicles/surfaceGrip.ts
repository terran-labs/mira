/**
 * Tyre grip by what the wheel is on: a multiplier on each tyre's friction limit, read at the
 * contact from `terrain.surfaceAt` (the same classification that draws tyre marks), so ice
 * slides, a wet shallow is a little slicker than the dry beach, and everything else is as tuned.
 */
import { defineParam, type Param } from '../../shared/params'
import { SURFACE_KINDS, type SurfaceKind } from '../world/terrain/surface'
import type { Terrain } from '../world/Terrain'

const P = { group: 'Surfaces', scope: 'world' as const, min: 0.05, max: 1.5, step: 0.05 }
/**
 * Ice is a frozen lake, not a skating rink: about a third of the grip, so it slides and
 * drifts wide but still answers the wheel. Every other surface is 1 until someone tunes it.
 */
const DEFAULTS: Partial<Record<SurfaceKind, number>> = { ice: 0.35 }
export const surfaceGrip = Object.fromEntries(SURFACE_KINDS.map((kind) => [kind, defineParam({
  ...P, id: `surface.grip.${kind}`, label: `Tyre grip on ${kind}`, default: DEFAULTS[kind] ?? 1,
})])) as Record<SurfaceKind, Param<number>>
/** Under shallow water the same ground grips this much less. */
export const wetGrip = defineParam({ ...P, id: 'surface.grip.wet', label: 'Tyre grip when wet', default: 0.85 })

/** Margin above water surface where a wheel contact still gets wet-tyre grip. */
const WET_CONTACT_MARGIN = 0.15

/**
 * The grip multiplier for a tyre touching the ground at (x, z), at height `y` where known: inside a
 * cave the floor is rock (terrain.groundAt, #724), and an elevated dry bridge/arch/deck above water
 * keeps dry grip rather than inheriting the underwater bed's wetness. 1 where nothing is known.
 */
export function gripAt(terrain: Terrain, x: number, z: number, y?: number): number {
  const groundAt = y !== undefined ? terrain.groundAt : undefined
  const surfaceAt = terrain.surfaceAt
  const kind = groundAt !== undefined ? groundAt.call(terrain, x, y!, z) : surfaceAt !== undefined ? surfaceAt.call(terrain, x, z) : undefined
  const raw = kind !== undefined ? surfaceGrip[kind]?.value : 1
  let g = Number.isFinite(raw) && raw > 0 ? raw : 1
  if (y !== undefined && terrain.gripScaleAt !== undefined) {
    const scale = terrain.gripScaleAt(x, y, z)
    if (Number.isFinite(scale) && scale > 0) g *= scale
  }
  const liquidKindAt = terrain.liquidKindAt
  if (liquidKindAt !== undefined && liquidKindAt.call(terrain, x, z) === 'water') {
    let wet = true
    if (y !== undefined && Number.isFinite(y) && typeof terrain.liquidHeightAt === 'function') {
      const waterY = terrain.liquidHeightAt(x, z, y)
      wet = Number.isFinite(waterY) && y <= waterY + WET_CONTACT_MARGIN
    }
    if (wet) {
      const w = wetGrip.value
      if (Number.isFinite(w) && w > 0) g *= w
    }
  }
  return g
}
