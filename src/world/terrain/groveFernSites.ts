/**
 * Where the large ferns of a redwood grove grow (#1044, the owner 24 December 2026: "majestic redwood
 * forests with large graceful ferns"). Drawn by groveFerns.ts.
 *
 * Sword ferns are what a grove's floor is made of (the Alpine lead, 24 December 2026): clumps 1.6
 * to 2.9 m across and about 0.4 as tall, in drifts, thickest in the shade between the trunks, round an
 * old stump and a fallen log and along an avenue's verges, thinning at the grove's edge, with lanes
 * between the drifts to drive down. Read off the planted trees alone (data.trees), so it follows
 * the world's seed and settings and two players in one room see the same ferns. Where they stand
 * follows the grove's
 * shade (forest.ts, groveShade), the one measure the litter and the fading grass follow too. Never on
 * a road, on a pad, against a trunk or across a fallen log. Beside a road they stand in clumps that
 * come and go, set back by a distance that wanders, with the floor bare to the paint between them. The rules use hashes, heights, periodic noise and plain arithmetic, as the rest of the
 * planting does. Plain arrays, no three.js.
 */
import { wrapDelta } from '../../../shared/wrap'
import { drain, type SliceStep } from '../../core/sliced'
import { nearEnclosurePlan } from './caves/enclosurePlan'
import { GROVE_SHADE, SPECIES, TREE_STRIDE, groveShade, riverEdgeDistance } from './forest'
import { LOG_HEADINGS, REDWOOD_FLARE_RADIUS, REDWOOD_LOG, REDWOOD_STUMP, REDWOOD_YOUNG_FOOT_RADIUS, logHeading } from './forestKinds'
import { nearestFreshwaterLake } from './forestLayout'
import type { TerrainData } from './generate'
import { hash2, pperlin, smoothstep, subSeed } from './noise'
import { PAD_VEGETATION_FEATHER, ROAD_WIDTH } from './roadConstants'
import type { HeightSampler } from './sampler'
import { sampleGrid } from './surface'

export const GROVE_FERN = {
  /** One fern at most in each square this wide, metres: half a square of the grove's shade. */
  cell: GROVE_SHADE.cell / 2,
  /**
   * Share of squares that hold a fern: in a lane between drifts, in a drift, and the most anywhere.
   * Ferns have no collider and lie down under a hull, so a lane is somewhere to see down, not a wall
   * to steer between.
   */
  lane: 0.07, drift: 0.56, most: 0.8,
  /** From one drift to the next, metres. */
  driftSpan: 16,
  /** The share a stump or log raises to, and within how many metres of its edge. */
  relic: 0.8, relicReach: 6,
  /**
   * A road's verge. With every frond stopping the same metre short of the paint, a full verge drew a
   * clipped hedge down both sides of the avenue (frames of the joined build, 24 December 2026), and
   * the Alpine lead ruled the same day: "The band must have no edge a driver can see: let clumps come
   * and go along the road, let some ferns lean over the verge, let bare floor and duff reach the road
   * in places, and mix the sizes within a clump."
   *
   * `verge` is the share inside a clump, within `vergeReach` metres of the paint; between clumps
   * (`vergeClumpSpan` metres from one to the next) the share falls to nothing there. The tips of a
   * clump stop `tyreGap` to `tyreGap + vergeSetback` metres short of the paint, a distance that
   * wanders along the road every `vergeWanderSpan` metres, and one fern in `leanOneIn` in a clump
   * leans out to `leanGap` of the paint. Sizes beside a road run the whole range.
   */
  verge: 0.62, vergeReach: 7, vergeClumpSpan: 9, vergeSetback: 3.5, vergeWanderSpan: 14, leanOneIn: 4, leanGap: 0.4,
  /** How much a stream or a lake's bank adds, and within how many metres of its edge. */
  wet: 0.5, wetReach: 26,
  /**
   * A clump is 2.9 m across and 1.2 m tall at unit size (largeFern.ts): 2.1 to 3.5 m across and
   * 0.9 to 1.45 m tall, and one in `greatOneIn` in the deep shade is a great fern up to 4.2 m
   * across and 1.75 m tall. Beside a buggy's 0.9 m wheel the first range (1.6 to 2.9 m across, from
   * 0.65 m tall) stood hub high along a road, where the owner asked for "large graceful ferns"
   * (#1044; frames of the joined build, 24 December 2026).
   */
  scaleMin: 0.72, scaleMax: 1.2, scaleGreat: 1.45, greatOneIn: 12,
  /** How far a frond's tip lies from the root at unit size, metres. */
  reach: 1.45,
  /** Metres most ferns keep clear between a frond's tip and a road's painted edge (see `verge`). */
  tyreGap: 1,
} as const

/** x, y, z, scale, turn (sixteenths of a circle). */
export const FERN_STRIDE = 5

/** The resident can finish planning after the trees. Keep its floor
 * separate from the seeded fern list so a late join gets the same grove. */
export type GroveFloor = readonly { x: number; z: number; radius: number }[]
const floors = new WeakMap<TerrainData, GroveFloor>()
export const groveFloor = (data: TerrainData) => floors.get(data)
export function keepGroveFloor(data: TerrainData, floor: GroveFloor) {
  floors.set(data, floor)
  return () => { if (floors.get(data) === floor) floors.delete(data) }
}

const unit = (bits: number) => (bits & 1023) / 1023

type FernGround = Pick<HeightSampler, 'heightAt' | 'normalAt'>

/**
 * Every large fern of a world's redwood groves, as FERN_STRIDE numbers each. Empty on a world with
 * no redwoods.
 */
export function groveFernSites(data: TerrainData, ground: FernGround): Float32Array {
  return drain(groveFernSiteSteps(data, ground))
}

/** `groveFernSites`, a few rows at a time (#866). */
export function* groveFernSiteSteps(data: TerrainData, ground: FernGround): Generator<SliceStep, Float32Array> {
  const t = data.trees
  const shade = groveShade(data)
  if (!t?.length || !shade) return new Float32Array(0)
  const size = data.size, half = size * 0.5
  // Two fern squares to a square of the shade, so only shaded ground is visited.
  const n = shade.cells * 2, cell = size / n
  // What a fern may not stand in: a trunk's flare and a fallen log.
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
  }
  let roadHalf = ROAD_WIDTH * 0.5
  for (const road of data.roads) roadHalf = Math.max(roadHalf, road.width * 0.5)
  const seed = subSeed(data.seed, 1048)
  const drifts = Math.max(1, Math.round(size / GROVE_FERN.driftSpan)), driftScale = drifts / size
  const clumps = Math.max(1, Math.round(size / GROVE_FERN.vergeClumpSpan)), clumpScale = clumps / size
  const wanders = Math.max(1, Math.round(size / GROVE_FERN.vergeWanderSpan)), wanderScale = wanders / size
  const normal = { x: 0, y: 1, z: 0 }
  const out: number[] = []
  const gaps = { trunk: 0, relic: 0 }
  /**
   * Metres from here to the nearest standing trunk's flare (`trunk`) and to the nearest stump or
   * fallen log (`relic`), each as far as it is measured (a bucket's width) when none is nearer.
   */
  const solidGaps = (x: number, z: number): void => {
    gaps.trunk = BUCKET; gaps.relic = BUCKET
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
          const r = (along < (REDWOOD_LOG.rootAt + 1.5) * s ? REDWOOD_LOG.rootRadius : REDWOOD_LOG.radius) * s
          gaps.relic = Math.min(gaps.relic, Math.sqrt(ax * ax + az * az) - r)
        } else if (t[i + 4] === SPECIES.redwoodStump) {
          gaps.relic = Math.min(gaps.relic, Math.sqrt(dx * dx + dz * dz) - REDWOOD_STUMP.most * s)
        } else {
          const r = (t[i + 4] === SPECIES.redwood ? REDWOOD_FLARE_RADIUS : REDWOOD_YOUNG_FOOT_RADIUS) * s
          gaps.trunk = Math.min(gaps.trunk, Math.sqrt(dx * dx + dz * dz) - r)
        }
      }
    }
  }
  const field = shade.field, g = shade.cells
  const lit = (gx: number, gz: number) => field[(((gz % g) + g) % g) * g + (((gx % g) + g) % g)] > 0
  yield
  for (let gz = 0; gz < g; gz++) {
    if ((gz & 7) === 7) yield
    for (let gx = 0; gx < g; gx++) {
      // The shade is read between its squares' middles, so a lit neighbour reaches into a dark square.
      if (!(lit(gx, gz) || lit(gx - 1, gz) || lit(gx + 1, gz) || lit(gx, gz - 1) || lit(gx, gz + 1)
        || lit(gx - 1, gz - 1) || lit(gx + 1, gz - 1) || lit(gx - 1, gz + 1) || lit(gx + 1, gz + 1))) continue
      for (let k = 0; k < 4; k++) {
        const ix = gx * 2 + (k & 1), iz = gz * 2 + (k >> 1)
        const h = hash2(ix, iz, seed), h2 = hash2(ix, iz, seed + 1)
        const x = (ix + 0.15 + 0.7 * unit(h)) * cell - half, z = (iz + 0.15 + 0.7 * unit(h >>> 10)) * cell - half
        // Thinning to nothing at the grove's edge.
        const deep = smoothstep(0.06, 0.7, shade.at(x, z))
        const roll = unit(h >>> 20)
        if (roll >= GROVE_FERN.most * deep) continue
        // Metres from the root to the nearest road's paint. Beside a road the sizes run the whole range,
        // as they do in the deep shade, so a clump there is small and large together.
        const fromPaint = sampleGrid(data, data.roadDist, x, z) - roadHalf
        const full = Math.max(deep, 1 - smoothstep(4, 12, fromPaint))
        // One in a few in the deep shade is a great fern.
        const great = full > 0.85 && deep > 0.3 && (h2 >>> 14) % GROVE_FERN.greatOneIn === 0
        const scale = great ? GROVE_FERN.scaleMax + (GROVE_FERN.scaleGreat - GROVE_FERN.scaleMax) * unit(h2)
          : GROVE_FERN.scaleMin + (GROVE_FERN.scaleMax - GROVE_FERN.scaleMin) * unit(h2) * (0.6 + 0.4 * full)
        const reach = GROVE_FERN.reach * scale
        // The verge has no line: clumps come and go along the road, their front wanders in and out, and
        // some of a clump's ferns lean out over the verge toward the paint.
        const clump = smoothstep(-0.05, 0.22, pperlin((x + half) * clumpScale, (z + half) * clumpScale, seed + 5, clumps, clumps))
        const wander = smoothstep(-0.4, 0.4, pperlin((x + half) * wanderScale, (z + half) * wanderScale, seed + 6, wanders, wanders))
        const leans = clump > 0.6 && (h2 >>> 20) % GROVE_FERN.leanOneIn === 0
        const road = fromPaint - reach - (leans ? GROVE_FERN.leanGap : GROVE_FERN.tyreGap + GROVE_FERN.vergeSetback * wander)
        if (road < 0) continue
        solidGaps(x, z)
        // Fronds may lean on a log; they stay out of a standing trunk's bark.
        if (gaps.trunk < 0.3 + 0.5 * reach || gaps.relic < 0.35) continue
        // Drifts with lanes between. Toward a road the drifts give way to the verge's clumps, and between
        // two clumps the duff runs bare to the paint. A stump or a log fills in round itself wherever it lies.
        const drift = smoothstep(-0.26, 0.04, pperlin((x + half) * driftScale, (z + half) * driftScale, seed + 2, drifts, drifts))
        let share = GROVE_FERN.lane + (GROVE_FERN.drift - GROVE_FERN.lane) * drift
        share += (GROVE_FERN.verge * clump - share) * (1 - smoothstep(2, GROVE_FERN.vergeReach, fromPaint - reach - GROVE_FERN.tyreGap))
        share = Math.max(share, GROVE_FERN.relic * (1 - smoothstep(1.5, GROVE_FERN.relicReach, gaps.relic)))
        const y = ground.heightAt(x, z)
        // Water near: a stream's edge or a lake's bank within reach, on ground a little above it.
        let wet = 1 - smoothstep(4, GROVE_FERN.wetReach, riverEdgeDistance(data, x, z, GROVE_FERN.wetReach))
        const lake = nearestFreshwaterLake(data, x, z, GROVE_FERN.wetReach)
        if (lake) {
          if (y < lake.lake.elevation + 0.4) continue
          if (y < lake.lake.elevation + 12) wet = Math.max(wet, 1 - smoothstep(6, GROVE_FERN.wetReach, Math.max(0, lake.edgeDist)))
        }
        share = Math.min(GROVE_FERN.most, share * (1 + GROVE_FERN.wet * wet)) * deep
        if (roll >= share) continue
        if (riverEdgeDistance(data, x, z, 2) < 1) continue
        if (ground.normalAt(x, z, normal).y < 0.82) continue
        let onPad = false
        for (const pad of data.layout.spawns) {
          const dx = wrapDelta(pad.x, x, size), dz = wrapDelta(pad.z, z, size), r = PAD_VEGETATION_FEATHER + reach
          if (dx * dx + dz * dz < r * r) { onPad = true; break }
        }
        if (onPad || nearEnclosurePlan(data, x, z, 6, y)) continue
        out.push(x, y, z, scale, (h2 >>> 10) & 15)
      }
    }
  }
  return Float32Array.from(out)
}
