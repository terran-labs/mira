/**
 * Live Biome Flora System (#802): integrates procedural multi-tier botanical groves into
 * live Mira worlds using the reusable `BiomeFloraForest` engine.
 *
 * Currently active strictly on **Desert** (`look === LOOK_DESERT`). Structured so Fire,
 * Glacial, Tropic, and Mire plug into the exact same registry with zero refactor once approved.
 *
 * Invariants:
 *  - Completely lazy on non-Desert worlds: zero atlas paint, zero geometry build, zero GPU
 *    textures/materials, and zero Rapier colliders on Lobby or any other biome.
 *  - 3-tier continuous LOD (`Hero 3D`, `Mid 3D` with shadow split, `Far baked hemi-octahedral
 *    impostors` via `coniferImpostor.ts`), sharing 1 TSL material and 1 runtime `1024x1024` atlas.
 *  - Bounded Hero/Mid budgets on phones (`Medium` L2) vs desktop (`High`/`Cinematic`/`Ultra`).
 *  - Unified distance fog (#743 / #681: full `weatherFog` desktop, `leanFog = 'fx'` mobile),
 *    horizon curvature (`applyCurve`), and TAAU stationary history (`stationaryHistory`).
 *  - Clean `dispose()` freeing every GPU buffer, texture, impostor target, and physics collider.
 */
import * as THREE from 'three/webgpu'
import type { System } from '../../../core/Game'
import { effectiveSubsystemCeiling } from '../../../core/captureLimits'
import { GROUP_ALL, GROUP_TERRAIN, RAPIER, groups } from '../../../core/physics'
import { resolvedQualityProfile } from '../../../core/quality'
import { applyCurve } from '../../curve'
import { shadowQuality } from '../../sky/skyParams'
import { stationaryHistory } from '../chainSlots'
import { coniferImpostorFar, coniferImpostorViews } from '../conifers/coniferForest'
import type { HeightSampler } from '../sampler'
import { usePlantIrradiance } from '../vegBlend'
import { createBiomeFloraAtlas, type BiomeFloraAtlas } from './biomeFloraAtlas'
import {
  BIOME_FLORA_HANDOVER_BAND,
  BiomeFloraForest,
  type BiomeFloraStats,
  type BiomeFloraVariantSpec,
} from './biomeFloraForest'
import { createBiomeFloraMaterial } from './biomeFloraMaterial'
import {
  buildDesertFloraLayout,
  LOOK_DESERT,
  type DesertFloraLayout,
  type DesertFloraSite,
} from './desertLayout'
import { buildCathedralAgave, buildColossalCactus, buildDragonTree } from './desertSpecies'

export { LOOK_DESERT } from './desertLayout'

interface ActiveCollider {
  collider: RAPIER.Collider
  wx: number
  wz: number
}

/** Build the 6 procedural Desert Hero/Mid variant geometries (2 per approved species). */
export function buildDesertVariants(): BiomeFloraVariantSpec[] {
  return [
    {
      id: 'desert-giant-agave-bloom',
      species: 'desert-giant-agave',
      hero: buildCathedralAgave(1, 'hero', true),
      mid: buildCathedralAgave(1, 'mid', true),
    },
    {
      id: 'desert-giant-agave-rosette',
      species: 'desert-giant-agave',
      hero: buildCathedralAgave(7, 'hero', false),
      mid: buildCathedralAgave(7, 'mid', false),
    },
    {
      id: 'desert-colossal-cactus-a',
      species: 'desert-colossal-cactus',
      hero: buildColossalCactus(2, 'hero'),
      mid: buildColossalCactus(2, 'mid'),
    },
    {
      id: 'desert-colossal-cactus-b',
      species: 'desert-colossal-cactus',
      hero: buildColossalCactus(11, 'hero'),
      mid: buildColossalCactus(11, 'mid'),
    },
    {
      id: 'desert-dragon-tree-a',
      species: 'desert-dragon-tree',
      hero: buildDragonTree(3, 'hero'),
      mid: buildDragonTree(3, 'mid'),
    },
    {
      id: 'desert-dragon-tree-b',
      species: 'desert-dragon-tree',
      hero: buildDragonTree(13, 'hero'),
      mid: buildDragonTree(13, 'mid'),
    },
  ]
}

export class BiomeFloraSystem implements System {
  readonly group = new THREE.Group()
  private renderer?: () => THREE.WebGPURenderer | undefined
  private atlas?: BiomeFloraAtlas
  private material?: THREE.MeshStandardNodeMaterial
  private variants?: BiomeFloraVariantSpec[]
  private forest?: BiomeFloraForest
  private currentLayout: DesertFloraLayout = { sites: [], groves: [], solidCount: 0, nonColliderCount: 0 }
  private solidSites: DesertFloraSite[] = []
  private readonly capsules = new Map<number, ActiveCollider>()
  private readonly capsuleUp = new THREE.Vector3(0, 1, 0)
  private readonly capsuleQuat = new THREE.Quaternion()
  private drawDistance = 1800
  private lastSyncX = Infinity
  private lastSyncZ = Infinity
  private lastCamX = NaN
  private lastCamY = NaN
  private lastCamZ = NaN
  private lastCamQx = NaN
  private lastCamQy = NaN
  private lastCamQz = NaN
  private lastCamQw = NaN
  private lastShadow = -1
  private dirty = true
  private readonly projScreen = new THREE.Matrix4()
  private readonly frustum = new THREE.Frustum()

  constructor(
    private readonly scene: THREE.Scene,
    private readonly world: RAPIER.World | undefined,
    private readonly sampler: HeightSampler,
    private readonly camera: THREE.Camera,
    private readonly liquidTop?: (x: number, z: number) => number,
    private readonly wet?: (x: number, z: number) => boolean,
  ) {
    this.group.name = 'biome-flora'
    this.group.matrixAutoUpdate = false
    this.group.matrixWorldAutoUpdate = false
    scene.add(this.group)
    this.rebuild()
  }

  get active(): boolean {
    return !!this.forest
  }

  get plantCount(): number {
    return this.currentLayout.sites.length
  }

  get atlasInfo(): { width: number; height: number; bytes: number; paintMs: number } | null {
    if (!this.atlas) return null
    return {
      width: this.atlas.width,
      height: this.atlas.height,
      bytes: this.atlas.bytes,
      paintMs: Math.round(this.atlas.paintMs),
    }
  }

  get impostorInfo(): { baked: boolean; bakeMs: number; bytes: number } {
    return {
      baked: this.forest?.baked ?? false,
      bakeMs: Math.round(this.forest?.bakeMs ?? 0),
      bytes: this.forest?.impostorBytes ?? 0,
    }
  }

  get materialHandle(): THREE.MeshStandardNodeMaterial | undefined {
    return this.material
  }

  layout(): DesertFloraLayout {
    return this.currentLayout
  }

  stats(): BiomeFloraStats {
    return (
      this.forest?.stats ?? {
        hero: 0,
        mid: 0,
        midShadow: 0,
        impostors: 0,
        triangles: 0,
        drawCalls: 0,
      }
    )
  }

  colliderCount(): number {
    return this.capsules.size
  }

  setRenderer(renderer: () => THREE.WebGPURenderer | undefined): void {
    this.renderer = renderer
  }

  setDrawDistance(metres: number): void {
    this.drawDistance = Math.max(300, Math.min(effectiveSubsystemCeiling(2000), metres))
    this.dirty = true
  }

  *precompileMeshes(): Iterable<THREE.Mesh> {
    if (this.forest) yield* this.forest.warmMeshes(this.camera)
  }

  precompileQualityMeshes(): Iterable<THREE.Mesh> {
    return this.precompileMeshes()
  }

  prepareCoveredDraw(): void {
    if (!this.forest || this.forest.baked) return
    const renderer = this.renderer?.()
    if (!renderer) return
    const mobile = resolvedQualityProfile() === 'mobile'
    const frame = mobile ? 64 : 80
    const views: 2 | 3 = mobile || coniferImpostorViews.value <= 2 ? 2 : 3
    this.forest.bake(
      renderer,
      frame,
      mat => {
        if (mobile) mat.userData.leanFog = 'fx'
        usePlantIrradiance(mat)
        Object.assign(mat, { stationaryPositionHistory: stationaryHistory() })
        applyCurve(mat)
      },
      views,
    )
    this.dirty = true
  }

  rebuild(): void {
    this.clearActive()
    const data = this.sampler.data
    if (Math.round(data.settings.look) !== LOOK_DESERT) {
      // Zero GPU/CPU cost on Lobby or non-Desert worlds: release cached Desert resources too.
      this.releaseResources()
      return
    }

    const layout = buildDesertFloraLayout(data, this.sampler, this.liquidTop, this.wet)
    this.currentLayout = layout
    if (!layout.sites.length) return

    this.solidSites = layout.sites.filter(s => s.solid)

    // Lazy-build runtime 1024x1024 procedural atlas, shared single TSL material, and variant meshes
    if (!this.atlas) this.atlas = createBiomeFloraAtlas('desert', 1)
    if (!this.material) {
      const mobile = resolvedQualityProfile() === 'mobile'
      const mat = createBiomeFloraMaterial(this.atlas.texture, {
        dusk: 0.14,
        glowColor: 0xffb838,
        waxColor: 0xc2e2dc,
        bounceColor: 0xe6a856,
        relief: mobile ? 0 : 2.8,
        fade: true,
      })
      mat.name = 'Desert procedural flora'
      if (mobile) mat.userData.leanFog = 'fx'
      usePlantIrradiance(mat)
      Object.assign(mat, { stationaryPositionHistory: stationaryHistory() })
      applyCurve(mat, 'instance')
      this.material = mat
    }
    if (!this.variants) this.variants = buildDesertVariants()

    this.forest = new BiomeFloraForest('Desert flora', this.variants, layout.sites, data.size, this.material)
    this.forest.group.matrixAutoUpdate = false
    this.group.add(this.forest.group)
    this.forest.group.updateMatrixWorld(true)
    this.dirty = true
  }

  /** Stream slender Rapier trunk colliders ONLY for rare, widely spaced solid landmark trunks. */
  syncColliders(px: number, pz: number): void {
    if (!this.world || !this.solidSites.length) return
    const dpx = px - this.lastSyncX
    const dpz = pz - this.lastSyncZ
    if (dpx * dpx + dpz * dpz < 144) return
    this.lastSyncX = px
    this.lastSyncZ = pz

    const size = this.sampler.data.size
    const half = size * 0.5
    const invSize = size > 0 ? 1 / size : 0

    for (const [idx, entry] of this.capsules) {
      const s = this.solidSites[idx]
      let dx = s.x - px
      let dz = s.z - pz
      if (size > 0 && (dx > half || dx < -half)) dx -= size * Math.round(dx * invSize)
      if (size > 0 && (dz > half || dz < -half)) dz -= size * Math.round(dz * invSize)
      if (dx * dx + dz * dz > 4225) {
        this.world.removeCollider(entry.collider, true)
        this.capsules.delete(idx)
      }
    }

    for (let i = 0; i < this.solidSites.length; i++) {
      const s = this.solidSites[i]
      let dx = s.x - px
      let dz = s.z - pz
      if (size > 0 && (dx > half || dx < -half)) dx -= size * Math.round(dx * invSize)
      if (size > 0 && (dz > half || dz < -half)) dz -= size * Math.round(dz * invSize)
      if (dx * dx + dz * dz > 4225) continue
      const wx = px + dx
      const wz = pz + dz
      const existing = this.capsules.get(i)
      if (existing && existing.wx === wx && existing.wz === wz) continue
      const halfH = Math.max(0.4, s.trunkHeight * 0.5 - s.trunkRadius)
      const cy = s.y + s.trunkHeight * 0.5
      if (existing) {
        existing.wx = wx
        existing.wz = wz
        existing.collider.setTranslation({ x: wx, y: cy, z: wz })
      } else {
        const desc = RAPIER.ColliderDesc.capsule(halfH, s.trunkRadius)
          .setRotation(this.capsuleQuat.setFromUnitVectors(this.capsuleUp, this.capsuleUp))
          .setTranslation(wx, cy, wz)
          .setFriction(0.25)
          .setCollisionGroups(groups(GROUP_TERRAIN, GROUP_ALL))
        this.capsules.set(i, { collider: this.world.createCollider(desc), wx, wz })
      }
    }
  }

  update(): void {
    if (!this.forest) return
    const c = this.camera.position
    const q = this.camera.quaternion
    const sh = shadowQuality.value
    const moved =
      this.dirty ||
      c.x !== this.lastCamX ||
      c.y !== this.lastCamY ||
      c.z !== this.lastCamZ ||
      q.x !== this.lastCamQx ||
      q.y !== this.lastCamQy ||
      q.z !== this.lastCamQz ||
      q.w !== this.lastCamQw ||
      sh !== this.lastShadow
    if (!moved) return

    this.dirty = false
    this.lastCamX = c.x
    this.lastCamY = c.y
    this.lastCamZ = c.z
    this.lastCamQx = q.x
    this.lastCamQy = q.y
    this.lastCamQz = q.z
    this.lastCamQw = q.w
    this.lastShadow = sh

    const proj0 = this.camera.projectionMatrix.elements[0]
    const hasFrustum = (this.camera as THREE.PerspectiveCamera).isPerspectiveCamera === true && Math.abs(proj0) > 1e-6
    let frustum: THREE.Frustum | null = null
    if (hasFrustum) {
      this.camera.updateMatrixWorld()
      this.projScreen.multiplyMatrices(this.camera.projectionMatrix, this.camera.matrixWorldInverse)
      this.frustum.setFromProjectionMatrix(this.projScreen)
      frustum = this.frustum
    }

    const mobile = resolvedQualityProfile() === 'mobile'
    const shadows = sh > 0
    this.forest.update(this.camera, frustum, {
      heroReach: mobile ? 24 : 42,
      heroCount: mobile ? 6 : 14,
      midReach: mobile ? 76 : 145,
      band: BIOME_FLORA_HANDOVER_BAND,
      shadowReach: shadows ? (mobile ? 38 : 28 + 24 * sh) : 0,
      far: coniferImpostorFar(mobile, this.drawDistance),
      shadows,
    })
  }

  private clearActive(): void {
    if (this.world) {
      for (const entry of this.capsules.values()) this.world.removeCollider(entry.collider, true)
    }
    this.capsules.clear()
    this.solidSites = []
    this.lastSyncX = Infinity
    this.lastSyncZ = Infinity
    this.currentLayout = { sites: [], groves: [], solidCount: 0, nonColliderCount: 0 }
    this.forest?.dispose()
    this.forest = undefined
    this.lastCamX = NaN
    this.dirty = true
  }

  private releaseResources(): void {
    if (this.variants) {
      for (const v of this.variants) {
        v.hero.dispose()
        v.mid.dispose()
      }
      this.variants = undefined
    }
    this.material?.dispose()
    this.material = undefined
    this.atlas?.texture.dispose()
    this.atlas = undefined
  }

  dispose(): void {
    this.clearActive()
    this.releaseResources()
    this.scene.remove(this.group)
  }
}
