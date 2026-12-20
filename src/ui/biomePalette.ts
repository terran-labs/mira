/**
 * Applies a world's lobby-banner biome palette (`--world-land`, `--world-sea`, `--world-air`,
 * and `data-world-biome`) to a shell element so every in-world modal shares the exact same
 * biome-tinted glass, iridescent border, and atmosphere accents as the lobby's BiomeBanner (#774).
 */
import { planetCardById } from '../world/planetFacts'
import { planetById } from '../world/planets'
import { atmosphereTint } from './galaxy/BiomeBanner'

export interface BiomePaletteTokens {
  readonly recipe: string
  readonly land: string
  readonly sea: string
  readonly air?: string
}

const DEFAULT_LAND = '#8fb4c8'
const DEFAULT_SEA = '#58ecd8'

const toHex = (value: number): string => `#${(value & 0xffffff).toString(16).padStart(6, '0')}`

/** Resolve the biome palette tokens for a recipe id, matching BiomeBanner.ts. */
export function biomePaletteFor(recipe: string): BiomePaletteTokens {
  const swatch = planetCardById(recipe)?.swatch ?? planetById(recipe)?.swatch
  const land = swatch ? toHex(swatch[0]) : DEFAULT_LAND
  const sea = swatch ? toHex(swatch[1]) : DEFAULT_SEA
  const air = atmosphereTint(recipe)
  return air ? { recipe, land, sea, air } : { recipe, land, sea }
}

/** Stamp a world's biome tokens onto the shell root for in-world modals (biome-modals.css). */
export function applyWorldBiomePalette(target: HTMLElement | null | undefined, recipe: string): BiomePaletteTokens {
  const tokens = biomePaletteFor(recipe)
  if (target?.dataset) target.dataset.worldBiome = recipe
  if (target?.style) {
    target.style.setProperty('--world-land', tokens.land)
    target.style.setProperty('--world-sea', tokens.sea)
    if (tokens.air) target.style.setProperty('--world-air', tokens.air)
    else target.style.removeProperty('--world-air')
  }
  return tokens
}
