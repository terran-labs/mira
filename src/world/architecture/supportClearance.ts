import { LEVIATHAN_MIN_CEILING } from './grammar'

type Point = readonly [number, number, number]

interface Face {
  readonly points: readonly Point[]
  readonly min: Point
  readonly max: Point
  readonly depth: number
  readonly headroom: number
  readonly owner: number
}

function clipHeight(points: readonly Point[], y: number, above: boolean): Point[] {
  const result: Point[] = []
  let prev = points[points.length - 1]
  for (const point of points) {
    const inside = above ? point[1] >= y : point[1] <= y
    const prevInside = above ? prev[1] >= y : prev[1] <= y
    if (inside !== prevInside) {
      const t = (y - prev[1]) / (point[1] - prev[1])
      result.push([prev[0] + (point[0] - prev[0]) * t, y, prev[2] + (point[2] - prev[2]) * t])
    }
    if (inside) result.push(point)
    prev = point
  }
  return result
}

function overlapsDisk(points: readonly Point[], x: number, z: number, radius: number): boolean {
  if (!points.length) return false
  let a = points[points.length - 1], positive = false, negative = false
  for (const b of points) {
    const dx = b[0] - a[0], dz = b[2] - a[2]
    const px = x - a[0], pz = z - a[2]
    const lengthSq = dx * dx + dz * dz
    const t = lengthSq ? Math.max(0, Math.min(1, (px * dx + pz * dz) / lengthSq)) : 0
    if ((px - t * dx) ** 2 + (pz - t * dz) ** 2 <= radius * radius) return true
    const cross = dx * pz - dz * px
    positive ||= cross > 0
    negative ||= cross < 0
    a = b
  }
  // A vertical face projects to a line and is handled by the edge distance above.
  return positive !== negative && points.length >= 3
}

/** Clip first so an inclined surface outside the height interval cannot block the disc. */
export function overlapsCylinder(points: readonly Point[], x: number, z: number, radius: number,
  bottom: number, top: number, minY = -Infinity, maxY = Infinity): boolean {
  const lower = bottom > minY ? clipHeight(points, bottom, true) : points
  if (!lower.length) return false
  return overlapsDisk(top < maxY ? clipHeight(lower, top, false) : lower, x, z, radius)
}

/** Support checks use the same faces as the road mesh, including its slope, camber and corner cuts. */
export class SupportClearance {
  private readonly faces: Face[] = []
  private readonly supports: Array<{ x: number; z: number; radius: number; bottom: number; top: number }> = []
  owner = -1

  addFace(a: Point, b: Point, c: Point, depth = 0, road = false): void {
    const headroom = road ? LEVIATHAN_MIN_CEILING : 0
    this.faces.push({
      points: [a, b, c], depth, headroom, owner: this.owner,
      min: [Math.min(a[0], b[0], c[0]), Math.min(a[1], b[1], c[1]), Math.min(a[2], b[2], c[2])],
      max: [Math.max(a[0], b[0], c[0]), Math.max(a[1], b[1], c[1]), Math.max(a[2], b[2], c[2])],
    })
  }

  /** `standing`: on a floor at `bottom`, whose own headroom it is allowed to take. */
  reserve(x: number, z: number, radius: number, bottom: number, top: number, standing = false): boolean {
    if (!this.isClear(x, z, radius, bottom, top, standing)) return false
    for (const other of this.supports) {
      if (bottom >= other.top || top <= other.bottom) continue
      if (Math.hypot(x - other.x, z - other.z) < radius + other.radius) return false
    }
    this.supports.push({ x, z, radius, bottom, top })
    return true
  }

  /** Nothing may stand in this circle from here on, however close to it something else is already kept free. */
  keepFree(x: number, z: number, radius: number, bottom: number, top: number): void {
    this.supports.push({ x, z, radius, bottom, top })
  }

  isClear(x: number, z: number, radius: number, bottom: number, top: number, standing = false): boolean {
    const reach = radius + 0.3
    for (const face of this.faces) {
      if (x + reach < face.min[0] || x - reach > face.max[0] ||
          z + reach < face.min[2] || z - reach > face.max[2]) continue
      // The shaft may enter its own slab at the mounting point. Every other slab, including
      // a lower turn of its own ribbon, still reserves the volume above its road surface.
      const high = top + (face.owner === this.owner ? 0 : face.depth)
      const low = bottom - (standing ? 0 : face.headroom)
      if (high < face.min[1] || low > face.max[1]) continue
      if (overlapsCylinder(face.points, x, z, reach, low, high, face.min[1], face.max[1])) return false
    }
    return true
  }
}
