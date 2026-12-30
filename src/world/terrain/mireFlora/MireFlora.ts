import { drain, nextTask, runSliced } from '../../../core/sliced'
import { Frustum, Matrix4, type Mesh, type PerspectiveCamera, type Scene } from 'three/webgpu'
import type { Game, System } from '../../../core/Game'
import type { RAPIER } from '../../../core/physics'
import { seaLevel } from '../../seaLevel'
import type { HeightSampler, Vec3Like } from '../sampler'
import type { FloraWheels } from '../springFlora'
import { LOOK_MIRE } from '../SucculentGroves'
import type { WaterIn } from '../madeGround'
import type { createGrove, GroveKeep, prepareGrove, Site, Water } from './grove'
import type { attachLobe } from './lobeContact'
import type { LobeSite } from './lobeSites'

export interface MireCup {
  readonly p: Readonly<LobeSite>
  readonly leaves: readonly ReturnType<typeof attachLobe>[]
}

/** Only the lifecycle hook loads at boot. A world change invalidates a pending import
 * before the new ground and its grottos become available in separate rebuild steps. */
export class MireFlora implements System {
  private ready = true
  private revision = 0
  private retryAt = 0
  private grove?: ReturnType<typeof createGrove>
  private loading?: Promise<void>
  /** What outlives a stroke. The bands go with their world, the skin stays for the next Mire. */
  private readonly kept: GroveKeep = {}
  /** The water level the pads float on. Undefined until they are planted. */
  plantedSea?: number
  private readonly frustum = new Frustum()
  private readonly projection = new Matrix4()

  constructor(
    private scene: Scene, private sampler: HeightSampler, private camera: PerspectiveCamera,
    private entered: () => boolean, private grottos: () => readonly Site[],
    private level: WaterIn, private sun: () => number,
    private world?: RAPIER.World,
    private driver?: () => Vec3Like | undefined,
    private caves?: Pick<import('../caves/Caverns').Caverns, 'watchInterior'>,
    private game?: Game,
    private drawn?: Water,
    private blooms?: () => readonly { x: number; z: number }[],
  ) {}

  get geckos() { return this.grove?.geckos }

  tiltAt(x: number, z: number) { return this.grove?.tiltAt(x,z) }

  get floraSprings() {
    return this.grove?.floraSprings
  }

  /** The ground the trunks cover, once the plants are there. */
  get feet() {
    return this.grove?.feet
  }

  /** Includes plants outside the view. A new grove replaces the whole list. */
  get cups(): readonly MireCup[] | undefined {
    return this.grove?.cups?.items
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
    this.kept.geckos?.dispose()
    this.kept.geckos = undefined
    this.kept.skin?.ring.leave()
    this.kept.skin?.lobes?.free()
    if (this.kept.skin) this.kept.skin.lobes = undefined
    this.grove = undefined
    this.plantedSea = undefined
  }

  rebuild() {
    this.clear()
    this.ready = true
  }

  /**
   * On ground a player has shaped (#542): the new plants take the place of the old in one step, and whoever lives among them
   * lives on. `plantedSea` stays as it was, so a tide that waits for its veil still plants the shore anew.
   */
  reseat() {
    const { grove, make } = this
    if (grove === undefined || !make || !this.entered()) return this.rebuild()
    this.revision++
    grove?.dispose()
    this.ready = false
    const grottos = this.grottos()
    this.plant(grottos, drain(make.prepareGrove(this.sampler, this.level, grottos, this.drawn, undefined, this.kept.geckos)))
  }

  private make?: { createGrove: typeof createGrove; prepareGrove: typeof prepareGrove }
  private plant(grottos: readonly Site[], prepared: Parameters<typeof createGrove>[6]) {
    const { game } = this
    this.grove = this.make!.createGrove(this.scene, this.sampler, this.level, grottos, this.world, this.caves, prepared, game, !!game, this.kept)
  }

  private startLoad(): Promise<void> | undefined {
    if (!this.ready || !this.entered()) return this.loading
    if (performance.now() < this.retryAt) return this.loading
    this.ready = false
    if (Math.round(this.sampler.data.settings.look) !== LOOK_MIRE) return undefined
    const revision = this.revision
    const task = import('./grove').then(async make => {
      if (revision !== this.revision) return
      if (!this.entered()) { this.ready = true; return }
      this.retryAt = 0
      this.make = make
      this.plantedSea = seaLevel()
      const grottos = this.grottos()
      const work = make.prepareGrove(this.sampler, this.level, grottos, this.drawn, this.blooms?.())
      const self = this
      await runSliced((function* () {
        while (revision === self.revision) {
          const part = work.next()
          if (part.done) {
            self.plant(grottos, part.value)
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

  async finishCovered(turn: () => Promise<void>) {
    await this.geckos?.finishCovered(turn)
  }

  /** A Meet link can place the driver after the warm draws at spawn.
   * Finish just the bank chosen by geckoVisit before the first visible draw. */
  async prepareGeckoVisit() {
    await this.startLoad()
    const band = this.geckos
    const reef = band?.here.find(site => site.tidal) ?? band?.here.find(site => site.kind === 'reef')
    if (!band || !reef) return
    await band.cover(reef, nextTask, true)
  }

  queueLateShaders: NonNullable<System['queueLateShaders']> = warm => this.grove?.geckos.queueLateShaders(warm);

  *precompileMeshes(): Iterable<Mesh> {
    if (!this.grove) return
    yield* this.grove.precompileMeshes(this.camera, this.driver?.())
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

  dispose() {
    this.clear()
    this.kept.skin?.free()
    this.kept.skin = undefined
  }
}
