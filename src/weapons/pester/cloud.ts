/**
 * How a Pester looks: a soft luminous core inside a drifting swarm of motes.
 *
 * The swarm stretches back along its motion, breathes slowly, tightens and brightens as it
 * closes on its target, and scatters outward when it ends. There is no face and no body: it
 * speaks through motion and brightness only.
 *
 * Every Pester in the game is drawn by two instanced draws: the additive light (cores and
 * motes) and a normally blended haze under each core, which keeps the cloud readable against
 * a bright sky where additive light alone washes out. All motion runs in the vertex shader
 * from a clock; the CPU writes one centre, velocity and brightness per Pester per frame.
 * Nothing is loaded: the sprite is a radial falloff computed per pixel (AGENTS.md: generate
 * it, do not ship it).
 *
 * Motes per Pester follow the graphics level. A level change rewrites one small buffer and
 * compiles nothing. The shaders compile while the world appears (../warm.ts).
 */
import * as THREE from 'three/webgpu'
import { Fn, If, attribute, cos, float, floor, instanceIndex, mix, sin, uniform, uv, vec2, vec3, vec4 } from 'three/tsl'
import { graphicsLevel, levelNumber } from '../../core/quality'
import { createSoftDepthTexture, softParticleDepthFactor } from '../../fx/softDepth'
import { hotExposureNode } from '../../vehicles/skins/hotExposure'
import { attachWaterHalf, waterHalfWeight } from '../../world/water/sideOfSurface'
import { pesterGlow, pesterHue, pesterSize } from './params'

// TSL nodes are dynamically typed; the effect sprites use the same alias.
type N = any // eslint-disable-line @typescript-eslint/no-explicit-any

/** Pesters drawn at once. More than this can exist; the extra ones fly unseen. */
export const CLOUD_ORBS = 32
/** Motes per Pester at the safe, mobile and desktop graphics levels. */
export const CLOUD_MOTES = [6, 14, 26] as const
/** Instances per Pester in the buffers: the core and the most motes any level draws. */
const STRIDE = 1 + CLOUD_MOTES[2]
/** Seconds of travel the slowest motes lag behind: the length of the wake. */
const WAKE = 0.16

/** A repeatable number in 0 to 1 for slot `i`, stream `k`. */
function hash(i: number, k: number): number {
  const x = Math.sin(i * 127.1 + k * 311.7) * 43758.5453
  return x - Math.floor(x)
}

export class PesterCloud {
  readonly light: THREE.Mesh<THREE.InstancedBufferGeometry, THREE.SpriteNodeMaterial>
  readonly haze: THREE.Mesh<THREE.InstancedBufferGeometry, THREE.SpriteNodeMaterial>
  readonly lightBeyond: THREE.Mesh<THREE.InstancedBufferGeometry, THREE.SpriteNodeMaterial>
  readonly hazeBeyond: THREE.Mesh<THREE.InstancedBufferGeometry, THREE.SpriteNodeMaterial>
  private readonly clock: N = uniform(0)
  private readonly color: N = uniform(new THREE.Color())
  private readonly hazeColor: N = uniform(new THREE.Color())
  private readonly size: N = uniform(1)
  /** Per Pester: centre and brightness; velocity and how far it has scattered (0 to 1). */
  private readonly centre = new Float32Array(CLOUD_ORBS * 4)
  private readonly motion = new Float32Array(CLOUD_ORBS * 4)
  private readonly lightCentre: THREE.InstancedBufferAttribute
  private readonly lightMotion: THREE.InstancedBufferAttribute
  private readonly hazeCentre: THREE.InstancedBufferAttribute
  private readonly hazeMotion: THREE.InstancedBufferAttribute
  private readonly role: THREE.InstancedBufferAttribute
  private readonly used = new Array<boolean>(CLOUD_ORBS).fill(false)
  private activeCount = 0
  private readonly detachHalves: (() => void)[]
  private level = -1
  private hue = NaN
  private glow = NaN
  /** Frames left to draw one empty instance, so the shaders compile before a first launch. */
  private warming = 0

  constructor() {
    const plane = new THREE.PlaneGeometry(1, 1)
    const lightGeo = new THREE.InstancedBufferGeometry().copy(plane as unknown as THREE.InstancedBufferGeometry)
    const hazeGeo = new THREE.InstancedBufferGeometry().copy(plane as unknown as THREE.InstancedBufferGeometry)
    plane.dispose()
    const dynamic = (n: number) => new THREE.InstancedBufferAttribute(new Float32Array(n * 4), 4).setUsage(THREE.StreamDrawUsage)
    this.lightCentre = dynamic(CLOUD_ORBS * STRIDE)
    this.lightMotion = dynamic(CLOUD_ORBS * STRIDE)
    this.hazeCentre = dynamic(CLOUD_ORBS)
    this.hazeMotion = dynamic(CLOUD_ORBS)
    // Fixed per slot: two random numbers, the role (0 core, 1 mote, -1 unused at this
    // graphics level) and how far the mote lags behind the centre (0 to 1).
    const roleData = new Float32Array(CLOUD_ORBS * STRIDE * 4)
    for (let i = 0; i < CLOUD_ORBS * STRIDE; i++) {
      roleData[i * 4] = hash(i, 1)
      roleData[i * 4 + 1] = hash(i, 2)
    }
    this.role = new THREE.InstancedBufferAttribute(roleData, 4)
    lightGeo.setAttribute('pcCentre', this.lightCentre)
    lightGeo.setAttribute('pcMotion', this.lightMotion)
    lightGeo.setAttribute('pcRole', this.role)
    hazeGeo.setAttribute('pcCentre', this.hazeCentre)
    hazeGeo.setAttribute('pcMotion', this.hazeMotion)
    lightGeo.instanceCount = 0
    hazeGeo.instanceCount = 0

    const t: N = this.clock
    const centre: N = attribute('pcCentre', 'vec4'), motion: N = attribute('pcMotion', 'vec4'), role: N = attribute('pcRole', 'vec4')
    const energy = centre.w, scatter = motion.w
    const a = role.x, b = role.y, kind = role.z, lag = role.w
    const isCore = kind.lessThan(0.5).toVar()
    // Each Pester breathes on its own slow clock; skip trig on disabled/dead mote slots.
    const live = kind.greaterThan(-0.5).select(1, 0).mul(energy.greaterThan(0).select(1, 0)).toVar()
    const breathe = Fn(() => {
      const out = float(1).toVar()
      If(live.greaterThan(0.5), () => {
        const orb = floor(float(instanceIndex).mul(1 / STRIDE))
        out.assign(sin(t.mul(0.9).add(orb.mul(1.7))).mul(0.12).add(1))
      })
      return out
    })().toVar()
    // Skip mote wander trig and wake math on core slots and unused/dead mote slots.
    const lightPos = Fn(() => {
      const out = centre.xyz.toVar()
      If(live.greaterThan(0.5).and(isCore.not()), () => {
        const ab = a.add(b).toVar()
        const wander = vec3(
          sin(t.mul(a.mul(1.3).add(0.7)).add(a.mul(40))),
          sin(t.mul(b.mul(1.1).add(0.6)).add(b.mul(40))).mul(0.7),
          cos(t.mul(ab.mul(0.6).add(0.8)).add(ab.mul(40))),
        )
        const reach = this.size.mul(b.mul(0.65).add(0.35)).mul(breathe).mul(mix(1.3, 0.75, energy)).mul(scatter.mul(4).add(1))
        const wake = motion.xyz.mul(lag.mul(lag).mul(-WAKE))
        out.addAssign(wander.mul(reach).add(wake))
      })
      return out
    })().toVar()
    // Skip twinkle sin() on core slots (which ignore moteWeight) and disabled/dead slots.
    const twinkle = Fn(() => {
      const out = float(1).toVar()
      If(live.greaterThan(0.5).and(isCore.not()), () => {
        out.assign(sin(t.mul(b.mul(5).add(3)).add(a.mul(60))).mul(0.3).add(0.7))
      })
      return out
    })().toVar()
    const fade = float(1).sub(scatter)
    const moteSize = this.size.mul(a.mul(0.28).add(0.2)).mul(float(1).sub(lag.mul(0.5)))
    const coreSize = this.size.mul(2.6).mul(breathe).mul(scatter.mul(1.5).add(1))
    const side = isCore.select(coreSize, moteSize).mul(live)
    const bright = energy.mul(0.7).add(0.5)
    const moteWeight = twinkle.mul(float(1).sub(lag.mul(0.6)))
    const coreFlag = isCore.select(float(1), float(0))
    const pQuad: N = uv().mul(2).sub(1)
    const makeLight = (half: 'near' | 'far' | 'auto') => {
      const m = new THREE.SpriteNodeMaterial({
        name: half === 'far' ? 'gear pester light beyond water' : 'gear pester light',
        transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
      })
      // Evaluate waterHalfWeight only on live instances (skipping 10 wave sines on disabled mote slots),
      // collapsing wrong-half quads to zero size to halve Pester fragment fill on water worlds.
      const hw: N = Fn(() => {
        const out = float(0).toVar()
        If(live.greaterThan(0.5), () => { out.assign(waterHalfWeight(lightPos, half)) })
        return out
      })().toVar()
      // Pack per-instance brightness into vInfo.w to drop the separate vCol vec3 varying.
      const vInfo: N = vec4(coreFlag as N, moteWeight as N, fade.mul(hw) as N, bright as N).toVarying('vPesterInfo')
      const sideScaled: N = side.mul(hw).toVar()
      const vLightSize: N = sideScaled.toVarying('vPesterLightSize')
      const lightDepthTex = createSoftDepthTexture()
      // Guard both radial falloff and soft depth reads inside r2 < 1.0 && alpha > 0.001 (#684).
      const lightShaded = Fn(() => {
        const alpha = float(0).toVar()
        const soft = float(1).toVar()
        const pv = pQuad.toVar()
        const r2 = pv.dot(pv).toVar()
        If(r2.lessThan(1.0).and(vInfo.z.greaterThan(0.001)), () => {
          const edge = float(1).sub(r2.sqrt()).toVar()
          const edge2 = edge.mul(edge).toVar()
          If(vInfo.x.greaterThan(0.5), () => {
            const edge4 = edge2.mul(edge2).toVar()
            alpha.assign(edge2.mul(0.75).add(edge4.mul(edge4).mul(0.6)).mul(vInfo.z).clamp(0, 1))
          }).Else(() => {
            alpha.assign(edge2.mul(vInfo.y).mul(vInfo.z).clamp(0, 1))
          })
          soft.assign(softParticleDepthFactor(vLightSize.mul(0.4), {
            depthTex: lightDepthTex,
            nearFade: true,
            nearStart: 0.35,
            nearEnd: 1.2,
            minRange: 0.25,
            maxRange: 1.5,
          }))
        })
        return vec2(alpha, soft)
      })().toVar()
      m.positionNode = lightPos
      m.scaleNode = vec2(sideScaled, sideScaled)
      // AdditiveBlending: scale RGB color directly by soft depth factor (#684).
      m.colorNode = this.color.mul(hotExposureNode()).mul(vInfo.w).mul(lightShaded.y)
      m.opacityNode = lightShaded.x
      return m
    }

    const hazeCentre: N = attribute('pcCentre', 'vec4'), hazeMotion: N = attribute('pcMotion', 'vec4')
    const hazeSide = this.size.mul(2.4).mul(hazeCentre.w.greaterThan(0).select(1, 0)).mul(hazeMotion.w.mul(1.5).add(1))
    const makeHaze = (half: 'near' | 'far' | 'auto') => {
      const m = new THREE.SpriteNodeMaterial({
        name: half === 'far' ? 'gear pester haze beyond water' : 'gear pester haze',
        transparent: true, depthWrite: false,
      })
      const hw: N = Fn(() => {
        const out = float(0).toVar()
        If(hazeCentre.w.greaterThan(0), () => { out.assign(waterHalfWeight(hazeCentre.xyz, half)) })
        return out
      })().toVar()
      const vAlpha: N = float(0.6).mul(float(1).sub(hazeMotion.w)).mul(hw).toVarying('vPesterHaze')
      const hSide: N = hazeSide.mul(hw).toVar()
      const vHazeSize: N = hSide.toVarying('vPesterHazeSize')
      const hazeDepthTex = createSoftDepthTexture()
      const hazeOpacity = Fn(() => {
        const out = float(0).toVar()
        const pv = pQuad.toVar()
        const r2 = pv.dot(pv).toVar()
        If(r2.lessThan(1.0).and(vAlpha.greaterThan(0.001)), () => {
          const edge = float(1).sub(r2.sqrt()).toVar()
          const depthSoft = softParticleDepthFactor(vHazeSize.mul(0.55), {
            depthTex: hazeDepthTex,
            nearFade: true,
            nearStart: 0.4,
            nearEnd: 1.4,
            minRange: 0.35,
            maxRange: 2.5,
          })
          out.assign(edge.mul(edge.sqrt()).mul(vAlpha).mul(depthSoft))
        })
        return out
      })()
      m.positionNode = hazeCentre.xyz
      m.scaleNode = vec2(hSide, hSide)
      // Use CPU-premultiplied hazeColor uniform instead of a uniform-only vec3 varying.
      m.colorNode = this.hazeColor
      m.opacityNode = hazeOpacity
      return m
    }

    const lightMat = makeLight('auto')
    const hazeMat = makeHaze('auto')
    this.light = new THREE.Mesh(lightGeo, lightMat)
    this.lightBeyond = new THREE.Mesh(lightGeo, lightMat)
    this.haze = new THREE.Mesh(hazeGeo, hazeMat)
    this.hazeBeyond = new THREE.Mesh(hazeGeo, hazeMat)
    for (const m of [this.light, this.haze]) { m.frustumCulled = false; m.visible = false }
    this.haze.renderOrder = 3
    this.light.renderOrder = 4
    // Each sprite picks its half by its centre: the core and haze at the Pester's centre, a mote
    // within reach of it (see heights), so both far halves draw only while a Pester could be
    // past the sea from the camera's side.
    const extent = { read: (out: { min: number; max: number; empty: boolean }) => this.heights(out) }
    this.detachHalves = [
      attachWaterHalf(this.haze, this.hazeBeyond, 3, undefined, extent),
      attachWaterHalf(this.light, this.lightBeyond, 4, undefined, extent),
    ]
    this.retier()
  }

  /** A place for one more Pester, or -1 when all are taken: that one flies unseen. */
  take(): number {
    const slot = this.used.indexOf(false)
    if (slot >= 0) { this.used[slot] = true; this.activeCount++ }
    return slot
  }

  free(slot: number): void {
    if (slot < 0 || slot >= CLOUD_ORBS) return
    if (this.used[slot]) { this.used[slot] = false; this.activeCount-- }
    this.centre[slot * 4 + 3] = 0
    const lc = this.lightCentre.array as Float32Array
    for (let k = 0; k < STRIDE; k++) lc[(slot * STRIDE + k) * 4 + 3] = 0
  }

  /**
   * Where a Pester is this frame. `energy` runs from a little above 0 (far from its target)
   * to 1 (about to catch it) and `scatter` from 0 to 1 as it ends.
   */
  set(slot: number, x: number, y: number, z: number, vx: number, vy: number, vz: number, energy: number, scatter: number): void {
    if (slot < 0 || slot >= CLOUD_ORBS) return
    if (!Number.isFinite(x + y + z)) return
    const i = slot * 4
    const safeE = Number.isFinite(energy) ? Math.max(1e-3, energy) : 1e-3
    const safeS = Number.isFinite(scatter) ? Math.min(1, Math.max(0, scatter)) : 0
    this.centre[i] = x; this.centre[i + 1] = y; this.centre[i + 2] = z; this.centre[i + 3] = safeE
    this.motion[i] = Number.isFinite(vx) ? vx : 0
    this.motion[i + 1] = Number.isFinite(vy) ? vy : 0
    this.motion[i + 2] = Number.isFinite(vz) ? vz : 0
    this.motion[i + 3] = safeS
  }

  /**
   * The heights the sprite centres of every live Pester can reach: a mote wanders at most 0.7 of
   * its reach vertically (reach at most size * 1.12 breathe * 1.3 * 5 scattered, about 7.3 size)
   * and trails its wake behind (|vy| * WAKE). Unknown while warming: the empty instance draws.
   */
  private heights(out: { min: number; max: number; empty: boolean }): boolean {
    if (this.warming > 0) return false
    const reach = 5.2 * pesterSize.value
    let lo = Infinity, hi = -Infinity
    for (let o = 0; o < CLOUD_ORBS; o++) {
      if (!this.used[o]) continue
      const y = this.centre[o * 4 + 1], r = reach + Math.abs(this.motion[o * 4 + 1]) * WAKE
      if (!Number.isFinite(y) || !Number.isFinite(r)) return false
      if (y - r < lo) lo = y - r
      if (y + r > hi) hi = y + r
    }
    out.empty = !(lo <= hi)
    out.min = lo; out.max = hi
    return true
  }

  /** Whether the cloud is drawn or has warm-up frames left: update must run until it is not. */
  get drawing(): boolean { return this.warming > 0 || this.light.visible }

  /** Draw one empty instance for a few frames, so the shaders compile before a first launch. */
  warm(): void {
    this.warming = 2
  }

  /** Once per frame, after every `set`: upload what changed. */
  update(time: number): void {
    if (this.activeCount === 0 && this.warming === 0) {
      if (this.light.visible) {
        this.light.visible = this.haze.visible = false
        this.light.geometry.instanceCount = 0
        this.haze.geometry.instanceCount = 0
      }
      return
    }
    const orbs = this.activeCount > 0 ? this.used.lastIndexOf(true) + 1 : 0
    const drawn = orbs > 0 ? orbs : this.warming > 0 ? 1 : 0
    if (this.warming > 0) this.warming--
    this.light.visible = this.haze.visible = drawn > 0
    this.light.geometry.instanceCount = drawn * STRIDE
    this.haze.geometry.instanceCount = drawn
    if (drawn === 0) return
    this.clock.value = time
    const sz = pesterSize.value
    if (this.size.value !== sz) this.size.value = sz
    if (this.hue !== pesterHue.value || this.glow !== pesterGlow.value) {
      this.hue = pesterHue.value
      this.glow = pesterGlow.value
      // Full saturation and a modest brightness: brighter than this tone maps to white, not blue.
      this.color.value.setHSL(this.hue / 360, 1, 0.55).multiplyScalar(1.5 * this.glow)
      this.hazeColor.value.copy(this.color.value).multiplyScalar(0.45)
    }
    if (this.level !== levelNumber(graphicsLevel.value)) this.retier()
    // Copy only live orbs and active tier motes (freed orbs already have zeroed energy).
    const activeStride = 1 + CLOUD_MOTES[this.level]
    const lc = this.lightCentre.array as Float32Array, lm = this.lightMotion.array as Float32Array
    const hc = this.hazeCentre.array as Float32Array, hm = this.hazeMotion.array as Float32Array
    for (let o = 0; o < drawn; o++) {
      const s = o * 4
      const cx = this.centre[s], cy = this.centre[s + 1], cz = this.centre[s + 2], cw = this.centre[s + 3]
      const mx = this.motion[s], my = this.motion[s + 1], mz = this.motion[s + 2], mw = this.motion[s + 3]
      hc[s] = cx; hc[s + 1] = cy; hc[s + 2] = cz; hc[s + 3] = cw
      hm[s] = mx; hm[s + 1] = my; hm[s + 2] = mz; hm[s + 3] = mw
      if (!this.used[o]) continue
      const base = o * STRIDE * 4
      for (let k = 0; k < activeStride; k++) {
        const d = base + k * 4
        lc[d] = cx; lc[d + 1] = cy; lc[d + 2] = cz; lc[d + 3] = cw
        lm[d] = mx; lm[d + 1] = my; lm[d + 2] = mz; lm[d + 3] = mw
      }
    }
    const lightN = drawn * STRIDE * 4, hazeN = drawn * 4
    this.lightCentre.clearUpdateRanges(); this.lightCentre.addUpdateRange(0, lightN); this.lightCentre.needsUpdate = true
    this.lightMotion.clearUpdateRanges(); this.lightMotion.addUpdateRange(0, lightN); this.lightMotion.needsUpdate = true
    this.hazeCentre.clearUpdateRanges(); this.hazeCentre.addUpdateRange(0, hazeN); this.hazeCentre.needsUpdate = true
    this.hazeMotion.clearUpdateRanges(); this.hazeMotion.addUpdateRange(0, hazeN); this.hazeMotion.needsUpdate = true
  }

  dispose(): void {
    for (const detach of this.detachHalves) detach()
    for (const m of [this.lightBeyond, this.hazeBeyond]) { m.dispose(); m.material.dispose() }
    for (const m of [this.light, this.haze]) { m.removeFromParent(); m.dispose(); m.geometry.dispose(); m.material.dispose() }
  }

  /** Set which motes exist at this graphics level. */
  private retier(): void {
    this.level = levelNumber(graphicsLevel.value)
    const motes = CLOUD_MOTES[this.level]
    const invMotes = 1 / Math.max(1, motes - 1)
    const r = this.role.array as Float32Array
    for (let o = 0; o < CLOUD_ORBS; o++) {
      const base = o * STRIDE * 4
      for (let k = 0; k < STRIDE; k++) {
        const d = base + k * 4
        r[d + 2] = k === 0 ? 0 : k <= motes ? 1 : -1
        // Spread the lag evenly over the motes drawn, so a thin swarm still has a wake.
        r[d + 3] = k === 0 ? 0 : (k - 1) * invMotes
      }
    }
    this.role.needsUpdate = true
  }
}
