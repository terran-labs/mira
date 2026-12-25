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
import type { Game, System } from '../../core/Game'
import { retire } from '../../core/retire'
import { MARKER_TOP, type MarkerSpan, type OwnMarker, ownGem, ownMarkerClear, stepOwnMarker } from '../../net/itMarkerRules'
import { type Envelope, renderedEnvelope } from '../../ui/nameplates/anchors'
import type { Vehicle } from '../../vehicles/Vehicle'
import { hotExposureDim } from '../../vehicles/skins/hotExposure'
import { registerAcrossWater, unregisterAcrossWater } from '../water/acrossSurface'
import { guideArrow, guideArrowSize, guideColor, guideHue } from './params'
import type { Waypoint } from './waypoint'
import type { Steep } from './worldIndex'

/** Metres over the roof at the least, and over the gem's top when there is one. */
const OVER_ROOF = 1, OVER_GEM = 0.9
/** Camera distance at which it is drawn at its own size; further back it grows, so it still reads. */
const FULL_SIZE_AT = 9
/** It shows its upper side to the camera by this much (radians), as a compass is held to be read. */
const SHOWN_FACE = 0.7
/** Steepest it tips up or down (radians), so it still reads as an arrow from behind. */
export const TIP_MOST = 0.35
/** For a place below or above (steepTo) it stands on its nose or its tail instead, a little off upright. */
export const STEEP_TIP = 1.4
/** How far it rises to keep its nose off the roof then, in shares of its size. */
const NOSE_ROOM = 0.5
/** Nearer than this the camera is in or against the vehicle: the chip and the map point instead. */
const CAMERA_LEAST = 2

/** Heading (about +Y, 0 facing -Z) and tip of the arrow for an offset to the target, `steep` when that is below or above. */
export function arrowAim(dx: number, dy: number, dz: number, steep: Steep = 0): { yaw: number; pitch: number } {
  if (steep) return { yaw: Math.atan2(-dx, -dz), pitch: steep * STEEP_TIP }
  const flat = Math.hypot(dx, dz)
  return { yaw: Math.atan2(-dx, -dz), pitch: Math.max(-TIP_MOST, Math.min(TIP_MOST, Math.atan2(dy, Math.max(flat, 1e-3)))) }
}

/**
 * The heading that shows a steep arrow's broad face to a camera looking along `view`, of the two there
 * are the one nearer `yaw`. Its bearing says nothing there, and might turn its thin edge to the player.
 */
export function broadYaw(view: THREE.Vector3, yaw: number): number {
  const ahead = Math.atan2(-view.x, -view.z)
  return Math.cos(ahead - yaw) < 0 ? ahead + Math.PI : ahead
}
/** 0 while it lies on a bearing, 1 stood on end. */
const stood = (pitch: number): number => Math.max(0, Math.min(1, (Math.abs(pitch) - TIP_MOST) / (STEEP_TIP - TIP_MOST)))

const UP = new THREE.Vector3(0, 1, 0)
const tiltAxis = new THREE.Vector3(), tilt = new THREE.Quaternion(), aimed = new THREE.Euler(0, 0, 0, 'YXZ')
/**
 * How the arrow lies: turned to its bearing, then its upper side leaned toward a camera looking
 * along `view` (world, need not be level). Seen from behind the vehicle it would otherwise be edge
 * on. Leaned, a target ahead points up the screen, one to the right points right, one behind, down.
 */
export function arrowPose(yaw: number, pitch: number, view: THREE.Vector3, out: THREE.Quaternion): THREE.Quaternion {
  out.setFromEuler(aimed.set(pitch, yaw, 0))
  tiltAxis.crossVectors(view, UP)
  if (tiltAxis.lengthSq() < 1e-6) return out
  // Looking down on it already shows its upper side; looking up at it needs more.
  const down = Math.atan2(-view.y, Math.hypot(view.x, view.z))
  // Stood on end it faces the camera already, and a lean would swing its nose off the target.
  const lean = Math.max(0, Math.min(1.3, SHOWN_FACE - down)) * (1 - stood(pitch))
  return out.premultiply(tilt.setFromAxisAngle(tiltAxis.normalize(), lean))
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
  private yaw = 0
  private pitch = 0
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
    const aim = arrowAim(w.offset.x, w.offset.y, w.offset.z, w.steep)
    if (w.steep) aim.yaw = broadYaw(this.view.copy(this.centre).sub(this.cam), this.own ? this.yaw : aim.yaw)
    if (!this.own) { this.yaw = aim.yaw; this.pitch = aim.pitch }
    // Swing the short way round, quick but never a snap.
    const k = 1 - Math.exp(-step * 7), turn = aim.yaw - this.yaw
    this.yaw += Math.atan2(Math.sin(turn), Math.cos(turn)) * k
    this.pitch += (aim.pitch - this.pitch) * k
    const size = guideArrowSize.value * THREE.MathUtils.clamp(back / FULL_SIZE_AT, 0.8, 3), bob = Math.sin(this.t * 2.2) * 0.07
    camera.updateMatrixWorld()
    this.foot.copy(v.object.position)
    const nose = this.pitch < 0 ? stood(this.pitch) * NOSE_ROOM * size : 0
    this.span.top = 0.8 * size; this.span.bottom = this.span.top + nose
    const roof = this.envelope.top - this.foot.y + OVER_ROOF * size + nose
    const base = Number.isFinite(ownGem.lift) ? Math.max(roof, ownGem.lift + MARKER_TOP + OVER_GEM * size + nose) : roof
    this.own = stepOwnMarker(this.own, base + bob, ownMarkerClear.value, this.screenOf, step, this.span)
    this.mesh.position.set(this.foot.x, this.foot.y + this.own.lift, this.foot.z)
    arrowPose(this.yaw, this.pitch, this.view.copy(this.mesh.position).sub(this.cam), this.mesh.quaternion)
    this.mesh.scale.setScalar(size)
    this.look.fade.value = w.shown * this.own.opacity
    this.mesh.visible = this.look.fade.value > 0.01
    if (guideHue.value !== this.hue) { this.hue = guideHue.value; this.look.tint.value.set(guideColor()) }
    this.look.scale.value = hotExposureDim(this.game.renderer.toneMappingExposure)
  }

  private hide(): void { this.mesh.visible = false; this.own = null }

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
