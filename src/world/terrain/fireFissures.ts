/**
 * Fire's fissures and lava lines (#898): where the mountains glow, traced once per world on the
 * real ground. This replaces the lattice of joints that covered every mountain alike.
 *
 * What is traced, and why it reads as a volcano:
 *
 * 1. Mountains are found on the finished height field (a summit that stands clear of the ground
 *    round it). Many get nothing at all: most of a volcano is black at night.
 * 2. A fissure starts beside a summit and runs along the mountain's highest shoulder, the way a rift
 *    zone does. It is laid as offset segments with rock bridges between them. Each segment is a
 *    long lens: hottest and widest in its middle, pinched to nothing at both ends.
 * 3. Where a fissure leaks, a stream runs from it by steepest descent over the actual heights, so it
 *    follows the gullies. Streams that meet join and go on as one; no two lines ever cross. A stream
 *    cools along its way and ends.
 *
 * The result is kept twice. `lines` holds every polyline with its heat (tests, the map, anyone who
 * wants the truth). `field` is one small grid over the whole tile that wraps with the world, read
 * once per pixel by the ground and once per survey by the animals (fireLight.ts):
 *
 *   (x, z of the vector from the texel to the nearest point of a line, heat there, metres to it)
 *
 * The vector is the part that matters. Beside a straight line it changes linearly with position, so
 * the filtered read gives the distance to the line exactly, however coarse the grid: a line half a
 * metre wide stays sharp on texels eight metres across. The plain distance beside it catches the one
 * failure of that trick (between two lines the vectors cancel) and carries the wide warm glow.
 *
 * The field has two sheets, because one cannot hold two lines that touch: where a stream leaves its
 * fissure the nearest line changes from texel to texel, the filtered vectors disagree, and the stream
 * is drawn torn from its source. So a fissure's segments lie on the first sheet and the streams on the
 * second, and a stream that runs into another changes sheet half way. The ground reads both and draws
 * the nearer line. Two sheets of 256 by 256 half floats are 1 MiB.
 *
 * Heat is signed. Above zero the line is an open crack that glows from its depth. Below zero it is
 * lava at the surface: a leaking segment and the streams it feeds.
 *
 * Nothing here changes relief, roads, pads, lava or plants: the pass reads them and writes only
 * `data.fireFissures`. Only Fire and old Obsidian worlds have any; the rest get null and pay nothing.
 */
import type { TerrainData, TerrainPass } from './generate'
import { SPAWN_BLEND_RADIUS } from './generate'
import { fissurePick, fractures } from './fireCrust'
import { wrapDelta } from './landforms'
import { hash2, rng, subSeed } from './noise'
import { distanceToPolylineCapped } from './raster'
import { LOOK_KALRAITH, LOOK_OBSIDIAN } from './regionalGeology'
import { HeightSampler } from './sampler'
import { sampleGrid, volcanicSoilShareAt } from './surface'

/** Texels per side of the field, the size of the bank fields it shares a texture with (lavaBanks.ts). A power of two: indices wrap by a mask. */
export const FISSURE_N = 256
/** The field knows a line out to this many texels from it. */
export const FISSURE_REACH_CELLS = 5
export const FISSURE_SHEETS = 2

/**
 * Half the width in metres of a line whose heat is `heat` (signed, see the file note). One function
 * for the ground, the animals' light and the tests.
 */
export const FISSURE_WIDTH = { crack: [0.05, 1.25], flow: [0.22, 1.25] } as const
export function fissureHalfWidth(heat: number): number {
  const [thin, wide] = heat < 0 ? FISSURE_WIDTH.flow : FISSURE_WIDTH.crack
  const h = Math.min(1, Math.abs(heat))
  return h <= 0 ? 0 : thin + (wide - thin) * h
}

export interface FissureMountain {
  x: number
  z: number
  /** Summit height. */
  y: number
  /** How far out its flanks run. */
  radius: number
  /** Height the summit stands above the ground round it. */
  rise: number
}

export interface FissureLine {
  /** `crack`: an open segment of a fissure. `flow`: a leaking segment or a stream of lava. */
  kind: 'crack' | 'flow'
  /** True for a stream that runs downhill; false for a segment of a fissure. */
  stream: boolean
  /** Index into `mountains`, or -1 on a low pressure ridge. */
  mountain: number
  /** The fissure this line belongs to: its segments and its streams share one number. */
  family: number
  /** A stream's source line, or -1. */
  parent: number
  /** The line a stream ends in, or -1. */
  joins: number
  /** Which of the field's two sheets holds it. Lines that touch lie on different sheets (see the file note). */
  sheet: 0 | 1
  /** x, y, z, heat (unsigned, 0..1) per point. */
  points: Float32Array
}

export interface FireFissures {
  /** Heat beneath opposing banks rather than an exposed mountainside. */
  ridgeFloors?: boolean
  n: number
  /** Metres per texel. */
  cell: number
  size: number
  /** Two sheets, one after the other. Four floats per texel, row major with z rows, texel (i, j) centred at -size/2 + (i + 0.5) * cell. */
  field: Float32Array
  lines: FissureLine[]
  mountains: FissureMountain[]
  /** Milliseconds spent finding mountains, tracing lines and writing the field, for profiling. */
  ms: [number, number, number]
}

const TAU = Math.PI * 2

/**
 * Do a-b and c-d cross at a point inside both? A meeting at an end of either (a stream leaving its
 * fissure, or running into another stream) is not a crossing: one part in ten thousand of a segment.
 */
export function segmentsCross(ax: number, az: number, bx: number, bz: number, cx: number, cz: number, dx: number, dz: number): boolean {
  const rx = bx - ax, rz = bz - az, sx = dx - cx, sz = dz - cz, det = rx * sz - rz * sx
  if (Math.abs(det) < 1e-12) return false
  const t = ((cx - ax) * sz - (cz - az) * sx) / det, u = ((cx - ax) * rz - (cz - az) * rx) / det
  return t > 1e-4 && t < 1 - 1e-4 && u > 1e-4 && u < 1 - 1e-4
}
const between = (pair: readonly [number, number], t: number): number => pair[0] + (pair[1] - pair[0]) * t
const clamp = (x: number, lo: number, hi: number): number => (x < lo ? lo : x > hi ? hi : x)
const smooth = (lo: number, hi: number, x: number): number => {
  const t = clamp((x - lo) / (hi - lo), 0, 1)
  return t * t * (3 - 2 * t)
}

/**
 * How the lines are traced: the counts, odds and lengths in one place, so a look can differ in its
 * tracing as well as its shading. Lengths are metres on the ground; a pair is least and most.
 */
export interface FissureTrace {
  /** A summit lower than this above the sea is not a mountain. */
  minHeight: number
  /** It must stand this far above the ground about 100 m away. */
  minRise: number
  /** Summits closer than this are one mountain. */
  spacing: number
  /** Share of mountains that stay black: of the grandest (a rise of `grand` metres or more), and of the least. */
  barren: readonly [number, number]
  grand: number
  /** Share of fissures that run down a flank, where they face the country below; the rest follow a shoulder's crest. */
  flank: number
  /** How much more a face counts that overlooks open dry ground, where it is seen from (0: no more than any other). */
  overlook: number
  /** The least a face must count for to carry a great fissure: its height in metres, times 0.4 to 0.4 + overlook. */
  wall: number
  /** Faces within this of a wall's greatest are that wall; two fissures of one wall stand at least and at most this far apart. */
  wallSpan: number
  gap: readonly [number, number]
  /** The least a mountain's lesser fissures may be of its greatest, in length and in heat. */
  lesser: number
  /** A fissure's whole run, as a share of its mountain's radius, and its limits in metres. */
  run: readonly [number, number]
  runLimits: readonly [number, number]
  /**
   * One straight stretch of a fissure (short ones are commoner than long), the most it turns where one
   * ends (radians), how far the next begins beyond that end (negative: they run alongside for so long),
   * and how far it steps aside.
   */
  segment: readonly [number, number]
  kink: number
  bridge: readonly [number, number]
  offset: readonly [number, number]
  /** Share of segments that are nearly cold. */
  cold: number
  /** Chance that a grand mountain's greatest fissure forks, the angle the branch leaves at, and its run as a share of its parent's. */
  fork: number
  forkAngle: readonly [number, number]
  forkRun: number
  /** Hairline cracks beside one long segment (most), their length, the angle they leave at, and their heat at the root. */
  hairs: number
  hair: readonly [number, number]
  hairAngle: readonly [number, number]
  hairHeat: number
  /** A crack of less than half the heat of one this hot thins out before it reaches it; lava outranks every crack. */
  yieldTo: number
  /** Share of fissures that leak, the heat their hottest segment needs for it, and how many streams. */
  leak: number
  leakHeat: number
  streams: readonly [number, number]
  /** A stream's run, as a share of its mountain's radius, and its limits in metres. */
  stream: readonly [number, number]
  streamLimits: readonly [number, number]
  /** Metres between traced points of a fissure and of a stream. */
  step: number
  streamStep: number
  /** The most a stream may turn in one step, radians: 0.22 at 4 m is a bend 18 m in radius. */
  streamTurn: number
}
export const FISSURE_TRACE: FissureTrace = {
  minHeight: 24, minRise: 16, spacing: 110,
  barren: [0.03, 0.7], grand: 80, flank: 0.85, overlook: 1.6, wall: 45, wallSpan: 100, gap: [30, 90], lesser: 0.45,
  run: [0.9, 1.5], runLimits: [140, 520],
  segment: [24, 150], kink: 0.35, bridge: [-14, 3], offset: [4, 14], cold: 0.15,
  fork: 0.75, forkAngle: [0.4, 0.75], forkRun: 0.55,
  hairs: 3, hair: [6, 15], hairAngle: [0.6, 1.25], hairHeat: 0.3, yieldTo: 0.6,
  leak: 0.4, leakHeat: 0.45, streams: [1, 2],
  stream: [0.7, 1.8], streamLimits: [100, 480],
  step: 6, streamStep: 4, streamTurn: 0.22,
}

type Laid = { index: number; pts: Pt[]; peak: number; sheet: 0 | 1 }
/** A fork: the line it leaves, that line's sheet's other, and the heat where it leaves. */
type Branch = { fam: number; sheet: 0 | 1; parent: number; heat: number; x: number; z: number }
type Pt = { x: number; z: number; y: number; heat: number }

/** Trace a generated world's fissures, or null when the world is not Fire. */
export function buildFireFissures(data: TerrainData, TUNE: FissureTrace = FISSURE_TRACE, tell?: (what: string) => void): FireFissures | null {
  const look = data.settings.look
  if (look !== LOOK_KALRAITH && look !== LOOK_OBSIDIAN) return null
  const size = data.size, half = size / 2
  const n = FISSURE_N, cell = size / n
  const sampler = new HeightSampler(data)
  const h = (x: number, z: number): number => sampler.heightAt(x, z)
  const xs = (i: number): number => -half + (i + 0.5) * cell
  const wrapIdx = (i: number): number => i & (n - 1)
  const cellOf = (x: number): number => wrapIdx(Math.floor((x + half) / cell))

  // --- Where a line may lie -------------------------------------------------------------------
  const { lake, pools, rivers } = data.lava
  const nearLava = (x: number, z: number, margin: number): boolean => {
    if (lake && Math.hypot(wrapDelta(x, lake.x, size), wrapDelta(z, lake.z, size)) < lake.radius + margin) return true
    for (const p of pools) if (Math.hypot(wrapDelta(x, p.x, size), wrapDelta(z, p.z, size)) < p.radius + margin) return true
    for (const r of rivers) {
      const b = r.bounds, pad = margin + r.width
      if (b && (x < b.minX - pad || x > b.maxX + pad || z < b.minZ - pad || z > b.maxZ + pad)) continue
      if (distanceToPolylineCapped(r.points, false, x, z, margin + r.width * 0.5) < Infinity) return true
    }
    return false
  }
  const nearPad = (x: number, z: number): boolean =>
    data.layout.spawns.some(p => Math.hypot(wrapDelta(x, p.x, size), wrapDelta(z, p.z, size)) < SPAWN_BLEND_RADIUS + 20)
  const onRoad = (x: number, z: number, margin: number): boolean => sampleGrid(data, data.roadDist, x, z) < margin
  /** Bare glass: the ground only shows a line there (volcanicRifts.ts). */
  const glass = (x: number, z: number, y: number): number => 1 - volcanicSoilShareAt(sampler, x, z, y)

  // A fold can be buried under a neighbouring flow, cut by a road, or
  // flattened by a settlement. Trace only the longest surviving trough.
  // Measure stations on the original axis even when the flame steps
  // sideways. This keeps the glow independent of the grid diagonals.
  if (data.fireShelves) {
    const start = performance.now()
    const lines: FissureLine[] = []
    const legs = fractures(data.layout, data.settings).legs
    const occupied = new Uint8Array(n * n)
    const step = 2
    for (let family = 0; family < legs.length; family++) {
      const leg = legs[family]
      const pick = fissurePick(data.seed, leg, family)
      if (pick === undefined) continue
      const { dx, dz, gap } = leg
      const halfLength = Math.floor(leg.length / (2 * step))
      const near = Math.min(gap, 3)
      const points: number[] = []
      let from = 0, best = 0, end = 0
      for (let k = -halfLength; k <= halfLength; k++) {
        const x = leg.x - k * step * dz, z = leg.z + k * step * dx, y = h(x, z)
        // The low point must have a wall on *both* sides. Allow a flat
        // bottom on broad cuts, including the graded gaps between caps.
        const depth = Math.min(h(x + gap * dx, z + gap * dz), h(x - gap * dx, z - gap * dz)) - y
        if (depth < 1.4 || y < 1 || occupied[cellOf(z) * n + cellOf(x)]
          || Math.min(h(x + near * dx, z + near * dz), h(x - near * dx, z - near * dz)) < y - .08
          || onRoad(x, z, 10) || nearPad(x, z) || glass(x, z, y) < .7 || nearLava(x, z, 4)) {
          from = points.length
          continue
        }
        const strength = .38 + .32 * smooth(1.4, 5, depth) + .3 * smooth(12, 3, gap)
        points.push(x, y, z, strength)
        if (points.length - from > end - best) { best = from; end = points.length }
      }
      const length = (Math.min(n - 1, (end - best) / 4) - 1) * step
      if (length < 20) continue
      if (lines.length >= n) break
      end = Math.min(end, best + (n - 1) * 4)
      const p = new Float32Array(points.slice(best, end))
      const fade = Math.min(length * .4, 11 + ((pick >>> 8) & 15))
      const next = rng(pick)
      // Follow one joint, with short oblique breaks across the trough.
      // Do not push the melt over a shoulder on a narrow or buried fold.
      const room = Math.min(2, gap * .34)
      let bend = 0, to = 0, shift = 0, target = (next() < .5 ? -1 : 1) * room
      let plate = 12 + next() * 12, cover = 2 + next() * 5
      for (let i = 0; i < p.length; i += 4) {
        const along = i * step / 4
        if (along >= to) {
          bend = to
          to += 8 + next() * 17
          shift = target
          target = -Math.sign(shift) * room * (.55 + next() * .45)
        }
        if (along > plate + cover + 4) {
          plate += cover + 14 + next() * 20
          cover = 2 + next() * 5
        }
        const x = p[i], z = p[i + 2], y = p[i + 1]
        const rim = Math.min(h(x + gap * dx, z + gap * dz), h(x - gap * dx, z - gap * dz))
        const tip = Math.min(along, length - along)
        let jog = (shift + (target - shift) * clamp((along - bend) / 5, 0, 1)) * smooth(0, 6, tip)
        for (let trial = 0; trial < 3; trial++) {
          const u = x + dx * jog, v = z + dz * jog, at = h(u, v)
          if (at < y + .38 * (rim - y) && glass(u, v, at) > .5
            && at < Math.min(h(u + dx * gap, v + dz * gap), h(u - dx * gap, v - dz * gap))) {
            p[i] = u; p[i + 1] = at; p[i + 2] = v
            break
          }
          jog *= .5
        }
        // Cold plates interrupt the opening without interrupting its axis.
        const exposed = smooth(0, 4, Math.max(plate - along, along - plate - cover))
        const width = .46 + .54 * Math.abs(2 * (along - bend) / (to - bend) - 1)
        p[i + 3] *= (.8 * width + .1) * smooth(0, fade, tip) * exposed
        // Reserve the bilinear footprint as well as the centre. Crossing
        // two hot traces would otherwise draw a bright seam between them.
        const u = cellOf(p[i]), v = cellOf(p[i + 2])
        for (let a = -2; a <= 2; a++) for (let b = -2; b <= 2; b++) occupied[wrapIdx(v + b) * n + wrapIdx(u + a)] = 1
      }
      lines.push({ kind: 'crack', stream: false, mountain: -1, family, parent: -1, joins: -1, sheet: 0, points: p })
    }
    return packRidges(data, lines, h, start)
  }

  // --- Mountains ------------------------------------------------------------------------------
  const t0 = performance.now()
  const hc = new Float32Array(n * n)
  // A texel's centre is a sample of the height grid when the grid is twice as fine: read it there.
  const res = data.resolution
  if (res - 1 === 2 * n) for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) hc[j * n + i] = data.heights[(2 * j + 1) * res + 2 * i + 1]
  else for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) hc[j * n + i] = h(xs(i), xs(j))
  const tA = performance.now()
  const win = Math.max(2, Math.round(40 / cell))
  // Is a texel the highest within 40 m? Asked only of ground high enough to be a mountain, and nearly every
  // texel has a higher neighbour in the first few looked at. (Two passes of a sliding maximum over the whole
  // map were 41 of the tracer's 48 ms.)
  const highest = (i: number, j: number, y: number): boolean => {
    for (let ring = 1; ring <= win; ring++) for (let d = -ring; d <= ring; d++) {
      if (hc[wrapIdx(j - ring) * n + wrapIdx(i + d)] > y || hc[wrapIdx(j + ring) * n + wrapIdx(i + d)] > y) return false
      if (hc[wrapIdx(j + d) * n + wrapIdx(i - ring)] > y || hc[wrapIdx(j + d) * n + wrapIdx(i + ring)] > y) return false
    }
    return true
  }
  const ring = (x: number, z: number, r: number): number => {
    let sum = 0
    for (let a = 0; a < 12; a++) sum += h(x + r * Math.cos(a * TAU / 12), z + r * Math.sin(a * TAU / 12))
    return sum / 12
  }
  const tB = performance.now()
  const found: FissureMountain[] = []
  for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) {
    const k = j * n + i, y = hc[k]
    if (y < TUNE.minHeight || !highest(i, j, y)) continue
    // On a level top every texel is as high as the highest: one of them is the summit, not all (each costs a ring of heights).
    if (hc[j * n + wrapIdx(i - 1)] >= y || hc[wrapIdx(j - 1) * n + i] >= y) continue
    const x = xs(i), z = xs(j)
    const rise = y - ring(x, z, 100)
    if (rise < TUNE.minRise) continue
    found.push({ x, z, y, radius: 0, rise })
  }
  const tC = performance.now()
  found.sort((a, b) => b.y - a.y || a.x - b.x || a.z - b.z)
  const mountains: FissureMountain[] = []
  for (const m of found) {
    if (mountains.length >= 48) break
    if (mountains.some(o => Math.hypot(wrapDelta(m.x, o.x, size), wrapDelta(m.z, o.z, size)) < TUNE.spacing)) continue
    // Its flanks end where the ground round it stops falling away.
    let r = 60, last = ring(m.x, m.z, 60)
    for (; r < 420; r += 20) {
      const next = ring(m.x, m.z, r + 20)
      if (next > last - 0.6 || next < 3) break
      last = next
    }
    m.radius = r
    mountains.push(m)
  }

  const t1 = performance.now()
  tell?.(`summits: heights ${(tA - t0).toFixed(1)} ms, ${found.length} candidates ${(tC - tB).toFixed(1)} ms, radii ${(t1 - tC).toFixed(1)} ms`)

  // --- Keeping lines apart --------------------------------------------------------------------
  const lines: FissureLine[] = []
  /** Every laid segment, bucketed by field texel, for the exact crossing test: ax, az, bx, bz, line. */
  const segs: number[] = []
  const buckets = new Map<number, number[]>()
  /** The line that last ran through each texel (line index + 1), a sheet after the other: only lines of one sheet must keep apart. */
  const owner = new Int32Array(FISSURE_SHEETS * n * n)
  const visitSegCells = (ax: number, az: number, bx: number, bz: number, visit: (k: number) => void): void => {
    const steps = Math.max(1, Math.ceil(Math.hypot(bx - ax, bz - az) / (cell * 0.5)))
    let lastK = -1
    for (let s = 0; s <= steps; s++) {
      const t = s / steps
      const k = cellOf(az + (bz - az) * t) * n + cellOf(ax + (bx - ax) * t)
      if (k !== lastK) { visit(k); lastK = k }
    }
  }
  /** Does a-b cross a segment of any line but `self`? Meeting a line at an end of either segment is not a crossing. */
  const crosses = (ax: number, az: number, bx: number, bz: number, self: number): boolean => {
    let hit = false
    visitSegCells(ax, az, bx, bz, k0 => {
      if (hit) return
      const ci = k0 % n, cj = (k0 / n) | 0
      for (let dj = -1; dj <= 1 && !hit; dj++) for (let di = -1; di <= 1 && !hit; di++) {
        const list = buckets.get(wrapIdx(cj + dj) * n + wrapIdx(ci + di))
        if (!list) continue
        for (const s of list) {
          const line = segs[s + 4]
          if (line === self) continue
          // Bring the other segment beside this one across the wrap.
          const cx = ax + wrapDelta(segs[s], ax, size), cz = az + wrapDelta(segs[s + 1], az, size)
          if (segmentsCross(ax, az, bx, bz, cx, cz, cx + (segs[s + 2] - segs[s]), cz + (segs[s + 3] - segs[s + 1]))) { hit = true; break }
        }
      }
    })
    return hit
  }
  /** The nearest other line's texel within `cells` of (x, z), on one sheet or (-1) on any: its line index, or -1. `skip` tests a line index. */
  const neighbour = (x: number, z: number, cells: number, skip: (line: number) => boolean, sheet = -1): number => {
    const ci = cellOf(x), cj = cellOf(z), k = Math.ceil(cells)
    let best = -1, bestD = cells * cell
    for (let dj = -k; dj <= k; dj++) for (let di = -k; di <= k; di++) {
      const i = wrapIdx(ci + di), j = wrapIdx(cj + dj)
      for (let sh = 0; sh < FISSURE_SHEETS; sh++) {
        if (sheet >= 0 && sh !== sheet) continue
        const line = owner[sh * n * n + j * n + i] - 1
        if (line < 0 || skip(line)) continue
        const d = Math.hypot(wrapDelta(xs(i), x, size), wrapDelta(xs(j), z, size))
        if (d < bestD) { bestD = d; best = line }
      }
    }
    return best
  }
  const lay = (line: FissureLine, pts: Pt[]): number => {
    const index = lines.length
    line.points = new Float32Array(pts.length * 4)
    pts.forEach((p, s) => { line.points.set([p.x, p.y, p.z, p.heat], s * 4) })
    lines.push(line)
    for (let s = 0; s + 1 < pts.length; s++) {
      const a = pts[s], b = pts[s + 1], at = segs.length
      segs.push(a.x, a.z, b.x, b.z, index)
      visitSegCells(a.x, a.z, b.x, b.z, k => {
        let list = buckets.get(k)
        if (!list) buckets.set(k, list = [])
        list.push(at)
        owner[line.sheet * n * n + k] = index + 1
      })
    }
    return index
  }

  // --- Fissures and their streams -------------------------------------------------------------
  let family = 0
  /** The faces that carry a fissure already, of every mountain: neighbours share their walls. */
  const taken: { x: number; z: number }[] = []
  /** Up (1) or down (-1) the fall line from a place, until the ground levels or turns: the shoulder above a face, or its foot. */
  function walk(x: number, z: number, way: 1 | -1): { x: number; z: number } {
    for (let i = 0; i < 30; i++) {
      const gx = (h(x + 6, z) - h(x - 6, z)) / 12, gz = (h(x, z + 6) - h(x, z - 6)) / 12, slope = Math.hypot(gx, gz)
      if (slope < 0.3) break
      const ux = x + gx / slope * 4 * way, uz = z + gz / slope * 4 * way
      if ((h(ux, uz) - h(x, z)) * way < 0.4) break
      x = ux; z = uz
    }
    return { x, z }
  }
  // First every face of every mountain, then the choice for the whole world at once, the greatest first.
  // Mountain by mountain a later one's fissures were refused beside an earlier one's, and which wall
  // carried fire changed with every number touched.
  type Face = { x: number; z: number; top: { x: number; z: number }; low: number; score: number; mountain: number }
  const faces: Face[] = []
  const live: ({ next: () => number; carried: number } | null)[] = mountains.map((m, mi) => {
    const next = rng(subSeed(data.seed, 898) ^ hash2(Math.round(m.x), Math.round(m.z), data.seed | 0))
    // The grand mountains are the live ones; most small hills are cold.
    const grandness = smooth(TUNE.minRise, TUNE.grand, m.rise)
    if (next() < TUNE.barren[0] + (TUNE.barren[1] - TUNE.barren[0]) * (1 - grandness)) return null
    // Its faces: steep bare glass, wherever on it that lies. A long wall has its faces far from the summit,
    // and a fissure that began at the summit ran down the ridge and missed them. They are looked for along
    // 24 lines out from the summit, on each the steepest place: places taken at random over the map miss
    // the cliffs, which are the greatest faces and the least ground.
    const reach = Math.max(m.radius, 110) * 1.4, turnBy = next() * TAU
    for (let c = 0; c < 24; c++) {
      const a = turnBy + c * TAU / 24, dx = Math.cos(a), dz = Math.sin(a)
      let before = h(m.x + dx * 14, m.z + dz * 14), steepest = 0.45, at = 0
      for (let r = 20; r < reach; r += 6) {
        const y = h(m.x + dx * r, m.z + dz * r)
        if (before - y > steepest * 6) { steepest = (before - y) / 6; at = r - 3 }
        before = y
      }
      const x = m.x + dx * at, z = m.z + dz * at
      if (!at || glass(x, z, h(x, z)) < 0.6) continue
      const top = walk(x, z, 1), foot = walk(x, z, -1)
      // A face counts by its height from the shoulder above to the foot below, and for more over open dry
      // country, where it is seen from, than over the sea or in a cleft.
      const fy = h(foot.x, foot.z), ol = Math.hypot(foot.x - top.x, foot.z - top.z) || 1
      let open = 0
      for (const out of [40, 80, 120, 160]) {
        const y = h(foot.x + (foot.x - top.x) / ol * out, foot.z + (foot.z - top.z) / ol * out)
        if (y > 2 && y < fy + 12) open += 0.25
      }
      const score = (h(top.x, top.z) - fy) * (0.4 + TUNE.overlook * open)
      if (score >= TUNE.wall) faces.push({ x, z, top, low: fy, score, mountain: mi })
    }
    return { next, carried: 0 }
  })
  faces.sort((p, q) => q.score - p.score || p.x - q.x || p.z - q.z)
  // Faces that lie together are one wall, named by its greatest. By rank: the top half of the walls carry
  // two or three fissures at unequal distances, the first clearly the greatest and one of them forked;
  // the next quarter carry one; the lowest quarter stay black. Not one every so many metres: that is a fence.
  const apartFrom = (p: { x: number; z: number }, o: { x: number; z: number }): number => Math.hypot(wrapDelta(p.x, o.x, size), wrapDelta(p.z, o.z, size))
  const walls: Face[][] = []
  const walled = new Set<Face>()
  for (const face of faces) {
    if (walled.has(face)) continue
    const wall = faces.filter(g => !walled.has(g) && apartFrom(face, g) < TUNE.wallSpan)
    for (const g of wall) walled.add(g)
    walls.push(wall)
  }
  walls.forEach((wall, rank) => {
    const first = wall[0], of = live[first.mountain]!
    // Its own throws, from its own place: what is tuned elsewhere does not move them.
    const next = rng(subSeed(data.seed, 899) ^ hash2(Math.round(first.x), Math.round(first.z), data.seed | 0))
    const want = rank * 2 < walls.length ? 2 + Math.floor(next() * 2) : rank * 4 < walls.length * 3 ? 1 : 0
    const chosen: Face[] = []
    for (const face of wall) {
      if (chosen.length >= want) break
      if (taken.some(o => apartFrom(face, o) < TUNE.gap[0])) continue
      if (chosen.length && Math.min(...chosen.map(o => apartFrom(face, o))) > TUNE.gap[1]) continue
      chosen.push(face); taken.push(face)
    }
    tell?.(`wall ${rank + 1} of ${walls.length} at ${first.x.toFixed(0)}, ${first.z.toFixed(0)} (mountain ${first.mountain}): counts ${first.score.toFixed(0)}, ${wall.length} faces, wants ${want}, carries ${chosen.length}`)
    chosen.forEach((face, k) => {
      of.carried++
      traceFissure(mountains[face.mountain], face.mountain, 0, true, k === 0 ? 1 : between([TUNE.lesser, 0.8], next()), next, k === 0 && want > 1 && next() < TUNE.fork, null, face)
    })
  })
  // And here and there one along the crest of a high shoulder.
  mountains.forEach((m, mi) => {
    const of = live[mi]
    if (!of || of.next() < TUNE.flank) return
    // The highest shoulder: where the ground stays up longest going out from the summit.
    const shoulders = Array.from({ length: 16 }, (_, a) => {
      const dx = Math.cos(a * TAU / 16), dz = Math.sin(a * TAU / 16)
      let sum = 0
      for (const r of [30, 60, 90, 130]) sum += h(m.x + dx * r, m.z + dz * r)
      return { a: a * TAU / 16, score: sum / 4 + of.next() * m.rise * 0.12 }
    }).sort((p, q) => q.score - p.score)
    traceFissure(m, mi, shoulders[Math.floor(of.next() * 3)].a, false, of.carried ? between([TUNE.lesser, 1], of.next()) : 1, of.next, false, null, null)
  })

  function traceFissure(m: FissureMountain, mi: number, heading: number, flank: boolean, vigor: number, next: () => number, forks: boolean, branch: Branch | null, face: { x: number; z: number; top: { x: number; z: number }; low: number } | null): void {
    const fam = branch ? branch.fam : family++
    // Along a crest it runs a share of the mountain's radius. Down a face it runs to the foot: until the
    // ground levels out, or soil, lava or a road ends it, and the lesser ones give up sooner.
    const want = flank
      ? TUNE.runLimits[1] * (0.35 + 0.65 * vigor) * (branch ? TUNE.forkRun : 1)
      : clamp(m.radius * between(TUNE.run, next()) * (0.4 + 0.6 * vigor), TUNE.runLimits[0], TUNE.runLimits[1])
    // Above zero it leans towards the higher side and keeps to a crest; below, towards the lower and runs down.
    const ridge = flank ? -(0.25 + next() * 0.5) : 0.35 + next() * 0.65
    // A crack in glass: straight stretches that end in a small turn and a step aside, and under them a
    // wander on three scales, none of them strong enough to read as a wave.
    const p1 = next() * TAU, p2 = next() * TAU, p3 = next() * TAU
    const w1 = 0.011 + next() * 0.012, w2 = 0.031 + next() * 0.02, w3 = 0.15 + next() * 0.1
    const stretch = (): number => TUNE.segment[0] + (TUNE.segment[1] - TUNE.segment[0]) * Math.pow(next(), 1.7)
    let th = heading + (next() - 0.5) * 0.3
    let x = branch ? branch.x : m.x + Math.cos(th) * (8 + next() * 22), z = branch ? branch.z : m.z + Math.sin(th) * (8 + next() * 22)
    if (face) {
      // It begins on the shoulder above its face, heading back down.
      x = face.top.x; z = face.top.z
      const gx = h(x + 6, z) - h(x - 6, z), gz = h(x, z + 6) - h(x, z - 6)
      th = Math.hypot(face.x - x, face.z - z) > 3 ? Math.atan2(face.z - z, face.x - x) : Math.atan2(-gz, -gx)
    }
    // The whole run first, 6 m of ground a step; `open` is false where a road, lava or a pad breaks it, `cut` where a stretch ends.
    const run: { x: number; z: number; y: number; open: boolean; cut: boolean }[] = []
    let soil = 0, level = 0, crowded = 0, untilCut = stretch()
    const top = { x, z, y: h(x, z) }
    let why = 'its length'
    for (let s = 0; s < want; s += TUNE.step) {
      const y = h(x, z)
      if (y < 2 || nearPad(x, z)) { why = y < 2 ? 'the sea' : 'a pad'; break }
      soil = glass(x, z, y) < 0.6 ? soil + 1 : 0
      if (soil >= 3) { why = 'soil'; break }
      const cut = (untilCut -= TUNE.step) <= 0
      run.push({ x, z, y, open: soil === 0 && !onRoad(x, z, 11) && !nearLava(x, z, 12), cut })
      if (cut) { untilCut = stretch(); th += (next() - 0.5) * 2 * TUNE.kink }
      th += 0.012 * Math.sin(s * w1 + p1) + 0.008 * Math.sin(s * w2 + p2) + 0.006 * Math.sin(s * w3 + p3)
      let pace = TUNE.step
      if (flank) {
        // Down a face it swings towards the fall line, slowly, so that it stays a crack and not a stream.
        // (Leaning to the lower side alone keeps it on a ridge, where both sides are as low: it then ran along the skyline.)
        const gx = (h(x + 8, z) - h(x - 8, z)) / 16, gz = (h(x, z + 8) - h(x, z - 8)) / 16, slope = Math.hypot(gx, gz)
        // The foot: level ground for four steps, once it has left its shoulder behind.
        level = slope < 0.125 ? level + 1 : 0
        if (level >= 4 && s > 60) { why = 'level ground'; break }
        // Two great ones side by side are a fence. Where it comes within 30 m of another it turns off along the
        // wall, to the side that is free; only if that does not free it within some steps does it end, and never
        // before half of its way down.
        const other = (px: number, pz: number): boolean => neighbour(px, pz, 30 / cell, line => lines[line].family === fam) >= 0
        const beside = !branch && s > 18 && other(x, z)
        if (beside) {
          const left = other(x + 20 * Math.cos(th + 1.3), z + 20 * Math.sin(th + 1.3)), right = other(x + 20 * Math.cos(th - 1.3), z + 20 * Math.sin(th - 1.3))
          // A turn off along the wall, not round in a ring: after four steps of it (some 70 degrees) it goes straight.
          if (crowded < 4) th += left && !right ? -0.3 : right && !left ? 0.3 : 0
          if (++crowded > 8 && (!face || h(x, z) < (h(face.top.x, face.top.z) + face.low) / 2)) { why = 'another fissure'; break }
        } else crowded = 0
        if (slope > 0.05 && !beside) {
          const d = Math.atan2(-gz, -gx) - th
          th += clamp(d - TAU * Math.round(d / TAU), -0.09, 0.09) * -ridge * 1.3
        }
        // A step is 6 m of ground: on a wall that is little on the map, so a stretch is as long on a cliff as on a slope.
        pace = Math.max(1.5, TUNE.step / Math.sqrt(1 + slope * slope))
      } else {
        const left = h(x + 14 * Math.cos(th + 0.5), z + 14 * Math.sin(th + 0.5))
        const right = h(x + 14 * Math.cos(th - 0.5), z + 14 * Math.sin(th - 0.5))
        th += clamp((left - right) * 0.03, -0.07, 0.07) * ridge
      }
      x += pace * Math.cos(th); z += pace * Math.sin(th)
    }
    while (run.length && !run[run.length - 1].open) run.pop()
    tell?.(`mountain ${mi}${branch ? ' branch' : face ? ` face ${face.x.toFixed(0)}, ${face.z.toFixed(0)}` : ' crest'}: from ${top.x.toFixed(0)}, ${top.y.toFixed(0)}, ${top.z.toFixed(0)}, ${run.length} points, ${run.filter(r => !r.open).length} shut, to ${run.length ? `${run[run.length - 1].x.toFixed(0)}, ${run[run.length - 1].y.toFixed(0)}, ${run[run.length - 1].z.toFixed(0)}` : 'nowhere'}, ended by ${why}`)
    if (run.length < (branch ? 4 : 6)) return

    // The stretches, each stepped to one side of the last as real rifts are, some running on alongside
    // the one before. Neighbours lie on different sheets of the field, so the ground can draw them so close.
    const side = next() < 0.5 ? -1 : 1
    const leaks = !branch && next() < TUNE.leak
    // Its width: it swells and pinches along its way on three scales and closes for a few metres here and there.
    const q1 = next() * TAU, q2 = next() * TAU, q3 = next() * TAU
    const swell = (d: number): number => {
      const v = clamp(0.7 + 0.3 * Math.sin(d * 0.045 + q1) + 0.22 * Math.sin(d * 0.13 + q2) + 0.14 * Math.sin(d * 0.31 + q3), 0, 1)
      return v * smooth(0.02, 0.2, v)
    }
    let shift = 0, at = 0, reached = -1, sheet: 0 | 1 = branch ? branch.sheet : fam % 2 === 0 ? 0 : 1, root = branch
    const laid: Laid[] = []
    while (at < run.length - 2) {
      if (!run[at].open) { at++; continue }
      let end = at
      while (end + 1 < run.length && run[end + 1].open && !(run[end].cut && end > reached)) end++
      const count = end - at + 1
      const u = (at + end) / 2 / run.length
      const cold = next() < TUNE.cold
      const peak = clamp((0.55 + 0.45 * Math.sin(Math.PI * Math.pow(u, 0.8))) * (0.75 + next() * 0.4) * (cold ? 0.3 : 1) * Math.pow(vigor, 0.7), 0.1, 1)
      // A piece under 24 m of ground is not drawn: black is better than dashes.
      if (count >= 4) {
        const pts: Pt[] = []
        for (let s = at; s <= end; s++) {
          const a = run[Math.max(0, s - 1)], b = run[Math.min(run.length - 1, s + 1)]
          const tl = Math.hypot(b.x - a.x, b.z - a.z) || 1
          const px = run[s].x - (b.z - a.z) / tl * shift, pz = run[s].z + (b.x - a.x) / tl * shift
          const t = (s - at) / (count - 1)
          // A lens, closed at both ends; a branch leaves its parent open and no hotter than it is there.
          const lens = root ? Math.pow(Math.cos(Math.PI / 2 * t), 0.7) : Math.pow(Math.sin(Math.PI * t), 0.45)
          const heat = root ? Math.min(root.heat, peak) * lens * (t < 0.2 ? 1 : swell(s * TUNE.step)) : peak * lens * swell(s * TUNE.step)
          // A stretch set aside by more than its run's bend radius folds back on itself there, a knot of points a
          // metre apart: a point is kept only if it goes on along the run from the one before.
          const prev = pts[pts.length - 1]
          if (prev && ((px - prev.x) * (b.x - a.x) + (pz - prev.z) * (b.z - a.z)) / tl < tl * 0.175) {
            // The stretch still closes at its end, if the end itself is left out.
            if (s === end) prev.heat = 0
            continue
          }
          pts.push({ x: px, z: pz, y: h(px, pz), heat })
        }
        const index = lines.length
        let ok = pts.length >= 4 && pts.every(p => neighbour(p.x, p.z, 2.5, line => lines[line].family === fam, sheet) < 0)
        for (let s = 0; ok && s + 1 < pts.length; s++) ok = !crosses(pts[s].x, pts[s].z, pts[s + 1].x, pts[s + 1].z, index)
        if (ok) {
          lay({ kind: 'crack', stream: false, sheet, mountain: mi, family: fam, parent: root ? root.parent : -1, joins: -1, points: new Float32Array(0) }, pts)
          laid.push({ index, pts, peak, sheet })
        } else { tell?.(`  a stretch of ${count} points at ${pts[0].x.toFixed(0)}, ${pts[0].z.toFixed(0)} refused: a line of its sheet too near, or a crossing`); if (root) return }
      } else { tell?.(`  a stretch of ${count} points too short`); if (root) return }
      root = null
      sheet = sheet === 0 ? 1 : 0
      shift += side * between(TUNE.offset, next())
      reached = Math.max(reached, end)
      at = Math.max(at + 1, end + 1 + Math.round(between(TUNE.bridge, next()) / TUNE.step))
    }
    if (!laid.length) return

    // One fork: a branch leaves a long stretch about half way down, at a sharp angle, and runs on downhill.
    let forked = -1
    if (forks) {
      const long = laid.filter(l => l.pts.length >= 8)
      const from = long[Math.floor(long.length * (0.3 + next() * 0.4))]
      const i = from ? Math.round((0.35 + next() * 0.3) * (from.pts.length - 1)) : 0
      // Only from where the stretch is open: a branch from a closed place would be born dead.
      if (from && from.pts[i].heat >= 0.2) {
        const p = from.pts[i], q = from.pts[i + 1]
        const angle = Math.atan2(q.z - p.z, q.x - p.x) + (next() < 0.5 ? -1 : 1) * between(TUNE.forkAngle, next())
        forked = from.index
        traceFissure(m, mi, angle, true, vigor * 0.85, next, false, { fam, sheet: from.sheet === 0 ? 1 : 0, parent: from.index, heat: p.heat, x: p.x, z: p.z }, null)
      }
    }

    // The hottest segment leaks: it and its streams are lava at the surface. Not the one that forks:
    // a branch and a stream would leave it on the same sheet.
    let source: Laid | null = null
    if (leaks) for (const l of laid) if (l.index !== forked && l.peak >= TUNE.leakHeat && (!source || l.peak > source.peak)) source = l
    // Lava does not hang on a wall: only a source on ground under 45 degrees leaks.
    if (source) {
      const mid = source.pts[source.pts.length >> 1]
      if (Math.hypot(h(mid.x + 6, mid.z) - h(mid.x - 6, mid.z), h(mid.x, mid.z + 6) - h(mid.x, mid.z - 6)) / 12 > 1) source = null
    }
    if (source) {
      lines[source.index].kind = 'flow'
      const streams = Math.min(TUNE.streams[1], Math.floor(between([TUNE.streams[0], TUNE.streams[1] + 1], next())))
      for (let s = 0; s < streams; s++) {
        const from = source.pts[Math.round((0.25 + 0.5 * (s + next()) / streams) * (source.pts.length - 1))]
        traceStream(from, source.index, mi, fam, clamp(m.radius * between(TUNE.stream, next()), TUNE.streamLimits[0], TUNE.streamLimits[1]), next)
      }
    }

    // Hairlines: thin cracks that leave a great one at a sharp angle and die within a few metres. They
    // leave only the middle of a long stretch, well apart, so none lies beside another line of its own sheet.
    for (const l of laid) {
      if (l === source || l.index === forked || l.pts.length < 10) continue
      let last = -99
      const most = Math.floor(next() * (TUNE.hairs + 1))
      for (let k = 0; k < most; k++) {
        const i = 4 + Math.floor(next() * (l.pts.length - 9)), p = l.pts[i], q = l.pts[i + 1]
        if (Math.abs(i - last) < 4 || p.heat < 0.2) continue
        // None on a wall: there the ground makes a crack's course from the height, and a short line across the fall
        // came out as a closed diamond. (It is traced all the same and only not laid, so every other line keeps its dice.)
        const onWall = Math.hypot(h(p.x + 3, p.z) - h(p.x - 3, p.z), h(p.x, p.z + 3) - h(p.x, p.z - 3)) / 6 > 0.84
        let a = Math.atan2(q.z - p.z, q.x - p.x) + (next() < 0.5 ? Math.PI : 0) + (next() < 0.5 ? -1 : 1) * between(TUNE.hairAngle, next())
        const length = between(TUNE.hair, next()), steps = Math.max(2, Math.round(length / 3)), heat = Math.min(TUNE.hairHeat, p.heat * 0.55)
        const pts: Pt[] = [{ x: p.x, z: p.z, y: p.y, heat }]
        const index = lines.length
        let hx = p.x, hz = p.z, ok = true
        for (let s = 1; ok && s <= steps; s++) {
          const tx = hx + 3 * Math.cos(a), tz = hz + 3 * Math.sin(a), ty = h(tx, tz)
          ok = !crosses(hx, hz, tx, tz, index) && glass(tx, tz, ty) >= 0.6 && !onRoad(tx, tz, 11) && !nearLava(tx, tz, 12) && neighbour(tx, tz, 2.5, line => lines[line].family === fam, l.sheet === 0 ? 1 : 0) < 0
          hx = tx; hz = tz
          pts.push({ x: hx, z: hz, y: ty, heat: heat * Math.pow(1 - s / steps, 1.2) })
          a += (next() - 0.5) * 0.3
        }
        if (!ok) continue
        last = i
        if (onWall) continue
        lay({ kind: 'crack', stream: false, sheet: l.sheet === 0 ? 1 : 0, mountain: mi, family: fam, parent: l.index, joins: -1, points: new Float32Array(0) }, pts)
      }
    }
  }

  function traceStream(from: Pt, parent: number, mi: number, fam: number, want: number, next: () => number): void {
    const index = lines.length
    const e = TUNE.streamStep
    const pts: Pt[] = [{ x: from.x, z: from.z, y: from.y, heat: from.heat }]
    let x = from.x, z = from.z, y = from.y, low = from.y, dx = 0, dz = 0, flat = 0, soil = 0, joins = -1, length = 0
    const own: 0 | 1 = lines[parent].sheet === 0 ? 1 : 0
    const fall = from.heat, cools = want * (0.5 + next() * 0.3)
    while (length < want) {
      const gx = (h(x + e, z) - h(x - e, z)) / (2 * e), gz = (h(x, z + e) - h(x, z - e)) / (2 * e)
      const slope = Math.hypot(gx, gz)
      flat = slope < 0.035 ? flat + 1 : 0
      if (flat >= 4 || slope < 1e-4) break
      // Lava has weight: it swings towards the fall line by so much a step and no more. That keeps its
      // bends wider than the field's texels, which a line must be for the ground to draw it unbroken.
      let nx = -gx / slope, nz = -gz / slope
      if (dx !== 0 || dz !== 0) {
        let turn = Math.atan2(nz, nx) - Math.atan2(dz, dx)
        turn -= TAU * Math.round(turn / TAU)
        // The ground wants it back the way it came: a hollow, where it stays.
        if (Math.abs(turn) > 2.3) break
        const a = Math.atan2(dz, dx) + clamp(turn, -TUNE.streamTurn, TUNE.streamTurn)
        nx = Math.cos(a); nz = Math.sin(a)
      }
      const tx = x + nx * e, tz = z + nz * e, ty = h(tx, tz)
      // Its swing may carry it a hand's breadth up a bank, never more above the lowest it has been.
      if (ty > low + 0.2 || ty < 2) break
      low = Math.min(low, ty)
      if (onRoad(tx, tz, 12) || nearPad(tx, tz)) break
      soil = glass(tx, tz, ty) < 0.5 ? soil + 1 : 0
      if (soil >= 3) break
      const far = length > FISSURE_REACH_CELLS * 0.5 * cell
      // Another stream close by: this one runs into it and ends. Any other line: it stops short.
      const near = neighbour(tx, tz, 2.5, line => line === index || (line === parent && !far) || (lines[line].family === fam && !lines[line].stream && !far))
      if (near >= 0) {
        const other = lines[near]
        if (other.stream) {
          // Its nearest point becomes this stream's last.
          let best = -1, bestD = Infinity
          for (let s = 0; s < other.points.length; s += 4) {
            const d = Math.hypot(wrapDelta(other.points[s], tx, size), wrapDelta(other.points[s + 2], tz, size))
            if (d < bestD && other.points[s + 1] <= ty + 0.25) { bestD = d; best = s }
          }
          if (best >= 0 && pts.length >= 13 && !crosses(x, z, tx + wrapDelta(other.points[best], tx, size), tz + wrapDelta(other.points[best + 2], tz, size), index)) {
            pts.push({ x: tx + wrapDelta(other.points[best], tx, size), z: tz + wrapDelta(other.points[best + 2], tz, size), y: Math.min(y, other.points[best + 1]), heat: 0 })
            joins = near
          }
        }
        break
      }
      if (crosses(x, z, tx, tz, index) || nearLava(tx, tz, 6)) break
      dx = nx; dz = nz; x = tx; z = tz; y = ty; length += e
      pts.push({ x, z, y, heat: 0 })
    }
    // The same for a stream: 24 m over the ground, or a fall of 12 m.
    if (pts.length < 7 && (pts.length < 4 || from.y - pts[pts.length - 1].y < 12)) return
    // Cooling along the way; a stream that ends on its own dies out over its last metres.
    const total = pts.length - 1
    pts.forEach((p, s) => {
      const run = s * e
      const toe = joins >= 0 ? 1 : smooth(0, Math.min(6, total * 0.4), total - s)
      p.heat = clamp(fall * Math.exp(-run / cools) * toe, 0, 1)
    })
    // It leaves its fissure on the sheet the fissure is not on. Where it runs into a stream of that same sheet its lower half changes sheet.
    if (joins < 0 || lines[joins].sheet !== own) { lay({ kind: 'flow', stream: true, sheet: own, mountain: mi, family: fam, parent, joins, points: new Float32Array(0) }, pts); return }
    const mid = pts.length >> 1
    const upper = lay({ kind: 'flow', stream: true, sheet: own, mountain: mi, family: fam, parent, joins: index + 1, points: new Float32Array(0) }, pts.slice(0, mid + 1))
    lay({ kind: 'flow', stream: true, sheet: own === 0 ? 1 : 0, mountain: mi, family: fam, parent: upper, joins, points: new Float32Array(0) }, pts.slice(mid))
  }


  // A crack ends before it reaches lava or a much hotter crack: it thins out to nothing two of the other's
  // widths away. Without this a black crack lay across a stream of lava at noon. A line and what leaves it
  // (a branch, a hairline, a stream) are left together, since those begin on it.
  {
    // The hot places in squares of 16 m, so a point asks only the nine squares round it.
    const hotAt: number[] = [], side = Math.ceil(size / 16), squares = new Map<number, number[]>()
    const square = (x: number, z: number): number => ((Math.floor((z + size / 2) / 16) % side + side) % side) * side + (Math.floor((x + size / 2) / 16) % side + side) % side
    lines.forEach((l, li) => {
      for (let s = 0; s < l.points.length; s += 4) {
        const heat = l.points[s + 3]
        if (!(l.kind === 'flow' ? heat > 0.05 : heat >= TUNE.yieldTo)) continue
        const key = square(l.points[s], l.points[s + 2])
        let list = squares.get(key)
        if (!list) squares.set(key, list = [])
        list.push(hotAt.length)
        hotAt.push(l.points[s], l.points[s + 2], 4 * fissureHalfWidth(l.kind === 'flow' ? -heat : heat), li, l.kind === 'flow' ? 2 : heat)
      }
    })
    lines.forEach((l, li) => {
      if (l.kind !== 'crack') return
      for (let s = 0; s < l.points.length; s += 4) {
        const heat = l.points[s + 3]
        if (heat <= 0) continue
        let keep = 1
        for (let oz = -16; oz <= 16; oz += 16) for (let ox = -16; ox <= 16; ox += 16) for (const k of squares.get(square(l.points[s] + ox, l.points[s + 2] + oz)) ?? []) {
          const other = hotAt[k + 3]
          // Lava outranks every crack; a hot crack only one of less than half its heat.
          if (other === li || l.parent === other || lines[other].parent === li || heat * 2 > hotAt[k + 4]) continue
          const dx = wrapDelta(l.points[s], hotAt[k], size), dz = wrapDelta(l.points[s + 2], hotAt[k + 1], size)
          if (Math.abs(dx) > 12 || Math.abs(dz) > 12) continue
          keep = Math.min(keep, smooth(hotAt[k + 2], hotAt[k + 2] + 6, Math.hypot(dx, dz)))
        }
        l.points[s + 3] = heat * keep
      }
    })
  }

  // One sheet of the field holds one line to a texel, so of two lines of a sheet within a texel and a half of each
  // other only one can be drawn, and the other showed as a bright crack with a dark break in it (#898). The lesser one
  // (by the heat of its hottest place; lava before any crack) gives way: it thins to nothing over `YIELD_TAPER` metres
  // and ends like a crack. A stump of under `YIELD_STUMP` metres left beyond goes too. A line and what forks from it
  // stay together, as above, and so does a branch's first stretch beside its trunk.
  {
    const SQUARE = 32, side = Math.ceil(size / SQUARE), squares = new Map<number, number[]>(), at: number[] = []
    const square = (x: number, z: number): number => ((Math.floor((z + size / 2) / SQUARE) % side + side) % side) * side + (Math.floor((x + size / 2) / SQUARE) % side + side) % side
    const rank = lines.map((l) => { let peak = 0; for (let s = 3; s < l.points.length; s += 4) peak = Math.max(peak, l.points[s]); return l.kind === 'flow' ? 2 + peak : peak })
    // Every line's seen length as places at most 3 m apart.
    lines.forEach((l, li) => {
      const p = l.points
      for (let s = 0; s + 4 < p.length; s += 4) {
        const ex = p[s + 4] - p[s], ez = p[s + 6] - p[s + 2], parts = Math.max(1, Math.ceil(Math.hypot(ex, ez) / 3))
        for (let k = 0; k <= parts; k++) {
          const t = k / parts
          if (p[s + 3] + (p[s + 7] - p[s + 3]) * t <= 0.05) continue
          const x = p[s] + ex * t, z = p[s + 2] + ez * t, key = square(x, z)
          let list = squares.get(key)
          if (!list) squares.set(key, list = [])
          list.push(at.length)
          at.push(x, z, li)
        }
      }
    })
    const near = cell * 1.5
    lines.forEach((l, li) => {
      if (l.kind !== 'crack') return
      const p = l.points
      let gave = false, was = 0
      for (let s = 0; s + 4 < p.length; s += 4) if (p[s + 3] > 0 || p[s + 7] > 0) was += Math.hypot(p[s + 4] - p[s], p[s + 6] - p[s + 2])
      for (let s = 0, along = 0; s < p.length; s += 4) {
        if (s > 0) along += Math.hypot(p[s] - p[s - 4], p[s + 2] - p[s - 2])
        // At its fork a branch lies beside the next stretch of its trunk, which is on its own sheet: it would come loose.
        if (p[s + 3] <= 0 || (l.parent >= 0 && along < near + YIELD_TAPER)) continue
        let least = Infinity
        for (let oz = -SQUARE; oz <= SQUARE; oz += SQUARE) for (let ox = -SQUARE; ox <= SQUARE; ox += SQUARE) for (const k of squares.get(square(p[s] + ox, p[s + 2] + oz)) ?? []) {
          const other = at[k + 2], o = lines[other]
          if (other === li || o.sheet !== l.sheet || rank[other] <= rank[li] || l.parent === other || o.parent === li) continue
          least = Math.min(least, Math.hypot(wrapDelta(p[s], at[k], size), wrapDelta(p[s + 2], at[k + 1], size)))
        }
        if (least < near + YIELD_TAPER) { p[s + 3] *= smooth(near, near + YIELD_TAPER, least); gave = true }
      }
      if (!gave) return
      // What is left of it in pieces: a piece shorter than a stump is not a crack any more, unless the line was short
      // to begin with (a hairline) and keeps most of itself.
      for (let s = 0, first = true; s < p.length;) {
        if (p[s + 3] <= 0) { s += 4; continue }
        let e = s, length = 0
        while (e + 4 < p.length && p[e + 7] > 0) { length += Math.hypot(p[e + 4] - p[e], p[e + 6] - p[e + 2]); e += 4 }
        // A branch's piece at its fork stays however short: it is what joins the branch to its trunk.
        if (length < Math.min(YIELD_STUMP, was * 0.6) && !(first && l.parent >= 0)) for (let k = s; k <= e; k += 4) p[k + 3] = 0
        first = false
        s = e + 4
      }
    })
  }

  return packFissures(size, lines, mountains, t0, t1)
}

/** The two existing sheets serve a different purpose where there is
 * just one rift per trough. A map texel stores signed metres across,
 * station along, exposure and profile row. The second sheet keeps a
 * two metre profile of jog, floor height, heat and inverse wall height.
 * This resolves a short cold plate even on a map with eight metre cells. */
function packRidges(data: TerrainData, lines: FissureLine[], h: (x: number, z: number) => number, start: number): FireFissures {
  const traced = performance.now(), { size } = data, n = FISSURE_N, cell = size / n
  const field = new Float32Array(2 * n * n * 4)
  const legs = fractures(data.layout, data.settings).legs
  for (let row = 0; row < lines.length; row++) {
    const { family, points: p } = lines[row], { dx, dz, gap } = legs[family]
    const end = p.length - 4, x = p[0], z = p[2], length = end * .5
    for (let i = 0; i <= end; i += 4) {
      const u = x - dz * i * .5, v = z + dx * i * .5
      const floor = h(u, v)
      const rim = Math.min(h(u + dx * gap, v + dz * gap), h(u - dx * gap, v - dz * gap))
      const j = (n + row) * n * 4 + i
      field[j] = (p[i] - u) * dx + (p[i + 2] - v) * dz
      field[j + 1] = floor
      field[j + 2] = p[i + 3]
      field[j + 3] = 2 / Math.max(1, rim - floor)
    }
    const grid = (a: number) => Math.floor((a + size / 2) / cell)
    const pad = 4
    const x0 = grid(Math.min(x, p[end])) - pad, x1 = grid(Math.max(x, p[end])) + pad
    const z0 = grid(Math.min(z, p[end + 2])) - pad, z1 = grid(Math.max(z, p[end + 2])) + pad
    for (let j = z0; j <= z1; j++) for (let i = x0; i <= x1; i++) {
      const u = (i + .5) * cell - size / 2 - x, v = (j + .5) * cell - size / 2 - z
      const across = dx * u + dz * v, along = dx * v - dz * u
      const d = Math.max(Math.abs(across), -along, along - length)
      const weight = 1 - d / (pad * cell)
      const k = ((j & (n - 1)) * n + (i & (n - 1))) * 4
      if (weight <= field[k + 2]) continue
      field[k] = across
      field[k + 1] = clamp(along * .5, 0, end / 4)
      field[k + 2] = weight
      field[k + 3] = row
    }
  }
  return { n, size, cell, field, lines, mountains: [], ridgeFloors: true, ms: [0, traced - start, performance.now() - traced] }
}

function packFissures(size: number, lines: FissureLine[], mountains: FissureMountain[], t0: number, t1: number): FireFissures {
  const n = FISSURE_N, cell = size / n
  const t2 = performance.now()
  const field = new Float32Array(FISSURE_SHEETS * n * n * 4)
  for (let sheet = 0; sheet < FISSURE_SHEETS; sheet++) rasterise(lines, n, size, sheet, field.subarray(sheet * n * n * 4, (sheet + 1) * n * n * 4))
  return { n, cell, size, field, lines, mountains, ms: [t1 - t0, t2 - t1, performance.now() - t2] }
}

/** A line that gives way to a hotter one of its sheet thins out over this many metres, and a piece left shorter than a stump goes. */
const YIELD_TAPER = 10, YIELD_STUMP = 20

/** The field for a set of lines: see the file note for what a texel holds. */
function rasterise(lines: readonly FissureLine[], n: number, size: number, sheet: number, field: Float32Array): void {
  const cell = size / n, half = size / 2, reach = FISSURE_REACH_CELLS * cell
  for (let k = 0; k < n * n; k++) field[k * 4 + 3] = reach
  const wrapIdx = (i: number): number => i & (n - 1)
  // Which line holds each texel (index + 1). Between two lines the hotter one keeps a texel it needs (lava that can be seen
  // before any crack), whichever was written first and whichever is nearer: a faint line a metre nearer the texel's middle took
  // it from a bright crack, which was then drawn with a dark break of one step's length (#898).
  const holder = new Int32Array(n * n), need = cell * 1.5
  for (let li = 0; li < lines.length; li++) {
    const line = lines[li]
    if (line.sheet !== sheet) continue
    const sign = line.kind === 'flow' ? -1 : 1
    const p = line.points
    // On a cliff the points lie a metre apart on the map, and each would visit over a hundred texels of 8 m. Points
    // are passed over while the straight piece in their place stays within 0.1 m and 0.03 of heat of each of them.
    for (let s = 0, e = 4; s + 4 < p.length; s = e, e = s + 4) {
      const ax = p[s], az = p[s + 2]
      for (let next = e + 4; next < p.length; next += 4) {
        const cx = p[next] - ax, cz = p[next + 2] - az, c2 = cx * cx + cz * cz
        if (c2 > cell * cell || c2 === 0) break
        let fits = true
        for (let m = s + 4; m < next && fits; m += 4) {
          const mx = p[m] - ax, mz = p[m + 2] - az, t = (mx * cx + mz * cz) / c2
          fits = t > 0 && t < 1 && Math.abs(mx * cz - mz * cx) < 0.1 * Math.sqrt(c2) && Math.abs(p[s + 3] + (p[next + 3] - p[s + 3]) * t - p[m + 3]) < 0.03
        }
        if (!fits) break
        e = next
      }
      const ex = p[e] - ax, ez = p[e + 2] - az, len2 = ex * ex + ez * ez
      const i0 = Math.floor((ax + Math.min(0, ex) - reach + half) / cell - 0.5), i1 = Math.ceil((ax + Math.max(0, ex) + reach + half) / cell - 0.5)
      const j0 = Math.floor((az + Math.min(0, ez) - reach + half) / cell - 0.5), j1 = Math.ceil((az + Math.max(0, ez) + reach + half) / cell - 0.5)
      for (let jj = j0; jj <= j1; jj++) for (let ii = i0; ii <= i1; ii++) {
        // Texel centres in the segment's own frame, so a line across the tile's edge is one line.
        const px = -half + (ii + 0.5) * cell - ax, pz = -half + (jj + 0.5) * cell - az
        const t = len2 > 0 ? clamp((px * ex + pz * ez) / len2, 0, 1) : 0
        const vx = ex * t - px, vz = ez * t - pz, d2 = vx * vx + vz * vz
        const k = (wrapIdx(jj) * n + wrapIdx(ii)) * 4
        const nearer = d2 < field[k + 3] * field[k + 3], heat = p[s + 3] + (p[e + 3] - p[s + 3]) * t, was = holder[k >> 2]
        if (was === 0 || was === li + 1) { if (!nearer) continue } else {
          const rank = sign < 0 && heat > 0.05 ? 2 + heat : heat, held = field[k + 2] < -0.05 ? 2 - field[k + 2] : Math.abs(field[k + 2])
          if (rank > held ? d2 >= need * need && !nearer : field[k + 3] < need || !nearer) continue
        }
        const d = Math.sqrt(d2)
        holder[k >> 2] = li + 1
        field[k] = vx; field[k + 1] = vz
        // Full heat near the line, none at the edge of what the field knows, so the read is smooth there.
        field[k + 2] = sign * heat * (1 - smooth(reach - 2 * cell, reach - cell, d))
        field[k + 3] = d
      }
    }
  }
}

export interface FissureRead {
  /** Metres to the nearest line, as the ground reads it. */
  distance: number
  /** Signed heat of that line there: above zero an open crack, below zero lava at the surface. */
  heat: number
  /** The vector from the place to that line, metres on the map: exact beside a straight line however coarse the field. */
  vx?: number
  vz?: number
}

/** The filtered read the ground shader makes, at a world position. */
export function fissureAt(f: FireFissures, x: number, z: number, out: FissureRead = { distance: 0, heat: 0 }): FissureRead {
  const { n, cell, size, field } = f
  const gx = (x + size / 2) / cell - 0.5, gz = (z + size / 2) / cell - 0.5
  const i0 = Math.floor(gx), j0 = Math.floor(gz), fx = gx - i0, fz = gz - j0
  const wrapIdx = (i: number): number => i & (n - 1)
  let best = Infinity
  for (let sheet = 0; sheet < FISSURE_SHEETS; sheet++) {
    const base = sheet * n * n * 4
    let vx = 0, vz = 0, heat = 0, d = 0
    for (let c = 0; c < 4; c++) {
      const k = base + (wrapIdx(j0 + (c >> 1)) * n + wrapIdx(i0 + (c & 1))) * 4
      const w = (c & 1 ? fx : 1 - fx) * (c >> 1 ? fz : 1 - fz)
      vx += field[k] * w; vz += field[k + 1] * w; heat += field[k + 2] * w; d += field[k + 3] * w
    }
    if (f.ridgeFloors) {
      // A blend of two row addresses must never draw an unrelated crack.
      const row = Math.round(d), p = f.lines[row]?.points
      if (!p || heat <= .53 || Math.abs(d - row) > .001) {
        out.distance = Infinity; out.heat = 0; out.vx = out.vz = 0
        return out
      }
      const station = Math.floor(vz), part = vz - station, k = ((n + row) * n + station) * 4
      const offset = field[k] + part * (field[k + 4] - field[k]) - vx
      const end = p.length - 4
      out.distance = Math.abs(offset)
      out.heat = (field[k + 2] + part * (field[k + 6] - field[k + 2])) * smooth(.53, .76, heat)
      out.vx = offset * (p[end + 2] - p[2]) / (end * .5)
      out.vz = offset * (p[0] - p[end]) / (end * .5)
      return out
    }
    // The nearer line, measured from its own edge: the one the ground draws here.
    const distance = Math.max(Math.hypot(vx, vz), d - FISSURE_PHANTOM * cell), edge = distance - fissureHalfWidth(heat)
    if (edge < best) { best = edge; out.distance = distance; out.heat = heat; out.vx = vx; out.vz = vz }
  }
  return out
}

/**
 * Between two lines the filtered vectors cancel and would draw a third. The filtered plain distance
 * is never short by more than this share of a texel, so it bounds the vector's answer from below.
 */
export const FISSURE_PHANTOM = 0.72

/** As a generation pass: after every pass that moves the ground. */
/**
 * The lines are traced on the planet as it was made, before a player's shaping (generate.ts runs those passes
 * after), and are not traced again at a stroke: that would cost the trace each time and move lines under the
 * player. Left alone they lay on reshaped ground like paint: a mountain dug away kept its glow in the pit. So where
 * the ground now differs from the ground they were traced on, the field's heat fades: whole up to `SHAPED_COOL[0]`
 * metres of difference, gone at `SHAPED_COOL[1]`. `before` is the heights as traced, on `data`'s own grid.
 */
export const SHAPED_COOL = [1, 2] as const
export function coolFissuresWhereShaped(data: Pick<TerrainData, 'heights' | 'resolution' | 'size' | 'fireFissures'>, before: Float32Array): void {
  const f = data.fireFissures
  if (!f) return
  const r = data.resolution, per = (r - 1) / f.n
  for (let j = 0; j < f.n; j++) for (let i = 0; i < f.n; i++) {
    // The most the ground moved on the grid points of this texel and round it.
    const gi = Math.round((i + 0.5) * per), gj = Math.round((j + 0.5) * per)
    let moved = 0
    for (let b = Math.max(0, gj - 1); b <= Math.min(r - 1, gj + 1); b++) for (let a = Math.max(0, gi - 1); a <= Math.min(r - 1, gi + 1); a++) moved = Math.max(moved, Math.abs(data.heights[b * r + a] - before[b * r + a]))
    if (moved <= SHAPED_COOL[0]) continue
    const keep = 1 - smooth(SHAPED_COOL[0], SHAPED_COOL[1], moved)
    for (let sheet = 0; sheet < (f.ridgeFloors ? 1 : FISSURE_SHEETS); sheet++) f.field[(sheet * f.n * f.n + j * f.n + i) * 4 + 2] *= keep
  }
}

export const fireFissuresPass: TerrainPass = {
  name: 'fireFissures',
  run(data) {
    data.fireFissures = buildFireFissures(data)
  },
}
