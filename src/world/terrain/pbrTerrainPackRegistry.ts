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
 */
export type TerrainPbrPackId = 'alpine' | 'tropic'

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
  /** The colour each layer averages to on the ground. */
  readonly colour: PerRole<Rgb>
  /** How much of that average is `colour`; the rest is the generated ground's own colour, patches and all. */
  readonly share: PerRole<number>
  /** Strength of each layer's relief: 1 is the surface as it was measured. */
  readonly relief: PerRole<number>
  /** Broad and close tile size of each role. */
  readonly tile: PerRole<readonly [number, number]>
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
    layers: ['fractured-coral-rock', 'pebble-bank', 'coral-sand', 'leafy-turf'],
    world: { look: 3 },
    // With this pack the ground samples 17 textures at Desktop Ultra, the whole #772 budget
    // (tests/world/terrain-pbr-762.test.ts prints the count). The next sampled texture added to
    // this biome's ground has to replace one.
    ground: {
      kind: 'layered',
      look: {
        // Printed by tools/terrain-pack-build.mjs for the desktop file, 24 December 2026.
        mean: [[0.444, 0.300, 0.202], [0.175, 0.131, 0.079], [0.230, 0.175, 0.109], [0.327, 0.240, 0.105]],
        // Pale coral rock, a rubble bank, warm white sand and leafy turf, beside the look's palette (palettes.ts).
        colour: [[0.44, 0.4, 0.32], [0.27, 0.235, 0.165], [0.52, 0.45, 0.33], [0.12, 0.155, 0.045]],
        share: [0.75, 0.8, 0.6, 0.5],
        relief: [1.5, 1.4, 1.3, 1.2],
        tile: [[13, 4.3], [9, 2.2], [15, 3.6], [7, 2]],
        shoreTop: [1.1, 2.6],
        wallSlope: [0.16, 0.3],
        looseSlope: [0.07, 0.17],
        looseStrength: 0.7,
        tideRock: [-1.6, 1.3],
        tideRockStrength: 0.75,
        wetDarken: 0.42,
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
