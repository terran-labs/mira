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

/** Kinds drawn in rock; the rest are coral, mushrooms, crystals, anemones, and chimneys with living glow. */
export const reefKindIsRock = (kind: number): boolean => kind === REEF_KIND.rockSpire || kind === REEF_KIND.boulderCluster

/**
 * Which light a kind carries (bioGlow.ts): rock has none, a mushroom glows from its gills, a
 * crystal or chimney from inside the stone, and every coral and anemone from its polyps.
 */
export type ReefFamily = 'rock' | 'polyp' | 'fungal' | 'mineral'
export const reefKindFamily = (kind: number): ReefFamily =>
  reefKindIsRock(kind) ? 'rock'
    : kind === REEF_KIND.seaMushroom ? 'fungal'
      : kind === REEF_KIND.crystalCluster || kind === REEF_KIND.hydroChimney ? 'mineral'
        : 'polyp'

export interface ReefPalette {
  rock: readonly [RGB, RGB, RGB]
  table: readonly [RGB, RGB, RGB, RGB] // stem, shelf, rim, dish
  stag: readonly [RGB, RGB, RGB]       // root, mid, tip
  tube: readonly [RGB, RGB, RGB]       // foot, crest, throat
  tubeBase: readonly [RGB, RGB]
  arch: readonly [RGB, RGB, RGB]       // rock, crust, crown
  fan: readonly [RGB, RGB, RGB]        // stem, web, tip
  brain: readonly [RGB, RGB]           // valley, crest
  mushroom: readonly [RGB, RGB, RGB, RGB] // stem, cap, rim, gill
  anemone: readonly [RGB, RGB, RGB]    // base, stalk, bulb
  crystal: readonly [RGB, RGB, RGB]    // rock, shaft, tip
  chimney: readonly [RGB, RGB, RGB]    // crust, collar, throat
}

const ARCHIPELAGO_PAL: ReefPalette = {
  rock: [rgb(0x1b2229), rgb(0x3b4854), rgb(0x6e838c)],
  table: [rgb(0x7a3428), rgb(0xff5e42), rgb(0xffcb74), rgb(0xd93c4e)],
  stag: [rgb(0x7c2d18), rgb(0xff6a2b), rgb(0xffe578)],
  tube: [rgb(0x5c1f74), rgb(0xff6be0), rgb(0x8a3dff)],
  tubeBase: [rgb(0x1b3740), rgb(0x2a666d)],
  arch: [rgb(0x323b46), rgb(0xb04e7a), rgb(0xff9470)],
  fan: [rgb(0x4e1e68), rgb(0xd938a8), rgb(0xffab4a)],
  brain: [rgb(0x264416), rgb(0xdcf252)],
  mushroom: [rgb(0x1e4a52), rgb(0x268896), rgb(0x58f4e8), rgb(0xff84c8)],
  anemone: [rgb(0x3d1c4a), rgb(0xe85a98), rgb(0x6effe8)],
  crystal: [rgb(0x223642), rgb(0x2aa8c8), rgb(0x9afff6)],
  chimney: [rgb(0x2a353e), rgb(0x5c7c88), rgb(0x4cf4e0)],
}

const MIRE_PAL: ReefPalette = {
  rock: [rgb(0x1b2216), rgb(0x344226), rgb(0x5a6e42)],
  table: [rgb(0x38244a), rgb(0x683892), rgb(0xb8ff4a), rgb(0x462c6e)],
  stag: [rgb(0x2c4220), rgb(0x58a842), rgb(0xc8ff64)],
  tube: [rgb(0x2b1b52), rgb(0x9a4eff), rgb(0x54ff9e)],
  tubeBase: [rgb(0x1d2b18), rgb(0x324b28)],
  arch: [rgb(0x252c1e), rgb(0x523b7a), rgb(0x8cf468)],
  fan: [rgb(0x3e1e5c), rgb(0xa84ae6), rgb(0x84ff6a)],
  brain: [rgb(0x1e2c14), rgb(0x8aff58)],
  mushroom: [rgb(0x2d2448), rgb(0x5e2c94), rgb(0xa4ff54), rgb(0x58ff9a)],
  anemone: [rgb(0x281e3c), rgb(0x9048d6), rgb(0x9eff5a)],
  crystal: [rgb(0x1f2a1d), rgb(0x548c62), rgb(0xb4ff78)],
  chimney: [rgb(0x232d1c), rgb(0x465c34), rgb(0x7eff5c)],
}

const ALPINE_PAL: ReefPalette = {
  rock: [rgb(0x222934), rgb(0x465466), rgb(0x7c90a4)],
  table: [rgb(0x203a4e), rgb(0x347ca2), rgb(0x7ef2ff), rgb(0x285a7a)],
  stag: [rgb(0x1e3c48), rgb(0x3696b4), rgb(0x92f8ff)],
  tube: [rgb(0x1e2c5c), rgb(0x4892ff), rgb(0x72ffe8)],
  tubeBase: [rgb(0x1c2c38), rgb(0x2c4c5e)],
  arch: [rgb(0x2a3544), rgb(0x3b6890), rgb(0x7ae2ff)],
  fan: [rgb(0x223258), rgb(0x4884d6), rgb(0x8cf8ff)],
  brain: [rgb(0x183440), rgb(0x58e4d8)],
  mushroom: [rgb(0x213646), rgb(0x2e648c), rgb(0x7cefff), rgb(0x4cf2b8)],
  anemone: [rgb(0x1c2c44), rgb(0x468ad8), rgb(0x9efeff)],
  crystal: [rgb(0x243442), rgb(0x3a94e0), rgb(0xb8faff)],
  chimney: [rgb(0x26323e), rgb(0x4a687c), rgb(0x64ecff)],
}

const BADLANDS_PAL: ReefPalette = {
  rock: [rgb(0x381d18), rgb(0x723224), rgb(0xb06244)],
  table: [rgb(0x66221c), rgb(0xd44e32), rgb(0xffb458), rgb(0x9c282a)],
  stag: [rgb(0x5e2418), rgb(0xe46834), rgb(0xffdb6e)],
  tube: [rgb(0x562428), rgb(0xe65c44), rgb(0x4ae8d2)],
  tubeBase: [rgb(0x38201b), rgb(0x5c362c)],
  arch: [rgb(0x4a241c), rgb(0xb44c34), rgb(0xffa65e)],
  fan: [rgb(0x5c1e2a), rgb(0xda4a48), rgb(0xffcf6a)],
  brain: [rgb(0x3c2214), rgb(0xffc04c)],
  mushroom: [rgb(0x48221e), rgb(0xb03c2c), rgb(0xffc45e), rgb(0x54f0d8)],
  anemone: [rgb(0x4a1d28), rgb(0xd84e58), rgb(0xffcf6a)],
  crystal: [rgb(0x3e2620), rgb(0xd4842c), rgb(0xffe06e)],
  chimney: [rgb(0x3c221a), rgb(0x88422c), rgb(0xff9a38)],
}

const DESERT_PAL: ReefPalette = {
  rock: [rgb(0x46301c), rgb(0x8a5e34), rgb(0xc89a64)],
  table: [rgb(0x6a4420), rgb(0x2e9a92), rgb(0xffe070), rgb(0xc8742a)],
  stag: [rgb(0x68421c), rgb(0xd48c32), rgb(0xffe880)],
  tube: [rgb(0x1f5256), rgb(0x40d8c8), rgb(0xffc454)],
  tubeBase: [rgb(0x383224), rgb(0x524c34)],
  arch: [rgb(0x543c24), rgb(0x2b8882), rgb(0xffd06a)],
  fan: [rgb(0x562e42), rgb(0xd87c4a), rgb(0x6cf6e0)],
  brain: [rgb(0x284a3e), rgb(0xf4d454)],
  mushroom: [rgb(0x4a3420), rgb(0x2e8280), rgb(0xffd466), rgb(0x68f8e6)],
  anemone: [rgb(0x4a2c24), rgb(0xe07842), rgb(0x74fce8)],
  crystal: [rgb(0x423624), rgb(0x34a89e), rgb(0x9effec)],
  chimney: [rgb(0x443222), rgb(0x7e5e3c), rgb(0xffc24a)],
}

const ICE_PAL: ReefPalette = {
  rock: [rgb(0x243444), rgb(0x526e84), rgb(0x9ab8cc)],
  table: ALPINE_PAL.table,
  stag: ALPINE_PAL.stag,
  tube: ALPINE_PAL.tube,
  tubeBase: [rgb(0x223646), rgb(0x3c5c74)],
  arch: ALPINE_PAL.arch,
  fan: ALPINE_PAL.fan,
  brain: ALPINE_PAL.brain,
  mushroom: ALPINE_PAL.mushroom,
  anemone: ALPINE_PAL.anemone,
  crystal: ALPINE_PAL.crystal,
  chimney: ALPINE_PAL.chimney,
}

const OBSIDIAN_PAL: ReefPalette = {
  rock: [rgb(0x12101a), rgb(0x262036), rgb(0x4a3e60)],
  table: [rgb(0x241634), rgb(0x8c287a), rgb(0xff64d4), rgb(0x42185c)],
  stag: [rgb(0x2a1430), rgb(0xc4369a), rgb(0x64f2ff)],
  tube: [rgb(0x221038), rgb(0xe048ff), rgb(0x58efff)],
  tubeBase: [rgb(0x161224), rgb(0x2a2040)],
  arch: [rgb(0x1a1524), rgb(0x7c2a78), rgb(0x5ceeff)],
  fan: [rgb(0x261238), rgb(0xd43cb2), rgb(0x70f8ff)],
  brain: [rgb(0x18142e), rgb(0xe664ff)],
  mushroom: [rgb(0x1e1632), rgb(0x6c2484), rgb(0xff6ad8), rgb(0x54f2ff)],
  anemone: [rgb(0x24122c), rgb(0xc8389c), rgb(0x64f4ff)],
  crystal: [rgb(0x181426), rgb(0x9c38d8), rgb(0xff84e8)],
  chimney: [rgb(0x181420), rgb(0x38284a), rgb(0xff5a2c)],
}

const REEF_PALETTES: readonly ReefPalette[] = [
  OBSIDIAN_PAL,     // 0 volcanic
  DESERT_PAL,       // 1 desert
  ALPINE_PAL,       // 2 alpine
  ARCHIPELAGO_PAL,  // 3 archipelago
  ICE_PAL,          // 4 ice
  OBSIDIAN_PAL,     // 5 obsidian
  BADLANDS_PAL,     // 6 badlands
  ALPINE_PAL,       // 7 moon
  MIRE_PAL,         // 8 swamp (Mire)
]

export function reefPaletteFor(look: number): ReefPalette {
  return REEF_PALETTES[Math.max(0, Math.min(8, Math.round(look)))] ?? ARCHIPELAGO_PAL
}
