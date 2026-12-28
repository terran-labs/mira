import { MathUtils, Vector3 } from 'three/webgpu'
import type { SolidMesh } from '../../terrain/reefShapes'

// The fingers move within 31 cm of the summit. Sample the generated dome
// once at planting, so neither hand has to search triangles as it brushes.
const half = 9, width = 2 * half + 1, step = .04

export function workingCap(shape: SolidMesh, girth: number, height: number, yaw = 0) {
  const { position, index } = shape
  let high = 1
  for (let y = 4; y < position.length; y += 3) if (position[y] > position[high]) high = y
  const cos = Math.cos(yaw), sin = Math.sin(yaw)
  const point = (i: number) => {
    const x = position[3 * i] * girth, z = position[3 * i + 2] * girth
    return new Vector3(x * cos + z * sin, position[3 * i + 1] * height, z * cos - x * sin)
  }
  const summit = point((high - 1) / 3)
  const grid = new Float32Array(width * width).fill(-.18)
  const points = Array.from({ length: position.length / 3 }, (_, i) => {
    const p = point(i).sub(summit)
    p.x = p.x / step + half
    p.z = p.z / step + half
    return p
  })
  for (let i = 0; i < index.length; i += 3) {
    const a = points[index[i]], b = points[index[i + 1]], c = points[index[i + 2]]
    if (Math.max(a.y, b.y, c.y) < -.18) continue
    const bx = b.x - a.x, bz = b.z - a.z, cx = c.x - a.x, cz = c.z - a.z
    const area = bx * cz - bz * cx
    if (Math.abs(area) < 1e-8) continue
    const right = Math.min(width - 1, Math.max(a.x, b.x, c.x))
    const far = Math.min(width - 1, Math.max(a.z, b.z, c.z))
    for (let z = Math.max(0, Math.ceil(Math.min(a.z, b.z, c.z))); z <= far; z++) {
      for (let x = Math.max(0, Math.ceil(Math.min(a.x, b.x, c.x))); x <= right; x++) {
        const u = ((x - a.x) * cz - (z - a.z) * cx) / area
        const v = ((z - a.z) * bx - (x - a.x) * bz) / area
        if (u < -1e-6 || v < -1e-6 || u + v > 1.000001) continue
        const j = z * width + x
        grid[j] = Math.max(grid[j], a.y + u * (b.y - a.y) + v * (c.y - a.y))
      }
    }
  }
  return { summit, grid }
}

export function domeHeight(grid: Float32Array, dx: number, dz: number, yaw: number) {
  const cos = Math.cos(yaw), sin = Math.sin(yaw)
  const x = (dx * cos + dz * sin) / step + half, z = (dz * cos - dx * sin) / step + half
  const i = Math.floor(x), j = Math.floor(z)
  if (i < 0 || j < 0 || i >= width - 1 || j >= width - 1) return 0
  const k = j * width + i
  const { lerp } = MathUtils
  return lerp(lerp(grid[k], grid[k + 1], x - i), lerp(grid[k + width], grid[k + width + 1], x - i), z - j)
}
