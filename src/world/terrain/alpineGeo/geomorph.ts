/**
 * Alpine geomorphology (#807): the mountains of a revision 2 Alpine world, carved the way the
 * Sierra Nevada and the San Juans were.
 *
 * The shape pass stands Alpine's rock as a crag field: a narrow mask over ridged noise, which reads
 * as needles rising straight out of a meadow, with no drainage between them and no foothills below.
 * This pass keeps that field's composition (where the mountains are, how tall) and rebuilds their
 * form from geomorphic processes on a coarse periodic lattice:
 *
 *  1. Floor and uplift. A wide minimum filter finds the valley floor under the crags; the crag excess
 *     above it, blurred, becomes the tectonic uplift. Mountains stay where they were and merge into
 *     ranges instead of standing as separate needles.
 *  2. Stream-power erosion, solved implicitly along the drainage tree (Braun and Willett 2013) with
 *     uplift, coarse to fine (16 m, then 8 m). Channels cut headward into the uplift, so ridges
 *     become a branching (dendritic) network with knife-edge arêtes where two basins meet, and
 *     couloirs and gullies run down every face.
 *  3. Glaciation above the snowline: the erosion law there uses drainage area spread across the
 *     valley, the way ice fills a trough, so high valleys open into U-shaped troughs and cirque
 *     bowls with horns standing between them.
 *  4. Hillslopes: mass-conserving talus relaxation at an angle of repose that varies with rock
 *     hardness bands, so hard benches stand as cliffs and soft rock spills into scree aprons.
 *  5. Aprons: walls shed concave talus and decomposed-granite fans onto the floor below, so faces
 *     sweep down into the valley instead of standing straight out of the meadow.
 *  6. An erosion filter (gradient-aligned stripes on jittered periodic grids, 64/32/16 m) cuts
 *     couloirs and ribs down every face; crests are sharpened before it.
 *  7. The result is upsampled to the 4 m grid with the original crag field's fine relief added back
 *     for granite texture, and blended in only over mountain ground and its aprons, away from the
 *     arrival pads and the central horn.
 *
 * Deterministic across engines: arithmetic, square roots and fixed iteration orders only, no
 * Math.pow, no sorts. Periodic on the tile, so the wrap seam stays exact. No renderer imports.
 */
import { pperlin, smoothstep, subSeed } from '../noise'

/** What the pass needs from the terrain: plain data, so tests and tools can call it directly. */
export interface GeomorphGrid {
  /** Samples per side, including the duplicated last row and column (the tile wraps). */
  resolution: number
  cell: number
  size: number
  heights: Float32Array
}

export interface GeomorphOptions {
  seed: number
  /** Arrival pads: nothing changes within `padClear` metres of one, and it eases in beyond. */
  pads: readonly { x: number; z: number }[]
  padClear: number
  /** Designed landforms left as they are (the central horn and its road), with a radius each. */
  keep?: readonly { x: number; z: number; radius: number }[]
  /** Profiling only. */
  timings?: Record<string, number>
}

/** Tuning, in one place so the lab can sweep it. Lengths in metres. */
export const GEOMORPH = {
  /** Radius of the minimum filter that finds the valley floor under the crags. */
  floorRadius: 176,
  /** Blur radius turning the crag excess into broad uplift. */
  upliftRadius: 40,
  /** Excess below this (metres) is valley floor: base level for drainage. */
  baseLevel: 4,
  /** Stream-power erodibility and the share of the uplift applied over the run. */
  erodibility: 0.008,
  upliftShare: 0.55,
  /** Total uplift over the run as a multiple of the target's remaining share: taller steady state. */
  upliftGain: 2.0,
  /** Largest gain allowed when matching the summits back to the crag field's height. */
  restoreCap: 1.4,
  /** Steps at 32 m, 16 m and 8 m. Most of the drainage organises on the coarse lattices. */
  steps32: 40,
  steps16: 14,
  steps8: 8,
  /** 0 skips the stream-power landscape and carves the crag relief with the erosion filter alone
   * (approach A on its own, for comparison in tools/alpine-geomorph-lab.ts). */
  streamPower: 1,
  /** Drainage area (m^2) at which a channel head forms; smaller faces stay at their angle of repose. */
  channelArea: 2500,
  /** Glacial erodibility above the snowline, as a share of the mountains' tallest uplift. */
  glacial: 0.011,
  snowline: 0.45,
  /** Talus and decomposed-granite aprons: walls taller than apronWall metres shed a concave apron
   * reaching apronReach metres (varied by up to half either way) onto the floor below. */
  apronWall: 38,
  apronReach: 120,
  /** Angle of repose (tangent) for scree and for the hardest bands. */
  screeTalus: 0.85,
  cliffTalus: 3.0,
  /** Height of the rock bands that stand as cliffs. */
  bandHeight: 46,
  /** How much of the crag field's fine relief is kept as texture. */
  detail: 0.4,
  /** How far (metres) the ranges may spread past the crag field's own footprint. */
  footprintReach: 24,
  /** Crest sharpening: the relief minus its blur over this radius, added back at this gain. */
  sharpenRadius: 24,
  sharpen: 0.7,
  /** Erosion filter: couloir spacings (metres, each dividing the tile) and depth per metre of spacing. */
  gullySpacings: [64, 32, 16] as readonly number[],
  gullyDepth: 0.3,
} as const

type Tuning = { -readonly [K in keyof typeof GEOMORPH]: (typeof GEOMORPH)[K] extends readonly number[] ? readonly number[] : number }

const clamp = (x: number, lo: number, hi: number) => (x < lo ? lo : x > hi ? hi : x)
const wrapIndex = (i: number, n: number) => ((i % n) + n) % n

/** Separable periodic box filter (radius in cells), repeated `passes` times: a cheap Gaussian. */
function blur(src: Float64Array, n: number, radius: number, passes: number): Float64Array {
  const a = Float64Array.from(src), b = new Float64Array(n * n)
  const w = 2 * radius + 1
  for (let p = 0; p < passes; p++) {
    for (let j = 0; j < n; j++) {
      const row = j * n
      let sum = 0
      for (let k = -radius; k <= radius; k++) sum += a[row + wrapIndex(k, n)]
      for (let i = 0; i < n; i++) {
        b[row + i] = sum / w
        sum += a[row + wrapIndex(i + radius + 1, n)] - a[row + wrapIndex(i - radius, n)]
      }
    }
    for (let i = 0; i < n; i++) {
      let sum = 0
      for (let k = -radius; k <= radius; k++) sum += b[wrapIndex(k, n) * n + i]
      for (let j = 0; j < n; j++) {
        a[j * n + i] = sum / w
        sum += b[wrapIndex(j + radius + 1, n) * n + i] - b[wrapIndex(j - radius, n) * n + i]
      }
    }
  }
  return a
}

/** Periodic running minimum over a window of 2 radius + 1 along one line (van Herk, Gil and Werman). */
function minLine(read: (i: number) => number, write: (i: number, v: number) => void, n: number, radius: number,
  line: Float64Array, prefix: Float64Array, suffix: Float64Array) {
  const w = 2 * radius + 1, len = n + 2 * radius
  for (let i = 0; i < len; i++) line[i] = read(wrapIndex(i - radius, n))
  for (let i = 0; i < len; i++) prefix[i] = i % w === 0 ? line[i] : Math.min(prefix[i - 1], line[i])
  for (let i = len - 1; i >= 0; i--) suffix[i] = i === len - 1 || (i + 1) % w === 0 ? line[i] : Math.min(suffix[i + 1], line[i])
  for (let i = 0; i < n; i++) write(i, Math.min(suffix[i], prefix[i + w - 1]))
}

/** Separable periodic minimum filter, radius in cells (a square window). */
function minFilter(src: Float64Array, n: number, radius: number): Float64Array {
  const tmp = new Float64Array(n * n), out = new Float64Array(n * n)
  const len = n + 2 * radius + 1
  const line = new Float64Array(len), prefix = new Float64Array(len), suffix = new Float64Array(len)
  for (let j = 0; j < n; j++) minLine(i => src[j * n + i], (i, v) => { tmp[j * n + i] = v }, n, radius, line, prefix, suffix)
  for (let i = 0; i < n; i++) minLine(j => tmp[j * n + i], (j, v) => { out[j * n + i] = v }, n, radius, line, prefix, suffix)
  return out
}

/** The midpoint of b and c on the cubic through four evenly spaced samples. */
const cubicMid = (a: number, b: number, c: number, d: number) => (9 * (b + c) - a - d) / 16

/** Double a periodic lattice's resolution by cubic interpolation. */
function upsample(src: Float64Array, n: number): Float64Array {
  const m = 2 * n
  // Rows first: each source row doubled along x, then the columns doubled along z.
  const rows = new Float64Array(n * m), out = new Float64Array(m * m)
  for (let j = 0; j < n; j++) {
    const r = j * n, o = j * m
    for (let i = 0; i < n; i++) {
      rows[o + 2 * i] = src[r + i]
      rows[o + 2 * i + 1] = cubicMid(src[r + wrapIndex(i - 1, n)], src[r + i], src[r + wrapIndex(i + 1, n)], src[r + wrapIndex(i + 2, n)])
    }
  }
  for (let j = 0; j < n; j++) {
    const a = wrapIndex(j - 1, n) * m, b = j * m, c = wrapIndex(j + 1, n) * m, d = wrapIndex(j + 2, n) * m
    const even = 2 * j * m, odd = even + m
    for (let i = 0; i < m; i++) {
      out[even + i] = rows[b + i]
      out[odd + i] = cubicMid(rows[a + i], rows[b + i], rows[c + i], rows[d + i])
    }
  }
  return out
}

/** Downsample a periodic lattice by two, averaging each 2 x 2 block's corner-centred tent. */
function downsample(src: Float64Array, n: number): Float64Array {
  const m = n >> 1, out = new Float64Array(m * m)
  const at = (i: number, j: number) => src[wrapIndex(j, n) * n + wrapIndex(i, n)]
  for (let j = 0; j < m; j++) for (let i = 0; i < m; i++) {
    const x = 2 * i, z = 2 * j
    out[j * m + i] = (4 * at(x, z) + 2 * (at(x - 1, z) + at(x + 1, z) + at(x, z - 1) + at(x, z + 1))
      + at(x - 1, z - 1) + at(x + 1, z - 1) + at(x - 1, z + 1) + at(x + 1, z + 1)) / 16
  }
  return out
}

const DI = [1, -1, 0, 0, 1, -1, 1, -1]
const DJ = [0, 0, 1, -1, 1, 1, -1, -1]
const DL = [1, 1, 1, 1, Math.SQRT2, Math.SQRT2, Math.SQRT2, Math.SQRT2]
const INV_DL = DL.map(d => 1 / d)

/** For each cell of an n x n periodic lattice, its eight neighbours in DI/DJ order. */
function neighbours(n: number): Int32Array {
  const out = new Int32Array(n * n * 8)
  for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) {
    const k = j * n + i
    for (let d = 0; d < 8; d++) out[k * 8 + d] = wrapIndex(j + DJ[d], n) * n + wrapIndex(i + DI[d], n)
  }
  return out
}

/** A deterministic hash in [0, 1) of a cell, a direction and a step. */
function jitter(k: number, d: number, step: number, seed: number): number {
  let h = Math.imul(k, 374761393) ^ Math.imul(d + 1, 668265263) ^ Math.imul(step + 7, 2246822519) ^ seed
  h = Math.imul(h ^ (h >>> 13), 1274126177)
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296
}

/**
 * One landscape on an n x n periodic lattice of spacing `cell`: uplift, stream power with a glacial
 * term above the snowline, and talus relaxation, for `steps` steps. `h` is updated in place;
 * `floor` is the base it never cuts below; `fixed` marks base-level cells.
 */
function evolve(
  h: Float64Array, floor: Float64Array, uplift: Float64Array, talus: Float64Array, fixed: Uint8Array,
  n: number, cell: number, steps: number, T: Tuning, snowY: number, seed: number,
) {
  const count = n * n
  const nb = neighbours(n)
  const rec = new Int32Array(count), dist = new Float64Array(count)
  const donorCount = new Int32Array(count), donorStart = new Int32Array(count + 1), donors = new Int32Array(count)
  const stack = new Int32Array(count), work = new Int32Array(count)
  const area = new Float64Array(count), spread = new Float64Array(count), ring = new Float64Array(count)
  const cellArea = cell * cell
  const wobble = new Float32Array(count * 8)
  for (let k = 0; k < wobble.length; k++) wobble[k] = 1 + 0.3 * jitter(k >> 3, k & 7, 0, seed)
  const channelLo = 0.3 * T.channelArea, channelHi = 1.5 * T.channelArea
  for (let step = 0; step < steps; step++) {
    // Receivers: steepest descent among the eight neighbours, each slope jittered by up to a
    // quarter so channels wander off the lattice's axes and diagonals instead of running in
    // parallel ruled lines.
    donorCount.fill(0)
    for (let k = 0; k < count; k++) {
      rec[k] = k; dist[k] = cell
      if (fixed[k]) continue
      let best = 0
      const y = h[k], base = k * 8
      for (let d = 0; d < 8; d++) {
        const q = nb[base + d]
        const drop = y - h[q]
        if (drop <= 0) continue
        const slope = drop * INV_DL[d] * wobble[base + ((d + step) & 7)]
        if (slope > best) { best = slope; rec[k] = q; dist[k] = DL[d] * cell }
      }
      if (rec[k] !== k) donorCount[rec[k]]++
    }
    donorStart[0] = 0
    for (let k = 0; k < count; k++) donorStart[k + 1] = donorStart[k] + donorCount[k]
    for (let k = 0; k < count; k++) work[k] = donorStart[k]
    for (let k = 0; k < count; k++) if (rec[k] !== k) donors[work[rec[k]]++] = k
    // Stack: every drainage tree from its outlet up, receivers before donors.
    let top = 0
    for (let k = 0; k < count; k++) {
      if (rec[k] !== k) continue
      let read = top
      stack[top++] = k
      while (read < top) {
        const c = stack[read++]
        for (let q = donorStart[c]; q < donorStart[c + 1]; q++) stack[top++] = donors[q]
      }
    }
    // Drainage area, from the tips down.
    area.fill(cellArea)
    for (let s = count - 1; s >= 0; s--) {
      const k = stack[s]
      if (rec[k] !== k) area[rec[k]] += area[k]
    }
    // Ice fills the trough: above the snowline the erosion reads the largest area within two
    // cells, so a glacier's bed widens across its valley into a U, and a cirque's floor into a bowl.
    // Only ground near or above the snowline needs it.
    const iceLo = snowY - 40, iceSpan = 100
    for (let k = 0; k < count; k++) {
      if (fixed[k] || h[k] < iceLo - 30) continue
      let m = area[k]
      const base = k * 8
      for (let d = 0; d < 8; d++) { const a = area[nb[base + d]] * 0.8; if (a > m) m = a }
      ring[k] = m
    }
    for (let k = 0; k < count; k++) {
      if (fixed[k] || h[k] < iceLo) { spread[k] = 0; continue }
      let m = ring[k]
      const base = k * 8
      for (let d = 0; d < 8; d++) { const q = nb[base + d]; const a = (h[q] < iceLo - 30 ? area[q] : ring[q]) * 0.8; if (a > m) m = a }
      spread[k] = m
    }
    // Implicit stream power (n = 1, m = 1/2), outlets first.
    for (let s = 0; s < count; s++) {
      const k = stack[s]
      if (fixed[k]) continue
      const y = h[k] + uplift[k]
      const r = rec[k]
      if (r === k) { h[k] = y; continue }
      // Below a channel head the face is a hillslope: the talus shapes it, not the stream.
      let c = (area[k] - channelLo) / (channelHi - channelLo)
      c = c <= 0 ? 0 : c >= 1 ? 1 : c * c * (3 - 2 * c)
      let glacier = 0
      if (spread[k] > 0) {
        let i = (h[k] - iceLo) / iceSpan
        i = i <= 0 ? 0 : i >= 1 ? 1 : i * i * (3 - 2 * i)
        let g = (spread[k] - channelLo) / (channelHi - channelLo)
        g = g <= 0 ? 0 : g >= 1 ? 1 : g * g * (3 - 2 * g)
        glacier = i * g
      }
      if (c <= 0 && glacier <= 0) { h[k] = y; continue }
      const f = (c * T.erodibility * Math.sqrt(area[k]) + (glacier > 0 ? glacier * T.glacial * Math.sqrt(spread[k]) : 0)) * cell / dist[k]
      let next = (y + f * h[r]) / (1 + f)
      if (next < floor[k]) next = floor[k]
      h[k] = next
    }
    // Talus: a face steeper than its angle of repose sheds the excess to every neighbour it
    // overhangs, in proportion, so aprons spread evenly instead of combing along the lattice.
    if (step % 2 === 1 || step === steps - 1) {
      for (let pass = 0; pass < 2; pass++) for (let k = 0; k < count; k++) {
        if (fixed[k]) continue
        const y = h[k], base = k * 8, limit = talus[k] * cell
        let total = 0, most = 0
        for (let d = 0; d < 8; d++) {
          const e = y - h[nb[base + d]] - limit * DL[d]
          if (e > 0) { total += e; if (e > most) most = e }
        }
        if (total <= 0) continue
        // Shed half the largest excess, shared by each neighbour's share of the total.
        const shed = 0.5 * most
        h[k] = y - shed
        for (let d = 0; d < 8; d++) {
          const q = nb[base + d]
          const e = y - h[q] - limit * DL[d]
          if (e > 0 && !fixed[q]) h[q] += shed * e / total
        }
      }
    }
  }
}

/**
 * The erosion filter: couloirs and ribs that run straight down every face. On a jittered grid of
 * spacing `spacing` (dividing the tile, so the pattern wraps), each grid point lays stripes across
 * the local fall line, phased from the point itself; nearby points are blended by distance. Where
 * the faces turn, the stripes turn with them, so gullies fan and converge the way water and rockfall
 * cut them. Octaves run coarse to fine, each reading the slope the last one left, so finer gullies
 * branch off the ribs of coarser ones. `relief` is updated in place; arithmetic only.
 */
function erosionFilter(relief: Float64Array, n: number, cell: number, size: number, seed: number, T: Tuning, spacings: readonly number[]) {
  const gx = new Float64Array(n * n), gz = new Float64Array(n * n)
  for (const spacing of spacings) {
    const cells = Math.round(size / spacing)
    if (cells * spacing !== size) continue
    // The jittered grid points, one per cell, within the middle three fifths of their cell.
    const octaveSeed = seed + spacing * 131
    const pointX = new Float64Array(cells * cells), pointZ = new Float64Array(cells * cells)
    for (let qj = 0; qj < cells; qj++) for (let qi = 0; qi < cells; qi++) {
      pointX[qj * cells + qi] = (0.2 + 0.6 * jitter(qi, qj, 1, octaveSeed)) * spacing
      pointZ[qj * cells + qi] = (0.2 + 0.6 * jitter(qj, qi, 2, octaveSeed)) * spacing
    }
    // The fall line, from differences two samples apart, where there is relief to carve.
    const invStep = 1 / (4 * cell)
    for (let j = 0; j < n; j++) {
      const up = (j + 2 < n ? j + 2 : j + 2 - n) * n, down = (j >= 2 ? j - 2 : j - 2 + n) * n, row = j * n
      for (let i = 0; i < n; i++) {
        const k = row + i
        if (relief[k] < 2) continue
        const right = i + 2 < n ? i + 2 : i + 2 - n, left = i >= 2 ? i - 2 : i - 2 + n
        gx[k] = (relief[row + right] - relief[row + left]) * invStep
        gz[k] = (relief[up + i] - relief[down + i]) * invStep
      }
    }
    const reach = 1.5 * spacing, reach2 = reach * reach, inv = 1 / spacing
    for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) {
      const k = j * n + i
      const r = relief[k]
      if (r < 2) continue
      const slope2 = gx[k] * gx[k] + gz[k] * gz[k]
      if (slope2 < 0.0225) continue
      const slope = Math.sqrt(slope2)
      // Across the fall line.
      const ax = -gz[k] / slope, az = gx[k] / slope
      const x = i * cell, z = j * cell
      const ci = Math.floor(x * inv), cj = Math.floor(z * inv)
      let sum = 0, weights = 0
      for (let dj = -1; dj <= 1; dj++) {
        const qj = cj + dj, row = (qj < 0 ? qj + cells : qj >= cells ? qj - cells : qj) * cells
        for (let di = -1; di <= 1; di++) {
          const qi = ci + di, q = row + (qi < 0 ? qi + cells : qi >= cells ? qi - cells : qi)
          const ox = x - qi * spacing - pointX[q], oz = z - qj * spacing - pointZ[q]
          const d2 = ox * ox + oz * oz
          if (d2 >= reach2) continue
          const fall = 1 - d2 / reach2, w = fall * fall
          // A smoothstep cosine: 1 on the rib through the grid point, -1 in the gullies either side.
          const t = (ox * ax + oz * az) * inv + 0.5
          const tri = Math.abs(2 * (t - Math.floor(t)) - 1)
          sum += w * (2 * tri * tri * (3 - 2 * tri) - 1)
          weights += w
        }
      }
      if (!(weights > 0)) continue
      const g = sum / weights
      // Gullies cut as V notches; ribs stand rounder and lower.
      const shaped = g >= 0 ? 0.55 * g : g
      let a = (slope - 0.15) / 0.75, b = (r - 4) / 56
      a = a >= 1 ? 1 : a * a * (3 - 2 * a)
      b = b <= 0 ? 0 : b >= 1 ? 1 : b * b * (3 - 2 * b)
      const amplitude = T.gullyDepth * spacing * a * b
      relief[k] = Math.max(0, r + amplitude * shaped)
    }
  }
}

/**
 * Concave talus aprons on an n x n periodic lattice: the horizontal distance d from every cell to
 * the nearest wall (relief over T.apronWall), by a two-sweep chamfer transform repeated so it wraps,
 * and an apron of T.apronWall (1 - d / reach)^2 above the floor. The square makes it concave, steep
 * at the wall's foot and easing out flat, the way scree and decomposed granite lie. The reach
 * varies along the range with a periodic noise, so fans and short aprons alternate.
 */
function apronField(relief: Float64Array, n: number, cell: number, size: number, seed: number, T: Tuning): Float64Array {
  const far = 1e9, dist = new Float64Array(n * n)
  for (let k = 0; k < dist.length; k++) dist[k] = relief[k] >= T.apronWall ? 0 : far
  const straight = cell, diagonal = cell * Math.SQRT2
  for (let round = 0; round < 2; round++) {
    for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) {
      const k = j * n + i, up = wrapIndex(j - 1, n) * n
      let d = dist[k]
      const l = dist[j * n + wrapIndex(i - 1, n)] + straight; if (l < d) d = l
      const u = dist[up + i] + straight; if (u < d) d = u
      const ul = dist[up + wrapIndex(i - 1, n)] + diagonal; if (ul < d) d = ul
      const ur = dist[up + wrapIndex(i + 1, n)] + diagonal; if (ur < d) d = ur
      dist[k] = d
    }
    for (let j = n - 1; j >= 0; j--) for (let i = n - 1; i >= 0; i--) {
      const k = j * n + i, down = wrapIndex(j + 1, n) * n
      let d = dist[k]
      const r = dist[j * n + wrapIndex(i + 1, n)] + straight; if (r < d) d = r
      const dn = dist[down + i] + straight; if (dn < d) d = dn
      const dl = dist[down + wrapIndex(i - 1, n)] + diagonal; if (dl < d) d = dl
      const dr = dist[down + wrapIndex(i + 1, n)] + diagonal; if (dr < d) d = dr
      dist[k] = d
    }
  }
  const out = new Float64Array(n * n)
  for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) {
    const k = j * n + i
    const reach = T.apronReach * (1 + 0.5 * pperlin(i / n * 12, j / n * 12, seed, 12, 12))
    const t = 1 - dist[k] / reach
    out[k] = t > 0 ? T.apronWall * t * t : 0
  }
  return out
}

/** Reshape the mountains of `grid` in place. Returns the coarse lattice for tools. */
export function alpineGeomorph(grid: GeomorphGrid, options: GeomorphOptions, tuning: Partial<Tuning> = {}) {
  const T: Tuning = { ...GEOMORPH, ...tuning }
  const { resolution, cell, size, heights } = grid
  const timings = options.timings
  let mark = performance.now()
  const lap = (name: string) => {
    if (!timings) return
    const now = performance.now(); timings[`alpineGeomorph.${name}`] = now - mark; mark = now
  }
  const span = resolution - 1
  // The 8 m, 16 m and 32 m lattices: the tile must divide evenly.
  if (span % 8 !== 0) return null
  const fineN = span / 2
  const fineCell = cell * 2
  const half = size / 2

  // The crag field on the 8 m lattice.
  const source = new Float64Array(fineN * fineN)
  for (let j = 0; j < fineN; j++) for (let i = 0; i < fineN; i++) source[j * fineN + i] = heights[2 * j * resolution + 2 * i]

  // 1. Floor and uplift.
  const floorRaw = minFilter(source, fineN, Math.round(T.floorRadius / fineCell))
  const floor = blur(floorRaw, fineN, Math.round(T.floorRadius / fineCell / 2), 2)
  for (let k = 0; k < floor.length; k++) if (floor[k] > source[k]) floor[k] = source[k]
  const excess = new Float64Array(fineN * fineN)
  for (let k = 0; k < excess.length; k++) excess[k] = Math.max(0, source[k] - floor[k])
  const broad = blur(excess, fineN, Math.max(1, Math.round(T.upliftRadius / fineCell / 1.7)), 3)
  // Keep the tallest crags' height in the ranges they become: scale the blurred field so its high
  // end matches the original's.
  let topSource = 0, topBroad = 0
  for (let k = 0; k < excess.length; k++) { if (excess[k] > topSource) topSource = excess[k]; if (broad[k] > topBroad) topBroad = broad[k] }
  if (!(topBroad > 1)) return null
  const gain = 0.82 * topSource / topBroad
  const target = new Float64Array(fineN * fineN)
  // The ranges keep the crag field's footprint, dilated a little for their aprons: the meadows,
  // the lake basins and the pads' approaches stay open.
  const inside = new Float64Array(fineN * fineN)
  for (let k = 0; k < inside.length; k++) inside[k] = excess[k] > 8 ? 1 : 0
  const footprint = blur(inside, fineN, Math.max(1, Math.round(T.footprintReach / fineCell)), 2)
  for (let k = 0; k < target.length; k++) target[k] = broad[k] * gain * smoothstep(0.04, 0.5, footprint[k])
  lap('uplift')

  // Rock hardness: banded with height, so hard strata stand as cliff bands between scree ledges,
  // broken along the strike by a periodic noise.
  const seed = subSeed(options.seed, 8071)
  const hardnessAt = (x: number, z: number, y: number) => {
    const warp = pperlin((x + half) / size * 6, (z + half) / size * 6, seed, 6, 6)
    const band = y / T.bandHeight + 0.9 * warp
    const f = band - Math.floor(band)
    const massive = 0.5 + 0.5 * pperlin((x + half) / size * 4, (z + half) / size * 4, seed + 3, 4, 4)
    return clamp(smoothstep(0.55, 0.7, f) * (1 - smoothstep(0.88, 0.97, f)) * 0.8 + 0.45 * massive - 0.15, 0, 1)
  }
  /** Angle of repose per cell (tangent): scree on soft rock, cliffs on the hard bands. */
  const talus = (n: number, c: number, h: Float64Array) => {
    const out = new Float64Array(n * n)
    for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) {
      out[j * n + i] = T.screeTalus + (T.cliffTalus - T.screeTalus) * hardnessAt(i * c - half, j * c - half, h[j * n + i])
    }
    return out
  }

  let topTarget = 0
  for (let k = 0; k < target.length; k++) if (target[k] > topTarget) topTarget = target[k]
  const snowRelative = T.snowline * topTarget

  // 2 to 4, coarse to fine: 32 m, 16 m, then 8 m. Each level starts from the relief the level
  // above left, upsampled, plus the floor; the first from a share of the target. The uplift adds
  // the rest of the target over the run, and the erosion balances it into steady-state relief.
  const relSnow = (f: Float64Array) => {
    let lo = Infinity
    for (let k = 0; k < f.length; k++) if (f[k] < lo) lo = f[k]
    return lo + snowRelative
  }
  const totalSteps = T.steps32 + T.steps16 + T.steps8
  const perStep = T.upliftShare * T.upliftGain / totalSteps
  const levels = [{ factor: 4, steps: T.steps32 }, { factor: 2, steps: T.steps16 }, { factor: 1, steps: T.steps8 }]
  // Floors and targets for each level, by repeated downsampling of the 8 m fields.
  const floors: Float64Array[] = [floor], targets: Float64Array[] = [target]
  for (let l = 1; l < levels.length; l++) {
    floors.push(downsample(floors[l - 1], fineN >> (l - 1)))
    targets.push(downsample(targets[l - 1], fineN >> (l - 1)))
  }
  let relief: Float64Array | null = null
  let fH: Float64Array = source
  for (let level = 0; T.streamPower && level < levels.length; level++) {
    const { factor, steps } = levels[level]
    const depth = levels.length - 1 - level
    const n = fineN / factor, c = fineCell * factor
    const lFloor = floors[depth], lTarget = targets[depth]
    const h = new Float64Array(n * n), fixed = new Uint8Array(n * n), uplift = new Float64Array(n * n)
    const start = relief ? upsample(relief, n / 2) : null
    for (let k = 0; k < h.length; k++) {
      fixed[k] = lTarget[k] < T.baseLevel ? 1 : 0
      uplift[k] = fixed[k] ? 0 : lTarget[k] * perStep
      if (fixed[k]) h[k] = factor === 1 ? source[k] : lFloor[k]
      else if (start) h[k] = lFloor[k] + Math.max(0, start[k])
      else {
        // A seeded wobble so the first drainage pattern does not follow the lattice.
        const i = k % n, j = (k - i) / n
        h[k] = lFloor[k] + lTarget[k] * (1 - T.upliftShare) + 2 * pperlin(i / n * 32, j / n * 32, seed + 7, 32, 32)
      }
    }
    evolve(h, lFloor, uplift, talus(n, c, h), fixed, n, c, steps, T, relSnow(lFloor), seed + level)
    relief = new Float64Array(n * n)
    for (let k = 0; k < h.length; k++) relief[k] = h[k] - lFloor[k]
    fH = h
    lap(`level${c}m`)
  }

  // Match the summit heights to the crag field's: one gain on the relief over the floor.
  let topNew = 0
  for (let k = 0; k < fH.length; k++) if (fH[k] - floor[k] > topNew) topNew = fH[k] - floor[k]
  const restore = topNew > 1 ? Math.min(T.restoreCap, topSource * 0.97 / topNew) : 1

  // 5. Back to the 4 m grid. The new relief is cubic between 8 m samples; the crag field's own
  // relief finer than 8 m is kept, scaled, as texture.
  const newRelief = new Float64Array(fineN * fineN)
  for (let k = 0; k < fH.length; k++) newRelief[k] = (fH[k] - floor[k]) * restore
  // Erosion at 8 m leaves crests a cell or two wide; sharpen the relief so arêtes read as knife
  // edges and couloirs as cuts. Heavier on high, steep ground; none on the floor.
  const smoothRelief = blur(newRelief, fineN, Math.max(1, Math.round(T.sharpenRadius / fineCell / 1.7)), 2)
  for (let k = 0; k < newRelief.length; k++) {
    const r = newRelief[k]
    newRelief[k] = Math.max(0, r + T.sharpen * (r - smoothRelief[k]) * smoothstep(10, 80, r))
  }
  // Aprons: walls do not drop straight onto the meadow. Rockfall and decomposed granite pile at
  // their feet in concave fans that sweep the faces down into the valley.
  const apron = apronField(newRelief, fineN, fineCell, size, seed + 211, T)
  for (let k = 0; k < newRelief.length; k++) if (apron[k] > newRelief[k]) newRelief[k] = apron[k]
  lap('apron')
  // The erosion filter's broadest octave on the 8 m lattice; the finer ones on the 4 m grid, where
  // their V notches keep their edges.
  erosionFilter(newRelief, fineN, fineCell, size, seed + 101, T, T.gullySpacings.slice(0, 1))
  const reliefUp = upsample(newRelief, fineN)
  erosionFilter(reliefUp, span, cell, size, seed + 101, T, T.gullySpacings.slice(1))
  lap('erosionFilter')
  const floorUp = upsample(floor, fineN), sourceUp = upsample(source, fineN)
  // Where an apron reaches past the crag footprint it is allowed to stand: 1 on it, 0 off it.
  const apronMask = new Float64Array(fineN * fineN)
  for (let k = 0; k < apronMask.length; k++) apronMask[k] = smoothstep(0.5, 3, apron[k])
  const apronUp = upsample(apronMask, fineN)
  const excessUp = upsample(excess, fineN), footprintUp = upsample(footprint, fineN)
  const clear2 = options.padClear * options.padClear
  const ease = options.padClear + 80
  for (let j = 0; j < span; j++) for (let i = 0; i < span; i++) {
    const k = j * resolution + i, u = j * span + i
    const x = i * cell - half, z = j * cell - half
    let pad = 1
    for (const p of options.pads) {
      let dx = x - p.x, dz = z - p.z
      dx -= size * Math.round(dx / size); dz -= size * Math.round(dz / size)
      const d2 = dx * dx + dz * dz
      if (d2 < clear2) { pad = 0; break }
      if (d2 < ease * ease) pad = Math.min(pad, smoothstep(options.padClear, ease, Math.sqrt(d2)))
    }
    if (pad <= 0) continue
    for (const keep of options.keep ?? []) {
      let dx = x - keep.x, dz = z - keep.z
      dx -= size * Math.round(dx / size); dz -= size * Math.round(dz / size)
      pad = Math.min(pad, smoothstep(keep.radius, keep.radius + 80, Math.sqrt(dx * dx + dz * dz)))
    }
    if (pad <= 0) continue
    const original = heights[k]
    const fineRelief = original - sourceUp[u]
    const carved = floorUp[u] + Math.max(0, reliefUp[u]) + T.detail * fineRelief * smoothstep(4, 40, reliefUp[u])
    // Only mountain ground changes: where either the crags or the new ranges stand.
    const weight = pad * smoothstep(1, 10, Math.max(excessUp[u], reliefUp[u])) * Math.max(smoothstep(0.02, 0.2, footprintUp[u]), apronUp[u])
    if (weight <= 0) continue
    heights[k] = Math.fround(original + (carved - original) * weight)
  }
  for (let j = 0; j < resolution; j++) heights[j * resolution + span] = heights[j * resolution]
  for (let i = 0; i < resolution; i++) heights[span * resolution + i] = heights[i]
  lap('compose')
  return { fineN, floor, relief: newRelief }
}
