import type { TerrainData } from './generate'

function cubic(a: number, b: number, c: number, d: number, t: number): number {
  return b + 0.5 * t * (c - a + t * (2*a - 5*b + 4*c - d + t * (3*(b-c) + d-a)))
}

/** Sample in grid coordinates. The duplicate seam row and column are outside the period. */
export function bicubicElevation(data: Pick<TerrainData, 'resolution' | 'heights'>, x: number, z: number): number {
  const n = data.resolution
  const period = n - 1
  const ix = Math.floor(x), iz = Math.floor(z)
  const wrap = (i: number) => ((i % period) + period) % period
  const a = wrap(ix - 1), b = wrap(ix), c = wrap(ix + 1), d = wrap(ix + 2)
  const h = data.heights
  if (x === ix && z === iz) return h[wrap(iz) * n + b]
  const row = (j: number) => {
    const start = wrap(j) * n
    return cubic(h[start+a], h[start+b], h[start+c], h[start+d], x-ix)
  }
  const y = cubic(row(iz-1), row(iz), row(iz+1), row(iz+2), z-iz)
  const top = wrap(iz) * n, bottom = wrap(iz+1) * n
  const lo = Math.min(h[top+b], h[top+c], h[bottom+b], h[bottom+c])
  const hi = Math.max(h[top+b], h[top+c], h[bottom+b], h[bottom+c])
  return Math.max(lo, Math.min(hi, y))
}
