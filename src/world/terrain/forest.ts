/**
 * Flora pass: where every plant stands, decided from the seed so every client plants the
 * identical flora. Nothing here renders; see trees.ts.
 *
 * Data shape (`data.trees`): a flat Float32Array, five numbers per plant:
 *
 *   x, y, z      the foot of the plant on the ground, world metres
 *   scale        size multiplier, about 0.6 to 1.6 (see SPECIES_HEIGHT for scale 1)
 *   species      one of the SPECIES ids below, stored as a float
 *
 * Plants stand on a jittered grid (one candidate per cell, so none overlap). What grows
 * depends on the kind of world:
 *
 *   alpine    conifer woods with clearings, rounder broadleaf trees on low ground by the
 *             coast, and bushes scattered through the clearings
 *   desert    sparse cacti on the plains, palms in clumps along the coast and round the
 *             summit oasis
 *   volcanic  sparse charred dead trunks, and glowing crystal shards by the lava rivers
 *             and along the lava shore
 *
 * Every plant is on dry ground above the sea, on a slope gentle enough to hold it, and
 * clear of roads, spawn pads, rivers, pools and the lake. `treeCover` scales how much grows.
 */
import { wrapCoord, wrapDelta } from '../../../shared/wrap'
import { CAVERN_REACH } from './caves/cavernShape'
import { nearCavern } from './caves/cavernLayout'
import { SPAWN_BLEND_RADIUS, type TerrainData } from './generate'
import { archPierPositions } from './archLayout'
import { structuralOccupancy, SceneryOccupancy } from './sceneryOccupancy'
import { SceneryCatalog } from './sceneryCatalog'
import { fbm, hash2, lerp, smoothstep, subSeed } from './noise'
import { alpineAscentActive, alpineLandscapeEnabled, alpineValleyActive } from './alpineValley'
import { ALPINE_CANOPY_SPACING, ALPINE_CROWN_RADIUS, alpineCanopyClear, alpineCanopyHabitat, alpineCanopyLine, alpineFloorTerrain, type AlpineForestFloor } from './alpineCanopy'
import { distanceToPolylineCapped } from './raster'
import { PAD_VEGETATION_CLEAR, ROAD_FLAT_HALF } from './roadConstants'
import { baselineTerrainOf, type Road } from './roads'
import { HeightSampler } from './sampler'
import { permitsRoot } from './surface'
import { alpineRevision, KIND_ALPINE, KIND_DESERT } from './settings'
import { forestFamilyFor, resolveBiomeContext } from '../biomeCanon'

import { ZONE_ASPECT, ZONE_BANDS, zoneTop } from './elevationZones'
import {
  SIERRA_BANK_WILLOW_CHANCE, SIERRA_PLANT_HEIGHT, SIERRA_ROOT_DRY_HEIGHT, SIERRA_STAND_MAX,
  SIERRA_TREE_LINE, SIERRA_WILLOW_RADIUS, freshwaterBankCover, freshwaterLakesOf, isMultiLakeWorld,
  sierraBankCover, sierraButtressClear, sierraForestActive, sierraHeadlandFirSites, sierraLaunchClear,
  sierraIsletFootprint, sierraIsletGroveSites, sierraMultiLakeShoreSites, sierraMultiLakeStandField,
  sierraPad, sierraShorePlantClear, sierraShorePlantSites, sierraStandField, sierraWildlifeClear,
  sierraZoneSite, sierraZoneStand, sierraZoneTree, sierraZoneTreeCeiling, type SierraTreeKind, type SierraZoneSite,
} from './forestLayout'
import { isFreshwaterWorld, usesGlacialBasinPasses } from './worldTraits'
import { sierraBasinFrame } from './glacialBasinFrame'
import { sierraBankThicketSites } from './glacialShore'
import { spaceBaseDiscs } from '../architecture/baseFootprint'
import {
  ASPEN_CROWN_RADIUS, CLONES_MOST, CLONE_LEAST_STEMS, CLONE_RADIUS_MOST, CLONE_SITE_STEMS, FOREST_RADIUS, GROVES_MOST, GROVE_LEAST_TREES, GROVE_SPREAD,
  FIR_PULL_MOST, FIR_WOODS, FIR_WOOD_RADIUS, FIR_WOOD_STAND, FOREST_LEAST_TREES, LOG_HEADINGS, REDWOOD_LOG, REDWOOD_LOG_SITE, logHeading, PAD_GROVE_LEAST_TREES,
  PARKS_MOST, PARK_LEAST_PINES, PARK_MERGED_LEAST, PARK_MOST_PINES, PARK_RADIUS_MOST, PARK_SMALL_UNDER, PINE_CROWN_RADIUS, PINE_GAP, REDWOOD_CROWN_RADIUS,
  REDWOOD_FLARE_RADIUS, REDWOOD_TRUNK_GAP, REDWOOD_YOUNG_CROWN_RADIUS, REDWOOD_YOUNG_FOOT_RADIUS, STUMP_GAP, STUMP_RADIUS,
  aspenCandidates, firStand, forestKindWeights, forestKindsOf, newKindWeights, pineCandidates, redwoodCandidates,
  type KindPatch, type PlannedTree,
} from './forestKinds'
import { plantedBankKind } from './conifers/riparianPlanting'

/** #762: the bank willow was hidden in new Alpine worlds until its generated replacement existed (now in trees.ts). */
export const SIERRA_BANK_WILLOW_HIDDEN = false

/** Metres between plant candidates. */
const SPACING = 9
/** Hard cap, so a slider cannot ask for more than phones can draw. */
export const MAX_TREES = 14000
export const TREE_STRIDE = 5

export const SPECIES = {
  conifer: 0,
  broadleaf: 1,
  bush: 2,
  cactus: 3,
  palm: 4,
  snag: 5,
  crystal: 6,
  alpineFir: 7,
  alpineHemlock: 8,
  alpineKrum: 9,
  // Kinds of forest (#1044), on the multi-lake Alpine landform: the kind of forest decides the species
  // at planting, so the collider and the drawn stem agree.
  // Giant and old redwoods share a species and a collider; a young one has a slim stem of its own.
  redwood: 10,
  redwoodYoung: 11,
  alpinePine: 12,
  aspen: 13,
  cottonwood: 14,
  willow: 15,
  // A fallen redwood: not a standing tree. It lies along logHeading (forestKinds.ts), shades
  // nothing, and its collider lies along it (trees.ts).
  redwoodLog: 16,
  // The old stump at the heart of a ring of redwoods: an upright cylinder to a vehicle (trees.ts),
  // no crown, no shade.
  redwoodStump: 17,
} as const
export const SPECIES_COUNT = Object.keys(SPECIES).length
/**
 * How far along the ground a plant's solid reaches from where it is planted, metres, with room to spare: what
 * a road or the world arch's way through (#993) keeps off. A fallen redwood lies across it, root plate and all.
 */
export const plantSpread = (species: number): number =>
  species === SPECIES.redwoodLog ? (REDWOOD_LOG.rootRadius - REDWOOD_LOG.rootAt) * REDWOOD_LOG.scaleMax + 1 : species === SPECIES.redwood ? REDWOOD_FLARE_RADIUS * 1.4 + 1 : 3
const BANK_SPECIES = { aspen: SPECIES.aspen, cottonwood: SPECIES.cottonwood, willow: SPECIES.willow } as const
/** The zoned Sierra forest's tree kinds (sierraForest.ts SIERRA_ZONE_TREES) as species. */
/**
 * Whether a world's forest is planted by kind (#1044): the multi-lake Alpine landform. There a
 * tree's species says what it is, redwood, pine, aspen, cottonwood or willow, and nothing about it
 * is chosen when it is drawn, so its collider and its drawn stem agree.
 */
export function forestKindsPlanted(data: Pick<TerrainData, 'settings'> & Partial<Pick<TerrainData, 'inlandLakes'>>): boolean {
  return sierraForestActive(data) && alpineRevision(data.settings) >= 1 && isFreshwaterWorld(data)
    && !usesGlacialBasinPasses(data) && isMultiLakeWorld(data)
}

const SIERRA_TREE_SPECIES: Record<SierraTreeKind, number> = { fir: SPECIES.alpineFir, hemlock: SPECIES.alpineHemlock, krum: SPECIES.alpineKrum }

const GROVE_CORE = 25
const GROVE_EDGE = 36
export const ALPINE_GROVE_GAP = 16

/** Compact accepted Alpine plants in place, returning their original tuple indices. */
export function compactAlpineGroves(plants: number[], size: number, islandRadius: number, seed: number): Uint16Array<ArrayBuffer> {
  const trunks = new SceneryOccupancy(size)
  const candidates: { x: number; z: number; density: number; tie: number }[] = []
  for (let at = 0; at < plants.length; at += TREE_STRIDE) {
    if (plants[at + 4] === SPECIES.bush) continue
    const x = plants[at], z = plants[at + 2]
    candidates.push({ x, z, density: 0, tie: hash2(at / TREE_STRIDE, 0, seed) })
    trunks.register({ x, z, radius: GROVE_CORE, clearance: 0, category: 'trunk' })
  }
  for (const candidate of candidates) {
    for (const trunk of trunks.candidates(candidate.x, candidate.z)) {
      const dx = wrapDelta(candidate.x, trunk.x, size), dz = wrapDelta(candidate.z, trunk.z, size)
      if (dx * dx + dz * dz <= GROVE_CORE ** 2) candidate.density++
    }
  }
  candidates.sort((a, b) => b.density - a.density || a.tie - b.tie)

  // Cap grove area using the nominal mainland area. The whole accepted set competes for it.
  const maxGroves = Math.max(2, Math.min(24, Math.floor(0.08 * (islandRadius / GROVE_EDGE) ** 2)))
  const groves = new SceneryOccupancy<{ x: number; z: number; radius: number; clearance: number; category: string; phase: number }>(size)
  let count = 0
  for (const { x, z, density, tie } of candidates) {
    if (density < 3 || count === maxGroves) break
    if (groves.overlaps(x, z, GROVE_EDGE, ALPINE_GROVE_GAP)) continue
    groves.register({ x, z, radius: GROVE_EDGE, clearance: 0, category: 'grove', phase: unit(tie) * 2 * Math.PI })
    count++
  }

  const slots = new Uint16Array(plants.length / TREE_STRIDE)
  let kept = 0
  for (let i = 0; i < slots.length; i++) {
    const at = i * TREE_STRIDE
    const x = plants[at], z = plants[at + 2]
    for (const grove of groves.candidates(x, z)) {
      const dx = wrapDelta(grove.x, x, size), dz = wrapDelta(grove.z, z, size)
      const distance = Math.hypot(dx, dz)
      // Leave room inside the envelope for leaning stems and spring shrubs.
      const reach = distance + 2 * plants[at + 3]
      if (reach > GROVE_EDGE) continue
      if (distance > GROVE_CORE) {
        const angle = Math.atan2(dz, dx) + grove.phase
        const edge = 33 + 2 * Math.cos(3 * angle) + Math.sin(5 * angle)
        if (reach > edge) continue
      }
      slots[kept++] = i
      break
    }
  }
  for (let i = 0; i < kept; i++) {
    const at = slots[i] * TREE_STRIDE, to = i * TREE_STRIDE
    for (let k = 0; k < TREE_STRIDE; k++) plants[to + k] = plants[at + k]
  }
  plants.length = kept * TREE_STRIDE
  return slots.slice(0, kept)
}

const forestIndexes = new WeakMap<Float32Array, SceneryOccupancy>()
/** Trees as placement planners see them: every tree the forest planted, before the #917 cliff cull. */
export function plannedTrees(data: Pick<TerrainData, 'trees' | 'treePlan'>): Float32Array {
  return data.treePlan ?? data.trees
}
export function forestOccupancy(data: TerrainData): SceneryOccupancy {
  const trees = plannedTrees(data)
  const cached = forestIndexes.get(trees)
  if (cached) return cached
  const index = new SceneryOccupancy(data.size)
  for (let i = 0; i < trees.length; i += TREE_STRIDE) {
    index.register({ x: trees[i], z: trees[i + 2], radius: trees[i + 3] * SceneryCatalog.tree.radius, clearance: 0, category: 'tree' })
  }
  forestIndexes.set(trees, index)
  return index
}
/**
 * The shade of a redwood grove as one measure (#1044, the Alpine lead 24 December 2026: ferns are
 * what a grove's floor is made of, on needle litter, with the grass fading out "by the same shade
 * measure the ferns come in by"). 0 on open ground, 1 through a grove's interior, easing out over
 * some metres past the crowns of its outermost trunks.
 *
 * A crown's own shadow (canopyCover.ts) reaches a few metres from its trunk, so by that measure the
 * ground midway between two giants 20 m apart is open meadow: lawn between the trunks and a fern
 * only against a trunk. This one spreads each redwood's shade past its crown and sums it, so the
 * ground a ring of giants stands round counts as the grove it is. A fallen log and an old stump
 * count for half a tree: the litter round them is the grove's floor too.
 */
export const GROVE_SHADE = {
  /** Width of one square of the measure, metres. The fern squares are half this (groveFernSites.ts). */
  cell: 3.6,
  /** How far past its crown the shade of a giant, a young redwood and a log or stump reaches, metres. */
  reach: 20, youngReach: 10, relicReach: 16,
  /** What a young redwood and a log or stump count for against a giant's 1. */
  young: 0.55, relic: 0.5,
  /** The summed shade that counts as none, and as the grove's interior. */
  none: 0.3, full: 1,
} as const

/**
 * The shade standing redwoods cast at (x, z): the sum groveShade smooths, from the trees alone, so a
 * log or a stump adds nothing to its own. `trees` is a tree list (TREE_STRIDE). GROVE_SHADE.full and
 * over is the grove's interior.
 */
export function redwoodCover(trees: ArrayLike<number>, x: number, z: number, size: number): number {
  let sum = 0
  for (let i = 0; i < trees.length; i += TREE_STRIDE) {
    const species = trees[i + 4]
    let radius: number, weight: number
    if (species === SPECIES.redwood) { radius = REDWOOD_CROWN_RADIUS * Math.max(0.3, trees[i + 3]) + GROVE_SHADE.reach; weight = 1 }
    else if (species === SPECIES.redwoodYoung) { radius = REDWOOD_YOUNG_CROWN_RADIUS * Math.max(0.3, trees[i + 3]) + GROVE_SHADE.youngReach; weight = GROVE_SHADE.young }
    else continue
    const dx = wrapDelta(trees[i], x, size), dz = wrapDelta(trees[i + 2], z, size)
    const d2 = dx * dx + dz * dz, r2 = radius * radius
    if (d2 >= r2) continue
    const fall = 1 - d2 / r2
    sum += weight * fall * fall
  }
  return sum
}

export interface GroveShade {
  /** Squares along a side, their width in metres, and the measure in each. */
  readonly cells: number
  readonly cell: number
  readonly field: Float32Array
  /** The measure at a place, 0..1. */
  at(x: number, z: number): number
}
const groveShades = new WeakMap<Float32Array, GroveShade | null>()
/**
 * The grove shade of a world, or null where no redwood stands. Read off the planted trees alone, by
 * plain arithmetic, so every client and the room's planner agree. Kept per tree list: a world's
 * trees are fixed.
 */
export function groveShade(data: Pick<TerrainData, 'trees' | 'size'>): GroveShade | null {
  const t = data.trees
  if (!t?.length) return null
  const kept = groveShades.get(t)
  if (kept !== undefined) return kept
  const size = data.size, half = size * 0.5
  const cells = Math.max(1, Math.round(size / GROVE_SHADE.cell)), cell = size / cells
  const wrap = (i: number) => ((i % cells) + cells) % cells
  let field: Float32Array | null = null
  for (let i = 0; i < t.length; i += TREE_STRIDE) {
    const species = t[i + 4]
    let radius: number, weight: number
    if (species === SPECIES.redwood) { radius = REDWOOD_CROWN_RADIUS * Math.max(0.3, t[i + 3]) + GROVE_SHADE.reach; weight = 1 }
    else if (species === SPECIES.redwoodYoung) { radius = REDWOOD_YOUNG_CROWN_RADIUS * Math.max(0.3, t[i + 3]) + GROVE_SHADE.youngReach; weight = GROVE_SHADE.young }
    else if (species === SPECIES.redwoodLog || species === SPECIES.redwoodStump) { radius = GROVE_SHADE.relicReach; weight = GROVE_SHADE.relic }
    else continue
    field ??= new Float32Array(cells * cells)
    // Square centres sit at (i + 0.5) * cell.
    const cx = (t[i] + half) / cell - 0.5, cz = (t[i + 2] + half) / cell - 0.5
    const reach = Math.ceil(radius / cell), r2 = radius * radius
    for (let iz = Math.floor(cz) - reach; iz <= Math.floor(cz) + reach + 1; iz++) {
      for (let ix = Math.floor(cx) - reach; ix <= Math.floor(cx) + reach + 1; ix++) {
        const dx = (ix - cx) * cell, dz = (iz - cz) * cell
        const d2 = dx * dx + dz * dz
        if (d2 >= r2) continue
        const fall = 1 - d2 / r2
        field[wrap(iz) * cells + wrap(ix)] += weight * fall * fall
      }
    }
  }
  if (!field) { groveShades.set(t, null); return null }
  for (let k = 0; k < field.length; k++) if (field[k] > 0) field[k] = smoothstep(GROVE_SHADE.none, GROVE_SHADE.full, field[k])
  const values = field
  const shade: GroveShade = {
    cells, cell, field: values,
    at(x: number, z: number): number {
      if (!Number.isFinite(x) || !Number.isFinite(z)) return 0
      const fx = (wrapCoord(x, size) + half) / cell - 0.5, fz = (wrapCoord(z, size) + half) / cell - 0.5
      const ix = Math.floor(fx), iz = Math.floor(fz), ux = fx - ix, uz = fz - iz
      const x0 = wrap(ix), x1 = wrap(ix + 1), z0 = wrap(iz) * cells, z1 = wrap(iz + 1) * cells
      const near = values[z0 + x0] + (values[z0 + x1] - values[z0 + x0]) * ux
      const far = values[z1 + x0] + (values[z1 + x1] - values[z1 + x0]) * ux
      return near + (far - near) * uz
    },
  }
  groveShades.set(t, shade)
  return shade
}

/**
 * A renderer-side view of existing stands. Influence discs live in a separate index
 * from solid scenery occupancy. Lazy samples are shared by all cover layers.
 */
export function alpineForestFloorSampler(sampler: HeightSampler) {
  const data = sampler.data
  const sierra = sierraForestActive(data)
  if (!alpineLandscapeEnabled(data) || (!data.trees.length && !sierra)) return undefined
  const trees = new SceneryOccupancy(data.size)
  // The redwood groves (#1044): their floor is litter and ferns, not the meadow's grass.
  const grove = groveShade(data)
  for (let i = 0; i < data.trees.length; i += TREE_STRIDE) {
    const species = data.trees[i + 4]
    if (species !== SPECIES.conifer && species !== SPECIES.broadleaf && species < SPECIES.alpineFir) continue
    // A fallen log and an old stump have no crown: they shelter and shade nothing.
    if (species === SPECIES.redwoodLog || species === SPECIES.redwoodStump) continue
    const radius = data.trees[i + 3] * (species === SPECIES.redwood ? REDWOOD_CROWN_RADIUS : species === SPECIES.redwoodYoung ? REDWOOD_YOUNG_CROWN_RADIUS
      : species >= SPECIES.alpineFir ? ALPINE_CROWN_RADIUS : 3.3)
    trees.register({ x: data.trees[i], z: data.trees[i + 2], radius, clearance: 10,
      category: species === SPECIES.alpinePine ? 'pine' : 'crown' })
  }
  const cells = Math.max(1, Math.round(data.size / 8))
  const spacing = data.size / cells
  const half = data.size * 0.5
  const line = sierra ? SIERRA_TREE_LINE : alpineCanopyLine(data)
  const normal = { x: 0, y: 0, z: 0 }
  const cache = new Map<number, Required<AlpineForestFloor>>()

  function at(ix: number, iz: number): Required<AlpineForestFloor> {
    ix = ((ix % cells) + cells) % cells
    iz = ((iz % cells) + cells) % cells
    const key = iz * cells + ix
    const cached = cache.get(key)
    if (cached) return cached
    const x = ix * spacing - half, z = iz * spacing - half
    let open = 1, rootOpen = 1
    for (const crown of trees.candidates(x, z)) {
      const dx = wrapDelta(x, crown.x, data.size), dz = wrapDelta(z, crown.z, data.size)
      const distance = Math.hypot(dx, dz)
      open *= 1 - 0.76 * smoothstep(crown.radius + crown.clearance, crown.radius * 0.6, distance)
      rootOpen *= 1 - smoothstep(crown.radius + 3, crown.radius * 0.28, distance)
    }
    const row = Math.min(data.resolution - 1, Math.max(0, Math.round(iz * spacing / data.cell)))
    const col = Math.min(data.resolution - 1, Math.max(0, Math.round(ix * spacing / data.cell)))
    const rock = data.volcanic[row * data.resolution + col]
    const result = { shelter: 0, root: 0, meadow: 0, soil: 0, dry: 0, grove: 0 }
    alpineFloorTerrain(sampler, x, z, rock, sampler.normalAt(x, z, normal).y, line, 1 - open, 1 - rootOpen, result)
    result.grove = grove ? grove.at(x, z) : 0
    if (cache.size >= 4096) cache.clear()
    cache.set(key, result)
    return result
  }

  // The eight metre shade grid misses the skirt of a solitary pine.
  // Only the litter layer needs the exact distance to the planted trunk.
  function pineLitter(x: number, z: number): number {
    let weight = 0
    for (const crown of trees.candidates(x, z)) {
      if (crown.category !== 'pine') continue
      const dx = wrapDelta(x, crown.x, data.size), dz = wrapDelta(z, crown.z, data.size)
      const r = crown.radius / ALPINE_CROWN_RADIUS
      weight = Math.max(weight, smoothstep(3.3 * r, 1.6 * r, Math.hypot(dx, dz)))
    }
    return weight
  }

  function sample(x: number, z: number, out: AlpineForestFloor): void {
    if (!Number.isFinite(x) || !Number.isFinite(z)) {
      out.shelter = 0; out.root = 0; out.dry = 0; out.meadow = 0; out.soil = 0; out.grove = 0
      return
    }
    const fx = (wrapCoord(x, data.size) + half) / spacing
    const fz = (wrapCoord(z, data.size) + half) / spacing
    const ix = Math.floor(fx), iz = Math.floor(fz)
    const dx = fx - ix, dz = fz - iz
    const a = at(ix, iz), b = at(ix + 1, iz), c = at(ix, iz + 1), d = at(ix + 1, iz + 1)
    out.shelter = lerp(lerp(a.shelter, b.shelter, dx), lerp(c.shelter, d.shelter, dx), dz)
    out.root = lerp(lerp(a.root, b.root, dx), lerp(c.root, d.root, dx), dz)
    out.dry = lerp(lerp(a.dry, b.dry, dx), lerp(c.dry, d.dry, dx), dz)
    out.meadow = lerp(lerp(a.meadow, b.meadow, dx), lerp(c.meadow, d.meadow, dx), dz)
    out.soil = lerp(lerp(a.soil, b.soil, dx), lerp(c.soil, d.soil, dx), dz)
    out.grove = lerp(lerp(a.grove, b.grove, dx), lerp(c.grove, d.grove, dx), dz)
  }
  return Object.assign(sample, { pineLitter })
}

/** Lowest plants must stand at least this far above the sea surface. */
export const MIN_PLANT_HEIGHT = 3.5
/** Plants keep this far from a road centreline. */
export const ROAD_CLEARANCE = ROAD_FLAT_HALF + 5

// Eight compass directions as literals (no Math.cos in placement).
const D = 0.7071067811865476
const DIRS = [[1, 0], [D, D], [0, 1], [-D, D], [-1, 0], [-D, -D], [0, -1], [D, -D]] as const

/** True if open liquid (ground below the sea surface) is within `r` metres. */
export function nearSea(s: HeightSampler, x: number, z: number, r: number, threshold = 0.5): boolean {
  const halfR = r * 0.5
  for (let i = 0; i < DIRS.length; i++) {
    const dir = DIRS[i], dx = dir[0], dz = dir[1]
    if (s.heightAt(x + dx * r, z + dz * r) < threshold) return true
    if (s.heightAt(x + dx * halfR, z + dz * halfR) < threshold) return true
  }
  return false
}

/**
 * #917: a tree may stand on a cliff top, at a cliff's foot or on a wide ledge, but not on the face.
 * The normal test sees only the ground at the root, and a rock face carries flat patches a metre
 * or two across, so a tree could stand on one in mid-air. A root is on a face when, within
 * CLIFF_DROP_RADIUS, the ground both falls away below it and rises above it more steeply than
 * CLIFF_DROP_SLOPE (metres per metre out). Only a drop is a cliff top; only a rise is a cliff foot.
 */
export const CLIFF_DROP_SLOPE = 1.2
export const CLIFF_DROP_RADIUS = 8
const CLIFF_RADII = [CLIFF_DROP_RADIUS / 2, CLIFF_DROP_RADIUS] as const
const CLIFF_DIRS = Array.from({ length: 16 }, (_, i) => [Math.cos(i * Math.PI / 8), Math.sin(i * Math.PI / 8)] as const)

/** True if, within CLIFF_DROP_RADIUS of (x, y, z), the ground both drops and rises steeper than CLIFF_DROP_SLOPE. */
export function onCliffFace(heightAt: (x: number, z: number) => number, x: number, y: number, z: number): boolean {
  let drop = false, rise = false
  for (let ri = 0; ri < CLIFF_RADII.length; ri++) {
    const r = CLIFF_RADII[ri], reach = CLIFF_DROP_SLOPE * r
    for (let i = 0; i < CLIFF_DIRS.length; i++) {
      const h = heightAt(x + CLIFF_DIRS[i][0] * r, z + CLIFF_DIRS[i][1] * r)
      if (h < y - reach) drop = true
      else if (h > y + reach) rise = true
      if (drop && rise) return true
    }
  }
  return false
}

/** Distance from (x, z) to the nearest lava river edge, or Infinity if none is near. */
export function riverEdgeDistance(data: TerrainData, x: number, z: number, within: number): number {
  let best = Infinity
  const rivers = data.lava.rivers, size = data.size, half = size / 2
  for (let i = 0; i < rivers.length; i++) {
    const r = rivers[i]
    const b = r.bounds, halfW = r.width * 0.5
    // The box holds the river's middle line, so its outermost bend reaches half a width past it, and a drawn river may
    // run on past the tile's edge, where it is asked one tile over, as its water is (lavaSurfaceAt) (#542). The world's
    // own rivers are asked as they always were: a tree that answer let grow stays in the worlds people already have.
    const reach = r.player ? within + halfW : within
    const overX = r.player && (b.minX - reach < -half || b.maxX + reach > half) ? 1 : 0
    const overZ = r.player && (b.minZ - reach < -half || b.maxZ + reach > half) ? 1 : 0
    for (let ix = -overX; ix <= overX; ix++) for (let iz = -overZ; iz <= overZ; iz++) {
      const px = x + ix * size, pz = z + iz * size
      if (px < b.minX - reach || px > b.maxX + reach || pz < b.minZ - reach || pz > b.maxZ + reach) continue
      const cap = (best < within ? best : within) + halfW
      const d = distanceToPolylineCapped(r.points, false, px, pz, cap) - halfW
      if (d < best) best = d
    }
  }
  return best
}

const unit = (bits: number) => (bits & 1023) / 1023

/**
 * Share of the plains' cactus chance a Desert cell keeps (#763, the owner 17 December 2026: "far too
 * many succulents in the large open desert sections"): all of it where stone meets sand (the rock
 * mask's margin) or within 30 m of a river or pool, a fifth on open sand. A cell's hash is stateless,
 * so dropping a cactus moves no other tree.
 */
export function desertCactusShare(data: TerrainData, x: number, z: number, half: number, invCell: number): number {
  const i = Math.round((z + half) * invCell) * data.resolution + Math.round((x + half) * invCell)
  const rock = data.volcanic[i] ?? 0
  const edge = smoothstep(0.15, 0.4, rock) * (1 - 0.75 * smoothstep(0.6, 0.9, rock))
  let water = riverEdgeDistance(data, x, z, 30) < 30 ? 1 : 0
  if (!water) {
    const size = data.size
    for (const p of data.lava.pools) {
      const dx = wrapDelta(x, p.x, size), dz = wrapDelta(z, p.z, size), r = p.radius + 30
      if (dx * dx + dz * dz < r * r) { water = 1; break }
    }
  }
  return 0.2 + 0.8 * Math.max(edge, water)
}

/** Nothing is planted over a cavern's carved pit: its ground there is the cavern's floor, under the hill. */
const CAVERN_PLANT_CLEAR = 17

export const forestPass = {
  name: 'forest',
  run(data: TerrainData) {
    forestPass.plant(data)
  },
  /** Plan on the original survey, then clear new cave openings on the finished terrain. */
  plant(data: TerrainData, target = data) {
    if (target.treeOriginalSlots) delete target.treeOriginalSlots
    if (target.treePlan) delete target.treePlan
    const cover = data.settings.treeCover
    const forestFamily = forestFamilyFor(resolveBiomeContext({ settings: data.settings }))
    const ascent = forestFamily === 'conifer' && alpineAscentActive(data)
    const sierra = forestFamily === 'conifer' && sierraForestActive(data)
    if ((!ascent && alpineValleyActive(data)) || !(cover > 0) || forestFamily === 'none') { target.trees = new Float32Array(0); return }
    const L = data.layout
    // The Sierra pad has its own surveyed footprint. Preserve the normal clearances at any other pads.
    // The basin's frame (#762): identity at revision 0, seeded lake, pad and islets from revision 1.
    // The seed-designed basin frame and its surveyed pad: revisions 0 and 1 only. From revision 2
    // (#762) the zoned forest stands on the core ground and clears round the real arrival pad.
    const designed = sierra && usesGlacialBasinPasses(data)
    const frame = designed ? sierraBasinFrame({ seed: data.seed, settings: data.settings, size: data.size }) : undefined
    const sierraPadAt = sierraPad(frame)
    const spawns = designed ? L.spawns.filter(pad => Math.hypot(pad.x - sierraPadAt.x, pad.z - sierraPadAt.z) > 1) : L.spawns
    const occupancy = structuralOccupancy(spawns === L.spawns ? data : { ...data, layout: { ...L, spawns } })
    const grove = ascent || sierra ? new SceneryOccupancy(data.size) : null
    const s = new HeightSampler(data)
    const groundAt = (px: number, pz: number) => s.heightAt(px, pz)
    const seed = subSeed(data.seed, 70)
    const maskSeed = subSeed(data.seed, 71)
    // The basin lake's shore, islet and headland sites sit at height 0 by the frame: revisions 0 and 1
    // only; from revision 2 (#762, Option B) lakes and shores are driven by every freshwater WaterBody.
    const glacial = isFreshwaterWorld(data) && designed
    const multiLake = isFreshwaterWorld(data) && !designed && isMultiLakeWorld(data)
    const freshwaterLakes = multiLake ? freshwaterLakesOf(data) : []
    const sierraStand = multiLake
      ? sierraMultiLakeStandField(data, maskSeed)
      : sierra ? sierraStandField(data.size, maskSeed, glacial, frame) : undefined
    const shoreSites = glacial ? sierraShorePlantSites((x, z) => s.heightAt(x, z), maskSeed, cover, frame) : undefined
    // The islet grove's stems add colliders: only worlds made at Alpine revision 1 or later (#762).
    const headlandFirs = glacial ? [
      ...sierraHeadlandFirSites((x, z) => s.heightAt(x, z), maskSeed, cover, frame),
      ...(alpineRevision(data.settings) >= 1 ? [
        ...sierraIsletGroveSites((x, z) => s.heightAt(x, z), maskSeed, cover, frame),
        ...sierraBankThicketSites((x, z) => s.heightAt(x, z), maskSeed, cover, frame),
      ] : []),
    ] : multiLake ? sierraMultiLakeShoreSites(data, (x, z) => s.heightAt(x, z), maskSeed, cover) : undefined
    // Alternatives for each slot are contiguous.
    let plantedShoreSlot = -1
    const worldSize = data.size
    const half = worldSize * 0.5
    const invCell = 1 / data.cell
    // Elevation zones (#762) from Alpine revision 1: trees by band, up to a tree limit that follows the terrain.
    // Earlier revisions keep their forest exactly, so saved worlds keep their collision.
    const zoned = sierra && alpineRevision(data.settings) >= 1
    // #762: the bank willow (SPECIES.bush) is drawn as a few huge flat blades, the "low-poly
    // houseplant" the owner rejected. New worlds plant none until the conifer worker's generated
    // shrub redraws SPECIES.bush; then set SIERRA_BANK_WILLOW_HIDDEN to false. Revision 0 is unchanged.
    const hideWillow = zoned && SIERRA_BANK_WILLOW_HIDDEN
    const top = zoned ? zoneTop(data) : L.summitHeight
    const zoneFloor = top * ZONE_BANDS.montane * 0.7
    // Highest ground that stays below the subalpine band whatever its aspect and noise (treeElevation's lifts).
    const lowBandTop = top * (ZONE_BANDS.subalpine - ZONE_ASPECT * 0.6 - 0.05)
    // Trees thin out toward the tree line, well below the snow.
    const treeLine = zoned ? sierraZoneTreeCeiling(top) : sierra ? SIERRA_TREE_LINE : ascent ? alpineCanopyLine(data) : L.summitHeight * 0.3
    const lake = data.lava.lake
    const monument = data.monument
    const monR2 = monument ? (monument.radius + 6) * (monument.radius + 6) : 0
    const lakeSurfacePad = lake ? lake.surface + 0.8 : 0
    const lakeOasisR2 = lake ? (lake.radius + 45) * (lake.radius + 45) : 0
    const lakeEdgeR2 = lake ? (lake.radius + 5) * (lake.radius + 5) : 0
    // The lakeside shelter (#762, caves/cliffShelter.ts) stays in sight from the opening view: no tall
    // tree stands in a corridor from the view's eye to its mouth, 4 m either side at the eye widening to
    // the mouth's half width and 4 m at the mouth. Revision 1 worlds with a shelter only.
    const shelter = zoned && frame ? data.caverns?.find(c => c.shelter) : undefined
    const sightEye = shelter && frame ? frame.view.eye : undefined
    let sightX = 0, sightZ = 0, sightLen2 = 0
    if (shelter && sightEye) {
      sightX = shelter.x - sightEye.x; if (sightX > half) sightX -= worldSize; else if (sightX < -half) sightX += worldSize
      sightZ = shelter.z - sightEye.z; if (sightZ > half) sightZ -= worldSize; else if (sightZ < -half) sightZ += worldSize
      sightLen2 = sightX * sightX + sightZ * sightZ
    }
    const inShelterSight = (x: number, z: number, crown: number): boolean => {
      if (!shelter || !sightEye || !(sightLen2 > 0)) return false
      let dx = x - sightEye.x; if (dx > half) dx -= worldSize; else if (dx < -half) dx += worldSize
      let dz = z - sightEye.z; if (dz > half) dz -= worldSize; else if (dz < -half) dz += worldSize
      const t = (dx * sightX + dz * sightZ) / sightLen2
      if (t <= 0 || t > 1) return false
      const px = dx - sightX * t, pz = dz - sightZ * t
      const reach = 4 + shelter.tunnelHalf * t + crown
      return px * px + pz * pz < reach * reach
    }
    const rawCaves = data.caves ?? []
    const caves = rawCaves.map(c => ({ x: c.x, z: c.z, r2: c.clearRadius * c.clearRadius }))
    const rawSpaceBases = data.spaceBases ?? []
    for (let bi = 0; bi < rawSpaceBases.length; bi++) {
      const sb = rawSpaceBases[bi]
      // Clear of the ground the base stands on and of each ramp's run-out (#542). Trees return
      // to the graded land between its roads.
      if (sb.featured) caves.push({ x: sb.featured.x, z: sb.featured.z, r2: 36 * 36 })
      for (const d of spaceBaseDiscs(sb)) caves.push({ x: d.x, z: d.z, r2: (d.r + 6) ** 2 })
    }
    const arches = data.arches ?? []
    const archPiers: { x: number; z: number; pr2: number }[] = []
    for (let ai = 0; ai < arches.length; ai++) {
      const a = arches[ai]
      const pr2 = (a.pierRadius + 4) * (a.pierRadius + 4)
      for (const pier of archPierPositions(a)) archPiers.push({ x: pier.x, z: pier.z, pr2 })
    }
    const n = { x: 0, y: 0, z: 0 }
    const out: number[] = []
    const spacing = ascent || sierra ? ALPINE_CANOPY_SPACING : SPACING
    const cells = Math.floor(worldSize / spacing)
    const reach = L.islandRadius * 1.25
    const reachSq = reach * reach
    const edge0 = 0.62 - cover * 1.1
    const treeLineLow = treeLine * 0.7
    // Sparse kinds: cover 0.5 plants the intended density; the slider scales it.
    const sparse = cover * 2
    const desertOasisRoll = 0.5 * sparse
    const desertPalmRoll = 0.55 * sparse
    const desertCactusPick = 0.03 * sparse
    const volcRiverRoll = 0.35 * sparse
    const volcShoreRoll = 0.22 * sparse
    const volcSnagPick = 0.02 * sparse
    const padClear = Math.max(SPAWN_BLEND_RADIUS * 0.6, PAD_VEGETATION_CLEAR + 6)
    const padR2 = padClear * padClear
    const pools = data.lava.pools.map(p => {
      const r = p.radius + 4
      return { x: p.x, z: p.z, r2: r * r }
    })
    const ascentPools = ascent || sierra ? [lake, ...data.lava.rivers.flatMap(river => [river.source, river.pool])] : []
    const isAlpine = forestFamily === 'conifer'
    const isDesert = forestFamily === 'desert'
    // The islet is outside the general scatter. Give the surveyed sites first
    // claim on the same total budget, preserving the hash of every lattice cell.
    const firstRow = shoreSites?.length ? -1 : 0
    const standMax = SIERRA_STAND_MAX * cover
    const willowMax = SIERRA_BANK_WILLOW_CHANCE * SIERRA_STAND_MAX * cover
    const endRow = cells + (headlandFirs?.length ? 1 : 0)
    // Kinds of forest (#1044): new multi-lake Alpine worlds only. At 0 nothing below this line differs.
    const kinds = forestKindsPlanted(data) ? forestKindsOf(data) : undefined
    const kw = newKindWeights()
    /**
     * The pass's clearances for a tree planted outside the lattice: dry ground gentle enough to hold
     * it, off roads, pads, caves, bases, piers, the monument, lakes and streams. `trunk` is its radius
     * at the soil and `crown` its crown's.
     */
    const kindSiteClearOn = (
      d: TerrainData,
      sampler: HeightSampler,
      occ: SceneryOccupancy,
      x: number, y: number, z: number, trunk: number, crown: number, minUp: number, avenue = false,
    ): boolean => {
      if (y < SIERRA_PLANT_HEIGHT || y > treeLine) return false
      const near = (px: number, pz: number, r: number) => {
        const dx = wrapDelta(px, x, worldSize), dz = wrapDelta(pz, z, worldSize)
        return dx * dx + dz * dz < r * r
      }
      if (monument && near(monument.x, monument.z, monument.radius + 6 + crown)) return false
      if (nearCavern(d, x, z, CAVERN_PLANT_CLEAR + crown)) return false
      for (const c of caves) if (near(c.x, c.z, Math.sqrt(c.r2) + crown)) return false
      for (const pier of archPiers) if (near(pier.x, pier.z, Math.sqrt(pier.pr2) + crown)) return false
      if (sampler.normalAt(x, z, n).y < minUp) return false
      const i = Math.round((wrapCoord(z, worldSize) + half) * invCell) * d.resolution + Math.round((wrapCoord(x, worldSize) + half) * invCell)
      // A giant's lowest limb is far above a road, so only its foot has to clear one: 4 m off the verge,
      // its crown over the road (the owner's avenue). Every other tree keeps its crown out of the road's air.
      if (!avenue && d.roadDist[i] < ROAD_CLEARANCE + trunk + 2) return false
      if (d.volcanic[i] > 0.75) return false
      for (const p of spawns) if (near(p.x, p.z, padClear + crown)) return false
      const dryFoot = Math.max(1.2, trunk + 1.5)
      for (const fl of freshwaterLakes) {
        if (!near(fl.x, fl.z, fl.radius + dryFoot + 1)) continue
        if (y < fl.elevation + SIERRA_PLANT_HEIGHT || nearSea(sampler, x, z, dryFoot, fl.elevation + SIERRA_ROOT_DRY_HEIGHT)) return false
      }
      if (riverEdgeDistance(d, x, z, trunk + 6) < trunk + 6) return false
      if (avenue) {
        // The shared canopy rule holds a crown 17 m off a road's centre line. A giant's foot stands at the
        // edge of the level strip instead (4 m off the paint), measured to the true centre line because
        // roadDist is sampled every 4 m. The launch strip keeps the crown rule.
        if (d.alpineAscent || !sierraLaunchClear(x, z, crown, sierraBasinFrame(d))) return false
        for (const road of d.roads) {
          const clear = Math.max(road.width * 0.5 + 4, ROAD_FLAT_HALF) + trunk
          if (distanceToPolylineCapped(road.points, road.closed, x, z, clear) < clear) return false
        }
      } else if (!alpineCanopyClear(d, x, z, crown, true)) return false
      return !occ.overlaps(x, z, trunk, SceneryCatalog.tree.clearance)
    }
    const kindSiteClear = (x: number, y: number, z: number, trunk: number, crown: number, minUp: number, avenue = false): boolean =>
      kindSiteClearOn(data, s, occupancy, x, y, z, trunk, crown, minUp, avenue)
    const redwoods: number[] = [], aspens: number[] = [], pines: number[] = [], logs: number[] = []
    // The clear ground round each park pine: no pine of the wood stands inside it.
    const parkGap = new SceneryOccupancy(worldSize)
    if (kinds && grove) {
      // Plan redwood groves against the pre-finalization road/terrain snapshot so saved Alpine
      // Sierra worlds keep every surviving redwood and grove selection bit-identical, then filter
      // out only trees that clash with a newly connected final road or cut shoulder (#1325).
      // When #1383 runs forestPass.plant(forestGround, target), forestGround already holds its own
      // pre-finalization heights/roadDist/roads copy and the finished-terrain cull below handles
      // final-road clearance across all species while preserving treeOriginalSlots.
      const baseSnap = target === data ? baselineTerrainOf(data) : undefined
      const rwData: TerrainData = baseSnap?.heights && baseSnap.roadDist
        ? { ...data, heights: baseSnap.heights, roadDist: baseSnap.roadDist, roads: baseSnap.roads as Road[] }
        : data
      const rwS = rwData === data ? s : new HeightSampler(rwData)
      const rwOccupancy = rwData === data ? occupancy : structuralOccupancy(spawns === L.spawns ? rwData : { ...rwData, layout: { ...L, spawns } })
      const rwKinds = rwData === data ? kinds : forestKindsOf(rwData)
      // Start from every surveyed prospect, try real trees in each, and keep the sites that hold them.
      rwKinds.groves = rwKinds.prospects.groves.slice()
      kinds.clones = kinds.prospects.clones.slice()
      kinds.parks = kinds.prospects.parks.slice()
      for (const g of rwKinds.groves) { g.forest = false; g.radius = g.radius0 ?? g.radius; g.radius0 = g.radius }
      // A clone or a park may grow below: a second pass on the same world starts from the survey's radius.
      for (const p of [...kinds.clones, ...kinds.parks]) { p.radius = p.radius0 ?? p.radius; p.radius0 = p.radius }
      kinds.woods = []
      kinds.firErode = 0
      const nearest = (patches: readonly KindPatch[], x: number, z: number): number => {
        let best = -1, bestD = Infinity
        for (let k = 0; k < patches.length; k++) {
          const dx = wrapDelta(patches[k].x, x, worldSize), dz = wrapDelta(patches[k].z, z, worldSize)
          const d = (dx * dx + dz * dz) / (patches[k].radius * patches[k].radius)
          if (d < bestD) { bestD = d; best = k }
        }
        return best
      }
      const tw = newKindWeights()
      type Stood = { x: number; y: number; z: number; scale: number; foot: number; young: boolean; site: number }
      const stood: Stood[] = []
      const stumps: { x: number; z: number; radius: number }[] = []
      /** Stand one redwood if the ground, its clearances, the stumps and the trunk gap allow. */
      const place = (tree: PlannedTree): boolean => {
        const x = wrapCoord(tree.x, worldSize), z = wrapCoord(tree.z, worldSize)
        const foot = (tree.young ? REDWOOD_YOUNG_FOOT_RADIUS : REDWOOD_FLARE_RADIUS) * tree.scale
        // A vehicle drives between any two trunks: the gap is measured between their feet.
        for (const other of stood) {
          const dx = wrapDelta(other.x, x, worldSize), dz = wrapDelta(other.z, z, worldSize), gap = other.foot + foot + REDWOOD_TRUNK_GAP
          if (dx * dx + dz * dz < gap * gap) return false
        }
        for (const stump of stumps) {
          const dx = wrapDelta(stump.x, x, worldSize), dz = wrapDelta(stump.z, z, worldSize), gap = stump.radius + foot + STUMP_GAP
          if (dx * dx + dz * dz < gap * gap) return false
        }
        const y = rwS.heightAt(x, z)
        const crown = (tree.young ? REDWOOD_YOUNG_CROWN_RADIUS : REDWOOD_CROWN_RADIUS) * tree.scale
        if (!kindSiteClearOn(rwData, rwS, rwOccupancy, x, y, z, foot, crown, 0.9, !tree.young)) return false
        stood.push({ x, y, z, scale: tree.scale, foot, young: !!tree.young, site: nearest(rwKinds.groves, x, z) })
        return true
      }
      /**
       * The avenue: where a road crosses a grove, giants line both verges about 20 m apart, staggered,
       * each foot 4 m or a little more off the verge, so their crowns close over the road.
       */
      const avenue = (): PlannedTree[] => {
        const trees: PlannedTree[] = []
        const seedA = rwKinds.seed + 171
        rwData.roads.forEach((road, r) => {
          const key = road.origIndex ?? r
          const pts = road.points, count = road.closed ? pts.length : pts.length - 1
          const off = Math.max(road.width * 0.5 + 4, ROAD_FLAT_HALF + SceneryCatalog.tree.clearance)
          for (const side of [1, -1]) {
            let k = 0, travelled = 0
            let next = 4 + 18 * unit(hash2(key, side, seedA))
            for (let i = 0; i < count; i++) {
              const a = pts[i], b = pts[(i + 1) % pts.length]
              const dx = wrapDelta(a.x, b.x, worldSize), dz = wrapDelta(a.z, b.z, worldSize)
              const len = Math.sqrt(dx * dx + dz * dz)
              if (!(len > 0)) continue
              while (next <= travelled + len) {
                const t = (next - travelled) / len, h = hash2(key * 2 + (side > 0 ? 1 : 0), k++, seedA + 1)
                const scale = 0.84 + 0.36 * unit(h) * unit(h)
                const out = off + REDWOOD_FLARE_RADIUS * scale + 0.4 + 2.6 * unit(h >>> 10)
                const x = a.x + dx * t - dz / len * side * out, z = a.z + dz * t + dx / len * side * out
                next += 18 + 9 * unit(h >>> 20)
                let near = false
                for (const g of rwKinds.groves) {
                  const ox = wrapDelta(g.x, x, worldSize), oz = wrapDelta(g.z, z, worldSize), far = g.radius * 2.2
                  if (ox * ox + oz * oz < far * far) { near = true; break }
                }
                if (near && forestKindWeights(rwKinds, x, z, tw).redwood > 0.3) trees.push({ x, z, scale, ring: -1 })
              }
              travelled += len
            }
          }
        })
        return trees
      }
      /** Plan the redwoods of the groves in rwKinds.groves: the avenue, rings, giants, then young trees. */
      const plan = (young: boolean) => {
        stood.length = 0; stumps.length = 0
        for (const tree of avenue()) place(tree)
        const giants = redwoodCandidates(rwKinds, 'giants')
        const inRing = giants.rings.map(() => 0)
        for (const tree of giants.ringed) if (place(tree)) inRing[tree.ring]++
        giants.rings.forEach((ring, k) => {
          // A ring of three or more keeps its old stump, where the ground and the trees round it leave room.
          if (inRing[k] < 3) return
          const x = wrapCoord(ring.x, worldSize), z = wrapCoord(ring.z, worldSize)
          for (const other of stood) {
            const dx = wrapDelta(other.x, x, worldSize), dz = wrapDelta(other.z, z, worldSize), gap = STUMP_RADIUS + other.foot + STUMP_GAP
            if (dx * dx + dz * dz < gap * gap) return
          }
          if (kindSiteClearOn(rwData, rwS, rwOccupancy, x, rwS.heightAt(x, z), z, STUMP_RADIUS, STUMP_RADIUS, 0.9)) stumps.push({ x, z, radius: STUMP_RADIUS })
        })
        for (const tree of giants.singles) place(tree)
        if (young) for (const tree of redwoodCandidates(rwKinds, 'young').singles) place(tree)
      }
      // Giants, rings and the avenue in every prospect decide which groves the world keeps.
      plan(false)
      const held = rwKinds.groves.map(() => 0)
      for (const tree of stood) held[tree.site]++
      const keep = new Set<number>()
      // The pad's grove: the fullest of the prospects round the pad.
      let padSite = -1
      rwKinds.groves.forEach((g, k) => { if (g.pad && held[k] >= 5 && (padSite < 0 || held[k] > held[padSite])) padSite = k })
      if (padSite >= 0) keep.add(padSite)
      const ranked = rwKinds.groves.map((_, k) => k).filter(k => !rwKinds.groves[k].pad).sort((a, b) => held[b] - held[a] || a - b)
      const spread = (k: number) => {
        for (const other of keep) {
          const dx = wrapDelta(rwKinds.groves[other].x, rwKinds.groves[k].x, worldSize), dz = wrapDelta(rwKinds.groves[other].z, rwKinds.groves[k].z, worldSize)
          if (dx * dx + dz * dz < GROVE_SPREAD * GROVE_SPREAD) return false
        }
        return true
      }
      // Spread them, so one valley does not take every grove; then fill what is left with the fullest.
      // Every world has two, even where the best ground holds few trees.
      for (const k of ranked) if (keep.size < GROVES_MOST && held[k] >= GROVE_LEAST_TREES && spread(k)) keep.add(k)
      for (const k of ranked) if (keep.size < GROVES_MOST && held[k] >= GROVE_LEAST_TREES) keep.add(k)
      for (const k of ranked) if (keep.size < 2 && held[k] >= 4 && !keep.has(k)) keep.add(k)
      // The fullest grows into the world's redwood forest.
      let forest = -1
      for (const k of keep) if (forest < 0 || held[k] > held[forest]) forest = k
      rwKinds.groves = rwKinds.groves.filter((g, k) => {
        g.forced = held[k] < GROVE_LEAST_TREES
        if (k === forest) { g.forest = true; g.radius = Math.max(g.radius, FOREST_RADIUS) }
        return keep.has(k)
      })
      // Plan again in the groves that were kept, now with the forest at its size and the young trees.
      plan(true)
      const countIn = (groves: KindPatch[]) => {
        for (const g of groves) g.trees = 0
        for (const tree of stood) groves[tree.site].trees = (groves[tree.site].trees ?? 0) + 1
      }
      countIn(rwKinds.groves)
      // The pad's grove is never a handful and the forest is never a grove: young trees fill each to
      // its least where the giants are few, as far as the ground has room.
      const fillTo = (g: KindPatch | undefined, least: number) => {
        if (!g || (g.trees ?? 0) >= least) return
        let need = least - (g.trees ?? 0)
        for (const tree of redwoodCandidates(rwKinds, 'fill', g).singles) {
          if (need <= 0) break
          if (place(tree) && rwKinds.groves[stood[stood.length - 1].site] === g) need--
        }
        countIn(rwKinds.groves)
      }
      fillTo(rwKinds.groves.find(g => g.pad), PAD_GROVE_LEAST_TREES)
      fillTo(rwKinds.groves.find(g => g.forest), FOREST_LEAST_TREES)
      if (rwData !== data) {
        // Post-filter against final roads and re-seat roots onto final ground so zero surviving
        // redwoods move and zero redwoods stand on newly connected roads or steep road cuts (#1325).
        let w = 0
        for (let i = 0; i < stood.length; i++) {
          const tree = stood[i]
          const fy = s.heightAt(tree.x, tree.z)
          const crown = (tree.young ? REDWOOD_YOUNG_CROWN_RADIUS : REDWOOD_CROWN_RADIUS) * tree.scale
          if (!kindSiteClear(tree.x, fy, tree.z, tree.foot, crown, 0.9, !tree.young)) continue
          tree.y = fy
          stood[w++] = tree
        }
        stood.length = w
        let sw = 0
        for (let i = 0; i < stumps.length; i++) {
          const stump = stumps[i]
          if (!kindSiteClear(stump.x, s.heightAt(stump.x, stump.z), stump.z, stump.radius, stump.radius, 0.9)) continue
          stumps[sw++] = stump
        }
        stumps.length = sw
        kinds.groves = rwKinds.groves.map(g => ({ ...g }))
        countIn(kinds.groves)
      }
      kinds.stumps = stumps.slice()
      // Fallen logs: one or two in each grove, lying level on the ground between the trunks in the
      // grove's full shade (REDWOOD_LOG_SITE): of the places tried, the most covered one that is clear
      // of every foot and stump, of roads, pads, caves and water by the pass's own clearances, and of
      // a base by a wide berth.
      const logSeed = subSeed(seed, 1046)
      const lying: { x: number; z: number; radius: number }[] = []
      // The standing redwoods as the tree list will carry them, for the shade over a place.
      const standing: number[] = []
      for (const tree of stood) standing.push(tree.x, tree.y, tree.z, tree.scale, tree.young ? SPECIES.redwoodYoung : SPECIES.redwood)
      const baseBerths = rawSpaceBases.map(sb => ({ x: sb.x, z: sb.z, r: Math.max(sb.footprintRadius, sb.gradeRadius ?? 0) + REDWOOD_LOG_SITE.baseBerth }))
      kinds.groves.forEach((g, k) => {
        let want = 1 + (hash2(k, 3, logSeed) & 1)
        const reach = g.radius * 0.6
        const sites: { x: number; y: number; z: number; scale: number; cover: number; along: { x: number; z: number; radius: number }[] }[] = []
        for (let n = 0; n < REDWOOD_LOG_SITE.tries; n++) {
          const h = hash2(n, k, logSeed), h2 = hash2(k, n, logSeed + 1)
          // Whole metres: the heading is read back from the place (logHeading).
          const x = wrapCoord(Math.round(g.x + ((h & 1023) / 511.5 - 1) * reach), worldSize)
          const z = wrapCoord(Math.round(g.z + (((h >>> 10) & 1023) / 511.5 - 1) * reach), worldSize)
          const scale = REDWOOD_LOG.scaleMin + (REDWOOD_LOG.scaleMax - REDWOOD_LOG.scaleMin) * ((h2 & 255) / 255)
          const dir = LOG_HEADINGS[logHeading(x, z, data.seed)]
          const half = REDWOOD_LOG.half * scale
          const y0 = s.heightAt(x, z)
          const ya = s.heightAt(x + dir[0] * half, z + dir[1] * half), yb = s.heightAt(x - dir[0] * half, z - dir[1] * half)
          // It is drawn level: its ends stand at one height and the ground between neither bridges nor buries it.
          if (Math.abs(ya - yb) > 0.7 || Math.abs((ya + yb) * 0.5 - y0) > 0.45) continue
          // The whole log under the crowns: its middle and both its ends.
          const cover = Math.min(redwoodCover(standing, x, z, worldSize),
            redwoodCover(standing, x + dir[0] * half, z + dir[1] * half, worldSize), redwoodCover(standing, x - dir[0] * half, z - dir[1] * half, worldSize))
          if (cover < REDWOOD_LOG_SITE.cover) continue
          const along: { x: number; z: number; radius: number }[] = []
          let clear = true
          for (let t = -1; t <= 1 && clear; t += 0.25) {
            const px = wrapCoord(x + dir[0] * half * t, worldSize), pz = wrapCoord(z + dir[1] * half * t, worldSize)
            const radius = (t < -0.7 ? REDWOOD_LOG.rootRadius : REDWOOD_LOG.radius) * scale
            if (!kindSiteClear(px, s.heightAt(px, pz), pz, radius, radius + 2, 0.9)) clear = false
            for (const other of stood) {
              const dx = wrapDelta(other.x, px, worldSize), dz = wrapDelta(other.z, pz, worldSize), gap = other.foot + radius + REDWOOD_LOG_SITE.trunkGap
              if (dx * dx + dz * dz < gap * gap) clear = false
            }
            for (const other of stumps) {
              const dx = wrapDelta(other.x, px, worldSize), dz = wrapDelta(other.z, pz, worldSize), gap = other.radius + radius + 3
              if (dx * dx + dz * dz < gap * gap) clear = false
            }
            // Every pad of the world, the designed one too, and a wide berth round a base.
            for (const pad of L.spawns) {
              const dx = wrapDelta(pad.x, px, worldSize), dz = wrapDelta(pad.z, pz, worldSize), gap = Math.max(padClear, REDWOOD_LOG_SITE.padBerth) + radius
              if (dx * dx + dz * dz < gap * gap) clear = false
            }
            for (const base of baseBerths) {
              const dx = wrapDelta(base.x, px, worldSize), dz = wrapDelta(base.z, pz, worldSize), gap = base.r + radius
              if (dx * dx + dz * dz < gap * gap) clear = false
            }
            along.push({ x: px, z: pz, radius })
          }
          if (clear) sites.push({ x, y: (ya + yb + y0) / 3, z, scale, cover, along })
        }
        // The most covered place first; the order they were tried in settles a tie. A second log
        // lies well away from the first, not beside it.
        sites.sort((a, b) => b.cover - a.cover)
        const laid: { x: number; z: number }[] = []
        for (const site of sites) {
          if (want <= 0) break
          let free = true
          for (const other of laid) {
            const dx = wrapDelta(other.x, site.x, worldSize), dz = wrapDelta(other.z, site.z, worldSize)
            if (dx * dx + dz * dz < REDWOOD_LOG_SITE.apart * REDWOOD_LOG_SITE.apart) free = false
          }
          for (const part of site.along) for (const other of lying) {
            const dx = wrapDelta(other.x, part.x, worldSize), dz = wrapDelta(other.z, part.z, worldSize), gap = other.radius + part.radius + 3
            if (dx * dx + dz * dz < gap * gap) free = false
          }
          if (!free) continue
          logs.push(site.x, site.y, site.z, site.scale, SPECIES.redwoodLog)
          laid.push(site)
          for (const part of site.along) {
            lying.push(part)
            grove.register({ x: part.x, z: part.z, radius: part.radius + 1.5, clearance: 0, category: 'tree' })
          }
          want--
        }
      })
      kinds.logs = logs.length / TREE_STRIDE
      // The rings' old stumps, hollow and broken, each where its ring's trees left room for it.
      for (const stump of stumps) logs.push(stump.x, s.heightAt(stump.x, stump.z), stump.z, 1, SPECIES.redwoodStump)
      for (const tree of stood) {
        // The wood's own trees stand off the foot.
        grove.register({ x: tree.x, z: tree.z, radius: tree.foot + 1.5, clearance: 0, category: 'tree' })
        redwoods.push(tree.x, tree.y, tree.z, tree.scale, tree.young ? SPECIES.redwoodYoung : SPECIES.redwood)
      }
      for (const stump of stumps) grove.register({ x: stump.x, z: stump.z, radius: stump.radius + 1, clearance: 0, category: 'tree' })

      // Aspen clones: on water-side banks beside open water or meadow and conifer cover (#1324).
      const atWoodEdge = (clone: KindPatch): boolean => {
        if (!sierraStand) return false
        let wood = false, open = false
        for (const reach of [clone.radius + 6, clone.radius + 15, clone.radius + 25, clone.radius + 40]) {
          for (const dir of DIRS) {
            const px = wrapCoord(clone.x + dir[0] * reach, worldSize), pz = wrapCoord(clone.z + dir[1] * reach, worldSize)
            const py = s.heightAt(px, pz)
            // Open lake or stream water itself provides the sunny canopy break along a bank.
            const overWater = freshwaterLakes.some(fl => {
              const dx = wrapDelta(fl.x, px, worldSize), dz = wrapDelta(fl.z, pz, worldSize)
              return dx * dx + dz * dz < fl.radius * fl.radius && py < fl.elevation + SIERRA_PLANT_HEIGHT
            }) || riverEdgeDistance(data, px, pz, 8) < 8
            if (overWater) { open = true; continue }
            const stand = sierraStand(px, py, pz)
            if (stand >= 0.2) wood = true
            if (stand < 0.1) open = true
          }
        }
        return wood && open
      }
      kinds.clones = kinds.clones.filter(clone => atWoodEdge(clone))
      kinds.tally.clonesAtEdge = kinds.clones.length
      type Stem = { x: number; y: number; z: number; scale: number; site: number }
      /** Stand the stems the clones in kinds.clones hold, at the radius each has now. */
      const standAspens = () => {
        const stems = new SceneryOccupancy(worldSize)
        const tried: Stem[] = []
        for (const tree of aspenCandidates(kinds)) {
          const x = wrapCoord(tree.x, worldSize), z = wrapCoord(tree.z, worldSize)
          const y = s.heightAt(x, z)
          const trunkRadius = tree.scale * SceneryCatalog.tree.radius
          if (!kindSiteClear(x, y, z, trunkRadius, ASPEN_CROWN_RADIUS * tree.scale, 0.88)) continue
          if (stems.overlaps(x, z, trunkRadius, SceneryCatalog.tree.clearance) || grove.overlaps(x, z, trunkRadius, SceneryCatalog.tree.clearance)) continue
          stems.register({ x, z, radius: trunkRadius, clearance: 0, category: 'tree' })
          tried.push({ x, y, z, scale: tree.scale, site: nearest(kinds.clones, x, z) })
        }
        const stemsIn = kinds.clones.map(() => 0)
        for (const tree of tried) stemsIn[tree.site]++
        return { stems, tried, stemsIn }
      }
      let aspen = standAspens()
      kinds.tally.aspenStems = aspen.tried.length
      // The aspen the world has is what its surveyed sites hold between them. No clone stands under
      // CLONE_LEAST_STEMS: the sites that fall short are dropped, and the clones that stay grow to
      // take their stems, so the same ground is planted in fewer, fuller clones.
      const sites: number[] = []
      for (let k = 0; k < aspen.stemsIn.length; k++) if (sites.length < CLONES_MOST && aspen.stemsIn[k] >= CLONE_SITE_STEMS) sites.push(k)
      let budget = 0
      for (const k of sites) budget += aspen.stemsIn[k]
      let staying = sites.filter(k => aspen.stemsIn[k] >= CLONE_LEAST_STEMS)
      // Lakeside clones lose part of their initial disc to open water; let top bank sites
      // (>= CLONE_SITE_STEMS) grow along the shore when fewer than 5 already hit CLONE_LEAST_STEMS.
      if (staying.length < 5) {
        const extra = sites.filter(k => aspen.stemsIn[k] < CLONE_LEAST_STEMS).sort((a, b) => aspen.stemsIn[b] - aspen.stemsIn[a] || a - b)
        for (const k of extra) {
          if (staying.length >= 5) break
          staying.push(k)
        }
      }
      if (!staying.length) {
        // No site holds a clone as surveyed: the fullest grows into one, if its ground has the room.
        let best = -1
        for (let k = 0; k < aspen.stemsIn.length; k++) if (aspen.stemsIn[k] >= 3 && (best < 0 || aspen.stemsIn[k] > aspen.stemsIn[best])) best = k
        staying = best >= 0 ? [best] : []
      }
      budget = Math.max(budget, CLONE_LEAST_STEMS)
      kinds.clones = staying.map(k => kinds.clones[k])
      aspen = standAspens()
      for (let round = 0; round < 5 && kinds.clones.length; round++) {
        const total = aspen.tried.length
        if (total >= budget * 0.97 && !aspen.stemsIn.some(count => count < CLONE_LEAST_STEMS)) break
        // Stems go as the square of the radius. All grow towards the budget; a clone still short of
        // a clone's least grows by what it needs.
        const share = total < budget ? 1 + 0.85 * (Math.sqrt(budget / Math.max(total, 1)) - 1) : 1
        kinds.clones.forEach((clone, k) => {
          const need = aspen.stemsIn[k] < CLONE_LEAST_STEMS ? Math.sqrt((CLONE_LEAST_STEMS + 2) / Math.max(aspen.stemsIn[k], 3)) : 1
          clone.radius = Math.min(CLONE_RADIUS_MOST, clone.radius * Math.min(1.35, Math.max(share, need)))
        })
        aspen = standAspens()
      }
      // A site whose ground could not hold a clone even grown to its widest is no clone.
      const full = new Set<number>()
      aspen.stemsIn.forEach((count, k) => { if (count >= CLONE_LEAST_STEMS) full.add(k) })
      const stems = new SceneryOccupancy(worldSize)
      for (const tree of aspen.tried) {
        if (!full.has(tree.site)) continue
        const trunkRadius = tree.scale * SceneryCatalog.tree.radius
        stems.register({ x: tree.x, z: tree.z, radius: trunkRadius, clearance: 0, category: 'tree' })
        grove.register({ x: tree.x, z: tree.z, radius: trunkRadius, clearance: 0, category: 'tree' })
        aspens.push(tree.x, tree.y, tree.z, tree.scale, SPECIES.aspen)
      }
      kinds.clones = kinds.clones.filter((c, k) => { c.forced = false; c.trees = aspen.stemsIn[k]; return full.has(k) })

      // Pine parks: pines far apart on open grass, 15 to 40 to a park.
      type Parked = { x: number; y: number; z: number; scale: number; crown: number; site: number }
      /**
       * Stand park pines beside those in `kept`: every park's, or those of the parks in `only`, each
       * park taking at most `most`. Returns all that stand and how many each park gained.
       */
      const standPines = (kept: readonly Parked[], only: ReadonlySet<number> | undefined, most: number) => {
        const parked = kept.slice()
        const inPark = kinds.parks.map(() => 0)
        for (const tree of pineCandidates(kinds, only && [...only].map(k => kinds.parks[k]))) {
          const x = wrapCoord(tree.x, worldSize), z = wrapCoord(tree.z, worldSize)
          const site = nearest(kinds.parks, x, z)
          if ((only && !only.has(site)) || inPark[site] >= most) continue
          const crown = PINE_CROWN_RADIUS * tree.scale
          let tight = false
          for (const other of parked) {
            const dx = wrapDelta(other.x, x, worldSize), dz = wrapDelta(other.z, z, worldSize), gap = PINE_GAP * (other.crown + crown)
            if (dx * dx + dz * dz < gap * gap) { tight = true; break }
          }
          if (tight) continue
          const y = s.heightAt(x, z)
          const trunkRadius = tree.scale * SceneryCatalog.tree.radius
          if (!kindSiteClear(x, y, z, trunkRadius, crown, 0.84)) continue
          if (stems.overlaps(x, z, trunkRadius, SceneryCatalog.tree.clearance) || grove.overlaps(x, z, trunkRadius, SceneryCatalog.tree.clearance)) continue
          parked.push({ x, y, z, scale: tree.scale, crown, site })
          inPark[site]++
        }
        return { parked, inPark }
      }
      const surveyed = standPines([], undefined, PARK_MOST_PINES)
      const inPark = surveyed.inPark
      const parks = new Set<number>()
      for (let k = 0; k < inPark.length; k++) if (parks.size < PARKS_MOST && inPark[k] >= PARK_LEAST_PINES) parks.add(k)
      if (!parks.size) {
        let best = -1
        for (let k = 0; k < inPark.length; k++) if (inPark[k] >= 4 && (best < 0 || inPark[k] > inPark[best])) best = k
        if (best >= 0) parks.add(best)
      }
      // The small parks are merged: the fullest of them grow to PARK_MERGED_LEAST or more, taking
      // the pines of the rest, which are given up. A park at PARK_SMALL_UNDER or over stays as surveyed.
      const small = [...parks].filter(k => inPark[k] < PARK_SMALL_UNDER).sort((a, b) => inPark[b] - inPark[a] || a - b)
      let parked = surveyed.parked.filter(tree => parks.has(tree.site))
      if (small.length) {
        let pinesInSmall = 0
        for (const k of small) pinesInSmall += inPark[k]
        const merged = Math.min(small.length, Math.max(1, Math.floor(pinesInSmall / PARK_MERGED_LEAST)))
        const growing = new Set(small.slice(0, merged))
        const each = Math.min(PARK_MOST_PINES, Math.max(PARK_MERGED_LEAST, Math.ceil(pinesInSmall / merged)))
        for (const k of small) if (!growing.has(k)) parks.delete(k)
        const settled = parked.filter(tree => parks.has(tree.site) && !growing.has(tree.site))
        for (let round = 0; round < 7; round++) {
          const grown = standPines(settled, growing, each)
          parked = grown.parked
          let short = false
          for (const k of growing) {
            inPark[k] = grown.inPark[k]
            if (inPark[k] >= PARK_MERGED_LEAST || kinds.parks[k].radius >= PARK_RADIUS_MOST) continue
            short = true
            kinds.parks[k].radius = Math.min(PARK_RADIUS_MOST, kinds.parks[k].radius * Math.min(1.4, Math.max(1.08, Math.sqrt((each + 2) / Math.max(inPark[k], 4)))))
          }
          if (!short) break
        }
        // A park grown to its widest and still short has the pines its ground holds (the report shows it).
        parked = parked.filter(tree => parks.has(tree.site))
      }
      for (const tree of parked) {
        grove.register({ x: tree.x, z: tree.z, radius: tree.scale * SceneryCatalog.tree.radius, clearance: 0, category: 'tree' })
        parkGap.register({ x: tree.x, z: tree.z, radius: PINE_GAP * tree.crown, clearance: 0, category: 'tree' })
        pines.push(tree.x, tree.y, tree.z, tree.scale, SPECIES.alpinePine)
      }
      const pinesIn = kinds.parks.map(() => 0)
      for (const tree of parked) pinesIn[tree.site]++
      kinds.parks = kinds.parks.filter((p, k) => { p.forced = pinesIn[k] < PARK_LEAST_PINES; p.trees = pinesIn[k]; return parks.has(k) })

      // Fir and hemlock woods: the wood is gathered. FIR_WOODS woods stand on the best ground for one,
      // clear of the groves and parks, each sized to plant as much ground as the redwood forest; the
      // scattered copses are worn back at their thin edges to pay for them.
      if (sierraStand) {
        const forest = kinds.groves.find(g => g.forest)
        const woodRadius = FIR_WOOD_RADIUS * Math.sqrt(Math.min(1.4, Math.max(0.6, (forest?.trees ?? FOREST_LEAST_TREES) / FOREST_LEAST_TREES)))
        const across = kinds.n, step = worldSize / across
        const cellX = (c: number) => -half + ((c % across) + 0.5) * step, cellZ = (c: number) => -half + (Math.floor(c / across) + 0.5) * step
        const within = (x: number, z: number, patch: KindPatch, r: number) => {
          const dx = wrapDelta(patch.x, x, worldSize), dz = wrapDelta(patch.z, z, worldSize)
          return dx * dx + dz * dz < r * r
        }
        for (let k = 0; k < FIR_WOODS; k++) {
          let best = -1, bestScore = 0.05
          for (let c = 0; c < kinds.wood.length; c++) {
            if (kinds.wood[c] <= bestScore) continue
            const x = cellX(c), z = cellZ(c)
            if (kinds.groves.some(p => within(x, z, p, (p.radius + woodRadius) * 0.8))) continue
            if (kinds.parks.some(p => within(x, z, p, p.radius + woodRadius * 0.7))) continue
            // Apart from each other, so the two are two woods and not one.
            if (kinds.woods.some(p => within(x, z, p, woodRadius * 2.8))) continue
            best = c; bestScore = kinds.wood[c]
          }
          if (best < 0) break
          kinds.woods.push({ x: cellX(best), z: cellZ(best), radius: woodRadius, score: bestScore })
        }
        if (kinds.woods.length) {
          // How far to wear the copses back: over the survey's cells, the ground the wood is expected
          // to plant with its woods and worn copses equals what the copses planted alone. Ground
          // planted saturates with density (crowns overlap), by 1 - 1 / (1 + d + d * d / 2).
          const count = across * across
          const stand0 = new Float32Array(count), fir = new Float32Array(count), wood = new Float32Array(count), rest = new Float32Array(count)
          const planted = (density: number) => { const d = 1.7 * density * cover; return 1 - 1 / (1 + d + 0.5 * d * d) }
          let before = 0
          for (let c = 0; c < count; c++) {
            const x = cellX(c), z = cellZ(c), y = s.heightAt(x, z)
            if (y < SIERRA_PLANT_HEIGHT || y > treeLine) continue
            forestKindWeights(kinds, x, z, tw)
            stand0[c] = sierraStand(x, y, z); fir[c] = tw.fir; wood[c] = tw.wood
            rest[c] = (1 - tw.redwood) * (1 - tw.aspen) * (1 - tw.pine)
            before += planted(stand0[c] * fir[c] * rest[c])
          }
          const after = (erode: number) => {
            let sum = 0
            for (let c = 0; c < count; c++) {
              if (!(rest[c] > 0)) continue
              tw.redwood = 0; tw.aspen = 0; tw.pine = 0; tw.fir = fir[c]; tw.wood = wood[c]
              sum += planted(firStand(stand0[c], tw, erode) * rest[c])
            }
            return sum
          }
          if (after(0) > before) {
            let lo = 0, hi = 0.8
            for (let round = 0; round < 12; round++) {
              const mid = (lo + hi) * 0.5
              if (after(mid) > before) lo = mid; else hi = mid
            }
            // To a 512th, so a last-bit difference in the sums cannot move a tree.
            kinds.firErode = Math.round((lo + hi) * 0.5 * 512) / 512
          }
        }
      }
    }
    /** Whether a point is near enough a fir wood for the wood to plant it. */
    const nearWood = (x: number, z: number): boolean => {
      if (!kinds) return false
      for (const wood of kinds.woods) {
        const dx = wrapDelta(wood.x, x, worldSize), dz = wrapDelta(wood.z, z, worldSize), far = wood.radius * 1.8
        if (dx * dx + dz * dz < far * far) return true
      }
      return false
    }
    const woodMax = FIR_WOOD_STAND * FIR_PULL_MOST * cover
    for (let row = firstRow; row < endRow && out.length < MAX_TREES * TREE_STRIDE; row++) {
      // The new shore firs take only remaining slots after ordinary v4 trees are seated.
      const headland = row === cells
      if (headland) plantedShoreSlot = -1
      const surveyedShore = row < 0 ? shoreSites : headland ? headlandFirs : undefined
      const cz = row < 0 ? cells : row
      const columns = surveyedShore?.length ?? cells
      for (let cx = 0; cx < columns; cx++) {
        const site = surveyedShore?.[cx]
        if (site?.slot === plantedShoreSlot) continue
        const h = hash2(cx, cz, seed)
        const x = site?.x ?? (-half + (cx + 0.15 + 0.7 * unit(h)) * spacing)
        const z = site?.z ?? (-half + (cz + 0.15 + 0.7 * unit(h >>> 10)) * spacing)
        // Give the island's dry core to the two surveyed tree slots.
        if (glacial && !site && sierraIsletFootprint(x, z, frame)) continue
        const siteCrown = site ? (site.tree ? ALPINE_CROWN_RADIUS : SIERRA_WILLOW_RADIUS) * site.scale : 0
        // Nothing perches on the lakeside buttress's face or prow crest (revision 1; frame.buttress is null at 0).
        if (glacial && !sierraButtressClear(x, z, Math.max(siteCrown, 4), frame)) continue
        if (site && !multiLake && !sierraShorePlantClear(x, z, siteCrown, frame)) continue
        // The glacial valley and multi-lake Alpine sphere continue through the wrap, beyond the old island radius.
        if (!glacial && !multiLake && x * x + z * z > reachSq) continue
        // Check stateless roll/pick gates before heightAt, monument, cavern, cave, and archPier
        // tests: rejects ~64% of Volcanic and ~44% of Desert cells with zero RNG state change.
        const roll = unit(h >>> 20)
        const h2 = hash2(cx, cz, seed + 1)
        const pick = unit(h2 >>> 10)
        if (glacial && !site && roll >= standMax && pick >= willowMax) continue
        if (!isAlpine) {
          if (isDesert) {
            if (roll >= desertPalmRoll && pick >= desertCactusPick) continue
          } else {
            if (roll >= volcRiverRoll && pick >= volcSnagPick) continue
          }
        }
        const y = s.heightAt(x, z)
        if (y < (sierra ? SIERRA_PLANT_HEIGHT : MIN_PLANT_HEIGHT)) continue
        let yFactor = 0
        let stand = 0, bank = 0
        let zoneSite: SierraZoneSite | undefined
        if (sierraStand) {
          if (y > treeLine) continue
          stand = sierraStand(x, y, z)
          bank = multiLake ? freshwaterBankCover(data, x, y, z) : sierraBankCover(x, y, z, frame)
          kw.redwood = 0; kw.aspen = 0; kw.pine = 0; kw.fir = 1; kw.wood = 0
          // Startup: a roll the wood at its thickest fails needs no survey of kinds, here or in a gathered wood.
          if (kinds && !site && (roll < stand * FIR_PULL_MOST * cover || pick < SIERRA_BANK_WILLOW_CHANCE * bank * stand * cover || (roll < woodMax && nearWood(x, z)))) {
            // The kind of forest (#1044): groves, clones and parks plant their own trees, so the wood's
            // lattice gives way inside them; the wood itself thickens on north faces and higher ground,
            // and is gathered into its woods, the copses between worn back to pay for them.
            forestKindWeights(kinds, x, z, kw)
            stand = firStand(stand, kw, kinds.firErode)
          }
          // Above the valley floor, the band (by height, aspect and shelter) sets density.
          if (zoned && !site && y > zoneFloor) {
            // Startup (#762): where the ground is too low to reach the subalpine band even on a shaded slope at the
            // noise's top, the band can only thin the grove's stand (valley and montane densities are at most 1), so
            // a roll the plain stand already fails needs no survey. Exact: the same trees as surveying first.
            if (y < lowBandTop && roll >= stand * cover && pick >= SIERRA_BANK_WILLOW_CHANCE * bank * stand * cover) continue
            zoneSite = sierraZoneSite((qx, qz) => s.heightAt(qx, qz), x, y, z, top, maskSeed)
            stand = sierraZoneStand(stand, zoneSite, x, z, maskSeed)
          }
          if (!site && roll >= stand * cover && pick >= SIERRA_BANK_WILLOW_CHANCE * bank * stand * cover) continue
        } else if (ascent) {
          if (y > treeLine || roll >= cover) continue
        } else if (isAlpine) {
          if (y > treeLine) continue
          yFactor = smoothstep(treeLine, treeLineLow, y)
          // chance is bounded by yFactor and 0.07 * (1 - chance) <= 0.07, so skip obstacle + fbm checks when neither roll can pass.
          if (roll >= yFactor && pick >= 0.07) continue
        } else if (!isDesert) {
          if (roll >= volcRiverRoll && !(y < treeLine && pick < volcSnagPick)) continue
        }
        if (monument) {
          let mdx = x - monument.x
          if (mdx > half) mdx -= worldSize; else if (mdx < -half) mdx += worldSize
          let mdz = z - monument.z
          if (mdz > half) mdz -= worldSize; else if (mdz < -half) mdz += worldSize
          if (mdx * mdx + mdz * mdz < (site ? (Math.sqrt(monR2) + siteCrown) ** 2 : monR2)) continue
        }
        if (nearCavern(data, x, z, CAVERN_PLANT_CLEAR + siteCrown)) continue
        if (caves.length) {
          let inCave = false
          for (let ci = 0; ci < caves.length; ci++) {
            const c = caves[ci]
            let cdx = x - c.x
            if (cdx > half) cdx -= worldSize; else if (cdx < -half) cdx += worldSize
            let cdz = z - c.z
            if (cdz > half) cdz -= worldSize; else if (cdz < -half) cdz += worldSize
            if (cdx * cdx + cdz * cdz < (site ? (Math.sqrt(c.r2) + siteCrown) ** 2 : c.r2)) { inCave = true; break }
          }
          if (inCave) continue
        }
        if (archPiers.length) {
          let inPier = false
          for (let pi = 0; pi < archPiers.length; pi++) {
            const pier = archPiers[pi]
            let adx = x - pier.x
            if (adx > half) adx -= worldSize; else if (adx < -half) adx += worldSize
            let adz = z - pier.z
            if (adz > half) adz -= worldSize; else if (adz < -half) adz += worldSize
            if (adx * adx + adz * adz < (site ? (Math.sqrt(pier.pr2) + siteCrown) ** 2 : pier.pr2)) { inPier = true; break }
          }
          if (inPier) continue
        }

        // Decide what would grow here before the costlier clearance checks.
        let species = -1
        let minNormal = 0.86
        let respectVolcanic = true
        let riverKnown = false
        let riverDist = Infinity
        let scale = 0.6 + unit(h2)
        if (site) {
          species = site.species ?? (headland ? SPECIES.alpineFir : site.tree ? SPECIES.alpineKrum : SPECIES.bush)
          if (species === SPECIES.bush && hideWillow) continue
          scale = site.scale
          minNormal = 0.80
          respectVolcanic = site.tree || bank < 0.20
        } else if (sierra) {
          const stunted = y > 275 || Math.hypot(x + 41, z + 305) < 15
          const growth = 0.66 + 0.92 * unit(h2) ** 1.4
          if (!hideWillow && pick < SIERRA_BANK_WILLOW_CHANCE * bank * stand * cover) {
            species = SPECIES.bush
            scale = growth * 0.82
          } else {
            if (roll >= stand * cover) continue
            if (zoned) {
              // Species and size by band (sierraForest.ts SIERRA_ZONE_TREES); the valley floor is the old growth.
              const tree = sierraZoneTree(zoneSite ?? { point: { elevation: 0, zone: 'valley', within: 0 }, shelter: 0, slope: 0 }, pick, growth)
              if (!tree) continue
              species = SIERRA_TREE_SPECIES[tree.kind]
              scale = tree.scale
              if (kinds) {
                // A Sierra pine among the firs and hemlocks, as the wood has always been drawn, now
                // decided here: one tall fir in four and half the grown hemlocks.
                const hp = hash2(cx, cz, seed + 2)
                // Not in a park or beside one: there the pines stand apart on grass.
                if ((species === SPECIES.alpineFir ? scale > 1.05 && (hp & 3) === 0
                  : species === SPECIES.alpineHemlock && scale >= 0.5 && ((hp >>> 2) & 1) === 1)
                  && kw.pine <= 0 && !parkGap.overlaps(x, z, PINE_GAP * PINE_CROWN_RADIUS * scale, 0)) species = SPECIES.alpinePine
              }
            } else {
              species = stunted ? SPECIES.alpineKrum : pick < 0.57 ? SPECIES.alpineFir : SPECIES.alpineHemlock
              scale = growth * (y > 275 ? 0.78 : 1.04)
            }
          }
          minNormal = y > 275 ? 0.76 : 0.80
          // Zoned: the band sets how steep a root may stand (krummholz clings to ledges near the limit).
          if (zoned && zoneSite) minNormal = sierraZoneTree(zoneSite, 0, 1)?.minUp ?? minNormal
          // Shore plants can anchor between the stones of the moraine.
          respectVolcanic = bank < 0.20
        } else if (ascent) {
          const habitat = alpineCanopyHabitat(s, x, y, z, maskSeed, treeLine)
          if (roll >= habitat.chance * cover) continue
          species = habitat.stunted ? SPECIES.alpineKrum : pick < 0.55 ? SPECIES.alpineFir : SPECIES.alpineHemlock
          scale = habitat.growth * (0.62 + 1.1 * unit(h2) ** 1.55)
          minNormal = 0.81
        } else if (isAlpine) {
          // Woods and clearings, with stragglers thinning toward the edge of each wood.
          const m = fbm(x * 0.0035, z * 0.0035, maskSeed, 2)
          const chance = smoothstep(edge0, edge0 + 0.22, m) * yFactor
          if (roll < chance) {
            // Low ground by the coast grows broadleaf trees among the conifers.
            const lowland = y < 28 && pick < 0.75 && nearSea(s, x, z, 110)
            species = lowland ? SPECIES.broadleaf : SPECIES.conifer
          } else if (pick < 0.07 * (1 - chance)) {
            species = SPECIES.bush
            minNormal = 0.8
          } else continue
        } else if (isDesert) {
          let oasis = false
          if (lake !== null && y > lakeSurfacePad) {
            let ldx = x - lake.x; if (ldx > half) ldx -= worldSize; else if (ldx < -half) ldx += worldSize
            let ldz = z - lake.z; if (ldz > half) ldz -= worldSize; else if (ldz < -half) ldz += worldSize
            oasis = ldx * ldx + ldz * ldz < lakeOasisR2
          }
          if (oasis) {
            if (roll >= desertOasisRoll) continue
            species = SPECIES.palm
          } else {
            if (y > treeLine) continue
            // Palms come in clumps along the shore; cacti dot the plains. Defer clump fbm behind cheap gates.
            if (y < 22 && roll < desertPalmRoll && fbm(x * 0.012, z * 0.012, maskSeed, 2) > 0.05 && nearSea(s, x, z, 60)) species = SPECIES.palm
            else if (pick < desertCactusPick && pick < desertCactusPick * desertCactusShare(data, x, z, half, invCell)) species = SPECIES.cactus
            else continue
          }
        } else {
          // Volcanic: crystals by the lava, dead trunks scattered on the plains.
          riverDist = riverEdgeDistance(data, x, z, 20)
          riverKnown = true
          if (riverDist < 3) continue
          if (riverDist < 18 && roll < volcRiverRoll) {
            species = SPECIES.crystal
            respectVolcanic = false
            minNormal = 0.8
          } else if (y < 14 && roll < volcShoreRoll && nearSea(s, x, z, 36)) {
            species = SPECIES.crystal
            minNormal = 0.8
          } else if (y < treeLine && pick < volcSnagPick) {
            species = SPECIES.snag
          } else continue
        }

        if (kinds && (species === SPECIES.alpineFir || species === SPECIES.alpineHemlock || species === SPECIES.alpinePine)) {
          // Bank trees, decided here and not when drawn: aspen, cottonwood or a willow on the low bank.
          const riparian = plantedBankKind(data, s, x, y, z, hash2(cx, cz, seed + 3) ^ (headland ? 0x5bd1e995 : 0), riverEdgeDistance(data, x, z, 26))
          if (riparian) species = BANK_SPECIES[riparian]
        }
        if (s.normalAt(x, z, n).y < minNormal) continue
        const i = Math.round((z + half) * invCell) * data.resolution + Math.round((x + half) * invCell)
        if (data.roadDist[i] < ROAD_CLEARANCE) continue
        if (respectVolcanic && data.volcanic[i] > 0.75) continue
        if (species !== SPECIES.crystal && !permitsRoot(s, x, z)) continue
        if (lake && y < lakeSurfacePad) {
          let ldx = x - lake.x; if (ldx > half) ldx -= worldSize; else if (ldx < -half) ldx += worldSize
          let ldz = z - lake.z; if (ldz > half) ldz -= worldSize; else if (ldz < -half) ldz += worldSize
          if (ldx * ldx + ldz * ldz < lakeEdgeR2) continue
        }
        let clear = true
        for (let si = 0; si < spawns.length; si++) {
          const p = spawns[si]
          let dx = x - p.x
          if (dx > half) dx -= worldSize; else if (dx < -half) dx += worldSize
          let dz = z - p.z
          if (dz > half) dz -= worldSize; else if (dz < -half) dz += worldSize
          if (dx * dx + dz * dz < padR2) { clear = false; break }
        }
        if (!clear) continue
        if (!multiLake) {
          for (let pi = 0; pi < pools.length; pi++) {
            const p = pools[pi]
            let dx = x - p.x; if (dx > half) dx -= worldSize; else if (dx < -half) dx += worldSize
            let dz = z - p.z; if (dz > half) dz -= worldSize; else if (dz < -half) dz += worldSize
            if (dx * dx + dz * dz < p.r2) { clear = false; break }
          }
          if (!clear) continue
        }
        // riverEdgeDistance(..., 6) >= riverEdgeDistance(..., 20) always, so riverDist >= 4 skips the second scan bit-exactly.
        if (species !== SPECIES.crystal && (!riverKnown || riverDist < 4) && riverEdgeDistance(data, x, z, 6) < 4) continue
        if (ascent || sierra) {
          const radius = scale * (sierra && species === SPECIES.bush ? SIERRA_WILLOW_RADIUS : ALPINE_CROWN_RADIUS)
          if (glacial && !site && !sierraWildlifeClear(x, z, radius, frame)) continue
          const dryFoot = sierra ? Math.max(1.2, scale * 1.1) : radius + 2
          if (!alpineCanopyClear(data, x, z, radius, sierra)) continue
          if (multiLake) {
            // Multi-lake freshwater worlds (#762): check dry root clearance relative to every lake's
            // actual surface elevation (`body.elevation`), allowing shoreline cove trees on dry banks
            // inside `lake.radius` while rejecting every submerged or wet-root trunk.
            let wetLake = false
            for (let li = 0; li < freshwaterLakes.length; li++) {
              const fl = freshwaterLakes[li]
              let ldx = x - fl.x; if (ldx > half) ldx -= worldSize; else if (ldx < -half) ldx += worldSize
              let ldz = z - fl.z; if (ldz > half) ldz -= worldSize; else if (ldz < -half) ldz += worldSize
              const reachLake = fl.radius + dryFoot + 1
              if (ldx * ldx + ldz * ldz >= reachLake * reachLake) continue
              if (y < fl.elevation + SIERRA_PLANT_HEIGHT || nearSea(s, x, z, dryFoot, fl.elevation + SIERRA_ROOT_DRY_HEIGHT)) {
                wetLake = true
                break
              }
            }
            if (wetLake) continue
          } else {
            if (nearSea(s, x, z, dryFoot, sierra ? SIERRA_ROOT_DRY_HEIGHT : 0.5)) continue
            if (ascentPools.some(p => {
              if (!p) return false
              let pdx = x - p.x; if (pdx > half) pdx -= worldSize; else if (pdx < -half) pdx += worldSize
              let pdz = z - p.z; if (pdz > half) pdz -= worldSize; else if (pdz < -half) pdz += worldSize
              return Math.hypot(pdx, pdz) < p.radius + radius + 4
            })) continue
            if (pools.some(p => {
              let pdx = x - p.x; if (pdx > half) pdx -= worldSize; else if (pdx < -half) pdx += worldSize
              let pdz = z - p.z; if (pdz > half) pdz -= worldSize; else if (pdz < -half) pdz += worldSize
              return Math.hypot(pdx, pdz) < Math.sqrt(p.r2) + radius
            })) continue
          }
          if (riverEdgeDistance(data, x, z, radius + 4) < radius + 4) continue
          if (spawns.some(p => {
            let sdx = x - p.x; if (sdx > half) sdx -= worldSize; else if (sdx < -half) sdx += worldSize
            let sdz = z - p.z; if (sdz > half) sdz -= worldSize; else if (sdz < -half) sdz += worldSize
            return Math.hypot(sdx, sdz) < padClear + radius
          })) continue
        }
        const trunkRadius = scale * SceneryCatalog.tree.radius
        if (occupancy.overlaps(x, z, site ? siteCrown : trunkRadius, SceneryCatalog.tree.clearance)) continue
        // A tall tree in the shelter's sight line hides it; low krummholz and shrubs do not.
        if (species !== SPECIES.alpineKrum && species !== SPECIES.bush && inShelterSight(x, z, Math.max(siteCrown, ALPINE_CROWN_RADIUS))) continue
        if (grove) {
          const rootRadius = headland ? 3.2 : site ? Math.max(1.2, scale * 1.1) : trunkRadius
          if (grove.overlaps(x, z, rootRadius, SceneryCatalog.tree.clearance)) continue
          grove.register({ x, z, radius: trunkRadius, clearance: 0, category: 'tree' })
        }
        out.push(x, y, z, scale, species)
        if (site) plantedShoreSlot = site.slot
        if (out.length >= MAX_TREES * TREE_STRIDE) break
      }
    }
    // The clones' and groves' trees follow the wood's in the array.
    for (let i = 0; i < aspens.length && out.length < MAX_TREES * TREE_STRIDE; i++) out.push(aspens[i])
    for (let i = 0; i < pines.length && out.length < MAX_TREES * TREE_STRIDE; i++) out.push(pines[i])
    for (let i = 0; i < redwoods.length && out.length < MAX_TREES * TREE_STRIDE; i++) out.push(redwoods[i])
    for (let i = 0; i < logs.length && out.length < MAX_TREES * TREE_STRIDE; i++) out.push(logs[i])
    if (out.length && data.settings.alpineRelief === 2 && alpineLandscapeEnabled(data)) {
      target.treeOriginalSlots = compactAlpineGroves(out, worldSize, L.islandRadius, seed)
    }
    // #917: take trees off cliff faces after everything else is settled. Each tree's look and stem
    // come from a hash of its slot, and grove selection ranks by slot, so the survivors keep the
    // slot they had before the cull: every other tree stays exactly as it was.
    const slots = target.treeOriginalSlots
    const finished = target === data ? undefined : new HeightSampler(target)
    const finishedAt = finished ? (px: number, pz: number) => finished.heightAt(px, pz) : undefined
    const cellIdx = (px: number, pz: number) => {
      const ix = Math.max(0, Math.min(target.resolution - 1, Math.round((wrapCoord(px, worldSize) + half) * invCell)))
      const iz = Math.max(0, Math.min(target.resolution - 1, Math.round((wrapCoord(pz, worldSize) + half) * invCell)))
      return iz * target.resolution + ix
    }
    const onNewRoad = (px: number, pz: number, scale: number, sp: number): boolean => {
      if (sp === SPECIES.redwoodLog) {
        const dir = LOG_HEADINGS[logHeading(px, pz, target.seed)]
        const halfLen = REDWOOD_LOG.half * scale
        for (let t = -1; t <= 1; t += 0.25) {
          const lx = wrapCoord(px + dir[0] * halfLen * t, worldSize), lz = wrapCoord(pz + dir[1] * halfLen * t, worldSize)
          const ci = cellIdx(lx, lz)
          const r = (t < -0.7 ? REDWOOD_LOG.rootRadius : REDWOOD_LOG.radius) * scale
          if (target.roadDist[ci] < data.roadDist[ci] - 1e-4 && target.roadDist[ci] < ROAD_CLEARANCE + r + 2) return true
        }
        return false
      }
      const ci = cellIdx(px, pz)
      if (target.roadDist[ci] >= data.roadDist[ci] - 1e-4) return false
      if (sp === SPECIES.redwood) {
        const foot = REDWOOD_FLARE_RADIUS * scale
        if (target.roadDist[ci] < ROAD_FLAT_HALF + foot + SceneryCatalog.tree.clearance) return true
        for (const road of target.roads) {
          const clear = Math.max(road.width * 0.5 + 4, ROAD_FLAT_HALF) + foot
          if (distanceToPolylineCapped(road.points, road.closed, px, pz, clear) < clear) return true
        }
        return false
      }
      if (sp === SPECIES.redwoodYoung) return target.roadDist[ci] < ROAD_CLEARANCE + REDWOOD_YOUNG_FOOT_RADIUS * scale + 2
      if (sp === SPECIES.redwoodStump) return target.roadDist[ci] < ROAD_CLEARANCE + STUMP_RADIUS + 2
      if (sp === SPECIES.aspen || sp === SPECIES.alpinePine) return target.roadDist[ci] < ROAD_CLEARANCE + scale * SceneryCatalog.tree.radius + 2
      return target.roadDist[ci] < Math.max(ROAD_CLEARANCE, ROAD_FLAT_HALF + scale * SceneryCatalog.tree.radius + SceneryCatalog.tree.clearance)
    }
    const planned = new Float32Array(out)
    let kept = 0
    const keptSlots = new Uint16Array(out.length / TREE_STRIDE)
    for (let i = 0, at = 0; at < out.length; i++, at += TREE_STRIDE) {
      if (onCliffFace(groundAt, out[at], out[at + 1], out[at + 2])) continue
      // The original planting ground predates the shelves. Cull on the finished map after
      // assigning slots so trees elsewhere keep their position and species.
      if (target.graniteShelfClear) {
        const i = Math.round((out[at] + half) * invCell), j = Math.round((out[at + 2] + half) * invCell)
        if (target.graniteShelfClear[j * target.resolution + i]) continue
      }
      if (finished) {
        const x = out[at], z = out[at + 2], scale = out[at + 3], sp = out[at + 4]
        if (nearCavern(target, planned[at], planned[at + 2], CAVERN_REACH)) continue
        if (onNewRoad(x, z, scale, sp)) continue
        // Sampling at rounded Float32 coordinates moves even trees on unchanged ground.
        // Apply only the terrain change, preserving the original offset of fallen logs.
        const dy = finished.heightAt(x, z) - groundAt(x, z)
        out[at + 1] += dy
        planned[at + 1] = out[at + 1]
        if (Math.abs(dy) > 0.1 && (sp === SPECIES.redwood || sp === SPECIES.redwoodYoung || sp === SPECIES.redwoodStump) && finished.normalAt(x, z, n).y < 0.9) continue
        if (onCliffFace(finishedAt!, x, out[at + 1], z)) continue
      }
      const to = kept * TREE_STRIDE
      if (to !== at) for (let k = 0; k < TREE_STRIDE; k++) out[to + k] = out[at + k]
      keptSlots[kept++] = slots ? slots[i] : i
    }
    if (kept * TREE_STRIDE < out.length) {
      // Planners that keep rocks, boulders, caves and animals clear of trees read the plan, so
      // nothing solid moves on a world made before the cull (forestOccupancy, outcropRecipes).
      target.treePlan = planned
      out.length = kept * TREE_STRIDE
      target.treeOriginalSlots = keptSlots.slice(0, kept)
    }
    target.trees = new Float32Array(out)
  },
}
