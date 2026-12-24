/**
 * The light the gear's plasma throws on the world (issue 825): the ground a bolt passes over, the
 * bodywork it leaves, the rock it bursts on. Real lights would rebuild every lit shader when their
 * number changes, so this lights what is already drawn: a volume round each bolt or burst reads the
 * frame's depth, finds the surface behind each pixel, and raises that surface's own colour by how
 * near the plasma is and how squarely it faces it. Snow stays snow and grass stays grass, in green
 * light, with the texture kept, which a disc of colour laid on the ground cannot do.
 *
 * Desktop only: where the frame's depth may not be read (core/midPassCopy.ts) nothing is built and
 * the impacts' soft ground discs (ImpactFx) stand in. Drawn before the water, so a lit bed is seen
 * through it as the bed is.
 */
import * as THREE from 'three/webgpu'
import { Fn, If, attribute, cameraPosition, cross, dFdx, dFdy, dot, float, max, normalize, positionWorld, smoothstep, uniform, varying, vec3 } from 'three/tsl'
import type { Game } from '../../core/Game'
import { midPassCopyAllowed } from '../../core/midPassCopy'
import { createSoftDepthTexture, softParticlesActiveNow } from '../../fx/softDepth'
import { keepVelocity } from '../../fx/post/keepVelocity'
import { hotExposureNode } from '../../vehicles/skins/hotExposure'
import { WATER_RENDER_ORDER } from '../../world/terrain/volcanics'
import { warmGear } from '../warm'
import { plasmaLight, plasmaLightDetail } from './params'
import { boundSegment, sceneAlongRay } from './PlasmaVolumes'

type N = any // TSL's arithmetic nodes are dynamically typed.
export const PLASMA_LIGHTS = 24
const STRIDE = 12

export class PlasmaLights {
  readonly mesh: THREE.Mesh | null = null
  private readonly geometry = new THREE.InstancedBufferGeometry()
  private readonly records = new THREE.InstancedInterleavedBuffer(new Float32Array(PLASMA_LIGHTS * STRIDE), STRIDE).setUsage(THREE.StreamDrawUsage)
  private readonly unwarm: () => void = () => {}
  private readonly ahead = new THREE.Vector3()
  private readonly to = new THREE.Vector3()
  private count = 0
  private limit = 0

  constructor(private readonly game: Game) {
    if (!midPassCopyAllowed()) return
    const plane = new THREE.PlaneGeometry(2, 2)
    this.geometry.copy(plane as unknown as THREE.InstancedBufferGeometry)
    plane.dispose()
    this.geometry.deleteAttribute('normal')
    this.geometry.deleteAttribute('uv')
    const names = ['lightTail', 'lightHead', 'lightTint']
    for (let i = 0; i < names.length; i++) this.geometry.setAttribute(names[i], new THREE.InterleavedBufferAttribute(this.records, 4, i * 4))
    this.geometry.instanceCount = 0
    this.mesh = new THREE.Mesh(this.geometry, lightMaterial())
    this.mesh.name = 'gear plasma light'
    this.mesh.frustumCulled = false
    this.mesh.renderOrder = WATER_RENDER_ORDER - 1
    this.mesh.visible = false
    game.scene.add(this.mesh)
    this.unwarm = warmGear(game, [], undefined, () => [this.mesh!])
  }

  /** Whether these light the world now; when not, the impacts' ground discs do it all. They read the depth soft particles read, so they go with those. */
  get active(): boolean { return this.mesh !== null && softParticlesActiveNow() && plasmaLight.value > 0 && plasmaLightDetail.value > 0 }

  begin(): void {
    this.count = 0
    this.limit = this.active ? Math.round(PLASMA_LIGHTS * Math.min(1, plasmaLightDetail.value)) : 0
    if (this.limit > 0) this.game.camera.getWorldDirection(this.ahead)
  }

  /** Light from the segment `a` to `b`, reaching `radius` metres. */
  add(a: THREE.Vector3, b: THREE.Vector3, radius: number, color: THREE.Color, strength: number): void {
    if (this.count >= this.limit || !(strength > 0.002) || !(radius > 0)) return
    // Its quad is laid at the plasma's own depth: behind the lens there is nothing to lay it on.
    const cam = this.game.camera.position
    if (this.to.subVectors(a, cam).dot(this.ahead) < 0.5 || this.to.subVectors(b, cam).dot(this.ahead) < 0.5) return
    const o = this.count * STRIDE, d = this.records.array as Float32Array
    d[o] = a.x; d[o + 1] = a.y; d[o + 2] = a.z; d[o + 3] = radius
    d[o + 4] = b.x; d[o + 5] = b.y; d[o + 6] = b.z; d[o + 7] = 0
    d[o + 8] = color.r; d[o + 9] = color.g; d[o + 10] = color.b; d[o + 11] = strength * plasmaLight.value
    for (let i = o; i < o + STRIDE; i++) if (!Number.isFinite(d[i])) return
    this.count++
  }

  end(): void {
    if (!this.mesh) return
    this.mesh.visible = this.count > 0
    this.geometry.instanceCount = this.count
    if (this.count === 0) return
    this.records.clearUpdateRanges()
    this.records.addUpdateRange(0, this.count * STRIDE)
    this.records.needsUpdate = true
  }

  dispose(): void {
    this.unwarm()
    if (this.mesh) { this.game.scene.remove(this.mesh); (this.mesh.material as THREE.Material).dispose() }
    this.geometry.dispose()
  }
}

function lightMaterial(): THREE.MeshBasicNodeMaterial {
  const m = new THREE.MeshBasicNodeMaterial({ name: 'gear plasma light', transparent: true, depthWrite: false, depthTest: false, side: THREE.DoubleSide, forceSinglePass: true })
  // What is there, plus what is there times this light.
  m.blending = THREE.CustomBlending
  m.blendSrc = THREE.DstColorFactor; m.blendDst = THREE.OneFactor
  m.blendSrcAlpha = THREE.ZeroFactor; m.blendDstAlpha = THREE.OneFactor
  m.fog = false
  // It is light on a surface, not a thing that moves: the ground under it keeps its own history.
  keepVelocity(m)
  const tailR: N = attribute('lightTail', 'vec4'), head: N = attribute('lightHead', 'vec4')
  m.positionNode = boundSegment(tailR.xyz, head.xyz, tailR.w)
  const vTail: N = varying(tailR), vHead: N = varying(head.xyz), vTint: N = varying(attribute('lightTint', 'vec4'))
  const depthTex = createSoftDepthTexture()
  const on = uniform(1).onRenderUpdate(() => (plasmaLight.value > 0 ? 1 : 0))
  m.colorNode = Fn(() => {
    const out = vec3(0).toVar()
    const toFragment = positionWorld.sub(cameraPosition).toVar()
    const far = sceneAlongRay(depthTex, toFragment).toVar()
    const at = cameraPosition.add(normalize(toFragment).mul(far.min(5000))).toVar()
    // The surface's own facing, from its neighbours on screen: taken before any branch, as derivatives must be.
    const facing = cross(dFdx(at), dFdy(at)).toVar()
    const ba = vHead.sub(vTail.xyz).toVar()
    const u = dot(at.sub(vTail.xyz), ba).div(max(dot(ba, ba), 1e-6)).clamp(0, 1)
    const to = vTail.xyz.add(ba.mul(u)).sub(at).toVar()
    const d = to.length().toVar()
    If(d.lessThan(vTail.w).and(far.lessThan(4000)).and(on.greaterThan(0.5)), () => {
      const n = normalize(facing.add(vec3(0, 1e-9, 0))).toVar()
      // Whichever way the derivatives wind, a surface that is seen faces the camera.
      const front = dot(n, toFragment).greaterThan(0).select(n.negate(), n)
      const squarely = dot(front, to.div(max(d, 1e-3))).mul(0.7).add(0.3).clamp(0, 1)
      const q = d.div(vTail.w).toVar()
      const edge = float(1).sub(q.mul(q)).toVar()
      const fall = edge.mul(edge).div(q.mul(q).mul(9).add(1))
      // Nothing within reach of the driver's seat is lit: the cabin never jumps in brightness.
      const cabin = smoothstep(2.2, 4.5, far)
      // The world is dim at night and the eye is open: the same light counts for more there, and noon all but drowns it.
      const night = float(1).div(max(hotExposureNode(), 0.08)).sub(1).mul(2).add(0.42).clamp(0.42, 3)
      out.assign(vTint.xyz.mul(vTint.w).mul(fall).mul(squarely).mul(cabin).mul(night))
    })
    return out
  })()
  m.opacityNode = float(1)
  return m
}
