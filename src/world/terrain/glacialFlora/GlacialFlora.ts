import { timberSite, timberOf } from '../timber'
import * as THREE from 'three/webgpu'
import { glacialGroves } from '../../../../shared/previewParams'
import { deferTextureDispose } from '../../../core/textureLifecycle'
import { retire } from '../../../core/retire'
import type { System } from '../../../core/Game'
import type { RAPIER } from '../../../core/physics'
import { resolvedQualityProfile } from '../../../core/quality'
import { viewState } from '../../../core/renderOptions'
import type { SliceStep } from '../../../core/sliced'
import { applyCurve } from '../../curve'
import {
  AstraFloraPhysics,
  cachedAstraChainShape,
  composeTiltedMatrix,
  type SolidTrunkSite,
  type SpringPlantSite,
} from '../astraFloraPhysics'
import { stationaryHistory } from '../chainSlots'
import { glacialFieldPhases, sampleGlacialField } from '../glacialFields'
import { glacialGroundColour, type RGB } from '../glacialGround'
import { PlantShadows } from '../plantShadows'
import type { HeightSampler } from '../sampler'
import { rootInGround, usePlantIrradiance } from '../vegBlend'
import { outerDistanceFade, resolvedBiomeReach } from '../mireFlora/reach'
import { createGlacialFloraAtlas, type GlacialAtlasResult } from './glacialAtlas'
import { applyGlacialLight, createGlacialFloraMaterial, glacialFoot, GLACIAL_SHADOWS } from './glacialMaterial'
import { glacialFloraPlanSteps, isGlacialWorld, planGlacialFlora, type PlacedGlacialPlant } from './glacialPlacement'
import { grow, species, buildGlacialVariants, type BuiltGlacialVariant } from './glacialSpecies'

const CELL = 32
/** x, y, z, yaw, girth, height, tint, variant, then the ground's colour at the plant's foot (#1056). */
const STRIDE = 11
/** No channel of a ground colour goes below this: the material divides by it. */
const GROUND_FLOOR = 0.05

function makeGlacialWarmGeometry(): THREE.BufferGeometry {
  const geo = new THREE.BufferGeometry()
  geo.setIndex([0, 1, 2])
  geo.setAttribute('position', new THREE.Float32BufferAttribute([0, 0, 0, 0.01, 0, 0, 0, 0.01, 0], 3))
  geo.setAttribute('normal', new THREE.Float32BufferAttribute([0, 1, 0, 0, 1, 0, 0, 1, 0], 3))
  // Four wide like the plants' own (glacialSpecies.ts), or the warmed pipeline is not theirs.
  geo.setAttribute('pigment', new THREE.Float32BufferAttribute([1, 1, 1, 0.25, 1, 1, 1, 0.25, 1, 1, 1, 0.25], 4))
  geo.setAttribute('tissue', new THREE.Float32BufferAttribute([0, 0, 1, 0, 1, 0, 1, 0, 0, 1, 1, 0], 4))
  geo.computeBoundingSphere()
  return geo
}

export function glacialFloraViewFor(mobile: boolean, drawDistance: number, scale = mobile ? 1 : resolvedBiomeReach()) {
  const safeScale = Number.isFinite(scale) && scale > 0 ? scale : 1
  return {
    heroReach: mobile ? 21 : 36,
    heroCount: mobile ? 2 : 12,
    midReach: mobile ? 60 : 105,
    midCount: mobile ? 6 : 48,
    far: Math.min(drawDistance, mobile ? 184 : Math.round(360 * safeScale)),
    triangleBudget: mobile ? 68000 : 440000,
  }
}
type GlacialView = ReturnType<typeof glacialFloraViewFor>

/**
 * Which shape each plant in view is drawn with: 0 its near shape, 1 its middle one, 2 its far one.
 * The plants are numbered 0 to `n` - 1 nearest first, and `out[k]` is plant k's. Returns how many
 * are drawn; the rest, the farthest, are not. The view's triangle limit is never passed.
 *
 * As shipped (`hold` false) each plant takes the shape its distance asks for until the triangles
 * run out, and every plant after that is left out. In groves a phone looking across two or three
 * stands reaches its limit (#1056), and plants vanishing as the view turns is worse than a tree
 * drawn plainer. So with `hold` every plant in view is first given its far shape, the farthest
 * left out only when even that does not fit, and then the nearest are given their closer shapes
 * while triangles remain. Where the limit is not reached the two give the same answer.
 */
export function glacialViewTiers(
  n: number,
  distOf: (k: number) => number,
  trianglesOf: (k: number, tier: number) => number,
  view: Pick<GlacialView, 'heroReach' | 'heroCount' | 'midReach' | 'midCount' | 'triangleBudget'>,
  hold: boolean,
  out: Uint8Array,
): number {
  let hero = 0,
    mid = 0
  const wanted = (k: number) => {
    const dist = distOf(k)
    return dist <= view.heroReach && hero < view.heroCount ? 0 : dist <= view.midReach && mid < view.midCount ? 1 : 2
  }
  if (!hold) {
    let spent = 0
    for (let k = 0; k < n; k++) {
      const tier = wanted(k),
        triangles = trianglesOf(k, tier)
      if (spent + triangles > view.triangleBudget) return k
      spent += triangles
      out[k] = tier
      if (tier === 0) hero++
      else if (tier === 1) mid++
    }
    return n
  }
  let kept = 0,
    spare = view.triangleBudget
  for (; kept < n; kept++) {
    const triangles = trianglesOf(kept, 2)
    if (triangles > spare) break
    spare -= triangles
  }
  for (let k = 0; k < kept; k++) {
    const far = trianglesOf(k, 2)
    let tier = wanted(k)
    while (tier < 2 && trianglesOf(k, tier) - far > spare) tier = tier === 0 && mid < view.midCount ? 1 : 2
    spare -= trianglesOf(k, tier) - far
    out[k] = tier
    if (tier === 0) hero++
    else if (tier === 1) mid++
  }
  return kept
}

export class GlacialFlora implements System {
  readonly group = new THREE.Group()
  private readonly warmGroup = new THREE.Group()
  /** One mid shape for each plant at every distance. */
  private readonly shadows = new PlantShadows(this.group, GLACIAL_SHADOWS)
  private readonly physics: AstraFloraPhysics
  private rendererFn: (() => THREE.WebGPURenderer | null | undefined) | null = null
  private drawDistance = 1400

  private atlas: GlacialAtlasResult | null = null

  private skin: ReturnType<typeof createGlacialFloraMaterial> | null = null
  private variants: BuiltGlacialVariant[] | null = null
  private readonly batches: THREE.InstancedMesh[][] = []
  private readonly warmList: THREE.InstancedMesh[] = []
  private warmGeo: THREE.BufferGeometry | null = null
  private shell?: Element | null
  private warmedForEntry = false
  private pending = false
  private revision = 0
  private disposed = false
  private readonly lastPose = new THREE.Matrix4()
  private readonly lastProjection = new THREE.Matrix4()
  private dusk = 0
  private placed: readonly PlacedGlacialPlant[] = []
  private planned?: readonly PlacedGlacialPlant[]
  /** `flora.glacialGroves` as `planned` was laid out (#1056). After a change the plants stand until relayout(). */
  private plannedGroves = glacialGroves.value
  private tilts: THREE.Quaternion[] = []
  private data = new Float32Array(0)
  private dist = new Float32Array(0)
  /** The shape chosen for each plant in view, nearest first (glacialViewTiers). */
  private tiers = new Uint8Array(0)
  private worldSize = 0
  private cellsPerSide = 1
  private readonly cells = new Map<number, number[]>()

  private readonly order: number[] = []
  private readonly frustum = new THREE.Frustum()
  private readonly projScreen = new THREE.Matrix4()
  private readonly m = new THREE.Matrix4()
  private readonly q = new THREE.Quaternion()
  private readonly p = new THREE.Vector3()
  private readonly s = new THREE.Vector3()
  private readonly c = new THREE.Color()
  private readonly sphere = new THREE.Sphere()

  private lastMobile: boolean | null = null
  private lastBiomeReach = -1
  private dirty = true

  readonly stats = {
    active: false,
    total: 0,
    bristlecones: 0,
    sunroses: 0,
    chimes: 0,
    hero: 0,
    mid: 0,
    far: 0,
    triangles: 0,
    drawCalls: 0,
    atlasBytes: 0,
    atlasPaintMs: 0,
  }
  constructor(
    private readonly scene: THREE.Scene,
    private readonly sampler: HeightSampler,
    private readonly camera: THREE.Camera,
    world?: RAPIER.World,
    private readonly grottos?: () => readonly import('../Grottos').GrottoSite[],
  ) {
    this.group.name = 'Glacial flora (#802)'
    this.group.matrixAutoUpdate = false
    this.warmGroup.name = 'Glacial flora warm-up (#802)'
    this.physics = new AstraFloraPhysics(world, sampler.data.size, () => {
      this.dirty = true
    })
    this.scene.add(this.group, this.warmGroup)
    this.rebuild()
  }

  get floraSprings() {
    return this.physics.floraSprings
  }

  colliderCount(): number {
    return this.physics.activeTrunkColliderCount
  }

  solidTrunkCount(): number {
    return this.physics.solidTrunkCount
  }

  springPlantCount(): number {
    return this.physics.springPlantCount
  }

  syncColliders(px: number, pz: number): void {
    this.physics.syncColliders(px, pz)
  }

  stepSprings(body: RAPIER.RigidBody, dt: number, extraBodies?: readonly RAPIER.RigidBody[]): void {
    this.physics.stepSprings(body, dt, extraBodies)
  }

  private canActivate(): boolean {
    if (this.disposed || !isGlacialWorld(this.sampler.data)) return false
    if (typeof document === 'undefined') return true
    this.shell ??= document.querySelector('.mira-shell')
    if (!this.shell) return false
    const cls = this.shell.classList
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
      if (cls.contains('is-descending')) return true
      const overlay = this.shell.querySelector?.('.shell-overlay') as HTMLElement | null
      if (overlay?.inert) return true
    }
    this.warmedForEntry = false
    return false
  }

  get active(): boolean {
    return this.stats.active
  }

  get placements(): readonly PlacedGlacialPlant[] {
    return this.placed
  }

  // Entry usually plans the camp before drawing. A covered rebuild can
  // already have packed the old positions into cells and physics sites.
  private readonly onCampMoves = () => {
    if (!this.stats.active) return
    this.clearInstances(false)
    this.pending = true
  }

  /** Residents need the whole planting even when the lobby defers drawing it.
   * The same list until the ground changes or relayout() is called, so a holder can tell by identity. */
  get plan(): readonly PlacedGlacialPlant[] {
    if (!this.planned) {
      this.plannedGroves = glacialGroves.value
      this.planned = planGlacialFlora(this.sampler, { grottos: this.grottos?.(), changed: this.onCampMoves })
    }
    return this.planned
  }

  /** True when the room, or the owner's switch, has changed the layout since these plants were planned. */
  get layoutChanged(): boolean {
    return !!this.planned && this.plannedGroves !== glacialGroves.value && isGlacialWorld(this.sampler.data)
  }

  /** Lay the plants out as the switch now says. True when they moved. It takes longer than a frame, so whoever calls
   * it in play covers it (ProceduralTerrain.ts). */
  relayout(): boolean {
    if (!this.layoutChanged) return false
    this.planned = undefined
    if (this.stats.active) this.restart()
    return true
  }

  /** `plan`, made a few rows at a time (#866). It is laid out by the switch as it stood at the start, and remembers
   * that: a room's own setting that comes between two pieces is then a change like any other (`layoutChanged`). */
  *planSteps(replant = false): Generator<SliceStep, readonly PlacedGlacialPlant[]> {
    if (replant) this.planned = undefined
    if (this.planned) return this.planned
    const groves = glacialGroves.value
    const plants = yield* glacialFloraPlanSteps(this.sampler, { grottos: this.grottos?.(), changed: this.onCampMoves })
    // Somebody who needed them at once has them already, and holds that list.
    if (!this.planned) {
      this.plannedGroves = groves
      this.planned = plants
    }
    if (replant) {
      this.restart(true)
      yield* this.warmSteps()
    }
    return this.planned
  }

  get sharedMaterial(): THREE.MeshStandardNodeMaterial | null {
    return this.skin?.material ?? null
  }

  get atlasResult(): GlacialAtlasResult | null {
    return this.atlas
  }

  setRenderer(fn: () => THREE.WebGPURenderer | null | undefined): void {
    this.rendererFn = fn
  }

  setDrawDistance(dist: number): void {
    if (this.drawDistance === dist) return
    this.drawDistance = dist
    this.dirty = true
  }

  setDaylight(daylight: number): void {
    this.dusk = Math.max(0, Math.min(1, 1 - daylight))
    if (this.skin) this.skin.dusk.value = this.dusk
  }
  private cellKey(cx: number, cz: number): number {
    const n = this.cellsPerSide
    return (((cz % n) + n) % n) * n + (((cx % n) + n) % n)
  }

  private clearInstances(release: boolean) {
    this.physics.clear()
    this.tilts = []
    for (const mesh of this.warmList) {
      mesh.removeFromParent()
      retire(mesh)
    }
    this.warmList.length = 0
    this.warmGeo?.dispose()
    this.warmGeo = null
    this.shadows.clear()
    retire(...this.group.children)
    this.group.clear()
    this.batches.length = this.order.length = 0
    this.cells.clear()
    this.placed = []
    this.data = new Float32Array(0)
    this.dist = new Float32Array(0)
    if (release) {
      for (const v of this.variants ?? []) {
        v.hero.dispose()
        v.mid.dispose()
        v.cast.dispose()
        v.far.dispose()
      }
      this.skin?.material.dispose()
      deferTextureDispose(this.atlas?.texture)
      this.variants = this.skin = this.atlas = null
      this.stats.atlasBytes = this.stats.atlasPaintMs = 0
    }
    Object.assign(this.stats, {
      active: false,
      total: 0,
      bristlecones: 0,
      sunroses: 0,
      chimes: 0,
      hero: 0,
      mid: 0,
      far: 0,
      triangles: 0,
      drawCalls: 0,
    })
    this.dirty = true
  }

  private ensureSurface(): void {
    this.atlas ??= createGlacialFloraAtlas()
    this.stats.atlasBytes = this.atlas.bytes
    this.stats.atlasPaintMs = this.atlas.paintMs
    if (!this.skin) {
      this.skin = createGlacialFloraMaterial(this.atlas.texture)
      this.skin.dusk.value = this.dusk
      applyGlacialLight(this.skin)
      const mat = this.skin.material
      if (resolvedQualityProfile() === 'mobile') mat.userData.leanFog = 'fx'
      usePlantIrradiance(mat)
      rootInGround(mat, glacialFoot())
      Object.assign(mat, { stationaryPositionHistory: stationaryHistory() })
      applyCurve(mat, 'instance')
    }
  }

  private plant(prebuiltVariants?: BuiltGlacialVariant[]): void {
    this.pending = false
    const data = this.sampler.data
    this.placed = this.plan
    if (!this.placed.length) {
      this.clearInstances(true)
      return
    }
    this.ensureSurface()
    this.variants ??= prebuiltVariants ?? buildGlacialVariants()
    const variants = this.variants,
      material = this.skin!.material
    this.worldSize = data.size
    this.cellsPerSide = Math.max(1, Math.round(data.size / CELL))
    const count = this.placed.length
    this.data = new Float32Array(count * STRIDE)
    this.dist = new Float32Array(count)
    this.tiers = new Uint8Array(count)

    const counts = new Array(variants.length).fill(0)
    const trunks: SolidTrunkSite[] = []
    const springs: SpringPlantSite[] = []
    const sunroseShape = cachedAstraChainShape('glacial:sunrose', variants[1].mid)
    const chimesShape = cachedAstraChainShape('glacial:chimes', variants[2].mid)
    this.tilts = new Array(count)
    // One light shape casts at every distance, with every part of the mid one; phones cast the far shape.
    const phone = resolvedQualityProfile() === 'mobile'
    for (const v of variants) this.shadows.kind(v.kind, phone ? v.far : v.cast, material)

    // What each plant stands in, worked out once: the glacier's cover and the ground's lean at its foot.
    const phases = glacialFieldPhases(data.seed)
    const normal = { x: 0, y: 1, z: 0 }
    const ground: RGB = [0, 0, 0]
    for (let i = 0; i < count; i++) {
      const p = this.placed[i],
        variant = species.indexOf(p.kind)
      const tilt = new THREE.Quaternion()
      this.tilts[i] = tilt
      counts[variant]++
      this.shadows.plant(variant, p.x, p.y, p.z, p.yaw, p.girth, p.height, tilt)
      glacialGroundColour(sampleGlacialField(p.x, p.z, data.size, phases), 1 - this.sampler.normalAt(p.x, p.z, normal).y, ground)
      this.data.set(
        [p.x, p.y, p.z, p.yaw, p.girth, p.height, p.tint, variant, Math.max(GROUND_FLOOR, ground[0]), Math.max(GROUND_FLOOR, ground[1]), Math.max(GROUND_FLOOR, ground[2])],
        i * STRIDE,
      )
      const key = this.cellKey(
        Math.floor((p.x + data.size / 2) / CELL),
        Math.floor((p.z + data.size / 2) / CELL),
      )
      let list = this.cells.get(key)
      if (!list) this.cells.set(key, (list = []))
      list.push(i)
      if (p.kind === 'bristlecone') {
        trunks.push(timberSite(p, timberOf(grow, p.kind), p.girth, p.height))
      } else if (p.kind === 'sunrose') {
        springs.push({
          x: p.x,
          y: p.y,
          z: p.z,
          yaw: p.yaw,
          girth: p.girth,
          scale: p.height,
          radius: 2.4 * p.girth,
          shape: sunroseShape,
          soft: true,
          softBend: 0.75,
          tilt,
        })
      } else {
        springs.push({
          x: p.x,
          y: p.y,
          z: p.z,
          yaw: p.yaw,
          girth: p.girth,
          scale: p.height,
          radius: 2.2 * p.girth,
          shape: chimesShape,
          soft: true,
          softBend: 0.85,
          tilt,
        })
      }
    }
    this.shadows.ready(data.size)
    this.physics.setSites(data.size, trunks, springs)

    const make = (
      geometry: THREE.BufferGeometry,
      capacity: number,
      name: string,
    ): THREE.InstancedMesh => {
      const mesh = new THREE.InstancedMesh(geometry, material, Math.max(1, capacity))
      mesh.name = name
      mesh.count = 0
      mesh.visible = false
      mesh.frustumCulled = false
      mesh.receiveShadow = true
      mesh.instanceMatrix.setUsage(THREE.StreamDrawUsage)
      mesh.setColorAt(0, this.c.setRGB(1, 1, 1))
      mesh.instanceColor!.setUsage(THREE.StreamDrawUsage)
      this.group.add(mesh)
      return mesh
    }

    const max = glacialFloraViewFor(false, Infinity)
    variants.forEach((v, i) => {
      const n = counts[i]
      this.batches.push([
        make(v.hero, Math.min(n, max.heroCount), v.kind + ' hero'),
        make(v.mid, Math.min(n, max.midCount), v.kind + ' mid'),
        make(v.far, n, v.kind + ' far'),
      ])
    })
    this.group.updateMatrixWorld(true)
    this.stats.active = true
    this.stats.total = count
    ;[this.stats.bristlecones, this.stats.sunroses, this.stats.chimes] = counts
  }

  /** The ground changed: plan again. */
  rebuild() {
    this.planned = undefined
    this.restart()
  }

  /**
   * After a stroke: the old plants stand while the new planting is found a few rows at a time, and give way to it in one step. The first
   * stroke in a world lays them all once more, which held the picture (#1557).
   */
  *reseatSteps(): Generator<SliceStep, void> {
    if (!isGlacialWorld(this.sampler.data)) return this.rebuild()
    const groves = glacialGroves.value, before = this.planned
    const plants = yield* glacialFloraPlanSteps(this.sampler, { grottos: this.grottos?.(), changed: this.onCampMoves })
    // A room's own setting that came between two pieces has laid them out anew already (`relayout`): that plan is the newer one.
    if (this.planned === before) {
      this.plannedGroves = groves
      this.planned = plants
    }
    this.restart()
  }

  /** Clear what stands and plant again when it may be drawn. On the same ground the plan holds. */
  private restart(defer = false) {
    this.revision++
    const data = this.sampler.data
    const glacial = isGlacialWorld(data)
    this.clearInstances(!glacial || !this.canActivate())
    this.pending = !this.disposed && glacial
    if (defer || !this.pending || !this.canActivate()) return
    this.plant()
  }

  prepareCoveredDraw(): void {
    if (!this.pending && !this.stats.active && !this.skin) return
    if (!this.canActivate()) {
      if (this.stats.active || this.skin) this.restart()
      return
    }
    if (this.pending && !this.stats.active) this.ensureSurface()
  }

  async warmCpuDuringBatch(yieldFrame: (label: string) => Promise<void>): Promise<void> {
    for (const _ of this.warmSteps()) await yieldFrame('Glacial flora')
  }

  /** The entry and a covered crossing both have time to pause between the skin and the models. */
  private *warmSteps(): Generator<SliceStep, void> {
    if (!this.pending || this.stats.active || !this.canActivate()) return
    const rev = this.revision
    if (!this.skin) {
      this.ensureSurface()
      yield
      if (rev !== this.revision || this.disposed || this.stats.active) return
    }
    const count = this.plan.length
    yield
    if (rev !== this.revision || this.disposed || this.stats.active) return
    if (!count) {
      this.plant()
      return
    }
    const variants = this.variants ?? buildGlacialVariants()
    yield
    if (rev !== this.revision || this.disposed || this.stats.active) {
      if (!this.variants) for (const v of variants) { v.hero.dispose(); v.mid.dispose(); v.far.dispose(); v.cast.dispose() }
      return
    }
    // Reads the plan again: the layout switch may have changed while this waited.
    this.plant(variants)
  }

  *precompileMeshes(): Iterable<THREE.Mesh> {
    if (!this.sharedMaterial || !this.canActivate()) return
    if (!this.warmList.length) {
      const geo = this.variants ? this.variants[0].mid : (this.warmGeo ??= makeGlacialWarmGeometry())
      const mesh = new THREE.InstancedMesh(geo, this.sharedMaterial, 1)
      mesh.name = 'Glacial flora warm-up'
      mesh.visible = false
      mesh.frustumCulled = false
      mesh.castShadow = mesh.receiveShadow = true
      mesh.setColorAt(0, this.c.setRGB(1, 1, 1))
      mesh.instanceMatrix.setUsage(THREE.StreamDrawUsage)
      mesh.instanceColor!.setUsage(THREE.StreamDrawUsage)
      this.warmGroup.add(mesh)
      this.warmList.push(mesh)
    }
    for (const mesh of this.warmList) {
      this.camera.getWorldDirection(this.p).multiplyScalar(4).add(this.camera.position)
      mesh.setMatrixAt(0, this.m.compose(this.p, this.q.identity(), this.s.setScalar(0.001)))
      mesh.instanceMatrix.needsUpdate = true
      yield mesh
    }
    yield* this.shadows.warm(this.camera)
  }

  precompileQualityMeshes(): Iterable<THREE.Mesh> {
    return this.precompileMeshes()
  }

  update(dt = 0) {
    if (!this.pending && !this.stats.active && !this.skin) return
    if (!this.canActivate()) {
      if (this.stats.active || this.skin) this.restart()
      return
    }
    if (this.pending) this.plant()
    if (!this.skin || !this.variants) return
    if (dt > 0) this.skin.seconds.value += dt
    applyGlacialLight(this.skin)
    const cam = this.camera.position
    const mobile = resolvedQualityProfile() === 'mobile'
    const biomeReach = mobile ? 1 : resolvedBiomeReach('desktop')
    this.camera.updateMatrixWorld()
    this.shadows.update(this.camera, true, this.dirty)
    if (
      !this.dirty &&
      mobile === this.lastMobile &&
      biomeReach === this.lastBiomeReach &&
      this.lastPose.equals(this.camera.matrixWorld) &&
      this.lastProjection.equals(this.camera.projectionMatrix)
    )
      return
    this.dirty = false
    this.lastPose.copy(this.camera.matrixWorld)
    this.lastProjection.copy(this.camera.projectionMatrix)
    this.lastMobile = mobile
    this.lastBiomeReach = biomeReach
    const view = glacialFloraViewFor(mobile, this.drawDistance, biomeReach)
    const size = this.worldSize,
      half = size / 2,
      reach = view.far
    this.skin.farReach.value = reach
    const proj0 = this.camera.projectionMatrix.elements[0]
    const hasFrustum =
      (this.camera as THREE.PerspectiveCamera).isPerspectiveCamera === true && Math.abs(proj0) > 1e-6
    let frustum: THREE.Frustum | null = null
    if (hasFrustum) {
      this.projScreen.multiplyMatrices(this.camera.projectionMatrix, this.camera.matrixWorldInverse)
      this.frustum.setFromProjectionMatrix(
        this.projScreen,
        this.rendererFn?.()?.coordinateSystem ?? this.camera.coordinateSystem,
      )
      frustum = this.frustum
    }

    const span = Math.ceil((reach + 16) / CELL)
    const cx = Math.floor((cam.x + half) / CELL)
    const cz = Math.floor((cam.z + half) / CELL)
    const order = this.order
    order.length = 0
    const d = this.data
    const variants = this.variants
    const allCells = span * 2 + 1 >= this.cellsPerSide

    const visit = (list: number[]) => {
      for (const i of list) {
        const o = i * STRIDE
        let dx = d[o] - cam.x
        let dz = d[o + 2] - cam.z
        if (size > 0) {
          dx -= size * Math.round(dx / size)
          dz -= size * Math.round(dz / size)
        }
        const v = variants[d[o + 7]]
        const cy = d[o + 1] + v.centerY * d[o + 5] - cam.y
        const dist = Math.hypot(dx, cy, dz)
        if (dist > reach + v.radius * d[o + 5]) continue
        if (frustum) {
          this.sphere.center.set(cam.x + dx, cam.y + cy, cam.z + dz)
          this.sphere.radius = v.radius * Math.max(d[o + 4], d[o + 5])
          if (!frustum.intersectsSphere(this.sphere)) continue
        }
        this.dist[i] = dist
        order.push(i)
      }
    }

    if (allCells) {
      for (const list of this.cells.values()) visit(list)
    } else {
      for (let z = -span; z <= span; z++) {
        for (let x = -span; x <= span; x++) {
          const list = this.cells.get(this.cellKey(cx + x, cz + z))
          if (list) visit(list)
        }
      }
    }
    order.sort((a, b) => this.dist[a] - this.dist[b])

    const stats = this.stats
    stats.hero = stats.mid = stats.far = stats.triangles = stats.drawCalls = 0
    // Pack nearest first. Holes left behind by invisible instances still cost
    // triangles, so charge every submitted slot and keep each prefix dense.
    for (const row of this.batches) for (const mesh of row) mesh.count = 0
    const trianglesOf = (k: number, tier: number) => this.batches[d[order[k] * STRIDE + 7]][tier].geometry.index!.count / 3
    // Groves crowd a view more than the shipped scatter: hold their plants at the far shape before leaving any out.
    const drawn = glacialViewTiers(order.length, (k) => this.dist[order[k]], trianglesOf, view, this.plannedGroves >= 0.5, this.tiers)
    for (let k = 0; k < drawn; k++) {
      const i = order[k],
        o = i * STRIDE,
        tier = this.tiers[k]
      const mesh = this.batches[d[o + 7]][tier]
      stats.triangles += trianglesOf(k, tier)
      if (tier === 0) stats.hero++
      else if (tier === 1) stats.mid++
      else stats.far++
      const slot = mesh.count++,
        t = d[o + 6]
      // The ground's own colour at the plant's foot, which its material reads (#1056).
      mesh.setColorAt(slot, this.c.setRGB(d[o + 8] * t, d[o + 9] * t, d[o + 10] * t))
      let x = d[o]
      let z = d[o + 2]
      if (size > 0) {
        x -= size * Math.round((x - cam.x) / size)
        z -= size * Math.round((z - cam.z) / size)
      }
      // Smooth outer scale fade over the outer ~22% of far reach so distant plants emerge naturally (#2108).
      const fade = Math.max(0.02, outerDistanceFade(this.dist[i], reach))
      composeTiltedMatrix(this.m, x, d[o + 1], z, d[o + 3], d[o + 4] * fade, d[o + 5] * fade, d[o + 4] * fade, this.tilts[i])
      mesh.setMatrixAt(slot, this.m)
    }
    for (const row of this.batches)
      for (const mesh of row) {
        mesh.visible = mesh.count > 0
        if (!mesh.visible) continue
        stats.drawCalls++
        mesh.instanceMatrix.clearUpdateRanges()
        mesh.instanceMatrix.addUpdateRange(0, mesh.count * 16)
        mesh.instanceMatrix.needsUpdate = true
        mesh.instanceColor!.clearUpdateRanges()
        mesh.instanceColor!.addUpdateRange(0, mesh.count * 3)
        mesh.instanceColor!.needsUpdate = true
      }
  }
  dispose() {
    this.disposed = true
    this.planned = undefined
    this.revision++
    this.pending = false
    this.warmedForEntry = false
    this.clearInstances(true)
    this.rendererFn = null
    this.group.removeFromParent()
    this.warmGroup.removeFromParent()
  }
}
