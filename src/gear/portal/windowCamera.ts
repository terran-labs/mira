/**
 * Looking through an opening (#1075, #993): the camera whose frustum is a window, and where that
 * window is for a given eye. The portal gun and the Farcaster arch share this file.
 *
 * An opening is a flat disc with a frame of its own: x to its right, y up, z out of its front.
 * Everything here is in that frame, in metres. The far end of a pair has the same frame turned
 * half way round its up axis (portalMath.portalTurn), so an eye at (x, y, z) in front of the near
 * opening is an eye at (-x, y, -z) behind the far one, looking out of it.
 */
import * as THREE from 'three/webgpu'

/** The eye is never treated as nearer to the opening's plane than this, metres. */
export const WINDOW_NEAR_MIN = 0.05

/**
 * A camera whose frustum is a window: an opening in a plane, seen from wherever the eye is. Its
 * near plane is the opening's own plane, so nothing between the eye and the opening is drawn.
 */
export class WindowCamera extends THREE.PerspectiveCamera {
  win: [left: number, right: number, top: number, bottom: number, near: number] | undefined
  /** Edges of the window on the near plane, in camera space, and that plane's distance. */
  setWindow(left: number, right: number, top: number, bottom: number, near: number): void {
    this.win = [left, right, top, bottom, near]
    this.near = near
    this.updateProjectionMatrix()
  }
  override updateProjectionMatrix(): void {
    const w = this.win
    if (!w) { super.updateProjectionMatrix(); return }
    const reversed = (this as unknown as { reversedDepth?: boolean }).reversedDepth === true
    this.projectionMatrix.makePerspective(w[0], w[1], w[2], w[3], w[4], this.far, this.coordinateSystem, reversed)
    this.projectionMatrixInverse.copy(this.projectionMatrix).invert()
  }
}

/** A rectangle on an opening's plane: [x0, x1, y0, y1], metres from its centre. */
export type PlaneBox = [x0: number, x1: number, y0: number, y1: number]

const corner = new THREE.Vector3()
const CORNERS: readonly (readonly [number, number])[] = [[-1, -1], [1, -1], [-1, 1], [1, 1]]

/**
 * The part of an opening's plane that `camera` has on screen: the box round where its four corner
 * sight lines meet the plane, grown by `pad` of its size. `toFrame` takes world points into the
 * opening's frame. Null when a corner's line does not reach the plane (the eye is behind it, or
 * the plane runs off past the edge of the screen): then nothing can be said and the whole opening
 * should be taken.
 */
export function screenOnPlane(camera: THREE.PerspectiveCamera, toFrame: THREE.Matrix4, eye: { x: number; y: number; z: number }, pad = 0.04, out: PlaneBox = [0, 0, 0, 0]): PlaneBox | null {
  let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity
  for (const [sx, sy] of CORNERS) {
    // A point on this corner's sight line, in the world, then in the opening's frame.
    corner.set(sx, sy, 0.5).applyMatrix4(camera.projectionMatrixInverse).applyMatrix4(camera.matrixWorld).applyMatrix4(toFrame)
    const dx = corner.x - eye.x, dy = corner.y - eye.y, dz = corner.z - eye.z
    const along = Math.hypot(dx, dy, dz)
    if (!(along > 0) || !(dz / along < -1e-3)) return null
    const t = -eye.z / dz
    const x = eye.x + dx * t, y = eye.y + dy * t
    x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y)
  }
  const px = (x1 - x0) * pad, py = (y1 - y0) * pad
  out[0] = x0 - px; out[1] = x1 + px; out[2] = y0 - py; out[3] = y1 + py
  return out
}

/**
 * What to draw of an opening of `radius`: the square round it, cut down to `reach` (the part the
 * screen shows, from screenOnPlane) when that is known. Null when none of it is on screen.
 */
export function openingWindow(radius: number, reach: PlaneBox | null, out: PlaneBox = [0, 0, 0, 0]): PlaneBox | null {
  let x0 = -radius, x1 = radius, y0 = -radius, y1 = radius
  if (reach) { x0 = Math.max(x0, reach[0]); x1 = Math.min(x1, reach[1]); y0 = Math.max(y0, reach[2]); y1 = Math.min(y1, reach[3]) }
  if (!(x1 - x0 > 1e-3) || !(y1 - y0 > 1e-3)) return null
  out[0] = x0; out[1] = x1; out[2] = y0; out[3] = y1
  return out
}

const half = new THREE.Matrix4()
const back = new THREE.Matrix4()

/** Where the pair's own turn puts the near opening's frame: the far opening's, half way round its up axis. */
export function carriedFrame(farFrame: THREE.Matrix4, out: THREE.Matrix4): THREE.Matrix4 {
  return out.multiplyMatrices(farFrame, back.makeRotationY(Math.PI))
}

/**
 * Stand `camera` behind the far opening, where an eye at `eye` before the near one is carried
 * to, looking straight out of the far opening with `box` (on the near opening's plane) as its
 * window. `carried` takes the near opening's own frame to where the crossing puts it on the far
 * side, as drawn: `carriedFrame` of the far opening for the pair's own turn, or the turn a
 * crossing really used. Returns the eye's distance from the plane as used, metres.
 *
 * A point (x, y) on the near opening is seen at ((x - box.x0) / (box.x1 - box.x0),
 * (y - box.y0) / (box.y1 - box.y0)) of the picture, from its left and from its bottom: the picture
 * is the near opening's own face, whatever the eye does.
 */
export function aimThroughOpening(camera: WindowCamera, carried: THREE.Matrix4, eye: { x: number; y: number; z: number }, box: PlaneBox): number {
  const depth = Math.max(eye.z, WINDOW_NEAR_MIN)
  // The eye's own place before the near opening, carried.
  half.makeTranslation(eye.x, eye.y, depth)
  camera.matrixWorld.multiplyMatrices(carried, half)
  camera.matrixWorld.decompose(camera.position, camera.quaternion, camera.scale)
  camera.scale.set(1, 1, 1)
  camera.updateMatrixWorld(true)
  // Camera x runs along the near opening's own x, so the window is the box seen from the eye.
  camera.setWindow(box[0] - eye.x, box[1] - eye.x, box[3] - eye.y, box[2] - eye.y, depth)
  return depth
}
