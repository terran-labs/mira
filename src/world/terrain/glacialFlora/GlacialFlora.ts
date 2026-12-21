import * as THREE from 'three/webgpu'
import type { System } from '../../../core/Game'
import { resolvedQualityProfile } from '../../../core/quality'
import { applyCurve } from '../../curve'
import { shadowQuality } from '../../sky/skyParams'
import { stationaryHistory } from '../chainSlots'
import type { HeightSampler } from '../sampler'
import { usePlantIrradiance } from '../vegBlend'
import { createGlacialFloraAtlas, type GlacialAtlasResult } from './glacialAtlas'
import { createGlacialFloraMaterial } from './glacialMaterial'
import { isGlacialWorld, planGlacialFlora, type PlacedGlacialPlant } from './glacialPlacement'
import { species, buildGlacialVariants, type BuiltGlacialVariant } from './glacialSpecies'

const CELL = 32
const STRIDE = 8

export function glacialFloraViewFor(mobile: boolean, shadowLevel: number, drawDistance: number) {
  return {
    heroReach: mobile ? 21 : 36,
    heroCount: mobile ? 2 : 12,
    midReach: mobile ? 60 : 105,
    midCount: mobile ? 6 : 48,
    far: Math.min(drawDistance, mobile ? 184 : 360),
    triangleBudget: mobile ? 68000 : 440000,
    shadows: shadowLevel > 0,
  }
}
export class GlacialFlora implements System {
  readonly group = new THREE.Group()
  private rendererFn: (() => THREE.WebGPURenderer | null | undefined) | null = null
  private drawDistance = 1400

  private atlas: GlacialAtlasResult | null = null

  private skin: ReturnType<typeof createGlacialFloraMaterial> | null = null
  private variants: BuiltGlacialVariant[] | null = null
  private readonly batches: THREE.InstancedMesh[][] = []
  private readonly warmList: THREE.InstancedMesh[] = []
  private readonly lastPose = new THREE.Matrix4()
  private readonly lastProjection = new THREE.Matrix4()
  private dusk = 0
  private placed: PlacedGlacialPlant[] = []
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
  private lastMobile: boolean | null = null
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
  ) {
    this.group.name = 'Glacial flora (#802)'
    this.group.matrixAutoUpdate = false
    this.scene.add(this.group)
    this.rebuild()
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
    for (const mesh of this.group.children) (mesh as THREE.InstancedMesh).dispose()
    this.group.clear()
    this.warmList.length = this.batches.length = this.order.length = 0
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
      this.atlas?.texture.dispose()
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

  rebuild() {
    const data = this.sampler.data
    this.clearInstances(!isGlacialWorld(data))
    if (!isGlacialWorld(data)) return
    this.placed = planGlacialFlora(this.sampler)
    if (!this.placed.length) {
      this.clearInstances(true)
      return
    }
    this.atlas ??= createGlacialFloraAtlas()
    this.stats.atlasBytes = this.atlas.bytes
    this.stats.atlasPaintMs = this.atlas.paintMs
    this.variants ??= buildGlacialVariants()
    if (!this.skin) {
      this.skin = createGlacialFloraMaterial(this.atlas.texture)
      this.skin.dusk.value = this.dusk
      const mat = this.skin.material
      if (resolvedQualityProfile() === 'mobile') mat.userData.leanFog = 'fx'
      usePlantIrradiance(mat)
      Object.assign(mat, { stationaryPositionHistory: stationaryHistory() })
      applyCurve(mat, 'instance')
    }
    const variants = this.variants,
      material = this.skin.material
    this.worldSize = data.size
    this.cellsPerSide = Math.max(1, Math.round(data.size / CELL))
    const count = this.placed.length
    this.data = new Float32Array(count * STRIDE)
    this.dist = new Float32Array(count)

    const counts = new Array(variants.length).fill(0)

    for (let i = 0; i < count; i++) {
      const p = this.placed[i],
        variant = species.indexOf(p.kind)
      counts[variant]++
      this.data.set([p.x, p.y, p.z, p.yaw, p.girth, p.height, p.tint, variant], i * STRIDE)
      const key = this.cellKey(
        Math.floor((p.x + data.size / 2) / CELL),
        Math.floor((p.z + data.size / 2) / CELL),
      )
      let list = this.cells.get(key)
      if (!list) this.cells.set(key, (list = []))
      list.push(i)
    }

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

    const max = glacialFloraViewFor(false, 1, Infinity)
    variants.forEach((v, i) => {
      const n = counts[i]
      this.batches.push([
        make(v.hero, Math.min(n, max.heroCount), v.kind + ' hero', true),
        make(v.mid, Math.min(n, max.midCount), v.kind + ' mid', true),
        make(v.far, n, v.kind + ' far', false),
      ])
    })
    this.group.updateMatrixWorld(true)
    this.stats.active = true
    this.stats.total = count
    ;[this.stats.bristlecones, this.stats.sunroses, this.stats.chimes] = counts
  }
  *precompileMeshes(): Iterable<THREE.Mesh> {
    if (!this.stats.active || !this.variants || !this.sharedMaterial) return
    if (!this.warmList.length) {
      const v = this.variants[0]
      for (const shadow of [true, false]) {
        const mesh = new THREE.InstancedMesh(v.mid, this.sharedMaterial, 1)
        mesh.name = 'Glacial flora warm-up'
        mesh.visible = false
        mesh.frustumCulled = false
        mesh.castShadow = shadow
        mesh.receiveShadow = true
        mesh.setColorAt(0, this.c.setRGB(1, 1, 1))
        mesh.instanceMatrix.setUsage(THREE.StreamDrawUsage)
        mesh.instanceColor!.setUsage(THREE.StreamDrawUsage)
        this.group.add(mesh)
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
    if (!this.skin || !this.variants) return
    if (dt > 0) this.skin.seconds.value += dt
    const cam = this.camera.position
    const mobile = resolvedQualityProfile() === 'mobile',
      shadowLevel = shadowQuality.value
    this.camera.updateMatrixWorld()
    if (
      !this.dirty &&
      mobile === this.lastMobile &&
      shadowLevel === this.lastShadow &&
      this.lastPose.equals(this.camera.matrixWorld) &&
      this.lastProjection.equals(this.camera.projectionMatrix)
    )
      return
    this.dirty = false
    this.lastPose.copy(this.camera.matrixWorld)
    this.lastProjection.copy(this.camera.projectionMatrix)
    this.lastShadow = shadowLevel
    this.lastMobile = mobile
    const view = glacialFloraViewFor(mobile, shadowLevel, this.drawDistance)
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
      const halfYaw = d[o + 3] * 0.5
      this.q.set(0, Math.sin(halfYaw), 0, Math.cos(halfYaw))
      this.m.compose(this.p.set(x, d[o + 1], z), this.q, this.s.set(d[o + 4], d[o + 5], d[o + 4]))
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
    this.clearInstances(true)
    this.rendererFn = null
    this.group.removeFromParent()
  }
}
