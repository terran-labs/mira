/**
 * The world's own trees under build mode (#542).
 *
 * The forest is planted once, on the world as it was made. It picks its places in one run over the
 * whole world: the best shores, the fullest groves, two woods, at most so many trees. Planted again on
 * the ground as it now is, a bank raised at one end of a lake took the trees from the far shore, and
 * one stroke could move a redwood grove across the planet. So the player's work never plants a tree.
 * Each tree is only asked whether the ground under it still takes it: a stroke lifts, lowers or
 * removes the trees it touches, and every other tree keeps its place, its kind and its look.
 *
 * New land is bare until somebody plants it with the brush (scatter.ts).
 */
import { wrapDelta } from '../../../shared/wrap'
import { ALPINE_CROWN_RADIUS, alpineCanopyRoadClearance } from './alpineCanopy'
import { alpineAscentActive } from './alpineValley'
import { onCliffFace, plannedTrees, riverEdgeDistance, ROAD_CLEARANCE, SPECIES, TREE_STRIDE } from './forest'
import {
  ASPEN_CROWN_RADIUS, LOG_HEADINGS, PINE_CROWN_RADIUS, REDWOOD_CROWN_RADIUS, REDWOOD_FLARE_RADIUS, REDWOOD_LOG,
  REDWOOD_YOUNG_CROWN_RADIUS, REDWOOD_YOUNG_FOOT_RADIUS, STUMP_RADIUS, logHeading,
} from './forestKinds'
import { SIERRA_PLANT_HEIGHT, SIERRA_ROOT_DRY_HEIGHT, SIERRA_WILLOW_RADIUS, sierraForestActive } from './forestLayout'
import type { TerrainData, TerrainPass } from './generate'
import { lavaSurfaceAt } from './lava'
import { distanceToPolylineCapped } from './raster'
import { ROAD_FLAT_HALF } from './roadConstants'
import { HeightSampler } from './sampler'
import { SceneryCatalog } from './sceneryCatalog'
import { isLandlocked } from './settings'

/** The radius of a tree at the soil, m. A log's is that of its thick end; it lies along treeStand's places. */
export function treeFoot(species: number, scale: number): number {
  return scale * (species === SPECIES.redwood ? REDWOOD_FLARE_RADIUS : species === SPECIES.redwoodYoung ? REDWOOD_YOUNG_FOOT_RADIUS
    : species === SPECIES.redwoodStump ? STUMP_RADIUS : species === SPECIES.redwoodLog ? REDWOOD_LOG.rootRadius : SceneryCatalog.tree.radius)
}

/** Whether `test` holds anywhere tree `i` (an index into `trees`) meets the ground: at its foot, or along a fallen log. */
export function treeStands(trees: ArrayLike<number>, i: number, seed: number, test: (x: number, z: number, radius: number) => boolean): boolean {
  const x = trees[i], z = trees[i + 2], scale = trees[i + 3], species = trees[i + 4]
  if (species !== SPECIES.redwoodLog) return test(x, z, treeFoot(species, scale))
  const dir = LOG_HEADINGS[logHeading(x, z, seed)], half = REDWOOD_LOG.half * scale
  for (let t = -1; t <= 1; t += 0.25) {
    if (test(x + dir[0] * half * t, z + dir[1] * half * t, (t < -0.7 ? REDWOOD_LOG.rootRadius : REDWOOD_LOG.radius) * scale)) return true
  }
  return false
}

/** How far a tree's crown reaches where the woods keep their crowns out of a road's air (the Alpine woods), m. */
function crownOf(species: number, scale: number): number {
  switch (species) {
    case SPECIES.redwood: return REDWOOD_CROWN_RADIUS * scale
    case SPECIES.redwoodYoung: return REDWOOD_YOUNG_CROWN_RADIUS * scale
    case SPECIES.redwoodStump: return STUMP_RADIUS
    case SPECIES.redwoodLog: return REDWOOD_LOG.rootRadius * scale + 2
    case SPECIES.alpinePine: return PINE_CROWN_RADIUS * scale
    case SPECIES.aspen: return ASPEN_CROWN_RADIUS * scale
    case SPECIES.bush: return SIERRA_WILLOW_RADIUS * scale
    default: return ALPINE_CROWN_RADIUS * scale
  }
}

/** Least upward part of the ground's normal each kind stands on (forestPass): new steepness past it takes the tree. */
function uprightOf(species: number): number {
  switch (species) {
    case SPECIES.redwood: case SPECIES.redwoodYoung: case SPECIES.redwoodLog: case SPECIES.redwoodStump: return 0.9
    case SPECIES.alpineKrum: return 0.76
    case SPECIES.conifer: case SPECIES.broadleaf: case SPECIES.cactus: case SPECIES.palm: case SPECIES.snag: return 0.86
    default: return 0.8
  }
}

/** Metres round a tree where changed ground is its business: past onCliffFace's look and half a fallen log. */
const REACH = 9
const RING = Array.from({ length: 8 }, (_, i) => [Math.cos((i * Math.PI) / 4), Math.sin((i * Math.PI) / 4)] as const)

/** A foot wider than this, m, stands on more ground than the one spot under its middle: a giant's, a stump's. */
const BROAD_FOOT = 1.2
export const isBroad = (species: number, foot: number): boolean => foot > BROAD_FOOT && species !== SPECIES.redwoodLog
/** The lowest and the highest ground under a foot `foot` metres wide each way from (x, z). */
export function groundUnderFoot(at: (x: number, z: number) => number, x: number, z: number, foot: number): { low: number; high: number } {
  let low = at(x, z), high = low
  for (const [c, s] of RING) {
    const h = at(x + c * foot, z + s * foot)
    if (h < low) low = h
    if (h > high) high = h
  }
  return { low, high }
}

/** How far the ground may fall across a broad foot before it is steeper than that kind stands on, m. */
export function mostFall(species: number, foot: number): number {
  const least = uprightOf(species)
  return 2 * foot * Math.sqrt(1 - least * least) / least
}

/** What the forest was planted on: the ground, the roads and the water before the player's work. */
type Before = Pick<TerrainData, 'heights' | 'lava'> & { data: TerrainData; roads: number }

/** Lift, lower or take away the trees whose own ground, road or water changed since `before`. */
export function settleForest(data: TerrainData, before: Before): void {
  const trees = data.trees
  if (!trees.length) return
  const { size, cell, resolution: n, seed } = data, half = size / 2
  const was = new HeightSampler(before.data), now = new HeightSampler(data)
  const wasAt = (x: number, z: number) => was.heightAt(x, z), nowAt = (x: number, z: number) => now.heightAt(x, z)
  const moved = new Uint8Array(n * n)
  for (let i = 0; i < moved.length; i++) if (data.heights[i] !== before.heights[i]) moved[i] = 1
  // The Alpine woods hold whole crowns clear of roads and streams, the other planets' trees their trunks.
  const canopy = sierraForestActive(data) || alpineAscentActive(data)
  const roads = data.roads.slice(before.roads), pools = data.lava.pools.filter(p => p.player)
  const rivers = { ...data, lava: { ...data.lava, rivers: data.lava.rivers.filter(r => r.player) } }
  const sea = isLandlocked(data.settings) || data.settings.dry > 0 ? -Infinity : 0
  const wasWater = { ...before.lava, size }, nowWater = { ...data.lava, size }
  const up = { x: 0, y: 1, z: 0 }

  /** Whether the ground within `reach` metres of (x, z) changed. */
  const stirred = (x: number, z: number, reach: number): boolean => {
    const c = Math.ceil(reach / cell), ix = Math.round((x + half) / cell), iz = Math.round((z + half) / cell), across = n - 1
    for (let dz = -c; dz <= c; dz++) for (let dx = -c; dx <= c; dx++) {
      if (moved[(((iz + dz) % across + across) % across) * n + ((ix + dx) % across + across) % across]) return true
    }
    return false
  }
  /** Whether a root at (x, z) stands in liquid, or its foot does. */
  const wet = (at: (x: number, z: number) => number, lava: TerrainData['lava'], x: number, z: number, foot: number): boolean => {
    if (at(x, z) - lavaSurfaceAt(lava, x, z, sea) < SIERRA_PLANT_HEIGHT) return true
    return RING.some(([c, s]) => at(x + c * foot, z + s * foot) - lavaSurfaceAt(lava, x + c * foot, z + s * foot, sea) < SIERRA_ROOT_DRY_HEIGHT)
  }

  const kept: number[] = []
  let out: Float32Array | null = null
  for (let i = 0, j = 0; i < trees.length; i += TREE_STRIDE, j++) {
    const x = trees[i], y = trees[i + 1], z = trees[i + 2], scale = trees[i + 3], species = trees[i + 4]
    const log = species === SPECIES.redwoodLog, crown = crownOf(species, scale)
    const onRoad = roads.length > 0 && treeStands(trees, i, seed, (px, pz, foot) => roads.some(road => {
      // A giant's lowest limb is far above a road, so only its foot keeps clear (forestPass, the avenue).
      const clear = !canopy ? ROAD_CLEARANCE
        : species === SPECIES.redwood ? Math.max(road.width * 0.5 + 4, ROAD_FLAT_HALF) + foot : alpineCanopyRoadClearance(road.width, crown)
      return distanceToPolylineCapped(road.points, road.closed, px, pz, clear) < clear
    }))
    if (onRoad) continue
    const bank = species === SPECIES.crystal ? 3 : canopy ? crown + 4 : 4
    if (rivers.lava.rivers.length && treeStands(trees, i, seed, (px, pz) => riverEdgeDistance(rivers, px, pz, bank) < bank)) continue
    const ground = stirred(x, z, REACH)
    const pond = pools.some(p => { const dx = wrapDelta(p.x, x, size), dz = wrapDelta(p.z, z, size), r = p.radius + REACH; return dx * dx + dz * dz < r * r })
    if (!ground && !pond) { kept.push(j); continue }
    if (treeStands(trees, i, seed, (px, pz, radius) => {
      const foot = canopy ? Math.max(1.2, radius + 0.5) : 4
      return wet(nowAt, nowWater, px, pz, foot) && !wet(wasAt, wasWater, px, pz, foot)
    })) continue
    if (!ground) { kept.push(j); continue }
    if (treeStands(trees, i, seed, (px, pz) => {
      const steep = now.normalAt(px, pz, up).y
      return steep < uprightOf(species) && steep < was.normalAt(px, pz, up).y - 0.02
    })) continue
    const lift = nowAt(x, z) - wasAt(x, z), foot = treeFoot(species, scale)
    let rise = lift
    if (isBroad(species, foot)) {
      // Its downhill roots stay as deep as they were planted, or the ground now falls away too steeply across them.
      const stood = groundUnderFoot(wasAt, x, z, foot), stands = groundUnderFoot(nowAt, x, z, foot)
      if (stands.high - stands.low > mostFall(species, foot) && stands.high - stands.low > stood.high - stood.low + 0.1) continue
      rise = stands.low - stood.low
    }
    if (log) {
      // It is drawn level, so its ends and its middle still stand at one height, or it goes.
      const dir = LOG_HEADINGS[logHeading(x, z, seed)], dx = dir[0] * REDWOOD_LOG.half * scale, dz = dir[1] * REDWOOD_LOG.half * scale
      const a = nowAt(x + dx, z + dz), b = nowAt(x - dx, z - dz), mid = nowAt(x, z)
      if (Math.abs(a - b) > 0.7 || Math.abs((a + b) * 0.5 - mid) > 0.45) continue
      rise = (a + b + mid - wasAt(x + dx, z + dz) - wasAt(x - dx, z - dz) - wasAt(x, z)) / 3
    }
    if (onCliffFace(nowAt, x, y + (log ? rise : lift), z) && !onCliffFace(wasAt, x, y, z)) continue
    kept.push(j)
    if (rise !== 0) { out ??= trees.slice(); out[i + 1] = y + rise }
  }
  if (!out && kept.length * TREE_STRIDE === trees.length) return
  // Rocks and animals are placed round the trees as they were planted, and none of those may move.
  data.treePlan = plannedTrees(data)
  const from = out ?? trees
  if (kept.length * TREE_STRIDE === trees.length) { data.trees = from; return }
  const slots = data.treeOriginalSlots
  data.trees = new Float32Array(kept.length * TREE_STRIDE)
  data.treeOriginalSlots = new Uint16Array(kept.length)
  kept.forEach((j, at) => {
    data.trees.set(from.subarray(j * TREE_STRIDE, (j + 1) * TREE_STRIDE), at * TREE_STRIDE)
    // A tree's look comes from its slot, so it keeps the one it was planted with.
    data.treeOriginalSlots![at] = slots?.[j] ?? j
  })
}

/**
 * Two passes for a world somebody shaped: `remember` runs before the player's first stroke and `settle`
 * after the last, once their roads, ponds and rivers are down.
 */
export function standingForestPasses(): { remember: TerrainPass; settle: TerrainPass } {
  let before: Before | null = null
  return {
    remember: {
      name: 'forest-stands', run: data => {
        const heights = data.heights.slice(), lava = { ...data.lava, pools: data.lava.pools.slice(), rivers: data.lava.rivers.slice() }
        before = { heights, lava, roads: data.roads.length, data: { ...data, heights, lava } }
      },
    },
    settle: { name: 'forest-settles', run: data => { if (before) settleForest(data, before); before = null } },
  }
}
