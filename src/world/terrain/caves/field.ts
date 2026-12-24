/**
 * Scalar-field building blocks for cave volumes: seeded 3D noise and smooth set operations.
 *
 * Pure TypeScript under the determinism rules of ../noise.ts (integer hashing, floor, sqrt and
 * + - * / only), so a cave volume is the same on every machine, in a worker and in a test.
 *
 * Convention used by every cave field: the value is positive inside rock and negative in air,
 * in metres near the surface. The surface is the zero level.
 */
import { hash2 } from '../noise'

/** Smooth maximum (a rounded union of two solids): `k` is the rounding width in metres. */
export function smoothMax(a: number, b: number, k: number): number {
  const d = a - b
  if (!Number.isFinite(k) || k <= 0) return d > 0 ? a : b
  if (d <= -k) return b
  if (d >= k) return a
  const h = 0.5 + (0.5 * d) / k
  return b + d * h + k * h * (1 - h)
}

/** Smooth minimum (a rounded cut of one solid by another): `k` is the rounding width in metres. */
export function smoothMin(a: number, b: number, k: number): number {
  const d = b - a
  if (!Number.isFinite(k) || k <= 0) return d > 0 ? a : b
  if (d <= -k) return b
  if (d >= k) return a
  const h = 0.5 + (0.5 * d) / k
  return b - d * h - k * h * (1 - h)
}

const INV_HALF_24 = 1 / 0x7fffff

/**
 * The eight lattice values of recent cells, one cell for each of eight seed slots. A cave field
 * is sampled down columns of voxels, several to a lattice cell, and each octave (and each other
 * noise) has a seed of its own: so the same cell comes back many times in a row, and its eight
 * values (twelve hashes) are the same numbers every time. Keyed on the whole cell and seed.
 */
const SLOTS = 8
const cellKey = new Float64Array(SLOTS * 4).fill(NaN)
const cellValues = new Float64Array(SLOTS * 8)

/** Seeded 3D value noise with quintic interpolation, in [-1, 1]. One lattice cell per unit. */
export function noise3(x: number, y: number, z: number, seed: number): number {
  const x0 = Math.floor(x), y0 = Math.floor(y), z0 = Math.floor(z)
  const fx = x - x0, fy = y - y0, fz = z - z0
  const u = fx * fx * fx * (fx * (fx * 6 - 15) + 10)
  const v = fy * fy * fy * (fy * (fy * 6 - 15) + 10)
  const w = fz * fz * fz * (fz * (fz * 6 - 15) + 10)
  const slot = seed & (SLOTS - 1), k = slot * 4, cv = slot * 8
  let c000: number, c100: number, c010: number, c110: number, c001: number, c101: number, c011: number, c111: number
  if (cellKey[k] === x0 && cellKey[k + 1] === y0 && cellKey[k + 2] === z0 && cellKey[k + 3] === seed) {
    c000 = cellValues[cv]; c100 = cellValues[cv + 1]; c010 = cellValues[cv + 2]; c110 = cellValues[cv + 3]
    c001 = cellValues[cv + 4]; c101 = cellValues[cv + 5]; c011 = cellValues[cv + 6]; c111 = cellValues[cv + 7]
  } else {
    const x1 = x0 + 1, y1 = y0 + 1, z1 = z0 + 1
    const zSeed = seed ^ 0x51ed270b
    // Share the four 2D (x, y) avalanche hashes across z0 and z1 (12 hashes instead of 16),
    // and defer the affine /0x7fffff - 1 scaling until after trilinear interpolation (-8 divs/subs).
    const h00 = hash2(x0, y0, seed) | 0, h10 = hash2(x1, y0, seed) | 0
    const h01 = hash2(x0, y1, seed) | 0, h11 = hash2(x1, y1, seed) | 0
    c000 = hash2(h00, z0, zSeed) & 0xffffff
    c100 = hash2(h10, z0, zSeed) & 0xffffff
    c010 = hash2(h01, z0, zSeed) & 0xffffff
    c110 = hash2(h11, z0, zSeed) & 0xffffff
    c001 = hash2(h00, z1, zSeed) & 0xffffff
    c101 = hash2(h10, z1, zSeed) & 0xffffff
    c011 = hash2(h01, z1, zSeed) & 0xffffff
    c111 = hash2(h11, z1, zSeed) & 0xffffff
    cellKey[k] = x0; cellKey[k + 1] = y0; cellKey[k + 2] = z0; cellKey[k + 3] = seed
    cellValues[cv] = c000; cellValues[cv + 1] = c100; cellValues[cv + 2] = c010; cellValues[cv + 3] = c110
    cellValues[cv + 4] = c001; cellValues[cv + 5] = c101; cellValues[cv + 6] = c011; cellValues[cv + 7] = c111
  }
  const a = c000 + (c100 - c000) * u, b = c010 + (c110 - c010) * u
  const c = c001 + (c101 - c001) * u, d = c011 + (c111 - c011) * u
  const lo = a + (b - a) * v, hi = c + (d - c) * v
  return (lo + (hi - lo) * w) * INV_HALF_24 - 1
}

/** Fractal 3D noise: `octaves` layers, each twice as fine and half as strong. About [-1, 1]. */
export function fbm3(x: number, y: number, z: number, seed: number, octaves: number): number {
  let sum = 0, amp = 0.5, norm = 0
  for (let o = 0; o < octaves; o++) {
    sum += amp * noise3(x, y, z, seed + o * 131)
    norm += amp
    x = x * 2 + 17.3; y = y * 2 - 9.1; z = z * 2 + 4.7
    amp *= 0.5
  }
  return norm > 0 ? sum / norm : 0
}
