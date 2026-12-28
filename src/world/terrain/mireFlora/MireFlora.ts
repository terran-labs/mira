import { Frustum, Matrix4, type Mesh, type PerspectiveCamera, type Scene } from 'three/webgpu'
import type { System } from '../../../core/Game'
import type { RAPIER } from '../../../core/physics'
import type { HeightSampler } from '../sampler'
import type { FloraWheels } from '../springFlora'
import { LOOK_MIRE } from '../SucculentGroves'
import type { WaterIn } from '../madeGround'
import type { createGrove, GroveSkin, Site } from './grove'

/** Only the lifecycle hook loads at boot. A world change invalidates a pending import
 * before the new ground and its grottos become available in separate rebuild steps. */
export class MireFlora implements System {
  private ready = true
  private revision = 0
  private retryAt = 0
  private grove?: ReturnType<typeof createGrove>
  private loading?: Promise<void>
  private readonly kept: { skin?: GroveSkin } = {}
  private readonly frustum = new Frustum()
  private readonly projection = new Matrix4()

  constructor(
    private scene: Scene, private sampler: HeightSampler, private camera: PerspectiveCamera,
    private entered: () => boolean, private grottos: () => readonly Site[],
    private level: WaterIn, private sun: () => number,
    private world?: RAPIER.World,
  ) {}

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
    this.kept.skin?.ring.leave()
    this.kept.skin?.lobes?.free()
    if (this.kept.skin) this.kept.skin.lobes = undefined
    this.grove = undefined
  }

  rebuild() {
    this.clear()
    this.ready = true
  }

  /** On ground a player has shaped (#542): the new plants take the place of the old in one step. */
  reseat() {
    if (this.grove === undefined || !this.make || !this.entered()) return this.rebuild()
    this.revision++
    this.grove?.dispose()
    this.ready = false
    this.plant(this.make)
  }

  private make?: typeof createGrove
  private plant(make: typeof createGrove) {
    this.grove = make(this.scene, this.sampler, this.level, this.grottos(), this.world, this.kept)
  }

  private startLoad(): Promise<void> | undefined {
    if (!this.ready || !this.entered()) return this.loading
    if (performance.now() < this.retryAt) return this.loading
    this.ready = false
    if (Math.round(this.sampler.data.settings.look) !== LOOK_MIRE) return undefined
    const revision = this.revision
    const task = import('./grove').then(({ createGrove }) => {
      if (revision !== this.revision) return
      if (!this.entered()) { this.ready = true; return }
      this.retryAt = 0
      this.plant(this.make = createGrove)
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
    if (!task) return
    await task
    await yieldFrame('Mire flora')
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
    this.grove.update(dt, camera.position, this.sun(), camera.fov, frustum)
  }

  dispose() {
    this.clear()
    this.kept.skin?.free()
    this.kept.skin = undefined
  }
}
