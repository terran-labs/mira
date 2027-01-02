/**
 * The biome ground packs and the worlds they belong to (#762, #926). Data only: no three.js,
 * no window, so tools and unit tests can read it.
 *
 * Every pack is one 8-layer KTX2 array on one sampled binding (#772's texture budget), with
 * the same four roles in the same order. Layers 0..3 are sRGB albedo, layers 4..7 are linear
 * tangent-space normal XY with roughness in B, one per role.
 *
 * Adding a biome: add its id here with a `world` matcher and a `ground` entry, add its two
 * files to `pbrTerrainPackLoad.ts`, and build them with `tools/terrain-pack-build.mjs`. No
 * shader names a biome; the ground material asks `terrainPbrPackFor` once per world entry.
 * Two worlds that want the same four surfaces share one pack id, since a layer cannot be shared
 * between two array files.
 *
 * Choosing the numbers:
 *  - A cliff has `share` 0, a `hue` of a few percent and one tile of a few metres, evened out at a
 *    quarter of it. Its photograph must have no strong direction, because a slope that faces
 *    between two axes turns it diagonal. Rock keeps its generated colour and roughness, which the
 *    photograph only varies: each bed's own sheen is what separates the beds in low sun.
 *  - Copy `mean`, `wallRoughness` and `lean` from the pack build (`--means` prints them without encoding),
 *    set `tile` from the surface's measured size, and give every source an `even` in its recipe so
 *    no blotch repeats up a cliff.
 *  - Every rock bed starts elsewhere in the cliff's photograph, so its copies do not line up into stripes. A dent
 *    that stands out still shows its repeat on a phone: give that source a `calm` of 1.5, which softens such marks
 *    and leaves the averages alone. At 0.9 Desert's rock went as smooth as velvet.
 *  - A biome that maps its own ground names a `zones` entry (the Mire, `mireZones.ts`), and
 *    `coverToWater` lets its ground cover run down to the water instead, as the Mire does until #919.
 */
export type TerrainPbrPackId = 'alpine' | 'tropic' | 'mire' | 'mars' | 'volcanic' | 'desert'

/** The four roles every pack fills, in layer order. */
export const PACK_ROLE_WALL = 0
export const PACK_ROLE_LOOSE = 1
export const PACK_ROLE_SHORE = 2
export const PACK_ROLE_COVER = 3
/** Layer index of a role's albedo (0..3) and of its normal and roughness (4..7). */
export const packAlbedoLayer = (role: number): number => role
export const packNormalLayer = (role: number): number => role + 4

/** What the ground material knows about a world when it is entered (material.ts setLook). */
export interface TerrainPackWorld {
  readonly look: number
  readonly ascent: boolean
  readonly relief: number
}

/** A pack belongs to every world that equals each field given here. */
export interface TerrainPackWorldMatch {
  readonly look?: number
  readonly ascent?: boolean
  readonly relief?: number
}

/** Linear RGB. */
type Rgb = readonly [number, number, number]
/** One value per role, in layer order. */
type PerRole<T> = readonly [T, T, T, T]

/**
 * Numbers for the layered ground shading (`pbrLayeredGround.ts`): where each role lies, how
 * large it is and what colour it averages to. Lengths are metres; tiles are metres per repeat.
 */
export interface LayeredGroundLook {
  /** Mean of each albedo layer, printed by the pack build. A layer is read as contrast round it. */
  readonly mean: PerRole<Rgb>
  /** Average roughness of the wall's layer, printed by the pack build. The photograph varies the rock's generated roughness round it. */
  readonly wallRoughness: number
  /** The colour each layer averages to on the ground. */
  readonly colour: PerRole<Rgb>
  /** How much of that average is `colour`; the rest is the generated ground's own colour, patches and all. */
  readonly share: PerRole<number>
  /**
   * How much of the photograph's own change of hue shows, 0..1; its light and dark always do. Grey
   * veins in a warm photograph would otherwise turn a cliff blue where they are laid on its colour.
   */
  readonly hue: PerRole<number>
  /** Strength of each layer's relief: 1 is the surface as it was measured. */
  readonly relief: PerRole<number>
  /**
   * The way each layer's photographed surface leans on average (red, green), printed by the pack build and taken off
   * as it is read. Left in, it tips the whole hill: Desert's sandstone lit far walls up to a fifth brighter at noon.
   */
  readonly lean: PerRole<readonly [number, number]>
  /** Tile size of wall rock, then the broad and the close tile of each flat role. */
  readonly tile: readonly [number, readonly [number, number], readonly [number, number], readonly [number, number]]
  /** Height over the water where shore sand gives way to ground cover: fully sand below [0], none above [1]. */
  readonly shoreTop: readonly [number, number]
  /** Slope (1 - up.y) where wall rock takes over: none below [0], full above [1]. */
  readonly wallSlope: readonly [number, number]
  /** Slope band of loose rock below the wall, and its strength. */
  readonly looseSlope: readonly [number, number]
  readonly looseStrength: number
  /** Height band over the water where loose rock crops out of the shore, and its strength. */
  readonly tideRock: readonly [number, number]
  readonly tideRockStrength: number
  /** How much a wet shore darkens the layers' own colours (0 none). */
  readonly wetDarken: number
  /**
   * The biome's own map of loose rock, shore and cover (LAYERED_ZONES in material.ts). With one,
   * shoreTop, looseSlope and tideRock are not read.
   */
  readonly zones?: 'mire'
  /** Ground cover runs down to the water: the loose rock's and the shore's layers are not read, nor is a map of them. */
  readonly coverToWater?: true
}

export type TerrainPackGround =
  /** Alpine's own granite, talus, cobble and turf shading (`pbrAlpineSurface`). */
  | { readonly kind: 'granite' }
  /** Four roles laid by height and slope over the generated ground (`pbrLayeredGroundSurface`). */
  | { readonly kind: 'layered'; readonly look: LayeredGroundLook }

export interface TerrainPbrPackSpec {
  readonly id: TerrainPbrPackId
  /** Wall rock, loose rock, shore or bed, ground cover. */
  readonly layers: readonly [string, string, string, string]
  readonly world: TerrainPackWorldMatch
  readonly ground: TerrainPackGround
}

// Original volcanic maps, ordered as wall, broken flow, shore, cover.
// The source measurements are linear. The terrain supplies the broad tone.
export const fireGroundLook: LayeredGroundLook = {
  share: [1, 1, 1, 1],
  hue: [.24, .2, .1, .1],
  shoreTop: [1.5, 4],
  wallSlope: [.17, .32],
  looseSlope: [.07, .17],
  looseStrength: 1,
  tideRock: [-1, 2.5],
  tideRockStrength: 0,
  wetDarken: 0,
  mean: [[0.013, 0.013, 0.013], [0.013, 0.013, 0.013], [0.016, 0.016, 0.016], [0.014, 0.014, 0.014]],
  wallRoughness: 0.336,
  lean: [[0, 0], [0, 0], [0, 0], [0, 0]],
  colour: [[.025, .025, .025], [.022, .022, .022], [.03, .03, .03], [.025, .025, .025]],
  relief: [1.78, 2.02, 1.36, 1.8],
  tile: [9, [26, 9], [25, 7], [31, 11]],
}

export const TERRAIN_PBR_PACKS: Readonly<Record<TerrainPbrPackId, TerrainPbrPackSpec>> = {
  alpine: {
    id: 'alpine',
    layers: ['granite-cliff', 'weathered-boulder', 'river-cobble', 'alpine-turf'],
    // The granite landform, whatever the look: the condition the pack shipped with (#762).
    world: { ascent: true, relief: 4 },
    ground: { kind: 'granite' },
  },
  tropic: {
    id: 'tropic',
    layers: ['kauai-fluted-basalt', 'moss-draped-basalt', 'wet-volcanic-cobbles', 'tropical-jungle-loam-turf'],
    world: { look: 3 },
    // With this pack the ground samples 17 textures at Desktop Ultra, the whole #772 budget
    // (tests/world/terrain-pbr-762.test.ts prints the count). The next sampled texture added to
    // this biome's ground has to replace one.
    ground: {
      kind: 'layered',
      look: {
        // Printed by tools/terrain-pack-build.mjs for the desktop Kauai basalt/moss pack (#2095).
        mean: [[0.075, 0.082, 0.063], [0.049, 0.092, 0.035], [0.076, 0.076, 0.067], [0.040, 0.094, 0.013]],
        wallRoughness: 0.751,
        // Weathered Kauai volcanic basalt, moss-draped talus, wet volcanic coastal cobbles, and rich jungle loam/turf.
        colour: [[0.082, 0.090, 0.072], [0.068, 0.105, 0.046], [0.165, 0.152, 0.125], [0.065, 0.120, 0.032]],
        // Wall keeps the procedural Kauai fluted basalt, mineral seepage, and ledge moss; turf keeps the
        // procedural jungle loam & lush grass fields (blurring to mean at distance via #1035).
        share: [0, 0.35, 0.45, 0],
        hue: [0.22, 0.85, 0.75, 0.65],
        relief: [1.55, 1.45, 1.35, 1.25],
        lean: [[0, 0], [0, 0], [0, 0], [-0.001, -0.001]],
        tile: [3.8, [8.5, 2.2], [11, 2.8], [6.5, 1.9]],
        shoreTop: [1.0, 2.4],
        wallSlope: [0.15, 0.29],
        looseSlope: [0.06, 0.16],
        looseStrength: 0.72,
        tideRock: [-1.6, 1.4],
        tideRockStrength: 0.78,
        wetDarken: 0.45,
      },
    },
  },
  mire: {
    id: 'mire',
    layers: ['weathered-rock', 'cracked-crust', 'wet-mud', 'mossy-turf'],
    world: { look: 8 },
    ground: {
      kind: 'layered',
      look: {
        // Weathered rock, a drying crust, dark glossy mud at the water and mossy turf. The Mire's shaded
        // light is about twice as green as it is red, so both muds are browner here than they look.
        mean: [[0.406, 0.344, 0.276], [0.245, 0.204, 0.149], [0.092, 0.071, 0.045], [0.299, 0.254, 0.121]],
        wallRoughness: 0.825,
        colour: [[0.17, 0.15, 0.07], [0.24, 0.115, 0.065], [0.142, 0.092, 0.058], [0.1, 0.095, 0.03]],
        share: [0, 0.7, 0.7, 0],
        hue: [0.05, 1, 1, 1],
        relief: [1.4, 1.5, 1.4, 1.2],
        lean: [[-0.002, 0.001], [-0.001, 0.004], [-0.043, -0.036], [0.08, 0.075]],
        tile: [3, [12, 4], [4.5, 1.5], [7, 2]],
        shoreTop: [0.6, 2.2],
        wallSlope: [0.2, 0.34],
        looseSlope: [0.1, 0.2],
        looseStrength: 0.5,
        tideRock: [-1.2, 0.8],
        tideRockStrength: 0.3,
        wetDarken: 0.55,
        // Crust on the loose layer, wet mud on the shore layer, turf on the cover layer (mireZones.ts).
        zones: 'mire',
        // The cracked crust read as a dry lake bed, so moss runs down to the water until #919 brings a mud of its own.
        coverToWater: true,
      },
    },
  },
  mars: {
    id: 'mars',
    layers: ['weathered-rock-face', 'broken-scree', 'dried-mud', 'pebbled-dust'],
    world: { look: 9 },
    ground: {
      kind: 'layered',
      look: {
        // Rust rock and scree, a dried shore and pebbled dust.
        mean: [[0.406, 0.344, 0.276], [0.201, 0.176, 0.138], [0.642, 0.411, 0.229], [0.133, 0.046, 0.024]],
        wallRoughness: 0.852,
        colour: [[0.2, 0.085, 0.04], [0.16, 0.07, 0.035], [0.2, 0.09, 0.045], [0.36, 0.13, 0.045]],
        // The generated strata, craters and wind ripples stay: the photographs are the grain on them.
        share: [0, 0.2, 0.2, 0],
        hue: [0.05, 0.5, 0.5, 0.5],
        relief: [1.5, 1.4, 1.5, 1.3],
        lean: [[-0.002, 0.001], [0.025, -0.012], [0.009, -0.001], [0.004, -0.002]],
        tile: [3.4, [6, 2], [6, 2.2], [7, 2]],
        shoreTop: [0.8, 3],
        wallSlope: [0.17, 0.31],
        looseSlope: [0.06, 0.16],
        looseStrength: 0.75,
        tideRock: [-2, 2],
        tideRockStrength: 0.5,
        wetDarken: 0.3,
      },
    },
  },
  volcanic: {
    id: 'volcanic',
    layers: ['glass-wall', 'broken-flow', 'chilled-shore', 'folded-glass'],
    world: { look: 0 },
    ground: { kind: 'layered', look: fireGroundLook },
  },
  desert: {
    id: 'desert',
    layers: ['weathered-sandstone', 'cracked-sandstone', 'pebbled-earth', 'pebbled-sand'],
    world: { look: 1 },
    ground: {
      kind: 'layered',
      look: {
        // Weathered sandstone, cracked slabs, a pebbled shore and sand.
        mean: [[0.282, 0.212, 0.135], [0.65, 0.367, 0.181], [0.482, 0.269, 0.129], [0.297, 0.163, 0.074]],
        wallRoughness: 0.834,
        colour: [[0.42, 0.18, 0.07], [0.5, 0.26, 0.1], [0.66, 0.5, 0.3], [0.62, 0.36, 0.11]],
        // The generated beds, paving stones and ripples stay: the photographs are the grain on them.
        share: [0, 0.2, 0.3, 0],
        hue: [0.05, 0.5, 0.7, 0.5],
        relief: [1.5, 1.3, 1.2, 1.1],
        lean: [[0.149, 0.147], [0.08, 0.087], [0.002, 0.006], [0.012, -0.002]],
        tile: [2.8, [7, 2], [7, 2.1], [8, 2.5]],
        shoreTop: [0.9, 2.6],
        wallSlope: [0.17, 0.31],
        looseSlope: [0.08, 0.18],
        looseStrength: 0.6,
        tideRock: [-1.5, 1.2],
        tideRockStrength: 0.5,
        wetDarken: 0.35,
      },
    },
  },
}

/** Registry order decides when two packs could claim one world: the first match wins. */
export const TERRAIN_PBR_PACK_IDS = Object.keys(TERRAIN_PBR_PACKS) as readonly TerrainPbrPackId[]

/** The pack of a world, or null for a world that paints its ground from generated patterns alone. */
export function terrainPbrPackFor(world: TerrainPackWorld): TerrainPbrPackId | null {
  for (const id of TERRAIN_PBR_PACK_IDS) {
    const m = TERRAIN_PBR_PACKS[id].world
    if (m.look !== undefined && m.look !== Math.round(world.look)) continue
    if (m.ascent !== undefined && m.ascent !== world.ascent) continue
    if (m.relief !== undefined && m.relief !== world.relief) continue
    return id
  }
  return null
}
