import { Box3, MathUtils, Matrix4, Vector3 } from 'three/webgpu'
import type { BuiltSpaceBase } from '../../world/architecture/meshBuilder'

type GroundHeight = (x: number, z: number) => number

/** Frame the visible architecture, excluding footings buried in the graded terrain. */
export function spaceBaseFramePoints(
  built: BuiltSpaceBase, transform: Matrix4, groundAt: GroundHeight,
): readonly Vector3[] {
  const points: Vector3[] = []
  for (const mesh of Object.values(built.meshes)) {
    const stride = Math.max(1, Math.ceil(mesh.positions.length / 3 / 360)) * 3
    for (let i = 0; i < mesh.positions.length; i += stride) {
      const point = new Vector3().fromArray(mesh.positions, i).applyMatrix4(transform)
      if (point.y >= groundAt(point.x, point.z) - 0.15) points.push(point)
    }
  }
  return points
}

export function spaceBaseOrbitFrame(
  points: readonly Vector3[], fieldOfView: number, aspect: number, groundAt: GroundHeight,
): { eye: Vector3; target: Vector3; distance: number } {
  const safeFov = Number.isFinite(fieldOfView) && fieldOfView > 1 ? Math.min(150, fieldOfView) : 48
  const safeAspect = Number.isFinite(aspect) && aspect > 0.05 ? aspect : 1
  const safeGround = (x: number, z: number) => {
    const g = groundAt(x, z)
    return Number.isFinite(g) ? g : 0
  }
  const bounds = new Box3()
  for (const point of points) {
    if (Number.isFinite(point.x) && Number.isFinite(point.y) && Number.isFinite(point.z)) bounds.expandByPoint(point)
  }
  if (bounds.isEmpty()) {
    const target = new Vector3(0, 0, 0)
    const eye = new Vector3(24, Math.max(18, safeGround(24, 24) + 6), 24)
    return { eye, target, distance: eye.distanceTo(target) }
  }
  const target = bounds.getCenter(new Vector3())
  const diagonal = bounds.getSize(new Vector3()).length()
  const tangent = Math.tan(MathUtils.degToRad(safeFov * 0.5))
  const tangentY = tangent * 0.82
  const tangentX = tangent * safeAspect * 0.89
  const up = new Vector3(0, 1, 0)
  const direction = new Vector3()
  const right = new Vector3(), viewUp = new Vector3(), relative = new Vector3()
  const eye = new Vector3(), bestEye = new Vector3(), bestTarget = new Vector3()
  const framedTarget = new Vector3()
  let bestScore = Infinity

  for (let i = 0; i < 8; i++) {
    const azimuth = Math.PI / 8 + i * Math.PI / 4
    direction.set(Math.cos(azimuth), 0.7, Math.sin(azimuth)).normalize()
    right.crossVectors(up, direction).normalize()
    viewUp.crossVectors(direction, right)
    let distance = 0
    for (const point of points) {
      if (!Number.isFinite(point.x) || !Number.isFinite(point.y) || !Number.isFinite(point.z)) continue
      relative.copy(point).sub(target)
      const extent = Math.max(Math.abs(relative.dot(right)) / tangentX, Math.abs(relative.dot(viewUp)) / tangentY)
      distance = Math.max(distance, relative.dot(direction) + extent)
    }
    distance = Math.max(20, distance)
    // Offset the subject upward to keep the nearest decks above the drive and orbit controls.
    framedTarget.copy(target).addScaledVector(viewUp, -distance * tangent * 0.075)
    eye.copy(framedTarget).addScaledVector(direction, distance)
    const lift = Math.max(0, safeGround(eye.x, eye.z) + 6 - eye.y)
    eye.y += lift

    let obstructed = 0, inspected = 0
    const stride = Math.max(1, Math.floor(points.length / 26))
    for (let p = 0; p < points.length; p += stride) {
      const point = points[p]
      if (!Number.isFinite(point.x) || !Number.isFinite(point.y) || !Number.isFinite(point.z)) continue
      inspected++
      for (let s = 1; s <= 15; s++) {
        relative.lerpVectors(point, eye, s / 16)
        if (relative.y >= safeGround(relative.x, relative.z) + 0.35) continue
        obstructed++
        break
      }
    }
    const occlusion = inspected > 0 ? obstructed / inspected : 0
    const score = distance + lift * 2 + diagonal * occlusion * 1.5
    if (score >= bestScore) continue
    bestScore = score
    bestEye.copy(eye)
    bestTarget.copy(framedTarget)
  }
  return { eye: bestEye, target: bestTarget, distance: bestEye.distanceTo(bestTarget) }
}
