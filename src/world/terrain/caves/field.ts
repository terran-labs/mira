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
  if (k <= 0) return a > b ? a : b
  let h = 0.5 + (0.5 * (a - b)) / k
  h = h < 0 ? 0 : h > 1 ? 1 : h
  return b + (a - b) * h + k * h * (1 - h)
}

/** Smooth minimum (a rounded cut of one solid by another): `k` is the rounding width in metres. */
export function smoothMin(a: number, b: number, k: number): number {
  return -smoothMax(-a, -b, k)
}

function lattice(ix: number, iy: number, iz: number, seed: number): number {
  // Two rounds of the 2D avalanche hash; the low 24 bits become a value in [-1, 1].
  const h = hash2(hash2(ix, iy, seed) | 0, iz, seed ^ 0x51ed270b)
  return ((h & 0xffffff) / 0x7fffff) - 1
}

/** Seeded 3D value noise with quintic interpolation, in [-1, 1]. One lattice cell per unit. */
export function noise3(x: number, y: number, z: number, seed: number): number {
  const x0 = Math.floor(x), y0 = Math.floor(y), z0 = Math.floor(z)
  const fx = x - x0, fy = y - y0, fz = z - z0
  const u = fx * fx * fx * (fx * (fx * 6 - 15) + 10)
  const v = fy * fy * fy * (fy * (fy * 6 - 15) + 10)
  const w = fz * fz * fz * (fz * (fz * 6 - 15) + 10)
  const c000 = lattice(x0, y0, z0, seed), c100 = lattice(x0 + 1, y0, z0, seed)
  const c010 = lattice(x0, y0 + 1, z0, seed), c110 = lattice(x0 + 1, y0 + 1, z0, seed)
  const c001 = lattice(x0, y0, z0 + 1, seed), c101 = lattice(x0 + 1, y0, z0 + 1, seed)
  const c011 = lattice(x0, y0 + 1, z0 + 1, seed), c111 = lattice(x0 + 1, y0 + 1, z0 + 1, seed)
  const a = c000 + (c100 - c000) * u, b = c010 + (c110 - c010) * u
  const c = c001 + (c101 - c001) * u, d = c011 + (c111 - c011) * u
  const lo = a + (b - a) * v, hi = c + (d - c) * v
  return lo + (hi - lo) * w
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
  return sum / norm
}
