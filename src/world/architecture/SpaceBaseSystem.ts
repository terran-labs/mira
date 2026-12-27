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
import { drain, type SliceStep } from '../../core/sliced'
import type { RAPIER } from '../../core/physics'
import { retire } from '../../core/retire'
import { wrapDelta } from '../../../shared/wrap'
import { faunaCelebration } from '../../../shared/faunaParams'
import { horizonState, markStaticCurveTree } from '../curve'
import { freezeMatrix } from '../staticMatrix'
import { resolveActiveCelebration, type CelebrationCycle, type CelebrationId } from '../creatures/celebrations'
import type { HeightSampler } from '../terrain/sampler'
import { materializationPointOf, SPAWN_CLEARANCE } from '../terrain/spawn'
import { registerAcrossWater, unregisterAcrossWater } from '../water/acrossSurface'
import { registerSunCover } from '../water/sunCover'
import { onSeaSettled, seaLevel } from '../seaLevel'
import { planCover } from './planCover'
import { generateWorldSpaceBase } from './archetypes'
import { gardenDesign } from './spaceBaseGardens'
import {
  applySpaceBaseHolidayPalette,
  createSpaceBaseHolidayUniforms,
  type SpaceBaseHolidayUniforms,
} from './baseHolidayLamps'
import { BEACON_KEY, BEACON_MIN_HEIGHT, basesNightLights, nightLevel } from './baseNight'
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
  removeSpaceBaseCollider,
  translateSpaceBaseCollider,
  buildGlassBuffer,
  mergedSolidBufferSteps,
  buildSpaceBaseGeometry,
  spaceBaseGeometrySteps,
  type BaseDetail,
  type BuiltSpaceBase,
  type ColliderMeshData,
  type SpaceBaseLod,
} from './meshBuilder'
import type { SpaceBasePlacement } from './spaceBaseLayout'
import { baseHumAt, baseHumSite, type BaseHumSample, type BaseHumSite } from './baseHum'
import { buildSpaceBaseDdgiProxy } from './ddgiProxies'
import type { DdgiSpaceBaseProxy } from '../../fx/gi/ToroidalDDGI'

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

/** Streaming collider hysteresis radii & polling cadence (`#151`), matching MonumentSystem. */
const BASE_SYNC_STEP = 6
const BASE_ACTIVATE_R = 260
const BASE_PRUNE_R = 340
const BASE_MOVER_ACTIVATE_R = 160
const BASE_MOVER_PRUNE_R = 220
const BASE_MOVER_POLL_TICKS = 15

interface PendingBaseBuild {
  readonly plan: SpaceBasePlan
  readonly detail?: BaseDetail
  readonly acrossMode: 'auto' | 'above'
  readonly localGroundY?: (lx: number, lz: number) => number
}

interface BaseEntry {
  readonly placement: SpaceBasePlacement
  readonly isArrival: boolean
  readonly root: THREE.Group
  readonly solidMeshes: [THREE.Mesh | null, THREE.Mesh | null, THREE.Mesh | null, THREE.Mesh]
  readonly glassMeshes: [THREE.Mesh | null, THREE.Mesh | null, THREE.Mesh | null, THREE.Mesh | null]
  readonly lodTris: [number, number, number, number]
  buildCtx: PendingBaseBuild | null
  readonly mistMesh: THREE.Mesh | null
  readonly butterflyMesh: THREE.Mesh | null
  collider: RAPIER.Collider | null
  colliderData: ColliderMeshData | null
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
  // Night lighting (baseNight.ts): 0 by day or with the setting off.
  private readonly night = uniform(0).setGroup(renderGroup)
  private nightSky = 0
  // Modest celebration-palette holiday lamps on active calendar nights (#1282, #1088, #1264).
  private readonly holiday: SpaceBaseHolidayUniforms = createSpaceBaseHolidayUniforms()
  private lastCelebrationMode = Number.NaN
  private lastCelebrationMinute = -1
  private cachedCelebration: CelebrationCycle | null = null
  private readonly solidMaterial: THREE.MeshStandardNodeMaterial
  private readonly glassMaterial: THREE.MeshStandardNodeMaterial
  private readonly mistMaterial: THREE.MeshBasicNodeMaterial
  private readonly butterflyMaterial: THREE.MeshBasicNodeMaterial
  private readonly entries: BaseEntry[] = []
  /** Compact DDGI ray-tracing proxy volumes for every placed base (#1339). */
  private proxies: DdgiSpaceBaseProxy[] = []
  /** Where the bases hum, for the audio (baseHum.ts): rebuilt with the bases. */
  private humSites: BaseHumSite[] = []
  /** Takes back the shade the decks over water cast in the caustics (water/sunCover.ts). */
  private releaseCover: (() => void) | null = null
  private readonly built: { at: SpaceBasePlacement; plan: SpaceBasePlan }[] = []
  private readonly unsubscribeSea: () => void
  private readonly colPos = { x: 0, y: 0, z: 0 }
  private drawDistance = 1800
  private minLod: SpaceBaseLod = 0
  private lodScale = 1
  private syncX = Infinity
  private syncZ = Infinity
  private moverCoords = new Float64Array(16)
  private moverSyncTick = 0
  private lastMoverCount = 0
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
    private readonly streamColliders = false,
    deferBuild = false,
  ) {
    this.group.name = 'space-bases'
    this.solidMaterial = createSpaceBaseSolidMaterial(this.clock, this.glowGain, this.night, this.holiday)
    this.glassMaterial = createGeodesicGlassMaterial(this.glassTint, this.clock, this.night, this.holiday)
    this.mistMaterial = createBiosphereMistMaterial(this.clock)
    this.butterflyMaterial = createBiosphereButterflyMaterial(this.clock)
    this.syncCelebration()
    this.scene.add(this.group)
    if (!deferBuild) this.rebuild()
    // A sea moved in play floods or dries what stands under a deck.
    this.unsubscribeSea = onSeaSettled(() => this.shadeWater())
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
    if (!entry.solidMeshes[0]) this.ensureLod(entry, 0)
    if (!entry.solidMeshes[1]) this.ensureLod(entry, 1)
    if (!entry.solidMeshes[2]) this.ensureLod(entry, 2)
    return entry.lodTris
  }

  /**
   * Adapt sanctuary lantern, spire, and blossom emissive strength smoothly to world daylight
   * (`0` night/twilight -> rich warm `1.45` glow, `1` bright desert noon -> tasteful `0.62`).
   */
  setDaylight(daylight: number): void {
    const d = Math.max(0, Math.min(1, Number.isFinite(daylight) ? daylight : 0.5))
    this.glowGain.value = 1.45 - d * 0.83
    this.nightSky = nightLevel(d)
    this.night.value = this.nightSky * basesNightLights.value
    this.syncCelebration()
  }

  /**
   * Sync modest space-base holiday lamps (#1282) from the global #1264 celebration calendar.
   * Zero allocations on steady frames: only re-queries the calendar when `fauna.celebration`
   * changes, once per minute in auto mode, or when an explicit `date` is passed by tests.
   */
  syncCelebration(date?: Date): CelebrationCycle | null {
    if (date !== undefined) {
      this.cachedCelebration = resolveActiveCelebration(date).primary
      this.lastCelebrationMode = Math.round(faunaCelebration.value)
      this.lastCelebrationMinute = -1
    } else {
      const mode = Math.round(faunaCelebration.value)
      if (mode < 0) {
        this.cachedCelebration = null
        this.lastCelebrationMode = mode
      } else if (mode > 0) {
        if (mode !== this.lastCelebrationMode) {
          this.cachedCelebration = resolveActiveCelebration().primary
          this.lastCelebrationMode = mode
        }
      } else {
        const minute = Math.floor(Date.now() / 60_000)
        if (mode !== this.lastCelebrationMode || minute !== this.lastCelebrationMinute) {
          this.cachedCelebration = resolveActiveCelebration(new Date()).primary
          this.lastCelebrationMode = mode
          this.lastCelebrationMinute = minute
        }
      }
    }
    applySpaceBaseHolidayPalette(this.holiday, this.cachedCelebration, this.night.value,
      paletteForLook(this.sampler.data.settings.look).id === 'moon')
    return this.cachedCelebration
  }

  /** Read-only snapshot of the current holiday lamp uniform state (for tests and diagnostics). */
  holidayLampState(): {
    readonly activeId: CelebrationId | null
    readonly strength: number
    readonly primary: THREE.Color
    readonly secondary: THREE.Color
    readonly accent: THREE.Color
    readonly glow: THREE.Color
  } {
    return {
      activeId: this.holiday.activeId,
      strength: this.holiday.strength.value,
      primary: this.holiday.primary.value,
      secondary: this.holiday.secondary.value,
      accent: this.holiday.accent.value,
      glow: this.holiday.glow.value,
    }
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

  /** How near the listener is to a base and whether they are under a dome (#850). Allocates nothing. */
  humAt(p: { x: number; y: number; z: number }, out: BaseHumSample): BaseHumSample {
    return baseHumAt(this.humSites, this.sampler.data.size, p.x, p.y, p.z, out)
  }

  /** Compact DDGI ray-tracing proxies for all placed Space Bases (#1339). */
  ddgiProxies(): readonly DdgiSpaceBaseProxy[] {
    return this.proxies
  }

  private clear(): void {
    this.humSites = []
    this.releaseCover?.()
    this.releaseCover = null
    this.built.length = 0
    this.proxies = []
    for (const entry of this.entries) {
      entry.buildCtx = null
      entry.colliderData = null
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
      if (entry.collider) removeSpaceBaseCollider(this.world, entry.collider)
      entry.collider = null
    }
    this.entries.length = 0
    this.syncX = Infinity
    this.syncZ = Infinity
    this.moverSyncTick = 0
    this.lastMoverCount = 0
    this.lastPlaceX = NaN
  }

  private maybeReleaseBuildCtx(entry: BaseEntry): void {
    if (!entry.buildCtx) return
    if (
      entry.solidMeshes[0] && entry.solidMeshes[1] && entry.solidMeshes[2]
      && (!this.streamColliders || entry.isArrival || entry.colliderData !== null)
    ) {
      entry.buildCtx = null
    }
  }

  /** Lazily build LOD0, LOD1, or LOD2 solid + glass meshes on demand when camera distance needs them (#151). */
  private ensureLod(entry: BaseEntry, lod: 0 | 1 | 2): void {
    drain(this.ensureLodSteps(entry, lod))
  }

  private *ensureLodSteps(entry: BaseEntry, lod: 0 | 1 | 2): Generator<SliceStep, void> {
    if (entry.solidMeshes[lod] || !entry.buildCtx) return
    const ctx = entry.buildCtx
    // When building LOD1 for a streamed base, capture its collider buffers in the same pass so
    // collider activation never repeats buildSpaceBaseGeometry(plan, 1).
    const needCollider = lod === 1 && this.streamColliders && !entry.isArrival && !entry.colliderData
    const built = yield* spaceBaseGeometrySteps(ctx.plan, lod, needCollider, ctx.localGroundY, ctx.detail)
    yield
    const solidGeom = yield* mergedSolidBufferSteps(built)
    // Cleared, or built by a frame that could not wait, since this began.
    if (entry.solidMeshes[lod] || !entry.buildCtx) { solidGeom.dispose(); return }
    if (needCollider) entry.colliderData = built.collider
    const solidMesh = new THREE.Mesh(solidGeom, this.solidMaterial)
    solidMesh.name = `${entry.root.name}-solid-lod${lod}`
    solidMesh.castShadow = false
    solidMesh.receiveShadow = true
    solidMesh.visible = false
    freezeMatrix(solidMesh)
    entry.root.add(solidMesh)

    let glassMesh: THREE.Mesh | null = null
    const glassGeom = buildGlassBuffer(built)
    if (glassGeom) {
      glassMesh = new THREE.Mesh(glassGeom, this.glassMaterial)
      glassMesh.name = `${entry.root.name}-glass-lod${lod}`
      glassMesh.castShadow = false
      glassMesh.receiveShadow = false
      glassMesh.renderOrder = 3
      glassMesh.visible = false
      registerAcrossWater(glassMesh, ctx.acrossMode)
      freezeMatrix(glassMesh)
      entry.root.add(glassMesh)
    }

    markStaticCurveTree(entry.root)
    markStaticCurveTree(this.group)
    entry.solidMeshes[lod] = solidMesh
    entry.glassMeshes[lod] = glassMesh
    entry.lodTris[lod] = built.triangleCount
    this.maybeReleaseBuildCtx(entry)
  }

  /** Ensure cached collider mesh data exists for a streamed station (reuses LOD1 build when deferred). */
  private ensureColliderData(entry: BaseEntry): ColliderMeshData {
    if (entry.colliderData) return entry.colliderData
    if (!entry.solidMeshes[1]) this.ensureLod(entry, 1)
    if (entry.colliderData) return entry.colliderData
    const ctx = entry.buildCtx!
    const built = buildSpaceBaseGeometry(ctx.plan, 1, true, ctx.localGroundY, ctx.detail)
    entry.colliderData = built.collider
    this.maybeReleaseBuildCtx(entry)
    return entry.colliderData
  }

  private applyEntryLod(entry: BaseEntry, lod: SpaceBaseLod, castShadow: boolean): void {
    if (lod !== 3 && !entry.solidMeshes[lod]) this.ensureLod(entry, lod)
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
    drain(this.rebuildSteps())
  }

  /** `rebuild`, a piece at a time. It pauses only where a base has nothing yet that `clear` would miss. */
  *rebuildSteps(): Generator<SliceStep, void> {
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
      const source = p.plan ?? (isArrival ? this.arrivalPlan(p) : generateWorldSpaceBase(p.archetype, p.look, p.seed))
      const { plan, detail } = p.featured ? gardenDesign(p.featured.biome, source) : { plan: source, detail: undefined }
      yield
      if (i === 0) this.glassTint.value.set(plan.palette.glass)
      const hum = baseHumSite(p, plan)
      if (hum) this.humSites.push(hum)
      this.built.push({ at: p, plan })
      // Anchor every ground-entry ramp toe smoothly to actual world terrain height (#552).
      // Arrival Court (#567) already computes its own wheel-track aprons inside arrivalPlan().
      const cosY = Math.cos(p.yaw), sinY = Math.sin(p.yaw)
      const localGroundY = isArrival ? undefined : (lx: number, lz: number): number => {
        const wx = p.x + lx * cosY + lz * sinY
        const wz = p.z - lx * sinY + lz * cosY
        return this.sampler.heightAt(wx, wz) - p.y
      }
      const deferDistant = this.streamColliders && !isArrival
      const root = new THREE.Group()
      root.name = isArrival ? 'arrival-court' : `space-base-${p.archetype}-${i}`
      root.position.set(p.x, p.y, p.z)
      root.rotation.y = p.yaw
      // A rigid pivot lifts distant road vertices off the curved planet by
      // roughly distance² / (2R). The road and pad must bend with the ground.
      if (!p.featured) root.userData.rigidCurveRoot = true

      const acrossMode = isArrival ? 'auto' : 'above'
      const solidList: [THREE.Mesh | null, THREE.Mesh | null, THREE.Mesh | null, THREE.Mesh | null] = [null, null, null, null]
      const glassList: [THREE.Mesh | null, THREE.Mesh | null, THREE.Mesh | null, THREE.Mesh | null] = [null, null, null, null]
      const lodTris: [number, number, number, number] = [0, 0, 0, 0]
      let initLod: SpaceBaseLod
      let refBuilt: BuiltSpaceBase
      let collider: RAPIER.Collider | null = null

      if (deferDistant) {
        // Distant non-arrival station in streaming mode (#151): build only ultra-light LOD3 silhouette
        // at boot; defer LOD1/LOD2 visuals and the FIX_INTERNAL_EDGES trimesh collider until needed.
        const built3 = yield* spaceBaseGeometrySteps(plan, 3, false, localGroundY, detail)
        yield
        refBuilt = built3
        initLod = 3
        lodTris[3] = built3.triangleCount

        const solidGeom = yield* mergedSolidBufferSteps(built3)
        const solidMesh = new THREE.Mesh(solidGeom, this.solidMaterial)
        solidMesh.name = `${root.name}-solid-lod3`
        solidMesh.castShadow = true
        solidMesh.receiveShadow = true
        solidMesh.visible = true
        freezeMatrix(solidMesh)
        root.add(solidMesh)
        solidList[3] = solidMesh

        const glassGeom = buildGlassBuffer(built3)
        if (glassGeom) {
          const glassMesh = new THREE.Mesh(glassGeom, this.glassMaterial)
          glassMesh.name = `${root.name}-glass-lod3`
          glassMesh.castShadow = false
          glassMesh.receiveShadow = false
          glassMesh.renderOrder = 3
          glassMesh.visible = true
          registerAcrossWater(glassMesh, acrossMode)
          freezeMatrix(glassMesh)
          root.add(glassMesh)
          glassList[3] = glassMesh
        }
      } else {
        // Build canonical LOD1 first with full Rapier physics collider; LOD2/3 reuse the exact collider.
        // Hero LOD0 is deferred until quality allows minLod === 0 AND camera enters LOD0 distance (#151).
        const built1 = yield* spaceBaseGeometrySteps(plan, 1, true, localGroundY, detail)
        yield
        const built2 = yield* spaceBaseGeometrySteps(plan, 2, false, localGroundY, detail)
        yield
        const built3 = yield* spaceBaseGeometrySteps(plan, 3, false, localGroundY, detail)
        yield
        const builtByLod = [null, built1, built2, built3] as const
        refBuilt = built1
        initLod = Math.max(1, this.minLod) as SpaceBaseLod
        lodTris[1] = built1.triangleCount
        lodTris[2] = built2.triangleCount
        lodTris[3] = built3.triangleCount

        const solids: THREE.BufferGeometry[] = []
        for (let lod = 1; lod < 4; lod++) {
          solids[lod] = yield* mergedSolidBufferSteps(builtByLod[lod]!)
          yield
        }
        for (let lod = 1; lod < 4; lod++) {
          const b = builtByLod[lod]!
          const solidGeom = solids[lod]
          const solidMesh = new THREE.Mesh(solidGeom, this.solidMaterial)
          solidMesh.name = `${root.name}-solid-lod${lod}`
          solidMesh.castShadow = lod === initLod
          solidMesh.receiveShadow = true
          solidMesh.visible = lod === initLod
          freezeMatrix(solidMesh)
          root.add(solidMesh)
          solidList[lod] = solidMesh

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
          glassList[lod] = glassMesh
        }
        collider = attachSpaceBaseCollider(this.world, built1, { x: p.x, y: p.y, z: p.z }, p.yaw)
      }

      // 3. Swirling procedural interior biosphere atmosphere mist (1 transparent draw call, LOD0..LOD2)
      let mistMesh: THREE.Mesh | null = null
      const mistGeom = buildBiosphereMistGeometry(refBuilt.biosphereDomes)
      if (mistGeom) {
        mistMesh = new THREE.Mesh(mistGeom, this.mistMaterial)
        mistMesh.name = `${root.name}-mist`
        mistMesh.castShadow = false
        mistMesh.receiveShadow = false
        mistMesh.renderOrder = 1
        mistMesh.visible = initLod <= 2
        registerAcrossWater(mistMesh, acrossMode)
        freezeMatrix(mistMesh)
        root.add(mistMesh)
      }

      // 4. GPU-instanced fluttering glowing butterflies inside every biosphere dome (1 draw call, LOD0..LOD1)
      let butterflyMesh: THREE.Mesh | null = null
      const butterflyGeom = buildBiosphereButterflyGeometry(refBuilt.biosphereDomes, plan.palette)
      if (butterflyGeom) {
        butterflyMesh = new THREE.Mesh(butterflyGeom, this.butterflyMaterial)
        butterflyMesh.name = `${root.name}-butterflies`
        butterflyMesh.castShadow = false
        butterflyMesh.receiveShadow = false
        butterflyMesh.frustumCulled = false
        butterflyMesh.renderOrder = 2
        butterflyMesh.visible = initLod <= 1
        registerAcrossWater(butterflyMesh, acrossMode)
        freezeMatrix(butterflyMesh)
        root.add(butterflyMesh)
      }

      // The beacon stands on the base's tallest point, read from its lightest mesh.
      const outline = solidList[3]!.geometry.getAttribute('position')
      let peak = 0
      for (let v = 1; v < outline.count; v++) if (outline.getY(v) > outline.getY(peak)) peak = v
      if (outline.count > 0 && outline.getY(peak) >= BEACON_MIN_HEIGHT) {
        const reach = Math.max(40, (p.plan?.footprintRadius ?? p.footprintRadius) * 1.2)
        root.userData[BEACON_KEY] = new THREE.Vector4(outline.getX(peak), outline.getY(peak), outline.getZ(peak), reach)
      }

      root.updateMatrix()
      this.group.add(root)

      const shD = 1040 + (p.plan?.footprintRadius ?? p.footprintRadius) + 24
      const maxH = Math.max(24, refBuilt.bounds.max[1] + 4)
      this.proxies.push(buildSpaceBaseDdgiProxy(p, plan))

      this.entries.push({
        placement: p,
        isArrival,
        root,
        solidMeshes: solidList as [THREE.Mesh | null, THREE.Mesh | null, THREE.Mesh | null, THREE.Mesh],
        glassMeshes: glassList,
        lodTris,
        buildCtx: { plan, acrossMode, localGroundY, detail },
        mistMesh,
        butterflyMesh,
        collider,
        colliderData: null,
        height: maxH,
        currentLod: initLod,
        colTileX: collider ? p.x : NaN,
        colTileZ: collider ? p.z : NaN,
        topAngle: 0,
        topAngleInvR: -1,
        horizBase: 0,
        shDSq: shD * shD,
      })
    }

    this.shadeWater()
    markStaticCurveTree(this.group)
    // What `place` is about to ask for, in pieces.
    for (const entry of [...this.entries]) {
      const lod = this.wantedLod(entry)
      if (lod !== 3 && !entry.solidMeshes[lod]) yield* this.ensureLodSteps(entry, lod)
    }
    this.place()
  }

  /** The level of detail `place` gives a base from where the camera is now. */
  private wantedLod({ placement: p, currentLod }: BaseEntry): SpaceBaseLod {
    const cam = this.camera?.position
    if (!cam) return currentLod
    const size = this.sampler.data.size
    const distance = Math.hypot(wrapDelta(p.x, cam.x, size), wrapDelta(p.z, cam.z, size))
    return selectSpaceBaseLod(Math.max(0, distance - (p.plan?.footprintRadius ?? p.footprintRadius) * 0.5), currentLod, this.minLod, this.lodScale)
  }

  /** Give every deck, ramp and bridge with water under it now its shade in the caustics, in place of what had it before. */
  private shadeWater(): void {
    this.releaseCover?.()
    const sea = seaLevel()
    const cover = this.built.flatMap(b => planCover(b.at, b.plan, (x, z) => this.sampler.heightAt(x, z) < sea))
    this.releaseCover = cover.length > 0 ? registerSunCover({ pieces: add => { for (const p of cover) add(p.outline, p.grow, p.underside) } }) : null
  }

  private arrivalPlacement(): SpaceBasePlacement | null {
    const { settings, seed, spaceBases } = this.sampler.data
    // Planet arrival puts its own base at the pad. An old link that names only the court gets one base, not two.
    if (!settings.arrivalCourt || spaceBases?.[0]?.featured) return null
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

  /** The bases a vehicle at (x, z) is in reach of, a piece at a time, before an entry needs them (ProceduralTerrain.aheadSteps). */
  *aheadSteps(x: number, z: number): Generator<SliceStep, void> {
    if (!this.streamColliders) return
    const size = this.sampler.data.size
    for (const entry of [...this.entries]) {
      const p = entry.placement, reach = BASE_ACTIVATE_R + (p.plan?.footprintRadius ?? p.footprintRadius)
      if (entry.isArrival || Math.hypot(wrapDelta(p.x, x, size), wrapDelta(p.z, z, size)) > reach) continue
      yield* this.ensureLodSteps(entry, 1)
      yield
    }
  }

  /** Shift and stream Rapier colliders around the player and movers (`keepSeam()`). */
  syncColliders(px: number, pz: number, movers?: readonly RAPIER.RigidBody[]): void {
    if (this.entries.length === 0 || !Number.isFinite(px + pz)) return
    const moved = !(Math.abs(px - this.syncX) < BASE_SYNC_STEP && Math.abs(pz - this.syncZ) < BASE_SYNC_STEP)
    if (!this.streamColliders) {
      if (!moved) return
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
        if (entry.collider?.isValid()) {
          pos.x = wx; pos.y = p.y; pos.z = wz
          translateSpaceBaseCollider(entry.collider, pos)
        }
      }
      return
    }

    const moverCount = movers?.length ?? 0
    if (!moved) {
      if (moverCount === 0) {
        if (this.lastMoverCount === 0) return
        this.lastMoverCount = 0
        this.moverSyncTick = 0
      } else if (moverCount === this.lastMoverCount) {
        if (++this.moverSyncTick < BASE_MOVER_POLL_TICKS) return
        this.moverSyncTick = 0
      } else {
        this.lastMoverCount = moverCount
        this.moverSyncTick = 0
      }
    } else {
      this.syncX = px
      this.syncZ = pz
      this.moverSyncTick = 0
      this.lastMoverCount = moverCount
    }

    let activeMovers = 0
    if (movers && moverCount > 0) {
      if (this.moverCoords.length < moverCount * 2) this.moverCoords = new Float64Array(moverCount * 2)
      for (let i = 0; i < moverCount; i++) {
        const body = movers[i]
        if (!body.isValid()) continue
        const t = body.translation()
        this.moverCoords[activeMovers * 2] = t.x
        this.moverCoords[activeMovers * 2 + 1] = t.z
        activeMovers++
      }
    }

    const size = this.sampler.data.size
    const halfSize = size * 0.5
    const invSize = 1 / size
    const pos = this.colPos
    const coords = this.moverCoords

    for (let i = 0; i < this.entries.length; i++) {
      const entry = this.entries[i]
      const p = entry.placement
      const dx = p.x - px, dz = p.z - pz
      const wx = dx > halfSize || dx < -halfSize ? p.x - size * Math.round(dx * invSize) : p.x
      const wz = dz > halfSize || dz < -halfSize ? p.z - size * Math.round(dz * invSize) : p.z

      if (entry.isArrival) {
        if (wx === entry.colTileX && wz === entry.colTileZ) continue
        entry.colTileX = wx
        entry.colTileZ = wz
        if (entry.collider?.isValid()) {
          pos.x = wx; pos.y = p.y; pos.z = wz
          translateSpaceBaseCollider(entry.collider, pos)
        }
        continue
      }

      const pdx = wx - px, pdz = wz - pz
      const pd2 = pdx * pdx + pdz * pdz
      const r = (p.plan?.footprintRadius ?? p.footprintRadius)

      if (entry.collider) {
        let keep = false
        let tx = wx
        let tz = wz
        const pruneR = BASE_PRUNE_R + r
        if (pd2 <= pruneR * pruneR) {
          keep = true
        } else if (activeMovers > 0) {
          const mPruneR = BASE_MOVER_PRUNE_R + r
          const mPruneSq = mPruneR * mPruneR
          for (let j = 0; j < activeMovers; j++) {
            const mx = coords[j * 2]
            const mz = coords[j * 2 + 1]
            const dmx = p.x - mx
            const dmz = p.z - mz
            const mwx = dmx > halfSize || dmx < -halfSize ? p.x - size * Math.round(dmx * invSize) : p.x
            const mwz = dmz > halfSize || dmz < -halfSize ? p.z - size * Math.round(dmz * invSize) : p.z
            const mdx = mwx - mx
            const mdz = mwz - mz
            if (mdx * mdx + mdz * mdz <= mPruneSq) {
              tx = mwx
              tz = mwz
              keep = true
              break
            }
          }
        }
        if (!keep) {
          removeSpaceBaseCollider(this.world, entry.collider)
          entry.collider = null
          entry.colTileX = NaN
          entry.colTileZ = NaN
          continue
        }
        if (tx !== entry.colTileX || tz !== entry.colTileZ) {
          entry.colTileX = tx
          entry.colTileZ = tz
          if (entry.collider.isValid()) {
            pos.x = tx; pos.y = p.y; pos.z = tz
            translateSpaceBaseCollider(entry.collider, pos)
          }
        }
        continue
      }

      let activate = false
      let tx = wx
      let tz = wz
      const actR = BASE_ACTIVATE_R + r
      if (pd2 <= actR * actR) {
        activate = true
      } else if (activeMovers > 0) {
        const mActR = BASE_MOVER_ACTIVATE_R + r
        const mActSq = mActR * mActR
        for (let j = 0; j < activeMovers; j++) {
          const mx = coords[j * 2]
          const mz = coords[j * 2 + 1]
          const dmx = p.x - mx
          const dmz = p.z - mz
          const mwx = dmx > halfSize || dmx < -halfSize ? p.x - size * Math.round(dmx * invSize) : p.x
          const mwz = dmz > halfSize || dmz < -halfSize ? p.z - size * Math.round(dmz * invSize) : p.z
          const mdx = mwx - mx
          const mdz = mwz - mz
          if (mdx * mdx + mdz * mdz <= mActSq) {
            tx = mwx
            tz = mwz
            activate = true
            break
          }
        }
      }
      if (activate) {
        const colData = this.ensureColliderData(entry)
        entry.collider = attachSpaceBaseCollider(
          this.world,
          { collider: colData } as BuiltSpaceBase,
          { x: tx, y: p.y, z: tz },
          p.yaw,
        )
        entry.colTileX = tx
        entry.colTileZ = tz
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
      const maxD = drawDist + (p.plan?.footprintRadius ?? p.footprintRadius) + 24
      let visible = distSq <= maxD * maxD
      if (visible && hsInvR > 0) {
        const top = p.y + entry.height + 6
        let maxDist: number
        if (top > 0) {
          if (entry.topAngleInvR !== hsInvR) {
            entry.topAngleInvR = hsInvR
            entry.topAngle = Math.acos(hsR / (hsR + top + 2))
            entry.horizBase = entry.topAngle * hsR + (p.plan?.footprintRadius ?? p.footprintRadius) + 10
          }
          maxDist = eyeDist + entry.horizBase
        } else {
          maxDist = seaDist + (p.plan?.footprintRadius ?? p.footprintRadius) + 10
        }
        const hdx = wx - hsX, hdz = wz - hsZ
        if (hdx * hdx + hdz * hdz > maxDist * maxDist) visible = false
      }
      entry.root.visible = visible
      const edgeDist = Math.max(0, Math.sqrt(distSq) - (p.plan?.footprintRadius ?? p.footprintRadius) * 0.5)
      const nextLod = selectSpaceBaseLod(edgeDist, entry.currentLod, this.minLod, this.lodScale)
      const castShadow = distSq <= entry.shDSq
      this.applyEntryLod(entry, nextLod, castShadow)
    }
  }

  /** Covered entry warm-up (#408): yield one representative mesh per unique material. */
  *precompileMeshes(): Iterable<THREE.Mesh> {
    if (this.entries.length === 0) return
    const first = this.entries[0]
    yield first.solidMeshes[first.currentLod] ?? first.solidMeshes[3]
    const glassEntry = this.entries.find(e => e.glassMeshes[e.currentLod] ?? e.glassMeshes[3])
    const glass = glassEntry ? (glassEntry.glassMeshes[glassEntry.currentLod] ?? glassEntry.glassMeshes[3]) : null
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
    if (Number.isFinite(dt) && dt > 0) this.clock.value += dt
    this.night.value = this.nightSky * basesNightLights.value
    this.syncCelebration()
    this.place()
  }

  dispose(): void {
    this.unsubscribeSea()
    this.clear()
    this.solidMaterial.dispose()
    this.glassMaterial.dispose()
    this.mistMaterial.dispose()
    this.butterflyMaterial.dispose()
    this.scene.remove(this.group)
  }
}
