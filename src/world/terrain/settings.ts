/**
 * Terrain parameters. Shared by the room (scope 'world') and applied on slider release
 * (`deferred`) because regenerating the mesh and collider is a visible hitch.
 */
import { defineParam, type Param, worldSeed } from '../../../shared/params'
import {
  alpineAscent, alpineGeomorph, alpineGranite, alpineShelves, alpineIceLine, alpineRelief, alpineRevisionParam, alpineRiverBanks, alpineValleyPilot, planetRouteStyles, macroShapes, massifStyle, marsButtes,
  riverSeating, terrainCaves, terrainGridStep, terrainRidgeSmooth, terrainWaterwaysV2, worldArrivalCourt, worldSpaceBases,
} from '../../../shared/previewParams'
import type { DeviceClass } from '../../../shared/device'
import { floraLivingArrival } from '../../../shared/livingArrivalParams'
import { BIOME_CHOICE_NAMES, RECIPE_IDS } from '../../../shared/recipes'
import { LOOK_MARS } from './marsRegolith'

const P = { scope: 'world', group: 'Terrain', deferred: true } as const

export const terrainVolcanoHeight = defineParam({
  ...P, id: 'terrain.volcanoHeight', label: 'Volcano height', default: 540, min: 120, max: 640, step: 5,
})
export const terrainVolcanoRadius = defineParam({
  ...P, id: 'terrain.volcanoRadius', label: 'Volcano radius', default: 360, min: 220, max: 480, step: 5,
})
export const terrainCalderaSize = defineParam({
  ...P, id: 'terrain.calderaSize', label: 'Caldera size', default: 62, min: 30, max: 120, step: 1,
})
export const terrainDuneHeight = defineParam({
  ...P, id: 'terrain.duneHeight', label: 'Dune height (m)', default: 4, min: 0, max: 20, step: 0.5,
})
export const terrainRoughness = defineParam({
  ...P, id: 'terrain.roughness', label: 'Roughness', default: 0.5, min: 0, max: 1, step: 0.01,
})
export const terrainMesaHeight = defineParam({
  ...P, id: 'terrain.mesaHeight', label: 'Mountain height (m)', default: 120, min: 0, max: 360, step: 2,
})
export const terrainIslandRadius = defineParam({
  ...P, id: 'terrain.islandRadius', label: 'Island size (radius)', default: 800, min: 480, max: 824, step: 4,
})
export const terrainCoastWobble = defineParam({
  ...P, id: 'terrain.coastWobble', label: 'Coast capes and bays', default: 0.2, min: 0, max: 0.35, step: 0.01,
})
export const terrainCragDensity = defineParam({
  ...P, id: 'terrain.cragDensity', label: 'Mountain cover', default: 0.34, min: 0, max: 0.7, step: 0.01,
})
export const terrainSpireHeight = defineParam({
  ...P, id: 'terrain.spireHeight', label: 'Spire height (m)', default: 190, min: 0, max: 300, step: 5,
})

/**
 * 1: the world is land all the way round, with no sea (#762, the owner: an Alpine world "probably
 * doesn't even need an ocean... just lakes distributed throughout"). The island mask holds at land
 * everywhere and the world's water is its inland lakes. 0 on every world made before it.
 */
export const terrainLandlocked = defineParam({
  ...P, id: 'terrain.landlocked', label: 'Landlocked (no sea, inland lakes)', default: 0, min: 0, max: 1, step: 1,
})
/** 1: the trial of a great cave under a plain made by hand (#1999, caves/deep/). 0 everywhere else. */
export const terrainDeepCave = defineParam({
  ...P, id: 'terrain.deepCave', label: 'Great cave under the plain (trial)', default: 0, min: 0, max: 1, step: 1,
})
export const terrainLandShare = defineParam({
  ...P, id: 'terrain.landShare', label: 'Land share (0 all sea, 1 all land)', default: 0.5, min: 0.3, max: 0.85, step: 0.01,
})
/**
 * Landforms (landforms.ts): extra mountains on land, their kinds drawn from the seed with
 * odds set by the biome, and extra islands in the sea. Both clear of the central mountain,
 * the spawn pads and the roads in.
 */
export const terrainLandforms = defineParam({
  ...P, id: 'terrain.landforms', label: 'Extra mountains', default: 4, min: 0, max: 12, step: 1,
})
export const terrainIsles = defineParam({
  ...P, id: 'terrain.isles', label: 'Extra islands', default: 0, min: 0, max: 12, step: 1,
})
/**
 * The world's tile, stored as a power of two: 1024 × 2^value metres (shared/protocol.ts
 * tileSize), so the three old sizes 0, 1 and 2 are still exactly 1024, 2048 and 4096 m and
 * saved rooms and links keep their size. Shown and set in metres, in 256 m steps.
 */
export const terrainPlanetSize = defineParam({
  ...P, id: 'terrain.planetSize', label: 'Planet size (m)', default: 1, min: 0, max: 2, step: 0.0001,
  display: { offset: 0, scale: 1024, power: 2, step: 256 },
})
/**
 * Fords: on water worlds, rivers carry on across the roads as shallow fords and run down to
 * the sea, instead of stopping in a pool above each road. Enabled by default for water
 * rivers; lava rivers never ford. Players can restore the old river layout with the slider.
 */
export const terrainFords = defineParam({
  ...P, id: 'terrain.fords', label: 'Rivers ford the roads (0 off, 1 on)', default: 1, min: 0, max: 1, step: 1,
})
/**
 * Archipelago stepped cascades and giant fern groves (#571). Unified across channels.
 */
export const terrainArchipelagoCascades = defineParam({
  ...P, id: 'terrain.archipelagoCascades', label: 'Archipelago cascade shelves and fern groves',
  default: 1, min: 0, max: 1, step: 1,
})
/** Unified toggle for terrain-excavated underwater sea caves and coastal tide-grottos (#705). */
export const worldSeaCaves = defineParam<number>({
  ...P, id: 'world.seaCaves', label: 'Underwater sea caves and coastal grottos', group: 'World',
  default: 1, min: 0, max: 1, step: 1,
})
export const terrainHillRoads = defineParam({
  ...P, id: 'terrain.hillRoads', label: 'Highland and canyon roads', default: 1, min: 0, max: 2, step: 0.25,
})
export const terrainTreeCover = defineParam({
  ...P, id: 'terrain.treeCover', label: 'Plant cover (off: no worlds grow trees or cacti)', default: 0, min: 0, max: 1, step: 0.01,
})
export { worldAtmosphere } from '../../../shared/params'
/**
 * How roads are drawn: 0 as the planet's palette says (a made road on alpine worlds, worn
 * tracks elsewhere), 1 always a made road, 2 always a track. A look only: the road bed
 * under it, and how it drives, are the same.
 */
export const terrainRoadStyle = defineParam({
  id: 'terrain.roadStyle', label: 'Roads: 0 by planet, 1 made road, 2 worn track', group: 'Terrain', scope: 'world', default: 0, min: 0, max: 2, step: 1,
})
/** How much grass and small flowers grow. Read by groundcover.ts; not a regeneration. */
export const terrainGroundCover = defineParam({
  id: 'terrain.groundCover', label: 'Grass and flowers', group: 'Terrain', scope: 'world', default: 1, min: 0, max: 1, step: 0.05,
})
/**
 * A planet's own meadow. All four are looks only, read by groundcover.ts: none regenerates
 * the terrain, and all are shared, so every player in a room sees the same plants.
 */
/** Share of the planet's flowers and other small plants that grow; the grass is `terrain.groundCover`. */
export const terrainFlowers = defineParam({
  id: 'terrain.flowers', label: 'Flowers', group: 'Terrain', scope: 'world', default: 1, min: 0, max: 1, step: 0.05,
})
/** Turns every plant's colour round the colour wheel, in degrees: 0 keeps the planet's own palette. */
export const terrainFloraHue = defineParam({
  id: 'terrain.floraHue', label: 'Plant colour shift', group: 'Terrain', scope: 'world', default: 0, min: -180, max: 180, step: 5,
})
/** Reshuffles where plants grow and which colours they pick, without changing the ground: 0 is the planet's own. */
export const terrainFloraSeed = defineParam({
  id: 'terrain.floraSeed', label: 'Plant seed', group: 'Terrain', scope: 'world', default: 0, min: 0, max: 999, step: 1,
})
/** Fireflies and glowing spores after dark, on the planets that have them. */
export const terrainNightLife = defineParam({
  id: 'terrain.nightLife', label: 'Fireflies and spores at night', group: 'Terrain', scope: 'world', default: 1, min: 0, max: 1, step: 0.05,
})
/**
 * The SHAPE of the world: 0 a cone with a crater (lava lake, rivers and vents unless the
 * world is dry), 1 a great mesa with buttes, 2 a horn peak with ridged ranges. The colours
 * are a separate choice, the biome (`terrain.look`), so a planet is a shape plus a biome plus sliders.
 * See world/planets.ts for the recipes.
 */
export const terrainKind = defineParam({
  ...P, id: 'terrain.kind', label: 'Shape: 0 volcano, 1 mesa, 2 horn peak', default: 0, min: 0, max: 2, step: 1,
})
/**
 * The biome: the ground's palette, an index into terrain/palettes.ts. Also names the planet.
 * Players see it as "Biome"; the id keeps its old name so saved rooms and links still load.
 * The label lists the choices (names from shared/recipes.ts BIOME_CHOICE_NAMES) so the inspector
 * draws named buttons, not a slider. A merged world's look reads as a region of its world.
 */
export const terrainLook = defineParam({
  ...P, id: 'terrain.look',
  label: `Biome: ${BIOME_CHOICE_NAMES.map((name, i) => `${i} ${name}`).join(', ')}`,
  default: 0, min: 0, max: RECIPE_IDS.length - 1, step: 1,
})
/** Where snow starts, as a fraction of the summit's height. 2 is above everything: no snow. */
export const terrainSnowLine = defineParam({
  ...P, id: 'terrain.snowLine', label: 'Snow line (share of summit height, 2 none)', default: 2, min: 0, max: 2, step: 0.01,
})
/** A dry world has no lake, rivers, pools or vents. Sink the sea level below -60 to drain the sea too. */
export const terrainDry = defineParam({
  ...P, id: 'terrain.dry', label: 'Dry world: no lake or rivers (0 off, 1 on)', default: 0, min: 0, max: 1, step: 1,
})
/** Mars keeps its dry landforms and has sea water without river generation. */
export const terrainMarsOceans = defineParam({
  ...P, id: 'terrain.marsOceans', label: 'Mars: oceans without rivers', default: 0, min: 0, max: 1, step: 1,
})

export function hasMarsOceans(settings: Pick<TerrainSettings, 'look' | 'marsOceans'>): boolean {
  return settings.look === LOOK_MARS && (settings.marsOceans ?? 0) > 0
}
/** Impact craters over the open ground: 0 none, 1 saturated. */
export const terrainCraters = defineParam({
  ...P, id: 'terrain.craters', label: 'Impact craters', default: 0, min: 0, max: 1, step: 0.01,
})
/** What the sea is made of. A look and feel choice: it does not change the shape of the land. */
export const worldSeaKind = defineParam({
  id: 'world.seaKind', label: 'Sea: 0 lava, 1 water', group: 'World', scope: 'world', default: 0, min: 0, max: 1, step: 1,
})
export const KIND_VOLCANIC = 0
export const KIND_DESERT = 1
export const KIND_ALPINE = 2
/** The look whose ground carries alpine tundra and painted meadow flowers. */
export const LOOK_ALPINE = 2

/** Everything generation depends on besides the seed. Plain data so tests need no registry. */
export interface TerrainSettings {
  planetRouteStyles: number
  massifStyle: number
  /** 1: Alpine mountain flanks develop granite faces, joints and benches. */
  alpineGranite?: number
  /** Solid Mars layered buttes and wind-cut yardangs, independent of the Mars heightfield (#895). */
  marsButtes?: number
  /** 1: Treeless Alpine valley and raised bedrock lookout on seed 373048 (#572). */
  alpineValleyPilot?: number
  /** Enable the landscape on Alpine worlds and the surveyed route on seed 373048. */
  alpineAscent?: number
  /** Fresh Ascent playtests can reshape the valley without changing older rooms. */
  alpineRelief?: number
  /** The Alpine world revision stamped at creation (#762): test it with alpineRevision(). */
  alpineRevision?: number
  /** 1: stream-power and glacial geomorphology over the Alpine mountains (#807, alpineGeomorph.ts). */
  alpineGeomorph?: number
  /** 1: drivable granite shelves on the ordinary hillsides (#820, alpineGeo/shelves.ts). */
  alpineShelves?: number
  /** 1: steep river reaches cut into the rock, with shoulders (#816, carveRiverChannelV2 in lava.ts). */
  alpineRiverBanks?: number
  macroShapes: number
  /** 1: rivers are seated in the ground and blended into still liquid (previewParams.ts riverSeating). */
  riverSeating: number
  /** 1: Archipelago broad stepped cascade shelves and giant fern groves (#571). */
  archipelagoCascades?: number
  /** 1: bank-contained waterways, vaulted spring caverns, and watershed river routing (#569). */
  waterwaysV2?: number
  /** 1: caves are welded into their slopes and a prototype cavern is cut (previewParams.ts terrainCaves). */
  caves: number
  /** 1: terrain-excavated underwater sea caves and coastal tide-grottos on ocean worlds (#705). */
  seaCaves?: number
  volcanoHeight: number
  volcanoRadius: number
  calderaSize: number
  duneHeight: number
  roughness: number
  /** Height of the mountain massifs. The id keeps its old name so saved rooms still load. */
  mesaHeight: number
  islandRadius: number
  coastWobble: number
  cragDensity: number
  spireHeight: number
  /** The shape: KIND_VOLCANIC (cone), KIND_DESERT (mesa) or KIND_ALPINE (horn). */
  kind: number
  /** Palette index, see palettes.ts. */
  look: number
  /** Snow starts at this fraction of the summit height; 2 or more means none. */
  snowLine: number
  /** 1: Alpine inland water freezes where its surface reaches the snow line. */
  alpineIceLine?: number
  /** 1: no lake, rivers, pools or vents. */
  dry: number
  marsOceans?: number
  /** 0..1 density and depth of impact craters. */
  craters: number
  /** 0..1 share of the tile that is land. */
  landShare: number
  /** 1: land all the way round, no sea; its water is inland lakes (terrainLandlocked). */
  landlocked?: number
  /** 1: the trial of a great cave (terrainDeepCave). */
  deepCave?: number
  /** How many extra mountains stand on land (landforms.ts). */
  landforms: number
  /** How many extra islands stand in the sea (landforms.ts). */
  isles: number
  /** The tile as a power of two: 1024 × 2^planetSize metres (0, 1, 2 are 1, 2, 4 km). */
  planetSize: number
  /** Physical heightfield cell spacing in metres: 4 standard (513x513 at 2 km), 2 high detail (1025x1025 at 2 km). */
  gridStep?: number
  /** 0..1 share of the land in forest. */
  treeCover: number
  /** 1 when rivers ford the roads and reach the sea (water worlds only). */
  fords: number
  /** 0 off, 1 default, up to 2 denser scenic roads through hills and canyons. */
  hillRoads: number
  /** 1 places overlook stations. 2 fits the planet's featured district and arrival lane. */
  spaceBases?: number
  /** The connected complex at the primary arrival pad, independent of secondary bases. */
  arrivalCourt?: number
  /** 1: curvature- and slope-aware Nyquist ridge smoothing after landform generation (#1352). */
  ridgeSmooth?: number
  /**
   * 1: the fuller planting of landings, shores and seabed (#864). Read it from the world's own
   * settings, never from the registry: the terrain worker plants the forest and sees only these.
   */
  livingArrival?: number
}

export const TERRAIN_PARAMS: Record<keyof TerrainSettings, Param<number>> = {
  planetRouteStyles,
  massifStyle,
  alpineGranite,
  marsButtes,
  alpineValleyPilot,
  alpineAscent,
  alpineRelief,
  alpineRevision: alpineRevisionParam,
  alpineGeomorph,
  alpineShelves,
  alpineRiverBanks,
  macroShapes,
  riverSeating,
  archipelagoCascades: terrainArchipelagoCascades,
  waterwaysV2: terrainWaterwaysV2,
  caves: terrainCaves,
  seaCaves: worldSeaCaves,
  volcanoHeight: terrainVolcanoHeight,
  volcanoRadius: terrainVolcanoRadius,
  calderaSize: terrainCalderaSize,
  duneHeight: terrainDuneHeight,
  roughness: terrainRoughness,
  mesaHeight: terrainMesaHeight,
  islandRadius: terrainIslandRadius,
  coastWobble: terrainCoastWobble,
  cragDensity: terrainCragDensity,
  spireHeight: terrainSpireHeight,
  kind: terrainKind,
  look: terrainLook,
  snowLine: terrainSnowLine,
  alpineIceLine,
  dry: terrainDry,
  marsOceans: terrainMarsOceans,
  craters: terrainCraters,
  landShare: terrainLandShare,
  landlocked: terrainLandlocked,
  deepCave: terrainDeepCave,
  landforms: terrainLandforms,
  isles: terrainIsles,
  planetSize: terrainPlanetSize,
  gridStep: terrainGridStep,
  treeCover: terrainTreeCover,
  fords: terrainFords,
  hillRoads: terrainHillRoads,
  spaceBases: worldSpaceBases,
  arrivalCourt: worldArrivalCourt,
  ridgeSmooth: terrainRidgeSmooth,
  livingArrival: floraLivingArrival,
}

/** An older saved generator request may omit the preview selector. */
export function massifArchetype(s: TerrainSettings): number {
  if (!s.massifStyle) return 0
  if (s.massifStyle > 1) return s.massifStyle - 1
  // Volcanic, Obsidian, and Ares IV's shield.
  if (s.look === 0 || s.look === 5 || s.look === 9) return 1
  if (s.look === 2 || s.look === 3 || s.look === 4 || s.look === 7) return 2
  return 3
}

/** Param ids whose change regenerates the terrain. */
export const TERRAIN_PARAM_IDS: ReadonlySet<string> = new Set<string>([
  worldSeed.def.id,
  ...Object.values(TERRAIN_PARAMS).map((p) => p.def.id),
])

/**
 * The Alpine world revision a world was made with (#762): 0 for every world made before it was stamped. Any
 * collision-changing Alpine work gates on this one number, so a saved world keeps its ground and scenery.
 */
export function alpineRevision(settings: Pick<TerrainSettings, 'alpineRevision'>): number {
  const r = Number(settings.alpineRevision ?? 0)
  return Number.isFinite(r) ? Math.max(0, Math.round(r)) : 0
}

/**
 * Whether a world is landlocked (#762): terrain.landlocked set, or an Alpine world of revision 2 or
 * later, which is landlocked with lakes throughout by its revision alone (so `?alpineRevision=2` is
 * the whole of it). No sea; its water is its inland lakes.
 */
export function isLandlocked(settings: Pick<TerrainSettings, 'landlocked' | 'kind' | 'alpineRevision'>): boolean {
  return Number(settings.landlocked) > 0 || (settings.kind === KIND_ALPINE && alpineRevision(settings) >= 2)
}

/** Validated physical heightfield spacing in metres (`2` or `4`). Omitted / saved worlds stay at `4`. */
export function terrainCellStep(settings?: Pick<TerrainSettings, 'gridStep'>): 2 | 4 {
  const raw = Number(settings?.gridStep ?? 4)
  return Number.isFinite(raw) && Math.round(raw) <= 2 ? 2 : 4
}

export interface GridStepTierInput {
  /** Explicit URL/field switch override (`?gridStep=2` or `?gridStep=4`). Wins over automatic tiering. */
  override?: 2 | 4 | null
  deviceClass?: DeviceClass
  /** Quality level `0..5` (3 = High, 4 = Cinematic, 5 = Ultra). */
  qualityLevel?: number
  /** `navigator.deviceMemory` in GiB when exposed by the browser. */
  deviceMemory?: number
  /** `navigator.hardwareConcurrency` fallback when `deviceMemory` is unavailable (Safari/Firefox). */
  hardwareConcurrency?: number
  /** `terrain.planetSize` exponent (`<= 1` is `<= 2048 m`; 4 km worlds stay at 4 m unless forced). */
  planetSize?: number
  /** True only in a real browser environment so Node/unit tests default deterministically to 4 m. */
  hasBrowser?: boolean
}

/**
 * Capability predicate for opt-in 2 m physical heightfield eligibility (#1352 Phase 4).
 *
 * Because `terrain.gridStep` is world-scoped (2 m shifts road/cave/base placement relative to 4 m),
 * fresh public worlds stay at 4 m by default so Desktop hosts never push 1025x1025 grids onto
 * joining phones or low-RAM clients. Callers use this helper to decide whether a local device is
 * eligible for 2 m (explicit `?gridStep=2`/`4` always wins; phones, tablets, `< 8 GiB` RAM,
 * Minimal/Low/Medium quality, and 4 km tiles return 4).
 */
export function recommendedGridStep(input: GridStepTierInput = {}): 2 | 4 {
  if (input.override === 2 || input.override === 4) return input.override
  const hasBrowser = input.hasBrowser ?? (typeof window !== 'undefined' && typeof navigator !== 'undefined')
  if (!hasBrowser) return 4
  if (input.deviceClass !== 'desktop') return 4
  const level = Number(input.qualityLevel ?? 0)
  if (!Number.isFinite(level) || level < 3) return 4
  const planetSize = Number(input.planetSize ?? 1)
  if (!Number.isFinite(planetSize) || planetSize > 1.001) return 4
  const nav = typeof navigator !== 'undefined' ? (navigator as Navigator & { deviceMemory?: number }) : undefined
  const mem = input.deviceMemory !== undefined ? input.deviceMemory : nav?.deviceMemory
  if (typeof mem === 'number' && Number.isFinite(mem)) return mem >= 8 ? 2 : 4
  const cores = input.hardwareConcurrency !== undefined ? input.hardwareConcurrency : nav?.hardwareConcurrency
  if (typeof cores === 'number' && Number.isFinite(cores)) return cores >= 8 ? 2 : 4
  return 4
}

export function defaultTerrainSettings(): TerrainSettings {
  return {
    planetRouteStyles: planetRouteStyles.def.default,
    massifStyle: massifStyle.def.default,
    alpineGranite: alpineGranite.def.default,
    marsButtes: marsButtes.def.default,
    alpineValleyPilot: alpineValleyPilot.def.default,
    alpineAscent: alpineAscent.def.default,
    alpineRelief: alpineRelief.def.default,
    alpineRevision: alpineRevisionParam.def.default,
    alpineGeomorph: alpineGeomorph.def.default,
    alpineShelves: alpineShelves.def.default,
    alpineRiverBanks: alpineRiverBanks.def.default,
    macroShapes: macroShapes.def.default,
    riverSeating: riverSeating.def.default,
    archipelagoCascades: terrainArchipelagoCascades.def.default,
    waterwaysV2: terrainWaterwaysV2.def.default,
    caves: terrainCaves.def.default,
    seaCaves: worldSeaCaves.def.default,
    volcanoHeight: terrainVolcanoHeight.def.default,
    volcanoRadius: terrainVolcanoRadius.def.default,
    calderaSize: terrainCalderaSize.def.default,
    duneHeight: terrainDuneHeight.def.default,
    roughness: terrainRoughness.def.default,
    mesaHeight: terrainMesaHeight.def.default,
    islandRadius: terrainIslandRadius.def.default,
    coastWobble: terrainCoastWobble.def.default,
    cragDensity: terrainCragDensity.def.default,
    spireHeight: terrainSpireHeight.def.default,
    kind: terrainKind.def.default,
    look: terrainLook.def.default,
    snowLine: terrainSnowLine.def.default,
    alpineIceLine: alpineIceLine.def.default,
    dry: terrainDry.def.default,
    marsOceans: terrainMarsOceans.def.default,
    craters: terrainCraters.def.default,
    landShare: terrainLandShare.def.default,
    landlocked: terrainLandlocked.def.default,
    deepCave: terrainDeepCave.def.default,
    landforms: terrainLandforms.def.default,
    isles: terrainIsles.def.default,
    planetSize: terrainPlanetSize.def.default,
    gridStep: terrainGridStep.def.default,
    treeCover: terrainTreeCover.def.default,
    fords: terrainFords.def.default,
    hillRoads: terrainHillRoads.def.default,
    spaceBases: worldSpaceBases.def.default,
    arrivalCourt: worldArrivalCourt.def.default,
    ridgeSmooth: terrainRidgeSmooth.def.default,
    livingArrival: floraLivingArrival.def.default,
  }
}

export function currentTerrainSettings(): TerrainSettings {
  return {
    planetRouteStyles: planetRouteStyles.value,
    massifStyle: massifStyle.value,
    alpineGranite: alpineGranite.value,
    marsButtes: marsButtes.value,
    alpineValleyPilot: alpineValleyPilot.value,
    alpineAscent: alpineAscent.value,
    alpineRelief: alpineRelief.value,
    alpineRevision: alpineRevisionParam.value,
    alpineGeomorph: alpineGeomorph.value,
    alpineShelves: alpineShelves.value,
    alpineRiverBanks: alpineRiverBanks.value,
    macroShapes: macroShapes.value,
    riverSeating: riverSeating.value,
    archipelagoCascades: terrainArchipelagoCascades.value,
    waterwaysV2: terrainWaterwaysV2.value,
    caves: terrainCaves.value,
    seaCaves: worldSeaCaves.value,
    volcanoHeight: terrainVolcanoHeight.value,
    volcanoRadius: terrainVolcanoRadius.value,
    calderaSize: terrainCalderaSize.value,
    duneHeight: terrainDuneHeight.value,
    roughness: terrainRoughness.value,
    mesaHeight: terrainMesaHeight.value,
    islandRadius: terrainIslandRadius.value,
    coastWobble: terrainCoastWobble.value,
    cragDensity: terrainCragDensity.value,
    spireHeight: terrainSpireHeight.value,
    kind: terrainKind.value,
    look: terrainLook.value,
    snowLine: terrainSnowLine.value,
    alpineIceLine: alpineIceLine.value,
    dry: terrainDry.value,
    marsOceans: terrainMarsOceans.value,
    craters: terrainCraters.value,
    landShare: terrainLandShare.value,
    landlocked: terrainLandlocked.value,
    deepCave: terrainDeepCave.value,
    landforms: terrainLandforms.value,
    isles: terrainIsles.value,
    planetSize: terrainPlanetSize.value,
    gridStep: terrainGridStep.value,
    treeCover: terrainTreeCover.value,
    fords: terrainFords.value,
    hillRoads: terrainHillRoads.value,
    spaceBases: worldSpaceBases.value,
    arrivalCourt: worldArrivalCourt.value,
    ridgeSmooth: terrainRidgeSmooth.value,
    livingArrival: floraLivingArrival.value,
  }
}
