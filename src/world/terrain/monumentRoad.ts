/**
 * The road to the monument, routed over the ground (#1009).
 *
 * The classic approach (planMonumentApproach, architectureLayout.ts) is one straight line from a
 * road to the monument, graded whatever stands in its way. On mountain ground that line runs
 * through ridges: measured 24 December 2026 on the twelve census seeds of shipped Alpine, the
 * monument pass cut its own approach 29 to 191 m deep on eight of them, a road along the floor of
 * a slot that ends at the monument and nowhere else.
 *
 * With roads that arrive the monument's road is searched the way the outer approaches are
 * (roadArrivals.ts): one search over an 8 m lattice of the ground as the monument pass finds it,
 * started from every road already laid, under the same limits of grade, side slope and earthwork.
 * A candidate site is a site only if such a road reaches it; the monument pass asks here before
 * it takes one. Where no candidate on the world has a road, the monument stands without one, as
 * it does on the kinds that never had an approach.
 *
 * The junction follows the rule of #1060: the road being left is never moved, and in the 12 m
 * beside its flat the new road's ground eases from that road's own height. The new road's
 * profile is pinned to the road it leaves for as long as it runs inside that reach, so the
 * junction is that road's surface carried sideways and no step is left across either flat.
 *
 * Integer and IEEE arithmetic only (no trigonometry, no Math.hypot), like the rest of the
 * planner: the room server and every client must lay the same road.
 */
import type { TerrainData } from './generate'
import { smoothstep } from './noise'
import { sq } from './raster'
import { MAX_GRADE, ROAD_FLAT_HALF, ROAD_SHOULDER, ROAD_WIDTH } from './roadConstants'
import {
  BENCH_BANK, BENCH_BATTER, DI, DJ, DLEN, LS, MAX_EARTHWORK, ROAD_CLEAR, ROUND_TIGHT, ROUND_WIDE,
  SEARCH_CROSS, SEARCH_GRADE, TAUT_SPAN,
} from './roadArrivals'
import { profile, smoothPlan, type Road, type RoadPoint } from './roads'
import type { HeightSampler } from './sampler'

/** What the monument pass made of its road, for the test and the tools. Nothing in the game reads it. */
export interface MonumentRoadNote {
  /** Index into data.roads of the road laid, or -1 where the monument stands without one. */
  road: number
  /** Candidate sites passed over because no road within the limits reaches them. */
  passed: number
  /** Why the sites passed over had no road: reason and count. */
  why: Record<string, number>
  /** Points of the laid road, from its start, that run inside the reach of the road it leaves. */
  mouth: number
  /**
   * Where the site taken stood in the order it was found by: which tier of the placer's rules
   * gave it (0 is the strictest) and its place in that tier's list (1 is tried first).
   */
  tier: number
  rank: number
  /** True where the site taken is the one a straight approach would have been cut to. */
  first: boolean
  /** Every site tried and passed over, in order, with its tier, its rank there and why it has no road. */
  tries: { x: number; z: number; tier: number; rank: number; why: string }[]
}

/**
 * For tools/monument-road-sites.ts only, to print what other site rules would give. No build
 * writes this; '' is the rule as built.
 *  - 'placer': the first site with a road in the placer's own order, with no site tried ahead
 *    of the rest and the sites outside the preferred band in their seeded order (the rule as
 *    first built, 24 December 2026: it moved the monument on nine of twelve shipped Alpine
 *    worlds, to duller ground on several).
 *  - 'band by relief': as built, but the preferred band is tried by the relief round each site,
 *    highest first, not in its seeded order.
 *  - 'relief first': the same order, and no site is tried ahead of it: the straight approach's
 *    own pick has no say.
 */
export const MONUMENT_ROAD_PROBE = { rule: '' as '' | 'placer' | 'band by relief' | 'relief first' }

declare module './generate' {
  interface TerrainData {
    /** The monument's routed road, where roads that arrive laid or refused one (monumentRoad.ts). */
    monumentRoad?: MonumentRoadNote
  }
}

/** A monument road is no shorter than this many 4 m points: room for the junction and a run. */
const POINTS_LEAST = 8
/** The furthest a monument road may run inside the reach of the road it leaves, in 4 m points. */
const MOUTH_MOST = 20
/** Where the wheels of the widest builds run either side of the centre line, metres. */
const WHEEL_LINE = 6
/**
 * The steepest a wheel line may be planned, rise over run: 12 degrees. On the inside of a bend
 * the centre line's rise is made over a shorter run (a 20% grade round a 30 m bend is 25% on the
 * inside wheel line, which is the 14 degrees a wheeled vehicle stands on), so the planner reads
 * the wheel lines as well and keeps two degrees under that limit for what grading on 4 m cells
 * adds. A straight road at the 20% cap (11.3 degrees) passes.
 */
const WHEEL_GRADE = 0.2126
/** Road points are bucketed on a grid of this pitch, metres, to find the nearest one. */
const BUCKET = 32

interface XZ { x: number; z: number }

/** Finds the nearest point on the centre lines of the roads already laid. */
function roadFinder(data: TerrainData) {
  const half = data.size / 2
  const side = Math.ceil(data.size / BUCKET) + 1
  const buckets: (number[] | undefined)[] = new Array(side * side)
  const roads = data.roads
  roads.forEach((road, r) => road.points.forEach((p, t) => {
    const key = Math.floor((p.z + half) / BUCKET) * side + Math.floor((p.x + half) / BUCKET)
    if (key < 0 || key >= buckets.length) return
    ;(buckets[key] ??= []).push(r, t)
  }))
  const out = { x: 0, z: 0, d: 0 }
  /** The nearest centre line point within `within` metres of (x, z), or null. The result is reused. */
  return (x: number, z: number, within: number): { x: number; z: number; d: number } | null => {
    const bi = Math.floor((x + half) / BUCKET), bj = Math.floor((z + half) / BUCKET)
    let best = within * within, road = -1, point = -1
    for (let j = bj - 1; j <= bj + 1; j++) for (let i = bi - 1; i <= bi + 1; i++) {
      if (i < 0 || j < 0 || i >= side || j >= side) continue
      const list = buckets[j * side + i]
      if (!list) continue
      for (let k = 0; k < list.length; k += 2) {
        const p = roads[list[k]].points[list[k + 1]]
        const d = sq(p.x - x) + sq(p.z - z)
        if (d < best) { best = d; road = list[k]; point = list[k + 1] }
      }
    }
    if (road < 0) return null
    // The nearest point of the two segments that meet at the nearest vertex.
    const pts = roads[road].points, closed = roads[road].closed, count = pts.length
    const a = pts[point]
    out.x = a.x; out.z = a.z; out.d = best
    for (const step of [-1, 1]) {
      let other = point + step
      if (other < 0 || other >= count) { if (!closed) continue; other = (other + count) % count }
      const b = pts[other]
      const ex = b.x - a.x, ez = b.z - a.z, len2 = ex * ex + ez * ez
      if (len2 < 1e-9) continue
      let t = ((x - a.x) * ex + (z - a.z) * ez) / len2
      t = t < 0 ? 0 : t > 1 ? 1 : t
      const px = a.x + ex * t, pz = a.z + ez * t
      const d = sq(px - x) + sq(pz - z)
      if (d < out.d) { out.x = px; out.z = pz; out.d = d }
    }
    out.d = Math.sqrt(out.d)
    return out
  }
}

/** Distance to the nearest road as the passes before left it, read at the nearest grid cell. */
function roadDistAt(data: TerrainData, x: number, z: number): number {
  const half = data.size / 2, n = data.resolution
  const i = Math.max(0, Math.min(n - 1, Math.round((x + half) / data.cell)))
  const j = Math.max(0, Math.min(n - 1, Math.round((z + half) / data.cell)))
  return data.roadDist[j * n + i]
}

export interface MonumentRoadPlanner {
  /** The road to a site, from the road it leaves to the site's centre, or null (see `why`). */
  to(site: { x: number; y: number; z: number; radius: number }): Road | null
  /** Why the last site asked about has no road. */
  why: string
  /** Points of the last road built that run inside the reach of the road it leaves. */
  mouth: number
}

/**
 * Search the ground once from every road laid, then answer for any site whether a road within
 * the limits reaches it. `open` says where a road may go at all (off liquid, off the pads).
 */
export function monumentRoadPlanner(data: TerrainData, s: HeightSampler, open: (x: number, z: number) => boolean): MonumentRoadPlanner {
  const half = data.size / 2, wet = data.settings.dry === 0
  const reach = ROAD_FLAT_HALF + ROAD_SHOULDER
  const n = Math.floor(data.size / LS), N = n * n
  const X = (i: number) => -half + i * LS
  const H = new Float32Array(N), GX = new Float32Array(N), GZ = new Float32Array(N)
  const blocked = new Uint8Array(N)
  const stride = LS / data.cell, res = data.resolution
  if (Number.isInteger(stride) && (n - 1) * stride <= res - 1) {
    for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) H[j * n + i] = data.heights[j * stride * res + i * stride]
  } else {
    for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) H[j * n + i] = s.heightAt(X(i), X(j))
  }
  for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) {
    const k = j * n + i, x = X(i), z = X(j)
    if (i === 0 || j === 0 || i === n - 1 || j === n - 1) { blocked[k] = 1; continue }
    GX[k] = (H[k + 1] - H[k - 1]) / (2 * LS)
    GZ[k] = (H[k + n] - H[k - n]) / (2 * LS)
    // The road stays on the monument's own tile, off the sea and off whatever `open` refuses.
    if (Math.abs(x) > half - 50 || Math.abs(z) > half - 50) blocked[k] = 1
    else if (wet && H[k] < 2.6) blocked[k] = 1
    else if (!open(x, z)) blocked[k] = 1
  }

  // Every road laid is a place to start from, except at a turnout or a summit place: those are
  // level discs a road ends at, and a junction cut through one would take its room to turn.
  // `near`: beside a road. `onRoad`: within 7.2 m of a road point, a band no search step crosses
  // (the longest step is 11.3 m, and both its ends would have to stand outside a band 14.4 m wide).
  // `source`: the points of that band a road may start from, each with its nearest road point.
  const near = new Uint8Array(N), onRoad = new Uint8Array(N)
  const source = new Int32Array(N).fill(-1), sourceD = new Float32Array(N).fill(Infinity)
  const starts: RoadPoint[] = []
  const places = [...(data.roadTurnouts ?? []), ...(data.roadSummit && !data.roadSummit.refused ? [data.roadSummit] : [])]
  const span = Math.ceil(ROAD_CLEAR / LS)
  const band = sq(LS * 0.9)
  for (const road of data.roads) for (const p of road.points) {
    const ci = Math.round((p.x + half) / LS), cj = Math.round((p.z + half) / LS)
    const atPlace = places.some(t => sq(t.x - p.x) + sq(t.z - p.z) < sq(t.radius + reach + LS))
    for (let j = Math.max(1, cj - span); j <= Math.min(n - 2, cj + span); j++) {
      for (let i = Math.max(1, ci - span); i <= Math.min(n - 2, ci + span); i++) {
        const k = j * n + i
        const d = sq(X(i) - p.x) + sq(X(j) - p.z)
        if (d <= ROAD_CLEAR * ROAD_CLEAR) near[k] = 1
        if (d > band) continue
        onRoad[k] = 1
        if (blocked[k] || atPlace || d >= sourceD[k]) continue
        sourceD[k] = d
        if (source[k] < 0) { source[k] = starts.length; starts.push(p) } else starts[source[k]] = p
      }
    }
  }

  // One search from all of them at once: the cost of the cheapest road to every point of ground.
  const dist = new Float64Array(N).fill(Infinity), prev = new Int32Array(N).fill(-1)
  const heapKey = new Float64Array(N * 4), heapNode = new Int32Array(N * 4)
  let heapSize = 0
  const less = (a: number, b: number) => heapKey[a] < heapKey[b] || (heapKey[a] === heapKey[b] && heapNode[a] < heapNode[b])
  const swap = (a: number, b: number) => {
    const key = heapKey[a], node = heapNode[a]
    heapKey[a] = heapKey[b]; heapNode[a] = heapNode[b]; heapKey[b] = key; heapNode[b] = node
  }
  const push = (key: number, node: number) => {
    if (heapSize >= heapKey.length) return
    let a = heapSize++
    heapKey[a] = key; heapNode[a] = node
    while (a > 0) { const p = (a - 1) >> 1; if (!less(a, p)) break; swap(a, p); a = p }
  }
  const pop = (): number => {
    const node = heapNode[0]
    heapSize--
    if (heapSize > 0) {
      heapKey[0] = heapKey[heapSize]; heapNode[0] = heapNode[heapSize]
      let a = 0
      for (;;) {
        const l = 2 * a + 1, r = l + 1
        let m = a
        if (l < heapSize && less(l, m)) m = l
        if (r < heapSize && less(r, m)) m = r
        if (m === a) break
        swap(a, m); a = m
      }
    }
    return node
  }
  for (let k = 0; k < N; k++) if (source[k] >= 0) { dist[k] = 0; push(0, k) }
  while (heapSize > 0) {
    const key = heapKey[0], k = pop()
    if (key > dist[k]) continue
    const i = k % n, j = (k - i) / n
    for (let d = 0; d < 8; d++) {
      const q = (j + DJ[d]) * n + i + DI[d]
      // A road never crosses another on its way: it starts from the nearest one.
      if (blocked[q] || onRoad[q]) continue
      const len = DLEN[d]
      const grade = Math.abs(H[q] - H[k]) / len
      if (grade > SEARCH_GRADE) continue
      const ex = DI[d] * LS / len, ez = DJ[d] * LS / len
      const cross = (Math.abs(GZ[k] * ex - GX[k] * ez) + Math.abs(GZ[q] * ex - GX[q] * ez)) / 2
      if (cross > SEARCH_CROSS) continue
      // Beside a road costs more, so the new road leaves the old one and does not run along it.
      const cost = dist[k] + len * (near[q] ? 3 : 1) * (1 + 8 * (grade > 0.07 ? grade - 0.07 : 0) + 2.5 * cross)
      if (cost < dist[q]) { dist[q] = cost; prev[q] = k; push(cost, q) }
    }
  }

  const groundAt = (x: number, z: number): number => {
    const gx = (x + half) / LS, gz = (z + half) / LS
    const i = Math.max(0, Math.min(n - 2, Math.floor(gx))), j = Math.max(0, Math.min(n - 2, Math.floor(gz)))
    const fx = gx - i, fz = gz - j, k = j * n + i
    return (H[k] * (1 - fx) + H[k + 1] * fx) * (1 - fz) + (H[k + n] * (1 - fx) + H[k + n + 1] * fx) * fz
  }
  /** Whether a road may run straight from `p` to `q`: the tests the search put to each of its steps, every 4 m. */
  const chordOK = (p: XZ, q: XZ): boolean => {
    const len = Math.sqrt(sq(q.x - p.x) + sq(q.z - p.z))
    if (len < 1e-6) return true
    const ex = (q.x - p.x) / len, ez = (q.z - p.z) / len
    const steps = Math.ceil(len / 4), step = len / steps
    let before = groundAt(p.x, p.z)
    for (let t = 1; t <= steps; t++) {
      const x = p.x + ex * step * t, z = p.z + ez * step * t
      const k = Math.round((z + half) / LS) * n + Math.round((x + half) / LS)
      if (blocked[k] || near[k]) return false
      const here = groundAt(x, z)
      if (Math.abs(here - before) > SEARCH_GRADE * step) return false
      if (Math.abs(GZ[k] * ex - GX[k] * ez) > SEARCH_CROSS) return false
      before = here
    }
    return true
  }
  /** Pull the searched line taut: each stretch becomes its chord where the chord passes `chordOK`. */
  const taut = (line: XZ[]): XZ[] => {
    const out = [line[0]]
    let a = 0
    while (a < line.length - 1) {
      let b = a + 1
      for (let span = TAUT_SPAN; span > 1; span = span > 3 ? span >> 1 : span - 1) {
        const far = Math.min(line.length - 1, a + span)
        if (far > a + 1 && chordOK(line[a], line[far])) { b = far; break }
      }
      out.push(line[b])
      a = b
    }
    return out
  }

  const nearestRoad = roadFinder(data)
  const planner: MonumentRoadPlanner = { to, why: '', mouth: 0 }
  const refuse = (why: string): null => { planner.why = why; return null }

  function shape(line: XZ[], site: { x: number; y: number; z: number; radius: number }, passes: number): Road | null {
    // Resample at the planner's spacing.
    const points: RoadPoint[] = [{ x: line[0].x, y: 0, z: line[0].z }]
    let carry = 0
    for (let t = 1; t < line.length; t++) {
      const p = line[t - 1], q = line[t]
      const len = Math.sqrt(sq(q.x - p.x) + sq(q.z - p.z))
      if (len < 1e-6) continue
      let at = 4 - carry
      for (; at <= len; at += 4) points.push({ x: p.x + (q.x - p.x) * at / len, y: 0, z: p.z + (q.z - p.z) * at / len })
      carry = len - (at - 4)
    }
    const tail = line[line.length - 1], last = points[points.length - 1]
    if (sq(last.x - tail.x) + sq(last.z - tail.z) > 1) points.push({ x: tail.x, y: 0, z: tail.z })
    else { last.x = tail.x; last.z = tail.z }
    if (points.length < POINTS_LEAST) return refuse('too short to hold a junction')
    if ((points.length - 1) * 4 > 0.3 * data.size + site.radius) return refuse('longer than a monument road may be')
    // Round the corners off, then take the ground's height. Both ends stay where they are.
    smoothPlan(points, s, false, passes)
    for (let t = 2; t < points.length - 2; t++) {
      const k = Math.round((points[t].z + half) / LS) * n + Math.round((points[t].x + half) / LS)
      if (blocked[k]) return refuse('the rounded line leaves open ground')
    }
    // The mouth: while the new road runs inside the reach of the road it leaves, it stands at
    // that road's own height (the ground on its centre line at the nearest point).
    let mouth = 0
    while (mouth < points.length && roadDistAt(data, points[mouth].x, points[mouth].z) < reach) mouth++
    if (mouth < 1) mouth = 1
    if (mouth > MOUTH_MOST || mouth > points.length - 3) return refuse('runs along the road it leaves')
    // Past the mouth it keeps clear of every road: a second road's reach would be a second
    // junction, which the profile is not pinned for.
    // (A cell short of the reach: the distance is read at the nearest cell, which at the edge of
    // the mouth may be a cell further in than the point.)
    for (let t = mouth; t < points.length; t++) {
      if (roadDistAt(data, points[t].x, points[t].z) < reach - data.cell) return refuse('comes back beside a road')
    }
    for (let t = 0; t < mouth; t++) {
      const on = nearestRoad(points[t].x, points[t].z, reach + 4)
      // No centre line that near: the reach is a turnout's or a bench's own ground. Not a junction.
      if (!on) return refuse('leaves the road across a turnout')
      points[t].y = s.heightAt(on.x, on.z)
    }
    profile(points.slice(mouth - 1), false, points[mouth - 1].y, site.y)
    for (let t = 0; t < points.length; t++) {
      const p = points[t]
      if (wet && p.y < 2.2) return refuse('below the waterline')
      // In the mouth too: carrying the old road's height out to the edge of its reach is a cut
      // or a fill of its own wherever that road runs across a slope.
      if (Math.abs(p.y - s.heightAt(p.x, p.z)) > MAX_EARTHWORK) return refuse('needs a cut or fill over 9 m')
      if (t === 0) continue
      const q = points[t - 1]
      const run = Math.sqrt(sq(p.x - q.x) + sq(p.z - q.z))
      if (run < 1e-4 || Math.abs(p.y - q.y) > (MAX_GRADE + 1e-4) * run) return refuse('over the grade cap once smoothed')
      // Half way between the points as well: a rib 3 m wide stands between two of them.
      if (Math.abs((p.y + q.y) / 2 - s.heightAt((p.x + q.x) / 2, (p.z + q.z) / 2)) > MAX_EARTHWORK) return refuse('needs a cut or fill over 9 m')
    }
    // The wheel lines, across every pair of neighbouring segments: the steeper of the two grades
    // over the run between the segments' middles, carried 6 m to either side by each segment's own
    // normal. Straight, that run is the centre line's; on the inside of a bend it is shorter.
    for (let t = 1; t < points.length - 1; t++) {
      const a = points[t - 1], b = points[t], c = points[t + 1]
      const l1 = Math.sqrt(sq(b.x - a.x) + sq(b.z - a.z)), l2 = Math.sqrt(sq(c.x - b.x) + sq(c.z - b.z))
      const t1x = (b.x - a.x) / l1, t1z = (b.z - a.z) / l1, t2x = (c.x - b.x) / l2, t2z = (c.z - b.z) / l2
      const steep = Math.max(Math.abs(b.y - a.y) / l1, Math.abs(c.y - b.y) / l2)
      const mx = (c.x - a.x) / 2, mz = (c.z - a.z) / 2
      const span = Math.sqrt(mx * mx + mz * mz)
      for (const side of [-WHEEL_LINE, WHEEL_LINE]) {
        const run = Math.sqrt(sq(mx - side * (t2z - t1z)) + sq(mz + side * (t2x - t1x)))
        if (steep * span > WHEEL_GRADE * run) return refuse('too steep on a wheel line through a bend')
      }
    }
    planner.mouth = mouth
    return { kind: 'plain', closed: false, width: ROAD_WIDTH, points, fords: [] }
  }

  function to(site: { x: number; y: number; z: number; radius: number }): Road | null {
    // The lattice point the road comes in by: the cheapest settled one within two steps of the site.
    const ci = Math.round((site.x + half) / LS), cj = Math.round((site.z + half) / LS)
    let end = -1, least = Infinity
    for (let j = cj - 2; j <= cj + 2; j++) for (let i = ci - 2; i <= ci + 2; i++) {
      if (i < 1 || j < 1 || i >= n - 1 || j >= n - 1) continue
      const k = j * n + i
      if (dist[k] === Infinity || source[k] >= 0) continue
      const cost = dist[k] + 3 * Math.sqrt(sq(X(i) - site.x) + sq(X(j) - site.z))
      if (cost < least) { least = cost; end = k }
    }
    if (end < 0) return refuse('no road within the grade and side slope limits reaches it')
    // From the old road's centre line, by the searched points, to the site's centre.
    const back: XZ[] = []
    let k = end
    for (; source[k] < 0; k = prev[k]) back.push({ x: X(k % n), z: X((k - (k % n)) / n) })
    const start = starts[source[k]]
    const line: XZ[] = [{ x: start.x, z: start.z }]
    for (let t = back.length - 1; t >= 0; t--) line.push(back[t])
    // The last searched point gives way to the centre where they all but coincide.
    if (sq(back[0].x - site.x) + sq(back[0].z - site.z) < sq(LS)) line.pop()
    line.push({ x: site.x, z: site.z })
    const pulled = taut(line)
    // Corners rounded to a road's radius where the rounded line passes every check; otherwise tightly.
    return shape(pulled, site, ROUND_WIDE) ?? shape(pulled, site, ROUND_TIGHT)
  }
  return planner
}

/**
 * Grade a monument road planned above and take its finished heights. Every new height is worked
 * out from the ground as it stood before any is written. A cell on another road's flat is never
 * moved. In the 12 m beside such a flat the new road's ground eases from that road's height to
 * its own profile by distance from that road, on the new flat and in its shoulder alike, and the
 * shoulder there is held between a face of BENCH_BATTER and a bank of BENCH_BANK from the new
 * flat's edge (the rule of #1060). Everywhere else it is graded as flattenRoads grades any road.
 */
export function gradeMonumentRoad(data: TerrainData, s: HeightSampler, road: Road): void {
  const { heights, roadDist, resolution: n, cell: c } = data
  const half = data.size / 2, wet = data.settings.dry === 0
  const reach = ROAD_FLAT_HALF + ROAD_SHOULDER, r2 = reach * reach
  const pts = road.points
  let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity
  for (const p of pts) {
    if (p.x < minX) minX = p.x
    if (p.x > maxX) maxX = p.x
    if (p.z < minZ) minZ = p.z
    if (p.z > maxZ) maxZ = p.z
  }
  const i0 = Math.max(0, Math.floor((minX - reach + half) / c)), i1 = Math.min(n - 1, Math.ceil((maxX + reach + half) / c))
  const j0 = Math.max(0, Math.floor((minZ - reach + half) / c)), j1 = Math.min(n - 1, Math.ceil((maxZ + reach + half) / c))
  const w = i1 - i0 + 1, h = j1 - j0 + 1
  if (w < 1 || h < 1) return
  // Distance to the new centre line, and the profile's height at the nearest point of it.
  const dist = new Float32Array(w * h).fill(Infinity), target = new Float32Array(w * h)
  for (let t = 0; t < pts.length - 1; t++) {
    const a = pts[t], b = pts[t + 1]
    const ex = b.x - a.x, ez = b.z - a.z, len2 = ex * ex + ez * ez
    const a0 = Math.max(i0, Math.floor((Math.min(a.x, b.x) - reach + half) / c)), a1 = Math.min(i1, Math.ceil((Math.max(a.x, b.x) + reach + half) / c))
    const b0 = Math.max(j0, Math.floor((Math.min(a.z, b.z) - reach + half) / c)), b1 = Math.min(j1, Math.ceil((Math.max(a.z, b.z) + reach + half) / c))
    for (let j = b0; j <= b1; j++) for (let i = a0; i <= a1; i++) {
      const x = i * c - half, z = j * c - half
      let u = len2 > 0 ? ((x - a.x) * ex + (z - a.z) * ez) / len2 : 0
      // Nothing behind the start: that is the far side of the road being left, and its bank is its own.
      if (t === 0 && u < 0) continue
      u = u < 0 ? 0 : u > 1 ? 1 : u
      const d2 = sq(a.x + ex * u - x) + sq(a.z + ez * u - z)
      if (d2 > r2) continue
      const k = (j - j0) * w + (i - i0)
      const d = Math.sqrt(d2)
      if (d >= dist[k]) continue
      dist[k] = d
      target[k] = a.y + (b.y - a.y) * u
    }
  }
  const nearestRoad = roadFinder(data)
  const next = new Float32Array(w * h)
  const write = new Uint8Array(w * h)
  for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) {
    const k = (j - j0) * w + (i - i0)
    const d = dist[k]
    if (!(d < reach)) continue
    const g = j * n + i
    const was = heights[g], beside = roadDist[g]
    // The sea is not filled or painted. The old road's flat stays as it is.
    if (wet && was < 1) { dist[k] = Infinity; continue }
    if (beside <= ROAD_FLAT_HALF) continue
    const edge = 1 - smoothstep(ROAD_FLAT_HALF, reach, d)
    let level = target[k]
    let mouth = false
    if (beside < reach) {
      const x = i * c - half, z = j * c - half
      const on = nearestRoad(x, z, reach + 4)
      if (!on) {
        // A turnout's or a bench's verge: blended as the classic approach blends beside a road.
        next[k] = was + (level - was) * edge * smoothstep(ROAD_FLAT_HALF, reach, beside)
        write[k] = 1
        continue
      }
      const old = s.heightAt(on.x, on.z)
      level = old + (level - old) * smoothstep(ROAD_FLAT_HALF, reach, beside)
      mouth = true
    }
    if (d <= ROAD_FLAT_HALF) next[k] = level
    else {
      const blended = was + (level - was) * edge
      const out = d - ROAD_FLAT_HALF
      next[k] = mouth ? Math.max(level - out * BENCH_BANK, Math.min(level + out * BENCH_BATTER, blended)) : blended
    }
    write[k] = 1
  }
  for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) {
    const k = (j - j0) * w + (i - i0)
    if (!(dist[k] < reach)) continue
    const g = j * n + i
    if (write[k]) heights[g] = next[k]
    if (dist[k] < roadDist[g]) roadDist[g] = dist[k]
  }
  // The road's points take the ground they now stand on, as every laid road's do.
  for (const p of pts) p.y = s.heightAt(p.x, p.z)
}
