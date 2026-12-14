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
import { hash2, perlin, pfbm, phash2, pperlin, pridged, ridged, rng, smoothstep, subSeed } from './noise'
import { type LavaFeatures, type Vent, summitLakeDepth, LAKE_DEPTH, lavaPass, ventsPass } from './lava'
import { forestPass } from './forest'
import { type MonumentPlacement, monumentPass } from './monumentLayout'
import { type ArchPlacement, archPass } from './archLayout'
import { type ArchitecturePlacement, architecturePass } from './architectureLayout'
import { type SpaceBasePlacement, spaceBasesPass } from '../architecture/spaceBaseLayout'
import { type SpringCavePlacement, springCavesPass } from './springCaveLayout'
import { archipelagoCascadesPass } from './archipelagoCascades'
import type { CavernPlacement } from './caves/cavernShape'
import { cavernPass } from './caves/cavernLayout'
import { alpineTurnoutPass } from './alpineTurnout'
import { type Road, roadsPass } from './roads'
import { KIND_ALPINE, KIND_DESERT, KIND_VOLCANIC, massifArchetype, type TerrainSettings } from './settings'
import { massifRelief } from './massif'
import { graniteBench } from './alpineGranite'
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
  for (let iz = 0; iz < n; iz++) {
    const z = -half + iz * F.step
    const row = iz * n
    for (let ix = 0; ix < n; ix++) {
      const x = -half + ix * F.step
      const i = row + ix
      F.coast[i] = pfbm(x * kCoast, z * kCoast, S.coast, 2, cCoast, cCoast)
      // Continents: broad shapes, two or three across a medium tile, with ragged edges.
      F.continent[i] = pfbm(x * kCont, z * kCont, S.continent, 3, cCont, cCont)
      const wx = 60 * pperlin(x * kWarp, z * kWarp, S.warpX, cWarp, cWarp)
      const wz = 60 * pperlin(x * kWarp, z * kWarp, S.warpZ, cWarp, cWarp)
      F.warpX[i] = wx
      F.warpZ[i] = wz
      F.roll[i] = pfbm((x + wx) * kRoll, (z + wz) * kRoll, S.roll, 2, cRoll, cRoll)
      F.mask[i] = pperlin(x * kMask, z * kMask, S.cragMask, cMask, cMask)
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
  /** Fire, ember and smoke emitter positions, filled by the vents pass. See lava.ts. */
  vents: Vent[]
  /** Trees, four numbers each: x, y, z, scale. Filled by the forest pass. See forest.ts. */
  trees: Float32Array
  /** One seed-driven landmark placement for this world, if placed. See monument.ts. */
  monument?: MonumentPlacement | null
  /** Seed-driven mountain spring caves placed at non-overflow river sources. See springCaves.ts. */
  caves?: SpringCavePlacement[]
  /** The prototype cavern cut into a hillside, with the ground it replaced. See caves/cavernLayout.ts. */
  caverns?: CavernPlacement[]
  /** Seed-driven natural stone and ice arches placed across terrain and roads. See archLayout.ts. */
  arches?: ArchPlacement[]
  /** Seed-driven secondary monolith architecture and angular ramps. See architectureLayout.ts. */
  architectures?: ArchitecturePlacement[]
  /** Seed-driven procedural sci-fi space bases & biosphere domes (#542). See architecture/spaceBaseLayout.ts. */
  spaceBases?: SpaceBasePlacement[]
  /** Milliseconds spent in each pass, for profiling. */
  timings: Record<string, number>
}

export interface TerrainPass {
  name: string
  run(data: TerrainData): void
}

export interface GenerateOptions {
  size?: number
  resolution?: number
  /** Replace the pass list (tests, future features). Defaults to defaultPasses(). */
  passes?: TerrainPass[]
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
  const isle = isleMask(L.isles, x, z, F.half * 2, wobble, s.coastWobble)
  if (isle < rr) rr = isle
  const cont = 1 - (field(F.continent) + 0.12 * wobble - L.continentLevel) * 4
  // Continents keep clear of the volcano and its ring road.
  const strait = cont + smoothstep(L.islandRadius * 0.75, L.islandRadius * 0.45, r) * 2
  return strait < rr ? strait : rr
}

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
 * Cellular Voronoi, the "cellular" blend of MapMagic's Voronoi node: the gap between the
 * nearest and second nearest feature point. It is 0 on cell borders and largest at the
 * points, so it draws peaks separated by a network of sharp valleys. Returns about 0..1.
 */
function cellular(x: number, z: number, count: number, seed: number): number {
  const gx = (x * count) / TILE
  const gz = (z * count) / TILE
  const cx = Math.floor(gx)
  const cz = Math.floor(gz)
  const jitter = getCellularTable(seed, count)
  let rx0 = cx % count; if (rx0 < 0) rx0 += count
  let rz0 = cz % count; if (rz0 < 0) rz0 += count
  const rxM = rx0 === 0 ? count - 1 : rx0 - 1
  const rxP = rx0 + 1 === count ? 0 : rx0 + 1
  const rzM = (rz0 === 0 ? count - 1 : rz0 - 1) * count
  const rzC = rz0 * count
  const rzP = (rz0 + 1 === count ? 0 : rz0 + 1) * count
  let d1 = 9
  let d2 = 9
  for (let j = -1; j <= 1; j++) {
    const czj = cz + j
    const row = j === -1 ? rzM : j === 0 ? rzC : rzP
    for (let i = -1; i <= 1; i++) {
      const cxi = cx + i
      const o = (row + (i === -1 ? rxM : i === 0 ? rx0 : rxP)) << 1
      const px = cxi + 0.15 + jitter[o]
      const pz = czj + 0.15 + jitter[o + 1]
      const ddx = gx - px
      const ddz = gz - pz
      const d = ddx * ddx + ddz * ddz
      if (d < d1) { d2 = d1; d1 = d } else if (d < d2) d2 = d
    }
  }
  const v = Math.sqrt(d2) - Math.sqrt(d1)
  return v > 1 ? 1 : v
}

/** Mountain relief: three octaves of cellular Voronoi, the chain the Xylia graph uses. */
function massifField(x: number, z: number, seed: number): number {
  const v = (
    0.58 * cellular(x, z, cMassif0, seed) +
    0.28 * cellular(x, z, cMassif1, seed + 1) +
    0.14 * cellular(x, z, cMassif2, seed + 2)
  ) * 1.25
  return v > 1 ? 1 : v
}

/** Lone spires: sparse Voronoi points, each a narrow pointed peak. Returns 0..1. */
function spireField(x: number, z: number, seed: number): number {
  const count = cSpire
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
  let best = 0
  for (let j = jMin; j <= jMax; j++) {
    const czj = cz + j
    for (let i = iMin; i <= iMax; i++) {
      const cxi = cx + i
      const h = phash2(cxi, czj, seed, count)
      if ((h & 255) > 96) continue // most cells are empty
      const px = cxi + 0.25 + 0.5 * (((h >>> 8) & 1023) / 1023)
      const pz = czj + 0.25 + 0.5 * (((h >>> 18) & 1023) / 1023)
      const size = 0.55 + 0.45 * (((h >>> 28) & 15) / 15)
      const ddx = gx - px
      const ddz = gz - pz
      const maxR = 0.3 * size
      const d2 = ddx * ddx + ddz * ddz
      if (d2 >= maxR * maxR) continue
      const v = (1 - Math.sqrt(d2) / maxR) * size
      if (v > best) best = v
    }
  }
  return best
}

/**
 * Impact craters at one scale, as a height in metres: a parabolic bowl with a raised rim
 * and a short apron, one per occupied cell of a lattice that repeats at the tile's width.
 * Overlapping craters add, so old ones are dented by new ones.
 */
function craterField(x: number, z: number, count: number, cell: number, seed: number, fill: number): number {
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
  let sum = 0
  for (let j = jMin; j <= jMax; j++) {
    const czj = cz + j
    for (let i = iMin; i <= iMax; i++) {
      const cxi = cx + i
      const h = phash2(cxi, czj, seed, count)
      if ((h & 255) > fill) continue
      const px = cxi + 0.2 + 0.6 * (((h >>> 8) & 1023) / 1023)
      const pz = czj + 0.2 + 0.6 * (((h >>> 18) & 1023) / 1023)
      // Radius in cells: 0.16 to 0.42, so a crater and its apron stay within the 3 by 3 search.
      const radius = 0.16 + 0.26 * (((h >>> 28) & 15) / 15)
      const ddx = gx - px
      const ddz = gz - pz
      const d2 = (ddx * ddx + ddz * ddz) / (radius * radius)
      if (d2 >= 2.56) continue
      const metres = radius * cell
      if (d2 < 1) {
        sum += metres * (-0.2 * (1 - d2) + 0.055 * d2 * d2)
      } else {
        const out = smoothstep(1.6, 1.0, Math.sqrt(d2))
        sum += metres * 0.055 * out * out
      }
    }
  }
  return sum
}

/** Three scales of crater, from basins hundreds of metres across to pits the size of a pad. */
function craters(x: number, z: number, seed: number, amount: number): number {
  const fill = 40 + 190 * amount
  return amount * (
    craterField(x, z, cCrater0, cellCrater0, seed, fill * 0.6) +
    craterField(x + 91, z - 57, cCrater1, cellCrater1, seed + 1, fill) +
    craterField(x - 33, z + 141, cCrater2, cellCrater2, seed + 2, fill)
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
const BADLANDS_SCRATCH: BadlandsProvinces = { painted: 1, alkali: 0, basalt: 0, hoodoo: 0 }
const KALRAITH_GEO_SCRATCH: KalraithObsidianGeology = { zone: 0, spine: 0, junction: 0, benchEdge: 0 }

/** The analytic height field. Exported so tests and tools can sample between grid points. */
export function shapeHeight(L: TerrainLayout, s: TerrainSettings, x: number, z: number): number {
  if (cachedTile !== TILE) syncTileCache()
  const S = L.seeds
  const v = L.volcano
  const localZ = wrapDelta(z, v.z, L.half * 2)
  const r = Math.sqrt(x * x + localZ * localZ)
  const inv = r > 1e-6 ? 1 / r : 0
  const ux = x * inv
  const uz = localZ * inv

  // --- Island mask: a radial form, wobbled into capes and bays ---------------------------
  // The main island is a radial form, wobbled into capes and bays, and so is each isle.
  // Beyond them, continents rise wherever a broad periodic noise clears a threshold set by
  // the land share, so land and sea both cross the edges of the tile seamlessly. `rr` is 1
  // at the waterline and falls inland, whichever landmass this is. islandMask leaves the
  // low fields located at (x, z) for the reads below.
  const F = L.fields
  const rr = islandMask(L, s, x, z, r)
  const land = smoothstep(1.0, 0.7, rr) // 1 inland, 0 at the waterline
  let h = -SEA_DEPTH * smoothstep(1.0, 1.4, rr) + SPAWN_LEVEL * land
  if (rr > 1.16) {
    // Open sea: only the floor, which nobody sees under the liquid. Skipping every other
    // layer here saves a third of the time. On a dry world the floor is in plain view, so
    // it keeps its craters.
    shapeVolcanic = 0
    if (s.craters > 0 && s.dry > 0) h += craters(x, z, S.spire + 77, s.craters)
    return h
  }
  const fine = pperlin(x * kDetail, z * kDetail, S.detail, cDetail, cDetail)

  // Domain warp keeps every layer from looking round or grid aligned.
  const wx = x + field(F.warpX)
  const wz = z + field(F.warpZ)

  // Regional geological provinces (#690): Kalraith weaves coalesced obsidian lava-flow veins
  // through Martian Volfana soil; Badlands blends painted mesas, alkali salt flats, basalt caprock, and hoodoos.
  const worldSize = L.half * 2
  const kalraithGeo = s.look === LOOK_KALRAITH ? kalraithObsidianGeology(x, z, worldSize, KALRAITH_GEO_SCRATCH) : null
  const kalraithObs = kalraithGeo ? kalraithGeo.zone : 0
  const isBadlands = s.look === LOOK_BADLANDS
  const badlands = isBadlands ? badlandsProvinces(x, z, worldSize, BADLANDS_SCRATCH) : null

  // --- Plains: rolling, lightly stepped ground -------------------------------------------
  let roll = 0.5 + 0.5 * field(F.roll)
  roll = terrace(roll, 6, 0.35)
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
    const baseProfile = v.height * centreProfile(s.kind, t)
    let cone = baseProfile
    // Radial gullies down the flanks, shallower on the side the road climbs.
    const gn = perlin(ux * 4 + r * 0.003, uz * 4 - r * 0.003, S.gully)
    let valley = 1 - Math.abs(gn)
    valley *= valley
    valley *= valley
    // Gullies and broken rock fade out toward the summit, which stays a clean flat top.
    const rho = rimRadius(v)
    const belowSummit = smoothstep(rho * 1.2, rho * 2.1, r)
    const flank = belowSummit * smoothstep(1.0, 0.55, t)
    const branch = perlin(ux * 7 + gn * 2, uz * 7 + t * 3, S.ridge)
    const spur = Math.max(0, 1 - Math.abs(gn + branch * 0.42) * 3)
    const crest = s.look === 4 ? spur * (0.55 + 0.45 * spur) : spur * spur
    cone += v.height * 0.19 * crest * flank * (1 - gentle * 0.65)
    cone -= s.roughness * (v.height < 480 ? v.height : 480) * 0.13 * flank * valley * (1 - 0.7 * gentle)
    // Broken, ridged rock toward the summit so the silhouette is not smooth.
    if (t < 0.75) {
      const rough = ridged(wx * 0.011, wz * 0.011, S.ridge, 2) - 0.35
      cone += s.roughness * (v.height < 420 ? v.height : 420) * 0.2 * rough * smoothstep(0.75, 0.2, t) * belowSummit * (1 - 0.6 * gentle)
    }
    if (s.macroShapes) {
      // Ease the last section of the apron into the surrounding plain. On the
      // ascent side, blend gullies back toward the biome's main profile.
      cone += (baseProfile - cone) * gentle * 0.6
      cone *= smoothstep(1, 0.82, t)
    }
    h += cone
    volcanic = smoothstep(1.0, 0.45, t)
  }

  // --- Massifs and spires: steep rock standing abruptly out of smooth plains ------------
  // Between the volcano's ring road and the coast, with a few sea stacks past the shore.
  const foot = radius * FOOT_RING
  const band = smoothstep(foot + 45, foot + 115, r) * smoothstep(1.12, 0.9, rr)
  if (band > 0) {
    // An open approach from every spawn pad to the volcano: the way in is never walled
    // off, and it is where that pad's road runs.
    let clear = 1
    for (let i = 0; i < L.spawns.length; i++) {
      const p = L.spawns[i]
      const ap = x * p.dirX + localZ * p.dirZ
      if (ap <= 0) continue
      const pr = L.spawnRadius
      const lp = -x * p.dirZ + localZ * p.dirX - approachMeander(pr - ap, S.approach + 31 * i)
      const a = lp < 0 ? -lp : lp
      // A corridor inward of the pad, and a round clearing at the pad itself.
      const inward = smoothstep(pr + 70, pr + 20, ap)
      clear *= 1 - inward * smoothstep(150, 80, a)
      if (clear <= 0) break
      const dx = x - p.x
      const dz = wrapDelta(z, p.z, L.half * 2)
      const d2 = dx * dx + dz * dz
      if (d2 < 150 * 150) {
        clear *= smoothstep(70, 150, Math.sqrt(d2))
        if (clear <= 0) break
      }
    }
    if (clear > 0 && s.mesaHeight > 0) {
      // Where massifs stand: a low frequency mask with a hard edge, so they rise as cliffs.
      const m = field(F.mask) + 0.35 * pperlin(x * kCragMask, z * kCragMask, S.cragMask + 9, cCragMask, cCragMask)
      const edge0 = 0.52 - s.cragDensity * 1.15
      const mask = smoothstep(edge0, edge0 + 0.11, m) * band * clear
      if (kalraithGeo && kalraithObs > 0.02) {
        // Coupled 3D obsidian vein landforms (#690): strictly outside wide open driving basins
        // (m < edge0 - 0.015 stays smooth for 30 m/s turns), radiating along obsidian veins into
        // stepped cooled lava-flow benches, channel levees, and sheared obsidian fissure dikes.
        const foothill = smoothstep(edge0 - 0.015, edge0 + 0.08, m) * band * clear
        if (foothill > 0.001) {
          const flowStep = smoothstep(0.12, 0.62, kalraithObs)
          const benchHeight = (4.2 + 3.2 * kalraithGeo.junction) * flowStep
          const leveeLip = 1.05 * kalraithGeo.benchEdge * (0.45 + 0.55 * fine)
          h += (benchHeight + leveeLip) * foothill
          const benchVol = smoothstep(0.05, 0.35, foothill) * (0.28 * flowStep + 0.38 * kalraithGeo.benchEdge)
          if (benchVol > volcanic) volcanic = benchVol
          const spineForce = kalraithGeo.spine > kalraithGeo.junction * 0.85
            ? kalraithGeo.spine
            : kalraithGeo.junction * 0.85
          if (spineForce > 0.22) {
            const dikeA = pridged(wx * kSpireRidge, wz * kSpireRidge, S.ridge + 19, 2, cSpireRidge, cSpireRidge)
            const dikeB = pridged(wx * kObsCleavage, wz * kObsCleavage, S.ridge + 31, 2, cObsCleavage, cObsCleavage)
            const dikeRib = dikeA > dikeB ? dikeA : dikeB
            const dikeShard = terrace(cellular(wx + 29, wz - 17, cObsShard, S.spire + 53), 3, 0.88)
            const core = smoothstep(0.22, 0.90, spineForce)
            const dikeBench = obsidianCleavageProfile(core * (0.35 + 0.65 * dikeRib))
            const dikeBlade = dikeRib * dikeRib * dikeRib * (0.52 + 0.48 * dikeShard)
            const dikeAmp = (24 + 24 * kalraithGeo.junction) * foothill
            h += dikeAmp * (0.32 * dikeBench + 0.68 * dikeBlade)
            const dikeVol = smoothstep(0.18, 0.56, core) * 0.82 * foothill
            if (dikeVol > volcanic) volcanic = dikeVol
          }
        }
      }
      if (mask > 0) {
        let relief = massifField(wx, wz, S.crag)
        if (s.kind === KIND_ALPINE) {
          // Alpine ranges: knife ridges and branching spurs from ridged noise, lifted
          // where the cellular peaks are, with no terracing. They read as mountains, not
          // lumps.
          const ridge = pridged(wx * kRidge, wz * kRidge, S.ridge + 11, 3, cRidge, cRidge)
          relief = 0.3 * relief + 0.7 * ridge * (0.55 + 0.45 * relief)
          relief *= relief * 1.25
          if (relief > 1) relief = 1
        } else {
          // Desert mountains are buttes: the peaks are sliced off into flat tops.
          if (s.kind === KIND_DESERT) relief = relief > 0.5 ? 1 : relief * 2
          const obsCore = kalraithObs * smoothstep(0.28, 0.72, mask)
          if (badlands) {
            const baseTerr = terrace(relief, 9, 0.5)
            const capTerr = terrace(relief, 6, 0.72)
            const hoodooTerr = terrace(relief, 13, 0.58)
            relief = baseTerr + (capTerr - baseTerr) * badlands.basalt + (hoodooTerr - baseTerr) * badlands.hoodoo
          } else if (obsCore > 0.001) {
            // Keep Kalraith's volcanic soil hills and massif outer skirts untouched while sculpting
            // obsidian massif bodies into crisp flat-topped volcanic-glass cleavage benches (#690).
            const soilTerr = terrace(relief, 9, 0.5)
            const obsTerr = obsidianCleavageProfile(relief)
            relief = soilTerr + (obsTerr - soilTerr) * obsCore
          } else {
            relief = terrace(relief, 9, 0.5)
          }
        }
        // A cliff base from the mask edge, then the peaks on top. Inside obsidian massif cores,
        // lift into steeper angular lava-flow shoulders while keeping outer skirts smooth (#690).
        const obsCore = kalraithObs * smoothstep(0.28, 0.72, mask)
        const base = s.kind === KIND_ALPINE ? 0.12 : 0.34 + 0.06 * obsCore
        const alkaliDrop = badlands ? 1 - 0.55 * badlands.alkali : 1
        const scale = (0.75 + 0.45 * smoothstep(-0.2, 0.6, m)) * alkaliDrop
        let body = base * smoothstep(0, 0.6, mask) + (1 - base) * relief * mask
        if (granite) {
          const exposure = smoothstep(0.12, 0.28, body) * smoothstep(0.52, 0.86, mask)
          body = graniteBench(body, m, exposure, x, h + s.mesaHeight * body * scale, z, L.half * 2)
        }
        h += s.mesaHeight * body * scale
        if (kalraithObs > 0.05) {
          // Intersecting knife-edge fracture ribs and stepped polygonal obsidian prism blocks
          // strictly inside obsidian massif cores (outer skirts and open plains stay smooth, #690).
          const glassA = pridged(wx * kSpireRidge, wz * kSpireRidge, S.ridge + 17, 2, cSpireRidge, cSpireRidge)
          if (obsCore > 0.001) {
            const glassB = pridged(wx * kObsCleavage, wz * kObsCleavage, S.ridge + 29, 2, cObsCleavage, cObsCleavage)
            const rib = glassA > glassB ? glassA : glassB
            const shardCell = cellular(wx + 19, wz - 31, cObsShard, S.spire + 43)
            const prism = terrace(shardCell, 3, 0.88)
            const shardWeight = smoothstep(0.24, 0.72, body)
            const baseRidge = 12 * kalraithObs * glassA * glassA * mask
            const sculpted = (22 * rib * rib * rib + 16 * prism * shardWeight) * kalraithObs * mask
            h += baseRidge + (sculpted - baseRidge) * smoothstep(0.28, 0.72, mask)
          } else {
            h += 12 * kalraithObs * glassA * glassA * mask
          }
        } else if (badlands && badlands.basalt > 0.05) {
          // Dark volcanic basalt dykes sculpting Badlands basalt massifs (#690).
          const dyke = pridged(wx * kSpireRidge, wz * kSpireRidge, S.ridge + 23, 2, cSpireRidge, cSpireRidge)
          h += 13 * badlands.basalt * dyke * dyke * mask
        }
        const rockVol = badlands
          ? mask * (0.35 + 0.4 * badlands.basalt)
          : mask * (0.35 + 0.45 * kalraithObs)
        if (rockVol > volcanic) volcanic = rockVol
      }
    }
    if (clear > 0 && s.spireHeight > 0) {
      let sp = spireField(wx, wz, S.spire)
      if (sp > 0) {
        // Volcanic soil spires keep their soft flared cone; obsidian spires sharpen into
        // faceted crystalline shards with broken cleavage ledges and dual fracture blades (#690).
        const spRaw = sp
        const soilSp = 0.45 * spRaw + 0.55 * spRaw * spRaw
        const spRidge = pridged(wx * kSpireRidge, wz * kSpireRidge, S.ridge + 5, 2, cSpireRidge, cSpireRidge)
        const spObs = kalraithObs * smoothstep(0.15, 0.48, spRaw)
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
          : s.look === LOOK_KALRAITH
            ? 0.72
            : badlands
              ? Math.max(0.25, 1 + 0.5 * badlands.hoodoo - 0.6 * badlands.alkali)
              : 1
        h += s.spireHeight * spireScale * sp * band * clear
        const cv = smoothstep(0.1, 0.5, sp) * (kalraithObs > 0 ? 0.35 + 0.5 * kalraithObs : 0.35)
        if (cv > volcanic) volcanic = cv
      }
    }
  }

  // --- Peaks: the extra mountains (landforms.ts), fading out where their foot meets the sea --
  if (L.peaks.length > 0) {
    let ph = peaksHeight(L.peaks, x, z, L.half * 2, s.roughness, s.look === 0 || s.look === 5)
    if (ph !== 0) {
      let pv = peaksVolcanic
      if (kalraithObs > 0.001 && ph > 18) {
        // Sculpt upper flanks of standalone peaks in Kalraith's obsidian provinces into stepped,
        // fracture-ribbed volcanic-glass monoliths while keeping gentle foot skirts smooth (#690).
        const pkBlend = smoothstep(18, 45, ph) * kalraithObs
        const pTerr = terrace(Math.min(1, ph / 140), 5, 0.84) * 140
        ph += (pTerr - ph) * 0.55 * pkBlend
        const pkMask = smoothstep(26, 56, ph) * kalraithObs
        const pkRib = pridged(wx * kObsCleavage, wz * kObsCleavage, S.ridge + 41, 2, cObsCleavage, cObsCleavage)
        ph += 11 * pkMask * pkRib * pkRib
        const obsPv = 0.55 * pkBlend
        if (obsPv > pv) pv = obsPv
      }
      h += ph * smoothstep(1.1, 0.9, rr)
      if (pv > volcanic) volcanic = pv
    }
  }

  // --- Dunes and grain on open ground ----------------------------------------------------
  const calm = (1 - volcanic) * land
  if (s.duneHeight > 0 && calm > 0.05) {
    // Crests run across the wind: the noise is stretched along the crest direction. The
    // wind is snapped to the nearer axis so the dune field repeats across the tile.
    const alongX = L.windX * L.windX > L.windZ * L.windZ
    const cu = cDuneU
    const cw = cDuneW
    const u = ((alongX ? x : z) * cu) / TILE
    const w = ((alongX ? z : x) * cw) / TILE
    let d = 1 - Math.abs(pperlin(u + 0.6 * field(F.duneWarp), w, S.dune, cu, cw))
    d *= d
    h += s.duneHeight * d * calm
  }
  h += 0.9 * fine * (0.3 + 0.7 * land)

  // --- Impact craters on open ground, clear of the centre feature and its ring road -------
  if (s.craters > 0) {
    const open = (s.dry > 0 ? 1 : land) * smoothstep(1.02, 1.3, t)
    if (open > 0) h += craters(x, z, S.spire + 77, s.craters) * open
  }

  // --- Summit: a flat top for the rim road, a crown of rock fangs, and the crater -------
  // The cone is cut off where the rim road runs, leaving a flat summit to fight on. A
  // broken crown stands round the crater edge with gaps between the fangs, so a rammed
  // player can go over the edge into the lake. One tall tooth marks the gentle side.
  const rc = v.calderaRadius
  const rho = rimRadius(v)
  if (L.massif && !s.dry && r < rc * 1.35) {
    // Seat the preview lake in the actual heightfield, including its shallow
    // shore. Outer walls still belong to the massif and rise independently.
    const shore = rc * (0.86 + 0.09 * perlin(ux * 2, uz * 2, S.rim))
    const bottom = v.floorHeight + summitLakeDepth(s) * smoothstep(0.35 * shore, shore, r)
    h = bottom + (h - bottom) * smoothstep(0.75 * shore, rc * 1.35, r)
  } else if (!L.massif && s.macroShapes && r < rho * 2.2) {
    const basin = smoothstep(0.22 * rc, rc, r)
    const rim = v.floorHeight + (L.summitHeight - v.floorHeight) * basin
    const blend = smoothstep(rho, rho * 2.2, r)
    const shoulder = smoothstep(rho, rho * 1.55, r) * smoothstep(rho * 2.2, rho * 1.55, r)
    const spur = 0.5 + 0.5 * perlin(ux * 1.6, uz * 1.6, S.rim)
    h = rim + (h - rim) * blend + shoulder * spur * s.roughness * rc * (1 - gentle) * 0.35
    if (s.craters > 0 && s.dry > 0) h += 0.12 * rc * smoothstep(0.48 * rc, 0, r)
  } else if (!L.massif && r < rho * 1.9) {
    const top = L.summitHeight
    const fracture = perlin(ux * 2.7, uz * 2.7, S.rim)
    const shoulder = top + 16 * fracture * smoothstep(rho + 5, rho + SUMMIT_MARGIN, r)
    if (h > shoulder) h = shoulder
    // The summit tips gently toward the crater, so a car shoved inward keeps rolling.
    h -= 1.5 * smoothstep(rho - 6, rc, r)
    // Outer battlements: fins of rock on the lip of the summit, outside the ring road. From
    // below they give the volcano a jagged crown instead of a flat table top, and on the
    // summit they are a broken guard rail with gaps to be knocked through.
    const transverse = ux * v.gentleZ - uz * v.gentleX
    const ridgeRun = 1 + 0.7 * fracture + 0.38 * transverse
    const lip = rho + SUMMIT_MARGIN * ridgeRun
    const talus = 12 + SUMMIT_MARGIN * Math.max(0, transverse + fracture)
    if (r > lip - 9 && r < lip + talus) {
      const fin = smoothstep(0.0, 0.45, perlin(ux * 5.2, uz * 5.2, S.rim + 5) + 0.3 * perlin(ux * 13, uz * 13, S.rim + 6))
      h += s.roughness * (s.kind === KIND_ALPINE ? 130 : 84) * fin * smoothstep(lip - 9, lip - 2, r) * smoothstep(lip + talus, lip + 1, r)
    }
    // A fault cuts one shore back into the basin.
    const fault = 0.23 * smoothstep(0.18, 0.88, transverse)
    const sN = r / (rc * (1 + 0.14 * fracture - fault))
    if (sN < 1.24) {
      const fang = smoothstep(0.02, 0.5, perlin(ux * 3.4, uz * 3.4, S.rim) + 0.25 * perlin(ux * 9, uz * 9, S.rim + 1))
      // Only a volcano has a tall tooth; a mesa or a horn keeps a lower, broken edge.
      // An alpine peak is crowned with tall pinnacles round its tarn, one of them the true
      // summit, so from below it is a horn and not a table.
      const crown = s.roughness * (s.kind === KIND_ALPINE ? 150 : 56) * fang +
        (s.kind === KIND_VOLCANIC ? 60 : s.kind === KIND_ALPINE ? 120 : 22) * smoothstep(0.72, 0.97, gentle)
      if (sN >= 1) {
        h += crown * smoothstep(1.24, 1.1, sN) * smoothstep(0.98, 1.05, sN)
      } else {
        // Inside: a steep wall from the edge down to the floor.
        const edge = h + crown * 0.25
        h = edge + (v.floorHeight - edge) * smoothstep(1.0, 0.74, sN)
        // An impact crater, not a caldera: a central peak stands on the empty floor.
        if (s.craters > 0 && s.dry > 0) h += 0.42 * rc * smoothstep(0.42, 0.0, sN) * smoothstep(0.42, 0.0, sN)
      }
    }
  }

  // --- Spawn pads: flat ground near the coast --------------------------------------------
  // Every pad is on the spawn ring, so only samples near that ring need the search.
  const offRing = r - L.spawnRadius
  if (offRing < SPAWN_BLEND_RADIUS && offRing > -SPAWN_BLEND_RADIUS) {
    for (const p of L.spawns) {
      const dx = x - p.x
      const dz = wrapDelta(z, p.z, L.half * 2)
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
    const { resolution: n, cell, heights, volcanic, layout, settings } = data
    const half = data.size / 2
    for (let iz = 0; iz < n; iz++) {
      const z = -half + iz * cell
      const row = iz * n
      for (let ix = 0; ix < n; ix++) {
        heights[row + ix] = shapeHeight(layout, settings, -half + ix * cell, z)
        volcanic[row + ix] = shapeVolcanic
      }
    }
  },
}

/**
 * The standard pass order. A function rather than a constant because the pass modules
 * import this one: resolving at call time keeps the import cycle harmless.
 */
export function defaultPasses(): TerrainPass[] {
  return [shapePass, roadsPass, lavaPass, archipelagoCascadesPass, springCavesPass, ventsPass, monumentPass, archPass, architecturePass, spaceBasesPass, cavernPass, alpineTurnoutPass, forestPass]
}

/** Only for profiling: never feeds into heights. */
function now(): number {
  return performance.now()
}

export function generateTerrain(seed: number, settings: TerrainSettings, options: GenerateOptions = {}): TerrainData {
  // The planet size setting picks the tile, 1024 to 4096 m in 256 m steps (shared/protocol.ts
  // tileSize, which the room server uses too), always at 4 m cells.
  const size = options.size ?? tileSize(settings.planetSize)
  const resolution = options.resolution ?? Math.round(size / 4) + 1
  const timings: Record<string, number> = {}
  let t = now()
  const layout = computeLayout(seed | 0, settings, size)
  timings.layout = now() - t
  const data: TerrainData = {
    seed: seed | 0, settings: { ...settings }, size, resolution, cell: size / (resolution - 1),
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
  for (const pass of options.passes ?? defaultPasses()) {
    t = now()
    pass.run(data)
    timings[pass.name] = now() - t
  }
  return data
}

/** Order-sensitive checksum of the heights, handy for comparing worlds across machines. */
export function terrainChecksum(data: TerrainData): number {
  const bits = new Uint32Array(data.heights.buffer, data.heights.byteOffset, data.heights.length)
  let h = 0
  for (let i = 0; i < bits.length; i++) h = hash2(h, bits[i], i)
  return h >>> 0
}
