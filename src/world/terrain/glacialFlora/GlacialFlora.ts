import * as THREE from 'three/webgpu'
import { defineParam } from '../../../../shared/params'
import { deferTextureDispose } from '../../../core/textureLifecycle'
import type { System } from '../../../core/Game'
import type { RAPIER } from '../../../core/physics'
import { resolvedQualityProfile } from '../../../core/quality'
import { viewState } from '../../../core/renderOptions'
import { applyCurve } from '../../curve'
import { shadowQuality } from '../../sky/skyParams'
import {
  AstraFloraPhysics,
  cachedAstraChainShape,
  composeTiltedMatrix,
  type SolidTrunkSite,
  type SpringPlantSite,
} from '../astraFloraPhysics'
import { stationaryHistory } from '../chainSlots'
import type { HeightSampler } from '../sampler'
import { usePlantIrradiance } from '../vegBlend'
import { createGlacialFloraAtlas, type GlacialAtlasResult } from './glacialAtlas'
import { createGlacialFloraMaterial } from './glacialMaterial'
import { isGlacialWorld, planGlacialFlora, type PlacedGlacialPlant } from './glacialPlacement'
import { species, buildGlacialVariants, type BuiltGlacialVariant } from './glacialSpecies'

const CELL = 32
const STRIDE = 8

function makeGlacialWarmGeometry(): THREE.BufferGeometry {
  const geo = new THREE.BufferGeometry()
  geo.setIndex([0, 1, 2])
  geo.setAttribute('position', new THREE.Float32BufferAttribute([0, 0, 0, 0.01, 0, 0, 0, 0.01, 0], 3))
  geo.setAttribute('normal', new THREE.Float32BufferAttribute([0, 1, 0, 0, 1, 0, 0, 1, 0], 3))
  geo.setAttribute('pigment', new THREE.Float32BufferAttribute([1, 1, 1, 1, 1, 1, 1, 1, 1], 3))
  geo.setAttribute('tissue', new THREE.Float32BufferAttribute([0, 0, 1, 0, 1, 0, 1, 0, 0, 1, 1, 0], 4))
  geo.setAttribute('glow', new THREE.Float32BufferAttribute([0, 0, 0, 0, 0, 0, 0, 0, 0], 3))
  geo.computeBoundingSphere()
  return geo
}

/*
 * What the grove may draw, by quality level (#864). The numbers each level uses are its rows in
 * PRESET_TABLE and the phone's in MOBILE_PRESET_OVERRIDES (src/core/quality.ts); the defaults here
 * are the desktop grove from High up. Before these, one phone-or-not switch chose the whole budget,
 * so a desktop at its lowest level drew the same 440,000 triangles as at its highest.
 */
export const glacialHeroReach = defineParam({
  id: 'flora.glacialHeroReach', label: 'Full detail glacial plants out to, metres', group: 'Graphics', scope: 'client',
  default: 36, min: 0, max: 60, step: 1,
})
export const glacialHeroCount = defineParam({
  id: 'flora.glacialHeroCount', label: 'Full detail glacial plants at most', group: 'Graphics', scope: 'client',
  default: 12, min: 0, max: 24, step: 1,
})
export const glacialMidReach = defineParam({
  id: 'flora.glacialMidReach', label: 'Mid detail glacial plants out to, metres', group: 'Graphics', scope: 'client',
  default: 105, min: 0, max: 200, step: 5,
})
export const glacialMidCount = defineParam({
  id: 'flora.glacialMidCount', label: 'Mid detail glacial plants at most', group: 'Graphics', scope: 'client',
  default: 48, min: 0, max: 96, step: 1,
})
export const glacialFarReach = defineParam({
  id: 'flora.glacialFarReach', label: 'Glacial plants drawn out to, metres', group: 'Graphics', scope: 'client',
  default: 360, min: 60, max: 600, step: 4,
})
export const glacialTriangles = defineParam({
  id: 'flora.glacialTriangles', label: 'Glacial plant triangles at most', group: 'Graphics', scope: 'client',
  default: 440000, min: 20000, max: 800000, step: 4000,
})

/** The grove's view at the current quality level: three discrete meshes a species, handed over by distance and count. */
export function glacialFloraViewFor(shadowLevel: number, drawDistance: number) {
  return {
    heroReach: glacialHeroReach.value,
    heroCount: Math.round(glacialHeroCount.value),
    midReach: glacialMidReach.value,
    midCount: Math.round(glacialMidCount.value),
    far: Math.min(drawDistance, glacialFarReach.value),
    triangleBudget: glacialTriangles.value,
    shadows: shadowLevel > 0,
  }
}
export class GlacialFlora implements System {
  readonly group = new THREE.Group()
  private readonly warmGroup = new THREE.Group()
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
  private placed: PlacedGlacialPlant[] = []
  private tilts: THREE.Quaternion[] = []
  private data = new Float32Array(0)
  private dist = new Float32Array(0)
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

  private lastShadow = -1
  private lastBudget = ''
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
      mesh.dispose()
    }
    this.warmList.length = 0
    this.warmGeo?.dispose()
    this.warmGeo = null
    for (const mesh of this.group.children) (mesh as THREE.InstancedMesh).dispose()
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
      const mat = this.skin.material
      if (resolvedQualityProfile() === 'mobile') mat.userData.leanFog = 'fx'
      usePlantIrradiance(mat)
      Object.assign(mat, { stationaryPositionHistory: stationaryHistory() })
      applyCurve(mat, 'instance')
    }
  }

  private plant(prebuiltPlaced?: PlacedGlacialPlant[], prebuiltVariants?: BuiltGlacialVariant[]): void {
    this.pending = false
    const data = this.sampler.data
    this.placed = prebuiltPlaced ?? planGlacialFlora(this.sampler)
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

    const counts = new Array(variants.length).fill(0)
    const trunks: SolidTrunkSite[] = []
    const springs: SpringPlantSite[] = []
    const sunroseShape = cachedAstraChainShape('glacial:sunrose', variants[1].mid)
    const chimesShape = cachedAstraChainShape('glacial:chimes', variants[2].mid)
    this.tilts = new Array(count)

    for (let i = 0; i < count; i++) {
      const p = this.placed[i],
        variant = species.indexOf(p.kind)
      const tilt = new THREE.Quaternion()
      this.tilts[i] = tilt
      counts[variant]++
      this.data.set([p.x, p.y, p.z, p.yaw, p.girth, p.height, p.tint, variant], i * STRIDE)
      const key = this.cellKey(
        Math.floor((p.x + data.size / 2) / CELL),
        Math.floor((p.z + data.size / 2) / CELL),
      )
      let list = this.cells.get(key)
      if (!list) this.cells.set(key, (list = []))
      list.push(i)
      if (p.kind === 'bristlecone') {
        trunks.push({
          x: p.x,
          y: p.y,
          z: p.z,
          radius: 0.62 * p.girth,
          height: 7.5 * p.height,
        })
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
    this.physics.setSites(data.size, trunks, springs)

    const make = (
      geometry: THREE.BufferGeometry,
      capacity: number,
      name: string,
      shadow: boolean,
    ): THREE.InstancedMesh => {
      const mesh = new THREE.InstancedMesh(geometry, material, Math.max(1, capacity))
      mesh.name = name
      mesh.count = 0
      mesh.visible = false
      mesh.frustumCulled = false
      mesh.castShadow = shadow
      mesh.receiveShadow = true
      mesh.instanceMatrix.setUsage(THREE.StreamDrawUsage)
      mesh.setColorAt(0, this.c.setRGB(1, 1, 1))
      mesh.instanceColor!.setUsage(THREE.StreamDrawUsage)
      this.group.add(mesh)
      return mesh
    }

    // Room for the most any level or the owner's sliders can ask for, so a level change never
    // makes a mesh: it only repacks these.
    const maxHero = glacialHeroCount.def.max!, maxMid = glacialMidCount.def.max!
    variants.forEach((v, i) => {
      const n = counts[i]
      this.batches.push([
        make(v.hero, Math.min(n, maxHero), v.kind + ' hero', true),
        make(v.mid, Math.min(n, maxMid), v.kind + ' mid', true),
        make(v.far, n, v.kind + ' far', false),
      ])
    })
    this.group.updateMatrixWorld(true)
    this.stats.active = true
    this.stats.total = count
    ;[this.stats.bristlecones, this.stats.sunroses, this.stats.chimes] = counts
  }

  rebuild() {
    this.revision++
    const data = this.sampler.data
    const glacial = isGlacialWorld(data)
    this.clearInstances(!glacial || !this.canActivate())
    this.pending = !this.disposed && glacial
    if (!this.pending || !this.canActivate()) return
    this.plant()
  }

  prepareCoveredDraw(): void {
    if (!this.pending && !this.stats.active && !this.skin) return
    if (!this.canActivate()) {
      if (this.stats.active || this.skin) this.rebuild()
      return
    }
    if (this.pending && !this.stats.active) this.ensureSurface()
  }

  async warmCpuDuringBatch(yieldFrame: (label: string) => Promise<void>): Promise<void> {
    if (!this.pending || this.stats.active || !this.canActivate()) return
    const rev = this.revision
    if (!this.skin) {
      this.ensureSurface()
      await yieldFrame('Glacial flora')
      if (rev !== this.revision || this.disposed || this.stats.active) return
    }
    const placed = planGlacialFlora(this.sampler)
    await yieldFrame('Glacial flora')
    if (rev !== this.revision || this.disposed || this.stats.active) return
    if (!placed.length) {
      this.plant(placed)
      return
    }
    const variants = this.variants ?? buildGlacialVariants()
    await yieldFrame('Glacial flora')
    if (rev !== this.revision || this.disposed || this.stats.active) {
      if (!this.variants) for (const v of variants) { v.hero.dispose(); v.mid.dispose(); v.far.dispose() }
      return
    }
    this.plant(placed, variants)
  }

  *precompileMeshes(): Iterable<THREE.Mesh> {
    if (!this.sharedMaterial || !this.canActivate()) return
    if (!this.warmList.length) {
      const geo = this.variants ? this.variants[0].mid : (this.warmGeo ??= makeGlacialWarmGeometry())
      for (const shadow of [true, false]) {
        const mesh = new THREE.InstancedMesh(geo, this.sharedMaterial, 1)
        mesh.name = 'Glacial flora warm-up'
        mesh.visible = false
        mesh.frustumCulled = false
        mesh.castShadow = shadow
        mesh.receiveShadow = true
        mesh.setColorAt(0, this.c.setRGB(1, 1, 1))
        mesh.instanceMatrix.setUsage(THREE.StreamDrawUsage)
        mesh.instanceColor!.setUsage(THREE.StreamDrawUsage)
        this.warmGroup.add(mesh)
        this.warmList.push(mesh)
      }
    }
    for (const mesh of this.warmList) {
      this.camera.getWorldDirection(this.p).multiplyScalar(4).add(this.camera.position)
      mesh.setMatrixAt(0, this.m.compose(this.p, this.q.identity(), this.s.setScalar(0.001)))
      mesh.instanceMatrix.needsUpdate = true
      yield mesh
    }
  }

  precompileQualityMeshes(): Iterable<THREE.Mesh> {
    return this.precompileMeshes()
  }

  update(dt = 0) {
    if (!this.pending && !this.stats.active && !this.skin) return
    if (!this.canActivate()) {
      if (this.stats.active || this.skin) this.rebuild()
      return
    }
    if (this.pending) this.plant()
    if (!this.skin || !this.variants) return
    if (dt > 0) this.skin.seconds.value += dt
    const cam = this.camera.position
    const shadowLevel = shadowQuality.value
    const view = glacialFloraViewFor(shadowLevel, this.drawDistance)
    // A quality level change moves these numbers; the grove then repacks the meshes it already has.
    const budget = `${view.heroReach}/${view.heroCount}/${view.midReach}/${view.midCount}/${view.far}/${view.triangleBudget}`
    this.camera.updateMatrixWorld()
    if (
      !this.dirty &&
      budget === this.lastBudget &&
      shadowLevel === this.lastShadow &&
      this.lastPose.equals(this.camera.matrixWorld) &&
      this.lastProjection.equals(this.camera.projectionMatrix)
    )
      return
    this.dirty = false
    this.lastPose.copy(this.camera.matrixWorld)
    this.lastProjection.copy(this.camera.projectionMatrix)
    this.lastShadow = shadowLevel
    this.lastBudget = budget
    const size = this.worldSize,
      half = size / 2,
      reach = view.far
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
    for (const i of order) {
      const o = i * STRIDE,
        dist = this.dist[i]
      const tier =
        dist <= view.heroReach && stats.hero < view.heroCount
          ? 0
          : dist <= view.midReach && stats.mid < view.midCount
            ? 1
            : 2
      const mesh = this.batches[d[o + 7]][tier]
      const triangles = mesh.geometry.index!.count / 3
      if (stats.triangles + triangles > view.triangleBudget) break
      stats.triangles += triangles
      if (tier === 0) stats.hero++
      else if (tier === 1) stats.mid++
      else stats.far++
      const slot = mesh.count++,
        t = d[o + 6]
      mesh.setColorAt(slot, this.c.setRGB(t, t * 0.99, t))
      let x = d[o]
      let z = d[o + 2]
      if (size > 0) {
        x -= size * Math.round((x - cam.x) / size)
        z -= size * Math.round((z - cam.z) / size)
      }
      composeTiltedMatrix(this.m, x, d[o + 1], z, d[o + 3], d[o + 4], d[o + 5], d[o + 4], this.tilts[i])
      mesh.setMatrixAt(slot, this.m)
    }
    for (const row of this.batches)
      for (const [tier, mesh] of row.entries()) {
        mesh.visible = mesh.count > 0
        mesh.castShadow = view.shadows && tier < 2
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
    this.revision++
    this.pending = false
    this.warmedForEntry = false
    this.clearInstances(true)
    this.rendererFn = null
    this.group.removeFromParent()
    this.warmGroup.removeFromParent()
  }
}
