/**
 * Live world runtime system for Procedural Sci-Fi Space Bases & Biosphere Domes (#542 Phase 2, #552, #567).
 *
 * Each placed station draws in at most 4 draw calls total:
 *  1. Merged opaque architecture, guard railings, Buckminster struts & biosphere gardens (1 draw)
 *  2. Faceted Buckminster Fuller geodesic crystal glass (1 transparent draw, WATER_RENDER_ORDER)
 *  3. Gently swirling procedural interior biosphere atmosphere mist (1 transparent draw, WATER_RENDER_ORDER)
 *  4. GPU-instanced fluttering glowing butterflies (1 transparent instanced draw, WATER_RENDER_ORDER)
 *
 * Zero mid-play GPU shader builds (#408): all 4 shared materials are built once in the constructor
 * and yielded through `precompileMeshes()` / `precompileQualityMeshes()`.
 */
import * as THREE from 'three/webgpu'
import { renderGroup, uniform } from 'three/tsl'
import type { System } from '../../core/Game'
import type { RAPIER } from '../../core/physics'
import { retire } from '../../core/retire'
import { horizonState, markStaticCurveTree } from '../curve'
import { freezeMatrix } from '../staticMatrix'
import type { HeightSampler } from '../terrain/sampler'
import { materializationPointOf, SPAWN_CLEARANCE } from '../terrain/spawn'
import { registerAcrossWater, unregisterAcrossWater } from '../water/acrossSurface'
import { generateWorldSpaceBase } from './archetypes'
import { ARRIVAL_COURT_RADIUS, buildArrivalCourtPlan } from './arrivalCourt'
import {
  buildBiosphereButterflyGeometry,
  buildBiosphereMistGeometry,
  createBiosphereButterflyMaterial,
  createBiosphereMistMaterial,
  createGeodesicGlassMaterial,
  createSpaceBaseSolidMaterial,
} from './biosphereFx'
import { paletteForLook, type SpaceBasePlan } from './grammar'
import {
  attachSpaceBaseCollider,
  buildGlassBuffer,
  buildMergedSolidBuffer,
  buildSpaceBaseGeometry,
  type SpaceBaseLod,
} from './meshBuilder'
import type { SpaceBasePlacement } from './spaceBaseLayout'

/** Base per-structure edge-distance LOD thresholds (m) and hysteresis half-bands (#552). */
export const SPACE_BASE_LOD_THRESHOLDS = [
  { dist: 95, hyst: 6 },   // LOD0 Hero Close-Up <-> LOD1 Standard
  { dist: 260, hyst: 12 }, // LOD1 Standard      <-> LOD2 Mid
  { dist: 620, hyst: 20 }, // LOD2 Mid           <-> LOD3 Horizon Silhouette
] as const

/**
 * Pick per-structure LOD (`0..3`) from camera distance to the station's outer edge with
 * hysteresis bands so driving back and forth across a boundary never flickers (#552).
 */
export function selectSpaceBaseLod(
  edgeDist: number,
  prevLod: SpaceBaseLod,
  minLod: SpaceBaseLod = 0,
  lodScale = 1,
): SpaceBaseLod {
  const s = Math.max(0.25, Math.min(1.25, Number.isFinite(lodScale) ? lodScale : 1))
  let lod: number = Math.max(minLod, prevLod)
  // Step coarser when moving past outer threshold + hysteresis.
  while (lod < 3) {
    const t = SPACE_BASE_LOD_THRESHOLDS[lod]
    if (edgeDist > (t.dist + t.hyst) * s) lod++
    else break
  }
  // Step finer when approaching inside inner threshold - hysteresis.
  while (lod > minLod) {
    const t = SPACE_BASE_LOD_THRESHOLDS[lod - 1]
    if (edgeDist < Math.max(0, (t.dist - t.hyst) * s)) lod--
    else break
  }
  return lod as SpaceBaseLod
}

interface PendingLod0 {
  readonly plan: SpaceBasePlan
  readonly acrossMode: 'auto' | 'above'
  readonly localGroundY?: (lx: number, lz: number) => number
}

interface BaseEntry {
  readonly placement: SpaceBasePlacement
  readonly root: THREE.Group
  readonly solidMeshes: [THREE.Mesh | null, THREE.Mesh, THREE.Mesh, THREE.Mesh]
  readonly glassMeshes: [THREE.Mesh | null, THREE.Mesh | null, THREE.Mesh | null, THREE.Mesh | null]
  readonly lodTris: [number, number, number, number]
  pendingLod0: PendingLod0 | null
  readonly mistMesh: THREE.Mesh | null
  readonly butterflyMesh: THREE.Mesh | null
  readonly collider: RAPIER.Collider
  readonly height: number
  currentLod: SpaceBaseLod
  colTileX: number
  colTileZ: number
  topAngle: number
  topAngleInvR: number
  horizBase: number
  readonly shDSq: number
}

export class SpaceBaseSystem implements System {
  private readonly group = new THREE.Group()
  private readonly clock = uniform(0).setGroup(renderGroup)
  private readonly glowGain = uniform(0.85).setGroup(renderGroup)
  private readonly glassTint = uniform(new THREE.Color(0x72d8ff)).setGroup(renderGroup)
  private readonly solidMaterial: THREE.MeshStandardNodeMaterial
  private readonly glassMaterial: THREE.MeshStandardNodeMaterial
  private readonly mistMaterial: THREE.MeshBasicNodeMaterial
  private readonly butterflyMaterial: THREE.MeshBasicNodeMaterial
  private readonly entries: BaseEntry[] = []
  private readonly colPos = { x: 0, y: 0, z: 0 }
  private drawDistance = 1800
  private minLod: SpaceBaseLod = 0
  private lodScale = 1
  private syncX = Infinity
  private syncZ = Infinity
  private lastPlaceX = NaN
  private lastPlaceZ = NaN
  private lastPlaceDrawDist = NaN
  private lastPlaceMinLod = -1
  private lastPlaceLodScale = NaN
  private lastPlaceInvR = NaN
  private lastPlaceHsX = NaN
  private lastPlaceHsZ = NaN
  private lastPlaceEyeM = NaN
  private lastPlaceSeaA = NaN

  constructor(
    private readonly scene: THREE.Scene,
    private readonly world: RAPIER.World,
    private readonly sampler: HeightSampler,
    private readonly camera?: THREE.Camera,
  ) {
    this.group.name = 'space-bases'
    this.solidMaterial = createSpaceBaseSolidMaterial(this.clock, this.glowGain)
    this.glassMaterial = createGeodesicGlassMaterial(this.glassTint, this.clock)
    this.mistMaterial = createBiosphereMistMaterial(this.clock)
    this.butterflyMaterial = createBiosphereButterflyMaterial(this.clock)
    this.scene.add(this.group)
    this.rebuild()
  }

  setDrawDistance(distance: number): void {
    this.drawDistance = Math.max(400, distance)
  }

  /**
   * Scale per-structure LOD distances and close-up ceiling by graphics quality (#552).
   * High/Cinematic/Ultra (`quality >= 3`) keep full LOD0 Hero Close-Up; Medium/Low cap at LOD1;
   * Minimal caps at LOD2. Rapier physics colliders are always full accuracy regardless of visual quality.
   */
  setRenderQuality(quality: { readonly detail: number; readonly drawDistance: number; readonly level?: number; readonly quality?: number }): void {
    this.setDrawDistance(Math.min(1800, quality.drawDistance))
    const detail = Math.max(0.25, Math.min(1, Number.isFinite(quality.detail) ? quality.detail : 1))
    if (quality.quality !== undefined) {
      const rung = quality.quality
      this.minLod = rung >= 3 ? 0 : rung >= 1 ? 1 : 2
      this.lodScale = rung >= 3 ? 1 : rung === 2 ? 0.8 : rung === 1 ? 0.58 : 0.42
    } else {
      this.minLod = quality.level === 0 ? 2 : detail >= 0.8 ? 0 : detail >= 0.38 ? 1 : 2
      this.lodScale = Math.max(0.4, detail)
    }
    this.place()
  }

  /** Current active visual LOD (`0..3`) for each placed station independently. */
  entryLods(): readonly SpaceBaseLod[] {
    return this.entries.map(e => e.currentLod)
  }

  /** Triangle counts `[LOD0, LOD1, LOD2, LOD3]` for a placed station. */
  lodTriangleCounts(index = 0): readonly [number, number, number, number] | null {
    const entry = this.entries[index]
    if (!entry) return null
    if (!entry.solidMeshes[0]) this.ensureLod0(entry)
    return entry.lodTris
  }

  /**
   * Adapt sanctuary lantern, spire, and blossom emissive strength smoothly to world daylight
   * (`0` night/twilight -> rich warm `1.45` glow, `1` bright desert noon -> tasteful `0.62`).
   */
  setDaylight(daylight: number): void {
    const d = Math.max(0, Math.min(1, Number.isFinite(daylight) ? daylight : 0.5))
    this.glowGain.value = 1.45 - d * 0.83
  }

  /** Total active draw calls emitted by currently active space bases (at most 4 per station). */
  drawCallCount(): number {
    let draws = 0
    for (const e of this.entries) {
      draws += 1
      if (e.glassMeshes[e.currentLod]) draws += 1
      if (e.mistMesh && e.mistMesh.visible) draws += 1
      if (e.butterflyMesh && e.butterflyMesh.visible) draws += 1
    }
    return draws
  }

  /** Total visual triangles across currently active space base LOD meshes. */
  triangleCount(): number {
    let tris = 0
    for (const e of this.entries) tris += e.lodTris[e.currentLod]
    return tris
  }

  private clear(): void {
    for (const entry of this.entries) {
      entry.pendingLod0 = null
      for (const sm of entry.solidMeshes) if (sm) sm.geometry.dispose()
      for (const gm of entry.glassMeshes) {
        if (!gm) continue
        unregisterAcrossWater(gm)
        gm.geometry.dispose()
      }
      if (entry.mistMesh) {
        unregisterAcrossWater(entry.mistMesh)
        entry.mistMesh.geometry.dispose()
      }
      if (entry.butterflyMesh) {
        unregisterAcrossWater(entry.butterflyMesh)
        entry.butterflyMesh.geometry.dispose()
      }
      this.group.remove(entry.root)
      retire(entry.root)
      if (entry.collider.isValid()) this.world.removeCollider(entry.collider, true)
    }
    this.entries.length = 0
    this.syncX = Infinity
    this.syncZ = Infinity
    this.lastPlaceX = NaN
  }

  /** Lazily build Hero LOD0 solid + glass meshes on demand when quality & camera distance actually need them (#151). */
  private ensureLod0(entry: BaseEntry): void {
    if (entry.solidMeshes[0] || !entry.pendingLod0) return
    const pending = entry.pendingLod0
    entry.pendingLod0 = null
    const built0 = buildSpaceBaseGeometry(pending.plan, 0, false, pending.localGroundY)
    const solidGeom = buildMergedSolidBuffer(built0)
    const solidMesh = new THREE.Mesh(solidGeom, this.solidMaterial)
    solidMesh.name = `${entry.root.name}-solid-lod0`
    solidMesh.castShadow = false
    solidMesh.receiveShadow = true
    solidMesh.visible = false
    freezeMatrix(solidMesh)
    entry.root.add(solidMesh)

    let glassMesh: THREE.Mesh | null = null
    const glassGeom = buildGlassBuffer(built0)
    if (glassGeom) {
      glassMesh = new THREE.Mesh(glassGeom, this.glassMaterial)
      glassMesh.name = `${entry.root.name}-glass-lod0`
      glassMesh.castShadow = false
      glassMesh.receiveShadow = false
      glassMesh.renderOrder = 3
      glassMesh.visible = false
      registerAcrossWater(glassMesh, pending.acrossMode)
      freezeMatrix(glassMesh)
      entry.root.add(glassMesh)
    }

    markStaticCurveTree(entry.root)
    markStaticCurveTree(this.group)
    entry.solidMeshes[0] = solidMesh
    entry.glassMeshes[0] = glassMesh
    entry.lodTris[0] = built0.triangleCount
  }

  private applyEntryLod(entry: BaseEntry, lod: SpaceBaseLod, castShadow: boolean): void {
    if (lod === 0) this.ensureLod0(entry)
    entry.currentLod = lod
    for (let l = 0; l < 4; l++) {
      const active = l === lod
      const sm = entry.solidMeshes[l]
      if (sm) {
        sm.visible = active
        sm.castShadow = active && castShadow
      }
      const gm = entry.glassMeshes[l]
      if (gm) gm.visible = active
    }
    if (entry.mistMesh) entry.mistMesh.visible = lod <= 2
    if (entry.butterflyMesh) entry.butterflyMesh.visible = lod <= 1
  }

  rebuild(): void {
    this.clear()
    const secondary = this.sampler.data.spaceBases ?? []
    const arrival = this.arrivalPlacement()
    const placements = arrival ? [...secondary, arrival] : secondary
    if (placements.length === 0) {
      this.group.visible = false
      return
    }
    this.group.visible = true
    const look = this.sampler.data.settings.look
    this.glassTint.value.set(paletteForLook(look).glass)

    for (let i = 0; i < placements.length; i++) {
      const p = placements[i]
      const isArrival = p === arrival
      const plan = isArrival ? this.arrivalPlan(p) : generateWorldSpaceBase(p.archetype, p.look, p.seed)
      if (i === 0) this.glassTint.value.set(plan.palette.glass)
      // Anchor every ground-entry ramp toe smoothly to actual world terrain height (#552).
      // Arrival Court (#567) already computes its own wheel-track aprons inside arrivalPlan().
      const cosY = Math.cos(p.yaw), sinY = Math.sin(p.yaw)
      const localGroundY = isArrival ? undefined : (lx: number, lz: number): number => {
        const wx = p.x + lx * cosY + lz * sinY
        const wz = p.z - lx * sinY + lz * cosY
        return this.sampler.heightAt(wx, wz) - p.y
      }
      // Build canonical LOD1 first with full Rapier physics collider; LOD2/3 reuse the exact collider.
      // Hero LOD0 is deferred until quality allows minLod === 0 AND camera enters LOD0 distance (#151).
      const built1 = buildSpaceBaseGeometry(plan, 1, true, localGroundY)
      const built2 = buildSpaceBaseGeometry(plan, 2, false, localGroundY)
      const built3 = buildSpaceBaseGeometry(plan, 3, false, localGroundY)
      const builtByLod = [null, built1, built2, built3] as const

      const root = new THREE.Group()
      root.name = isArrival ? 'arrival-court' : `space-base-${p.archetype}-${i}`
      root.position.set(p.x, p.y, p.z)
      root.rotation.y = p.yaw
      root.userData.rigidCurveRoot = true

      const acrossMode = isArrival ? 'auto' : 'above'
      const initLod = Math.max(1, this.minLod) as SpaceBaseLod
      const solidList: (THREE.Mesh | null)[] = [null]
      const glassList: (THREE.Mesh | null)[] = [null]
      const lodTris: [number, number, number, number] = [
        0,
        built1.triangleCount,
        built2.triangleCount,
        built3.triangleCount,
      ]

      for (let lod = 1; lod < 4; lod++) {
        const b = builtByLod[lod]!
        const solidGeom = buildMergedSolidBuffer(b)
        const solidMesh = new THREE.Mesh(solidGeom, this.solidMaterial)
        solidMesh.name = `${root.name}-solid-lod${lod}`
        solidMesh.castShadow = lod === initLod
        solidMesh.receiveShadow = true
        solidMesh.visible = lod === initLod
        freezeMatrix(solidMesh)
        root.add(solidMesh)
        solidList.push(solidMesh)

        let glassMesh: THREE.Mesh | null = null
        const glassGeom = buildGlassBuffer(b)
        if (glassGeom) {
          glassMesh = new THREE.Mesh(glassGeom, this.glassMaterial)
          glassMesh.name = `${root.name}-glass-lod${lod}`
          glassMesh.castShadow = false
          glassMesh.receiveShadow = false
          glassMesh.renderOrder = 3
          glassMesh.visible = lod === initLod
          registerAcrossWater(glassMesh, acrossMode)
          freezeMatrix(glassMesh)
          root.add(glassMesh)
        }
        glassList.push(glassMesh)
      }

      // 3. Swirling procedural interior biosphere atmosphere mist (1 transparent draw call, LOD0..LOD2)
      let mistMesh: THREE.Mesh | null = null
      const mistGeom = buildBiosphereMistGeometry(built1.biosphereDomes)
      if (mistGeom) {
        mistMesh = new THREE.Mesh(mistGeom, this.mistMaterial)
        mistMesh.name = `${root.name}-mist`
        mistMesh.castShadow = false
        mistMesh.receiveShadow = false
        mistMesh.renderOrder = 1
        mistMesh.visible = this.minLod <= 2
        registerAcrossWater(mistMesh, acrossMode)
        freezeMatrix(mistMesh)
        root.add(mistMesh)
      }

      // 4. GPU-instanced fluttering glowing butterflies inside every biosphere dome (1 draw call, LOD0..LOD1)
      let butterflyMesh: THREE.Mesh | null = null
      const butterflyGeom = buildBiosphereButterflyGeometry(built1.biosphereDomes)
      if (butterflyGeom) {
        butterflyMesh = new THREE.Mesh(butterflyGeom, this.butterflyMaterial)
        butterflyMesh.name = `${root.name}-butterflies`
        butterflyMesh.castShadow = false
        butterflyMesh.receiveShadow = false
        butterflyMesh.frustumCulled = false
        butterflyMesh.renderOrder = 2
        butterflyMesh.visible = this.minLod <= 1
        registerAcrossWater(butterflyMesh, acrossMode)
        freezeMatrix(butterflyMesh)
        root.add(butterflyMesh)
      }

      root.updateMatrix()
      this.group.add(root)

      const collider = attachSpaceBaseCollider(this.world, built1, { x: p.x, y: p.y, z: p.z }, p.yaw)
      const shD = 1040 + p.footprintRadius + 24
      const maxH = Math.max(24, built1.bounds.max[1] + 4)

      this.entries.push({
        placement: p,
        root,
        solidMeshes: solidList as [THREE.Mesh | null, THREE.Mesh, THREE.Mesh, THREE.Mesh],
        glassMeshes: glassList as [THREE.Mesh | null, THREE.Mesh | null, THREE.Mesh | null, THREE.Mesh | null],
        lodTris,
        pendingLod0: { plan, acrossMode, localGroundY },
        mistMesh,
        butterflyMesh,
        collider,
        height: maxH,
        currentLod: initLod,
        colTileX: p.x,
        colTileZ: p.z,
        topAngle: 0,
        topAngleInvR: -1,
        horizBase: 0,
        shDSq: shD * shD,
      })
    }

    markStaticCurveTree(this.group)
    this.place()
  }

  private arrivalPlacement(): SpaceBasePlacement | null {
    const { settings, seed } = this.sampler.data
    if (!settings.arrivalCourt) return null
    const pad = materializationPointOf(this.sampler)
    return {
      x: pad.x, y: pad.y - SPAWN_CLEARANCE, z: pad.z, yaw: pad.heading,
      archetype: 'geodesic-overpass', look: settings.look, seed,
      footprintRadius: ARRIVAL_COURT_RADIUS, plinthRadius: 0,
    }
  }

  private arrivalPlan(p: SpaceBasePlacement) {
    const cos = Math.cos(p.yaw), sin = Math.sin(p.yaw)
    return buildArrivalCourtPlan(p.look, p.seed, (x, z) =>
      this.sampler.heightAt(p.x + x * cos + z * sin, p.z - x * sin + z * cos) - p.y,
    )
  }

  /** Shift Rapier colliders to the toroidal tile image nearest the player (`keepSeam()`). */
  syncColliders(px: number, pz: number): void {
    if (this.entries.length === 0) return
    if (Math.abs(px - this.syncX) < 6 && Math.abs(pz - this.syncZ) < 6) return
    this.syncX = px
    this.syncZ = pz
    const size = this.sampler.data.size
    const halfSize = size * 0.5
    const invSize = 1 / size
    const pos = this.colPos
    for (let i = 0; i < this.entries.length; i++) {
      const entry = this.entries[i]
      const p = entry.placement
      const dx = p.x - px, dz = p.z - pz
      const wx = dx > halfSize || dx < -halfSize ? p.x - size * Math.round(dx * invSize) : p.x
      const wz = dz > halfSize || dz < -halfSize ? p.z - size * Math.round(dz * invSize) : p.z
      if (wx === entry.colTileX && wz === entry.colTileZ) continue
      entry.colTileX = wx
      entry.colTileZ = wz
      if (entry.collider.isValid()) {
        pos.x = wx; pos.y = p.y; pos.z = wz
        entry.collider.setTranslation(pos)
      }
    }
  }

  private place(): void {
    const cam = this.camera?.position
    if (!cam || this.entries.length === 0) return
    const hs = horizonState()
    const hsInvR = hs.invR
    if (
      cam.x === this.lastPlaceX && cam.z === this.lastPlaceZ
      && this.drawDistance === this.lastPlaceDrawDist
      && this.minLod === this.lastPlaceMinLod
      && this.lodScale === this.lastPlaceLodScale
      && hsInvR === this.lastPlaceInvR
      && (hsInvR <= 0 || (hs.x === this.lastPlaceHsX && hs.z === this.lastPlaceHsZ && hs.eyeAngleMargin === this.lastPlaceEyeM && hs.seaHorizonAngle === this.lastPlaceSeaA))
    ) return
    this.lastPlaceX = cam.x; this.lastPlaceZ = cam.z
    this.lastPlaceDrawDist = this.drawDistance
    this.lastPlaceMinLod = this.minLod; this.lastPlaceLodScale = this.lodScale
    this.lastPlaceInvR = hsInvR; this.lastPlaceHsX = hs.x; this.lastPlaceHsZ = hs.z
    this.lastPlaceEyeM = hs.eyeAngleMargin; this.lastPlaceSeaA = hs.seaHorizonAngle

    const size = this.sampler.data.size
    const halfSize = size * 0.5
    const invSize = 1 / size
    const camX = cam.x, camZ = cam.z
    const hsR = hs.R
    const eyeDist = hsInvR > 0 ? hs.eyeAngleMargin * hsR : 0
    const seaDist = hsInvR > 0 ? hs.seaHorizonAngle * hsR : 0
    const hsX = hs.x, hsZ = hs.z
    const drawDist = this.drawDistance

    for (let i = 0; i < this.entries.length; i++) {
      const entry = this.entries[i]
      const p = entry.placement
      const dax = p.x - camX, daz = p.z - camZ
      const wx = dax > halfSize || dax < -halfSize ? p.x - size * Math.round(dax * invSize) : p.x
      const wz = daz > halfSize || daz < -halfSize ? p.z - size * Math.round(daz * invSize) : p.z
      if (entry.root.position.x !== wx || entry.root.position.z !== wz || entry.root.position.y !== p.y) {
        entry.root.position.set(wx, p.y, wz)
        entry.root.updateMatrix()
      }
      const dx = wx - camX, dz = wz - camZ, distSq = dx * dx + dz * dz
      const maxD = drawDist + p.footprintRadius + 24
      let visible = distSq <= maxD * maxD
      if (visible && hsInvR > 0) {
        const top = p.y + entry.height + 6
        let maxDist: number
        if (top > 0) {
          if (entry.topAngleInvR !== hsInvR) {
            entry.topAngleInvR = hsInvR
            entry.topAngle = Math.acos(hsR / (hsR + top + 2))
            entry.horizBase = entry.topAngle * hsR + p.footprintRadius + 10
          }
          maxDist = eyeDist + entry.horizBase
        } else {
          maxDist = seaDist + p.footprintRadius + 10
        }
        const hdx = wx - hsX, hdz = wz - hsZ
        if (hdx * hdx + hdz * hdz > maxDist * maxDist) visible = false
      }
      entry.root.visible = visible
      const edgeDist = Math.max(0, Math.sqrt(distSq) - p.footprintRadius * 0.5)
      const nextLod = selectSpaceBaseLod(edgeDist, entry.currentLod, this.minLod, this.lodScale)
      const castShadow = distSq <= entry.shDSq
      this.applyEntryLod(entry, nextLod, castShadow)
    }
  }

  /** Covered entry warm-up (#408): yield one representative mesh per unique material. */
  *precompileMeshes(): Iterable<THREE.Mesh> {
    if (this.entries.length === 0) return
    const first = this.entries[0]
    yield first.solidMeshes[first.currentLod] ?? first.solidMeshes[1]
    const glassEntry = this.entries.find(e => e.glassMeshes[e.currentLod] ?? e.glassMeshes[1])
    const glass = glassEntry ? (glassEntry.glassMeshes[glassEntry.currentLod] ?? glassEntry.glassMeshes[1]) : null
    if (glass) yield glass
    const mist = this.entries.find(e => e.mistMesh)?.mistMesh
    if (mist) yield mist
    const butterflies = this.entries.find(e => e.butterflyMesh)?.butterflyMesh
    if (butterflies) yield butterflies
  }

  precompileQualityMeshes(): Iterable<THREE.Mesh> {
    return this.precompileMeshes()
  }

  update(dt: number): void {
    if (this.entries.length === 0) return
    this.clock.value += dt
    this.place()
  }

  dispose(): void {
    this.clear()
    this.solidMaterial.dispose()
    this.glassMaterial.dispose()
    this.mistMaterial.dispose()
    this.butterflyMaterial.dispose()
    this.scene.remove(this.group)
  }
}
