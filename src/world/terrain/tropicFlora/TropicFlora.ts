import { clearLandChainPatch, landChainPatch, showStemBend } from '../chainSlots'
import { timberSite, timberOf, growTimber } from '../timber'
import * as THREE from 'three/webgpu'
import { deferTextureDispose } from '../../../core/textureLifecycle'
import { ARCHIPELAGO_LOOK } from '../../../../shared/water/surfBreaks'
import { wrapDelta } from '../../../../shared/wrap'
import type { System } from '../../../core/Game'
import type { RAPIER } from '../../../core/physics'
import { qualityBudget, resolvedQualityProfile } from '../../../core/quality'
import { viewState } from '../../../core/renderOptions'
import { seaLevel } from '../../seaLevel'
import { AlienSkyMesh } from '../../sky/AlienSkyMesh'
import { shadowQuality } from '../../sky/skyParams'
import { waterSeaFrozen } from '../../water/params'
import {
  AstraFloraPhysics,
  cachedAstraChainShape,
  composeTiltedMatrix,
  type SolidTrunkSite,
  type SpringPlantSite,
} from '../astraFloraPhysics'
import type { HeightSampler } from '../sampler'
import { worldSeaKind } from '../settings'
import { drain, type SliceStep } from '../../../core/sliced'
import type { PlantSpace } from '../plantSpace'
import { hasLagoonDepth, settleTropicFlora, type TropicFloraLayout } from './tropicLayout'
import {
  createTropicAtlasTexture,
  createTropicLandMaterial,
  createTropicLagoonMaterial,
  TROPIC_UNIFORMS,
} from './tropicMaterial'
import { grow, species } from './tropicSpecies'
import { FloatingPads, newPad, type Pad, type PadMover } from '../floatingPads'
import { padMovers } from '../padMovers'
import { structuralOccupancy, type SceneryOccupancy } from '../sceneryOccupancy'

type Site = TropicFloraLayout['canopy' | 'lagoon'][number]
type Candidate = { site: Site; position: THREE.Vector3; distance: number; tilt: THREE.Quaternion; motion?: { vx: number; vz: number }; pad?: Pad }
type Batch = { mesh: THREE.InstancedMesh; cost: number }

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
  private readonly physics: AstraFloraPhysics
  private atlas?: ReturnType<typeof createTropicAtlasTexture>
  private materials: THREE.Material[] = []
  private batches: Batch[][] = []
  private warmMeshes: THREE.InstancedMesh[] = []
  private layout = empty()
  private layoutPending = false
  private candidates: Candidate[] = []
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
    fits: (x, z, radius) => {
      if (!hasLagoonDepth(this.ground, this.layoutSea, x, z, radius)) return false
      // Between the four points that look at, where a spit could hide.
      const r = (radius + 0.45) * Math.SQRT1_2
      for (const [sx, sz] of [[1, 1], [1, -1], [-1, 1], [-1, -1]]) {
        if (this.layoutSea - this.ground.heightAt(x + sx * r, z + sz * r) < 0.16) return false
      }
      if (this.taken?.overlaps(x, z, radius, 0)) return false
      let clear = true
      this.physics.forEachSolidTrunkNear(x, z, radius, () => { clear = false })
      return clear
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
        // The cheapest mesh costs 290 triangles. Even a single-species vista cannot
        // fill more slots than the frame budget allows.
        const cost = geometry.index!.count / 3
        const capacity = Math.min(lod === 0 ? 16 : Infinity, Math.floor(this.budget() / cost))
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
        return { mesh, cost }
      }),
    )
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
    if (this.planting?.data === data && this.planting.sea === sea) return
    this.planting = undefined
    if (Math.round(data.settings.look) !== ARCHIPELAGO_LOOK) return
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
    this.candidates = [...this.layout.canopy, ...this.layout.lagoon].map((site) => {
      const item: Candidate = { site, position: new THREE.Vector3(), distance: 0, tilt: new THREE.Quaternion() }
      const key = this.cellKey(Math.floor((site.x + half) / CELL), Math.floor((site.z + half) / CELL))
      let bucket = this.cells.get(key)
      if (!bucket) this.cells.set(key, (bucket = []))
      bucket.push(item)
      return item
    })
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
        if (site.kind === 'cathedral-fig') {
          trunks.push(timberSite(site, timberOf(grow, 1, 803), site.scale, site.scale, this.ground))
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
    this.physics.setSites(size, trunks, springs)
    this.taken = pads.length ? structuralOccupancy(this.ground.data) : undefined
    this.pads.setPads(size, pads)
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
      const specs: [number, boolean][] = [
        [0, false],
        [2, false],
      ]
      if (!this.mobile) specs.push([0, true])
      for (const [kind, castShadow] of specs) {
        const geo = this.batches[kind][2].mesh.geometry
        const mesh = new THREE.InstancedMesh(geo, this.materials[kind >> 1], 1)
        mesh.name = kind < 2 ? 'Tropic canopy warm-up' : 'Tropic lagoon warm-up'
        mesh.visible = false
        mesh.frustumCulled = false
        mesh.castShadow = castShadow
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
    this.draw()
    if (dt > 0) {
      TROPIC_UNIFORMS.time.value += Math.min(0.1, dt)
      if (this.sky?.parent !== this.scene)
        this.sky = this.scene.children.find((o): o is AlienSkyMesh => o instanceof AlienSkyMesh)
      const elevation = this.sky?.sunDirection.value.y ?? 1
      TROPIC_UNIFORMS.dusk.value = 1 - THREE.MathUtils.smoothstep(elevation, -0.04, 0.24)
    }
  }

  private budget() {
    return this.mobile ? 68000 : 420000
  }

  private draw() {
    const { camera, mobile } = this
    const detail = qualityBudget(mobile ? 'mobile' : 'desktop').detail
    const water = seaLevel()
    camera.updateMatrixWorld()
    this.projection.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse)
    if (!this.dirty && this.drawnSea === water && this.detail === detail && this.lastCamera.equals(this.projection))
      return
    this.lastCamera.copy(this.projection)
    this.drawnSea = water
    this.detail = detail
    this.dirty = false
    this.frustum.setFromProjectionMatrix(this.projection, camera.coordinateSystem, camera.reversedDepth)
    const treeFar = Math.min(this.drawDistance, (mobile ? 340 : 720) * detail)
    const waterFar = Math.min(this.drawDistance, (mobile ? 135 : 230) * detail)
    const u = TROPIC_UNIFORMS
    u.eye.value.copy(camera.position)
    u.near.value = treeFar * 0.85
    u.band.value = treeFar * 0.15
    u.shadowFar.value = 90 * detail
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
    this.visible.sort((a, b) => a.distance - b.distance)
    // Sorting by distance can give an old slot to a different fern.
    for (const tiers of this.batches) for (const { mesh } of tiers) {
      if (mesh.userData.chainPatch !== undefined) clearLandChainPatch(mesh.userData.chainPatch)
      mesh.count = 0
    }

    // Reserve distant silhouettes first, then spend the remaining budget on
    // nearby heroes and mid detail. One shared cap across land and lagoon.
    let reserve = 0,
      end = 0
    for (const { site } of this.visible) {
      const cost = this.batches[site.variant][2].cost
      if (reserve + cost > this.budget() * 0.48) break
      reserve += cost
      end++
    }
    let heroes = 0,
      total = 0
    for (let i = 0; i < end; i++) {
      const { site, position, distance, tilt, motion, pad } = this.visible[i]
      const land = 'y' in site
      const tiers = this.batches[site.variant]
      reserve -= tiers[2].cost
      const available = this.budget() - total - reserve
      const hero = distance < (land ? 39 : 24) * detail && heroes < (mobile ? 3 : 16)
      const mid = distance < (land ? 108 : 68) * detail
      const lod = hero && tiers[0].cost <= available ? 0 : mid && tiers[1].cost <= available ? 1 : 2
      if (!lod) heroes++
      const { mesh, cost } = tiers[lod]
      const slot = mesh.count++
      const patch = mesh.userData.chainPatch
      if (patch !== undefined) showStemBend(patch, slot, tilt, this.fernNeck, site.scale, position, motion)
      composeTiltedMatrix(
        this.matrix,
        position.x,
        position.y,
        position.z,
        site.yaw + (pad?.turn ?? 0),
        site.scale,
        site.scale,
        site.scale,
      )
      mesh.setMatrixAt(slot, this.matrix)
      mesh.setColorAt(slot, this.color.setScalar(site.tint))
      total += cost
    }
    let draws = 0
    for (const [kind, tiers] of this.batches.entries())
      for (const [lod, { mesh }] of tiers.entries()) {
        mesh.visible = mesh.count > 0
        mesh.castShadow = !mobile && shadowQuality.value > 0 && kind < 2 && lod < 2
        if (!mesh.visible) continue
        draws++
        for (const attr of [mesh.instanceMatrix, mesh.instanceColor!]) {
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
