/**
 * FastBloomNode: 7-pass Dual-Kawase bloom for WebGPU / TSL.
 *
 * Replaces Three's 12-pass separable UnrealBloomPass (BloomNode) with a 4-level
 * Dual-Kawase pyramid:
 *   - 1 bright-pass downsample (0.25x on Medium/High, 0.35x on native Cinematic/Ultra)
 *   - 3 5-tap Kawase downsamples (0.125x, 0.0625x, 0.03125x)
 *   - 3 4-tap Kawase tent upsamples accumulating back to the base bloom tier
 *   - Sampled directly by PostChain (no extra composite pass)
 *
 * Cuts 5 full WebGPU render passes and 4 RenderTargets per frame (-42% bloom passes,
 * -25% total render passes on High) while eliminating firefly shimmer on lava and lights.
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
  context,
  float,
  luminance,
  max,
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
import { enableF16, useShaderF16 } from '../../core/shaderF16'

const bloomBrightF16 = wgslFn(`
fn bloomBrightF16(cIn: vec3<f32>, threshIn: f32, threshHighIn: f32, invSmoothIn: f32) -> vec4<f32> {
  let c = vec3<f16>(min(max(cIn, vec3<f32>(0.0)), vec3<f32>(65000.0)));
  let v = f32(dot(c, vec3<f16>(0.2126h, 0.7152h, 0.0722h)));
  if (v <= threshIn) { return vec4<f32>(0.0, 0.0, 0.0, 1.0); }
  if (v >= threshHighIn) { return vec4<f32>(vec3<f32>(c), 1.0); }
  let t = f16((v - threshIn) * invSmoothIn);
  return vec4<f32>(vec3<f32>(c * (t * t * (3.0h - t * 2.0h))), 1.0);
}
`)

// Multiply each tap by its small weight before summing so even 65000-nit HDR pixels never overflow f16.
const bloomDownF16 = wgslFn(`
fn bloomDownF16(cIn: vec3<f32>, d0In: vec3<f32>, d1In: vec3<f32>, d2In: vec3<f32>, d3In: vec3<f32>) -> vec4<f32> {
  let sum = vec3<f16>(cIn) * 0.5h + vec3<f16>(d0In) * 0.125h + vec3<f16>(d1In) * 0.125h + vec3<f16>(d2In) * 0.125h + vec3<f16>(d3In) * 0.125h;
  return vec4<f32>(vec3<f32>(sum), 1.0);
}
`)

const bloomUpF16 = wgslFn(`
fn bloomUpF16(
  baseIn: vec3<f32>, s0In: vec3<f32>, s1In: vec3<f32>, s2In: vec3<f32>, s3In: vec3<f32>, wIn: vec2<f32>
) -> vec4<f32> {
  let wx = f16(wIn.x);
  let wy = f16(wIn.y);
  let sum = vec3<f16>(baseIn) * wx + vec3<f16>(s0In) * wy + vec3<f16>(s1In) * wy + vec3<f16>(s2In) * wy + vec3<f16>(s3In) * wy;
  return vec4<f32>(vec3<f32>(sum), 1.0);
}
`)

const bloomUpFinalF16 = wgslFn(`
fn bloomUpFinalF16(
  b0In: vec3<f32>, b1In: vec3<f32>, b2In: vec3<f32>, b3In: vec3<f32>,
  s0In: vec3<f32>, s1In: vec3<f32>, s2In: vec3<f32>, s3In: vec3<f32>, wIn: vec2<f32>
) -> vec4<f32> {
  let wx = f16(wIn.x);
  let wy = f16(wIn.y);
  let baseSum = vec3<f16>(b0In) * wx + vec3<f16>(b1In) * wx + vec3<f16>(b2In) * wx + vec3<f16>(b3In) * wx;
  let lowSum = vec3<f16>(s0In) * wy + vec3<f16>(s1In) * wy + vec3<f16>(s2In) * wy + vec3<f16>(s3In) * wy;
  return vec4<f32>(vec3<f32>(baseSum + lowSum), 1.0);
}
`)

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type N = any

const _quadMesh = new QuadMesh(new NodeMaterial())
const _size = new Vector2()
let _rendererState: unknown

const MIPS = 4
const DOWN_NAMES = ['Bloom.down1', 'Bloom.down2', 'Bloom.down3'] as const
const UP_NAMES = ['Bloom.up0', 'Bloom.up1', 'Bloom.up2'] as const

export class FastBloomNode extends Node {
  static get type(): string { return 'FastBloomNode' }

  readonly inputNode: N
  readonly strength: N
  readonly radius: N
  readonly threshold: N
  readonly smoothWidth = uniform(0.01)
  readonly updateBeforeType = NodeUpdateType.FRAME

  private _resolutionScale = 0.25
  private _maxBaseSize = 0
  private _activeMips = MIPS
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

  private readonly _baseHalfInvSize: { value: Vector2 } = uniform(new Vector2(0.5, 0.5))
  private readonly _downInvSizes: Array<{ value: Vector2 }> = []
  private readonly _upInvSizes: Array<{ value: Vector2 }> = []
  private readonly _upWeights = uniform(new Vector2(0.325, 0.675 * 0.25))
  private readonly _finalWeights = uniform(new Vector2(0.325 * 0.25, 0.675 * 0.25))
  private readonly _invSmooth = uniform(100)
  private readonly _threshHigh = uniform(0.81)
  private _lastRad = Number.NaN
  private _lastStr = Number.NaN
  private _lastSmooth = Number.NaN
  private _lastThresh = Number.NaN
  private readonly _textureOutput: N

  constructor(inputNode: N, strength: N = 1, radius: N = 0.5, threshold: N = 0.8) {
    super('vec4')
    this.inputNode = inputNode
    this.strength = strength?.isNode ? strength : uniform(strength)
    this.radius = radius?.isNode ? radius : uniform(radius)
    this.threshold = threshold?.isNode ? threshold : uniform(threshold)

    const opts = {
      depthBuffer: false,
      type: HalfFloatType,
      minFilter: LinearFilter,
      magFilter: LinearFilter,
      wrapS: ClampToEdgeWrapping,
      wrapT: ClampToEdgeWrapping,
      generateMipmaps: false,
    }
    for (let i = 0; i < MIPS; i++) {
      const rt = new RenderTarget(1, 1, opts)
      rt.texture.name = i === 0 ? 'FastBloom.bright' : `FastBloom.d${i}`
      rt.texture.generateMipmaps = false
      this._downTargets.push(rt)
      if (i > 0) this._downInvSizes.push(uniform(new Vector2(1, 1)))
    }
    for (let i = 0; i < MIPS - 1; i++) {
      const rt = new RenderTarget(1, 1, opts)
      rt.texture.name = `FastBloom.u${i}`
      rt.texture.generateMipmaps = false
      this._upTargets.push(rt)
      this._upInvSizes.push(uniform(new Vector2(1, 1)))
    }
    this._textureOutput = passTexture(this as never, this._upTargets[0].texture)
  }

  getTextureNode(): N { return this._textureOutput }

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
    if (width === this._lastW && height === this._lastH && this._resolutionScale === this._lastScale && this._maxBaseSize === this._lastMaxBase) return
    this._lastW = width
    this._lastH = height
    this._lastScale = this._resolutionScale
    this._lastMaxBase = this._maxBaseSize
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
    // On mobile phones (0.25x scale -> base <= 440 px, e.g. 346x156 on Pixel 11 Pro), a 3-level
    // Dual-Kawase pyramid skips the tiny 43x19 d3/u2 passes (-2 WebGPU render passes/frame) while
    // widening the top tent radius slightly to preserve the same soft halo.
    const activeMips = this._resolutionScale <= 0.25 && w <= 440 && h <= 440 ? 3 : MIPS
    this._activeMips = activeMips
    this._baseHalfInvSize.value.set(0.5 / w, 0.5 / h)
    for (let i = 0; i < MIPS; i++) {
      if (this._downTargets[i].width !== w || this._downTargets[i].height !== h) {
        this._downTargets[i].setSize(w, h)
      }
      if (i < MIPS - 1) {
        if (this._upTargets[i].width !== w || this._upTargets[i].height !== h) {
          this._upTargets[i].setSize(w, h)
        }
      }
      if (i > 0) this._downInvSizes[i - 1].value.set(1 / Math.max(1, w * 2), 1 / Math.max(1, h * 2))
      if (i > 0) {
        const tent = activeMips === 3 && i === 2 ? 1.15 : 0.75
        this._upInvSizes[i - 1].value.set(tent / w, tent / h)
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

    const size = renderer.getDrawingBufferSize(_size)
    this.setSize(size.width, size.height)

    if (!active) {
      // Clear final bloom target once when transitioning off so downstream reads black, then skip all 7 passes.
      this._wasActive = false
      renderer.setRenderTarget(this._upTargets[0])
      renderer.clearColor()
      renderer.setRenderTarget(null)
      RendererUtils.restoreRendererState(renderer, _rendererState as never)
      return undefined
    }
    this._wasActive = true
    const rad = Number(this.radius?.value ?? 0.5)
    if (rad !== this._lastRad || str !== this._lastStr) {
      this._lastRad = rad
      this._lastStr = str
      const w = Math.min(0.85, Math.max(0.35, rad * 0.45 + 0.45))
      this._upWeights.value.set(1 - w, w * 0.25)
      this._finalWeights.value.set((1 - w) * str * 0.25, w * str * 0.25)
    }
    const smooth = Number(this.smoothWidth.value ?? 0.01)
    const thresh = Number(this.threshold.value ?? 0.8)
    if (smooth !== this._lastSmooth || thresh !== this._lastThresh) {
      this._lastSmooth = smooth
      this._lastThresh = thresh
      this._invSmooth.value = 1 / Math.max(1e-5, smooth)
      this._threshHigh.value = thresh + smooth
    }

    // 1. Bright-pass extraction at base bloom resolution.
    renderer.setRenderTarget(this._downTargets[0])
    _quadMesh.material = this._highPassFilterMaterial
    _quadMesh.name = 'Bloom.bright'
    _quadMesh.render(renderer)

    // 2. Dual-Kawase downsamples. In 3-mip mobile mode, write down2 directly into _upTargets[2]
    // (same dimensions as _downTargets[2]) so up1 reads it cleanly without running down3 or up2.
    const downCount = MIPS - 1
    if (this._activeMips === 3) {
      renderer.setRenderTarget(this._downTargets[1])
      _quadMesh.material = this._separableBlurMaterials[0]
      _quadMesh.name = DOWN_NAMES[0]
      _quadMesh.render(renderer)

      renderer.setRenderTarget(this._upTargets[2])
      _quadMesh.material = this._separableBlurMaterials[1]
      _quadMesh.name = DOWN_NAMES[1]
      _quadMesh.render(renderer)

      // 3. 2x 4-tap Dual-Kawase tent upsamples (u2 -> u1 -> u0).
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

      // 3. 3x 4-tap Dual-Kawase tent upsamples (d3 -> u2 -> u1 -> u0).
      for (let i = downCount - 1; i >= 0; i--) {
        renderer.setRenderTarget(this._upTargets[i])
        _quadMesh.material = this._separableBlurMaterials[downCount + i]
        _quadMesh.name = UP_NAMES[i]
        _quadMesh.render(renderer)
      }
    }

    renderer.setRenderTarget(null)
    RendererUtils.restoreRendererState(renderer, _rendererState as never)
  }

  setup(builder: N): N {
    const sharedContext = builder?.getSharedContext ? context(builder.getSharedContext()) : null

    // Pass 1: Luminance high-pass matching BloomNode's soft-knee threshold.
    // Clamp negative HDR noise once here so all 6 downstream convex Dual-Kawase passes stay non-negative without per-pass max().
    // Skip Hermite and vec3 scaling on dark pixels (v <= threshold) and bright pixels (v >= threshold + smoothWidth).
    const brightFn = Fn((_: unknown[], b: N) => {
      if (useShaderF16(b)) {
        enableF16(b)
        return bloomBrightF16({ cIn: this.inputNode.rgb, threshIn: this.threshold, threshHighIn: this._threshHigh, invSmoothIn: this._invSmooth })
      }
      const out = vec3(0).toVar()
      const c = max(this.inputNode.rgb, vec3(0)).toVar()
      const v = luminance(c).toVar()
      If(v.greaterThan(this.threshold), () => {
        If(v.lessThan(this._threshHigh), () => {
          const t = v.sub(this.threshold).mul(this._invSmooth).toVar()
          out.assign(c.mul(t.mul(t).mul(float(3).sub(t.mul(2)))))
        }).Else(() => {
          out.assign(c)
        })
      })
      return vec4(out, 1)
    })
    const brightMat = new NodeMaterial()
    if (sharedContext) brightMat.contextNode = sharedContext
    brightMat.name = 'Bloom.bright'
    brightMat.fragmentNode = brightFn()
    brightMat.needsUpdate = true
    this._highPassFilterMaterial = brightMat

    const downCount = MIPS - 1
    const mats: NodeMaterial[] = []

    // Passes 2..4: 5-tap Dual-Kawase downsample (center 0.5 + 4 diagonal half-texels 0.125).
    // Hoist the linear UV offsets to vertex varyings so fragments skip 4 scalar add/sub ops per pixel.
    for (let i = 0; i < downCount; i++) {
      const src = texture(this._downTargets[i].texture)
      const inv = this._downInvSizes[i] as N
      const p0: N = uv()
      const pLo: N = p0.sub(inv)
      const pHi: N = p0.add(inv)
      const vUv: N = p0.toVarying('vBloomDC')
      const vBounds: N = vec4(pLo.x, pLo.y, pHi.x, pHi.y).toVarying('vBloomDB')
      const downFn = Fn((_: unknown[], b: N) => {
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
      mat.name = `Bloom.down${i + 1}`
      mat.fragmentNode = downFn()
      mat.needsUpdate = true
      mats.push(mat)
    }

    // Passes 5..7: 4-tap Kawase tent upsample + energy-conserving blend with matching mip.
    // On the final mip (i === 0), baseTex is the raw bright-pass (d0), so we sample it with
    // a 4-tap half-texel tent to soften single-pixel specular highlights cleanly.
    const upWeights = this._upWeights as N
    const finalWeights = this._finalWeights as N
    const baseHalfInv = this._baseHalfInvSize as N
    for (let i = 0; i < downCount; i++) {
      const baseTex = texture(this._downTargets[i].texture)
      const lowerTex = texture(i === downCount - 1 ? this._downTargets[MIPS - 1].texture : this._upTargets[i + 1].texture)
      const o = this._upInvSizes[i] as N
      const isFinal = i === 0
      const p0: N = uv()
      const lLo: N = p0.sub(o)
      const lHi: N = p0.add(o)
      const vLower: N = vec4(lLo.x, lLo.y, lHi.x, lHi.y).toVarying('vBloomUL')
      const bLo: N = isFinal ? p0.sub(baseHalfInv) : null
      const bHi: N = isFinal ? p0.add(baseHalfInv) : null
      const vBase: N = isFinal
        ? vec4(bLo.x, bLo.y, bHi.x, bHi.y).toVarying('vBloomUB0')
        : p0.toVarying('vBloomUB')
      const upFn = Fn((_: unknown[], b: N) => {
        const s0 = lowerTex.sample(vLower.xy).level(float(0)).rgb
        const s1 = lowerTex.sample(vec2(vLower.z, vLower.y)).level(float(0)).rgb
        const s2 = lowerTex.sample(vec2(vLower.x, vLower.w)).level(float(0)).rgb
        const s3 = lowerTex.sample(vLower.zw).level(float(0)).rgb
        if (isFinal) {
          const b0 = baseTex.sample(vBase.xy).level(float(0)).rgb
          const b1 = baseTex.sample(vec2(vBase.z, vBase.y)).level(float(0)).rgb
          const b2 = baseTex.sample(vec2(vBase.x, vBase.w)).level(float(0)).rgb
          const b3 = baseTex.sample(vBase.zw).level(float(0)).rgb
          if (useShaderF16(b)) {
            enableF16(b)
            return bloomUpFinalF16({ b0In: b0, b1In: b1, b2In: b2, b3In: b3, s0In: s0, s1In: s1, s2In: s2, s3In: s3, wIn: finalWeights })
          }
          const lowerSum = s0.add(s1).add(s2).add(s3)
          const baseSum = b0.add(b1).add(b2).add(b3)
          return vec4(baseSum.mul(finalWeights.x).add(lowerSum.mul(finalWeights.y)), 1)
        }
        const baseSample = baseTex.sample(vBase).level(float(0)).rgb
        if (useShaderF16(b)) {
          enableF16(b)
          return bloomUpF16({ baseIn: baseSample, s0In: s0, s1In: s1, s2In: s2, s3In: s3, wIn: upWeights })
        }
        const lowerSum = s0.add(s1).add(s2).add(s3)
        return vec4(baseSample.mul(upWeights.x).add(lowerSum.mul(upWeights.y)), 1)
      })
      const mat = new NodeMaterial()
      if (sharedContext) mat.contextNode = sharedContext
      mat.name = `Bloom.up${i}`
      mat.fragmentNode = upFn()
      mat.needsUpdate = true
      mats.push(mat)
    }

    this._separableBlurMaterials = mats
    return this._textureOutput
  }

  dispose(): void {
    for (const rt of this._downTargets) rt.dispose()
    for (const rt of this._upTargets) rt.dispose()
    this._highPassFilterMaterial?.dispose()
    for (const m of this._separableBlurMaterials) m.dispose()
  }
}

export function fastBloom(inputNode: N, strength: N = 1, radius: N = 0.5, threshold: N = 0.8): FastBloomNode {
  return new FastBloomNode(nodeObject(inputNode), strength, radius, threshold)
}
