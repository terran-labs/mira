/**
 * Live Tropic (`archipelago`) procedural vegetation system (#802).
 *
 * Completely isolated under `src/world/terrain/tropicFlora/` with lazy Tropic-only activation:
 *  - Zero GPU work, atlas painting, geometry building, or impostor baking on Lobby or non-Tropic worlds.
 *  - Shares 1 runtime-painted 1024x1024 RGBA8 botanical atlas (5.33 MiB incl. mips) across all 5
 *    approved Tropic species (`giant-tree-fern`, `cretaceous-palm`, `tropic-lilypad`,
 *    `tropic-lotus-natural`, `tropic-lotus-fantasy`).
 *  - Land canopy uses Mira's 3-tier continuous LOD: Hero 3D close, Mid instanced 3D mid-range, and
 *    Far baked 8x8 hemi-octahedral impostors (`coniferImpostor.ts`) in 1 single draw call with
 *    matched screen-door dither handover.
 *  - Floating lagoon flora uses 2-tier Hero/Mid instanced LOD seated dynamically on `seaLevel()`
 *    with gentle wave bobbing.
 *  - 100% non-collider drive-through island groves and skim-through turquoise lagoon gardens.
 *  - Clean `dispose()` frees every geometry, material, InstancedMesh, atlas texture, and impostor atlas.
 */
import * as THREE from 'three/webgpu'
import { ARCHIPELAGO_LOOK } from '../../../../shared/water/surfBreaks'
import type { System } from '../../../core/Game'
import { qualityBudget, resolvedQualityProfile } from '../../../core/quality'
import { shadowQuality } from '../../sky/skyParams'
import { applyCurve } from '../../curve'
import { seaLevel } from '../../seaLevel'
import { stationaryHistory } from '../chainSlots'
import {
  bakeImpostors,
  impostorGeometry,
  impostorMaterial,
  type ImpostorAtlas,
  type ImpostorUniforms,
} from '../conifers/coniferImpostor'
import { HeightSampler } from '../sampler'
import { worldSeaKind } from '../settings'
import { waterSeaFrozen } from '../../water/params'
import { usePlantIrradiance } from '../vegBlend'
import {
  TROPIC_CANOPY_VARIANTS,
  TROPIC_LAGOON_VARIANTS,
  buildTropicFloraLayout,
  type TropicFloraLayout,
} from './tropicLayout'
import {
  TROPIC_UNIFORMS,
  createTropicAtlasTexture,
  createTropicLagoonMaterial,
  createTropicLandMaterial,
  type TropicAtlasHandle,
} from './tropicMaterial'
import { triangleCount } from './tropicMeshBuilder'
import {
  buildCretaceousPalm,
  buildGiantTreeFern,
  buildTropicLilyPad,
  buildTropicLotus,
} from './tropicSpecies'

interface VariantPair {
  hero: THREE.BufferGeometry
  mid: THREE.BufferGeometry
  radius: number
  centerY: number
  heroTris: number
  midTris: number
}

const CELL = 32
const HIDDEN = new THREE.Matrix4().makeScale(0, 0, 0)
const EMPTY: readonly number[] = []
const HANDOVER_BAND = 20
const SHADOW_BAND = 14

export interface TropicFloraStats {
  active: boolean
  canopyPlanted: number
  lagoonPlanted: number
  coveCount: number
  openCorridorShare: number
  activeHeroTrees: number
  activeMidTrees: number
  activeMidShadowTrees: number
  impostorTrees: number
  activeHeroLagoon: number
  activeMidLagoon: number
  activeTriangles: number
  drawCalls: number
  atlasBytes: number
  atlasPaintMs: number
  impostorBaked: boolean
  impostorBakeMs: number
}

function measureBounds(geo: THREE.BufferGeometry): { radius: number; centerY: number } {
  geo.computeBoundingBox()
  const b = geo.boundingBox!
  const centerY = (b.min.y + b.max.y) * 0.5
  const radius = Math.hypot(
    Math.max(-b.min.x, b.max.x, -b.min.z, b.max.z),
    (b.max.y - b.min.y) * 0.5,
  )
  return { radius, centerY }
}

/**
 * Isolated Tropic procedural vegetation `System` registered in `ProceduralTerrain`.
 */
export class TropicFlora implements System {
  readonly group = new THREE.Group()
  private atlas?: TropicAtlasHandle
  private landMaterial?: THREE.MeshStandardNodeMaterial
  private lagoonMaterial?: THREE.MeshStandardNodeMaterial
  private materialMobile = false
  private canopyVariants?: VariantPair[]
  private lagoonVariants?: VariantPair[]

  private layout: TropicFloraLayout = { canopy: [], lagoon: [], coveCount: 0, openCorridorShare: 1 }
  private canopyCells = new Map<number, number[]>()
  private lagoonCells = new Map<number, number[]>()
  private cellsPerSide = 1
  private worldSize = 0
  private seaY = 0
  private drawDistance = 1600

  // Land canopy instanced meshes (Hero, Mid non-shadow, Mid shadow-casting) + 1 far Impostor draw
  private heroTrees: THREE.InstancedMesh[] = []
  private midTrees: THREE.InstancedMesh[] = []
  private midShadowTrees: THREE.InstancedMesh[] = []
  private impostorMesh?: THREE.Mesh
  private impostorAtlas?: ImpostorAtlas
  private impostorMaterial?: THREE.MeshStandardNodeMaterial
  private impostorUniforms: ImpostorUniforms = {
    near: { value: 155 },
    band: { value: HANDOVER_BAND },
    worldSize: { value: 0 },
    far: { value: 1600 },
  }

  // Lagoon instanced meshes (Hero, Mid)
  private heroLagoon: THREE.InstancedMesh[] = []
  private midLagoon: THREE.InstancedMesh[] = []

  // Warm-up meshes yielded during covered entry to prevent runtime shader stalls
  private warmMeshes: THREE.InstancedMesh[] = []

  // Per-mesh slot retention so temporal AA motion vectors never jump between trees
  private readonly wanted = new Map<THREE.InstancedMesh, number[]>()
  private readonly slots = new Map<THREE.InstancedMesh, { of: Map<number, number>; free: Set<number> }>()
  private readonly keep = new Set<number>()
  private readonly order: number[] = []
  private distScratch = new Float32Array(0)
  private readonly frustum = new THREE.Frustum()
  private readonly projScreen = new THREE.Matrix4()
  private readonly m = new THREE.Matrix4()
  private readonly q = new THREE.Quaternion()
  private readonly p = new THREE.Vector3()
  private readonly s = new THREE.Vector3()
  private readonly c = new THREE.Color()
  private readonly sphere = new THREE.Sphere()

  private elapsed = 0
  private lastCamX = Number.NaN
  private lastCamY = Number.NaN
  private lastCamZ = Number.NaN
  private lastCamQx = Number.NaN
  private lastCamQy = Number.NaN
  private lastCamQz = Number.NaN
  private lastCamQw = Number.NaN
  private cullDirty = true
  private disposed = false

  private stats: TropicFloraStats = {
    active: false,
    canopyPlanted: 0,
    lagoonPlanted: 0,
    coveCount: 0,
    openCorridorShare: 1,
    activeHeroTrees: 0,
    activeMidTrees: 0,
    activeMidShadowTrees: 0,
    impostorTrees: 0,
    activeHeroLagoon: 0,
    activeMidLagoon: 0,
    activeTriangles: 0,
    drawCalls: 0,
    atlasBytes: 0,
    atlasPaintMs: 0,
    impostorBaked: false,
    impostorBakeMs: 0,
  }

  constructor(
    private readonly scene: THREE.Scene,
    private readonly ground: HeightSampler,
    private readonly camera: THREE.Camera,
    private readonly getRenderer?: () => THREE.WebGPURenderer | undefined,
  ) {
    this.group.name = 'tropic-flora'
    this.group.matrixAutoUpdate = false
    this.group.updateMatrixWorld(true)
    this.scene.add(this.group)
    this.rebuild()
  }

  private isTropicActive(): boolean {
    const data = this.ground.data
    return (
      Math.round(data.settings.look) === ARCHIPELAGO_LOOK &&
      data.settings.dry <= 0 &&
      worldSeaKind.value === 1 &&
      !waterSeaFrozen.value
    )
  }

  private cellKey(cx: number, cz: number): number {
    const n = this.cellsPerSide
    return (((cz % n) + n) % n) * n + (((cx % n) + n) % n)
  }

  private ensureAssets(): void {
    const mobile = resolvedQualityProfile() === 'mobile'
    if (!this.atlas) {
      this.atlas = createTropicAtlasTexture(1)
    }
    if (!this.canopyVariants) {
      this.canopyVariants = TROPIC_CANOPY_VARIANTS.map(def => {
        const hero =
          def.kind === 'giant-tree-fern'
            ? buildGiantTreeFern(def.seed, 'hero', def.height)
            : buildCretaceousPalm(def.seed, 'hero', def.height)
        const mid =
          def.kind === 'giant-tree-fern'
            ? buildGiantTreeFern(def.seed, 'mid', def.height)
            : buildCretaceousPalm(def.seed, 'mid', def.height)
        const b = measureBounds(hero)
        return {
          hero,
          mid,
          radius: b.radius,
          centerY: b.centerY,
          heroTris: Math.round(triangleCount(hero)),
          midTris: Math.round(triangleCount(mid)),
        }
      })
    }
    if (!this.lagoonVariants) {
      this.lagoonVariants = TROPIC_LAGOON_VARIANTS.map(def => {
        const hero =
          def.kind === 'tropic-lilypad'
            ? buildTropicLilyPad(def.seed, def.diameter, 'hero')
            : buildTropicLotus(def.seed, def.kind === 'tropic-lotus-fantasy' ? 'fantasy' : 'natural', 'hero')
        const mid =
          def.kind === 'tropic-lilypad'
            ? buildTropicLilyPad(def.seed, def.diameter, 'mid')
            : buildTropicLotus(def.seed, def.kind === 'tropic-lotus-fantasy' ? 'fantasy' : 'natural', 'mid')
        const b = measureBounds(hero)
        return {
          hero,
          mid,
          radius: b.radius,
          centerY: b.centerY,
          heroTris: Math.round(triangleCount(hero)),
          midTris: Math.round(triangleCount(mid)),
        }
      })
    }
    if (!this.landMaterial || this.materialMobile !== mobile) {
      this.landMaterial?.dispose()
      this.lagoonMaterial?.dispose()
      this.landMaterial = createTropicLandMaterial(this.atlas.texture, mobile)
      this.lagoonMaterial = createTropicLagoonMaterial(this.atlas.texture, mobile)
      this.materialMobile = mobile
    }
  }

  private clearInstances(): void {
    for (const list of [this.heroTrees, this.midTrees, this.midShadowTrees, this.heroLagoon, this.midLagoon, this.warmMeshes]) {
      for (const mesh of list) {
        mesh.removeFromParent()
        mesh.dispose()
      }
      list.length = 0
    }
    if (this.impostorMesh) {
      this.impostorMesh.removeFromParent()
      this.impostorMesh.geometry.dispose()
      this.impostorMesh = undefined
    }
    this.wanted.clear()
    this.slots.clear()
    this.canopyCells.clear()
    this.lagoonCells.clear()
  }

  private disposeGpuAssets(): void {
    if (this.impostorAtlas) {
      this.impostorAtlas.dispose()
      this.impostorAtlas = undefined
    }
    if (this.impostorMaterial) {
      this.impostorMaterial.dispose()
      this.impostorMaterial = undefined
    }
    if (this.canopyVariants) {
      for (const v of this.canopyVariants) {
        v.hero.dispose()
        v.mid.dispose()
      }
      this.canopyVariants = undefined
    }
    if (this.lagoonVariants) {
      for (const v of this.lagoonVariants) {
        v.hero.dispose()
        v.mid.dispose()
      }
      this.lagoonVariants = undefined
    }
    this.landMaterial?.dispose()
    this.landMaterial = undefined
    this.lagoonMaterial?.dispose()
    this.lagoonMaterial = undefined
    if (this.atlas) {
      this.atlas.texture.dispose()
      this.atlas = undefined
    }
  }

  private makeInstanced(
    geo: THREE.BufferGeometry,
    mat: THREE.Material,
    capacity: number,
    name: string,
    castShadow: boolean,
    receiveShadow: boolean,
  ): THREE.InstancedMesh {
    const mesh = new THREE.InstancedMesh(geo, mat, Math.max(1, capacity))
    mesh.name = name
    mesh.count = 0
    mesh.visible = false
    mesh.frustumCulled = false
    mesh.castShadow = castShadow
    mesh.receiveShadow = receiveShadow
    mesh.instanceMatrix.setUsage(THREE.StreamDrawUsage)
    mesh.setColorAt(0, this.c.setRGB(1, 1, 1))
    mesh.instanceColor!.setUsage(THREE.StreamDrawUsage)
    this.group.add(mesh)
    return mesh
  }

  rebuild(): void {
    this.clearInstances()
    if (!this.isTropicActive()) {
      // Lazy Tropic-only guarantee: free all GPU assets whenever leaving Tropic for Lobby or another biome
      this.disposeGpuAssets()
      this.layout = { canopy: [], lagoon: [], coveCount: 0, openCorridorShare: 1 }
      this.stats = {
        active: false,
        canopyPlanted: 0,
        lagoonPlanted: 0,
        coveCount: 0,
        openCorridorShare: 1,
        activeHeroTrees: 0,
        activeMidTrees: 0,
        activeMidShadowTrees: 0,
        impostorTrees: 0,
        activeHeroLagoon: 0,
        activeMidLagoon: 0,
        activeTriangles: 0,
        drawCalls: 0,
        atlasBytes: 0,
        atlasPaintMs: 0,
        impostorBaked: false,
        impostorBakeMs: 0,
      }
      return
    }

    this.ensureAssets()
    const data = this.ground.data
    const sea = Number.isFinite(seaLevel()) ? seaLevel() : 0
    this.seaY = sea
    this.worldSize = data.size
    this.cellsPerSide = Math.max(1, Math.round(this.worldSize / CELL))
    this.impostorUniforms.worldSize.value = this.worldSize

    this.layout = buildTropicFloraLayout(data, sea, worldSeaKind.value as number, !!waterSeaFrozen.value)
    const { canopy, lagoon } = this.layout
    this.distScratch = new Float32Array(Math.max(canopy.length, lagoon.length, 1))

    const half = this.worldSize * 0.5
    const canopyCounts = new Array<number>(TROPIC_CANOPY_VARIANTS.length).fill(0)
    for (let i = 0; i < canopy.length; i++) {
      const site = canopy[i]
      canopyCounts[site.variant]++
      const key = this.cellKey(Math.floor((site.x + half) / CELL), Math.floor((site.z + half) / CELL))
      let list = this.canopyCells.get(key)
      if (!list) this.canopyCells.set(key, (list = []))
      list.push(i)
    }

    const lagoonCounts = new Array<number>(TROPIC_LAGOON_VARIANTS.length).fill(0)
    for (let i = 0; i < lagoon.length; i++) {
      const site = lagoon[i]
      lagoonCounts[site.variant]++
      const key = this.cellKey(Math.floor((site.x + half) / CELL), Math.floor((site.z + half) / CELL))
      let list = this.lagoonCells.get(key)
      if (!list) this.lagoonCells.set(key, (list = []))
      list.push(i)
    }

    const mobile = resolvedQualityProfile() === 'mobile'
    this.canopyVariants!.forEach((v, idx) => {
      const cap = canopyCounts[idx]
      this.heroTrees.push(
        this.makeInstanced(v.hero, this.landMaterial!, Math.min(cap, 32), `tropic-canopy-hero-${idx}`, !mobile, true),
      )
      this.midTrees.push(
        this.makeInstanced(v.mid, this.landMaterial!, cap, `tropic-canopy-mid-${idx}`, false, true),
      )
      this.midShadowTrees.push(
        this.makeInstanced(v.mid, this.landMaterial!, Math.min(cap, 96), `tropic-canopy-mid-shadow-${idx}`, !mobile, true),
      )
    })

    this.lagoonVariants!.forEach((v, idx) => {
      const cap = lagoonCounts[idx]
      this.heroLagoon.push(
        this.makeInstanced(v.hero, this.lagoonMaterial!, Math.min(cap, 48), `tropic-lagoon-hero-${idx}`, false, true),
      )
      this.midLagoon.push(
        this.makeInstanced(v.mid, this.lagoonMaterial!, cap, `tropic-lagoon-mid-${idx}`, false, true),
      )
    })

    this.stats.active = true
    this.stats.canopyPlanted = canopy.length
    this.stats.lagoonPlanted = lagoon.length
    this.stats.coveCount = this.layout.coveCount
    this.stats.openCorridorShare = this.layout.openCorridorShare
    this.stats.atlasBytes = this.atlas!.bytes
    this.stats.atlasPaintMs = Math.round(this.atlas!.paintMs)
    this.cullDirty = true
    this.update(0)
  }

  /** Bake hemi-octahedral far impostors for the 4 Tropic tree variants behind the entry cover. */
  bakeImpostorsIfReady(): void {
    if (!this.stats.active || this.impostorMesh || !this.layout.canopy.length) return
    const renderer = this.getRenderer?.()
    if (!renderer || !this.atlas || !this.canopyVariants) return
    // Guard against stub/headless test renderers without a live WebGPU backend
    if (typeof renderer.render !== 'function' || typeof renderer.getRenderTarget !== 'function') return

    const mobile = resolvedQualityProfile() === 'mobile'
    const frame = mobile ? 64 : 80
    const views: 2 | 3 = mobile ? 2 : 3
    if (!this.impostorAtlas) {
      this.impostorAtlas = bakeImpostors(
        renderer,
        this.canopyVariants.map(v => v.mid),
        this.atlas.texture,
        frame,
      )
    }
    if (!this.impostorMaterial) {
      const mat = impostorMaterial(this.impostorAtlas, this.impostorUniforms, views)
      mat.name = 'Tropic canopy impostors'
      if (mobile) mat.userData.leanFog = 'fx'
      usePlantIrradiance(mat)
      Object.assign(mat, { stationaryPositionHistory: stationaryHistory() })
      applyCurve(mat)
      this.impostorMaterial = mat
    }

    const canopy = this.layout.canopy
    const geo = impostorGeometry(canopy.length)
    const treeAttr = geo.getAttribute('tree') as THREE.InstancedBufferAttribute
    const formAttr = geo.getAttribute('form') as THREE.InstancedBufferAttribute
    for (let i = 0; i < canopy.length; i++) {
      const s = canopy[i]
      treeAttr.setXYZW(i, s.x, s.y, s.z, s.yaw)
      formAttr.setXYZW(i, s.scale, s.scale, s.variant, s.tint)
    }
    geo.instanceCount = canopy.length
    this.impostorMesh = new THREE.Mesh(geo, this.impostorMaterial)
    this.impostorMesh.name = 'tropic-canopy-impostors'
    this.impostorMesh.frustumCulled = false
    this.impostorMesh.receiveShadow = true
    this.group.add(this.impostorMesh)

    this.stats.impostorBaked = true
    this.stats.impostorBakeMs = Math.round(this.impostorAtlas.bakeMs)
    this.stats.impostorTrees = canopy.length
    this.cullDirty = true
  }

  prepareCoveredDraw(): void {
    if (!this.stats.active) return
    this.bakeImpostorsIfReady()
    this.cullDirty = true
  }

  *precompileMeshes(): Iterable<THREE.Mesh> {
    if (!this.stats.active || !this.canopyVariants || !this.lagoonVariants || !this.landMaterial || !this.lagoonMaterial) return
    if (!this.warmMeshes.length) {
      const landGeo = this.canopyVariants[0].mid
      const lagoonGeo = this.lagoonVariants[0].mid
      const specs: readonly [THREE.BufferGeometry, THREE.Material, boolean, string][] = [
        [landGeo, this.landMaterial, true, 'tropic-warm-land-shadow'],
        [landGeo, this.landMaterial, false, 'tropic-warm-land'],
        [lagoonGeo, this.lagoonMaterial, false, 'tropic-warm-lagoon'],
      ]
      for (const [g, mat, shadow, name] of specs) {
        const mesh = new THREE.InstancedMesh(g, mat, 1)
        mesh.name = name
        mesh.visible = false
        mesh.frustumCulled = false
        mesh.castShadow = shadow
        mesh.receiveShadow = true
        mesh.setColorAt(0, this.c.setRGB(1, 1, 1))
        this.group.add(mesh)
        this.warmMeshes.push(mesh)
      }
    }
    for (const mesh of this.warmMeshes) {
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

  setDrawDistance(far: number): void {
    if (Number.isFinite(far) && far > 0 && far !== this.drawDistance) {
      this.drawDistance = far
      this.cullDirty = true
    }
  }

  syncSeaLevel(): void {
    const sea = Number.isFinite(seaLevel()) ? seaLevel() : 0
    if (Math.abs(sea - this.seaY) > 0.01) {
      this.seaY = sea
      this.cullDirty = true
    }
  }

  getStats(): Readonly<TropicFloraStats> {
    return this.stats
  }

  getLayout(): Readonly<TropicFloraLayout> {
    return this.layout
  }

  update(dt: number): void {
    if (this.disposed || !this.stats.active) return
    this.elapsed += Math.min(0.1, Math.max(0, dt))
    TROPIC_UNIFORMS.time.value = this.elapsed

    // Lazy bake if we entered directly without a covered draw pass
    if (!this.impostorMesh && this.layout.canopy.length > 0) this.bakeImpostorsIfReady()

    const cam = this.camera.position
    const cq = this.camera.quaternion
    const moved =
      this.cullDirty ||
      Math.hypot(cam.x - this.lastCamX, cam.y - this.lastCamY, cam.z - this.lastCamZ) > 0.35 ||
      Math.abs(cq.x - this.lastCamQx) + Math.abs(cq.y - this.lastCamQy) + Math.abs(cq.z - this.lastCamQz) + Math.abs(cq.w - this.lastCamQw) > 0.01
    if (!moved) return

    this.cullDirty = false
    this.lastCamX = cam.x
    this.lastCamY = cam.y
    this.lastCamZ = cam.z
    this.lastCamQx = cq.x
    this.lastCamQy = cq.y
    this.lastCamQz = cq.z
    this.lastCamQw = cq.w

    const profile = resolvedQualityProfile()
    const mobile = profile === 'mobile'
    const detail = Math.max(0.35, Math.min(1, qualityBudget(profile).detail))
    const shadowsOn = shadowQuality.value > 0 && !mobile

    // Desktop vs Phone Medium (L2) continuous LOD reaches
    const heroReach = (mobile ? 28 : 50) * detail
    const heroCap = mobile ? 8 : Math.round(22 * detail)
    const midReach = Math.min(this.drawDistance, (mobile ? 88 : 155) * detail)
    const impostorFar = Math.min(this.drawDistance, mobile ? 1100 : 1600)
    const shadowReach = shadowsOn ? Math.min(midReach, 36 + 24 * shadowQuality.value) : 0
    const lagoonHeroReach = (mobile ? 32 : 56) * detail
    const lagoonFar = Math.min(this.drawDistance, (mobile ? 145 : 240) * detail)

    const effectiveMidReach = this.impostorMesh ? midReach : Math.min(this.drawDistance, 320 * detail)
    this.impostorUniforms.near.value = effectiveMidReach
    this.impostorUniforms.band.value = HANDOVER_BAND
    this.impostorUniforms.far.value = impostorFar

    TROPIC_UNIFORMS.near.value = this.impostorMesh ? effectiveMidReach : 1e9
    TROPIC_UNIFORMS.band.value = HANDOVER_BAND
    TROPIC_UNIFORMS.eye.value.copy(cam)
    TROPIC_UNIFORMS.shadowFar.value = shadowsOn ? shadowReach : 1e9
    TROPIC_UNIFORMS.shadowBand.value = SHADOW_BAND
    TROPIC_UNIFORMS.lagoonFar.value = lagoonFar
    TROPIC_UNIFORMS.lagoonBand.value = Math.min(32, lagoonFar * 0.16)

    // Compute camera frustum safely (handles unit tests where camera matrices may be identity)
    this.camera.updateMatrixWorld()
    this.projScreen.multiplyMatrices(this.camera.projectionMatrix, this.camera.matrixWorldInverse)
    const hasFrustum = Number.isFinite(this.projScreen.elements[0]) && this.projScreen.elements[0] !== 0
    if (hasFrustum) this.frustum.setFromProjectionMatrix(this.projScreen)

    for (const list of this.wanted.values()) list.length = 0

    // 1. Update Land Canopy (Hero + Mid + MidShadow)
    const size = this.worldSize
    const half = size * 0.5
    const cx = Math.floor((cam.x + half) / CELL)
    const cz = Math.floor((cam.z + half) / CELL)
    const canopyReach = effectiveMidReach + HANDOVER_BAND
    const span = Math.ceil(canopyReach / CELL)
    const order = this.order
    order.length = 0

    const canopy = this.layout.canopy
    const visitCanopy = (list: number[]) => {
      for (let k = 0; k < list.length; k++) {
        const i = list[k]
        const s = canopy[i]
        let dx = s.x - cam.x
        let dz = s.z - cam.z
        if (size > 0) {
          dx -= size * Math.round(dx / size)
          dz -= size * Math.round(dz / size)
        }
        const v = this.canopyVariants![s.variant]
        const cy = s.y + v.centerY * s.scale - cam.y
        const d = Math.hypot(dx, cy, dz)
        if (d > canopyReach + v.radius * s.scale) continue
        if (hasFrustum) {
          this.sphere.center.set(cam.x + dx, cam.y + cy, cam.z + dz)
          this.sphere.radius = v.radius * s.scale
          if (!this.frustum.intersectsSphere(this.sphere)) continue
        }
        this.distScratch[i] = d
        order.push(i)
      }
    }

    if (span * 2 + 1 >= this.cellsPerSide) {
      for (const list of this.canopyCells.values()) visitCanopy(list)
    } else {
      for (let z = -span; z <= span; z++) {
        for (let x = -span; x <= span; x++) {
          const list = this.canopyCells.get(this.cellKey(cx + x, cz + z))
          if (list) visitCanopy(list)
        }
      }
    }

    order.sort((a, b) => this.distScratch[a] - this.distScratch[b])

    let activeHeroTrees = 0
    let activeMidTrees = 0
    let activeMidShadowTrees = 0
    let activeTriangles = 0

    for (let k = 0; k < order.length; k++) {
      const i = order[k]
      const s = canopy[i]
      const d = this.distScratch[i]
      const v = this.canopyVariants![s.variant]
      let mesh: THREE.InstancedMesh
      if (activeHeroTrees < heroCap && d <= heroReach) {
        mesh = this.heroTrees[s.variant]
        activeHeroTrees++
        activeTriangles += v.heroTris
      } else if (shadowsOn && d - v.radius * s.scale < shadowReach) {
        mesh = this.midShadowTrees[s.variant]
        activeMidShadowTrees++
        activeTriangles += v.midTris
      } else {
        mesh = this.midTrees[s.variant]
        activeMidTrees++
        activeTriangles += v.midTris
      }
      let list = this.wanted.get(mesh)
      if (!list) this.wanted.set(mesh, (list = []))
      list.push(i)
    }

    // 2. Update Floating Lagoon Flora (Hero + Mid seated at seaY + 0.018)
    const lagoon = this.layout.lagoon
    const lagSpan = Math.ceil((lagoonFar + 6) / CELL)
    const lagOrder: number[] = []
    const waterY = this.seaY + 0.018

    const visitLagoon = (list: number[]) => {
      for (let k = 0; k < list.length; k++) {
        const i = list[k]
        const s = lagoon[i]
        let dx = s.x - cam.x
        let dz = s.z - cam.z
        if (size > 0) {
          dx -= size * Math.round(dx / size)
          dz -= size * Math.round(dz / size)
        }
        const v = this.lagoonVariants![s.variant]
        const cy = waterY + v.centerY * s.scale - cam.y
        const d = Math.hypot(dx, cy, dz)
        if (d > lagoonFar + v.radius * s.scale) continue
        if (hasFrustum) {
          this.sphere.center.set(cam.x + dx, cam.y + cy, cam.z + dz)
          this.sphere.radius = v.radius * s.scale + 0.5
          if (!this.frustum.intersectsSphere(this.sphere)) continue
        }
        this.distScratch[i] = d
        lagOrder.push(i)
      }
    }

    if (lagSpan * 2 + 1 >= this.cellsPerSide) {
      for (const list of this.lagoonCells.values()) visitLagoon(list)
    } else {
      for (let z = -lagSpan; z <= lagSpan; z++) {
        for (let x = -lagSpan; x <= lagSpan; x++) {
          const list = this.lagoonCells.get(this.cellKey(cx + x, cz + z))
          if (list) visitLagoon(list)
        }
      }
    }

    let activeHeroLagoon = 0
    let activeMidLagoon = 0
    for (let k = 0; k < lagOrder.length; k++) {
      const i = lagOrder[k]
      const s = lagoon[i]
      const d = this.distScratch[i]
      const v = this.lagoonVariants![s.variant]
      const isHero = d <= lagoonHeroReach
      const mesh = isHero ? this.heroLagoon[s.variant] : this.midLagoon[s.variant]
      if (isHero) {
        activeHeroLagoon++
        activeTriangles += v.heroTris
      } else {
        activeMidLagoon++
        activeTriangles += v.midTris
      }
      let list = this.wanted.get(mesh)
      if (!list) this.wanted.set(mesh, (list = []))
      list.push(i)
    }

    // 3. Flush retained instance slots with ranged StreamDrawUsage updates
    let drawCalls = this.impostorMesh ? 1 : 0
    const flushBatch = (
      meshes: readonly THREE.InstancedMesh[],
      isLagoon: boolean,
    ) => {
      for (const mesh of meshes) {
        const want = this.wanted.get(mesh) ?? EMPTY
        let slotState = this.slots.get(mesh)
        if (!slotState) this.slots.set(mesh, (slotState = { of: new Map(), free: new Set() }))
        this.keep.clear()
        for (let k = 0; k < want.length; k++) this.keep.add(want[k])

        let dirty = false
        for (const [idx, slot] of slotState.of) {
          if (this.keep.has(idx)) continue
          slotState.of.delete(idx)
          slotState.free.add(slot)
          mesh.setMatrixAt(slot, HIDDEN)
          dirty = true
        }

        for (let k = 0; k < want.length; k++) {
          const idx = want[k]
          let slot = slotState.of.get(idx)
          if (slot === undefined) {
            const reuse = slotState.free.values().next()
            if (!reuse.done) {
              slot = reuse.value
              slotState.free.delete(slot)
            } else if (mesh.count < mesh.instanceMatrix.count) {
              slot = mesh.count++
            } else continue
            slotState.of.set(idx, slot)
            const tint = isLagoon ? lagoon[idx].tint : canopy[idx].tint
            mesh.setColorAt(slot, this.c.setRGB(tint, tint * 0.99, tint * 0.96))
          }
          const xRaw = isLagoon ? lagoon[idx].x : canopy[idx].x
          const zRaw = isLagoon ? lagoon[idx].z : canopy[idx].z
          const yPos = isLagoon ? waterY : canopy[idx].y
          const yaw = (isLagoon ? lagoon[idx].yaw : canopy[idx].yaw) * 0.5
          const sc = isLagoon ? lagoon[idx].scale : canopy[idx].scale
          let wx = xRaw
          let wz = zRaw
          if (size > 0) {
            wx -= size * Math.round((wx - cam.x) / size)
            wz -= size * Math.round((wz - cam.z) / size)
          }
          this.q.set(0, Math.sin(yaw), 0, Math.cos(yaw))
          this.m.compose(this.p.set(wx, yPos, wz), this.q, this.s.setScalar(sc))
          mesh.setMatrixAt(slot, this.m)
          dirty = true
        }

        while (mesh.count > 0 && slotState.free.has(mesh.count - 1)) slotState.free.delete(--mesh.count)
        mesh.visible = mesh.count > 0
        if (mesh.visible) drawCalls++
        if (!dirty || !mesh.count) continue
        mesh.instanceMatrix.clearUpdateRanges()
        mesh.instanceMatrix.addUpdateRange(0, mesh.count * 16)
        mesh.instanceMatrix.needsUpdate = true
        mesh.instanceColor!.clearUpdateRanges()
        mesh.instanceColor!.addUpdateRange(0, mesh.count * 3)
        mesh.instanceColor!.needsUpdate = true
      }
    }

    flushBatch(this.heroTrees, false)
    flushBatch(this.midTrees, false)
    flushBatch(this.midShadowTrees, false)
    flushBatch(this.heroLagoon, true)
    flushBatch(this.midLagoon, true)

    this.stats.activeHeroTrees = activeHeroTrees
    this.stats.activeMidTrees = activeMidTrees
    this.stats.activeMidShadowTrees = activeMidShadowTrees
    this.stats.activeHeroLagoon = activeHeroLagoon
    this.stats.activeMidLagoon = activeMidLagoon
    this.stats.activeTriangles = activeTriangles
    this.stats.drawCalls = drawCalls
  }

  dispose(): void {
    this.disposed = true
    this.clearInstances()
    this.disposeGpuAssets()
    this.scene.remove(this.group)
  }
}
