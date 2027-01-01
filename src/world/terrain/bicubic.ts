import type { TerrainData } from './generate'

/** Strict +/-1 cm bicubic deviation cap on drivable ground (<= 32 deg) so wheels never clip (#1352). */
export const BICUBIC_DRIVABLE_CLAMP = 0.01
/** Full C1 curvature deviation cap on steep non-drivable ridges/cliffs/peaks (still bounded by 4-corner [min, max]). */
export const BICUBIC_STEEP_CLAMP = 1.50
/** Gradient tan(slope) where the steep bicubic clamp begins opening (35.0 deg, strictly above tan(32 deg) = 0.6249). */
export const BICUBIC_STEEP_START = 0.70
/** Gradient tan(slope) where the full steep bicubic curvature applies (48.0 deg). */
export const BICUBIC_STEEP_FULL = 1.11

/** Smooth 0..1 blend from drivable (<= 33 deg) to steep non-drivable ridges (>= 45 deg). */
export function bicubicSteepBlend(grad: number): number {
  if (!Number.isFinite(grad) || grad <= BICUBIC_STEEP_START) return 0
  if (grad >= BICUBIC_STEEP_FULL) return 1
  const t = (grad - BICUBIC_STEEP_START) / (BICUBIC_STEEP_FULL - BICUBIC_STEEP_START)
  return t * t * (3 - 2 * t)
}

/** Maximum bicubic offset (metres) allowed from the linear collider triangle at gradient `grad`. */
export function bicubicClampLimit(grad: number): number {
  return BICUBIC_DRIVABLE_CLAMP + (BICUBIC_STEEP_CLAMP - BICUBIC_DRIVABLE_CLAMP) * bicubicSteepBlend(grad)
}

function cubic(a: number, b: number, c: number, d: number, t: number): number {
  return b + 0.5 * t * (c - a + t * (2*a - 5*b + 4*c - d + t * (3*(b-c) + d-a)))
}

function wrapIndex(i: number, period: number): number {
  if (i >= 0 && i < period) return i
  const m = i % period
  return m < 0 ? m + period : m
}

/** Sample in grid coordinates. The duplicate seam row and column are outside the period. */
export function bicubicElevation(data: Pick<TerrainData, 'resolution' | 'heights'>, x: number, z: number): number {
  if (!Number.isFinite(x) || !Number.isFinite(z)) return 0
  const n = data.resolution
  const period = n - 1
  const ix = Math.floor(x), iz = Math.floor(z)
  const b = wrapIndex(ix, period)
  const z1 = wrapIndex(iz, period)
  const h = data.heights
  const r1 = z1 * n
  if (x === ix && z === iz) return h[r1 + b]
  const a = b === 0 ? period - 1 : b - 1
  const c = b + 1 === period ? 0 : b + 1
  const d = c + 1 === period ? 0 : c + 1
  const z0 = z1 === 0 ? period - 1 : z1 - 1
  const z2 = z1 + 1 === period ? 0 : z1 + 1
  const z3 = z2 + 1 === period ? 0 : z2 + 1
  const r0 = z0 * n, r2 = z2 * n, r3 = z3 * n
  const fx = x - ix
  const h1b = h[r1 + b], h1c = h[r1 + c]
  const h2b = h[r2 + b], h2c = h[r2 + c]
  const y0 = cubic(h[r0 + a], h[r0 + b], h[r0 + c], h[r0 + d], fx)
  const y1 = cubic(h[r1 + a], h1b, h1c, h[r1 + d], fx)
  const y2 = cubic(h[r2 + a], h2b, h2c, h[r2 + d], fx)
  const y3 = cubic(h[r3 + a], h[r3 + b], h[r3 + c], h[r3 + d], fx)
  const y = cubic(y0, y1, y2, y3, z - iz)
  let lo = h1b < h1c ? h1b : h1c
  if (h2b < lo) lo = h2b
  if (h2c < lo) lo = h2c
  let hi = h1b > h1c ? h1b : h1c
  if (h2b > hi) hi = h2b
  if (h2c > hi) hi = h2c
  return y < lo ? lo : y > hi ? hi : y
}
