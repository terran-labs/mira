type Point = readonly [number, number, number]
type Vertex = [number, number, number]

/** Road edges shared by placement checks and the actual deck triangles. */
export function ribbonEdges(points: readonly Point[], halfWidth: number, closed: boolean) {
  const rightVecs: [number, number][] = []
  const left: Vertex[] = [], right: Vertex[] = []
  const n = points.length
  for (let i = 0; i < n; i++) {
    const prev = points[i > 0 ? i - 1 : closed ? n - 1 : 0]
    const next = points[i + 1 < n ? i + 1 : closed ? 0 : n - 1]
    const dx = next[0] - prev[0], dz = next[2] - prev[2]
    const length = Math.hypot(dx, dz) || 1
    const rx = -dz / length, rz = dx / length
    rightVecs.push([rx, rz])

    const p = points[i]
    let l: Vertex = [p[0] - rx * halfWidth, p[1], p[2] - rz * halfWidth]
    let r: Vertex = [p[0] + rx * halfWidth, p[1], p[2] + rz * halfWidth]
    if (i > 0 && !closed) {
      // Hold an inside edge that would fold backwards when the bend is tighter than the road.
      const q = points[i - 1], sx = p[0] - q[0], sz = p[2] - q[2]
      const ahead = (a: Vertex, b: Vertex) => (a[0] - b[0]) * sx + (a[2] - b[2]) * sz > 0
      if (!ahead(l, left[i - 1])) l = left[i - 1]
      if (!ahead(r, right[i - 1])) r = right[i - 1]
    }
    left.push(l)
    right.push(r)
  }
  return { left, right, rightVecs }
}

export function skybridgeCenterline(from: Point, to: Point): Vertex[] {
  return Array.from({ length: 9 }, (_, i) => {
    const t = i / 8
    return [
      from[0] + (to[0] - from[0]) * t,
      from[1] + (to[1] - from[1]) * t + Math.sin(t * Math.PI) * 0.45,
      from[2] + (to[2] - from[2]) * t,
    ]
  })
}
