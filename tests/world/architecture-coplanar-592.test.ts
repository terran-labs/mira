import { describe, expect, it } from 'vitest'
import type { ArchitectureKind, ArchitecturePlacement } from '../../src/world/terrain/architectureLayout'
import { buildArchitectureShape } from '../../src/world/terrain/architectureShapes'

const ALL_KINDS: readonly ArchitectureKind[] = [
  'launch-ramp',
  'spine-ramp',
  'sky-overlook',
  'chevron-arcade',
  'split-kickers',
]

type Pt2 = readonly [number, number]

interface Tri {
  ax: number; ay: number; az: number
  bx: number; by: number; bz: number
  cx: number; cy: number; cz: number
  nx: number; ny: number; nz: number
  d: number
  minX: number; maxX: number
  minY: number; maxY: number
  minZ: number; maxZ: number
}

function cross2(a: Pt2, b: Pt2, p: Pt2): number {
  return (b[0] - a[0]) * (p[1] - a[1]) - (b[1] - a[1]) * (p[0] - a[0])
}

function polyArea2(poly: readonly Pt2[]): number {
  if (poly.length < 3) return 0
  let sum = 0
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i]
    const b = poly[(i + 1) % poly.length]
    sum += a[0] * b[1] - b[0] * a[1]
  }
  return Math.abs(sum) * 0.5
}

function clipHalfPlane(poly: readonly Pt2[], a: Pt2, b: Pt2): Pt2[] {
  const out: Pt2[] = []
  const n = poly.length
  if (n === 0) return out
  for (let i = 0; i < n; i++) {
    const p1 = poly[i]
    const p2 = poly[(i + 1) % n]
    const d1 = cross2(a, b, p1)
    const d2 = cross2(a, b, p2)
    const in1 = d1 >= -1e-9
    const in2 = d2 >= -1e-9
    if (in1 && in2) {
      out.push(p2)
    } else if (in1 && !in2) {
      const t = d1 / (d1 - d2)
      out.push([p1[0] + (p2[0] - p1[0]) * t, p1[1] + (p2[1] - p1[1]) * t])
    } else if (!in1 && in2) {
      const t = d1 / (d1 - d2)
      out.push([p1[0] + (p2[0] - p1[0]) * t, p1[1] + (p2[1] - p1[1]) * t])
      out.push(p2)
    }
  }
  return out
}

function ensureCCW(tri: [Pt2, Pt2, Pt2]): [Pt2, Pt2, Pt2] {
  return cross2(tri[0], tri[1], tri[2]) < 0 ? [tri[0], tri[2], tri[1]] : tri
}

function triOverlapArea2D(t1: [Pt2, Pt2, Pt2], t2: [Pt2, Pt2, Pt2]): number {
  const clip = ensureCCW(t1)
  let poly: Pt2[] = ensureCCW(t2)
  for (let e = 0; e < 3 && poly.length >= 3; e++) {
    poly = clipHalfPlane(poly, clip[e], clip[(e + 1) % 3])
  }
  return polyArea2(poly)
}

function extractTriangles(position: ArrayLike<number>, index: ArrayLike<number>): Tri[] {
  const tris: Tri[] = []
  for (let t = 0; t < index.length; t += 3) {
    const ia = index[t] * 3, ib = index[t + 1] * 3, ic = index[t + 2] * 3
    const ax = position[ia], ay = position[ia + 1], az = position[ia + 2]
    const bx = position[ib], by = position[ib + 1], bz = position[ib + 2]
    const cx = position[ic], cy = position[ic + 1], cz = position[ic + 2]
    const ux = bx - ax, uy = by - ay, uz = bz - az
    const vx = cx - ax, vy = cy - ay, vz = cz - az
    let nx = uy * vz - uz * vy
    let ny = uz * vx - ux * vz
    let nz = ux * vy - uy * vx
    const len = Math.hypot(nx, ny, nz)
    if (len < 1e-8) continue
    nx /= len; ny /= len; nz /= len
    const d = nx * ax + ny * ay + nz * az
    tris.push({
      ax, ay, az, bx, by, bz, cx, cy, cz,
      nx, ny, nz, d,
      minX: Math.min(ax, bx, cx), maxX: Math.max(ax, bx, cx),
      minY: Math.min(ay, by, cy), maxY: Math.max(ay, by, cy),
      minZ: Math.min(az, bz, cz), maxZ: Math.max(az, bz, cz),
    })
  }
  return tris
}

function findCoplanarOverlaps(
  position: ArrayLike<number>,
  index: ArrayLike<number>,
  planeTol = 0.01,
  areaTol = 1e-4,
): Array<{ i: number; j: number; area: number; planeDiff: number }> {
  const tris = extractTriangles(position, index)
  const hits: Array<{ i: number; j: number; area: number; planeDiff: number }> = []
  for (let i = 0; i < tris.length; i++) {
    const a = tris[i]
    for (let j = i + 1; j < tris.length; j++) {
      const b = tris[j]
      if (
        a.maxX < b.minX - planeTol || b.maxX < a.minX - planeTol ||
        a.maxY < b.minY - planeTol || b.maxY < a.minY - planeTol ||
        a.maxZ < b.minZ - planeTol || b.maxZ < a.minZ - planeTol
      ) continue
      const ndot = a.nx * b.nx + a.ny * b.ny + a.nz * b.nz
      if (Math.abs(ndot) <= 0.999) continue
      const sign = ndot >= 0 ? 1 : -1
      const planeDiff = Math.abs(a.d - sign * b.d)
      if (planeDiff >= planeTol) continue
      // Verify all three vertices of triangle b lie within planeTol of triangle a's plane.
      const da = Math.abs(a.nx * b.ax + a.ny * b.ay + a.nz * b.az - a.d)
      const db = Math.abs(a.nx * b.bx + a.ny * b.by + a.nz * b.bz - a.d)
      const dc = Math.abs(a.nx * b.cx + a.ny * b.cy + a.nz * b.cz - a.d)
      if (Math.max(da, db, dc) >= planeTol) continue

      // Project onto an orthonormal 2D basis in triangle a's plane.
      const hx = Math.abs(a.nx) < 0.9 ? 1 : 0
      const hy = Math.abs(a.nx) < 0.9 ? 0 : 1
      let ux = a.ny * 0 - a.nz * hy
      let uy = a.nz * hx - a.nx * 0
      let uz = a.nx * hy - a.ny * hx
      const ul = Math.hypot(ux, uy, uz)
      ux /= ul; uy /= ul; uz /= ul
      const vx = a.ny * uz - a.nz * uy
      const vy = a.nz * ux - a.nx * uz
      const vz = a.nx * uy - a.ny * ux

      const proj = (x: number, y: number, z: number): Pt2 => [
        x * ux + y * uy + z * uz,
        x * vx + y * vy + z * vz,
      ]
      const area = triOverlapArea2D(
        [proj(a.ax, a.ay, a.az), proj(a.bx, a.by, a.bz), proj(a.cx, a.cy, a.cz)],
        [proj(b.ax, b.ay, b.az), proj(b.bx, b.by, b.bz), proj(b.cx, b.cy, b.cz)],
      )
      if (area > areaTol) {
        hits.push({ i, j, area, planeDiff })
      }
    }
  }
  return hits
}

describe('architecture coplanar overlap invariant (#592)', () => {
  it('detects true coplanar triangle overlaps and ignores adjacent or separated triangles', () => {
    // Two overlapping coplanar triangles at z = 0
    const overlappingPos = [
      0, 0, 0,  2, 0, 0,  0, 2, 0,
      0.5, 0.5, 0,  2.5, 0.5, 0,  0.5, 2.5, 0,
    ]
    expect(findCoplanarOverlaps(overlappingPos, [0, 1, 2, 3, 4, 5]).length).toBe(1)

    // Same triangles separated by 0.05 m along Z: not coplanar
    const separatedPos = [
      0, 0, 0,  2, 0, 0,  0, 2, 0,
      0.5, 0.5, 0.05,  2.5, 0.5, 0.05,  0.5, 2.5, 0.05,
    ]
    expect(findCoplanarOverlaps(separatedPos, [0, 1, 2, 3, 4, 5])).toEqual([])

    // Two adjacent coplanar triangles sharing an edge (forming a unit quad): zero overlap area
    const quadPos = [
      0, 0, 0,  1, 0, 0,  1, 1, 0,  0, 1, 0,
    ]
    expect(findCoplanarOverlaps(quadPos, [0, 1, 2, 0, 2, 3])).toEqual([])
  })

  it('produces zero coplanar overlapping triangles across all 5 architecture builders, seeds, and slopes', () => {
    const grounds: ReadonlyArray<readonly [string, (x: number, z: number) => number]> = [
      ['flat', () => 0],
      ['gentleSlope', (x, z) => 0.04 * x - 0.03 * z],
      ['steepCrossSlope', (x, z) => 0.14 * x + 0.09 * z],
      ['depressedSlope', (x, z) => -7.5 + 0.2 * x - 0.15 * z],
    ]
    const seeds = [1, 42, 777, 2026]

    for (const kind of ALL_KINDS) {
      for (const seed of seeds) {
        for (const [label, ground] of grounds) {
          const site: ArchitecturePlacement = {
            x: 0, y: 10, z: 0, dirX: 0, dirZ: 1, kind, look: seed % 9, radius: 22, scale: 1.0, seed,
          }
          const shape = buildArchitectureShape(site, ground)
          const overlaps = findCoplanarOverlaps(shape.position, shape.index)
          expect(overlaps, `${kind} seed=${seed} ground=${label} must have zero coplanar overlapping triangles`).toEqual([])
        }
      }
    }
  })
})
