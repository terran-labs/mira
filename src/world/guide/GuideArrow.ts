/**
 * The guide arrow (#1155): a folded dart of amber light that floats just over the player's own
 * roof and points at what they picked in Search.
 *
 * It is made to sit beside Tag's gem (src/net/ItMarker.ts), never in its place. The gem is an
 * upright green jewel with a halo and a beam, high over whoever is "it". This lies flat, is warm,
 * keeps close to the roof and leans out toward its target, so both can show over one vehicle.
 *
 * Generated: one small mesh and one material, no textures, one draw call.
 */
import * as THREE from 'three/webgpu'
import { attribute, float, mix, normalView, positionViewDirection, uniform, vec3 } from 'three/tsl'
import type { Game, System } from '../../core/Game'
import { retire } from '../../core/retire'
import { ownMarkerClear } from '../../net/itMarkerRules'
import { type Envelope, renderedEnvelope } from '../../ui/nameplates/anchors'
import type { Vehicle } from '../../vehicles/Vehicle'
import { hotExposureDim } from '../../vehicles/skins/hotExposure'
import { registerAcrossWater, unregisterAcrossWater } from '../water/acrossSurface'
import { guideArrow, guideArrowSize, guideColor, guideHue } from './params'
import type { Waypoint } from './waypoint'

/** Metres over the roof, and out from the vehicle's middle toward the target. */
const OVER_ROOF = 0.95, LEAN_OUT = 0.55
/** Steepest it tips up or down (radians), so it still reads as an arrow from behind. */
export const TIP_MOST = 0.6
/** Nearer than this the camera is in or against the vehicle: the chip and the map point instead. */
const CAMERA_LEAST = 2

/** Heading (about +Y, 0 facing -Z) and tip of the arrow for an offset to the target. */
export function arrowAim(dx: number, dy: number, dz: number): { yaw: number; pitch: number } {
  const flat = Math.hypot(dx, dz)
  return { yaw: Math.atan2(-dx, -dz), pitch: Math.max(-TIP_MOST, Math.min(TIP_MOST, Math.atan2(dy, Math.max(flat, 1e-3)))) }
}

/** The dart, nose toward -Z: a raised spine, two swept wings and a deep notch, closed underneath. */
export function buildGuideArrowGeometry(): THREE.BufferGeometry {
  const nose = [0, 0, -1.05], left = [-0.74, 0.02, 0.62], right = [0.74, 0.02, 0.62], notch = [0, 0.02, 0.22]
  const spine = [0, 0.27, 0.16], keel = [0, -0.2, 0.16]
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
  const lit = normalView.y.mul(0.5).add(0.5), facing = normalView.dot(positionViewDirection).abs()
  const body = tint.mul(mix(float(0.22), float(1.5), lit.mul(lit))).add(tint.mul(facing.mul(0.25)))
  const rim = float(1).sub(attribute('ridge', 'float')).pow(7)
  m.colorNode = mix(body, vec3(1.7, 1.55, 1.25), rim.mul(0.85)).mul(scale)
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
    this.mesh.rotation.order = 'YXZ'
    registerAcrossWater(this.mesh, 'origin')
    game.scene.add(this.mesh)
    if (typeof game.hideInCapture === 'function') this.unhide = game.hideInCapture(this.mesh)
  }

  update(dt: number): void {
    const step = Number.isFinite(dt) && dt > 0 ? Math.min(dt, 0.1) : 0
    this.t += step
    const v = this.vehicle(), w = this.waypoint
    if (!v || v.detached || !w.target || !guideArrow.value || !Number.isFinite(w.distance)) { this.mesh.visible = false; return }
    renderedEnvelope(v, this.centre, this.rotation, this.offset, this.envelope, 0)
    const camera = this.game.camera
    camera.getWorldPosition(this.cam)
    if (!(this.cam.distanceTo(this.centre) > CAMERA_LEAST)) { this.mesh.visible = false; return }
    const aim = arrowAim(w.offset.x, w.offset.y, w.offset.z)
    if (!this.mesh.visible) { this.yaw = aim.yaw; this.pitch = aim.pitch }
    // Swing the short way round, quick but never a snap.
    const k = 1 - Math.exp(-step * 7), turn = aim.yaw - this.yaw
    this.yaw += Math.atan2(Math.sin(turn), Math.cos(turn)) * k
    this.pitch += (aim.pitch - this.pitch) * k
    const size = guideArrowSize.value, bob = Math.sin(this.t * 2.2) * 0.07
    this.mesh.position.set(this.centre.x - Math.sin(this.yaw) * LEAN_OUT, this.envelope.top + OVER_ROOF * size + bob, this.centre.z - Math.cos(this.yaw) * LEAN_OUT)
    this.mesh.rotation.set(this.pitch, this.yaw, 0)
    this.mesh.scale.setScalar(size)
    // Never over the middle of the view, where the player aims (the rule Tag's own gem keeps).
    camera.updateMatrixWorld()
    this.offset.copy(this.mesh.position).project(camera)
    const clear = ownMarkerClear.value, off = Math.hypot(this.offset.x * camera.aspect, this.offset.y) * 0.5
    const open = clear > 0 ? THREE.MathUtils.smoothstep(off, clear * 0.7, clear * 1.2) : 1
    this.look.fade.value = w.shown * open
    this.mesh.visible = this.look.fade.value > 0.01
    if (guideHue.value !== this.hue) { this.hue = guideHue.value; this.look.tint.value.set(guideColor()) }
    this.look.scale.value = hotExposureDim(this.game.renderer.toneMappingExposure)
  }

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
