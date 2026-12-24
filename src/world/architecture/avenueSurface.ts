import type { AvenueTerrainGrid } from './grammar'

type Vertex = [number, number, number]
type GridPoint = [number, number]

/** Interpolate terrain slopes on the shared grid so both facets and every inlay agree. */
export function avenueNormalSampler(
  height: (x: number, z: number) => number, grid?: AvenueTerrainGrid,
): (point: Vertex) => Vertex {
  const normal = (dx: number, dz: number): Vertex => {
    const scale = 1 / Math.hypot(dx, 1, dz)
    return [-dx * scale, scale, -dz * scale]
  }
  if (!grid) return ([x, , z]) => normal(
    (height(x + 1, z) - height(x - 1, z)) / 2,
    (height(x, z + 1) - height(x, z - 1)) / 2,
  )
  const { cell, baseX, baseZ, yaw } = grid
  const cos = Math.cos(yaw), sin = Math.sin(yaw)
  const slopes = new Map<string, GridPoint>()
  const sample = (gx: number, gz: number): number => {
    const dx = gx * cell - baseX, dz = gz * cell - baseZ
    return height(dx * cos - dz * sin, dx * sin + dz * cos)
  }
  const gradient = (gx: number, gz: number): GridPoint => {
    const key = `${gx},${gz}`
    let cached = slopes.get(key)
    if (!cached) {
      cached = [
        (sample(gx + 1, gz) - sample(gx - 1, gz)) / (2 * cell),
        (sample(gx, gz + 1) - sample(gx, gz - 1)) / (2 * cell),
      ]
      slopes.set(key, cached)
    }
    return cached
  }
  return ([x, , z]) => {
    const gx = (baseX + x * cos + z * sin) / cell, gz = (baseZ - x * sin + z * cos) / cell
    const ix = Math.floor(gx), iz = Math.floor(gz), u = gx - ix, v = gz - iz
    const a = gradient(ix, iz), b = gradient(ix + 1, iz)
    const c = gradient(ix, iz + 1), d = gradient(ix + 1, iz + 1)
    const interpolate = (axis: number) => (a[axis] * (1 - u) + b[axis] * u) * (1 - v) + (c[axis] * (1 - u) + d[axis] * u) * v
    const dx = interpolate(0), dz = interpolate(1)
    return normal(dx * cos - dz * sin, dx * sin + dz * cos)
  }
}

function clip(poly: GridPoint[], distance: (p: GridPoint) => number): GridPoint[] {
  if (poly.length === 0) return poly
  const result: GridPoint[] = []
  let previous = poly[poly.length - 1]
  let from = distance(previous)
  for (const current of poly) {
    const to = distance(current)
    if ((from < 0) !== (to < 0) && from !== 0 && to !== 0) {
      const t = from / (from - to)
      result.push([
        previous[0] + t * (current[0] - previous[0]),
        previous[1] + t * (current[1] - previous[1]),
      ])
    }
    if (to >= 0) result.push(current)
    previous = current
    from = to
  }
  return result
}

/** Split each source triangle at cell boundaries and both halves of the terrain's anti-diagonal. */
export function terrainAvenueSurface(
  grid: AvenueTerrainGrid,
  height: (x: number, z: number) => number,
  emit: (a: Vertex, b: Vertex, c: Vertex) => void,
): (a: Vertex, b: Vertex, c: Vertex) => void {
  const { baseX, baseZ, yaw, cell } = grid
  const cos = Math.cos(yaw), sin = Math.sin(yaw)
  const toGrid = ([x, , z]: Vertex): GridPoint => [
    (baseX + x * cos + z * sin) / cell, (baseZ - x * sin + z * cos) / cell,
  ]
  const toVertex = ([gx, gz]: GridPoint): Vertex => {
    const dx = gx * cell - baseX, dz = gz * cell - baseZ
    const x = dx * cos - dz * sin, z = dx * sin + dz * cos
    return [x, height(x, z) + 0.008, z]
  }
  const emitPolygon = (poly: GridPoint[]) => {
    if (poly.length < 3) return
    const a = toVertex(poly[0])
    let b = toVertex(poly[1])
    for (let i = 2; i < poly.length; i++) {
      const c = toVertex(poly[i])
      // Exact cell borders can leave a zero-area corner. Keep only upward faces.
      if ((b[2] - a[2]) * (c[0] - a[0]) - (b[0] - a[0]) * (c[2] - a[2]) > 1e-9) emit(a, b, c)
      b = c
    }
  }

  return (a, b, c) => {
    const triangle = [toGrid(a), toGrid(b), toGrid(c)]
    const [p, q, r] = triangle
    const minX = Math.floor(Math.min(p[0], q[0], r[0]))
    const maxX = Math.ceil(Math.max(p[0], q[0], r[0]))
    const minZ = Math.floor(Math.min(p[1], q[1], r[1]))
    const maxZ = Math.ceil(Math.max(p[1], q[1], r[1]))
    for (let iz = minZ; iz < maxZ; iz++) {
      const row = clip(clip(triangle, p => p[1] - iz), p => iz + 1 - p[1])
      for (let ix = minX; ix < maxX; ix++) {
        const square = clip(clip(row, p => p[0] - ix), p => ix + 1 - p[0])
        const diagonal = ix + iz + 1
        emitPolygon(clip(square, p => diagonal - p[0] - p[1]))
        emitPolygon(clip(square, p => p[0] + p[1] - diagonal))
      }
    }
  }
}
