import type { PerspectiveCamera, Vector3 } from 'three/webgpu'
import { DETAIL_HYSTERESIS, detailLevel } from '../skins/mergeStatic'
import { reyNearPixels } from './params'

export type ReyDetail = 0 | 1 | 2

// Nominal standing height. Crouches and animation do not shuffle the detail tier.
const RIDER_HEIGHT = 1.72

export function reyDetailLevel(
  distance: number, remote: boolean, last: ReyDetail,
  position: Vector3, camera: PerspectiveCamera | undefined, drawingHeight: number,
): ReyDetail {
  if (!remote) return 0
  const shared = detailLevel(distance, remote, last)
  const minimum = reyNearPixels.value
  if (shared !== 0 || minimum <= 0 || !camera?.isPerspectiveCamera) return shared
  const projectionY = camera.projectionMatrix?.elements[5] ?? 0
  if (!(drawingHeight > 0 && projectionY > 0) || !Number.isFinite(drawingHeight * projectionY)) return shared

  let depth: number
  if (camera.parent) {
    const view = camera.matrixWorldInverse?.elements
    if (!view) return shared
    depth = -(view[2] * position.x + view[6] * position.y + view[10] * position.z + view[14])
  } else {
    // The game camera is unparented and may have moved since the last render.
    // Rotate its +Z axis directly to get view depth without refreshing any matrices.
    const q = camera.quaternion
    if (!q || !camera.position) return shared
    const { x, y, z, w } = q
    depth = (camera.position.x - position.x) * 2 * (x * z + y * w)
      + (camera.position.y - position.y) * 2 * (y * z - x * w)
      + (camera.position.z - position.z) * (1 - 2 * (x * x + y * y))
  }
  if (!(depth > 0) || !Number.isFinite(depth)) return shared

  // This is the vertical projection scale, including the current zoom. Canvas
  // width and CSS pixels do not enter the calculation, even on an ultrawide view.
  const threshold = last === 0 ? minimum / (1 + DETAIL_HYSTERESIS) : minimum
  return drawingHeight * projectionY * RIDER_HEIGHT * 0.5 < threshold * depth ? 1 : 0
}
