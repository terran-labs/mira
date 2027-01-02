/**
 * Where gear points. With the cursor captured on desktop the chase camera orbits with the
 * mouse, and gear goes where the camera looks: a ray from the camera through the middle of
 * the screen finds the point, and the gear leaves its muzzle toward that point, so near and
 * far targets both line up. A touch player holding the Tag stick aims the same way, through the
 * touch reticle (src/core/touchAim.ts). Otherwise (gamepad, cursor free, touch without Tag held)
 * it goes straight ahead.
 *
 * Read only use of the camera: the camera itself belongs to the Bots, Performance and QA lane.
 */
import * as THREE from 'three/webgpu'
import type { Game } from '../core/Game'
import { GROUP_ALL, GROUP_LIQUID, GROUP_PROJECTILE, RAPIER, groups } from '../core/physics'
import { laserLifetime, laserSpeed } from './params'
import { touchAiming } from '../core/touchAim'
import { muzzleWorld } from './cockpit'

/** Optional input supplied by a bot controller instead of the local keyboard and camera. */
export interface GearControl {
  fire: boolean
  direction: [number, number, number]
}

export interface Aim {
  /** Muzzle: where the gear leaves the vehicle. */
  o: THREE.Vector3
  /** Unit direction of travel. */
  d: THREE.Vector3
  /** What the aim ray found within range, if anything. */
  point: THREE.Vector3 | null
  normal: THREE.Vector3
  /** The body the aim ray found, if any. */
  handle: number | null
}

const _rayOrigin = { x: 0, y: 0, z: 0 }
const _rayDir = { x: 0, y: 0, z: 1 }
const ray = new RAPIER.Ray(_rayOrigin, _rayDir)
const AIM_GROUPS = groups(GROUP_PROJECTILE, GROUP_ALL & ~GROUP_LIQUID)
const _q = new THREE.Quaternion()
const _upv = new THREE.Vector3()
const _from = new THREE.Vector3()
const _look = new THREE.Vector3()
const _axis = new THREE.Vector3()
const _target = new THREE.Vector3()

/** True while the cursor is captured by the game canvas, or a touch player holds the Tag stick, so the camera aims. */
export function cursorAims(game: Game): boolean {
  return touchAiming() || (typeof document !== 'undefined' && document.pointerLockElement === game.canvas)
}

/** Only player input uses camera aim; scripted shots retain their explicit direction. */
export function beamAimDirection(game: Game, body: RAPIER.RigidBody, origin?: THREE.Vector3): [number, number, number] | undefined {
  if (!cursorAims(game)) return undefined
  const d = aimFrom(game, body, laserSpeed.value * laserLifetime(laserSpeed.value), 0.4, 2.4, 0, true, origin).d
  return [d.x, d.y, d.z]
}

/** Cast from `from` along unit `dir`, ignoring `skip`, water and lava surfaces, and sensors. */
export function castAim(game: Game, from: THREE.Vector3, dir: THREE.Vector3, range: number, skip?: RAPIER.RigidBody):
  { point: THREE.Vector3; normal: THREE.Vector3; handle: number | null; toi: number } | null {
  if (!Number.isFinite(range) || !(range > 0)) return null
  if (!Number.isFinite(from.x) || !Number.isFinite(from.y) || !Number.isFinite(from.z)) return null
  const dirLenSq = dir.x * dir.x + dir.y * dir.y + dir.z * dir.z
  if (!Number.isFinite(dirLenSq) || !(dirLenSq > 1e-12)) return null
  const invLen = Math.abs(dirLenSq - 1) > 1e-4 ? 1 / Math.sqrt(dirLenSq) : 1
  _rayOrigin.x = from.x; _rayOrigin.y = from.y; _rayOrigin.z = from.z
  _rayDir.x = dir.x * invLen; _rayDir.y = dir.y * invLen; _rayDir.z = dir.z * invLen
  ray.origin = _rayOrigin
  ray.dir = _rayDir
  const hit = game.world.castRayAndGetNormal(
    ray, range, true, RAPIER.QueryFilterFlags.EXCLUDE_SENSORS, AIM_GROUPS,
    undefined, skip,
  )
  if (!hit) return null
  const parent = hit.collider.parent()
  const toi = hit.timeOfImpact
  const hn = hit.normal
  return {
    point: from.clone().addScaledVector(dir, toi),
    normal: new THREE.Vector3(hn.x, hn.y, hn.z),
    handle: parent && !parent.isFixed() ? parent.handle : null,
    toi,
  }
}

/**
 * Aim from a vehicle body, from the middle of its cockpit. `up` and `ahead` place the muzzle,
 * in metres in the vehicle's frame, only for a body with no cockpit registered.
 * `lift` tilts the straight-ahead aim upward, radians, for gear that likes to reach high.
 */
export function aimFrom(game: Game, body: RAPIER.RigidBody, range: number, up = 0.4, ahead = 2.4, lift = 0, cameraAim = true, origin?: THREE.Vector3): Aim {
  // The middle of the cockpit (gear/cockpit.ts); `up` and `ahead` only for a body without one.
  // `origin`, if given, is where this gear leaves from instead (the Energy Grapple's nose tip, gear/nose.ts).
  const o = origin ? origin.clone() : muzzleWorld(body, new THREE.Vector3(), up, ahead)
  if (cameraAim && cursorAims(game)) {
    const cam = game.camera
    cam.getWorldPosition(_from)
    cam.getWorldDirection(_look)
    const reach = range + _from.distanceTo(o)
    const hit = castAim(game, _from, _look, reach, body)
    // A point behind the muzzle (the camera's ray grazing the vehicle) would aim backwards.
    const hitDistSq = hit ? hit.point.distanceToSquared(o) : Infinity
    const target = hit && hitDistSq > 2.25 ? hit.point : _target.copy(_from).addScaledVector(_look, reach)
    const d = new THREE.Vector3().subVectors(target, o)
    if (d.lengthSq() > 1e-8 && Number.isFinite(d.lengthSq())) d.normalize()
    else if (_look.lengthSq() > 1e-8 && Number.isFinite(_look.lengthSq())) d.copy(_look).normalize()
    else d.set(0, 0, -1)
    const inRange = hit !== null && hitDistSq <= range * range
    return { o, d, point: inRange ? hit.point : null, normal: hit?.normal ?? new THREE.Vector3(0, 1, 0), handle: inRange ? hit.handle : null }
  }
  const r = body.rotation()
  const qx = r.x, qy = r.y, qz = r.z, qw = r.w
  const d = new THREE.Vector3(-2 * (qx * qz + qw * qy), 2 * (qw * qx - qy * qz), -(1 - 2 * (qx * qx + qy * qy)))
  if (d.lengthSq() < 1e-8 || !Number.isFinite(d.lengthSq())) d.set(0, 0, -1)
  else d.normalize()
  if (lift) {
    _q.set(qx, qy, qz, qw)
    _upv.set(0, 1, 0).applyQuaternion(_q)
    _axis.crossVectors(d, _upv)
    if (_axis.lengthSq() > 1e-8) d.applyAxisAngle(_axis.normalize(), lift).normalize()
  }
  const hit = castAim(game, o, d, range, body)
  return { o, d, point: hit?.point ?? null, normal: hit?.normal ?? new THREE.Vector3(0, 1, 0), handle: hit?.handle ?? null }
}
