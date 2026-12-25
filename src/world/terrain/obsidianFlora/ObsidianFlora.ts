import type { Camera, Mesh, PerspectiveCamera, Scene } from 'three/webgpu'
import type { System } from '../../../core/Game'
import { runSliced, type SliceStep } from '../../../core/sliced'
import type { TerrainData } from '../generate'
import type { HeightSampler } from '../sampler'
import { hasGlassCountry } from './country'
import type { FireGround, createObsidianGrove, obsidianGroveSteps } from './grove'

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
  private loading?: Promise<void>
  /** The world the plants stand on, or are being loaded for. */
  private built?: TerrainData
  /** The world whose grottos are known. */
  private laid?: TerrainData
  /** The plants being planned and built now, a piece at a time. */
  private job?: Generator<SliceStep, void>
  private retryAt = 0
  private revision = 0

  constructor(
    private scene: Scene, private sampler: HeightSampler, private camera: Camera,
    private entered: () => boolean, private grottos: () => readonly { x: number; z: number }[],
    private ground?: () => FireGround,
  ) { this.laid = sampler.data }

  /** Triangles, draw calls and shadow draws of the plants now drawn. */
  stats() { return this.grove?.stats() ?? { triangles: 0, draws: 0, shadows: 0 } }

  rebuild() {
    this.clear()
    this.laid = this.sampler.data
  }

  private clear() {
    this.revision++
    this.retryAt = 0
    this.loading = undefined
    this.built = undefined
    this.job?.return()
    this.job = undefined
    this.grove?.dispose()
    this.grove = undefined
  }

  private looked?: { data: TerrainData; glass: boolean }
  /** Has this world any glass country? Asked every frame, so it is worked out once for each world. */
  private glassy(data: TerrainData): boolean {
    if (this.looked?.data !== data) this.looked = { data, glass: hasGlassCountry(data) }
    return this.looked.glass
  }

  private startLoad(turnMs: number): Promise<void> | undefined {
    const data = this.sampler.data
    if (this.built && this.built !== data) this.clear()
    if (this.built === data || this.laid !== data) return this.loading
    if (!this.glassy(data)) return undefined
    if (!this.entered() || performance.now() < this.retryAt) return undefined
    this.built = data
    const revision = this.revision
    const task = import('./grove').then(({ obsidianGroveSteps }) => {
      if (revision !== this.revision) return
      this.job = this.grow(obsidianGroveSteps(this.scene, this.sampler, this.grottos(), this.ground?.()), data)
      return runSliced(this.job, turnMs)
    }).catch(err => {
      if (revision === this.revision) {
        this.built = undefined
        this.retryAt = performance.now() + 5000
      }
      console.warn('Obsidian flora failed to load; will retry later', err)
    })
    this.loading = task
    void task.finally(() => { if (this.loading === task) this.loading = undefined })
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
    } finally { build.return(null) }
  }

  prepareCoveredDraw() { this.startLoad(COVERED_MS) }

  async warmCpuDuringBatch(yieldFrame: (label: string) => Promise<void>): Promise<void> {
    const task = this.startLoad(COVERED_MS)
    if (!task) return
    await task
    await yieldFrame('Obsidian flora')
  }

  *precompileMeshes(): Iterable<Mesh> {
    if (this.grove) yield* this.grove.precompileMeshes(this.camera)
  }

  precompileQualityMeshes(): Iterable<Mesh> { return this.precompileMeshes() }

  update(dt: number) {
    this.startLoad(IN_PLAY_MS)
    this.grove?.update(dt, this.camera as PerspectiveCamera)
  }

  dispose() { this.clear() }
}
