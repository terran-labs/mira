/**
 * Plants a player painted by hand (#542).
 *
 * The owner, 23 December 2026: build mode should give players "paint brushes" to "use scatter
 * brushes to distribute trees, wildflowers, etc."
 *
 * Like sculpting (sculpt.ts), painting is kept as a short list of brush stamps and applied while
 * the world generates, so every plant still comes out of the systems that already draw, sway and
 * collide it. There is no second renderer:
 *
 *  - Trees: stamps add plants to the world's own tree list (`data.trees`, forest.ts) after the
 *    forest pass, chosen from the species that world already grows near the brush, and kept off
 *    roads, pads, bases, monuments, caves, lava, water and steep ground by the same clearances the
 *    forest keeps. The trees renderer, its levels of detail, the wind and the solid obstacle grid
 *    then treat them like any other tree.
 *  - Ground flora: the ground cover (groundcover.ts) grows round the camera from each planet's own
 *    rules (flora.ts). Inside a flora stamp a cell gets a few more tries at those rules, so what
 *    comes up is that planet's own flowers and grasses, only more of them. Bare rock, height and water
 *    refuse as ever; the noise that gathers wild plants into pockets and drifts does not.
 *  - Clear: removes trees under the brush, and the ground cover there.
 *
 * Stamps apply in order, so a clear after a paint removes what was painted and a paint after a
 * clear plants again. A world with no stamps generates exactly as before: the pass is not even
 * inserted (generate.ts).
 *
 * The data is plain bounded JSON, cheap to send through a room later:
 *   ScatterStamp = { k: 0 | 1 | 2, x, z, r, d, s, v? }
 *   k  SCATTER kind: 0 trees, 1 ground flora, 2 clear
 *   x, z  world metres; r  radius, MIN_BRUSH..MAX_BRUSH m; d  density 0..1; s  integer stroke seed
 *   v  trees only: where up to MAX_PARKED vehicles stood under the brush, [x0, z0, x1, z1]
 * at most MAX_SCATTER stamps, read through parseScatter, which drops anything malformed.
 */
import { wrapCoord } from '../../../shared/wrap'
import type { TerrainData, TerrainPass } from './generate'
import { SPAWN_BLEND_RADIUS } from './generate'
import { MAX_BRUSH, MIN_BRUSH } from './sculpt'
import { REDWOOD_TRUNK_GAP } from './forestKinds'
import { groundUnderFoot, isBroad, mostFall, treeFoot, treeStands } from './standingForest'
import { MAX_TREES, MIN_PLANT_HEIGHT, ROAD_CLEARANCE, SPECIES, TREE_STRIDE, nearSea, onCliffFace, plannedTrees, riverEdgeDistance } from './forest'
import { structuralOccupancy } from './sceneryOccupancy'
import { SceneryCatalog } from './sceneryCatalog'
import { SceneryOccupancy } from './sceneryOccupancy'
import { nearCavern } from './caves/cavernLayout'
import { hash2, length2D } from './noise'
import type { BladeCluster, Shelf } from './obsidianBlades/layout'
import { HeightSampler } from './sampler'
import { PAD_VEGETATION_CLEAR } from './roadConstants'

export const SCATTER = { trees: 0, flora: 1, clear: 2 } as const
export type ScatterKind = (typeof SCATTER)[keyof typeof SCATTER]

export interface ScatterStamp {
  readonly k: ScatterKind
  readonly x: number
  readonly z: number
  /** Brush radius, m. */
  readonly r: number
  /** Density, 0..1. */
  readonly d: number
  /** Stroke seed: the same stroke plants the same plants on every machine. */
  readonly s: number
  /**
   * Trees only: where the vehicles under the brush stood as it passed, [x0, z0, x1, z1, ...]. This
   * stamp's trees keep off them. Settled once, with the stroke, so driving away regenerates nothing
   * and every screen in a room grows the same trees.
   */
  readonly v?: readonly number[]
}
/** Vehicles one stamp keeps its trees off, at most: the nearest to the brush. */
export const MAX_PARKED = 2
/** Room round a vehicle that a painted tree keeps clear of, m: its half length and a turn's swing. */
export const VEHICLE_REACH = 7

export const MAX_SCATTER = 600
/** Painted trees stand on a world-aligned grid this many metres apart, so overlapping strokes never stack trees. */
export const PAINT_SPACING = 7
/** How far past the brush a standing trunk can still crowd a painted one, m: two giants' feet and the gap between, or a log's length. */
const TRUNK_REACH = 28
/** How deep a trunk is drawn into the ground at the least, m (trees.ts FOOT_SINK, less a little). */
const ROOT_SINK = 0.3
/** Trees stand on ground at least this level (normal's up component): the forest's own limit. */
const MIN_UP = 0.86
/** Painted trees keep this far from a cavern mouth, a pool's edge and a lava river, m (forest.ts). */
const CAVERN_CLEAR = 17
const POOL_CLEAR = 4
const RIVER_CLEAR = 4
/** Slot ids for painted trees start here (data.treeOriginalSlots), clear of every generated slot. */
const PAINTED_SLOT = 20000
/** Painted trees keep this far beyond the edge of a piece the player built, m. */
const KEEP_OUT_CLEAR = 3

let source: (() => readonly ScatterStamp[]) | null = null

/**
 * Ground a painted tree must keep off that the terrain does not hold: the pieces the player built
 * (playerBase.ts pieceFootprint), as capsules from (x, z) to (x2, z2) of radius r. The world keeps
 * them (TerrainData.built) for everything else that makes room for a piece (madeGround.ts).
 */
export interface KeepOut {
  readonly x: number; readonly z: number; readonly x2: number; readonly z2: number; readonly r: number
}
let keepOutSource: (() => readonly KeepOut[]) | null = null
export function setScatterKeepOutSource(read: (() => readonly KeepOut[]) | null): void { keepOutSource = read }
export function currentKeepOut(): readonly KeepOut[] {
  try { return keepOutSource?.() ?? [] } catch { return [] }
}
/** Part of the cache key: the world's own trees and the painted ones keep off built pieces (keepOffPass). */
export function keepOutKey(keepOut: readonly KeepOut[]): string {
  if (!keepOut.length) return ''
  let h = 2166136261
  for (const k of keepOut) for (const v of [k.x, k.z, k.x2, k.z2, k.r]) { h ^= Math.round(v * 10) | 0; h = Math.imul(h, 16777619) }
  return `k${keepOut.length}.${(h >>> 0).toString(36)}`
}

/**
 * The world's own trees keep off the pieces the player built (#542): no generated trunk stands on a
 * deck, a plaza, a ramp or in a gate, on the first generation or after any reshape. Runs straight
 * after the player's ground work. Painted trees keep off them in applyScatter.
 * Removing trees never reorders the rest: each keeps its own slot and so its look.
 */
export function keepOffPieces(data: TerrainData, keepOut: readonly KeepOut[]): void {
  if (!keepOut.length || !data.trees.length) return
  const { size } = data, t = data.trees, slots = data.treeOriginalSlots
  const keep: number[] = []
  for (let i = 0, j = 0; i < t.length; i += TREE_STRIDE, j++) {
    if (!treeStands(t, i, data.seed, (x, z, foot) => keepOut.some(k => pieceGap(k, x, z, size) < k.r + foot + KEEP_OUT_CLEAR))) keep.push(j)
  }
  if (keep.length === t.length / TREE_STRIDE) return
  const trees = new Float32Array(keep.length * TREE_STRIDE)
  const original = new Uint16Array(keep.length)
  keep.forEach((j, n) => { trees.set(t.subarray(j * TREE_STRIDE, j * TREE_STRIDE + TREE_STRIDE), n * TREE_STRIDE); original[n] = slots?.[j] ?? j })
  // Rocks and animals are placed round the planned trees: a piece takes its trees, and moves nothing else.
  data.treePlan = plannedTrees(data)
  data.trees = trees
  data.treeOriginalSlots = original
}

/**
 * True when any tree now standing would be taken away by keeping off `k` (the same clearance as
 * keepOffPieces): build mode regenerates after a piece is placed only then. One pass over the tree
 * list, about 14,000 entries at most.
 */
export function treeInsideKeepOut(data: Pick<TerrainData, 'trees' | 'size' | 'seed'>, k: KeepOut): boolean {
  const { trees, size, seed } = data
  const inside = (x: number, z: number, foot: number) => pieceGap(k, x, z, size) < k.r + foot + KEEP_OUT_CLEAR
  for (let i = 0; i < trees.length; i += TREE_STRIDE) if (treeStands(trees, i, seed, inside)) return true
  return false
}

/**
 * The same for a piece that is gone: true when a tree it kept off has room again. Whoever comes later has that tree, solid as it is.
 * `now`: the pieces still standing. It may say yes for a tree something else took away, never for one that stands.
 */
export function treeComesBack(data: Pick<TerrainData, 'trees' | 'treePlan' | 'size' | 'seed'>, k: KeepOut, now: readonly KeepOut[]): boolean {
  const { size, seed } = data, trees = plannedTrees(data)
  if (trees === data.trees) return false
  const under = (piece: KeepOut) => (x: number, z: number, foot: number) => pieceGap(piece, x, z, size) < piece.r + foot + KEEP_OUT_CLEAR
  const stands = (x: number, z: number) => {
    for (let i = 0; i < data.trees.length; i += TREE_STRIDE) if (data.trees[i] === x && data.trees[i + 2] === z) return true
    return false
  }
  for (let i = 0; i < trees.length; i += TREE_STRIDE) {
    if (treeStands(trees, i, seed, under(k)) && !now.some(piece => treeStands(trees, i, seed, under(piece))) && !stands(trees[i], trees[i + 2])) return true
  }
  return false
}

/** Keep the original plan and its grades. Removing a piece brings back
 * exactly the same glass, without moving any other cluster or jump. */
function touchesGlass(k: KeepOut, site: BladeCluster | Shelf, size: number) {
  const clear = k.r + KEEP_OUT_CLEAR
  if ('radius' in site) return pieceGap(k, site.x, site.z, size) < clear + site.radius
  // Include the broken plates beside the deck and beyond the lip.
  const d = site.length / 2
  return pieceGap(k, site.x - d * site.dirX, site.z - d * site.dirZ, size)
    < clear + length2D(site.width / 2 + 7, d + 4)
}

export function glassInWay(data: TerrainData, k: KeepOut): boolean {
  const plan = data.made ?? data
  return !!(plan.bladeClusters?.some(b => touchesGlass(k, b, data.size))
    || plan.fireShelves?.some(s => touchesGlass(k, s, data.size)))
}

export function keepOffPass(keepOut: readonly KeepOut[]): TerrainPass {
  return { name: 'keep-off-pieces', run(data) {
    data.built = keepOut
    keepOffPieces(data, keepOut)
    const clear = (site: BladeCluster | Shelf) => !keepOut.some(k => touchesGlass(k, site, data.size))
    if (data.bladeClusters) data.bladeClusters = data.bladeClusters.filter(clear)
    if (data.fireShelves) data.fireShelves = data.fireShelves.filter(clear)
  } }
}

/** Distance from (x, z) to the centre line of the ground a player's piece covers, on the wrapping world. */
export function pieceGap(k: KeepOut, x: number, z: number, size: number): number {
  const ax = wrapCoord(x - k.x, size), az = wrapCoord(z - k.z, size)
  const bx = wrapCoord(k.x2 - k.x, size), bz = wrapCoord(k.z2 - k.z, size)
  const len2 = bx * bx + bz * bz
  const t = len2 > 0 ? Math.max(0, Math.min(1, (ax * bx + az * bz) / len2)) : 0
  return length2D(ax - bx * t, az - bz * t)
}

/** Name where the current world's scatter stamps come from. Read at every generation. */
export function setScatterSource(read: (() => readonly ScatterStamp[]) | null): void { source = read }

export function currentScatter(): readonly ScatterStamp[] {
  try { return source?.() ?? [] } catch { return [] }
}

/** A short text that changes whenever the stamps do, for cache keys. Empty for none. */
export function scatterKey(stamps: readonly ScatterStamp[]): string {
  if (!stamps.length) return ''
  let h = 2166136261
  for (const s of stamps) {
    for (const v of [s.k, s.x, s.z, s.r, s.d, s.s, ...(s.v ?? [])]) {
      h ^= Math.round(v * 100) | 0
      h = Math.imul(h, 16777619)
    }
  }
  return `p${stamps.length}.${(h >>> 0).toString(36)}`
}

const round1 = (v: number) => Math.round(v * 10) / 10

/** Read stamps from untrusted JSON, dropping anything malformed and clamping the rest. */
export function parseScatter(raw: unknown): ScatterStamp[] {
  if (!Array.isArray(raw)) return []
  const out: ScatterStamp[] = []
  for (const item of raw) {
    if (out.length >= MAX_SCATTER) break
    if (!item || typeof item !== 'object') continue
    const { k, x, z, r, d, s, v } = item as Record<string, unknown>
    if (k !== 0 && k !== 1 && k !== 2) continue
    if (![x, z, r, d, s].every(v => typeof v === 'number' && Number.isFinite(v))) continue
    if (Math.abs(x as number) > 1e6 || Math.abs(z as number) > 1e6) continue
    out.push({
      k, x: round1(x as number), z: round1(z as number),
      r: round1(Math.max(MIN_BRUSH, Math.min(MAX_BRUSH, r as number))),
      d: round1(Math.max(0, Math.min(1, d as number))),
      s: Math.abs(Math.trunc(s as number)) % 2147483647,
      ...(k === SCATTER.trees ? parked(v) : {}),
    })
  }
  return out
}
/** A stamp's vehicles, or nothing where there are none or they are malformed. */
function parked(v: unknown): { v?: readonly number[] } {
  if (!Array.isArray(v) || !v.length || v.length % 2 || v.length > MAX_PARKED * 2) return {}
  return v.every(n => typeof n === 'number' && Number.isFinite(n) && Math.abs(n) <= 1e6) ? { v: v.map(round1) } : {}
}

const NO_PARKED: readonly number[] = []
const unit = (bits: number) => (bits & 1023) / 1023

/** The tree species a world grows that a brush may plant: never lava crystals, which need a lava river, nor what a grove has lost. */
function paintable(species: number): boolean { return species !== SPECIES.crystal && species !== SPECIES.redwoodLog && species !== SPECIES.redwoodStump }
/** Metres kept clear beside a painted trunk: a vehicle drives between any two redwoods, painted or not. */
function gapBeside(species: number): number {
  return species === SPECIES.redwood || species === SPECIES.redwoodYoung ? REDWOOD_TRUNK_GAP : SceneryCatalog.tree.clearance
}

/**
 * Species and typical size the world grows near (x, z), weighted by how common each is there. `grown` is the
 * forest as it was planted: read off the trees standing now, felling one a hundred metres away would turn
 * trees somebody painted last week into other kinds.
 */
function speciesNear(grown: Float32Array, x: number, z: number, size: number, reach: number): { species: number; scale: number; weight: number }[] {
  const near = new Map<number, { n: number; scale: number }>()
  const all = new Map<number, { n: number; scale: number }>()
  const add = (m: Map<number, { n: number; scale: number }>, sp: number, scale: number) => { const e = m.get(sp) ?? { n: 0, scale: 0 }; e.n++; e.scale += scale; m.set(sp, e) }
  for (let i = 0; i < grown.length; i += TREE_STRIDE) {
    const scale = grown[i + 3], species = grown[i + 4]
    if (!paintable(species)) continue
    add(all, species, scale)
    if (Math.hypot(wrapCoord(grown[i] - x, size), wrapCoord(grown[i + 2] - z, size)) < reach) add(near, species, scale)
  }
  const pool = near.size ? near : all
  return [...pool].sort((a, b) => a[0] - b[0]).map(([species, e]) => ({ species, scale: e.scale / e.n, weight: e.n }))
}

/** The kinds of brush this world offers: trees only where it grows trees, flora only where it has ground cover. */
export function scatterKindsFor(data: Pick<TerrainData, 'trees' | 'treePlan'>, hasGroundFlora: boolean): ScatterKind[] {
  const kinds: ScatterKind[] = []
  // As it was planted, so clearing the last tree does not take the tree brush away with it.
  const grown = plannedTrees(data)
  let trees = false
  for (let i = 4; i < grown.length && !trees; i += TREE_STRIDE) trees = paintable(grown[i])
  if (trees) kinds.push(SCATTER.trees)
  if (hasGroundFlora) kinds.push(SCATTER.flora)
  if (trees || hasGroundFlora) kinds.push(SCATTER.clear)
  return kinds
}

/**
 * Apply the tree and clear stamps to `data.trees`, in order. Flora stamps are kept on the data
 * for the ground cover (data.scatter). Nothing is written when no stamp changes a tree.
 */
export function applyScatter(data: TerrainData, stamps: readonly ScatterStamp[], keepOut: readonly KeepOut[] = []): void {
  data.scatter = stamps.filter(s => s.k !== SCATTER.trees)
  if (!stamps.some(s => s.k !== SCATTER.flora)) return
  const { size, cell, resolution } = data
  const half = size / 2
  const invCell = 1 / cell
  const source = data.trees, grown = plannedTrees(data)
  const slots = data.treeOriginalSlots
  // Each plant as [x, y, z, scale, species, slot].
  const plants: number[][] = []
  for (let i = 0, j = 0; i < source.length; i += TREE_STRIDE, j++) plants.push([source[i], source[i + 1], source[i + 2], source[i + 3], source[i + 4], slots?.[j] ?? j])
  let changed = false
  const occupancy = structuralOccupancy(data)
  const sampler = new HeightSampler(data), heightAt = (x: number, z: number) => sampler.heightAt(x, z)
  const n = { x: 0, y: 0, z: 0 }
  const padClear = Math.max(SPAWN_BLEND_RADIUS * 0.6, PAD_VEGETATION_CLEAR + 6)
  const lake = data.lava.lake
  const caves = (data.caves ?? []).map(c => ({ x: c.x, z: c.z, r: c.clearRadius }))
  const clearAt = (x: number, z: number, y: number, trunk: number, parked: readonly number[]): boolean => {
    if (y < MIN_PLANT_HEIGHT) return false
    if (sampler.normalAt(x, z, n).y < MIN_UP) return false
    const i = Math.round((z + half) * invCell) * resolution + Math.round((x + half) * invCell)
    if (!(data.roadDist[i] >= ROAD_CLEARANCE)) return false
    if (data.volcanic[i] > 0.75) return false
    if (nearSea(sampler, x, z, 3)) return false
    for (const p of data.layout.spawns) if (Math.hypot(wrapCoord(x - p.x, size), wrapCoord(z - p.z, size)) < padClear) return false
    for (const p of data.lava.pools) if (Math.hypot(wrapCoord(x - p.x, size), wrapCoord(z - p.z, size)) < p.radius + POOL_CLEAR + trunk) return false
    if (lake && Math.hypot(wrapCoord(x - lake.x, size), wrapCoord(z - lake.z, size)) < lake.radius + POOL_CLEAR + trunk) return false
    for (const c of caves) if (Math.hypot(wrapCoord(x - c.x, size), wrapCoord(z - c.z, size)) < c.r) return false
    if (nearCavern(data, x, z, CAVERN_CLEAR)) return false
    for (const k of keepOut) if (pieceGap(k, x, z, size) < k.r + trunk + KEEP_OUT_CLEAR) return false
    for (let v = 0; v + 1 < parked.length; v += 2) {
      if (Math.hypot(wrapCoord(x - parked[v], size), wrapCoord(z - parked[v + 1], size)) < VEHICLE_REACH + trunk + KEEP_OUT_CLEAR) return false
    }
    if (riverEdgeDistance(data, x, z, RIVER_CLEAR + 2) < RIVER_CLEAR) return false
    if (onCliffFace(heightAt, x, y, z)) return false
    return !occupancy.overlaps(x, z, trunk, SceneryCatalog.tree.clearance)
  }
  for (const stamp of stamps) {
    if (stamp.k === SCATTER.flora) continue
    if (stamp.k === SCATTER.clear) {
      const before = plants.length
      for (let i = plants.length - 1; i >= 0; i--) {
        const p = plants[i]
        if (Math.hypot(wrapCoord(p[0] - stamp.x, size), wrapCoord(p[2] - stamp.z, size)) < stamp.r) plants.splice(i, 1)
      }
      if (plants.length !== before) changed = true
      continue
    }
    if (!(stamp.d > 0)) continue
    const kinds = speciesNear(grown, stamp.x, stamp.z, size, Math.max(150, stamp.r * 2))
    const total = kinds.reduce((t, k) => t + k.weight, 0)
    if (!total) continue
    // Existing trunks, so a painted tree never stands in another.
    const trunks = new SceneryOccupancy(size)
    for (const p of plants) if (Math.hypot(wrapCoord(p[0] - stamp.x, size), wrapCoord(p[2] - stamp.z, size)) < stamp.r + TRUNK_REACH) {
      // A fallen log is trunk along its whole length.
      treeStands(p, 0, data.seed, (x, z, radius) => { trunks.register({ x, z, radius, clearance: 0, category: 'tree' }); return false })
    }
    const g0x = Math.floor((stamp.x - stamp.r + half) / PAINT_SPACING), g1x = Math.ceil((stamp.x + stamp.r + half) / PAINT_SPACING)
    const g0z = Math.floor((stamp.z - stamp.r + half) / PAINT_SPACING), g1z = Math.ceil((stamp.z + stamp.r + half) / PAINT_SPACING)
    for (let gz = g0z; gz <= g1z; gz++) for (let gx = g0x; gx <= g1x; gx++) {
      if (plants.length >= MAX_TREES) break
      const h = hash2(gx, gz, (data.seed ^ stamp.s) | 0)
      if (unit(h >>> 20) >= stamp.d) continue
      // A soft edge: fewer near the rim of the brush.
      let x = -half + (gx + 0.15 + 0.7 * unit(h)) * PAINT_SPACING
      let z = -half + (gz + 0.15 + 0.7 * unit(h >>> 10)) * PAINT_SPACING
      const dist = Math.hypot(wrapCoord(x - stamp.x, size), wrapCoord(z - stamp.z, size))
      if (dist > stamp.r || unit(hash2(gx, gz, stamp.s + 1)) > 1 - (dist / stamp.r) ** 4) continue
      x = ((x + half) % size + size) % size - half
      z = ((z + half) % size + size) % size - half
      // The species, by how common each is round the brush.
      let pick = unit(hash2(gx, gz, stamp.s + 2)) * total, kind = kinds[0]
      for (const k of kinds) { pick -= k.weight; if (pick <= 0) { kind = k; break } }
      const scale = Math.max(0.45, kind.scale * (0.8 + 0.4 * unit(hash2(gx, gz, stamp.s + 3))))
      const trunk = treeFoot(kind.species, scale)
      const y = sampler.heightAt(x, z)
      if (!clearAt(x, z, y, trunk, stamp.v ?? NO_PARKED)) continue
      if (trunks.overlaps(x, z, trunk, gapBeside(kind.species))) continue
      // A giant on a slope is set by its downhill roots, so none of them hang in the air; at a cliff's lip it has no place.
      let seat = y
      if (isBroad(kind.species, trunk)) {
        const under = groundUnderFoot(heightAt, x, z, trunk)
        if (under.high - under.low > mostFall(kind.species, trunk)) continue
        seat = Math.min(y, under.low + ROOT_SINK)
      }
      trunks.register({ x, z, radius: trunk, clearance: 0, category: 'tree' })
      plants.push([x, seat, z, scale, kind.species, PAINTED_SLOT + ((hash2(gx, gz, stamp.s + 4) >>> 0) % 40000)])
      changed = true
    }
  }
  if (!changed) return
  const trees = new Float32Array(plants.length * TREE_STRIDE)
  const original = new Uint16Array(plants.length)
  plants.forEach((p, i) => { trees.set(p.slice(0, 5), i * TREE_STRIDE); original[i] = p[5] })
  // The plan keeps what was cleared, so no rock moves into the clearing, and gains what was painted.
  const plan = plannedTrees(data), painted = plants.filter(p => p[5] >= PAINTED_SLOT)
  data.treePlan = new Float32Array(plan.length + painted.length * TREE_STRIDE)
  data.treePlan.set(plan)
  painted.forEach((p, i) => { data.treePlan!.set(p.slice(0, 5), plan.length + i * TREE_STRIDE) })
  data.trees = trees
  // Every tree keeps its own variant hash (trees.ts reads the slot, or the index when none).
  data.treeOriginalSlots = original
}

export function hasScatter(stamps: readonly ScatterStamp[] | undefined): boolean { return !!stamps?.length }

/** The pass: runs last, once every generated tree stands. */
export function scatterPass(stamps: readonly ScatterStamp[], keepOut: readonly KeepOut[] = []): TerrainPass {
  return { name: 'scatter', run: data => applyScatter(data, stamps, keepOut) }
}

/**
 * Ground cover inside the flora and clear stamps (groundcover.ts): `clear` true where a clear
 * stamp covers the point last, else `extra` tries (0 to FLORA_TRIES) at the planet's own growth
 * rules. Stamps are binned once per world on a coarse grid; a world with none answers at once.
 */
export const FLORA_TRIES = 4
interface FloraIndex { cell: number; bins: Map<number, ScatterStamp[]>; size: number }
const indexes = new WeakMap<readonly ScatterStamp[], FloraIndex>()
const BIN = 64
function floraIndex(stamps: readonly ScatterStamp[], size: number): FloraIndex {
  const known = indexes.get(stamps)
  if (known && known.size === size) return known
  const bins = new Map<number, ScatterStamp[]>()
  const span = Math.max(1, Math.round(size / BIN))
  for (const s of stamps) {
    const x0 = Math.floor((s.x - s.r) / BIN), x1 = Math.floor((s.x + s.r) / BIN)
    const z0 = Math.floor((s.z - s.r) / BIN), z1 = Math.floor((s.z + s.r) / BIN)
    for (let bz = z0; bz <= z1; bz++) for (let bx = x0; bx <= x1; bx++) {
      const key = (((bz % span) + span) % span) * span + (((bx % span) + span) % span)
      const list = bins.get(key) ?? []
      list.push(s)
      bins.set(key, list)
    }
  }
  const index = { cell: BIN, bins, size }
  indexes.set(stamps, index)
  return index
}

export interface FloraHere { clear: boolean; extra: number }
const NONE: FloraHere = { clear: false, extra: 0 }

export function floraAt(stamps: readonly ScatterStamp[] | undefined, size: number, x: number, z: number, out: FloraHere = { clear: false, extra: 0 }): FloraHere {
  if (!stamps?.length) return NONE
  const index = floraIndex(stamps, size)
  const span = Math.max(1, Math.round(size / BIN))
  const bx = ((Math.floor(x / BIN) % span) + span) % span, bz = ((Math.floor(z / BIN) % span) + span) % span
  const list = index.bins.get(bz * span + bx)
  out.clear = false; out.extra = 0
  if (!list) return out
  // In order: the last stamp over a point decides whether it is cleared; flora stamps add up.
  let density = 0
  for (const s of list) {
    if (Math.hypot(wrapCoord(x - s.x, size), wrapCoord(z - s.z, size)) >= s.r) continue
    if (s.k === SCATTER.clear) { out.clear = true; density = 0 } else if (s.k === SCATTER.flora) { out.clear = false; density = Math.min(1, density + s.d) }
  }
  out.extra = Math.round(density * FLORA_TRIES)
  return out
}
