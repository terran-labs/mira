/**
 * Depth- and normal-aware bilateral AO filter, liquid-medium AO/shimmer suppression, and
 * frame-varying temporal dither phase (#667).
 *
 * Eliminates screen-locked "dirt on glass" speckles in molten lava, deep water, and air:
 *  - `submergedAoFactor`: fades ambient occlusion smoothly to 0 in opaque lava (and deep turbid
 *    water) where micro-crevice AO adds only screen-space noise.
 *  - `heatShimmerFactor`: disables air-above-lava heat shimmer while the lens is submerged in lava.
 *  - `bilateralAoSample` / `BilateralAONode`: 9-tap depth- and normal-aware spatial bilateral
 *    filter at half resolution with zero static noise textures (used by Cinematic GTAO and folded
 *    into Ultra's existing SSGI output pass with zero extra render target).
 *  - `temporalDitherOffset`: 64-frame Jimenez/R2 temporal IGN phase so screen-space dithers never
 *    lock onto the glass in motion.
 */
import {
  LinearFilter, Node, NodeMaterial, NodeUpdateType, QuadMesh, RedFormat, RenderTarget, RendererUtils,
  UnsignedByteType, Vector2, type Camera, type NodeBuilder,
} from 'three/webgpu'
import {
  Fn, If, abs, clamp, dot, exp, float, inverseSqrt, isBackgroundDepth, max, passTexture,
  perspectiveDepthToViewZ, projectionDepth, reference, uv, vec2,
} from 'three/tsl'
import { deferTextureDispose } from '../../core/textureLifecycle'

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type N = any

const clamp01 = (x: number): number => (x > 0 ? (x < 1 ? x : 1) : 0)
function smooth01(e0: number, e1: number, x: number): number {
  const t = clamp01((x - e0) / (e1 - e0))
  return t * t * (3 - 2 * t)
}

/**
 * Ambient-occlusion visibility factor across media (0..1):
 *  - Air: 1.
 *  - Lava: smoothly fades to 0 as the lens enters opaque molten lava (`amount >= 0.35` is strictly 0).
 *  - Water: keeps shallow seabed AO readable, fading smoothly to 0 in deep turbid water (10..28 m).
 */
export function submergedAoFactor(kind: 'water' | 'lava' | null | undefined, amount: number, depth: number): number {
  const a = Number.isFinite(amount) ? clamp01(amount) : 0
  if (!kind || a <= 0) return 1
  if (kind === 'lava') return 1 - smooth01(0, 0.35, a)
  const d = Number.isFinite(depth) ? Math.max(0, depth) : 0
  return 1 - smooth01(10, 28, d) * a
}

/**
 * Air heat-shimmer factor (0..1): active only in dry air above lava (`hasLava` true); strictly 0
 * whenever the camera lens is submerged in lava or fully under liquid.
 */
export function heatShimmerFactor(
  hasLava: boolean,
  lensKind: 'water' | 'lava' | null | undefined,
  submergedAmount: number,
  cover: 'above' | 'under' | 'split' | null,
): number {
  if (!hasLava || lensKind === 'lava' || cover === 'under') return 0
  const a = Number.isFinite(submergedAmount) ? clamp01(submergedAmount) : 0
  return 1 - smooth01(0, 0.25, a)
}

/** Frame cycle for temporal IGN offsets (keeps float32 screenCoordinate + offset exact). */
export const TEMPORAL_DITHER_CYCLE = 64

/**
 * Jorge Jimenez / R2 per-frame 2D offset for interleavedGradientNoise in `[0, 64)`.
 * Decorrelates screen-space dither/jitter across consecutive frames so no static grain locks
 * onto the viewport while moving.
 */
export function temporalDitherOffset(frameIndex: number, out = { x: 0, y: 0 }): { x: number; y: number } {
  const raw = Number.isFinite(frameIndex) ? Math.floor(frameIndex) : 0
  const k = ((raw % TEMPORAL_DITHER_CYCLE) + TEMPORAL_DITHER_CYCLE) % TEMPORAL_DITHER_CYCLE
  out.x = (k * 5.588238) % TEMPORAL_DITHER_CYCLE
  out.y = (k * 7.139179) % TEMPORAL_DITHER_CYCLE
  return out
}

const temporalState = { active: false, frame: 0 }

/** Called by PostChain each frame to advertise whether temporal antialiasing (TAAU) is active. */
export function setTemporalDitherActive(active: boolean, frame?: number): void {
  temporalState.active = active
  if (frame !== undefined && Number.isFinite(frame)) temporalState.frame = frame
}

export function isTemporalDitherActive(): boolean {
  return temporalState.active
}

/** Live temporal IGN offset for world shaders (PCF shadow disk): active only with TAAU so non-TAAU stays steady. */
export function currentTemporalDitherOffset(out = { x: 0, y: 0 }): { x: number; y: number } {
  if (!temporalState.active) {
    out.x = 0
    out.y = 0
    return out
  }
  return temporalDitherOffset(temporalState.frame, out)
}

const BILATERAL_TAPS: readonly (readonly [number, number, number])[] = [
  [-1, -1, 0.40], [0, -1, 0.65], [1, -1, 0.40],
  [-1, 0, 0.65], [1, 0, 0.65],
  [-1, 1, 0.40], [0, 1, 0.65], [1, 1, 0.40],
]

/**
 * 9-tap depth- and normal-aware bilateral filter for half-resolution screen-space AO.
 * Preserves sharp geometry creases while removing GTAO/SSGI 5x5 magic-square and white-noise
 * speckles without using a noise texture.
 */
export function bilateralAoSample(
  aoTex: N,
  depthTex: N,
  normalTex: N,
  near: N,
  far: N,
  invScreenSize: N,
): N {
  return Fn(() => {
    const p: N = uv().toVar()
    const out = float(1).toVar()
    const centerRawD = projectionDepth(depthTex.sample(p).level(float(0)).r, near, far).toVar()
    If(isBackgroundDepth(centerRawD).not(), () => {
      const centerAo = aoTex.sample(p).level(float(0)).r.toVar()
      const centerZ = perspectiveDepthToViewZ(centerRawD, near, far).negate().toVar()
      const rawCenterN = normalTex.sample(p).level(float(0)).rgb.toVar()
      const centerLenSq = dot(rawCenterN, rawCenterN).toVar()
      const hasNormal = centerLenSq.greaterThan(1e-4)
      const centerN = rawCenterN.mul(inverseSqrt(max(centerLenSq, 1e-6))).toVar()
      // 2.5 full-res pixels = 1.25 half-res texels: spans a smooth ~4.5x4.5 half-res footprint via bilinear taps.
      const step = invScreenSize.mul(2.5).toVar()
      const depthTol = max(centerZ.mul(0.08), float(0.2)).toVar()
      const sum = float(centerAo).toVar()
      const wSum = float(1).toVar()

      for (const [ox, oy, wSpace] of BILATERAL_TAPS) {
        const q = clamp(p.add(vec2(step.x.mul(ox), step.y.mul(oy))), vec2(0.001), vec2(0.999)).toVar()
        const sRawD = projectionDepth(depthTex.sample(q).level(float(0)).r, near, far).toVar()
        If(isBackgroundDepth(sRawD).not(), () => {
          const sZ = perspectiveDepthToViewZ(sRawD, near, far).negate()
          const dz = abs(sZ.sub(centerZ))
          const wDepth = exp(max(dz.negate().div(depthTol), float(-12))).toVar()
          const wNorm = float(1).toVar()
          If(hasNormal, () => {
            const sRawN = normalTex.sample(q).level(float(0)).rgb.toVar()
            const sLenSq = dot(sRawN, sRawN)
            const cosN = clamp(dot(centerN, sRawN).mul(inverseSqrt(max(sLenSq, 1e-6))), 0, 1).toVar()
            const n2 = cosN.mul(cosN).toVar()
            wNorm.assign(n2.mul(n2))
          })
          const w = float(wSpace).mul(wDepth).mul(wNorm).toVar()
          sum.addAssign(aoTex.sample(q).level(float(0)).r.mul(w))
          wSum.addAssign(w)
        })
      }
      out.assign(clamp(sum.div(max(wSum, float(1e-4))), 0, 1))
    })
    return out
  })()
}

const _idleMaterial = /*@__PURE__*/ new NodeMaterial()
const _quad = /*@__PURE__*/ new QuadMesh(_idleMaterial)
const _size = /*@__PURE__*/ new Vector2()
let _state: N

/**
 * Self-contained half-res bilateral AO denoise pass (mirrors ContactShadowNode's clean quad
 * lifecycle so it never inherits scene-material setup context and skips work while inactive).
 */
export class BilateralAONode extends Node {
  static get type(): string { return 'BilateralAONode' }

  resolutionScale = 0.5
  private readonly target = new RenderTarget(1, 1, {
    depthBuffer: false,
    format: RedFormat,
    type: UnsignedByteType,
    minFilter: LinearFilter,
    magFilter: LinearFilter,
    generateMipmaps: false,
  })
  private readonly _material = new NodeMaterial()
  private readonly texture: N
  private readonly near: N
  private readonly farPlane: N
  private built?: { renderer: unknown; reversed: boolean }
  private warmed = false

  constructor(
    private readonly aoTex: N,
    private readonly depthNode: N,
    private readonly normalNode: N,
    camera: Camera,
    private readonly invScreenSize: N,
    private readonly active: { value: number },
    private readonly covered: () => boolean = () => false,
  ) {
    super('float')
    this.updateBeforeType = NodeUpdateType.FRAME
    this.near = reference('near', 'float', camera)
    this.farPlane = reference('far', 'float', camera)
    this.target.texture.name = 'Filtered AO'
    this._material.name = 'AO Filter'
    this.texture = passTexture(this as never, this.target.texture)
  }

  getTextureNode(): N { return this.texture }

  setSize(width: number, height: number): void {
    this.target.setSize(
      Math.max(1, Math.floor(width * this.resolutionScale)),
      Math.max(1, Math.floor(height * this.resolutionScale)),
    )
  }

  shouldDraw(): boolean {
    return !this.warmed || this.covered() || this.active.value > 0.5
  }

  override updateBefore(frame: N): undefined {
    if (!this.shouldDraw()) return undefined
    this.warmed = true
    const renderer = frame.renderer
    _state = RendererUtils.resetRendererState(renderer, _state)
    try {
      const size = renderer.getDrawingBufferSize(_size)
      this.setSize(size.width, size.height)
      _quad.material = this._material
      _quad.name = 'AO Filter'
      renderer.setClearColor(0xffffff, 1)
      renderer.setRenderTarget(this.target)
      _quad.render(renderer)
    } finally {
      _quad.material = _idleMaterial
      RendererUtils.restoreRendererState(renderer, _state)
    }
    return undefined
  }

  override setup(builder: NodeBuilder): N {
    const renderer = builder.renderer as N
    const reversed = renderer.reversedDepthBuffer === true
    if (this.built && this.built.renderer === renderer && this.built.reversed === reversed) {
      return this.texture
    }
    this.built = { renderer, reversed }
    this._material.fragmentNode = bilateralAoSample(
      this.aoTex,
      this.depthNode,
      this.normalNode,
      this.near,
      this.farPlane,
      this.invScreenSize,
    )
    this._material.needsUpdate = true
    return this.texture
  }

  override dispose(): void {
    this.built = undefined
    super.dispose()
    deferTextureDispose(this.target)
    this._material.dispose()
  }
}
