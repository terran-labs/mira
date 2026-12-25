/**
 * The mushroom species a world's grottos are drawn from (#283; the owner, 4 December 2026:
 * "Seeing the same colors of mushroom clumps in multiple grotto locations is more boring than
 * seeing no mushrooms at all").
 *
 * A grotto is one species: its own paint for the stalk, the dome, the rim and the gills, its
 * own light after dark, its own marking on the dome and its own build (stouter or taller than
 * the shape as modelled). Eight of them, earthy and grounded rather than neon, each graded
 * toward the planet it grows on so a stand belongs to its world.
 *
 * Nothing here is geometry or a material. A species reaches the screen as a handful of
 * numbers a stand hands the one grotto material (`Grottos.ts`), so eight species cost no
 * shader, no pipeline and no mesh the game did not already have.
 */
import { hash2 } from './noise'
import { rgb, type RGB } from './reefShapes'

/** How a dome is marked. Each is a strength 0..1 the material mixes in; a species may carry two. */
export interface GrottoMarking {
  /** Broad pale warts, a hand across. */
  spots: number
  /** Concentric growth rings from the crown out. */
  bands: number
  /** Radial ribs from the crown to the rim. */
  ribs: number
  /** Fine pale freckles. With the rest at 0 and this low, the dome is smooth and velvety. */
  speckle: number
}

export interface GrottoSpecies {
  name: string
  stem: RGB
  cap: RGB
  rim: RGB
  gill: RGB
  /** The colour of the light after dark. */
  glow: RGB
  /** The colour of the marking. */
  mark: RGB
  marking: GrottoMarking
  /** Rings a metre of the dome's radius, and ribs round it. */
  bandRate: number
  ribCount: number
  /** The build: how much wider and how much taller than the shape as modelled. */
  girth: number
  tall: number
}

export const GROTTO_SPECIES: readonly GrottoSpecies[] = [
  {
    name: 'Emberhood', // terracotta under amber cream, warted like a fly agaric
    stem: rgb(0xb8a682), cap: rgb(0xa8532f), rim: rgb(0xe8c48a), gill: rgb(0xc99a62), glow: rgb(0xffb45a), mark: rgb(0xf2e2c0),
    marking: { spots: 1, bands: 0, ribs: 0, speckle: 0.15 }, bandRate: 7, ribCount: 24, girth: 1.06, tall: 0.96,
  },
  {
    name: 'Duskbell', // deep plum, velvet smooth, pale gold gills
    stem: rgb(0x9c8f9e), cap: rgb(0x4a2a52), rim: rgb(0x7a5a8c), gill: rgb(0xd8c078), glow: rgb(0xffd878), mark: rgb(0x8a6a9a),
    marking: { spots: 0, bands: 0, ribs: 0, speckle: 0.08 }, bandRate: 7, ribCount: 24, girth: 0.92, tall: 1.1,
  },
  {
    name: 'Sagecap', // ivory ringed in sage, soft teal gills
    stem: rgb(0xa8a284), cap: rgb(0xc4bc98), rim: rgb(0x86a070), gill: rgb(0x6fa89a), glow: rgb(0x6fe0c8), mark: rgb(0x66805a),
    marking: { spots: 0, bands: 1, ribs: 0, speckle: 0.1 }, bandRate: 8.5, ribCount: 24, girth: 1.1, tall: 0.92,
  },
  {
    name: 'Copperfan', // russet ribbed with copper
    stem: rgb(0xa38862), cap: rgb(0x8a4a22), rim: rgb(0xc8824a), gill: rgb(0xa86a3c), glow: rgb(0xff9a4a), mark: rgb(0x4e2814),
    marking: { spots: 0, bands: 0, ribs: 1, speckle: 0.2 }, bandRate: 7, ribCount: 30, girth: 1, tall: 1,
  },
  {
    name: 'Rosewort', // dusky rose freckled with ochre
    stem: rgb(0xb49c86), cap: rgb(0xa86a6e), rim: rgb(0xd0a05a), gill: rgb(0xc89078), glow: rgb(0xff9a9a), mark: rgb(0xe6c88a),
    marking: { spots: 0.35, bands: 0, ribs: 0, speckle: 1 }, bandRate: 7, ribCount: 24, girth: 0.96, tall: 1.05,
  },
  {
    name: 'Mossjade', // jade banded with moss
    stem: rgb(0x9aa27c), cap: rgb(0x416c4c), rim: rgb(0x9ab86a), gill: rgb(0x86a86a), glow: rgb(0x9aef8a), mark: rgb(0x2e4a34),
    marking: { spots: 0, bands: 0.85, ribs: 0.3, speckle: 0.1 }, bandRate: 5.5, ribCount: 18, girth: 1.12, tall: 0.9,
  },
  {
    name: 'Slatehelm', // slate blue with pale warts and cyan gills
    stem: rgb(0x949ea8), cap: rgb(0x4c5f78), rim: rgb(0x8aa2b8), gill: rgb(0x6aa8b8), glow: rgb(0x6ad8f0), mark: rgb(0xc4d2de),
    marking: { spots: 0.8, bands: 0, ribs: 0.25, speckle: 0.1 }, bandRate: 7, ribCount: 20, girth: 0.9, tall: 1.12,
  },
  {
    name: 'Honeycomb', // honey over umber gills, ribbed and ringed
    stem: rgb(0x94774e), cap: rgb(0xc8962f), rim: rgb(0xe8cf8a), gill: rgb(0x7a5a3a), glow: rgb(0xffc85a), mark: rgb(0x7a5218),
    marking: { spots: 0, bands: 0.45, ribs: 0.7, speckle: 0.25 }, bandRate: 10, ribCount: 36, girth: 1.03, tall: 1.02,
  },
]

/**
 * How each planet grades its mushrooms: a tint, how much of their colour is kept, and how
 * light they are. Indexed by the terrain's look (0 volcanic, 1 desert, 2 alpine,
 * 3 archipelago, 4 ice, 5 obsidian, 6 badlands, 7 moon, 8 swamp).
 */
const BIOME_GRADE: readonly { tint: RGB; colour: number; light: number }[] = [
  { tint: [1.0, 0.9, 0.86], colour: 0.85, light: 0.82 },  // volcanic: ashen
  { tint: [1.06, 1.0, 0.88], colour: 0.9, light: 1.05 },  // desert: sun-bleached
  { tint: [0.94, 1.0, 1.06], colour: 0.95, light: 1.0 },  // alpine: cool and clear
  { tint: [1.0, 1.0, 1.0], colour: 1.08, light: 1.02 },   // archipelago: fresh
  { tint: [1, 1, 1], colour: 1, light: 1 },               // ice has its own pigments below
  { tint: [0.95, 0.9, 1.05], colour: 1.0, light: 0.78 },  // obsidian: dark
  { tint: [1.1, 0.96, 0.86], colour: 0.95, light: 0.95 }, // badlands: red dust
  { tint: [1.0, 1.0, 1.0], colour: 0.55, light: 0.95 },   // moon: grey
  { tint: [0.94, 1.04, 0.92], colour: 0.95, light: 0.86 }, // swamp: damp and mossy
  { tint: [1.08, 0.94, 0.84], colour: 0.7, light: 0.9 },   // ares: dusted with rust
]

const grade = (c: RGB, g: { tint: RGB; colour: number; light: number }): RGB => {
  const grey = 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2]
  const col = g.colour
  const light = g.light
  const r = (grey + (c[0] - grey) * col) * g.tint[0] * light
  const gr = (grey + (c[1] - grey) * col) * g.tint[1] * light
  const b = (grey + (c[2] - grey) * col) * g.tint[2] * light
  return [r > 0 ? r : 0, gr > 0 ? gr : 0, b > 0 ? b : 0]
}

const speciesCache = new Array<GrottoSpecies | undefined>(BIOME_GRADE.length * GROTTO_SPECIES.length)

// A blue tint still leaves russet brown. Give each species ice of its own,
// keeping its proportions and the order in which the world deals the stands.
const ICE_PAINT = [
  // cap, slate edge, light under the cap
  [0xb5dfef, 0x6797b1, 0x64e2ef],
  [0xb5c9ec, 0x66799f, 0xb4bff8],
  [0xe0f4f9, 0x89b0c4, 0x86ded9],
  [0x90bcdf, 0x516f98, 0x75c8ff],
  [0xd3d9f3, 0x788cb6, 0xd0c8fe],
  [0x9ddbdc, 0x548ba0, 0x6de8ce],
  [0xa9c6de, 0x5a7993, 0x9de7fe],
  [0xc1e8f6, 0x76a5c5, 0x889ef3],
] as const

function frostSpecies(s: GrottoSpecies, index: number): GrottoSpecies {
  const [cap, rim, glow] = ICE_PAINT[index]
  const m = s.marking
  return {
    ...s, stem: rgb(0xc9e1ec), cap: rgb(cap), rim: rgb(rim), gill: rgb(0x95bed3), glow: rgb(glow), mark: rgb(0xf0fbff),
    // Rime catches on the radial ribs and in fine flecks instead of broad warts.
    marking: { spots: 0, bands: m.bands * 0.5, ribs: m.ribs + m.spots * 0.55, speckle: 0.5 + m.speckle * 0.5 },
  }
}

/** Species `index` as it grows on a planet of `look`. The light after dark keeps its own colour. */
export function grottoSpeciesFor(index: number, look: number): GrottoSpecies {
  const n = GROTTO_SPECIES.length
  const specIdx = ((index % n) + n) % n
  const rounded = Math.round(look)
  const lookIdx = Number.isNaN(rounded) ? 3 : rounded < 0 ? 0 : rounded >= BIOME_GRADE.length ? BIOME_GRADE.length - 1 : rounded
  const cacheIdx = lookIdx * n + specIdx
  let cached = speciesCache[cacheIdx]
  if (!cached) {
    const s = GROTTO_SPECIES[specIdx]
    const g = BIOME_GRADE[lookIdx]
    cached = lookIdx === 4 ? frostSpecies(s, specIdx)
      : { ...s, stem: grade(s.stem, g), cap: grade(s.cap, g), rim: grade(s.rim, g), gill: grade(s.gill, g), mark: grade(s.mark, g) }
    speciesCache[cacheIdx] = cached
  }
  return cached
}

/** `count` things in an order of its own for each seed: the same seed, the same order. */
export function shuffled(count: number, seed: number): number[] {
  const order = new Array<number>(count)
  for (let i = 0; i < count; i++) order[i] = i
  for (let i = count - 1; i > 0; i--) {
    const j = (hash2(i, 173, seed) >>> 0) % (i + 1)
    const t = order[i]; order[i] = order[j]; order[j] = t
  }
  return order
}
