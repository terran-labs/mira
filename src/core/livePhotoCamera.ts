/**
 * Live Photo Camera (#597): optional detached free-camera mode that lets players
 * compose shots away from their vehicle's orbit center while the world keeps moving,
 * without touching `camera.mode`, vehicle physics, or room simulation.
 */
import * as THREE from 'three/webgpu'
import { nearestImage } from '../../shared/wrap'
import { GROUP_PROJECTILE, GROUP_TERRAIN, RAPIER, groups } from './physics'
import { waterUnderwater } from '../world/water/underwater'

export interface LivePhotoTerrain {
  heightAt(x: number, z: number): number
  viewHeightAt?(x: number, z: number, refY?: number): number
  supportBelow?(x: number, y: number, z: number): number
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
const WALL_SKIN = 0.85
const RING_STEP_LIMIT = 3.0
const TERRAIN_CAM_GROUPS = groups(GROUP_PROJECTILE, GROUP_TERRAIN)

const _rayOrigin = { x: 0, y: 0, z: 0 }
const _rayDir = { x: 0, y: 0, z: 1 }
const _probeRay = new RAPIER.Ray(_rayOrigin, _rayDir)

export function photoFloorHeight(terrain: LivePhotoTerrain, x: number, z: number, refY?: number): number {
  const ground = terrain.viewHeightAt
    ? terrain.viewHeightAt(x, z, refY)
    : refY !== undefined && terrain.supportBelow
      ? terrain.supportBelow(x, refY, z)
      : terrain.heightAt(x, z)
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

function isUnderCavernRoof(terrain: LivePhotoTerrain, x: number, y: number, z: number, localFloor: number): boolean {
  const roof = terrain.heightAt(x, z)
  return Number.isFinite(roof) && Number.isFinite(localFloor) && roof - localFloor > 2.5 && y < roof - 1.5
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
  private readonly prevPos = new THREE.Vector3()
  private readonly moveDelta = new THREE.Vector3()
  private readonly axes: LivePhotoAxes = { forward: 0, right: 0, up: 0, boost: false }

  /** Seed detached pose directly from the live camera with zero visual jump. */
  enter(camera: THREE.PerspectiveCamera, terrain: LivePhotoTerrain, clearance: number): void {
    const p = camera.position
    if (Number.isFinite(p.x + p.y + p.z)) this.position.copy(p)
    else this.position.set(0, 0, 0)
    this.euler.setFromQuaternion(camera.quaternion, 'YXZ')
    this.yaw = Number.isFinite(this.euler.y) ? this.euler.y : 0
    this.pitch = Number.isFinite(this.euler.x) ? clamp(this.euler.x, -MAX_PITCH, MAX_PITCH) : 0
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
    this.axes.forward = Number.isFinite(axes.forward) ? clamp(axes.forward, -1, 1) : 0
    this.axes.right = Number.isFinite(axes.right) ? clamp(axes.right, -1, 1) : 0
    this.axes.up = Number.isFinite(axes.up) ? clamp(axes.up, -1, 1) : 0
    this.axes.boost = Boolean(axes.boost)
  }

  shift(dx: number, dz: number): void {
    if (!this.active || !Number.isFinite(dx) || !Number.isFinite(dz)) return
    this.position.x += dx
    this.position.z += dz
  }

  /** Rotate view by CSS pointer travel. */
  look(dx: number, dy: number, sensitivity: number): boolean {
    if (!this.active || !Number.isFinite(dx) || !Number.isFinite(dy) || !Number.isFinite(sensitivity) || (dx === 0 && dy === 0)) return false
    const rad = sensitivity * Math.PI / 180 * 0.12
    this.yaw -= dx * rad
    this.pitch = clamp(this.pitch - dy * rad, -MAX_PITCH, MAX_PITCH)
    return true
  }

  /** Pan camera laterally and vertically in its own view plane (touch 2-finger pan / Shift+drag). */
  pan(
    dx: number,
    dy: number,
    terrain: LivePhotoTerrain,
    clearance: number,
    world?: RAPIER.World | null,
  ): boolean {
    if (!this.active || !Number.isFinite(dx) || !Number.isFinite(dy) || (dx === 0 && dy === 0)) return false
    this.syncBasis()
    const scale = 0.032
    this.moveDelta.set(0, 0, 0)
      .addScaledVector(this.rightVec, -dx * scale)
      .addScaledVector(this.upVec, dy * scale)
    this.applyConstrainedMove(this.moveDelta, terrain, clearance, world)
    return true
  }

  /** Dolly forward/back along the view ray on mouse wheel or touch pinch. */
  dolly(
    deltaY: number,
    deltaMode: number,
    source: 'wheel' | 'pinch',
    terrain: LivePhotoTerrain,
    clearance: number,
    world?: RAPIER.World | null,
  ): boolean {
    if (!this.active || !Number.isFinite(deltaY) || deltaY === 0) return false
    const notches = clamp(deltaY / (deltaMode === 0 ? 100 : 1), -1.5, 1.5)
    const step = source === 'pinch' ? 2.4 : 2.8
    this.syncBasis()
    this.moveDelta.copy(this.forwardVec).multiplyScalar(-notches * step)
    this.applyConstrainedMove(this.moveDelta, terrain, clearance, world)
    return true
  }

  /** Advance continuous keyboard movement, wrap to player's world image, and clamp above terrain/water. */
  step(
    dt: number,
    terrain: LivePhotoTerrain,
    clearance: number,
    wrapAnchor?: { readonly x: number; readonly z: number },
    world?: RAPIER.World | null,
  ): void {
    if (!this.active) return
    const safeDt = Number.isFinite(dt) ? clamp(dt, 0, 0.25) : 0
    const { forward, right, up, boost } = this.axes
    if (safeDt > 0 && (forward !== 0 || right !== 0 || up !== 0)) {
      this.syncBasis()
      const speed = BASE_MOVE_SPEED * (boost ? BOOST_MULTIPLIER : 1)
      const len = Math.hypot(forward, right, up)
      const scale = (speed * safeDt) / (len > 1 ? len : 1)
      this.moveDelta.set(0, 0, 0)
      if (forward !== 0) this.moveDelta.addScaledVector(this.forwardVec, forward * scale)
      if (right !== 0) this.moveDelta.addScaledVector(this.rightVec, right * scale)
      if (up !== 0) this.moveDelta.y += up * scale
      this.applyConstrainedMove(this.moveDelta, terrain, clearance, world)
    } else {
      this.clampAboveFloor(terrain, clearance)
    }
    const size = terrain.wrapSize
    if (wrapAnchor && Number.isFinite(wrapAnchor.x + wrapAnchor.z) && size && Number.isFinite(size) && size > 0) {
      this.position.x = nearestImage(this.position.x, wrapAnchor.x, size)
      this.position.z = nearestImage(this.position.z, wrapAnchor.z, size)
    }
  }

  /** Write detached pose directly to the scene PerspectiveCamera. */
  applyTo(camera: THREE.PerspectiveCamera, clearance: number): void {
    if (!this.active) return
    this.euler.set(this.pitch, this.yaw, 0, 'YXZ')
    this.quat.setFromEuler(this.euler)
    camera.position.copy(this.position)
    camera.quaternion.copy(this.quat)
    // Tight near plane (<= 0.18 m) keeps the 16:9 frustum corners strictly inside WALL_SKIN
    // so framing flush against a #705 cavern wall never grazes through rock into sky void.
    const safeClearance = Number.isFinite(clearance) ? clearance : MIN_CLEARANCE
    const near = Math.min(0.18, Math.max(0.1, safeClearance * 0.25))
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

  /**
   * Move along `delta` while respecting solid 3D terrain/cavern walls & ceilings via Rapier
   * raycast sliding, and preventing a camera inside a #705 real-cut cavern from stepping past
   * the cavern wall and snapping onto the uncarved hill roof overhead.
   */
  private applyConstrainedMove(
    delta: THREE.Vector3,
    terrain: LivePhotoTerrain,
    clearance: number,
    world?: RAPIER.World | null,
  ): void {
    const dist = delta.length()
    if (!(dist > 1e-5)) {
      this.clampAboveFloor(terrain, clearance)
      return
    }
    this.prevPos.copy(this.position)
    const startFloor = photoFloorHeight(terrain, this.prevPos.x, this.prevPos.z, this.prevPos.y)
    const startedUnderRoof = isUnderCavernRoof(terrain, this.prevPos.x, this.prevPos.y, this.prevPos.z, startFloor)

    if (world && typeof world.castRayAndGetNormal === 'function') {
      const inv = 1 / dist
      const dx = delta.x * inv, dy = delta.y * inv, dz = delta.z * inv
      _rayOrigin.x = this.prevPos.x; _rayOrigin.y = this.prevPos.y; _rayOrigin.z = this.prevPos.z
      _rayDir.x = dx; _rayDir.y = dy; _rayDir.z = dz
      _probeRay.origin = _rayOrigin
      _probeRay.dir = _rayDir
      const hit = world.castRayAndGetNormal(
        _probeRay, dist + WALL_SKIN, true, RAPIER.QueryFilterFlags.EXCLUDE_SENSORS, TERRAIN_CAM_GROUPS,
      )
      if (hit && hit.timeOfImpact < dist + WALL_SKIN) {
        const travel = Math.max(0, hit.timeOfImpact - WALL_SKIN)
        this.position.set(
          this.prevPos.x + dx * travel,
          this.prevPos.y + dy * travel,
          this.prevPos.z + dz * travel,
        )
        // Slide the remaining displacement along the wall/ceiling tangent plane with a second ray guard.
        const rem = dist - travel
        if (rem > 1e-3) {
          const hn = hit.normal
          const nLen = Math.hypot(hn.x, hn.y, hn.z) || 1
          const nx = hn.x / nLen, ny = hn.y / nLen, nz = hn.z / nLen
          const rx = dx * rem, ry = dy * rem, rz = dz * rem
          const into = rx * nx + ry * ny + rz * nz
          const sx = rx - into * nx, sy = ry - into * ny, sz = rz - into * nz
          const sLen = Math.hypot(sx, sy, sz)
          if (sLen > 1e-4) {
            _rayOrigin.x = this.position.x; _rayOrigin.y = this.position.y; _rayOrigin.z = this.position.z
            _rayDir.x = sx / sLen; _rayDir.y = sy / sLen; _rayDir.z = sz / sLen
            _probeRay.origin = _rayOrigin
            _probeRay.dir = _rayDir
            const hit2 = world.castRay(
              _probeRay, sLen + WALL_SKIN, true, RAPIER.QueryFilterFlags.EXCLUDE_SENSORS, TERRAIN_CAM_GROUPS,
            )
            const sTravel = hit2 && hit2.timeOfImpact < sLen + WALL_SKIN ? Math.max(0, hit2.timeOfImpact - WALL_SKIN) : sLen
            this.position.x += _rayDir.x * sTravel
            this.position.y += _rayDir.y * sTravel
            this.position.z += _rayDir.z * sTravel
          }
        }
      } else {
        this.position.add(delta)
      }
    } else {
      this.position.add(delta)
    }

    // Cavern-roof backstop: if the camera started inside a #705 real-cut cavern under an uncarved
    // hill roof and the proposed step crossed outside the cavern footprint (where supportBelow falls
    // back to the hill roof metres overhead), block the wall penetration instead of catapulting up.
    if (startedUnderRoof) {
      const nextFloor = photoFloorHeight(terrain, this.position.x, this.position.z, this.position.y)
      if (Number.isFinite(nextFloor) && nextFloor > this.prevPos.y + RING_STEP_LIMIT) {
        this.position.x = this.prevPos.x
        this.position.z = this.prevPos.z
      }
    }

    this.clampAboveFloor(terrain, clearance)
  }

  private clampAboveFloor(terrain: LivePhotoTerrain, clearance: number): void {
    const margin = Number.isFinite(clearance) ? Math.max(MIN_CLEARANCE, clearance) : MIN_CLEARANCE
    const x = this.position.x, z = this.position.z, y = this.position.y
    const centerFloor = photoFloorHeight(terrain, x, z, y)
    let floor = centerFloor
    // Sample a small 0.9 m ring so sloping hillsides never clip the near plane corners,
    // while ignoring abrupt >3 m vertical jumps (cavern walls / sheer cliff overhangs) so
    // an adjacent cavern wall sample never catapults an interior camera onto the hill roof.
    for (const [ox, oz] of [[0.9, 0], [-0.9, 0], [0, 0.9], [0, -0.9]] as const) {
      const h = photoFloorHeight(terrain, x + ox, z + oz, y)
      if (h > floor && (!Number.isFinite(centerFloor) || h <= centerFloor + RING_STEP_LIMIT)) {
        floor = h
      }
    }
    if (Number.isFinite(floor) && this.position.y < floor + margin) {
      this.position.y = floor + margin
    }
  }
}
