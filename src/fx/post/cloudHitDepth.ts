/**
 * Transmittance-weighted cloud hit-depth pass (Slice A of Moonshot B).
 *
 * When `post.cloudHitReproject` is enabled, the volumetric cloud march writes a second HalfFloat
 * attachment alongside premultiplied cloud radiance/opacity:
 *   attachment 0 (`outputTexture`): premultiplied cloud RGBA (LinearFilter)
 *   attachment 1 (`hitTexture`):    vec4(tHit / 32000, hitValid, 0, 1) (NearestFilter)
 *
 * Keeping the MRT pass in its own module leaves `cloudStrata.ts` nearly untouched (easing merges
 * with Shape 3 and #1053) and guarantees that when `post.cloudHitReproject` is off (the default),
 * `cloudStrata.ts` emits the exact single-attachment `rtt(...)` pass from `30b335fdd`.
 */
import {
  HalfFloatType, LinearFilter, NearestFilter, NoBlending, Node, NodeMaterial, NodeUpdateType,
  QuadMesh, RendererUtils, RenderTarget, Vector2,
} from 'three/webgpu'
import { clamp, float, outputStruct, passTexture, select, struct, texture, vec4 } from 'three/tsl'
import { deferTextureDispose } from '../../core/textureLifecycle'

type N = any

/** Linear distance range (metres) used to normalize hit depth into [0, 1] (matches CloudTemporal). */
export const CLOUD_MARCH_DEPTH_RANGE = 32000
/** Fallback distance (metres) stored when a sight line intersects no cloud density. */
export const CLOUD_MARCH_NO_HIT = 10000

/**
 * Normalize a transmittance-weighted hit-distance accumulator into [0, 1] over CLOUD_MARCH_DEPTH_RANGE.
 * Mirrors `packCloudHitInfo` on the CPU for unit tests.
 */
export function cloudMarchHitDepthNorm(hitDistSum: number, hitWeightSum: number, fallbackDist: number): number {
  const dist = hitWeightSum > 1e-4 && Number.isFinite(hitDistSum)
    ? hitDistSum / hitWeightSum
    : fallbackDist
  if (!Number.isFinite(dist)) return CLOUD_MARCH_NO_HIT / CLOUD_MARCH_DEPTH_RANGE
  return Math.max(0, Math.min(1, dist / CLOUD_MARCH_DEPTH_RANGE))
}

/**
 * MRT return struct for the hit-depth volumetric cloud march.
 * Field names avoid `meta` (reserved WGSL keyword in Dawn/Tint).
 */
export const CloudMarchOut = struct({
  color: 'vec4',
  hitInfo: 'vec4',
}, 'CloudMarchOut')

/** Pack transmittance-weighted hit distance (`x`) and hit validity flag (`y`) into attachment 1. */
export function packCloudHitInfo(hitDistSum: N, hitWeightSum: N): N {
  const hasHit = hitWeightSum.greaterThan(1e-4)
  const meanDist = hitDistSum.div(hitWeightSum.max(1e-4))
  const normDepth = select(
    hasHit,
    clamp(meanDist.mul(1 / CLOUD_MARCH_DEPTH_RANGE), 0, 1),
    float(CLOUD_MARCH_NO_HIT / CLOUD_MARCH_DEPTH_RANGE),
  )
  return vec4(normDepth, select(hasHit, float(1), float(0)), 0, 1)
}

/**
 * Full-grid 2-attachment MRT cloud march pass (color + transmittance-weighted hit depth).
 * Preserves the exact resolution, UV grid, and `cloudMarchJitter()` pattern of the single-target
 * `rtt(...)` march so `CloudTemporal`'s 3x3 tent cancellation (#556, #709) remains unchanged.
 */
export class CloudHitDepthMarch extends Node {
  static get type(): string { return 'CloudHitDepthMarch' }
  readonly updateBeforeType = NodeUpdateType.FRAME
  readonly renderTarget: RenderTarget
  readonly outputTexture: N
  readonly colorTexture: N
  readonly hitTexture: N
  private readonly material = new NodeMaterial()
  private readonly quad = new QuadMesh(this.material)
  private readonly bufSize = new Vector2()
  private state = {}
  autoUpdate = true
  textureNeedsUpdate = true

  constructor(
    private scale: number,
    private readonly buildMarchFn: () => N,
    private readonly dependencies: readonly N[] = [],
  ) {
    super('vec4')
    this.renderTarget = new RenderTarget(1, 1, {
      count: 2,
      type: HalfFloatType,
      depthBuffer: false,
      minFilter: LinearFilter,
      magFilter: LinearFilter,
      generateMipmaps: false,
    })
    this.renderTarget.textures[0].name = 'Cloud radiance and opacity'
    this.renderTarget.textures[1].name = 'Cloud hit depth'
    this.renderTarget.textures[1].minFilter = NearestFilter
    this.renderTarget.textures[1].magFilter = NearestFilter
    this.outputTexture = passTexture(this as never, this.renderTarget.textures[0])
    // PassTextureNode.sample(uv) ignores custom UV offsets in Three.js r187; expose a plain TextureNode
    // for multi-tap neighborhood fetches (3x3 tent / variance clamp in CloudTemporal) while keeping
    // outputTexture as the pass dependency anchor.
    this.colorTexture = texture(this.renderTarget.textures[0])
    this.hitTexture = texture(this.renderTarget.textures[1])
    this.material.name = 'Cloud hit-depth march'
    this.material.depthTest = false
    this.material.depthWrite = false
    this.material.blending = NoBlending
    this.material.toneMapped = false
    // Build outputStruct strictly inside this material's own setup(), never inside Node.setup(parentBuilder),
    // so no MRT struct or texture binding leaks onto the caller's RenderPipeline.
    const mat = this.material
    const origMatSetup = mat.setup.bind(mat)
    mat.setup = (matBuilder: N) => {
      if (!mat.fragmentNode) {
        const res = (this.buildMarchFn() as N).toVar()
        mat.fragmentNode = outputStruct(res.get('color'), res.get('hitInfo'))
      }
      return origMatSetup(matBuilder)
    }
  }

  setResolutionScale(nextScale: number): this {
    this.scale = nextScale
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
    const w = Math.max(1, Math.floor(this.bufSize.x * this.scale))
    const h = Math.max(1, Math.floor(this.bufSize.y * this.scale))
    if (this.renderTarget.width !== w || this.renderTarget.height !== h) {
      this.renderTarget.setSize(w, h)
    }
    const savedMrt = (renderer as unknown as { getMRT?: () => unknown }).getMRT?.() ?? null
    this.state = RendererUtils.resetRendererState(renderer, this.state as never)
    try {
      ;(renderer as unknown as { setMRT?: (m: unknown) => void }).setMRT?.(null)
      renderer.autoClear = false
      renderer.setRenderTarget(this.renderTarget)
      this.quad.render(renderer)
      this.outputTexture.value = this.renderTarget.textures[0]
      this.colorTexture.value = this.renderTarget.textures[0]
      this.hitTexture.value = this.renderTarget.textures[1]
    } finally {
      ;(renderer as unknown as { setMRT?: (m: unknown) => void }).setMRT?.(savedMrt)
      RendererUtils.restoreRendererState(renderer, this.state as never)
    }
    this.textureNeedsUpdate = false
  }

  dispose(): void {
    this.quad.dispose()
    this.material.dispose()
    deferTextureDispose(this.renderTarget)
    super.dispose()
  }
}
