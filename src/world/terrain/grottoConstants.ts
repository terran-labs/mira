/**
 * Lightweight grotto proportion constants and stem radius/neck queries.
 * Extracted from `grottoShapes.ts` so `grottoLayout.ts` does not pull mesh builders
 * or `reefShapes.ts` into the startup boot bundle.
 */
import { hash2 } from './noise'
import { dice } from './reefConstants'

export const GROTTO_STYLES = 3
export const GROTTO_VARIANTS = 3
export const GROTTO_HEIGHT = 3
export const GROTTO_SUNK = 0.7
export const GROTTO_LODS = 4

export const GROTTO_BUILD: readonly { cap: number; stem: number; high: number; lip: number; under: number; fill: number }[] = [
  { cap: 1.6, stem: 0.3, high: 0.68, lip: 0.075, under: 0.2, fill: 1 },
  { cap: 0.8, stem: 0.2, high: 1.55, lip: 0.07, under: 0.55, fill: 0.72 },
  { cap: 2.25, stem: 0.42, high: 0.3, lip: 0.05, under: 0.07, fill: 0.62 },
]

const BUILDS: readonly { cap: number; high: number; stem: number; wave: number }[] = [
  { cap: 1.12, high: 0.84, stem: 1.14, wave: 1.5 },
  { cap: 1, high: 1, stem: 1, wave: 1 },
  { cap: 0.87, high: 1.2, stem: 0.86, wave: 0.55 },
]

export function grottoProportions(style: number, variant: number, seed: number) {
  const s = Math.max(0, Math.min(GROTTO_STYLES - 1, style | 0))
  const d = dice(hash2(s * 17 + (variant | 0), 131, seed >>> 0)), B = GROTTO_BUILD[s]
  const V = BUILDS[(((variant | 0) + (seed >>> 0)) % BUILDS.length + BUILDS.length) % BUILDS.length]
  const capR = B.cap * V.cap * d.f(0.95, 1.05), stemR = B.stem * V.stem * d.f(0.94, 1.06)
  const capHigh = B.high * V.high * capR
  return { s, B, V, d, capR, stemR, capHigh, neckHeight: GROTTO_HEIGHT - capHigh * 0.9 }
}

export function grottoStemRadius(style: number, variant: number, seed: number): number {
  return grottoProportions(style, variant, seed).stemR
}

export function grottoNeckHeight(style: number, variant: number, seed: number): number {
  return grottoProportions(style, variant, seed).neckHeight
}
