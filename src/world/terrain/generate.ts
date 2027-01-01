/**
 * Procedural island world: a pure function of (seed, settings).
 *
 * Every world is one island. The most interesting thing, a volcano with a lava lake, stands
 * at the centre. Players spawn on pads around a ring near the coast, facing inward, and the
 * liquid (lava or water) runs to the horizon in every direction, so the map pushes players
 * toward each other instead of letting them wander off across an endless plain.
 *
 * The recipe follows the MapMagic graphs shipped with Mira (Tholus and Xylia), which were
 * built the same way: a radial form for the island, terraced noise for the ground, a chain
 * of cellular Voronoi for the mountains, and a shore at the waterline.
 *
 * Generation is a list of passes over one height grid:
 *
 *   layout  pick directions and feature positions from the seed
 *   shape   sample the analytic height field onto the grid
 *   roads   plan graded roads and level the ground under them (roads.ts)
 *   lava    caldera lake, rivers with carved channels, pools (lava.ts)
 *   vents   flame, ember and smoke emitter anchors (lava.ts)
 *
 * Heights are metres above the sea surface, which is 0. Nothing here touches three.js,
 * Rapier or the DOM, so it runs in tests, a worker or a server unchanged. See noise.ts for
 * the determinism rules this file must follow.
 */
import { defaultLiquid, tagInland } from './inlandLiquid'
import { sealSeam } from './sampler'
import { beginFireRelief, type FireRegions } from './fireRegions'
import { fireLand } from './fireLand'
import { fireApronPass } from './fireApron'
import { fireCountryStudy } from './fireCountryStudy'
import { fireSinksStudy, oceanlessStudy } from './fireSinksStudy'
import { bladePass, type BladeCluster, type Shelf } from './obsidianBlades/layout'
import { hasPonds, pondPass, sculptPass, type SculptStamp } from './sculpt'
import { keepOffPass, scatterPass, type KeepOut, type ScatterStamp } from './scatter'
import { standingForestPasses } from './standingForest'
import { playerRiversPass, playerRoadsPass, type PathTuning, type PlayerPaths } from './playerPaths'
import { createPfbmRow, createPperlinRow, fillPperlinRow, hash2, perlin, pfbm, pfbmAtX, phash2, pperlin, pperlinAtX, preparePfbmRow, preparePperlinRow, pridged, ridged, rng, smoothstep, subSeed, type PperlinRow } from './noise'
import { type LavaFeatures, type Vent, summitLakeDepth, LAKE_DEPTH, lavaPass, ventsPass } from './lava'
import { forestKindsPlanted, forestPass, onCliffFace, TREE_STRIDE } from './forest'
import type { ArchSite } from '../arch/contract'
import { sierraBasinPass } from './glacialBasin'
import { usesGlacialBasinPasses } from './worldTraits'
import { cliffShelterPass, findMultiLakeCliffShelter } from './caves/cliffShelter'
import { type MonumentPlacement, monumentPass } from './monumentLayout'
import { type ArchPlacement, archPass } from './archLayout'
import { type ArchitecturePlacement, architecturePass, connectRampRoadsPass } from './architectureLayout'
import { type SpaceBasePlacement, spaceBasesPass } from '../architecture/spaceBaseLayout'
import { type SpringCavePlacement, springCavesPass } from './springCaveLayout'
import { archipelagoCascadesPass } from './archipelagoCascades'
import type { CavernPlacement, CaveRoom } from './caves/cavernShape'
import type { WaterBody } from '../water/waterBody'
import { type InlandLake, inlandLakesPass } from './inlandLakes'
import type { MarsRock } from './marsRockLayout'
import { cavernPass, carveCavern, surveyCavernSites } from './caves/cavernLayout'
import { shapedHillPasses } from './caves/shapedHill'
import { seaCavesPass } from './caves/seaCaveLayout'
import { alpineTurnoutPass } from './alpineTurnout'
import { alpineAscentPass, type AlpineAscentRegion } from './alpineAscent'
import { alpineLandformPass } from './alpineLandform'
import { alpineAscentActive } from './alpineValley'
import { alpineGeomorphPass, graniteShelvesPass, benchPatchesPass } from './alpineGeo/pass'
import type { GraniteShelf } from './alpineGeo/shelves'
import type { BenchLink, BenchPatch } from './alpineGeo/benchPatches'
import { type BaselineTerrainSnapshot, type Road, roadsPass } from './roads'
import { KIND_ALPINE, KIND_DESERT, KIND_VOLCANIC, LOOK_ALPINE, alpineRevision, hasMarsOceans, isLandlocked, massifArchetype, terrainCellStep, type TerrainSettings } from './settings'
import { crownHeight, crownReach, hasGlassCrown, massifRelief } from './massif'
import { graniteBench } from './alpineGranite'
import type { FireHistory } from './fireHistory'
import { type FireFissures, coolFissuresWhereShaped, fireFissuresPass } from './fireFissures'
import { LOOK_BADLANDS, LOOK_KALRAITH, badlandsProvinces, kalraithObsidianGeology, obsidianCleavageProfile, type BadlandsProvinces, type KalraithObsidianGeology } from './regionalGeology'
import { tileSize } from '../../../shared/protocol'
import { type Isle, type Peak, isleMask, peaksHeight, peaksVolcanic, placeIsles, placePeaks, wrapDelta } from './landforms'

/** Tile sides in metres for the old planet sizes 0 (small), 1 (medium) and 2 (large); see tileSize. */
export const PLANET_SIZES = [1024, 2048, 4096] as const
export const DEFAULT_WORLD_SIZE = 2048
/** Samples per side. 513 gives 4 m cells; see the report in tests/world for timings. */
export const DEFAULT_RESOLUTION = 513
/** The liquid surface around the island. All heights are measured from it. */
export const SEA_LEVEL = 0
/** Height of the open plains and of every spawn pad above the sea. */
export const SPAWN_LEVEL = 14
/** Radius of the level arrival area around the single deck. */
export const SPAWN_FLAT_RADIUS = 26
export const SPAWN_BLEND_RADIUS = 80
/** Spawn pads around the island. */
export const SPAWN_PADS = 1
/** Spawn ring radius as a fraction of the island radius. See `spawnRingRadius`. */
export const SPAWN_RING = 0.74
/** roadDist value meaning "no road nearby". */
export const ROAD_DIST_CAP = 64
/** The ring road round the volcano's foot runs at this multiple of the cone radius. */
export const FOOT_RING = 1.04
/** Drop from the summit to the crater floor: far enough to be a fall, near enough to see the lava. */
export const CRATER_DEPTH = 15
/** Radius of the rim road, on the flat summit just outside the crater's crown. */
export function rimRadius(v: Volcano): number {
  return v.calderaRadius * 1.45 + 4
}
/** The flat summit reaches this far outside the rim road, so the road has ground both sides. */
const SUMMIT_MARGIN = 32
/** Depth of the sea floor far from shore. */
const SEA_DEPTH = 60

export interface Volcano {
  x: number
  z: number
  /** Summit height of the uncut cone above its base. */
  height: number
  /** Base radius on the steep side. */
  radius: number
  /** Unit vector along the long, gentler flank: the one the road climbs. */
  gentleX: number
  gentleZ: number
  /** How much longer the gentle flank is than the steep one. */
  gentleStretch: number
  calderaRadius: number
  /** Raised lip around the caldera. */
  lipHeight: number
  /** Caldera floor height: the lava lake sits just above it. */
  floorHeight: number
}

/** Kept for data compatibility: island worlds have no mesas. */
export interface Mesa {
  x: number
  z: number
  radius: number
  height: number
  tiered: boolean
  seed: number
}

/** A flat spawn area near the coast. */
export interface SpawnPad {
  x: number
  z: number
  /** Unit vector from the island centre out to the pad. Players face the other way. */
  dirX: number
  dirZ: number
}

/**
 * The slowly varying noise layers (coastline, domain warp, rolling ground, where mountains
 * stand) change over hundreds of metres, so evaluating them at every 4 m sample is wasted
 * work. They are computed once on a lattice `step` metres apart and read back with
 * bilinear interpolation, which costs a few array reads instead of a noise evaluation.
 * The lattice is fixed in world metres, so the terrain is the same at every resolution.
 */
export interface LowFields {
  /** Lattice spacing in metres. */
  step: number
  /** Lattice points per side. */
  n: number
  half: number
  coast: Float32Array
  /** Where land lies beyond the main island. */
  continent: Float32Array
  warpX: Float32Array
  warpZ: Float32Array
  roll: Float32Array
  mask: Float32Array
  duneWarp: Float32Array
}

const FIELD_STEP = 16

/**
 * The tile's side in metres for the world being generated. Every noise layer is asked for
 * a wavelength in metres and snapped to a whole number of repeats across the tile, so the
 * terrain repeats exactly at the tile's width and the world can wrap.
 */
let TILE = 2048

/** Whole number of noise cells across the tile for a frequency in cycles per metre. */
function cells(frequency: number): number {
  const c = Math.round(TILE * frequency)
  return c < 1 ? 1 : c
}

// Bit-exact tile frequency cache (same IEEE-754 c and c/TILE values, avoiding per-sample Math.round + div).
let cachedTile = -1
let cDetail = 0, kDetail = 0
let cCragMask = 0, kCragMask = 0
let cRidge = 0, kRidge = 0
let cSpireRidge = 0, kSpireRidge = 0
let cObsCleavage = 0, kObsCleavage = 0
let cObsShard = 0
let cDuneU = 0, cDuneW = 0
let cMassif0 = 0, cMassif1 = 0, cMassif2 = 0
let cSpire = 0
let cCrater0 = 0, cellCrater0 = 0, cCrater1 = 0, cellCrater1 = 0, cCrater2 = 0, cellCrater2 = 0

function syncTileCache(): void {
  if (cachedTile === TILE) return
  cachedTile = TILE
  cDetail = cells(0.05); kDetail = cDetail / TILE
  cCragMask = cells(0.009); kCragMask = cCragMask / TILE
  cRidge = cells(0.0052); kRidge = cRidge / TILE
  cSpireRidge = cells(0.014); kSpireRidge = cSpireRidge / TILE
  cObsCleavage = cells(0.021); kObsCleavage = cObsCleavage / TILE
  cObsShard = cells(1 / 46)
  cDuneU = cells(0.017)
  cDuneW = cells(0.005)
  cMassif0 = cells(1 / 150)
  cMassif1 = cells(1 / 75)
  cMassif2 = cells(1 / 37.5)
  cSpire = cells(1 / 230)
  cCrater0 = cells(1 / 520); cellCrater0 = TILE / cCrater0
  cCrater1 = cells(1 / 210); cellCrater1 = TILE / cCrater1
  cCrater2 = cells(1 / 84); cellCrater2 = TILE / cCrater2
}

function computeFields(size: number, S: TerrainLayout['seeds']): LowFields {
  const half = size / 2
  // One lattice point more than a whole tile: the last row and column repeat the first.
  const n = Math.round(size / FIELD_STEP) + 1
  const make = () => new Float32Array(n * n)
  const F: LowFields = {
    step: size / (n - 1), n, half, coast: make(), continent: make(), warpX: make(), warpZ: make(), roll: make(), mask: make(), duneWarp: make(),
  }
  const cCoast = cells(0.0017), kCoast = cCoast / TILE
  const cCont = cells(0.0011), kCont = cCont / TILE
  const cWarp = cells(0.0024), kWarp = cWarp / TILE
  const cRoll = cells(0.0021), kRoll = cRoll / TILE
  const cMask = cells(0.0031), kMask = cMask / TILE
  const cDune = cells(0.004), kDune = cDune / TILE
  const coastRow = createPfbmRow(2)
  const contRow = createPfbmRow(3)
  const warpXRow = createPperlinRow()
  const warpZRow = createPperlinRow()
  const maskRow = createPperlinRow()
  for (let iz = 0; iz < n; iz++) {
    const z = -half + iz * F.step
    const row = iz * n
    preparePfbmRow(z * kCoast, S.coast, 2, cCoast, coastRow)
    preparePfbmRow(z * kCont, S.continent, 3, cCont, contRow)
    preparePperlinRow(z * kWarp, S.warpX, cWarp, warpXRow)
    preparePperlinRow(z * kWarp, S.warpZ, cWarp, warpZRow)
    preparePperlinRow(z * kMask, S.cragMask, cMask, maskRow)
    for (let ix = 0; ix < n; ix++) {
      const x = -half + ix * F.step
      const i = row + ix
      F.coast[i] = pfbmAtX(x * kCoast, cCoast, coastRow)
      // Continents: broad shapes, two or three across a medium tile, with ragged edges.
      F.continent[i] = pfbmAtX(x * kCont, cCont, contRow)
      const wx = 60 * pperlinAtX(x * kWarp, cWarp, warpXRow)
      const wz = 60 * pperlinAtX(x * kWarp, cWarp, warpZRow)
      F.warpX[i] = wx
      F.warpZ[i] = wz
      F.roll[i] = pfbm((x + wx) * kRoll, (z + wz) * kRoll, S.roll, 2, cRoll, cRoll)
      F.mask[i] = pperlinAtX(x * kMask, cMask, maskRow)
      F.duneWarp[i] = pperlin((x + wx) * kDune, (z + wz) * kDune, S.dune + 3, cDune, cDune)
    }
  }
  return F
}

// Lattice cell of the current sample, set by `locate` and read by `field`. Module level
// state avoids allocating per sample.
let fI = 0
let fX = 0
let fZ = 0
let fN = 0

function locate(F: LowFields, x: number, z: number): void {
  let gx = (x + F.half) / F.step
  let gz = (z + F.half) / F.step
  const max = F.n - 1.001
  gx = gx < 0 ? 0 : gx > max ? max : gx
  gz = gz < 0 ? 0 : gz > max ? max : gz
  const ix = Math.floor(gx)
  const iz = Math.floor(gz)
  fX = gx - ix
  fZ = gz - iz
  fN = F.n
  fI = iz * F.n + ix
}

/** Locate only the X column for a row whose `fZ`, `fN`, and `rowBase = iz * F.n` were hoisted. */
function locateX(F: LowFields, x: number, rowBase: number): void {
  let gx = (x + F.half) / F.step
  const max = F.n - 1.001
  gx = gx < 0 ? 0 : gx > max ? max : gx
  const ix = Math.floor(gx)
  fX = gx - ix
  fI = rowBase + ix
}

/** Bilinear read of one lattice layer at the located sample. */
function field(a: Float32Array): number {
  const p = a[fI] + (a[fI + 1] - a[fI]) * fX
  const q = a[fI + fN] + (a[fI + fN + 1] - a[fI + fN]) * fX
  return p + (q - p) * fZ
}

export interface TerrainLayout {
  massif: number
  half: number
  volcano: Volcano
  /** Always empty on island worlds. Kept so older consumers still iterate safely. */
  cones: Volcano[]
  mesas: Mesa[]
  /** Mean radius of the coastline. */
  islandRadius: number
  /** Extra islands in the sea, and extra mountains on land (landforms.ts). */
  isles: Isle[]
  peaks: Peak[]
  /** Continent noise above this is land. Lower means more land. */
  continentLevel: number
  /** Radius of the ring the spawn pads sit on. */
  spawnRadius: number
  /** Height of the flat summit the rim road runs on. */
  summitHeight: number
  /** On a world a player has shaped, what the elevation bands were measured against before (elevationZones.ts zoneTop). */
  zoneTop?: number
  /** Arrival and scenic endpoints used to route the outer road network. */
  routeAnchors: SpawnPad[]
  /** Only the arrival endpoint has a graded pad. */
  spawns: SpawnPad[]
  /** Unit wind direction: dune crests run across it. */
  windX: number
  windZ: number
  /** Direction of the summit crater overflow spillway breach, if any. */
  spillway?: { dirX: number; dirZ: number } | null
  /** Slowly varying noise layers, precomputed on a coarse lattice. See `LowFields`. */
  fields: LowFields
  seeds: {
    warpX: number; warpZ: number; coast: number; roll: number; ridge: number; crag: number; cragMask: number
    spire: number; dune: number; detail: number; gully: number; rim: number; approach: number; continent: number
  }
}

export interface TerrainData {
  fireRegions?: FireRegions
  /** Study #1992. Deposit share, same lattice as heights, duplicate edges included. */
  fireSoil?: Float32Array | Uint8Array
  fireCountry?: import('./fireSinksStudy').Country
  bladeClusters?: BladeCluster[]
  fireShelves?: Shelf[]
  seed: number
  settings: TerrainSettings
  /** Side length in metres, centred on the origin. */
  size: number
  /** Samples per side. */
  resolution: number
  /** Metres between samples. */
  cell: number
  /** Row major, z rows: heights[iz * resolution + ix] at (-size/2 + ix*cell, -size/2 + iz*cell). */
  heights: Float32Array
  /** 0..1 per sample, how volcanic the ground is. Drives basalt shading. */
  volcanic: Float32Array
  layout: TerrainLayout
  /** Distance in metres from each sample to the nearest road centreline, capped at 64. */
  roadDist: Float32Array
  /** Road centrelines, filled by the roads pass. See roads.ts for the shape. */
  roads: Road[]
  /** Lava lake, rivers and pools, filled by the lava pass. See lava.ts for the shape. */
  lava: LavaFeatures
  /** Layout clearance only. Keep old ramp roads and groves in place when a spring is omitted. */
  springClearings?: { x: number; z: number; radius: number; surface: number }[]
  /** Fire, ember and smoke emitter positions, filled by the vents pass. See lava.ts. */
  vents: Vent[]
  /** The player's own work is on this world: ground, roads, water, plants or pieces (#542). */
  shaped?: true
  /**
   * The same world with none of that on it. What a shaped world's scenery is laid on, so a stroke
   * moves only what it touches (madeGround.ts). Absent on a world nobody has shaped, which is its own.
   */
  made?: TerrainData
  /** The ground the player's pieces cover: what stood there has made room for them (madeGround.ts). */
  built?: readonly KeepOut[]
  /** Trees, five numbers each: x, y, z, scale, species. Filled by the forest pass. */
  trees: Float32Array
  /** Each retained tree's accepted slot before grove compaction. Absent when slots are unchanged. */
  treeOriginalSlots?: Uint16Array<ArrayBuffer>
  /** Each standing tree's row just before the arch cleared its way. Bears use that row, not the species variant slot. */
  archTreeRows?: readonly number[]
  /** The flora and clear stamps the player painted, for the ground cover (scatter.ts floraAt). Absent on a world with none. */
  scatter?: readonly ScatterStamp[]
  /**
   * Every tree the forest planted, before trees standing on cliff faces were taken off (#917).
   * Placement planners read this (forestPass plannedTrees) so rocks, boulders and animals keep
   * the places they had before the cull. The same holds for trees a player's pieces or brushes
   * take away (scatter.ts), and trees they paint are added. Absent when it would equal `trees`.
   */
  treePlan?: Float32Array
  /** One seed-driven landmark placement for this world, if placed. See monument.ts. */
  monument?: MonumentPlacement | null
  /** Open spring footprints for liquid queries and scatter clearance. Real outlets live in caverns. */
  caves?: SpringCavePlacement[]
  /** The prototype cavern cut into a hillside, with the ground it replaced. See caves/cavernLayout.ts. */
  caverns?: CavernPlacement[]
  /** Room the large caves leave free behind the springs (springCaveLayout.ts), while the ground is made. */
  springRooms?: CaveRoom[]
  /** Drivable granite shelves and their approaches (#820, alpineGeo/shelves.ts). */
  graniteShelves?: GraniteShelf[]
  /** Goat ledges (#820): narrow benches on steep rock, the same shape as graniteShelves. */
  goatLedges?: GraniteShelf[]
  /** Per grid cell, 1 where a shelf floor or approach must stay clear of trees and rocks (#820). */
  graniteShelfClear?: Uint8Array
  /** Level treads above the meadow and the ramps joining them, read from the finished ground (#820, alpineGeo/benchPatches.ts): where goats live. */
  benchPatches?: BenchPatch[]
  benchLinks?: BenchLink[]
  /** Original exclusion shapes for the seeded Fire groves. No terrain buffers. */
  firePlantingSites?: CavernPlacement[]
  /** Rock transforms on the original Martian surface, shared by drawing and collision. */
  marsRocks?: MarsRock[]
  /** A shared first view from the worker. The base, its slots and the world plan stay put. */
  riftStart?: import('./riftLanding').RiftStart
  riftTraffic?: import('../riftTraffic/plan').TrafficPlan
  /**
   * The world's bodies of water, listed outright by a pass that makes them (the inland lakes).
   * Absent on worlds whose bodies are derived from their sea, lake and pools (water/waterBody.ts).
   */
  waterBodies?: WaterBody[]
  /** A landlocked world's lakes and tarns (inlandLakes.ts), also among its pools. */
  inlandLakes?: InlandLake[]
  /** Seed-driven natural stone and ice arches placed across terrain and roads. See archLayout.ts. */
  arches?: ArchPlacement[]
  /** Seed-driven secondary monolith architecture and angular ramps. See architectureLayout.ts. */
  architectures?: ArchitecturePlacement[]
  /** Seed-driven procedural sci-fi space bases & biosphere domes (#542). See architecture/spaceBaseLayout.ts. */
  spaceBases?: SpaceBasePlacement[]
  /** Surveyed #762 driving corridor and physical approach lake on the opt-in Alpine seed. */
  alpineAscent?: AlpineAscentRegion
  /**
   * Fire's eruption history (#685): old ash, folded glass at selected vents and young downhill
   * basalt, read off the finished ground and lava. Built on demand (buildFireHistory) only while its
   * trial layer is turned up; undefined until then, null on every other world. See fireHistory.ts.
   */
  fireHistory?: FireHistory | null
  /** Fire's fissures and lava lines (#898), traced on the finished ground; null on every other world. See fireFissures.ts. */
  fireFissures?: FireFissures | null
  /**
   * Where the world arch stands (#993), set before player passes on a shaped world and by
   * ProceduralTerrain otherwise. Absent when the arch is off.
   */
  worldArch?: ArchSite | null
  /** Pre-finalization Glacial road/terrain snapshot so flora RNG stays stable across workers (#1325). */
  baselineFlora?: BaselineTerrainSnapshot
  /** Milliseconds spent in each pass, for profiling. */
  timings: Record<string, number>
}

export interface TerrainPass {
  name: string
  /** `working` may be called during a long pass: it counts as word from the worker, as the end of a pass does. */
  run(data: TerrainData, working?: () => void): void
}

export interface GenerateOptions {
  size?: number
  resolution?: number
  /** Replace the pass list (tests, future features). Defaults to defaultPasses(). */
  passes?: TerrainPass[]
  /** Stop once the arrival's place is settled (landingPasses): for whoever wants only that, as the lobby's painter does. */
  landing?: boolean
  /** Ground the player shaped by hand, applied once the planet has placed everything (sculpt.ts). */
  sculpt?: readonly SculptStamp[]
  /** Plants the player painted by hand, applied last (scatter.ts). */
  scatter?: readonly ScatterStamp[]
  /** Ground painted trees keep off that the terrain does not hold: the player's built pieces (scatter.ts). */
  scatterKeepOut?: readonly KeepOut[]
  /** Roads and rivers the player laid (playerPaths.ts), with the tuning they are laid by. */
  paths?: PlayerPaths
  pathTuning?: PathTuning
  /** On a shaped world, make the unshaped one too (TerrainData.made): for whoever does not already hold it. */
  made?: boolean
  /** Find the arch on the untouched planet so the player passes hold its ground (#993). */
  arch?: { readonly key: string; find(planet: TerrainData): ArchSite }
  /** Called as each pass finishes, and during a long one, with its name: the terrain worker reports it is still at work (#840). */
  onPass?: (name: string) => void
}

// ---------------------------------------------------------------------------------------
// Layout
// ---------------------------------------------------------------------------------------

/** Deterministic unit vector without trig: rejection sample the unit disk. */
export function randomDirection(next: () => number): [number, number] {
  for (let i = 0; i < 64; i++) {
    const x = next() * 2 - 1
    const z = next() * 2 - 1
    const d2 = x * x + z * z
    if (d2 > 0.04 && d2 <= 1) {
      const inv = 1 / Math.sqrt(d2)
      return [x * inv, z * inv]
    }
  }
  return [1, 0]
}

/** Lateral wander of the open approach (and its road) from a spawn pad toward the volcano. */
export function approachMeander(along: number, seed: number): number {
  return 50 * perlin(along * 0.004, 0.5, seed) * smoothstep(0, 140, along)
}

export function computeLayout(seed: number, s: TerrainSettings, size: number): TerrainLayout {
  const next = rng(seed)
  const half = size / 2
  TILE = size
  syncTileCache()
  // Sizes are given for the medium tile (2048 m) and scale with the tile. The main island
  // stays well inside the tile, so open sea or continents, never its own coast, cross the
  // edges.
  const k = size / 2048
  const islandRadius = Math.min(s.islandRadius * k, half * 0.66)

  const [gx, directionZ] = randomDirection(next)
  const massif = massifArchetype(s)
  const gz = massif === 1 ? -Math.abs(directionZ) : directionZ
  // The centre keeps its proportions: a smaller island gets a smaller, lower mountain of
  // the same steepness.
  const R = Math.min(s.volcanoRadius * (k > 1.25 ? 1.25 : k), islandRadius * 0.6)
  const H = s.volcanoHeight * (R / s.volcanoRadius)
  const rc = Math.min(s.calderaSize * (k < 0.7 ? 0.7 : k > 1.2 ? 1.2 : k), R * 0.4)
  const ringR = Math.max(islandRadius * SPAWN_RING, R * 1.3 * FOOT_RING + 78)
  // Leave room for the northern pad and its approach inside the playable tile.
  const north = -Math.min(size * 0.22, Math.max(0, half - ringR - SPAWN_BLEND_RADIUS - 12))
  const volcano: Volcano = {
    x: 0, z: north, height: H, radius: R, gentleX: gx, gentleZ: gz, gentleStretch: 0.3,
    calderaRadius: rc, lipHeight: 0, floorHeight: 0,
  }
  // The cone is cut flat where the rim road runs, and the crater drops from that summit.
  const summitHeight = SPAWN_LEVEL + H * (massif ? 0.48 : centreProfile(s.kind, (rimRadius(volcano) + SUMMIT_MARGIN) / R))
  volcano.floorHeight = s.macroShapes
    ? summitHeight - (s.kind === KIND_VOLCANIC ? 11 : 2) - summitLakeDepth(s)
    : summitHeight - CRATER_DEPTH - (summitLakeDepth(s) - LAKE_DEPTH)
  if (massif) volcano.floorHeight = SPAWN_LEVEL + H * (massif === 1 ? 0.44 : massif === 2 ? 0.4 : 0.2)

  const routeAnchors: SpawnPad[] = []
  const routeRandom = rng(subSeed(seed, 87))
  for (let i = 0; i < 8; i++) {
    const angle = i === 0 ? 0 : (i + (routeRandom() - 0.5) * 0.5) * Math.PI / 4
    const dirX = gx * Math.cos(angle) - gz * Math.sin(angle)
    const dirZ = gx * Math.sin(angle) + gz * Math.cos(angle)
    const radius = ringR * (i === 0 ? 1 : 0.89 + 0.16 * routeRandom())
    routeAnchors.push({ dirX, dirZ, x: dirX * radius, z: north + dirZ * radius })
  }
  const spawns = routeAnchors.slice(0, SPAWN_PADS)

  const [windX, windZ] = randomDirection(next)
  const seeds = {
    warpX: subSeed(seed, 1), warpZ: subSeed(seed, 2), coast: subSeed(seed, 3), roll: subSeed(seed, 4),
    ridge: subSeed(seed, 5), crag: subSeed(seed, 6), cragMask: subSeed(seed, 7), spire: subSeed(seed, 8),
    dune: subSeed(seed, 9), detail: subSeed(seed, 10), gully: subSeed(seed, 11), rim: subSeed(seed, 12),
    approach: subSeed(seed, 13), continent: subSeed(seed, 14),
  }
  const fields = computeFields(size, seeds)
  // Landforms come from their own random streams, so the rest of the layout above is the
  // same with or without them.
  const isles = placeIsles(seed, Math.round(s.isles), size, islandRadius * (1 + s.coastWobble), north)
  const L: TerrainLayout = {
    half, massif, volcano, cones: [], mesas: [], islandRadius, isles, peaks: [], spawnRadius: ringR, summitHeight, spawns, routeAnchors,
    continentLevel: continentLevel(fields, islandRadius, s, isles, size, north),
    spillway: null,
    windX, windZ, fields, seeds,
  }
  L.peaks = placePeaks(seed, Math.round(s.landforms), size, s.look, s.mesaHeight, {
    // Clear of the central mountain, its ring road, and the massif-free band round it.
    centre: R * (1 + volcano.gentleStretch) * FOOT_RING + 60,
    centreZ: north, pads: spawns,
    maskAt: (x, z) => islandMask(L, s, x, z),
  })
  if (s.kind === KIND_VOLCANIC && s.look === 0 && L.massif === 1) {
    for (const peak of L.peaks) {
      peak.type = 'cone'
      peak.height = Math.min(.68 * peak.radius, s.mesaHeight * (.37 + .42 * ((peak.seed >>> 0) / 4294967296)))
    }
  }
  return L
}

/**
 * The island mask at (x, z): 1 at the waterline, lower inland, above 1 out to sea, for
 * the home island, the isles and the continents together. Sets `maskWobble`.
 */
let maskWobble = 0
function islandMask(L: TerrainLayout, s: TerrainSettings, x: number, z: number, rKnown?: number): number {
  const F = L.fields
  locate(F, x, z)
  const r = rKnown !== undefined ? rKnown : Math.sqrt(x * x + wrapDelta(z, L.volcano.z, L.half * 2) ** 2)
  const wobble = field(F.coast)
  maskWobble = wobble
  let rr = r / L.islandRadius - s.coastWobble * wobble
  if (L.isles.length > 0) {
    const isle = isleMask(L.isles, x, z, F.half * 2, wobble, s.coastWobble)
    if (isle < rr) rr = isle
  }
  const cont = 1 - (field(F.continent) + 0.12 * wobble - L.continentLevel) * 4
  // Continents keep clear of the volcano and its ring road.
  const strait = cont + smoothstep(L.islandRadius * 0.75, L.islandRadius * 0.45, r) * 2
  const mask = strait < rr ? strait : rr
  return isLandlocked(s) && mask > LANDLOCKED_MASK ? LANDLOCKED_MASK : mask
}

/**
 * The island mask a landlocked world holds at, at most: inland (whole land below 0.7), with the
 * relief bands that ring a coast (massifs, spires) standing all the way round.
 */
const LANDLOCKED_MASK = 0.7

/**
 * How high the continent noise must reach to be land, chosen so the asked share of this
 * tile is land. Measured, not guessed: every lattice point is ranked by how readily it
 * becomes land (the main island always is), and the level is set where the asked share of
 * them clear it. So the land share slider reads true on every seed and planet size.
 */
function continentLevel(F: LowFields, islandRadius: number, s: TerrainSettings, isles: readonly Isle[], size: number, north: number): number {
  const n = F.n - 1 // the last row and column repeat the first
  const rank = new Float32Array(n * n)
  let island = 0
  for (let iz = 0; iz < n; iz++) {
    const z = -F.half + iz * F.step
    for (let ix = 0; ix < n; ix++) {
      const x = -F.half + ix * F.step
      const i = iz * F.n + ix
      const dz = wrapDelta(z, north, size)
      const r = Math.sqrt(x * x + dz * dz)
      const wobble = F.coast[i]
      // The same expressions as shapeHeight: the island's own coast, and the strait that
      // keeps continents off the volcano.
      if (r / islandRadius - s.coastWobble * wobble < 1 || isleMask(isles, x, z, size, wobble, s.coastWobble) < 1) { rank[iz * n + ix] = Infinity; island++; continue }
      const strait = smoothstep(islandRadius * 0.75, islandRadius * 0.45, r) * 2
      rank[iz * n + ix] = F.continent[i] + 0.12 * wobble - strait / 4
    }
  }
  const want = Math.round(s.landShare * n * n)
  if (want <= island) return Infinity
  rank.sort()
  // Land is rank > level: the top `want` points.
  return rank[n * n - want]
}

// ---------------------------------------------------------------------------------------
// Shape
// ---------------------------------------------------------------------------------------

/**
 * Volcano height fraction at normalised radius t. Concave: a long gentle foot that steepens
 * all the way to the summit, the stratovolcano silhouette the Mars Explorer volcano had,
 * instead of a constant grade cone that reads as a dune.
 */
export function coneProfile(t: number): number {
  if (t >= 1) return 0
  const u = 1 - t
  return 0.2 * u + 0.34 * u * u + 0.46 * u * u * u
}

/**
 * Height fraction of the centre feature for a kind of world.
 *  - volcanic and alpine: the concave cone above (a volcano, or a horn peak)
 *  - desert: a great mesa. A low apron of scree, then cliffs up to a broad flat top.
 */
export function centreProfile(kind: number, t: number): number {
  if (t >= 1) return 0
  if (kind === KIND_ALPINE) {
    // A horn: long gentle skirts for forest and meadow, then a wall of rock to the summit.
    const u = 1 - t
    return 0.1 * u + 0.2 * u * u + 0.7 * u * u * u * u
  }
  if (kind !== KIND_DESERT) return coneProfile(t)
  // A single sandstone escarpment with a broad talus apron.
  return 0.16 * (1 - t) + 0.84 * smoothstep(0.87, 0.45, t)
}

/**
 * Normalised radius of (x, z) on the volcano: 0 at the centre, 1 at its foot in that
 * direction (the gentle flank reaches further). Used to keep roads and rivers on or off it.
 */
export function volcanoT(v: Volcano, x: number, z: number): number {
  const dx = x - v.x
  const dz = z - v.z
  const r = Math.sqrt(dx * dx + dz * dz)
  if (r < 1e-6) return 0
  let g = (dx * v.gentleX + dz * v.gentleZ) / r
  g = g > 0 ? g * g : 0
  return r / (v.radius * (1 + v.gentleStretch * g))
}

interface CellularTable {
  seed: number
  count: number
  /** Interleaved [0.7 * ((h & 1023) / 1023), 0.7 * (((h >>> 10) & 1023) / 1023)] per wrapped cell. */
  jitter: Float64Array
}
const CELLULAR_CACHE_SIZE = 6
const cellularCache: CellularTable[] = []
let cellularCacheNext = 0

function getCellularTable(seed: number, count: number): Float64Array {
  for (let i = 0; i < cellularCache.length; i++) {
    const e = cellularCache[i]
    if (e.seed === seed && e.count === count) return e.jitter
  }
  const jitter = new Float64Array(count * count * 2)
  for (let z = 0; z < count; z++) {
    const row = z * count
    for (let x = 0; x < count; x++) {
      const h = phash2(x, z, seed, count)
      const o = (row + x) << 1
      jitter[o] = 0.7 * ((h & 1023) / 1023)
      jitter[o + 1] = 0.7 * (((h >>> 10) & 1023) / 1023)
    }
  }
  const entry: CellularTable = { seed, count, jitter }
  if (cellularCache.length < CELLULAR_CACHE_SIZE) cellularCache.push(entry)
  else { cellularCache[cellularCacheNext] = entry; cellularCacheNext = (cellularCacheNext + 1) % CELLULAR_CACHE_SIZE }
  return jitter
}

/**
 * Cellular Voronoi over a pre-resolved jitter table. Unrolled 3x3 search preserving exact
 * IEEE-754 `(cxi + 0.15) + jitter[o]` operation order for 0-ULP determinism.
 */
function cellularWithTable(x: number, z: number, count: number, jitter: Float64Array): number {
  const gx = (x * count) / TILE
  const gz = (z * count) / TILE
  const cx = Math.floor(gx)
  const cz = Math.floor(gz)
  let rx0 = cx % count; if (rx0 < 0) rx0 += count
  let rz0 = cz % count; if (rz0 < 0) rz0 += count
  const rxM = rx0 === 0 ? count - 1 : rx0 - 1
  const rxP = rx0 + 1 === count ? 0 : rx0 + 1
  const rzM = (rz0 === 0 ? count - 1 : rz0 - 1) * count
  const rzC = rz0 * count
  const rzP = (rz0 + 1 === count ? 0 : rz0 + 1) * count
  const cxM = (cx - 1) + 0.15
  const cx0 = cx + 0.15
  const cxP = (cx + 1) + 0.15
  const czM = (cz - 1) + 0.15
  const cz0 = cz + 0.15
  const czP = (cz + 1) + 0.15
  let d1 = 9
  let d2 = 9
  let o: number, ddx: number, ddz: number, d: number
  // Row j = -1
  o = (rzM + rxM) << 1; ddx = gx - (cxM + jitter[o]); ddz = gz - (czM + jitter[o + 1]); d = ddx * ddx + ddz * ddz; if (d < d1) { d2 = d1; d1 = d } else if (d < d2) d2 = d
  o = (rzM + rx0) << 1; ddx = gx - (cx0 + jitter[o]); ddz = gz - (czM + jitter[o + 1]); d = ddx * ddx + ddz * ddz; if (d < d1) { d2 = d1; d1 = d } else if (d < d2) d2 = d
  o = (rzM + rxP) << 1; ddx = gx - (cxP + jitter[o]); ddz = gz - (czM + jitter[o + 1]); d = ddx * ddx + ddz * ddz; if (d < d1) { d2 = d1; d1 = d } else if (d < d2) d2 = d
  // Row j = 0
  o = (rzC + rxM) << 1; ddx = gx - (cxM + jitter[o]); ddz = gz - (cz0 + jitter[o + 1]); d = ddx * ddx + ddz * ddz; if (d < d1) { d2 = d1; d1 = d } else if (d < d2) d2 = d
  o = (rzC + rx0) << 1; ddx = gx - (cx0 + jitter[o]); ddz = gz - (cz0 + jitter[o + 1]); d = ddx * ddx + ddz * ddz; if (d < d1) { d2 = d1; d1 = d } else if (d < d2) d2 = d
  o = (rzC + rxP) << 1; ddx = gx - (cxP + jitter[o]); ddz = gz - (cz0 + jitter[o + 1]); d = ddx * ddx + ddz * ddz; if (d < d1) { d2 = d1; d1 = d } else if (d < d2) d2 = d
  // Row j = +1
  o = (rzP + rxM) << 1; ddx = gx - (cxM + jitter[o]); ddz = gz - (czP + jitter[o + 1]); d = ddx * ddx + ddz * ddz; if (d < d1) { d2 = d1; d1 = d } else if (d < d2) d2 = d
  o = (rzP + rx0) << 1; ddx = gx - (cx0 + jitter[o]); ddz = gz - (czP + jitter[o + 1]); d = ddx * ddx + ddz * ddz; if (d < d1) { d2 = d1; d1 = d } else if (d < d2) d2 = d
  o = (rzP + rxP) << 1; ddx = gx - (cxP + jitter[o]); ddz = gz - (czP + jitter[o + 1]); d = ddx * ddx + ddz * ddz; if (d < d1) { d2 = d1; d1 = d } else if (d < d2) d2 = d
  const v = Math.sqrt(d2) - Math.sqrt(d1)
  return v > 1 ? 1 : v
}

/**
 * Cellular Voronoi, the "cellular" blend of MapMagic's Voronoi node: the gap between the
 * nearest and second nearest feature point. It is 0 on cell borders and largest at the
 * points, so it draws peaks separated by a network of sharp valleys. Returns about 0..1.
 */
function cellular(x: number, z: number, count: number, seed: number): number {
  return cellularWithTable(x, z, count, getCellularTable(seed, count))
}

/** Mountain relief: three octaves of cellular Voronoi, the chain the Xylia graph uses. */
function massifFieldWithTables(x: number, z: number, t0: Float64Array, t1: Float64Array, t2: Float64Array): number {
  const v = (
    0.58 * cellularWithTable(x, z, cMassif0, t0) +
    0.28 * cellularWithTable(x, z, cMassif1, t1) +
    0.14 * cellularWithTable(x, z, cMassif2, t2)
  ) * 1.25
  return v > 1 ? 1 : v
}

function massifField(x: number, z: number, seed: number): number {
  return massifFieldWithTables(
    x, z,
    getCellularTable(seed, cMassif0),
    getCellularTable(seed + 1, cMassif1),
    getCellularTable(seed + 2, cMassif2),
  )
}

interface SpireTable {
  seed: number
  count: number
  size: Float64Array
  pxOff: Float64Array
  pzOff: Float64Array
  maxR: Float64Array
  maxR2: Float64Array
}
const SPIRE_CACHE_SIZE = 4
const spireCache: SpireTable[] = []
let spireCacheNext = 0

function getSpireTable(seed: number, count: number): SpireTable {
  for (let i = 0; i < spireCache.length; i++) {
    const e = spireCache[i]
    if (e.seed === seed && e.count === count) return e
  }
  const n = count * count
  const size = new Float64Array(n)
  const pxOff = new Float64Array(n)
  const pzOff = new Float64Array(n)
  const maxR = new Float64Array(n)
  const maxR2 = new Float64Array(n)
  for (let z = 0; z < count; z++) {
    const row = z * count
    for (let x = 0; x < count; x++) {
      const h = phash2(x, z, seed, count)
      if ((h & 255) > 96) continue
      const o = row + x
      const s = 0.55 + 0.45 * (((h >>> 28) & 15) / 15)
      const r = 0.3 * s
      size[o] = s
      pxOff[o] = 0.5 * (((h >>> 8) & 1023) / 1023)
      pzOff[o] = 0.5 * (((h >>> 18) & 1023) / 1023)
      maxR[o] = r
      maxR2[o] = r * r
    }
  }
  const entry: SpireTable = { seed, count, size, pxOff, pzOff, maxR, maxR2 }
  if (spireCache.length < SPIRE_CACHE_SIZE) spireCache.push(entry)
  else { spireCache[spireCacheNext] = entry; spireCacheNext = (spireCacheNext + 1) % SPIRE_CACHE_SIZE }
  return entry
}

/** Lone spires: sparse Voronoi points, each a narrow pointed peak. Returns 0..1. */
function spireFieldWithTable(x: number, z: number, tbl: SpireTable): number {
  const count = tbl.count
  const gx = (x * count) / TILE
  const gz = (z * count) / TILE
  const cx = Math.floor(gx)
  const cz = Math.floor(gz)
  // Peak centres sit in [cell + 0.25, cell + 0.75] with maxR <= 0.3, so a neighbour cell
  // can only overlap within 0.05 cells of its shared edge (cuts 9 -> 1.21 cells on average).
  const fx = gx - cx
  const fz = gz - cz
  const iMin = fx < 0.0500001 ? -1 : 0
  const iMax = fx > 0.9499999 ? 1 : 0
  const jMin = fz < 0.0500001 ? -1 : 0
  const jMax = fz > 0.9499999 ? 1 : 0
  const sizeArr = tbl.size, pxOffArr = tbl.pxOff, pzOffArr = tbl.pzOff, maxRArr = tbl.maxR, maxR2Arr = tbl.maxR2
  let best = 0
  for (let j = jMin; j <= jMax; j++) {
    const czj = cz + j
    let rz = czj % count; if (rz < 0) rz += count
    const row = rz * count
    for (let i = iMin; i <= iMax; i++) {
      const cxi = cx + i
      let rx = cxi % count; if (rx < 0) rx += count
      const o = row + rx
      const size = sizeArr[o]
      if (size === 0) continue
      const px = (cxi + 0.25) + pxOffArr[o]
      const pz = (czj + 0.25) + pzOffArr[o]
      const ddx = gx - px
      const ddz = gz - pz
      const d2 = ddx * ddx + ddz * ddz
      if (d2 >= maxR2Arr[o]) continue
      const v = (1 - Math.sqrt(d2) / maxRArr[o]) * size
      if (v > best) best = v
    }
  }
  return best
}

function spireField(x: number, z: number, seed: number): number {
  return spireFieldWithTable(x, z, getSpireTable(seed, cSpire))
}

interface CraterTable {
  seed: number
  count: number
  hashLow: Uint8Array
  pxOff: Float64Array
  pzOff: Float64Array
  radius: Float64Array
  radius2: Float64Array
}
const CRATER_CACHE_SIZE = 6
const craterCache: CraterTable[] = []
let craterCacheNext = 0

function getCraterTable(seed: number, count: number): CraterTable {
  for (let i = 0; i < craterCache.length; i++) {
    const e = craterCache[i]
    if (e.seed === seed && e.count === count) return e
  }
  const n = count * count
  const hashLow = new Uint8Array(n)
  const pxOff = new Float64Array(n)
  const pzOff = new Float64Array(n)
  const radius = new Float64Array(n)
  const radius2 = new Float64Array(n)
  for (let z = 0; z < count; z++) {
    const row = z * count
    for (let x = 0; x < count; x++) {
      const h = phash2(x, z, seed, count)
      const o = row + x
      hashLow[o] = h & 255
      pxOff[o] = 0.6 * (((h >>> 8) & 1023) / 1023)
      pzOff[o] = 0.6 * (((h >>> 18) & 1023) / 1023)
      const r = 0.16 + 0.26 * (((h >>> 28) & 15) / 15)
      radius[o] = r
      radius2[o] = r * r
    }
  }
  const entry: CraterTable = { seed, count, hashLow, pxOff, pzOff, radius, radius2 }
  if (craterCache.length < CRATER_CACHE_SIZE) craterCache.push(entry)
  else { craterCache[craterCacheNext] = entry; craterCacheNext = (craterCacheNext + 1) % CRATER_CACHE_SIZE }
  return entry
}

/**
 * Impact craters at one scale, as a height in metres: a parabolic bowl with a raised rim
 * and a short apron, one per occupied cell of a lattice that repeats at the tile's width.
 * Overlapping craters add, so old ones are dented by new ones.
 */
function craterFieldWithTable(x: number, z: number, cell: number, tbl: CraterTable, fill: number): number {
  const count = tbl.count
  const gx = x / cell
  const gz = z / cell
  const cx = Math.floor(gx)
  const cz = Math.floor(gz)
  // Crater centres sit in [cell + 0.2, cell + 0.8] with outer apron reach <= 1.6 * 0.42 = 0.672,
  // so i = -1 requires fx < 0.472 and i = +1 requires fx > 0.528 (never both; cuts 9 -> 3.78 cells).
  const fx = gx - cx
  const fz = gz - cz
  const iMin = fx < 0.4720001 ? -1 : 0
  const iMax = fx > 0.5279999 ? 1 : 0
  const jMin = fz < 0.4720001 ? -1 : 0
  const jMax = fz > 0.5279999 ? 1 : 0
  const hashLow = tbl.hashLow, pxOffArr = tbl.pxOff, pzOffArr = tbl.pzOff, radiusArr = tbl.radius, radius2Arr = tbl.radius2
  let sum = 0
  for (let j = jMin; j <= jMax; j++) {
    const czj = cz + j
    let rz = czj % count; if (rz < 0) rz += count
    const row = rz * count
    for (let i = iMin; i <= iMax; i++) {
      const cxi = cx + i
      let rx = cxi % count; if (rx < 0) rx += count
      const o = row + rx
      if (hashLow[o] > fill) continue
      const px = (cxi + 0.2) + pxOffArr[o]
      const pz = (czj + 0.2) + pzOffArr[o]
      const ddx = gx - px
      const ddz = gz - pz
      const d2 = (ddx * ddx + ddz * ddz) / radius2Arr[o]
      if (d2 >= 2.56) continue
      const metres = radiusArr[o] * cell
      if (d2 < 1) {
        // Dust-filled flatter inner floor rising into steeper terraced rim walls and a crisp crest.
        const bowl = Math.max(0, (d2 - 0.18) / 0.82)
        const floorDip = -0.21 * (1 - bowl * bowl)
        const rimLift = 0.072 * d2 * d2 * d2
        sum += metres * (floorDip + rimLift)
      } else {
        const out = smoothstep(1.6, 1.0, Math.sqrt(d2))
        sum += metres * 0.072 * out * out
      }
    }
  }
  return sum
}

/** Three scales of crater, from basins hundreds of metres across to pits the size of a pad. */
function cratersWithTables(x: number, z: number, amount: number, t0: CraterTable, t1: CraterTable, t2: CraterTable): number {
  const fill = 40 + 190 * amount
  return amount * (
    craterFieldWithTable(x, z, cellCrater0, t0, fill * 0.6) +
    craterFieldWithTable(x + 91, z - 57, cellCrater1, t1, fill) +
    craterFieldWithTable(x - 33, z + 141, cellCrater2, t2, fill)
  )
}

function craters(x: number, z: number, seed: number, amount: number): number {
  return cratersWithTables(
    x, z, amount,
    getCraterTable(seed, cCrater0),
    getCraterTable(seed + 1, cCrater1),
    getCraterTable(seed + 2, cCrater2),
  )
}

/** Stepped version of a 0..1 value: `steps` terraces with soft risers. */
function terrace(v: number, steps: number, steepness: number): number {
  if (steps <= 0) return v
  const f = v * steps
  const i = Math.floor(f)
  const t = f - i
  const tread = (1 - steepness) * 0.35
  return (i + t * tread + smoothstep(1 - steepness, 1, t) * (1 - tread)) / steps
}

/** Volcanic influence of the last `shapeHeight` call. */
export let shapeVolcanic = 0
const crust = { glass: 0, lift: 0, flatten: 0 }
const BADLANDS_SCRATCH: BadlandsProvinces = { painted: 1, alkali: 0, basalt: 0, hoodoo: 0 }
const KALRAITH_GEO_SCRATCH: KalraithObsidianGeology = { zone: 0, spine: 0, junction: 0, benchEdge: 0 }

const EMPTY_F64 = new Float64Array(0)
const EMPTY_U8 = new Uint8Array(0)
const EMPTY_SPIRE: SpireTable = { seed: 0, count: 1, size: EMPTY_F64, pxOff: EMPTY_F64, pzOff: EMPTY_F64, maxR: EMPTY_F64, maxR2: EMPTY_F64 }
const EMPTY_CRATER: CraterTable = { seed: 0, count: 1, hashLow: EMPTY_U8, pxOff: EMPTY_F64, pzOff: EMPTY_F64, radius: EMPTY_F64, radius2: EMPTY_F64 }

interface ShapeRowCtx {
  n: number
  half: number
  cell: number
  worldSize: number
  z: number
  localZ: number
  localZ2: number
  fRowBase: number
  fIxArr: Int32Array
  fXArr: Float64Array
  alongX: boolean
  detailRow: Float64Array
  detailReady: boolean
  cragMaskRow: Float64Array
  cragMaskReady: boolean
  rowDune: PperlinRow
  spawnDz: Float64Array
  massifT0: Float64Array
  massifT1: Float64Array
  massifT2: Float64Array
  hasObsShard: boolean
  obsShardT0: Float64Array
  obsShardT1: Float64Array
  hasSpire: boolean
  spireT: SpireTable
  hasCraters: boolean
  craterT0: CraterTable
  craterT1: CraterTable
  craterT2: CraterTable
}

/** Cold helper: non-massif stratovolcano/horn/mesa cone relief (extracted so V8 inlines the hot spine). */
function evalConeVolcano(
  v: Volcano, s: TerrainSettings, S: TerrainLayout['seeds'], F: LowFields,
  x: number, z: number, ux: number, uz: number, r: number, t: number, gentle: number,
): number {
  const baseProfile = v.height * centreProfile(s.kind, t)
  let cone = baseProfile
  const gn = perlin(ux * 4 + r * 0.003, uz * 4 - r * 0.003, S.gully)
  let valley = 1 - Math.abs(gn)
  valley *= valley
  valley *= valley
  const rho = rimRadius(v)
  const belowSummit = smoothstep(rho * 1.2, rho * 2.1, r)
  const flank = belowSummit * smoothstep(1.0, 0.55, t)
  const branch = perlin(ux * 7 + gn * 2, uz * 7 + t * 3, S.ridge)
  const spur = Math.max(0, 1 - Math.abs(gn + branch * 0.42) * 3)
  const crest = s.look === 4 ? spur * (0.55 + 0.45 * spur) : spur * spur
  cone += v.height * 0.19 * crest * flank * (1 - gentle * 0.65)
  cone -= s.roughness * (v.height < 480 ? v.height : 480) * 0.13 * flank * valley * (1 - 0.7 * gentle)
  if (t < 0.75) {
    const wx = x + field(F.warpX)
    const wz = z + field(F.warpZ)
    const rough = ridged(wx * 0.011, wz * 0.011, S.ridge, 2) - 0.35
    cone += s.roughness * (v.height < 420 ? v.height : 420) * 0.2 * rough * smoothstep(0.75, 0.2, t) * belowSummit * (1 - 0.6 * gentle)
  }
  if (s.macroShapes) {
    cone += (baseProfile - cone) * gentle * 0.6
    cone *= smoothstep(1, 0.82, t)
  }
  return cone
}

/** Cold helper: Kalraith obsidian vein foothill benches and fissure dikes (#690). */
function evalKalraithFoothill(
  S: TerrainLayout['seeds'], F: LowFields, ctx: ShapeRowCtx | null,
  x: number, z: number, fine: number, foothill: number, kg: KalraithObsidianGeology,
): number {
  const kalraithObs = kg.zone
  const flowStep = smoothstep(0.12, 0.62, kalraithObs)
  const benchHeight = (4.2 + 3.2 * kg.junction) * flowStep
  const leveeLip = 1.05 * kg.benchEdge * (0.45 + 0.55 * fine)
  let dh = (benchHeight + leveeLip) * foothill
  const benchVol = smoothstep(0.05, 0.35, foothill) * (0.28 * flowStep + 0.38 * kg.benchEdge)
  let vol = benchVol
  const spineForce = kg.spine > kg.junction * 0.85 ? kg.spine : kg.junction * 0.85
  if (spineForce > 0.22) {
    const wx = x + field(F.warpX)
    const wz = z + field(F.warpZ)
    const dikeA = pridged(wx * kSpireRidge, wz * kSpireRidge, S.ridge + 19, 2, cSpireRidge, cSpireRidge)
    const dikeB = pridged(wx * kObsCleavage, wz * kObsCleavage, S.ridge + 31, 2, cObsCleavage, cObsCleavage)
    const dikeRib = dikeA > dikeB ? dikeA : dikeB
    const dikeShardRaw = ctx && ctx.hasObsShard
      ? cellularWithTable(wx + 29, wz - 17, cObsShard, ctx.obsShardT0)
      : cellular(wx + 29, wz - 17, cObsShard, S.spire + 53)
    const dikeShard = terrace(dikeShardRaw, 3, 0.88)
    const core = smoothstep(0.22, 0.90, spineForce)
    const dikeBench = obsidianCleavageProfile(core * (0.35 + 0.65 * dikeRib))
    const dikeBlade = dikeRib * dikeRib * dikeRib * (0.52 + 0.48 * dikeShard)
    const dikeAmp = (24 + 24 * kg.junction) * foothill
    dh += dikeAmp * (0.32 * dikeBench + 0.68 * dikeBlade)
    const dikeVol = smoothstep(0.18, 0.56, core) * 0.82 * foothill
    if (dikeVol > vol) vol = dikeVol
  }
  helperVolcanic = vol
  return dh
}

let helperVolcanic = 0

/** Cold helper: massif relief, terracing, granite bench, and Kalraith/Badlands fracture ribs. */
function evalMassifCell(
  L: TerrainLayout, s: TerrainSettings, S: TerrainLayout['seeds'], ctx: ShapeRowCtx | null,
  x: number, z: number, wx: number, wz: number, h: number, m: number, mask: number,
  granite: boolean, kalraithObs: number, bl: BadlandsProvinces | null,
): number {
  let relief = ctx
    ? massifFieldWithTables(wx, wz, ctx.massifT0, ctx.massifT1, ctx.massifT2)
    : massifField(wx, wz, S.crag)
  if (s.kind === KIND_ALPINE) {
    const ridge = pridged(wx * kRidge, wz * kRidge, S.ridge + 11, 3, cRidge, cRidge)
    relief = 0.3 * relief + 0.7 * ridge * (0.55 + 0.45 * relief)
    relief *= relief * 1.25
    if (relief > 1) relief = 1
  } else {
    if (s.kind === KIND_DESERT) relief = relief > 0.5 ? 1 : relief * 2
    const obsCore = kalraithObs * smoothstep(0.28, 0.72, mask)
    if (bl) {
      const baseTerr = terrace(relief, 9, 0.5)
      const capTerr = terrace(relief, 6, 0.72)
      const hoodooTerr = terrace(relief, 13, 0.58)
      relief = baseTerr + (capTerr - baseTerr) * bl.basalt + (hoodooTerr - baseTerr) * bl.hoodoo
    } else if (obsCore > 0.001) {
      const soilTerr = terrace(relief, 9, 0.5)
      const obsTerr = obsidianCleavageProfile(relief)
      relief = soilTerr + (obsTerr - soilTerr) * obsCore
    } else {
      relief = terrace(relief, 9, 0.5)
    }
  }
  const obsCore = kalraithObs * smoothstep(0.28, 0.72, mask)
  const base = s.kind === KIND_ALPINE ? 0.12 : 0.34 + 0.06 * obsCore
  const alkaliDrop = bl ? 1 - 0.55 * bl.alkali : 1
  const scale = (0.75 + 0.45 * smoothstep(-0.2, 0.6, m)) * alkaliDrop
  let body = base * smoothstep(0, 0.6, mask) + (1 - base) * relief * mask
  if (granite) {
    const exposure = smoothstep(0.12, 0.28, body) * smoothstep(0.52, 0.86, mask)
    body = graniteBench(body, m, exposure, x, h + s.mesaHeight * body * scale, z, L.half * 2)
  }
  let dh = s.mesaHeight * body * scale
  if (kalraithObs > 0.05) {
    const glassA = pridged(wx * kSpireRidge, wz * kSpireRidge, S.ridge + 17, 2, cSpireRidge, cSpireRidge)
    if (obsCore > 0.001) {
      const glassB = pridged(wx * kObsCleavage, wz * kObsCleavage, S.ridge + 29, 2, cObsCleavage, cObsCleavage)
      const rib = glassA > glassB ? glassA : glassB
      const shardCell = ctx && ctx.hasObsShard
        ? cellularWithTable(wx + 19, wz - 31, cObsShard, ctx.obsShardT1)
        : cellular(wx + 19, wz - 31, cObsShard, S.spire + 43)
      const prism = terrace(shardCell, 3, 0.88)
      const shardWeight = smoothstep(0.24, 0.72, body)
      const baseRidge = 12 * kalraithObs * glassA * glassA * mask
      const sculpted = (22 * rib * rib * rib + 16 * prism * shardWeight) * kalraithObs * mask
      dh += baseRidge + (sculpted - baseRidge) * smoothstep(0.28, 0.72, mask)
    } else {
      dh += 12 * kalraithObs * glassA * glassA * mask
    }
  } else if (bl && bl.basalt > 0.05) {
    const dyke = pridged(wx * kSpireRidge, wz * kSpireRidge, S.ridge + 23, 2, cSpireRidge, cSpireRidge)
    dh += 13 * bl.basalt * dyke * dyke * mask
  }
  helperVolcanic = bl ? mask * (0.35 + 0.4 * bl.basalt) : mask * (0.35 + 0.45 * kalraithObs)
  return dh
}

/** Cold helper: lone spire sculpting when `sp > 0`. */
function evalSpireCell(
  s: TerrainSettings, S: TerrainLayout['seeds'], wx: number, wz: number,
  spRaw: number, band: number, clear: number, isKalraith: boolean, kalraithObs: number, bl: BadlandsProvinces | null,
): number {
  const soilSp = 0.45 * spRaw + 0.55 * spRaw * spRaw
  const spRidge = pridged(wx * kSpireRidge, wz * kSpireRidge, S.ridge + 5, 2, cSpireRidge, cSpireRidge)
  const spObs = kalraithObs * smoothstep(0.15, 0.48, spRaw)
  let sp: number
  if (spObs > 0.001) {
    const sharpSp = 0.22 * spRaw + 0.78 * spRaw * spRaw * spRaw
    const steppedSp = sharpSp * 0.74 + terrace(sharpSp, 4, 0.84) * 0.26
    const spCross = pridged(wx * kObsCleavage, wz * kObsCleavage, S.ridge + 37, 2, cObsCleavage, cObsCleavage)
    const blade = spRidge > spCross ? spRidge : spCross
    const obsSp = steppedSp * (0.62 + 0.76 * blade)
    sp = soilSp * (0.7 + 0.6 * spRidge) * (1 - spObs) + obsSp * spObs
  } else {
    sp = soilSp * (0.7 + 0.6 * spRidge)
  }
  const spireScale = kalraithObs > 0
    ? 0.72 + 0.97 * spObs
    : isKalraith
      ? 0.72
      : bl
        ? Math.max(0.25, 1 + 0.5 * bl.hoodoo - 0.6 * bl.alkali)
        : 1
  helperVolcanic = smoothstep(0.1, 0.5, sp) * (kalraithObs > 0 ? 0.35 + 0.5 * kalraithObs : 0.35)
  return s.spireHeight * spireScale * sp * band * clear
}

/** Cold helper: summit crater, battlements, and caldera lake (<2% of cells). */
function evalSummit(
  L: TerrainLayout, s: TerrainSettings, v: Volcano, S: TerrainLayout['seeds'],
  ux: number, uz: number, r: number, gentle: number, rc: number, rho: number, h: number,
): number {
  if (L.massif && !s.dry && r < rc * 1.35) {
    const shore = rc * (0.86 + 0.09 * perlin(ux * 2, uz * 2, S.rim))
    const bottom = v.floorHeight + summitLakeDepth(s) * smoothstep(0.35 * shore, shore, r)
    return bottom + (h - bottom) * smoothstep(0.75 * shore, rc * 1.35, r)
  }
  if (!L.massif && s.macroShapes && r < rho * 2.2) {
    const basin = smoothstep(0.22 * rc, rc, r)
    const rim = v.floorHeight + (L.summitHeight - v.floorHeight) * basin
    const blend = smoothstep(rho, rho * 2.2, r)
    const shoulder = smoothstep(rho, rho * 1.55, r) * smoothstep(rho * 2.2, rho * 1.55, r)
    const spur = 0.5 + 0.5 * perlin(ux * 1.6, uz * 1.6, S.rim)
    let out = rim + (h - rim) * blend + shoulder * spur * s.roughness * rc * (1 - gentle) * 0.35
    if (s.craters > 0 && s.dry > 0) out += 0.12 * rc * smoothstep(0.48 * rc, 0, r)
    return out
  }
  if (!L.massif && r < rho * 1.9) {
    const top = L.summitHeight
    const fracture = perlin(ux * 2.7, uz * 2.7, S.rim)
    const shoulder = top + 16 * fracture * smoothstep(rho + 5, rho + SUMMIT_MARGIN, r)
    if (h > shoulder) h = shoulder
    h -= 1.5 * smoothstep(rho - 6, rc, r)
    const transverse = ux * v.gentleZ - uz * v.gentleX
    const ridgeRun = 1 + 0.7 * fracture + 0.38 * transverse
    const lip = rho + SUMMIT_MARGIN * ridgeRun
    const talus = 12 + SUMMIT_MARGIN * Math.max(0, transverse + fracture)
    if (r > lip - 9 && r < lip + talus) {
      const fin = smoothstep(0.0, 0.45, perlin(ux * 5.2, uz * 5.2, S.rim + 5) + 0.3 * perlin(ux * 13, uz * 13, S.rim + 6))
      h += s.roughness * (s.kind === KIND_ALPINE ? 130 : 84) * fin * smoothstep(lip - 9, lip - 2, r) * smoothstep(lip + talus, lip + 1, r)
    }
    const fault = 0.23 * smoothstep(0.18, 0.88, transverse)
    const sN = r / (rc * (1 + 0.14 * fracture - fault))
    if (sN < 1.24) {
      const fang = smoothstep(0.02, 0.5, perlin(ux * 3.4, uz * 3.4, S.rim) + 0.25 * perlin(ux * 9, uz * 9, S.rim + 1))
      const crown = s.roughness * (s.kind === KIND_ALPINE ? 150 : 56) * fang +
        (s.kind === KIND_VOLCANIC ? 60 : s.kind === KIND_ALPINE ? 120 : 22) * smoothstep(0.72, 0.97, gentle)
      if (sN >= 1) {
        h += crown * smoothstep(1.24, 1.1, sN) * smoothstep(0.98, 1.05, sN)
      } else {
        const edge = h + crown * 0.25
        h = edge + (v.floorHeight - edge) * smoothstep(1.0, 0.74, sN)
        if (s.craters > 0 && s.dry > 0) h += 0.42 * rc * smoothstep(0.42, 0.0, sN) * smoothstep(0.42, 0.0, sN)
      }
    }
  }
  return h
}

/** Mars keeps its dry landforms and inland drainage before the sea fills the low basins. */
function terrainGenerationSettings(settings: TerrainSettings): TerrainSettings {
  return hasMarsOceans(settings) ? { ...settings, dry: 1 } : settings
}

/** The analytic height field. Exported so tests and tools can sample between grid points. */
export function shapeHeight(L: TerrainLayout, s: TerrainSettings, x: number, z: number): number {
  return evalShapeHeight(L, terrainGenerationSettings(s), x, z, null, 0)
}

function evalShapeHeight(L: TerrainLayout, s: TerrainSettings, x: number, z: number, ctx: ShapeRowCtx | null, ix: number): number {
  if (!ctx && cachedTile !== TILE) syncTileCache()
  const S = L.seeds
  const v = L.volcano
  const worldSize = ctx ? ctx.worldSize : L.half * 2
  const localZ = ctx ? ctx.localZ : wrapDelta(z, v.z, worldSize)
  const r = Math.sqrt(x * x + (ctx ? ctx.localZ2 : localZ * localZ))
  const inv = r > 1e-6 ? 1 / r : 0
  const ux = x * inv
  const uz = localZ * inv

  // --- Island mask: a radial form, wobbled into capes and bays ---------------------------
  const F = L.fields
  let rr: number
  if (ctx) {
    fX = ctx.fXArr[ix]
    fI = ctx.fRowBase + ctx.fIxArr[ix]
    const wobble = field(F.coast)
    maskWobble = wobble
    rr = r / L.islandRadius - s.coastWobble * wobble
    if (L.isles.length > 0) {
      const isle = isleMask(L.isles, x, z, worldSize, wobble, s.coastWobble)
      if (isle < rr) rr = isle
    }
    const cont = 1 - (field(F.continent) + 0.12 * wobble - L.continentLevel) * 4
    const strait = cont + smoothstep(L.islandRadius * 0.75, L.islandRadius * 0.45, r) * 2
    if (strait < rr) rr = strait
  } else {
    rr = islandMask(L, s, x, z, r)
  }
  // A landlocked world is land all the way round (settings.ts terrainLandlocked).
  if (isLandlocked(s) && rr > LANDLOCKED_MASK) rr = LANDLOCKED_MASK
  const land = smoothstep(1.0, 0.7, rr)
  let h = -SEA_DEPTH * smoothstep(1.0, 1.4, rr) + SPAWN_LEVEL * land
  if (rr > 1.16) {
    crust.lift = crust.flatten = 0
    shapeVolcanic = 0
    if (s.craters > 0 && s.dry > 0) {
      h += ctx && ctx.hasCraters
        ? cratersWithTables(x, z, s.craters, ctx.craterT0, ctx.craterT1, ctx.craterT2)
        : craters(x, z, S.spire + 77, s.craters)
    }
    return h
  }
  let fine: number
  if (ctx) {
    if (!ctx.detailReady) {
      fillPperlinRow(ctx.detailRow, ctx.half, ctx.cell, ctx.n, kDetail, ctx.z, S.detail, cDetail, cDetail)
      ctx.detailReady = true
    }
    fine = ctx.detailRow[ix]
  } else {
    fine = pperlin(x * kDetail, z * kDetail, S.detail, cDetail, cDetail)
  }

  if (s.kind === KIND_VOLCANIC && s.look === 0 && L.massif === 1) {
    h = fireLand(L, s, x, z, localZ, r, ux, uz, field(F.roll), fine, rr, h, crust)
    if (!s.dry && r < v.calderaRadius * 1.35) {
      h = evalSummit(L, s, v, S, ux, uz, r, 0, v.calderaRadius, rimRadius(v), h)
    }
    // Keep the same fractured lip and overflow as the other glass massif.
    // Only the exposed blocks rise out of Fire's existing concave shoulder.
    if (!s.dry && r < crownReach(v)) {
      const crown = crownHeight(L, ux, uz, r, s.roughness, h)
      h += .48 * Math.max(0, crown - h)
    }
    shapeVolcanic = Math.max(smoothstep(v.radius, v.radius * .56, r), crust.glass)
    const pad = L.spawns[0]
    // Let the first bend leave the deck before the canyon levels rise.
    const runout = SPAWN_BLEND_RADIUS * 2
    if (pad && Math.abs(r - L.spawnRadius) < runout) {
      const dx = wrapDelta(x, pad.x, worldSize), dz = wrapDelta(z, pad.z, worldSize)
      const distance = Math.sqrt(dx * dx + dz * dz)
      const f = smoothstep(SPAWN_FLAT_RADIUS, SPAWN_BLEND_RADIUS, distance)
      h = SPAWN_LEVEL + (h - SPAWN_LEVEL) * f
      shapeVolcanic *= f
      crust.lift *= smoothstep(SPAWN_BLEND_RADIUS, runout, distance)
      crust.flatten *= f
    }
    return h
  }
  let warpReady = false
  let wx = 0
  let wz = 0
  const isKalraith = s.look === LOOK_KALRAITH
  let kalraithReady = false
  let kalraithGeo: KalraithObsidianGeology | null = null
  let kalraithObs = 0
  const isBadlands = s.look === LOOK_BADLANDS
  let badlandsReady = false
  let badlands: BadlandsProvinces | null = null

  // --- Plains: rolling, lightly stepped ground -------------------------------------------
  let roll = 0.5 + 0.5 * field(F.roll)
  roll = terrace(roll, 6, 0.35)
  if (isBadlands && land > 0) {
    badlandsReady = true
    badlands = badlandsProvinces(x, z, worldSize, BADLANDS_SCRATCH)
  }
  const plainRollScale = badlands ? 1 - 0.68 * badlands.alkali : 1
  h += (4 + 12 * s.roughness) * 2 * (roll - 0.35) * land * plainRollScale

  // --- Volcano ------------------------------------------------------------------------------
  let gentle = ux * v.gentleX + uz * v.gentleZ
  gentle = gentle > 0 ? gentle * gentle : 0
  const radius = v.radius * (1 + v.gentleStretch * gentle)
  const t = r / radius
  let volcanic = 0
  const granite = s.kind === KIND_ALPINE && s.alpineGranite === 1
  if (L.massif) {
    if (r < v.radius * 1.3) {
      h += massifRelief(L, x, localZ, s.roughness, granite, h)
      volcanic = smoothstep(1, 0.45, t)
    }
  } else if (t < 1) {
    h += evalConeVolcano(v, s, S, F, x, z, ux, uz, r, t, gentle)
    volcanic = smoothstep(1.0, 0.45, t)
  }

  // --- Massifs and spires: steep rock standing abruptly out of smooth plains ------------
  const foot = radius * FOOT_RING
  const band = smoothstep(foot + 45, foot + 115, r) * smoothstep(1.12, 0.9, rr)
  if (band > 0) {
    let clear = 1
    for (let i = 0; i < L.spawns.length; i++) {
      const p = L.spawns[i]
      const ap = x * p.dirX + localZ * p.dirZ
      if (ap <= 0) continue
      const pr = L.spawnRadius
      const inward = smoothstep(pr + 70, pr + 20, ap)
      if (inward > 0) {
        const crossP = -x * p.dirZ + localZ * p.dirX
        // |approachMeander| <= 50 * sqrt(2) < 71, so |crossP| >= 230 always yields |lp| > 150 (smoothstep === 0).
        if (crossP > -230 && crossP < 230) {
          const lp = crossP - approachMeander(pr - ap, S.approach + 31 * i)
          const a = lp < 0 ? -lp : lp
          clear *= 1 - inward * smoothstep(150, 80, a)
          if (clear <= 0) break
        }
      }
      const dx = wrapDelta(x, p.x, worldSize)
      const dz = ctx ? ctx.spawnDz[i] : wrapDelta(z, p.z, worldSize)
      const d2 = dx * dx + dz * dz
      if (d2 < 150 * 150) {
        clear *= smoothstep(70, 150, Math.sqrt(d2))
        if (clear <= 0) break
      }
    }
    if (clear > 0 && s.mesaHeight > 0) {
      let cragMaskNoise: number
      if (ctx) {
        if (!ctx.cragMaskReady) {
          fillPperlinRow(ctx.cragMaskRow, ctx.half, ctx.cell, ctx.n, kCragMask, ctx.z, S.cragMask + 9, cCragMask, cCragMask)
          ctx.cragMaskReady = true
        }
        cragMaskNoise = ctx.cragMaskRow[ix]
      } else {
        cragMaskNoise = pperlin(x * kCragMask, z * kCragMask, S.cragMask + 9, cCragMask, cCragMask)
      }
      const m = field(F.mask) + 0.35 * cragMaskNoise
      const edge0 = 0.52 - s.cragDensity * 1.15
      const mask = smoothstep(edge0, edge0 + 0.11, m) * band * clear
      if (isKalraith) {
        const foothill = smoothstep(edge0 - 0.015, edge0 + 0.08, m) * band * clear
        if (foothill > 0.001) {
          if (!kalraithReady) {
            kalraithReady = true
            kalraithGeo = kalraithObsidianGeology(x, z, worldSize, KALRAITH_GEO_SCRATCH)
            kalraithObs = kalraithGeo.zone
          }
          if (kalraithGeo && kalraithObs > 0.02) {
            h += evalKalraithFoothill(S, F, ctx, x, z, fine, foothill, kalraithGeo)
            if (helperVolcanic > volcanic) volcanic = helperVolcanic
          }
        }
      }
      if (mask > 0) {
        if (!warpReady) { wx = x + field(F.warpX); wz = z + field(F.warpZ); warpReady = true }
        if (isKalraith && !kalraithReady) {
          kalraithReady = true
          kalraithGeo = kalraithObsidianGeology(x, z, worldSize, KALRAITH_GEO_SCRATCH)
          kalraithObs = kalraithGeo.zone
        }
        if (isBadlands && !badlandsReady) {
          badlandsReady = true
          badlands = badlandsProvinces(x, z, worldSize, BADLANDS_SCRATCH)
        }
        h += evalMassifCell(L, s, S, ctx, x, z, wx, wz, h, m, mask, granite, kalraithObs, badlands)
        if (helperVolcanic > volcanic) volcanic = helperVolcanic
      }
    }
    if (clear > 0 && s.spireHeight > 0) {
      if (!warpReady) { wx = x + field(F.warpX); wz = z + field(F.warpZ); warpReady = true }
      const sp = ctx && ctx.hasSpire ? spireFieldWithTable(wx, wz, ctx.spireT) : spireField(wx, wz, S.spire)
      if (sp > 0) {
        if (isKalraith && !kalraithReady) {
          kalraithReady = true
          kalraithGeo = kalraithObsidianGeology(x, z, worldSize, KALRAITH_GEO_SCRATCH)
          kalraithObs = kalraithGeo.zone
        }
        if (isBadlands && !badlandsReady) {
          badlandsReady = true
          badlands = badlandsProvinces(x, z, worldSize, BADLANDS_SCRATCH)
        }
        h += evalSpireCell(s, S, wx, wz, sp, band, clear, isKalraith, kalraithObs, badlands)
        if (helperVolcanic > volcanic) volcanic = helperVolcanic
      }
    }
  }

  // --- Peaks: the extra mountains (landforms.ts), fading out where their foot meets the sea --
  if (L.peaks.length > 0) {
    let ph = peaksHeight(L.peaks, x, z, worldSize, s.roughness, s.look === 0 || s.look === 5)
    if (ph !== 0) {
      let pv = peaksVolcanic
      if (isKalraith && ph > 18) {
        if (!kalraithReady) {
          kalraithReady = true
          kalraithGeo = kalraithObsidianGeology(x, z, worldSize, KALRAITH_GEO_SCRATCH)
          kalraithObs = kalraithGeo.zone
        }
        if (kalraithObs > 0.001) {
          if (!warpReady) { wx = x + field(F.warpX); wz = z + field(F.warpZ); warpReady = true }
          const pkBlend = smoothstep(18, 45, ph) * kalraithObs
          const pTerr = terrace(Math.min(1, ph / 140), 5, 0.84) * 140
          ph += (pTerr - ph) * 0.55 * pkBlend
          const pkMask = smoothstep(26, 56, ph) * kalraithObs
          const pkRib = pridged(wx * kObsCleavage, wz * kObsCleavage, S.ridge + 41, 2, cObsCleavage, cObsCleavage)
          ph += 11 * pkMask * pkRib * pkRib
          const obsPv = 0.55 * pkBlend
          if (obsPv > pv) pv = obsPv
        }
      }
      h += ph * smoothstep(1.1, 0.9, rr)
      if (pv > volcanic) volcanic = pv
    }
  }

  // --- Dunes and grain on open ground ----------------------------------------------------
  const calm = (1 - volcanic) * land
  if (s.duneHeight > 0 && calm > 0.05) {
    const alongX = ctx ? ctx.alongX : L.windX * L.windX > L.windZ * L.windZ
    const cu = cDuneU
    const cw = cDuneW
    const u = ((alongX ? x : z) * cu) / TILE
    const duneNoise = ctx && alongX
      ? pperlinAtX(u + 0.6 * field(F.duneWarp), cu, ctx.rowDune)
      : pperlin(u + 0.6 * field(F.duneWarp), ((alongX ? z : x) * cw) / TILE, S.dune, cu, cw)
    let d = 1 - Math.abs(duneNoise)
    d *= d
    h += s.duneHeight * d * calm
  }
  h += 0.9 * fine * (0.3 + 0.7 * land)

  // --- Impact craters on open ground, clear of the centre feature and its ring road -------
  if (s.craters > 0) {
    const open = (s.dry > 0 ? 1 : land) * smoothstep(1.02, 1.3, t)
    if (open > 0) {
      h += (ctx && ctx.hasCraters
        ? cratersWithTables(x, z, s.craters, ctx.craterT0, ctx.craterT1, ctx.craterT2)
        : craters(x, z, S.spire + 77, s.craters)) * open
    }
  }

  // --- Summit: a flat top for the rim road, a crown of rock fangs, and the crater -------
  const rc = v.calderaRadius
  const rho = rimRadius(v)
  if ((L.massif && !s.dry && r < rc * 1.35) || (!L.massif && r < rho * 2.2)) {
    h = evalSummit(L, s, v, S, ux, uz, r, gentle, rc, rho, h)
  }
  if (L.massif === 1 && r < crownReach(v) && hasGlassCrown(L, s)) {
    h = crownHeight(L, ux, uz, r, s.roughness, h)
  }

  // --- Spawn pads: flat ground near the coast --------------------------------------------
  // Every pad is on the spawn ring, so only samples near that ring need the search.
  const offRing = r - L.spawnRadius
  if (offRing < SPAWN_BLEND_RADIUS && offRing > -SPAWN_BLEND_RADIUS) {
    for (let i = 0; i < L.spawns.length; i++) {
      const p = L.spawns[i]
      const dx = wrapDelta(x, p.x, worldSize)
      const dz = ctx ? ctx.spawnDz[i] : wrapDelta(z, p.z, worldSize)
      const d2 = dx * dx + dz * dz
      if (d2 < SPAWN_BLEND_RADIUS * SPAWN_BLEND_RADIUS) {
        const f = smoothstep(SPAWN_FLAT_RADIUS, SPAWN_BLEND_RADIUS, Math.sqrt(d2))
        h = SPAWN_LEVEL + (h - SPAWN_LEVEL) * f
        volcanic *= f
      }
    }
  }

  // --- Shore: a bank at the waterline ----------------------------------------------------
  // The ground crosses the liquid surface steeply, so the coast is a crisp line with a low
  // bank above it and no wide shelf lying a few centimetres under the surface. A monotone
  // piecewise linear remap, continuous at both ends.
  if (h > -6 && h < 8 && t >= 1 && s.dry === 0) {
    if (h < -1) h = -6 + (h + 6) * 0.4
    else if (h < 1) h = -4 + (h + 1) * 2.8
    else h = 1.6 + (h - 1) * (6.4 / 7)
  }

  shapeVolcanic = volcanic
  return h
}

export const shapePass: TerrainPass = {
  name: 'shape',
  run(data) {
    if (cachedTile !== TILE) syncTileCache()
    const { resolution: n, cell, heights, volcanic, layout, settings } = data
    const relief = settings.kind === KIND_VOLCANIC && settings.look === 0 && layout.massif === 1
      && settings.waterwaysV2 && !settings.dry ? beginFireRelief(data) : undefined
    const half = data.size / 2
    const worldSize = layout.half * 2
    const S = layout.seeds
    const F = layout.fields
    const fMax = F.n - 1.001
    const alongX = layout.windX * layout.windX > layout.windZ * layout.windZ
    const needDuneRow = settings.duneHeight > 0 && alongX
    const needCraters = settings.craters > 0
    const isKalraith = settings.look === LOOK_KALRAITH
    const fIxArr = new Int32Array(n)
    const fXArr = new Float64Array(n)
    for (let ix = 0; ix < n; ix++) {
      let gx = (-half + ix * cell + F.half) / F.step
      gx = gx < 0 ? 0 : gx > fMax ? fMax : gx
      const fi = Math.floor(gx)
      fIxArr[ix] = fi
      fXArr[ix] = gx - fi
    }
    const ctx: ShapeRowCtx = {
      n,
      half,
      cell,
      worldSize,
      z: 0,
      localZ: 0,
      localZ2: 0,
      fRowBase: 0,
      fIxArr,
      fXArr,
      alongX,
      detailRow: new Float64Array(n),
      detailReady: false,
      cragMaskRow: new Float64Array(n),
      cragMaskReady: false,
      rowDune: createPperlinRow(),
      spawnDz: new Float64Array(layout.spawns.length),
      massifT0: getCellularTable(S.crag, cMassif0),
      massifT1: getCellularTable(S.crag + 1, cMassif1),
      massifT2: getCellularTable(S.crag + 2, cMassif2),
      hasObsShard: isKalraith,
      obsShardT0: isKalraith ? getCellularTable(S.spire + 53, cObsShard) : EMPTY_F64,
      obsShardT1: isKalraith ? getCellularTable(S.spire + 43, cObsShard) : EMPTY_F64,
      hasSpire: settings.spireHeight > 0,
      spireT: settings.spireHeight > 0 ? getSpireTable(S.spire, cSpire) : EMPTY_SPIRE,
      hasCraters: needCraters,
      craterT0: needCraters ? getCraterTable(S.spire + 77, cCrater0) : EMPTY_CRATER,
      craterT1: needCraters ? getCraterTable(S.spire + 78, cCrater1) : EMPTY_CRATER,
      craterT2: needCraters ? getCraterTable(S.spire + 79, cCrater2) : EMPTY_CRATER,
    }
    const spawns = layout.spawns
    const spawnCount = spawns.length
    const spawnDz = ctx.spawnDz
    const vZ = layout.volcano.z
    fN = F.n
    for (let iz = 0; iz < n; iz++) {
      const z = -half + iz * cell
      const row = iz * n
      const localZ = wrapDelta(z, vZ, worldSize)
      ctx.z = z
      ctx.localZ = localZ
      ctx.localZ2 = localZ * localZ
      let gz = (z + F.half) / F.step
      gz = gz < 0 ? 0 : gz > fMax ? fMax : gz
      const fIz = Math.floor(gz)
      fZ = gz - fIz
      ctx.fRowBase = fIz * F.n
      ctx.detailReady = false
      ctx.cragMaskReady = false
      if (needDuneRow) preparePperlinRow((z * cDuneW) / TILE, S.dune, cDuneW, ctx.rowDune)
      for (let i = 0; i < spawnCount; i++) spawnDz[i] = wrapDelta(z, spawns[i].z, worldSize)
      for (let ix = 0; ix < n; ix++) {
        heights[row + ix] = evalShapeHeight(layout, settings, -half + ix * cell, z, ctx, ix)
        volcanic[row + ix] = shapeVolcanic
        if (relief) {
          relief[2 * (row + ix)] = crust.lift
          relief[2 * (row + ix) + 1] = crust.flatten
        }
      }
    }
  },
}

/**
 * Phase 1 physical heightfield Nyquist and ridge smoothing (#1352).
 *
 * Steep spires and ridged noise can contain spatial frequencies above the 4 m grid's Nyquist
 * limit, creating 4 m sawtooth facets on both physics and visuals at every quality tier. Two
 * passes of periodic curvature- and slope-aware 3x3 binomial smoothing remove sub-4 m shark-teeth
 * on steep ridges while strictly preserving roads, spawn pads, caves, caverns, space bases,
 * monuments, arches, waterways, and shorelines (<= SEA_LEVEL + 1.5 m). Runs right before
 * `forestPass` (after all landform, road, hydrology, cave, and base passes and before Rapier
 * collider and clipmap atlas packing) so no feature placement shifts on any seed. Legacy Alpine
 * Ascent saves (`alpineAscent === 1 && alpineRelief < 4`) and worlds with `ridgeSmooth === 0`
 * skip this pass bit-for-bit.
 */
// Temporary landform height snapshots for ridgeSmoothPass (cleared immediately when ridgeSmoothPass runs).
const preFeatureSnapshots = new WeakMap<TerrainData, {
  preRoad: Float32Array
  postRoad?: Float32Array
  postRoadDist?: Float32Array
}>()

export const ridgeSmoothSnapshotPass: TerrainPass = {
  name: 'ridgeSmoothSnapshot',
  run(data) {
    const s = data.settings
    if ((s.ridgeSmooth ?? 1) <= 0) return
    if (s.kind === KIND_ALPINE && s.look === LOOK_ALPINE && (s.alpineAscent ?? 0) === 1 && (s.alpineRelief ?? 0) < 4) return
    preFeatureSnapshots.set(data, { preRoad: data.heights.slice() })
  },
}

export const ridgeSmoothPostRoadSnapshotPass: TerrainPass = {
  name: 'ridgeSmoothPostRoadSnapshot',
  run(data) {
    const snap = preFeatureSnapshots.get(data)
    if (!snap) return
    snap.postRoad = data.heights.slice()
    snap.postRoadDist = data.roadDist.slice()
  },
}

export const ridgeSmoothPass: TerrainPass = {
  name: 'ridgeSmooth',
  run(data) {
    const snap = preFeatureSnapshots.get(data)
    preFeatureSnapshots.delete(data)
    const s = data.settings
    if ((s.ridgeSmooth ?? 1) <= 0) return
    // Keep saved pre-Sierra Alpine Ascent worlds (alpine-saved-versions.test.ts) bit-for-bit identical.
    if (s.kind === KIND_ALPINE && s.look === LOOK_ALPINE && (s.alpineAscent ?? 0) === 1 && (s.alpineRelief ?? 0) < 4) return
    const n = data.resolution
    const period = n - 1
    if (period < 4) return
    const cell = data.cell
    const invCell = 1 / cell
    const half = data.size * 0.5
    const heights = data.heights
    const roadDist = data.roadDist
    const base = snap?.preRoad ?? heights
    const postRoad = snap?.postRoad ?? null
    const postRoadDist = snap?.postRoadDist ?? roadDist

    // Precompute spawn-pad protection guard (1 = free to smooth, 0 = strictly protected).
    // Computing the smoothing field strictly from the pre-feature landform heights (`base`)
    // makes ridge smoothing 100% independent of downstream passes (roads, lava, hot springs,
    // spring caves, caverns, architecture, turnouts, space bases), while applying it right
    // before forestPass preserves all landmark/sanctuary surveys on the original landform.
    const guard = new Float32Array(period * period).fill(1)
    const protectDisk = (wx0: number, wz0: number, inner: number, outer: number) => {
      const outer2 = outer * outer
      const reachCells = Math.ceil(outer / cell) + 1
      const cx = Math.round((wx0 + half) / cell)
      const cz = Math.round((wz0 + half) / cell)
      for (let dz = -reachCells; dz <= reachCells; dz++) {
        const iz = ((cz + dz) % period + period) % period
        const wz = -half + iz * cell
        const dWorldZ = wrapDelta(wz, wz0, data.size)
        const dWorldZ2 = dWorldZ * dWorldZ
        if (dWorldZ2 >= outer2) continue
        const row = iz * period
        for (let dx = -reachCells; dx <= reachCells; dx++) {
          const ix = ((cx + dx) % period + period) % period
          const wx = -half + ix * cell
          const dWorldX = wrapDelta(wx, wx0, data.size)
          const d2 = dWorldX * dWorldX + dWorldZ2
          if (d2 >= outer2) continue
          const g = smoothstep(inner, outer, Math.sqrt(d2))
          if (g < guard[row + ix]) guard[row + ix] = g
        }
      }
    }
    for (const sp of data.layout.spawns) protectDisk(sp.x, sp.z, SPAWN_FLAT_RADIUS + 4, SPAWN_FLAT_RADIUS + 16)

    const src = new Float32Array(period * period)
    const dst = new Float32Array(period * period)
    for (let iz = 0; iz < period; iz++) {
      const hRow = iz * n
      const sRow = iz * period
      for (let ix = 0; ix < period; ix++) src[sRow + ix] = base[hRow + ix]
    }

    // Two conservative passes: removes Nyquist 2*cell sawtooth on steep ridges/cliffs while
    // leaving gentle drivable slopes (<= 32 deg), moderate lookout crests, and macro peaks intact.
    const passes = 2
    for (let pass = 0; pass < passes; pass++) {
      const input = pass === 0 ? src : dst
      const output = pass === 0 ? dst : src
      const preSmooth = data.trees.length > 0 ? heights.slice() : null

    for (let iz = 0; iz < period; iz++) {
        const zm = iz === 0 ? period - 1 : iz - 1
        const zp = iz === period - 1 ? 0 : iz + 1
        const rowM = zm * period
        const rowC = iz * period
        const rowP = zp * period
        for (let ix = 0; ix < period; ix++) {
          const hC = input[rowC + ix]
          // Preserve shorelines and submerged beds strictly.
          if (hC <= SEA_LEVEL + 1.5) { output[rowC + ix] = hC; continue }
          const pGuard = guard[rowC + ix]
          if (pGuard <= 0) { output[rowC + ix] = hC; continue }
          const xm = ix === 0 ? period - 1 : ix - 1
          const xp = ix === period - 1 ? 0 : ix + 1
          const hL = input[rowC + xm], hR = input[rowC + xp]
          const hD = input[rowM + ix], hU = input[rowP + ix]
          // Require steepness on both opposite sides of at least one cardinal axis
          // (`max(min(dL, dR), min(dD, dU))`). This fires on every steep mountain face,
          // diagonal wall, and sharp ridge crest while leaving flat plateau edges,
          // 90-degree plateau corners, and drivable approaches strictly untouched (#1352).
          const dL = Math.abs(hC - hL), dR = Math.abs(hC - hR)
          const dD = Math.abs(hC - hD), dU = Math.abs(hC - hU)
          const minX = dL < dR ? dL : dR
          const minZ = dD < dU ? dD : dU
          const maxSlope = (minX > minZ ? minX : minZ) * invCell
          if (maxSlope <= 0.78) { output[rowC + ix] = hC; continue }
          const avg4 = 0.25 * (hL + hR + hD + hU)
          const lap = Math.abs(avg4 - hC)
          const creaseX = 0.5 * Math.abs(hL + hR - 2 * hC)
          const creaseZ = 0.5 * Math.abs(hD + hU - 2 * hC)
          const crease = lap > creaseX ? (lap > creaseZ ? lap : creaseZ) : (creaseX > creaseZ ? creaseX : creaseZ)
          const flatGuard = smoothstep(0.78, 1.08, maxSlope)
          const slopeW = smoothstep(0.85, 1.55, maxSlope)
          const creaseW = smoothstep(0.75, 2.25, crease)
          const seaGuard = smoothstep(SEA_LEVEL + 1.5, SEA_LEVEL + 6.0, hC)
          const w = flatGuard * seaGuard * pGuard * Math.min(0.92, 0.45 * slopeW + 0.65 * creaseW)
          if (w <= 1e-5) { output[rowC + ix] = hC; continue }
          const hDL = input[rowM + xm], hDR = input[rowM + xp]
          const hUL = input[rowP + xm], hUR = input[rowP + xp]
          const blur = (4 * hC + 2 * (hL + hR + hD + hU) + (hDL + hDR + hUL + hUR)) * 0.0625
          // Cap per-pass displacement to Nyquist sawtooth scale so sheer 50+ m granite/ice walls
          // keep their dramatic vertical cliffs and cliff-foot geometry intact (#1352).
          const rawDelta = blur - hC
          const clamped = rawDelta > 2.2 ? 2.2 : rawDelta < -2.2 ? -2.2 : rawDelta
          output[rowC + ix] = hC + w * clamped
        }
      }
    }

    // Targeted steep road cut-bank smoother: diagonal road cuts across the 4 m grid create
    // > 45 deg sawtooth accordion walls beside road verges (e.g. Glacial Seed 827566). Smooth
    // them purely from the post-roadsPass snapshot so road decks (<= 10 m) and all downstream
    // features (caves, caverns, architecture, turnouts, fauna lookouts) remain untouched.
    let roadSrc: Float32Array | null = null
    let roadZone: Uint8Array | null = null
    if (postRoad) {
      roadSrc = new Float32Array(period * period)
      const roadDst = new Float32Array(period * period)
      roadZone = new Uint8Array(period * period)
      const preSmooth = data.trees.length > 0 ? heights.slice() : null

    for (let iz = 0; iz < period; iz++) {
        const hRow = iz * n
        const sRow = iz * period
        for (let ix = 0; ix < period; ix++) {
          const idx = hRow + ix
          // Feed already-smoothed natural cliff heights outside road cuts so cut-bank joins stay seamless.
          const changed = postRoad[idx] !== base[idx]
          roadSrc[sRow + ix] = changed ? postRoad[idx] : src[sRow + ix]
          if (changed) {
            for (let dz = -2; dz <= 2; dz++) {
              const jz = ((iz + dz) % period + period) % period
              const jRow = jz * period
              for (let dx = -2; dx <= 2; dx++) {
                const jx = ((ix + dx) % period + period) % period
                roadZone[jRow + jx] = 1
              }
            }
          }
        }
      }
      for (let pass = 0; pass < 2; pass++) {
        const input = pass === 0 ? roadSrc : roadDst
        const output = pass === 0 ? roadDst : roadSrc
        const preSmooth = data.trees.length > 0 ? heights.slice() : null

    for (let iz = 0; iz < period; iz++) {
          const zm = iz === 0 ? period - 1 : iz - 1
          const zp = iz === period - 1 ? 0 : iz + 1
          const rowM = zm * period, rowC = iz * period, rowP = zp * period
          const hRow = iz * n
          for (let ix = 0; ix < period; ix++) {
            const hC = input[rowC + ix]
            const idx = hRow + ix
            const rd = postRoadDist[idx]
            if (!roadZone[rowC + ix] || hC <= SEA_LEVEL + 1.5 || rd <= 10 || guard[rowC + ix] <= 0) { output[rowC + ix] = hC; continue }
            const xm = ix === 0 ? period - 1 : ix - 1
            const xp = ix === period - 1 ? 0 : ix + 1
            const hL = input[rowC + xm], hR = input[rowC + xp]
            const hD = input[rowM + ix], hU = input[rowP + ix]
            const dL = Math.abs(hC - hL), dR = Math.abs(hC - hR)
            const dD = Math.abs(hC - hD), dU = Math.abs(hC - hU)
            const maxSlope = (dL > dR ? (dL > dD ? (dL > dU ? dL : dU) : (dD > dU ? dD : dU))
              : (dR > dD ? (dR > dU ? dR : dU) : (dD > dU ? dD : dU))) * invCell
            if (maxSlope <= 1.05) { output[rowC + ix] = hC; continue }
            const avg4 = 0.25 * (hL + hR + hD + hU)
            const lap = Math.abs(avg4 - hC)
            const creaseX = 0.5 * Math.abs(hL + hR - 2 * hC)
            const creaseZ = 0.5 * Math.abs(hD + hU - 2 * hC)
            const crease = lap > creaseX ? (lap > creaseZ ? lap : creaseZ) : (creaseX > creaseZ ? creaseX : creaseZ)
            if (crease <= 0.85) { output[rowC + ix] = hC; continue }
            const rdGuard = smoothstep(10, 14, rd)
            const slopeW = smoothstep(1.05, 1.65, maxSlope)
            const creaseW = smoothstep(0.85, 2.20, crease)
            const seaGuard = smoothstep(SEA_LEVEL + 1.5, SEA_LEVEL + 6.0, hC)
            const w = rdGuard * seaGuard * guard[rowC + ix] * Math.min(0.92, 0.55 * slopeW + 0.55 * creaseW)
            if (w <= 1e-5) { output[rowC + ix] = hC; continue }
            const hDL = input[rowM + xm], hDR = input[rowM + xp]
            const hUL = input[rowP + xm], hUR = input[rowP + xp]
            const blur = (4 * hC + 2 * (hL + hR + hD + hU) + (hDL + hDR + hUL + hUR)) * 0.0625
            // Cap upward fill at road cut-bank toes (+1.5 m per pass) so flight landing
            // clearances (e.g. Alpine Golden eagle perches) stay open while convex sawtooth
            // cut-bank teeth smooth freely downward (-5.5 m per pass).
            const rawDelta = blur - hC
            const clamped = rawDelta > 1.5 ? 1.5 : rawDelta < -5.5 ? -5.5 : rawDelta
            output[rowC + ix] = hC + w * clamped
          }
        }
      }
    }

    // Write final pass back onto untouched off-road landform cells (leaving road decks,
    // launch-ramp runways, rivers/lakes, non-hot-spring pools, Yeti Sanctuaries, and Alpine
    // cliff shelters untouched, and keeping carved off-road cave cells strictly <= smoothed
    // landform so cave/cavern carve invariants hold identically), then seal seams.
    const caverns = data.caverns ?? []
    const writeProtected = new Uint8Array(period * period)
    const protectWriteDisk = (wx0: number, wz0: number, radius: number) => {
      const r2 = radius * radius
      const reachCells = Math.ceil(radius / cell) + 1
      const cx = Math.round((wx0 + half) / cell)
      const cz = Math.round((wz0 + half) / cell)
      for (let dz = -reachCells; dz <= reachCells; dz++) {
        const iz = ((cz + dz) % period + period) % period
        const wz = -half + iz * cell
        const dWorldZ = wrapDelta(wz, wz0, data.size)
        const dWorldZ2 = dWorldZ * dWorldZ
        if (dWorldZ2 >= r2) continue
        const row = iz * period
        for (let dx = -reachCells; dx <= reachCells; dx++) {
          const ix = ((cx + dx) % period + period) % period
          const wx = -half + ix * cell
          const dWorldX = wrapDelta(wx, wx0, data.size)
          if (dWorldX * dWorldX + dWorldZ2 < r2) writeProtected[row + ix] = 1
        }
      }
    }
    for (const l of data.inlandLakes ?? []) protectWriteDisk(l.x, l.z, l.radius + 12)
    for (const s of data.fireShelves ?? []) {
      protectWriteDisk(s.x - .5 * s.length * s.dirX, s.z - .5 * s.length * s.dirZ, s.length)
    }
    if (data.lava.lake) protectWriteDisk(data.lava.lake.x, data.lava.lake.z, data.lava.lake.radius + 12)
    for (const p of data.lava.pools) {
      if (p.hotSpring) continue
      protectWriteDisk(p.x, p.z, p.radius + 10)
    }
    for (const rv of data.lava.rivers) {
      const rw = rv.width * 0.5 + 10
      for (const pt of rv.points) protectWriteDisk(pt.x, pt.z, rw)
      if (rv.pool) protectWriteDisk(rv.pool.x, rv.pool.z, rv.pool.radius + 10)
      if (rv.source) protectWriteDisk(rv.source.x, rv.source.z, rv.source.radius + 10)
    }
    for (const c of caverns) {
      if (c.yetiSanctuary) {
        protectWriteDisk(c.centreX, c.centreZ, c.clearRadius + 40)
        const a = c.yetiSanctuary
        protectWriteDisk(a.terraceX, a.terraceZ, 64)
        for (let along = -24; along <= 56; along += 8) {
          protectWriteDisk(a.terraceX + along * a.outX, a.terraceZ + along * a.outZ, 20)
        }
      } else if (c.shelter) {
        protectWriteDisk(c.centreX, c.centreZ, c.clearRadius + 28)
      }
    }
    // Preserve grid cells beneath pre-planted Mars rock footprints (#486, #1383 carveMarsNetworks)
    // so crater boulders and float rocks never float or get buried by ridge smoothing.
    for (const rock of data.marsRocks ?? []) {
      const gx = (rock.x + half) / cell, gz = (rock.z + half) / cell
      const rCells = rock.radius / cell
      const x0 = Math.max(0, Math.floor(gx - rCells)), x1 = Math.min(n - 1, Math.ceil(gx + rCells))
      const z0 = Math.max(0, Math.floor(gz - rCells)), z1 = Math.min(n - 1, Math.ceil(gz + rCells))
      for (let iz = z0; iz <= z1; iz++) {
        const izp = iz === period ? 0 : iz
        const row = izp * period
        for (let ix = x0; ix <= x1; ix++) {
          const ixp = ix === period ? 0 : ix
          writeProtected[row + ixp] = 1
        }
      }
    }

    const preSmooth = data.trees.length > 0 ? heights.slice() : null

    for (let iz = 0; iz < period; iz++) {
      const hRow = iz * n
      const sRow = iz * period
      for (let ix = 0; ix < period; ix++) {
        if (writeProtected[sRow + ix]) continue
        const idx = hRow + ix
        // Leave the breaks between glass plates in the original heightfield.
        if (data.fireShelves && data.volcanic[idx] > .5 && roadDist[idx] > 20) continue
        const cur = heights[idx]
        const b = base[idx]
        if (postRoad && roadSrc && roadZone && roadZone[sRow + ix]) {
          if (postRoadDist[idx] > 10 && roadDist[idx] > 10) {
            const rs = roadSrc[sRow + ix]
            const ref = postRoad[idx]
            if (cur === ref) {
              heights[idx] = rs
            } else if (cur < ref && rs < cur) {
              heights[idx] = rs
            }
          }
          continue
        }
        if (roadDist[idx] <= 12) continue
        const smoothed = src[sRow + ix]
        if (cur === b) {
          heights[idx] = smoothed
        } else if (cur < b && smoothed < cur) {
          heights[idx] = smoothed
        }
      }
      heights[hRow + period] = heights[hRow]
    }
    const lastRow = period * n
    for (let ix = 0; ix < n; ix++) heights[lastRow + ix] = heights[ix]

    // Keep cavern restored-hill snapshots (`c.ground`) synchronized with smoothed off-road landform
    // cells using the exact same writeback predicate so cavern roofs weld flush beneath smoothed
    // slopes and real-hole pre-carve restoration stays bit-exact against uncarved neighbours.
    for (const c of caverns) {
      if (c.yetiSanctuary || c.shelter) continue
      const g = c.ground
      if (!g) continue
      for (let dz = 0; dz < g.nz; dz++) {
        const iz = g.iz0 + dz
        const izp = iz === period ? 0 : iz
        const hRow = iz * n
        const sRow = izp * period
        const gRow = dz * g.nx
        for (let dx = 0; dx < g.nx; dx++) {
          const ix = g.ix0 + dx
          const ixp = ix === period ? 0 : ix
          if (writeProtected[sRow + ixp]) continue
          const idx = hRow + ix
          const b = base[idx]
          const isRoadMod = !!(postRoad && roadSrc && roadZone && roadZone[sRow + ixp])
          if (isRoadMod) {
            if (postRoadDist[idx] <= 10 || roadDist[idx] <= 10) continue
          } else {
            if (roadDist[idx] <= 12) continue
          }
          const gh = g.heights[gRow + dx]
          // A late road can raise an uncarved cell above the ridge snapshot.
          // If the patch already matches the final grade, restoring it must keep that grade.
          if (gh === heights[idx]) continue
          const smoothed = isRoadMod ? roadSrc![sRow + ixp] : src[sRow + ixp]
          const ref = isRoadMod ? postRoad![idx] : b
          if ((heights[idx] === smoothed && gh === ref) || smoothed < gh) {
            g.heights[gRow + dx] = smoothed
          }
        }
      }
    }

    if (preSmooth) reseatTrees(data, preSmooth)
  },
}

// Apply the #917 cliff cull and reseat the original tree slots on the finished terrain.
// A shelf can change the steepness and height under a tree as well as clearing its tread.
function reseatTrees(data: TerrainData, before: Float32Array): void {
  const { heights, resolution: n, cell, graniteShelfClear } = data, half = data.size / 2, period = n - 1
  const trees = data.trees
  const count = trees.length / TREE_STRIDE
  const slots = data.treeOriginalSlots
  const sampleFrom = (grid: Float32Array, wx: number, wz: number): number => {
    let gx = (wx + half) / cell, gz = (wz + half) / cell
    gx = gx < 0 ? 0 : gx > period - 0.0001 ? period - 0.0001 : gx
    gz = gz < 0 ? 0 : gz > period - 0.0001 ? period - 0.0001 : gz
    const ix = Math.floor(gx), iz = Math.floor(gz)
    const fx = gx - ix, fz = gz - iz
    const r0 = iz * n, r1 = (iz + 1) * n
    const h00 = grid[r0 + ix], h10 = grid[r0 + ix + 1]
    const h01 = grid[r1 + ix], h11 = grid[r1 + ix + 1]
    return fx + fz <= 1
      ? h00 + (h10 - h00) * fx + (h01 - h00) * fz
      : h11 + (h01 - h11) * (1 - fx) + (h10 - h11) * (1 - fz)
  }
  const sampleAt = (wx: number, wz: number): number => sampleFrom(heights, wx, wz)
  const plan = data.treePlan
  const keepIdx = new Uint16Array(count)
  let kept = 0
  for (let i = 0; i < count; i++) {
    const at = i * TREE_STRIDE
    const x = trees[at], z = trees[at + 2]
    if (graniteShelfClear?.[Math.round((z + half) / cell) * n + Math.round((x + half) / cell)]) continue
    const dh = sampleFrom(heights, x, z) - sampleFrom(before, x, z)
    const nextY = dh !== 0 ? trees[at + 1] + dh : trees[at + 1]
    if (onCliffFace(sampleAt, x, nextY, z)) continue
    if (dh !== 0) {
      trees[at + 1] = nextY
      if (plan) {
        const origSlot = slots ? slots[i] : i
        const planAt = origSlot * TREE_STRIDE
        if (planAt + 1 < plan.length) plan[planAt + 1] = nextY
      }
    }
    keepIdx[kept++] = i
  }
  if (kept < count) {
    if (!data.treePlan) data.treePlan = trees.slice()
    const nextTrees = new Float32Array(kept * TREE_STRIDE)
    const nextSlots = new Uint16Array(kept)
    for (let i = 0; i < kept; i++) {
      const srcIdx = keepIdx[i]
      const srcAt = srcIdx * TREE_STRIDE
      const dstAt = i * TREE_STRIDE
      for (let k = 0; k < TREE_STRIDE; k++) nextTrees[dstAt + k] = trees[srcAt + k]
      nextSlots[i] = slots ? slots[srcIdx] : srcIdx
    }
    data.trees = nextTrees
    data.treeOriginalSlots = nextSlots
  }
}

/**
 * The standard pass order. A function rather than a constant because the pass modules
 * import this one: resolving at call time keeps the import cycle harmless.
 */
export function defaultPasses(): TerrainPass[] {
  return [shapePass, alpineGeomorphPass, ridgeSmoothSnapshotPass, roadsPass, ridgeSmoothPostRoadSnapshotPass, lavaPass, inlandLakesPass, archipelagoCascadesPass, springCavesPass, ventsPass, monumentPass, archPass, architecturePass, spaceBasesPass, cavernPass, seaCavesPass, connectRampRoadsPass, alpineTurnoutPass, alpineAscentPass, alpineLandformPass, forestPass, ridgeSmoothPass, graniteShelvesPass, benchPatchesPass, fireFissuresPass]
}

/**
 * Resolve the terrain generation pass pipeline for a world's landform traits.
 * Enclosed glacial basins use the basin + cliff-shelter + forest pipeline so craters,
 * spillways and radial island roads do not cut through the lakebed; all other worlds
 * run `defaultPasses()`.
 */
export function passesForWorld(data: Pick<TerrainData, 'settings'>): TerrainPass[] {
  // Revisions 0 and 1 of the glacial basin keep their own pipeline, so their saves keep their ground.
  // From revision 2 an Alpine world runs the core planetary generator (#762, the owner).
  if (usesGlacialBasinPasses(data)) return [sierraBasinPass, cliffShelterPass, forestPass]
  const passes = defaultPasses()
  if (data.settings.kind === KIND_VOLCANIC && data.settings.look === 0 && massifArchetype(data.settings) === 1) {
    // A temporary ramp or approach can be the only link across a fissure.
    // Test candidate bases against the roads that will actually remain.
    passes.splice(passes.indexOf(connectRampRoadsPass), 1)
    passes.splice(passes.indexOf(spaceBasesPass), 0, connectRampRoadsPass)
    passes.splice(passes.indexOf(forestPass), 0, bladePass)
    const land = oceanlessStudy(data.settings) ? fireSinksStudy : fireCountryStudy
    passes.splice(passes.indexOf(fireFissuresPass), 0, fireApronPass, land)
  }
  return passes
}

/**
 * The first part of a world's passes, up to the one that places its base (#1477). Where a player arrives
 * (spawn.ts designedArrival) is known from there on, so caves, forest and the last smoothing need not be made
 * to ask for it. The old Alpine with its built route arrives at the route's start, which is laid later: that
 * world, and one without the base pass, runs whole. tests/world/planetMapSite.test.ts fails if a later pass
 * moves the arrival.
 */
export function landingPasses(data: Pick<TerrainData, 'seed' | 'settings'>): TerrainPass[] {
  const passes = passesForWorld(data), base = passes.indexOf(spaceBasesPass)
  return base < 0 || alpineAscentActive(data) ? passes : passes.slice(0, base + 1)
}

/** Only for profiling: never feeds into heights. */
function now(): number {
  return performance.now()
}

/**
 * The planet as it stood before a player's work went onto it, kept from the last shaped world (#542).
 * Every edit of one world starts from the same planet, so each one starts from a copy of this and
 * runs only the player's passes. One world's worth, and only once something is shaped.
 */
let lastPlanet: { key: string; data: TerrainData; arch?: { key: string; site: ArchSite } } | null = null
/** Forget it, so the next world is generated whole (tests compare the two). */
export function forgetPlanet(): void { lastPlanet = null }

/** Keep the forest's planning ground across passes, including when the arch yields between them. */
export function terrainPassRunner(data: TerrainData): (pass: TerrainPass, working?: () => void) => void {
  const terrainSettings = data.settings
  let forestGround: TerrainData | undefined
  return (pass, working) => {
    // The multi-lake forest seeds its groves on the original lake banks.
    // Keep the planning surface local to generation, out of the worker result.
    if (pass === cavernPass && terrainSettings.caves && terrainSettings.treeCover > 0 &&
        alpineRevision(terrainSettings) >= 2 && forestKindsPlanted(data)) {
      let first: CavernPlacement | null | undefined
      forestGround = surveyCavernSites(data, site => { first = site })
      // Snapshot pre-finalization roads/roadDist onto forestGround so connectRampRoadsPass does not
      // mutate the multi-lake forest planning surface or renumber treeOriginalSlots (#1325, #1383).
      forestGround.roadDist = data.roadDist.slice()
      forestGround.roads = data.roads.map(r => ({ ...r, points: r.points.slice() }))
      const cliff = findMultiLakeCliffShelter(forestGround, forestGround.inlandLakes ?? [])
      if (cliff) {
        carveCavern(forestGround, cliff)
        forestGround.caverns!.push(cliff)
      }
      seaCavesPass.run(forestGround)
      cavernPass.run(data, working, first)
    } else if (pass === graniteShelvesPass && terrainSettings.kind === KIND_ALPINE && terrainSettings.alpineShelves === 1 && data.trees.length) {
      const before = data.heights.slice()
      pass.run(data)
      if (data.graniteShelves?.length || data.goatLedges?.length) reseatTrees(data, before)
    } else if (pass === forestPass && forestGround) forestPass.plant(forestGround, data)
    else pass.run(data, working)
  }
}

export function generateTerrain(seed: number, settings: TerrainSettings, options: GenerateOptions = {}): TerrainData {
  // The planet size setting picks the tile, 1024 to 4096 m in 256 m steps (shared/protocol.ts
  // tileSize, which the room server uses too), at 4 m (default) or 2 m cells (terrain.gridStep).
  const size = options.size ?? tileSize(settings.planetSize)
  const terrainSettings = { ...terrainGenerationSettings(settings) }
  // Use the original coast to place all roads, jumps, bases and caves.
  // Only the final relief pass replaces the seabed. The landing-only
  // query ends early and still describes a world with no ocean.
  const oceanless = oceanlessStudy(settings)
  if (oceanless) terrainSettings.landlocked = 0
  const targetCell = terrainCellStep(terrainSettings)
  const resolution = options.resolution ?? Math.round(size / targetCell) + 1
  const timings: Record<string, number> = {}
  let t = now()
  // Composed from core world traits (rev 0 & rev 1 identical), then the player's own passes.
  const base = options.passes
    ?? (options.landing ? landingPasses({ seed: seed | 0, settings: terrainSettings }) : passesForWorld({ settings: terrainSettings }))
  const { planet, after } = options.passes ? { planet: base, after: [] } : splitPasses(base, options)
  const run = (data: TerrainData, passes: readonly TerrainPass[]): void => {
    const runPass = terrainPassRunner(data)
    for (const pass of passes) {
      t = now()
      runPass(pass, options.onPass && (() => options.onPass!(pass.name)))
      timings[pass.name] = now() - t
      options.onPass?.(pass.name)
    }
  }
  const complete = (data: TerrainData, passes: readonly TerrainPass[]): TerrainData => {
    run(data, passes)
    // The sea renderer, maps and vehicle effects use the world's actual dry setting.
    data.settings.dry = settings.dry
    if (oceanless) data.settings.landlocked = 1
    // Water lookups wrap across the tile's edge (lava.ts lavaSurfaceAt).
    tagInland(data.lava, defaultLiquid(data.settings))
    data.lava.size = data.size
    return data
  }
  const finish = (data: TerrainData): TerrainData => {
    if (!after.length) return complete(data, after)
    const made = options.made ? complete(structuredClone(data), []) : undefined
    // The planet already includes the complete forest. Search a copy, since opening caves
    // changes heights. A brush stroke never changes the site, but a new sea can.
    const arch = options.arch
    if (arch && lastPlanet) {
      if (lastPlanet.arch?.key !== arch.key) {
        const from = now()
        const site = arch.find(made ?? complete(structuredClone(data), []))
        lastPlanet.arch = { key: arch.key, site }
        timings.worldArch = now() - from
        options.onPass?.('worldArch')
      }
      data.worldArch = lastPlanet.arch.site
    }
    // Closed at the edge the way the finished world is, before a brush copies one side onto the other:
    // or one stroke anywhere shifts the ground all along the edge.
    sealSeam(data)
    // Fire's lines were traced on the ground as it is here: where a stroke moves it they cool (fireFissures.ts).
    const traced = data.fireFissures ? data.heights.slice() : null
    complete(data, after).shaped = true
    if (traced) coolFissuresWhereShaped(data, traced)
    if (made) data.made = made
    return data
  }
  const key = after.length ? JSON.stringify([seed | 0, size, resolution, terrainSettings]) : ''
  if (key && lastPlanet?.key === key) {
    const data = structuredClone(lastPlanet.data)
    data.timings = timings
    timings.planetKept = now() - t
    return finish(data)
  }
  const layout = computeLayout(seed | 0, terrainSettings, size)
  timings.layout = now() - t
  const data: TerrainData = {
    seed: seed | 0, settings: terrainSettings, size, resolution, cell: size / (resolution - 1),
    heights: new Float32Array(resolution * resolution),
    volcanic: new Float32Array(resolution * resolution),
    roadDist: new Float32Array(resolution * resolution).fill(ROAD_DIST_CAP),
    roads: [], lava: { lake: null, rivers: [], pools: [] }, vents: [], trees: new Float32Array(0),
    monument: null,
    caves: [],
    caverns: [],
    arches: [],
    architectures: [],
    spaceBases: [],
    layout, timings,
  }
  run(data, planet)
  // The globe stops at the base. Seat its landing at the same height as the
  // complete world, where the apron is cut after the last smoothing pass.
  if (options.landing && !options.passes && data.fireRegions) fireApronPass.run(data)
  if (!key) return finish(data)
  // The first edit starts from a copy too: what is worked out once for a world object (its lakes, its
  // occupied ground) was worked out here before the player's water and pieces existed.
  lastPlanet = { key, data }
  const edited = structuredClone(data)
  edited.timings = timings
  return finish(edited)
}

/**
 * A world's passes with what the player made by hand inserted (#542): sculpting and ponds
 * (sculpt.ts), roads and rivers (playerPaths.ts), painted plants (scatter.ts). With none of these the
 * list is returned unchanged.
 *
 * The planet comes first and whole: its ground, roads, water, landmarks, caves, bases and forest. Only
 * then does the player's work go on, and each tree it touched is asked whether it still stands. So an
 * edit changes the ground it touches: nothing the planet placed can move because of it (heldGround.ts,
 * standingForest.ts). It also means everything before the first player pass is the same at every edit
 * of one world, so it is worked out once (lastPlanet).
 */
export function playerPasses(base: TerrainPass[], options: PlayerWork): TerrainPass[] {
  const { planet, after } = splitPasses(base, options)
  return after.length ? [...planet, ...after] : base
}

type PlayerWork = Pick<GenerateOptions, 'sculpt' | 'paths' | 'pathTuning' | 'scatter' | 'scatterKeepOut'>

/** The same list in two parts: the planet's own work, and what comes from the player's first pass on (none: empty). */
function splitPasses(base: TerrainPass[], options: PlayerWork): { planet: TerrainPass[]; after: TerrainPass[] } {
  const ground: TerrainPass[] = []
  if (options.sculpt?.length) ground.push(sculptPass(options.sculpt))
  // Roads before anything is poured: a pond keeps clear of them and a river fords them.
  if (options.paths?.r.length) ground.push(playerRoadsPass(options.paths))
  if (options.sculpt?.length && hasPonds(options.sculpt)) ground.push(pondPass(options.sculpt))
  // Rivers last: one ends in the lakes, ponds and rivers already there.
  if (options.paths?.s.length) ground.push(playerRiversPass(options.paths, options.pathTuning))
  // The world's own trees keep off the player's built pieces: once they stand on the ground as it now is.
  const plants: TerrainPass[] = options.scatterKeepOut?.length ? [keepOffPass(options.scatterKeepOut)] : []
  // Painted plants after every generated one stands.
  if (options.scatter?.length) plants.push(scatterPass(options.scatter, options.scatterKeepOut ?? []))
  if (!ground.length && !plants.length) return { planet: base, after: [] }
  if (ground.length) {
    const { remember, carry } = shapedHillPasses()
    ground.unshift(remember)
    ground.push(carry)
  }
  // The forest is planted on the world as it was made. After a stroke it is only asked to stand (standingForest.ts).
  if (ground.length && base.includes(forestPass)) {
    const { remember, settle } = standingForestPasses()
    ground.unshift(remember)
    ground.push(settle)
  }
  return { planet: base, after: [...ground, ...plants] }
}

/** Order-sensitive checksum of the heights, handy for comparing worlds across machines. */
export function terrainChecksum(data: TerrainData): number {
  const bits = new Uint32Array(data.heights.buffer, data.heights.byteOffset, data.heights.length)
  let h = 0
  for (let i = 0; i < bits.length; i++) h = hash2(h, bits[i], i)
  return h >>> 0
}
