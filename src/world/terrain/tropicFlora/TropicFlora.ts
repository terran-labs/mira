import { clearLandChainPatch, landChainPatch, showStemBend } from '../chainSlots'
import { timberOf, growTimber } from '../timber'
import * as THREE from 'three/webgpu'
import { deferTextureDispose } from '../../../core/textureLifecycle'
import { ARCHIPELAGO_LOOK } from '../../../../shared/water/surfBreaks'
import { wrapDelta } from '../../../../shared/wrap'
import type { System } from '../../../core/Game'
import type { RAPIER } from '../../../core/physics'
import { qualityBudget, resolvedQualityProfile } from '../../../core/quality'
import { viewState } from '../../../core/renderOptions'
import { lodFadeValue, LOD_FADE_SHOWN } from '../../lod/lodFadeNode'
import { LodField, lodViewFactor, registerLodKind } from '../../lod/lodTransitions'
import { seaLevel } from '../../seaLevel'
import { AlienSkyMesh } from '../../sky/AlienSkyMesh'
import { waterSeaFrozen } from '../../water/params'
import {
  AstraFloraPhysics,
  cachedAstraChainShape,
  composeTiltedMatrix,
  type SolidTrunkSite,
  type SpringPlantSite,
} from '../astraFloraPhysics'
import { PlantShadows } from '../plantShadows'
import type { HeightSampler } from '../sampler'
import { worldSeaKind } from '../settings'
import { drain, type SliceStep } from '../../../core/sliced'
import type { PlantSpace } from '../plantSpace'
import { hasLagoonDepth, MAX_TROPIC_CANOPY, MAX_TROPIC_LAGOON, settleTropicFlora, type TropicFloraLayout } from './tropicLayout'
import {
  createTropicAtlasTexture,
  createTropicLandMaterial,
  createTropicLagoonMaterial,
  TROPIC_SHADOWS,
  TROPIC_UNIFORMS,
} from './tropicMaterial'
import { grow, species } from './tropicSpecies'
import { FloatingPads, newPad, type Pad, type PadMover } from '../floatingPads'
import { padMovers } from '../padMovers'
import { structuralOccupancy, type SceneryOccupancy } from '../sceneryOccupancy'

type Site = TropicFloraLayout['canopy' | 'lagoon'][number]
type Candidate = { site: Site; index: number; position: THREE.Vector3; distance: number; tilt: THREE.Quaternion; pad?: Pad; motion?: { vx: number; vz: number } }
type Batch = { mesh: THREE.InstancedMesh; cost: number; fade: THREE.InstancedBufferAttribute }

/**
 * The Tropic plants' levels (issue 1015). A plant's level is its own: its distance for its
 * size, with a margin either side of each switch and a timed cross-fade (lodTransitions.ts).
 * Before, 16 full-detail slots and one triangle allowance were dealt nearest first among the
 * plants in view, so driving toward a grove or turning the camera changed trees' levels with
 * none of them crossing a line, each in one frame.
 *
 * Reaches are metres for a plant of scale 1 at the level's detail share. A phone draws its
 * full and mid shapes over a shorter reach: it used to hold them to 3 full trees and 68,000
 * triangles by dealing, and the shorter reach is what holds the cost now. Counted beside 220 trees
 * of seed 751482 at High on a phone, half the views submit under 39,000 and 19 in 20 under 67,000.
 */
const tropicView = { detail: 1, mobile: false }
const PHONE_FULL_SHARE = 0.35
const PHONE_MID_SHARE = 0.4
const reachesFor = (full: number, mid: number) => () => {
  const { detail, mobile } = tropicView
  return [full * detail * (mobile ? PHONE_FULL_SHARE : 1), mid * detail * (mobile ? PHONE_MID_SHARE : 1)]
}
const LEVELS = ['hero', 'mid', 'far'] as const
/** Every canopy tree casts one mid shape of its own, whatever level is drawn (#1007). */
export const TROPIC_CANOPY_LOD = registerLodKind({
  id: 'tropic.canopy', levels: LEVELS, reaches: reachesFor(39, 108), transition: 'dither', shadow: 'separate',
})
export const TROPIC_LAGOON_LOD = registerLodKind({
  id: 'tropic.lagoon', levels: LEVELS, reaches: reachesFor(24, 68), transition: 'dither', shadow: 'none',
})

const CELL = 32
const empty = (): TropicFloraLayout => ({ canopy: [], lagoon: [], coveCount: 0, openCorridorShare: 1 })
const counts = () => ({
  activeHeroTrees: 0,
  activeMidTrees: 0,
  activeFarTrees: 0,
  activeHeroLagoon: 0,
  activeMidLagoon: 0,
  activeFarLagoon: 0,
  activeTriangles: 0,
  drawCalls: 0,
})

/** Tropic living canopy and lagoon gardens with solid Cathedral Fig trunks and springy flora (#710, #802). */
export class TropicFlora implements System {
  readonly group = new THREE.Group()
  private readonly warmGroup = new THREE.Group()
  /** The canopy's shadows. The lagoon plants float too low to throw one. */
  private readonly shadows = new PlantShadows(this.group, TROPIC_SHADOWS)
  private casters: THREE.BufferGeometry[] = []
  private readonly physics: AstraFloraPhysics
  private atlas?: ReturnType<typeof createTropicAtlasTexture>
  private materials: THREE.Material[] = []
  private batches: Batch[][] = []
  private warmMeshes: THREE.InstancedMesh[] = []
  private layout = empty()
  private layoutPending = false
  private candidates: Candidate[] = []
  /** Each plant's level and fade, land plants and lagoon plants (indexed as `candidates`). */
  private fields: [LodField, LodField] = [new LodField(TROPIC_CANOPY_LOD, 0), new LodField(TROPIC_LAGOON_LOD, 0)]
  /** Plants part way through a fade: while any are, the draw runs with a still camera too. */
  private fading = 0
  /** Seconds since the levels were last advanced. */
  private elapsed = 0
  private cells = new Map<number, Candidate[]>()
  private cellsPerSide = 1
  private visible: Candidate[] = []
  private mobile = false
  private stats = counts()
  private sky?: AlienSkyMesh
  private shell?: Element | null
  private warmedForEntry = false
  private revision = 0
  private disposed = false
  private layoutSea = 0
  private drawnSea = NaN
  private detail = 0
  private drawDistance = 1600
  private dirty = true
  private readonly frustum = new THREE.Frustum()
  private readonly projection = new THREE.Matrix4()
  private readonly lastCamera = new THREE.Matrix4()
  private readonly sphere = new THREE.Sphere()
  private readonly matrix = new THREE.Matrix4()
  private fernNeck = 0
  private readonly color = new THREE.Color()
  private readonly scale = new THREE.Vector3()
  private readonly warmPos = new THREE.Vector3()
  private readonly warmQuat = new THREE.Quaternion()
  private readonly warmScale = new THREE.Vector3(0.001, 0.001, 0.001)

  constructor(
    private readonly scene: THREE.Scene,
    private readonly ground: HeightSampler,
    private readonly camera: THREE.Camera,
    renderer?: () => THREE.WebGPURenderer | undefined,
    world?: RAPIER.World,
  ) {
    this.group.name = 'tropic-flora'
    this.warmGroup.name = 'tropic-flora-warm'
    this.physics = new AstraFloraPhysics(world, ground.data.size, () => {
      this.dirty = true
    })
    scene.add(this.group, this.warmGroup)
    // The game builds terrain before the lobby shell exists. Wait for entry.
    if (!renderer || typeof document === 'undefined') this.rebuild()
  }

  get floraSprings() {
    return this.physics.floraSprings
  }

  colliderCount() {
    return this.physics.activeTrunkColliderCount
  }

  solidTrunkCount() {
    return this.physics.solidTrunkCount
  }

  springPlantCount() {
    return this.physics.springPlantCount
  }

  syncColliders(px: number, pz: number) {
    this.physics.syncColliders(px, pz)
  }

  stepSprings(body: RAPIER.RigidBody, dt: number, extraBodies?: readonly RAPIER.RigidBody[]) {
    this.physics.stepSprings(body, dt, extraBodies)
    // Drawn again while any pad is off its root, and once more as the last comes home.
    const moving = this.pads.step(dt, padMovers(body, extraBodies, this.movers))
    if (moving || this.padsMoving) this.dirty = true
    this.padsMoving = moving
  }

  /** Lily pads and lotuses slide out of a hull's way (issue 1011): no body to drive through. */
  readonly pads = new FloatingPads(0, {
    level: () => this.layoutSea,
    // The depth hasLagoonDepth plants a pad's rim with.
    afloat: (x, z, level) => level - this.ground.heightAt(x, z) >= 0.16,
    taken: (x, z, radius) => {
      let met = !!this.taken?.overlaps(x, z, radius, 0)
      if (!met) this.physics.forEachSolidTrunkNear(x, z, radius, () => { met = true })
      return met
    },
  })
  private taken?: SceneryOccupancy
  private readonly movers: PadMover[] = []
  private padsMoving = false

  private enabled() {
    const settings = this.ground.data.settings
    if (
      this.disposed ||
      Math.round(settings.look) !== ARCHIPELAGO_LOOK ||
      settings.dry > 0 ||
      worldSeaKind.value !== 1 ||
      waterSeaFrozen.value
    )
      return false
    if (typeof document === 'undefined') return true
    this.shell ??= document.querySelector('.mira-shell')
    if (!this.shell) return false
    // Shell.warmEntryGraphics mounts progress only after a player has entered.
    // The playing class arrives after precompile. Keep the canopy through the
    // camera flight or direct-entry handoff, and release it back in the idle lobby.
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
    if (this.atlas && (cls.contains('is-descending') || (this.warmedForEntry && !!(this.shell.querySelector?.('.shell-overlay') as HTMLElement | null)?.inert))) {
      return true
    }
    this.warmedForEntry = false
    return false
  }

  private clear() {
    this.revision++
    this.layoutPending = false
    this.physics.clear()
    for (const mesh of this.warmMeshes) {
      mesh.removeFromParent()
      mesh.dispose()
    }
    this.warmMeshes = []
    for (const tiers of this.batches)
      for (const { mesh } of tiers) {
        if (mesh.userData.chainPatch !== undefined) clearLandChainPatch(mesh.userData.chainPatch)
        mesh.dispose()
        mesh.geometry.dispose()
      }
    for (const m of this.materials) m.dispose()
    deferTextureDispose(this.atlas?.texture)
    this.atlas = undefined
    this.sky = undefined
    this.shadows.clear()
    this.dropCasters()
    this.group.clear()
    this.materials = []
    this.batches = []
    this.layout = empty()
    this.pads.setPads(this.ground.data.size, [])
    this.candidates = []
    this.cells.clear()
    this.visible = []
    this.stats = counts()
  }

  private allocate() {
    this.atlas = createTropicAtlasTexture()
    this.mobile = resolvedQualityProfile() === 'mobile'
    const { texture } = this.atlas
    this.materials = [
      createTropicLandMaterial(texture, this.mobile),
      createTropicLagoonMaterial(texture, this.mobile),
    ]
    this.batches = species.map((name, kind) =>
      ['hero', 'mid', 'far'].map((tier, lod) => {
        const geometry = lod === 0 ? growTimber(grow, kind, 802 + kind) : grow(kind, lod)
        const cost = geometry.index!.count / 3
        // Room for every plant of the world at any level: which level a plant takes is its
        // own business, so no level may run out of slots.
        const capacity = kind < 2 ? MAX_TROPIC_CANOPY : MAX_TROPIC_LAGOON
        const fade = new THREE.InstancedBufferAttribute(new Float32Array(capacity).fill(LOD_FADE_SHOWN), 1)
        fade.setUsage(THREE.StreamDrawUsage)
        geometry.setAttribute('lodFade', fade)
        const mesh = new THREE.InstancedMesh(geometry, this.materials[kind >> 1], capacity)
        mesh.name = name + ' ' + tier
        if (kind === 0) mesh.userData.chainPatch = landChainPatch()
        mesh.frustumCulled = false
        mesh.receiveShadow = true
        mesh.instanceMatrix.setUsage(THREE.StreamDrawUsage)
        mesh.setColorAt(0, this.color.setScalar(1))
        mesh.instanceColor!.setUsage(THREE.StreamDrawUsage)
        mesh.count = 0
        mesh.visible = false
        this.group.add(mesh)
        return { mesh, cost, fade }
      }),
    )
  }

  /**
   * The mid shape for a shadow caster, whole. It shares the drawn mesh's vertices but not its
   * `lodFade`: that one holds the drawn plants' hand-overs slot by slot, and a caster reading
   * it would dither its shadow by some other plant's level change (#1015, #1007).
   */
  private casterShape(drawn: THREE.BufferGeometry): THREE.BufferGeometry {
    const shape = new THREE.BufferGeometry()
    shape.setIndex(drawn.index)
    for (const [name, attribute] of Object.entries(drawn.attributes)) if (name !== 'lodFade') shape.setAttribute(name, attribute)
    shape.setAttribute('lodFade', new THREE.InstancedBufferAttribute(new Float32Array(MAX_TROPIC_CANOPY).fill(LOD_FADE_SHOWN), 1))
    this.casters.push(shape)
    return shape
  }

  private dropCasters() {
    for (const shape of this.casters) shape.dispose()
    this.casters = []
  }

  private cellKey(cx: number, cz: number): number {
    const n = this.cellsPerSide
    return (((cz % n) + n) % n) * n + (((cx % n) + n) % n)
  }

  // The mushrooms need the canopy before the renderer warms up. Give both consumers
  // one plan, tied to this ground and water level, independent of graphics quality.
  private planting?: { data: HeightSampler['data']; sea: number; space: PlantSpace; layout: Readonly<TropicFloraLayout> }

  *planSteps(): Generator<SliceStep, void> {
    const data = this.ground.data, sea = seaLevel()
    this.planting = undefined
    if (Math.round(data.settings.look) !== ARCHIPELAGO_LOOK) return
    // Ask even when nothing changed here. A link may have settled the plan for another
    // waterline, and the shore birds wait for this one. A known plan costs nothing.
    const { space, layout } = yield* settleTropicFlora(data, sea)
    if (this.ground.data === data) this.planting = { data, sea, space, layout }
  }

  canopySpace(): PlantSpace | undefined {
    drain(this.planSteps())
    return this.planting?.space
  }

  private populateLayout() {
    this.layoutPending = false
    this.layoutSea = seaLevel()
    drain(this.planSteps())
    this.layout = this.planting?.layout ?? empty()
    const size = this.ground.data.size
    const half = size * 0.5
    this.cellsPerSide = Math.max(1, Math.round(size / CELL))
    this.cells.clear()
    this.candidates = [...this.layout.canopy, ...this.layout.lagoon].map((site, index) => {
      const item: Candidate = { site, index, position: new THREE.Vector3(), distance: 0, tilt: new THREE.Quaternion() }
      const key = this.cellKey(Math.floor((site.x + half) / CELL), Math.floor((site.z + half) / CELL))
      let bucket = this.cells.get(key)
      if (!bucket) this.cells.set(key, (bucket = []))
      bucket.push(item)
      return item
    })
    // One mid shape for each canopy tree at every distance. Phones never cast these.
    this.shadows.clear()
    this.dropCasters()
    if (!this.mobile)
      for (const kind of [0, 1]) this.shadows.kind(species[kind], this.casterShape(this.batches[kind][1].mesh.geometry), this.materials[0])
    const trunks: SolidTrunkSite[] = []
    const springs: SpringPlantSite[] = []
    const pads: Pad[] = []
    const sunscrollShape = this.batches[0]?.[1]
      ? cachedAstraChainShape('tropic:sunscroll', this.batches[0][1].mesh.geometry)
      : null
    this.fernNeck = sunscrollShape?.neck ?? 0
    for (const item of this.candidates) {
      const site = item.site
      if ('y' in site) {
        if (!this.mobile) this.shadows.plant(site.variant, site.x, site.y, site.z, site.yaw, site.scale, site.scale, item.tilt)
        if (site.kind === 'cathedral-fig') {
          trunks.push({
            x: site.x,
            y: site.y,
            z: site.z,
            radius: 0.85 * site.scale,
            height: 6.2 * site.scale,
          })
        } else if (sunscrollShape) {
          springs.push({
            wood: timberOf(grow, 0),
            bow: true,
            motion: lean => { item.motion = lean },
            x: site.x,
            y: site.y,
            z: site.z,
            yaw: site.yaw,
            girth: site.scale,
            scale: site.scale,
            radius: 4.6 * site.scale,
            shape: sunscrollShape,
            tilt: item.tilt,
          })
        }
      } else {
        pads.push((item.pad = newPad(site.x, site.z, site.radius)))
      }
    }
    this.shadows.ready(size)
    this.physics.setSites(size, trunks, springs)
    this.taken = pads.length ? structuralOccupancy(this.ground.data) : undefined
    this.pads.setPads(size, pads)
    this.fields = [new LodField(TROPIC_CANOPY_LOD, this.candidates.length), new LodField(TROPIC_LAGOON_LOD, this.candidates.length)]
    this.fading = 0
    this.dirty = true
  }

  private ensureLayout() {
    if (this.layoutPending && this.atlas) {
      this.populateLayout()
      this.draw()
    }
  }

  rebuild() {
    if (!this.enabled()) {
      if (this.atlas) this.clear()
      return
    }
    if (this.atlas && this.mobile !== (resolvedQualityProfile() === 'mobile')) this.clear()
    if (!this.atlas) this.allocate()
    this.populateLayout()
    this.draw()
  }

  syncSeaLevel() {
    // Recheck every footprint after a flood or a retreat, even with a stationary camera.
    if (this.atlas && !this.layoutPending && this.layoutSea !== seaLevel()) this.rebuild()
  }

  setDrawDistance(far: number) {
    if (Number.isFinite(far) && far > 0 && this.drawDistance !== far) {
      this.drawDistance = far
      this.dirty = true
    }
  }

  getLayout() {
    this.ensureLayout()
    return this.layout
  }
  getStats() {
    return {
      ...this.stats,
      active: !!this.atlas,
      canopyPlanted: this.layout.canopy.length,
      lagoonPlanted: this.layout.lagoon.length,
      coveCount: this.layout.coveCount,
      openCorridorShare: this.layout.openCorridorShare,
      atlasBytes: this.atlas?.bytes ?? 0,
      atlasPaintMs: this.atlas?.paintMs ?? 0,
    }
  }

  prepareCoveredDraw() {
    if (!this.enabled()) {
      if (this.atlas) this.clear()
      return
    }
    if (this.atlas && this.mobile !== (resolvedQualityProfile() === 'mobile')) this.clear()
    if (!this.atlas) {
      this.allocate()
      // During covered entry precompile, defer the CPU layout scan into
      // warmCpuDuringBatch() so it overlaps with async GPU pipeline creation.
      const progress = typeof document !== 'undefined' ? document.querySelector('.entry-warm-progress') : null
      if (progress && progress !== this.shell) {
        this.layoutPending = true
        return
      }
      this.populateLayout()
    }
    if (!this.layoutPending) this.draw()
  }

  async warmCpuDuringBatch(yieldFrame: (label: string) => Promise<void>): Promise<void> {
    if (!this.enabled()) return
    const rev = this.revision
    if (!this.atlas) {
      this.allocate()
      await yieldFrame('Tropic flora')
      if (rev !== this.revision || !this.atlas || this.disposed) return
    }
    if (this.layoutPending) {
      this.populateLayout()
      this.draw()
      await yieldFrame('Tropic flora')
    }
  }

  *precompileMeshes() {
    if (!this.atlas || !this.batches.length) return
    // Yield 1-instance hidden warm-up meshes for both land and lagoon materials so
    // every WebGPU/Vulkan/WebGL2 driver compiles both pipelines behind cover even
    // when no cove or hero tree sits in the arrival frustum.
    if (!this.warmMeshes.length) {
      for (const kind of [0, 2]) {
        const geo = this.batches[kind][2].mesh.geometry
        const mesh = new THREE.InstancedMesh(geo, this.materials[kind >> 1], 1)
        mesh.name = kind < 2 ? 'Tropic canopy warm-up' : 'Tropic lagoon warm-up'
        mesh.castShadow = kind < 2 && !this.mobile
        mesh.visible = false
        mesh.frustumCulled = false
        mesh.receiveShadow = true
        mesh.instanceMatrix.setUsage(THREE.StreamDrawUsage)
        mesh.setColorAt(0, this.color.setScalar(1))
        mesh.instanceColor!.setUsage(THREE.StreamDrawUsage)
        this.warmGroup.add(mesh)
        this.warmMeshes.push(mesh)
      }
    }
    this.camera.getWorldDirection(this.warmPos).multiplyScalar(4).add(this.camera.position)
    this.matrix.compose(this.warmPos, this.warmQuat.identity(), this.warmScale)
    for (const mesh of this.warmMeshes) {
      mesh.setMatrixAt(0, this.matrix)
      mesh.instanceMatrix.needsUpdate = true
      yield mesh
    }
    yield* this.shadows.warm(this.camera)
  }
  precompileQualityMeshes() {
    return this.precompileMeshes()
  }

  update(dt: number) {
    if (!this.enabled()) {
      if (this.atlas) this.clear()
      return
    }
    if (this.atlas && this.mobile !== (resolvedQualityProfile() === 'mobile')) this.clear()
    if (!this.atlas) {
      this.allocate()
      this.populateLayout()
    } else if (this.layoutPending) {
      this.populateLayout()
    }
    if (dt > 0) this.elapsed += Math.min(0.1, dt)
    this.draw()
    if (dt > 0) {
      TROPIC_UNIFORMS.time.value += Math.min(0.1, dt)
      if (this.sky?.parent !== this.scene)
        this.sky = this.scene.children.find((o): o is AlienSkyMesh => o instanceof AlienSkyMesh)
      const elevation = this.sky?.sunDirection.value.y ?? 1
      TROPIC_UNIFORMS.dusk.value = 1 - THREE.MathUtils.smoothstep(elevation, -0.04, 0.24)
    }
  }

  private draw() {
    const { camera, mobile } = this
    const detail = qualityBudget(mobile ? 'mobile' : 'desktop').detail
    const water = seaLevel()
    camera.updateMatrixWorld()
    this.shadows.update(camera, true, this.dirty)
    this.projection.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse)
    if (!this.dirty && !this.fading && this.drawnSea === water && this.detail === detail && this.lastCamera.equals(this.projection)) {
      // Nothing is fading, so time spent standing still is not owed to the next fade.
      this.elapsed = 0
      return
    }
    this.lastCamera.copy(this.projection)
    this.drawnSea = water
    this.detail = detail
    this.dirty = false
    this.frustum.setFromProjectionMatrix(this.projection, camera.coordinateSystem, camera.reversedDepth)
    const treeFar = Math.min(this.drawDistance, (mobile ? 340 : 720) * detail)
    const waterFar = Math.min(this.drawDistance, (mobile ? 135 : 230) * detail)
    const u = TROPIC_UNIFORMS
    u.near.value = treeFar * 0.85
    u.band.value = treeFar * 0.15
    u.lagoonFar.value = waterFar
    u.lagoonBand.value = waterFar * 0.16
    const size = this.ground.data.size,
      half = size * 0.5,
      eye = camera.position
    this.visible.length = 0
    const visit = (list: readonly Candidate[]) => {
      for (let i = 0; i < list.length; i++) {
        const item = list[i]
        const { site, position, pad } = item
        const land = 'y' in site
        const dx = wrapDelta(eye.x, site.x, size),
          dz = wrapDelta(eye.z, site.z, size)
        const reach = land ? treeFar : waterFar
        if (dx * dx + dz * dz > reach * reach) continue
        position.set(eye.x + dx, land ? site.y : water, eye.z + dz)
        if (pad) { position.x += pad.ox; position.y -= 0.12 * pad.sink; position.z += pad.oz }
        const d2 = position.distanceToSquared(eye)
        if (d2 > reach * reach) continue
        this.sphere.center.copy(position)
        this.sphere.center.y += (land ? 6 : 0.5) * site.scale
        this.sphere.radius = (land ? 12 : 2) * site.scale
        if (!this.frustum.intersectsSphere(this.sphere)) continue
        if (!land && water !== this.layoutSea && !hasLagoonDepth(this.ground, water, site.x, site.z, site.radius))
          continue
        item.distance = Math.sqrt(d2)
        this.visible.push(item)
      }
    }
    const maxFar = Math.max(treeFar, waterFar)
    const span = Math.ceil((maxFar + 16) / CELL)
    if (span * 2 + 1 >= this.cellsPerSide) {
      visit(this.candidates)
    } else {
      const cx = Math.floor((eye.x + half) / CELL)
      const cz = Math.floor((eye.z + half) / CELL)
      for (let gz = -span; gz <= span; gz++) {
        for (let gx = -span; gx <= span; gx++) {
          const list = this.cells.get(this.cellKey(cx + gx, cz + gz))
          if (list) visit(list)
        }
      }
    }
    // Nearest first, so near leaves hide far ones before those are shaded. Order only: no level
    // depends on it.
    this.visible.sort((a, b) => a.distance - b.distance)
    // Sorting by distance can give an old slot to a different fern.
    for (const tiers of this.batches) for (const { mesh } of tiers) {
      if (mesh.userData.chainPatch !== undefined) clearLandChainPatch(mesh.userData.chainPatch)
      mesh.count = 0
    }

    // Each plant asks for its own level. One changing level is drawn at both for the fade.
    tropicView.detail = detail
    tropicView.mobile = mobile
    const view = lodViewFactor((camera as THREE.PerspectiveCamera).fov)
    const reaches = [TROPIC_CANOPY_LOD.reaches(), TROPIC_LAGOON_LOD.reaches()]
    const dt = this.elapsed
    this.elapsed = 0
    for (const field of this.fields) field.begin()
    let total = 0
    for (const { site, index, position, distance, tilt, pad, motion } of this.visible) {
      const land = 'y' in site
      const which = land ? 0 : 1
      const field = this.fields[which]
      const tiers = this.batches[site.variant]
      const lod = field.step(index, (distance * view) / site.scale, dt, reaches[which])
      const mix = field.mix[index]
      composeTiltedMatrix(
        this.matrix,
        position.x,
        position.y,
        position.z,
        site.yaw + (pad?.turn ?? 0),
        site.scale,
        site.scale,
        site.scale,
        land ? undefined : tilt,
      )
      this.color.setScalar(site.tint)
      for (const leaving of mix < 1 ? [false, true] : [false]) {
        const { mesh, cost, fade } = tiers[leaving ? field.from[index] : lod]
        if (mesh.count >= mesh.instanceMatrix.count) continue
        const slot = mesh.count++
        const patch = mesh.userData.chainPatch
        if (patch !== undefined) showStemBend(patch, slot, tilt, this.fernNeck, site.scale, position, motion)
        mesh.setMatrixAt(slot, this.matrix)
        mesh.setColorAt(slot, this.color)
        fade.array[slot] = lodFadeValue(mix, leaving)
        total += cost
      }
    }
    this.fading = this.fields[0].fading + this.fields[1].fading
    let draws = 0
    for (const tiers of this.batches)
      for (const { mesh, fade } of tiers) {
        mesh.visible = mesh.count > 0
        if (!mesh.visible) continue
        draws++
        for (const attr of [mesh.instanceMatrix, mesh.instanceColor!, fade]) {
          attr.clearUpdateRanges()
          attr.addUpdateRange(0, mesh.count * attr.itemSize)
          attr.needsUpdate = true
        }
      }
    const n = (kind: number, lod: number) =>
      this.batches[kind][lod].mesh.count + this.batches[kind + 1][lod].mesh.count
    this.stats = {
      activeHeroTrees: n(0, 0),
      activeMidTrees: n(0, 1),
      activeFarTrees: n(0, 2),
      activeHeroLagoon: n(2, 0),
      activeMidLagoon: n(2, 1),
      activeFarLagoon: n(2, 2),
      activeTriangles: total,
      drawCalls: draws,
    }
  }

  dispose() {
    this.disposed = true
    this.warmedForEntry = false
    this.clear()
    this.scene.remove(this.group, this.warmGroup)
  }
}
