/**
 * A real lens for capture mode (issue 619, item 7): depth of field and bokeh from the sub-frames a
 * capture already averages (src/core/captureFrame.ts), so it costs no pass of its own.
 *
 * Each sub-frame moves the camera to one point of the lens's aperture, in the camera's own plane,
 * and shears the projection so that the plane at the focus distance lands on the same pixels from
 * every point. That plane stays sharp; anything nearer or farther is drawn a little apart in each
 * sub-frame, and the average is a blur of the aperture's shape, sized as a real lens of that focal
 * length and f-number would size it. The shear is a view offset in pixels, the same mechanism as
 * the sub-pixel jitter, so the two add (Game.captureDraw).
 *
 * The aperture is physical: a focal length from the frame's long-side field of view and a nominal
 * sensor width (Super 35 by default), and an entrance pupil of focal length over f-number. A wide
 * 40 degree shot on Super 35 at f/1.4 is a 34 mm lens with a 24 mm pupil.
 *
 * Loaded with the capture's own chunk (captureFrame.ts re-exports it); nothing here runs in play.
 */

import * as THREE from 'three/webgpu'

/** Long-side widths of the nominal sensors, millimetres. */
export const SENSORS_MM = { super35: 24.89, fullFrame: 36, mft: 17.3 } as const

/** One sub-frame's lens, as tools/cinema.mjs asks for it through Game.stepFrame. */
export interface CaptureLens {
  /** This sub-frame's point on the aperture, in a unit disc (radius 1) already shaped for bokeh. */
  sample: readonly [number, number]
  /** The f-number. */
  fStop: number
  /** The sensor's long-side width, millimetres. */
  sensorMm: number
  /** The focus distance in metres along the view axis, for this sub-frame's camera. */
  focus: number | ((camera: THREE.PerspectiveCamera) => number)
}

/** What a lens did to one draw, and how to put the camera back. */
export interface LensView {
  /** The projection's shift, device pixels, for setViewOffset (added to the jitter). */
  offsetX: number
  offsetY: number
  /** The lens: focal length in millimetres, the pupil in metres, the focus in metres. */
  focalMm: number
  pupilM: number
  focusM: number
  /** Device pixels across the blur of a point at infinity (the widest blur behind the focus). */
  infinityBlurPx: number
  restore(): void
}

/** The camera's focal length in pixels along the vertical axis, with its zoom (Game's open gate). */
export function focalPixels(camera: THREE.PerspectiveCamera, height: number): number {
  return (height / 2) * camera.zoom / Math.tan(THREE.MathUtils.degToRad(camera.fov) / 2)
}

/** Metres from the camera to `point` along its view axis (the depth the focus plane is set at). */
export function depthOf(camera: THREE.Camera, point: THREE.Vector3): number {
  const forward = _v.set(0, 0, -1).applyQuaternion(camera.getWorldQuaternion(_q))
  return _w.copy(point).sub(camera.getWorldPosition(_p)).dot(forward)
}

const _v = new THREE.Vector3(), _w = new THREE.Vector3(), _p = new THREE.Vector3(), _q = new THREE.Quaternion()
/** The nearest focus a capture lens takes, metres: closer and the shear would run away. */
export const MIN_FOCUS_M = 0.05

/**
 * Move `camera` to this sub-frame's aperture point and return the projection shift that keeps the
 * focus plane fixed. The camera's matrices are updated; `restore` puts it back. `width` and
 * `height` are the drawing buffer's. The camera must have no rotated parent (the game's has none).
 */
export function applyLens(camera: THREE.PerspectiveCamera, lens: CaptureLens, width: number, height: number): LensView {
  const safeW = Number.isFinite(width) && width > 0 ? width : 1
  const safeH = Number.isFinite(height) && height > 0 ? height : 1
  const rawFPx = focalPixels(camera, safeH)
  const fPx = Number.isFinite(rawFPx) && rawFPx > 0 ? rawFPx : safeH
  // The long side's field of view sets the focal length on the sensor's long side.
  const sensorMm = Number.isFinite(lens.sensorMm) && lens.sensorMm > 0 ? lens.sensorMm : SENSORS_MM.super35
  const fStop = Number.isFinite(lens.fStop) ? Math.max(0.5, lens.fStop) : 16
  const focalMm = sensorMm * fPx / Math.max(safeW, safeH)
  const pupilM = focalMm / fStop / 1000
  const raw = typeof lens.focus === 'function' ? lens.focus(camera) : lens.focus
  const focusM = Number.isFinite(raw) ? Math.max(MIN_FOCUS_M, raw) : 1e6
  const sx = Number.isFinite(lens.sample[0]) ? lens.sample[0] : 0
  const sy = Number.isFinite(lens.sample[1]) ? lens.sample[1] : 0
  const ox = sx * pupilM / 2, oy = sy * pupilM / 2
  const before = camera.position.clone()
  const right = new THREE.Vector3(1, 0, 0).applyQuaternion(camera.quaternion)
  const up = new THREE.Vector3(0, 1, 0).applyQuaternion(camera.quaternion)
  camera.position.addScaledVector(right, ox).addScaledVector(up, oy)
  camera.updateMatrixWorld()
  let restored = false
  return {
    // A point on the focus plane moved by -o in the camera's frame lands f * o / F pixels away; the
    // window is moved with it (setViewOffset's x runs right and its y down, the camera's y up).
    offsetX: -fPx * ox / focusM,
    offsetY: fPx * oy / focusM,
    focalMm, pupilM, focusM,
    infinityBlurPx: fPx * pupilM / focusM,
    restore() {
      if (restored) return
      restored = true
      camera.position.copy(before)
      camera.updateMatrixWorld()
    },
  }
}
