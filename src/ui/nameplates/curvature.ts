import { Vector3, type PerspectiveCamera } from 'three/webgpu'
import { curveOffsetAt } from '../../world/curve'
import { wrappedOccluded, type Point } from './occlusion'

/** CPU curve mapping using the snapshot the render uses; not a GPU raster certificate. */
export function bendPoint(point: Point, bend: Vector3, out: Vector3): Vector3 {
  const x = point.x, y = point.y, z = point.z
  curveOffsetAt(bend, x, y, z, out)
  out.x += x; out.y += y; out.z += z
  return out
}
/** Inverse on the visible sphere branch. The collapsed far pole has no unique inverse. */
export function unbendPoint(point: Point, bend: Vector3, out: Point): boolean {
  if (!(bend.z > 0)) { out.x = point.x; out.y = point.y; out.z = point.z; return true }
  const R = 1 / bend.z, x = point.x - bend.x, z = point.z - bend.y, y = point.y + R
  const alongSq = x * x + z * z
  const along = Math.sqrt(alongSq), radial = Math.sqrt(alongSq + y * y)
  if (radial < 1e-7 || along < 1e-7 && y < 0) return false
  const angle = Math.atan2(along, y)
  if (angle >= Math.PI - 1e-6) return false
  const scale = along > 1e-7 ? R * angle / along : 1
  out.x = bend.x + x * scale; out.z = bend.y + z * scale; out.y = radial - R
  return Number.isFinite(out.x + out.y + out.z)
}

/** Project a point through the same curve the render applies; not a GPU raster certificate. */
export class CurvedProjection {
  private readonly point = new Vector3()
  private readonly projected = new Vector3()
  private readonly view = new Vector3()
  /** Screen x and y in CSS pixels, and view depth in metres as z. */
  project(point: Point, bend: Vector3, camera: PerspectiveCamera, width: number, height: number, out: Point): Point {
    bendPoint(point, bend, this.point)
    this.view.copy(this.point).applyMatrix4(camera.matrixWorldInverse)
    this.projected.copy(this.view).applyMatrix4(camera.projectionMatrix)
    out.x = (this.projected.x + 1) * (width * 0.5); out.y = (1 - this.projected.y) * (height * 0.5); out.z = -this.view.z
    return out
  }
}

const FLAT_A: Point = { x: 0, y: 0, z: 0 }
const FLAT_B: Point = { x: 0, y: 0, z: 0 }
const MID_STACK: Point[] = Array.from({ length: 8 }, () => ({ x: 0, y: 0, z: 0 }))
const FM_STACK: Point[] = Array.from({ length: 8 }, () => ({ x: 0, y: 0, z: 0 }))
const traceState = { segments: 0 }

function traceCurved(
  a: Point, b: Point, fa: Point, fb: Point, level: number,
  bend: Vector3, size: number, hit: (a: Point, b: Point) => boolean,
): boolean {
  const mid = MID_STACK[level], fm = FM_STACK[level]
  mid.x = (a.x + b.x) * 0.5; mid.y = (a.y + b.y) * 0.5; mid.z = (a.z + b.z) * 0.5
  if (!unbendPoint(mid, bend, fm)) return true
  const ex = fm.x - (fa.x + fb.x) * 0.5, ey = fm.y - (fa.y + fb.y) * 0.5, ez = fm.z - (fa.z + fb.z) * 0.5
  const lx = b.x - a.x, ly = b.y - a.y, lz = b.z - a.z
  if (ex * ex + ey * ey + ez * ez > 0.01 || lx * lx + ly * ly + lz * lz > 1024) {
    if (level >= 7) return true
    return traceCurved(a, mid, fa, fm, level + 1, bend, size, hit) ||
      traceCurved(mid, b, fm, fb, level + 1, bend, size, hit)
  }
  if (++traceState.segments > 128) return true
  return wrappedOccluded(fa, fb, size, hit)
}

/**
 * A straight visual ray becomes a curved path in flat physics space. Approximate that path
 * with short chords, then split each chord at wrap seams before the terrain-only ray query.
 * Do NOT pass bent screen points directly into the flat Rapier world.
 *
 * This is bounded CPU visibility, not a depth-buffer read: midpoint deviation <=0.10 m,
 * visual segments <=32 m, maximum 128 segments. Failure to resolve hides the label. Narrow
 * terrain features between chords and unsampled plate pixels remain a documented limitation.
 */
export function curvedTerrainOccluded(from: Point, to: Point, bend: Vector3, size: number,
  hit: (a: Point, b: Point) => boolean): boolean {
  if (!(bend.z > 0)) return wrappedOccluded(from, to, size, hit)
  if (!unbendPoint(from, bend, FLAT_A) || !unbendPoint(to, bend, FLAT_B)) return true
  traceState.segments = 0
  return traceCurved(from, to, FLAT_A, FLAT_B, 0, bend, size, hit)
}
