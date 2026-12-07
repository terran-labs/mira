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
let lastBendZ = -1
let lastBendR = 0

/** Inverse on the visible sphere branch. The collapsed far pole has no unique inverse. */
export function unbendPoint(point: Point, bend: Vector3, out: Point): boolean {
  const bz = bend.z
  if (!(bz > 0)) { out.x = point.x; out.y = point.y; out.z = point.z; return true }
  if (bz !== lastBendZ) { lastBendZ = bz; lastBendR = 1 / bz }
  const R = lastBendR, x = point.x - bend.x, z = point.z - bend.y, y = point.y + R
  const alongSq = x * x + z * z
  const along = alongSq > 0 ? Math.sqrt(alongSq) : 0
  const radial = Math.sqrt(alongSq + y * y)
  if (radial < 1e-7 || (along < 1e-7 && y < 0)) return false
  const angle = Math.atan2(along, y)
  if (angle >= Math.PI - 1e-6) return false
  const scale = along > 1e-7 ? R * angle / along : 1
  out.x = bend.x + x * scale; out.z = bend.y + z * scale; out.y = radial - R
  return Number.isFinite(out.x + out.y + out.z)
}

/** Project a point through the same curve the render applies; not a GPU raster certificate. */
export class CurvedProjection {
  private readonly point = new Vector3()
  /** Screen x and y in CSS pixels, and view depth in metres as z. */
  project(point: Point, bend: Vector3, camera: PerspectiveCamera, width: number, height: number, out: Point): Point {
    const p = this.point
    bendPoint(point, bend, p)
    p.applyMatrix4(camera.matrixWorldInverse)
    const viewDepth = -p.z
    p.applyMatrix4(camera.projectionMatrix)
    out.x = (p.x + 1) * (width * 0.5); out.y = (1 - p.y) * (height * 0.5); out.z = viewDepth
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
  const lx = b.x - a.x, ly = b.y - a.y, lz = b.z - a.z
  const longChord = lx * lx + ly * ly + lz * lz > 1024
  if (longChord && level >= 7) return true
  const mid = MID_STACK[level], fm = FM_STACK[level]
  mid.x = (a.x + b.x) * 0.5; mid.y = (a.y + b.y) * 0.5; mid.z = (a.z + b.z) * 0.5
  if (!unbendPoint(mid, bend, fm)) return true
  if (longChord) {
    return traceCurved(a, mid, fa, fm, level + 1, bend, size, hit) ||
      traceCurved(mid, b, fm, fb, level + 1, bend, size, hit)
  }
  const ex = fm.x - (fa.x + fb.x) * 0.5, ey = fm.y - (fa.y + fb.y) * 0.5, ez = fm.z - (fa.z + fb.z) * 0.5
  if (ex * ex + ey * ey + ez * ez > 0.01) {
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
