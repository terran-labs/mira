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
import { isFeaturePermitted, resolveBiomeContext } from '../biomeCanon'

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
/** On the glaciated Alpine range (#1009): how far outside a lake's rim its ring is walked, metres, the ring's
 * samples, and the samples of open ground (45 degrees) that part one mountain from the next. */
const LAKE_SHORE = 24, SHORE_RING = 48, SHORE_GAP = 6
/** A lake's surface lies at least this far over the ground at its centre, metres: a natural hollow. */
const HOLLOW = 1.5
/** On the glaciated range it may lie this far under it instead. A glacier's valley floor is broad and flat,
 * with no hollow for the scan to find, and its lake is the bowl it dug there: `carvedHeight` digs it. */
const FLAT_FLOOR = 2.5
/** Whether a lake there would part the ground (`partsGround`): the grid it looks on and how far past the
 * lake's circle, metres; the steepest ground that counts as a way through (a Buggy's climb, 14 degrees);
 * and the smallest piece, square metres, that matters. */
const PART_STEP = 8, PART_REACH = 120, PART_CLIMB = 0.25, PART_AREA = 8000
/** Rim samples. */
const RIM_SAMPLES = 32
const RIM_COS = new Float64Array(RIM_SAMPLES)
const RIM_SIN = new Float64Array(RIM_SAMPLES)
for (let k = 0; k < RIM_SAMPLES; k++) {
  const a = (k / RIM_SAMPLES) * Math.PI * 2
  RIM_COS[k] = Math.cos(a)
  RIM_SIN[k] = Math.sin(a)
}
/** 8 cardinal/diagonal rim indices used for the coarse-to-fine pre-screen. */
const RIM_COARSE_STEP = 4
/** The bowl's outline as a share of the lake's radius, before its warp. */
const BOWL_SHARE = 0.8
/** Of the bowl's radius, where its bed meets the surface; beyond, its bank rises to the rim. */
const SHORE_AT = 0.86
/** How far over the surface the bowl's own bank stands at its outline, metres. */
const BANK_FOOT = 2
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
  /**
   * Ground over the bowl's edge is cut back at this grade (rise per metre) until it meets the hillside,
   * out to `reach` metres from the centre: a pond dug into a slope (sculpt.ts). Unset, ground past the
   * bowl is left as it stands.
   */
  bank?: { grade: number; reach: number }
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
function carvedHeight(lake: Pick<InlandLake, 'radius' | 'surface' | 'depth' | 'keepAbove' | 'bank'>, d: number, angle: number, ph: [number, number], h: number): number {
  const outline = lake.radius * BOWL_SHARE * (1 + 0.16 * Math.sin(3 * angle + ph[0]) + 0.09 * Math.sin(5 * angle + ph[1]))
  const q = d / outline
  if (q >= 1) return lake.bank ? Math.min(h, lake.surface + BANK_FOOT + (d - outline) * lake.bank.grade) : h
  let bowl: number
  if (q < SHORE_AT) {
    const t = q / SHORE_AT
    bowl = lake.surface - lake.depth * (1 - t * t) ** 1.4
  } else bowl = lake.surface + (q - SHORE_AT) / (1 - SHORE_AT) * BANK_FOOT
  if (bowl >= h) return h
  const u = Math.min(1, Math.max(0, (h - lake.surface) / (lake.keepAbove ?? KEEP_ABOVE)))
  const keep = u * u * (3 - 2 * u)
  return bowl + (h - bowl) * keep
}

/**
 * Whether a lake would part ground a vehicle now crosses into two pieces, as one filling the neck of a
 * valley does (#1009: the owner's world lost the whole valley behind its north eastern lake). Compares
 * the gentle ground round the lake before it is dug and after: one piece must not become two, each
 * bigger than a pocket. The ring in `closesValley` is quicker and misses necks under 120 m wide.
 */
function partsGround(s: HeightSampler, lake: { x: number; z: number; radius: number; surface: number; keepAbove?: number }, seed: number): boolean {
  const m = 2 * Math.ceil((lake.radius + PART_REACH) / PART_STEP) + 1, mid = (m - 1) / 2
  const ph = phases(lake.x, lake.z, seed), spec = { ...lake, depth: lakeDepth(lake.radius) }
  const now = new Float64Array(m * m), dug = new Float64Array(m * m)
  for (let j = 0; j < m; j++) for (let i = 0; i < m; i++) {
    const dx = (i - mid) * PART_STEP, dz = (j - mid) * PART_STEP, k = j * m + i
    now[k] = s.heightAt(lake.x + dx, lake.z + dz)
    dug[k] = carvedHeight(spec, Math.hypot(dx, dz), Math.atan2(dz, dx), ph, now[k])
  }
  const gentle = (h: Float64Array, k: number, i: number, j: number) => {
    const gx = (h[j * m + Math.min(m - 1, i + 1)] - h[j * m + Math.max(0, i - 1)]) / ((Math.min(m - 1, i + 1) - Math.max(0, i - 1)) * PART_STEP)
    const gz = (h[Math.min(m - 1, j + 1) * m + i] - h[Math.max(0, j - 1) * m + i]) / ((Math.min(m - 1, j + 1) - Math.max(0, j - 1)) * PART_STEP)
    return gx * gx + gz * gz <= PART_CLIMB * PART_CLIMB && (h === now || h[k] >= lake.surface || Math.hypot(i - mid, j - mid) * PART_STEP >= lake.radius)
  }
  /** Numbers the pieces of gentle ground from 1; `areas[piece]` in cells. */
  const pieces = (h: Float64Array) => {
    const of = new Int32Array(m * m), areas = [0], stack: number[] = []
    for (let j = 0; j < m; j++) for (let i = 0; i < m; i++) of[j * m + i] = gentle(h, j * m + i, i, j) ? -1 : 0
    for (let start = 0; start < m * m; start++) {
      if (of[start] !== -1) continue
      const piece = areas.length; areas.push(0); of[start] = piece; stack.push(start)
      while (stack.length) {
        const k = stack.pop()!, i = k % m; areas[piece]++
        if (i > 0 && of[k - 1] === -1) { of[k - 1] = piece; stack.push(k - 1) }
        if (i < m - 1 && of[k + 1] === -1) { of[k + 1] = piece; stack.push(k + 1) }
        if (k >= m && of[k - m] === -1) { of[k - m] = piece; stack.push(k - m) }
        if (k < m * (m - 1) && of[k + m] === -1) { of[k + m] = piece; stack.push(k + m) }
      }
    }
    return { of, areas }
  }
  const before = pieces(now), after = pieces(dug), least = PART_AREA / (PART_STEP * PART_STEP)
  // The big piece each old piece became; a second one means the lake stands between them.
  const became = new Int32Array(before.areas.length)
  for (let k = 0; k < m * m; k++) {
    const old = before.of[k], piece = after.of[k]
    if (!old || !piece || after.areas[piece] < least) continue
    if (became[old] && became[old] !== piece) return true
    became[old] = piece
  }
  return false
}

/** Choose the lakes for `data` (pure: reads the ground, roads, pad and water; writes nothing). */
export function planInlandLakes(data: TerrainData, seed = subSeed(data.seed, 0x1a4e)): InlandLake[] {
  const s = new HeightSampler(data)
  const size = data.size, half = size / 2
  const n = data.resolution, period = n - 1, cell = data.cell, invCell = 1 / cell
  const heights = data.heights
  const pad = data.layout.spawns[0]
  const dist = (ax: number, az: number, bx: number, bz: number) => Math.hypot(wrapDelta(ax, bx, size), wrapDelta(az, bz, size))
  const distSq = (ax: number, az: number, bx: number, bz: number) => {
    const dx = wrapDelta(ax, bx, size), dz = wrapDelta(az, bz, size)
    return dx * dx + dz * dz
  }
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
  const nearRoad = (x: number, z: number, radius: number, roadClear = ROAD_CLEAR): boolean => {
    const clearDelta = ROAD_CLEAR - roadClear
    const reach = Math.max(0, roadReach - clearDelta)
    const span = Math.ceil((radius + reach) / BUCKET)
    const bx = bucketOf(x), bz = bucketOf(z)
    for (let j = -span; j <= span; j++) {
      const row = ((((bz + j) % buckets) + buckets) % buckets) * buckets
      for (let i = -span; i <= span; i++) {
        const list = roadBuckets[row + (((bx + i) % buckets) + buckets) % buckets]
        for (let m = 0; m < list.length; m++) {
          const p = list[m]
          const rr = radius + p.r - clearDelta
          if (rr > 0 && distSq(x, z, p.x, p.z) < rr * rr) return true
        }
      }
    }
    return false
  }
  const water: { x: number; z: number; r: number }[] = []
  if (data.lava.lake) water.push({ x: data.lava.lake.x, z: data.lava.lake.z, r: data.lava.lake.radius })
  for (const p of data.lava.pools) water.push({ x: p.x, z: p.z, r: p.radius })
  // The glaciated Alpine range (#1009): a lake may lie under one mountain's foot but never across a
  // valley from wall to wall. Walk a ring LAKE_SHORE outside its water: mountain met in two separate
  // stretches means the lake would close the valley's floor. The pad's own lake did exactly that,
  // dug into the mouth of the valley out of the arrival meadow, and nothing beyond it was reached on
  // foot or wheel (seeds 7, 349433 and 271828).
  const shore = data.alpineLandforms?.shore
  const shoreIndex = (v: number) => shore ? ((Math.round((v + half) / (size / shore.n)) % shore.n) + shore.n) % shore.n : 0
  const ringRock = new Uint8Array(SHORE_RING), ringCos = new Float64Array(SHORE_RING), ringSin = new Float64Array(SHORE_RING)
  for (let k = 0; k < SHORE_RING; k++) { const a = k * (Math.PI * 2 / SHORE_RING); ringCos[k] = Math.cos(a); ringSin[k] = Math.sin(a) }
  const closesValley = (x: number, z: number, radius: number): boolean => {
    if (!shore) return false
    const ring = radius + LAKE_SHORE
    for (let k = 0; k < SHORE_RING; k++) {
      ringRock[k] = shore.room[shoreIndex(z + ringSin[k] * ring) * shore.n + shoreIndex(x + ringCos[k] * ring)] === 0 ? 1 : 0
    }
    // Stretches of mountain with at least SHORE_GAP samples of open ground between them: one foot
    // that wanders in and out of the ring is still one mountain.
    let stretches = 0
    for (let k = 0; k < SHORE_RING; k++) {
      if (!ringRock[k]) continue
      let open = 0
      while (open < SHORE_GAP && !ringRock[(k + 1 + open) % SHORE_RING]) open++
      if (open === SHORE_GAP) stretches++
    }
    return stretches > 1
  }
  const hollow = shore ? -FLAT_FLOOR : HOLLOW
  const parts = (c: Candidate) => !!shore && partsGround(s, c, seed)
  const gridAligned = Math.abs(SCAN_STEP * invCell - Math.round(SCAN_STEP * invCell)) < 1e-6
  const candidates: Candidate[] = []
  for (let z = -half; z < half; z += SCAN_STEP) {
    const iz0 = gridAligned ? (Math.round((z + half) * invCell) % period + period) % period : 0
    for (let x = -half; x < half; x += SCAN_STEP) {
      const ground = gridAligned
        ? heights[iz0 * n + ((Math.round((x + half) * invCell) % period + period) % period)]
        : s.heightAt(x, z)
      const minRimExact = ground + 0.8 + hollow // rimMin - 0.8 - ground >= hollow
      // Conservative slack for nearest-grid 8-sample pre-screen so exact candidates are never dropped.
      const minRimCoarse = minRimExact - 3.5
      for (const radius of LAKE_RADII) {
        // Clear of the pad and the world's own water (cheap), then a basin (the rim), then of roads.
        if (pad) {
          const padR = radius + PAD_CLEAR
          if (distSq(x, z, pad.x, pad.z) < padR * padR) continue
        }
        let nearWater = false
        for (let wi = 0; wi < water.length; wi++) {
          const w = water[wi]
          const wr = radius + w.r + LAKE_GAP / 2
          if (distSq(x, z, w.x, w.z) < wr * wr) { nearWater = true; break }
        }
        if (nearWater) continue
        const maxSpanExact = radius * 1.1
        const maxSpanCoarse = maxSpanExact + 7.0
        // Coarse 8-sample rim pre-screen via direct heights[iz * n + ix] indexing.
        let coarseMin = Infinity, coarseMax = -Infinity, rejected = false
        for (let k = 0; k < RIM_SAMPLES; k += RIM_COARSE_STEP) {
          const px = x + RIM_COS[k] * radius
          const pz = z + RIM_SIN[k] * radius
          let ix = Math.round((px + half) * invCell) % period
          if (ix < 0) ix += period
          let iz = Math.round((pz + half) * invCell) % period
          if (iz < 0) iz += period
          const h = heights[iz * n + ix]
          if (h < minRimCoarse) { rejected = true; break }
          if (h < coarseMin) coarseMin = h
          if (h > coarseMax) coarseMax = h
          if (coarseMax - coarseMin > maxSpanCoarse) { rejected = true; break }
        }
        if (rejected) continue
        // Exact 32-sample rim check (8 coarse angles first, then remaining 24) with immediate early abort.
        let rimMin = Infinity, rimMax = -Infinity
        for (let k = 0; k < RIM_SAMPLES; k += RIM_COARSE_STEP) {
          const h = s.heightAt(x + RIM_COS[k] * radius, z + RIM_SIN[k] * radius)
          if (h < minRimExact) { rejected = true; break }
          if (h < rimMin) rimMin = h
          if (h > rimMax) rimMax = h
          if (rimMax - rimMin > maxSpanExact) { rejected = true; break }
        }
        if (rejected) continue
        for (let k = 0; k < RIM_SAMPLES; k++) {
          if ((k & (RIM_COARSE_STEP - 1)) === 0) continue
          const h = s.heightAt(x + RIM_COS[k] * radius, z + RIM_SIN[k] * radius)
          if (h < minRimExact) { rejected = true; break }
          if (h < rimMin) rimMin = h
          if (h > rimMax) rimMax = h
          if (rimMax - rimMin > maxSpanExact) { rejected = true; break }
        }
        if (rejected) continue
        const surface = rimMin - 0.8
        const basin = surface - ground
        // A lake stands in a hollow or on a valley floor, not on a mountainside.
        if (basin < hollow || rimMax - rimMin > maxSpanExact) continue
        // Roads keep their own heights: the carve must not reach under one.
        if (nearRoad(x, z, radius)) continue
        // Last of the checks because it reads the most: asked of every place it was most of this pass.
        if (closesValley(x, z, radius)) continue
        const padDistance = pad ? dist(x, z, pad.x, pad.z) : Infinity
        candidates.push({ x, z, radius, surface, score: basin + radius * 0.08 - (rimMax - rimMin) * 0.05, padDistance })
        // On the glaciated range the largest that fits may part the ground, so the smaller ones stay in hand.
        if (!shore) break
      }
    }
  }
  candidates.sort((a, b) => b.score - a.score)
  const chosen: Candidate[] = []
  const fits = (c: Candidate) => chosen.every(o => dist(c.x, c.z, o.x, o.z) > c.radius + o.radius + LAKE_GAP)
  // The primary lake, beside the pad (#762): a lake on the pad's own valley floor, the nearest that
  // fits, which the arrival's descent faces and a player reaches by driving off the pad; failing one,
  // the best basin at a middle distance.
  const primary = (pad && valleyLake(data, s, pad, nearRoad, closesValley, parts, water, seed))
    ?? candidates.find(c => c.padDistance >= PRIMARY_NEAR + c.radius && c.padDistance <= PRIMARY_FAR + c.radius && !parts(c))
  if (primary) chosen.push(primary)
  for (const c of candidates) {
    if (chosen.length >= INLAND_LAKES_MAX) break
    if (c !== primary && fits(c) && !parts(c)) chosen.push(c)
  }
  return chosen.map(c => ({ x: c.x, z: c.z, radius: c.radius, surface: c.surface, depth: lakeDepth(c.radius), primary: c === primary, ...(c.keepAbove ? { keepAbove: c.keepAbove } : {}) }))
}

/** How far a valley lake's circle may lie from the pad's centre, metres (its flat is 26 m), and the bearings tried. */
const VALLEY_NEAR = 30, VALLEY_FAR = 320, VALLEY_BEARINGS = 64
const VALLEY_BEARING_COS = new Float64Array(VALLEY_BEARINGS)
const VALLEY_BEARING_SIN = new Float64Array(VALLEY_BEARINGS)
for (let b = 0; b < VALLEY_BEARINGS; b++) {
  const a = (b / VALLEY_BEARINGS) * Math.PI * 2
  VALLEY_BEARING_COS[b] = Math.cos(a)
  VALLEY_BEARING_SIN[b] = Math.sin(a)
}
/** Wet-ring sampling angles and radial fractions inside the lake bowl. */
const WET_RING_SAMPLES = 16
const WET_FRACS = [0.15, 0.35, 0.55, 0.75] as const
const WET_TOTAL = WET_RING_SAMPLES * WET_FRACS.length
const WET_RING_ANGLES = new Float64Array(WET_RING_SAMPLES)
const WET_RING_COS = new Float64Array(WET_RING_SAMPLES)
const WET_RING_SIN = new Float64Array(WET_RING_SAMPLES)
for (let k = 0; k < WET_RING_SAMPLES; k++) {
  const t = (k / WET_RING_SAMPLES) * Math.PI * 2
  WET_RING_ANGLES[k] = t
  WET_RING_COS[k] = Math.cos(t)
  WET_RING_SIN[k] = Math.sin(t)
}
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
 * Tier-2 fallback constants (#762): used ONLY when tier 1 finds no primary lake within 220 m of
 * the pad that actually holds carved water (e.g. tight road junctions or high flat valley floors
 * like Seed 4 where a 48 m / 6 m-deep / 14 m-keepAbove carve stays dry). Verified seeds with a
 * real tier-1 primary lake never enter tier 2.
 */
const TIER2_SHORE_MAX = 220
const TIER2_RADII = [48, 38] as const
const TIER2_ROAD_CLEAR = 10
const TIER2_WET = 0.26
const TIER2_KEEP = 18
const TIER2_PAD_OVER = 3.0

/** True when carving `c` actually produces real open water (not a dry bowl or tiny puddle). */
function valleyLakeHasWater(s: HeightSampler, c: Candidate, seed: number): boolean {
  const depth = lakeDepth(c.radius)
  const ph = phases(c.x, c.z, seed)
  const spec = { radius: c.radius, surface: c.surface, depth, keepAbove: c.keepAbove ?? KEEP_ABOVE }
  let wet = 0, maxDep = 0
  for (let k = 0; k < WET_RING_SAMPLES; k++) {
    const t = WET_RING_ANGLES[k], ct = WET_RING_COS[k], st = WET_RING_SIN[k]
    for (let fi = 0; fi < WET_FRACS.length; fi++) {
      const rr = c.radius * WET_FRACS[fi] * BOWL_SHARE
      const h = s.heightAt(c.x + ct * rr, c.z + st * rr)
      const ch = carvedHeight(spec, rr, t, ph, h)
      const dep = c.surface - ch
      if (dep > 0.15) {
        wet++
        if (dep > maxDep) maxDep = dep
      }
    }
  }
  return wet / WET_TOTAL >= 0.20 && maxDep >= 1.5
}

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
  nearRoad: (x: number, z: number, r: number, roadClear?: number) => boolean,
  closesValley: (x: number, z: number, r: number) => boolean,
  parts: (c: Candidate) => boolean,
  water: { x: number; z: number; r: number }[],
  seed: number,
): Candidate | undefined {
  const size = data.size
  const padY = s.heightAt(pad.x, pad.z)
  const minWet1 = Math.ceil(VALLEY_WET * WET_TOTAL)
  let best: Candidate | undefined, bestCost = Infinity
  for (const radius of [85, 65, 48]) {
    for (let d = VALLEY_NEAR + radius; d <= VALLEY_FAR + radius; d += 16) {
      // Lower bound on cost at this (radius, d) even if 100% of samples were wet; d only grows.
      if (d - radius - 60 - radius * 0.2 >= bestCost) break
      let needWet = minWet1
      if (bestCost < Infinity) {
        const beat = Math.floor((d - radius - radius * 0.2 - bestCost) * (WET_TOTAL / 60))
        if (beat > needWet) needWet = beat
      }
      for (let b = 0; b < VALLEY_BEARINGS; b++) {
        const x = pad.x + VALLEY_BEARING_COS[b] * d, z = pad.z + VALLEY_BEARING_SIN[b] * d
        let nearWater = false
        for (let wi = 0; wi < water.length; wi++) {
          const w = water[wi]
          const wr = radius + w.r + LAKE_GAP / 2
          const dx = wrapDelta(x, w.x, size), dz = wrapDelta(z, w.z, size)
          if (dx * dx + dz * dz < wr * wr) { nearWater = true; break }
        }
        if (nearWater) continue
        if (nearRoad(x, z, radius)) continue
        if (closesValley(x, z, radius)) continue
        let rimMin = Infinity
        for (let k = 0; k < RIM_SAMPLES; k++) {
          const h = s.heightAt(x + RIM_COS[k] * radius, z + RIM_SIN[k] * radius)
          if (h < rimMin) rimMin = h
        }
        // The water stands clear under the pad, so the pad and its apron stay dry and the bank is real.
        const surface = Math.min(rimMin - 0.8, padY - PAD_OVER)
        const wetThresh = surface + VALLEY_KEEP / 2
        // Enough of the bowl low enough to hold water once carved.
        let wet = 0, sampled = 0, aborted = false
        for (let k = 0; k < WET_RING_SAMPLES; k++) {
          const ct = WET_RING_COS[k], st = WET_RING_SIN[k]
          for (let fi = 0; fi < WET_FRACS.length; fi++) {
            sampled++
            const rr = radius * WET_FRACS[fi] * BOWL_SHARE
            if (s.heightAt(x + ct * rr, z + st * rr) < wetThresh) wet++
            if (wet + (WET_TOTAL - sampled) < needWet) { aborted = true; break }
          }
          if (aborted) break
        }
        if (aborted || wet / WET_TOTAL < VALLEY_WET) continue
        const c: Candidate = { x, z, radius, surface, score: 0, padDistance: d, keepAbove: VALLEY_KEEP }
        // Its shore nearest the pad first (whatever its size), and the more of its bowl that holds water
        // and the larger it is the better.
        const cost = d - radius - (wet / WET_TOTAL) * 60 - radius * 0.2
        if (cost < bestCost && !parts(c)) {
          bestCost = cost
          best = c
          const beat = Math.floor((d - radius - radius * 0.2 - bestCost) * (WET_TOTAL / 60))
          if (beat > needWet) needWet = beat
        }
      }
    }
  }
  if (best && best.padDistance - best.radius <= TIER2_SHORE_MAX && valleyLakeHasWater(s, best, seed)) {
    return best
  }

  // Tier-2 compact tarn fallback: only runs when tier 1 found no near-pad lake holding real water.
  const minWet2 = Math.ceil(TIER2_WET * WET_TOTAL)
  const rimBuf = new Float64Array(RIM_SAMPLES)
  let best2: Candidate | undefined, best2Cost = Infinity
  for (const radius of TIER2_RADII) {
    const depth = lakeDepth(radius)
    for (let d = VALLEY_NEAR + radius; d <= TIER2_SHORE_MAX + radius; d += 16) {
      if (d - radius - 60 - radius * 0.2 >= best2Cost) break
      let needWet = minWet2
      if (best2Cost < Infinity) {
        const beat = Math.floor((d - radius - radius * 0.2 - best2Cost) * (WET_TOTAL / 60))
        if (beat > needWet) needWet = beat
      }
      for (let b = 0; b < VALLEY_BEARINGS; b++) {
        const x = pad.x + VALLEY_BEARING_COS[b] * d, z = pad.z + VALLEY_BEARING_SIN[b] * d
        let nearWater = false
        for (let wi = 0; wi < water.length; wi++) {
          const w = water[wi]
          const wr = radius + w.r + LAKE_GAP / 2
          const dx = wrapDelta(x, w.x, size), dz = wrapDelta(z, w.z, size)
          if (dx * dx + dz * dz < wr * wr) { nearWater = true; break }
        }
        if (nearWater) continue
        if (nearRoad(x, z, radius, TIER2_ROAD_CLEAR)) continue
        if (closesValley(x, z, radius)) continue
        let rimMin = Infinity
        for (let k = 0; k < RIM_SAMPLES; k++) {
          const h = s.heightAt(x + RIM_COS[k] * radius, z + RIM_SIN[k] * radius)
          rimBuf[k] = h
          if (h < rimMin) rimMin = h
        }
        rimBuf.sort()
        const rimP10 = rimBuf[3]
        // Keep below both rimMin (no rim spill) and rimP10 - 0.6 / padY - 3.0 (dry pad).
        const surface = Math.min(rimMin - 0.6, rimP10 - 0.6, padY - TIER2_PAD_OVER)
        const ph = phases(x, z, seed)
        const spec = { radius, surface, depth, keepAbove: TIER2_KEEP }
        let wet = 0, maxDep = 0, sampled = 0, aborted = false
        for (let k = 0; k < WET_RING_SAMPLES; k++) {
          const t = WET_RING_ANGLES[k], ct = WET_RING_COS[k], st = WET_RING_SIN[k]
          for (let fi = 0; fi < WET_FRACS.length; fi++) {
            sampled++
            const rr = radius * WET_FRACS[fi] * BOWL_SHARE
            const h = s.heightAt(x + ct * rr, z + st * rr)
            const ch = carvedHeight(spec, rr, t, ph, h)
            const dep = surface - ch
            if (dep > 0.15) {
              wet++
              if (dep > maxDep) maxDep = dep
            }
            if (wet + (WET_TOTAL - sampled) < needWet) { aborted = true; break }
          }
          if (aborted) break
        }
        if (aborted || wet / WET_TOTAL < TIER2_WET || maxDep < 1.8) continue
        const c: Candidate = { x, z, radius, surface, score: 0, padDistance: d, keepAbove: TIER2_KEEP }
        const cost = d - radius - (wet / WET_TOTAL) * 60 - radius * 0.2
        if (cost < best2Cost && !parts(c)) {
          best2Cost = cost
          best2 = c
          const beat = Math.floor((d - radius - radius * 0.2 - best2Cost) * (WET_TOTAL / 60))
          if (beat > needWet) needWet = beat
        }
      }
    }
  }
  return best2 ?? best
}

/**
 * The ground one lake touches as its carving would leave it: `visit` gets each cell, its new height
 * and its distance from the centre. Ground that `hold` keeps (0 to 1, heldGround.ts) stays up, so the
 * water laps round it.
 */
export function lakeGround(data: TerrainData, lake: InlandLake, seed: number, visit: (cell: number, height: number, d: number) => boolean | void, hold: Float32Array | null = null): void {
  const n = data.resolution, cell = data.cell, half = data.size / 2
  const out = lake.bank ? lake.bank.reach : lake.radius
  const ph = phases(lake.x, lake.z, seed)
  const reach = Math.ceil(out / cell) + 1
  const ci = Math.round((lake.x + half) / cell), cj = Math.round((lake.z + half) / cell)
  const period = n - 1
  for (let dj = -reach; dj <= reach; dj++) {
    for (let di = -reach; di <= reach; di++) {
      const dx = di * cell + (ci * cell - half - lake.x), dz = dj * cell + (cj * cell - half - lake.z)
      const d = Math.hypot(dx, dz)
      if (d >= out) continue
      const i = (((cj + dj) % period) + period) % period, j = (((ci + di) % period) + period) % period
      const k = i * n + j
      // Past the bowl only ground over the foot of the bank can change: most of a bank's reach is this quick.
      if (d >= lake.radius && data.heights[k] <= lake.surface + BANK_FOOT) continue
      const was = data.heights[k], dug = carvedHeight(lake, d, Math.atan2(dz, dx), ph, was)
      if (visit(k, hold ? was + (dug - was) * (1 - hold[k]) : dug, d) === false) return // The caller has its answer.
    }
  }
}

/** Lower the ground under one lake: a warped bowl to its depth, its bank graded back up to the ground. */
export function carveLake(data: TerrainData, lake: InlandLake, seed: number, hold: Float32Array | null = null): void {
  const n = data.resolution
  lakeGround(data, lake, seed, (cell, height) => { data.heights[cell] = height }, hold)
  // Keep the tile's repeated last row and column in step with the first.
  for (let i = 0; i < n; i++) {
    data.heights[i * n + (n - 1)] = data.heights[i * n]
    data.heights[(n - 1) * n + i] = data.heights[i]
  }
}

/** The inland lakes pass: wet landlocked worlds permitted by Biome Canon (#1296 P1). */
export const inlandLakesPass: TerrainPass = {
  name: 'inlandLakes',
  run(data: TerrainData): void {
    if (data.settings.dry > 0 || !isLandlocked(data.settings)) return
    if (!isFeaturePermitted(resolveBiomeContext({ settings: data.settings }), 'geology:inland-lakes')) return
    const seed = subSeed(data.seed, 0x1a4e)
    const lakes = planInlandLakes(data, seed)
    for (const lake of lakes) {
      carveLake(data, lake, seed)
      data.lava.pools.push({ x: lake.x, z: lake.z, radius: lake.radius, surface: lake.surface })
    }
    data.inlandLakes = lakes
  },
}
