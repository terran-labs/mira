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

/**
 * Numbers for the layered ground shading (`pbrLayeredGround.ts`): where each role lies and how
 * much of the photographed surface replaces the generated colour. Lengths are metres; tiles
 * are metres per repeat.
 */
export interface LayeredGroundLook {
  /** Mean linear luminance of each albedo layer, printed by the pack build. Used to read a layer as detail round 1. */
  readonly meanLuma: readonly [number, number, number, number]
  /** Colour multiplier on each layer's albedo. */
  readonly tint: readonly [readonly [number, number, number], readonly [number, number, number], readonly [number, number, number], readonly [number, number, number]]
  /** Share of each layer's own colour over the generated colour (the rest keeps the generated hue with the layer's detail). */
  readonly share: readonly [number, number, number, number]
  /** Broad and close tile size of each role. */
  readonly tile: readonly [readonly [number, number], readonly [number, number], readonly [number, number], readonly [number, number]]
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
  /** How much a wet shore darkens the photographed colour (0 none). */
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
    layers: ['pale-limestone', 'dark-shore-rock', 'beach-sand', 'leaf-litter'],
    world: { look: 3 },
    // With this pack the ground samples 17 textures at Desktop Ultra, the whole #772 budget
    // (tests/world/terrain-pbr-762.test.ts prints the count). The next sampled texture added to
    // this biome's ground has to replace one.
    ground: {
      kind: 'layered',
      look: {
        // Printed by tools/terrain-pack-build.mjs for the desktop file, 23 December 2026.
        meanLuma: [0.288, 0.05, 0.246, 0.189],
        tint: [[1.06, 1.02, 0.94], [0.72, 0.74, 0.76], [1.08, 1.03, 0.94], [0.78, 0.98, 0.62]],
        share: [0.72, 0.8, 0.5, 0.34],
        tile: [[9, 2.4], [7.5, 2.1], [6, 1.5], [5.2, 1.4]],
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
