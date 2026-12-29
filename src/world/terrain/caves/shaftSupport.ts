import type { CavernPlacement } from './cavernShape'
import type { CavernRockMesh } from './cavernVolume'

// Only the near mesh rounds the collision wall. Keep just the triangles
// under those patches, not the entire near mesh when a cave streams out.
interface Column { low: number; high: number; faces: number[] }
export interface ShaftSupport { columns: Map<number, Column>; points: Float32Array }
const attached = new WeakMap<CavernPlacement, ShaftSupport>()

export function attachShaftSupport(c: CavernPlacement, patch?: ShaftSupport): void {
  if (patch) attached.set(c, patch)
  else attached.delete(c)
}

export function retainShaftSupport(from: CavernPlacement, to: CavernPlacement): void {
  attachShaftSupport(to, attached.get(from))
}

const key = (x: number, z: number) => x * 65536 + z

/** Bin the exact wall and its floor in local metre squares. The first
 * pass marks the swept bounds. The second includes unchanged faces in
 * those columns, so the first floor below can be the original one. */
export function shaftSupport(rock: CavernRockMesh, old: Float32Array): ShaftSupport {
  const { positions: p, indices } = rock
  const columns = new Map<number, Column>()
  const points: number[] = []
  for (const mark of [true, false]) {
    for (let i = 0; i < indices.length; i += 3) {
      const a = indices[i] * 3, b = indices[i + 1] * 3, d = indices[i + 2] * 3
      if (mark && p[a + 1] === old[a + 1] && p[b + 1] === old[b + 1] && p[d + 1] === old[d + 1]) continue
      let x0 = Math.min(p[a], p[b], p[d]), x1 = Math.max(p[a], p[b], p[d])
      let z0 = Math.min(p[a + 2], p[b + 2], p[d + 2]), z1 = Math.max(p[a + 2], p[b + 2], p[d + 2])
      if (mark) {
        x0 = Math.min(x0, old[a], old[b], old[d])
        x1 = Math.max(x1, old[a], old[b], old[d])
        z0 = Math.min(z0, old[a + 2], old[b + 2], old[d + 2])
        z1 = Math.max(z1, old[a + 2], old[b + 2], old[d + 2])
      }
      let id = -1
      for (let x = Math.floor(x0); x <= x1; x++) for (let z = Math.floor(z0); z <= z1; z++) {
        const k = key(x, z)
        let col = columns.get(k)
        if (mark) {
          if (!col) {
            col = { low: Infinity, high: -Infinity, faces: [] }
            columns.set(k, col)
          }
          col.low = Math.min(col.low, old[a + 1], old[b + 1], old[d + 1])
          col.high = Math.max(col.high, p[a + 1], p[b + 1], p[d + 1])
        } else if (col) {
          if (id === -1) {
            id = points.length
            points.push(p[a], p[a + 1], p[a + 2], p[b], p[b + 1], p[b + 2], p[d], p[d + 1], p[d + 2])
          }
          col.faces.push(id)
        }
      }
    }
  }
  return { columns, points: Float32Array.from(points) }
}

/** Undefined outside the changed rock, null in solid rock, otherwise
 * the height of the actual face under the query. Mesh normals face air. */
export function shaftFloor(c: CavernPlacement, x: number, y: number, z: number): number | null | undefined {
  const patch = attached.get(c)
  if (!patch) return
  x -= c.centreX
  z -= c.centreZ
  const col = patch.columns.get(key(Math.floor(x), Math.floor(z)))
  if (!col || y < col.low - 0.1 || y > col.high + 0.1) return
  const p = patch.points
  let bottom = -Infinity, up = false
  for (const j of col.faces) {
    const dx = x - p[j], dz = z - p[j + 2]
    const ax = p[j + 3] - p[j], az = p[j + 5] - p[j + 2]
    const bx = p[j + 6] - p[j], bz = p[j + 8] - p[j + 2]
    const det = ax * bz - bx * az
    if (Math.abs(det) < 1e-12) continue
    const u = (dx * bz - dz * bx) / det
    if (u < 0 || u > 1) continue
    const v = (ax * dz - az * dx) / det
    if (v < 0 || u + v > 1) continue
    const h = p[j + 1] + u * (p[j + 4] - p[j + 1]) + v * (p[j + 7] - p[j + 1])
    if (h > bottom && h <= y) {
      bottom = h
      up = det < 0
    }
  }
  return up ? bottom : null
}
