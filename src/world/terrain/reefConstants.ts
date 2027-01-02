/**
 * Lightweight reef kind constants, linear sRGB conversion, and seeded dice helper.
 * Extracted from `reefShapes.ts` so layout modules (`benthic.ts`, `sceneryCatalog.ts`,
 * `grottoSpecies.ts`, `grottoConstants.ts`) do not pull 77 KiB of reef mesh builders into boot.
 */
import { rng } from './noise'

export type RGB = readonly [number, number, number]

const toLinear = (c: number): number => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4)
/** An sRGB hex colour in the renderer's linear working space. */
export const rgb = (hex: number): RGB => [toLinear(((hex >> 16) & 255) / 255), toLinear(((hex >> 8) & 255) / 255), toLinear((hex & 255) / 255)]

export function dice(seed: number): { f: (lo: number, hi: number) => number; i: (lo: number, hi: number) => number; sign: () => number } {
  const next = rng(seed >>> 0)
  return {
    f: (lo, hi) => lo + (hi - lo) * next(),
    i: (lo, hi) => lo + Math.floor(next() * (hi - lo + 1)),
    sign: () => (next() < 0.5 ? -1 : 1),
  }
}

export const REEF_KIND = {
  rockSpire: 0,
  boulderCluster: 1,
  tableCoral: 2,
  staghornCoral: 3,
  tubeCoral: 4,
  coralArch: 5,
  fanCoral: 6,
  brainCoral: 7,
  seaMushroom: 8,
  anemoneCrown: 9,
  crystalCluster: 10,
  hydroChimney: 11,
} as const
export const REEF_KIND_COUNT = 12

/** Tallest point of each kind above the seabed, metres before scale. Layout keeps it under the sea. */
export const REEF_KIND_HEIGHT: readonly number[] = [10.2, 3.2, 3.4, 4.8, 4.6, 11.8, 3.9, 2.0, 4.6, 3.0, 5.8, 6.4]
