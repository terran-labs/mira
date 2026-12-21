/**
 * Live Glacial (Ice) Procedural Flora System (#802).
 *
 * Lazily activates ONLY on Glacial (`terrain.look === LOOK_GLACIAL`) worlds:
 *   - Zero GPU buffers, atlas painting, material creation, or impostor baking on Lobby or non-Glacial worlds.
 *   - 3-tier continuous LOD across 6 deterministic variants (3 Frost-Crowned Bristlecones + 3 Crystalline Ice-Lotuses):
 *       1. Hero 3D instanced meshes for closest specimens (bounded count on Mobile L2 vs Desktop High/Ultra).
 *       2. Mid instanced 3D meshes out to midReach with dithered screen-door handover.
 *       3. Far baked hemi-octahedral impostors via `coniferImpostor.ts` in 1 single draw call.
 *   - Single shared TSL material + single runtime-painted 1024x1024 procedural atlas (res=1).
 *   - Zero physics colliders: sweeping non-collider drivable bristlecone stands & ice-lotus fields.
 *   - Spotless `dispose()` freeing all geometries, textures, impostors, and materials on world exit.
 */
import * as THREE from 'three/webgpu'
import type { System } from '../../../core/Game'
import { resolvedQualityProfile } from '../../../core/quality'
import { applyCurve } from '../../curve'
import { shadowQuality } from '../../sky/skyParams'
import { stationaryHistory } from '../chainSlots'
import {
  bakeImpostors,
  impostorGeometry,
  impostorMaterial,
  type ImpostorAtlas,
  type ImpostorUniforms,
} from '../conifers/coniferImpostor'
import { coniferImpostorFar } from '../conifers/coniferForest'
import type { HeightSampler } from '../sampler'
import { usePlantIrradiance } from '../vegBlend'
import { createGlacialFloraAtlas, type GlacialAtlasResult } from './glacialAtlas'
import { createGlacialFloraMaterial, GLACIAL_FADE } from './glacialMaterial'
import { isGlacialWorld, planGlacialFlora, type PlacedGlacialPlant } from './glacialPlacement'
import { buildGlacialVariants, type BuiltGlacialVariant } from './glacialSpecies'

const CELL = 32
const STRIDE = 8
const HANDOVER_BAND = 20
const SHADOW_BAND = 14
const HIDDEN = new THREE.Matrix4().makeScale(0, 0, 0)
const EMPTY: readonly number[] = []

export interface GlacialFloraView {
  heroReach: number
  heroCount: number
  midReach: number
  band: number
  shadowReach: number
  far: number
  shadows: boolean
}

export interface GlacialFloraStats {
  active: boolean
  total: number
  bristlecones: number
  iceLotuses: number
  hero: number
  mid: number
  midShadow: number
  impostors: number
  triangles: number
  drawCalls: number
  atlasBytes: number
  atlasPaintMs: number
  impostorBakeMs: number
}

export function glacialFloraViewFor(mobile: boolean, shadowLevel: number, drawDistance: number): GlacialFloraView {
  return {
    heroReach: mobile ? 22 : 36,
    heroCount: mobile ? 6 : 14,
    midReach: mobile ? 68 : 135,
    band: HANDOVER_BAND,
    shadowReach: shadowLevel > 0 ? Math.min(mobile ? 56 : 110, 24 + 22 * shadowLevel) : 0,
    shadows: shadowLevel > 0,
    far: coniferImpostorFar(mobile, drawDistance),
  }
}

export class GlacialFlora implements System {
  readonly group = new THREE.Group()
  private rendererFn: (() => THREE.WebGPURenderer | null | undefined) | null = null
  private drawDistance = 1400

  private atlas: GlacialAtlasResult | null = null
  private material: THREE.MeshStandardNodeMaterial | null = null
  private variants: BuiltGlacialVariant[] | null = null
  private impostorAtlas: ImpostorAtlas | null = null
  private impostorMat: THREE.MeshStandardNodeMaterial | null = null
  private impostorMesh: THREE.Mesh | null = null

  private readonly uniforms: ImpostorUniforms = {
    near: { value: 135 },
    band: { value: HANDOVER_BAND },
    worldSize: { value: 0 },
    far: { value: 1800 },
  }

  private placed: PlacedGlacialPlant[] = []
  private data = new Float32Array(0)
  private dist = new Float32Array(0)
  private worldSize = 0
  private cellsPerSide = 1
  private readonly cells = new Map<number, number[]>()

  private heroMeshes: THREE.InstancedMesh[] = []
  private midMeshes: THREE.InstancedMesh[] = []
  private midShadowMeshes: THREE.InstancedMesh[] = []
  private warmList: THREE.InstancedMesh[] = []

  private readonly wanted = new Map<THREE.InstancedMesh, number[]>()
  private readonly slots = new Map<THREE.InstancedMesh, { of: Map<number, number>; free: Set<number> }>()
  private readonly keep = new Set<number>()
  private readonly order: number[] = []
  private readonly frustum = new THREE.Frustum()
  private readonly projScreen = new THREE.Matrix4()
  private readonly m = new THREE.Matrix4()
  private readonly q = new THREE.Quaternion()
  private readonly p = new THREE.Vector3()
  private readonly s = new THREE.Vector3()
  private readonly c = new THREE.Color()
  private readonly sphere = new THREE.Sphere()

  private lastCamX = NaN
  private lastCamY = NaN
  private lastCamZ = NaN
  private lastQx = NaN
  private lastQy = NaN
  private lastQz = NaN
  private lastQw = NaN
  private lastShadow = -1
  private lastMobile: boolean | null = null
  private dirty = true

  readonly stats: GlacialFloraStats = {
    active: false,
    total: 0,
    bristlecones: 0,
    iceLotuses: 0,
    hero: 0,
    mid: 0,
    midShadow: 0,
    impostors: 0,
    triangles: 0,
    drawCalls: 0,
    atlasBytes: 0,
    atlasPaintMs: 0,
    impostorBakeMs: 0,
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
    return this.material
  }

  get atlasResult(): GlacialAtlasResult | null {
    return this.atlas
  }

  get baked(): boolean {
    return !!this.impostorMesh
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
    GLACIAL_FADE.dusk.value = Math.max(0, Math.min(1, 1 - daylight))
  }

  private cellKey(cx: number, cz: number): number {
    const n = this.cellsPerSide
    return (((cz % n) + n) % n) * n + (((cx % n) + n) % n)
  }

  private prepareMaterial(material: THREE.MeshStandardNodeMaterial, mode: 'instance' | 'vertex'): void {
    if (resolvedQualityProfile() === 'mobile') material.userData.leanFog = 'fx'
    usePlantIrradiance(material)
    Object.assign(material, { stationaryPositionHistory: stationaryHistory() })
    if (mode === 'instance') applyCurve(material, 'instance')
    else applyCurve(material)
  }

  private ensureAssets(): void {
    if (!this.atlas) {
      this.atlas = createGlacialFloraAtlas(1)
      this.stats.atlasBytes = this.atlas.bytes
      this.stats.atlasPaintMs = this.atlas.paintMs
    }
    if (!this.variants) {
      this.variants = buildGlacialVariants()
    }
    if (!this.material) {
      const relief = resolvedQualityProfile() === 'mobile' ? 0 : 2.8
      const mat = createGlacialFloraMaterial(this.atlas.texture, { relief, fade: true })
      this.prepareMaterial(mat, 'instance')
      this.material = mat
    }
  }

  /** Free active world instanced meshes and impostors; also free shared GPU assets if leaving Glacial. */
  private clearInstances(releaseSharedAssets: boolean): void {
    for (const list of [this.heroMeshes, this.midMeshes, this.midShadowMeshes, this.warmList]) {
      for (const mesh of list) {
        mesh.removeFromParent()
        mesh.dispose()
      }
      list.length = 0
    }
    if (this.impostorMesh) {
      this.impostorMesh.removeFromParent()
      this.impostorMesh.geometry.dispose()
      this.impostorMesh = null
    }
    this.wanted.clear()
    this.slots.clear()
    this.cells.clear()
    this.placed = []
    this.data = new Float32Array(0)
    this.dist = new Float32Array(0)

    if (releaseSharedAssets) {
      if (this.impostorAtlas) {
        this.impostorAtlas.dispose()
        this.impostorAtlas = null
      }
      if (this.impostorMat) {
        this.impostorMat.dispose()
        this.impostorMat = null
      }
      if (this.variants) {
        for (const v of this.variants) {
          v.hero.dispose()
          v.mid.dispose()
        }
        this.variants = null
      }
      if (this.material) {
        this.material.dispose()
        this.material = null
      }
      if (this.atlas) {
        this.atlas.texture.dispose()
        this.atlas = null
      }
      this.stats.atlasBytes = 0
      this.stats.atlasPaintMs = 0
      this.stats.impostorBakeMs = 0
    }

    this.stats.active = false
    this.stats.total = 0
    this.stats.bristlecones = 0
    this.stats.iceLotuses = 0
    this.stats.hero = 0
    this.stats.mid = 0
    this.stats.midShadow = 0
    this.stats.impostors = 0
    this.stats.triangles = 0
    this.stats.drawCalls = 0
    this.dirty = true
  }

  rebuild(): void {
    const data = this.sampler.data
    if (!isGlacialWorld(data)) {
      this.clearInstances(true)
      return
    }
    this.clearInstances(false)
    this.placed = planGlacialFlora(this.sampler)
    if (!this.placed.length) {
      this.clearInstances(true)
      return
    }

    this.ensureAssets()
    const variants = this.variants!
    const material = this.material!
    this.worldSize = data.size
    this.uniforms.worldSize.value = data.size
    this.cellsPerSide = Math.max(1, Math.round(data.size / CELL))
    const count = this.placed.length
    this.data = new Float32Array(count * STRIDE)
    this.dist = new Float32Array(count)

    const counts = new Array(variants.length).fill(0)
    let bristlecones = 0
    let iceLotuses = 0
    for (let i = 0; i < count; i++) {
      const p = this.placed[i]
      if (p.kind === 'glacial-bristlecone') bristlecones++
      else iceLotuses++
      counts[p.variant]++
      this.data.set([p.x, p.y, p.z, p.yaw, p.girth, p.height, p.tint, p.variant], i * STRIDE)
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

    variants.forEach((v, i) => {
      const n = counts[i]
      const heroCap = Math.min(n, 24)
      const midCap = Math.min(n, 260)
      this.heroMeshes.push(make(v.hero, heroCap, `Glacial ${v.kind} ${i} hero`, true))
      this.midMeshes.push(make(v.mid, midCap, `Glacial ${v.kind} ${i} mid`, false))
      this.midShadowMeshes.push(make(v.mid, midCap, `Glacial ${v.kind} ${i} mid shadow`, true))
    })

    this.group.updateMatrixWorld(true)
    this.stats.active = true
    this.stats.total = count
    this.stats.bristlecones = bristlecones
    this.stats.iceLotuses = iceLotuses
    this.lastCamX = NaN
    this.dirty = true
  }

  /** Bake far hemi-octahedral impostors once behind the loading cover (1 single draw call). */
  bakeImpostorsIfReady(rendererOverride?: THREE.WebGPURenderer): void {
    if (!this.stats.active || this.impostorMesh || !this.variants || !this.atlas) return
    const renderer = rendererOverride ?? this.rendererFn?.()
    if (!renderer) return
    const mobile = resolvedQualityProfile() === 'mobile'
    const frame = mobile ? 64 : 96
    const views: 2 | 3 = mobile ? 2 : 3
    if (!this.impostorAtlas) {
      this.impostorAtlas = bakeImpostors(
        renderer,
        this.variants.map(v => v.mid),
        this.atlas.texture,
        frame,
      )
      this.stats.impostorBakeMs = this.impostorAtlas.bakeMs
    }
    if (!this.impostorMat) {
      this.impostorMat = impostorMaterial(this.impostorAtlas, this.uniforms, views)
      this.impostorMat.name = 'Glacial Flora Impostors (#802)'
      this.prepareMaterial(this.impostorMat, 'vertex')
    }
    const count = this.placed.length
    const geometry = impostorGeometry(count)
    const tree = geometry.getAttribute('tree') as THREE.InstancedBufferAttribute
    const form = geometry.getAttribute('form') as THREE.InstancedBufferAttribute
    for (let i = 0; i < count; i++) {
      const o = i * STRIDE
      const d = this.data
      tree.setXYZW(i, d[o], d[o + 1], d[o + 2], d[o + 3])
      form.setXYZW(i, d[o + 4], d[o + 5], d[o + 7], d[o + 6])
    }
    geometry.instanceCount = count
    const mesh = new THREE.Mesh(geometry, this.impostorMat)
    mesh.name = 'Glacial Flora Impostors (#802)'
    mesh.frustumCulled = false
    mesh.receiveShadow = true
    this.group.add(mesh)
    this.impostorMesh = mesh
    this.stats.impostors = count
    this.dirty = true
  }

  prepareCoveredDraw(): void {
    if (!this.stats.active) return
    this.bakeImpostorsIfReady()
    this.dirty = true
  }

  *precompileMeshes(): Iterable<THREE.Mesh> {
    if (!this.stats.active || !this.variants || !this.material) return
    if (!this.warmList.length) {
      const v = this.variants[0]
      for (const shadow of [true, false]) {
        const mesh = new THREE.InstancedMesh(v.mid, this.material, 1)
        mesh.name = 'Glacial flora warm-up'
        mesh.visible = false
        mesh.frustumCulled = false
        mesh.castShadow = shadow
        mesh.receiveShadow = true
        mesh.setColorAt(0, this.c.setRGB(1, 1, 1))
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
    if (this.impostorMesh) yield this.impostorMesh
  }

  precompileQualityMeshes(): Iterable<THREE.Mesh> {
    return this.precompileMeshes()
  }

  update(): void {
    if (!this.stats.active || !this.variants) return
    if (!this.impostorMesh && this.rendererFn?.()) this.bakeImpostorsIfReady()

    const cam = this.camera.position
    const cq = this.camera.quaternion
    const mobile = resolvedQualityProfile() === 'mobile'
    const shadowLevel = shadowQuality.value
    const moved =
      cam.x !== this.lastCamX ||
      cam.y !== this.lastCamY ||
      cam.z !== this.lastCamZ ||
      cq.x !== this.lastQx ||
      cq.y !== this.lastQy ||
      cq.z !== this.lastQz ||
      cq.w !== this.lastQw ||
      shadowLevel !== this.lastShadow ||
      mobile !== this.lastMobile

    if (!this.dirty && !moved) return
    this.dirty = false
    this.lastCamX = cam.x
    this.lastCamY = cam.y
    this.lastCamZ = cam.z
    this.lastQx = cq.x
    this.lastQy = cq.y
    this.lastQz = cq.z
    this.lastQw = cq.w
    this.lastShadow = shadowLevel
    this.lastMobile = mobile

    const view = glacialFloraViewFor(mobile, shadowLevel, this.drawDistance)
    const size = this.worldSize
    const half = size / 2
    const midReach = this.impostorMesh ? view.midReach : Math.min(view.far, 240)

    this.uniforms.near.value = midReach
    this.uniforms.band.value = view.band
    this.uniforms.far.value = view.far
    GLACIAL_FADE.near.value = this.impostorMesh ? midReach : 1e9
    GLACIAL_FADE.band.value = view.band
    const reach = midReach + view.band
    const shadowReach = Math.min(view.shadowReach, reach)
    GLACIAL_FADE.eye.value.copy(cam)
    GLACIAL_FADE.shadowFar.value = view.shadows ? shadowReach : 1e9
    GLACIAL_FADE.shadowBand.value = Math.max(4, Math.min(SHADOW_BAND, shadowReach * 0.3))

    const proj0 = this.camera.projectionMatrix.elements[0]
    const hasFrustum =
      (this.camera as THREE.PerspectiveCamera).isPerspectiveCamera === true && Math.abs(proj0) > 1e-6
    let frustum: THREE.Frustum | null = null
    if (hasFrustum) {
      this.camera.updateMatrixWorld()
      this.projScreen.multiplyMatrices(this.camera.projectionMatrix, this.camera.matrixWorldInverse)
      this.frustum.setFromProjectionMatrix(this.projScreen)
      frustum = this.frustum
    }

    const span = Math.ceil(reach / CELL)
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

    for (const list of this.wanted.values()) list.length = 0
    const stats = this.stats
    stats.hero = 0
    stats.mid = 0
    stats.midShadow = 0
    stats.triangles = 0
    stats.drawCalls = this.impostorMesh ? 1 : 0

    for (const i of order) {
      const o = i * STRIDE
      const variant = d[o + 7]
      const dist = this.dist[i]
      if (stats.hero < view.heroCount && dist <= view.heroReach) {
        const mesh = this.heroMeshes[variant]
        let list = this.wanted.get(mesh)
        if (!list) this.wanted.set(mesh, (list = []))
        list.push(i)
        stats.hero++
      } else {
        const shadow = view.shadows && dist - variants[variant].radius * Math.max(d[o + 4], d[o + 5]) < shadowReach
        const mesh = shadow ? this.midShadowMeshes[variant] : this.midMeshes[variant]
        if (shadow) stats.midShadow++
        else stats.mid++
        let list = this.wanted.get(mesh)
        if (!list) this.wanted.set(mesh, (list = []))
        list.push(i)
      }
    }

    for (const group of [this.heroMeshes, this.midMeshes, this.midShadowMeshes]) {
      for (const mesh of group) {
        const want = this.wanted.get(mesh) ?? EMPTY
        let slots = this.slots.get(mesh)
        if (!slots) this.slots.set(mesh, (slots = { of: new Map(), free: new Set() }))
        const keep = this.keep
        keep.clear()
        for (const i of want) keep.add(i)
        let dirty = false
        for (const [plant, slot] of slots.of) {
          if (keep.has(plant)) continue
          slots.of.delete(plant)
          slots.free.add(slot)
          mesh.setMatrixAt(slot, HIDDEN)
          dirty = true
        }
        for (const i of want) {
          let slot = slots.of.get(i)
          if (slot === undefined) {
            const reuse = slots.free.values().next()
            if (!reuse.done) {
              slot = reuse.value
              slots.free.delete(slot)
            } else if (mesh.count < mesh.instanceMatrix.count) {
              slot = mesh.count++
            } else {
              continue
            }
            slots.of.set(i, slot)
            const t = d[i * STRIDE + 6]
            mesh.setColorAt(slot, this.c.setRGB(t, t * 0.99, t))
          }
          const o = i * STRIDE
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
          dirty = true
        }
        while (mesh.count > 0 && slots.free.has(mesh.count - 1)) slots.free.delete(--mesh.count)
        const idxCount = mesh.geometry.index ? mesh.geometry.index.count : 0
        stats.triangles += Math.round((want.length * idxCount) / 3)
        mesh.visible = mesh.count > 0
        if (mesh.visible) stats.drawCalls++
        if (!dirty || !mesh.count) continue
        mesh.instanceMatrix.clearUpdateRanges()
        mesh.instanceMatrix.addUpdateRange(0, mesh.count * 16)
        mesh.instanceMatrix.needsUpdate = true
        mesh.instanceColor!.clearUpdateRanges()
        mesh.instanceColor!.addUpdateRange(0, mesh.count * 3)
        mesh.instanceColor!.needsUpdate = true
      }
    }
  }

  dispose(): void {
    this.clearInstances(true)
    this.group.removeFromParent()
  }
}
