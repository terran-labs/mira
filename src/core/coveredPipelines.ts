import type { Mesh, Object3D, WebGPURenderer } from 'three/webgpu'
import type { ReadyPass } from './busyChip'
import { recordEntryWarmIssue } from './diagnostics'
import type { LatePart } from './lateShaderList'
import { shaderName } from './lateVehicleParts'
import { droppedShaders } from './unseenShaders'

const composites = new WeakSet<object>()
const deferredMaterials = new WeakSet<object>()

/** Three's final output mesh has its own scene. The terminal composite and its dedicated
 * blur passes may join discovery together. Other texture generators still submit in order. */
export function registerCoveredComposite(pipeline: object) {
  const mesh = (pipeline as { _quadMesh?: object })._quadMesh
  if (mesh) composites.add(mesh)
}

const DEFERRED_MAT_KEYS = [
  '_material', '_highPassFilterMaterial', '_compositeMaterial', '_resolveMaterial', '_denoiseMaterial',
  'material', 'injectMaterial', 'gatherMaterial',
] as const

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

/** What a render object is drawn into: three's render context. Its textures are null on the canvas itself. */
interface Target { depth?: boolean; depthTexture?: object | null; textures?: readonly object[] | null }
interface RenderObject { object: { isQuadMesh?: boolean } & object; material?: { name?: string; type?: string; userData?: Record<string, unknown> } & object; pipeline: object; geometry: object; scene: object; dispose?(): void; context?: Target }
interface CoveredBackend {
  device?: GPUDevice
  parallel?: unknown
  /** What three keeps about a texture or a pipeline on the device. */
  get?(key: object): { format?: unknown; error?: boolean }
  createRenderPipeline(object: RenderObject, promises: Promise<unknown>[] | null): void
  destroyPipeline?(pipeline: object): void
  draw(object: RenderObject, ...args: unknown[]): void
}

// A target change can retire the last user of a program before Three's next
// COMPLETION_STATUS_KHR poll. Keep its backend data alive until that poll finishes.
// Multiple discovery batches may overlap on the same renderer.
interface WebGLLinks {
  pending: Map<object, boolean>
  destroy: (pipeline: object) => void
}
const linking = new WeakMap<CoveredBackend, WebGLLinks>()

function requestPipeline(backend: CoveredBackend, create: CoveredBackend['createRenderPipeline'],
  object: RenderObject, requests: Promise<unknown>[]) {
  if (backend.device || !backend.parallel || !backend.destroyPipeline) return create.call(backend, object, requests)
  const index = requests.length
  create.call(backend, object, requests)
  if (index === requests.length) return

  const pipeline = object.pipeline
  let links = linking.get(backend)
  if (!links) {
    const pending = new Map<object, boolean>(), destroy = backend.destroyPipeline
    links = { pending, destroy }
    linking.set(backend, links)
    backend.destroyPipeline = function (target) {
      if (pending.has(target)) pending.set(target, true)
      else destroy.call(this, target)
    }
  }
  const { pending, destroy } = links
  pending.set(pipeline, false)
  requests[index] = requests[index].finally(() => {
    const retired = pending.get(pipeline)
    pending.delete(pipeline)
    if (!pending.size) {
      linking.delete(backend)
      backend.destroyPipeline = destroy
    }
    if (retired) destroy.call(backend, pipeline)
  })
}
const POST_QUAD_MATERIAL = /^(Bloom|RTT|Render Pipeline|GTAO|TRAA|TAAU|SSS|SSGI|Denoise|Cloud temporal|Froxel|ride-hull-fallback)/

function isPostQuad(object: RenderObject): boolean {
  if (!object.object?.isQuadMesh) return false
  const name = object.material?.name
  return typeof name === 'string' && POST_QUAD_MATERIAL.test(name)
}
interface FrameClock { frameId: number }
/** What readyPass() reads of the installed three. tests/core/busy-chip-1477.test.ts holds it to that version. */
interface DrawnQuad extends RenderObject {
  pipeline: { fragmentProgram?: { code?: string } }
  context?: Target & { stencil?: boolean; sampleCount?: number }
  getBindings(): { bindings: readonly { isSampledTexture?: boolean; texture?: object | null; generation?: number | null }[] }[]
  getVertexBuffers(): object[]
  getIndex(): object | null
  getIndirect(): object | null
  getDrawParameters(): { vertexCount: number; instanceCount: number; firstVertex: number } | null
}
interface OnDevice { texture?: GPUTexture; pipeline?: GPURenderPipeline | null; error?: boolean; group?: GPUBindGroup; buffer?: GPUBuffer }
type ConfirmedDraws = WeakMap<RenderObject, { pipeline: object; geometry: object; submitted: boolean }>
/** When a pipeline left for later will be there. Another thing can wear the same one. */
const left = new WeakMap<object, Promise<void>>()
const rendererDraws = new WeakMap<CoveredBackend, ConfirmedDraws>()

/** Use Three's async pipeline request on the exact render objects selected by the
 * production passes. The backend hooks are scoped to a single synchronous traversal.
 * Other renderers, ordinary world frames and promise continuations keep their own state.
 */
export class CoveredPipelines {
  private readonly pending: Promise<void>[] = []
  needsConfirmation = false
  get pendingCount(): number { return this.pending.length }
  private open = 0
  /** How many requests that ready() waits for are still open. */
  get waitedFor(): number { return this.open }
  /** Called whenever one of those was answered. */
  onAnswer?: () => void
  /** Whether everything asked for so far that ready() waits for has been answered. */
  get answered(): boolean { return this.open === 0 }
  private constructor(private readonly backend: CoveredBackend, private readonly clock: FrameClock, private readonly scene: object, private readonly confirmed: ConfirmedDraws, private readonly renderer: WebGPURenderer, private readonly onProgress?: () => void) {}

  static forRenderer(renderer: WebGPURenderer, scene: object, onProgress?: () => void): CoveredPipelines | null {
    const backend = renderer.backend as unknown as CoveredBackend
    const clock = (renderer as unknown as { _nodes?: { nodeFrame?: FrameClock } })._nodes?.nodeFrame
    if (!clock || !(backend.device || backend.parallel) || typeof backend.createRenderPipeline !== 'function'
      || typeof backend.draw !== 'function') return null
    let draws = rendererDraws.get(backend)
    if (!draws) { draws = new WeakMap(); rendererDraws.set(backend, draws) }
    return new CoveredPipelines(backend, clock, scene, draws, renderer, onProgress)
  }

  /** Request one invisible mesh's pipelines on the live post and shadow
   * targets. Only this mesh is withheld from the draw. A separate Three
   * compile context would bind the wrong camera uniforms (#1398). */
  discoverHidden(mesh: Mesh, draw: () => void): void {
    const path: Object3D[] = []
    let parent: Object3D | null = mesh
    while (parent && parent !== this.scene) {
      path.push(parent)
      parent = parent.parent
    }
    // A world change detached it, or ordinary play is already drawing it.
    if (!parent || path.every(o => o.visible)) return draw()
    const hidden: Object3D[] = [], siblings: Object3D[] = []
    const culled = mesh.frustumCulled
    try {
      mesh.frustumCulled = false
      for (let i = path.length - 1; i >= 0; i--) {
        const o = path[i]
        if (!o.visible) { hidden.push(o); o.visible = true }
        // Opening a parent must never reveal a sleeping actor beside it.
        if (hidden.length) for (const child of o.children) {
          if (child !== path[i-1] && child.visible) { siblings.push(child); child.visible = false }
        }
      }
      this.run(true, draw, undefined, undefined, mesh)
    } finally {
      mesh.frustumCulled = culled
      for (const o of hidden) o.visible = false
      for (const o of siblings) o.visible = true
    }
  }

  /**
   * Build hidden meshes' graphs and `leave` their pipelines, one by one, for whoever asks for them later (#1477). They
   * count neither towards ready() nor towards the confirmation draws. Something else first met in this draw is asked for
   * and waited for like the rest. Returns the meshes it took, without those that are detached or already visible, and
   * when all of them are built, by what `leave` promises.
   */
  leaveMeshes(meshes: Iterable<Mesh>, draw: () => void, leave: (part: LatePart, object: Mesh) => Promise<void>): { meshes: Mesh[]; ready: Promise<void> } {
    const asked: Mesh[] = [], keep = new Set<Object3D>(), paths: Object3D[][] = []
    for (const mesh of meshes) {
      const path: Object3D[] = []
      let parent: Object3D | null = mesh
      while (parent && parent !== this.scene) { path.push(parent); parent = parent.parent }
      if (!parent || path.every(o => o.visible)) continue
      asked.push(mesh); paths.push(path)
      for (const o of path) keep.add(o)
    }
    if (!asked.length) return { meshes: asked, ready: Promise.resolve() }
    const hidden: Object3D[] = [], siblings: Object3D[] = [], opened = new Set<Object3D>(), culled = asked.map(mesh => mesh.frustumCulled)
    const built: Promise<void>[] = []
    try {
      for (const mesh of asked) mesh.frustumCulled = false
      for (const path of paths) for (let i = path.length - 1, open = false; i >= 0; i--) {
        const o = path[i]
        if (!o.visible) { hidden.push(o); opened.add(o); o.visible = true }
        open ||= opened.has(o)
        // Opening a parent must never reveal a sleeping actor beside it.
        if (open) for (const child of o.children) if (!keep.has(child) && child.visible) { siblings.push(child); child.visible = false }
      }
      this.run(true, draw, undefined, undefined, undefined, { has: object => (asked as object[]).includes(object), take: (part, object) => { built.push(this.leaveOne(part, late => leave(late, object as Mesh))) } })
    } finally {
      asked.forEach((mesh, i) => { mesh.frustumCulled = culled[i] })
      for (const o of hidden) o.visible = false
      for (const o of siblings) o.visible = true
    }
    // A pipeline one of them shares with something else was met there: it may still be building, or be left for later itself.
    for (const { object, pipeline } of this.drawn ?? []) {
      const shared = pipeline && (asked as (object | undefined)[]).includes(object) && left.get(pipeline)
      if (shared) built.push(shared)
    }
    return { meshes: asked, ready: Promise.all([...built, ...this.pending]).then(() => {}) }
  }

  /** Which materials' pipelines are held back until leaveHeld(), by shaderName (#1477). Three leaves out what has no pipeline yet. */
  hold: ((material: string | undefined) => boolean) | null = null
  private held: LatePart[] = []

  private part(material: string, object: RenderObject): LatePart {
    const { pipeline } = object, { side } = object.material as { side?: number }
    return { material, pipeline, ask: requests => this.askOne(material, object, pipeline, side, requests),
      askable: () => { const wearer = this.wearer(object, pipeline); return !wearer || this.hasFormats(wearer) } }
  }

  private leaveOne(part: LatePart, leave: (part: LatePart) => Promise<void>): Promise<void> {
    const ready = leave(part)
    if (part.pipeline) left.set(part.pipeline, ready)
    return ready
  }

  /** Three's own list of what it draws. What it has thrown away is not in it, and has no bindings left to ask with. */
  private get drawn(): Set<RenderObject> | undefined {
    return (this.renderer as unknown as { _objects?: { _renderObjects?: Set<RenderObject> } | null })._objects?._renderObjects
  }

  /**
   * Whether three knows the formats of what this one is drawn into. It reads them at the moment of the request, and they
   * are gone from a resize or a graphics step until the next draw into that target, for good if another took its place
   * (#1477). Without them the device refuses the pipeline, and three never draws its wearers again.
   */
  private hasFormats({ context }: RenderObject): boolean {
    const { backend } = this
    if (!context || !backend.device || !backend.get) return true
    const known = (texture: object | undefined) => !!texture && backend.get!(texture).format !== undefined
    return (context.textures ?? []).every(known) && (!context.depth || !context.depthTexture || known(context.depthTexture))
  }

  /** Who can ask for this pipeline: the one met first, or another that wears it, rather one whose target is there. */
  private wearer(first: RenderObject, pipeline: object): RenderObject | undefined {
    const { drawn } = this, here = !drawn || (drawn.has(first) && first.pipeline === pipeline)
    if (here && this.hasFormats(first)) return first
    let any = here ? first : undefined
    for (const other of drawn ?? []) if (other.pipeline === pipeline) {
      if (this.hasFormats(other)) return other
      any ??= other
    }
    return any
  }

  /** Three would leave these wearers out for good. Thrown away, they are asked for anew when they are next drawn. */
  private startAnew(material: string, pipeline: object, why: unknown): void {
    recordEntryWarmIssue('Late shader request failed')
    console.warn('Late shader request failed', material, why)
    this.needsConfirmation = true
    for (const other of [...this.drawn ?? []]) if (other.pipeline === pipeline) try { other.dispose?.() } catch { /* It is asked for anew all the same. */ }
  }

  /**
   * Ask for one held pipeline, on its own: whatever goes wrong here must never end an entry. Three replaces a render
   * object when another look or graphics level changes its cache key, so the one met first may be gone. Another one may
   * share its pipeline, and three never asks twice for one it has an entry for: then that one asks. Returns false when
   * nobody has it any more. What replaced it has a pipeline of its own, which was held or built when it was drawn.
   */
  private askOne(material: string, first: RenderObject, pipeline: object, side: number | undefined, requests: Promise<unknown>[]): boolean {
    const wearer = this.wearer(first, pipeline)
    if (!wearer) {
      droppedShaders.push(material)
      if (droppedShaders.length > 200) droppedShaders.shift()
      return false
    }
    if (!this.hasFormats(wearer)) {
      this.startAnew(material, pipeline, 'its target is gone')
      return false
    }
    // Three turns a two-sided transparent material's side for each of its two passes, and the request reads it.
    const worn = wearer.material as { side?: number }, now = worn.side, from = requests.length
    worn.side = side
    try { requestPipeline(this.backend, this.backend.createRenderPipeline, wearer, requests) } catch (error) {
      this.startAnew(material, pipeline, error)
      return false
    } finally { worn.side = now }
    // Three answers a refused request as if it were built, and only marks the pipeline.
    for (let i = from; i < requests.length; i++) requests[i] = requests[i].then(answer => {
      if (this.backend.get?.(pipeline).error) this.startAnew(material, pipeline, 'the device refused it')
      return answer
    })
    return true
  }

  /**
   * Hand on what was held back. Those `needed` after all are asked for now and waited for like the rest. The others go to
   * `leave`, not asked for, and count neither towards ready() nor towards the confirmation draws.
   */
  leaveHeld(leave: (part: LatePart) => Promise<void>, needed: (material: string) => boolean = () => false): void {
    const { held } = this, first: Promise<unknown>[] = []
    this.hold = null
    this.held = []
    for (const part of held) if (needed(part.material)) part.ask(first)
    this.track(first)
    for (const part of held) if (!needed(part.material)) void this.leaveOne(part, leave)
  }

  /** Wait for these requests like for the batch's own. */
  track(requests: Promise<unknown>[], failure = 'Covered graphics pipeline failed'): void {
    this.open += requests.length
    for (const request of requests) this.pending.push(request.then(() => {
      this.open--
      this.onProgress?.()
      this.onAnswer?.()
    }, error => {
      this.open--
      this.failed = true
      this.onProgress?.()
      this.onAnswer?.()
      console.warn(failure, error)
    }))
  }

  /**
   * The largest full-screen pass of the picture whose shader is there, and of those the one with the longest shader. It is
   * read from what three keeps, and drawn past three: nothing of three's own is asked for, changed or marked (#1477).
   */
  readyPass(): ReadyPass | undefined {
    const { backend } = this, kept = (key: object) => backend.get!(key) as OnDevice
    if (!backend.device || !backend.get) return
    let best: { object: DrawnQuad; texture: GPUTexture; depth?: GPUTextureFormat; size: number; length: number } | undefined
    for (const each of this.drawn ?? []) {
      if (!each.object?.isQuadMesh || !each.pipeline || !this.inTheEntry(each)) continue
      const object = each as DrawnQuad, { context } = object, target = context?.textures?.length === 1 ? context.textures[0] : null
      if (!context || !target || context.stencil || (context.sampleCount ?? 1) > 1) continue
      const { texture } = kept(target), depth = context.depth ? context.depthTexture && kept(context.depthTexture).texture?.format : undefined
      if (!texture || texture.sampleCount > 1 || (context.depth && (!depth || depth.includes('stencil'))) || !this.ownDraw(object, object.pipeline)) continue
      const size = texture.width * texture.height, length = object.pipeline.fragmentProgram?.code?.length ?? 0
      if (!best || size > best.size || (size === best.size && length > best.length)) best = { object, texture, depth: depth ?? undefined, size, length }
    }
    if (!best) return
    const { object, depth, texture: { format, width, height } } = best, { pipeline } = object
    return { name: object.material?.name ?? '', format, width, height, depth, draw: () => this.drawn?.has(object) ? this.ownDraw(object, pipeline) : undefined }
  }

  /** What records this quad's draw, if its shader is there and all it reads is what three has now, not a texture replaced since. */
  private ownDraw(object: DrawnQuad, asked: object): ((pass: GPURenderPassEncoder) => void) | undefined {
    const kept = (key: object) => this.backend.get!(key) as OnDevice, textures = (this.renderer as unknown as { _textures?: { get(texture: object): { generation?: number } } })._textures
    const { pipeline, error } = kept(asked), draw = object.getDrawParameters()
    if (!textures || object.pipeline !== asked || !pipeline || error || !draw || object.getIndex() || object.getIndirect()) return
    const groups: GPUBindGroup[] = [], buffers: GPUBuffer[] = []
    for (const each of object.getBindings()) {
      const { group } = kept(each)
      if (!group || each.bindings.some(({ isSampledTexture, texture, generation }) => isSampledTexture && (!texture || !kept(texture).texture || textures.get(texture).generation !== generation))) return
      groups.push(group)
    }
    for (const each of object.getVertexBuffers()) {
      const { buffer } = kept(each)
      if (!buffer) return
      buffers.push(buffer)
    }
    return pass => {
      pass.setPipeline(pipeline)
      groups.forEach((group, i) => pass.setBindGroup(i, group))
      buffers.forEach((buffer, i) => pass.setVertexBuffer(i, buffer))
      pass.draw(draw.vertexCount, draw.instanceCount, draw.firstVertex)
    }
  }

  /** Whether this belongs to the world, its shadows or its post passes. What does not is a generator that needs its pixels at once. */
  private inTheEntry(object: RenderObject): boolean {
    return object.scene === this.scene || composites.has(object.object) || (object.material !== undefined && deferredMaterials.has(object.material)) || isPostQuad(object)
  }

  /** For a tracked look, return true when its selected materials have submitted geometry. Reports null for what is held back. */
  run(discover: boolean, draw: () => void, track?: (object: object, material?: object) => boolean,
    report?: (object: object, submitted: boolean | null) => void, only?: Mesh, late?: { has(object: object): boolean; take(part: LatePart, object: object): void }): boolean {
    const { backend } = this
    const create = backend.createRenderPipeline, submit = backend.draw
    const requests: Promise<unknown>[] = []
    let matched = false, missing = false
    // PassNode and the CSM camera cache use Three's frame serial. Advance it for
    // each distinct pose without advancing real time or stepping game physics.
    if (!only) this.clock.frameId++
    const isDeferred = (object: RenderObject) => only ? object.object === only : this.inTheEntry(object)
    if (discover) {
      const batch = this
      backend.createRenderPipeline = function (object, promises) {
        // A one-shot texture generator can run inside the traversal. It needs its
        // pixels immediately. Only defer geometry from the world, its caster passes, and registered post passes.
        if (!isDeferred(object)) return create.call(this, object, promises)
        if (late?.has(object.object)) return late.take(batch.part(shaderName(object.object, object.material) ?? '', object), object.object)
        const held = batch.hold && shaderName(object.object, object.material)
        if (held && batch.hold!(held)) {
          batch.held.push(batch.part(held, object))
          if (track?.(object.object, object.material)) report?.(object.object, null)
          return
        }
        if (track?.(object.object, object.material)) { missing = true; report?.(object.object, false) }
        // Three skips backend.draw while an asynchronous pipeline is pending. A cold
        // entry can therefore request the entire scene without issuing a single draw.
        batch.needsConfirmation = true
        // A target change or replacement of a Ride wire render object can retire
        // the WebGL program before Three polls its link on the next frame.
        const name = object.material?.name
        if (backend.parallel && !backend.device && (object.material?.type === 'Line2NodeMaterial' ||
          name === 'RTT' || name === 'TAAU.resolve' || name === 'GTAO' || name === 'SSS' || name === 'SSGI'))
          return create.call(this, object, null)
        return requestPipeline(this, create, object, promises ?? requests)
      }
      backend.draw = function (object, ...args) {
        if (!isDeferred(object)) return submit.call(this, object, ...args)
        if (late?.has(object.object)) return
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
        submit.call(this, object, ...args)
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
      this.track(requests)
    }
    return matched && !missing
  }

  /**
   * Discover off-screen helper pass pipelines (SkyViewLut, SkyEnvironmentMap capture + GGX filter,
   * WaterRipples) asynchronously inside this batch during covered entry discovery, suppressing their
   * dummy draws so real full helper passes run once batch.ready() resolves (#151).
   * In play the frame's serial stays (`newPose` false): what has already drawn this frame must not count it twice.
   */
  runHelpers(draw: () => void, newPose = true): void {
    const { backend } = this
    const create = backend.createRenderPipeline, submit = backend.draw
    const requests: Promise<unknown>[] = []
    if (newPose) this.clock.frameId++
    const batch = this
    backend.createRenderPipeline = function (object, promises) {
      batch.needsConfirmation = true
      return requestPipeline(this, create, object, promises ?? requests)
    }
    backend.draw = function () {
      batch.needsConfirmation = true
    }
    try { draw() }
    finally {
      backend.createRenderPipeline = create
      backend.draw = submit
      this.track(requests, 'Covered helper pipeline failed')
    }
  }

  private failed = false
  async ready(): Promise<boolean> {
    while (this.pending.length > 0) {
      const batch = this.pending.splice(0)
      await Promise.all(batch)
    }
    return !this.failed
  }
}
