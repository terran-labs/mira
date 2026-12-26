/**
 * The guide arrow (#1155): a folded dart of amber light that floats over the player's own vehicle
 * and points at what they picked in Search.
 *
 * It keeps the rule Tag's gem keeps (itMarkerRules.ts): never over the middle of the view, where
 * the player aims, so it rises until it is clear of that circle. When the player is also "it" it
 * floats above their gem. The gem is upright, green and turning; this lies flat, is warm and holds
 * its bearing.
 *
 * Generated: one small mesh and one material, no textures, one draw call.
 */
import * as THREE from 'three/webgpu'
import { attribute, float, mix, normalView, positionViewDirection, uniform, vec3 } from 'three/tsl'
import { wrapDelta } from '../../../shared/wrap'
import type { Game, System } from '../../core/Game'
import { retire } from '../../core/retire'
import { MARKER_TOP, type MarkerSpan, type OwnMarker, ownGem, ownMarkerClear, stepOwnMarker } from '../../net/itMarkerRules'
import { type Envelope, renderedEnvelope } from '../../ui/nameplates/anchors'
import type { Vehicle } from '../../vehicles/Vehicle'
import { hotExposureDim } from '../../vehicles/skins/hotExposure'
import { copyCurveState, curveOffsetAt } from '../curve'
import { registerAcrossWater, unregisterAcrossWater } from '../water/acrossSurface'
import { guideArrow, guideArrowSize, guideColor, guideHue } from './params'
import type { Waypoint } from './waypoint'

/** Metres over the roof at the least, and over the gem's top when there is one. */
const OVER_ROOF = 1, OVER_GEM = 0.9
/** Camera distance at which it is drawn at its own size; further back it grows, so it still reads. */
const FULL_SIZE_AT = 9
/** Extra lift (in shares of size) when pointing straight down, keeping the nose clear of the roof (#1089). */
const NOSE_ROOM = 0.5
/** Nearer than this the camera is in or against the vehicle: the chip and the map point instead. */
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
const horizRight = new THREE.Vector3(), camRight = new THREE.Vector3(), basis = new THREE.Matrix4()
/**
 * Orient the dart so its nose (local -Z) points strictly along `direction` in 3D, with zero upward
 * skyward bias or pitch clamp. Wings stay level across normal horizon, valley, and mountain angles;
 * only when pointing nearly straight down or up (`|dir.y| > 0.85`, e.g. over a deep dive #1089)
 * does roll around `direction` smoothly align the wings with the camera's horizontal right so the
 * broad face stays readable without altering the nose direction by even a fraction of a degree.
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
  xAxis.crossVectors(fwd, UP)
  const hasHoriz = xAxis.lengthSq() > 1e-8
  if (hasHoriz) horizRight.copy(xAxis).normalize()
  else horizRight.copy(ref)

  const absY = Math.abs(fwd.y)
  if (absY > 0.85 && view) {
    camRight.crossVectors(view, UP)
    if (camRight.lengthSq() > 1e-8) {
      camRight.normalize()
      if (camRight.dot(horizRight) < 0) camRight.negate()
      const s = Math.min(1, (absY - 0.85) / 0.13)
      const blend = s * s * (3 - 2 * s)
      xAxis.copy(horizRight).lerp(camRight, blend)
    } else {
      xAxis.copy(horizRight)
    }
  } else {
    xAxis.copy(horizRight)
  }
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

/**
 * The dart, nose toward -Z: a raised spine, two swept wings and a deep notch, closed underneath. The
 * spine peaks low and well forward of the notch, or it hides it when the dart points at the camera.
 */
export function buildGuideArrowGeometry(): THREE.BufferGeometry {
  const nose = [0, 0, -1.05], left = [-0.74, 0.02, 0.62], right = [0.74, 0.02, 0.62], notch = [0, 0.02, 0.12]
  const spine = [0, 0.2, -0.1], keel = [0, -0.18, -0.1]
  const position: number[] = [], normal: number[] = [], edge: number[] = []
  const a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3(), n = new THREE.Vector3()
  const face = (p: number[], q: number[], r: number[], up: number) => {
    a.fromArray(p); b.fromArray(q); c.fromArray(r)
    n.subVectors(b, a).cross(c.clone().sub(a)).normalize()
    const corners = n.y * up < 0 ? [p, r, q] : [p, q, r]
    if (n.y * up < 0) n.negate()
    // 1 on the spine or keel, 0 along the rim: the shader lights the rim as an edge.
    for (const v of corners) { position.push(...v); normal.push(n.x, n.y, n.z); edge.push(v === spine || v === keel ? 1 : 0) }
  }
  for (const [ridge, up] of [[spine, 1], [keel, -1]] as const) {
    face(nose, left, ridge, up); face(nose, right, ridge, up)
    face(left, notch, ridge, up); face(right, notch, ridge, up)
  }
  const g = new THREE.BufferGeometry()
  g.setAttribute('position', new THREE.Float32BufferAttribute(position, 3))
  g.setAttribute('normal', new THREE.Float32BufferAttribute(normal, 3))
  g.setAttribute('ridge', new THREE.Float32BufferAttribute(edge, 1))
  g.computeBoundingSphere()
  return g
}

function buildMaterial() {
  const tint = uniform(new THREE.Color()), scale = uniform(1), fade = uniform(1)
  const m = new THREE.MeshBasicNodeMaterial({ transparent: true, depthWrite: true, side: THREE.FrontSide })
  m.fog = false
  // Lit from above in its own colour, deep underneath, so its shape holds at noon and at night;
  // a pale rim draws the outline against snow and sky.
  // A little of the light comes from the side, so the two wings never match and the fold shows.
  const lit = normalView.y.mul(0.5).add(0.5).add(normalView.x.mul(0.35)).clamp(0, 1), facing = normalView.dot(positionViewDirection).abs()
  const body = tint.mul(mix(float(0.45), float(3.2), lit.mul(lit))).add(tint.mul(facing.mul(0.5)))
  const rim = float(1).sub(attribute('ridge', 'float')).pow(11)
  m.colorNode = mix(body, vec3(3.4, 3, 2.2), rim.mul(0.9)).mul(scale)
  m.opacityNode = fade
  return { material: m, tint, scale, fade }
}

export class GuideArrow implements System {
  readonly mesh: THREE.Mesh
  private readonly look = buildMaterial()
  private readonly cam = new THREE.Vector3()
  private readonly centre = new THREE.Vector3()
  private readonly rotation = new THREE.Quaternion()
  private readonly offset = new THREE.Vector3()
  private readonly envelope: Envelope = { radius: 0, rise: 0, reach: 0, top: 0 }
  private readonly unhide?: () => void
  private readonly view = new THREE.Vector3()
  private readonly span: MarkerSpan = { bottom: 0, top: 0 }
  private own: OwnMarker | null = null
  private readonly probe = new THREE.Vector3()
  private readonly probed: [number, number] = [0, 0]
  /** Where a point that high over the vehicle lands on screen, from the centre, in shares of its height. */
  private readonly screenOf = (lift: number): readonly [number, number] | null => {
    const camera = this.game.camera
    const q = this.probe.set(this.foot.x, this.foot.y + lift, this.foot.z).applyMatrix4(camera.matrixWorldInverse)
    if (q.z > -0.05) return null
    q.applyMatrix4(camera.projectionMatrix)
    this.probed[0] = q.x * camera.aspect * 0.5; this.probed[1] = q.y * 0.5
    return this.probed
  }
  private readonly foot = new THREE.Vector3()
  private readonly targetFlat = new THREE.Vector3()
  private readonly bend = new THREE.Vector3()
  private readonly aimVec = new THREE.Vector3()
  private readonly noseDir = new THREE.Vector3(0, 0, -1)
  private readonly targetQuat = new THREE.Quaternion()
  private readonly renderedQuat = new THREE.Quaternion()
  private readonly lastRight = new THREE.Vector3(1, 0, 0)
  private lastTarget: Waypoint['target'] = null
  private hasPose = false
  private hue = NaN
  private t = 0

  constructor(private readonly game: Game, private readonly waypoint: Waypoint, private readonly vehicle: () => Vehicle | null) {
    this.mesh = new THREE.Mesh(buildGuideArrowGeometry(), this.look.material)
    this.mesh.name = 'Guide arrow'
    this.mesh.renderOrder = 9
    this.mesh.frustumCulled = false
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
    renderedEnvelope(v, this.centre, this.rotation, this.offset, this.envelope, 0)
    const camera = this.game.camera
    camera.getWorldPosition(this.cam)
    const back = this.cam.distanceTo(this.centre)
    if (!(back > CAMERA_LEAST)) { this.hide(); return }
    const wasHidden = !this.own
    const size = guideArrowSize.value * THREE.MathUtils.clamp(back / FULL_SIZE_AT, 0.8, 3), bob = Math.sin(this.t * 2.2) * 0.07
    camera.updateMatrixWorld()
    this.foot.copy(v.object.position)

    // Give the nose extra roof clearance whenever the arrow points steeply downward (#1089, #1271).
    const downShare = this.hasPose ? Math.max(0, -this.noseDir.set(0, 0, -1).applyQuaternion(this.renderedQuat).y) : (w.below ? 1 : 0)
    const nose = downShare * NOSE_ROOM * size
    this.span.top = 0.8 * size; this.span.bottom = this.span.top + nose
    const roof = this.envelope.top - this.foot.y + OVER_ROOF * size + nose
    const base = Number.isFinite(ownGem.lift) ? Math.max(roof, ownGem.lift + MARKER_TOP + OVER_GEM * size + nose) : roof
    this.own = stepOwnMarker(this.own, base + bob, ownMarkerClear.value, this.screenOf, step, this.span)
    this.mesh.position.set(this.foot.x, this.foot.y + this.own.lift, this.foot.z)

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
      if (wasHidden || !this.hasPose || (step === 0 && w.target !== this.lastTarget)) {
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
    this.look.fade.value = w.shown * this.own.opacity
    this.mesh.visible = this.look.fade.value > 0.01
    if (guideHue.value !== this.hue) { this.hue = guideHue.value; this.look.tint.value.set(guideColor()) }
    this.look.scale.value = hotExposureDim(this.game.renderer.toneMappingExposure)
  }

  private hide(): void { this.mesh.visible = false; this.own = null; this.hasPose = false; this.lastTarget = null }

  /** Built with the rest under the entry's cover, so the first pick builds nothing in view. */
  precompileMeshes(): Iterable<THREE.Mesh> { return [this.mesh] }
  precompileQualityMeshes(): Iterable<THREE.Mesh> { return [this.mesh] }

  dispose(): void {
    this.unhide?.()
    unregisterAcrossWater(this.mesh)
    this.game.scene.remove(this.mesh)
    retire(this.mesh)
    this.mesh.geometry.dispose()
    this.look.material.dispose()
  }
}
