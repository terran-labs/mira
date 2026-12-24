/**
 * Where the large ferns of a redwood grove grow (#1044, the owner 24 December 2026: "majestic redwood
 * forests with large graceful ferns"). Drawn by groveFerns.ts.
 *
 * Read off the planted trees alone (data.trees), so it follows the world's seed and settings and two
 * players in one room see the same ferns: densest where redwood crowns overlap (deep shade, the
 * middle of a ring of giants), denser again near a stream or a lake's bank, thinning to nothing under
 * the outermost crowns, and never on a road or within GROVE_FERN.tyreGap of its painted edge, on a
 * pad, against a trunk or across a fallen log. The rules use hashes, heights and plain arithmetic, as
 * the rest of the planting does. Plain arrays, no three.js.
 */
import { wrapDelta } from '../../../shared/wrap'
import { nearEnclosurePlan } from './caves/enclosurePlan'
import { SPECIES, TREE_STRIDE, riverEdgeDistance } from './forest'
import { LOG_HEADINGS, REDWOOD_FLARE_RADIUS, REDWOOD_LOG, REDWOOD_STUMP, REDWOOD_YOUNG_FOOT_RADIUS, logHeading } from './forestKinds'
import { nearestFreshwaterLake } from './forestLayout'
import type { TerrainData } from './generate'
import { hash2, smoothstep, subSeed } from './noise'
import { PAD_VEGETATION_FEATHER, ROAD_WIDTH } from './roadConstants'
import type { HeightSampler } from './sampler'
import { sampleGrid } from './surface'

export const GROVE_FERN = {
  /** One fern at most in each square this wide, metres. */
  cell: 2.5,
  /** Share of squares that hold a fern in the deepest shade, and the most near water. */
  peak: 0.34, most: 0.6,
  /** How much a stream or a lake's bank adds, and within how many metres of its edge. */
  wet: 0.8, wetReach: 26,
  scaleMin: 0.9, scaleMax: 1.5,
  /** How far a frond's tip lies from the root at unit size, metres. */
  reach: 1.45,
  /** Metres kept clear between a frond's tip and a road's painted edge. */
  tyreGap: 1,
  /** Crown radius at unit scale of the trees whose shade ferns grow in (canopyCover.ts). */
  crown: 9, crownYoung: 6.5,
} as const

/** x, y, z, scale, turn (sixteenths of a circle). */
export const FERN_STRIDE = 5
const unit = (bits: number) => (bits & 1023) / 1023

type FernGround = Pick<HeightSampler, 'heightAt' | 'normalAt'>

/**
 * Every large fern of a world's redwood groves, as FERN_STRIDE numbers each. Empty on a world with
 * no redwoods.
 */
export function groveFernSites(data: TerrainData, ground: FernGround): Float32Array {
  const t = data.trees
  if (!t?.length) return new Float32Array(0)
  const size = data.size, half = size * 0.5
  const n = Math.max(1, Math.round(size / GROVE_FERN.cell)), cell = size / n
  const wrap = (i: number) => ((i % n) + n) % n
  // Redwood shade per square, as the ground's canopy value is summed (canopyCover.ts), and what a
  // fern may not stand in: a trunk's flare and a fallen log.
  const shade = new Map<number, number>()
  const BUCKET = 16, nb = Math.max(1, Math.round(size / BUCKET)), bucket = size / nb
  const solid = new Map<number, number[]>()
  const bucketOf = (x: number, z: number) => (((Math.floor((z + half) / bucket) % nb) + nb) % nb) * nb + (((Math.floor((x + half) / bucket) % nb) + nb) % nb)
  for (let i = 0; i < t.length; i += TREE_STRIDE) {
    const species = t[i + 4]
    if (species !== SPECIES.redwood && species !== SPECIES.redwoodYoung && species !== SPECIES.redwoodLog && species !== SPECIES.redwoodStump) continue
    const key = bucketOf(t[i], t[i + 2])
    let list = solid.get(key)
    if (!list) solid.set(key, list = [])
    list.push(i)
    if (species === SPECIES.redwoodLog || species === SPECIES.redwoodStump) continue
    const r = (species === SPECIES.redwood ? GROVE_FERN.crown : GROVE_FERN.crownYoung) * Math.max(0.3, t[i + 3])
    const cx = (t[i] + half) / cell - 0.5, cz = (t[i + 2] + half) / cell - 0.5
    const reach = Math.ceil(r / cell)
    for (let iz = Math.floor(cz) - reach; iz <= Math.floor(cz) + reach + 1; iz++) {
      for (let ix = Math.floor(cx) - reach; ix <= Math.floor(cx) + reach + 1; ix++) {
        const dx = (ix - cx) * cell, dz = (iz - cz) * cell
        const d2 = dx * dx + dz * dz
        if (d2 >= r * r) continue
        const k = wrap(iz) * n + wrap(ix)
        shade.set(k, (shade.get(k) ?? 0) + (1 - d2 / (r * r)) * 0.75)
      }
    }
  }
  if (!shade.size) return new Float32Array(0)
  let roadHalf = ROAD_WIDTH * 0.5
  for (const road of data.roads) roadHalf = Math.max(roadHalf, road.width * 0.5)
  const seed = subSeed(data.seed, 1048)
  const normal = { x: 0, y: 1, z: 0 }
  const out: number[] = []
  /** Whether a fern rooted here would stand in a trunk's flare or across a log. */
  const blocked = (x: number, z: number): boolean => {
    const bx = Math.floor((x + half) / bucket), bz = Math.floor((z + half) / bucket)
    for (let oz = -1; oz <= 1; oz++) for (let ox = -1; ox <= 1; ox++) {
      const list = solid.get((((bz + oz) % nb) + nb) % nb * nb + (((bx + ox) % nb) + nb) % nb)
      if (!list) continue
      for (const i of list) {
        const dx = wrapDelta(t[i], x, size), dz = wrapDelta(t[i + 2], z, size), s = t[i + 3]
        if (t[i + 4] === SPECIES.redwoodLog) {
          // Along the log from its root plate to its top, then how far off its axis.
          const heading = LOG_HEADINGS[logHeading(t[i], t[i + 2], data.seed)]
          const along = Math.min(REDWOOD_LOG.half * s, Math.max(REDWOOD_LOG.rootAt * s, dx * heading[0] + dz * heading[1]))
          const ax = dx - heading[0] * along, az = dz - heading[1] * along
          const r = (along < (REDWOOD_LOG.rootAt + 1.5) * s ? REDWOOD_LOG.rootRadius : REDWOOD_LOG.radius) * s + 0.35
          if (ax * ax + az * az < r * r) return true
        } else {
          const r = (t[i + 4] === SPECIES.redwoodStump ? REDWOOD_STUMP.most : t[i + 4] === SPECIES.redwood ? REDWOOD_FLARE_RADIUS : REDWOOD_YOUNG_FOOT_RADIUS) * s + 0.45
          if (dx * dx + dz * dz < r * r) return true
        }
      }
    }
    return false
  }
  for (const [k, sum] of shade) {
    const ix = k % n, iz = (k - ix) / n
    const h = hash2(ix, iz, seed), h2 = hash2(ix, iz, seed + 1)
    const x = (ix + 0.15 + 0.7 * unit(h)) * cell - half, z = (iz + 0.15 + 0.7 * unit(h >>> 10)) * cell - half
    const deep = smoothstep(0.12, 0.85, Math.min(1, sum))
    if (!(deep > 0)) continue
    const y = ground.heightAt(x, z)
    // Water near: a stream's edge or a lake's bank within reach, on ground a little above it.
    let wet = 1 - smoothstep(4, GROVE_FERN.wetReach, riverEdgeDistance(data, x, z, GROVE_FERN.wetReach))
    const lake = nearestFreshwaterLake(data, x, z, GROVE_FERN.wetReach)
    if (lake) {
      if (y < lake.lake.elevation + 0.4) continue
      if (y < lake.lake.elevation + 12) wet = Math.max(wet, 1 - smoothstep(6, GROVE_FERN.wetReach, Math.max(0, lake.edgeDist)))
    }
    const share = Math.min(GROVE_FERN.most, GROVE_FERN.peak * deep * (1 + GROVE_FERN.wet * wet))
    if (unit(h >>> 20) >= share) continue
    // The largest stand in the deepest shade.
    const scale = GROVE_FERN.scaleMin + (GROVE_FERN.scaleMax - GROVE_FERN.scaleMin) * unit(h2) * (0.55 + 0.45 * deep)
    const reach = GROVE_FERN.reach * scale
    if (sampleGrid(data, data.roadDist, x, z) < roadHalf + GROVE_FERN.tyreGap + reach) continue
    if (riverEdgeDistance(data, x, z, 2) < 1) continue
    if (ground.normalAt(x, z, normal).y < 0.82) continue
    let onPad = false
    for (const pad of data.layout.spawns) {
      const dx = wrapDelta(pad.x, x, size), dz = wrapDelta(pad.z, z, size), r = PAD_VEGETATION_FEATHER + reach
      if (dx * dx + dz * dz < r * r) { onPad = true; break }
    }
    if (onPad || blocked(x, z) || nearEnclosurePlan(data, x, z, 6, y)) continue
    out.push(x, y, z, scale, (h2 >>> 10) & 15)
  }
  return Float32Array.from(out)
}
