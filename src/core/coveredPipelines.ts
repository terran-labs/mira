import type { WebGPURenderer } from 'three/webgpu'

const composites = new WeakSet<object>()
const deferredMaterials = new WeakSet<object>()

/** Three's final output mesh has its own scene. The terminal composite and its dedicated
 * blur passes may join discovery together. Other texture generators still submit in order. */
export function registerCoveredComposite(pipeline: object) {
  const mesh = (pipeline as { _quadMesh?: object })._quadMesh
  if (mesh) composites.add(mesh)
}

const DEFERRED_MAT_KEYS = ['_material', '_highPassFilterMaterial', '_compositeMaterial', '_resolveMaterial', '_denoiseMaterial'] as const

/**
 * Register a post-processing pass node (RenderPipeline, RTTNode, BloomNode, GTAONode, TRAANode,
 * SSSNode, SSGINode, DenoiseNode) so its full-screen quad pipelines are requested asynchronously
 * during CoveredPipelines discovery instead of compiling synchronously on the GPU thread.
 */
export function registerCoveredPassNode(node: object | null | undefined) {
  if (!node || typeof node !== 'object') return
  registerCoveredComposite(node)
  const record = node as Record<string, unknown>
  for (let i = 0; i < DEFERRED_MAT_KEYS.length; i++) {
    const mat = record[DEFERRED_MAT_KEYS[i]]
    if (mat && typeof mat === 'object') deferredMaterials.add(mat)
  }
  const blurMats = record._separableBlurMaterials
  if (Array.isArray(blurMats)) {
    for (let i = 0; i < blurMats.length; i++) {
      const mat = blurMats[i]
      if (mat && typeof mat === 'object') deferredMaterials.add(mat)
    }
  }
}

interface RenderObject {
  object: { isQuadMesh?: boolean; isMesh?: boolean; isLine?: boolean; isPoints?: boolean; isBatchedMesh?: boolean; occlusionTest?: boolean }
  material?: { name?: string; wireframe?: boolean }
  pipeline: object
  geometry: { indirect?: object | null }
  scene: object
  context?: { renderTarget?: object | null }
  getDrawParameters?(): { vertexCount: number; instanceCount: number } | null
}
interface CoveredBackend {
  device?: GPUDevice
  parallel?: unknown
  createRenderPipeline(object: RenderObject, promises: Promise<unknown>[] | null): void
  draw(object: RenderObject, ...args: unknown[]): void
}
const POST_QUAD_MATERIAL = /^(Bloom|RTT|Render Pipeline|GTAO|TRAA|TAAU|SSS|SSGI|Denoise)/

function isPostQuad(object: RenderObject): boolean {
  if (!object.object?.isQuadMesh) return false
  const name = object.material?.name
  return typeof name === 'string' && POST_QUAD_MATERIAL.test(name)
}
interface FrameClock { frameId: number }
type ConfirmedDraws = WeakMap<RenderObject, { pipeline: object; geometry: object; submitted: boolean }>
const rendererDraws = new WeakMap<CoveredBackend, ConfirmedDraws>()

// Only the selected beauty attachment is discarded. Shadow maps, reflections and
// one-shot texture generators rendered inside that traversal still need their pixels.
let discardedSceneTarget: object | undefined
export function withDiscardedSceneTarget(target: object, draw: () => void): void {
  const previous = discardedSceneTarget
  discardedSceneTarget = target
  try { draw() } finally { discardedSceneTarget = previous }
}

function submitDiscarded(backend: CoveredBackend, submit: CoveredBackend['draw'], ro: RenderObject, args: unknown[]): void {
  const { object, getDrawParameters } = ro
  if (!getDrawParameters || ro.geometry.indirect || object.isBatchedMesh || object.occlusionTest ||
      !(object.isMesh || object.isLine || object.isPoints)) {
    submit.call(backend, ro, ...args)
    return
  }
  const vertices = object.isPoints ? 1 : object.isLine || ro.material?.wireframe ? 2 : 3
  const owned = Object.hasOwn(ro, 'getDrawParameters')
  ro.getDrawParameters = function () {
    // Three already intersected drawRange and the material group, selected the index
    // buffer and calculated the first vertex/instance. Preserve those and empty draws.
    const params = getDrawParameters.call(this)
    if (!params || params.vertexCount <= 0 || params.instanceCount <= 0) return params
    // WebGL chooses draw*Instanced only for counts above one; keep the same native call.
    return { ...params, vertexCount: Math.min(vertices, params.vertexCount), instanceCount: Math.min(2, params.instanceCount) }
  }
  try { submit.call(backend, ro, ...args) }
  finally {
    if (owned) ro.getDrawParameters = getDrawParameters
    else delete ro.getDrawParameters
  }
}

/** Use Three's async pipeline request on the exact render objects selected by the
 * production passes. The backend hooks are scoped to a single synchronous traversal.
 * Other renderers, ordinary world frames and promise continuations keep their own state.
 */
export class CoveredPipelines {
  private readonly pending: Promise<void>[] = []
  needsConfirmation = false
  get pendingCount(): number { return this.pending.length }
  private constructor(private readonly backend: CoveredBackend, private readonly clock: FrameClock, private readonly scene: object, private readonly confirmed: ConfirmedDraws) {}

  static forRenderer(renderer: WebGPURenderer, scene: object): CoveredPipelines | null {
    const backend = renderer.backend as unknown as CoveredBackend
    const clock = (renderer as unknown as { _nodes?: { nodeFrame?: FrameClock } })._nodes?.nodeFrame
    if (!clock || !(backend.device || backend.parallel) || typeof backend.createRenderPipeline !== 'function'
      || typeof backend.draw !== 'function') return null
    let draws = rendererDraws.get(backend)
    if (!draws) { draws = new WeakMap(); rendererDraws.set(backend, draws) }
    return new CoveredPipelines(backend, clock, scene, draws)
  }

  /** For a tracked look, return true when its selected materials have submitted geometry. */
  run(discover: boolean, draw: () => void, track?: (object: object, material?: object) => boolean,
    report?: (object: object, submitted: boolean) => void): boolean {
    const { backend, scene } = this
    const create = backend.createRenderPipeline, submit = backend.draw
    const requests: Promise<unknown>[] = []
    let matched = false, missing = false
    // PassNode and the CSM camera cache use Three's frame serial. Advance it for
    // each distinct pose without advancing real time or stepping game physics.
    this.clock.frameId++
    const isDeferred = (object: RenderObject) =>
      object.scene === scene || composites.has(object.object) || (object.material !== undefined && deferredMaterials.has(object.material)) || isPostQuad(object)
    if (discover) {
      const batch = this
      backend.createRenderPipeline = function (object, promises) {
        // A one-shot texture generator can run inside the traversal. It needs its
        // pixels immediately. Only defer geometry from the world, its caster passes, and registered post passes.
        if (!isDeferred(object)) return create.call(this, object, promises)
        if (track?.(object.object, object.material)) { missing = true; report?.(object.object, false) }
        // Three skips backend.draw while an asynchronous pipeline is pending. A cold
        // entry can therefore request the entire scene without issuing a single draw.
        batch.needsConfirmation = true
        // Changing targets can retire these post pipelines before Three polls their
        // links on the next frame. Finish the WebGL link while it still owns the program.
        const name = object.material?.name
        if (backend.parallel && !backend.device && (name === 'RTT' || name === 'TAAU.resolve' || name === 'GTAO' || name === 'SSS' || name === 'SSGI'))
          return create.call(this, object, null)
        return create.call(this, object, promises ?? requests)
      }
      backend.draw = function (object, ...args) {
        if (!isDeferred(object)) return submit.call(this, object, ...args)
        const previous = batch.confirmed.get(object)
        if (!previous || previous.pipeline !== object.pipeline || previous.geometry !== object.geometry) batch.needsConfirmation = true
        if (track?.(object.object, object.material)) {
          matched = true
          if (!previous?.submitted || previous.pipeline !== object.pipeline || previous.geometry !== object.geometry) {
            missing = true
            batch.needsConfirmation = true
            report?.(object.object, false)
          } else report?.(object.object, true)
        }
      }
    } else {
      const seen = this.confirmed
      backend.draw = function (object, ...args) {
        // The first real submission of each object and pipeline still reaches the
        // driver. The unchanged world need not be rasterised once per parked pose.
        if (!isDeferred(object)) return submit.call(this, object, ...args)
        const previous = seen.get(object)
        const tracked = track?.(object.object, object.material) === true
        if (previous?.pipeline === object.pipeline && previous.geometry === object.geometry && (!tracked || previous.submitted)) {
          if (tracked) { matched = true; report?.(object.object, true) }
          return
        }
        const counts = (args[0] as { render?: { drawCalls: number } } | undefined)?.render
        const before = counts?.drawCalls
        if (discardedSceneTarget && object.scene === scene && object.context?.renderTarget === discardedSceneTarget) {
          submitDiscarded(this, submit, object, args)
        } else submit.call(this, object, ...args)
        const submitted = counts !== undefined && before !== undefined && counts.drawCalls > before
        if (tracked) {
          matched = true
          if (!submitted) missing = true
          report?.(object.object, submitted)
        }
        if (previous) {
          previous.submitted = submitted
          previous.pipeline = object.pipeline
          previous.geometry = object.geometry
        } else {
          seen.set(object, { pipeline: object.pipeline, geometry: object.geometry, submitted })
        }
      }
    }
    try { draw() }
    finally {
      backend.createRenderPipeline = create
      backend.draw = submit
      // Handle rejections immediately, including when the outer entry times out
      // before a system finishes.
      for (const request of requests) this.pending.push(request.then(() => {}, error => {
        this.failed = true
        console.warn('Covered graphics pipeline failed', error)
      }))
    }
    return matched && !missing
  }

  private failed = false
  async ready(): Promise<boolean> {
    await Promise.all(this.pending)
    return !this.failed
  }
}
