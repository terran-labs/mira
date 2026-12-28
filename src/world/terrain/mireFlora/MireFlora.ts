import { nextTask, runSliced } from '../../../core/sliced'
import { Frustum, Matrix4, type Mesh, type PerspectiveCamera, type Scene } from 'three/webgpu'
import type { Game, System } from '../../../core/Game'
import type { RAPIER } from '../../../core/physics'
import { seaLevel } from '../../seaLevel'
import type { HeightSampler, Vec3Like } from '../sampler'
import type { FloraWheels } from '../springFlora'
import { LOOK_MIRE } from '../SucculentGroves'
import type { createGrove, Site, Water } from './grove'

/** Only the lifecycle hook loads at boot. A world change invalidates a pending import
 * before the new ground and its grottos become available in separate rebuild steps. */
export class MireFlora implements System {
  private ready = true
  private revision = 0
  private retryAt = 0
  private grove?: ReturnType<typeof createGrove>
  private loading?: Promise<void>
  /** The water level the pads float on. Undefined until they are planted. */
  plantedSea?: number
  private readonly frustum = new Frustum()
  private readonly projection = new Matrix4()

  constructor(
    private scene: Scene, private sampler: HeightSampler, private camera: PerspectiveCamera,
    private entered: () => boolean, private grottos: () => readonly Site[],
    private level: Water, private sun: () => number,
    private world?: RAPIER.World,
    private driver?: () => Vec3Like | undefined,
    private caves?: Pick<import('../caves/Caverns').Caverns, 'watchInterior'>,
    private game?: Game,
    private drawn?: Water,
    private blooms?: () => readonly { x: number; z: number }[],
  ) {}

  get geckos() { return this.grove?.geckos }

  get floraSprings() {
    return this.grove?.floraSprings
  }

  /** The ground the trunks cover, once the plants are there. */
  get feet() {
    return this.grove?.feet
  }

  springPlantCount() {
    return this.grove?.springPlantCount ?? 0
  }

  colliderCount() {
    return this.grove?.colliderCount() ?? 0
  }

  syncColliders(px: number, pz: number) {
    this.grove?.syncColliders(px, pz)
  }

  stepSprings(body: RAPIER.RigidBody, dt: number, extraBodies?: readonly RAPIER.RigidBody[], wheels?: FloraWheels) {
    this.grove?.stepSprings(body, dt, extraBodies, wheels)
  }

  clear() {
    this.revision++
    this.ready = false
    this.retryAt = 0
    this.loading = undefined
    this.grove?.dispose()
    this.grove = undefined
    this.plantedSea = undefined
  }

  rebuild() {
    this.clear()
    this.ready = true
  }

  private startLoad(): Promise<void> | undefined {
    if (!this.ready || !this.entered()) return this.loading
    if (performance.now() < this.retryAt) return this.loading
    this.ready = false
    if (Math.round(this.sampler.data.settings.look) !== LOOK_MIRE) return undefined
    const revision = this.revision
    const task = import('./grove').then(async ({ createGrove, prepareGrove }) => {
      if (revision !== this.revision) return
      if (!this.entered()) { this.ready = true; return }
      this.retryAt = 0
      this.plantedSea = seaLevel()
      const grottos = this.grottos()
      const work = prepareGrove(this.sampler, this.level, grottos, this.drawn, this.blooms?.())
      const self = this
      await runSliced((function* () {
        while (revision === self.revision) {
          const part = work.next()
          if (part.done) {
            self.grove = createGrove(self.scene, self.sampler, self.level, grottos, self.world, self.caves, part.value, self.game, !!self.game)
            return
          }
          yield
        }
      })(), 5)
    }).catch(err => {
      if (revision === this.revision) {
        this.ready = true
        this.retryAt = performance.now() + 5000
      }
      console.warn('Mire flora module failed to load; will retry later', err)
    })
    this.loading = task
    void task.finally(() => { if (this.loading === task) this.loading = undefined })
    return task
  }

  prepareCoveredDraw() {
    this.startLoad()
  }

  async warmCpuDuringBatch(yieldFrame: (label: string) => Promise<void>): Promise<void> {
    const task = this.startLoad()
    if (task) await task
    if (this.game && this.grove) {
      await this.grove.geckos.cover(this.driver?.() ?? this.camera.position, yieldFrame)
    }
    if (task) await yieldFrame('Mire flora')
  }

  /** A Meet link can place the driver after the warm draws at spawn.
   * Finish just the bank chosen by geckoVisit before the first visible draw. */
  async prepareGeckoVisit() {
    await this.startLoad()
    const band = this.geckos
    const reef = band?.sites.find(site => site.kind === 'reef')
    if (!band || !reef) return
    await band.cover(reef, nextTask)
    if (band === this.geckos) band.update(0, reef, false, reef, undefined, true)
  }

  *precompileMeshes(): Iterable<Mesh> {
    if (!this.grove) return
    yield* this.grove.precompileMeshes(this.camera)
  }

  precompileQualityMeshes(): Iterable<Mesh> {
    return this.precompileMeshes()
  }

  update(dt: number) {
    this.startLoad()
    if (!this.grove) return
    const { camera, frustum, projection } = this
    camera.updateMatrixWorld()
    projection.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse)
    frustum.setFromProjectionMatrix(projection, camera.coordinateSystem, camera.reversedDepth)
    this.grove.update(dt, camera.position, this.sun(), camera.fov, frustum, this.driver?.())
  }

  dispose() { this.clear() }
}
