import type { CoordinateSystem, PerspectiveCamera, Mesh, Scene } from 'three/webgpu'
import type { System } from '../../../core/Game'
import type { RAPIER } from '../../../core/physics'
import type { SliceStep } from '../../../core/sliced'
import { LOOK_BADLANDS } from '../routeSurface'
import type { HeightSampler } from '../sampler'
import type { createGrove } from './grove'
import './params'

/** Metres kept clear round a mushroom grotto's middle, the same room the Mire's plants leave. */
const GROTTO_ROOM = 28

/**
 * The Badlands' native plants (#864). Only this hook loads at boot. The plants, their placement and
 * their material arrive with the first Badlands world whose `flora.livingArrival` is on, behind the
 * loading cover, and everything is released when the world changes.
 */
export class BadlandsFlora implements System {
  private ready = true
  private revision = 0
  private retryAt = 0
  private grove?: ReturnType<typeof createGrove>
  private loading?: Promise<void>

  constructor(
    private scene: Scene, private sampler: HeightSampler, private camera: PerspectiveCamera,
    private entered: () => boolean,
    /** Places nothing may grow: a grotto's middle, or any disc with its own radius. */
    private keepOut: () => readonly { x: number; z: number; radius?: number }[],
    private world?: RAPIER.World, private coordinates?: () => CoordinateSystem | undefined,
  ) {}

  get stats() { return this.grove?.stats }
  colliderCount() { return this.grove?.colliderCount() ?? 0 }
  syncColliders(px: number, pz: number) { this.grove?.syncColliders(px, pz) }

  clear() {
    this.revision++
    this.ready = false
    this.retryAt = 0
    this.loading = undefined
    this.grove?.dispose()
    this.grove = undefined
  }

  rebuild() {
    this.clear()
    this.ready = true
  }

  /** On ground a player has shaped (#542). Plants still being made are begun again. */
  *reseatSteps(): Generator<SliceStep, void> {
    if (!this.grove) return this.rebuild()
    yield* this.grove.reseatSteps(this.sampler, this.discs())
  }

  private discs() { return this.keepOut().map(d => ({ x: d.x, z: d.z, radius: d.radius ?? GROTTO_ROOM })) }

  private startLoad(): Promise<void> | undefined {
    if (!this.ready) return this.loading
    const { settings } = this.sampler.data
    if (Math.round(settings.look) !== LOOK_BADLANDS || !((settings.livingArrival ?? 0) > 0)) return undefined
    if (!this.entered() || performance.now() < this.retryAt) return this.loading
    this.ready = false
    const revision = this.revision
    const task = import('./grove').then(({ createGrove }) => {
      if (revision !== this.revision) return
      if (!this.entered()) { this.ready = true; return }
      this.grove = createGrove(this.scene, this.sampler, this.discs(), this.world)
    }).catch(err => {
      if (revision === this.revision) {
        this.ready = true
        this.retryAt = performance.now() + 5000
      }
      console.warn('Badlands flora failed to load; will retry later', err)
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
    await yieldFrame('Badlands flora')
  }

  *precompileMeshes(): Iterable<Mesh> {
    if (this.grove) yield* this.grove.precompileMeshes(this.camera)
  }

  precompileQualityMeshes(): Iterable<Mesh> { return this.precompileMeshes() }

  update(dt: number) {
    this.startLoad()
    this.grove?.update(dt, this.camera, this.coordinates?.())
  }

  dispose() { this.clear() }
}
