/**
 * TAAUNode: Zero-copy ping-pong Temporal Anti-Aliasing and Upscaling (TAAU) for WebGPU / TSL.
 *
 * Designed for bandwidth-bound mobile GPUs (Galaxy Z Fold8 / Adreno) and desktops:
 *  - Pairs with `scenePass` at `samples: 0` (eliminating 4x MSAA tile bandwidth) and optional
 *    sub-resolution rendering (`renderScale` in 0.5 .. 1.0).
 *  - Applies Halton(2, 3) sub-pixel camera jitter in low-resolution render-pixel units so
 *    consecutive frames sweep across each output pixel footprint.
 *  - Reconstructs at full drawing-buffer resolution into ping-pong history targets, eliminating
 *    both full-screen `copyTextureToTexture` blits that Three's stock `TRAANode` performs per frame.
 *  - Uses 5-tap closest-depth velocity dilation, YCoCg 3x3 variance clipping, and a 5-tap
 *    Catmull-Rom history filter to preserve crisp edges without ghosting.
 */
import {
  ClampToEdgeWrapping,
  HalfFloatType,
  LinearFilter,
  Matrix4,
  Node,
  NodeMaterial,
  NodeUpdateType,
  QuadMesh,
  RenderTarget,
  RendererUtils,
  Vector2,
  WebGPUCoordinateSystem,
  type Camera,
  type Texture,
  type WebGPURenderer,
} from 'three/webgpu'
import {
  Fn,
  If,
  OnAfterRenderPipeline,
  OnBeforeRenderPipeline,
  abs,
  clamp,
  float,
  getScreenPositionFromClip,
  int,
  ivec2,
  max,
  min,
  mix,
  passTexture,
  texture,
  uniform,
  uv,
  vec2,
  vec3,
  vec4,
  velocity,
  wgslFn,
} from 'three/tsl'
import { enableF16, useShaderF16 } from '../../core/shaderF16'
import { deferTextureDispose } from '../../core/textureLifecycle'
import type { CloudBackdrop } from './CloudBackdrop'
import { animalHistoryTargets, isAnimal } from './animalHistory'
import { rgbToYCoCg, yCoCgToRgb } from './temporalColor'

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type N = any

const _idleMaterial = new NodeMaterial()
const _quadMesh = new QuadMesh(_idleMaterial)
const _size = new Vector2()

function halton(index: number, base: number): number {
  let f = 1, r = 0, i = index
  while (i > 0) { f /= base; r += f * (i % base); i = Math.floor(i / base) }
  return r
}
const _haltonOffsets: [number, number][] = Array.from({ length: 16 }, (_, i) => [halton(i + 1, 2), halton(i + 1, 3)])
let _rendererState: unknown

// Fast f16 RGB range check for TAAU Catmull-Rom gating: flat sky/road/cloud neighborhoods
// (L1 RGB span <= 0.006) skip 4 extra history taps without computing YCoCg or variance sqrt first.
const taauIsEdgyF16 = wgslFn(`
fn taauIsEdgyF16(cIn: vec3<f32>, n0In: vec3<f32>, n1In: vec3<f32>, n2In: vec3<f32>, n3In: vec3<f32>) -> f32 {
  let c = vec3<f16>(min(cIn, vec3<f32>(65000.0)));
  let n0 = vec3<f16>(min(n0In, vec3<f32>(65000.0)));
  let n1 = vec3<f16>(min(n1In, vec3<f32>(65000.0)));
  let n2 = vec3<f16>(min(n2In, vec3<f32>(65000.0)));
  let n3 = vec3<f16>(min(n3In, vec3<f32>(65000.0)));
  let mn = min(c, min(min(n0, n1), min(n2, n3)));
  let mx = max(c, max(max(n0, n1), max(n2, n3)));
  return select(0.0, 1.0, dot(mx - mn, vec3<f16>(1.0h)) > 0.006h);
}
`)

// Catmull-Rom 5-tap weights (f in [0, 1]) + weighted RGB blend in hardware f16.
// History targets are HalfFloatType (<= 65504) and weights sum to ~1.0, so f16 never overflows.
const taauCatmullBlendF16 = wgslFn(`
fn taauCatmullBlendF16(
  s0In: vec3<f32>, s1In: vec3<f32>, s2In: vec3<f32>, s3In: vec3<f32>, s4In: vec3<f32>,
  w0In: vec2<f32>, w12In: vec2<f32>, w3In: vec2<f32>
) -> vec3<f32> {
  let w0 = vec2<f16>(w0In);
  let w12 = vec2<f16>(w12In);
  let w3 = vec2<f16>(w3In);
  let cw0 = w12.x * w0.y;
  let cw1 = w0.x * w12.y;
  let cw2 = w12.x * w12.y;
  let cw3 = w3.x * w12.y;
  let cw4 = w12.x * w3.y;
  let invSumW = 1.0h / (w12.x + w12.y - cw2);
  let s0 = vec3<f16>(min(s0In, vec3<f32>(65000.0)));
  let s1 = vec3<f16>(min(s1In, vec3<f32>(65000.0)));
  let s2 = vec3<f16>(min(s2In, vec3<f32>(65000.0)));
  let s3 = vec3<f16>(min(s3In, vec3<f32>(65000.0)));
  let s4 = vec3<f16>(min(s4In, vec3<f32>(65000.0)));
  let sum = s0 * (cw0 * invSumW) + s1 * (cw1 * invSumW) + s2 * (cw2 * invSumW) + s3 * (cw3 * invSumW) + s4 * (cw4 * invSumW);
  return vec3<f32>(max(sum, vec3<f16>(0.0h)));
}
`)

// Fused 5-tap YCoCg neighborhood variance box + history clamp + luminance-weighted anti-flicker
// resolve in hardware f16. Keeps centered variance accumulation in f32 so 60,000-nit solar disc
// borders never overflow f16 or lose precision, while keeping all 6 YCoCg transforms, min/max
// bounds and clamping in half precision. On desktop, finish in f32 so the
// history store is the only rounding step after the blend.
const resolveF16 = (hdr: boolean) => wgslFn(`
fn taauResolveF16(
  curIn: vec3<f32>, n0In: vec3<f32>, n1In: vec3<f32>, n2In: vec3<f32>, n3In: vec3<f32>,
  histIn: vec3<f32>, motionIn: f32
) -> vec3<f32> {
  let c = vec3<f16>(min(curIn, vec3<f32>(65000.0)));
  let coC = c.r - c.b; let tC = c.b + coC * 0.5h; let cgC = c.g - tC;
  let yC = vec3<f16>(tC + cgC * 0.5h, coC, cgC);

  let a0 = vec3<f16>(min(n0In, vec3<f32>(65000.0)));
  let co0 = a0.r - a0.b; let t0 = a0.b + co0 * 0.5h; let cg0 = a0.g - t0;
  let y0 = vec3<f16>(t0 + cg0 * 0.5h, co0, cg0);

  let a1 = vec3<f16>(min(n1In, vec3<f32>(65000.0)));
  let co1 = a1.r - a1.b; let t1 = a1.b + co1 * 0.5h; let cg1 = a1.g - t1;
  let y1 = vec3<f16>(t1 + cg1 * 0.5h, co1, cg1);

  let a2 = vec3<f16>(min(n2In, vec3<f32>(65000.0)));
  let co2 = a2.r - a2.b; let t2 = a2.b + co2 * 0.5h; let cg2 = a2.g - t2;
  let y2 = vec3<f16>(t2 + cg2 * 0.5h, co2, cg2);

  let a3 = vec3<f16>(min(n3In, vec3<f32>(65000.0)));
  let co3 = a3.r - a3.b; let t3 = a3.b + co3 * 0.5h; let cg3 = a3.g - t3;
  let y3 = vec3<f16>(t3 + cg3 * 0.5h, co3, cg3);

  let nbMin = min(yC, min(min(y0, y1), min(y2, y3)));
  let nbMax = max(yC, max(max(y0, y1), max(y2, y3)));
  let mean = (yC * 0.2h + y0 * 0.2h) + (y1 * 0.2h + y2 * 0.2h) + y3 * 0.2h;

  let dC = vec3<f32>(yC - mean);
  let d0 = vec3<f32>(y0 - mean);
  let d1 = vec3<f32>(y1 - mean);
  let d2 = vec3<f32>(y2 - mean);
  let d3 = vec3<f32>(y3 - mean);
  let sigma = sqrt(max((dC * dC + d0 * d0 + d1 * d1 + d2 * d2 + d3 * d3) * 0.2, vec3<f32>(0.0)));
  let gamma = mix(1.25, 0.75, motionIn);
  let extent = vec3<f16>(min(sigma * gamma, vec3<f32>(65000.0)));
  let minYcc = max(mean - extent, nbMin);
  let maxYcc = min(mean + extent, nbMax);

  let h = vec3<f16>(min(max(histIn, vec3<f32>(0.0)), vec3<f32>(65000.0)));
  let coH = h.r - h.b; let tH = h.b + coH * 0.5h; let cgH = h.g - tH;
  let hy = clamp(vec3<f16>(tH + cgH * 0.5h, coH, cgH), minYcc, maxYcc);
  let ty = hy.x - hy.z * 0.5h;
  let g = hy.z + ty;
  let b = ty - hy.y * 0.5h;
  let r = b + hy.y;
  let clampedHist = max(vec3<f16>(r, g, b), vec3<f16>(0.0h));

  let alpha = mix(0.08, 0.28, motionIn);
  ${hdr ? `let hist = vec3<f32>(clampedHist);
  let numCur = alpha * (max(hist.r, max(hist.g, hist.b)) + 1.0);
  let numHist = (1.0 - alpha) * (max(curIn.r, max(curIn.g, curIn.b)) + 1.0);
  return mix(hist, curIn, numCur / (numCur + numHist));` : `let numCur = alpha * (max(f32(hy.x), 0.0) + 1.0);
  let numHist = (1.0 - alpha) * (f32(yC.x) + 1.0);
  let blendCur = f16(numCur / max(numCur + numHist, 1e-5));
  return vec3<f32>(mix(clampedHist, c, blendCur));`}
}
`)

const taauResolveF16 = resolveF16(false)
const taauResolveHdrF16 = resolveF16(true)

// Some Metal attachment stores truncate, biasing every update toward black.
// Make the value representable before handing it to the half-float target.
const roundHistory = wgslFn(`
fn roundHistory(rgb: vec3<f32>) -> vec3<f32> {
  return quantizeToF16(clamp(rgb, vec3<f32>(0), vec3<f32>(65504)));
}
`)

export class TAAUNode extends Node {
  static get type(): string { return 'TAAUNode' }

  readonly isTAAUNode = true
  cloudBackdrop?: CloudBackdrop
  readonly updateBeforeType = NodeUpdateType.FRAME

  private readonly beautyNode: N
  private readonly depthNode: N
  private readonly velocityNode: N
  private readonly camera: Camera & {
    setViewOffset?(fw: number, fh: number, x: number, y: number, w: number, h: number): void
    clearViewOffset?(): void
    updateProjectionMatrix?(): void
    projectionMatrix: Matrix4
  }
  private renderScale: number
  private readonly _isSubRes = uniform(0)

  private readonly _targets: [RenderTarget, RenderTarget]
  private _readIndex = 0
  private _validHistory = false
  private _jitterIndex = 0
  private _stillFrames = 0
  private readonly _originalProjectionMatrix = new Matrix4()
  private readonly _sceneOffsetUv = uniform(new Vector2())
  private readonly _curProjInv = new Matrix4()
  private readonly _reprojMatrix = uniform(new Matrix4())
  private readonly _previousDepthScale = uniform(1)
  private readonly _savedProj = new Matrix4()
  private readonly _savedView = new Matrix4()
  private _reprojIsIdentity = true
  private _velocityCtx: { setProjectionMatrix(m: Matrix4 | null): void } | null = null

  private readonly _historyTexNode: N
  private readonly _invOutputSize = uniform(new Vector2(1, 1))
  private readonly _invOutputSize2 = uniform(new Vector2(2, 2))
  private readonly _outputSize = uniform(new Vector2(1, 1))
  private readonly _outputSizeOver64 = uniform(new Vector2(1 / 64, 1 / 64))
  private readonly _hasHistory = uniform(0)
  private readonly _stationary = uniform(0)
  private readonly _resolveMaterial: NodeMaterial
  private readonly _textureNode: N

  constructor(beautyNode: N, depthNode: N, velocityNode: N | null, camera: Camera, renderScale = 1, private readonly hdr = false) {
    super('vec4')
    this.beautyNode = beautyNode
    this.depthNode = depthNode
    this.velocityNode = velocityNode
    if (!velocityNode && beautyNode.value) animalHistoryTargets.add(beautyNode.value)
    this.camera = camera as TAAUNode['camera']
    this.renderScale = Math.max(0.5, Math.min(1, renderScale))
    this._isSubRes.value = this.renderScale < 0.999 ? 1 : 0

    const opts = {
      depthBuffer: false,
      type: HalfFloatType,
      minFilter: LinearFilter,
      magFilter: LinearFilter,
      wrapS: ClampToEdgeWrapping,
      wrapT: ClampToEdgeWrapping,
    }
    const a = new RenderTarget(1, 1, opts)
    const b = new RenderTarget(1, 1, opts)
    a.texture.name = 'TAAU.historyA'
    b.texture.name = 'TAAU.historyB'
    this._targets = [a, b]

    this._historyTexNode = texture(a.texture)
    this._resolveMaterial = new NodeMaterial()
    this._resolveMaterial.name = 'TAAU.resolve'
    this._textureNode = passTexture(this as never, b.texture)
    // Three.js r187 PassTextureNode.clone() drops uvNode/levelNode/etc., causing chained
    // `.sample(offset).level(0)` calls (RCAS, meniscus, lens optics, GlassPost) to silently
    // sample default `uv()` instead of `offset`. Preserve TextureNode sampling properties on clone.
    const passTexProto = Object.getPrototypeOf(this._textureNode)
    if (passTexProto && !passTexProto.__miraClonePatched) {
      passTexProto.__miraClonePatched = true
      const origClone = passTexProto.clone
      passTexProto.clone = function patchedPassTextureClone(this: Record<string, unknown>) {
        const cloned = origClone.call(this) as Record<string, unknown>
        if (this.uvNode !== null && this.uvNode !== undefined) cloned.uvNode = this.uvNode
        if (this.levelNode !== null && this.levelNode !== undefined) cloned.levelNode = this.levelNode
        if (this.biasNode !== null && this.biasNode !== undefined) cloned.biasNode = this.biasNode
        if (this.depthNode !== null && this.depthNode !== undefined) cloned.depthNode = this.depthNode
        if (this.compareNode !== null && this.compareNode !== undefined) cloned.compareNode = this.compareNode
        if (this.offsetNode !== null && this.offsetNode !== undefined) cloned.offsetNode = this.offsetNode
        if (this.gradNode !== null && this.gradNode !== undefined) cloned.gradNode = this.gradNode
        if (this.sampler === false) cloned.sampler = false
        if (this.referenceNode !== null && this.referenceNode !== undefined) cloned.referenceNode = this.referenceNode
        return cloned
      }
    }
  }

  getTextureNode(): N { return this._textureNode }
  getRenderScale(): number { return this.renderScale }
  /**
   * Update the internal scene render scale live without rebuilding shaders or resetting history.
   * Because history stays at full output resolution, neighborhood variance clipping absorbs
   * the scale change cleanly with zero single-frame flash.
   */
  setRenderScale(scale: number): void {
    const next = Math.max(0.5, Math.min(1, scale))
    if (Math.abs(next - this.renderScale) < 1e-4) return
    this.renderScale = next
    this._isSubRes.value = next < 0.999 ? 1 : 0
    this._stillFrames = 0
  }

  /** Expose backing targets so PostChain's reuseStats and disposal account for them. */
  get _historyRenderTarget(): RenderTarget { return this._targets[0] }
  get _resolveRenderTarget(): RenderTarget { return this._targets[1] }

  resetHistory(): void {
    this._validHistory = false
    this._hasHistory.value = 0
    this._stationary.value = 0
  }

  setSize(width: number, height: number): void {
    const w = Math.max(1, Math.round(width)), h = Math.max(1, Math.round(height))
    if (
      this._targets[0].width === w && this._targets[0].height === h
      && this._outputSize.value.x === w && this._outputSize.value.y === h
    ) return
    if (this._targets[0].width !== w || this._targets[0].height !== h) {
      this._targets[0].setSize(w, h)
      this._targets[1].setSize(w, h)
      this._stillFrames = 0
      this.resetHistory()
    }
    this._outputSize.value.set(w, h)
    this._outputSizeOver64.value.set(w * (1 / 64), h * (1 / 64))
    const invW = 1 / w, invH = 1 / h
    this._invOutputSize.value.set(invW, invH)
    this._invOutputSize2.value.set(invW * 2, invH * 2)
  }

  setViewOffset(renderWidth: number, renderHeight: number): void {
    this.camera.updateProjectionMatrix?.()
    this._originalProjectionMatrix.copy(this.camera.projectionMatrix)
    this._velocityCtx?.setProjectionMatrix(this._originalProjectionMatrix)
    // Pre-multiply prevProj * prevView * curCamWorld * curProjInv once per frame on CPU so
    // Zero-MRT reprojection runs 1 mat4*vec4 + 1 divide per pixel instead of 4 mat4*vec4 + 2 divides.
    // When camera view and unjittered projection are bit-identical to the prior frame, skip matrix
    // invert/multiplies on CPU and skip depth load + reprojection on GPU via _stationary.
    const sp = this._savedProj.elements, cp = this._originalProjectionMatrix.elements
    const sv = this._savedView.elements, cv = this.camera.matrixWorldInverse.elements
    // For a perspective projection, (1 - depth) / |P[14]| = 1/z - 1/far.
    // Use the previous lens here. The chase camera can change its near plane.
    if (this.hdr) this._previousDepthScale.value = 1 / Math.max(Math.abs(sp[14]), 1e-6)
    let same = true
    for (let i = 0; i < 16; i++) {
      if (sp[i] !== cp[i] || sv[i] !== cv[i]) { same = false; break }
    }
    if (this._validHistory) {
      if (same) {
        this._stationary.value = 1
        if (!this._reprojIsIdentity) {
          ;(this._reprojMatrix.value as Matrix4).identity()
          this._reprojIsIdentity = true
        }
      } else {
        this._stationary.value = 0
        this._reprojIsIdentity = false
        this._curProjInv.copy(this._originalProjectionMatrix).invert()
        ;(this._reprojMatrix.value as Matrix4)
          .copy(this._savedProj)
          .multiply(this._savedView)
          .multiply(this.camera.matrixWorld)
          .multiply(this._curProjInv)
        this._savedView.copy(this.camera.matrixWorldInverse)
        this._savedProj.copy(this._originalProjectionMatrix)
      }
    } else {
      this._stationary.value = 0
      if (!this._reprojIsIdentity) {
        ;(this._reprojMatrix.value as Matrix4).identity()
        this._reprojIsIdentity = true
      }
      this._savedView.copy(this.camera.matrixWorldInverse)
      this._savedProj.copy(this._originalProjectionMatrix)
    }
    const hadSettled = this._stillFrames === _haltonOffsets.length
    if (!same) this._stillFrames = 0
    else if (this._validHistory) this._stillFrames = Math.min(this._stillFrames + 1, _haltonOffsets.length)
    // A pause can invalidate color history without moving the view. Keep the settled
    // raster phase across that reset so the first fresh sample stays on the same edges.
    if (hadSettled && this._stillFrames === 0) this._jitterIndex = 1
    // Hold the first Halton phase after settling. It stays close to the texel center while
    // retaining a sub-pixel sample.
    const [jx, jy] = _haltonOffsets[this._stillFrames === _haltonOffsets.length ? 0 : this._jitterIndex]
    // Jitter in low-res render-pixel units so sub-res samples reconstruct full-res detail.
    const w = Math.max(1, renderWidth), h = Math.max(1, renderHeight)
    const x = jx - 0.5, y = jy - 0.5
    if (this.camera.setViewOffset) {
      this.camera.setViewOffset(w, h, x, y, w, h)
      // A positive view offset shifts the scene toward smaller top-left texture coordinates.
      this._sceneOffsetUv.value.set(-x / w, -y / h)
    }
  }

  clearViewOffset(): void {
    this.camera.clearViewOffset?.()
    this._sceneOffsetUv.value.set(0, 0)
    this._velocityCtx?.setProjectionMatrix(null)
    // Let a settled camera gather a full Halton cycle, then hold a nonzero phase.
    // Repeatedly moving the raster under a stable view can make narrow edges flash indefinitely.
    if (this._stillFrames < _haltonOffsets.length) {
      this._jitterIndex = (this._jitterIndex + 1) % _haltonOffsets.length
    }
  }

  updateBefore(frame: N): boolean | undefined {
    const renderer = frame.renderer as WebGPURenderer | null
    if (!renderer) return undefined
    const out = renderer.getDrawingBufferSize(_size)
    const outW = Math.max(1, out.width), outH = Math.max(1, out.height)

    if (this._targets[0].width !== outW || this._targets[0].height !== outH) {
      this.setSize(outW, outH)
    }

    const readTarget = this._targets[this._readIndex]
    const writeTarget = this._targets[1 - this._readIndex]
    this.cloudBackdrop?.draw(frame, writeTarget)
    _rendererState = RendererUtils.resetRendererState(renderer, _rendererState as never)
    try {
      // Mirror mipmap settings if a downstream consumer (such as GlassPost) enabled them on the initial output texture.
      if (this._targets[1].texture.generateMipmaps && !this._targets[0].texture.generateMipmaps) {
        this._targets[0].texture.generateMipmaps = true
        this._targets[0].texture.minFilter = this._targets[1].texture.minFilter
      }
      this._historyTexNode.value = readTarget.texture
      this._hasHistory.value = this._validHistory ? 1 : 0

      renderer.setRenderTarget(writeTarget)
      _quadMesh.material = this._resolveMaterial
      _quadMesh.name = 'TAAU'
      _quadMesh.render(renderer)
      renderer.setRenderTarget(null)

      // Point downstream passes at the freshly written ping-pong buffer (zero texture copy).
      this._textureNode.value = writeTarget.texture as Texture
      this._readIndex = 1 - this._readIndex
      this._validHistory = true
    } finally {
      _quadMesh.material = _idleMaterial
      RendererUtils.restoreRendererState(renderer, _rendererState as never)
    }
  }

  setup(builder: N): N {
    this.depthNode.build(builder)
    if (this.velocityNode) this.velocityNode.build(builder)
    this.beautyNode.build(builder)
    this.cloudBackdrop?.setup(builder)

    if (builder.renderPipeline && !builder.context.renderPipelineState.viewOffsetOwner) {
      builder.context.renderPipelineState.viewOffsetOwner = this
      OnBeforeRenderPipeline(() => {
        const size = builder.renderer.getDrawingBufferSize(_size)
        const rw = Math.max(1, Math.round(size.width * this.renderScale))
        const rh = Math.max(1, Math.round(size.height * this.renderScale))
        this.setViewOffset(rw, rh)
      })
      OnAfterRenderPipeline(() => {
        this.clearViewOffset()
      })
    }

    this._velocityCtx = this.velocityNode ? (builder.context.velocity !== undefined ? builder.context.velocity : velocity) : null

    // 5-tap Catmull-Rom filter (Jimenez / Filmic SMAA) to avoid history blurring during upscaling.
    const sampleHistoryCatmullRom = Fn(([sampleUv]: [N], b: N) => {
      const texPos = sampleUv.mul(this._outputSize).toVar()
      const tc1 = texPos.sub(0.5).floor().add(0.5).toVar()
      const f = texPos.sub(tc1).toVar()
      const f2 = f.mul(f).toVar()
      const f2Half = f2.mul(0.5).toVar()
      const f3Half = f2.mul(f).mul(0.5).toVar()
      const fHalf = f.mul(0.5).toVar()
      const w0 = f2.sub(f3Half).sub(fHalf).toVar()
      const w3 = f3Half.sub(f2Half).toVar()
      // w0 + w1 + w2 + w3 === 1 => w12 = 1 + 0.5*(f - f^2), w2 = w12 - w1 = 0.5*f + 2*f^2 - 1.5*f^3.
      const w12 = fHalf.sub(f2Half).add(1.0).toVar()
      const w2 = fHalf.add(f2.mul(2.0)).sub(f3Half.mul(3.0))
      const tc1Uv = tc1.mul(this._invOutputSize).toVar()
      // History targets use ClampToEdgeWrapping, and w12 is always in [1.0, 1.125] (sumW in [0.984375, 1.0]),
      // so hardware clamping replaces 6 vec2 clamps and denominator max guards are unnecessary.
      const tc0 = tc1Uv.sub(this._invOutputSize).toVar()
      const tc3 = tc1Uv.add(this._invOutputSize2).toVar()
      const tc12 = tc1Uv.add(w2.div(w12).mul(this._invOutputSize)).toVar()
      const s0 = this._historyTexNode.sample(vec2(tc12.x, tc0.y)).level(float(0)).rgb
      const s1 = this._historyTexNode.sample(vec2(tc0.x, tc12.y)).level(float(0)).rgb
      const s2 = this._historyTexNode.sample(tc12).level(float(0)).rgb
      const s3 = this._historyTexNode.sample(vec2(tc3.x, tc12.y)).level(float(0)).rgb
      const s4 = this._historyTexNode.sample(vec2(tc12.x, tc3.y)).level(float(0)).rgb
      if (useShaderF16(b)) {
        enableF16(b)
        return taauCatmullBlendF16({ s0In: s0, s1In: s1, s2In: s2, s3In: s3, s4In: s4, w0In: w0, w12In: w12, w3In: w3 })
      }
      const cw0 = w12.x.mul(w0.y)
      const cw1 = w0.x.mul(w12.y)
      const cw2 = w12.x.mul(w12.y).toVar()
      const cw3 = w3.x.mul(w12.y)
      const cw4 = w12.x.mul(w3.y)
      // Since w0 + w12 + w3 === 1 on each axis, cw0+cw1+cw2+cw3+cw4 === w12.x + w12.y - w12.x*w12.y.
      const invSumW = float(1).div(w12.x.add(w12.y).sub(cw2))
      return max(s0.mul(cw0).add(s1.mul(cw1)).add(s2.mul(cw2)).add(s3.mul(cw3)).add(s4.mul(cw4)).mul(invSumW), vec3(0))
    })

    const useZeroToOneDepth = builder.renderer.coordinateSystem === WebGPUCoordinateSystem || builder.renderer.reversedDepthBuffer === true
    const resolve = Fn((_: unknown[], b: N) => {
      // A graph can be compiled with a different backend from its creator.
      const hdr = this.hdr && typeof b.enableDirective === 'function'
      const depthHistory = hdr && !b.renderer.reversedDepthBuffer
      const resolveHalf = hdr ? taauResolveHdrF16 : taauResolveF16
      const useF16 = useShaderF16(b)
      if (useF16) enableF16(b)
      const uvNode = uv().toVar()
      // The history target and reprojection matrix use unjittered UVs. Align the current
      // frame and its clamp neighborhood to that same output pixel before blending.
      const currentUv = uvNode.add(this._sceneOffsetUv).toVar()

      // The same linear sample aligns the scene at native scale and upsamples it below 1x.
      const current = this.beautyNode.sample(currentUv).level(float(0)).toVar()
      const currentRgb = max(current.rgb, vec3(0)).toVar()
      const blended = vec3(currentRgb).toVar()
      const lowSize: N = vec2(this.beautyNode.size()).toVar()
      const lowMax: N = lowSize.sub(vec2(1, 1)).toVar()
      const baseTexel: N = ivec2(clamp(currentUv.mul(lowSize).floor() as N, vec2(0, 0), lowMax)).toVar()
      // Keep the distance from the far plane in history alpha. Storing depth
      // directly in half precision would round distant surfaces to the sky.
      const depth = depthHistory ? this.depthNode.load(baseTexel).r.toVar() : null
      If(this._hasHistory.greaterThan(0.5), () => {
        const lowMaxI: N = ivec2(lowMax).toVar()
        const bx = baseTexel.x, by = baseTexel.y
        const historyUv = vec2(uvNode).toVar()
        const validUv = float(1).toVar()
        const velUv = vec2(0).toVar()
        const previous = depthHistory ? this._reprojMatrix.mul(
          vec4(vec2(uvNode.x, uvNode.y.oneMinus()).mul(2).sub(1), depth, 1),
        ).toVar() : null
        let x0: N = null, x1: N = null, y0: N = null, y1: N = null
        if (this.velocityNode) {
          x0 = bx.sub(int(1)).max(int(0)).toVar(); x1 = bx.add(int(1)).min(lowMaxI.x).toVar()
          y0 = by.sub(int(1)).max(int(0)).toVar(); y1 = by.add(int(1)).min(lowMaxI.y).toVar()
          // 5-tap closest-depth velocity dilation on the low-res depth buffer (frontmost object owns the edge).
          const bestTexel: N = ivec2(baseTexel).toVar()
          const bestDepth: N = float(depth ?? this.depthNode.load(baseTexel).r).toVar()
          for (const t of [ivec2(x0, y0), ivec2(x1, y0), ivec2(x0, y1), ivec2(x1, y1)] as N[]) {
            const tPos: N = t.toVar()
            const d: N = this.depthNode.load(tPos).r.toVar()
            If(d.lessThan(bestDepth), () => {
              bestDepth.assign(d)
              bestTexel.assign(tPos)
            })
          }
          const vel = this.velocityNode.load(bestTexel).xy.mul(vec2(0.5, -0.5)).toVar()
          const hUv = uvNode.sub(vel).toVar()
          historyUv.assign(hUv)
          velUv.assign(vel)
          const hOff = abs(hUv.sub(0.5)).toVar()
          validUv.assign(max(hOff.x, hOff.y).lessThanEqual(0.5).select(float(1), float(0)))
        } else {
          // A fixed camera needs no UV reprojection without motion vectors.
          If(this._stationary.lessThan(0.5), () => {
            const centerDepth: N = depth ?? this.depthNode.load(baseTexel).r
            const clipPos = useZeroToOneDepth
              ? vec4(vec2(uvNode.x, uvNode.y.oneMinus()).mul(2.0).sub(1.0), centerDepth, 1.0)
              : vec4(vec3(uvNode.x, uvNode.y.oneMinus(), centerDepth).mul(2.0).sub(1.0), 1.0)
            const hUv = getScreenPositionFromClip(previous ?? this._reprojMatrix.mul(clipPos)).toVar()
            historyUv.assign(hUv)
            velUv.assign(uvNode.sub(hUv))
            const hOff = abs(hUv.sub(0.5)).toVar()
            validUv.assign(max(hOff.x, hOff.y).lessThanEqual(0.5).select(float(1), float(0)))
          })
        }

        If(validUv.greaterThan(0.5), () => {
          // Compute motion only for valid on-screen reprojections, skipping dot+sqrt on disoccluded borders
          // and skipping sqrt on stationary (velSq <= 1e-8) or clamped (velSq >= 1.0) pixels.
          const motion = float(0).toVar()
          const velDotSq = velUv.dot(velUv).toVar()
          if (this.velocityNode) {
            If(velDotSq.greaterThan(1e-10), () => {
              const velScaled = velUv.mul(this._outputSizeOver64).toVar()
              const velSq = velScaled.dot(velScaled).toVar()
              If(velSq.greaterThanEqual(1.0), () => {
                motion.assign(1.0)
              }).ElseIf(velSq.greaterThan(1e-8), () => {
                motion.assign(velSq.sqrt())
              })
            })
          } else {
            If(this._stationary.lessThan(0.5).and(velDotSq.greaterThan(1e-10)), () => {
              const velScaled = velUv.mul(this._outputSizeOver64).toVar()
              const velSq = velScaled.dot(velScaled).toVar()
              If(velSq.greaterThanEqual(1.0), () => {
                motion.assign(1.0)
              }).ElseIf(velSq.greaterThan(1e-8), () => {
                motion.assign(velSq.sqrt())
              })
            })
          }
          if (!this.velocityNode) {
            x0 = bx.sub(int(1)).max(int(0)).toVar(); x1 = bx.add(int(1)).min(lowMaxI.x).toVar()
            y0 = by.sub(int(1)).max(int(0)).toVar(); y1 = by.add(int(1)).min(lowMaxI.y).toVar()
          }
          // Current sample and its four axial neighbors form the YCoCg variance box.
          const left = this.beautyNode.load(ivec2(x0, by)).toVar()
          const right = this.beautyNode.load(ivec2(x1, by)).toVar()
          const up = this.beautyNode.load(ivec2(bx, y0)).toVar()
          const down = this.beautyNode.load(ivec2(bx, y1)).toVar()
          const n0 = max(left.rgb, vec3(0)).toVar()
          const n1 = max(right.rgb, vec3(0)).toVar()
          const n2 = max(up.rgb, vec3(0)).toVar()
          const n3 = max(down.rgb, vec3(0)).toVar()
          if (useF16) {
            // validUv guarantees historyUv is already within [0, 1].
            // Check RGB edge contrast in f16 only on sub-res moving pixels so native 1.0x and stationary
            // pixels skip Catmull-Rom gating completely and fetch 1-tap bilinear history.
            const hOut = vec3(0).toVar()
            const mayCatmull = this.velocityNode
              ? this._isSubRes.greaterThan(0.5).and(velDotSq.greaterThan(1e-10))
              : this._isSubRes.greaterThan(0.5).and(this._stationary.lessThan(0.5)).and(velDotSq.greaterThan(1e-10))
            If(mayCatmull.and((taauIsEdgyF16({ cIn: currentRgb, n0In: n0, n1In: n1, n2In: n2, n3In: n3 }) as N).greaterThan(0.5)), () => {
              hOut.assign(sampleHistoryCatmullRom(historyUv))
            }).Else(() => {
              hOut.assign(max(this._historyTexNode.sample(historyUv).level(float(0)).rgb, vec3(0)))
            })
            blended.assign(resolveHalf({
              curIn: currentRgb, n0In: n0, n1In: n1, n2In: n2, n3In: n3, histIn: hOut, motionIn: motion,
            }))
          } else {
            const curYcc = rgbToYCoCg(currentRgb).toVar()
            const m1 = vec3(curYcc).toVar()
            const m2 = curYcc.mul(curYcc).toVar()
            // The least and the most of the same five samples: the history is held inside them too (below).
            const nbMin = vec3(curYcc).toVar(), nbMax = vec3(curYcc).toVar()
            for (const nCol of [n0, n1, n2, n3]) {
              const nYcc = rgbToYCoCg(nCol).toVar()
              m1.addAssign(nYcc)
              m2.addAssign(nYcc.mul(nYcc))
              nbMin.assign(min(nbMin, nYcc)); nbMax.assign(max(nbMax, nYcc))
            }
            const mean = m1.mul(0.2).toVar()
            const sigma = max(m2.mul(0.2).sub(mean.mul(mean)), vec3(0)).sqrt().toVar()

            const gamma = mix(1.25, 0.75, motion)
            const extent = sigma.mul(gamma).toVar()
            // The variance box alone is no bound beside the sun. One sample of the disc (about 60,000) among
            // four of sky makes the deviation thousands wide, so the box reaches far below black, and the
            // Catmull-Rom history filter's negative lobes, which undershoot to nothing one texel outside the
            // disc, pass it untouched. The blend then trusts that black history over the bright current
            // sample, and a one pixel dark ring hugs the sun (owner's screenshot, Moon, 8 December 2026;
            // measured in Chrome at High, 0.75 scale: ring pixels at 33 of 255 in a sky at 180). So the box
            // is cut to what the five samples really span: history can never be darker than the darkest of
            // them or brighter than the brightest.
            const minYcc = max(mean.sub(extent), nbMin)
            const maxYcc = min(mean.add(extent), nbMax)

            const hOut = vec3(0).toVar()
            const flatSigma = sigma.x.add(sigma.y).add(sigma.z)
            const needCatmull = this.velocityNode
              ? this._isSubRes.greaterThan(0.5).and(velDotSq.greaterThan(1e-10)).and(flatSigma.greaterThan(0.003))
              : this._isSubRes.greaterThan(0.5).and(this._stationary.lessThan(0.5)).and(velDotSq.greaterThan(1e-10)).and(flatSigma.greaterThan(0.003))
            If(needCatmull, () => {
              hOut.assign(sampleHistoryCatmullRom(historyUv))
            }).Else(() => {
              hOut.assign(max(this._historyTexNode.sample(historyUv).level(float(0)).rgb, vec3(0)))
            })
            const histRgb: N = hOut
            const histYcc = clamp(rgbToYCoCg(histRgb), minYcc, maxYcc).toVar()
            const rgb = yCoCgToRgb(histYcc)
            const clampedHistRgb = hdr ? max(rgb, vec3(0)).toVar() : rgb

            // With peak RGB these weights blend (rgb, 1) / (1 + peak)
            // and undo that map in one division. The other paths use luma.
            const peak = (v: N) => max(v.r, max(v.g, v.b))
            const histLight = hdr ? peak(clampedHistRgb) : max(histYcc.x, float(0))
            const curLight = hdr ? peak(currentRgb) : curYcc.x
            const alpha = mix(float(0.08), float(0.28), motion).toVar()
            const numCur = alpha.mul(histLight.add(1.0)).toVar()
            const numHist = float(1.0).sub(alpha).mul(curLight.add(1.0))
            const blendCur = numCur.div(max(numCur.add(numHist), float(1e-5)))
            blended.assign(mix(clampedHistRgb, currentRgb, blendCur))
          }
          if (previous) {
            // A much nearer surface occupied this footprint in the last frame.
            // Fade the rejection with inverse distance so that distant trees
            // flickering across the sky still benefit from temporal filtering.
            If(velDotSq.greaterThan(1e-9), () => {
              const old = this._historyTexNode.sample(historyUv).level(float(0)).a
              const expected = previous.z.div(max(previous.w, float(1e-6))).oneMinus()
              const gap = old.mul(2 / 3).sub(expected).mul(this._previousDepthScale)
              const reveal = clamp(gap.mul(25), 0, 1)
              blended.assign(mix(blended, currentRgb, reveal.mul(0.65)))
            })
          }
          // A wing can cross several pixels while the camera stands still.
          // Use the same five reads on both precision paths. The neighbours
          // clear the previous silhouette as well as catching thin new tips.
          if (!this.velocityNode) {
            const animal: N = [left, right, up, down].reduce((any: N, read: N) => any.or(isAnimal(read.a)), isAnimal(current.a))
            If(animal, () => {
              blended.assign(mix(blended, currentRgb, 0.92))
            })
          }
        })
      })

      return vec4(hdr ? roundHistory({ rgb: blended }) as N : blended, depthHistory ? depth.oneMinus() : 1.0)
    })

    this._resolveMaterial.fragmentNode = resolve()
    this._resolveMaterial.needsUpdate = true
    return this._textureNode
  }

  dispose(): void {
    if (!this.velocityNode) animalHistoryTargets.delete(this.beautyNode.value)
    this.cloudBackdrop?.dispose()
    deferTextureDispose(this._targets[0])
    deferTextureDispose(this._targets[1])
    this._resolveMaterial.dispose()
    super.dispose()
  }
}

export function taau(beautyNode: N, depthNode: N, velocityNode: N | null, camera: Camera, renderScale = 1, hdr = false): TAAUNode {
  return new TAAUNode(beautyNode, depthNode, velocityNode, camera, renderScale, hdr)
}
