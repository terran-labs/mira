import { timberSite } from '../timber'
import * as T from 'three/webgpu'
import type { System } from '../../../core/Game'
import { retire } from '../../../core/retire'
import { effectiveSubsystemCeiling } from '../../../core/captureLimits'
import { deferTextureDispose } from '../../../core/textureLifecycle'
import type { RAPIER } from '../../../core/physics'
import { qualityLevel, resolvedQualityProfile } from '../../../core/quality'
import { viewState } from '../../../core/renderOptions'
import { LOD_FADE_SHOWN } from '../../lod/lodFadeNode'
import {
  AstraFloraPhysics,
  cachedAstraChainShape,
  type SolidTrunkSite,
  type SpringPlantSite,
} from '../astraFloraPhysics'
import type { TerrainData } from '../generate'
import { sameValue } from '../groundTiles'
import type { WaterIn } from '../madeGround'
import type { HeightSampler } from '../sampler'
import { desertAtlas, SIZE } from './biomeFloraAtlas'
import { BiomeFloraForest, buildDesertVariant, desertPlantReach, emptyStats, type DesertVariant } from './biomeFloraForest'
import { desertDaylight, desertSurface } from './biomeFloraMaterial'
import { drain, type SliceStep } from '../../../core/sliced'
import { seaLevel } from '../../seaLevel'
import { PlantSpace } from '../plantSpace'
import { LOOK_DESERT, settleDesertFlora, type DesertFloraLayout } from './desertLayout'
import { species } from './desertSpecies'

export { LOOK_DESERT } from './desertLayout'

function makeWarmGeometry(): T.BufferGeometry {
  const geo = new T.BufferGeometry()
  geo.setIndex([0, 1, 2])
  geo.setAttribute('position', new T.Float32BufferAttribute([0, 0, 0, 0.01, 0, 0, 0, 0.01, 0], 3))
  geo.setAttribute('normal', new T.Float32BufferAttribute([0, 1, 0, 0, 1, 0, 0, 1, 0], 3))
  geo.setAttribute('color', new T.Float32BufferAttribute([1, 1, 1, 1, 1, 1, 1, 1, 1], 3))
  // Match desertSpecies exactly. A vec3 here leaves the real plants' vec4 pipeline cold.
  geo.setAttribute('sap', new T.Float32BufferAttribute(new Float32Array(3 * 4), 4))
  geo.setAttribute('uv', new T.Float32BufferAttribute([0, 0, 1, 0, 0, 1], 2))
  geo.setAttribute('lodFade', new T.InstancedBufferAttribute(new Float32Array([LOD_FADE_SHOWN]), 1))
  geo.computeBoundingSphere()
  return geo
}

/** Desert living flora with solid Sunvault trunk capsules and springy cactus/agave/reed chains (#710, #802). */
export class BiomeFloraSystem implements System {
  readonly group = new T.Group()
  private readonly warmGroup = new T.Group()
  private readonly physics: AstraFloraPhysics
  private fans?: AstraFloraPhysics
  private resources?: {
    atlas: ReturnType<typeof desertAtlas>
    surface: ReturnType<typeof desertSurface>
    forest: BiomeFloraForest
    mobile: boolean
  }
  private surfaceStage?: {
    atlas: ReturnType<typeof desertAtlas>
    surface: ReturnType<typeof desertSurface>
    mobile: boolean
  }
  private warmMeshes: T.InstancedMesh[] = []
  private warmGeometry?: T.BufferGeometry
  private shell?: Element | null
  private warmedForEntry = false
  private currentLayout: DesertFloraLayout = { sites: [], groves: [] }
  private pending = false
  private revision = 0
  private disposed = false
  private drawDistance = 1800
  private readonly projection = new T.Matrix4()
  private readonly frustum = new T.Frustum()
  private readonly previous = new T.Matrix4()
  private readonly warmPos = new T.Vector3()
  private readonly warmQuat = new T.Quaternion()
  private readonly warmScale = new T.Vector3(0.001, 0.001, 0.001)
  private readonly warmMatrix = new T.Matrix4()
  private readonly warmColor = new T.Color(1, 1, 1)
  private dirty = true
  /** Seconds since the plants were last drawn into their meshes. */
  private elapsed = 0

  constructor(
    scene: T.Scene,
    private readonly world: RAPIER.World | undefined,
    private readonly sampler: HeightSampler,
    private readonly camera: T.Camera,
    private readonly liquidTop?: WaterIn,
    private readonly wet?: (x: number, z: number, world: TerrainData) => boolean,
    /** True while whoever rebuilt the world plants them a piece at a time (`slowSteps`): `update` leaves them alone. */
    private readonly leavesPlants: () => boolean = () => false,
  ) {
    this.group.name = 'biome-flora'
    this.warmGroup.name = 'biome-flora-warm'
    this.physics = new AstraFloraPhysics(world, sampler.data.size, () => {
      this.dirty = true
    })
    scene.add(this.group, this.warmGroup)
    this.rebuild()
  }

  get active() { return !!this.resources }
  get reach() { return desertPlantReach(this.drawDistance,this.wantMobile()) }
  get plantCount() { return this.currentLayout.sites.length }
  get floraSprings() { return this.physics.floraSprings }
  get atlasInfo() {
    const a = this.resources?.atlas ?? this.surfaceStage?.atlas
    return a ? { width: SIZE, height: SIZE, bytes: a.bytes } : null
  }
  get materialHandle() { return this.resources?.surface.mat ?? this.surfaceStage?.surface.mat }
  layout() { return this.currentLayout }
  stats() { return this.resources?.forest.stats ?? emptyStats() }
  colliderCount() { return this.physics.activeTrunkColliderCount }
  solidTrunkCount() { return this.physics.solidTrunkCount }
  springPlantCount() { return this.physics.springPlantCount }
  setRenderer(_renderer: () => T.WebGPURenderer | undefined): void {}
  syncColliders(px: number, pz: number): void { this.physics.syncColliders(px, pz) }
  stepSprings(body: RAPIER.RigidBody, dt: number, extraBodies?: readonly RAPIER.RigidBody[]): void {
    this.physics.stepSprings(body, dt, extraBodies)
    this.fans?.stepSprings(body, dt, extraBodies)
  }

  /** Planned after the canopy. A change of forest detail must not remove
   * the fans or reset their springs under a passing vehicle. */
  registerFans(sites: readonly SpringPlantSite[]): () => void {
    const size = this.sampler.data.size
    this.fans?.dispose()
    const stand = new AstraFloraPhysics(this.world, size)
    this.fans = stand
    stand.setSites(size, [], sites)
    return () => {
      if (this.fans !== stand) return
      stand.dispose()
      this.fans = undefined
    }
  }

  setDrawDistance(metres: number): void {
    this.drawDistance = Math.max(300, Math.min(effectiveSubsystemCeiling(2000), metres))
    this.dirty = true
  }

  private wantMobile(): boolean {
    return resolvedQualityProfile() === 'mobile' || qualityLevel.value <= 2
  }

  private canActivate(): boolean {
    if (this.disposed || this.sampler.data.settings.look !== LOOK_DESERT) return false
    if (typeof document === 'undefined') return true
    this.shell ??= document.querySelector('.mira-shell')
    const cls = this.shell?.classList
    if (viewState(cls) === 'playing') {
      this.warmedForEntry = false
      return true
    }
    const progress = document.querySelector('.entry-warm-progress')
    if (progress && progress !== this.shell) {
      this.warmedForEntry = true
      return true
    }
    if (this.warmedForEntry) {
      if (cls?.contains('is-descending')) return true
      const overlay = this.shell?.querySelector?.('.shell-overlay') as HTMLElement | null
      if (overlay?.inert) return true
    }
    this.warmedForEntry = false
    return false
  }

  // The grottos need these exact plants before the renderer warms its meshes.
  private planting?: { data: HeightSampler['data']; sea: number; space: PlantSpace; layout: DesertFloraLayout }

  *planSteps(): Generator<SliceStep, void> {
    const data = this.sampler.data, sea = seaLevel()
    if (this.planting?.data === data && this.planting.sea === sea) return
    this.planting = undefined
    if (data.settings.look !== LOOK_DESERT) return
    const { space, layout } = yield* settleDesertFlora(this.sampler, this.liquidTop, this.wet)
    // A gliding sea can change even during a synchronous drain. Finish the current
    // draw with this plan and replace it once the water settles.
    if (this.sampler.data === data) this.planting = { data, sea, space, layout }
  }

  canopySpace(): PlantSpace | undefined {
    drain(this.planSteps())
    return this.planting?.space
  }

  private drawnSea?: number

  get seaChanged(): boolean {
    return this.sampler.data.settings.look === LOOK_DESERT && this.drawnSea !== undefined && this.drawnSea !== seaLevel()
  }

  /** Called under the loading veil, including the new material and meshes. */
  replant(): void {
    this.rebuild()
    if (this.pending && this.canActivate()) this.plant(this.wantMobile())
  }

  private plannedLayout(): DesertFloraLayout {
    drain(this.planSteps())
    return this.planting!.layout
  }

  /**
   * On ground a player has just shaped, in view (#542): the plants go where they now belong in the meshes they are drawn with, and
   * a stroke that leaves every one of them where it was changes nothing.
   */
  reseat(): void {
    const { resources } = this
    if (!resources || !this.canActivate() || resources.mobile !== this.wantMobile()) return this.rebuild()
    const was = this.currentLayout.sites, layout = this.plannedLayout()
    if (!layout.sites.length) return this.rebuild()
    this.currentLayout = layout
    this.drawnSea = this.planting!.sea
    if (sameValue(was, layout.sites)) return
    resources.forest.plant(layout.sites)
    this.root(resources.forest)
    this.dirty = true
  }

  /** Plant again on the ground as it now is, in new meshes. The painted skin and its compiled material stay. */
  rebuild(): void {
    this.revision++
    const { resources } = this
    this.pending = !this.disposed && this.sampler.data.settings.look === LOOK_DESERT
    this.release(this.pending)
    if (this.pending && resources) this.surfaceStage = { atlas: resources.atlas, surface: resources.surface, mobile: resources.mobile }
  }

  /** The planet is out of sight, behind the galaxy: nothing of it stays in memory. */
  private leave(): void {
    this.revision++
    this.release()
    this.pending = !this.disposed && this.sampler.data.settings.look === LOOK_DESERT
  }

  private ensureSurfaceStage(mobile: boolean): {
    atlas: ReturnType<typeof desertAtlas>
    surface: ReturnType<typeof desertSurface>
    mobile: boolean
  } {
    if (this.resources && this.resources.mobile === mobile) {
      return { atlas: this.resources.atlas, surface: this.resources.surface, mobile }
    }
    if (this.surfaceStage && this.surfaceStage.mobile === mobile) return this.surfaceStage
    this.clearWarmMeshes()
    if (this.surfaceStage) {
      this.surfaceStage.surface.mat.dispose()
      deferTextureDispose(this.surfaceStage.atlas.atlas)
      this.surfaceStage = undefined
    }
    const atlas = desertAtlas(802)
    const surface = desertSurface(atlas.atlas, mobile)
    this.surfaceStage = { atlas, surface, mobile }
    return this.surfaceStage
  }

  private clearWarmMeshes(): void {
    for (const mesh of this.warmMeshes) {
      mesh.removeFromParent()
      retire(mesh)
    }
    this.warmMeshes.length = 0
    this.warmGeometry?.dispose()
    this.warmGeometry = undefined
  }

  private plant(mobile: boolean, prebuiltLayout?: DesertFloraLayout, prebuiltVariants?: readonly DesertVariant[]) {
    this.pending = false
    const { data } = this.sampler
    this.currentLayout = prebuiltLayout ?? this.plannedLayout()
    this.drawnSea = this.planting?.sea
    if (!this.plantCount) {
      // The skin waits: a player who cleared every plant can paint some back, in view.
      this.clearWarmMeshes()
      return
    }
    const stage = this.surfaceStage && this.surfaceStage.mobile === mobile
      ? this.surfaceStage
      : this.ensureSurfaceStage(mobile)
    this.surfaceStage = undefined
    const forest = new BiomeFloraForest(this.group, this.currentLayout.sites, data.size, stage.surface.mat, prebuiltVariants)
    this.root(forest)
    this.resources = { atlas: stage.atlas, surface: stage.surface, forest, mobile }
    this.dirty = true
  }

  /** The trunks that stop a hull and the stems that give, where the plants now stand. */
  private root(forest: BiomeFloraForest): void {
    const trunks: SolidTrunkSite[] = []
    const springs: SpringPlantSite[] = []
    const emberGeo = forest.speciesGeometry(1)
    const dawnGeo = forest.speciesGeometry(2)
    const windGeo = forest.speciesGeometry(3)
    const emberShape = emberGeo ? cachedAstraChainShape('desert:Ember Harp', emberGeo) : null
    const dawnShape = dawnGeo ? cachedAstraChainShape('desert:Dawnwheel', dawnGeo) : null
    const windShape = windGeo ? cachedAstraChainShape('desert:Windbells', windGeo) : null
    for (let i = 0; i < this.currentLayout.sites.length; i++) {
      const s = this.currentLayout.sites[i]
      if (s.species === 'Sunvault') {
        trunks.push(timberSite(s, forest.wood(s.species), s.girth, s.height))
      } else if (s.species === 'Ember Harp' && emberShape) {
        springs.push({
          wood: forest.wood(s.species),
          x: s.x,
          y: s.y,
          z: s.z,
          yaw: s.yaw,
          girth: s.girth,
          scale: s.height,
          radius: 2.2 * s.girth,
          shape: emberShape,
          tilt: forest.tilts[i],
        })
      } else if (s.species === 'Dawnwheel' && dawnShape) {
        springs.push({
          x: s.x,
          y: s.y,
          z: s.z,
          yaw: s.yaw,
          girth: s.girth,
          scale: s.height,
          radius: 2.4 * s.girth,
          shape: dawnShape,
          soft: true,
          softBend: 0.75,
          tilt: forest.tilts[i],
        })
      } else if (s.species === 'Windbells' && windShape) {
        springs.push({
          x: s.x,
          y: s.y,
          z: s.z,
          yaw: s.yaw,
          girth: s.girth,
          scale: s.height,
          radius: 1.5 * s.girth,
          shape: windShape,
          soft: true,
          softBend: 0.85,
          tilt: forest.tilts[i],
        })
      }
    }
    this.physics.setSites(this.sampler.data.size, trunks, springs)
  }

  prepareCoveredDraw(): void {
    if (!this.pending && !this.resources && !this.surfaceStage) return
    if (!this.canActivate()) {
      if (this.resources || this.surfaceStage) this.leave()
      return
    }
    const mobile = this.wantMobile()
    if (this.resources && this.resources.mobile !== mobile) this.rebuild()
    if (this.pending && !this.resources) this.ensureSurfaceStage(mobile)
  }

  *precompileMeshes(): Iterable<T.Mesh> {
    const mat = this.materialHandle
    if (!mat || !this.canActivate()) return
    if (!this.warmMeshes.length) {
      this.warmGeometry = makeWarmGeometry()
      const mesh = new T.InstancedMesh(this.warmGeometry, mat, 1)
      mesh.name = 'Desert flora warm-up'
      mesh.visible = false
      mesh.frustumCulled = false
      mesh.castShadow = mesh.receiveShadow = true
      mesh.instanceMatrix.setUsage(T.StreamDrawUsage)
      mesh.setColorAt(0, this.warmColor)
      mesh.instanceColor!.setUsage(T.StreamDrawUsage)
      this.warmGroup.add(mesh)
      this.warmMeshes.push(mesh)
    }
    this.camera.getWorldDirection(this.warmPos).multiplyScalar(4).add(this.camera.position)
    this.warmMatrix.compose(this.warmPos, this.warmQuat.identity(), this.warmScale)
    for (const mesh of this.warmMeshes) {
      mesh.setMatrixAt(0, this.warmMatrix)
      mesh.instanceMatrix.needsUpdate = true
      yield mesh
    }
    if (this.resources) yield* this.resources.forest.shadows.warm(this.camera)
  }

  precompileQualityMeshes(): Iterable<T.Mesh> {
    return this.precompileMeshes()
  }

  async warmCpuDuringBatch(yieldFrame: (label: string) => Promise<void>): Promise<void> {
    for (const _ of this.slowSteps()) await yieldFrame('Desert flora')
  }

  /** What `rebuild` left to do, a piece before each yield: the atlas, the layout, the plants' shapes, the forest. */
  *slowSteps(): Generator<void> {
    if (!this.pending || this.resources || !this.canActivate()) return
    const rev = this.revision
    const mobile = this.wantMobile()
    if (!this.surfaceStage || this.surfaceStage.mobile !== mobile) {
      this.ensureSurfaceStage(mobile)
      yield
      if (rev !== this.revision || this.disposed || this.resources) return
    }
    const layout = this.plannedLayout()
    yield
    if (rev !== this.revision || this.disposed || this.resources) return
    if (!layout.sites.length) {
      this.plant(mobile, layout)
      return
    }
    const variants: DesertVariant[] = []
    for (let i = 0; i < species.length; i++) {
      variants.push(buildDesertVariant(species[i]))
      if (i === 1) {
        yield
        if (rev !== this.revision || this.disposed || this.resources) {
          for (const v of variants) { v.hero.dispose(); v.mid.dispose(); v.far.dispose() }
          return
        }
      }
    }
    this.plant(mobile, layout, variants)
  }

  update(dt: number): void {
    if (!this.pending && !this.resources && !this.surfaceStage) return
    // A Desert can be selected behind the galaxy before the first drive.
    if (!this.canActivate()) {
      if (this.resources || this.surfaceStage) this.leave()
      return
    }
    const mobile = this.wantMobile()
    if (this.resources && this.resources.mobile !== mobile) this.rebuild()
    if (this.pending && !this.leavesPlants()) this.plant(mobile)
    if (!this.resources) return
    const { surface, forest } = this.resources
    if (dt > 0) surface.daylight.value = desertDaylight()

    forest.shadows.update(this.camera, true, this.dirty)
    this.camera.updateMatrixWorld()
    this.projection.multiplyMatrices(this.camera.projectionMatrix, this.camera.matrixWorldInverse)
    if (dt > 0) this.elapsed += Math.min(.1, dt)
    // A change of level runs on the clock, so it is drawn to its end with a still camera too.
    if (!this.dirty && !forest.fading && this.projection.equals(this.previous)) {
      this.elapsed = 0
      return
    }
    this.previous.copy(this.projection)
    this.dirty = false
    this.frustum.setFromProjectionMatrix(this.projection, this.camera.coordinateSystem)
    forest.update(this.camera.position, this.frustum, this.drawDistance, mobile, (this.camera as T.PerspectiveCamera).fov, this.elapsed)
    this.elapsed = 0
  }

  private release(keepSkin = false) {
    this.physics.clear()
    this.clearWarmMeshes()
    this.resources?.forest.dispose()
    if (!keepSkin) {
      this.resources?.surface.mat.dispose()
      deferTextureDispose(this.resources?.atlas.atlas)
    }
    this.resources = undefined
    if (this.surfaceStage && !keepSkin) {
      this.surfaceStage.surface.mat.dispose()
      deferTextureDispose(this.surfaceStage.atlas.atlas)
      this.surfaceStage = undefined
    }
    this.currentLayout = { sites: [], groves: [] }
    this.drawnSea = undefined
  }

  dispose(): void {
    this.disposed = true
    this.fans?.dispose()
    this.fans = undefined
    this.revision++
    this.pending = false
    this.warmedForEntry = false
    this.release()
    this.group.removeFromParent()
    this.warmGroup.removeFromParent()
  }
}
