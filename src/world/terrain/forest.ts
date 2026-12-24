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
import { nearCavern } from './caves/cavernLayout'
import { SPAWN_BLEND_RADIUS, type TerrainData, type TerrainPass } from './generate'
import { archPierPositions } from './archLayout'
import { structuralOccupancy, SceneryOccupancy } from './sceneryOccupancy'
import { SceneryCatalog } from './sceneryCatalog'
import { fbm, hash2, lerp, smoothstep, subSeed } from './noise'
import { alpineAscentActive, alpineLandscapeEnabled, alpineValleyActive } from './alpineValley'
import { ALPINE_CANOPY_SPACING, ALPINE_CROWN_RADIUS, alpineCanopyClear, alpineCanopyHabitat, alpineCanopyLine, alpineFloorTerrain, type AlpineForestFloor } from './alpineCanopy'
import { distanceToPolylineCapped } from './raster'
import { PAD_VEGETATION_CLEAR, ROAD_FLAT_HALF } from './roadConstants'
import { HeightSampler } from './sampler'
import { alpineRevision, KIND_ALPINE, KIND_DESERT } from './settings'

import { ZONE_ASPECT, ZONE_BANDS, zoneTop } from './elevationZones'
import {
  SIERRA_BANK_WILLOW_CHANCE, SIERRA_PLANT_HEIGHT, SIERRA_ROOT_DRY_HEIGHT, SIERRA_STAND_MAX,
  SIERRA_TREE_LINE, SIERRA_WILLOW_RADIUS, freshwaterBankCover, freshwaterLakesOf, isMultiLakeWorld,
  sierraBankCover, sierraButtressClear, sierraForestActive, sierraHeadlandFirSites,
  sierraIsletFootprint, sierraIsletGroveSites, sierraMultiLakeShoreSites, sierraMultiLakeStandField,
  sierraPad, sierraShorePlantClear, sierraShorePlantSites, sierraStandField, sierraWildlifeClear,
  sierraZoneSite, sierraZoneStand, sierraZoneTree, sierraZoneTreeCeiling, type SierraTreeKind, type SierraZoneSite,
} from './forestLayout'
import { isFreshwaterWorld, usesGlacialBasinPasses } from './worldTraits'
import { sierraBasinFrame } from './glacialBasinFrame'
import { sierraBankThicketSites } from './glacialShore'
import { spaceBaseDiscs } from '../architecture/baseFootprint'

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
} as const
export const SPECIES_COUNT = Object.keys(SPECIES).length
/** The zoned Sierra forest's tree kinds (sierraForest.ts SIERRA_ZONE_TREES) as species. */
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
 * A renderer-side view of existing stands. Influence discs live in a separate index
 * from solid scenery occupancy. Lazy samples are shared by all cover layers.
 */
export function alpineForestFloorSampler(sampler: HeightSampler) {
  const data = sampler.data
  const sierra = sierraForestActive(data)
  if (!alpineLandscapeEnabled(data) || (!data.trees.length && !sierra)) return undefined
  const trees = new SceneryOccupancy(data.size)
  for (let i = 0; i < data.trees.length; i += TREE_STRIDE) {
    const species = data.trees[i + 4]
    if (species !== SPECIES.conifer && species !== SPECIES.broadleaf && species < SPECIES.alpineFir) continue
    const radius = data.trees[i + 3] * (species >= SPECIES.alpineFir ? ALPINE_CROWN_RADIUS : 3.3)
    trees.register({ x: data.trees[i], z: data.trees[i + 2], radius, clearance: 10, category: 'crown' })
  }
  const cells = Math.max(1, Math.round(data.size / 8))
  const spacing = data.size / cells
  const half = data.size * 0.5
  const line = sierra ? SIERRA_TREE_LINE : alpineCanopyLine(data)
  const normal = { x: 0, y: 0, z: 0 }
  const cache = new Map<number, AlpineForestFloor>()

  function at(ix: number, iz: number): AlpineForestFloor {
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
    const result = { shelter: 0, root: 0, meadow: 0, soil: 0, dry: 0 }
    alpineFloorTerrain(sampler, x, z, rock, sampler.normalAt(x, z, normal).y, line, 1 - open, 1 - rootOpen, result)
    if (cache.size >= 4096) cache.clear()
    cache.set(key, result)
    return result
  }

  return (x: number, z: number, out: AlpineForestFloor): void => {
    if (!Number.isFinite(x) || !Number.isFinite(z)) {
      out.shelter = 0; out.root = 0; out.dry = 0; out.meadow = 0; out.soil = 0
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
  }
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
  const rivers = data.lava.rivers
  for (let i = 0; i < rivers.length; i++) {
    const r = rivers[i]
    const b = r.bounds
    if (x < b.minX - within || x > b.maxX + within || z < b.minZ - within || z > b.maxZ + within) continue
    const halfW = r.width * 0.5
    const cap = (best < within ? best : within) + halfW
    const d = distanceToPolylineCapped(r.points, false, x, z, cap) - halfW
    if (d < best) best = d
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

export const forestPass: TerrainPass = {
  name: 'forest',
  run(data) {
    if (data.treeOriginalSlots) delete data.treeOriginalSlots
    if (data.treePlan) delete data.treePlan
    const cover = data.settings.treeCover
    // Airless Moon (look 7, #478) and barren Mars (look 9, #485): never spawn trees or land flora.
    const look = Math.round(data.settings.look)
    const ascent = alpineAscentActive(data)
    const sierra = sierraForestActive(data)
    if ((!ascent && alpineValleyActive(data)) || !(cover > 0) || look === 7 || look === 9) { data.trees = new Float32Array(0); return }
    const kind = data.settings.kind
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
    // The world's own water lays out its lakeside groves, bank willows and cove trees. Water the
    // player poured (#542) does not: a pond by the arrival pad once filled the meadow, the player's
    // plaza and their gates with a 95 m grove. Player pools still keep roots dry (playerPools below).
    const playerPools = data.lava.pools.filter(p => p.player)
    const natural = playerPools.length ? { ...data, lava: { ...data.lava, pools: data.lava.pools.filter(p => !p.player) } } : data
    const freshwaterLakes = multiLake ? freshwaterLakesOf(natural) : []
    const sierraStand = multiLake
      ? sierraMultiLakeStandField(natural, maskSeed)
      : sierra ? sierraStandField(data.size, maskSeed, glacial, frame) : undefined
    const shoreSites = glacial ? sierraShorePlantSites((x, z) => s.heightAt(x, z), maskSeed, cover, frame) : undefined
    // The islet grove's stems add colliders: only worlds made at Alpine revision 1 or later (#762).
    const headlandFirs = glacial ? [
      ...sierraHeadlandFirSites((x, z) => s.heightAt(x, z), maskSeed, cover, frame),
      ...(alpineRevision(data.settings) >= 1 ? [
        ...sierraIsletGroveSites((x, z) => s.heightAt(x, z), maskSeed, cover, frame),
        ...sierraBankThicketSites((x, z) => s.heightAt(x, z), maskSeed, cover, frame),
      ] : []),
    ] : multiLake ? sierraMultiLakeShoreSites(natural, (x, z) => s.heightAt(x, z), maskSeed, cover) : undefined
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
    const isAlpine = kind === KIND_ALPINE
    const isDesert = kind === KIND_DESERT
    // The islet is outside the general scatter. Give the surveyed sites first
    // claim on the same total budget, preserving the hash of every lattice cell.
    const firstRow = shoreSites?.length ? -1 : 0
    const standMax = SIERRA_STAND_MAX * cover
    const willowMax = SIERRA_BANK_WILLOW_CHANCE * SIERRA_STAND_MAX * cover
    const endRow = cells + (headlandFirs?.length ? 1 : 0)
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
          bank = multiLake ? freshwaterBankCover(natural, x, y, z) : sierraBankCover(x, y, z, frame)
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

        if (s.normalAt(x, z, n).y < minNormal) continue
        const i = Math.round((z + half) * invCell) * data.resolution + Math.round((x + half) * invCell)
        if (data.roadDist[i] < ROAD_CLEARANCE) continue
        // Granite shelves and their approaches stay drivable (#820).
        if (data.graniteShelfClear?.[i]) continue
        if (respectVolcanic && data.volcanic[i] > 0.75) continue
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
            // A player's pond lays out no grove (natural, above) but no trunk stands in its water.
            for (let pi = 0; pi < playerPools.length && !wetLake; pi++) {
              const p = playerPools[pi]
              let pdx = x - p.x; if (pdx > half) pdx -= worldSize; else if (pdx < -half) pdx += worldSize
              let pdz = z - p.z; if (pdz > half) pdz -= worldSize; else if (pdz < -half) pdz += worldSize
              const reach = p.radius + dryFoot + 1
              if (pdx * pdx + pdz * pdz < reach * reach && y < p.surface + SIERRA_PLANT_HEIGHT + 0.5) wetLake = true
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
    if (out.length && data.settings.alpineRelief === 2 && alpineLandscapeEnabled(data)) {
      data.treeOriginalSlots = compactAlpineGroves(out, worldSize, L.islandRadius, seed)
    }
    // #917: take trees off cliff faces after everything else is settled. Each tree's look and stem
    // come from a hash of its slot, and grove selection ranks by slot, so the survivors keep the
    // slot they had before the cull: every other tree stays exactly as it was.
    const slots = data.treeOriginalSlots
    const planned = new Float32Array(out)
    let kept = 0
    const keptSlots = new Uint16Array(out.length / TREE_STRIDE)
    for (let i = 0, at = 0; at < out.length; i++, at += TREE_STRIDE) {
      if (onCliffFace(groundAt, out[at], out[at + 1], out[at + 2])) continue
      const to = kept * TREE_STRIDE
      if (to !== at) for (let k = 0; k < TREE_STRIDE; k++) out[to + k] = out[at + k]
      keptSlots[kept++] = slots ? slots[i] : i
    }
    if (kept * TREE_STRIDE < out.length) {
      // Planners that keep rocks, boulders, caves and animals clear of trees read the plan, so
      // nothing solid moves on a world made before the cull (forestOccupancy, outcropRecipes).
      data.treePlan = planned
      out.length = kept * TREE_STRIDE
      data.treeOriginalSlots = keptSlots.slice(0, kept)
    }
    data.trees = new Float32Array(out)
  },
}
