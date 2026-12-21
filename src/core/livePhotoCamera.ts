/**
 * Live Photo Camera (#597): optional detached free-camera mode that lets players
 * compose shots away from their vehicle's orbit center while the world keeps moving,
 * without touching `camera.mode`, vehicle physics, or room simulation.
 */
import * as THREE from 'three/webgpu'
import { nearestImage } from '../../shared/wrap'
import { waterUnderwater } from '../world/water/underwater'

export interface LivePhotoTerrain {
  heightAt(x: number, z: number): number
  viewHeightAt?(x: number, z: number, refY?: number): number
  liquidHeightAt?(x: number, z: number): number | null | undefined
  liquidKindAt?(x: number, z: number): 'water' | 'lava' | null | undefined
  readonly wrapSize?: number
}

export interface LivePhotoAxes {
  forward: number
  right: number
  up: number
  boost: boolean
}

export const EMPTY_PHOTO_AXES: LivePhotoAxes = { forward: 0, right: 0, up: 0, boost: false }

const clamp = THREE.MathUtils.clamp
const MAX_PITCH = Math.PI * 0.49
const BASE_MOVE_SPEED = 14
const BOOST_MULTIPLIER = 2.6
const MIN_CLEARANCE = 0.6

export function photoFloorHeight(terrain: LivePhotoTerrain, x: number, z: number, refY?: number): number {
  const ground = terrain.viewHeightAt ? terrain.viewHeightAt(x, z, refY) : terrain.heightAt(x, z)
  let floor = Number.isFinite(ground) ? ground : -Infinity
  const liq = terrain.liquidHeightAt?.(x, z)
  if (liq != null && Number.isFinite(liq)) {
    const kind = terrain.liquidKindAt?.(x, z)
    // Stay above lava and above water when underwater camera is off.
    if (kind === 'lava' || !waterUnderwater.value) {
      if (liq > floor) floor = liq
    }
  }
  return floor
}

export class LivePhotoCamera {
  active = false
  readonly position = new THREE.Vector3()
  yaw = 0
  pitch = 0
  fov = 80
  private readonly euler = new THREE.Euler(0, 0, 0, 'YXZ')
  private readonly quat = new THREE.Quaternion()
  private readonly forwardVec = new THREE.Vector3()
  private readonly rightVec = new THREE.Vector3()
  private readonly upVec = new THREE.Vector3()
  private readonly axes: LivePhotoAxes = { forward: 0, right: 0, up: 0, boost: false }

  /** Seed detached pose directly from the live camera with zero visual jump. */
  enter(camera: THREE.PerspectiveCamera, terrain: LivePhotoTerrain, clearance: number): void {
    this.position.copy(camera.position)
    this.euler.setFromQuaternion(camera.quaternion, 'YXZ')
    this.yaw = this.euler.y
    this.pitch = clamp(this.euler.x, -MAX_PITCH, MAX_PITCH)
    this.fov = clamp(Number.isFinite(camera.fov) ? camera.fov : 80, 30, 100)
    this.axes.forward = 0; this.axes.right = 0; this.axes.up = 0; this.axes.boost = false
    this.clampAboveFloor(terrain, clearance)
    this.active = true
  }

  exit(): void {
    this.active = false
    this.axes.forward = 0; this.axes.right = 0; this.axes.up = 0; this.axes.boost = false
  }

  setAxes(axes: LivePhotoAxes): void {
    this.axes.forward = clamp(axes.forward, -1, 1)
    this.axes.right = clamp(axes.right, -1, 1)
    this.axes.up = clamp(axes.up, -1, 1)
    this.axes.boost = Boolean(axes.boost)
  }

  shift(dx: number, dz: number): void {
    if (!this.active) return
    this.position.x += dx
    this.position.z += dz
  }

  /** Rotate view by CSS pointer travel. */
  look(dx: number, dy: number, sensitivity: number): boolean {
    if (!this.active || !Number.isFinite(dx) || !Number.isFinite(dy) || (dx === 0 && dy === 0)) return false
    const rad = sensitivity * Math.PI / 180 * 0.12
    this.yaw -= dx * rad
    this.pitch = clamp(this.pitch - dy * rad, -MAX_PITCH, MAX_PITCH)
    return true
  }

  /** Pan camera laterally and vertically in its own view plane (touch 2-finger pan / Shift+drag). */
  pan(dx: number, dy: number, terrain: LivePhotoTerrain, clearance: number): boolean {
    if (!this.active || !Number.isFinite(dx) || !Number.isFinite(dy) || (dx === 0 && dy === 0)) return false
    this.syncBasis()
    const scale = 0.032
    this.position.addScaledVector(this.rightVec, -dx * scale)
    this.position.addScaledVector(this.upVec, dy * scale)
    this.clampAboveFloor(terrain, clearance)
    return true
  }

  /** Dolly forward/back along the view ray on mouse wheel or touch pinch. */
  dolly(deltaY: number, deltaMode: number, source: 'wheel' | 'pinch', terrain: LivePhotoTerrain, clearance: number): boolean {
    if (!this.active || !Number.isFinite(deltaY) || deltaY === 0) return false
    const notches = clamp(deltaY / (deltaMode === 0 ? 100 : 1), -1.5, 1.5)
    const step = source === 'pinch' ? 2.4 : 2.8
    this.syncBasis()
    this.position.addScaledVector(this.forwardVec, -notches * step)
    this.clampAboveFloor(terrain, clearance)
    return true
  }

  /** Advance continuous keyboard movement, wrap to player's world image, and clamp above terrain/water. */
  step(
    dt: number,
    terrain: LivePhotoTerrain,
    clearance: number,
    wrapAnchor?: { readonly x: number; readonly z: number },
  ): void {
    if (!this.active) return
    const safeDt = clamp(dt, 0, 0.25)
    const { forward, right, up, boost } = this.axes
    if (safeDt > 0 && (forward !== 0 || right !== 0 || up !== 0)) {
      this.syncBasis()
      const speed = BASE_MOVE_SPEED * (boost ? BOOST_MULTIPLIER : 1)
      const len = Math.hypot(forward, right, up)
      const scale = (speed * safeDt) / (len > 1 ? len : 1)
      if (forward !== 0) this.position.addScaledVector(this.forwardVec, forward * scale)
      if (right !== 0) this.position.addScaledVector(this.rightVec, right * scale)
      if (up !== 0) this.position.y += up * scale
    }
    const size = terrain.wrapSize
    if (wrapAnchor && size && size > 0) {
      this.position.x = nearestImage(this.position.x, wrapAnchor.x, size)
      this.position.z = nearestImage(this.position.z, wrapAnchor.z, size)
    }
    this.clampAboveFloor(terrain, clearance)
  }

  /** Write detached pose directly to the scene PerspectiveCamera. */
  applyTo(camera: THREE.PerspectiveCamera, clearance: number): void {
    if (!this.active) return
    this.euler.set(this.pitch, this.yaw, 0, 'YXZ')
    this.quat.setFromEuler(this.euler)
    camera.position.copy(this.position)
    camera.quaternion.copy(this.quat)
    const near = Math.min(0.5, Math.max(0.1, clearance * 0.5))
    if (camera.fov !== this.fov || camera.near !== near) {
      camera.fov = this.fov
      camera.near = near
      camera.updateProjectionMatrix()
    }
    camera.userData.firstPerson = false
    camera.userData.mouseLookActive = false
  }

  private syncBasis(): void {
    this.euler.set(this.pitch, this.yaw, 0, 'YXZ')
    this.quat.setFromEuler(this.euler)
    this.forwardVec.set(0, 0, -1).applyQuaternion(this.quat)
    this.rightVec.set(1, 0, 0).applyQuaternion(this.quat)
    this.upVec.set(0, 1, 0).applyQuaternion(this.quat)
  }

  private clampAboveFloor(terrain: LivePhotoTerrain, clearance: number): void {
    const margin = Math.max(MIN_CLEARANCE, clearance)
    const x = this.position.x, z = this.position.z, y = this.position.y
    let floor = photoFloorHeight(terrain, x, z, y)
    // Sample a small 0.9 m ring so sloping hillsides never clip the near plane corners.
    for (const [ox, oz] of [[0.9, 0], [-0.9, 0], [0, 0.9], [0, -0.9]] as const) {
      const h = photoFloorHeight(terrain, x + ox, z + oz, y)
      if (h > floor) floor = h
    }
    if (Number.isFinite(floor) && this.position.y < floor + margin) {
      this.position.y = floor + margin
    }
  }
}
