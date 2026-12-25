/**
 * Extract highlights before reducing the image, then filter the bright texture with
 * five Karis groups on the first descent. Reconstruct with normalized 3x3 tents.
 * Phones use three levels. Cinematic and Ultra add horizontal streaks from d2.
 */
import {
  ClampToEdgeWrapping,
  HalfFloatType,
  LinearFilter,
  Node,
  NodeMaterial,
  NodeUpdateType,
  QuadMesh,
  RenderTarget,
  RendererUtils,
  Vector2,
  type WebGPURenderer,
} from 'three/webgpu'
import {
  Fn,
  If,
  Loop,
  int,
  context,
  float,
  luminance,
  max,
  min,
  mix,
  nodeObject,
  passTexture,
  texture,
  uniform,
  uv,
  vec2,
  vec3,
  vec4,
  wgslFn,
} from 'three/tsl'
import { deferTextureDispose } from '../../core/textureLifecycle'
import { enableF16, useShaderF16 } from '../../core/shaderF16'

// Multiply each tap by its small weight before summing so even 65000-nit HDR pixels never overflow f16.
const bloomKaris5F16 = wgslFn(`
fn bloomKaris5F16(
  b0In: vec3<f32>, b1In: vec3<f32>, b2In: vec3<f32>, b3In: vec3<f32>, b4In: vec3<f32>,
  chromaIn: f32
) -> vec4<f32> {
  let cw = f16(clamp(chromaIn, 0.0, 1.0));
  let lumW = vec3<f16>(0.2126h, 0.7152h, 0.0722h);
  let g0 = vec3<f16>(b0In);
  let kw0 = 0.5h / (1.0h + mix(dot(g0, lumW), max(g0.x, max(g0.y, g0.z)), cw));
  let g1 = vec3<f16>(b1In);
  let kw1 = 0.125h / (1.0h + mix(dot(g1, lumW), max(g1.x, max(g1.y, g1.z)), cw));
  let g2 = vec3<f16>(b2In);
  let kw2 = 0.125h / (1.0h + mix(dot(g2, lumW), max(g2.x, max(g2.y, g2.z)), cw));
  let g3 = vec3<f16>(b3In);
  let kw3 = 0.125h / (1.0h + mix(dot(g3, lumW), max(g3.x, max(g3.y, g3.z)), cw));
  let g4 = vec3<f16>(b4In);
  let kw4 = 0.125h / (1.0h + mix(dot(g4, lumW), max(g4.x, max(g4.y, g4.z)), cw));

  let wSum = max(kw0 + kw1 + kw2 + kw3 + kw4, 1e-5h);
  let res = (g0 * kw0 + g1 * kw1 + g2 * kw2 + g3 * kw3 + g4 * kw4) / wSum;
  return vec4<f32>(vec3<f32>(res), 1.0);
}
`)

const bloomDownF16 = wgslFn(`
fn bloomDownF16(cIn: vec3<f32>, d0In: vec3<f32>, d1In: vec3<f32>, d2In: vec3<f32>, d3In: vec3<f32>) -> vec4<f32> {
  let sum = vec3<f16>(cIn) * 0.5h + vec3<f16>(d0In) * 0.125h + vec3<f16>(d1In) * 0.125h + vec3<f16>(d2In) * 0.125h + vec3<f16>(d3In) * 0.125h;
  return vec4<f32>(vec3<f32>(sum), 1.0);
}
`)

const bloomUpF16 = wgslFn(`
fn bloomUpF16(baseIn: vec3<f32>, lowerIn: vec3<f32>, wIn: vec2<f32>) -> vec3<f32> {
  return vec3<f32>(vec3<f16>(baseIn) * f16(wIn.x) + vec3<f16>(lowerIn) * f16(wIn.y));
}
`)

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type N = any

const _idleMaterial = new NodeMaterial()
const _quadMesh = new QuadMesh(_idleMaterial)
const _size = new Vector2()
let _rendererState: unknown

export const BLOOM_MIPS = 5
export const BLOOM_TENT = { corner: 1 / 16, edge: 2 / 16, center: 4 / 16 } as const
const DOWN_NAMES = ['Bloom.down1', 'Bloom.down2', 'Bloom.down3', 'Bloom.down4'] as const
const UP_NAMES = ['Bloom.up0', 'Bloom.up1', 'Bloom.up2', 'Bloom.up3'] as const

/** High-energy floor in prefiltered mip d2 above which horizontal anamorphic streaks engage. */
export const ANAMORPHIC_HOT_FLOOR = 0.85

export interface FastBloomOptions {
  /**
   * Optional UV-parameterized source sampler for the area filter.
   * When omitted, Pass 1 falls back to sampling `inputNode` once with the same chroma-aware
   * soft-knee threshold.
   */
  sampleAt?: (uvNode: N) => N
  chromaWeight?: N
  knee?: N
  anamorphic?: N
  /** Omit the horizontal lens streak shader on levels below Cinematic. */
  leanPrefilter?: boolean
  /**
   * Maximum pyramid depth to allocate and compile (clamped to `[3, BLOOM_MIPS]`, default `BLOOM_MIPS = 5`).
   * Passing `maxMips: 3` on `lite` tiers eliminates 4 unused render targets (`d3`, `d4`, `u2`, `u3`)
   * and 4 unused bloom pipelines (`Bloom.down3`, `Bloom.down4`, `Bloom.up2`, `Bloom.up3`) (#151, #445).
   */
  maxMips?: number
}

/** Pure CPU reference for the chroma-aware brightness metric (`mix(luma, max3, chromaWeight)`). */
export function bloomChromaMetric(r: number, g: number, b: number, chromaWeight: number): number {
  const cr = r > 0 ? r : 0
  const cg = g > 0 ? g : 0
  const cb = b > 0 ? b : 0
  const luma = 0.2126 * cr + 0.7152 * cg + 0.0722 * cb
  const peak = Math.max(cr, cg, cb)
  const w = Math.max(0, Math.min(1, chromaWeight))
  return luma + (peak - luma) * w
}

/** Pure CPU reference for the C1-continuous chroma-aware soft-knee threshold extraction. */
export function evalBloomSoftKnee(
  r: number,
  g: number,
  b: number,
  threshold: number,
  knee: number,
  chromaWeight: number,
): [number, number, number] {
  const cr = r > 0 ? r : 0
  const cg = g > 0 ? g : 0
  const cb = b > 0 ? b : 0
  const v = bloomChromaMetric(cr, cg, cb, chromaWeight)
  const k = Math.max(1e-4, knee)
  const rq = Math.max(0, Math.min(2 * k, v - threshold + k))
  const soft = (rq * rq) / (4 * k)
  const excess = Math.max(soft, v - threshold)
  if (excess <= 0 || v <= 1e-5) return [0, 0, 0]
  const scale = Math.min(1, (excess * 1.5) / v)
  return [cr * scale, cg * scale, cb * scale]
}

/**
 * Pure CPU reference for the Jimenez (2014) 5-group Karis average on 13 taps
 * `[a,b,c, d,e, f,g,h, i,j, k,l,m]`, verifying firefly suppression and uniform energy preservation.
 */
export function evalKaris13Tap(
  taps: readonly (readonly [number, number, number])[],
  threshold: number,
  knee: number,
  chromaWeight: number,
): [number, number, number] {
  const [a, b, c, d, e, f, g, h, i, j, k, l, m] = taps.map(([r, g, b]) => evalBloomSoftKnee(r, g, b, threshold, knee, chromaWeight))
  const avg4 = (
    p0: readonly [number, number, number],
    p1: readonly [number, number, number],
    p2: readonly [number, number, number],
    p3: readonly [number, number, number],
  ): [number, number, number] => [
    (p0[0] + p1[0] + p2[0] + p3[0]) * 0.25,
    (p0[1] + p1[1] + p2[1] + p3[1]) * 0.25,
    (p0[2] + p1[2] + p2[2] + p3[2]) * 0.25,
  ]
  const groups: readonly [readonly [number, number, number], number][] = [
    [avg4(d, e, i, j), 0.5],
    [avg4(a, b, f, g), 0.125],
    [avg4(b, c, g, h), 0.125],
    [avg4(f, g, k, l), 0.125],
    [avg4(g, h, l, m), 0.125],
  ]
  let sr = 0, sg = 0, sb = 0, wSum = 0
  for (const [t, weight] of groups) {
    const peak = bloomChromaMetric(t[0], t[1], t[2], chromaWeight)
    const kw = weight / (1 + peak)
    sr += t[0] * kw
    sg += t[1] * kw
    sb += t[2] * kw
    wSum += kw
  }
  const inv = 1 / Math.max(wSum, 1e-5)
  return [sr * inv, sg * inv, sb * inv]
}

export class FastBloomNode extends Node {
  static get type(): string { return 'FastBloomNode' }

  readonly inputNode: N
  readonly strength: N
  readonly radius: N
  readonly threshold: N
  readonly smoothWidth: N
  readonly chromaWeight: N
  readonly anamorphic: N
  readonly updateBeforeType = NodeUpdateType.FRAME

  private readonly _sampleAt?: (uvNode: N) => N
  private readonly _leanPrefilter: boolean
  private readonly _maxMips: number
  private _resolutionScale = 0.25
  private _maxBaseSize = 0
  private _activeMips = BLOOM_MIPS
  private _lastActiveMips = -1
  private _lastW = -1
  private _lastH = -1
  private _lastScale = -1
  private _lastMaxBase = -1
  private _wasActive = true
  /** Exposed arrays so PostChain.ownedTargets() parks and disposes every target. */
  readonly _downTargets: RenderTarget[] = []
  readonly _upTargets: RenderTarget[] = []
  /** Exposed material fields matching coveredPipelines.registerCoveredPassNode(). */
  _highPassFilterMaterial: NodeMaterial | null = null
  _separableBlurMaterials: NodeMaterial[] = []

  private readonly _baseSize = uniform(new Vector2(1, 1))
  private readonly _cellSize = uniform(new Vector2(1, 1))
  private readonly _srcInvSize: { value: Vector2 } = uniform(new Vector2(1 / 1920, 1 / 1080))
  private readonly _baseHalfInvSize: { value: Vector2 } = uniform(new Vector2(0.5, 0.5))
  private readonly _streakStep: { value: Vector2 } = uniform(new Vector2(2.2 / 120, 0))
  private readonly _downInvSizes: Array<{ value: Vector2 }> = []
  private readonly _upInvSizes: Array<{ value: Vector2 }> = []
  private readonly _upWeights = uniform(new Vector2(0.325, 0.675))
  private readonly _finalWeights = uniform(new Vector2(0.325, 0.675))
  private readonly _inv4Knee = uniform(1 / (4 * 0.01))
  private readonly _anamorphicGain = uniform(0)
  private _lastRad = Number.NaN
  private _lastStr = Number.NaN
  private _lastSmooth = Number.NaN
  private _lastAna = Number.NaN
  private readonly _textureOutput: N

  constructor(
    inputNode: N,
    strength: N = 1,
    radius: N = 0.5,
    threshold: N = 0.8,
    options: FastBloomOptions = {},
  ) {
    super('vec4')
    this.inputNode = inputNode
    this.strength = strength?.isNode ? strength : uniform(strength)
    this.radius = radius?.isNode ? radius : uniform(radius)
    this.threshold = threshold?.isNode ? threshold : uniform(threshold)
    this.smoothWidth = options.knee?.isNode ? options.knee : uniform(options.knee ?? 0.01)
    this.chromaWeight = options.chromaWeight?.isNode ? options.chromaWeight : uniform(options.chromaWeight ?? 0)
    this.anamorphic = options.anamorphic?.isNode ? options.anamorphic : uniform(options.anamorphic ?? 0)
    this._sampleAt = options.sampleAt
    this._leanPrefilter = Boolean(options.leanPrefilter)
    this._maxMips = Math.max(3, Math.min(BLOOM_MIPS, Math.round(options.maxMips ?? BLOOM_MIPS)))
    this._activeMips = this._maxMips

    const opts = {
      depthBuffer: false,
      type: HalfFloatType,
      minFilter: LinearFilter,
      magFilter: LinearFilter,
      wrapS: ClampToEdgeWrapping,
      wrapT: ClampToEdgeWrapping,
      generateMipmaps: false,
    }
    for (let i = 0; i < this._maxMips; i++) {
      const rt = new RenderTarget(1, 1, opts)
      rt.texture.name = i === 0 ? 'FastBloom.bright' : `FastBloom.d${i}`
      rt.texture.generateMipmaps = false
      this._downTargets.push(rt)
      if (i > 0) this._downInvSizes.push(uniform(new Vector2(1, 1)))
    }
    for (let i = 0; i < this._maxMips - 1; i++) {
      const rt = new RenderTarget(1, 1, opts)
      rt.texture.name = `FastBloom.u${i}`
      rt.texture.generateMipmaps = false
      this._upTargets.push(rt)
      this._upInvSizes.push(uniform(new Vector2(1, 1)))
    }
    this._textureOutput = passTexture(this as never, this._upTargets[0].texture)
  }

  getTextureNode(): N { return this._textureOutput }

  get activeMips(): number { return this._activeMips }

  get maxMips(): number { return this._maxMips }

  setResolutionScale(scale: number): this {
    this._resolutionScale = scale
    return this
  }

  getResolutionScale(): number { return this._resolutionScale }

  /** Cap the base bloom target's long edge (0 = uncapped) while preserving aspect ratio. */
  setMaxBaseSize(maxDim: number): this {
    this._maxBaseSize = Math.max(0, Math.floor(maxDim))
    return this
  }

  setSize(width: number, height: number): void {
    const safeSrcW = Math.max(1, width)
    const safeSrcH = Math.max(1, height)
    let w = Math.max(1, Math.floor(width * this._resolutionScale))
    let h = Math.max(1, Math.floor(height * this._resolutionScale))
    if (this._maxBaseSize > 0) {
      const longEdge = Math.max(w, h)
      if (longEdge > this._maxBaseSize) {
        const k = this._maxBaseSize / longEdge
        w = Math.max(1, Math.floor(w * k))
        h = Math.max(1, Math.floor(h * k))
      }
    }
    // A parked PostChain graph shrinks all bloom targets to 1x1; verify actual target dimensions
    // so reactivating at the exact same viewport restores the full pyramid instead of staying 1x1.
    if (
      width === this._lastW && height === this._lastH
      && this._resolutionScale === this._lastScale && this._maxBaseSize === this._lastMaxBase
      && this._downTargets[0].width === w && this._downTargets[0].height === h
      && this._upTargets[0].width === w && this._upTargets[0].height === h
    ) return
    this._lastW = width
    this._lastH = height
    this._lastScale = this._resolutionScale
    this._lastMaxBase = this._maxBaseSize
    this._baseSize.value.set(w, h)
    this._cellSize.value.set(safeSrcW / w, safeSrcH / h)
    this._srcInvSize.value.set(1 / safeSrcW, 1 / safeSrcH)
    const maxMips = this._maxMips
    // On mobile phones (0.25x scale -> base <= 440 px, e.g. 346x156) or maxMips === 3, keep a lean
    // 3-level pyramid (skipping tiny d3/d4/u2/u3 passes).
    const activeMips = Math.min(maxMips, this._resolutionScale <= 0.25 && w <= 440 && h <= 440 ? 3 : maxMips)
    this._activeMips = activeMips
    this._baseHalfInvSize.value.set(0.5 / w, 0.5 / h)
    for (let i = 0; i < maxMips; i++) {
      if (this._downTargets[i].width !== w || this._downTargets[i].height !== h) {
        this._downTargets[i].setSize(w, h)
      }
      if (i < maxMips - 1) {
        if (this._upTargets[i].width !== w || this._upTargets[i].height !== h) {
          this._upTargets[i].setSize(w, h)
        }
      }
      if (i === 2) {
        // Horizontal streak tap spacing on mip d2 (~1/16 res -> ~10% screen span across 7 taps).
        this._streakStep.value.set(2.2 / Math.max(1, w), 0)
      }
      if (i > 0) this._downInvSizes[i - 1].value.set(1 / this._downTargets[i - 1].width, 1 / this._downTargets[i - 1].height)
      if (i > 0) {
        this._upInvSizes[i - 1].value.set(1 / w, 1 / h)
      }
      w = Math.max(1, Math.floor(w / 2))
      h = Math.max(1, Math.floor(h / 2))
    }
  }

  updateBefore(frame: N): boolean | undefined {
    const renderer = frame.renderer as WebGPURenderer | null
    if (!renderer || !this._highPassFilterMaterial) return undefined
    const str = Number(this.strength?.value ?? 1)
    const active = str > 1e-4
    if (!active && !this._wasActive) return undefined
    _rendererState = RendererUtils.resetRendererState(renderer, _rendererState as never)
    try {
      const size = renderer.getDrawingBufferSize(_size)
      this.setSize(size.width, size.height)

      if (!active) {
        // Clear final bloom target once when transitioning off so downstream reads black, then skip all passes.
        this._wasActive = false
        renderer.setRenderTarget(this._upTargets[0])
        renderer.clearColor()
        renderer.setRenderTarget(null)
        return undefined
      }
      this._wasActive = true
      const rad = Number(this.radius?.value ?? 0.5)
      const ana = Number(this.anamorphic?.value ?? 0)
      if (rad !== this._lastRad || str !== this._lastStr || ana !== this._lastAna || this._activeMips !== this._lastActiveMips) {
        this._lastRad = rad
        this._lastStr = str
        this._lastAna = ana
        this._lastActiveMips = this._activeMips
        // Energy-conserving pyramid blend weights across the Dual-Kawase tent upsample chain.
        const w = Math.min(0.86, Math.max(0.35, rad * 0.45 + 0.48))
        this._upWeights.value.set(1 - w, w)
        this._finalWeights.value.set((1 - w) * str, w * str)
        this._anamorphicGain.value = this._activeMips >= BLOOM_MIPS && !this._leanPrefilter && ana > 1e-4 ? ana * str * 0.42 : 0
      }
      const smooth = Math.max(1e-4, Number(this.smoothWidth.value ?? 0.01))
      if (smooth !== this._lastSmooth) {
        this._lastSmooth = smooth
        this._inv4Knee.value = 1 / (4 * smooth)
      }

      // 1. Bright-pass extraction (area average of soft-knee highlights).
      renderer.setRenderTarget(this._downTargets[0])
      _quadMesh.material = this._highPassFilterMaterial
      _quadMesh.name = 'Bloom.bright'
      _quadMesh.render(renderer)

      // 2. Dual-Kawase downsamples. When a >3-mip pyramid drops to 3 active mips dynamically on a
      // small viewport, write down2 directly into _upTargets[2] (same dimensions as _downTargets[2])
      // so up1 reads it cleanly without running down3/4 or up3/2. When maxMips === 3, downCount is 2
      // and up1 already reads _downTargets[2] directly.
      const downCount = this._maxMips - 1
      if (this._activeMips === 3 && this._maxMips > 3) {
        renderer.setRenderTarget(this._downTargets[1])
        _quadMesh.material = this._separableBlurMaterials[0]
        _quadMesh.name = DOWN_NAMES[0]
        _quadMesh.render(renderer)

        renderer.setRenderTarget(this._upTargets[2])
        _quadMesh.material = this._separableBlurMaterials[1]
        _quadMesh.name = DOWN_NAMES[1]
        _quadMesh.render(renderer)

        // 3. Two 9-tap tent upsamples (u2 -> u1 -> u0).
        for (let i = 1; i >= 0; i--) {
          renderer.setRenderTarget(this._upTargets[i])
          _quadMesh.material = this._separableBlurMaterials[downCount + i]
          _quadMesh.name = UP_NAMES[i]
          _quadMesh.render(renderer)
        }
      } else {
        for (let i = 0; i < downCount; i++) {
          renderer.setRenderTarget(this._downTargets[i + 1])
          _quadMesh.material = this._separableBlurMaterials[i]
          _quadMesh.name = DOWN_NAMES[i]
          _quadMesh.render(renderer)
        }

        // 3. Dual-Kawase tent upsamples (d_{M-1} -> u_{M-2} -> ... -> u0).
        for (let i = downCount - 1; i >= 0; i--) {
          renderer.setRenderTarget(this._upTargets[i])
          _quadMesh.material = this._separableBlurMaterials[downCount + i]
          _quadMesh.name = UP_NAMES[i]
          _quadMesh.render(renderer)
        }
      }

      renderer.setRenderTarget(null)
    } finally {
      _quadMesh.material = _idleMaterial
      RendererUtils.restoreRendererState(renderer, _rendererState as never)
    }
  }

  setup(builder: N): N {
    const sharedContext = builder?.getSharedContext ? context(builder.getSharedContext()) : null

    const bloomMetric = (rgb: N): N => {
      const luma = luminance(rgb)
      const peak = max(rgb.r, max(rgb.g, rgb.b))
      return mix(luma, peak, this.chromaWeight)
    }

    const softThreshold = (rgb: N): N => {
      const c = max(rgb, vec3(0)).toVar()
      const v = bloomMetric(c).toVar()
      const k = this.smoothWidth
      const rq = v.sub(this.threshold).add(k).clamp(float(0), k.mul(2)).toVar()
      const soft = rq.mul(rq).mul(this._inv4Knee)
      const excess = max(soft, v.sub(this.threshold)).max(float(0))
      const gain = min(float(1), excess.mul(1.5).div(max(v, float(1e-5))))
      return c.mul(gain)
    }

    // Integrate every overlapping pixel, including fractional boundary pixels at
    // non-integer ratios. A depth lookup at the same pixel centre keeps a small
    // foreground lamp from borrowing the sky mask of its neighbour. UVs and the
    // accumulated area stay f32 even on shader-f16 devices.
    const brightFn = Fn(() => {
      const sample = this._sampleAt
      if (!sample) return vec4(softThreshold(this.inputNode.rgb), 1)
      const cell = this._cellSize as N
      const index = uv().mul(this._baseSize).floor().toVar()
      const lo = index.mul(cell).toVar()
      const hi = index.add(1).mul(cell).toVar()
      const first = lo.floor().toVar()
      const count = hi.ceil().sub(first).toVar()
      const sum = vec3(0).toVar()
      Loop({ start: 0, end: int(count.y), type: 'int', name: 'iy' } as never, ({ iy }: N) => {
        Loop({ start: 0, end: int(count.x), type: 'int', name: 'ix' } as never, ({ ix }: N) => {
          const corner = first.add(vec2(float(ix), float(iy))).toVar()
          const overlap = min(corner.add(1), hi).sub(max(corner, lo)).toVar()
          const rgb = sample(corner.add(0.5).mul(this._srcInvSize))
          sum.addAssign(softThreshold(rgb).mul(overlap.x.mul(overlap.y)))
        })
      })
      return vec4(sum.div(cell.x.mul(cell.y)), 1)
    })
    const brightMat = new NodeMaterial()
    if (sharedContext) brightMat.contextNode = sharedContext
    brightMat.name = 'Bloom.bright'
    brightMat.fragmentNode = brightFn()
    brightMat.needsUpdate = true
    this._highPassFilterMaterial = brightMat

    // The 13 taps now read a continuous field of extracted light. Each four-tap
    // group gets its own inverse brightness weight. Never threshold a second time.
    const karis = (src: N, p: N, inv: N, bNode: N): N => {
      const dx = inv.x, dy = inv.y
      const sample = (at: N) => src.sample(at).level(float(0)).rgb
      const a = sample(p.add(vec2(dx.mul(-2), dy.mul(2)))).toVar()
      const b = sample(p.add(vec2(float(0), dy.mul(2)))).toVar()
      const c = sample(p.add(vec2(dx.mul(2), dy.mul(2)))).toVar()
      const d = sample(p.add(vec2(dx.negate(), dy))).toVar()
      const e = sample(p.add(vec2(dx, dy))).toVar()
      const f = sample(p.add(vec2(dx.mul(-2), float(0)))).toVar()
      const g = sample(p).toVar()
      const h = sample(p.add(vec2(dx.mul(2), float(0)))).toVar()
      const i = sample(p.add(vec2(dx.negate(), dy.negate()))).toVar()
      const j = sample(p.add(vec2(dx, dy.negate()))).toVar()
      const k = sample(p.add(vec2(dx.mul(-2), dy.mul(-2)))).toVar()
      const l = sample(p.add(vec2(float(0), dy.mul(-2)))).toVar()
      const m = sample(p.add(vec2(dx.mul(2), dy.mul(-2)))).toVar()

      const b0 = d.add(e).add(i).add(j).mul(0.25).toVar()
      const b1 = a.add(b).add(f).add(g).mul(0.25).toVar()
      const b2 = b.add(c).add(g).add(h).mul(0.25).toVar()
      const b3 = f.add(g).add(k).add(l).mul(0.25).toVar()
      const b4 = g.add(h).add(l).add(m).mul(0.25).toVar()

      if (useShaderF16(bNode)) {
        enableF16(bNode)
        return bloomKaris5F16({
          b0In: b0, b1In: b1, b2In: b2, b3In: b3, b4In: b4,
          chromaIn: this.chromaWeight,
        })
      }

      const kw0 = float(0.5).div(float(1).add(bloomMetric(b0))).toVar()
      const kw1 = float(0.125).div(float(1).add(bloomMetric(b1))).toVar()
      const kw2 = float(0.125).div(float(1).add(bloomMetric(b2))).toVar()
      const kw3 = float(0.125).div(float(1).add(bloomMetric(b3))).toVar()
      const kw4 = float(0.125).div(float(1).add(bloomMetric(b4))).toVar()
      const wSum = kw0.add(kw1).add(kw2).add(kw3).add(kw4).max(1e-5)
      const out = b0.mul(kw0)
        .add(b1.mul(kw1))
        .add(b2.mul(kw2))
        .add(b3.mul(kw3))
        .add(b4.mul(kw4))
        .div(wSum)
      return vec4(out, 1)
    }

    const maxMips = this._maxMips
    const downCount = maxMips - 1
    const mats: NodeMaterial[] = []

    // First descent uses Karis. The remaining levels use five Kawase taps.
    // Hoist linear UV offsets to vertex varyings so fragments skip 4 scalar add/sub ops per pixel.
    for (let i = 0; i < downCount; i++) {
      const src = texture(this._downTargets[i].texture)
      const inv = this._downInvSizes[i] as N
      const p0: N = uv()
      const pLo: N = p0.sub(inv)
      const pHi: N = p0.add(inv)
      const vUv: N = p0.toVarying('vBloomDC')
      const vBounds: N = vec4(pLo.x, pLo.y, pHi.x, pHi.y).toVarying('vBloomDB')
      const downFn = Fn((_: unknown[], b: N) => {
        if (i === 0) return karis(src, vUv, inv, b)
        const c = src.sample(vUv).level(float(0)).rgb
        const d0 = src.sample(vBounds.xy).level(float(0)).rgb
        const d1 = src.sample(vec2(vBounds.z, vBounds.y)).level(float(0)).rgb
        const d2 = src.sample(vec2(vBounds.x, vBounds.w)).level(float(0)).rgb
        const d3 = src.sample(vBounds.zw).level(float(0)).rgb
        if (useShaderF16(b)) {
          enableF16(b)
          return bloomDownF16({ cIn: c, d0In: d0, d1In: d1, d2In: d2, d3In: d3 })
        }
        return vec4(c.mul(0.5).add(d0.add(d1).add(d2).add(d3).mul(0.125)), 1)
      })
      const mat = new NodeMaterial()
      if (sharedContext) mat.contextNode = sharedContext
      mat.name = DOWN_NAMES[i]
      mat.fragmentNode = downFn()
      mat.needsUpdate = true
      mats.push(mat)
    }

    // The four half-texel samples of the final base implement the same
    // 1:2:1 tent exactly, since this read and its destination share a grid.
    const upWeights = this._upWeights as N
    const finalWeights = this._finalWeights as N
    const baseHalfInv = this._baseHalfInvSize as N
    const includeAnamorphic = !this._leanPrefilter && maxMips >= BLOOM_MIPS
    const streakTex = includeAnamorphic ? texture(this._downTargets[2].texture) : null
    const streakStep = this._streakStep as N
    const anamorphicGain = this._anamorphicGain as N

    const hotOnly = (rgb: N): N => {
      const p = bloomMetric(rgb).toVar()
      const excess = p.sub(ANAMORPHIC_HOT_FLOOR).max(float(0))
      return rgb.mul(excess.div(max(p, float(1e-5))))
    }

    for (let i = 0; i < downCount; i++) {
      const baseTex = texture(this._downTargets[i].texture)
      const lowerTex = texture(i === downCount - 1 ? this._downTargets[maxMips - 1].texture : this._upTargets[i + 1].texture)
      const o = this._upInvSizes[i] as N
      const isFinal = i === 0
      const use4TapBase = isFinal
      const useAnamorphic = isFinal && includeAnamorphic
      const p0: N = uv()
      const lLo: N = p0.sub(o)
      const lHi: N = p0.add(o)
      const vLower: N = vec4(lLo.x, lLo.y, lHi.x, lHi.y).toVarying('vBloomUL')
      const bLo: N = use4TapBase ? p0.sub(baseHalfInv) : null
      const bHi: N = use4TapBase ? p0.add(baseHalfInv) : null
      const vBase: N = use4TapBase
        ? vec4(bLo.x, bLo.y, bHi.x, bHi.y).toVarying('vBloomUB0')
        : p0.toVarying('vBloomUB')
      const vCenter: N = p0.toVarying('vBloomCenter')
      const upFn = Fn((_: unknown[], b: N) => {
        const tap = (at: N) => lowerTex.sample(at).level(float(0)).rgb
        const corners = tap(vLower.xy).add(tap(vLower.zy)).add(tap(vLower.xw)).add(tap(vLower.zw))
        const edges = tap(vec2(vLower.x, vCenter.y)).add(tap(vec2(vLower.z, vCenter.y)))
          .add(tap(vec2(vCenter.x, vLower.y))).add(tap(vec2(vCenter.x, vLower.w)))
        const lower = corners.mul(BLOOM_TENT.corner).add(edges.mul(BLOOM_TENT.edge)).add(tap(vCenter).mul(BLOOM_TENT.center))
        const base = (at: N) => baseTex.sample(at).level(float(0)).rgb
        const fine = use4TapBase
          ? base(vBase.xy).add(base(vBase.zy)).add(base(vBase.xw)).add(base(vBase.zw)).mul(0.25)
          : base(vBase)
        const weights = isFinal ? finalWeights : upWeights
        let out: N
        if (useShaderF16(b)) {
          enableF16(b)
          out = (bloomUpF16({ baseIn: fine, lowerIn: lower, wIn: weights }) as N).toVar()
        } else {
          out = fine.mul(weights.x).add(lower.mul(weights.y)).toVar()
        }
        if (useAnamorphic && streakTex) {
          // Uniform branch: 0 extra texture fetches on Medium/High/mobile or when post.bloomAnamorphic == 0.
          If(anamorphicGain.greaterThan(0.001), () => {
            const st1 = streakStep
            const st2 = streakStep.mul(2)
            const st3 = streakStep.mul(3)
            const c0 = hotOnly(streakTex.sample(vCenter).level(float(0)).rgb).mul(0.20)
            const c1 = hotOnly(streakTex.sample(vCenter.sub(st1)).level(float(0)).rgb)
              .add(hotOnly(streakTex.sample(vCenter.add(st1)).level(float(0)).rgb)).mul(0.21)
            const c2 = hotOnly(streakTex.sample(vCenter.sub(st2)).level(float(0)).rgb)
              .add(hotOnly(streakTex.sample(vCenter.add(st2)).level(float(0)).rgb)).mul(0.13)
            const c3 = hotOnly(streakTex.sample(vCenter.sub(st3)).level(float(0)).rgb)
              .add(hotOnly(streakTex.sample(vCenter.add(st3)).level(float(0)).rgb)).mul(0.06)
            const rawStreak = c0.add(c1).add(c2).add(c3).toVar()
            // Subtle optical lens coating tint toward cool anamorphic blue-white while keeping emitter hue.
            const streak = mix(rawStreak, rawStreak.mul(vec3(0.84, 0.94, 1.16)), 0.35)
            out.addAssign(streak.mul(anamorphicGain))
          })
        }
        return vec4(out, 1)
      })
      const mat = new NodeMaterial()
      if (sharedContext) mat.contextNode = sharedContext
      mat.name = UP_NAMES[i]
      mat.fragmentNode = upFn()
      mat.needsUpdate = true
      mats.push(mat)
    }

    this._separableBlurMaterials = mats
    return this._textureOutput
  }

  dispose(): void {
    for (const rt of this._downTargets) deferTextureDispose(rt)
    for (const rt of this._upTargets) deferTextureDispose(rt)
    this._highPassFilterMaterial?.dispose()
    for (const m of this._separableBlurMaterials) m.dispose()
    super.dispose()
  }
}

export function fastBloom(
  inputNode: N,
  strength: N = 1,
  radius: N = 0.5,
  threshold: N = 0.8,
  options: FastBloomOptions = {},
): FastBloomNode {
  return new FastBloomNode(nodeObject(inputNode), strength, radius, threshold, options)
}
