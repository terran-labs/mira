/** Mira CoreCamera port. Source and deliberate extensions are documented in tests/core/camera.md. */
import * as THREE from 'three/webgpu'
import { defineParam, params } from '../../shared/params'
import type { Terrain } from '../world/Terrain'
import { VehicleHidden, type Vehicle } from '../vehicles/Vehicle'
import { RideVehicleLook, RideVisibilityPreference, rideVehicleVisibility } from '../vehicles/effects/rideVisibility'
import type { Game, System } from './Game'
import { GROUP_ALL, GROUP_TERRAIN, RAPIER, groups, FIXED_DT } from './physics'
import { CameraDirector } from './CameraDirector'
import type { CameraPathPlayer, CameraPathSpec, CameraPose } from './CameraPath'
import { LivePhotoCamera, type LivePhotoAxes } from './livePhotoCamera'
import {
  CAMERA_MODE,
  CAMERA_MODE_ALIASES,
  CAMERA_MODE_CHOICES,
  CAMERA_MODE_CYCLE,
  cameraModeName,
  nextCameraMode,
  normalizeCameraMode,
  type CameraMode,
} from './cameraModes'
export {
  CAMERA_MODE,
  CAMERA_MODE_ALIASES,
  CAMERA_MODE_CHOICES,
  CAMERA_MODE_CYCLE,
  cameraModeName,
  nextCameraMode,
  normalizeCameraMode,
  type CameraMode,
}
import { copyCurveState, curveOffset, curveOffsetAt, curveRadius, curveParam } from '../world/curve'
import { rigidCurve } from '../../shared/previewParams'

/** The inverse of placeCurvedCamera: the arm in the target's tangent frame, from where the lens stands over the curve. */
export function unplaceCurvedCamera(target: THREE.Vector3, eye: THREE.Vector3, radius: number): void {
  const dx = eye.x - target.x, dz = eye.z - target.z, arc = Math.hypot(dx, dz)
  if (!Number.isFinite(radius) || !Number.isFinite(arc + eye.y) || !arc) return
  const radial = radius + eye.y, scale = radial * Math.sin(arc / radius) / arc
  eye.set(target.x + dx * scale, radial * Math.cos(arc / radius) - radius, target.z + dz * scale)
}

/** Express a camera arm in the target tangent frame as a ground arc and radial altitude. */
export function placeCurvedCamera(target: THREE.Vector3, eye: THREE.Vector3, radius: number): void {
  if (!Number.isFinite(radius) || !Number.isFinite(eye.x + eye.y + eye.z + target.x + target.z)) return
  const dx = eye.x - target.x, dz = eye.z - target.z
  const distSq = dx * dx + dz * dz
  if (!Number.isFinite(distSq) || !distSq) return
  const radial = radius + eye.y
  const rSq = radial * radial
  let scale: number
  if (radial > 0 && distSq <= 0.01 * rSq) {
    const u2 = distSq / rSq
    scale = (radius / radial) * (1 + u2 * (-1 / 3 + u2 * (0.2 - u2 * (1 / 7))))
  } else {
    const distance = Math.sqrt(distSq)
    scale = radius * Math.atan2(distance, radial) / distance
  }
  eye.set(target.x + dx * scale, Math.sqrt(rSq + distSq) - radius, target.z + dz * scale)
}
import { waterUnderwater } from '../world/water/underwater'
import { nearestImage } from '../../shared/wrap'
import { rememberSettings } from './rememberedSettings'
const number = (id: string, label: string, value: number, min: number, max: number, step = 0.1) => defineParam({ id: `camera.${id}`, label, group: 'Camera', scope: 'client', default: value, min, max, step })
const boolean = (id: string, label: string, value: boolean) => defineParam({ id: `camera.${id}`, label, group: 'Camera', scope: 'client', default: value })
// _Runtime.prefab:8755-8795, terra.buggy.prefab:586, CoreCamera.cs:177.
export const camDistance = number('distance', 'Orbit distance', 6.25, 0, 32, 0.25)
/**
 * The farthest the wheel or a pinch takes the chase and orbit cameras from a ground vehicle
 * (zoomLimits): 14 until 22 November 2026, when the owner asked to pinch "a bit further" away.
 * The tank's limit is 2 m further and the jet's 8 m, as before.
 */
export const camZoomFar = number('zoomFar', 'Farthest zoom', 18, 8, 24, 0.5)
export const camZoomSpeed = number('zoomSpeed', 'Zoom speed', 0.4, 0.05, 2, 0.05)
/** One notch is 100 CSS pixels or one line/page; cap large wheel events. */
export function cameraWheelNotches(deltaY: number, deltaMode: number): number {
  if (!Number.isFinite(deltaY)) return 0
  return Math.max(-1, Math.min(1, deltaY / (deltaMode === 0 ? 100 : 1)))
}
export const camHeight = number('height', 'Vertical bump ratio', 0.15, 0, 0.6, 0.01)
/** Multiplier on silhouette-aware reticle clearance above the vehicle in chase and orbit views (#516). */
export const camAimClearance = number('aimClearance', 'Aim reticle clearance', 1, 0, 2, 0.05)
/**
 * Issue 554. Unified smart orbit camera across outdoors, cliffs, underwater, caves, and structures
 * with tight roof-hugging aim reticle framing. 0 preserves the shipped camera; 1 enables the
 * ceiling-aware capped lift, cliff/wall blend, pillar whisker stability, and tight roof framing.
 */
export const camUnifiedOrbit = defineParam<number>({
  id: 'camera.unifiedOrbit',
  label: 'Unified smart orbit camera and tight aim framing (preview)',
  group: 'Camera',
  scope: 'client',
  default: 1,
  min: 0,
  max: 1,
  step: 1,
})
/** Ceiling-aware maximum vertical lift (m) before pulling inward along a cliff or wall (#554). */
export const camMaxArmLift = number('maxArmLift', 'Max obstacle camera lift (m)', 2.2, 0, 6, 0.1)
/** Tight margin (m) above a vehicle's roof top for the center aim reticle in unified orbit (#554). */
export const camRoofMargin = number('roofMargin', 'Aim reticle roof margin (m)', 0.38, 0.1, 1.2, 0.02)
/** Multi-ray lateral whisker stability (0..1) around thin columns and railings (#554). */
export const camPillarStability = number('pillarStability', 'Thin column whisker stability', 0.75, 0, 1, 0.05)
export const camMode = defineParam<number>({
  id: 'camera.mode',
  label: '0 orbit 1 ride 3 stationary 4 roam',
  group: 'Camera',
  scope: 'client',
  default: CAMERA_MODE.orbit,
  min: 0,
  max: 4,
  step: 1,
  choices: CAMERA_MODE_CYCLE,
  aliases: CAMERA_MODE_ALIASES,
})
/** In Orbit mode, gently recenter behind travel direction while driving after camera.autoDelay (#777). */
export const camAutoFollow = boolean('autoFollow', 'Auto-follow while driving', true)
const toggleRide = () => params.set(camMode.def.id, normalizeCameraMode(camMode.value) === CAMERA_MODE.ride ? CAMERA_MODE.orbit : CAMERA_MODE.ride)
export const camOffset = number('offset', 'Vehicle clearance', 3, 0, 10)
export const camFov = number('fov', 'Orbit FOV', 80, 40, 110, 1)
export const camRideFov = number('rideFov', 'Ride FOV', 70, 10, 110, 0.01)
/** How long before a crossing the view begins to ease into the seat, and how long it takes to ease back out (see ChaseCamera.approach). */
export const camSeatEase = number('seatEase', 'Seat ease round a crossing (s)', 1.1, 0, 4, 0.05)
/** A crossing predicted no further off than this, and then no longer predicted, is taken to have happened: a few physics steps. */
const SEAT_TURN_SECONDS = 0.06
/**
 * How much of the vehicle is seen with the lens `away` metres from its seat, on the way in or out
 * (ChaseCamera.approach), percent: all of it from outside its hull (`reach`, metres), none while the
 * lens passes through the bodywork, and `ride`, what the ride view shows, once it is in the seat.
 */
export function shownOnTheWayIn(away: number, reach: number, ride: number): number {
  const ease = (from: number, to: number) => { const t = Math.max(0, Math.min(1, (away - from) / (to - from))); return t * t * (3 - 2 * t) }
  return Math.max(100 * ease(0.6 * reach, 1.2 * reach), ride * (1 - ease(0.05, 0.4)))
}
/** The lens leaves the seat no further than this behind the opening's own plane, metres out of it, and is held there this long at most, seconds. */
const SEAT_OUT = 0.15
const SEAT_HOLD_SECONDS = 8
export const cockpitZoomDial = defineParam({ id: 'camera.cockpitZoomDial', label: 'Ride zoom dial', group: 'Camera', scope: 'client', default: true })
const referenceTangent = Math.tan(35 * Math.PI / 180)
export const opticalZoom = (fov: number) => referenceTangent / Math.tan(fov * Math.PI / 360)
export const opticalFov = (zoom: number) => Math.atan(referenceTangent / zoom) * 360 / Math.PI
export const camRotationClose = number('rotationClose', 'Near rotation smoothing', 10, 0.1, 30)
export const camRotationFar = number('rotationFar', 'Far rotation smoothing', 5, 0.1, 30)
export const camAutoRotation = number('autoRotation', 'Travel direction smoothing', 3, 0.1, 20)
export const camRideRotation = number('rideRotation', 'Ride rotation smoothing', 5, 0.1, 20)
export const camDistanceSmoothing = number('distanceSmoothing', 'Distance smoothing', 4, 0.1, 20)
export const camVelocitySmoothing = number('velocitySmoothing', 'Speed smoothing', 0.2, 0.1, 10)
export const camFovSmoothing = number('fovSmoothing', 'FOV smoothing', 7, 0.1, 20)
// 0.5 in the original. On steep ground half a metre at one point under the lens still lets
// the corners of the view dip into the hillside.
export const camClearance = number('clearance', 'Terrain clearance', 1.2, 0.1, 3)
export const camAutoDelay = number('autoDelay', 'Resume auto-follow after look', 3, 0, 10)
// 1 in the original: the view pitched with every bump the car took. A camera operator
// follows the slope of the hill, not the suspension.
export const camPitchDamping = number('pitchDamping', 'Travel pitch response', 0.45, 0, 1)
export const camSpeedDistance = boolean('speedDistance', 'Enable repaired speed distance', false)
export const camSpeedMultiplier = number('speedMultiplier', 'Speed distance multiplier', 0.05, 0, 0.1, 0.005)
export const camFlight = boolean('flight', 'Flight camera', true)
export const camGyro = boolean('gyro', 'Follow vehicle roll', false)
export const camHorizonSmoothing = number('horizonSmoothing', 'Horizon smoothing', 20, 1, 30)
export const camSensitivity = number('sensitivity', 'Mouse rotation multiplier', 4, 0.1, 10)
export const camScope = number('scope', 'Scope magnification', 3.25, 1.5, 5, 0.25)
export const camRoamSpeed = number('roamSpeed', 'Roam speed', 2, 0.25, 25)
export const camRideHeight = number('rideHeight', 'Fallback ride height', 0.95, 0, 5)
/** Seconds to ease from a director shot into the chase view when the player takes the controls back. */
export const DIRECTOR_HANDBACK_SECONDS = 1.2
/** Cut between cinematic shots while the vehicle drives itself (Daydream). */
export const camDaydreamShots = boolean('daydreamShots', 'Cinematic shots while daydreaming', true)
// What a player sets and how the camera feels survive a reload (#975). The mode is kept with the
// resume record, and the four smart orbit preview settings (#554) are left out on purpose.
rememberSettings([
  camDistance, camFov, camRideFov, camAutoFollow, camSensitivity, camZoomSpeed, camZoomFar, camScope, camGyro,
  camFlight, cockpitZoomDial, camDaydreamShots, camRoamSpeed,
  camHeight, camOffset, camAimClearance, camClearance, camAutoDelay, camPitchDamping, camRotationClose,
  camRotationFar, camAutoRotation, camRideRotation, camDistanceSmoothing, camVelocitySmoothing, camFovSmoothing,
  camHorizonSmoothing, camSpeedDistance, camSpeedMultiplier, camRideHeight,
])

export interface CameraVehicle extends Vehicle {
  wingOpen?: boolean
  camSmooth?: boolean
  camOffset?: number
  ridePosition?: THREE.Object3D
  ridePos?: THREE.Object3D
  /** True only on vehicles whose chase/orbit camera follows them beneath lava (Omega, #477). */
  readonly subLavaCamera?: boolean
}
/** Metres between the old target and a new one within which a new target is a vehicle switch, not a teleport. */
export const HANDOVER_METRES = 8
/**
 * How near and far the chase and orbit cameras may be brought, by vehicle (camera.distance, on
 * top of the vehicle's own camOffset): the jet flies, so it may be watched from further off.
 * The wheel and a touch pinch both stop at these; a distance chosen for one vehicle is kept and
 * read within the next one's limits.
 */
export function zoomLimits(kind: string | undefined): readonly [number, number] {
  const far = camZoomFar.value
  if (kind === 'jet') return [3, far + 8]
  if (kind === 'tank') return [2.5, far + 2]
  return [1.5, far]
}

/** True roof-top height (m) above the vehicle's origin, used for tight roof-hugging aim framing (#554). */
export function vehicleRoofTop(vehicle: CameraVehicle): number {
  const kind = vehicle.kind
  let roof = 1.05
  if (kind === 'cyber') roof = 1.22
  else if (kind === 'omega') roof = 1.08
  else if (kind === 'tank') roof = 1.25
  else if (kind === 'jet') roof = 1.05 * Math.max(1, (vehicle.camOffset ?? 5) / 5)
  else if (kind === 'hovercraft') roof = 1.02
  else if (kind === 'rey') roof = 0.95
  const rideY = (vehicle.ridePosition ?? vehicle.ridePos)?.position.y
  if (rideY !== undefined && Number.isFinite(rideY)) roof = Math.max(roof, rideY + 0.28)
  return roof
}

function vehicleCabinHalfLength(vehicle: CameraVehicle): number {
  const kind = vehicle.kind
  if (kind === 'cyber') return 2.2
  if (kind === 'omega') return 1.9
  if (kind === 'tank') return 1.8
  if (kind === 'jet') return 2.0 * Math.max(1, (vehicle.camOffset ?? 5) / 5)
  if (kind === 'hovercraft') return 1.5
  if (kind === 'rey') return 0.5
  return 1.2
}

function vehicleWheelDrop(vehicle: CameraVehicle, zorbR: number): number {
  if (zorbR > 0) return zorbR
  const kind = vehicle.kind
  if (kind === 'omega' || kind === 'cyber' || kind === 'tank') return 0.95
  if (kind === 'hovercraft' || kind === 'jet') return 0.65
  return 0.85
}

/**
 * Tight roof-hugging camera-up clearance (m) above the vehicle's origin (#554).
 * Keeps the center aim reticle perched directly above the roof (never occluded across orbit pitches)
 * while bounding the upward shift against zoom distance and FOV so tires remain comfortably in frame.
 */
export function unifiedAimClearance(
  vehicle: CameraVehicle | null | undefined,
  distance = 0,
  fovDeg = camFov.value,
  pitchRad = 0,
): number {
  if (!vehicle) return 0
  const scale = camAimClearance.value
  if (!(scale > 0)) return 0
  const zorbR = vehicle.zorb?.active && vehicle.zorb.radius > 0 ? vehicle.zorb.radius : 0
  if (!vehicle.kind && !(zorbR > 0)) return 0
  const roof = vehicleRoofTop(vehicle)
  const margin = Math.max(0.1, Number.isFinite(camRoofMargin.value) ? camRoofMargin.value : 0.38)
  const safePitch = Number.isFinite(pitchRad) ? pitchRad : 0
  const halfLen = vehicleCabinHalfLength(vehicle)
  const pitchedRoof = roof * Math.cos(safePitch) + halfLen * 0.28 * Math.abs(Math.sin(safePitch))
  const roofProj = clamp(Math.max(roof, pitchedRoof), roof, roof + 0.55)
  const wanted = (zorbR > 0 ? Math.max(roofProj, zorbR * 0.45) : roofProj) + margin
  const scaled = wanted * scale
  if (!(distance > 0) || !Number.isFinite(distance)) return scaled
  const safeFov = clamp(Number.isFinite(fovDeg) ? fovDeg : 80, 20, 120)
  const halfFovSpan = distance * Math.tan(safeFov * (Math.PI / 360))
  const wheelDrop = vehicleWheelDrop(vehicle, zorbR)
  // Keep tires comfortably above the bottom 15% of the screen while never letting the reticle dip into the roof.
  const maxForTires = halfFovSpan * 0.85 - wheelDrop
  const minSafe = (zorbR > 0 ? Math.max(roof + 0.16, zorbR * 0.35 + 0.2) : roof + 0.16) * scale
  return Math.max(minSafe, Math.min(scaled, Math.max(minSafe, maxForTires)))
}

/**
 * Minimum camera-up clearance (metres) above the vehicle's origin so the center aim reticle sits
 * cleanly above the vehicle roof or Zorb core from every horizontal and vertical orbit angle (#516, #554).
 * Returns 0 for bare non-vehicle targets (preserving raw Object3D camera framing).
 */
export function vehicleAimClearance(
  vehicle: CameraVehicle | null | undefined,
  distance?: number,
  fovDeg?: number,
  pitchRad?: number,
): number {
  if (camUnifiedOrbit.value > 0) return unifiedAimClearance(vehicle, distance, fovDeg, pitchRad)
  if (!vehicle) return 0
  const scale = camAimClearance.value
  if (!(scale > 0)) return 0
  const zorbR = vehicle.zorb?.active && vehicle.zorb.radius > 0 ? vehicle.zorb.radius : 0
  const kind = vehicle.kind
  if (!kind && !(zorbR > 0)) return 0
  let hull = 1.6
  if (kind === 'cyber') hull = 2.2
  else if (kind === 'omega') hull = 2.1
  else if (kind === 'tank') hull = 2.15
  else if (kind === 'jet') hull = 1.95 * Math.max(1, (vehicle.camOffset ?? 5) / 5)
  else if (kind === 'hovercraft') hull = 1.65
  else if (kind === 'rey') hull = 1.45
  const rideY = (vehicle.ridePosition ?? vehicle.ridePos)?.position.y
  if (rideY !== undefined && Number.isFinite(rideY)) hull = Math.max(hull, rideY + 0.65)
  const clearance = zorbR > 0 ? Math.max(hull, zorbR * 0.55 + 0.35) : hull
  return clearance * scale
}

const WORLD_CLIP_GROUPS = groups(GROUP_ALL, GROUP_TERRAIN)
const WORLD_CLIP_ROT = { x: 0, y: 0, z: 0, w: 1 }
const clipOrigin = { x: 0, y: 0, z: 0 }
const clipDir = { x: 0, y: 0, z: 0 }
const clipRay = { origin: clipOrigin, dir: clipDir }
let clipProbeBall: RAPIER.Ball | null = null
let clipProbeRadius = -1
let sharedCastRay: RAPIER.Ray | null = null

const NOT_HEIGHTFIELD = (collider: RAPIER.Collider): boolean => collider.shapeType() !== RAPIER.ShapeType.HeightField

function castTerrainRay(
  world: RAPIER.World,
  ox: number, oy: number, oz: number,
  dx: number, dy: number, dz: number,
  maxToi: number,
  solid: boolean,
  excludeBody?: RAPIER.RigidBody,
  filterPredicate?: (collider: RAPIER.Collider) => boolean,
): RAPIER.RayColliderHit | null {
  if (!sharedCastRay) sharedCastRay = new RAPIER.Ray({ x: ox, y: oy, z: oz }, { x: dx, y: dy, z: dz })
  else {
    sharedCastRay.origin.x = ox; sharedCastRay.origin.y = oy; sharedCastRay.origin.z = oz
    sharedCastRay.dir.x = dx; sharedCastRay.dir.y = dy; sharedCastRay.dir.z = dz
  }
  return world.castRay(
    sharedCastRay,
    maxToi,
    solid,
    RAPIER.QueryFilterFlags.EXCLUDE_SENSORS,
    WORLD_CLIP_GROUPS,
    undefined,
    excludeBody,
    filterPredicate,
  )
}

/**
 * Overhead 3D clearance (m) above `(x, y, z)` against `GROUP_TERRAIN` (cave ceilings, Space Base
 * overpasses, bridges, arches, and rock overhangs, #554). Ignores Rapier `HeightField` colliders
 * so outdoor rising hills never false-trigger as overhead ceilings; returns `Infinity` under open sky.
 */
export function castCeilingClearance(
  world: RAPIER.World | undefined | null,
  x: number,
  y: number,
  z: number,
  maxProbe: number,
  excludeBody?: RAPIER.RigidBody,
): number {
  if (!world || typeof world.castRay !== 'function' || !Number.isFinite(x + y + z + maxProbe) || !(maxProbe > 0)) return Infinity
  const hit = castTerrainRay(world, x, y, z, 0, 1, 0, maxProbe, false, excludeBody, NOT_HEIGHTFIELD)
  if (!hit || !(hit.timeOfImpact > 1e-4)) return Infinity
  return hit.timeOfImpact
}

export interface SmartClipResult {
  clipped: boolean
  /** True when both lateral whiskers pass well past the hit (thin column, post, or railing). */
  narrow: boolean
  hitDist: number
  fullDist: number
}
const smartClipScratch: SmartClipResult = { clipped: false, narrow: false, hitDist: 0, fullDist: 0 }

/**
 * Unified 3D obstacle solver with thin-column lateral whiskers (#554).
 * Runs the primary sphere-cast (`clipCameraAgainstWorld`) first; ONLY when obstructed, casts two
 * cheap lateral whisker rays to distinguish thin Space Base columns/railings (smooth damped ease)
 * from solid walls, cliffs, or cave ceilings (immediate inward clamp). Zero per-frame allocations.
 */
export function clipCameraSmart(
  world: RAPIER.World | undefined | null,
  pivot: THREE.Vector3,
  desired: THREE.Vector3,
  margin: number,
  rightAxis: THREE.Vector3,
  out: THREE.Vector3,
  excludeBody?: RAPIER.RigidBody,
  result: SmartClipResult = smartClipScratch,
): SmartClipResult {
  const dx = desired.x - pivot.x, dy = desired.y - pivot.y, dz = desired.z - pivot.z
  const fullDist = Math.sqrt(dx * dx + dy * dy + dz * dz)
  result.fullDist = fullDist
  result.hitDist = fullDist
  result.narrow = false
  result.clipped = clipCameraAgainstWorld(world, pivot, desired, margin, out, excludeBody)
  if (!result.clipped || !Number.isFinite(fullDist) || fullDist < 1e-3) return result
  const hx = out.x - pivot.x, hy = out.y - pivot.y, hz = out.z - pivot.z
  const hitDist = Math.sqrt(hx * hx + hy * hy + hz * hz)
  result.hitDist = hitDist
  if (!world || typeof world.castRay !== 'function' || !(camPillarStability.value > 0)) return result
  const rx = rightAxis.x, ry = rightAxis.y, rz = rightAxis.z
  const rLenSq = rx * rx + ry * ry + rz * rz
  if (rLenSq < 1e-6) return result
  const invR = 1 / Math.sqrt(rLenSq)
  const ux = rx * invR, uy = ry * invR, uz = rz * invR
  const startOff = 0.25, endOff = 0.6
  let clearSides = 0
  for (let side = -1; side <= 1; side += 2) {
    const ox = pivot.x + ux * (side * startOff)
    const oy = pivot.y + uy * (side * startOff)
    const oz = pivot.z + uz * (side * startOff)
    const tx = desired.x + ux * (side * endOff) - ox
    const ty = desired.y + uy * (side * endOff) - oy
    const tz = desired.z + uz * (side * endOff) - oz
    const len = Math.sqrt(tx * tx + ty * ty + tz * tz)
    if (len < 1e-4) continue
    const invLen = 1 / len
    const hit = castTerrainRay(world, ox, oy, oz, tx * invLen, ty * invLen, tz * invLen, len, true, excludeBody)
    const clearDist = hit ? hit.timeOfImpact : len
    if (clearDist > hitDist + 1.0) clearSides++
  }
  result.narrow = clearSides === 2
  return result
}

/**
 * 3D Rapier collision check from `pivot` to `desired` against `GROUP_TERRAIN` (including cavern
 * walls, ceilings, collars and central pillars built by Caverns.ts, #516). Pulls `out` cleanly
 * inside the obstacle with a sphere margin; falls back to a center ray when `pivot` starts near rock.
 */
export function clipCameraAgainstWorld(
  world: RAPIER.World | undefined | null,
  pivot: THREE.Vector3,
  desired: THREE.Vector3,
  margin: number,
  out: THREE.Vector3 = new THREE.Vector3(),
  excludeBody?: RAPIER.RigidBody,
  /** Which colliders count; all of GROUP_TERRAIN when omitted. */
  filter?: (collider: RAPIER.Collider) => boolean,
): boolean {
  out.copy(desired)
  if (!world || typeof world.castShape !== 'function') return false
  const dx = desired.x - pivot.x
  const dy = desired.y - pivot.y
  const dz = desired.z - pivot.z
  const distSq = dx * dx + dy * dy + dz * dz
  if (!Number.isFinite(distSq) || distSq < 1e-6) return false
  const dist = Math.sqrt(distSq)
  const invDist = 1 / dist
  // Up to 0.45 m for the lens itself, more for the early probe that eases the arm in (#713).
  const r = Math.min(2.5, Math.max(0.15, margin))
  clipOrigin.x = pivot.x; clipOrigin.y = pivot.y; clipOrigin.z = pivot.z
  clipDir.x = dx * invDist; clipDir.y = dy * invDist; clipDir.z = dz * invDist

  if (!clipProbeBall || Math.abs(clipProbeRadius - r) > 0.01) {
    clipProbeBall = new RAPIER.Ball(r)
    clipProbeRadius = r
  }
  const hit = world.castShape(
    clipOrigin,
    WORLD_CLIP_ROT,
    clipDir,
    clipProbeBall,
    0,
    dist,
    true,
    RAPIER.QueryFilterFlags.EXCLUDE_SENSORS,
    WORLD_CLIP_GROUPS,
    undefined,
    excludeBody,
    filter,
  )
  if (hit && hit.time_of_impact > 1e-4) {
    const pull = Math.max(0.35, hit.time_of_impact - 0.05)
    if (pull < dist) {
      out.set(pivot.x + clipDir.x * pull, pivot.y + clipDir.y * pull, pivot.z + clipDir.z * pull)
      return true
    }
    return false
  }
  if (hit && typeof world.castRay === 'function') {
    // Probe started grazing rock near pivot: use a non-solid center ray to catch ahead walls/ceilings cleanly.
    const rayHit = world.castRay(
      clipRay as unknown as RAPIER.Ray,
      dist + r,
      false,
      RAPIER.QueryFilterFlags.EXCLUDE_SENSORS,
      WORLD_CLIP_GROUPS,
      undefined,
      excludeBody,
      filter,
    )
    if (rayHit && rayHit.timeOfImpact > 1e-4) {
      const pull = Math.max(0.35, rayHit.timeOfImpact - r)
      if (pull < dist) {
        out.set(pivot.x + clipDir.x * pull, pivot.y + clipDir.y * pull, pivot.z + clipDir.z * pull)
        return true
      }
    }
  }
  return false
}
/**
 * Issue 713. 1 holds the chase and orbit lens and its near plane out of rock (caves, arches,
 * structures). 0 is the camera exactly as it was before #713. Neither touches open ground: every
 * part of the hold ignores the terrain's heightfield, which the camera's lifts already handle.
 */
export const camRockHold = number('rockHold', 'Hold the lens out of rock', 1, 0, 1, 1)
/**
 * Issue 713. How close (m) the near plane may come to rock: the gap left between rock and the
 * sphere that bounds the near plane's rectangle, after every lift, in every third-person mode.
 */
export const camRockSkin = number('rockSkin', 'Lens gap from rock (m)', 0.08, 0.02, 0.4, 0.01)
/** Issue 713. The narrowest near plane (m) the lens may use when it has to sit close to rock. */
export const camRockNearMin = number('rockNearMin', 'Closest near plane by rock (m)', 0.1, 0.03, 0.5, 0.01)
/**
 * Issue 713. How much wider (m) than the lens the early probe is, so the arm starts to draw in
 * before rock reaches the lens and never has to jump. 0 makes every pull-in immediate.
 */
export const camRockLookahead = number('rockLookahead', 'Early pull-in margin (m)', 0.6, 0, 2, 0.05)
/**
 * Issue 713. Seconds ahead the arm looks along the orbit's own turn and the vehicle's travel for
 * rock, so a fast orbit past a wall draws the arm in before the wall arrives. 0 turns it off.
 */
export const camRockAnticipation = number('rockAnticipation', 'Look ahead for rock (s)', 0.45, 0, 1, 0.05)
/**
 * Issue 713. Smoothing time (s) of the arm drawing in toward rock: a critically damped spring,
 * so the lens speeds up and settles with no jolt. Shorter than camRockAnticipation, so the arm
 * is in before the rock it saw arrives.
 */
export const camRockPullTime = number('rockPullTime', 'Pull-in smoothing near rock (s)', 0.18, 0.02, 0.5, 0.01)

/**
 * The distance from the eye to each corner of the near plane, per metre of near distance. The
 * near plane's rectangle lies wholly inside a sphere of `near * nearCornerFactor(...)` round the
 * eye, so a lens whose sphere of that radius is clear of rock cannot cut rock with its near plane.
 */
export function nearCornerFactor(fovDeg: number, aspect: number): number {
  const t = Math.tan(clamp(Number.isFinite(fovDeg) ? fovDeg : 80, 1, 170) * (Math.PI / 360))
  const a = Number.isFinite(aspect) && aspect > 0 ? aspect : 1
  return Math.sqrt(1 + t * t * (1 + a * a))
}

/** How many points along the coming orbit and travel the arm probes for rock each frame (#713). */
const ROCK_AHEAD_SAMPLES = 5
const lensBalls = new Map<number, RAPIER.Ball>()
function lensBall(radius: number): RAPIER.Ball {
  const key = Math.max(1, Math.round(radius * 100))
  let ball = lensBalls.get(key)
  if (!ball) { ball = new RAPIER.Ball(key / 100); lensBalls.set(key, ball) }
  return ball
}
const lensFrom = { x: 0, y: 0, z: 0 }
const lensDir = { x: 0, y: 0, z: 0 }
const lensPoint = { x: 0, y: 0, z: 0 }

/**
 * Sweep a ball from `from` toward `to`. Moves `to` back to where the ball first touches rock and
 * returns true if it did. A ball that starts touching rock is retried at `fallback` radius; if
 * that too starts in rock the leg is left as it is (the caller's start is the vehicle itself).
 */
function sweepLensLeg(
  world: RAPIER.World, from: THREE.Vector3, to: THREE.Vector3, radius: number, fallback: number, excludeBody?: RAPIER.RigidBody,
): boolean {
  const dx = to.x - from.x, dy = to.y - from.y, dz = to.z - from.z
  const dist = Math.sqrt(dx * dx + dy * dy + dz * dz)
  if (!(dist > 1e-4)) return false
  lensFrom.x = from.x; lensFrom.y = from.y; lensFrom.z = from.z
  lensDir.x = dx / dist; lensDir.y = dy / dist; lensDir.z = dz / dist
  for (let pass = 0; pass < 2; pass++) {
    const r = pass === 0 ? radius : fallback
    if (pass === 1 && !(fallback < radius)) return false
    const hit = world.castShape(
      lensFrom, WORLD_CLIP_ROT, lensDir, lensBall(r), 0, dist, true,
      RAPIER.QueryFilterFlags.EXCLUDE_SENSORS, WORLD_CLIP_GROUPS, undefined, excludeBody, NOT_HEIGHTFIELD,
    )
    if (!hit) return false
    const toi = hit.time_of_impact
    if (toi > 1e-4) {
      const keep = Math.max(0, toi - 0.02)
      to.set(from.x + lensDir.x * keep, from.y + lensDir.y * keep, from.z + lensDir.z * keep)
      return true
    }
  }
  return false
}

const lensRot = { x: 0, y: 0, z: 0, w: 1 }
/** True if a ball of `radius` at `p` overlaps a solid collider (a column, a cuboid, a capsule). */
function lensInRock(world: RAPIER.World, p: THREE.Vector3, radius: number, excludeBody?: RAPIER.RigidBody): boolean {
  if (typeof world.intersectionWithShape !== 'function') return true
  lensPoint.x = p.x; lensPoint.y = p.y; lensPoint.z = p.z
  return world.intersectionWithShape(lensPoint, lensRot, lensBall(radius), RAPIER.QueryFilterFlags.EXCLUDE_SENSORS, WORLD_CLIP_GROUPS, undefined, excludeBody, NOT_HEIGHTFIELD) !== null
}

/** What `holdLensInOpen` did: whether it moved the lens, and the near plane that fits where it is. */
export interface LensHold { moved: boolean; near: number }
const lensHoldScratch: LensHold = { moved: false, near: 0.5 }

/**
 * Issue 713: the one rule for every enclosed space (caverns, tunnels, spring caves and outlets,
 * sea caves, grottos, volcano chambers, lava tubes, arches, structures). Run last, after every
 * lift, on the lens actually placed. A ball the size of the narrowest permitted near plane is
 * swept from the vehicle (`anchor`, always in open space) to the pivot and on to the lens, so the
 * lens can never end inside or behind rock, whichever side a one-sided surface faces. The lens
 * is moved only inward along that path. Then the near plane is narrowed, from `nearWanted`
 * toward `camRockNearMin`, until the sphere bounding its four corners is clear of the nearest
 * rock, so the near plane never cuts a wall the lens sits beside.
 */
export function holdLensInOpen(
  world: RAPIER.World | undefined | null,
  anchor: THREE.Vector3,
  pivot: THREE.Vector3,
  lens: THREE.Vector3,
  nearWanted: number,
  fovDeg: number,
  aspect: number,
  excludeBody?: RAPIER.RigidBody,
  out: LensHold = lensHoldScratch,
  pivotScratch: THREE.Vector3 = new THREE.Vector3(),
  /**
   * A thin column (#554's whiskers) is between the pivot and the lens, inside its brief pass-by
   * window: the lens may stay behind it, in open air, as long as the lens itself is not in rock.
   */
  passThin = false,
): LensHold {
  out.moved = false
  out.near = nearWanted
  if (!world || typeof world.castShape !== 'function') return out
  const k = nearCornerFactor(fovDeg, aspect)
  const skin = Math.max(0.01, camRockSkin.value)
  const nearMin = Math.min(nearWanted, Math.max(0.01, camRockNearMin.value))
  const r = nearMin * k + skin
  const tiny = Math.min(r, 0.05)
  // Leg one, the vehicle to the pivot: a pivot lifted into a low roof or a mouth's lip stops at it.
  pivotScratch.copy(pivot)
  if (sweepLensLeg(world, anchor, pivotScratch, r, tiny, excludeBody)) {
    lens.copy(pivotScratch)
    out.moved = true
  } else if (passThin && !lensInRock(world, lens, r, excludeBody)) {
    // Passing behind a thin column: the lens is in open air on its far side, and the arm eases.
  } else if (sweepLensLeg(world, pivotScratch, lens, r, tiny, excludeBody)) {
    out.moved = true
  }
  if (nearWanted > nearMin && typeof world.projectPoint === 'function') {
    lensPoint.x = lens.x; lensPoint.y = lens.y; lensPoint.z = lens.z
    const proj = world.projectPoint(lensPoint, false, RAPIER.QueryFilterFlags.EXCLUDE_SENSORS, WORLD_CLIP_GROUPS, undefined, excludeBody, NOT_HEIGHTFIELD)
    if (proj) {
      const px = proj.point.x - lens.x, py = proj.point.y - lens.y, pz = proj.point.z - lens.z
      const room = Math.sqrt(px * px + py * py + pz * pz) - skin
      out.near = clamp(room / k, nearMin, nearWanted)
    }
  }
  return out
}
const ease = (dt: number, rate: number) => 1 - Math.exp(-Math.max(0, dt) * rate)
const clamp = THREE.MathUtils.clamp

type CameraTerrain = Pick<Terrain, 'heightAt' | 'liquidHeightAt'> & Partial<Pick<Terrain, 'liquidKindAt' | 'viewHeightAt' | 'supportBelow' | 'hasLava' | 'isInsideCavernAt'>>
/**
 * Whether third-person Orbit clearance may let the lens dip below liquid (#777):
 * true only when `water.underwater` is enabled and either the vehicle is a Hovercraft in active
 * Sub mode (`wingsOpen`) or the target's center is genuinely submerged at least 0.35 m below the
 * liquid surface (avoiding wave-trough chatter on floating hulls). Surface-floating vehicles
 * (Hovercraft in Hover mode inside a sea grotto, floating Buggy/Cyber/Jet, or vehicles on a shore
 * beside water) treat the water surface as a floor so pitching upward to view a cave ceiling or
 * sky never dunks the lens underwater.
 */
export function allowsUnderwaterLens(
  terrain: CameraTerrain,
  target: { x: number; y: number; z: number },
  vehicle?: CameraVehicle | null,
  underwaterEnabled = Boolean(waterUnderwater.value),
): boolean {
  if (!underwaterEnabled) return false
  if (vehicle?.kind === 'hovercraft' && vehicle.wingsOpen) return true
  const kind = terrain.liquidKindAt?.(target.x, target.z)
  if (terrain.liquidKindAt && kind !== 'water' && !(vehicle?.subLavaCamera && kind === 'lava')) return false
  const liqY = terrain.liquidHeightAt?.(target.x, target.z)
  if (liqY == null || !Number.isFinite(liqY)) return false
  return target.y <= liqY - 0.35
}
function cameraIgnoresLiquid(terrain: CameraTerrain, subLava = false, underwater = Boolean(waterUnderwater.value)): boolean {
  return Boolean(underwater && (subLava || (terrain.hasLava && !terrain.hasLava())))
}
function liquidHeightKnown(terrain: CameraTerrain, x: number, z: number, underwater: boolean, subLava = false): number {
  if (terrain.liquidKindAt) {
    const kind = terrain.liquidKindAt(x, z)
    // Dry land has ground >= sea level so ground clearance dominates; underwater camera may enter water,
    // and sub-lava vehicles (Omega, #477) may also descend beneath lava.
    if (!kind || (kind === 'water' && underwater) || (kind === 'lava' && underwater && subLava)) return -Infinity
  }
  const height = terrain.liquidHeightAt?.(x, z)
  return height != null && Number.isFinite(height) ? height : -Infinity
}
/** `y`, where the caller has one, is the lens's height: over a cavern it picks the roof or the floor. */
function surfaceHeightKnown(terrain: CameraTerrain, x: number, z: number, skipLiquid: boolean, underwater: boolean, y?: number, subLava = false): number {
  const ground = y !== undefined && terrain.viewHeightAt ? terrain.viewHeightAt(x, z, y) : terrain.heightAt(x, z)
  if (skipLiquid) return ground
  const liq = liquidHeightKnown(terrain, x, z, underwater, subLava)
  return liq > ground ? liq : ground
}
function surfaceHeight(terrain: CameraTerrain, x: number, z: number, y?: number, subLava = false, underwater = Boolean(waterUnderwater.value)): number {
  const skipLiquid = cameraIgnoresLiquid(terrain, subLava, underwater)
  return surfaceHeightKnown(terrain, x, z, skipLiquid, underwater, y, subLava)
}

const constrainStart = new THREE.Vector3()
const RING6_COS = [1, 0.5, -0.5, -1, -0.5, 0.5] as const
const RING6_SIN = [0, 0.8660254037844386, 0.8660254037844386, 0, -0.8660254037844386, -0.8660254037844386] as const

/**
 * How fast the camera's height spring follows the vehicle, per second. 7 for anything a suspension
 * does; faster as the vehicle climbs or falls at more than 4 m/s, so a hovercraft leaving the sea at
 * 20 m/s is not left 2.5 m above its camera, the most the spring may trail (issue 456).
 */
export const pivotFollowRate = (verticalSpeed: number): number => 7 + clamp(Math.abs(Number.isFinite(verticalSpeed) ? verticalSpeed : 0) - 4, 0, 20)
/**
 * How far to raise a lens that is at or under the water while its vehicle is in the air over it
 * (issue 456). With the underwater camera on, the lens is free to follow a vehicle under the sea,
 * and a vehicle that breached left it there: looking up through the waterline at its own craft.
 * Nothing under 1 m of air, all of it from 3 m, so a craft skimming or wallowing at the surface
 * keeps the view it had and one that is under stays fully under.
 */
export function breachLensLift(vehicleY: number, waterY: number, lensY: number, clearance: number): number {
  if (!Number.isFinite(waterY) || !Number.isFinite(vehicleY) || !Number.isFinite(lensY)) return 0
  const t = clamp((vehicleY - waterY - 1) / 2, 0, 1), airborne = t * t * (3 - 2 * t)
  return airborne * Math.max(0, waterY + clearance - lensY)
}

/** A rising vehicle is judged where it will be this many seconds on, so the camera starts before it breaks the surface. */
export const BREACH_LOOKAHEAD = 0.5
/** Metres above the water over which a leaving vehicle's camera goes from following it under to riding over it. */
export const BREACH_RISE = 6
/** How far above the vehicle the lens rides while it is in the air over water, metres. */
export const BREACH_OVER = 0.8
/**
 * How much of a breach a vehicle over water is in, 0 to 1 (issue 456): 0 under the sea or
 * resting on it, 1 once it is, or within BREACH_LOOKAHEAD seconds will be, BREACH_RISE metres up.
 * The camera uses it twice: to stop pitching up after the vehicle (which puts the lens under it,
 * looking at its belly) and to ride above it (`breachLensOver`). The round of 8 December 2026 in
 * a browser had the lens 3.3 m under a craft leaving the sea and 5.5 m under it at the top.
 * Only climbing counts ahead: a vehicle coming down is judged where it is, so the camera follows
 * it back to the water and under.
 */
export function breachShare(vehicleY: number, verticalSpeed: number, waterY: number): number {
  if (!Number.isFinite(waterY) || !Number.isFinite(vehicleY)) return 0
  const climb = Number.isFinite(verticalSpeed) && verticalSpeed > 0 ? verticalSpeed : 0
  const t = clamp((vehicleY + climb * BREACH_LOOKAHEAD - waterY) / BREACH_RISE, 0, 1)
  return t * t * (3 - 2 * t)
}
/** How far to raise the lens so it rides BREACH_OVER above a vehicle in a breach, by the breach's share. Never down. */
export function breachLensOver(vehicleY: number, lensY: number, share: number): number {
  if (!Number.isFinite(vehicleY) || !Number.isFinite(lensY) || !(share > 0)) return 0
  return Math.min(1, share) * Math.max(0, vehicleY + BREACH_OVER - lensY)
}

/** Sample the camera arm so hills cannot hide the car; stay above liquid too. */
export function constrainCamera(terrain: CameraTerrain, pivot: THREE.Vector3, desired: THREE.Vector3, clearance: number, from = 0, out: THREE.Vector3 = new THREE.Vector3(), subLava = false, underwater = Boolean(waterUnderwater.value), roam = false): THREE.Vector3 {
  const start = constrainStart.copy(pivot), result = out.copy(desired)
  const skipLiquid = cameraIgnoresLiquid(terrain, subLava, underwater)
  // Lift a submerged arm instead of collapsing it onto the vehicle at the shore.
  // Existing rotation easing still controls the chase; the surface is a hard lower bound.
  if (!skipLiquid) {
    start.y = Math.max(start.y, liquidHeightKnown(terrain, start.x, start.z, underwater, subLava) + clearance)
    result.y = Math.max(result.y, liquidHeightKnown(terrain, result.x, result.z, underwater, subLava) + clearance)
  }
  const dx = result.x - start.x, dy = result.y - start.y, dz = result.z - start.z
  const distance = Math.sqrt(dx * dx + dy * dy + dz * dz)
  const steps = Math.min(160, Math.max(1, Math.ceil(distance * 4)))
  const invSteps = 1 / steps
  const viewHeight = terrain.viewHeightAt
  const supportBelow = roam ? terrain.supportBelow : undefined
  const sampleGround = (x: number, y: number, z: number): number =>
    supportBelow ? supportBelow.call(terrain, x, y, z) : (viewHeight ? viewHeight.call(terrain, x, z, y) : terrain.heightAt(x, z))
  // `from` skips the start of the arm: on a road cut into a hillside the ground beside the
  // car is above the arm's first metre, and that is the car's own ground, not an obstacle.
  let collided = false
  let endSurface = -Infinity
  const firstStep = Math.max(1, Math.ceil(steps * from))
  const stepX = dx * invSteps, stepY = dy * invSteps, stepZ = dz * invSteps
  let x = start.x + stepX * firstStep, y = start.y + stepY * firstStep, z = start.z + stepZ * firstStep
  for (let i = firstStep; i <= steps; i++) {
    const minY = y - clearance
    const ground = sampleGround(x, y, z)
    if (ground > minY) { result.lerpVectors(start, result, Math.max(0, (i - 1) * invSteps)); collided = true; break }
    const liq = skipLiquid ? -Infinity : liquidHeightKnown(terrain, x, z, underwater, subLava)
    if (liq > minY) { result.lerpVectors(start, result, Math.max(0, (i - 1) * invSteps)); collided = true; break }
    if (i === steps) endSurface = liq > ground ? liq : ground
    x += stepX; y += stepY; z += stepZ
  }
  // Essential after collision shortening, teleports and interpolation; reuse final step sample when uncollided.
  if (collided || firstStep > steps) {
    const endGround = sampleGround(result.x, result.y, result.z)
    endSurface = skipLiquid ? endGround : Math.max(endGround, liquidHeightKnown(terrain, result.x, result.z, underwater, subLava))
  }
  result.y = Math.max(result.y, endSurface + clearance)
  return result
}

/**
 * How far the far end of the camera arm must rise for the whole arm to clear the ground and
 * any liquid between the car and the lens. Rising over a hill keeps the car in frame at the
 * same distance; the old answer, shortening the arm, snapped the view metres closer in one
 * frame. The first fifth of the arm is not tested: the ground the car stands on is not in
 * the way. Capped, so a cliff face behind the car still falls back to shortening.
 */
export function armLift(
  terrain: CameraTerrain,
  pivot: THREE.Vector3,
  desired: THREE.Vector3,
  clearance: number,
  cap = 10,
  from = 0.2,
  subLava = false,
  useViewHeight = false,
  underwater = Boolean(waterUnderwater.value),
): number {
  const dx = desired.x - pivot.x, dy = desired.y - pivot.y, dz = desired.z - pivot.z
  const length = Math.sqrt(dx * dx + dy * dy + dz * dz)
  const steps = Math.min(48, Math.max(4, Math.ceil(length * (4 / 3))))
  const invSteps = 1 / steps
  const skipLiquid = cameraIgnoresLiquid(terrain, subLava, underwater)
  const viewHeight = useViewHeight ? terrain.viewHeightAt : undefined
  let lift = 0
  const firstStep = Math.ceil(steps * from)
  const stepX = dx * invSteps, stepY = dy * invSteps, stepZ = dz * invSteps
  let x = pivot.x + stepX * firstStep, y = pivot.y + stepY * firstStep, z = pivot.z + stepZ * firstStep
  for (let i = firstStep; i <= steps; i++) {
    const t = i * invSteps
    const ground = viewHeight ? viewHeight.call(terrain, x, z, y) : terrain.heightAt(x, z)
    const groundNeed = ground + clearance - y
    if (groundNeed >= cap * t) return cap
    let need = groundNeed
    if (!skipLiquid) {
      const liqNeed = liquidHeightKnown(terrain, x, z, underwater, subLava) + clearance - y
      if (liqNeed > need) need = liqNeed
    }
    if (need > lift * t) {
      lift = need / t
      if (lift >= cap) return cap
    }
    x += stepX; y += stepY; z += stepZ
  }
  return lift < cap ? lift : cap
}

/**
 * Ceiling-aware, slope-weighted vertical arm lift (#554).
 * Never lifts into overhead cave ceilings, Space Base decks, overpasses, or arches; lifts 1:1 on
 * gentle hills and smoothly saturates below `maxCap` on steep cliffs so the 3D spring-arm pulls
 * inward cleanly instead of rocketing sky-high.
 */
export function smartArmLift(
  terrain: CameraTerrain,
  world: RAPIER.World | undefined | null,
  pivot: THREE.Vector3,
  desired: THREE.Vector3,
  clearance: number,
  maxCap: number,
  from = 0.2,
  subLava = false,
  excludeBody?: RAPIER.RigidBody,
  underwater = Boolean(waterUnderwater.value),
): number {
  if (!(maxCap > 0) || !Number.isFinite(maxCap)) return 0
  const downDip = Math.max(0, pivot.y - desired.y)
  const liftBudget = Math.min(10, maxCap + downDip)
  const viewHeight = terrain.viewHeightAt
  const groundAt = (px: number, py: number, pz: number) =>
    viewHeight ? viewHeight.call(terrain, px, pz, py) : terrain.heightAt(px, pz)
  const endGround = groundAt(desired.x, desired.y, desired.z)
  const endProbeY = Number.isFinite(endGround) ? Math.max(desired.y, endGround + 0.15) : desired.y
  const endSpan = Math.max(1.0, desired.y + liftBudget + 0.8 - endProbeY)
  const endCeil = castCeilingClearance(world, desired.x, endProbeY, desired.z, endSpan, excludeBody)
  const endHeadroom = Number.isFinite(endCeil) ? Math.max(0, endProbeY + endCeil - desired.y - 0.5) : Infinity

  const midX = (pivot.x + desired.x) * 0.5
  const midY = (pivot.y + desired.y) * 0.5
  const midZ = (pivot.z + desired.z) * 0.5
  const midGround = groundAt(midX, midY, midZ)
  const midProbeY = Number.isFinite(midGround) ? Math.max(midY, midGround + 0.15) : midY
  const midSpan = Math.max(1.0, midY + liftBudget + 0.8 - midProbeY)
  const midCeil = castCeilingClearance(world, midX, midProbeY, midZ, midSpan, excludeBody)
  const midHeadroom = Number.isFinite(midCeil) ? Math.max(0, midProbeY + midCeil - midY - 0.5) : Infinity

  const effectiveCap = Math.min(liftBudget, endHeadroom, midHeadroom)
  if (effectiveCap <= 1e-3) return 0
  const rawNeed = armLift(terrain, pivot, desired, clearance, Math.max(liftBudget * 2, 10), from, subLava, true, underwater)
  if (!(rawNeed > 0)) return 0
  // Lifting out of flat ground while pitched upward (up to downDip) stays 1:1 so the camera never
  // pulls inside the vehicle's rear chassis; soft saturation applies only to obstacle lift above pivot.
  const linearKnee = Math.min(effectiveCap, downDip + Math.max(0, effectiveCap - downDip) * 0.65)
  if (rawNeed <= linearKnee) return rawNeed
  const excess = rawNeed - linearKnee
  const softSpan = Math.max(0.25, Math.max(0, effectiveCap - downDip) * 0.6)
  return linearKnee + (effectiveCap - linearKnee) * (1 - Math.exp(-excess / softSpan))
}

/** The highest ground or liquid in a small ring round a point: what the lens has to stay above. */
function ringHeight(terrain: CameraTerrain, x: number, z: number, radius: number, subLava = false, refY?: number, underwater = Boolean(waterUnderwater.value)): number {
  const viewHeight = refY !== undefined ? terrain.viewHeightAt : undefined
  const groundAt = (px: number, pz: number) => viewHeight ? viewHeight.call(terrain, px, pz, refY!) : terrain.heightAt(px, pz)
  if (cameraIgnoresLiquid(terrain, subLava, underwater)) {
    let top = groundAt(x, z)
    for (let a = 0; a < 6; a++) {
      const h = groundAt(x + RING6_COS[a] * radius, z + RING6_SIN[a] * radius)
      if (h > top) top = h
    }
    return top
  }
  let top = Math.max(groundAt(x, z), liquidHeightKnown(terrain, x, z, underwater, subLava))
  for (let a = 0; a < 6; a++) {
    const px = x + RING6_COS[a] * radius, pz = z + RING6_SIN[a] * radius
    const h = Math.max(groundAt(px, pz), liquidHeightKnown(terrain, px, pz, underwater, subLava))
    if (h > top) top = h
  }
  return top
}

/** The longest a carried lens is left free of the far side's ground and rock (ChaseCamera.carry). */
const PASSING_SECONDS = 2.5
/** Seconds ChaseCamera holds manual scenic orbit/zoom during Daydream before gently resuming director shots. */
export const DAYDREAM_ORBIT_HOLD_SECONDS = 11
/** Keep view-relative controls steady over the pauses between small mouse corrections. */
const MOUSE_LOOK_CONTROL_SECONDS = .4

export class ChaseCamera implements System {
  target: THREE.Object3D | null = null
  private vehicle: CameraVehicle | null = null
  private previousTarget: THREE.Object3D | null = null
  private readonly previousPosition = new THREE.Vector3()
  private readonly velocity = new THREE.Vector3()
  private readonly pivot = new THREE.Vector3()
  private readonly desired = new THREE.Vector3()
  private readonly rotation = new THREE.Quaternion()
  private readonly autoTarget = new THREE.Quaternion()
  private readonly euler = new THREE.Euler(0, 0, 0, 'YXZ')
  private readonly direction = new THREE.Vector3()
  private readonly keys = new Set<string>()
  private readonly unbind: (() => void)[] = []
  /** Smoothed copies: the car's height without its suspension bounce, its velocity without the bumps. */
  private pivotY = NaN
  private readonly steady = new THREE.Vector3()
  /** How far the arm is currently raised over ground in its way. Rises fast, settles slowly. */
  private lift = 0
  private backingFor = 0
  /** Yaw and pitch rates of the travel-following spring, radians per second. */
  private readonly turn = [0, 0]
  /** Unity's SmoothDamp: a critically damped spring toward `target`, velocity kept in `rates[index]`. */
  private damp(current: number, target: number, rates: number[], index: number, time: number, dt: number, angle: boolean): number {
    let change = current - target
    if (angle && (change >= Math.PI || change <= -Math.PI) && Number.isFinite(change)) {
      change -= Math.round(change * (0.5 / Math.PI)) * (Math.PI * 2)
    }
    const goal = current - change, omega = 2 / Math.max(1e-3, time), x = omega * dt, x2 = x * x
    const decay = 1 / (1 + x + 0.48 * x2 + 0.235 * x2 * x)
    const temp = (rates[index] + omega * change) * dt
    rates[index] = (rates[index] - omega * temp) * decay
    return goal + (change + temp) * decay
  }
  private readonly aheadPivot = new THREE.Vector3()
  private readonly aheadDesired = new THREE.Vector3()
  private readonly constrained = new THREE.Vector3()
  private lastProjFov = Number.NaN
  private lastProjNear = Number.NaN
  private lastProjFar = Number.NaN
  private lastProjAspect = Number.NaN
  private lastNearTanFov = Number.NaN
  private cachedNearTan = 0
  /** Share of the full arm length in use, 1 unless something forced the camera in. */
  private arm = 1
  /** The vehicle's own clearance behind the pivot (camOffset, or a zorb ball's radius), eased so a switch never cuts the framing. */
  private offset = NaN
  /** Eased vehicle silhouette clearance above the target so the aim reticle sits cleanly over the vehicle (#516). */
  private aimClear = NaN
  private readonly camUpScratch = new THREE.Vector3()
  private readonly camRightScratch = new THREE.Vector3()
  private readonly worldClipOut = new THREE.Vector3()
  private readonly smartClipOut: SmartClipResult = { clipped: false, narrow: false, hitDist: 0, fullDist: 0 }
  private narrowHoldTime = 0
  private readonly nose = new THREE.Vector3()
  private yaw = 0
  private pitch = 0
  private shownYaw = 0
  private shownPitch = 0
  private shownRoll = 0
  private lastRotPitch = NaN
  private lastRotYaw = NaN
  private lastRotRoll = NaN
  private distance = camDistance.value
  private speed = 0
  private elapsed = 0
  private lastManual = -Infinity
  private lastMouseLook = -Infinity
  private dragging = false
  private scopeHeld = false
  private snapped = false
  private lastTeleportVehicle: CameraVehicle | null = null
  private lastTeleportSeq = 0
  /** After a carry: the plane the lens has still to come out of, and since when (see `carry`). */
  private passing = false
  private passingSince = 0
  private readonly passPoint = new THREE.Vector3()
  private readonly passNormal = new THREE.Vector3()
  /** While held: the lens as it stood in the vehicle's own frame (see `hold`). */
  private held = false
  private readonly heldAt = new THREE.Vector3()
  private readonly heldTurn = new THREE.Quaternion()
  private readonly carryTurn = new THREE.Quaternion()
  private readonly carryView = new THREE.Quaternion()
  /** Seconds to the crossing ahead, or null (see `approach`); how far into the seat the view is, 0 to 1. */
  private seatDue: number | null = null
  /** Seconds until the vehicle is carried through an opening on its present path, or null (crossingAhead). */
  private crossDue: number | null = null
  private seatDueWas: number | null = null
  private seatWeight = 0
  /** The vehicle was carried with the lens in the seat, and the chase view is not yet out past the opening (seatFloor). */
  private seatHeld = false
  /** How much of the vehicle is seen while the lens is on its way in or out, percent (shownOnTheWayIn). */
  private seatShown = 100
  private readonly seatAt = new THREE.Vector3()
  /** The chase view's own pose under whatever shaped the drawn one (the seat ease, the trail, a frame drawn from before a carry), given back to it before it next updates. */
  private readonly seatOwn = { position: new THREE.Vector3(), turn: new THREE.Quaternion(), fov: 0, near: 0, live: false }
  /** Seconds to the crossing ahead, or null (see `trail`); how far round behind the vehicle the view is, 0 to 1. */
  private trailDue: number | null = null
  private trailWeight = 0
  private readonly trailTurn = new THREE.Quaternion()
  private readonly trailAxis = new THREE.Vector3(0, 1, 0)
  /** After a carry with `through`: the frame is drawn from before it until the lens has come out (see `carry`). */
  private passThrough = false
  private passRadius = Infinity
  private readonly passTurn = new THREE.Matrix4()
  private readonly passBack = new THREE.Matrix4()
  private readonly passBackTurn = new THREE.Quaternion()
  private drawnFromBefore = false
  /**
   * Called on the frame the lens comes out after a carry with `through`, before that frame is
   * drawn. `whole` says the lens came out through the opening, so the picture is whole across
   * it and histories may be carried by `turn`; false is a cut.
   */
  passed: ((turn: THREE.Matrix4, whole: boolean) => void) | undefined
  private hiddenTarget: THREE.Object3D | null = null
  private hiddenVersion = 0
  /**
   * What the ride view hid, with each object's visibility before. A vehicle that tags parts
   * with `userData.hideInRide = true` (a cockpit canopy, say) loses only those, so the driver
   * sees their own body around them. A vehicle that tags nothing is hidden whole, as before.
   * A vehicle whose object has `userData.cockpit === true` hides nothing at all.
   */
  private readonly hidden: { object: THREE.Object3D; wasVisible: boolean }[] = []
  private hidWhole = false
  private hideCheck = 0
  private rideLook?: RideVehicleLook
  private disposed = false
  private readonly rideLooks = new Map<THREE.Object3D, RideVehicleLook>()
  private readonly ridePreference = new RideVisibilityPreference()
  private rideHiddenVehicle?: CameraVehicle

  private readonly armTilt = new THREE.Quaternion()
  constructor(private readonly game: Game, private readonly terrain: Terrain) {
    if (typeof window === 'undefined') return
    const listen = (target: EventTarget, type: string, handler: EventListener, options?: AddEventListenerOptions) => {
      target.addEventListener(type, handler, options)
      this.unbind.push(() => target.removeEventListener(type, handler, options))
    }
    const editable = (target: EventTarget | null) => target instanceof HTMLElement && (target.isContentEditable || /INPUT|TEXTAREA|SELECT/.test(target.tagName))
    listen(window, 'keydown', ((event: KeyboardEvent) => {
      // Ctrl or Command with a key is a shortcut (browser zoom, Search), never the camera (#747).
      if (editable(event.target) || this.game.input.suspended || this.game.input.typing || event.ctrlKey || event.metaKey) return
      this.keys.add(event.code)
      if (event.code === 'KeyC' && !event.repeat) {
        const nextMode = nextCameraMode(camMode.value)
        // Release old driving keys before entering roam, then capture its controls below. In every
        // other mode the same keys still drive, so a held one stays held (#951).
        if (nextMode === CAMERA_MODE.roam) {
          for (const code of ['KeyW', 'KeyA', 'KeyS', 'KeyD', 'KeyQ', 'KeyE', 'ShiftLeft']) window.dispatchEvent(new KeyboardEvent('keyup', { code }))
        }
        params.set(camMode.def.id, nextMode); event.preventDefault()
        if (this.director.active) this.yieldDirector(nextMode !== CAMERA_MODE.ride)
      }
      if (event.code === 'KeyF' && !event.ctrlKey && !event.metaKey && !event.altKey) { this.scopeHeld = true; if (this.director.active) this.yieldDirector(false) }
      if (event.code === 'Equal' || event.code === 'Minus') {
        if (this.director.active) this.yieldDirector(true)
        params.set(camDistance.def.id, camDistance.value + (event.code === 'Minus' ? 1 : -1) * 2 * camZoomSpeed.value)
      }
      if (normalizeCameraMode(camMode.value) === CAMERA_MODE.roam && ['KeyW', 'KeyA', 'KeyS', 'KeyD', 'KeyQ', 'KeyE', 'ShiftLeft'].includes(event.code)) { event.stopImmediatePropagation(); event.preventDefault() }
    }) as EventListener, { capture: true })
    listen(window, 'keyup', ((event: KeyboardEvent) => { this.keys.delete(event.code); if (event.code === 'KeyF') this.scopeHeld = false }) as EventListener)
    const clearCameraInputs = () => {
      this.keys.clear(); this.scopeHeld = false; this.dragging = false
      if (typeof document !== 'undefined' && document.pointerLockElement === game.canvas) document.exitPointerLock?.()
    }
    listen(window, 'blur', clearCameraInputs)
    if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
      listen(document, 'visibilitychange', () => { if (document.hidden) clearCameraInputs() })
      listen(document, 'pointerlockchange', () => { if (document.pointerLockElement !== game.canvas) this.dragging = false })
    }
    if (typeof game.input.onClear === 'function') {
      this.unbind.push(game.input.onClear(() => {
        this.dragging = false
        this.keys.clear()
        this.scopeHeld = false
      }))
    }
    listen(game.canvas, 'pointerdown', ((event: PointerEvent) => {
      if (this.game.input.suspended || this.game.input.typing) return
      if (event.button === 2) {
        toggleRide(); event.preventDefault()
        if (this.director.active) this.yieldDirector(normalizeCameraMode(camMode.value) !== CAMERA_MODE.ride)
      }
      const unlockedDaydreamDrag = event.button === 0 && event.pointerType !== 'touch' && this.director.active && document.pointerLockElement !== game.canvas
      if (event.button === 1 || (event.button === 0 && event.altKey) || unlockedDaydreamDrag) {
        this.dragging = true; event.stopImmediatePropagation(); event.preventDefault()
      }
    }) as EventListener, { capture: true })
    listen(window, 'pointerup', () => { this.dragging = false })
    listen(window, 'pointercancel', () => { this.dragging = false })
    listen(game.canvas, 'contextmenu', event => event.preventDefault())
    listen(window, 'mira:daydream', ((event: CustomEvent<{ active: boolean }>) => {
      this.directorHoldUntil = -Infinity
      if (event.detail?.active) this.director.start(); else this.director.stop()
    }) as EventListener)
    listen(window, 'pointermove', ((event: PointerEvent) => {
      if (this.game.input.suspended || this.game.input.typing) { this.dragging = false; return }
      if (!this.dragging && document.pointerLockElement !== game.canvas) return
      if (event.pointerType === 'mouse' && (event.movementX || event.movementY)) this.lastMouseLook = this.elapsed
      this.look(event.movementX, event.movementY)
    }) as EventListener)
    // Touch aiming (src/ui/TouchControls.ts): finger travel in CSS px, treated as mouse travel.
    listen(window, 'mira:look', ((event: CustomEvent<{ dx: number; dy: number }>) => this.look(event.detail.dx, event.detail.dy)) as EventListener)
    // Touch pinch in the orbit camera (src/ui/tagStick.ts AimTouches): wheel pixels, positive out.
    listen(window, 'mira:toggleRide', () => {
      if (this.game.input.suspended || this.game.input.typing) return
      toggleRide()
      if (this.director.active) this.yieldDirector(normalizeCameraMode(camMode.value) !== CAMERA_MODE.ride)
    })
    listen(window, 'mira:zoom', ((event: CustomEvent<{ deltaY: number }>) => { if (!this.game.input.suspended && !this.game.input.typing) this.zoom(event.detail.deltaY, 0, 'pinch') }) as EventListener)
    const unlistenCamMode = params.onChange(id => {
      if (id === camMode.def.id && this.director.active) this.yieldDirector(normalizeCameraMode(camMode.value) !== CAMERA_MODE.ride)
    })
    this.unbind.push(unlistenCamMode)
    listen(game.canvas, 'wheel', ((event: WheelEvent) => {
      if (this.game.input.suspended || this.game.input.typing) return
      event.preventDefault()
      // Browsers deliver a trackpad pinch as a Ctrl-wheel event.
      this.zoom(event.deltaY, event.deltaMode, event.ctrlKey ? 'pinch' : 'wheel')
    }) as EventListener, { passive: false })
  }

  /**
   * Carry the camera through a rigid move of its vehicle (a portal crossing, #1075; the world arch,
   * #993). The lens, the view, the direction it is easing toward and every smoothing history go
   * through `turn`, and nothing resets, so the vehicle stays exactly where it was on screen and the
   * camera has nothing to catch up on.
   *
   * `turn` is a rotation and a translation, no scale, from the world before the move to the world
   * after it. Call it once, right after the vehicle's own carry (Vehicle.carryPose or teleportPose)
   * in the same step: it takes that move as accounted for, so the teleport reset does not fire. A
   * teleport without a carry still resets as before. Post history is the caller's to keep or drop.
   *
   * Given `exit`, the plane the vehicle came out of: the lens trails the vehicle, so it lands
   * behind that plane, possibly inside the rock the opening stands on. Until it has come out past
   * the plane, the ground and rock on the far side do not lift, clip or clamp it (for at most
   * PASSING_SECONDS, in case the vehicle stops in the doorway).
   *
   * With `through` (and `exit`, whose `r` is the opening's radius): the vehicle has gone
   * through an opening the far side is seen through, and the lens has not. Until the lens comes
   * out past the plane, each frame is drawn from where the lens would be had nothing been carried:
   * still on the near side, looking through the opening at the vehicle beyond it (`drawnBefore`).
   * The camera's own state lives on the far side meanwhile, as without it. The frame the lens
   * comes out on, `passed` is called. If the lens's line to the vehicle misses the opening the
   * far side is not what it sees, and the frame goes to the far side at once: a cut.
   */
  carry(turn: THREE.Matrix4, exit?: { p: readonly number[]; n: readonly number[]; r?: number }, through = false): void {
    const e = turn.elements
    for (let i = 0; i < 16; i++) if (!Number.isFinite(e[i])) return
    const rot = this.carryTurn.setFromRotationMatrix(turn), camera = this.game.camera
    const limit = Math.PI * 0.49, was = this.shownYaw, wasPitch = this.shownPitch
    // The view as shown, turned and read back as the rig's own angles. Between two upright
    // portals this is a change of yaw and nothing else.
    this.euler.setFromQuaternion(this.carryView.setFromEuler(this.euler.set(this.shownPitch, this.shownYaw, this.shownRoll, 'YXZ')).premultiply(rot), 'YXZ')
    this.shownYaw = was + Math.atan2(Math.sin(this.euler.y - was), Math.cos(this.euler.y - was))
    this.shownPitch = clamp(this.euler.x, -limit, limit)
    this.shownRoll = this.euler.z
    // And the view it is easing toward, kept the same way round from the shown one.
    this.euler.setFromQuaternion(this.carryView.setFromEuler(this.euler.set(this.pitch, this.yaw, 0, 'YXZ')).premultiply(rot), 'YXZ')
    this.yaw = this.shownYaw + Math.atan2(Math.sin(this.euler.y - this.shownYaw), Math.cos(this.euler.y - this.shownYaw))
    this.pitch = clamp(this.euler.x, -limit, limit)
    this.lastAheadYaw += this.shownYaw - was
    this.lastAheadPitch += this.shownPitch - wasPitch
    this.lastRotPitch = NaN
    this.rotation.setFromEuler(this.euler.set(this.shownPitch, this.shownYaw, this.shownRoll, 'YXZ'))
    this.steady.applyQuaternion(rot)
    this.velocity.applyQuaternion(rot)
    if (Number.isFinite(this.pivotY)) this.pivotY = this.direction.set(this.previousPosition.x, this.pivotY, this.previousPosition.z).applyMatrix4(turn).y
    this.previousPosition.applyMatrix4(turn)
    this.pivot.applyMatrix4(turn)
    this.desired.applyMatrix4(turn)
    camera.position.applyMatrix4(turn)
    camera.quaternion.premultiply(rot)
    if (this.blend) {
      this.blend.from.applyMatrix4(turn); this.blend.turn.premultiply(rot)
      if (this.blend.own) { this.blend.own.position.applyMatrix4(turn); this.blend.own.turn.premultiply(rot) }
    }
    if (this.seatOwn.live) { this.seatOwn.position.applyMatrix4(turn); this.seatOwn.turn.premultiply(rot) }
    const vehicle = this.vehicle?.object === this.target ? this.vehicle : null
    this.lastTeleportVehicle = vehicle
    this.lastTeleportSeq = vehicle?.teleportSeq ?? 0
    this.passing = Boolean(exit)
    this.seatHeld = Boolean(exit) && this.seatWeight > 0.5
    // A frame drawn from before an earlier carry cannot also be drawn from before this one.
    if (this.passThrough) this.endPass(false)
    if (exit) {
      this.passPoint.set(exit.p[0], exit.p[1], exit.p[2])
      this.passNormal.set(exit.n[0], exit.n[1], exit.n[2])
      this.passingSince = this.elapsed
      if (through) {
        this.passThrough = true
        this.passRadius = exit.r ?? Infinity
        this.passTurn.copy(turn)
        this.passBack.copy(turn).invert()
        this.passBackTurn.setFromRotationMatrix(this.passBack)
      }
    }
  }

  /**
   * While the frame is drawn from before the last carry (`carry` with `through`): the move
   * from the world as it now is to the world that frame shows. Null on every other frame.
   */
  get drawnBefore(): THREE.Matrix4 | null { return this.drawnFromBefore ? this.passBack : null }

  /**
   * The opening a frame is being drawn through has closed, or its far side cannot be drawn:
   * the frame goes to the far side at once. Nothing happens on any other frame.
   */
  cutPass(): void { if (this.passThrough) this.endPass(false) }

  private endPass(whole: boolean): void {
    this.passThrough = false
    this.drawnFromBefore = false
    this.passed?.(this.passTurn, whole)
  }

  /** Keep the chase view's own pose before the drawn one is shaped, once a frame. */
  private keepOwn(): void {
    const own = this.seatOwn, camera = this.game.camera
    if (own.live) return
    own.position.copy(camera.position); own.turn.copy(camera.quaternion); own.fov = camera.fov; own.near = camera.near; own.live = true
  }

  /** Everything laid over the chase view's own pose for the frame about to be drawn. */
  private shapeDrawn(dt: number): void {
    this.seatOwn.live = false
    // Round behind first, then in from there: the seat is entered looking the way the vehicle goes.
    this.easeToTrail(dt)
    this.easeToSeat(dt)
    this.drawBefore()
  }

  /**
   * Swing round to straight behind the vehicle ahead of a crossing, and back out after it (#1075).
   * `seconds` is the time until the vehicle passes through an opening on its present path, given
   * afresh each frame, or null when none is ahead. A lens straight behind the vehicle follows it
   * through the opening it went through; one off its shoulder would pass beside it. The view is
   * turned about the vehicle, so the vehicle stays where it was on screen. It keeps its height and
   * distance, begins `camera.seatEase` seconds ahead, stays behind while a frame is still drawn
   * from before a carry, and eases back to where the player had it. Orbit view only.
   */
  trail(seconds: number | null): void {
    this.trailDue = seconds !== null && Number.isFinite(seconds) ? Math.max(0, seconds) : null
  }

  private easeToTrail(dt: number): void {
    if (this.held) return
    const camera = this.game.camera, target = this.target
    const vehicle = target && this.vehicle?.object === target ? this.vehicle : null
    const lead = camSeatEase.value
    const able = vehicle !== null && lead > 0 && !this.cinematic && !this.scopeHeld && normalizeCameraMode(camMode.value) === CAMERA_MODE.orbit
    const wanted = !able ? 0 : this.passThrough ? 1 : this.trailDue !== null ? clamp(1 - this.trailDue / lead, 0, 1) : 0
    if (!able) this.trailWeight = 0
    else if (wanted > this.trailWeight) this.trailWeight = Math.min(wanted, this.trailWeight + 2 * dt / lead)
    else this.trailWeight = Math.max(wanted, this.trailWeight - dt / lead)
    if (!(this.trailWeight > 0) || !target) return
    // The way it is going over the ground; at a crawl its nose says so better than its velocity.
    let fx = this.steady.x, fz = this.steady.z
    if (fx * fx + fz * fz < 1) {
      const q = target.quaternion
      const nx = -2 * (q.x * q.z + q.w * q.y), nz = -(1 - 2 * (q.x * q.x + q.y * q.y))
      const back = fx * nx + fz * nz < -0.04 ? -1 : 1
      fx = nx * back; fz = nz * back
    }
    const ox = camera.position.x - target.position.x, oz = camera.position.z - target.position.z
    if (fx * fx + fz * fz < 1e-6 || ox * ox + oz * oz < 0.25) return
    const off = Math.atan2(-fx, -fz) - Math.atan2(ox, oz)
    const w = this.trailWeight * this.trailWeight * (3 - 2 * this.trailWeight)
    const angle = Math.atan2(Math.sin(off), Math.cos(off)) * w
    if (Math.abs(angle) < 1e-5) return
    this.keepOwn()
    this.trailTurn.setFromAxisAngle(this.trailAxis, angle)
    camera.position.sub(target.position).applyQuaternion(this.trailTurn).add(target.position)
    camera.quaternion.premultiply(this.trailTurn)
  }

  /** After a carry with `through`: draw this frame from before the carry while the lens has yet to come out. */
  private drawBefore(): void {
    this.drawnFromBefore = false
    if (!this.passThrough) return
    const camera = this.game.camera, p = this.passPoint, n = this.passNormal, c = camera.position
    const depth = (c.x - p.x) * n.x + (c.y - p.y) * n.y + (c.z - p.z) * n.z
    if (!this.passing || this.held || this.cinematic) { this.endPass(false); return }
    // Out past the plane: this frame is drawn from where the lens is, and the picture is whole across it.
    if (depth >= 0) { this.endPass(true); return }
    const target = this.target
    if (target) {
      const t = target.position
      const ahead = (t.x - p.x) * n.x + (t.y - p.y) * n.y + (t.z - p.z) * n.z
      if (ahead > 0) {
        // Where the lens's line to the vehicle meets the plane: inside the opening, or it is not seeing the far side.
        const k = -depth / (ahead - depth)
        const x = c.x + (t.x - c.x) * k - p.x, y = c.y + (t.y - c.y) * k - p.y, z = c.z + (t.z - c.z) * k - p.z
        if (x * x + y * y + z * z > this.passRadius * this.passRadius) { this.endPass(false); return }
      }
    }
    this.keepOwn()
    camera.position.applyMatrix4(this.passBack)
    camera.quaternion.premultiply(this.passBackTurn)
    this.drawnFromBefore = true
  }

  /** The planet's radius as the camera arm is laid over it, or Infinity where the arm is straight. */
  private armRadius(): number {
    const mode = normalizeCameraMode(camMode.value)
    return rigidCurve.value && (mode === CAMERA_MODE.orbit || mode === CAMERA_MODE.ride) ? curveRadius(this.terrain.size, curveParam.value) : Infinity
  }

  /**
   * Hold the camera still in its vehicle's own frame, with every smoothing state kept (#993: the
   * vehicle stands while a world loads round it, and frames are still drawn). While held the
   * camera follows the vehicle rigidly, whatever moves it, and no time passes for its springs.
   * `carry` may be called while held. Letting go resumes from the kept state with no catching up;
   * letting go without a carry is safe, and `snapBehind` after it starts afresh.
   *
   * The lens is kept with the planet's curve taken out and put back each held frame, because
   * that allowance depends on height above the sea: a vehicle whose ground is swapped for
   * ground at another height (#993) keeps its size on screen.
   */
  hold(on: boolean): void {
    if (this.held === on) return
    this.held = on
    const target = this.target
    if (!on || !target) return
    const camera = this.game.camera
    this.heldTurn.copy(target.quaternion).invert()
    this.heldAt.copy(camera.position)
    unplaceCurvedCamera(target.position, this.heldAt, this.armRadius())
    this.heldAt.sub(target.position).applyQuaternion(this.heldTurn)
    this.heldTurn.multiply(camera.quaternion)
  }

  /**
   * Ease into the driver's seat ahead of a crossing, and back out after it (#1075, #993).
   * `seconds` is the time until the vehicle passes through an opening on its present path
   * (portalMath.predictCrossing), given afresh each frame, or null when no crossing is ahead. The
   * view begins to move `camera.seatEase` seconds before the crossing, is in the seat as the
   * vehicle goes through, and eases back to the chase view over the same time once this is null
   * again. It never moves faster than that, so a crossing that appears late or is called off
   * does not snap the view. Only the pose that is drawn is shaped: the chase view's own state
   * carries on underneath, as under a cinematic blend. Nothing happens in ride, stationary or
   * roam view, or while the view is held.
   */
  approach(seconds: number | null): void {
    this.seatDue = seconds !== null && Number.isFinite(seconds) ? Math.max(0, seconds) : null
  }

  /**
   * The vehicle is about to be carried through an opening (#1075, and #993's arch): `seconds`
   * until it is, on its present path, given afresh each frame, or null when none is ahead.
   * Whatever the view, the arm then stops reading the rock that lies past the opening as rock it
   * is about to swing into (rockAhead): the vehicle will not be there, it will be on the far
   * side. Without this an opening in a rock face drew the camera in to a couple of metres on the
   * way in at speed and let it out again on the far side.
   */
  crossingAhead(seconds: number | null): void {
    this.crossDue = seconds !== null && Number.isFinite(seconds) ? Math.max(0, seconds) : null
  }

  private easeToSeat(dt: number): void {
    const own = this.seatOwn
    if (this.held) return
    this.seatShown = 100
    const camera = this.game.camera, target = this.target
    const vehicle = target && this.vehicle?.object === target ? this.vehicle : null
    const lead = camSeatEase.value
    const able = vehicle !== null && lead > 0 && !this.cinematic && !this.scopeHeld && normalizeCameraMode(camMode.value) === CAMERA_MODE.orbit
    const wanted = able && this.seatDue !== null ? clamp(1 - this.seatDue / lead, 0, 1) : 0
    const was = this.seatDueWas
    this.seatDueWas = this.seatDue
    if (!able) this.seatWeight = 0
    // The crossing fell between the last frame and this one. The ease turns round at the crossing
    // itself, not at the frame before it: the view was `was` seconds short of the seat then, and
    // is that much less than a frame past it now. Turning at the frame would be a small bounce.
    else if (this.seatDue === null && was !== null && was < SEAT_TURN_SECONDS && this.seatWeight >= 1 - was / lead - 1e-3) {
      this.seatWeight = clamp(1 - Math.max(0, dt - was) / lead, 0, 1)
    } else if (wanted > this.seatWeight) this.seatWeight = Math.min(wanted, this.seatWeight + 2 * dt / lead)
    else this.seatWeight = Math.max(wanted, this.seatWeight - dt / lead)
    if (!able) this.seatHeld = false
    if (!(this.seatWeight > 0 || this.seatHeld) || !target || !vehicle) return
    const ride = vehicle.ridePosition ?? vehicle.ridePos
    if (ride) ride.getWorldPosition(this.seatAt)
    else this.seatAt.set(0, camRideHeight.value, 0).applyQuaternion(target.quaternion).add(target.position)
    const w = Math.max(this.seatWeight * this.seatWeight * (3 - 2 * this.seatWeight), this.seatFloor())
    if (!(w > 0)) return
    this.keepOwn()
    camera.position.lerp(this.seatAt, w)
    this.seatShown = shownOnTheWayIn(camera.position.distanceTo(this.seatAt), Math.max(1.2, vehicle.hullPlanRadius?.() ?? 0), rideVehicleVisibility.value)
    camera.fov = THREE.MathUtils.lerp(own.fov, camRideFov.value, w)
    camera.near = THREE.MathUtils.lerp(own.near, 0.1, w)
    camera.updateProjectionMatrix()
  }

  /**
   * How far into the seat the lens must stay after a crossing taken from it, 0 to 1. The chase view
   * is still behind the opening the vehicle came out of, and easing straight back to it would take
   * the lens back in. It stands just out of the opening instead, while the vehicle drives on ahead,
   * until the chase view itself is out. Not for ever, if the vehicle stops in the doorway.
   */
  private seatFloor(): number {
    if (!this.seatHeld) return 0
    const p = this.passPoint, n = this.passNormal, c = this.game.camera.position, s = this.seatAt
    const chase = (c.x - p.x) * n.x + (c.y - p.y) * n.y + (c.z - p.z) * n.z
    const seat = (s.x - p.x) * n.x + (s.y - p.y) * n.y + (s.z - p.z) * n.z
    const left = 1 - clamp((this.elapsed - this.passingSince - SEAT_HOLD_SECONDS) / 1.5, 0, 1)
    if (chase >= SEAT_OUT || !(left > 0)) { this.seatHeld = false; return 0 }
    return seat <= SEAT_OUT ? left : clamp((SEAT_OUT - chase) / (seat - chase), 0, 1) * left
  }

  /** True while the lens has not yet come out past the plane its vehicle was carried out of. */
  private lensPassing(): boolean {
    if (!this.passing) return false
    // While the frame is drawn from before the carry, until the drawn lens itself is out (drawBefore).
    if (this.passThrough) return true
    const d = this.desired, p = this.passPoint, n = this.passNormal
    const behind = (d.x - p.x) * n.x + (d.y - p.y) * n.y + (d.z - p.z) * n.z < 0
    if (!behind || this.elapsed - this.passingSince > PASSING_SECONDS) this.passing = false
    return this.passing
  }

  /** Snap camera orientation immediately behind a new target rotation (e.g. short portal transit, #37). */
  snapBehind(rotation?: THREE.Quaternion): void {
    const q = rotation ?? this.target?.quaternion
    if (!q || !Number.isFinite(q.x + q.y + q.z + q.w)) return
    this.direction.set(-2 * (q.x * q.z + q.w * q.y), -2 * (q.y * q.z - q.w * q.x), -(1 - 2 * (q.x * q.x + q.y * q.y)))
    this.yaw = Math.atan2(-this.direction.x, -this.direction.z)
    this.pitch = 0
    this.shownYaw = this.yaw
    this.shownPitch = 0
    this.shownRoll = 0
    this.lastRotPitch = NaN
    this.rotation.setFromEuler(this.euler.set(0, this.yaw, 0, 'YXZ'))
    const vehicle = this.vehicle?.object === this.target ? this.vehicle : null
    const lv = vehicle?.body?.isValid?.() ? vehicle.body.linvel() : null
    if (lv && Number.isFinite(lv.x + lv.y + lv.z)) this.steady.set(lv.x, lv.y, lv.z)
    else this.steady.set(0, 0, 0)
    this.pivotY = NaN
    this.lift = 0
    this.arm = 1
    this.armRate[0] = 0
    this.backingFor = 0
    this.narrowHoldTime = 0
    this.turn[0] = this.turn[1] = 0
    this.lastAheadYaw = this.shownYaw
    this.lastAheadPitch = this.shownPitch
    this.yawRate = 0
    this.pitchRate = 0
    this.lastManual = -Infinity
    this.blend = null
    this.passing = false
    if (this.passThrough) this.endPass(false)
    if (this.directed) { this.directed = false; this.cinematic = null }
    this.snapped = true
    this.lastTeleportVehicle = vehicle
    this.lastTeleportSeq = vehicle?.teleportSeq ?? 0
    if (this.target) this.previousPosition.copy(this.target.position)
  }

  /** Turn the view by pointer travel in CSS px, at the mouse sensitivity; auto-follow resumes after camera.autoDelay. */
  look(dx: number, dy: number): void {
    if (this.game.input.suspended || this.game.input.typing || !Number.isFinite(dx) || !Number.isFinite(dy)) return
    if (this.director.active) this.yieldDirector(true)
    const sensitivity = camSensitivity.value * (normalizeCameraMode(camMode.value) === CAMERA_MODE.ride ? 1 / Math.max(1, opticalZoom(this.game.camera.fov) * 0.7) : this.scopeHeld ? 0.75 / 4 : 1) * Math.PI / 180 * 0.1
    this.yaw -= dx * sensitivity; this.pitch = clamp(this.pitch - dy * sensitivity, -Math.PI * 0.49, Math.PI * 0.49)
    this.lastManual = this.elapsed
  }

  private pausedFramingActive = false

  /** Seed paused orbit state directly from the live camera pose so the first framing pixel never jumps. */
  private ensurePausedOrbitSeed(): boolean {
    const target = this.target
    if (!target) return false
    if (this.directed || this.cinematic) {
      this.yieldDirector(true)
      this.cinematic = null
      this.blend = null
    }
    if (!this.pausedFramingActive) {
      this.pausedFramingActive = true
      const camera = this.game.camera
      const vehicle = this.vehicle?.object === target ? this.vehicle : null
      const [near, far] = zoomLimits(vehicle?.kind)
      const wantedOffset = Math.max(vehicle?.camOffset ?? camOffset.value, vehicle?.zorb?.radius ?? 0)
      if (!Number.isFinite(this.offset)) this.offset = wantedOffset
      const wantedAimClear = vehicleAimClearance(vehicle)
      if (!Number.isFinite(this.aimClear)) this.aimClear = wantedAimClear
      if (!Number.isFinite(this.pivotY)) this.pivotY = target.position.y
      this.euler.setFromQuaternion(camera.quaternion, 'YXZ')
      this.yaw = this.shownYaw = this.euler.y
      this.pitch = this.shownPitch = clamp(this.euler.x, -Math.PI * 0.49, Math.PI * 0.49)
      this.shownRoll = 0
      this.turn[0] = this.turn[1] = 0
      this.lastManual = this.elapsed
      const mode = normalizeCameraMode(camMode.value)
      if (mode === CAMERA_MODE.ride || this.scopeHeld) {
        // Leaving cockpit/scope to frame a paused photo reveals the vehicle cleanly.
        this.restoreVisibility()
        this.distance = clamp(camDistance.value, near, far)
      } else {
        const liveDist = camera.position.distanceTo(target.position) - this.offset
        this.distance = clamp(Number.isFinite(liveDist) && liveDist > 0.5 ? liveDist : camDistance.value, near, far)
      }
      this.arm = 1
      this.lift = 0
    }
    return true
  }

  private readonly lensAnchor = new THREE.Vector3()
  private readonly aheadRotation = new THREE.Quaternion()
  private readonly aheadEuler = new THREE.Euler(0, 0, 0, 'YXZ')
  private readonly rockPivot = new THREE.Vector3()
  private readonly rockLens = new THREE.Vector3()
  private readonly rockOut = new THREE.Vector3()
  /** Last frame's look-ahead share, swept share and whether the sweep hit, then whether the hold moved the lens: for traces. */
  readonly rockTrace = [1, 1, 0, 0]
  /** Rate of the arm's rock pull-in spring, share of the arm per second. */
  private readonly armRate = [0]
  private lastAheadYaw = NaN
  private lastAheadPitch = NaN
  private yawRate = 0
  private pitchRate = 0
  /**
   * Issue 713. The shortest share of the arm that stays clear of rock over the next
   * `camRockAnticipation` seconds, from the orbit's yaw and pitch rates and the vehicle's travel,
   * sampled at ROCK_AHEAD_SAMPLES even steps over that time. 1 when nothing is in the way.
   */
  private rockAhead(dt: number, distance: number, vehicle: CameraVehicle | null): number {
    const world = this.game.world
    const look = Math.max(0, camRockAnticipation.value)
    if (Number.isFinite(this.lastAheadYaw) && dt > 1e-4) {
      let dy = this.shownYaw - this.lastAheadYaw
      dy -= Math.round(dy / (Math.PI * 2)) * Math.PI * 2
      const k = ease(dt, 12)
      this.yawRate += (dy / dt - this.yawRate) * k
      this.pitchRate += ((this.shownPitch - this.lastAheadPitch) / dt - this.pitchRate) * k
    }
    this.lastAheadYaw = this.shownYaw; this.lastAheadPitch = this.shownPitch
    if (!world || !(look > 0)) return 1
    const turning = Math.abs(this.yawRate) + Math.abs(this.pitchRate) > 0.05
    const moving = this.steady.lengthSq() > 0.25
    if (!turning && !moving) return 1
    const radius = Math.min(0.35, Math.max(0.18, camClearance.value * 0.35)) + Math.max(0, camRockLookahead.value)
    let least = 1
    for (let i = 1; i <= ROCK_AHEAD_SAMPLES; i++) {
      const t = look * i / ROCK_AHEAD_SAMPLES
      const pitch = clamp(this.shownPitch + this.pitchRate * t, -Math.PI * 0.49, Math.PI * 0.49)
      this.aheadRotation.setFromEuler(this.aheadEuler.set(pitch, this.shownYaw + this.yawRate * t, this.shownRoll))
      this.rockPivot.copy(this.pivot).addScaledVector(this.steady, t)
      this.rockLens.set(0, 0, distance).applyQuaternion(this.aheadRotation).add(this.rockPivot)
      this.rockLens.y += this.lift
      const full = this.rockPivot.distanceTo(this.rockLens)
      if (full > 1e-3 && clipCameraAgainstWorld(world, this.rockPivot, this.rockLens, radius, this.rockOut, vehicle?.body, NOT_HEIGHTFIELD)) {
        least = Math.min(least, this.rockOut.distanceTo(this.rockPivot) / full)
      }
    }
    return least
  }
  private readonly lensPivot = new THREE.Vector3()
  private readonly lensHold: LensHold = { moved: false, near: 0.5 }
  /**
   * Issue 713: keep the placed lens, and its near plane, in open space. Last step of every
   * third-person pose, after all lifts. A lens drawn in here also shortens the arm, which
   * then lets out at its usual pace once the rock is passed.
   */
  private holdLens(target: THREE.Object3D, vehicle: CameraVehicle | null, passThin = false): void {
    const world = this.game.world, camera = this.game.camera
    if (!world) return
    // The vehicle's middle: open space by definition (its own body is excluded from the sweep).
    this.lensAnchor.copy(target.position)
    this.lensAnchor.y += 0.3
    const hold = holdLensInOpen(world, this.lensAnchor, this.pivot, camera.position, camera.near, camera.fov, camera.aspect, vehicle?.body, this.lensHold, this.lensPivot, passThin)
    camera.near = hold.near
    this.rockTrace[3] = hold.moved ? 1 : 0
    if (hold.moved) {
      const full = this.pivot.distanceTo(this.desired)
      if (full > 1e-3) this.arm = Math.min(this.arm, camera.position.distanceTo(this.pivot) / full)
    }
  }

  /** Apply the current paused orbit yaw, pitch, and distance to the live camera with ground clearance (#487). */
  private applyPausedOrbitPose(): void {
    const target = this.target
    if (!target) return
    const camera = this.game.camera
    const vehicle = this.vehicle?.object === target ? this.vehicle : null
    const subLava = Boolean(vehicle?.subLavaCamera)
    const distance = this.offset + this.distance
    this.shownYaw = this.yaw
    this.shownPitch = this.pitch
    this.shownRoll = 0
    this.lastRotYaw = this.yaw
    this.lastRotPitch = this.pitch
    this.lastRotRoll = 0
    this.rotation.setFromEuler(this.euler.set(this.pitch, this.yaw, 0, 'YXZ'))
    const unified = camUnifiedOrbit.value > 0
    const aimClear = unified
      ? unifiedAimClearance(vehicle, distance, camFov.value, this.pitch)
      : (Number.isFinite(this.aimClear) ? this.aimClear : vehicleAimClearance(vehicle))
    if (aimClear > 0) {
      const lift = Math.max(distance * camHeight.value, aimClear)
      const up = this.camUpScratch.set(0, 1, 0).applyQuaternion(this.rotation)
      this.pivot.set(target.position.x + up.x * lift, this.pivotY + up.y * lift, target.position.z + up.z * lift)
    } else {
      this.pivot.set(target.position.x, this.pivotY + distance * camHeight.value, target.position.z)
    }
    this.desired.set(0, 0, distance).applyQuaternion(this.rotation).add(this.pivot)
    const armRadius = rigidCurve.value ? curveRadius(this.terrain.size, curveParam.value) : Infinity
    placeCurvedCamera(target.position, this.desired, armRadius)
    const clearance = camClearance.value
    const allowUnderwater = allowsUnderwaterLens(this.terrain, target.position, vehicle)
    const wantedLift = unified
      ? smartArmLift(this.terrain, this.game.world, this.pivot, this.desired, clearance, camMaxArmLift.value, 0.2, subLava, vehicle?.body, allowUnderwater)
      : armLift(this.terrain, this.pivot, this.desired, clearance, 10, 0.2, subLava, false, allowUnderwater)
    this.lift = wantedLift
    this.desired.y += this.lift
    camera.position.copy(constrainCamera(this.terrain, this.pivot, this.desired, clearance, 0.2, this.constrained, subLava, allowUnderwater))
    if (clipCameraAgainstWorld(this.game.world, this.pivot, camera.position, 0.35, this.worldClipOut, vehicle?.body)) {
      camera.position.copy(this.worldClipOut)
    }
    const full = this.pivot.distanceTo(this.desired)
    this.arm = full > 1e-3 ? Math.min(1, camera.position.distanceTo(this.pivot) / full) : 1
    camera.position.lerpVectors(this.pivot, this.desired, this.arm)
    const floor = ringHeight(this.terrain, camera.position.x, camera.position.z, 1.2, subLava, unified ? camera.position.y : undefined, allowUnderwater) + clearance
    if (camera.position.y < floor) {
      const pauseLiftBudget = Math.min(10, camMaxArmLift.value + Math.max(0, this.pivot.y - this.desired.y))
      this.lift = unified ? Math.min(pauseLiftBudget, this.lift + floor - camera.position.y) : this.lift + floor - camera.position.y
      camera.position.y = floor
      if (clipCameraAgainstWorld(this.game.world, this.pivot, camera.position, 0.35, this.worldClipOut, vehicle?.body)) {
        camera.position.copy(this.worldClipOut)
      }
    }
    camera.quaternion.copy(this.rotation)
    if (Number.isFinite(armRadius)) {
      const dx = target.position.x - camera.position.x, dz = target.position.z - camera.position.z
      const arcSq = dx * dx + dz * dz
      if (arcSq > 0) {
        const arc = Math.sqrt(arcSq)
        camera.quaternion.premultiply(this.armTilt.setFromAxisAngle(
          this.direction.set(dz / arc, 0, -dx / arc), arc / armRadius))
      }
    }
    camera.fov = camFov.value
    camera.near = Math.min(0.5, clearance / 2)
    if (camRockHold.value > 0) this.holdLens(target, vehicle)
    if (camera.fov !== this.lastProjFov || camera.near !== this.lastProjNear || camera.far !== this.lastProjFar || camera.aspect !== this.lastProjAspect) {
      this.lastProjFov = camera.fov; this.lastProjNear = camera.near; this.lastProjFar = camera.far; this.lastProjAspect = camera.aspect
      camera.updateProjectionMatrix()
    }
    this.lastManual = this.elapsed
  }

  /** Orbit the paused camera around the frozen vehicle by CSS px without advancing simulation (#487). */
  orbitWhilePaused(dx: number, dy: number): boolean {
    if (!Number.isFinite(dx) || !Number.isFinite(dy) || (dx === 0 && dy === 0)) return false
    if (!this.ensurePausedOrbitSeed()) return false
    const sensitivity = camSensitivity.value * Math.PI / 180 * 0.1
    this.yaw -= dx * sensitivity
    this.pitch = clamp(this.pitch - dy * sensitivity, -Math.PI * 0.49, Math.PI * 0.49)
    this.applyPausedOrbitPose()
    return true
  }

  /** Zoom the paused camera in/out within vehicle limits without advancing simulation (#487). */
  zoomWhilePaused(deltaY: number, deltaMode = 0, source: 'wheel' | 'pinch' = 'wheel'): boolean {
    if (!Number.isFinite(deltaY) || deltaY === 0) return false
    if (!this.ensurePausedOrbitSeed()) return false
    const [near, far] = zoomLimits(this.vehicle?.kind)
    const step = camZoomSpeed.value * (source === 'pinch' ? 1.2 : 1)
    const next = clamp(this.distance + cameraWheelNotches(deltaY, deltaMode) * step, near, far)
    if (Math.abs(next - this.distance) < 1e-5) return false
    this.distance = next
    params.set(camDistance.def.id, next)
    this.applyPausedOrbitPose()
    return true
  }

  /**
   * Proportional wheel input (and a touch pinch, as wheel pixels), preserving scope and roam
   * units and parameter ranges. The chase and orbit distance stops at the vehicle's limits
   * (zoomLimits) and is remembered (rememberSettings).
   */
  zoom(deltaY: number, deltaMode = 0, source: 'wheel' | 'pinch' = 'wheel'): void {
    if (this.director.active) this.yieldDirector(true)
    const mode = normalizeCameraMode(camMode.value)
    const param = this.scopeHeld ? camScope : mode === CAMERA_MODE.ride ? camRideFov : mode === CAMERA_MODE.roam ? camRoamSpeed : camDistance
    if (param === camRideFov) {
      const octaves = -cameraWheelNotches(deltaY, deltaMode) / 8
      params.set(param.def.id, opticalFov(opticalZoom(param.value) * 2 ** octaves))
      return
    }
    const scopeStep = source === 'pinch' ? -0.25 : 0.25
    const step = this.scopeHeld ? scopeStep : param === camRoamSpeed ? 1 : camZoomSpeed.value
    let next = param.value + cameraWheelNotches(deltaY, deltaMode) * step
    if (param === camDistance) {
      const [near, far] = zoomLimits(this.vehicle?.kind)
      // A notch never crosses a limit; a distance already outside them (the panel's slider) only comes back toward them.
      next = clamp(next, Math.min(near, param.value), Math.max(far, param.value))
    }
    params.set(param.def.id, next)
  }

  /** Chooses shots while the vehicle drives itself. Started and stopped by Daydream's event. */
  readonly director = new CameraDirector()
  /** Optional detached live photo camera (#597): composes freely while the world keeps moving. */
  readonly livePhoto = new LivePhotoCamera()
  get livePhotoActive(): boolean { return this.livePhoto.active }

  /** Enter detached Live Photo Camera seeded from the current live or paused camera pose (#597). */
  enterLivePhoto(): boolean {
    if (!this.target) return false
    if (this.directed || this.cinematic) {
      this.yieldDirector(true)
      this.cinematic = null
      this.blend = null
    }
    this.pausedFramingActive = false
    // Reveal the player's own vehicle if entered from Ride camera so they can photograph it.
    this.restoreVisibility()
    this.livePhoto.enter(this.game.camera, this.terrain, camClearance.value)
    this.livePhoto.applyTo(this.game.camera, camClearance.value)
    return true
  }

  /** Exit detached Live Photo Camera and ease back to the active camera mode without moving the vehicle (#597). */
  exitLivePhoto(blendSeconds = 0.35): boolean {
    if (!this.livePhoto.active) return false
    const camera = this.game.camera
    const mode = normalizeCameraMode(camMode.value)
    this.livePhoto.exit()
    const easeLen = mode === CAMERA_MODE.ride ? 0 : Math.max(0, blendSeconds)
    this.blend = easeLen > 0
      ? { from: camera.position.clone(), turn: camera.quaternion.clone(), fov: camera.fov, time: 0, length: easeLen, own: null }
      : null
    this.lastManual = -Infinity
    return true
  }

  setLivePhotoAxes(axes: LivePhotoAxes): void { this.livePhoto.setAxes(axes) }
  livePhotoLook(dx: number, dy: number): boolean { return this.livePhoto.look(dx, dy, camSensitivity.value) }
  livePhotoPan(dx: number, dy: number): boolean { return this.livePhoto.pan(dx, dy, this.terrain, camClearance.value, this.game.world) }
  livePhotoDolly(deltaY: number, deltaMode = 0, source: 'wheel' | 'pinch' = 'wheel'): boolean {
    return this.livePhoto.dolly(deltaY, deltaMode, source, this.terrain, camClearance.value, this.game.world)
  }
  /** True while the current cinematic pose is the director's, not the attract mode's. */
  private directed = false
  /** Elapsed time until which CameraDirector holds off after manual scenic orbit/zoom in Daydream. */
  private directorHoldUntil = -Infinity
  private readonly bend = { x: 0, y: 0, z: 0 }
  private readonly lookAt = new THREE.Vector3()
  private readonly shotPosition = new THREE.Vector3()
  private readonly shotTarget = new THREE.Vector3()

  /**
   * Seamlessly yield CameraDirector to player camera control during Daydream: seeds yaw/pitch
   * and arm distance directly from the live camera pose so interrupting orbit/flyby/crane/low
   * has zero visual jump, and holds off further director cuts for DAYDREAM_ORBIT_HOLD_SECONDS.
   */
  private yieldDirector(preservePose = true): void {
    this.directorHoldUntil = this.elapsed + DAYDREAM_ORBIT_HOLD_SECONDS
    if (!this.directed) return
    this.directed = false
    this.cinematic = null
    this.blend = null
    const camera = this.game.camera
    const target = this.target
    if (preservePose) {
      this.euler.setFromQuaternion(camera.quaternion, 'YXZ')
      this.yaw = this.shownYaw = this.euler.y
      this.pitch = this.shownPitch = clamp(this.euler.x, -Math.PI * 0.49, Math.PI * 0.49)
      this.shownRoll = 0
      this.lastRotPitch = NaN
      this.turn[0] = this.turn[1] = 0
      this.lastManual = this.elapsed
      if (target) {
        this.previousTarget = target
        this.previousPosition.copy(target.position)
        this.pivotY = target.position.y
        const [near, far] = zoomLimits(this.vehicle?.kind)
        const baseOffset = Number.isFinite(this.offset) ? this.offset : (this.vehicle?.camOffset ?? camOffset.value)
        this.distance = clamp(camera.position.distanceTo(target.position) - baseOffset, near, far)
      }
    } else if (target) {
      this.previousTarget = target
      this.previousPosition.copy(target.position)
      this.pivotY = target.position.y
    }
  }

  private direct(dt: number): void {
    const vehicle = this.vehicle
    const mode = normalizeCameraMode(camMode.value)
    const scenicOrbit = mode === CAMERA_MODE.orbit && !this.scopeHeld
    // Never let CameraDirector override non-orbit modes (Ride, Stationary, Roam) or Scope.
    if (this.director.active && !scenicOrbit) {
      if (this.directed) this.yieldDirector(mode !== CAMERA_MODE.ride)
      return
    }
    // Respect manual scenic orbit/zoom hold before gently resuming director shots in Orbit mode.
    if (this.director.active && this.elapsed < this.directorHoldUntil) return
    // A pose set from outside (the descent into a world, the lobby's tour) outranks the
    // director: it takes none of those frames and starts no shot under them.
    const free = !this.cinematic || this.directed
    const safeDt = Number.isFinite(dt) ? clamp(dt, 0, 0.25) : 0
    const wanted = free && this.director.active && camDaydreamShots.value && vehicle?.body.isValid()
      && this.director.update(safeDt, vehicle.object.position, vehicle.body.linvel(), this.terrain, this.shotPosition, this.shotTarget)
    if (wanted) { this.writeCinematicPose(this.shotPosition, this.shotTarget); this.directed = true }
    else if (this.directed) {
      this.directed = false
      // Between its own shots the director cuts back to the chase view, as a film does. When
      // it stops because the player took the controls, the view is theirs again and must not
      // jump: ease from the shot into the chase pose.
      this.clearCinematicPose(this.director.active ? 0 : DIRECTOR_HANDBACK_SECONDS)
    }
  }

  setVehicle(vehicle: CameraVehicle | null): void {
    this.restoreVisibility()
    this.vehicle = vehicle
    this.target = vehicle?.object ?? null
    this.rideLook = vehicle ? this.rideLookFor(vehicle.object) : undefined
    if (vehicle) this.rideLook?.select(vehicle)
    this.ridePreference.select(vehicle?.kind)
  }

  private rideLookFor(root: THREE.Object3D): RideVehicleLook {
    let look = this.rideLooks.get(root)
    if (!look) {
      look = new RideVehicleLook()
      look.select({ object: root, colors: { accent: 0xffffff, body: 0xffffff } })
      this.rideLooks.set(root, look)
    }
    return look
  }

  /** Keep the parked look on its own root without selecting it or loading its preferences. */
  drawParkedRide(root: THREE.Object3D, draw: () => void): void {
    if (this.disposed || root === this.target) { draw(); return }
    this.rideLookFor(root).drawParked(draw)
  }

  precompileVehicleMeshes(root?: THREE.Object3D): Iterable<THREE.Mesh> {
    return root && !this.disposed ? this.rideLookFor(root).precompileMeshes() : []
  }
  precompileMeshes(): Iterable<THREE.Mesh> { return this.rideLook?.precompileMeshes() ?? [] }
  precompileQualityMeshes(): Iterable<THREE.Mesh> { return this.precompileMeshes() }

  /**
   * External pose override for cinematic shots (attract mode). While set, the camera eases
   * to this pose instead of following the vehicle; parameters and modes are left untouched.
   */
  setCinematicPose(position: THREE.Vector3, target: THREE.Vector3, fov?: number): void {
    // Whatever shot the director was on, the camera now eases from there to this pose.
    this.directed = false
    this.writeCinematicPose(position, target, fov)
  }
  private writeCinematicPose(position: THREE.Vector3, target: THREE.Vector3, fov?: number): void {
    // On a wrapping world every other vehicle is kept at its image nearest the player
    // (ProceduralTerrain.keepSeam), and the ground's colliders are centred on the player. A pose
    // asked for more than half a tile from the player is moved by whole tiles to the player's
    // copy, position, target and look together, so the framing is the same and whatever was placed
    // beside it is on screen (issue 637: the film tool parked buggies by a beach 2048 m from the
    // camera's copy). Limit: a moving pose whose path crosses half a tile from the player changes
    // copy there; the camera goes with it at once (the ground is the same), but a vehicle beside
    // that crossing can be on the other copy for the frames it takes. A shot that needs that
    // stretch should place the player near the camera.
    const size = this.terrain.wrapSize, body = this.vehicle?.body
    let ox = 0, oz = 0
    if (size && size > 0 && body?.isValid?.()) {
      const here = body.translation()
      ox = nearestImage(position.x, here.x, size) - position.x
      oz = nearestImage(position.z, here.z, size) - position.z
    }
    if (!this.cinematic) {
      this.cinematic = { position: new THREE.Vector3(), target: new THREE.Vector3(), look: target.clone() }
      this.cinematic.look.x += ox; this.cinematic.look.z += oz
    } else if (ox !== this.cinematicImage.x || oz !== this.cinematicImage.z) {
      // The pose changed copy: move what eases toward it by the same tiles, so the view cuts to
      // the identical ground instead of sweeping across the world.
      const dx = ox - this.cinematicImage.x, dz = oz - this.cinematicImage.z
      this.cinematic.look.x += dx; this.cinematic.look.z += dz
      this.game.camera.position.x += dx; this.game.camera.position.z += dz
    }
    this.cinematicImage.x = ox; this.cinematicImage.z = oz
    this.cinematic.position.set(position.x + ox, position.y, position.z + oz)
    this.cinematic.target.set(target.x + ox, target.y, target.z + oz)
    this.cinematic.fov = fov
    this.blend = null
  }
  /** The whole-tile offset the current cinematic pose was moved by to the player's copy. */
  private readonly cinematicImage = { x: 0, z: 0 }
  /**
   * Back to following the vehicle. With `blendSeconds` above 0 the view does not cut: it eases
   * from wherever the camera is (position, orientation and field of view) into the live chase
   * pose over that time, so a scripted shot can land in the follow camera without a jump
   * (the lobby's descent does). With 0, as before, the chase pose is taken at once.
   */
  clearCinematicPose(blendSeconds = 0): void {
    this.cinematic = null; this.previousTarget = null
    this.cinematicImage.x = this.cinematicImage.z = 0
    const camera = this.game.camera
    this.blend = blendSeconds > 0 ? { from: camera.position.clone(), turn: camera.quaternion.clone(), fov: camera.fov, time: 0, length: blendSeconds, own: null } : null
  }
  private cinematic: { position: THREE.Vector3; target: THREE.Vector3; look: THREE.Vector3; fov?: number } | null = null
  /**
   * A blend out of a cinematic pose: where the camera was, and the chase camera's own last
   * pose (kept apart from the blended one shown, so the chase camera's smoothing runs on its
   * own values and the blend never feeds back into it).
   */
  private blend: { from: THREE.Vector3; turn: THREE.Quaternion; fov: number; time: number; length: number; own: { position: THREE.Vector3; turn: THREE.Quaternion; fov: number } | null } | null = null

  /**
   * A scripted camera path for a filmed shot (src/core/CameraPath.ts, issue 535 / 619).
   * Loads lazily on first call; zero cost in ordinary play.
   */
  async playPath(spec: CameraPathSpec, options: { at?: number; clock?: () => number } = {}): Promise<{ duration: number; shots: number }> {
    const { CameraPathPlayer, parseCameraPath } = await import('./CameraPath')
    const parsed = parseCameraPath(spec, this.terrain)
    const at = options.at ?? this.game.time ?? 0
    if (!Number.isFinite(at)) throw new TypeError('playPath: options.at must be a finite simulation time')
    if (this.directed) this.yieldDirector(false)
    this.directed = false
    this.cinematic = null; this.blend = null
    this.path = new CameraPathPlayer(parsed, at, options.clock ?? null)
    return { duration: parsed.duration, shots: parsed.shots.length }
  }
  /** Stop a scripted path and go back to following the vehicle, easing over `blendSeconds` (0 cuts). */
  stopPath(blendSeconds = 0): void {
    if (!this.path) return
    this.path = null
    this.clearCinematicPose(blendSeconds)
  }
  /** True while a scripted path owns the camera (including holding its last pose). */
  get pathActive(): boolean { return this.path !== null }
  /** Seconds into the playing path at the last frame, or NaN. */
  pathTime = Number.NaN
  private path: CameraPathPlayer | null = null
  private readonly pathPose: CameraPose = { position: new THREE.Vector3(), target: new THREE.Vector3(), fov: 50, roll: 0 }
  /** The curve's state about this frame's camera, for the path's bend (centre x, z; inverse radius). */
  private readonly pathBend = new THREE.Vector3()
  /** Apply the scripted path's pose for this frame. False when the path has ended and handed back. */
  private applyPath(alpha: number): boolean {
    const path = this.path!
    const blend = Number.isFinite(alpha) ? clamp(alpha, 0, 1) : 1
    const own = path.clock?.()
    const time = Math.max(0, own !== undefined && Number.isFinite(own) ? own : (this.game.time ?? 0) - (1 - blend) * FIXED_DT - path.start)
    if (time > path.path.duration && path.path.end === 'release') { this.stopPath(0); this.pathTime = Number.NaN; return false }
    this.pathTime = time
    const pose = this.pathPose
    const player = this.vehicle && this.vehicle.body.isValid() ? this.vehicle : null
    if (!path.sample(time, { terrain: this.terrain, player, alpha: blend }, pose)) return true
    const camera = this.game.camera
    this.restoreVisibility()
    camera.userData.firstPerson = false
    camera.position.copy(pose.position)
    // Aim round the curve about this frame's camera so a tile wrap never swings aim to the old copy (#619).
    copyCurveState(this.pathBend)
    this.pathBend.x = pose.position.x; this.pathBend.y = pose.position.z
    curveOffsetAt(this.pathBend, pose.target.x, pose.target.y, pose.target.z, this.bend)
    camera.up.set(0, 1, 0)
    camera.lookAt(this.lookAt.set(pose.target.x + this.bend.x, pose.target.y + this.bend.y, pose.target.z + this.bend.z))
    if (pose.roll) camera.rotateZ(pose.roll * Math.PI / 180)
    if (camera.fov !== pose.fov) { camera.fov = pose.fov; camera.updateProjectionMatrix() }
    return true
  }

  /** Follow the target across the seam of a wrapping world: move everything by a whole tile. */
  shift(dx: number, dz: number): void {
    if (!Number.isFinite(dx) || !Number.isFinite(dz) || (!dx && !dz)) return
    this.path?.shift(dx, dz)
    this.previousPosition.x += dx; this.previousPosition.z += dz
    this.pivot.x += dx; this.pivot.z += dz
    this.desired.x += dx; this.desired.z += dz
    this.game.camera.position.x += dx; this.game.camera.position.z += dz
    this.passPoint.x += dx; this.passPoint.z += dz
    if (this.cinematic) {
      this.cinematic.position.x += dx; this.cinematic.position.z += dz
      this.cinematic.target.x += dx; this.cinematic.target.z += dz
      this.cinematic.look.x += dx; this.cinematic.look.z += dz
      // The pose is now that many tiles from where it was asked: the next one written lands there too.
      this.cinematicImage.x += dx; this.cinematicImage.z += dz
    }
    if (this.blend) {
      this.blend.from.x += dx; this.blend.from.z += dz
      if (this.blend.own) { this.blend.own.position.x += dx; this.blend.own.position.z += dz }
    }
    if (this.seatOwn.live) { this.seatOwn.position.x += dx; this.seatOwn.position.z += dz }
    this.director.shift(dx, dz)
    this.livePhoto.shift(dx, dz)
  }

  update(dt: number, alpha = 1): void {
    // Whose seat the lens is in, null for none: `follow` says so again each frame it is in one.
    this.game.camera.userData.seat = null
    // A scripted path (issue 535 / 619) owns the camera outright while it plays.
    if (this.path && this.applyPath(alpha)) return
    const safeDt = Number.isFinite(dt) ? clamp(dt, 0, 0.25) : 0
    const camera = this.game.camera, before = this.blend
    if (this.livePhoto.active) {
      this.elapsed += safeDt
      this.livePhoto.step(safeDt, this.terrain, camClearance.value, this.target?.position, this.game.world)
      this.livePhoto.applyTo(camera, camClearance.value)
      return
    }
    // Give the chase camera back its own last pose before it updates: from under the seat ease
    // first, then from under a blend.
    const seated = this.seatOwn
    if (seated.live) {
      camera.position.copy(seated.position); camera.quaternion.copy(seated.turn); camera.fov = seated.fov; camera.near = seated.near
      seated.live = false
      this.lastProjFov = NaN
    }
    if (before?.own) { camera.position.copy(before.own.position); camera.quaternion.copy(before.own.turn); camera.fov = before.own.fov }
    this.follow(safeDt)
    const input = this.game?.input
    const drivingView = this.target != null && this.target === this.vehicle?.object && !this.cinematic && !this.blend &&
      normalizeCameraMode(camMode.value) < CAMERA_MODE.stationary && !input?.suspended && !input?.typing
    if (input?.suspended || input?.typing) {
      this.dragging = false
      this.keys.clear()
      this.scopeHeld = false
    }
    if (!drivingView) this.lastMouseLook = -Infinity
    camera.userData.mouseLookActive = drivingView && this.elapsed - this.lastMouseLook < MOUSE_LOOK_CONTROL_SECONDS
    // Read the blend again: following can end one (a new shot) or begin one (the director
    // handing back), and a blend begun this frame must shape this frame too, or the view
    // would show the bare chase pose for one frame before easing toward it.
    const blend = this.blend
    if (!blend) { this.shapeDrawn(safeDt); return }
    if (this.cinematic) { this.blend = null; return }
    if (blend.own) {
      blend.own.position.copy(camera.position)
      blend.own.turn.copy(camera.quaternion)
      blend.own.fov = camera.fov
    } else {
      blend.own = { position: camera.position.clone(), turn: camera.quaternion.clone(), fov: camera.fov }
    }
    blend.time += safeDt
    const t = clamp(blend.time / blend.length, 0, 1), w = t * t * (3 - 2 * t)
    camera.position.lerpVectors(blend.from, blend.own.position, w)
    // A straight line between two clear points can still cut a hill: keep the floor.
    camera.position.y = Math.max(camera.position.y, surfaceHeight(this.terrain, camera.position.x, camera.position.z) + camClearance.value)
    camera.quaternion.slerpQuaternions(blend.turn, blend.own.turn, w)
    camera.fov = THREE.MathUtils.lerp(blend.fov, blend.own.fov, w); camera.updateProjectionMatrix()
    if (t >= 1) this.blend = null
    this.shapeDrawn(safeDt)
  }
  private follow(dt: number): void {
    this.pausedFramingActive = false
    dt = Number.isFinite(dt) ? clamp(dt, 0, 0.25) : 0
    // The round mapping is refreshed after this by terrain.afterCamera() (wired in main.ts),
    // so the world is bent about this frame's camera, not the last one's.
    this.direct(dt)
    if (this.cinematic) {
      const camera = this.game.camera, c = this.cinematic, k = ease(dt, 2)
      this.restoreVisibility()
      // Keep the shot above the ground even if the script asks for a point inside a hill.
      const y = Math.max(c.position.y, surfaceHeight(this.terrain, c.position.x, c.position.z) + camClearance.value + 1)
      camera.position.lerp(this.desired.set(c.position.x, y, c.position.z), k)
      camera.position.y = Math.max(camera.position.y, surfaceHeight(this.terrain, camera.position.x, camera.position.z) + camClearance.value)
      c.look.lerp(c.target, k)
      // A far subject is drawn round the curve of the planet, below and nearer than its flat
      // position: aim at where it appears. No effect on a flat world or on close shots.
      curveOffset(c.look.x, c.look.y, c.look.z, this.bend)
      camera.up.set(0, 1, 0); camera.lookAt(this.lookAt.set(c.look.x + this.bend.x, c.look.y + this.bend.y, c.look.z + this.bend.z))
      camera.fov = THREE.MathUtils.lerp(camera.fov, c.fov ?? 55, k); camera.updateProjectionMatrix()
      return
    }
    const target = this.target
    if (!target) { this.restoreVisibility(); return }
    const camera = this.game.camera, vehicle = this.vehicle?.object === target ? this.vehicle : null
    if (this.held) {
      // Rigid in the vehicle's frame; whatever moved the vehicle is taken as accounted for.
      camera.position.copy(this.heldAt).applyQuaternion(target.quaternion).add(target.position)
      placeCurvedCamera(target.position, camera.position, this.armRadius())
      camera.quaternion.copy(target.quaternion).multiply(this.heldTurn)
      this.previousTarget = target; this.previousPosition.copy(target.position)
      this.lastTeleportVehicle = vehicle; this.lastTeleportSeq = vehicle?.teleportSeq ?? 0
      return
    }
    this.elapsed += dt
    const snapped = this.snapped
    this.snapped = false
    let teleportSeqChanged = false
    if (vehicle !== this.lastTeleportVehicle) {
      this.lastTeleportVehicle = vehicle
      this.lastTeleportSeq = vehicle?.teleportSeq ?? 0
    } else if (vehicle && (vehicle.teleportSeq ?? 0) !== this.lastTeleportSeq) {
      teleportSeqChanged = true
      this.lastTeleportSeq = vehicle.teleportSeq ?? 0
    }
    const displacementSq = target.position.distanceToSquared(this.previousPosition)
    // A new target where the last one was is the same player in another vehicle (a switch puts
    // the new one exactly there, swap.ts swapPlacement): a handover. The view carries on as it
    // was, orbit and all (the owner, 25 November 2026: "The camera should instead just continue
    // to smoothly orbit. There should be no hitch."). A new target anywhere else, or the same one
    // far away (a respawn), is a teleport and starts again behind it.
    const handover = target !== this.previousTarget && this.previousTarget !== null && displacementSq <= HANDOVER_METRES * HANDOVER_METRES
    const maxNonVehDist = !vehicle && dt > 0 ? 200 * dt : Infinity
    const sameTargetTeleport = target === this.previousTarget && (displacementSq > 2500 || teleportSeqChanged)
    const reset = (target !== this.previousTarget && !handover) || displacementSq > 2500 || teleportSeqChanged || (!vehicle && dt > 0 && displacementSq > maxNonVehDist * maxNonVehDist)
    const skipHistory = reset || snapped
    if (sameTargetTeleport) this.blend = null
    this.velocity.copy(vehicle?.body.linvel() ?? this.direction.copy(target.position).sub(this.previousPosition).multiplyScalar(dt > 0 ? 1 / dt : 0))
    if (!Number.isFinite(this.velocity.x + this.velocity.y + this.velocity.z)) this.velocity.set(0, 0, 0)
    if (reset) {
      this.passing = false
      if (this.passThrough) this.endPass(false)
      const tq = target.quaternion
      this.direction.set(-2 * (tq.x * tq.z + tq.w * tq.y), -2 * (tq.y * tq.z - tq.w * tq.x), -(1 - 2 * (tq.x * tq.x + tq.y * tq.y)))
      this.yaw = Math.atan2(-this.direction.x, -this.direction.z); this.pitch = 0
      this.shownYaw = this.yaw; this.shownPitch = 0; this.shownRoll = 0; this.lastRotPitch = NaN
      this.rotation.setFromEuler(this.euler.set(0, this.yaw, 0, 'YXZ')); this.velocity.set(0, 0, 0)
      this.distance = clamp(camDistance.value, ...zoomLimits(vehicle?.kind)); this.speed = 0; this.lastManual = -Infinity
    }
    // Aim by a steadier velocity than the body's own: a wheel over a rock kicks the true one
    // about, and the view should not twitch with it. At walking pace the car's own nose is
    // a better guide than a velocity that is mostly noise.
    if (reset) {
      this.steady.copy(this.velocity); this.pivotY = NaN; this.lift = 0; this.backingFor = 0
      this.narrowHoldTime = 0; this.turn[0] = this.turn[1] = 0
      this.yawRate = 0; this.pitchRate = 0; this.armRate[0] = 0
    } else if (!this.steady.equals(this.velocity)) this.steady.lerp(this.velocity, ease(dt, 5))
    this.previousTarget = target; this.previousPosition.copy(target.position)
    const speed = this.velocity.length(), mode = normalizeCameraMode(camMode.value), first = mode === CAMERA_MODE.ride || this.scopeHeld
    camera.userData.firstPerson = first
    camera.userData.seat = first ? target : null
    const subLava = Boolean(vehicle?.subLavaCamera)
    const allowUnderwater = mode === CAMERA_MODE.roam
      ? Boolean(waterUnderwater.value)
      : allowsUnderwaterLens(this.terrain, target.position, vehicle)
    // A vehicle leaving the water (or lava for Omega, #477): how much of a breach it is in, for the pitch and the lens below.
    let breach = 0
    if (!first && mode !== CAMERA_MODE.roam && waterUnderwater.value && this.terrain.liquidHeightAt) {
      const p = target.position
      const lKind = this.terrain.liquidKindAt?.(p.x, p.z)
      if (!this.terrain.liquidKindAt || lKind === 'water' || (subLava && lKind === 'lava')) breach = breachShare(p.y, this.velocity.y, this.terrain.liquidHeightAt(p.x, p.z))
    }
    // A hovercraft's submarine mode reuses `wingsOpen`, and is not flight: followed by its nose it left the
    // sea with the camera pitched after it, 6 to 15 m under the craft (issue 456). It follows its travel, damped.
    const flight = camFlight.value && Boolean((vehicle?.wingsOpen && vehicle.kind !== 'hovercraft') || vehicle?.wingOpen || vehicle?.kind === 'jet')
    if (this.speed !== speed) this.speed = THREE.MathUtils.lerp(this.speed, speed, ease(dt, camVelocitySmoothing.value))
    // Within this vehicle's limits: a far jet distance becomes the buggy's furthest, and comes back for the jet.
    const kind = vehicle?.kind
    const nearLimit = kind === 'jet' ? 3 : kind === 'tank' ? 2.5 : 1.5
    const farLimit = camZoomFar.value + (kind === 'jet' ? 8 : kind === 'tank' ? 2 : 0)
    const targetDistance = clamp(camDistance.value, nearLimit, farLimit)
    // A zorb ball is a larger clearance: keep the camera outside it (src/vehicles/zorb.ts).
    const unified = camUnifiedOrbit.value > 0
    const wantedOffset = Math.max(vehicle?.camOffset ?? camOffset.value, vehicle?.zorb?.radius ?? 0)
    const needOffsetEase = !reset && Number.isFinite(this.offset) && this.offset !== wantedOffset
    const distEase = ease(dt, camDistanceSmoothing.value)
    if (this.distance !== targetDistance) this.distance = THREE.MathUtils.lerp(this.distance, targetDistance, distEase)
    if (needOffsetEase) this.offset = THREE.MathUtils.lerp(this.offset, wantedOffset, distEase)
    else if (reset || !Number.isFinite(this.offset)) this.offset = wantedOffset
    this.pivot.copy(target.position)
    let distance = this.offset + this.distance * (1 + (camSpeedDistance.value ? this.speed * camSpeedMultiplier.value : 0))
    const wantedAimClear = unified
      ? unifiedAimClearance(vehicle, distance, camFov.value, this.shownPitch)
      : vehicleAimClearance(vehicle)
    const needAimEase = !reset && Number.isFinite(this.aimClear) && this.aimClear !== wantedAimClear
    if (needAimEase) this.aimClear = THREE.MathUtils.lerp(this.aimClear, wantedAimClear, distEase)
    else if (reset || !Number.isFinite(this.aimClear)) this.aimClear = wantedAimClear
    if (first) {
      const ride = vehicle?.ridePosition ?? vehicle?.ridePos
      if (ride) ride.getWorldPosition(this.pivot)
      else this.pivot.add(this.direction.set(0, camRideHeight.value, 0).applyQuaternion(target.quaternion))
      distance = 0
    } else {
      // Follow the car's height through a soft spring: the body bounces on its suspension
      // several times a second and the camera should ride over that, not with it.
      if (!Number.isFinite(this.pivotY)) this.pivotY = target.position.y
      else if (this.pivotY !== target.position.y) this.pivotY = THREE.MathUtils.lerp(this.pivotY, target.position.y, ease(dt, pivotFollowRate(this.velocity.y)))
      // Never let the spring leave the car far out of frame on a big drop or climb.
      this.pivotY = clamp(this.pivotY, target.position.y - 2.5, target.position.y + 2.5)
      this.pivot.y = this.pivotY + distance * camHeight.value
    }

    // CoreCamera.cs:642-703: delay manual recentering, follow velocity above 1m/s when auto-follow is enabled.
    // In Orbit mode during Daydream, hold manual scenic orbit longer so the camera feels relaxed.
    const autoFollow = first || (mode === CAMERA_MODE.orbit && camAutoFollow.value)
    const autoDelay = this.director.active && mode === CAMERA_MODE.orbit && !first ? Math.max(camAutoDelay.value, DAYDREAM_ORBIT_HOLD_SECONDS) : camAutoDelay.value
    if (autoFollow && this.elapsed - this.lastManual > autoDelay && speed > 1 && (first || flight || this.velocity.x * this.velocity.x + this.velocity.z * this.velocity.z > 1)) {
      const tq = target.quaternion
      const fwdX = -2 * (tq.x * tq.z + tq.w * tq.y), fwdY = -2 * (tq.y * tq.z - tq.w * tq.x), fwdZ = -(1 - 2 * (tq.x * tq.x + tq.y * tq.y))
      if (first || flight) this.direction.set(fwdX, fwdY, fwdZ)
      else {
        const pace = Math.sqrt(this.steady.x * this.steady.x + this.steady.z * this.steady.z), slow = clamp(1 - (pace - 1) * 0.25, 0, 1)
        this.nose.set(fwdX, fwdY, fwdZ)
        this.direction.copy(this.steady).normalize()
        // Backing up is not a change of direction: stay behind the car and look past its
        // nose instead of swinging the whole view round for a three point turn. The weight
        // toward the nose grows smoothly as travel opposes it, so a slide or a donut (travel
        // across the nose, not against it) never makes the aim jump. Only for a short
        // while: a car that keeps reversing really is going that way.
        const against = clamp(-(this.direction.x * this.nose.x + this.direction.z * this.nose.z) * 2, 0, 1)
        this.backingFor = against > 0.5 && pace < 12 ? this.backingFor + dt : Math.max(0, this.backingFor - dt * 2)
        const hold = against * clamp(3.5 - this.backingFor, 0, 1) * clamp((12 - pace) * 0.25, 0, 1)
        const blendNose = Math.max(hold, slow * 0.6)
        if (blendNose > 0) {
          this.direction.lerp(this.nose, blendNose).normalize()
        }
      }
      const wantedYaw = Math.atan2(-this.direction.x, -this.direction.z)
      let wantedPitch: number
      if (!first && !flight) {
        // On the ground, pitch with the hill, read from the terrain along the way the car is
        // going, not from the car's vertical speed: that is mostly suspension and bumps, and
        // following it makes the horizon nod. In the air (a jump, a drop) the car's own
        // path is the only guide, so blend back to it with height.
        const p = target.position
        const uw = allowUnderwater
        const skipLiq = cameraIgnoresLiquid(this.terrain, subLava, uw)
        const pitchRefY = unified ? p.y : undefined
        const air = clamp((p.y - surfaceHeightKnown(this.terrain, p.x, p.z, skipLiq, uw, pitchRefY, subLava) - 2) * 0.25, 0, 1)
        if (air < 1) {
          const flatSq = this.direction.x * this.direction.x + this.direction.z * this.direction.z
          const invFlat = flatSq > 0 ? 1 / Math.sqrt(flatSq) : 1
          const ux = this.direction.x * invFlat, uz = this.direction.z * invFlat
          const hAhead = surfaceHeightKnown(this.terrain, p.x + ux * 7, p.z + uz * 7, skipLiq, uw, pitchRefY, subLava)
          const hBehind = surfaceHeightKnown(this.terrain, p.x - ux * 4, p.z - uz * 4, skipLiq, uw, pitchRefY, subLava)
          const slope = Math.atan2(hAhead - hBehind, 11)
          wantedPitch = (air > 0 ? THREE.MathUtils.lerp(slope, Math.asin(clamp(this.direction.y, -1, 1)), air) : slope) * camPitchDamping.value
        } else {
          wantedPitch = Math.asin(clamp(this.direction.y, -1, 1)) * camPitchDamping.value
        }
        // In a breach the view levels out: pitched up after the craft, the lens sits under it. Looking down after it is kept.
        if (breach > 0 && wantedPitch > 0) wantedPitch *= 1 - breach
      } else {
        wantedPitch = Math.asin(clamp(this.direction.y, -1, 1))
      }
      // Turn toward the direction of travel through a critically damped spring on each angle.
      // A plain exponential ease starts turning at full rate the instant the target moves,
      // which reads as a twitch; a spring eases in as well as out, like a hand on a tripod.
      // About 0.45 s at the default: on real drives the view then trails the direction of
      // travel by about six degrees on average, close enough to see where you are going.
      const time = 1.35 / (first ? camRideRotation.value : camAutoRotation.value)
      this.yaw = this.damp(this.yaw, wantedYaw, this.turn, 0, time, dt, true)
      this.pitch = clamp(this.damp(this.pitch, wantedPitch, this.turn, 1, first || flight ? time : time * (2 - breach), dt, false), -Math.PI * 0.49, Math.PI * 0.49)
    } else if (autoFollow && this.elapsed - this.lastManual > autoDelay) {
      // Bleed off remaining spring velocity smoothly when slowing below 1 m/s so the view settles without snapping.
      if (this.turn[0] !== 0 || this.turn[1] !== 0) {
        const decay = Math.exp(-dt * 4.5)
        this.yaw += this.turn[0] * dt
        this.pitch = clamp(this.pitch + this.turn[1] * dt, -Math.PI * 0.49, Math.PI * 0.49)
        this.turn[0] *= decay
        this.turn[1] *= decay
        if (Math.abs(this.turn[0]) < 1e-4) this.turn[0] = 0
        if (Math.abs(this.turn[1]) < 1e-4) this.turn[1] = 0
      }
    } else this.turn[0] = this.turn[1] = 0
    const wantedRoll = camGyro.value && (flight || first) ? this.euler.setFromQuaternion(target.quaternion, 'YXZ').z : 0
    const rate = first ? camRideRotation.value : THREE.MathUtils.lerp(camRotationClose.value, camRotationFar.value, clamp(distance * 0.04, 0, 1))
    if (reset || vehicle?.camSmooth === false) {
      this.shownYaw = this.yaw
      this.shownPitch = this.pitch
      this.shownRoll = wantedRoll
    } else {
      if (this.shownYaw !== this.yaw || this.shownPitch !== this.pitch) {
        const turnEase = ease(dt, rate)
        this.shownYaw = THREE.MathUtils.lerp(this.shownYaw, this.yaw, turnEase)
        this.shownPitch = clamp(THREE.MathUtils.lerp(this.shownPitch, this.pitch, turnEase), -Math.PI * 0.49, Math.PI * 0.49)
      }
      if (wantedRoll !== 0 || this.shownRoll !== 0) {
        const rollDiff = wantedRoll - this.shownRoll
        const rollDelta = rollDiff >= Math.PI || rollDiff <= -Math.PI ? Math.atan2(Math.sin(rollDiff), Math.cos(rollDiff)) : rollDiff
        this.shownRoll += rollDelta * ease(dt, camHorizonSmoothing.value)
        if (Math.abs(wantedRoll) < 1e-6 && Math.abs(this.shownRoll) < 1e-6) this.shownRoll = 0
      }
    }
    if (Math.abs(this.shownYaw) > Math.PI * 4) {
      const turns = Math.round(this.shownYaw / (Math.PI * 2)) * Math.PI * 2
      this.shownYaw -= turns
      this.yaw -= turns
    }
    if (this.shownPitch !== this.lastRotPitch || this.shownYaw !== this.lastRotYaw || this.shownRoll !== this.lastRotRoll) {
      this.lastRotPitch = this.shownPitch; this.lastRotYaw = this.shownYaw; this.lastRotRoll = this.shownRoll
      this.rotation.setFromEuler(this.euler.set(this.shownPitch, this.shownYaw, this.shownRoll, 'YXZ'))
    }
    if (!first) {
      // Silhouette-aware reticle clearance (#516): keep the center aim reticle cleanly above the
      // vehicle roof or Zorb core from every horizontal and vertical orbit angle.
      if (this.aimClear > 0 && mode !== CAMERA_MODE.stationary && mode !== CAMERA_MODE.roam) {
        const lift = Math.max(distance * camHeight.value, this.aimClear)
        const up = this.camUpScratch.set(0, 1, 0).applyQuaternion(this.rotation)
        this.pivot.set(target.position.x + up.x * lift, this.pivotY + up.y * lift, target.position.z + up.z * lift)
      } else if (this.aimClear > 0) {
        this.pivot.y = this.pivotY + Math.max(distance * camHeight.value, this.aimClear)
      }
    }
    const previousLensX = this.desired.x, previousLensZ = this.desired.z
    if (mode === CAMERA_MODE.roam && !first) {
      const rx = Number(this.keys.has('KeyD')) - Number(this.keys.has('KeyA'))
      const ry = Number(this.keys.has('KeyE')) - Number(this.keys.has('KeyQ'))
      const rz = -(Number(this.keys.has('KeyW')) - Number(this.keys.has('KeyS')))
      this.direction.set(rx, ry, rz).applyQuaternion(this.rotation)
      this.desired.copy(camera.position).addScaledVector(this.direction, dt * camRoamSpeed.value * (this.keys.has('ShiftLeft') ? 10 : 1))
      // A roaming camera stays on the player's copy of a wrapping world, as a cinematic pose does
      // (writeCinematicPose, issue 637): every other vehicle is kept at its image nearest the player,
      // so a camera roamed more than half a tile away would look at a copy without them. Past half a
      // tile it moves a whole tile with its lens, onto identical ground. Same limit: a vehicle right
      // beside that half-tile line can be on the other copy while the camera stands at it.
      const size = this.terrain.wrapSize
      if (size && size > 0) {
        const ox = nearestImage(this.desired.x, target.position.x, size) - this.desired.x
        const oz = nearestImage(this.desired.z, target.position.z, size) - this.desired.z
        if (ox || oz) { this.desired.x += ox; this.desired.z += oz; camera.position.x += ox; camera.position.z += oz }
      }
    } else if (mode === CAMERA_MODE.stationary && !first && !reset) this.desired.copy(camera.position)
    else this.desired.set(0, 0, distance).applyQuaternion(this.rotation).add(this.pivot)
    const armRadius = rigidCurve.value && (first || mode === CAMERA_MODE.orbit)
      ? curveRadius(this.terrain.size, curveParam.value) : Infinity
    placeCurvedCamera(target.position, this.desired, armRadius)
    const clearance = camClearance.value
    // At tight orbit zoom most of the arm is inside the buggy's footprint.
    // Skip that ground and keep the full clearance margin at the lens.
    const close = mode === CAMERA_MODE.orbit && !first && (vehicle?.kind === 'buggy' || vehicle?.kind === 'buggy-syn3h')
      ? 1 - THREE.MathUtils.smoothstep(this.distance, 3.5, 6.25) : 0
    const from = 0.2 + 0.4 * close
    const horizon = 0.35 - 0.23 * close
    const steadySq = this.steady.lengthSq()
    // Carried through a portal and not yet out of it: the far side's ground and rock wait (carry).
    const through = this.lensPassing()
    if (through && mode !== CAMERA_MODE.roam && !first) this.desired.y += this.lift
    if (mode !== CAMERA_MODE.roam && !first && !through) {
      // Rise over what is in the way. Up quickly, because the ground will not wait; back
      // down slowly, so cresting a hill does not make the view bob.
      // Look where the arm will be in a third of a second as well as where it is: the lift
      // then starts before the bank or crest arrives, instead of the arm being caught by it.
      const maxLiftCap = unified ? camMaxArmLift.value : 10
      let wanted = unified
        ? smartArmLift(this.terrain, this.game.world, this.pivot, this.desired, clearance, maxLiftCap, from, subLava, vehicle?.body, allowUnderwater)
        : armLift(this.terrain, this.pivot, this.desired, clearance, 10, from, subLava, false, allowUnderwater)
      if (steadySq * horizon * horizon > 1e-6) {
        this.aheadPivot.copy(this.pivot).addScaledVector(this.steady, horizon); this.aheadDesired.copy(this.desired).addScaledVector(this.steady, horizon)
        const aheadWanted = unified
          ? smartArmLift(this.terrain, this.game.world, this.aheadPivot, this.aheadDesired, clearance, maxLiftCap, from, subLava, vehicle?.body, allowUnderwater)
          : armLift(this.terrain, this.aheadPivot, this.aheadDesired, clearance, 10, from, subLava, false, allowUnderwater)
        if (aheadWanted > wanted) wanted = aheadWanted
      }
      // The lens can swing sideways while the car barely moves. Anticipate the
      // clearance ring along the lens path as well as the arm along the car path.
      if (!skipHistory && dt > 0 && mode === CAMERA_MODE.orbit) {
        const dx = this.desired.x - previousLensX, dz = this.desired.z - previousLensZ
        // Limit extrapolation to one arm length on abrupt changes of view or zoom.
        const look = Math.min(horizon / dt, distance / Math.max(1e-6, Math.sqrt(dx * dx + dz * dz)))
        const sx = this.desired.x + dx * look, sz = this.desired.z + dz * look
        const ground = Math.max(
          ringHeight(this.terrain, this.desired.x, this.desired.z, 1.2 - close * 0.5, subLava, unified ? this.desired.y : undefined, allowUnderwater),
          ringHeight(this.terrain, sx, sz, 1.2 - close * 0.5, subLava, unified ? this.desired.y : undefined, allowUnderwater),
        )
        let swingCap = 10
        if (unified) {
          const swingGround = this.terrain.viewHeightAt ? this.terrain.viewHeightAt(sx, sz, this.desired.y) : this.terrain.heightAt(sx, sz)
          const swingProbeY = Number.isFinite(swingGround) ? Math.max(this.desired.y, swingGround + 0.15) : this.desired.y
          const swingSpan = Math.max(1.0, this.desired.y + 10.8 - swingProbeY)
          const swingCeil = castCeilingClearance(this.game.world, sx, swingProbeY, sz, swingSpan, vehicle?.body)
          const swingHeadroom = Number.isFinite(swingCeil) ? Math.max(0, swingProbeY + swingCeil - this.desired.y - 0.5) : Infinity
          swingCap = Math.min(10, swingHeadroom)
        }
        wanted = Math.max(wanted, Math.min(swingCap, ground + clearance - this.desired.y))
      }
      if (skipHistory) this.lift = wanted
      else if (this.lift !== wanted) this.lift = THREE.MathUtils.lerp(this.lift, wanted, ease(dt, wanted > this.lift ? (unified ? 10 : 12) : (unified ? 2 : 1.5)))
      this.desired.y += this.lift
    }
    let worldClipped = false
    let narrowPillar = false
    /** Share of the placed arm that the rock-only early probe leaves clear (#713); 1 with no rock near. */
    let rockShare = 1
    if (first) {
      // Cockpit/Ride stays locked to the driver's seat at and above the ground (including across
      // waterlines and wave crests, #507), without terrain-clearance or liquid-surface push-off.
      // Only a genuinely underground target clamps back above the terrain surface.
      const ground = this.terrain.viewHeightAt
        ? this.terrain.viewHeightAt(this.desired.x, this.desired.z, this.desired.y)
        : this.terrain.heightAt(this.desired.x, this.desired.z)
      camera.position.copy(this.desired)
      if (Number.isFinite(ground) && camera.position.y < ground) {
        camera.position.y = ground + Math.min(0.5, clearance)
      }
    } else if (through) {
      camera.position.copy(this.desired)
    } else {
      camera.position.copy(constrainCamera(this.terrain, mode === CAMERA_MODE.roam ? camera.position : this.pivot, this.desired, clearance * (1 - close * 0.8), mode === CAMERA_MODE.roam ? 0 : from, this.constrained, subLava, allowUnderwater, mode === CAMERA_MODE.roam))
      if (mode !== CAMERA_MODE.roam) {
        // 3D Rapier collision against GROUP_TERRAIN (cavern walls, ceilings, pillars & arches, #516, #554).
        const probeRadius = Math.min(0.35, Math.max(0.18, clearance * (1 - close * 0.6) * 0.35))
        if (unified) {
          const right = this.camRightScratch.set(1, 0, 0).applyQuaternion(this.rotation)
          const clip = clipCameraSmart(this.game.world, this.pivot, camera.position, probeRadius, right, this.worldClipOut, vehicle?.body, this.smartClipOut)
          worldClipped = clip.clipped
          narrowPillar = clip.narrow
          if (worldClipped) camera.position.copy(this.worldClipOut)
        } else {
          worldClipped = clipCameraAgainstWorld(this.game.world, this.pivot, camera.position, probeRadius, this.worldClipOut, vehicle?.body)
          if (worldClipped) camera.position.copy(this.worldClipOut)
        }
        // Issue 713: rock only (never the open ground's heightfield, which the lifts above already
        // handle), wider than the lens by camRockLookahead, so the arm draws in before rock
        // reaches the lens. Nothing here changes the camera unless rock is actually near.
        const rockRadius = probeRadius + Math.max(0, camRockLookahead.value)
        if (camRockHold.value > 0 && camRockLookahead.value > 0 && clipCameraAgainstWorld(this.game.world, this.pivot, camera.position, rockRadius, this.rockOut, vehicle?.body, NOT_HEIGHTFIELD)) {
          const reach = this.pivot.distanceTo(camera.position)
          rockShare = reach > 1e-3 ? this.rockOut.distanceTo(this.pivot) / reach : 1
        }
      }
    }
    if (mode !== CAMERA_MODE.roam && !first) {
      // If the arm still has to shorten (a cliff face behind the car), pull in quickly and
      // let out slowly, so the distance never snaps and never flutters. For a 3D solid wall or
      // cavern ceiling hit, clamp inward immediately so the lens never clips outside the rock;
      // thin columns/railings ease smoothly while passing (#554).
      const full = this.pivot.distanceTo(this.desired), ratio = full > 1e-3 ? camera.position.distanceTo(this.pivot) / full : 1
      // Where the orbit and the vehicle are taking the arm (#713): a wall that the arm is about to
      // swing into starts drawing it in now, so it is in by the time the wall arrives.
      if (skipHistory) {
        this.lastAheadYaw = this.shownYaw
        this.lastAheadPitch = this.shownPitch
        this.yawRate = 0
        this.pitchRate = 0
      }
      const rockAhead = skipHistory || through || !(camRockHold.value > 0) ? 1 : this.rockAhead(dt, distance, vehicle)
      // Carried through an opening before the look-ahead's time is up: what lies past the opening
      // is not where the arm is going (crossingAhead). The probe still ran, to keep its rates.
      const ahead = this.crossDue !== null && this.crossDue <= Math.max(0, camRockAnticipation.value) ? 1 : rockAhead
      const rockNear = rockShare < 1 || ahead < 1
      // With no rock near this is exactly the camera before #713.
      const targetArm = rockNear ? Math.min(1, ratio, ratio * rockShare, ahead) : Math.min(1, ratio)
      this.rockTrace[0] = ahead; this.rockTrace[1] = ratio; this.rockTrace[2] = rockShare
      if (skipHistory) {
        this.arm = targetArm
        this.narrowHoldTime = 0
        this.armRate[0] = 0
      } else if (unified && worldClipped && narrowPillar) {
        this.narrowHoldTime += dt
        const inRate = this.narrowHoldTime < 0.22
          ? THREE.MathUtils.lerp(12, 3.5, clamp(camPillarStability.value, 0, 1))
          : 10
        this.arm = THREE.MathUtils.lerp(this.arm, targetArm, ease(dt, targetArm < this.arm ? inRate : 3.2))
      } else {
        this.narrowHoldTime = 0
        // Rock ahead of the lens draws the arm in quickly but smoothly; holdLensInOpen, below, is
        // the hard limit for whatever the easing has not yet reached (#713).
        if (rockNear && targetArm < this.arm) {
          this.arm = Math.max(targetArm, Math.min(1, this.damp(this.arm, targetArm, this.armRate, 0, camRockPullTime.value, dt, false)))
        } else {
          this.armRate[0] = 0
          if (worldClipped && targetArm < this.arm) this.arm = targetArm
          else if (this.arm !== targetArm) this.arm = THREE.MathUtils.lerp(this.arm, targetArm, ease(dt, ratio < this.arm ? 10 : (unified ? 2.8 : 2)))
        }
      }
      camera.position.lerpVectors(this.pivot, this.desired, this.arm)
    }
    // The hard floor: clear of the highest ground in a ring round the lens, and of where the
    // lens will be a quarter of a second from now, so the corners of the view stay out of a
    // hillside. This is what stops the void showing through.
    if (!first && !through) {
      const lookahead = 0.25 * (1 - close)
      const { x, z } = camera.position
      const refY = unified ? camera.position.y : undefined
      let floorSurface = ringHeight(this.terrain, x, z, 1.2 - close * 0.5, subLava, refY, allowUnderwater)
      if ((this.steady.x * this.steady.x + this.steady.z * this.steady.z) * lookahead * lookahead > 1e-6) {
        const aheadSurface = surfaceHeight(this.terrain, x + this.steady.x * lookahead, z + this.steady.z * lookahead, refY, subLava, allowUnderwater)
        if (aheadSurface > floorSurface) floorSurface = aheadSurface
      }
      const floor = floorSurface + clearance
      if (camera.position.y < floor) {
        const liftNeed = floor - camera.position.y
        let appliedLift = liftNeed
        if (unified && this.game.world) {
          const ceil = castCeilingClearance(this.game.world, camera.position.x, camera.position.y, camera.position.z, liftNeed + 0.6, vehicle?.body)
          appliedLift = Math.min(liftNeed, Math.max(0, ceil - 0.5))
        }
        const liftAdd = (1 - close) * appliedLift
        this.lift = Math.min(10, this.lift + liftAdd)
        camera.position.y += appliedLift
        if (worldClipped && mode !== CAMERA_MODE.roam) {
          const probeRadius = Math.min(0.35, Math.max(0.18, clearance * (1 - close * 0.6) * 0.35))
          if (clipCameraAgainstWorld(this.game.world, this.pivot, camera.position, probeRadius, this.worldClipOut, vehicle?.body)) {
            camera.position.copy(this.worldClipOut)
          }
        }
      }
    }
    // A vehicle in the air over water (or lava for Omega) takes its lens out of the liquid with it (breachLensLift).
    let breachDeltaY = 0
    if (!first && mode !== CAMERA_MODE.roam && waterUnderwater.value && this.terrain.liquidHeightAt) {
      const p = target.position
      const lKind = this.terrain.liquidKindAt?.(p.x, p.z)
      if (!this.terrain.liquidKindAt || lKind === 'water' || (subLava && lKind === 'lava')) {
        breachDeltaY += breachLensLift(p.y, this.terrain.liquidHeightAt(p.x, p.z), camera.position.y, clearance)
      }
    }
    // And rides over it, not under: whatever the arm and its springs left, by the breach's share.
    if (breach > 0) breachDeltaY += breachLensOver(target.position.y, camera.position.y + breachDeltaY, breach)
    if (breachDeltaY > 0) {
      if (unified && this.game.world) {
        const ceil = castCeilingClearance(this.game.world, camera.position.x, camera.position.y, camera.position.z, breachDeltaY + 0.6, vehicle?.body)
        breachDeltaY = Math.min(breachDeltaY, Math.max(0, ceil - 0.5))
      }
      camera.position.y += breachDeltaY
    }
    if (mode === CAMERA_MODE.stationary && !first) { camera.up.set(0, 1, 0); camera.lookAt(this.pivot) }
    else if (!camera.quaternion.equals(this.rotation)) camera.quaternion.copy(this.rotation)
    if (Number.isFinite(armRadius)) {
      const dx = target.position.x - camera.position.x, dz = target.position.z - camera.position.z
      const arcSq = dx * dx + dz * dz
      if (arcSq > 0) {
        const arc = Math.sqrt(arcSq)
        camera.quaternion.premultiply(this.armTilt.setFromAxisAngle(
          this.direction.set(dz / arc, 0, -dx / arc), arc / armRadius))
      }
    }
    // CoreCamera.cs:409,525,529,773: fixed mode FOV, no speed-based FOV change.
    const fov = first ? (this.scopeHeld ? opticalFov(opticalZoom(camRideFov.value) * camScope.value) : camRideFov.value) : camFov.value
    if (reset) camera.fov = fov
    else if (camera.fov !== fov) camera.fov = THREE.MathUtils.lerp(camera.fov, fov, ease(dt, camFovSmoothing.value))
    camera.near = first ? 0.1 : Math.min(0.5, camClearance.value / 2)
    if (close > 0 && !through) {
      // Sample the actual near plane after pitch, zoom and aspect have been applied.
      // Moving vertically translates every corner equally, so one correction suffices.
      if (camera.fov !== this.lastNearTanFov) {
        this.lastNearTanFov = camera.fov
        this.cachedNearTan = Math.tan(camera.fov * (Math.PI / 360))
      }
      const halfHeight = camera.near * this.cachedNearTan
      const halfWidth = halfHeight * camera.aspect
      const margin = camera.near * 0.1
      const cq = camera.quaternion, cp = camera.position
      const x2 = cq.x + cq.x, y2 = cq.y + cq.y, z2 = cq.z + cq.z
      const xx = cq.x * x2, xy = cq.x * y2, xz = cq.x * z2
      const yy = cq.y * y2, yz = cq.y * z2, zz = cq.z * z2
      const wx = cq.w * x2, wy = cq.w * y2, wz = cq.w * z2
      const rxX = (1 - (yy + zz)) * halfWidth, rxY = (xy + wz) * halfWidth, rxZ = (xz - wy) * halfWidth
      const ryX = (xy - wz) * halfHeight, ryY = (1 - (xx + zz)) * halfHeight, ryZ = (yz + wx) * halfHeight
      const nearX = cp.x - (xz + wy) * camera.near, nearY = cp.y - (yz - wx) * camera.near, nearZ = cp.z - (1 - (xx + yy)) * camera.near
      const uw = allowUnderwater
      const skipLiq = cameraIgnoresLiquid(this.terrain, subLava, uw)
      let correction = 0
      for (let sx = -1; sx <= 1; sx += 2) for (let sy = -1; sy <= 1; sy += 2) {
        const cx = nearX + rxX * sx + ryX * sy
        const cy = nearY + rxY * sx + ryY * sy
        const cz = nearZ + rxZ * sx + ryZ * sy
        const c = surfaceHeightKnown(this.terrain, cx, cz, skipLiq, uw, unified ? cy : undefined, subLava) + margin - cy
        if (c > correction) correction = c
      }
      if (unified && correction > 0 && this.game.world) {
        const ceil = castCeilingClearance(this.game.world, camera.position.x, camera.position.y, camera.position.z, correction + 0.6, vehicle?.body)
        correction = Math.min(correction, Math.max(0, ceil - 0.5))
      }
      camera.position.y += correction
    }
    if (!first && !through && mode !== CAMERA_MODE.roam && camRockHold.value > 0) this.holdLens(target, vehicle, unified && !reset && worldClipped && narrowPillar && this.narrowHoldTime < 0.22)
    if (camera.fov !== this.lastProjFov || camera.near !== this.lastProjNear || camera.far !== this.lastProjFar || camera.aspect !== this.lastProjAspect) {
      this.lastProjFov = camera.fov; this.lastProjNear = camera.near; this.lastProjFar = camera.far; this.lastProjAspect = camera.aspect
      camera.updateProjectionMatrix()
    }
    // A vehicle's model can mount asynchronously after the vehicle exists (sculpted glass, driver
    // or interior swaps), and LOD/roof updates can toggle visibility on near parts: re-scan on
    // version bumps and enforce hidden parts every frame while Ride view is active (#679).
    const partsVersion = (target.userData.ridePartsVersion as number | undefined) ?? 0
    if (first && (this.hiddenTarget !== target || this.hiddenVersion !== partsVersion || (this.hidWhole && ++this.hideCheck >= 30))) {
      this.hideForRide(target)
    } else if (!first && (this.hiddenTarget !== null || this.hidden.length > 0)) {
      this.restoreVisibility()
    }
    if (first && this.hidden.length > 0) {
      for (const h of this.hidden) {
        if (h.object.visible) {
          h.wasVisible = true
          h.object.visible = false
        }
      }
    }
    if ((mode === CAMERA_MODE.ride || this.seatShown < 100) && !this.scopeHeld && vehicle && !vehicle.object.userData.materializing) {
      const visibility = mode === CAMERA_MODE.ride ? rideVehicleVisibility.value : this.seatShown
      this.setRideHidden(visibility === 0 ? vehicle : undefined)
      this.rideLook?.apply(visibility)
    } else {
      this.setRideHidden(undefined)
      this.rideLook?.restore()
    }
  }
  private hideForRide(target: THREE.Object3D): void {
    this.restoreVisibility()
    this.hiddenTarget = target
    this.hiddenVersion = (target.userData.ridePartsVersion as number | undefined) ?? 0
    this.hideCheck = 0
    const hasCockpit = target.userData.cockpit === true
    // A vehicle modelled with a cockpit keeps its tub and canopy, while any seated driver
    // (`userData.rideDriver = true`) is always hidden from the driver's eye (#679).
    target.traverse(o => {
      if (o.userData.rideDriver === true || (!hasCockpit && o.userData.hideInRide === true)) {
        this.hidden.push({ object: o, wasVisible: o.visible })
      }
    })
    this.hidWhole = !hasCockpit && this.hidden.length === 0
    if (this.hidWhole) this.hidden.push({ object: target, wasVisible: target.visible })
    for (const h of this.hidden) {
      h.object.userData.rideSuppressed = true
      h.object.visible = false
    }
  }
  private restoreVisibility() {
    this.rideLook?.restore()
    for (const h of this.hidden) {
      delete h.object.userData.rideSuppressed
      h.object.visible = h.wasVisible
    }
    this.hidden.length = 0; this.hiddenTarget = null; this.hiddenVersion = 0; this.hidWhole = false
    this.setRideHidden(undefined)
  }
  private setRideHidden(vehicle: CameraVehicle | undefined): void {
    if (this.rideHiddenVehicle === vehicle) return
    this.rideHiddenVehicle?.setHidden(VehicleHidden.ride, false)
    this.rideHiddenVehicle = vehicle
    vehicle?.setHidden(VehicleHidden.ride, true)
  }
  dispose() {
    this.disposed = true
    this.restoreVisibility()
    for (const look of this.rideLooks.values()) look.dispose()
    this.rideLooks.clear()
    this.rideLook = undefined
    this.ridePreference.dispose()
    for (const off of this.unbind) off()
    this.unbind.length = 0
  }
}
