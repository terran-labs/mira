/**
 * Live world runtime system for Procedural Sci-Fi Space Bases & Biosphere Domes (#542 Phase 2, #552, #567).
 *
 * Each placed station draws in at most 4 draw calls total:
 *  1. Merged opaque architecture, guard railings, Buckminster struts & biosphere gardens (1 draw)
 *  2. Faceted Buckminster Fuller geodesic crystal glass (1 transparent draw, WATER_RENDER_ORDER)
 *  3. Gently swirling procedural interior biosphere atmosphere mist (1 transparent draw, WATER_RENDER_ORDER)
 *  4. GPU-instanced fluttering glowing butterflies (1 transparent instanced draw, WATER_RENDER_ORDER)
 *
 * Zero mid-play GPU shader builds (#408): the four shared materials for the current world
 * are drawn in the covered entry preparation whatever the world holds. A world shows
 * its own bases for that where it has them. For any of the four it does not show (a world with no
 * bases, or none with a garden) a hidden stand-in of a few triangles is drawn instead
 * (`warmStandIns`), because a player can place a deck, a dome or a garden in build mode on any
 * world (#542). The build-in sweep and the night lights are branches of the solid and glass
 * materials, so they are warm with them.
 */
import { hasMarsOceans } from '../terrain/settings'
import * as THREE from 'three/webgpu'
import { renderGroup, uniform } from 'three/tsl'
import type { System } from '../../core/Game'
import { drain, type SliceStep } from '../../core/sliced'
import type { RAPIER } from '../../core/physics'
import { retire } from '../../core/retire'
import { wrapDelta } from '../../../shared/wrap'
import { builtSolidAt } from '../../build/builtSolid'
import { faunaCelebration } from '../../../shared/faunaParams'
import { applyCurve, curveParam, horizonState, markStaticCurveTree } from '../curve'
import { freezeMatrix } from '../staticMatrix'
import { sameValue, type GroundTiles } from '../terrain/groundTiles'
import { resolveActiveCelebration, type CelebrationCycle, type CelebrationId } from '../creatures/celebrations'
import type { TerrainData } from '../terrain/generate'
import type { HeightSampler } from '../terrain/sampler'
import { materializationPointOf, SPAWN_CLEARANCE } from '../terrain/spawn'
import { registerAcrossWater, unregisterAcrossWater } from '../water/acrossSurface'
import { registerSunCover } from '../water/sunCover'
import { onSeaSettled, seaLevel } from '../seaLevel'
import { planCover } from './planCover'
import { generateWorldSpaceBase } from './archetypes'
import { gardenDesign } from './spaceBaseGardens'
import { periluneDetail, periluneSite } from './perilune'
import { LodField, lodViewFactor, registerLodKind } from '../lod/lodTransitions'
import { lodDitherKeep, lodFadeValue } from '../lod/lodFadeNode'
import { riftFinish, riftLayout } from './riftColony/solid'
import { glacialDetailMask } from '../sky/glacialOrbitNodes'
import {
  applySpaceBaseHolidayPalette,
  createSpaceBaseHolidayUniforms,
  type SpaceBaseHolidayUniforms,
} from './baseHolidayLamps'
import { BEACON_KEY, BEACON_MIN_HEIGHT, basesNightLights, nightLevel } from './baseNight'
import { ARRIVAL_KEY, buildArrival, buildArrivalGlow, buildArrivalSeconds, type ArrivalState } from './baseArrival'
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
  removeSpaceBaseCollider, sleepSpaceBaseCollider,
  solidParts,
  translateSpaceBaseCollider,
  buildGlassBuffer,
  buildMergedSolidBuffer,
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

/**
 * The shape somebody is coming up to is made ahead of them, a few milliseconds of every frame, and what stands stays
 * until it is whole: made there and then it held the picture for 165 ms at a phone's speed (#542).
 */
const BASE_AHEAD_MS = 3
/** Begun this far before it is first shown, metres, so it is ready at the usual distance. */
const BASE_AHEAD_R = 90
/** Only a jump covers this much between two looks, metres. After one it is made at once, as before: nobody sees the pause. */
const BASE_JUMP_R = 60
/** A vehicle this near a base's edge meets its solids now, made in pieces or not, metres. */
const BASE_SOLID_NOW_R = 120

interface PendingBaseBuild {
  readonly plan: SpaceBasePlan
  readonly detail?: BaseDetail
  readonly acrossMode: 'auto' | 'above'
  readonly localGroundY?: (lx: number, lz: number) => number
  /** Made ahead of their turn, and taken from here when it comes. */
  readonly shapes: Map<SpaceBaseLod, BaseShape>
}

interface WorldRail {
  readonly points: Float32Array
  readonly closed: boolean
  readonly minX: number; readonly maxX: number; readonly minZ: number; readonly maxZ: number
}

/** The piece a player has just placed, in world coordinates: its centre, its foot and its radius (m). */
export interface BaseArrivalCue {
  readonly x: number
  readonly y: number
  readonly z: number
  readonly radius: number
}

const reducedMotion = (): boolean =>
  typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches

interface BaseEntry {
  placement: SpaceBasePlacement
  /** Every reading of the ground its shape was made from: x, z and the height found there, one after another. */
  readonly footing: number[]
  /** The colour of its own glass. The first of the world's bases gives all of them theirs. */
  readonly glass: string
  readonly isArrival: boolean
  /** Built by a player in build mode (#542). Replaced on its own, without touching the world's bases. */
  readonly player: boolean
  readonly plan: SpaceBasePlan
  /** Its stand-in for the light probes (#1339). */
  proxy: DdgiSpaceBaseProxy
  /** Where it hums (baseHum.ts), or null for a quiet one. */
  readonly hum: BaseHumSite | null
  readonly root: THREE.Group
  readonly solidMeshes: [THREE.Mesh | null, THREE.Mesh | null, THREE.Mesh | null, THREE.Mesh]
  readonly glassMeshes: [THREE.Mesh | null, THREE.Mesh | null, THREE.Mesh | null, THREE.Mesh | null]
  readonly lodTris: [number, number, number, number]
  buildCtx: PendingBaseBuild | null
  readonly mistMesh: THREE.Mesh | null
  readonly butterflyMesh: THREE.Mesh | null
  collider: RAPIER.Collider | null
  colliderData: ColliderMeshData | null
  /**
   * The guard rails of this base's collider, in the base's own frame (#880). Kept apart from
   * `colliderData`, which the arrival base never holds: its collider is attached straight from
   * its first build.
   */
  rails: ColliderMeshData['rails']
  readonly height: number
  currentLod: SpaceBaseLod
  colTileX: number
  colTileZ: number
  topAngle: number
  topAngleInvR: number
  horizBase: number
  readonly shDSq: number
}

/**
 * How a base's glass is sorted against the water. A base on land is always above it, a fixed and
 * free choice. The arrival court can stand in a shallow and a seabed dome's glass sits wholly
 * under the sea (#542): those are sorted by where the camera is, so seen from under the sea the
 * glass draws over the sea's underside, and seen from the air the sea draws over the glass.
 */
export function glassAcrossMode(p: Pick<SpaceBasePlacement, 'underSea'>, isArrival: boolean): 'auto' | 'above' {
  return isArrival || p.underSea ? 'auto' : 'above'
}

/** A vehicle: the centre of its body, and how far that is above what its wheels stand on (0: not known). */
export interface Occupant { readonly x: number; readonly y: number; readonly z: number; readonly rest: number }
/** The solids of one base, and where. */
type Body = Pick<BaseEntry, 'placement' | 'collider' | 'colTileX' | 'colTileZ'>
/** Updates between looks at whether a vehicle has driven off: ten a second at sixty frames. */
const WAITING_TICKS = 6

/** One base's opaque mesh at one level of detail, and what it was merged from. */
interface BaseShape { readonly built: BuiltSpaceBase; readonly solid: THREE.BufferGeometry }

/** What a base is made from on the ground as it now is, with the shapes made ahead of its turn. */
interface BaseMakings extends Omit<PendingBaseBuild, 'acrossMode'> { readonly footing: number[] }

const lunarKind = registerLodKind({
  id: 'moon.perilune', levels: ['close', 'road', 'district', 'horizon'],
  reaches: () => SPACE_BASE_LOD_THRESHOLDS.map(t => t.dist),
  transition: 'dither', shadow: 'level', // The selected deck casts as on other bases (#1534).
})

export class SpaceBaseSystem implements System {
  private lunarMaterial?: THREE.MeshStandardNodeMaterial
  private lunarLod?: LodField
  private readonly lunarReach = lunarKind.reaches().slice()
  private lastLunarFov = 0
  private readonly group = new THREE.Group()
  /** The bases a brush stroke changes, made while the old ones stand (`planSteps`). */
  private ahead: { readonly data: TerrainData; readonly of: Map<SpaceBasePlacement, BaseMakings> } | null = null
  private readonly clock = uniform(0).setGroup(renderGroup)
  private readonly glowGain = uniform(0.85).setGroup(renderGroup)
  private readonly glassTint = uniform(new THREE.Color(0x72d8ff)).setGroup(renderGroup)
  // The build-in sweep (baseArrival.ts): one branch of the shared materials, off while look is 0.
  private readonly arrivalLook = uniform(0).setGroup(renderGroup)
  private readonly arrivalSeconds = uniform(1.1).setGroup(renderGroup)
  private readonly arrivalGain = uniform(1).setGroup(renderGroup)
  // Night lighting (baseNight.ts): 0 by day or with the setting off.
  private readonly night = uniform(0).setGroup(renderGroup)
  private nightSky = 0
  /** Player bases whose newest piece is still arriving. */
  private readonly arriving: THREE.Group[] = []
  // Modest celebration-palette holiday lamps on active calendar nights (#1282, #1088, #1264).
  private readonly holiday: SpaceBaseHolidayUniforms = createSpaceBaseHolidayUniforms()
  private lastCelebrationMode = Number.NaN
  private lastCelebrationMinute = -1
  private cachedCelebration: CelebrationCycle | null = null
  private readonly arrival = { clock: this.clock, look: this.arrivalLook, seconds: this.arrivalSeconds, gain: this.arrivalGain, tint: this.glassTint }
  private readonly solids = new Map<boolean, THREE.MeshStandardNodeMaterial>()
  private readonly glassMaterial: THREE.MeshStandardNodeMaterial

  // A crossing replaces the sampler's data before the new colony asks
  // for its finish. The same base system can warm both worlds in one visit.
  private get solidMaterial(): THREE.MeshStandardNodeMaterial {
    const rift = hasMarsOceans(this.sampler.data.settings)
    let solid = this.solids.get(rift)
    if (!solid) {
      solid = createSpaceBaseSolidMaterial(this.clock, this.glowGain, this.night, this.holiday, this.arrival)
      solid.maskNode = glacialDetailMask()
      if (rift) riftFinish(solid, this.night)
      this.solids.set(rift, solid)
    }
    return solid
  }

  /** Borrowed by Spoketown. This system owns and releases both materials. */
  get colonyMaterials() {
    return { solid: this.solidMaterial, glass: this.glassMaterial, night: this.night } as const
  }
  private readonly mistMaterial: THREE.MeshBasicNodeMaterial
  private readonly butterflyMaterial: THREE.MeshBasicNodeMaterial
  private readonly entries: BaseEntry[] = []
  private playerBases: readonly SpaceBasePlacement[] = []
  private playerRevision = 0
  /** The nearer shape being made for a base somebody is coming up to, and the one to make after it: the closest asked for. */
  private making: { entry: BaseEntry; lod: SpaceBaseLod; job: Generator<SliceStep, void> } | null = null
  private wanted: { entry: BaseEntry; lod: 0 | 1 | 2; away: number } | null = null
  /** A shape has come with the solids of its base: `syncColliders` looks again, moved or not. */
  private solidsMade = false
  /** Every vehicle a base must not come down on (setPlayerBases), asked when a base changes and while one waits. */
  private occupants: (() => readonly Occupant[]) | undefined
  /**
   * A change of the players' bases that waits, because a vehicle would be in something solid it is not in now (#1507):
   * the list asked for, the solids that would have come down on it, asleep, and what stands in their place.
   */
  private waiting: { placements: readonly SpaceBasePlacement[]; arrive?: BaseArrivalCue; next: Body[]; now: Body[] } | null = null
  private waitingTick = 0
  private preview: THREE.Group | null = null
  /** Hidden stand-ins for the shared materials this world's own bases do not draw. Made on first need. */
  private warm: { group: THREE.Group; solid: THREE.Mesh; glass: THREE.Mesh; mist: THREE.Mesh; butterflies: THREE.Mesh } | null = null
  /** Compact DDGI ray-tracing proxy volumes for every placed base (#1339): taken from what stands. */
  private proxies: DdgiSpaceBaseProxy[] = []
  /** Where the bases hum, for the audio (baseHum.ts): taken from what stands. */
  private humSites: BaseHumSite[] = []
  /** Takes back the shade the decks over water cast in the caustics (water/sunCover.ts). */
  private releaseCover: (() => void) | null = null
  /** What that shade was drawn from, so a stroke that left it alone does not redraw it. */
  private cover: ReturnType<typeof planCover> = []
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
    this.glassMaterial = createGeodesicGlassMaterial(this.glassTint, this.clock, this.night, this.holiday, this.arrival)
    this.mistMaterial = createBiosphereMistMaterial(this.clock)
    this.butterflyMaterial = createBiosphereButterflyMaterial(this.clock)
    for (const layer of [this.solidMaterial, this.glassMaterial, this.mistMaterial, this.butterflyMaterial]) {
      layer.maskNode = glacialDetailMask()
    }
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

  /** First entry for a shared lunar course link, if this world has room for it. */
  get lunarSite(): SpaceBasePlacement | undefined {
    return this.entries.find(e => e.plan.perilune)?.placement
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

  /** Compact DDGI ray-tracing proxies for all placed Space Bases (#1339), a player's own among them. */
  ddgiProxies(): readonly DdgiSpaceBaseProxy[] {
    return this.proxies
  }

  private disposeEntry(entry: BaseEntry): void {
    const arriving = this.arriving.indexOf(entry.root)
    if (arriving >= 0) this.arriving.splice(arriving, 1)
    if (this.making?.entry === entry) this.making = null
    if (this.wanted?.entry === entry) this.wanted = null
    entry.buildCtx = null
    entry.colliderData = null
    entry.rails = undefined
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

  /** Call whenever what stands has changed. */
  private resetPlacementCache(): void {
    this.humSites = this.entries.flatMap(e => e.hum ?? [])
    this.proxies = this.entries.map(e => e.proxy)
    this.syncX = Infinity
    this.syncZ = Infinity
    this.moverSyncTick = 0
    this.lastMoverCount = 0
    this.lastPlaceX = NaN
  }

  private clear(): void {
    for (const entry of this.entries) this.disposeEntry(entry)
    this.entries.length = 0
    this.resetPlacementCache()
  }

  /**
   * Replace the bases a player has built in this world (#542). Each placement carries its own
   * plan. A placement object already shown keeps its meshes and collider, so an edit rebuilds
   * only the island it touched. The world's own bases are never rebuilt here, and the shared
   * materials are reused, so nothing new is compiled.
   *
   * `arrive` names the piece the player has just placed. Only then does the island that holds it
   * play the build-in sweep, over that piece alone. A save loading, an undo, a world rebuild or
   * any other call passes nothing and the bases are simply there.
   */
  /** The colliders of everything players built here, for asking what is solid (build/builtSolid.ts). */
  playerColliders(): RAPIER.Collider[] {
    const out: RAPIER.Collider[] = []
    for (const e of this.entries) if (e.player && e.collider) out.push(...solidParts(e.collider))
    return out
  }

  /** The colliders of everything built here that a vehicle can touch now: the planet's own bases and the player's. */
  builtColliders(): RAPIER.Collider[] {
    const out: RAPIER.Collider[] = []
    for (const e of this.entries) if (e.collider) out.push(...solidParts(e.collider))
    return out
  }

  /** What players have built here. The same list until one of them changes, so a reader can compare it by itself. */
  get built(): readonly SpaceBasePlacement[] { return this.playerBases }

  setPlayerBases(placements: readonly SpaceBasePlacement[], arrive?: BaseArrivalCue, occupants?: () => readonly Occupant[]): void {
    this.playerRevision++
    this.occupants = occupants
    this.dropWaiting()
    const keep = new Set(placements)
    const gone = this.entries.filter(e => e.player && !keep.has(e.placement))
    const shown = new Set(this.entries.map(e => e.placement)), stood = this.entries.length
    placements.forEach((p, i) => { if (!shown.has(p)) this.buildEntry(p, i, false, true) })
    // The world has not stepped, so nobody has met the new ones yet.
    const fresh = this.entries.slice(stood), { next, now } = this.onVehicles(gone, fresh)
    const out = new Set<BaseEntry>(gone)
    for (const entry of now) out.delete(entry)
    for (const entry of next) out.add(entry)
    if (next.length) {
      const asleep = next.map(({ placement, collider, colTileX, colTileZ }) => ({ placement, collider, colTileX, colTileZ }))
      this.waiting = { placements, arrive, next: asleep, now: [...now] }
      for (const entry of next) { if (entry.collider) sleepSpaceBaseCollider(entry.collider); entry.collider = null }
    }
    for (const entry of out) this.disposeEntry(entry)
    for (let i = this.entries.length - 1; i >= 0; i--) if (out.has(this.entries[i])) this.entries.splice(i, 1)
    if (arrive) for (const entry of fresh) if (!out.has(entry)) this.beginArrival(entry, arrive)
    const waits = new Set(next.map(e => e.placement)), stand = next.length ? [...placements.filter(p => !waits.has(p)), ...now.map(e => e.placement)] : placements
    if (stand.length !== this.playerBases.length || stand.some((p, i) => p !== this.playerBases[i])) this.playerBases = stand
    this.group.visible = this.entries.length > 0
    this.resetPlacementCache()
    this.shadeWater()
    markStaticCurveTree(this.group)
    this.place()
  }

  /** True while a change waits for a vehicle to drive clear of where it would come down. */
  get waits(): boolean { return this.waiting !== null }

  /**
   * Of the bases that change, those that must not yet: with them a vehicle would newly be in something solid. A deck's
   * columns step aside for a ramp's end or a doorway, and step back when that goes, onto whoever is parked there (#1507).
   * `next` waits and `now` stays in its place, with everything either overlaps, so what stands is always whole.
   */
  private onVehicles(gone: readonly BaseEntry[], fresh: readonly BaseEntry[]): { next: BaseEntry[]; now: BaseEntry[] } {
    const who = gone.length && fresh.length ? this.occupants?.() ?? [] : []
    const next = new Set(fresh.filter(e => who.some(v => this.holds(e, v) && !gone.some(g => this.holds(g, v))))), now = new Set<BaseEntry>()
    const reach = (e: BaseEntry) => e.placement.plan?.footprintRadius ?? e.placement.footprintRadius
    const meet = (a: BaseEntry, b: BaseEntry) => this.apart(a.placement, b.placement) < reach(a) + reach(b)
    for (let more = next.size > 0; more;) {
      const size = next.size + now.size
      for (const g of gone) if ([...next].some(e => meet(e, g))) now.add(g)
      for (const e of fresh) if ([...now].some(g => meet(e, g))) next.add(e)
      more = next.size + now.size > size
    }
    return { next: [...next], now: [...now] }
  }

  private apart(a: { x: number; z: number }, b: { x: number; z: number }): number {
    const size = this.sampler.data.size
    return Math.hypot(wrapDelta(a.x, b.x, size), wrapDelta(a.z, b.z, size))
  }

  /** Whether this vehicle is in the solid parts of a base. */
  private holds({ placement: p, collider, colTileX, colTileZ }: Body, v: Occupant): boolean {
    if (!collider?.isValid() || this.apart(p, v) > (p.plan?.footprintRadius ?? p.footprintRadius) + 12) return false
    const size = this.sampler.data.size
    return builtSolidAt(solidParts(collider), colTileX + wrapDelta(p.x, v.x, size), v.y, colTileZ + wrapDelta(p.z, v.z, size), v.rest)
  }

  /** Puts up what waited once no vehicle is where it goes. */
  private watchWaiting(): void {
    const wait = this.waiting
    if (!wait || ++this.waitingTick < WAITING_TICKS) return
    this.waitingTick = 0
    const who = this.occupants?.() ?? []
    if (!who.some(v => wait.next.some(b => this.holds(b, v)) && !wait.now.some(b => this.holds(b, v)))) this.setPlayerBases(wait.placements, wait.arrive, this.occupants)
  }

  private dropWaiting(): void {
    for (const { collider } of this.waiting?.next ?? []) if (collider) removeSpaceBaseCollider(this.world, collider)
    this.waiting = null
  }

  /**
   * Start the build-in sweep on a base just built around a newly placed piece. Does nothing when
   * the look is off, the player asked for reduced motion, or the piece is not part of this base.
   */
  private beginArrival(entry: BaseEntry, cue: BaseArrivalCue): void {
    this.syncArrivalParams()
    if (this.arrivalLook.value < 0.5 || reducedMotion()) return
    if (![cue.x, cue.y, cue.z, cue.radius].every(Number.isFinite) || !(cue.radius > 0)) return
    const p = entry.placement
    const dx = cue.x - p.x, dz = cue.z - p.z
    if (Math.hypot(dx, dz) > (p.plan?.footprintRadius ?? p.footprintRadius) + cue.radius) return
    // World to the base's own frame: the inverse of the turn buildEntry gives its root.
    const cosY = Math.cos(p.yaw), sinY = Math.sin(p.yaw)
    const lx = dx * cosY - dz * sinY, lz = dx * sinY + dz * cosY, foot = cue.y - p.y
    // The sweep climbs the new piece, not the whole island: find the top of what stands in it.
    let top = foot + 1
    const position = (entry.solidMeshes[1] ?? entry.solidMeshes[3]).geometry.getAttribute('position')
    const reach = (cue.radius + 0.5) ** 2
    for (let v = 0; v < position.count; v++) {
      const y = position.getY(v)
      if (y > top && (position.getX(v) - lx) ** 2 + (position.getZ(v) - lz) ** 2 <= reach) top = y
    }
    const state: ArrivalState = { birth: this.clock.value, cylinder: new THREE.Vector4(lx, foot, lz, cue.radius), height: top - foot }
    entry.root.userData[ARRIVAL_KEY] = state
    this.arriving.push(entry.root)
  }

  private syncArrivalParams(): void {
    this.arrivalLook.value = Math.round(buildArrival.value)
    this.arrivalSeconds.value = buildArrivalSeconds.value
    this.arrivalGain.value = buildArrivalGlow.value
  }

  /** A finished arrival leaves no trace: the base is then exactly as one loaded from a save. */
  private settleArrivals(): void {
    for (let i = this.arriving.length - 1; i >= 0; i--) {
      const state = this.arriving[i].userData[ARRIVAL_KEY] as ArrivalState | undefined
      if (state && this.clock.value - state.birth < this.arrivalSeconds.value) continue
      delete this.arriving[i].userData[ARRIVAL_KEY]
      this.arriving.splice(i, 1)
    }
  }

  /**
   * Show one plan that follows the player's cursor before it is placed. It is drawn with the
   * same materials as a finished base and has no collider. Pass null to remove it.
   */
  setPreview(placement: SpaceBasePlacement | null): void {
    if (this.preview) {
      for (const child of this.preview.children) {
        const mesh = child as THREE.Mesh
        if (mesh.material === this.glassMaterial) unregisterAcrossWater(mesh)
        mesh.geometry.dispose()
      }
      this.scene.remove(this.preview)
      retire(this.preview)
      this.preview = null
    }
    if (!placement?.plan) return
    const cosY = Math.cos(placement.yaw), sinY = Math.sin(placement.yaw)
    const ground = (lx: number, lz: number): number =>
      this.sampler.heightAt(placement.x + lx * cosY + lz * sinY, placement.z - lx * sinY + lz * cosY) - placement.y
    const built = buildSpaceBaseGeometry(placement.plan, 2, false, ground)
    const root = new THREE.Group()
    root.name = 'player-base-preview'
    const solid = new THREE.Mesh(this.solidLayout(buildMergedSolidBuffer(built)), this.solidMaterial)
    solid.castShadow = false
    solid.receiveShadow = true
    root.add(solid)
    const glassGeom = buildGlassBuffer(built)
    if (glassGeom) {
      const glass = new THREE.Mesh(glassGeom, this.glassMaterial)
      glass.renderOrder = 3
      registerAcrossWater(glass, glassAcrossMode(placement, false))
      root.add(glass)
    }
    this.preview = root
    this.scene.add(root)
    this.movePreview(placement.x, placement.y, placement.z, placement.yaw)
  }

  /** Move the preview. World coordinates and a turn about the vertical. */
  movePreview(x: number, y: number, z: number, yaw: number): void {
    const root = this.preview
    if (!root) return
    root.position.set(x, y, z)
    root.rotation.y = yaw
    root.updateMatrixWorld(true)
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
    const begun = this.making?.entry === entry && this.making.lod === lod ? this.making.job : null
    if (begun) this.making = null
    drain(begun ?? this.ensureLodSteps(entry, lod))
  }

  /** True when nobody travelled from the last place looked at to this one: a jump, or the first look. */
  private jumped(x: number, z: number, wasX: number, wasZ: number): boolean {
    const size = this.sampler.data.size
    return !Number.isFinite(wasX + wasZ) || Math.hypot(wrapDelta(x, wasX, size), wrapDelta(z, wasZ, size)) >= BASE_JUMP_R
  }

  /** Have this shape made ahead, the closest first. */
  private ask(entry: BaseEntry, lod: SpaceBaseLod, away: number): void {
    if (lod === 3 || entry.solidMeshes[lod] || !entry.buildCtx || (this.making?.entry === entry && this.making.lod === lod)) return
    if (!this.wanted || away < this.wanted.away) this.wanted = { entry, lod, away }
  }

  /** This frame's share of what was asked for. */
  private makeAhead(): void {
    if (!this.making) {
      const next = this.wanted
      this.wanted = null
      if (!next) return
      this.making = { entry: next.entry, lod: next.lod, job: this.ensureLodSteps(next.entry, next.lod) }
    }
    const end = performance.now() + BASE_AHEAD_MS
    while (!this.making.job.next().done) if (performance.now() >= end) return
    this.solidsMade ||= this.making.lod === 1
    this.making = null
    this.lastPlaceDrawDist = NaN // `place` shows it, and asks for the next.
  }

  private *ensureLodSteps(entry: BaseEntry, lod: 0 | 1 | 2): Generator<SliceStep, void> {
    if (entry.solidMeshes[lod] || !entry.buildCtx) return
    const ctx = entry.buildCtx
    // When building LOD1 for a streamed base, capture its collider buffers in the same pass so
    // collider activation never repeats buildSpaceBaseGeometry(plan, 1).
    const needCollider = lod === 1 && this.streamColliders && !entry.isArrival && !entry.colliderData
    const { built, solid: solidGeom } = yield* this.shapeSteps(ctx, lod, needCollider)
    // Cleared, or built by a frame that could not wait, since this began.
    if (entry.solidMeshes[lod] || !entry.buildCtx) { solidGeom.dispose(); return }
    if (needCollider) {
      entry.colliderData = built.collider
      entry.rails = built.collider.rails
    }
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
    entry.rails = built.collider.rails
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

  private solidLayout(geometry: THREE.BufferGeometry): THREE.BufferGeometry {
    return hasMarsOceans(this.sampler.data.settings) ? riftLayout(geometry) : geometry
  }

  /** One shape of a base, or the one made ahead. */
  private *shapeSteps(m: Omit<PendingBaseBuild, 'acrossMode'>, lod: SpaceBaseLod, collider: boolean): Generator<SliceStep, BaseShape> {
    const ready = m.shapes.get(lod)
    if (ready) { m.shapes.delete(lod); return ready }
    const built = yield* spaceBaseGeometrySteps(m.plan, lod, collider, m.localGroundY, m.detail)
    yield
    return { built, solid: this.solidLayout(yield* mergedSolidBufferSteps(built)) }
  }

  /**
   * Make the shapes of every base this `changed` ground alters, a piece at a time, for the `rebuild` that follows. The old
   * one stands meanwhile, solid, and the new one takes its place in one step: made there and then, a base beside a stroke
   * held the picture for 104 ms at a phone's speed (#542).
   */
  *planSteps(changed: GroundTiles | null): Generator<SliceStep, void> {
    this.dropAhead()
    if (!changed) return
    const { data } = this.sampler, ahead = this.ahead = { data, of: new Map<SpaceBasePlacement, BaseMakings>() }
    const left = [...this.entries], own = data.spaceBases ?? []
    for (const p of [...own, ...this.playerBases]) {
      const player = !own.includes(p), at = left.findIndex(e => e.player === player && !e.isArrival && this.stands(e, p))
      if (at >= 0) { left.splice(at, 1); continue }
      const makings = this.makingsOf(p, false)
      ahead.of.set(p, makings)
      yield
      const streamed = this.streamColliders && !player
      const first = (streamed ? 3 : Math.max(1, this.minLod)) as SpaceBaseLod
      const lods = new Set<SpaceBaseLod>(streamed ? [3] : [1, 2, 3])
      lods.add(this.wantedLod({ placement: p, currentLod: first }))
      for (const lod of lods) {
        const shape = yield* this.shapeSteps(makings, lod, lod === 1)
        // A newer stroke began, or the world went, since this one did.
        if (this.ahead !== ahead) { shape.solid.dispose(); return }
        makings.shapes.set(lod, shape)
        yield
      }
    }
  }

  private dropAhead(): void {
    for (const { shapes } of this.ahead?.of.values() ?? []) for (const { solid } of shapes.values()) solid.dispose()
    this.ahead = null
  }

  /**
   * Build this world's bases. `changed` is where a reshape moved the ground (null: another world, so
   * everything): a base with the same plan whose ramps and footings find the ground where it was keeps its
   * meshes and its collider, so a vehicle parked on its deck never feels a stroke made beside it (#542).
   */
  rebuild(changed: GroundTiles | null = null): void {
    drain(this.rebuildSteps(changed))
  }

  /** `rebuild`, a piece at a time. It pauses only where a base has nothing yet that `clear` would miss. */
  *rebuildSteps(changed: GroundTiles | null = null): Generator<SliceStep, void> {
    const old = changed ? this.entries.splice(0) : []
    // In another world nothing waits. After a brush stroke build mode hands over its bases again.
    if (!changed) this.dropWaiting()
    this.clear()
    const bases = this.sampler.data.spaceBases ?? []
    const lunar = periluneSite(this.sampler)
    this.lunarLod = lunar ? new LodField(lunarKind, 1) : undefined
    if (lunar && !this.lunarMaterial) {
      // Keep the shared base finish and scene air. Only the lunar course
      // needs the extra pixel mask while its two meshes trade places.
      this.lunarMaterial = this.solidMaterial.clone()
      this.lunarMaterial.name = 'perilune-solid'
      this.lunarMaterial.maskNode = lodDitherKeep(uniform(1).onObjectUpdate(({ object }) => object?.userData.lodFade ?? 1))
    }
    const secondary = lunar ? [...bases, lunar] : bases
    const arrival = this.arrivalPlacement()
    const placements = arrival ? [...secondary, arrival] : secondary
    // Set before the early return: a world with no bases of its own must not keep the last
    // world's glass tint for the pieces a player then builds on it.
    const look = this.sampler.data.settings.look
    this.glassTint.value.set(paletteForLook(look).glass)
    if (placements.length === 0 && this.playerBases.length === 0) {
      for (const entry of old) this.disposeEntry(entry)
      this.dropAhead()
      this.group.visible = false
      this.shadeWater()
      return
    }
    this.group.visible = true

    const stood: (BaseEntry | undefined)[] = []
    const stand = (p: SpaceBasePlacement, isArrival: boolean, player: boolean): BaseEntry | undefined => {
      const at = old.findIndex(e => e.player === player && e.isArrival === isArrival && this.stands(e, p))
      return at < 0 ? undefined : old.splice(at, 1)[0]
    }
    if (changed) {
      for (const p of placements) stood.push(stand(p, p === arrival, false))
      for (const p of this.playerBases) stood.push(stand(p, false, true))
    }
    // Whatever moved goes before its replacement comes, so two colliders never share a place.
    for (const entry of old) this.disposeEntry(entry)
    // Those that stay are listed before the first pause, so a build closed early takes them down too.
    const kept = new Map<SpaceBasePlacement, BaseEntry>()
    const players = this.playerRevision
    const all = [...placements, ...this.playerBases]
    all.forEach((p, i) => {
      const entry = stood[i]
      if (!entry) return
      entry.placement = p
      if (i === 0 && placements.length) this.glassTint.value.set(entry.glass)
      this.entries.push(entry)
      kept.set(p, entry)
    })
    for (let i = 0; i < all.length; i++) {
      if (kept.has(all[i])) continue
      const player = i >= placements.length
      // setPlayerBases installed the entire new list while we were away, including additions.
      if (player && players !== this.playerRevision) break
      yield* this.entrySteps(all[i], player ? i - placements.length : i, all[i] === arrival, player)
    }
    // In the order they were asked for, as if all had been built now.
    const order = players === this.playerRevision ? all : [...placements, ...this.playerBases]
    this.group.visible = this.entries.length > 0
    this.entries.sort((a, b) => order.indexOf(a.placement) - order.indexOf(b.placement))
    this.resetPlacementCache()
    this.shadeWater()
    markStaticCurveTree(this.group)
    // What `place` is about to ask for, in pieces.
    for (const entry of [...this.entries]) {
      if (entry.plan.perilune) {
        for (const level of [1, 2, 0] as const) yield* this.ensureLodSteps(entry, level)
        for (const mesh of entry.solidMeshes) if (mesh) mesh.material = this.lunarMaterial!
      }
      const lod = this.wantedLod(entry)
      if (lod !== 3 && !entry.solidMeshes[lod]) yield* this.ensureLodSteps(entry, lod)
    }
    this.dropAhead()
    this.place()
  }

  /** True when what stands for `entry` is what `p` would build now: the same plan, and the ground where it was read. */
  private stands(entry: BaseEntry, p: SpaceBasePlacement): boolean {
    if (entry.placement !== p && !sameValue(entry.placement, p)) return false
    const f = entry.footing
    for (let i = 0; i < f.length; i += 3) if (this.sampler.heightAt(f[i], f[i + 1]) !== f[i + 2]) return false
    return true
  }

  private buildEntry(p: SpaceBasePlacement, i: number, isArrival: boolean, player: boolean): void {
    drain(this.entrySteps(p, i, isArrival, player))
  }

  private makingsOf(p: SpaceBasePlacement, isArrival: boolean): BaseMakings {
    const footing: number[] = []
    const cosY = Math.cos(p.yaw), sinY = Math.sin(p.yaw)
    const ground = (lx: number, lz: number): number => {
      const wx = p.x + lx * cosY + lz * sinY
      const wz = p.z - lx * sinY + lz * cosY
      const h = this.sampler.heightAt(wx, wz)
      footing.push(wx, wz, h)
      return h - p.y
    }
    const source = p.plan ?? (isArrival ? buildArrivalCourtPlan(p.look, p.seed, ground) : generateWorldSpaceBase(p.archetype, p.look, p.seed))
    const { plan, detail } = p.featured ? gardenDesign(p.featured.biome, source)
      : { plan: source, detail: source.perilune ? periluneDetail(ground) : undefined }
    // Anchor every ground-entry ramp toe smoothly to actual world terrain height (#552).
    // Arrival Court (#567) already computes its own wheel-track aprons in its plan.
    return { plan, detail, footing, localGroundY: isArrival ? undefined : ground, shapes: new Map() }
  }

  /** One base. Everything slow is made before the first thing is registered anywhere, so a pause leaves nothing behind. */
  private *entrySteps(p: SpaceBasePlacement, i: number, isArrival: boolean, player: boolean): Generator<SliceStep, void> {
    const players = this.playerRevision
    const ahead = this.ahead?.data === this.sampler.data ? this.ahead : null
    const makings = ahead?.of.get(p) ?? this.makingsOf(p, isArrival)
    const { plan, detail, footing, localGroundY, shapes } = makings
    yield
    if (i === 0 && !player) this.glassTint.value.set(plan.palette.glass)
    const deferDistant = this.streamColliders && !isArrival && !player
    const root = new THREE.Group()
    root.name = plan.perilune ? 'perilune' : isArrival ? 'arrival-court' : player ? `player-base-${i}` : `space-base-${p.archetype}-${i}`
    root.position.set(p.x, p.y, p.z)
    root.rotation.y = p.yaw
    // A rigid base lifts the rim by roughly distance² / (2R), leaving a board on
    // the physical guard riding through thin air. Bend guarded rings per vertex
    // like the featured road and pad, so the drawn rail meets the rider. What a player
    // builds has no size: 84 m from its lowest piece a floor was drawn 4.6 m over the wheels on it.
    const guardedRing = plan.primitives.some(part => part.kind === 'deck' && part.innerRadius && part.guardRails)
    if (!p.featured && !guardedRing && !player && !plan.perilune) root.userData.rigidCurveRoot = true

    const acrossMode = glassAcrossMode(p, isArrival)
    const solidList: [THREE.Mesh | null, THREE.Mesh | null, THREE.Mesh | null, THREE.Mesh | null] = [null, null, null, null]
    const glassList: [THREE.Mesh | null, THREE.Mesh | null, THREE.Mesh | null, THREE.Mesh | null] = [null, null, null, null]
    const lodTris: [number, number, number, number] = [0, 0, 0, 0]
    let initLod: SpaceBaseLod
    let refBuilt: BuiltSpaceBase
    let collider: RAPIER.Collider | null = null
    let rails: ColliderMeshData['rails']

    if (deferDistant) {
      // Distant non-arrival station in streaming mode (#151): build only ultra-light LOD3 silhouette
      // at boot; defer LOD1/LOD2 visuals and the FIX_INTERNAL_EDGES trimesh collider until needed.
      const { built: built3, solid: solidGeom } = yield* this.shapeSteps(makings, 3, false)
      refBuilt = built3
      initLod = 3
      lodTris[3] = built3.triangleCount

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
      const made: BaseShape[] = []
      for (const lod of [1, 2, 3] as const) {
        made.push(yield* this.shapeSteps(makings, lod, lod === 1))
        yield
      }
      // The last pause before registration. A newer room list owns even a pad at the same spot.
      if (player && players !== this.playerRevision) {
        for (const { solid } of made) solid.dispose()
        return
      }
      const built1 = refBuilt = made[0].built
      initLod = Math.max(1, this.minLod) as SpaceBaseLod
      for (let lod = 1; lod < 4; lod++) {
        const { built: b, solid: solidGeom } = made[lod - 1]
        lodTris[lod] = b.triangleCount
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
      rails = built1.collider.rails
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

    const hum = baseHumSite(p, plan)
    this.entries.push({
      placement: p,
      footing,
      glass: plan.palette.glass,
      isArrival,
      player,
      plan,
      proxy: buildSpaceBaseDdgiProxy(p, plan),
      // What a player builds hums once somebody could live in it: a ramp on its own has no machinery.
      hum: !player || hum?.domes.length ? hum : null,
      root,
      solidMeshes: solidList as [THREE.Mesh | null, THREE.Mesh | null, THREE.Mesh | null, THREE.Mesh],
      glassMeshes: glassList,
      lodTris,
      buildCtx: { plan, acrossMode, localGroundY, detail, shapes },
      mistMesh,
      butterflyMesh,
      collider,
      colliderData: null,
      rails,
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

  /** The level of detail `place` gives a base from where the camera is now. */
  private wantedLod({ placement: p, currentLod }: Pick<BaseEntry, 'placement' | 'currentLod'>): SpaceBaseLod {
    const cam = this.camera?.position
    if (!cam) return currentLod
    const size = this.sampler.data.size
    const distance = Math.hypot(wrapDelta(p.x, cam.x, size), wrapDelta(p.z, cam.z, size))
    return selectSpaceBaseLod(Math.max(0, distance - (p.plan?.footprintRadius ?? p.footprintRadius) * 0.5), currentLod, this.minLod, this.lodScale)
  }

  /** Give every deck, ramp and bridge with water under it now its shade in the caustics, in place of what had it before. */
  private shadeWater(): void {
    const sea = seaLevel()
    const cover = this.entries.flatMap(e => planCover(e.placement, e.plan, (x, z) => this.sampler.heightAt(x, z) < sea))
    if (sameValue(cover, this.cover)) return
    this.cover = cover
    this.releaseCover?.()
    this.releaseCover = cover.length > 0 ? registerSunCover({ pieces: add => { for (const p of cover) add(p.outline, p.grow, p.underside) } }) : null
  }

  private arrivalPlacement(): SpaceBasePlacement | null {
    const { settings, seed, spaceBases } = this.sampler.data
    // Planet arrival puts its own base at the pad. An old link that names only the court gets one base, not two.
    if (hasMarsOceans(settings) || !settings.arrivalCourt || spaceBases?.[0]?.featured) return null
    const pad = materializationPointOf(this.sampler)
    return {
      x: pad.x, y: pad.y - SPAWN_CLEARANCE, z: pad.z, yaw: pad.heading,
      archetype: 'geodesic-overpass', look: settings.look, seed,
      footprintRadius: ARRIVAL_COURT_RADIUS, plinthRadius: 0,
    }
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
    const moved = this.solidsMade || !(Math.abs(px - this.syncX) < BASE_SYNC_STEP && Math.abs(pz - this.syncZ) < BASE_SYNC_STEP)
    this.solidsMade = false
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
    const jumped = this.jumped(px, pz, this.syncX, this.syncZ)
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

      const actR = BASE_ACTIVATE_R + r, byPlayer = pd2 <= actR * actR
      let activate = byPlayer
      let tx = wx
      let tz = wz
      // The nearest of everybody says how soon it has to be solid: a bot may be at the door with the player still far off.
      let away = byPlayer ? Math.sqrt(pd2) - r : BASE_MOVER_ACTIVATE_R
      for (let j = 0; j < activeMovers; j++) {
        const mx = coords[j * 2]
        const mz = coords[j * 2 + 1]
        const dmx = p.x - mx
        const dmz = p.z - mz
        const mwx = dmx > halfSize || dmx < -halfSize ? p.x - size * Math.round(dmx * invSize) : p.x
        const mwz = dmz > halfSize || dmz < -halfSize ? p.z - size * Math.round(dmz * invSize) : p.z
        const near = Math.hypot(mwx - mx, mwz - mz) - r
        if (!(near <= away)) continue
        away = near
        activate = true
        if (byPlayer) continue
        tx = mwx
        tz = mwz
      }
      if (activate && !entry.colliderData && !entry.solidMeshes[1] && !jumped && away > BASE_SOLID_NOW_R) this.ask(entry, 1, away)
      else if (activate) {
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

  private place(dt = 0): void {
    const cam = this.camera?.position
    if (!cam || this.entries.length === 0) return
    const fov = (this.camera as THREE.PerspectiveCamera).fov ?? 80
    const hs = horizonState()
    const hsInvR = hs.invR
    if (
      (!this.lunarLod || (!this.lunarLod.fading && this.lastLunarFov === fov))
      && cam.x === this.lastPlaceX && cam.z === this.lastPlaceZ
      && this.drawDistance === this.lastPlaceDrawDist
      && this.minLod === this.lastPlaceMinLod
      && this.lodScale === this.lastPlaceLodScale
      && hsInvR === this.lastPlaceInvR
      && (hsInvR <= 0 || (hs.x === this.lastPlaceHsX && hs.z === this.lastPlaceHsZ && hs.eyeAngleMargin === this.lastPlaceEyeM && hs.seaHorizonAngle === this.lastPlaceSeaA))
    ) return
    const jumped = this.jumped(cam.x, cam.z, this.lastPlaceX, this.lastPlaceZ)
    this.lastLunarFov = fov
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
      const castShadow = distSq <= entry.shDSq
      const field = entry.plan.perilune && this.lunarLod
      if (field) {
        field.begin()
        for (let j = 0; j < this.lunarReach.length; j++) {
          this.lunarReach[j] = j < this.minLod ? 0 : SPACE_BASE_LOD_THRESHOLDS[j].dist * this.lodScale
        }
        const level = field.step(0, edgeDist * lodViewFactor(fov), dt, this.lunarReach) as SpaceBaseLod
        this.applyEntryLod(entry, level, castShadow)
        entry.solidMeshes[level]!.userData.lodFade = lodFadeValue(field.mix[0], false)
        if (field.fading) {
          const leaving = entry.solidMeshes[field.from[0]]!
          leaving.visible = true
          leaving.userData.lodFade = lodFadeValue(field.mix[0], true)
        }
      } else {
        const nextLod = selectSpaceBaseLod(edgeDist, entry.currentLod, this.minLod, this.lodScale)
        const made = jumped || nextLod === 3 || entry.solidMeshes[nextLod] !== null
        this.ask(entry, made ? selectSpaceBaseLod(Math.max(0, edgeDist - BASE_AHEAD_R), nextLod, this.minLod, this.lodScale) : nextLod, edgeDist)
        this.applyEntryLod(entry, made ? nextLod : entry.currentLod, castShadow)
      }
    }
  }

  /**
   * Covered entry warm-up (#408): one mesh per shared material, always all four. The world's own
   * base is used where it draws that material; a hidden stand-in otherwise, so the first piece a
   * player places on a world without bases builds no pipeline in view (#542).
   */
  *precompileMeshes(): Iterable<THREE.Mesh> {
    // Rift may create the stand-ins here, after the scene's curve walk.
    // Warm the actual planet shaders on the first draw, including the glass.
    if (hasMarsOceans(this.sampler.data.settings) && curveParam.value > 0) {
      for (const material of [this.solidMaterial, this.glassMaterial, this.mistMaterial, this.butterflyMaterial]) applyCurve(material)
    }
    const first = this.entries[0]
    const solid = first ? (first.solidMeshes[first.currentLod] ?? first.solidMeshes[3]) : null
    const glassEntry = this.entries.find(e => e.glassMeshes[e.currentLod] ?? e.glassMeshes[3])
    const glass = glassEntry ? (glassEntry.glassMeshes[glassEntry.currentLod] ?? glassEntry.glassMeshes[3]) : null
    const mist = this.entries.find(e => e.mistMesh)?.mistMesh
    const butterflies = this.entries.find(e => e.butterflyMesh)?.butterflyMesh
    yield solid ?? this.warmStandIns().solid
    const lunar = this.entries.find(e => e.plan.perilune)
    if (lunar) yield lunar.solidMeshes[3]
    yield glass ?? this.warmStandIns().glass
    yield mist ?? this.warmStandIns().mist
    yield butterflies ?? this.warmStandIns().butterflies
  }

  /**
   * A hidden few-triangle mesh for each shared material, built from the same buffers a real base
   * uses so it compiles the same pipelines. It is never visible in play: only the covered
   * preparation draw shows it. One small open dome is meshed at the lightest level of detail.
   */
  private warmStandIns(): NonNullable<SpaceBaseSystem['warm']> {
    if (this.warm) {
      const { solid } = this.warm
      if (solid.material !== this.solidMaterial) {
        // Only the opaque stand-in needs the extra vertex slot on Rift.
        // Outside Rift the standard material doesn't read it.
        if (!solid.geometry.hasAttribute('folded')) this.solidLayout(solid.geometry)
        solid.material = this.solidMaterial
      }
      return this.warm
    }
    const plan: SpaceBasePlan = {
      archetype: 'geodesic-overpass', title: 'Warm-up', subtitle: '', seed: 1,
      palette: paletteForLook(this.sampler.data.settings.look),
      primitives: [{ kind: 'dome', x: 0, y: 0, z: 0, radius: 2, subdivisions: 1 }],
      footprintRadius: 2, scaleVehiclePose: { x: 0, y: 0, z: 0, yaw: 0 },
    }
    const built = buildSpaceBaseGeometry(plan, 3, false)
    const anchor = [{ x: 0, y: 0, z: 0, radius: 2, seed: 1, butterflies: 1, mistColor: plan.palette.mist }]
    const group = new THREE.Group()
    group.name = 'space-base-warm-up'
    group.visible = false
    const mesh = (geometry: THREE.BufferGeometry, material: THREE.Material, renderOrder: number, receiveShadow: boolean): THREE.Mesh => {
      const m = new THREE.Mesh(geometry, material)
      m.castShadow = false
      m.receiveShadow = receiveShadow
      m.renderOrder = renderOrder
      m.frustumCulled = false
      if (renderOrder > 0) registerAcrossWater(m, 'above')
      group.add(m)
      return m
    }
    // The same shadow flags and draw order as buildEntry gives the real meshes.
    const solid = mesh(this.solidLayout(buildMergedSolidBuffer(built)), this.solidMaterial, 0, true)
    solid.castShadow = true
    this.warm = {
      group,
      solid,
      glass: mesh(buildGlassBuffer(built) ?? new THREE.BufferGeometry(), this.glassMaterial, 3, false),
      mist: mesh(buildBiosphereMistGeometry(anchor) ?? new THREE.BufferGeometry(), this.mistMaterial, 1, false),
      butterflies: mesh(buildBiosphereButterflyGeometry(anchor) ?? new THREE.BufferGeometry(), this.butterflyMaterial, 2, false),
    }
    this.scene.add(group)
    return this.warm
  }

  private readonly worldRails = new WeakMap<object, { x: number; y: number; z: number; lines: WorldRail[] }>()
  private readonly railsOut: WorldRail[] = []

  /**
   * Read the rails of attached colliders only. The result list is reused on the next query.
   */
  railsNear(x: number, z: number, radius: number): readonly WorldRail[] {
    const found = this.railsOut
    found.length = 0
    for (const entry of this.entries) {
      const rails = entry.rails
      if (!entry.collider || !rails?.length) continue
      // Use the physical tile. The camera can draw another copy across a world seam.
      const { colTileX: x0, colTileZ: z0, placement: { y: y0 } } = entry
      const reach = (entry.placement.plan?.footprintRadius ?? entry.placement.footprintRadius) + radius
      if ((x0 - x) ** 2 + (z0 - z) ** 2 > reach * reach) continue
      let world = this.worldRails.get(rails)
      // Recompute only when a wrapped collider moves.
      if (!world || world.x !== x0 || world.y !== y0 || world.z !== z0) {
        const c = Math.cos(entry.placement.yaw), s = Math.sin(entry.placement.yaw)
        const lines = rails.map((rail): WorldRail => {
          const points = new Float32Array(rail.points.length)
          let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity
          for (let i = 0; i < points.length; i += 3) {
            const lx = rail.points[i], lz = rail.points[i + 2]
            const wx = x0 + lx * c + lz * s, wz = z0 - lx * s + lz * c
            points[i] = wx; points[i + 1] = y0 + rail.points[i + 1]; points[i + 2] = wz
            minX = Math.min(minX, wx); maxX = Math.max(maxX, wx); minZ = Math.min(minZ, wz); maxZ = Math.max(maxZ, wz)
          }
          return { points, closed: rail.closed, minX, maxX, minZ, maxZ }
        })
        world = { x: x0, y: y0, z: z0, lines }
        this.worldRails.set(rails, world)
      }
      for (const line of world.lines) {
        if (x < line.minX - radius || x > line.maxX + radius || z < line.minZ - radius || z > line.maxZ + radius) continue
        found.push(line)
      }
    }
    return found
  }

  precompileQualityMeshes(): Iterable<THREE.Mesh> {
    return this.precompileMeshes()
  }

  update(dt: number): void {
    this.watchWaiting()
    if (this.entries.length === 0) return
    if (Number.isFinite(dt) && dt > 0) this.clock.value += dt
    this.syncArrivalParams()
    this.night.value = this.nightSky * basesNightLights.value
    if (this.arriving.length) this.settleArrivals()
    this.syncCelebration()
    this.makeAhead()
    this.place(dt)
  }

  dispose(): void {
    this.setPreview(null)
    this.unsubscribeSea()
    this.releaseCover?.()
    this.releaseCover = null
    this.dropWaiting()
    this.clear()
    this.dropAhead()
    if (this.warm) {
      this.scene.remove(this.warm.group)
      for (const m of [this.warm.solid, this.warm.glass, this.warm.mist, this.warm.butterflies]) {
        unregisterAcrossWater(m)
        m.geometry.dispose()
      }
      this.warm = null
    }
    this.lunarMaterial?.dispose()
    for (const solid of this.solids.values()) solid.dispose()
    this.solids.clear()
    this.glassMaterial.dispose()
    this.mistMaterial.dispose()
    this.butterflyMaterial.dispose()
    this.scene.remove(this.group)
  }
}
