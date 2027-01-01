import { biomeCanonForLook } from '../biomeCanon'
import type { TerrainData } from './generate'
import type { LavaFeatures } from './lava'
import { KIND_VOLCANIC } from './settings'

/** Inventory for covered shader preparation, never a test for what touches a wheel. */
export function hasInland(data: TerrainData, kind: InlandLiquid): boolean {
  const fallback = defaultLiquid(data.settings)
  const matches = (body: LiquidSample) => (body.liquid ?? fallback) === kind
  const { lake, pools, rivers } = data.lava
  return !!(lake && matches(lake)) || pools.some(matches) || rivers.some(r => matches(r) || !!r.source && matches(r.source))
    || !!data.caves?.some(c => c.poolRadius > 0 && (c.liquid ?? (c.hot ? 'lava' : 'water')) === kind)
    || !!data.caverns?.some(c => (kind === 'lava' ? c.magmaPool : c.mineralPool) || c.pools?.some(matches))
}

export type InlandLiquid = 'water' | 'lava'
export interface LiquidSample { liquid?: InlandLiquid }

/** Old saves have no tag. New player ponds keep this same default. */
export function defaultLiquid(settings: { kind: number; look?: number; dry?: number }): InlandLiquid {
  return settings.kind === KIND_VOLCANIC && !settings.dry && (settings.look === undefined || biomeCanonForLook(settings.look)?.liquids.moltenInland) ? 'lava' : 'water'
}

/** Called at generation, including stripped-down worlds built for the globe. */
export function tagInland(lava: LavaFeatures, liquid: InlandLiquid): void {
  if (lava.lake) lava.lake.liquid ??= liquid
  for (const p of lava.pools) p.liquid ??= liquid
  for (const r of lava.rivers) {
    r.liquid ??= liquid
    if (r.source) r.source.liquid ??= r.liquid
    r.pool.liquid ??= r.liquid
  }
}
