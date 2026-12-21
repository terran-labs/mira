/**
 * Lakes and tarns across a landlocked world (#762, the owner: an Alpine world "probably doesn't
 * even need an ocean. It should probably just have lakes distributed throughout").
 *
 * A core pass, for any world with terrain.landlocked. It looks over the generated ground for
 * basins, keeps a few spread across the planet (one, the primary, beside the arrival pad) and
 * shapes each: its surface just below the lowest point of its rim, so the water stands in the
 * basin and its shore follows the ground's own contour, never a circle; and a bowl carved under
 * that surface, its outline warped, 6 to 22 m deep by its size. The carve only lowers ground, and only ground near the water: slopes over it stand
 * as they were, so no bank is cut into a wall.
 *
 * Each lake becomes one of the world's pools (lava.ts: the liquid lookup, the water level map and
 * the still-water surface already know pools), and so one of its water bodies (water/waterBody.ts).
 * Lakes keep clear of roads (the roads pass has run), the arrival pad, the world's other water
 * and each other, so no road, pad or other lake is drowned.
 */
import type { TerrainData, TerrainPass } from './generate'
import { HeightSampler } from './sampler'
import { hash2, subSeed } from './noise'
import { wrapDelta } from '../../../shared/wrap'
import { isLandlocked } from './settings'

/** Lakes to keep, primary included (the world's own lake and pools are extra). */
export const INLAND_LAKES_MIN = 3
export const INLAND_LAKES_MAX = 4
/** Radii a lake is tried at, metres, largest first. */
const LAKE_RADII = [130, 105, 85, 65, 48]
/** Candidate centres every this many metres. */
const SCAN_STEP = 24
/** The primary lake's distance from the arrival pad, metres. */
const PRIMARY_NEAR = 160, PRIMARY_FAR = 460
/** Clearances, metres: from a road's centre line past its half width, from the pad, between lakes. */
const ROAD_CLEAR = 14, PAD_CLEAR = 70, LAKE_GAP = 140
/** Rim samples. */
const RIM_SAMPLES = 32
/** The bowl's outline as a share of the lake's radius, before its warp. */
const BOWL_SHARE = 0.8
/** Of the bowl's radius, where its bed meets the surface; beyond, its bank rises to the rim. */
const SHORE_AT = 0.86
/**
 * Ground this far over the surface, metres, is left as it stands; below it the carve fades in. A carve
 * that cut every bank down to two metres over the water left sheer walls, striped by the ground's
 * cells, wherever a lake's circle reached into a mountain flank (#762): a graded bank would have had
 * to cut 60 to 150 m back into the peaks. Deepening only the ground near the water lets the shore
 * follow the ground's own contour and leaves the slopes over it untouched.
 */
const KEEP_ABOVE = 8

export interface InlandLake {
  x: number
  z: number
  radius: number
  surface: number
  depth: number
  primary: boolean
  /** Ground this far over the surface is left standing (KEEP_ABOVE unless set; wider for a valley lake). */
  keepAbove?: number
}

/** Depth of a lake's bed below its surface, metres, by its radius: 6 for a tarn, 22 for the largest. */
export function lakeDepth(radius: number): number {
  return Math.min(22, Math.max(6, 6 + (radius - LAKE_RADII[LAKE_RADII.length - 1]) * (16 / (LAKE_RADII[0] - LAKE_RADII[LAKE_RADII.length - 1]))))
}

interface Candidate { x: number; z: number; radius: number; surface: number; score: number; padDistance: number; keepAbove?: number }

/** The lake outline's warp phases (seeded by its centre), shared by the plan and the carve. */
function phases(x: number, z: number, seed: number): [number, number] {
  return [hash2(Math.round(x), Math.round(z), seed) * Math.PI * 2, hash2(Math.round(z), Math.round(x), seed + 1) * Math.PI * 2]
}

/**
 * The carved height of ground `h` at `d` metres from a lake's centre at `angle`: inside the warped bowl,
 * the bowl to its depth (rising to the surface at the shore, then to two metres over it at the bowl's
 * edge), faded out as the natural ground rises toward KEEP_ABOVE over the surface. Never higher than
 * `h`, and equal to it beyond the bowl and wherever the ground stands high.
 */
function carvedHeight(lake: { radius: number; surface: number; depth: number; keepAbove?: number }, d: number, angle: number, ph: [number, number], h: number): number {
  const outline = lake.radius * BOWL_SHARE * (1 + 0.16 * Math.sin(3 * angle + ph[0]) + 0.09 * Math.sin(5 * angle + ph[1]))
  const q = d / outline
  if (q >= 1) return h
  let bowl: number
  if (q < SHORE_AT) {
    const t = q / SHORE_AT
    bowl = lake.surface - lake.depth * (1 - t * t) ** 1.4
  } else bowl = lake.surface + (q - SHORE_AT) / (1 - SHORE_AT) * 2
  if (bowl >= h) return h
  const u = Math.min(1, Math.max(0, (h - lake.surface) / (lake.keepAbove ?? KEEP_ABOVE)))
  const keep = u * u * (3 - 2 * u)
  return bowl + (h - bowl) * keep
}

/** Choose the lakes for `data` (pure: reads the ground, roads, pad and water; writes nothing). */
export function planInlandLakes(data: TerrainData, seed = subSeed(data.seed, 0x1a4e)): InlandLake[] {
  const s = new HeightSampler(data)
  const size = data.size, half = size / 2
  const pad = data.layout.spawns[0]
  const dist = (ax: number, az: number, bx: number, bz: number) => Math.hypot(wrapDelta(ax, bx, size), wrapDelta(az, bz, size))
  // Road points in 64 m buckets: a candidate looks only at the buckets its clearance reaches.
  const BUCKET = 64, buckets = Math.max(1, Math.round(size / BUCKET))
  const roadBuckets: { x: number; z: number; r: number }[][] = Array.from({ length: buckets * buckets }, () => [])
  const bucketOf = (v: number) => ((Math.floor((v + half) / BUCKET) % buckets) + buckets) % buckets
  let roadReach = 0
  for (const road of data.roads) {
    const r = road.width / 2 + ROAD_CLEAR
    if (r > roadReach) roadReach = r
    for (const p of road.points) roadBuckets[bucketOf(p.z) * buckets + bucketOf(p.x)].push({ x: p.x, z: p.z, r })
  }
  const nearRoad = (x: number, z: number, radius: number): boolean => {
    const span = Math.ceil((radius + roadReach) / BUCKET)
    const bx = bucketOf(x), bz = bucketOf(z)
    for (let j = -span; j <= span; j++) for (let i = -span; i <= span; i++) {
      const list = roadBuckets[(((bz + j) % buckets) + buckets) % buckets * buckets + (((bx + i) % buckets) + buckets) % buckets]
      for (const p of list) if (dist(x, z, p.x, p.z) < radius + p.r) return true
    }
    return false
  }
  const water: { x: number; z: number; r: number }[] = []
  if (data.lava.lake) water.push({ x: data.lava.lake.x, z: data.lava.lake.z, r: data.lava.lake.radius })
  for (const p of data.lava.pools) water.push({ x: p.x, z: p.z, r: p.radius })
  const candidates: Candidate[] = []
  for (let z = -half; z < half; z += SCAN_STEP) {
    for (let x = -half; x < half; x += SCAN_STEP) {
      const ground = s.heightAt(x, z)
      for (const radius of LAKE_RADII) {
        // Clear of the pad and the world's own water (cheap), then a basin (the rim), then of roads.
        if (pad && dist(x, z, pad.x, pad.z) < radius + PAD_CLEAR) continue
        if (water.some(w => dist(x, z, w.x, w.z) < radius + w.r + LAKE_GAP / 2)) continue
        // The rim's lowest point sets the surface; the centre must lie well under it (a basin).
        let rimMin = Infinity, rimMax = -Infinity
        for (let k = 0; k < RIM_SAMPLES; k++) {
          const a = (k / RIM_SAMPLES) * Math.PI * 2
          const h = s.heightAt(x + Math.cos(a) * radius, z + Math.sin(a) * radius)
          if (h < rimMin) rimMin = h
          if (h > rimMax) rimMax = h
        }
        const surface = rimMin - 0.8
        const basin = surface - ground
        // A lake stands in a hollow or on a valley floor, not on a mountainside.
        if (basin < 1.5 || rimMax - rimMin > radius * 1.1) continue
        // Roads keep their own heights: the carve must not reach under one.
        if (nearRoad(x, z, radius)) continue
        const padDistance = pad ? dist(x, z, pad.x, pad.z) : Infinity
        candidates.push({ x, z, radius, surface, score: basin + radius * 0.08 - (rimMax - rimMin) * 0.05, padDistance })
        break
      }
    }
  }
  candidates.sort((a, b) => b.score - a.score)
  const chosen: Candidate[] = []
  const fits = (c: Candidate) => chosen.every(o => dist(c.x, c.z, o.x, o.z) > c.radius + o.radius + LAKE_GAP)
  // The primary lake, beside the pad (#762): a lake on the pad's own valley floor, the nearest that
  // fits, which the arrival's descent faces and a player reaches by driving off the pad; failing one,
  // the best basin at a middle distance.
  const primary = (pad && valleyLake(data, s, pad, nearRoad, water))
    ?? candidates.find(c => c.padDistance >= PRIMARY_NEAR + c.radius && c.padDistance <= PRIMARY_FAR + c.radius)
  if (primary) chosen.push(primary)
  for (const c of candidates) {
    if (chosen.length >= INLAND_LAKES_MAX) break
    if (c !== primary && fits(c)) chosen.push(c)
  }
  return chosen.map(c => ({ x: c.x, z: c.z, radius: c.radius, surface: c.surface, depth: lakeDepth(c.radius), primary: c === primary, ...(c.keepAbove ? { keepAbove: c.keepAbove } : {}) }))
}

/** How far a valley lake's circle may lie from the pad's centre, metres (its flat is 26 m), and the bearings tried. */
const VALLEY_NEAR = 30, VALLEY_FAR = 320, VALLEY_BEARINGS = 64
/** Of a valley lake's circle, the least share whose ground lies low enough to become water. */
const VALLEY_WET = 0.35
/**
 * A valley lake deepens ground up to this far over its surface (half of it becomes water), metres:
 * the pad's apron stands 3 to 5 m over the pad itself, and a cut that low, spread over the band,
 * is a gentle bank.
 */
const VALLEY_KEEP = 14
/** How far a valley lake's water lies under the pad at least, metres. */
const PAD_OVER = 4

/**
 * A lake on the pad's own valley floor, for a world whose basins all lie above the pad (every Alpine
 * seed: the pad sits at the valley's floor, its basins on benches 25 to 80 m up, whose water cannot be
 * seen from below). Its surface sits under the lowest of its rim and PAD_OVER under the pad. The carve
 * deepens only ground near that level (carvedHeight), so where the circle reaches a mountain foot
 * the slope becomes its shore; it needs enough low ground inside to hold real water. Of the places
 * that fit, the nearest, its shore at the pad's flat.
 *
 * Its water is not seen from the settled chase camera: the world is drawn round (about 770 m radius
 * for a 2 km tile), and from 2.4 m over the pad the pad's own edge hides any water more than about
 * 0.8 m under it. It is seen through the arrival's descent, which faces it from 520 m, and from the
 * shore a few seconds' drive off the pad.
 */
function valleyLake(
  data: TerrainData, s: HeightSampler, pad: { x: number; z: number },
  nearRoad: (x: number, z: number, r: number) => boolean, water: { x: number; z: number; r: number }[],
): Candidate | undefined {
  const size = data.size
  const padY = s.heightAt(pad.x, pad.z)
  let best: Candidate | undefined, bestCost = Infinity
  for (const radius of [85, 65, 48]) {
    for (let d = VALLEY_NEAR + radius; d <= VALLEY_FAR + radius; d += 16) {
      for (let b = 0; b < VALLEY_BEARINGS; b++) {
        const a = (b / VALLEY_BEARINGS) * Math.PI * 2
        const x = pad.x + Math.cos(a) * d, z = pad.z + Math.sin(a) * d
        if (water.some(w => Math.hypot(wrapDelta(x, w.x, size), wrapDelta(z, w.z, size)) < radius + w.r + LAKE_GAP / 2)) continue
        let rimMin = Infinity
        for (let k = 0; k < RIM_SAMPLES; k++) {
          const t = (k / RIM_SAMPLES) * Math.PI * 2
          rimMin = Math.min(rimMin, s.heightAt(x + Math.cos(t) * radius, z + Math.sin(t) * radius))
        }
        // The water stands clear under the pad, so the pad and its apron stay dry and the bank is real.
        const surface = Math.min(rimMin - 0.8, padY - PAD_OVER)
        // Enough of the bowl low enough to hold water once carved.
        let wet = 0, all = 0
        for (let k = 0; k < 16; k++) for (const f of [0.15, 0.35, 0.55, 0.75]) {
          const t = (k / 16) * Math.PI * 2
          all++
          if (s.heightAt(x + Math.cos(t) * radius * f * BOWL_SHARE, z + Math.sin(t) * radius * f * BOWL_SHARE) < surface + VALLEY_KEEP / 2) wet++
        }
        if (wet / all < VALLEY_WET) continue
        if (nearRoad(x, z, radius)) continue
        const c: Candidate = { x, z, radius, surface, score: 0, padDistance: d, keepAbove: VALLEY_KEEP }
        // Its shore nearest the pad first (whatever its size), and the more of its bowl that holds water
        // and the larger it is the better.
        const cost = d - radius - (wet / all) * 60 - radius * 0.2
        if (cost < bestCost) { bestCost = cost; best = c }
      }
    }
  }
  return best
}

/** Lower the ground under one lake: a warped bowl to its depth, its bank graded back up to the ground. */
export function carveLake(data: TerrainData, lake: InlandLake, seed: number): void {
  const n = data.resolution, cell = data.cell, half = data.size / 2, size = data.size
  const ph = phases(lake.x, lake.z, seed)
  const reach = Math.ceil(lake.radius / cell) + 1
  const ci = Math.round((lake.x + half) / cell), cj = Math.round((lake.z + half) / cell)
  const period = n - 1
  for (let dj = -reach; dj <= reach; dj++) {
    for (let di = -reach; di <= reach; di++) {
      const dx = di * cell + (ci * cell - half - lake.x), dz = dj * cell + (cj * cell - half - lake.z)
      const d = Math.hypot(dx, dz)
      if (d >= lake.radius) continue
      const i = (((cj + dj) % period) + period) % period, j = (((ci + di) % period) + period) % period
      const k = i * n + j
      data.heights[k] = carvedHeight(lake, d, Math.atan2(dz, dx), ph, data.heights[k])
    }
  }
  // Keep the tile's repeated last row and column in step with the first.
  for (let i = 0; i < n; i++) {
    data.heights[i * n + (n - 1)] = data.heights[i * n]
    data.heights[(n - 1) * n + i] = data.heights[i]
  }
  void size
}

/** The inland lakes pass: landlocked worlds only. */
export const inlandLakesPass: TerrainPass = {
  name: 'inlandLakes',
  run(data: TerrainData): void {
    if (!isLandlocked(data.settings)) return
    const seed = subSeed(data.seed, 0x1a4e)
    const lakes = planInlandLakes(data, seed)
    for (const lake of lakes) {
      carveLake(data, lake, seed)
      data.lava.pools.push({ x: lake.x, z: lake.z, radius: lake.radius, surface: lake.surface })
    }
    data.inlandLakes = lakes
  },
}
