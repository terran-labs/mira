/**
 * Lakes and tarns across a landlocked world (#762, the owner: an Alpine world "probably doesn't
 * even need an ocean. It should probably just have lakes distributed throughout").
 *
 * A core pass, for any world with terrain.landlocked. It looks over the generated ground for
 * basins, keeps a few spread across the planet (one, the primary, chosen so a player arriving at
 * the pad sees its water where any can be seen) and shapes each: its surface just below the lowest
 * point of its rim, so the water stands in the basin and its shore follows the ground's own
 * contour, never a circle; and a bowl carved under that surface, its outline warped, 6 to 22 m deep
 * by its size. The carve only lowers ground, and only ground near the water: slopes over it stand
 * as they were, so no bank is cut into a wall.
 *
 * Each lake becomes one of the world's pools (lava.ts: the liquid lookup, the water level map and
 * the still-water surface already know pools), and so one of its water bodies (water/waterBody.ts).
 * Lakes keep clear of roads (the roads pass has run), the arrival pad, the world's other water
 * and each other, so no road, pad or other lake is drowned.
 */
import { SPAWN_FLAT_RADIUS, type TerrainData, type TerrainPass } from './generate'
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
/** Arrival eye height over the pad, metres, and the farthest a primary lake may lie (#762: in view). */
const EYE = 2.4, PRIMARY_LIMIT = 760
/**
 * Clearance a sight line keeps over the ground, metres: the meadow's grass stands up to a metre, and a
 * line that only grazed the ground (0.5 m) left the water hidden behind it on every arrival frame.
 */
const SIGHT_CLEAR = 1.5
/**
 * The drawn planet's roundness, as world.curve's default (src/world/curve.ts, not imported here: the
 * generator runs without the renderer). The world is drawn round, about 770 m across for a 2 km
 * tile, so the arrival camera's horizon is only some 60 m off: water further out sinks behind the
 * curve whatever the ground does (#762), and the sight line allows for it.
 */
const DRAWN_ROUNDNESS = 0.75

export interface InlandLake {
  x: number
  z: number
  radius: number
  surface: number
  depth: number
  primary: boolean
  /** Ground this far over the surface is left standing (KEEP_ABOVE unless set; wider for a valley lake). */
  keepAbove?: number
  /** A shallow swale cut along the arrival sight line, from the pad's eye to the water (valley lakes). */
  notch?: Notch
}

/** A sight line from the pad's eye (x0, y0, z0) to a point on the water (x1, z1), y1 its drawn height (the planet's curve). */
export interface Notch { x0: number; y0: number; z0: number; x1: number; y1: number; z1: number }

/** Depth of a lake's bed below its surface, metres, by its radius: 6 for a tarn, 22 for the largest. */
export function lakeDepth(radius: number): number {
  return Math.min(22, Math.max(6, 6 + (radius - LAKE_RADII[LAKE_RADII.length - 1]) * (16 / (LAKE_RADII[0] - LAKE_RADII[LAKE_RADII.length - 1]))))
}

interface Candidate { x: number; z: number; radius: number; surface: number; score: number; padDistance: number; keepAbove?: number; notch?: Notch }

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
  // The primary lake, in view of the pad (#762: arriving on a lakeside overlook): a lake on the pad's
  // own valley floor, just under it, the nearest that fits; else the nearest basin whose water a
  // player sees on arrival (a ridge or a bench hid it on every seed when chosen by distance alone);
  // failing both, the best basin at the right distance.
  const inReach = candidates.filter(c => c.padDistance >= PRIMARY_NEAR + c.radius && c.padDistance <= PRIMARY_LIMIT)
  const seen = pad ? inReach.filter(c => lakeInSight(data, s, pad, c, seed)).sort((a, b) => a.padDistance - b.padDistance) : []
  const primary = (pad && valleyLake(data, s, pad, seed, nearRoad, water)) ?? seen[0] ?? inReach.find(c => c.padDistance <= PRIMARY_FAR + c.radius)
  if (primary) chosen.push(primary)
  for (const c of candidates) {
    if (chosen.length >= INLAND_LAKES_MAX) break
    if (c !== primary && fits(c)) chosen.push(c)
  }
  return chosen.map(c => ({ x: c.x, z: c.z, radius: c.radius, surface: c.surface, depth: lakeDepth(c.radius), primary: c === primary, ...(c.keepAbove ? { keepAbove: c.keepAbove } : {}), ...(c.notch ? { notch: c.notch } : {}) }))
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
/**
 * The deepest swale a valley lake may cut through the pad's apron so its water shows on arrival, and
 * its half width, metres. The pad sits in a hollow 3 to 4 m under the ground round it (the shape's
 * spawn flat), whose rim hid even a lake beside it from the chase camera.
 */
const NOTCH_MAX = 5, NOTCH_HALF_WIDTH = 22
/** How far a valley lake's water lies under the pad at least, metres. */
const PAD_OVER = 4

/**
 * A lake on the pad's own valley floor, for a world whose basins all lie above the pad (every Alpine
 * seed: the pad sits at the valley's floor, its basins on benches 25 to 80 m up, whose water cannot be
 * seen from below). Its surface sits just under the lowest of its rim and under the pad. The carve
 * deepens only ground near that level (carvedHeight), so where the circle reaches a mountain foot
 * the slope becomes its shore; it needs enough low ground inside to hold real water. Of the places
 * the player sees on arrival, the nearest: the pad becomes its overlook.
 */
function valleyLake(
  data: TerrainData, s: HeightSampler, pad: { x: number; z: number }, seed: number,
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
        // The pad stands as an overlook over the water: a metre or two under it read as a sliver lost in
        // the grass from the arrival camera (#762), so the water sits PAD_OVER below the pad at least.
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
        const line = sightLine(data, s, pad, c, seed)
        if (!line || line.depth > NOTCH_MAX) continue
        if (line.depth > 0) {
          // The swale must keep off roads, which keep their own heights.
          const n = line.notch, len = Math.hypot(wrapDelta(n.x0, n.x1, size), wrapDelta(n.z0, n.z1, size))
          // The sight line itself must not cross a road (a road keeps its height, so it would stand in
          // the view); a road beside the swale is spared by the carve (carveNotch).
          let road = false
          for (let t = SPAWN_FLAT_RADIUS + 4; t <= len && !road; t += 6) {
            const f = t / len
            road = nearRoad(n.x0 + wrapDelta(n.x0, n.x1, size) * f, n.z0 + wrapDelta(n.z0, n.z1, size) * f, -ROAD_CLEAR + 4)
          }
          if (road) continue
          c.notch = n
        }
        // Nearest first: the pad becomes an overlook a metre or two over the water.
        const cost = d - radius - (wet / all) * 60
        if (cost < bestCost) { bestCost = cost; best = c }
      }
    }
    if (best) return best
  }
  return best
}

/**
 * Whether a player at the pad sees the lake's water: a sight line from eye height over the pad to the
 * water's near side (the bowl's middle, toward the pad and to either side of it) clears the ground,
 * the ground inside the lake's own carve taken as carved.
 */
export function lakeInSight(data: TerrainData, s: HeightSampler, pad: { x: number; z: number }, c: Candidate, seed: number): boolean {
  return sightLine(data, s, pad, c, seed)?.depth === 0
}

/**
 * The best sight line from the pad's eye to the lake's water and how deep a cut it would need to
 * clear the ground (0 when already clear), or null when the water lies too high to be seen at all.
 */
function sightLine(data: TerrainData, s: HeightSampler, pad: { x: number; z: number }, c: Candidate, seed: number): { depth: number; notch: Notch } | null {
  const size = data.size
  const ph = phases(c.x, c.z, seed), shape = { radius: c.radius, surface: c.surface, depth: lakeDepth(c.radius), keepAbove: c.keepAbove }
  const ground = (x: number, z: number) => {
    const h = s.heightAt(x, z)
    // wrapDelta(from, to) is to - from: here the point relative to the lake's centre, as carveLake.
    const dx = wrapDelta(c.x, x, size), dz = wrapDelta(c.z, z, size), d = Math.hypot(dx, dz)
    return d < c.radius ? carvedHeight(shape, d, Math.atan2(dz, dx), ph, h) : h
  }
  const eyeY = s.heightAt(pad.x, pad.z) + EYE
  // Water is seen from above it: a lake on a bench over the pad shows only its bank (seed 373048's,
  // 60 m up, read as a rock wall). Ask for a view down onto it of at least a degree.
  if (eyeY - c.surface < Math.max(2, (c.padDistance - c.radius) * 0.0175)) return null
  const toPad = Math.atan2(wrapDelta(c.z, pad.z, size), wrapDelta(c.x, pad.x, size))
  // On the drawn planet a point x metres off sinks x^2 / 2R below the eye's level.
  const bend = 1 / (2 * (size / (2 * Math.sqrt(Math.PI))) / DRAWN_ROUNDNESS)
  let best: { depth: number; notch: Notch } | null = null
  for (const share of [0.7, 0.45]) for (const off of [0, -0.5, 0.5]) {
    const a = toPad + off, r = c.radius * BOWL_SHARE * share
    const tx = c.x + Math.cos(a) * r, tz = c.z + Math.sin(a) * r
    const dx = wrapDelta(pad.x, tx, size), dz = wrapDelta(pad.z, tz, size), len = Math.hypot(dx, dz)
    const ty = c.surface + 0.3 - len * len * bend
    if (eyeY - ty < Math.max(2, len * 0.0175)) continue
    const steps = Math.ceil(len / 4)
    let depth = 0
    for (let i = 2; i < steps; i++) {
      const t = i / steps, x = len * t
      depth = Math.max(depth, ground(pad.x + dx * t, pad.z + dz * t) - x * x * bend - (eyeY + (ty - eyeY) * t - SIGHT_CLEAR))
    }
    if (!best || depth < best.depth) best = { depth, notch: { x0: pad.x, y0: eyeY, z0: pad.z, x1: tx, y1: ty, z1: tz } }
    if (depth === 0) break
  }
  return best
}

/**
 * Cut a shallow swale along a sight line: ground over the line (less a clearance) is lowered toward it,
 * fully along the middle and fading out to NOTCH_HALF_WIDTH either side. The pad's own flat is left,
 * and so is ground within a road's shoulder: a road keeps its own height.
 */
export function carveNotch(data: TerrainData, n: Notch): void {
  const res = data.resolution, cell = data.cell, half = data.size / 2, size = data.size, period = res - 1
  const lx = wrapDelta(n.x0, n.x1, size), lz = wrapDelta(n.z0, n.z1, size), len = Math.hypot(lx, lz)
  const ux = lx / len, uz = lz / len
  const bend = 1 / (2 * (size / (2 * Math.sqrt(Math.PI))) / DRAWN_ROUNDNESS)
  const near: { x: number; z: number; r: number }[] = []
  for (const road of data.roads) for (const p of road.points) {
    const px = wrapDelta(n.x0, p.x, size), pz = wrapDelta(n.z0, p.z, size)
    if (Math.hypot(px, pz) < len + NOTCH_HALF_WIDTH + 40) near.push({ x: px, z: pz, r: road.width / 2 + 6 })
  }
  const reach = Math.ceil((len + NOTCH_HALF_WIDTH) / cell) + 1
  const ci = Math.round((n.x0 + half) / cell), cj = Math.round((n.z0 + half) / cell)
  for (let dj = -reach; dj <= reach; dj++) {
    for (let di = -reach; di <= reach; di++) {
      const px = di * cell + (ci * cell - half - n.x0), pz = dj * cell + (cj * cell - half - n.z0)
      const along = px * ux + pz * uz
      if (along < SPAWN_FLAT_RADIUS + 4 || along > len) continue
      const side = Math.abs(px * uz - pz * ux)
      if (side >= NOTCH_HALF_WIDTH) continue
      if (near.some(r => Math.hypot(px - r.x, pz - r.z) < r.r)) continue
      const u = Math.min(1, Math.max(0, (NOTCH_HALF_WIDTH - side) / (NOTCH_HALF_WIDTH * 0.6)))
      const f = u * u * (3 - 2 * u)
      // The line as drawn (n.y1 is the water's drawn height), back on the flat ground under it.
      const lineY = n.y0 + (n.y1 - n.y0) * (along / len) + along * along * bend - SIGHT_CLEAR - 0.5
      const i = (((cj + dj) % period) + period) % period, j = (((ci + di) % period) + period) % period
      const k = i * res + j
      const h = data.heights[k]
      if (h > lineY) data.heights[k] = h - (h - lineY) * f
    }
  }
  for (let i = 0; i < res; i++) {
    data.heights[i * res + (res - 1)] = data.heights[i * res]
    data.heights[(res - 1) * res + i] = data.heights[i]
  }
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
      if (lake.notch) carveNotch(data, lake.notch)
      data.lava.pools.push({ x: lake.x, z: lake.z, radius: lake.radius, surface: lake.surface })
    }
    data.inlandLakes = lakes
  },
}
