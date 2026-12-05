/**
 * Scorches where gear struck solid ground: a ragged blob lying on the surface that glows at
 * its rim while hot, cools to a faint, patchy mark (fx.impact.scorchDark), then fades. A bounded pool; a busy scene reuses the
 * oldest. The CPU writes a mark once, when it is made; its age, shape and colour are worked
 * out on the GPU from its birth time, so an idle pool costs one draw and no uploads.
 *
 * Blended as premultiplied light over a darkening: out = glow + under * (1 - darkness), so one
 * pass both burns the ground and lights it.
 */
import * as T from 'three/webgpu'
import { Fn, If, atan, attribute, exp, float, mx_noise_float, positionView, positionWorld, smoothstep, uniform, uv, vec2 } from 'three/tsl'
import { impactScorchDark } from './params'
import { hotExposureNode } from '../../vehicles/skins/hotExposure'
import { attachWaterHalf, waterHalfWeight } from '../../world/water/sideOfSurface'

type N = any // TSL's arithmetic nodes are dynamically typed.
const UP = new T.Vector3(0, 0, 1)
export const SCORCH_CAPACITY = 32

export class ScorchMarks {
  readonly mesh: T.InstancedMesh
  readonly beyond: T.InstancedMesh
  readonly clock = uniform(0)
  /** How many of the pool's slots are used: fewer at lower quality, 0 for none. */
  limit = SCORCH_CAPACITY
  private readonly state: T.InstancedBufferAttribute
  private readonly glow: T.InstancedBufferAttribute
  private next = 0
  private used = 0
  private readonly place = new T.Object3D()
  private readonly turn = new T.Quaternion()
  private readonly detachHalf: () => void

  constructor() {
    const g = new T.PlaneGeometry(1, 1)
    this.state = new T.InstancedBufferAttribute(new Float32Array(SCORCH_CAPACITY * 4), 4).setUsage(T.StreamDrawUsage)
    this.glow = new T.InstancedBufferAttribute(new Float32Array(SCORCH_CAPACITY * 3), 3).setUsage(T.StreamDrawUsage)
    for (let i = 0; i < SCORCH_CAPACITY; i++) this.state.setXYZW(i, -1e4, 1, 0, 0)
    g.setAttribute('scorchState', this.state); g.setAttribute('scorchGlow', this.glow)
    const s: N = attribute('scorchState', 'vec4') // birth, life, seed, darkness
    const age: N = this.clock.sub(s.x), life: N = s.y.max(0.1)
    const p: N = uv().mul(2).sub(1), r: N = p.length(), a: N = atan(p.y, p.x.add(vec2(1e-6, 0).x))
    // Ragged and blended (owner, 30 November 2026): the outline wanders with two octaves of
    // world-space noise as well as its angular wobble, the edge fades over a wide band, and the
    // inside is patchy, darkest at a few burnt spots rather than an even disc.
    const ground: N = positionWorld.xz.add(s.z.mul(37))
    const coarse: N = mx_noise_float(ground.mul(1.3))
    // Distance-guard fine 5.5/m scorch grain past 40..80 m where it falls below a pixel.
    const fine: N = Fn(() => {
      const out = float(0).toVar()
      const fade = float(1).sub(smoothstep(40, 80, positionView.length()))
      If(fade.greaterThan(0.001), () => {
        out.assign(mx_noise_float(ground.mul(5.5)).mul(fade))
      })
      return out
    })()
    const edge: N = float(0.36).add(a.mul(5).add(s.z.mul(6.28)).sin().mul(0.03)).add(a.mul(11).add(s.z.mul(17)).sin().mul(0.015))
      .add(coarse.mul(0.09)).add(fine.mul(0.035))
    const soft: N = float(1).sub(smoothstep(edge.sub(0.3), edge.add(0.04), r))
    const patchy: N = smoothstep(-0.55, 0.65, fine.mul(0.7).add(coarse.mul(0.5))).mul(0.75).add(0.25)
    const core: N = float(1).sub(smoothstep(0, edge, r).mul(0.45))
    const inside: N = soft.mul(patchy).mul(core)
    const band: N = r.sub(edge.sub(0.04)).div(0.035)
    const rim: N = exp(band.mul(band).negate())
    const rays: N = a.mul(6.5).add(s.z.mul(20)).sin().abs().pow(16).mul(float(1).sub(smoothstep(edge, edge.add(0.5), r))).mul(smoothstep(edge.sub(0.1), edge, r))
    const live: N = age.greaterThanEqual(0).and(age.lessThan(life)).select(float(1), float(0))
    const heat: N = exp(age.max(0).negate().div(0.15))
    const fade: N = float(1).sub(smoothstep(life.mul(0.55), life, age))
    const baseColor: N = attribute('scorchGlow', 'vec3').mul(heat.mul(rim.mul(2.4))).mul(live).mul(hotExposureNode())
    const dark: N = uniform(impactScorchDark.value).onFrameUpdate(() => impactScorchDark.value)
    const baseOpacity: N = inside.max(rays.mul(0.4).mul(patchy)).mul(s.w).mul(dark).mul(fade).mul(smoothstep(0, 0.08, age)).mul(live)
    const makeMaterial = (half: 'near' | 'far') => {
      const m = new T.MeshBasicNodeMaterial({ name: half === 'far' ? 'gear scorch beyond water' : 'gear scorch', transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 })
      m.blending = T.CustomBlending; m.blendSrc = T.OneFactor; m.blendDst = T.OneMinusSrcAlphaFactor
      const w: N = waterHalfWeight(positionWorld, half)
      m.colorNode = baseColor.mul(w)
      m.opacityNode = baseOpacity.mul(w)
      m.fog = false
      return m
    }
    this.mesh = new T.InstancedMesh(g, makeMaterial('near'), SCORCH_CAPACITY)
    this.mesh.frustumCulled = false; this.mesh.renderOrder = 2; this.mesh.count = 0
    this.mesh.instanceMatrix.setUsage(T.StreamDrawUsage)
    const hidden = new T.Matrix4().makeScale(0, 0, 0)
    for (let i = 0; i < SCORCH_CAPACITY; i++) this.mesh.setMatrixAt(i, hidden)
    this.beyond = new T.InstancedMesh(g, makeMaterial('far'), SCORCH_CAPACITY)
    this.beyond.instanceMatrix = this.mesh.instanceMatrix; this.beyond.count = 0
    this.detachHalf = attachWaterHalf(this.mesh, this.beyond, 2)
  }

  /** A scorch at `at`, lying on unit `normal`, `size` m across, lasting `life` s, glowing `glow`. */
  emit(at: T.Vector3, normal: T.Vector3, size: number, life: number, glow: T.Color, darkness: number, seed: number): void {
    if (this.limit <= 0 || !(life > 0)) return
    const cap = Math.min(this.limit, SCORCH_CAPACITY)
    const i = this.next % cap; this.next = i + 1
    if (i + 1 > this.used) this.used = i + 1
    const liveCount = Math.min(this.used, cap)
    this.mesh.count = liveCount; this.beyond.count = liveCount
    this.place.position.copy(at).addScaledVector(normal, 0.04)
    this.place.quaternion.setFromUnitVectors(UP, normal).multiply(this.turn.setFromAxisAngle(UP, seed * Math.PI * 2))
    this.place.scale.setScalar(size); this.place.updateMatrix()
    this.mesh.setMatrixAt(i, this.place.matrix); this.mesh.instanceMatrix.addUpdateRange(i * 16, 16); this.mesh.instanceMatrix.needsUpdate = true
    this.state.setXYZW(i, this.clock.value, life, seed, darkness); this.state.addUpdateRange(i * 4, 4); this.state.needsUpdate = true
    this.glow.setXYZ(i, glow.r, glow.g, glow.b); this.glow.addUpdateRange(i * 3, 3); this.glow.needsUpdate = true
  }

  /** Carry the marks across a world seam. */
  shift(dx: number, dz: number): void {
    if (this.used === 0) return
    const m = new T.Matrix4()
    for (let i = 0; i < this.used; i++) {
      this.mesh.getMatrixAt(i, m)
      m.elements[12] += dx; m.elements[14] += dz
      this.mesh.setMatrixAt(i, m)
    }
    this.mesh.instanceMatrix.clearUpdateRanges()
    this.mesh.instanceMatrix.addUpdateRange(0, this.used * 16)
    this.mesh.instanceMatrix.needsUpdate = true
  }

  dispose(): void { this.detachHalf(); this.beyond.dispose(); (this.beyond.material as T.Material).dispose(); this.mesh.removeFromParent(); this.mesh.geometry.dispose(); (this.mesh.material as T.Material).dispose() }
}
