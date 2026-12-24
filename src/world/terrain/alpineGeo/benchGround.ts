/**
 * The ground of granite shelves and goat ledges (#820), baked once per world for the terrain
 * shader. The heightfield is 4 m a cell, so a bench's tread, lip and soil margin cannot be
 * carried by the mesh, and a colour rule read from the mesh normal follows its triangles. This
 * bake gives the shader three fields that do not depend on the mesh at all. The shader reads them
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
 *
 * One texel per heightfield cell, wrapping like the world. RGBA8 (A: rock tread, read on the CPU only): 1 MB for a 2048 m world.
 * Only revision 2 Alpine worlds with shelves (terrain.alpineShelves, on by default, #1054) build it; every other world keeps
 * the shader's mask off and draws exactly as before.
 */
import type { GraniteShelf } from './shelves'

/** Metres either side of the tread edge that R can represent. */
export const BENCH_RANGE = 8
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
  /** Climbing traverses (#820 on #1009): treads like a shelf's, but on bare rock, so marked in alpha. */
  benchTraverses?: readonly { path: Float32Array }[]
}

export interface BenchGround {
  /** Texels per side; the texture covers the whole world once. */
  n: number
  /** RGBA8, row major in z like the heights. */
  data: Uint8Array
}

// One bake per world: the main and the clipmap ground materials both ask for it.
// Keyed on the world's data and checked against its bench lists, which a new world replaces.
const baked = new WeakMap<object, { shelves: unknown, ledges: unknown, traverses: unknown, result: BenchGround | null }>()

/** Bake the bench ground, or null when the world has no shelves or ledges. */
export function bakeBenchGround(grid: BenchGrid): BenchGround | null {
  const hit = baked.get(grid)
  if (hit && hit.shelves === grid.graniteShelves && hit.ledges === grid.goatLedges && hit.traverses === grid.benchTraverses) return hit.result
  const result = bake(grid)
  baked.set(grid, { shelves: grid.graniteShelves, ledges: grid.goatLedges, traverses: grid.benchTraverses, result })
  return result
}

function bake(grid: BenchGrid): BenchGround | null {
  const benches: { path: Float32Array; rock?: boolean }[] = [...(grid.graniteShelves ?? []), ...(grid.goatLedges ?? []), ...(grid.benchTraverses ?? []).map(t => ({ path: t.path, rock: true }))]
  if (benches.length === 0) return null
  const span = grid.resolution - 1
  const n = span, cell = grid.cell, size = grid.size, half = size / 2
  const signed = new Float32Array(n * n).fill(BENCH_RANGE)
  const floor = new Float32Array(n * n).fill(NaN)
  // 1 where the nearest bench is a rock tread (a traverse): no grass grows on it.
  const rock = new Uint8Array(n * n)
  const wrap = (v: number) => ((v % n) + n) % n

  for (const b of benches) {
    const p = b.path, count = p.length / 4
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
      for (let j = j0; j <= j1; j++) {
        const z = j * cell - half
        for (let i = i0; i <= i1; i++) {
          const x = i * cell - half
          const t = len2 > 0 ? Math.min(1, Math.max(0, ((x - ax) * ex + (z - az) * ez) / len2)) : 0
          const dx = x - (ax + ex * t), dz = z - (az + ez * t)
          const d = Math.sqrt(dx * dx + dz * dz) - (ah + (bh - ah) * t)
          const at = wrap(j) * n + wrap(i)
          if (d < signed[at]) { signed[at] = d; floor[at] = af + (bf - af) * t; rock[at] = b.rock ? 1 : 0 }
        }
      }
    }
  }

  // Gradient per cell, then the steepest gradient within CREST_REACH of each gentle cell.
  const h = grid.heights, res = grid.resolution
  const height = (i: number, j: number) => h[wrap(j) * res + wrap(i)]
  const grad = new Float32Array(n * n)
  for (let j = 0; j < n; j++) {
    for (let i = 0; i < n; i++) {
      const gx = (height(i + 1, j) - height(i - 1, j)) / (2 * cell)
      const gz = (height(i, j + 1) - height(i, j - 1)) / (2 * cell)
      grad[j * n + i] = Math.sqrt(gx * gx + gz * gz)
    }
  }
  const r = Math.max(1, Math.round(CREST_REACH / cell))
  const data = new Uint8Array(n * n * 4)
  for (let j = 0; j < n; j++) {
    for (let i = 0; i < n; i++) {
      const at = j * n + i
      const s = signed[at]
      data[4 * at] = Math.round(Math.min(1, Math.max(0, (s + BENCH_RANGE) / (2 * BENCH_RANGE))) * 255)
      // Alpha: a rock tread. Read on the CPU only (ground cover); the shader samples xyz.
      if (rock[at]) data[4 * at + 3] = 255
      if (floor[at] === floor[at] && height(i, j) > floor[at] + 1.5) data[4 * at + 2] = 255
      if (grad[at] >= CREST_GENTLE || s < BENCH_RANGE * 0.5) continue
      let steep = 0
      for (let dj = -r; dj <= r; dj++) {
        for (let di = -r; di <= r; di++) {
          if (di * di + dj * dj > r * r) continue
          const g = grad[wrap(j + dj) * n + wrap(i + di)]
          if (g > steep) steep = g
        }
      }
      const crest = Math.min(1, Math.max(0, (steep - 0.55) / 0.35))
      data[4 * at + 1] = Math.round(crest * crest * (3 - 2 * crest) * 255)
    }
  }
  return { n, data }
}

/**
 * Metres from the nearest tread edge at (x, z), bilinear like the shader's read (negative on a
 * tread), and whether it is the riser side. For CPU placement: ground cover thins with it.
 */
export function benchEdgeAt(bench: BenchGround, size: number, x: number, z: number): { edge: number; riser: boolean; rock: boolean } {
  const n = bench.n, cell = size / n, d = bench.data
  const fx = (x + size / 2) / cell, fz = (z + size / 2) / cell
  const i = Math.floor(fx), j = Math.floor(fz), u = fx - i, v = fz - j
  const at = (a: number, b: number) => 4 * ((((b % n) + n) % n) * n + (((a % n) + n) % n))
  const r = (k: number) => d[k] / 255 * 2 * BENCH_RANGE - BENCH_RANGE
  const k00 = at(i, j), k10 = at(i + 1, j), k01 = at(i, j + 1), k11 = at(i + 1, j + 1)
  const edge = (r(k00) * (1 - u) + r(k10) * u) * (1 - v) + (r(k01) * (1 - u) + r(k11) * u) * v
  const riser = ((d[k00 + 2] * (1 - u) + d[k10 + 2] * u) * (1 - v) + (d[k01 + 2] * (1 - u) + d[k11 + 2] * u) * v) > 127
  const rock = ((d[k00 + 3] * (1 - u) + d[k10 + 3] * u) * (1 - v) + (d[k01 + 3] * (1 - u) + d[k11 + 3] * u) * v) > 127
  return { edge, riser, rock }
}
