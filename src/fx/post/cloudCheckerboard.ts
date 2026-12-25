/**
 * Modular 2x2 rotating Bayer checkerboard & transmittance-weighted hit-depth (`tHit`) cloud march
 * pass (Track B). Lives outside `cloudStrata.ts` so volumetric cloud shape and lighting changes
 * stay clean and conflict-free.
 *
 * Motion-stability invariant: whenever temporal history is missing (first frame, camera cut,
 * non-surviving resize, or start of an #824 fade-in), `requestFullMarch()` switches this pass
 * cleanly to its full-grid target for that frame so every pixel is marched with zero checkerboard
 * pattern or single-frame flash. Steady frames march 1 of 4 pixels into the half-width/half-height
 * checkerboard target with identical WebGPU and WebGL 2 coordinate conventions.
 */
import {
  HalfFloatType, LinearFilter, NoBlending, Node, NodeMaterial, NodeUpdateType,
  QuadMesh, RenderTarget, RendererUtils, Vector2,
} from 'three/webgpu'
import {
  float, floor, fract, dot, clamp, outputStruct, passTexture, screenCoordinate,
  select, struct, texture, uniform, vec2, vec4,
} from 'three/tsl'
import { deferTextureDispose } from '../../core/textureLifecycle'
import { postCloudHistoryAcrossResize } from './params'

type N = any

/** Reference hit distance for an empty sky sight line (matches `CLOUD_NO_HIT` in cloudTemporal.ts). */
export const CLOUD_MARCH_NO_HIT = 10000
/** Maximum hit distance encoded in the normalized `hitInfo.x` channel (32 km). */
export const CLOUD_MARCH_DEPTH_RANGE = 32000
export const CLOUD_MARCH_INV_DEPTH_RANGE = 1 / CLOUD_MARCH_DEPTH_RANGE

/** Rotating 2x2 Bayer sub-pixel offsets for 1/4-pixel checkerboard cloud raymarching. */
export const CLOUD_CHECKERBOARD_OFFSETS: readonly (readonly [number, number])[] = [
  [0, 0],
  [1, 1],
  [1, 0],
  [0, 1],
]

/** Sub-pixel (x, y) offset inside each 2x2 cloud block for `frameIndex`. */
export function cloudCheckerboardOffset(frameIndex: number): readonly [number, number] {
  return CLOUD_CHECKERBOARD_OFFSETS[(frameIndex | 0) & 3]
}

/**
 * Blue-noise-like 2D R2 low-discrepancy jitter evaluated on the stride-1 march pixel coordinate
 * plus Bayer sub-pixel phase and golden-ratio temporal turn (avoids stride-2 R2 horizontal resonance).
 */
export function cloudR2JitterCpu(marchX: number, marchY: number, frameIndex: number, turn = 1, bayerX = 0, bayerY = 0): number {
  const v = Math.floor(marchX) * 0.7548776662466927
    + Math.floor(marchY) * 0.5698402909980532
    + bayerX * 0.25
    + bayerY * 0.5
    + (((frameIndex | 0) % 4096 + 4096) % 4096) * 0.61803398875 * turn
  return v - Math.floor(v)
}

/** Normalized transmittance-weighted hit distance in [0, 1] over 32 km depth range (CPU twin). */
export function cloudMarchHitDepthNorm(
  weightedDistSum: number,
  weightSum: number,
  fallbackDist = CLOUD_MARCH_NO_HIT,
  depthRange = CLOUD_MARCH_DEPTH_RANGE,
): number {
  const dist = weightSum > 0.002 ? weightedDistSum / weightSum : fallbackDist
  if (!Number.isFinite(dist) || dist <= 0) return 0
  return Math.max(0, Math.min(1, dist / Math.max(1, depthRange)))
}

/** Extension context exposed to Track D's high-altitude volumetric cirrus/altostratus slab. */
export interface CloudUpperLayerContext {
  readonly origin: N
  readonly direction: N
  readonly deckTop: N
  readonly deckStop: N
  readonly invR: N
  readonly radius: N
  readonly centre: N
  readonly jitter: N
  readonly lowSun: N
  readonly lowDir: N
  readonly zenith: N
  readonly horizon: N
  readonly night: N
  readonly cirrusAltitude: N
}

/** Premultiplied radiance, transmission, and optional weighted hit distance from an upper cloud layer. */
export interface CloudUpperLayerResult {
  readonly radiance: N
  readonly transmission: N
  readonly hitDist?: N
}

/** Pluggable high-altitude cloud slab callback (Track D extension hook). */
export type CloudUpperLayerHook = (ctx: CloudUpperLayerContext) => CloudUpperLayerResult | null

export interface CloudMarchPassContext {
  readonly checkerboard: boolean
  readonly bayerOffset: N
  readonly fullSize: N
  readonly invFullSize: N
  readonly marchSize: N
  readonly frameIndexU: N
  readonly fullFrameU: N
}

/** MRT output struct for cloud march passes (never use reserved WGSL identifiers like `meta`). */
export const CloudMarchOut = struct({ color: 'vec4', hitInfo: 'vec4' }, 'CloudMarchOut')

/** Compute sample UV, march pixel, target height, and stride-1 R2 jitter for a `CloudMarchPassContext`. */
export function cloudMarchSampleCoords(cb: CloudMarchPassContext, r2TurnU: N): {
  sampleUv: N
  targetHeight: N
  rayJitter: N
} {
  const marchPx = floor(screenCoordinate.xy).toVar()
  const isFull = cb.fullFrameU.greaterThan(0.5)
  const fullPixel: N = (cb.checkerboard
    ? select(isFull, marchPx, marchPx.mul(2).add(cb.bayerOffset))
    : marchPx).toVar()
  const halfPx: N = cb.invFullSize.mul(0.5)
  const sampleUv: N = (clamp(fullPixel.add(0.5).mul(cb.invFullSize) as N, halfPx, vec2(1).sub(halfPx)) as N).toVar()
  const bayerPhase = cb.checkerboard
    ? select(isFull, float(0), cb.bayerOffset.x.mul(0.25).add(cb.bayerOffset.y.mul(0.5)))
    : float(0)
  const rayJitter = fract(
    dot(marchPx, vec2(0.7548776662, 0.5698402910))
      .add(bayerPhase)
      .add(cb.frameIndexU.mul(0.61803398875).mul(r2TurnU)),
  ).toVar()
  return { sampleUv, targetHeight: cb.fullSize.y, rayJitter }
}

/** Pack transmittance-weighted hit distance and validity into `hitInfo` (`vec4(tHit/32000, valid, 0, 1)`). */
export function packCloudHitInfo(hitDistSum: N, hitWeightSum: N): N {
  const hasHit = hitWeightSum.greaterThan(0.002)
  const tHit = select(hasHit, hitDistSum.div(hitWeightSum.max(1e-4)), float(CLOUD_MARCH_NO_HIT))
  return vec4(clamp(tHit.mul(CLOUD_MARCH_INV_DEPTH_RANGE), 0, 1), select(hasHit, float(1), float(0)), 0, 1)
}

/**
 * Dual-attachment HalfFloat MRT cloud march pass supporting:
 *  - `checkerboard = true`: 1/4-pixel rotating 2x2 Bayer march on steady frames, automatically
 *    switching to a full-grid march on missing-history frames (first frame, camera cut, resize,
 *    or #824 fade-in start) so every pixel is marched with zero checkerboard flash.
 *  - `checkerboard = false`: full-grid march outputting premultiplied cloud color + true `tHit`
 *    for wind-advected `tHit` temporal reprojection without checkerboard subsampling.
 */
export class CloudCheckerboardMarch extends Node {
  static get type(): string { return 'CloudCheckerboardMarch' }
  readonly updateBeforeType = NodeUpdateType.FRAME
  readonly checkerboard: boolean
  readonly hitDepth = true
  readonly renderTarget: RenderTarget
  private readonly fullRenderTarget: RenderTarget
  readonly outputTexture: N
  readonly hitTexture: N
  readonly bayerOffset = uniform(new Vector2(0, 0))
  readonly fullSize = uniform(new Vector2(2, 2))
  readonly invFullSize = uniform(new Vector2(0.5, 0.5))
  readonly marchSize = uniform(new Vector2(1, 1))
  readonly frameIndexU = uniform(0)
  /** 1 when the current frame marched every pixel into `fullRenderTarget`, 0 for 1/4-res checkerboard. */
  readonly fullFrameU = uniform(1)
  autoUpdate = true
  textureNeedsUpdate = true
  private readonly material = new NodeMaterial()
  private readonly quad = new QuadMesh(this.material)
  private readonly bufSize = new Vector2()
  private state = {}
  private frameCounter = 0
  private pendingFullMarch = true

  constructor(
    private readonly scale: number,
    private readonly buildMarchFn: (cb: CloudMarchPassContext) => N,
    private readonly dependencies: readonly N[],
    checkerboard = true,
  ) {
    super('vec4')
    this.checkerboard = checkerboard
    const makeRt = (prefix: string) => {
      const rt = new RenderTarget(1, 1, {
        count: 2,
        type: HalfFloatType,
        depthBuffer: false,
        minFilter: LinearFilter,
        magFilter: LinearFilter,
        generateMipmaps: false,
      })
      rt.textures[0].name = `${prefix} radiance and opacity`
      rt.textures[1].name = `${prefix} hit depth`
      return rt
    }
    this.fullRenderTarget = makeRt('Cloud full-march')
    this.renderTarget = checkerboard ? makeRt('Cloud checkerboard') : this.fullRenderTarget
    this.outputTexture = passTexture(this as never, this.fullRenderTarget.textures[0])
    this.hitTexture = texture(this.fullRenderTarget.textures[1])
    this.material.name = checkerboard ? 'Cloud checkerboard march' : 'Cloud hit-depth march'
    this.material.depthTest = false
    this.material.depthWrite = false
    this.material.blending = NoBlending
    this.material.toneMapped = false
    // Build the MRT outputStruct strictly inside this material's own setup(), never inside
    // Node.setup(parentBuilder), so no struct or texture leaks onto the caller's RenderPipeline.
    const mat = this.material
    const origMatSetup = mat.setup.bind(mat)
    mat.setup = (matBuilder: N) => {
      if (!mat.fragmentNode) {
        const res = (this.buildMarchFn({
          checkerboard: this.checkerboard,
          bayerOffset: this.bayerOffset,
          fullSize: this.fullSize,
          invFullSize: this.invFullSize,
          marchSize: this.marchSize,
          frameIndexU: this.frameIndexU,
          fullFrameU: this.fullFrameU,
        }) as N).toVar()
        mat.fragmentNode = outputStruct(res.get('color'), res.get('hitInfo'))
      }
      return origMatSetup(matBuilder)
    }
  }

  get currentFrameIndex(): number { return this.frameCounter }
  get isFullMarchPending(): boolean { return !this.checkerboard || this.pendingFullMarch }

  /** Force the next rendered frame to march every pixel (first frame, camera cut, resize, fade-in). */
  requestFullMarch(): void {
    this.pendingFullMarch = true
  }

  setResolutionScale(nextScale: number): this {
    ;(this as unknown as { scale: number }).scale = nextScale
    this.pendingFullMarch = true
    return this
  }

  setup(builder: N): N {
    for (const dep of this.dependencies) dep?.build?.(builder)
    return this.outputTexture
  }

  updateBefore(frame: N): undefined {
    if (!this.autoUpdate) return
    const renderer = frame.renderer
    renderer.getDrawingBufferSize(this.bufSize)
    const minDim = this.checkerboard ? 2 : 1
    const fullW = Math.max(minDim, Math.floor(this.bufSize.x * this.scale))
    const fullH = Math.max(minDim, Math.floor(this.bufSize.y * this.scale))
    const mW = this.checkerboard ? Math.max(1, Math.ceil(fullW * 0.5)) : fullW
    const mH = this.checkerboard ? Math.max(1, Math.ceil(fullH * 0.5)) : fullH

    const fullResized = this.fullRenderTarget.width !== fullW || this.fullRenderTarget.height !== fullH
    if (fullResized) {
      this.fullRenderTarget.setSize(fullW, fullH)
      if (!(postCloudHistoryAcrossResize.value > 0.5)) this.pendingFullMarch = true
    }
    if (this.checkerboard && (this.renderTarget.width !== mW || this.renderTarget.height !== mH)) {
      this.renderTarget.setSize(mW, mH)
    }

    const doFull = !this.checkerboard || this.pendingFullMarch
    this.pendingFullMarch = false
    this.frameCounter = (this.frameCounter + 1) & 4095
    const [ox, oy] = cloudCheckerboardOffset(this.frameCounter)
    ;(this.bayerOffset.value as Vector2).set(ox, oy)
    ;(this.fullSize.value as Vector2).set(fullW, fullH)
    ;(this.invFullSize.value as Vector2).set(1 / fullW, 1 / fullH)
    ;(this.marchSize.value as Vector2).set(doFull ? fullW : mW, doFull ? fullH : mH)
    this.frameIndexU.value = this.frameCounter
    this.fullFrameU.value = doFull ? 1 : 0

    const activeTarget = doFull ? this.fullRenderTarget : this.renderTarget
    const savedMrt = (renderer as unknown as { getMRT?: () => unknown }).getMRT?.() ?? null
    this.state = RendererUtils.resetRendererState(renderer, this.state as never)
    try {
      ;(renderer as unknown as { setMRT?: (m: unknown) => void }).setMRT?.(null)
      renderer.autoClear = false
      renderer.setRenderTarget(activeTarget)
      this.quad.render(renderer)
      this.outputTexture.value = activeTarget.textures[0]
      this.hitTexture.value = activeTarget.textures[1]
    } finally {
      ;(renderer as unknown as { setMRT?: (m: unknown) => void }).setMRT?.(savedMrt)
      RendererUtils.restoreRendererState(renderer, this.state as never)
    }
    this.textureNeedsUpdate = false
  }

  dispose(): void {
    this.quad.dispose()
    this.material.dispose()
    if (this.renderTarget !== this.fullRenderTarget) deferTextureDispose(this.renderTarget)
    deferTextureDispose(this.fullRenderTarget)
    super.dispose()
  }
}
