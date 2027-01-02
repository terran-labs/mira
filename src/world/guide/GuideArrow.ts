/** Search's lower compass slot. The bearing follows the curved world, including through the wrap seam. */
import * as THREE from 'three/webgpu'
import { wrapDelta } from '../../../shared/wrap'
import { params } from '../../../shared/params'
import type { Game, System } from '../../core/Game'
import type { Vehicle } from '../../vehicles/Vehicle'
import { copyCurveState, curveOffsetAt } from '../curve'
import { buildGuideArrowGeometry } from '../markers/glyphs'
import { Hologram } from '../markers/hologram'
import { overheadLayout } from '../markers/overheadLayout'
import { registerAcrossWater, unregisterAcrossWater } from '../water/acrossSurface'
import { guideArrow, guideArrowSize, guideColor, guideHue } from './params'
import type { Waypoint } from './waypoint'

export { buildGuideArrowGeometry }

/** Camera distance at which the compass is drawn at its own size. */
const FULL_SIZE_AT = 9
const CAMERA_LEAST = 2

export interface Point3 { x: number; y: number; z: number }

/** Exact unclamped heading (about +Y, 0 facing -Z) and elevation pitch ([-pi/2, +pi/2]) for a 3D offset. */
export function arrowAim(dx: number, dy: number, dz: number): { yaw: number; pitch: number } {
  if (!Number.isFinite(dx + dy + dz)) return { yaw: 0, pitch: 0 }
  const flat = Math.hypot(dx, dz)
  if (!(flat > 0) && dy === 0) return { yaw: 0, pitch: 0 }
  return { yaw: flat > 1e-9 ? Math.atan2(-dx, -dz) : 0, pitch: Math.atan2(dy, flat) }
}

const arrowOff = { x: 0, y: 0, z: 0 }, targetOff = { x: 0, y: 0, z: 0 }
/**
 * Straight-line 3D vector from the arrow's rendered position to the target's rendered position under
 * the active planet curvature (`bend` = `(camX, camZ, invR)`). On a curved world, distant same-altitude
 * targets sit visually below the local tangent plane so this vector pitches cleanly down through the
 * horizon along the true chord to the target. On a flat world (`bend.z === 0`) it reduces to `targetFlat - arrowFlat`.
 */
export function curvedAimVector(arrowFlat: Point3, targetFlat: Point3, bend: THREE.Vector3, out: THREE.Vector3): THREE.Vector3 {
  curveOffsetAt(bend, arrowFlat.x, arrowFlat.y, arrowFlat.z, arrowOff)
  curveOffsetAt(bend, targetFlat.x, targetFlat.y, targetFlat.z, targetOff)
  return out.set(
    (targetFlat.x + targetOff.x) - (arrowFlat.x + arrowOff.x),
    (targetFlat.y + targetOff.y) - (arrowFlat.y + arrowOff.y),
    (targetFlat.z + targetOff.z) - (arrowFlat.z + arrowOff.z),
  )
}

const UP = new THREE.Vector3(0, 1, 0)
const DEFAULT_RIGHT = new THREE.Vector3(1, 0, 0)
const FALLBACK_AXIS = new THREE.Vector3(0, 0, 1)
const fwd = new THREE.Vector3(), xAxis = new THREE.Vector3(), yAxis = new THREE.Vector3(), zAxis = new THREE.Vector3()
const basis = new THREE.Matrix4()
/**
 * Local -Z aims along the actual 3D chord. Roll the compass around that axis
 * to show its widest face. At a head-on bearing retain the previous right
 * vector, choosing the nearer of the two equivalent faces as the view crosses.
 */
export function arrowPose(
  direction: THREE.Vector3,
  out: THREE.Quaternion,
  view?: THREE.Vector3,
  fallbackRight?: THREE.Vector3,
): THREE.Quaternion {
  const lenSq = direction.lengthSq()
  if (!(lenSq > 1e-12) || !Number.isFinite(lenSq)) return out
  fwd.copy(direction).multiplyScalar(1 / Math.sqrt(lenSq))
  zAxis.copy(fwd).negate()
  const ref = fallbackRight && fallbackRight.lengthSq() > 1e-8 ? fallbackRight : DEFAULT_RIGHT
  xAxis.crossVectors(fwd, view ?? UP)
  if (xAxis.lengthSq() < 1e-8) xAxis.copy(ref)
  if (xAxis.dot(ref) < 0) xAxis.negate()
  xAxis.addScaledVector(fwd, -xAxis.dot(fwd))
  if (xAxis.lengthSq() <= 1e-8) xAxis.copy(DEFAULT_RIGHT).addScaledVector(fwd, -fwd.x)
  if (xAxis.lengthSq() <= 1e-8) xAxis.copy(FALLBACK_AXIS).addScaledVector(fwd, -fwd.z)
  xAxis.normalize()
  yAxis.crossVectors(zAxis, xAxis)
  return out.setFromRotationMatrix(basis.makeBasis(xAxis, yAxis, zAxis))
}

const tiltAxis = new THREE.Vector3(), tilt = new THREE.Quaternion()
/**
 * Pre-compensate the mesh's flat-space quaternion for the local planetary curve rotation that
 * `applyCurve` applies in the vertex shader at `arrowFlat`, so the rendered nose stays aligned
 * with the exact curved-space straight line even when the camera is far from the vehicle.
 */
export function undoLocalCurveTilt(arrowFlat: Point3, bend: THREE.Vector3, quat: THREE.Quaternion): THREE.Quaternion {
  const invR = bend.z
  if (!(invR > 0) || !Number.isFinite(invR)) return quat
  const dx = arrowFlat.x - bend.x, dz = arrowFlat.z - bend.y
  const d = Math.hypot(dx, dz)
  if (!(d > 1e-6)) return quat
  const t = Math.min(d * invR, Math.PI)
  tiltAxis.set(-dz / d, 0, dx / d)
  return quat.premultiply(tilt.setFromAxisAngle(tiltAxis, t))
}

export class GuideArrow implements System {
  readonly mesh: Hologram
  private readonly layout: ReturnType<typeof overheadLayout>
  private readonly cam = new THREE.Vector3()
  private readonly unhide?: () => void
  private readonly view = new THREE.Vector3()
  private readonly foot = new THREE.Vector3()
  private readonly targetFlat = new THREE.Vector3()
  private readonly bend = new THREE.Vector3()
  private readonly aimVec = new THREE.Vector3()
  private readonly targetQuat = new THREE.Quaternion()
  private readonly renderedQuat = new THREE.Quaternion()
  private readonly lastRight = new THREE.Vector3(1, 0, 0)
  private lastTarget: Waypoint['target'] = null
  private hasPose = false
  private hue = NaN
  private t = 0

  constructor(private readonly game: Game, private readonly waypoint: Waypoint, private readonly vehicle: () => Vehicle | null) {
    this.layout = overheadLayout(game)
    this.mesh = new Hologram(game, buildGuideArrowGeometry())
    this.mesh.name = 'Guide arrow'
    this.mesh.renderOrder = 9
    this.mesh.visible = false
    registerAcrossWater(this.mesh, 'origin')
    game.scene.add(this.mesh)
    if (typeof game.hideInCapture === 'function') this.unhide = game.hideInCapture(this.mesh)
  }

  update(dt: number): void {
    const step = Number.isFinite(dt) && dt > 0 ? Math.min(dt, 0.1) : 0
    this.t += step
    const v = this.vehicle(), w = this.waypoint
    if (!v || v.detached || !w.target || !guideArrow.value || !Number.isFinite(w.distance)) { this.hide(); return }
    const camera = this.game.camera
    camera.getWorldPosition(this.cam)
    this.foot.copy(v.object.position)
    const back = this.cam.distanceTo(this.foot)
    if (!(back > CAMERA_LEAST) || !Number.isFinite(back)) { this.hide(); return }
    const size = guideArrowSize.value * THREE.MathUtils.clamp(back / FULL_SIZE_AT, 0.8, 3)
    const opacity = this.layout.placeGuide(v, this.mesh, size, step)

    // Aim along the exact 3D straight line from the arrow's rendered position to the target's rendered
    // curved-world position, handling torus wrap relative to the vehicle's current frame position.
    const worldSize = w.worldSize
    if (worldSize > 0 && Number.isFinite(w.at.x + w.at.y + w.at.z)) {
      this.targetFlat.set(
        this.foot.x + wrapDelta(this.foot.x, w.at.x, worldSize),
        w.at.y,
        this.foot.z + wrapDelta(this.foot.z, w.at.z, worldSize),
      )
    } else {
      this.targetFlat.set(this.foot.x + w.offset.x, this.foot.y + w.offset.y, this.foot.z + w.offset.z)
    }
    copyCurveState(this.bend)
    curvedAimVector(this.mesh.position, this.targetFlat, this.bend, this.aimVec)
    if (this.aimVec.lengthSq() > 1e-8) {
      this.view.copy(this.mesh.position).sub(this.cam)
      arrowPose(this.aimVec, this.targetQuat, this.view, this.lastRight)
      this.lastRight.set(1, 0, 0).applyQuaternion(this.targetQuat)
      if (!this.hasPose || (step === 0 && w.target !== this.lastTarget)) {
        this.renderedQuat.copy(this.targetQuat)
        this.hasPose = true
      } else if (step > 0) {
        this.renderedQuat.slerp(this.targetQuat, 1 - Math.exp(-step * 10))
      }
    } else if (!this.hasPose) {
      this.renderedQuat.identity()
    }
    this.lastTarget = w.target
    this.mesh.quaternion.copy(this.renderedQuat)
    if (this.bend.z > 0 && (this.mesh.material as { curved?: boolean }).curved) {
      undoLocalCurveTilt(this.mesh.position, this.bend, this.mesh.quaternion)
    }
    this.mesh.scale.setScalar(size)
    this.mesh.light.set(w.shown * opacity, 1, this.t * 2.2)
    this.mesh.visible = this.mesh.light.x > 0.01
    if (guideHue.value !== this.hue) { this.hue = guideHue.value; this.mesh.tint.set(guideColor()) }
  }

  private hide(): void {
    this.mesh.visible = false
    this.layout.clearGuide()
    this.hasPose = false
    this.lastTarget = null
  }

  /** The Tag locator and the hill boundary share this hologram. */
  *precompileLongestMeshes(): Iterable<THREE.Mesh> {
    if (params.get('terrain.look')?.value === 0) yield this.mesh
  }

  /** Built with the rest under the entry's cover, so the first pick builds nothing in view. */
  precompileMeshes(): Iterable<THREE.Mesh> { return [this.mesh] }
  precompileQualityMeshes(): Iterable<THREE.Mesh> { return [this.mesh] }

  dispose(): void {
    this.unhide?.()
    unregisterAcrossWater(this.mesh)
    this.game.scene.remove(this.mesh)
    this.layout.clearGuide()
    this.mesh.release()
  }
}
