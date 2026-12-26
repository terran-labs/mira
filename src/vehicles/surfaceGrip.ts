/**
 * Tyre grip by what the wheel is on: a multiplier on each tyre's friction limit, read at the
 * contact from `terrain.surfaceAt` (the same classification that draws tyre marks), so ice
 * slides, a wet shallow is a little slicker than the dry beach, and everything else is as tuned.
 */
import { defineParam, surfaceIceGrip, surfaceSeaIceGrip, type Param } from '../../shared/params'
import { SURFACE_KINDS, type SurfaceKind } from '../world/terrain/surface'
import type { Terrain } from '../world/Terrain'

const P = { group: 'Surfaces', scope: 'world' as const, min: 0.05, max: 1.5, step: 0.05 }
/**
 * Ice (Glacial snowy/opaline land terrain and frozen inland lakes) slides more than dry ground
 * while remaining responsive and climbable (`surface.grip.ice = 0.55`, #1277). Floating sea-ice
 * sheets use `surface.grip.seaIce` (0.90) so vehicles stay planted for braking, cornering, and
 * "push off the glacier". Every other surface is 1 until someone tunes it.
 */
const DEFAULTS: Partial<Record<SurfaceKind, number>> = { ice: surfaceIceGrip.def.default }
export const surfaceGrip = Object.fromEntries(SURFACE_KINDS.map((kind) => [kind, defineParam({
  ...P, id: `surface.grip.${kind}`, label: `Tyre grip on ${kind}`, default: DEFAULTS[kind] ?? 1,
})])) as Record<SurfaceKind, Param<number>>
/** Tyre grip on floating sea-ice sheets and glacier floes (#1277). */
export const seaIceGrip = surfaceSeaIceGrip
/** Under shallow water the same ground grips this much less. */
export const wetGrip = defineParam({ ...P, id: 'surface.grip.wet', label: 'Tyre grip when wet', default: 0.85 })

/** Margin above water surface where a wheel contact still gets wet-tyre grip. */
const WET_CONTACT_MARGIN = 0.15

/**
 * The grip multiplier for a tyre touching the ground at (x, z), at height `y` where known: inside a
 * cave the floor is rock (terrain.groundAt, #724), a floating sea-ice sheet uses `surface.grip.seaIce`
 * (#1277) and so does a slab adrift, which sheds that grip as it tips (#1019), and an elevated dry bridge/arch/deck above water keeps dry grip rather than inheriting the
 * underwater bed's wetness. 1 where nothing is known.
 */
export function gripAt(terrain: Terrain, x: number, z: number, y?: number): number {
  // Asked here and not inside isSeaIceAt, which also places Search's marks: those must not follow a slab.
  const slab = y !== undefined && terrain.slabGripAt !== undefined ? terrain.slabGripAt(x, y, z) : 0
  const onSlab = Number.isFinite(slab) && slab > 0
  const onSeaIce = onSlab || (terrain.isSeaIceAt !== undefined && terrain.isSeaIceAt(x, z, y))
  let raw: number | undefined
  if (onSeaIce) {
    raw = seaIceGrip.value
  } else {
    const groundAt = y !== undefined ? terrain.groundAt : undefined
    const surfaceAt = terrain.surfaceAt
    const kind = groundAt !== undefined ? groundAt.call(terrain, x, y!, z) : surfaceAt !== undefined ? surfaceAt.call(terrain, x, z) : undefined
    raw = kind !== undefined ? surfaceGrip[kind]?.value : 1
  }
  let g = Number.isFinite(raw) && raw > 0 ? raw : 1
  if (onSlab) g *= slab
  const liquidKindAt = terrain.liquidKindAt
  if (liquidKindAt !== undefined && liquidKindAt.call(terrain, x, z) === 'water') {
    let wet = true
    if (y !== undefined && Number.isFinite(y) && typeof terrain.liquidHeightAt === 'function') {
      const waterY = terrain.liquidHeightAt(x, z)
      wet = Number.isFinite(waterY) && y <= waterY + WET_CONTACT_MARGIN
    }
    if (wet) {
      const w = wetGrip.value
      if (Number.isFinite(w) && w > 0) g *= w
    }
  }
  return g
}
