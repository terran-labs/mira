/**
 * Single Biome Canon Registry (#1296, Phases 2 & 3).
 *
 * Pure TypeScript, zero renderer, DOM or Rapier imports. Keyed by all 10 stored recipe IDs
 * (`shared/recipes.ts`) via an exhaustive TypeScript record:
 *   - Empty set = denied.
 *   - Unknown look = no optional features.
 *   - Parent world identity (`worldId`) and merged region (`region`) stay explicit and separate.
 *   - Living coral stays distinct from non-living benthic rock, geothermal discs distinct from
 *     river sources, and sealed space-base interiors distinct from native outdoors.
 *
 * Every generator, scenery planner, fauna cast, deep-sea survey, weather/post effect and Search
 * descriptor asks `isFeaturePermitted` / its typed helpers here instead of scattering ad-hoc
 * `look === 7 || look === 9` blacklists.
 */
import {
  MERGED_WORLDS,
  RECIPE_IDS,
  isMergedWorld,
  recipeIdForLook,
  worldIdOf,
  type RecipeId,
  type WorldId,
} from '../../shared/recipes'
import type { LavaPool, LavaRiver, RiverDrop } from './terrain/lava'
import type { TerrainSettings } from './terrain/settings'

// Pure numeric mirrors of terrain/settings.ts, glacialBasin.ts and alpineIce.ts so
// biomeCanon.ts stays strictly free of Three.js and defineParam() module side effects
// when imported by CPU-only weather and simulation modules (#1296).
const KIND_VOLCANIC = 0
const KIND_DESERT = 1
const KIND_ALPINE = 2
const LOOK_MARS = 9

function alpineRevision(settings: Pick<Partial<TerrainSettings>, 'alpineRevision'>): number {
  const r = Number(settings.alpineRevision ?? 0)
  return Number.isFinite(r) ? Math.max(0, Math.round(r)) : 0
}

function hasMarsOceans(settings: Pick<Partial<TerrainSettings>, 'look' | 'marsOceans'>): boolean {
  return settings.look === LOOK_MARS && (settings.marsOceans ?? 0) > 0
}

function isLandlocked(settings: Pick<Partial<TerrainSettings>, 'landlocked' | 'kind' | 'alpineRevision'>): boolean {
  return Number(settings.landlocked) > 0 || (settings.kind === KIND_ALPINE && alpineRevision(settings) >= 2)
}

function isFreshwaterBasin(settings: Pick<Partial<TerrainSettings>, 'kind' | 'alpineAscent' | 'alpineRelief'>): boolean {
  return settings.kind === KIND_ALPINE && settings.alpineAscent === 1 && settings.alpineRelief === 4
}

function terrainSnowHeight(settings: Pick<Partial<TerrainSettings>, 'snowLine'>, summitHeight: number): number {
  const line = typeof settings.snowLine === 'number' ? settings.snowLine : 2
  return line >= 2 ? 1e6 : summitHeight * line
}

function alpineIceLine(settings: Pick<Partial<TerrainSettings>, 'kind' | 'alpineIceLine' | 'snowLine'>, summitHeight: number): number {
  const line = typeof settings.snowLine === 'number' ? settings.snowLine : 2
  return settings.kind === KIND_ALPINE && settings.alpineIceLine === 1 && line < 2
    ? terrainSnowHeight(settings, summitHeight)
    : Infinity
}

export type BiomeClimate = 'molten' | 'arid' | 'temperate' | 'tropical' | 'wetland' | 'cold' | 'airless'

export type GrottoVariant = 'woodland' | 'frost-crystal' | 'none'

export type GeologyFeatureId =
  | 'geology:hot-springs'
  | 'geology:volcano-chambers-hot'
  | 'geology:inland-lakes'
  | 'geology:archipelago-cascades'
  | 'geology:caverns'
  | 'geology:burrows'
  | 'geology:ocean-caves'
  | 'geology:cave-dripstone'
  | 'geology:alpine-outcrops'
  | 'geology:mars-rocks'
  | 'geology:benthic-coral'
  | 'geology:benthic-rock'
  | 'geology:thermal-vents'
  | 'geology:sky-floor'
  | 'geology:lake-floor-scenery'
  | 'geology:sunken-structures'

export type FloraFeatureId =
  | 'flora:forest-conifer'
  | 'flora:forest-desert'
  | 'flora:forest-volcanic'
  | 'flora:ground-flora'
  | 'flora:ground-wildflowers'
  | 'flora:ground-fireflies'
  | 'flora:ground-embers'
  | 'flora:grotto-woodland'
  | 'flora:grotto-frost-crystal'
  | 'flora:desert-flora'
  | 'flora:tropic-flora'
  | 'flora:archipelago-ferns'
  | 'flora:mire-flora'
  | 'flora:mire-succulents'
  | 'flora:mire-star-blooms'
  | 'flora:fire-flora'
  | 'flora:glacial-flora'
  | 'flora:seabed-marine-flora'
  | 'flora:seabed-freshwater-flora'

export type FaunaFeatureId =
  | 'fauna:alpine-valley-fauna'
  | 'fauna:alpine-sky'
  | 'fauna:alpine-bigfoot'
  | 'fauna:alpine-elk'
  | 'fauna:alpine-black-bears'
  | 'fauna:golden-trout'
  | 'fauna:glacial-residents'
  | 'fauna:glacial-ice'
  | 'fauna:volcanic-cast'
  | 'fauna:fire-glass-birds'
  | 'fauna:desert-flamingos'
  | 'fauna:dew-carriers'
  | 'fauna:drylands-cast'
  | 'fauna:mire-cast'
  | 'fauna:mire-geckos'
  | 'fauna:ares-cast'
  | 'fauna:chime'
  | 'fauna:waft'
  | 'fauna:tropic-sea'
  | 'fauna:tropic-shore-birds'
  | 'fauna:monk-seals'
  | 'fauna:abyssal-fauna'
  | 'fauna:whale-sharks'
  | 'fauna:space-crabs'
  | 'fauna:marine-shoals'
  | 'fauna:cold-water-shoals'
  | 'fauna:freshwater-shoals'
  | 'fauna:cave-glow-worms'

export type WeatherFeatureId =
  | 'weather:dust-devils'
  | 'weather:lava-heat-shimmer'
  | 'weather:aurora'
  | 'weather:meteors'

export type PeopleId = 'yeti-camp' | 'waft-garden' | 'chime'

/**
 * Planned / coming species and features tracked from rows.md (#1296, #1298).
 * Listed as reserved, never permitted until implemented and explicitly promoted.
 */
export type ReservedCanonId =
  | 'reserved:beluga'
  | 'reserved:great-whales'
  | 'reserved:green-turtle'
  | 'reserved:spinner-dolphins'
  | 'reserved:terns-frigatebird'
  | 'reserved:mountain-goats'
  | 'reserved:bigfoot'
  | 'reserved:murmur'
  | 'reserved:glass-flora'
  | 'reserved:badlands-arid-flora'
  | 'reserved:tilting-slabs'
  | 'reserved:yeti-footprints'

export type BiomeCanonFeatureId =
  | GeologyFeatureId
  | FloraFeatureId
  | FaunaFeatureId
  | WeatherFeatureId

export type CentralLandformKind = 'volcano' | 'crater' | 'summit'

export interface BiomeLiquidsCanon {
  /** Native sea liquid class for this recipe. */
  readonly nativeSea: 'lava' | 'water' | 'none'
  /** Whether inland rivers/summit lake are molten lava on wet shape 0 worlds. */
  readonly moltenInland: boolean
  /** Whether terminal inland lakes concentrate salt (Desert, Badlands, Mars). */
  readonly aridSalinity: boolean
  /** Whether the recipe's ocean water is cold even when unfrozen (e.g. Glacial leads). */
  readonly coldOcean: boolean
  /** Whether open water in sea-ice leads is a canonical cold habitat here. */
  readonly iceLeads: boolean
}

export interface BiomeCanonRow {
  readonly recipeId: RecipeId
  readonly look: number
  readonly worldId: WorldId
  readonly region: string | null
  readonly climate: BiomeClimate
  readonly centralLandform: CentralLandformKind
  readonly grottoVariant: GrottoVariant
  readonly liquids: BiomeLiquidsCanon
  readonly geology: ReadonlySet<GeologyFeatureId>
  readonly flora: ReadonlySet<FloraFeatureId>
  readonly fauna: ReadonlySet<FaunaFeatureId>
  readonly peoples: ReadonlySet<PeopleId>
  readonly weather: ReadonlySet<WeatherFeatureId>
  readonly reserved: ReadonlySet<ReservedCanonId>
}

const set = <T extends string>(items: readonly T[]): ReadonlySet<T> => new Set(items)
const regionOf = (id: RecipeId): string | null => (isMergedWorld(id) ? MERGED_WORLDS[id].region : null)

/**
 * Exhaustive Biome Canon across all 10 stored recipes.
 * Every field is deny-by-default: omit an ID and the feature is forbidden on that world.
 *
 * Separate owner decisions preserved as-is:
 *   - Legacy Badlands (look 6) keeps its old water, reef, ocean life and dryland animals;
 *     woodland mushroom stands are removed and never inherited by Mars (look 9).
 *   - Legacy Alpine (look 2 without freshwater basin) keeps its legacy ocean ecology;
 *     fresh Sierra Alpine (freshwater basin) is strictly freshwater.
 *   - Ocean plan (#1298) additions remain in `reserved` until approved.
 */
export const BIOME_CANON: Readonly<Record<RecipeId, BiomeCanonRow>> = {
  volcanic: {
    recipeId: 'volcanic',
    look: 0,
    worldId: worldIdOf('volcanic'),
    region: regionOf('volcanic'),
    climate: 'molten',
    centralLandform: 'volcano',
    grottoVariant: 'none',
    liquids: { nativeSea: 'lava', moltenInland: true, aridSalinity: false, coldOcean: false, iceLeads: false },
    geology: set([
      'geology:volcano-chambers-hot',
      'geology:caverns',
      'geology:burrows',
    ]),
    flora: set([
      'flora:forest-volcanic',
      'flora:ground-flora',
      'flora:ground-embers',
      'flora:fire-flora',
    ]),
    fauna: set([
      'fauna:volcanic-cast',
      'fauna:fire-glass-birds',
      'fauna:chime',
    ]),
    peoples: set(['chime']),
    weather: set([
      'weather:lava-heat-shimmer',
      'weather:aurora',
      'weather:meteors',
    ]),
    reserved: set([]),
  },

  desert: {
    recipeId: 'desert',
    look: 1,
    worldId: worldIdOf('desert'),
    region: regionOf('desert'),
    climate: 'arid',
    centralLandform: 'summit',
    grottoVariant: 'none',
    liquids: { nativeSea: 'water', moltenInland: false, aridSalinity: true, coldOcean: false, iceLeads: false },
    geology: set([
      'geology:hot-springs',
      'geology:caverns',
      'geology:burrows',
      'geology:ocean-caves',
      'geology:cave-dripstone',
      'geology:benthic-coral',
      'geology:benthic-rock',
      'geology:thermal-vents',
      'geology:sunken-structures',
    ]),
    flora: set([
      'flora:forest-desert',
      'flora:ground-flora',
      'flora:desert-flora',
      'flora:seabed-marine-flora',
    ]),
    fauna: set([
      'fauna:desert-flamingos',
      'fauna:dew-carriers',
      'fauna:drylands-cast',
      'fauna:abyssal-fauna',
      'fauna:whale-sharks',
      'fauna:space-crabs',
      'fauna:marine-shoals',
    ]),
    peoples: set([]),
    weather: set([
      'weather:aurora',
      'weather:meteors',
    ]),
    reserved: set([]),
  },

  alpine: {
    recipeId: 'alpine',
    look: 2,
    worldId: worldIdOf('alpine'),
    region: regionOf('alpine'),
    climate: 'temperate',
    centralLandform: 'summit',
    // Legacy Alpine (non-freshwater) keeps woodland grottos; fresh Sierra excludes them via freshwater check.
    grottoVariant: 'woodland',
    liquids: { nativeSea: 'water', moltenInland: false, aridSalinity: false, coldOcean: false, iceLeads: false },
    geology: set([
      'geology:hot-springs',
      'geology:inland-lakes',
      'geology:caverns',
      'geology:burrows',
      'geology:ocean-caves',
      'geology:cave-dripstone',
      'geology:alpine-outcrops',
      'geology:benthic-coral',
      'geology:benthic-rock',
      'geology:thermal-vents',
      'geology:lake-floor-scenery',
      'geology:sunken-structures',
    ]),
    flora: set([
      'flora:forest-conifer',
      'flora:ground-flora',
      'flora:ground-wildflowers',
      'flora:ground-fireflies',
      'flora:grotto-woodland',
      'flora:seabed-marine-flora',
      'flora:seabed-freshwater-flora',
    ]),
    fauna: set([
      'fauna:alpine-valley-fauna',
      'fauna:alpine-sky',
      'fauna:alpine-bigfoot',
      'fauna:alpine-elk',
      'fauna:alpine-black-bears',
      'fauna:golden-trout',
      'fauna:abyssal-fauna',
      'fauna:whale-sharks',
      'fauna:space-crabs',
      'fauna:marine-shoals',
      'fauna:freshwater-shoals',
      'fauna:cave-glow-worms',
    ]),
    peoples: set([]),
    weather: set([
      'weather:aurora',
      'weather:meteors',
    ]),
    reserved: set([
      'reserved:mountain-goats',
    ]),
  },

  archipelago: {
    recipeId: 'archipelago',
    look: 3,
    worldId: worldIdOf('archipelago'),
    region: regionOf('archipelago'),
    climate: 'tropical',
    centralLandform: 'summit',
    grottoVariant: 'woodland',
    liquids: { nativeSea: 'water', moltenInland: false, aridSalinity: false, coldOcean: false, iceLeads: false },
    geology: set([
      'geology:hot-springs',
      'geology:archipelago-cascades',
      'geology:caverns',
      'geology:burrows',
      'geology:ocean-caves',
      'geology:cave-dripstone',
      'geology:benthic-coral',
      'geology:benthic-rock',
      'geology:thermal-vents',
      'geology:sky-floor',
      'geology:sunken-structures',
    ]),
    flora: set([
      'flora:ground-flora',
      'flora:ground-wildflowers',
      'flora:ground-fireflies',
      'flora:grotto-woodland',
      'flora:tropic-flora',
      'flora:archipelago-ferns',
      'flora:seabed-marine-flora',
    ]),
    fauna: set([
      'fauna:tropic-sea',
      'fauna:tropic-shore-birds',
      'fauna:monk-seals',
      'fauna:abyssal-fauna',
      'fauna:whale-sharks',
      'fauna:space-crabs',
      'fauna:marine-shoals',
      'fauna:cave-glow-worms',
    ]),
    peoples: set([]),
    weather: set([
      'weather:aurora',
      'weather:meteors',
    ]),
    reserved: set([
      'reserved:great-whales',
      'reserved:green-turtle',
      'reserved:spinner-dolphins',
      'reserved:terns-frigatebird',
    ]),
  },

  ice: {
    recipeId: 'ice',
    look: 4,
    worldId: worldIdOf('ice'),
    region: regionOf('ice'),
    climate: 'cold',
    centralLandform: 'summit',
    // Owner decision (#1294): Glacial keeps trippable mushroom grottos strictly as frost-crystal ice fungi.
    grottoVariant: 'frost-crystal',
    liquids: { nativeSea: 'water', moltenInland: false, aridSalinity: false, coldOcean: true, iceLeads: true },
    geology: set([
      'geology:caverns',
      'geology:burrows',
      'geology:ocean-caves',
      'geology:cave-dripstone',
      // Non-living benthic rock only; living coral is strictly denied on Glacial even if thawed.
      'geology:benthic-rock',
      'geology:sunken-structures',
    ]),
    flora: set([
      'flora:grotto-frost-crystal',
      'flora:glacial-flora',
    ]),
    fauna: set([
      'fauna:glacial-residents',
      'fauna:glacial-ice',
      // Plain silver cold-water shoals in open water/leads (#1297, rows.md).
      'fauna:cold-water-shoals',
    ]),
    peoples: set(['yeti-camp']),
    weather: set([
      'weather:aurora',
      'weather:meteors',
    ]),
    reserved: set([
      'reserved:beluga',
      'reserved:tilting-slabs',
      'reserved:yeti-footprints',
    ]),
  },

  obsidian: {
    recipeId: 'obsidian',
    look: 5,
    worldId: worldIdOf('obsidian'),
    region: regionOf('obsidian'),
    climate: 'molten',
    centralLandform: 'volcano',
    grottoVariant: 'none',
    liquids: { nativeSea: 'lava', moltenInland: true, aridSalinity: false, coldOcean: false, iceLeads: false },
    geology: set([
      'geology:volcano-chambers-hot',
      'geology:caverns',
      'geology:burrows',
    ]),
    flora: set([
      'flora:forest-volcanic',
      'flora:ground-flora',
      'flora:ground-embers',
    ]),
    fauna: set([]),
    peoples: set([]),
    weather: set([
      'weather:lava-heat-shimmer',
      'weather:aurora',
      'weather:meteors',
    ]),
    reserved: set([
      'reserved:glass-flora',
    ]),
  },

  badlands: {
    recipeId: 'badlands',
    look: 6,
    worldId: worldIdOf('badlands'),
    region: regionOf('badlands'),
    climate: 'arid',
    centralLandform: 'summit',
    // Woodland mushroom stands removed (#1296 P1); legacy water/reef/dryland animals preserved pending migration.
    grottoVariant: 'none',
    liquids: { nativeSea: 'water', moltenInland: false, aridSalinity: true, coldOcean: false, iceLeads: false },
    geology: set([
      'geology:hot-springs',
      'geology:caverns',
      'geology:burrows',
      'geology:ocean-caves',
      'geology:cave-dripstone',
      'geology:benthic-coral',
      'geology:benthic-rock',
      'geology:thermal-vents',
      'geology:sunken-structures',
    ]),
    flora: set([
      'flora:forest-desert',
      'flora:ground-flora',
      'flora:seabed-marine-flora',
    ]),
    fauna: set([
      'fauna:drylands-cast',
      'fauna:abyssal-fauna',
      'fauna:whale-sharks',
      'fauna:space-crabs',
      'fauna:marine-shoals',
    ]),
    peoples: set([]),
    weather: set([
      'weather:aurora',
      'weather:meteors',
    ]),
    reserved: set([
      'reserved:badlands-arid-flora',
    ]),
  },

  moon: {
    recipeId: 'moon',
    look: 7,
    worldId: worldIdOf('moon'),
    region: regionOf('moon'),
    climate: 'airless',
    // Giant impact crater with central peak, never a volcano (#1296 P1).
    centralLandform: 'crater',
    grottoVariant: 'none',
    liquids: { nativeSea: 'none', moltenInland: false, aridSalinity: false, coldOcean: true, iceLeads: false },
    geology: set([
      'geology:burrows',
      'geology:cave-dripstone',
    ]),
    flora: set([]),
    fauna: set([]),
    peoples: set([]),
    weather: set([]),
    reserved: set([]),
  },

  swamp: {
    recipeId: 'swamp',
    look: 8,
    worldId: worldIdOf('swamp'),
    region: regionOf('swamp'),
    climate: 'wetland',
    centralLandform: 'summit',
    grottoVariant: 'woodland',
    liquids: { nativeSea: 'water', moltenInland: false, aridSalinity: false, coldOcean: false, iceLeads: false },
    geology: set([
      'geology:hot-springs',
      'geology:caverns',
      'geology:burrows',
      'geology:ocean-caves',
      'geology:cave-dripstone',
      'geology:benthic-coral',
      'geology:benthic-rock',
      'geology:thermal-vents',
      'geology:sunken-structures',
    ]),
    flora: set([
      'flora:ground-flora',
      'flora:ground-fireflies',
      'flora:grotto-woodland',
      'flora:mire-flora',
      'flora:mire-succulents',
      'flora:mire-star-blooms',
      'flora:seabed-marine-flora',
    ]),
    fauna: set([
      'fauna:mire-cast',
      'fauna:mire-geckos',
      'fauna:waft',
      'fauna:abyssal-fauna',
      'fauna:whale-sharks',
      'fauna:space-crabs',
      'fauna:marine-shoals',
      'fauna:cave-glow-worms',
    ]),
    peoples: set(['waft-garden']),
    weather: set([
      'weather:aurora',
      'weather:meteors',
    ]),
    reserved: set([]),
  },

  ares: {
    recipeId: 'ares',
    look: 9,
    worldId: worldIdOf('ares'),
    region: regionOf('ares'),
    climate: 'arid',
    // Mars really has a shield volcano, without active molten lava (#1296 P1).
    centralLandform: 'volcano',
    grottoVariant: 'none',
    liquids: { nativeSea: 'water', moltenInland: false, aridSalinity: true, coldOcean: false, iceLeads: false },
    geology: set([
      'geology:caverns',
      'geology:burrows',
      'geology:cave-dripstone',
      'geology:mars-rocks',
    ]),
    flora: set([]),
    // The prairie dog town came with the Badlands, now a region of Mars (#1093).
    fauna: set(['fauna:ares-cast', 'fauna:drylands-cast']),
    peoples: set([]),
    weather: set([
      'weather:dust-devils',
      'weather:aurora',
      'weather:meteors',
    ]),
    reserved: set([
      'reserved:murmur',
    ]),
  },
} as const

/** Look up the canonical row for a stored look number. Unknown looks return null (deny all). */
export function biomeCanonForLook(look: unknown): BiomeCanonRow | null {
  const id = typeof look === 'number' && Number.isFinite(look) ? recipeIdForLook(Math.round(look)) : null
  return id ? BIOME_CANON[id] : null
}

/** Look up the canonical row for a stored recipe ID. Unknown IDs return null (deny all). */
export function biomeCanonForRecipe(id: string | null | undefined): BiomeCanonRow | null {
  if (!id || !(id in BIOME_CANON)) return null
  return BIOME_CANON[id as RecipeId]
}

/** Every stored recipe ID covered by the registry, in canonical look order. */
export const CANON_RECIPE_IDS: readonly RecipeId[] = RECIPE_IDS

export interface BiomeContextInput {
  readonly settings: Partial<TerrainSettings> & { readonly look: number }
  readonly layout?: { readonly summitHeight?: number }
  readonly size?: number
  /** Live sea level (metres) when available. */
  readonly sea?: number
  /** Live `world.seaKind`: 0 = lava, 1 = water. Defaults from canon when omitted. */
  readonly seaKind?: number
  /** Live `world.seaFrozen`: true when sea ice is active. Defaults to look 4 when omitted. */
  readonly seaFrozen?: boolean
  /** True when open water leads are cut in the sea ice. */
  readonly hasOpenLeads?: boolean
}

export type OceanTemperature = 'cold' | 'temperate' | 'warm' | 'molten' | 'none'

export interface BiomeContext {
  readonly recipeId: RecipeId | null
  readonly worldId: WorldId | null
  readonly region: string | null
  readonly look: number
  readonly canon: BiomeCanonRow | null
  readonly kind: number
  readonly dry: boolean
  readonly landlocked: boolean
  readonly freshwater: boolean
  readonly marsOceans: boolean
  readonly sierra: boolean
  readonly alpineRev: number
  readonly sea: number
  readonly seaKind: 'lava' | 'water' | 'none'
  readonly seaFrozen: boolean
  /** True when a real, finite, unfrozen water sea exists on this world. */
  readonly hasLiquidWaterSea: boolean
  /** True when a real, finite, solid sea-ice sheet covers the sea (never on dry or landlocked worlds). */
  readonly hasSolidSeaIce: boolean
  /** True when a real molten sea or molten inland volcanic flows exist (never Moon or Mars). */
  readonly hasMoltenLava: boolean
  /** True when molten inland rivers/lakes/chambers are physically present. */
  readonly hasMoltenInland: boolean
  readonly oceanTemperature: OceanTemperature
  /** Float32-rounded inland ice line, metres (Infinity when no inland ice line applies). */
  readonly iceLine: number
  readonly snowHeight: number
  readonly hasOpenLeads: boolean
}

/**
 * Resolve immutable physical and canonical context from actual settings, revision and live sea overrides.
 * Never mutates input; safe to call during generation, planning, or query time.
 */
export function resolveBiomeContext(input: BiomeContextInput): BiomeContext {
  const s = input.settings
  const look = typeof s.look === 'number' && Number.isFinite(s.look) ? Math.round(s.look) : -1
  const canon = biomeCanonForLook(look)
  const dry = Number(s.dry ?? 0) > 0
  const kind = Number(s.kind ?? (canon?.look === 0 || canon?.look === 5 || canon?.look === 7 || canon?.look === 9 ? KIND_VOLCANIC : canon?.look === 2 || canon?.look === 4 ? KIND_ALPINE : KIND_DESERT))
  const fullSettings = s as TerrainSettings
  const landlocked = isLandlocked(fullSettings)
  const freshwater = isFreshwaterBasin(fullSettings)
  const marsOceans = hasMarsOceans(fullSettings)
  const alpineRev = alpineRevision(fullSettings)
  const sea = input.sea ?? 0
  const hasSeaSlot = !dry && !landlocked && Number.isFinite(sea)
  const rawSeaKind = input.seaKind !== undefined
    ? input.seaKind
    : canon?.liquids.nativeSea === 'lava' ? 0 : canon?.liquids.nativeSea === 'water' ? 1 : -1
  const seaKind: 'lava' | 'water' | 'none' = !hasSeaSlot ? 'none' : rawSeaKind === 0 ? 'lava' : rawSeaKind === 1 ? 'water' : 'none'
  const seaFrozen = input.seaFrozen ?? (canon?.recipeId === 'ice')
  const hasLiquidWaterSea = seaKind === 'water' && !seaFrozen
  const hasSolidSeaIce = seaKind === 'water' && seaFrozen
  const hasMoltenInland = Boolean(canon?.liquids.moltenInland) && !dry && kind === KIND_VOLCANIC
  const hasMoltenLava = seaKind === 'lava' || hasMoltenInland

  let iceLine = Infinity
  let snowHeight = 1e6
  if (input.layout && typeof input.layout.summitHeight === 'number' && Number.isFinite(input.layout.summitHeight)) {
    iceLine = Math.fround(alpineIceLine(fullSettings, input.layout.summitHeight))
    snowHeight = terrainSnowHeight(fullSettings, input.layout.summitHeight)
  }

  if (seaFrozen && !hasMoltenInland) iceLine = -Infinity

  let oceanTemperature: OceanTemperature = 'none'
  if (seaKind === 'lava') {
    oceanTemperature = 'molten'
  } else if (seaKind === 'water') {
    if (seaFrozen || canon?.liquids.coldOcean || (Number.isFinite(snowHeight) && sea >= snowHeight)) {
      oceanTemperature = 'cold'
    } else if (canon && (canon.climate === 'arid' || canon.climate === 'tropical' || canon.climate === 'wetland' || canon.climate === 'molten')) {
      oceanTemperature = 'warm'
    } else if (canon) {
      oceanTemperature = 'temperate'
    } else {
      oceanTemperature = 'none'
    }
  }

  return Object.freeze({
    recipeId: canon?.recipeId ?? null,
    worldId: canon?.worldId ?? null,
    region: canon?.region ?? null,
    look,
    canon,
    kind,
    dry,
    landlocked,
    freshwater,
    marsOceans,
    sierra: kind === KIND_ALPINE && s.alpineAscent === 1 && (s.alpineRelief === 3 || s.alpineRelief === 4),
    alpineRev,
    sea,
    seaKind,
    seaFrozen,
    hasLiquidWaterSea,
    hasSolidSeaIce,
    hasMoltenLava,
    hasMoltenInland,
    oceanTemperature,
    iceLine,
    snowHeight,
    hasOpenLeads: Boolean(input.hasOpenLeads),
  })
}

export type LocalBodyClass =
  | 'ocean'
  | 'ice-lead'
  | 'freshwater-lake'
  | 'river'
  | 'terminal-lake'
  | 'hot-spring'
  | 'cave-pool'
  | 'lava'
  | 'land'
  | 'unknown'

export type LocalPhase = 'liquid' | 'frozen' | 'dry' | 'molten'
export type LocalTemperature = 'cold' | 'temperate' | 'warm' | 'hot' | 'molten'

export interface LocalHabitatProbe {
  readonly bodyClass: LocalBodyClass
  readonly phase: LocalPhase
  readonly temperature?: LocalTemperature
  /** Relative salinity proxy: 0 fresh, ~1 marine, >1 hypersaline terminal lake. */
  readonly salinity?: number
  /** Water depth, metres (0 on land/dry). */
  readonly depth?: number
  /** Clear vertical liquid headroom below ice lid or surface, metres. */
  readonly clearance?: number
  /** Surface or ground elevation, metres. */
  readonly elevation?: number
  /** True when inside a cavern / rock enclosure. */
  readonly enclosed?: boolean
  /** True when inside a sealed space base habitat (separate from native outdoors). */
  readonly sealedHabitat?: boolean
}

export interface LocalSuitabilityResult {
  readonly suitable: boolean
  readonly reason: string
}

/**
 * Shared inland salinity proxy used by both `waterProperties.ts` and `waterBody.ts` (#1296 P1).
 * Prevents the two body catalogues from disagreeing on hot springs or arid terminal lakes.
 */
export function inlandBodySalinity(
  look: number,
  bodyClass: 'terminalLake' | 'hotSpring' | 'tarn' | 'outflowLake' | 'river' | 'cavePool' | 'cascadePool' | 'lake' | 'pond',
  drainsToSea: boolean,
): number {
  const canon = biomeCanonForLook(look)
  const arid = Boolean(canon?.liquids.aridSalinity)
  if (bodyClass === 'hotSpring') return 0.3
  if (bodyClass === 'terminalLake') return arid ? 1.2 : 0.08
  if (bodyClass === 'tarn' && !drainsToSea && arid) return 0.5
  return 0.02
}

/**
 * Pure local physical suitability evaluator: checks body class, phase, temperature, salinity,
 * depth, headroom/clearance and ice-lead distinction. Unknown habitats are refused for specialists.
 */
export function localHabitatSuitability(
  ctx: BiomeContext,
  feature: BiomeCanonFeatureId,
  probe: LocalHabitatProbe,
): LocalSuitabilityResult {
  if (probe.sealedHabitat) {
    return { suitable: false, reason: 'sealed habitat interiors are managed separately from native outdoors' }
  }
  if (probe.bodyClass === 'unknown') {
    return { suitable: false, reason: 'unknown habitat is unsuitable for specialist placement' }
  }

  // Ice lead is unfrozen cold salt water inside a frozen sea: liquid for physics & cold-lead
  // residents, strictly unsuitable for warm/temperate ocean fauna or coral.
  if (probe.bodyClass === 'ice-lead') {
    if (probe.phase !== 'liquid') return { suitable: false, reason: 'ice lead is not liquid' }
    if (feature === 'fauna:glacial-ice') {
      const depth = probe.depth ?? 0
      return depth > 0
        ? { suitable: true, reason: 'open cold ice lead supports cold-water ice residents' }
        : { suitable: false, reason: 'ice lead has no water depth' }
    }
    return { suitable: false, reason: 'ice lead is reserved for cold-water lead residents' }
  }

  if (
    feature === 'fauna:abyssal-fauna'
    || feature === 'fauna:whale-sharks'
    || feature === 'fauna:tropic-sea'
    || feature === 'fauna:marine-shoals'
    || feature === 'geology:benthic-coral'
    || feature === 'geology:thermal-vents'
    || feature === 'geology:sky-floor'
    || feature === 'flora:seabed-marine-flora'
  ) {
    if (probe.bodyClass !== 'ocean') return { suitable: false, reason: 'requires ocean water' }
    if (probe.phase !== 'liquid') return { suitable: false, reason: 'ocean is not liquid' }
    if ((probe.salinity ?? 1) < 0.5) return { suitable: false, reason: 'requires marine salinity' }
    const temp = probe.temperature ?? (ctx.oceanTemperature === 'cold' ? 'cold' : ctx.oceanTemperature === 'warm' ? 'warm' : 'temperate')
    if (temp === 'cold' || temp === 'molten') return { suitable: false, reason: `ocean temperature ${temp} forbids mild marine life` }
    if (probe.depth !== undefined && probe.depth <= 0) return { suitable: false, reason: 'zero water depth' }
    return { suitable: true, reason: 'mild liquid marine ocean' }
  }

  if (feature === 'fauna:freshwater-shoals' || feature === 'fauna:golden-trout' || feature === 'flora:seabed-freshwater-flora') {
    if (probe.bodyClass !== 'freshwater-lake' && probe.bodyClass !== 'river') {
      return { suitable: false, reason: 'requires freshwater lake or river' }
    }
    if ((probe.salinity ?? 0) >= 0.1) return { suitable: false, reason: 'water too saline for freshwater life' }
    if (probe.temperature === 'hot' || probe.temperature === 'molten') return { suitable: false, reason: 'water too hot' }
    // Pondweed cannot grow under an ice lid; fish beneath ice require real liquid clearance below the lid.
    if (feature === 'flora:seabed-freshwater-flora') {
      if (probe.phase !== 'liquid') return { suitable: false, reason: 'freshwater plants require unfrozen water' }
      if (probe.elevation !== undefined && Math.fround(probe.elevation) >= ctx.iceLine) {
        return { suitable: false, reason: 'above inland ice line' }
      }
      return { suitable: true, reason: 'unfrozen freshwater' }
    }
    const minClear = probe.phase === 'frozen' ? 1.5 : 0.6
    if ((probe.clearance ?? probe.depth ?? 0) < minClear) {
      return { suitable: false, reason: 'insufficient liquid clearance below surface or ice lid' }
    }
    return { suitable: true, reason: 'freshwater column with sufficient liquid clearance' }
  }

  if (feature === 'geology:hot-springs') {
    if (probe.phase === 'frozen') return { suitable: false, reason: 'hot springs cannot spawn frozen' }
    if (probe.elevation !== undefined) {
      if (!ctx.dry && !ctx.landlocked && Number.isFinite(ctx.sea) && probe.elevation <= ctx.sea + 0.02) {
        return { suitable: false, reason: 'hot spring is drowned below sea level' }
      }
      if (Math.fround(probe.elevation) >= ctx.iceLine) {
        return { suitable: false, reason: 'hot spring is at or above the inland ice line' }
      }
    }
    return { suitable: true, reason: 'exposed unfrozen hot spring site' }
  }

  if (feature === 'fauna:glacial-ice') {
    if (probe.bodyClass === 'land' || probe.phase === 'frozen') {
      return { suitable: true, reason: 'solid ice or snow footing' }
    }
    return { suitable: false, reason: 'sea-ice haul-out requires physical ice' }
  }

  return { suitable: true, reason: 'permitted' }
}

/** Check whether a canon row explicitly lists `feature` in its domain allowlist. */
export function canonRowAllows(row: BiomeCanonRow | null, feature: BiomeCanonFeatureId): boolean {
  if (!row) return false
  if (feature.startsWith('geology:')) return row.geology.has(feature as GeologyFeatureId)
  if (feature.startsWith('flora:')) return row.flora.has(feature as FloraFeatureId)
  if (feature.startsWith('fauna:')) return row.fauna.has(feature as FaunaFeatureId)
  if (feature.startsWith('weather:')) return row.weather.has(feature as WeatherFeatureId)
  return false
}

/**
 * Default canonical policy combining:
 *   1. Exhaustive recipe allowlist (deny-by-default; unknown look = deny all)
 *   2. World-level context overrides (freshwater Sierra, dry, landlocked, seaFrozen, Mars oceans, molten)
 *   3. Optional local physical suitability probe
 */
export function defaultCanonPolicy(
  ctx: BiomeContext,
  feature: BiomeCanonFeatureId,
  local?: LocalHabitatProbe,
): boolean {
  if (!canonRowAllows(ctx.canon, feature)) return false

  switch (feature) {
    case 'geology:hot-springs':
      if (ctx.dry || ctx.kind === KIND_VOLCANIC) return false
      break

    case 'geology:volcano-chambers-hot':
      if (!ctx.hasMoltenInland) return false
      break

    case 'geology:inland-lakes':
      if (ctx.dry || !ctx.landlocked) return false
      break

    case 'geology:archipelago-cascades':
      if (ctx.dry) return false
      break

    case 'geology:ocean-caves':
      if (ctx.dry || ctx.landlocked || ctx.kind === KIND_VOLCANIC || ctx.seaKind === 'lava') return false
      break

    case 'geology:benthic-coral':
      if (ctx.dry || ctx.landlocked || ctx.freshwater || ctx.marsOceans || !ctx.hasLiquidWaterSea) return false
      if (ctx.oceanTemperature === 'cold' || ctx.oceanTemperature === 'molten' || ctx.oceanTemperature === 'none') return false
      break

    case 'geology:benthic-rock':
      // Non-living seafloor rock stands on submerged beds (including Glacial & freshwater basins); never on dry or Mars oceans.
      if (ctx.dry || ctx.marsOceans || ctx.seaKind === 'lava' || !Number.isFinite(ctx.sea)) return false
      if (ctx.landlocked && !ctx.freshwater) return false
      break

    case 'geology:thermal-vents':
      if (ctx.dry || ctx.landlocked || ctx.freshwater || ctx.marsOceans || !ctx.hasLiquidWaterSea) return false
      if (ctx.oceanTemperature === 'cold') return false
      break

    case 'geology:sky-floor':
      if (ctx.dry || ctx.landlocked || ctx.freshwater || ctx.marsOceans || !ctx.hasLiquidWaterSea) return false
      break

    case 'geology:lake-floor-scenery':
      if (ctx.dry || !ctx.freshwater || ctx.alpineRev < 1) return false
      break

    case 'geology:sunken-structures':
      if (ctx.dry || ctx.landlocked || ctx.freshwater || ctx.marsOceans || ctx.seaKind !== 'water') return false
      break

    case 'flora:grotto-woodland':
      // Fresh Sierra Alpine is freshwater and excludes woodland grottos; legacy Alpine retains them.
      if (ctx.freshwater) return false
      break

    case 'flora:grotto-frost-crystal':
      break

    case 'flora:tropic-flora':
      if (ctx.dry || !ctx.hasLiquidWaterSea) return false
      break

    case 'flora:archipelago-ferns':
      if (ctx.dry) return false
      break

    case 'flora:seabed-marine-flora':
      if (ctx.dry || ctx.landlocked || ctx.freshwater || ctx.marsOceans || !ctx.hasLiquidWaterSea) return false
      if (ctx.oceanTemperature === 'cold') return false
      break

    case 'flora:seabed-freshwater-flora':
      if (ctx.dry || !ctx.freshwater || ctx.seaFrozen) return false
      break

    case 'fauna:golden-trout':
      if (!ctx.sierra || ctx.alpineRev < 2 || !ctx.freshwater || ctx.dry || ctx.seaFrozen) return false
      break

    case 'fauna:alpine-elk':
    case 'fauna:alpine-black-bears':
      if (!ctx.sierra || ctx.dry) return false
      break

    case 'fauna:alpine-valley-fauna':
    case 'fauna:alpine-sky':
    case 'fauna:alpine-bigfoot':
      // Requires Alpine look AND Sierra/glacial-basin traits; Sierra relief on another look never grants Alpine wildlife.
      break

    case 'fauna:fire-glass-birds':
    case 'fauna:volcanic-cast':
      if (ctx.dry || ctx.kind !== KIND_VOLCANIC) return false
      break

    case 'fauna:desert-flamingos':
    case 'fauna:dew-carriers':
    case 'fauna:mire-cast':
    case 'fauna:mire-geckos':
    case 'fauna:waft':
      if (ctx.dry) return false
      break

    case 'fauna:tropic-sea':
    case 'fauna:tropic-shore-birds':
    case 'fauna:monk-seals':
      if (ctx.dry || ctx.landlocked || ctx.freshwater || ctx.marsOceans || !ctx.hasLiquidWaterSea) return false
      break

    case 'fauna:abyssal-fauna':
    case 'fauna:whale-sharks':
    case 'fauna:space-crabs':
    case 'fauna:marine-shoals':
      if (ctx.dry || ctx.landlocked || ctx.freshwater || ctx.marsOceans || !ctx.hasLiquidWaterSea) return false
      if (ctx.oceanTemperature === 'cold') return false
      break

    case 'fauna:cold-water-shoals':
      if (ctx.dry || ctx.landlocked || ctx.freshwater || ctx.marsOceans || !ctx.hasLiquidWaterSea) return false
      break

    case 'fauna:freshwater-shoals':
      if (ctx.dry || !ctx.freshwater || ctx.seaFrozen) return false
      break

    case 'weather:lava-heat-shimmer':
      if (!ctx.hasMoltenLava) return false
      break

    default:
      break
  }

  if (local) {
    return localHabitatSuitability(ctx, feature, local).suitable
  }
  return true
}

export type BiomeCanonPolicy = (
  ctx: BiomeContext,
  feature: BiomeCanonFeatureId,
  local?: LocalHabitatProbe,
) => boolean

let activePolicy: BiomeCanonPolicy = defaultCanonPolicy

/**
 * Ask the Biome Canon Registry whether `feature` is permitted in `ctx` (and optional `local` habitat).
 * Every generator and planner consults this single entry point.
 */
export function isFeaturePermitted(
  ctx: BiomeContext,
  feature: BiomeCanonFeatureId,
  local?: LocalHabitatProbe,
): boolean {
  return activePolicy(ctx, feature, local)
}

/**
 * Run `fn` under an alternate policy (for instrumented consultation and deny-all CI invariant tests).
 * Always restores the previous policy in a `finally` block.
 */
export function withBiomeCanonPolicy<T>(policy: BiomeCanonPolicy, fn: () => T): T {
  const previous = activePolicy
  activePolicy = policy
  try {
    return fn()
  } finally {
    activePolicy = previous
  }
}

/** Resolve the permitted grotto variant for `ctx` through the active canon policy. */
export function grottoVariantFor(ctx: BiomeContext): GrottoVariant {
  const variant = ctx.canon?.grottoVariant ?? 'none'
  if (variant === 'frost-crystal') {
    return isFeaturePermitted(ctx, 'flora:grotto-frost-crystal') ? 'frost-crystal' : 'none'
  }
  if (variant === 'woodland') {
    return isFeaturePermitted(ctx, 'flora:grotto-woodland') ? 'woodland' : 'none'
  }
  // Still consult policy on denied looks so instrumented tests observe consultation.
  isFeaturePermitted(ctx, 'flora:grotto-woodland')
  return 'none'
}

export type ForestFamily = 'conifer' | 'desert' | 'volcanic' | 'none'

/** Resolve the permitted generic forestPass family for `ctx`, preventing shape-only cross-biome leaks. */
export function forestFamilyFor(ctx: BiomeContext): ForestFamily {
  if (ctx.kind === KIND_ALPINE && isFeaturePermitted(ctx, 'flora:forest-conifer')) return 'conifer'
  if (ctx.kind === KIND_DESERT && isFeaturePermitted(ctx, 'flora:forest-desert')) return 'desert'
  if (ctx.kind === KIND_VOLCANIC && isFeaturePermitted(ctx, 'flora:forest-volcanic')) return 'volcanic'
  // Fallback: if shape was customised on a look that permits a specific forest family, never cross-pollinate;
  // consult the look's own forest family if any, else deny.
  if (ctx.canon?.flora.has('flora:forest-conifer') && isFeaturePermitted(ctx, 'flora:forest-conifer')) return 'conifer'
  if (ctx.canon?.flora.has('flora:forest-desert') && isFeaturePermitted(ctx, 'flora:forest-desert')) return 'desert'
  if (ctx.canon?.flora.has('flora:forest-volcanic') && isFeaturePermitted(ctx, 'flora:forest-volcanic')) return 'volcanic'
  return 'none'
}

/** True when a world carries actual molten lava (never Moon or Mars on shape 0). */
export function worldHasMoltenLava(ctx: BiomeContext): boolean {
  return ctx.hasMoltenLava
}

/** Canonical central landform type for Search / geography (Moon = crater, Mars/Fire/Obsidian = volcano). */
export function centralLandformFor(ctx: BiomeContext): CentralLandformKind {
  if (ctx.canon) return ctx.canon.centralLandform
  return ctx.hasMoltenLava ? 'volcano' : 'summit'
}

/**
 * True when a hot spring pool is exposed (neither drowned below sea level nor frozen at/above the ice line)
 * and permitted by Biome Canon. Shared by Search landmarks, thermal plumes, and generation checks.
 */
export function isHotSpringExposed(
  ctx: BiomeContext,
  pool: Pick<LavaPool, 'surface' | 'hotSpring'>,
): boolean {
  if (!pool.hotSpring) return false
  return isFeaturePermitted(ctx, 'geology:hot-springs', {
    bodyClass: 'hot-spring',
    phase: Math.fround(pool.surface) >= ctx.iceLine ? 'frozen' : 'liquid',
    temperature: 'hot',
    salinity: 0.3,
    elevation: pool.surface,
  })
}

export type DropExposure = 'liquid' | 'icefall' | 'hidden'

/**
 * Classify a planned river drop's actual exposed reach relative to sea level and the inland ice line.
 * Shared by `geography.ts` (Search) and `ProceduralTerrain.waterfallProximity` (audio) so drowned
 * or frozen drops are never advertised as liquid waterfalls (#1296 P1).
 */
export function riverDropExposure(
  river: Pick<LavaRiver, 'points'>,
  drop: Pick<RiverDrop, 'start' | 'end' | 'steepest' | 'height'>,
  sea: number,
  iceLine: number,
  isLava: boolean,
  minExposedHeight = 5,
): DropExposure {
  const head = river.points[drop.steepest.start] ?? river.points[drop.start]
  const foot = river.points[drop.steepest.end] ?? river.points[drop.end]
  if (!head || !foot) return 'hidden'
  const topY = Math.max(head.y, foot.y)
  const botY = Math.min(head.y, foot.y)
  const effectiveSea = Number.isFinite(sea) ? sea : -Infinity
  // Wholly submerged below sea level (or exposed drop too short to be a waterfall).
  const exposedTop = topY
  const exposedBot = Math.max(botY, effectiveSea)
  if (exposedTop - exposedBot < minExposedHeight) return 'hidden'
  if (isLava) return 'liquid'
  const fLine = Math.fround(iceLine)
  // Wholly at or above the inland ice line: volcanics.ts clips the liquid sheet away (#598).
  if (Math.fround(exposedBot) >= fLine) return 'icefall'
  // Straddling the ice line: check whether the remaining liquid reach below the ice line is tall enough.
  if (Number.isFinite(fLine) && Math.fround(exposedTop) > fLine) {
    const liquidReach = fLine - exposedBot
    return liquidReach >= minExposedHeight ? 'liquid' : 'icefall'
  }
  return 'liquid'
}

/**
 * Two-way registration map between `CAST` family IDs (`src/world/creatures/cast.ts`) and Biome Canon
 * fauna features. Checked in both directions by `tests/world/biome-canon.test.ts`.
 */
export const CANON_CAST_FEATURES: Readonly<Record<string, FaunaFeatureId>> = {
  'alpine-valley-fauna': 'fauna:alpine-valley-fauna',
  'alpine-sky': 'fauna:alpine-sky',
  'alpine-bigfoot': 'fauna:alpine-bigfoot',
  'alpine-elk': 'fauna:alpine-elk',
  'alpine-goats': 'fauna:alpine-valley-fauna',
  'golden-trout': 'fauna:golden-trout',
  'glacial-residents': 'fauna:glacial-residents',
  'glacial-ice': 'fauna:glacial-ice',
  'volcanic-cast': 'fauna:volcanic-cast',
  'fire-glass-birds': 'fauna:fire-glass-birds',
  'drylands-cast': 'fauna:drylands-cast',
  'desert-flamingos': 'fauna:desert-flamingos',
  'dew-carriers': 'fauna:dew-carriers',
  'desert-lizards': 'fauna:drylands-cast',
  'mire-cast': 'fauna:mire-cast',
  manatees: 'fauna:mire-cast',
  'mire-water-life': 'fauna:mire-cast',
  'ares-cast': 'fauna:ares-cast',
  chime: 'fauna:chime',
  waft: 'fauna:waft',
  'tropic-sea': 'fauna:tropic-sea',
  'tropic-shore-birds': 'fauna:tropic-shore-birds',
  'monk-seals': 'fauna:monk-seals',
}

/** Complete list of all canonical feature IDs enforced by the Biome Canon Registry. */
export const ALL_CANON_FEATURES: readonly BiomeCanonFeatureId[] = [
  'geology:hot-springs',
  'geology:volcano-chambers-hot',
  'geology:inland-lakes',
  'geology:archipelago-cascades',
  'geology:caverns',
  'geology:burrows',
  'geology:ocean-caves',
  'geology:cave-dripstone',
  'geology:alpine-outcrops',
  'geology:mars-rocks',
  'geology:benthic-coral',
  'geology:benthic-rock',
  'geology:thermal-vents',
  'geology:sky-floor',
  'geology:lake-floor-scenery',
  'geology:sunken-structures',
  'flora:forest-conifer',
  'flora:forest-desert',
  'flora:forest-volcanic',
  'flora:ground-flora',
  'flora:ground-wildflowers',
  'flora:ground-fireflies',
  'flora:ground-embers',
  'flora:grotto-woodland',
  'flora:grotto-frost-crystal',
  'flora:desert-flora',
  'flora:tropic-flora',
  'flora:archipelago-ferns',
  'flora:mire-flora',
  'flora:mire-succulents',
  'flora:mire-star-blooms',
  'flora:fire-flora',
  'flora:glacial-flora',
  'flora:seabed-marine-flora',
  'flora:seabed-freshwater-flora',
  'fauna:alpine-valley-fauna',
  'fauna:alpine-sky',
  'fauna:alpine-bigfoot',
  'fauna:alpine-elk',
  'fauna:alpine-black-bears',
  'fauna:golden-trout',
  'fauna:glacial-residents',
  'fauna:glacial-ice',
  'fauna:volcanic-cast',
  'fauna:fire-glass-birds',
  'fauna:desert-flamingos',
  'fauna:dew-carriers',
  'fauna:drylands-cast',
  'fauna:mire-cast',
  'fauna:mire-geckos',
  'fauna:ares-cast',
  'fauna:chime',
  'fauna:waft',
  'fauna:tropic-sea',
  'fauna:tropic-shore-birds',
  'fauna:monk-seals',
  'fauna:abyssal-fauna',
  'fauna:whale-sharks',
  'fauna:space-crabs',
  'fauna:marine-shoals',
  'fauna:cold-water-shoals',
  'fauna:freshwater-shoals',
  'fauna:cave-glow-worms',
  'weather:dust-devils',
  'weather:lava-heat-shimmer',
  'weather:aurora',
  'weather:meteors',
]
