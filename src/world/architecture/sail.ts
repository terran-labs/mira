import type { SailSpec } from './grammar'
import type { BaseDetail, SpaceBaseLod } from './meshBuilder'

type Point = [number, number, number]

/** Rows up the mast and columns out along the boom, for each level of detail. */
const GRID = [[22, 9], [13, 6], [8, 4], [5, 2]] as const

/**
 * One opaque sail: a raked mast and a membrane bellied by the wind, with smooth normals on both
 * faces. `floor` is where the mast's footing ends, below the seabed.
 */
export function emitSail(m: Parameters<BaseDetail>[0], s: SailSpec, lod: SpaceBaseLod, floor: number): void {
  const [rows, cols] = GRID[lod]
  const dx = Math.cos(s.heading), dz = Math.sin(s.heading)
  /** The mast rakes downwind, more toward its tip. */
  const mast = (y: number): Point => {
    const t = Math.max(0, y / s.height)
    return [s.x + dx * s.rake * t * t, s.y + y, s.z + dz * s.rake * t * t]
  }
  const cloth = (t: number, u: number): Point => {
    const p = mast(s.foot + (s.height * 0.97 - s.foot) * t)
    // A full foot narrowing to a small rounded head, the trailing edge lifted toward the boom's end.
    const run = s.reach * (0.05 + 0.95 * (1 - t) ** 0.72) * u
    const belly = s.belly * Math.sin(Math.PI * u ** 0.8) * (1 - t * 0.7)
    return [p[0] + dx * run - dz * belly, p[1] + s.reach * 0.14 * u * u * (1 - t), p[2] + dz * run + dx * belly]
  }
  const grid = Array.from({ length: rows + 1 }, (_, i) =>
    Array.from({ length: cols + 1 }, (_, j) => cloth(i / rows, j / cols)))
  // Normals come from the surface itself, so a coarse level is lit like the fine one.
  const normals = grid.map((row, i) => row.map((_, j): Point => {
    const e = 0.004
    // Step in from every edge, so the two samples each way never land on the same spot.
    const inside = (v: number) => Math.min(1 - 2 * e, Math.max(2 * e, v))
    const t = inside(i / rows), u = inside(j / cols)
    const a = cloth(t - e, u), b = cloth(t + e, u), c = cloth(t, u - e), d = cloth(t, u + e)
    const p = [b[0] - a[0], b[1] - a[1], b[2] - a[2]], q = [d[0] - c[0], d[1] - c[1], d[2] - c[2]]
    const n: Point = [p[1] * q[2] - p[2] * q[1], p[2] * q[0] - p[0] * q[2], p[0] * q[1] - p[1] * q[0]]
    const l = Math.hypot(...n) || 1
    return [n[0] / l, n[1] / l, n[2] / l]
  }))
  const back = (n: Point): Point => [-n[0], -n[1], -n[2]]
  for (let i = 0; i < rows; i++) {
    for (let j = 0; j < cols; j++) {
      const a = grid[i][j], b = grid[i + 1][j], c = grid[i + 1][j + 1], d = grid[i][j + 1]
      const na = normals[i][j], nb = normals[i + 1][j], nc = normals[i + 1][j + 1], nd = normals[i][j + 1]
      m.addTri('shell', a, b, c, true, [na, nb, nc])
      m.addTri('shell', a, c, d, true, [na, nc, nd])
      m.addTri('shell', c, b, a, false, [back(nc), back(nb), back(na)])
      m.addTri('shell', d, c, a, false, [back(nd), back(nc), back(na)])
    }
  }
  // The mast, in short lengths so its rake reads as one curve.
  const lengths = [8, 5, 3, 2][lod], sides = [14, 10, 7, 5][lod]
  const radius = (y: number) => s.mastRadius * (1 - 0.72 * Math.max(0, y) / s.height)
  m.addCylinder('shell', s.x, floor, s.z, s.mastRadius * 1.7, s.mastRadius, s.y - floor, sides, true)
  for (let i = 0; i < lengths; i++) {
    const y0 = s.height * i / lengths, y1 = s.height * (i + 1) / lengths
    const p = mast(y0), q = mast(y1)
    m.addCylinder('trim', p[0], p[1], p[2], radius(y0), radius(y1), q[1] - p[1], sides, true, q[0] - p[0], q[2] - p[2])
  }
  if (lod >= 3) return
  // The boom under the foot, the lit trailing edge, and battens that follow the cloth.
  const edge = lod === 0 ? 1 : 2
  for (let j = 0; j < cols; j++) m.addBeam('trim', grid[0][j], grid[0][j + 1], s.mastRadius * 0.26)
  for (let i = 0; i < rows; i += edge) m.addBeam('glow', grid[i][cols], grid[Math.min(rows, i + edge)][cols], 0.13)
  if (lod > 1) return
  for (const t of [0.25, 0.5, 0.75]) {
    const i = Math.round(t * rows)
    for (let j = 0; j < cols; j++) m.addBeam('accent', grid[i][j], grid[i][j + 1], 0.11)
  }
}
