import type { Camera, Mesh, PerspectiveCamera, Scene } from 'three/webgpu'
import type { System } from '../../../core/Game'
// The graphics levels set these two, so they are registered before the plants load.
import '../../../../shared/obsidianFloraParams'
import type { TerrainData } from '../generate'
import type { HeightSampler } from '../sampler'
import type { createObsidianGrove } from './grove'

/** palettes.ts: 5 is Obsidian. */
const LOOK_OBSIDIAN = 5

/**
 * Obsidian's native plants (issue #864). Only this lifecycle loads at boot. The plants themselves
 * are fetched on Obsidian alone, and only with `flora.livingArrival` on.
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
  private retryAt = 0
  private revision = 0

  constructor(
    private scene: Scene, private sampler: HeightSampler, private camera: Camera,
    private entered: () => boolean, private grottos: () => readonly { x: number; z: number }[],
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
    this.grove?.dispose()
    this.grove = undefined
  }

  private startLoad(): Promise<void> | undefined {
    const data = this.sampler.data
    if (this.built && this.built !== data) this.clear()
    if (this.built === data || this.laid !== data) return this.loading
    if (Math.round(data.settings.look) !== LOOK_OBSIDIAN || !((data.settings.livingArrival ?? 0) > 0)) return undefined
    if (!this.entered() || performance.now() < this.retryAt) return undefined
    this.built = data
    const revision = this.revision
    const task = import('./grove').then(({ createObsidianGrove }) => {
      if (revision !== this.revision) return
      if (this.sampler.data !== data || !this.entered()) { this.built = undefined; return }
      this.grove = createObsidianGrove(this.scene, this.sampler, this.grottos())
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

  prepareCoveredDraw() { this.startLoad() }

  async warmCpuDuringBatch(yieldFrame: (label: string) => Promise<void>): Promise<void> {
    const task = this.startLoad()
    if (!task) return
    await task
    await yieldFrame('Obsidian flora')
  }

  *precompileMeshes(): Iterable<Mesh> {
    if (this.grove) yield* this.grove.precompileMeshes(this.camera)
  }

  precompileQualityMeshes(): Iterable<Mesh> { return this.precompileMeshes() }

  update(dt: number) {
    this.startLoad()
    this.grove?.update(dt, this.camera as PerspectiveCamera)
  }

  dispose() { this.clear() }
}
