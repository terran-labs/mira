import { MAX_DRIVABLE_RAMP_TAN } from './grammar'

export type RoadPoint = readonly [number, number, number]
export type RoadVertex = [number, number, number]

/** Road edges shared by placement checks and the actual deck triangles. */
export function ribbonEdges(points: readonly RoadPoint[], halfWidth: number, closed: boolean) {
  const rightVecs: [number, number][] = []
  const left: RoadVertex[] = [], right: RoadVertex[] = []
  const n = points.length
  for (let i = 0; i < n; i++) {
    const prev = points[i > 0 ? i - 1 : closed ? n - 1 : 0]
    const next = points[i + 1 < n ? i + 1 : closed ? 0 : n - 1]
    const dx = next[0] - prev[0], dz = next[2] - prev[2]
    const length = Math.hypot(dx, dz) || 1
    const rx = -dz / length, rz = dx / length
    rightVecs.push([rx, rz])

    const p = points[i]
    let l: RoadVertex = [p[0] - rx * halfWidth, p[1], p[2] - rz * halfWidth]
    let r: RoadVertex = [p[0] + rx * halfWidth, p[1], p[2] + rz * halfWidth]
    if (i > 0 && !closed) {
      // Hold an inside edge that would fold backwards when the bend is tighter than the road.
      const q = points[i - 1], sx = p[0] - q[0], sz = p[2] - q[2]
      const ahead = (a: RoadVertex, b: RoadVertex) => (a[0] - b[0]) * sx + (a[2] - b[2]) * sz > 0
      if (!ahead(l, left[i - 1])) l = left[i - 1]
      if (!ahead(r, right[i - 1])) r = right[i - 1]
    }
    left.push(l)
    right.push(r)
  }
  return { left, right, rightVecs }
}

export function skybridgeCenterline(from: RoadPoint, to: RoadPoint, halfWidth = 0): RoadVertex[] {
  const span = Math.hypot(to[0] - from[0], to[2] - from[2])
  // Reserve half the available grade for saddles where the deck and bridge meet.
  // A connector shorter than its own half-width is a landing, with no separate arch.
  const crown = span <= halfWidth ? 0
    : Math.min(0.45, Math.max(0, span * MAX_DRIVABLE_RAMP_TAN - Math.abs(to[1] - from[1])) / (2 * Math.PI))
  return Array.from({ length: 9 }, (_, i) => {
    const t = i / 8
    return [
      from[0] + (to[0] - from[0]) * t,
      from[1] + (to[1] - from[1]) * t + Math.sin(t * Math.PI) * crown,
      from[2] + (to[2] - from[2]) * t,
    ]
  })
}

function upwardArea(a: RoadPoint, b: RoadPoint, c: RoadPoint): number {
  return (b[2] - a[2]) * (c[0] - a[0]) - (b[0] - a[0]) * (c[2] - a[2])
}

/** One column every so many points of a road's centreline, or 0 for a road without any. */
export function columnEvery(p: { kind: 'ramp'; supportEvery?: number } | { kind: 'overpass' | 'skybridge'; pylons?: number }, points: number): number {
  if (p.kind === 'ramp') return p.supportEvery ?? 4
  if (p.kind === 'overpass') return p.pylons && p.pylons > 0 ? Math.max(2, Math.floor(points / p.pylons)) : 4
  return p.pylons && p.pylons > 0 ? Math.max(2, Math.floor((points - 1) / (p.pylons + 1))) : 0
}

/** Split each section on the diagonal that leaves both driving faces forward wound. */
export function ribbonTriangles(a: RoadVertex, b: RoadVertex, c: RoadVertex, d: RoadVertex): RoadVertex[][] {
  const ac = Math.min(upwardArea(a, b, c), upwardArea(a, c, d))
  const bd = Math.min(upwardArea(a, b, d), upwardArea(b, c, d))
  // Preserve the existing driving plane on well-formed quads. Switch diagonals
  // only where the authored split would fold or erase part of the bend.
  const triangles = ac > 1e-7 || ac >= bd ? [[a, b, c], [a, c, d]] : [[a, b, d], [b, c, d]]
  return triangles.filter(([p, q, r]) => upwardArea(p, q, r) > 1e-7)
}

export function roadTriangleArea(a: RoadPoint, b: RoadPoint, c: RoadPoint): number {
  return upwardArea(a, b, c) * 0.5
}

/** Area-weighted normals shared across both triangles and consecutive sections of the ribbon. */
export function ribbonNormals(triangles: readonly RoadVertex[][]): Map<RoadVertex, RoadVertex> {
  const normals = new Map<RoadVertex, RoadVertex>()
  const byPosition = new Map<string, RoadVertex>()
  for (const [a, b, c] of triangles) {
    const ux = b[0] - a[0], uy = b[1] - a[1], uz = b[2] - a[2]
    const vx = c[0] - a[0], vy = c[1] - a[1], vz = c[2] - a[2]
    const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx
    for (const p of [a, b, c]) {
      let normal = normals.get(p)
      if (!normal) {
        // Both mesh buffers store float32 positions. Separate clip pieces can reach
        // the same stored vertex through different intersections.
        const key = `${Math.fround(p[0])},${Math.fround(p[1])},${Math.fround(p[2])}`
        normal = byPosition.get(key)
        if (!normal) {
          normal = [0, 0, 0]
          byPosition.set(key, normal)
        }
        normals.set(p, normal)
      }
      normal[0] += nx
      normal[1] += ny
      normal[2] += nz
    }
  }
  for (const normal of byPosition.values()) {
    const length = Math.hypot(...normal)
    normal[0] /= length
    normal[1] /= length
    normal[2] /= length
  }
  return normals
}
