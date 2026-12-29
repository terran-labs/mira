/**
 * The ground of granite shelves and goat ledges (#820), baked once per world for the terrain
 * shader. The heightfield is 4 m a cell, so a bench's tread, lip and soil margin cannot be
 * carried by the mesh, and a colour rule read from the mesh normal follows its triangles. This
 * bake gives the shader fields that do not depend on the mesh at all. The shader reads them
 * per vertex and interpolates (no extra fragment texture: #772), which a distance field survives:
 *
 * - R: signed distance from the edge of a bench's level tread, in metres, from the carved
 *   centrelines (`GraniteShelf.path`). Negative inside the tread, positive outside, -BENCH_RANGE
 *   to +BENCH_RANGE mapped to 0..1. A distance survives linear filtering where a 0/1 mask would
 *   not, so the shader can place the soil margin and the lip anywhere between texels and break
 *   it with noise far below the cell size.
 * - G: bare crest, 0..1: gentle ground ringed by steep rock within CREST_REACH, where the
 *   meadow rule paints a green diamond on a ridge top. The shader paints granite there.
 * - B: 1 on the uphill (riser) side of a bench, where the ground stands more than 1.5 m above the
 *   floor, 0 on the downhill (lip) side, a shelf's rim (at most rimHeight, 1.2 m) included. It
 *   changes inside the tread, where the shader does not read it, so filtering never shows.
 * - A: 0 for a shelf. For a goat ledge, how far across it: LEDGE_LIP at the open edge to 255 at the
 *   wall. Soil gathers against the wall, so the tufts grow there and the goats' line runs outside them.
 *
 * One texel per heightfield cell, wrapping like the world. RGBA8: 1 MB for a 2048 m world.
 * Only worlds with shelves (alpineShelves, link version 2) build it; every other world keeps
 * the shader's mask off and draws exactly as before.
 */
import { drain, type SliceStep } from '../../../core/sliced'
import type { GraniteShelf } from './shelves'

/** Metres either side of the tread edge that R can represent. */
export const BENCH_RANGE = 8
/** A channel at a ledge's open edge; its wall is 255 and a shelf is 0. */
export const LEDGE_LIP = 64
/** How far from a gentle cell the steep rock that makes it a crest may be (m). */
const CREST_REACH = 8
/** Gradient (rise over run) below which a cell is gentle enough to grow a meadow. */
const CREST_GENTLE = 0.35

export interface BenchGrid {
  size: number
  resolution: number
  cell: number
  heights: Float32Array
  graniteShelves?: readonly GraniteShelf[]
  goatLedges?: readonly GraniteShelf[]
}

export interface BenchGround {
  /** Texels per side; the texture covers the whole world once. */
  n: number
  /** RGBA8, row major in z like the heights. */
  data: Uint8Array
}

// One bake per world: the main and the clipmap ground materials both ask for it.
// Keyed on the world's data and checked against its bench lists, which a new world replaces.
const baked = new WeakMap<object, { shelves: unknown, ledges: unknown, result: BenchGround | null }>()

/** Bake the bench ground, or null when the world has no shelves or ledges. */
export function bakeBenchGround(grid: BenchGrid): BenchGround | null {
  return drain(benchGroundSteps(grid))
}

/** `bakeBenchGround` in pieces, for ground reshaped under a player's eyes (#542). Whoever asks after it finds it baked. */
export function* benchGroundSteps(grid: BenchGrid): Generator<SliceStep, BenchGround | null> {
  const hit = baked.get(grid)
  if (hit && hit.shelves === grid.graniteShelves && hit.ledges === grid.goatLedges) return hit.result
  const result = yield* bake(grid)
  baked.set(grid, { shelves: grid.graniteShelves, ledges: grid.goatLedges, result })
  return result
}

function* bake(grid: BenchGrid): Generator<SliceStep, BenchGround | null> {
  const shelfCount = grid.graniteShelves?.length ?? 0
  const benches = [...(grid.graniteShelves ?? []), ...(grid.goatLedges ?? [])]
  if (benches.length === 0) return null
  const span = grid.resolution - 1
  const n = span, cell = grid.cell, size = grid.size, half = size / 2
  const signed = new Float32Array(n * n).fill(BENCH_RANGE)
  const floor = new Float32Array(n * n).fill(NaN)
  const across = new Uint8Array(n * n)
  const wrap = (v: number) => v >= 0 && v < n ? v : ((v % n) + n) % n
  const h = grid.heights, res = grid.resolution
  const height = (i: number, j: number) => h[wrap(j) * res + wrap(i)]
  const groundAt = (x: number, z: number) => height(Math.round((x + half) / cell), Math.round((z + half) / cell))

  for (const [index, b] of benches.entries()) {
    yield
    const p = b.path, count = p.length / 4
    // Which side of the path the wall stands on: the higher ground 6 m past the edges, over the whole ledge.
    const ledge = index >= shelfCount
    let wall = 0, tx = 1, tz = 0
    for (let k = 0; ledge && k + 1 < count; k++) {
      const dx = p[4 * k + 4] - p[4 * k], dz = p[4 * k + 5] - p[4 * k + 1], len = Math.hypot(dx, dz)
      if (len === 0) continue
      const out = (p[4 * k + 3] + 6) / len, x = p[4 * k], z = p[4 * k + 1]
      wall += groundAt(x - dz * out, z + dx * out) - groundAt(x + dz * out, z - dx * out)
    }
    const side = wall < 0 ? -1 : 1
    for (let k = 0; k < count; k++) {
      // Each point, and the segment to the next, as a capsule of varying half width.
      const ax = p[4 * k], az = p[4 * k + 1], af = p[4 * k + 2], ah = p[4 * k + 3]
      const last = k === count - 1
      const bx = last ? ax : p[4 * k + 4], bz = last ? az : p[4 * k + 5], bh = last ? ah : p[4 * k + 7]
      const bf = last ? af : p[4 * k + 6]
      const reach = Math.max(ah, bh) + BENCH_RANGE
      const i0 = Math.floor((Math.min(ax, bx) - reach + half) / cell), i1 = Math.ceil((Math.max(ax, bx) + reach + half) / cell)
      const j0 = Math.floor((Math.min(az, bz) - reach + half) / cell), j1 = Math.ceil((Math.max(az, bz) + reach + half) / cell)
      const ex = bx - ax, ez = bz - az, len2 = ex * ex + ez * ez
      if (len2 > 0) { tx = ex / Math.sqrt(len2); tz = ez / Math.sqrt(len2) }
      for (let j = j0; j <= j1; j++) {
        const z = j * cell - half
        for (let i = i0; i <= i1; i++) {
          const x = i * cell - half
          const t = len2 > 0 ? Math.min(1, Math.max(0, ((x - ax) * ex + (z - az) * ez) / len2)) : 0
          const dx = x - (ax + ex * t), dz = z - (az + ez * t)
          const wide = ah + (bh - ah) * t
          const d = Math.sqrt(dx * dx + dz * dz) - wide
          const at = wrap(j) * n + wrap(i)
          if (d < signed[at]) {
            signed[at] = d; floor[at] = af + (bf - af) * t
            const to = Math.min(1, Math.max(-1, side * (dz * tx - dx * tz) / Math.max(wide, 0.01)))
            across[at] = ledge ? Math.round(LEDGE_LIP + (255 - LEDGE_LIP) * (to + 1) / 2) : 0
          }
        }
      }
    }
  }

  // Keep the gradient rounded to the same precision as the heights.
  const grad = new Float32Array(n * n)
  for (let j = 0; j < n; j++) {
    if ((j & 63) === 0) yield
    const row = j * res, above = wrap(j - 1) * res, below = wrap(j + 1) * res
    for (let i = 0; i < n; i++) {
      const gx = (h[row + wrap(i + 1)] - h[row + wrap(i - 1)]) / (2 * cell)
      const gz = (h[below + i] - h[above + i]) / (2 * cell)
      grad[j * n + i] = Math.sqrt(gx * gx + gz * gz)
    }
  }
  const r = Math.max(1, Math.round(CREST_REACH / cell))
  const data = new Uint8Array(n * n * 4)
  for (let j = 0; j < n; j++) {
    if ((j & 15) === 0) yield
    for (let i = 0; i < n; i++) {
      const at = j * n + i
      const s = signed[at]
      data[4 * at] = Math.round(Math.min(1, Math.max(0, (s + BENCH_RANGE) / (2 * BENCH_RANGE))) * 255)
      data[4 * at + 3] = across[at]
      if (floor[at] === floor[at] && height(i, j) > floor[at] + 1.5) data[4 * at + 2] = 255
      // Only steep rock can make a crest. Its byte increases with slope, so taking the
      // largest byte gives the same result as finding the steepest neighbour first.
      const steep = grad[at]
      if (steep <= 0.55) continue
      const crest = Math.min(1, (steep - 0.55) / 0.35)
      const strength = Math.round(crest * crest * (3 - 2 * crest) * 255)
      for (let dj = -r; dj <= r; dj++) {
        const row = wrap(j + dj) * n
        for (let di = -r; di <= r; di++) {
          if (di * di + dj * dj > r * r) continue
          const to = row + wrap(i + di)
          // Protect the drivable margin of a shelf, but only the tread of a narrow ledge.
          if (grad[to] >= CREST_GENTLE || signed[to] < (across[to] > 0 ? 0 : BENCH_RANGE * 0.5)) continue
          const green = 4 * to + 1
          if (strength > data[green]) data[green] = strength
        }
      }
    }
  }
  return { n, data }
}

/**
 * Metres from the nearest tread edge at (x, z), bilinear like the shader's read (negative on a
 * tread), whether it is the riser side, and how far across a goat ledge it is: 0 at the lip to 1 at the
 * wall, -1 on a shelf or away from any bench. For CPU placement: ground cover thins with it.
 */
export function benchEdgeAt(bench: BenchGround, size: number, x: number, z: number): { edge: number; riser: boolean; across: number } {
  const n = bench.n, cell = size / n, d = bench.data
  const fx = (x + size / 2) / cell, fz = (z + size / 2) / cell
  const i = Math.floor(fx), j = Math.floor(fz), u = fx - i, v = fz - j
  const at = (a: number, b: number) => 4 * ((((b % n) + n) % n) * n + (((a % n) + n) % n))
  const r = (k: number) => d[k] / 255 * 2 * BENCH_RANGE - BENCH_RANGE
  const k00 = at(i, j), k10 = at(i + 1, j), k01 = at(i, j + 1), k11 = at(i + 1, j + 1)
  const edge = (r(k00) * (1 - u) + r(k10) * u) * (1 - v) + (r(k01) * (1 - u) + r(k11) * u) * v
  const riser = ((d[k00 + 2] * (1 - u) + d[k10 + 2] * u) * (1 - v) + (d[k01 + 2] * (1 - u) + d[k11 + 2] * u) * v) > 127
  const near = d[at(Math.round(fx), Math.round(fz)) + 3]
  return { edge, riser, across: near < LEDGE_LIP ? -1 : (near - LEDGE_LIP) / (255 - LEDGE_LIP) }
}
