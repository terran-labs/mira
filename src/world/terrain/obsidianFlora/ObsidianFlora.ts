import type { GrottoSite } from '../Grottos'
import type { Camera, Mesh, PerspectiveCamera, Scene } from 'three/webgpu'
import type { CoveredWarm, System } from '../../../core/Game'
import { nextFrame, type SliceStep } from '../../../core/sliced'
import type { TerrainData } from '../generate'
import type { HeightSampler } from '../sampler'
import { hasGlassCountry } from './country'
import type { FireGround, WarmGrove, createObsidianGrove, obsidianGroveSteps } from './grove'

/** Milliseconds of a frame the plants may take: behind the loading screen, and in play when the world changes. */
const COVERED_MS = 30, IN_PLAY_MS = 4

/**
 * The native plants of Fire's obsidian country (issues #864, #1093). Only this lifecycle loads at boot.
 * The plants themselves are fetched only where a world has such country (country.ts). They are made
 * ready before play whatever `flora.obsidianDensity` says, so a host who turns it up in play freezes nobody.
 *
 * They are planned and built in small pieces (#866). A world that changes meanwhile takes back what was begun.
 *
 * It notices a new world by its terrain data. `rebuild` says the new world's grottos are laid out,
 * so the plants can keep clear of them.
 */
export class ObsidianFlora implements System {
  private grove?: ReturnType<typeof createObsidianGrove>
  private staged?: WarmGrove
  private staging?: Promise<void>
  private primaryExposed = false
  private loading?: Promise<void>
  /** The world the plants stand on, or are being loaded for. */
  private built?: TerrainData
  /** The world whose grottos are known. */
  private laid: TerrainData
  /** The plants being planned and built now, a piece at a time. */
  private job?: Generator<SliceStep, void>
  /** What the build takes of a frame. More as soon as somebody waits for it behind the loading screen, whoever began it. */
  private turnMs = IN_PLAY_MS
  private retryAt = 0
  private revision = 0

  constructor(
    private scene: Scene, private sampler: HeightSampler, private camera: Camera,
    private entered: () => boolean, private grottos: () => readonly GrottoSite[],
    private ground?: () => FireGround,
  ) {
    this.laid = sampler.data
  }

  /** Triangles, draw calls and shadow draws of the plants now drawn. */
  stats() { return this.grove?.stats() ?? { triangles: 0, draws: 0, shadows: 0 } }

  rebuild() {
    this.clear()
    this.laid = this.sampler.data
    ObsidianFlora.prefetch(this.laid)
  }

  /** The ground of this world was shaped, now (#542). The plants it has go on standing until `reseatSteps`; any still being made are begun again there. */
  shaped() {
    if (this.grove) this.built = this.laid = this.sampler.data
  }

  *reseatSteps(): Generator<SliceStep, void> {
    const { grove } = this
    if (!grove || this.built !== this.sampler.data) return this.rebuild()
    yield* grove.reseatSteps(this.sampler, this.grottos(), this.ground?.())
  }

  // The first world draw can outrun a dynamic import started at entry. Fetch
  // only the code with the terrain. Site planning still waits for entry.
  private static prefetched?: Promise<typeof import('./grove')>
  static prefetch(data: TerrainData) {
    if (this.prefetched || !hasGlassCountry(data)) return
    this.prefetched = import('./grove')
    void this.prefetched.catch(() => { this.prefetched = undefined })
  }

  private clear() {
    this.revision++
    this.retryAt = 0
    this.loading = undefined
    this.built = undefined
    this.job?.return()
    this.job = undefined
    this.turnMs = IN_PLAY_MS
    this.grove?.dispose()
    this.grove = undefined
    this.staged = undefined
    this.staging = undefined
    this.primaryExposed = false
  }

  private looked?: { data: TerrainData; glass: boolean }
  /** Has this world any glass country? Asked every frame, so it is worked out once for each world. */
  private glassy(data: TerrainData): boolean {
    if (this.looked?.data !== data) this.looked = { data, glass: hasGlassCountry(data) }
    return this.looked.glass
  }

  private startLoad(): Promise<void> | undefined {
    const data = this.sampler.data
    if (this.built && this.built !== data) this.clear()
    if (this.built === data || this.laid !== data) return this.loading
    if (!this.glassy(data)) return undefined
    if (!this.entered() || performance.now() < this.retryAt) return undefined
    this.built = data
    const revision = this.revision
    this.staging = (ObsidianFlora.prefetched ?? import('./grove')).then(({ obsidianGroveSteps }) => {
      if (revision !== this.revision) return
      this.job = this.grow(obsidianGroveSteps(this.scene, this.sampler, this.grottos(), this.ground?.(),
        grove => { this.staged = grove }), data)
      // The first yield exposes the two hidden meshes. Planning stays sliced.
      this.job.next()
    })
    const task = this.staging.then(() => {
      if (revision === this.revision && this.job) return this.inTurns(this.job)
    }).catch(err => {
      if (revision === this.revision) {
        this.staged = undefined
        this.primaryExposed = false
        this.built = undefined
        this.retryAt = performance.now() + 5000
      }
      console.warn('Obsidian flora failed to load; will retry later', err)
    })
    this.loading = task
    void task.finally(() => { if (this.loading === task) { this.loading = undefined; this.turnMs = IN_PLAY_MS } })
    return task
  }

  /** The build, given up as soon as its world is not the one in play any more. */
  private *grow(build: ReturnType<typeof obsidianGroveSteps>, data: TerrainData): Generator<SliceStep, void> {
    try {
      for (;;) {
        if (this.sampler.data !== data || !this.entered()) { this.built = undefined; return }
        const step = build.next()
        if (step.done) { this.grove = step.value ?? undefined; return }
        yield step.value
      }
    } finally {
      build.return(null)
      if (!this.grove) this.staged = undefined
    }
  }

  /** `runSliced`, with a share of the frame that can change while the build is under way. */
  private async inTurns(job: Generator<SliceStep, void>): Promise<void> {
    for (;;) {
      await nextFrame()
      const began = performance.now()
      do if (job.next().done) return
      while (performance.now() - began < this.turnMs)
    }
  }

  // Start the lazy import before the first visible world draw.
  prepareEntryMaterials() { this.prepareCoveredDraw() }

  stageLongestMeshes() { return this.staged ? undefined : this.staging }

  prepareCoveredDraw() {
    if (this.startLoad()) this.turnMs = COVERED_MS
  }

  // A sliced grove can miss the world sweep. Submit its real meshes while discovery still
  // accepts async pipelines, before the CPU warmup and the first confirmation draw.
  async warmCovered(warm: CoveredWarm): Promise<void> {
    if (this.primaryExposed) return
    this.prepareCoveredDraw()
    await this.staging
    if (this.staged && !this.primaryExposed) warm.draw()
  }

  async warmCpuDuringBatch(yieldFrame: (label: string) => Promise<void>): Promise<void> {
    const task = this.startLoad()
    if (!task) return
    this.turnMs = COVERED_MS
    await task
    await yieldFrame('Obsidian flora')
  }

  *precompileMeshes(): Iterable<Mesh> {
    if (!this.staged) return
    yield* this.staged.precompileMeshes(this.camera)
    this.primaryExposed = true
  }

  precompileLongestMeshes(): Iterable<Mesh> { return this.precompileMeshes() }
  precompileQualityMeshes(): Iterable<Mesh> { return this.staged?.precompileMeshes(this.camera) ?? [] }
  precompileReliefMeshes(): Iterable<Mesh> { return this.precompileQualityMeshes() }

  update(dt: number) {
    this.startLoad()
    this.grove?.update(dt, this.camera as PerspectiveCamera)
  }

  dispose() { this.clear() }
}
