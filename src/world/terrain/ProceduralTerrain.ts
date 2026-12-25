/**
 * The procedural world as a `Terrain`: generation, the Rapier heightfield, the chunked
 * mesh, and in-place regeneration when the seed or a terrain parameter changes.
 */
import { DRY_POCKETS, dryPockets, onDryPockets, pocketSurface, type DryPocket } from '../water/dryPocket'
import { zoneTop } from './elevationZones'
import { zoneSnowAspect, zoneSnowHold, zoneSnowLine, zoneSnowOn, zoneSnowSoftness, zoneWindScour } from './elevationZonesShader'
import { cachedCavity, sampleCavity } from './cavity'
import { shaderF16Enabled } from '../../core/shaderF16'
import { type TerrainSnowQuery, evalTerrainSnowCover } from './snowCover'
import { publishLandHulls } from './landParting'
import * as THREE from 'three/webgpu'
import { params, worldLavaAltitude, worldSeed } from '../../../shared/params'
import { onSeaSettled, seaLevel, seaLevelSpeed, seaSettled, snapSeaLevel } from '../seaLevel'
import { nearestImage, wrapCoord, wrapDelta } from '../../../shared/wrap'
import { captureFarObjects, effectiveFarObjectCap } from '../../core/captureLimits'
import { longFrames } from '../../core/longFrames'
import { buildWaterLevelMapSteps, clearWaterLevelMap, type InlandBounds } from '../weather/waterLevelMap'
import { recordInitialTerrainGeneration } from '../../core/diagnostics'
import type { Game, System } from '../../core/Game'
import type { RAPIER } from '../../core/physics'
import { rigidCurve, scenerySpringPhysics, terrainClipmap } from '../../../shared/previewParams'
import { createClipmap } from './clipmap'
import { ClipmapField } from './clipmapField'
import { curveParam, curveRadius, syncCurveObject, updateCurve } from '../curve'
import { AlienSkyMesh } from '../sky/AlienSkyMesh'
import type { FloraPick, SpawnPoint, Terrain, TerrainLandmark, TerrainRenderQuality, TerrainRoadPath, TerrainStaticObstacle, TerrainSummit, TerrainVent } from '../Terrain'
import { LANDMARK_DEFAULT_COLORS } from '../../../shared/mapParams'
import { recipeIdForLook } from '../../../shared/recipes'
import { withoutArchPlants } from '../arch/archClearing'
import { type ArchSea, archGroundOf, archHeading, archSite } from '../arch/archLayout'
import { archOnPlanet, archSeatKey, type ArchSeat } from '../arch/archGround'
import type { ArchSite } from '../arch/contract'
import { worldArch } from '../arch/params'
import type { UnseenSolids } from '../arch/unseenSolids'
import { DESERT_SANCTUARY_IDS } from '../architecture/grammar'
import { createTerrainColliders, recenterTerrainColliders, reshapeTerrainColliders } from './collider'
import { type GroundTiles, NotingSampler, changedGround, movedShore, movedThings, sameValue } from './groundTiles'
import { adoptRealHoleState, applyRealHoleOpenings, realHoleState, realHoleTrial, supportBelowAt, type SerializedRealHoleState } from './caves/realHoles'
import { createSeaIceCollider, raiseSeaIceCollider, seaFrozen, seaLeadRevision, setSeaLeads, updateSeaLeadSlots } from './seaIce'
import { LeadKeeper } from './leadKeeper'
import { LEAD_WATER_EPS, NO_SEA_LEVEL, leadEdgeAt, leadWallTiles, shelfGeometry, iceTopAt, type LeadPlan } from './seaLeads'
import { activeFloeView, activeFloes, floeArrival } from './floes/mount'
import type { FloeView } from './floes/Floes'
import { alpineIceLine, alpineIceWaveScale, terrainSnowHeight } from './alpineIce'
import { lavaSurfaceAt, liquidFlowAt } from './lava'
import { magmaGeyserForce } from './geysers'
import { monumentForceAt } from './monumentLayout'
import { Monument } from './MonumentSystem'
import { spaceBaseSolids } from '../architecture/baseFootprint'
import { SpaceBaseSystem, type BaseArrivalCue } from '../architecture/SpaceBaseSystem'
import { builtSolidAt } from '../../build/builtSolid'
import { builtPassage, type Passage } from '../../build/builtPassage'
import type { SpaceBasePlacement } from '../architecture/spaceBaseLayout'
import { worldArchitecture } from './architectureLayout'
import { archDraftIntensityAt, archPierPositions, archSlipstreamForceAt, worldArches } from './archLayout'
import { NaturalArches } from './NaturalArches'
import { MaterializationPad } from './MaterializationPad'
import { BenthicReef } from './BenthicReef'
import { SeabedLife } from './SeabedLife'
import { LakeFloorScenery } from './LakeFloorScenery'
import { SunkenStructures } from './SunkenStructureSystem'
import { sunkenGateForceAt } from './sunkenStructures'
import { springCavePoolSurfaceAt, worldSpringCaves } from './springCaveLayout'
import { cavernMagmaPoolSurfaceAt } from './caves/cavernShape'
import { SpringCaves } from './SpringCaves'
import { Caverns } from './caves/Caverns'
import { RtinTerrain } from './rtin/RtinTerrain'
import { levelsDownTo } from './rtin/rtinMesh'
import { rtinFinest as rtinFinest_, rtinOn } from './rtin/rtinParams'
import { ArchipelagoFerns } from './ArchipelagoFerns'
import { TropicFlora } from './tropicFlora/TropicFlora'
import { nearCavern } from './caves/cavernLayout'
import { grottoEasterEggPlacement } from './caves/grottoEasterEggs'
import { CAVERN_REACH, type CavernPlacement, planDistance, toLocal } from './caves/cavernShape'
import { insetHoleCells, insetRoofAt } from './terrainInsets'
import { insideEnclosureAt } from './caves/enclosurePlan'
import { COASTAL_GROTTO_MARKER_COLOR, SEA_CAVE_MARKER_COLOR, isCoastalGrotto, isSeaCavern, isSubmergedCavern } from './caves/seaCaveLayout'
import { smoothstep } from './noise'
import { type CaveRock, createCaveRock } from './caves/rockMaterial'
import { weatherTime } from '../weather/wind'
import { waterRiverLines } from '../water/falls'
import { seaWaves, setWaterClock } from '../water/seaWaves'
import { configureLiquidWaves, liquidWaveCrest, liquidWaveOffset, liquidWaveSlope, liquidWaveSpeed, type LiquidBody } from '../water/liquidWaves'
import { ARCHIPELAGO_LOOK, getActiveSurfBreaks, placeSurfBreaks, setActiveSurfBreaks, shouldResyncSurfBreaks, surfBreaksActive, type SurfBreak } from '../../../shared/water/surfBreaks'
import { waterRiverMaxSpeed, waterSeaFrozen } from '../water/params'
import { type TerrainData, generateTerrain } from './generate'
import { type GlacialFieldPhases, LOOK_GLACIAL, glacialFieldPhases, sampleGlacialField } from './glacialFields'
import { type SliceStep, drain, runSliced } from '../../core/sliced'
import type { TerrainSettings } from './settings'
import { type TerrainResult, requestTerrain } from './terrainWorkerClient'
import { type TerrainMaterial, createTerrainMaterial, inlandWaterFor, terrainBlendWidth } from './material'
import { attachTerrainPbrRenderer } from './pbrTerrainPacks'
import { LOD_FAR, LOD_NEAR, type TerrainMeshes, type TriangleStats, createTerrainMeshes } from './mesh'
import { rimRoadRadius } from './roads'
import { alpineAscentActive, alpineAscentRoute, alpineLandscapeEnabled, alpineValleyActive, alpineValleyRoute } from './alpineValley'
import { HeightSampler, sealSeam } from './sampler'
import { currentSculpt, sculptKey, type SculptStamp } from './sculpt'
import { currentKeepOut, currentScatter, keepOutKey, scatterKey, type KeepOut, type ScatterStamp } from './scatter'
import { NO_PATHS, currentPaths, hasPaths, pathsKey, pathTuning, type PlayerPaths } from './playerPaths'
import { KIND_VOLCANIC, TERRAIN_PARAM_IDS, alpineRevision, currentTerrainSettings, isLandlocked, terrainRoadStyle, worldSeaKind } from './settings'

/** A landlocked world's sea, metres: under any ground or carve. */
const LANDLOCKED_SEA = -10_000
import { paletteFor } from './palettes'
import { MAP_GRID, mapColourSteps, type MapSurface } from './mapColours'
import { type SurfaceInput, type SurfaceKind, classifySurface } from './surface'
import { LOOK_KALRAITH, kalraithObsidianZone } from './regionalGeology'
import { materializationPointOf, spawnPointAt } from './spawn'
import { GroundCover, coverMergeSupported } from './groundcover'
import { GoatTrails } from './goatTrails/GoatTrails'
import { JointSlots } from './goatTrails/JointSlots'
import { carrySeamShift, resetSeamShift, seamShift } from './seamShift'
import { Grottos } from './Grottos'
import { createStarBlooms, freeBloomSkin, type BloomSkin } from './starBloom/StarBlooms'
import { MireFlora } from './mireFlora/MireFlora'
import { BiomeFloraSystem } from './biomeFlora/BiomeFloraSystem'
import { MarsRocks } from './MarsRocks'
import { TerrainOutcroppings } from './TerrainOutcroppings'
import { DEFAULT_OUTCROP_RECIPES } from './outcropRecipes'
import { GlacialFlora } from './glacialFlora/GlacialFlora'
import { MarsPebbles } from './MarsPebbles'
import { Trees } from './trees'
import type { createFireFlora } from './fireFlora/FireFlora'
import { buildSolidObstacleGrid, type SolidObstacleGrid } from './solidObstacleGrid'
import { prefetchConiferPrep } from './conifers/coniferPrep'
import { coniferDeepCrowns } from './conifers/coniferForest'

/** How long a rebuild waits for the tree prep worker before planting without it. */
const CONIFER_PREP_WAIT_MS = 2500
import { createCast, hasCast, type CastHandle } from '../creatures/cast'
import { MEET_CAMERA_BACK, MEET_LATER, MEET_STAY, meetAtVent, meetBand, meetFind, meetFramed, meetRank, meetRefused, meetSmall, startNear, type MeetFound, type MeetGround } from '../creatures/meet'
import type { MeetRefusal, MeetStart, StartPlace } from '../Terrain'
import { dayNow } from '../sky/dayCycle'
import { sunWhere } from '../sky/sunWhere'
import { hasGlacialBasin } from './worldTraits'
import { TREE_STRIDE, plannedTrees } from './forest'
import { openGround } from './openGround'
import { Volcanics } from './volcanics'
import { activeVehicles } from '../../vehicles/Vehicle'
import { groundColour } from '../../vehicles/effects/groundTone'
import { caveBounce, caveMouthSky } from './caves/caveBounce'
import { type Enclosure, buildEnclosureGridSteps, enclosureFrame, worldEnclosures } from './caves/skyAccess'
import { type AccessGrid } from './caves/skyAccessParams'
import { beginSkyAccess, fillSkyAccess, followSkyAccess, nearestUnbuilt, setSkyAccessGrids } from './caves/skyAccessNodes'
import { buildFireHistory } from './fireHistory'
import { fireHistoryOwner, releaseFireHistory, setFireHistory, terrainFireHistory } from './fireHistoryShading'
import { type WaterBodyProperties, type WaterProbe, type WaterWorld, waterBodiesFor, waterPropertiesAt } from '../water/waterProperties'
import { INLAND_BODY, SEA_BODY, localWaterFieldAt, type LocalWaterField } from '../water/localSurface'
import type { FloraWheel, FloraWheels } from './springFlora'

/** Groundcover reads vehicle physics. A detached departure mesh can still be drawn. */
export function collectGroundCoverVehicles(scene: THREE.Scene, out: THREE.Object3D[]): THREE.Object3D[] {
  out.length = 0
  for (const { object } of activeVehicles) {
    if (object.parent === scene) out.push(object)
  }
  return out
}

/** A vehicle the seam can move: the game's Vehicle satisfies this. */
export interface SeamVehicle {
  body: RAPIER.RigidBody
  shiftBy(dx: number, dz: number): void
  /** The body's snapshot (Vehicle.state, bodyState.ts), read instead of the body where present. */
  state?: { translation(): { readonly x: number; readonly y: number; readonly z: number } }
  /** Its wheels or track pods (Vehicle.getWaterWheels), for the scenery they stand on. */
  getWaterWheels?(): readonly FloraWheel[]
}

export interface SeamFollowers {
  player: SeamVehicle
  camera?: { shift(dx: number, dz: number): void }
  others(): readonly SeamVehicle[]
}

/**
 * Size the sea's and the inland and lava waves to a world's tile, so they wrap at its seam.
 * Both ways a world is built (generated here, or adopted from the terrain worker) call this:
 * the worker path once set only the sea, leaving lava and lakes tiled to the previous world,
 * so liquid heights, and buoyancy with them, differed between players and broke at the seam.
 */
export function configureWorldWater(size: number, seed: number): void {
  seaWaves.configure(size, seed)
  configureLiquidWaves(size)
}

/**
 * Transparent effects read the field at every quality level, independently of froxel fog.
 */
export function waterLevelMapWanted(flowsAreLava: boolean, waterSea: boolean, inland: boolean): boolean {
  return waterSea || (!flowsAreLava && inland)
}

/** Everything made by hand that a world is generated with: shaped ground, roads and rivers, painted plants, and the pieces plants keep off. */
export interface HandWork {
  readonly sculpt: readonly SculptStamp[]
  readonly paths: PlayerPaths
  readonly scatter: readonly ScatterStamp[]
  readonly keepOut: readonly KeepOut[]
  /** The world's arch, or null while it has none: none of this moves it, and its ground is held. */
  readonly arch: ArchSeat | null
}
/** A world as its seed makes it. */
export const NO_HAND_WORK: HandWork = { sculpt: [], paths: NO_PATHS, scatter: [], keepOut: [], arch: null }
/** The sea as the arch's search takes it. The setting, not the eased level: the site must not wander while the sea glides to it. */
const archSeaNow = (): ArchSea => ({ level: worldLavaAltitude.value as number, frozen: seaFrozen() && (worldSeaKind.value as number) === 1 })
const archRecipe = (look: number): string => recipeIdForLook(Math.round(look)) ?? 'volcanic'
const archSeatNow = (): ArchSeat | null => worldArch.value ? { recipe: archRecipe(currentTerrainSettings().look), sea: archSeaNow() } : null
/** What the world now in the parameters is made with. */
const handWork = (): HandWork => ({ sculpt: currentSculpt(), paths: currentPaths(), scatter: currentScatter(), keepOut: currentKeepOut(), arch: archSeatNow() })
/** For the keys: the arch, where there is ground or planting that must stand clear of it. */
const archPart = (arch: ArchSeat | null, made: string): string => made && arch ? `:arch ${archSeatKey(arch)}` : ''

export class ProceduralTerrain implements Terrain {
  /** Side of the current tile in metres. Changes with the planet size setting. */
  get size(): number {
    return this.data.size
  }
  /** The world is one tile of a torus this many metres on a side: the current size. */
  get wrapSize(): number {
    return this.data.size
  }
  /** Largest height change (m) sealing the tile's seam made on the last generation. */
  lastSeamCorrection = 0
  /** Increments on every regeneration. */
  version = 0
  data: TerrainData
  /** Milliseconds the last generation took (generation only, not upload). */
  lastGenerateMs = 0
  /** Nodes inspected during the latest syncSceneCurve pass (diagnostic perf counter). */
  lastCurveNodesVisited = 0
  private readonly sampler: HeightSampler
  private readonly surfaceNormal = { x: 0, y: 1, z: 0 }
  private readonly surfaceQuery: SurfaceInput = {
    look: 0, slope: 0, height: 0, sea: 0, lavaSea: false,
    snowHeight: 1e6, volcanic: 0, roadDist: 1e6, madeRoad: true, padDist: Infinity,
    alpineRev: 0, zoneTop: 0, snowCover: undefined, glacialIce: undefined,
  }
  private readonly snowQuery: TerrainSnowQuery = {
    x: 0, y: 0, z: 0, seamShiftX: 0, seamShiftZ: 0,
    nx: 0, ny: 1, nz: 0, look: 0, snowHeight: 1e6, summit: 1, zoneTop: 0,
    alpineAscent: false, alpineRelief: 0, alpineRev: 0, blendWidth: 0.6,
    cavity: 0, roadDist: 1e6, useF16: false,
    zoneSnowOn: 1, zoneSnowLine: 0.42, zoneSnowSoftness: 0.07,
    zoneSnowAspect: 0.09, zoneSnowHold: 0.45, zoneWindScour: 0.75,
  }
  private glacialPhases: GlacialFieldPhases = [0, 0, 0]
  private meshes: TerrainMeshes
  /** The last render quality request, re-applied when the meshes are rebuilt or capture far-object reach changes. */
  private lod: [number, number] | null = null
  private lastRenderQuality: TerrainRenderQuality | null = null
  private readonly look: TerrainMaterial
  private clip: { field: ClipmapField; look: TerrainMaterial; holeMask: ReturnType<ClipmapField['nodes']>['holeMask'] } | null = null

  private detail = 1
  private disposed = false
  private offDryPockets?: () => void
  private waterLevelMapVersion = -1
  private waterLevelMapBuild = 0
  /** The map drawn is a finished one for the water standing: a reshape elsewhere may leave it. */
  private waterLevelMapWhole = false
  private readonly unsubscribeSeaLevel: () => void

  /**
   * Fire's eruption history trial (#685): built from this world's data and loaded only while
   * terrain.fireHistory is above 0, cleared otherwise. Cold off builds no grid; once built, the grid
   * stays with this world's data so lowering and raising the slider does not rebuild it. Built once
   * per world on the main thread, from the finished heights and lava.
   */
  private syncFireHistory(): void {
    const data = this.data
    if (this.disposed) return
    if (!data || !(terrainFireHistory.value > 0)) { setFireHistory(null, this); return }
    if (data.fireHistory === undefined) data.fireHistory = buildFireHistory(data)
    setFireHistory(data.fireHistory, this)
  }

  private makeMeshes(deferCavity = false): TerrainMeshes {
    // The Caverns system below draws every cavern's own ground, so the grid under it is hidden (#762).
    if (!terrainClipmap.value) return createTerrainMeshes(this.data, this.look.material, insetHoleCells)
    const field = new ClipmapField()
    field.setInsetHoles(true)
    const nodes = field.nodes()
    const look = createTerrainMaterial(nodes, this.look.roadField)
    if (realHoleState(this.data)) look.material.maskNode = nodes.holeMask
    this.clip = { field, look, holeMask: nodes.holeMask }
    look.setSummit(this.summitHeight())
    look.setZoneTop(alpineRevision(this.data.settings) >= 1 ? zoneTop(this.data) : 0)
    look.setFissureBeds(!!this.data.graniteFissures)
    look.setRoads(this.data.roads, this.data.size, this.data.layout.spawns)
    look.setBenchGround(this.data)
    this.syncFireHistory()
    if (this.look.coverShade) look.setCoverShade(this.look.coverShade)
    look.setDetail(this.detail)
    this.lightLake()
    return createClipmap(this.data, look.material, field, undefined, deferCavity ? { deferCavity: true } : undefined)
  }

  private replaceMeshes() {
    this.game.scene.remove(this.meshes.group)
    this.meshes.dispose()
    this.clip?.look.dispose()
    this.clip = null
    this.meshes = this.makeMeshes()
    this.caverns?.refreshGroundMaterial()
    this.rtin?.refreshMaterial()
    if (this.lod) this.meshes.setLodDistances(...this.lod)
    this.meshes.updateLod(this.game.camera.position)
    this.game.scene.add(this.meshes.group)
  }
  /** The terrain's colliders: one heightfield, or chunks with the real-hole trial (caves/realHoles.ts). */
  private colliders: RAPIER.Collider[] = []
  private readonly listeners = new Set<() => void>()
  /** Told after a reshape has settled, one a frame: see Terrain.onRegenerate. */
  private readonly pictures = new Set<() => void>()
  private readonly unsubscribe: () => void
  private pending = false
  private readonly lodSystem: System
  private wasRound = false
  private cameraLed = false
  private followCamera: () => void = () => {}
  private skyMesh: AlienSkyMesh | null = null
  private sunLight: THREE.DirectionalLight | null = null
  /** The sky's light (Environment.ts), read for the cave fill's estimate of light already there (#602). */
  private skyHemi: THREE.HemisphereLight | null = null
  private readonly sunDirScratch = new THREE.Vector3(0.4, 0.5, 0.7)

  /**
   * Call once per frame after the camera has moved (register a system after the camera's).
   * The round planet, levels of detail and horizon culling are all measured from the
   * camera, so doing them before it moves would draw the world one frame behind it.
   */
  afterCamera(): void {
    this.cameraLed = true
    this.followCamera()
    this.volcanics.afterCamera()
    this.fauna?.update(this.game.time)
    this.goatTrails.update(this.fauna?.goats(), this.game.camera)
    // Part way through a reshape the slots stand until it reaches them (standingSteps).
    if (!this.owed) this.jointSlots.update(this.game.camera)
  }
  private fauna?: CastHandle
  /** False where a trunk or a rock fills the disc: what the animals plan round, kept for `meetStart`. */
  private faunaClear?: (x: number, z: number, radius: number) => boolean

  /** What the animals living here planned their rounds from. Their ground keeps following the world. */
  private faunaPlan: { ground: NotingSampler; data: TerrainData; trees: ArrayLike<number>; rocks: number[]; habitat: unknown } | null = null

  /** `changed`: where a reshape moved the ground (null: another world). Animals whose own country is as they planned it live on (#542). */
  private refreshFauna(changed: GroundTiles | null = null): void {
    const data = this.data, trees = plannedTrees(data), habitat = { lake: this.lakeFloor?.habitat(), grottos: this.grottos.layout().map(({ x, z }) => ({ x, z })) }
    const rocks = [this.marsRocks, this.outcroppings, this.lakeFloor].flatMap(s => s ? [...s.obstacles()].flatMap(o => [o.x, o.radius, o.z]) : [])
    const plan = this.faunaPlan
    if (changed && this.fauna && plan && sameValue(plan.data.lava, data.lava, true) && sameValue(plan.data.caves, data.caves, true)
      && sameValue(plan.habitat, habitat) && !changed.meets(plan.ground.asked)
      && !movedThings(plan.trees, trees, TREE_STRIDE, data.size).meets(plan.ground.asked)
      && !movedThings(plan.rocks, rocks, 3, data.size).meets(plan.ground.asked)) {
      this.faunaPlan = { ground: plan.ground, data, trees, rocks, habitat }
      return
    }
    this.fauna?.dispose()
    this.faunaPlan = null
    if (!hasCast(data)) {
      this.fauna = undefined
      return
    }
    const open = openGround(data, [this.marsRocks, this.outcroppings, this.lakeFloor])
    // Every place the animals ask about while they plan is noted, however they ask it.
    const ground = new NotingSampler(data)
    const clear = (x: number, z: number, r: number) => { ground.note(x, z); return open(x, z, r) }
    // Kept for `meetStart`: a link's start stands clear of what the animals plan round (#1065).
    this.faunaClear = clear
    this.fauna = createCast({
      data,
      game: this.game,
      sampler: ground,
      liquidHeightAt: (x, z) => { ground.note(x, z); return this.liquidHeightAt(x, z) },
      clear,
      bare: (x, z, r) => clear(x, z, r) && !this.outcroppings?.drawnOver(x, z, r),
      grassy: (x, z) => { ground.note(x, z); return this.surfaceAt(x, z) === 'grass' },
      lakeHabitat: this.lakeFloor?.habitat(),
      grove: { waterAt: (x, z) => { ground.note(x, z); return this.plantWaterAt(x, z) }, grottos: this.grottos.layout() },
      garden: this.grottos,
    })
    ground.settle()
    this.faunaPlan = { ground, data, trees, rocks, habitat }
    // Before the cover replants, so the grass leaves the new trails bare in one pass.
    this.goatTrails?.update(this.fauna?.goats(), this.game.camera)
  }

  /** The still water level the marsh plants are planted by: each lake's own, NaN in lava and ice.
   * Whatever sits on those plants plans with this too, or it plans for plants that never grew. */
  private readonly plantWaterAt = (x: number, z: number): number => {
    const body = this.liquidBodyAt(x, z)
    return body?.liquid === 'lava' || body?.frozen ? NaN : this.restSurface
  }
  /** The sea, lava lake, rivers and vents drawn from the generated data. */
  private readonly volcanics: Volcanics
  private readonly trees: Trees
  private fireFlora?: ReturnType<typeof createFireFlora>
  private fireFloraMod?: typeof import('./fireFlora/FireFlora')
  private fireFloraImport?: Promise<typeof import('./fireFlora/FireFlora') | undefined>
  private fireFloraRetryAt = 0
  private readonly monument: Monument
  private readonly spaceBases: SpaceBaseSystem
  private readonly spawnPad: MaterializationPad
  private readonly benthic: BenthicReef
  private readonly seabed: SeabedLife
  private readonly sunken: SunkenStructures
  private readonly caves: SpringCaves
  private readonly arches: NaturalArches
  /** The prototype cavern (#288). Builds nothing unless the world has one (terrain.caves). */
  readonly caverns: Caverns
  /** Far terrain as static error-bounded chunks (#762, rtin/), drawn beyond the clipmap's exact rings. */
  readonly rtin: RtinTerrain
  private readonly cascadeFerns: ArchipelagoFerns
  private readonly tropicFlora: TropicFlora
  /** The rock every cave of the world wears: one material for caverns and welded spring hoods. */
  private readonly caveRock: CaveRock
  /** Mushroom grottos on eligible land. */
  private readonly grottos: Grottos
  // Undefined until the first world update after planting, null when no blooms grow.
  private starBlooms?: ReturnType<typeof createStarBlooms>
  private readonly bloomSkin: { skin?: BloomSkin } = {}
  private readonly mireFlora: MireFlora
  /** The bodies whose hulls part the land's foliage this step (issue 710). */
  private readonly partBodies: RAPIER.RigidBody[] = []
  /** Reusable multi-tier procedural biome flora system (active on Desert, #802). */
  readonly biomeFlora: BiomeFloraSystem
  /** Fractured dark basaltic float rocks and crater boulder fields on Mars (#486). */
  private readonly marsRocks: MarsRocks
  /** Monumental 3D instanced biome terrain outcroppings (#762). */
  readonly outcroppings: TerrainOutcroppings
  /** Freshwater lake-floor fallen logs, woven beaver lodges/dams, and spring bubbles (#762). */
  readonly lakeFloor: LakeFloorScenery
  /** Live procedural Glacial Frost-Crowned Bristlecones and Crystalline Ice-Lotuses (#802). */
  readonly glacialFlora: GlacialFlora
  private readonly marsPebbles: MarsPebbles
  private readonly cover: GroundCover
  /** Worn paths where the mountain goats walk (#820): a look, and bare ground for the cover. */
  private readonly goatTrails: GoatTrails
  /** Narrow open joints across bare granite (#820, fissure option A): a look only. */
  private readonly jointSlots: JointSlots
  private staticObstacleCache: TerrainStaticObstacle[] = []
  private staticObstacleVer = -1
  private staticObstacleArches = false
  private staticObstacleCaves = false
  private staticObstacleArchs = false
  private staticObstacleMarsRocks = false
  private staticObstacleOutcroppings = false
  private solidObstacleGrid: SolidObstacleGrid | null = null
  private solidObstacleGridVer = -1
  private solidObstacleGridSprings = false
  private solidObstacleGridRocks = false
  private solidObstacleGridOutcroppings = false
  private landmarksCache: TerrainLandmark[] = []
  private landmarksVer = -1
  private landmarksArches = false
  private landmarksCaves = false
  private landmarksArchs = false
  private landmarksGrottosRef: readonly unknown[] | null = null
  private landmarksSunkenRef: readonly unknown[] | null = null
  private landmarksWorldArch: ArchSite | null = null
  /** This ground's forest as generated, before the arch's clearing. */
  private worldArchTrees: Float32Array | null = null
  /** The sea the arch was last placed for. */
  private worldArchSea: ArchSea | null = null
  /** True while a rebuild stops the sea's glide, on ground about to be replaced. */
  private replacing = false

  constructor(private readonly game: Game, private seed: number) {
    // Single player: waves follow simulated time. Networking may swap in the server clock.
    setWaterClock(() => game.time)
    attachTerrainPbrRenderer(game.renderer)
    // An Alpine boot world's trees: the prep worker paints and grows meanwhile; the forest is
    // planted at the covered entry, when its result can have arrived (trees.ts plantDeferredConifers).
    if (alpineLandscapeEnabled({ settings: currentTerrainSettings() })) void prefetchConiferPrep(!!coniferDeepCrowns.value)
    resetSeamShift()
    this.data = this.generate()
    this.settleGround()
    recordInitialTerrainGeneration(this.lastGenerateMs)
    this.sampler = new HeightSampler(this.data)
    this.look = createTerrainMaterial()
    this.look.setSummit(this.summitHeight())
    this.look.setZoneTop(alpineRevision(this.data.settings) >= 1 ? zoneTop(this.data) : 0)
    this.look.setFissureBeds(!!this.data.graniteFissures)
    this.lightLake()
    this.look.setRoads(this.data.roads, this.data.size, this.data.layout.spawns)
    this.look.setBenchGround(this.data)
    this.syncFireHistory()
    this.meshes = this.makeMeshes(true)
    game.scene.add(this.meshes.group)
    this.colliders = createTerrainColliders(game.world, this.data)
    this.syncIce()
    // Level of detail follows the camera once per frame, after the camera has moved.
    // Warm the actual pool objects so a later rung can reuse their GPU bindings.
    // An inactive clipmap mesh contributes a single triangle under the entry veil.
    const isCoveredIdle = () => (this.game as { coveredIdle?: boolean }).coveredIdle === true
    const isEntryWarming = () => {
      if (typeof document === 'undefined') return false
      const shell = document.querySelector('.mira-shell')
      if (!shell) return false
      const progress = document.querySelector('.entry-warm-progress')
      if (progress && progress !== shell) return true
      if (shell.classList.contains('is-descending')) return true
      const overlay = shell.querySelector?.('.shell-overlay') as HTMLElement | null
      return !!overlay?.inert
    }
    const isFloraActive = () => !game.isPreEntry?.() && (!isCoveredIdle() || isEntryWarming())
    const ensureStarBlooms = () => {
      if (this.starBlooms !== undefined || !isFloraActive()) return
      this.starBlooms = createStarBlooms(game.scene, this.sampler, this.plantWaterAt, this.grottos.layout(), undefined, this.bloomSkin)
    }
    const prefetchFireFlora = (): Promise<typeof import('./fireFlora/FireFlora') | undefined> | undefined => {
      if (this.data.settings.look !== 0 || !isFloraActive()) return undefined
      if (this.fireFloraMod) return Promise.resolve(this.fireFloraMod)
      if (!this.fireFloraImport) {
        if (performance.now() < this.fireFloraRetryAt) return undefined
        const job = import('./fireFlora/FireFlora').then(mod => {
          this.fireFloraMod = mod
          this.fireFloraRetryAt = 0
          return mod
        }).catch(err => {
          if (this.fireFloraImport === job) this.fireFloraImport = undefined
          this.fireFloraRetryAt = performance.now() + 5000
          console.warn('Fire flora module failed to load; will retry later', err)
          return undefined
        })
        this.fireFloraImport = job
      }
      return this.fireFloraImport
    }
    const buildFireFlora = () => {
      if (this.disposed || this.data.settings.look !== 0 || !isFloraActive()) return
      if (this.fireFlora !== undefined || !this.fireFloraMod) return
      this.fireFlora = this.fireFloraMod.createFireFlora(game.scene, game.renderer, this.sampler,
        (x, z) => this.liquidLevelAt(x, z), this.volcanics.banks.current, this.sunDirScratch, game.world)
    }
    const startFireFloraLoad = (): void => {
      if (this.data.settings.look !== 0 || !isFloraActive()) return
      if (this.fireFlora !== undefined) return
      if (this.fireFloraMod) { buildFireFlora(); return }
      const job = prefetchFireFlora()
      if (!job) return
      const data = this.data
      this.fireFlora = null
      void job.then(mod => {
        if (this.disposed || this.data !== data) return
        this.fireFlora = undefined
        if (!mod || game.isPreEntry?.()) return
        buildFireFlora()
      })
    }
    const warmTerrainMeshes = function* (this: ProceduralTerrain): Iterable<THREE.Mesh> {
      if (this.clip) yield* (this.meshes.group.children as THREE.Mesh[])
      if (this.starBlooms) yield* this.starBlooms.precompileMeshes(game.camera)
      if (this.fireFlora) yield* this.fireFlora.precompileMeshes(game.camera)
    }.bind(this)
    this.lodSystem = game.add({
      drawCoveredMinimal: draw => this.look.drawCoveredMinimal(() => this.clip ? this.clip.look.drawCoveredMinimal(draw) : draw()),
      prepareCoveredDraw: () => {
        if (this.disposed) return
        ensureStarBlooms()
        if (this.fireFloraMod) buildFireFlora()
        else void prefetchFireFlora()
      },
      precompileMeshes: warmTerrainMeshes,
      precompileQualityMeshes: warmTerrainMeshes,
      warmCpuDuringBatch: async yieldFrame => {
        if (this.disposed) return
        await this.clip?.field.warmCavity(yieldFrame)
        if (this.disposed) return
        ensureStarBlooms()
        const data = this.data
        const modPromise = prefetchFireFlora()
        if (modPromise) {
          const mod = await modPromise
          if (this.disposed || this.data !== data || !mod) return
          if (this.fireFlora === null) this.fireFlora = undefined
          buildFireFlora()
          await yieldFrame('Fire flora')
        }
      },
      // Bots and their LOD materials may arrive after the camera update in the same frame.
      prepareWorldDraw: () => {
        if (!isCoveredIdle()) this.clip?.field.ensureCavityBuilt()
        this.syncSceneCurve()
      },
      // Before each physics step, and before the vehicles' own steps: carry things across
      // the seam and keep the ground under them.
      fixedUpdate: dt => { this.keepSeam(dt); this.syncIce() },
      // Until something calls afterCamera() itself, do the camera-dependent work here.
      update: dt => {
        if (!isCoveredIdle()) this.clip?.field.ensureCavityBuilt()
        if (!this.cameraLed) this.followCamera()
        ensureStarBlooms()
        this.starBlooms?.update(dt, game.camera.position, this.seam?.player.body.translation(),
          Math.max(0, Math.min(1, this.sunDirScratch.y * 5)))
        if (this.fireFlora && game.isPreEntry?.()) {
          this.fireFlora.dispose()
          this.fireFlora = undefined
        }
        if (this.data.settings.look === 0 && !game.isPreEntry?.() && !isCoveredIdle()) {
          startFireFloraLoad()
          this.fireFlora?.update(dt, game.camera, seaLevel())
        }
      },
    }, 'Terrain and collider')
    this.followCamera = () => {
      {
        // Curved horizon. Every material in the scene must take the same bend or its objects
        // float against the ground, so while the curve is on, the scene is walked every frame
        // (a few hundred objects) and anything new (a joined vehicle, rebuilt particles) is
        // bent too. The sky is left alone. Nothing is touched while the curve is 0.
        updateCurve(game.camera.position, this.size)
        // The open leads nearest the camera, for the ice's look (#892).
        { const plan = this.leads.plan; updateSeaLeadSlots(plan.caps, plan.shapes, plan.shelf, this.data.size, game.camera.position.x, game.camera.position.z, this.iceFrozen ? seaLevel() : NO_SEA_LEVEL, plan) }
        // The caverns nearest the camera, for the shaders' sky access (#715).
        followSkyAccess(game.camera.position.x, game.camera.position.z)
        // After the curve: level of detail also hides chunks that are over the horizon.
        this.meshes.updateLod(game.camera.position)
        this.look.updateRoadCamera(game.camera.position.x, game.camera.position.z)
        // Lava banks (issue 401) go into the ground's shader once, on a world that has them.
        if (this.volcanics?.banksWanted) { this.look.setLavaBanks(); this.clip?.look.setLavaBanks() }
        this.look.setSea(seaLevel())
        // Both materials use the same rolling road texture.
        this.clip?.look.setSea(seaLevel())
        this.maybeResyncSurfBreaks()
        if (!this.skyMesh || this.skyMesh.parent !== game.scene) {
          this.skyMesh = null
          for (const o of game.scene.children) {
            if (o instanceof AlienSkyMesh) { this.skyMesh = o; break }
          }
        }
        if (!this.sunLight || this.sunLight.parent !== game.scene) {
          this.sunLight = null
          for (const o of game.scene.children) {
            if (o instanceof THREE.DirectionalLight) { this.sunLight = o; break }
          }
        }
        const sun = this.skyMesh?.sunDirection.value ?? this.sunLight?.position
        if (sun) {
          this.sunDirScratch.copy(sun)
          if (this.sunDirScratch.lengthSq() > 1e-6) this.sunDirScratch.normalize()
          else this.sunDirScratch.set(0, 1, 0)
          const daylight = Math.max(0, Math.min(1, this.sunDirScratch.y * 5))
          this.look.setSun(this.sunDirScratch, daylight)
          this.clip?.look.setSun(this.sunDirScratch, daylight)
          this.spaceBases?.setDaylight(daylight)
          this.glacialFlora?.setDaylight(daylight)
          // Sunlight on open level ground, none once it has set: drives cold water spring cave
          // upward daylight bounce on both production and beta (#660) and dry cavern mouth bounce
          // while light.caveBounce > 0 (#602).
          if (this.caveRock) {
            const onGround = this.caveRock.sunOnGround.value
            if (this.sunLight && this.sunDirScratch.y > 0) onGround.copy(this.sunLight.color).multiplyScalar(this.sunLight.intensity * this.sunDirScratch.y)
            else onGround.setRGB(0, 0, 0)
            if (caveBounce.value > 0) {
              const g = groundColour(this.data.settings.look, 'dust')
              this.caveRock.outsideGround.value.set(g[0], g[1], g[2])
              this.caverns?.setSun(this.sunDirScratch)
            }
          }
          // The sky light the cave fill reads (#602), and the mouth's horizon colour for the cave's
          // sky ambient (#644); nothing while both are off.
          if (this.caveRock && (caveBounce.value > 0 || caveMouthSky.value > 0)) {
            if (!this.skyHemi || this.skyHemi.parent !== game.scene) {
              this.skyHemi = null
              for (const o of game.scene.children) if (o instanceof THREE.HemisphereLight) { this.skyHemi = o; break }
            }
            const sky = this.skyHemi
            if (sky) this.caveRock.skyLight.value.set(sky.color.r * sky.intensity, sky.color.g * sky.intensity, sky.color.b * sky.intensity)
            else this.caveRock.skyLight.value.set(0, 0, 0)
            if (caveMouthSky.value > 0) {
              this.caverns?.setMouthSky()
              this.caves?.setMouthSky()
            }
          }
        }
      }
    }
    let skyExposureParam = params.get('sky.exposure')
    const dayExposure = () => {
      if (!skyExposureParam) skyExposureParam = params.get('sky.exposure')
      return Number(skyExposureParam?.value ?? game.renderer.toneMappingExposure)
    }
    this.volcanics = game.add(new Volcanics(
      game.scene, this.sampler,
      () => game.renderer.toneMappingExposure,
      dayExposure,
      game.camera,
      () => (game as { coveredIdle?: boolean }).coveredIdle === true,
      game.world,
      true,
    ), 'Lava and sea')
    // The first open leads of a visit build their shaders behind the settings veil, never in view (#1019).
    this.volcanics.veil = (label, apply) => {
      if (game.quality) game.quality.preparePostChange(label, apply)
      else apply()
    }
    if (this.volcanics.banksWanted) { this.look.setLavaBanks(); this.clip?.look.setLavaBanks() }
    // Water stands in each seabed dome's moonpool, at its air pocket's inner level, a little wider
    // than the hole so its edge tucks under the floor (#542).
    const moonpools = (pockets: readonly DryPocket[]) => this.volcanics.setMoonpools(pockets.map(p => ({ x: p.x, y: p.waterY, z: p.z, radius: p.wellR + 0.6 })))
    this.offDryPockets = onDryPockets(moonpools)
    if (dryPockets().length) moonpools(dryPockets())
    // Slice the field build across the boot world's first frames.
    if (this.needsWaterLevelMap()) this.ensureWaterLevelMap()
    else clearWaterLevelMap()
    this.trees = game.add(new Trees(game.scene, this.sampler, game.camera, game.world), 'Trees')
    this.trees.setRenderer(() => game.renderer)
    this.monument = game.add(new Monument(game.scene, game.world, this.sampler, game.camera, true, true), 'Landmark')
    this.spaceBases = game.add(new SpaceBaseSystem(game.scene, game.world, this.sampler, game.camera, true), 'Space bases')
    this.spawnPad = game.add(new MaterializationPad(game.scene, this.sampler, game.camera), 'Materialization pad')
    this.benthic = game.add(new BenthicReef(game.scene, game.world, this.sampler, game.camera, true, true), 'Benthic reef')
    this.seabed = game.add(new SeabedLife(game.scene, this.sampler, game.camera, game.world, this.look, true), 'Seabed life')
    this.sunken = game.add(new SunkenStructures(game.scene, game.world, this.sampler, game.camera, true), 'Sunken structures')
    this.caveRock = createCaveRock(this.look)
    this.caves = game.add(new SpringCaves(game.scene, game.world, this.sampler, game.camera, this.look, this.caveRock, true, true), 'Spring caves')
    this.arches = game.add(new NaturalArches(game.scene, game.world, this.sampler, game.camera, this.look), 'Natural arches')
    this.caverns = game.add(new Caverns(game.scene, game.world, this.sampler, game.camera, this.look, this.caveRock, Boolean(game.camera), true, () => this.clip?.look.material ?? null), 'Caverns')
    this.rtin = game.add(new RtinTerrain(game.scene, this.sampler, game.camera as THREE.PerspectiveCamera | undefined,
      () => this.clip?.look.material ?? null, () => this.clip?.field.farReach.value ?? 0,
      () => game.renderer?.domElement?.height ?? 900, () => this.terrainWorker()), 'Far terrain')
    // Sky access in every cavern (#715): built with the world, under the entry cover.
    this.buildSkyAccess()
    this.cascadeFerns = game.add(new ArchipelagoFerns(game.scene, this.sampler, game.camera, game.world), 'Cascade ferns')
    this.tropicFlora = game.add(new TropicFlora(game.scene, this.sampler, game.camera, () => game.renderer, game.world), 'Tropic flora')
    this.grottos = game.add(new Grottos(game.scene, game.world, this.sampler, game.camera, (x, z) => this.liquidHeightAt(x, z), (x, z) => this.liquidKindAt(x, z) !== null, true), 'Grottos')
    this.mireFlora = game.add(new MireFlora(game.scene, this.sampler, game.camera,
      isFloraActive, () => this.grottos.layout(), this.plantWaterAt, (x, z) => this.liquidHeightAt(x, z), () => this.sunDirScratch.y, game.world), 'Mire flora')
    this.biomeFlora = game.add(new BiomeFloraSystem(game.scene, game.world, this.sampler, game.camera, (x, z) => this.liquidHeightAt(x, z), (x, z) => this.liquidKindAt(x, z) !== null), 'Biome flora')
    this.biomeFlora.setRenderer(() => game.renderer)
    this.marsRocks = game.add(new MarsRocks(game.scene, game.world, this.sampler, game.camera, true), 'Mars basalt rocks')
    this.outcroppings = game.add(new TerrainOutcroppings(game.scene, game.world, this.sampler, game.camera, DEFAULT_OUTCROP_RECIPES, true), 'Terrain outcroppings')
    this.lakeFloor = game.add(new LakeFloorScenery(game.scene, game.world, this.sampler, game.camera), 'Lake floor scenery')
    this.glacialFlora = game.add(new GlacialFlora(game.scene, this.sampler, game.camera, game.world), 'Glacial flora')
    this.glacialFlora.setRenderer(() => game.renderer)
    // After the trees and the rocks: the animals plan their routes round both.
    this.refreshFauna()
    this.marsPebbles = game.add(new MarsPebbles(game.scene, this.sampler, game.camera, this.look, () => this.clip?.field ?? null), 'Mars pebbles')
    this.goatTrails = new GoatTrails(game.scene, this.sampler)
    this.jointSlots = new JointSlots(game.scene, this.sampler)
    this.goatTrails.update(this.fauna?.goats(), game.camera)
    this.cover = game.add(new GroundCover(
      game.scene, this.sampler, game.camera,
      () => game.renderer.toneMappingExposure / Math.max(1e-3, dayExposure()),
      this.look,
      () => this.grottos.footprints,
      coverMergeSupported(game.renderer),
      () => this.goatTrails.map,
    ), 'Ground cover')
    // The cover thins under drawn snow (#807), read with the noise backend surfaceAt uses.
    this.cover.snowF16 = () => {
      const r = game.renderer as unknown as { backend?: { isWebGPUBackend?: boolean }; hasFeature?: (name: string) => boolean }
      return shaderF16Enabled.value && r?.backend?.isWebGPUBackend !== false && typeof r?.hasFeature === 'function' && r.hasFeature('shader-f16') === true
    }
    this.clip?.look.setCoverShade(this.look.coverShade)
    const scene = game.scene
    const coverVehicles: THREE.Object3D[] = []
    this.cover.setVehicles(() => collectGroundCoverVehicles(scene, coverVehicles))

    this.unsubscribe = params.onChange((id) => {
      // Only the terrain that owns the history follows the slider: a terrain being replaced never reloads its old world (#685).
      if (id === terrainFireHistory.def.id) { if (fireHistoryOwner() === this) this.syncFireHistory(); return }
      if (id === terrainClipmap.def.id) {
        const apply = () => { if (!this.disposed && !!this.clip !== !!terrainClipmap.value) this.replaceMeshes() }
        if (game.quality) game.quality.preparePostChange('Applying terrain detail', apply)
        else apply()
        return
      }
      if (id === captureFarObjects.def.id) {
        if (this.lastRenderQuality) this.setRenderQuality(this.lastRenderQuality)
        return
      }
      // The sea kind only recolours: no regeneration.
      if (id === worldSeaKind.def.id || id === waterSeaFrozen.def.id) {
        if (id === worldSeaKind.def.id) this.lightLake()
        this.waterLevelMapVersion = -1
        this.waterLevelMapWhole = false
        this.waterLevelMapBuild++
        clearWaterLevelMap()
        this.ensureWaterLevelMap()
        this.tropicFlora.rebuild()
        // After the rest of a preset or a room's settings, which arrive in the same step.
        queueMicrotask(() => this.reseatWorldArch())
      }
      // The world arch (#993) reserves ground: trees, rocks and ground cover keep off its plinth and
      // the corridor through it, and that is decided when the world is planted. So turning it on or
      // off in a built world rebuilds the world like any other terrain setting; without this the
      // arch rose with the forest still standing in its doorway (first drives, 24 December 2026).
      if (!TERRAIN_PARAM_IDS.has(id) && id !== worldArch.def.id) return
      if (id === worldSeed.def.id) this.seed = worldSeed.value
      this.queueRebuild()
    })
    this.unsubscribeSeaLevel = onSeaSettled(() => {
      this.waterLevelMapVersion = -1
      this.waterLevelMapWhole = false
      this.ensureWaterLevelMap()
      this.tropicFlora.syncSeaLevel()
      this.reseatWorldArch()
    })
  }

  private static readonly isSkyMesh = (o: unknown) => o instanceof AlienSkyMesh

  private syncSceneCurve(): void {
    const round = curveParam.value > 0
    if (round || this.wasRound) {
      this.lastCurveNodesVisited = syncCurveObject(this.game.scene, round, ProceduralTerrain.isSkyMesh)
      this.wasRound = round
    }
  }

  private generate(): TerrainData {
    const spanStart = longFrames.start()
    try {
      longFrames.event('terrain.generate')
      const t = performance.now()
      this.builtKey = ProceduralTerrain.key(this.seed, currentTerrainSettings())
      this.standing = ProceduralTerrain.groundKey(this.seed, currentTerrainSettings())
      const arch = archSeatNow()
      if (arch) this.worldArchSea = arch.sea
      const data = generateTerrain(this.seed, currentTerrainSettings(), { ...(arch ? { arch: archOnPlanet(arch) } : {}), sculpt: currentSculpt(), ...(hasPaths(currentPaths()) ? { paths: currentPaths(), pathTuning: pathTuning() } : {}), scatter: currentScatter(), scatterKeepOut: currentKeepOut() })
      configureWorldWater(data.size, this.seed)
      this.syncSurfBreaks(data)
      // The far row and column are the image of the first: make them identical so the
      // height field, mesh and collider are exactly periodic.
      this.lastSeamCorrection = sealSeam(data)
      this.lastGenerateMs = performance.now() - t
      return data
    } finally {
      longFrames.end('terrain.generate', spanStart)
    }
  }

  private summitHeight(): number {
    return this.data.layout.summitHeight
  }

  private colliderX = 0
  private colliderZ = 0
  private seam: SeamFollowers | null = null

  /**
   * Tell the terrain who lives on it, so a wrapping world can carry them across its seam.
   * `player` is the vehicle this client drives; `camera` follows it; `others` are every
   * other vehicle simulated here (bots, and remote players near enough to be physical).
   */
  followSeam(followers: SeamFollowers): void {
    this.seam = followers
  }

  /**
   * The wrapping world, each physics step.
   *
   *  1. The player stays inside the tile. A few metres past an edge they are moved a whole
   *     tile back, with the camera, keeping velocity: the ground there is the same ground,
   *     so nothing is seen or felt.
   *  2. Every other vehicle is kept at its image nearest the player, so a bot chasing across
   *     the seam, or a friend just over it, is beside the player and can be rammed.
   *  3. The collider is a window of ground centred near the player (the tile plus a margin),
   *     rebuilt when the player has moved about 100 m, so those others have ground too.
   */
  private readonly otherBodiesScratch: RAPIER.RigidBody[] = []
  /** The wheels of the vehicle that owns a body, by the vehicle's own wheel contract (issue 625). */
  private readonly wheelsOf: FloraWheels = body => {
    const f = this.seam
    if (!f) return undefined
    if (f.player.body === body) return f.player.getWaterWheels?.()
    const others = f.others()
    for (let i = 0; i < others.length; i++) if (others[i].body === body) return others[i].getWaterWheels?.()
    return undefined
  }

  private keepSeam(dt: number): void {
    const f = this.seam
    const size = this.data.size
    if (!f) return
    const half = size * 0.5
    const p = f.player.body.translation()
    // Hysteresis: 4 m past the edge, so a vehicle driving along the seam is not flipped
    // back and forth every step.
    const dx = p.x > half + 4 ? -size : p.x < -half - 4 ? size : 0
    const dz = p.z > half + 4 ? -size : p.z < -half - 4 ? size : 0
    if (dx || dz) {
      longFrames.event('terrain.seam.wrap')
      f.player.shiftBy(dx, dz)
      f.camera?.shift(dx, dz)
      // The ground cover follows the camera: carry it too rather than replant it, and move the
      // ground's shading patterns back by the tile so none of them changes (#784).
      this.cover.shiftTile(dx, dz)
      if (carrySeamShift(dx, dz, size)) longFrames.event('terrain.seam.shadeReset')
    }
    const px = p.x + dx
    const pz = p.z + dz
    const pv = f.player.body.linvel()
    const wpx = px >= -half && px < half ? px : wrapCoord(px, size)
    const wpz = pz >= -half && pz < half ? pz : wrapCoord(pz, size)
    this.seabed.setVehicle(wpx, p.y, wpz, Math.sqrt(pv.x * pv.x + pv.y * pv.y + pv.z * pv.z), pv.x, pv.z)
    const others = f.others()
    const otherBodies = this.otherBodiesScratch
    otherBodies.length = 0
    for (let i = 0; i < others.length; i++) {
      const v = others[i]
      if (v === f.player || !v.body.isValid()) continue
      const t = v.state ? v.state.translation() : v.body.translation()
      const dxo = t.x - px
      const dzo = t.z - pz
      const ox = dxo >= -half && dxo < half ? 0 : nearestImage(t.x, px, size) - t.x
      const oz = dzo >= -half && dzo < half ? 0 : nearestImage(t.z, pz, size) - t.z
      if (ox || oz) v.shiftBy(ox, oz)
      this.seabed.addMover(v.body)
      otherBodies.push(v.body)
    }
    if (Math.abs(px - this.colliderX) > 96 || Math.abs(pz - this.colliderZ) > 96) this.moveCollider(px, pz)
    // Behind a crossing's picture what it does not show is met only once it is seen (#993).
    const unseen = this.unseen, hidden = unseen?.hiding === true
    unseen?.follow(px, pz)
    this.trees.syncColliders(px, pz, unseen?.trunk)
    this.spaceBases.syncColliders(px, pz, otherBodies)
    if (!unseen) this.syncScenery(px, pz, otherBodies)
    else if (!hidden) unseen.during(() => this.syncScenery(px, pz, otherBodies))
    // Every hull near the camera, for the ferns' and rosettes' leaves to part round (issue 710).
    this.partBodies.length = 0
    this.partBodies.push(f.player.body, ...otherBodies)
    publishLandHulls(this.partBodies, this.sampler.data.size)
    if (scenerySpringPhysics.value > 0 && !hidden) {
      this.trees.interact(f.player.body, dt, otherBodies)
      // Giant ferns and Astra living biome flora on jointed springs (issue 710, #802).
      this.cascadeFerns.stepSprings(f.player.body, dt, otherBodies)
      this.tropicFlora.stepSprings(f.player.body, dt, otherBodies)
      this.mireFlora.stepSprings(f.player.body, dt, otherBodies)
      this.biomeFlora.stepSprings(f.player.body, dt, otherBodies)
      this.fireFlora?.stepSprings(f.player.body, dt, otherBodies)
      this.glacialFlora.stepSprings(f.player.body, dt, otherBodies)
      this.grottos.interact(f.player.body, dt, otherBodies, this.wheelsOf)
      this.seabed.interact(f.player.body, dt)
      this.benthic.interact(f.player.body, dt)
      // The soft reef's and vent tube worms' jointed springs (issue 710): every vehicle in one pass.
      this.benthic.stepSprings(f.player.body, dt, otherBodies)
      this.seabed.stepSprings(f.player.body, dt, otherBodies)
      for (let i = 0; i < otherBodies.length; i++) {
        this.seabed.interact(otherBodies[i], dt)
        this.benthic.interact(otherBodies[i], dt)
      }
    } else {
      this.grottos.checkColliderContacts(f.player.body, otherBodies)
    }
    otherBodies.length = 0
  }

  private syncScenery(px: number, pz: number, otherBodies: RAPIER.RigidBody[]): void {
    this.seabed.syncColliders(px, pz)
    this.monument.syncColliders(px, pz, otherBodies)
    this.benthic.syncColliders(px, pz)
    this.sunken.syncColliders(px, pz)
    this.caves.syncColliders(px, pz, otherBodies)
    this.arches.syncColliders(px, pz)
    this.caverns.syncColliders(px, pz, otherBodies)
    this.grottos.syncColliders(px, pz, otherBodies)
    this.tropicFlora.syncColliders(px, pz)
    this.mireFlora.syncColliders(px, pz)
    this.biomeFlora.syncColliders(px, pz)
    this.fireFlora?.syncColliders(px, pz)
    this.glacialFlora.syncColliders(px, pz)
    this.marsRocks.syncColliders(px, pz, otherBodies)
    this.outcroppings.syncColliders(px, pz, otherBodies)
    this.lakeFloor.syncColliders(px, pz)
  }

  /** From a crossing until its world is shown (#993): what its picture does not show is not solid. Null at any other time. */
  unseen: UnseenSolids | null = null
  private unpictured<T>(make: () => T): T {
    if (!this.unseen) return make()
    let made!: T
    this.unseen.during(() => { made = make() })
    return made
  }

  /** The frozen sea's slab, when the sea is frozen; see seaIce.ts. */
  private ice: RAPIER.Collider | null = null
  private iceFrozen = false
  private iceX = NaN
  private iceZ = NaN
  private iceSea = NaN
  private iceDirty = true
  /** The ice sheet's top on solid ice, or -Infinity when the sea is open. */
  private iceTop = -Infinity
  /** Open leads in the frozen sea (#892): the plan, and the ice top on the terrain's grid (null with no leads, when the ice is the flat slab). */
  private readonly leads = new LeadKeeper()
  /** Plan the leads again when the world, the settled sea level or their shape changes, and hand them to the ice, the map and the animals. */
  private syncLeads(frozen: boolean): void {
    if (!this.leads.sync(this.data, this.version, frozen)) return
    const { plan, tops } = this.leads
    setSeaLeads(Boolean(tops), (x, z) => leadEdgeAt(plan, x, z), tops ? shelfGeometry(this.data, plan, tops) : null, plan, tops ? leadWallTiles(plan) : [])
    this.liquidCacheCount = 0
  }
  /** The ice top at (x, z): the sheet, shelving down into each open lead (-Infinity under open water or with no frozen sea). */
  private iceTopHere(x: number, z: number): number {
    if (!(this.iceTop > -Infinity)) return -Infinity
    const { tops, lift } = this.leads
    if (!tops) return this.iceTop
    const top = iceTopAt(this.data, tops, x, z) + lift
    return top < this.iceTop - LEAD_WATER_EPS ? top : this.iceTop
  }
  /** Keep the ice with the heightfield's window and the sea level, or remove it. */
  private syncIce(): void {
    const frozen = seaFrozen() && this.data.settings.dry <= 0 && (worldSeaKind.value as number) === 1
    this.syncLeads(frozen)
    const sea = frozen ? seaLevel() : NaN
    const tops = this.leads.tops, plannedAt = tops ? this.leads.plan.sea : null
    if (!this.iceDirty && frozen === this.iceFrozen && tops === this.iceBuiltTops && (!frozen || (this.colliderX === this.iceX && this.colliderZ === this.iceZ))) {
      if (!frozen || sea === this.iceSea) return
      // Only the sea moved (a glide): the same ice, carried with it. What sleeps on it has to feel it go.
      if (this.ice) {
        raiseSeaIceCollider(this.ice, sea, plannedAt)
        this.game.world.forEachRigidBody(wakeSleeper)
        this.iceSea = this.iceTop = sea
        return
      }
    }
    this.iceDirty = false
    this.iceFrozen = frozen
    this.iceBuiltTops = tops
    this.iceX = this.colliderX; this.iceZ = this.colliderZ; this.iceSea = sea
    if (this.ice) { this.game.world.removeCollider(this.ice, true); this.ice = null }
    if (frozen) {
      this.ice = createSeaIceCollider(this.game.world, this.data, this.colliderX, this.colliderZ, sea, tops ?? undefined)
      if (plannedAt !== null) raiseSeaIceCollider(this.ice, sea, plannedAt)
    }
    this.iceTop = frozen ? sea : -Infinity
  }
  private iceBuiltTops: Float32Array | null = null

  private moveCollider(x: number, z: number): void {
    const spanStart = longFrames.start()
    try {
      longFrames.event('terrain.collider.move')
      const cell = this.data.cell
      this.colliderX = Math.round(x / cell) * cell
      this.colliderZ = Math.round(z / cell) * cell
      this.colliders = recenterTerrainColliders(this.game.world, this.colliders ?? [], this.data, this.colliderX, this.colliderZ)
    } finally {
      longFrames.end('terrain.collider.move', spanStart)
    }
  }

  /** Colours, snow and glow for this kind of world and its sea. */
  private lightLake(): void {
    const lake = this.data.lava.lake
    const kind = this.data.settings.kind
    const hot = kind === KIND_VOLCANIC
    // The adopted terrain seed can still differ from the next requested seed. Glacial ice
    // fields and Sierra granite faces (#762) both read these seeded phases.
    {
      const phases = glacialFieldPhases(this.data.seed)
      this.glacialPhases = phases
      this.look.setGlacialField(phases)
      this.clip?.look.setGlacialField(phases)
    }
    // Keep the near clipmap and the distant terrain on the same snow and rock profile.
    const valley = alpineValleyActive(this.data)
    const landscape = alpineLandscapeEnabled(this.data)
    if (this.clip) {
      this.clip.look.setLook(this.data.settings.look, worldSeaKind.value === 0, hot && !!lake, this.snowHeight(), valley, landscape, this.data.settings.alpineRelief)
      if (lake && hot) this.clip.look.setLake(lake.x, lake.z, lake.radius, lake.surface)
      else this.clip.look.setLake(0, 0, 0, -1000)
    }
    if (lake && hot) this.look.setLake(lake.x, lake.z, lake.radius, lake.surface)
    else this.look.setLake(0, 0, 0, -1000)
    // A landlocked world's lakes and tarns shade their beds and banks by their own waterline (#762).
    const inland = inlandWaterFor(this.data, seaLevel(), worldSeaKind.value)
    // Frozen shores also occur on sea worlds, independently of the lakebed palette.
    this.look.setInlandWater(inland, this.data); this.clip?.look.setInlandWater(inland, this.data)
    // Snow starts at a share of the summit's height set by the recipe: alpine worlds carry
    // it from a third of the way up, an ice moon from the shore, most worlds not at all.
    this.look.setLook(this.data.settings.look, worldSeaKind.value === 0, hot && !!lake, this.snowHeight(), valley, landscape, this.data.settings.alpineRelief)
  }

  /** Height where snow starts, or a huge number on a world with none. */
  private snowHeight(): number {
    return terrainSnowHeight(this.data)
  }

  /** Index of this world's look into the ground palettes (palettes.ts). */
  lookIndex(): number {
    return this.data.settings.look
  }

  /** Alpine terrain revision (`terrain.alpineRevision`), used to match Sierra meadow dust and surfaces (#794). */
  alpineRevision(): number {
    return alpineRevision(this.data.settings)
  }

  isFreshwaterSea(): boolean {
    return hasGlacialBasin(this.data)
  }

  /**
   * What the ground is made of at (x, z): the CPU's reading of the rules the material draws
   * with (see surface.ts). Two grid reads, a height and a normal; no allocation.
   */
  surfaceAt(x: number, z: number): SurfaceKind {
    // One combined height + normal lookup instead of separate heightAt/normalAt calls.
    const height = this.sampler.heightAndNormalAt(x, z, this.surfaceNormal)
    // A frozen sea is ice underfoot: the tyre marks, sound and grip all read it as ice.
    if (height < this.iceTopHere(x, z) || height < this.inlandIceHeightAt(x, z)) return 'ice'
    const data = this.data
    const size = data.size
    const look = data.settings.look
    const style = terrainRoadStyle.value as number
    let padDistSq = Infinity
    const spawns = data.layout.spawns
    const halfSize = size * 0.5
    for (let s = 0; s < spawns.length; s++) {
      const sp = spawns[s]
      let dx = sp.x - x
      if (dx > halfSize || dx < -halfSize) dx = wrapDelta(x, sp.x, size)
      let dz = sp.z - z
      if (dz > halfSize || dz < -halfSize) dz = wrapDelta(z, sp.z, size)
      const d2 = dx * dx + dz * dz
      if (d2 < padDistSq) padDistSq = d2
    }
    // Share wrapped cell coordinates across both volcanic and roadDist bilinear grid samples.
    const n = data.resolution
    const invCell = 1 / data.cell
    const wx = x >= -halfSize && x < halfSize ? x : wrapCoord(x, size)
    const wz = z >= -halfSize && z < halfSize ? z : wrapCoord(z, size)
    const gx = (wx + halfSize) * invCell
    const gz = (wz + halfSize) * invCell
    let ix = Math.floor(gx)
    let iz = Math.floor(gz)
    if (ix > n - 2) ix = n - 2
    if (iz > n - 2) iz = n - 2
    const fx = gx - ix
    const fz = gz - iz
    const idx = iz * n + ix
    const vol = data.volcanic
    const vTop = vol[idx] + (vol[idx + 1] - vol[idx]) * fx
    const vBot = vol[idx + n] + (vol[idx + n + 1] - vol[idx + n]) * fx
    const rd = data.roadDist
    const rTop = rd[idx] + (rd[idx + 1] - rd[idx]) * fx
    const rBot = rd[idx + n] + (rd[idx + n + 1] - rd[idx + n]) * fx

    const q = this.surfaceQuery
    q.look = look
    q.slope = 1 - this.surfaceNormal.y
    q.height = height
    q.sea = seaLevel()
    q.lavaSea = worldSeaKind.value === 0
    q.snowHeight = this.snowHeight()
    q.volcanic = vTop + (vBot - vTop) * fz
    q.roadDist = rTop + (rBot - rTop) * fz
    // Same rule as the material's applyRoadStyle: 1 forces made roads, 2 forces tracks.
    q.madeRoad = style === 1 || (style === 0 && paletteFor(look).track === 0)
    q.padDist = padDistSq < Infinity ? Math.sqrt(padDistSq) : Infinity
    // Pass local liquid water depth so submerged inland lakebeds and riverbeds classify as
    // soft sediment rather than alpine snow or rock (#517).
    if (this.liquidKindAt(x, z) === 'water') {
      const liqY = this.liquidHeightAt(x, z)
      q.waterDepth = Number.isFinite(liqY) && liqY > height ? liqY - height : 0
    } else {
      q.waterDepth = 0
    }
    q.obsidianZone = look === LOOK_KALRAITH ? kalraithObsidianZone(x, z, data.size) : 0
    const rev = alpineRevision(data.settings)
    const zt = look === 2 && rev >= 1 ? zoneTop(data) : 0
    q.alpineRev = rev
    q.zoneTop = zt
    if (look === LOOK_GLACIAL) {
      q.snowCover = 0
      const land = smoothstep(0, 1, height - q.sea)
      q.glacialIce = land > 0 ? sampleGlacialField(x, z, size, this.glacialPhases) * land : 0
    } else {
      q.glacialIce = undefined
      const sq = this.snowQuery
      const shift = seamShift.value as THREE.Vector2
      const renderer = this.game.renderer as unknown as {
        backend?: { isWebGPUBackend?: boolean }
        hasFeature?: (name: string) => boolean
      } | undefined
      const useF16 = shaderF16Enabled.value
        && renderer?.backend?.isWebGPUBackend !== false
        && typeof renderer?.hasFeature === 'function'
        && renderer.hasFeature('shader-f16') === true
      const ascent = alpineLandscapeEnabled(data)
      const relief = data.settings.alpineRelief ?? 0
      const needsCavity = look === 2 && ascent && (relief === 4 || relief === 3)
      const cavityOn = needsCavity && (this.clip?.field.cavity.value ?? 0) > 0.5
      sq.x = x
      sq.y = height
      sq.z = z
      sq.seamShiftX = shift.x
      sq.seamShiftZ = shift.y
      sq.nx = this.surfaceNormal.x
      sq.ny = this.surfaceNormal.y
      sq.nz = this.surfaceNormal.z
      sq.look = look
      sq.snowHeight = q.snowHeight
      sq.summit = this.summitHeight()
      sq.zoneTop = zt
      sq.alpineAscent = ascent
      sq.alpineRelief = relief
      sq.alpineRev = rev
      sq.blendWidth = terrainBlendWidth.value
      sq.cavity = cavityOn ? sampleCavity(cachedCavity(data), size, data.cell, x, z) : 0
      sq.roadDist = q.roadDist
      sq.useF16 = useF16
      sq.zoneSnowOn = zoneSnowOn.value
      sq.zoneSnowLine = zoneSnowLine.value
      sq.zoneSnowSoftness = zoneSnowSoftness.value
      sq.zoneSnowAspect = zoneSnowAspect.value
      sq.zoneSnowHold = zoneSnowHold.value
      sq.zoneWindScour = zoneWindScour.value
      q.snowCover = evalTerrainSnowCover(sq)
    }
    return classifySurface(q)
  }

  /**
   * While true, a change of world rebuilds in slices across frames instead of in one go, with
   * the heights generated off the main thread. The shell sets it while the galaxy covers the
   * world, where a half-built world cannot be seen. See regenerateStaged.
   */
  staged = false
  /** Milliseconds of a staged rebuild's work a frame; unset, 5. A crossing holding a vehicle gives it more. */
  stagedBudgetMs: number | (() => number) | undefined
  /**
   * For the next staged rebuild alone (#993): a vehicle is held for this ground, so it begins behind the
   * draw of the frame that asked for it, and the bases the vehicle must meet come down in the same piece.
   */
  stagedAtOnce = false
  /** The rebuild in progress, if any. A newer one supersedes it. */
  private building = 0
  private built: Promise<void> = Promise.resolve()
  /** True when the ground is the one in the parameters: no rebuild is queued or in progress. */
  get ready(): boolean { return this.building === 0 && !this.pending }
  /** Resolves when the world in the parameters is fully built (now, if it already is). */
  whenReady(): Promise<void> { return this.built }

  /** Worlds generated off the main thread, by seed and settings, and the requests in flight. */
  private readonly prepared = new Map<string, TerrainResult & { rtinFinest: number }>()
  private readonly preparing = new Map<string, Promise<void>>()
  private worker: Worker | null | undefined
  /** The terrain worker, made on first use; null where workers cannot run or this one broke. */
  terrainWorker(): Worker | null {
    if (this.worker === undefined) {
      try { this.worker = typeof Worker === 'undefined' ? null : new Worker(new URL('./terrainWorker.ts', import.meta.url), { type: 'module' }) } catch { this.worker = null }
    }
    return this.worker
  }
  /** A world is its seed, its settings, any ground the player shaped by hand (sculpt.ts), any roads and rivers they laid (playerPaths.ts) and any plants they painted (scatter.ts). */
  private static key(seed: number, settings: TerrainSettings, work = handWork()): string {
    const planted = `${scatterKey(work.scatter)}${keepOutKey(work.keepOut)}`
    return `${ProceduralTerrain.groundKey(seed, settings, work.sculpt, work.paths, work.arch)}${planted}${archPart(work.arch, planted)}`
  }
  /** The part of it that decides the heights: not the plants. */
  private static groundKey(seed: number, settings: TerrainSettings, sculpt = currentSculpt(), laid = currentPaths(), arch = archSeatNow()): string {
    const shape = sculptKey(sculpt), paths = pathsKey(laid)
    return `${seed | 0}:${JSON.stringify(settings)}:${shape}${paths ? `:${paths}` : ''}${archPart(arch, shape + paths)}`
  }
  /** What the ground now standing was made with. */
  private standing = ''
  madeWith(sculpt: readonly SculptStamp[], paths: PlayerPaths): boolean {
    return this.standing === ProceduralTerrain.groundKey(this.seed, currentTerrainSettings(), sculpt, paths)
  }

  /**
   * Start generating a world off the main thread before it is asked for: the shell calls this
   * at the tap on a planet, so the heights are ready by the time the dive reaches the air.
   * A later rebuild for the same seed and settings uses the result instead of generating.
   * The worker builds the far RTIN chunks in the same job (#762), so they arrive with the heights.
   * `work`: what was made there by hand. Unsaid, it is what the world being played is made with, so
   * whoever prepares another world says it: this one's would be asked for, and never used (#993).
   */
  prepare(seed: number, settings: TerrainSettings = currentTerrainSettings(), work = handWork()): Promise<void> {
    // An Alpine world's trees: paint the needle atlas and grow the variants in their own worker
    // meanwhile (coniferPrep.ts); the rebuild waits for them briefly before planting.
    if (alpineLandscapeEnabled({ settings })) void prefetchConiferPrep(!!coniferDeepCrowns.value)
    const key = ProceduralTerrain.key(seed, settings, work)
    if (this.prepared.has(key)) return Promise.resolve()
    const known = this.preparing.get(key)
    if (known) return known
    const spanStart = longFrames.start()
    try {
      const worker = this.terrainWorker()
      if (!worker) return Promise.resolve()
      longFrames.event('terrain.worker.request')
      const rtinFinest = Number(rtinFinest_.value) || 1
      const rtinLevels = rtinOn.value > 0.5 ? levelsDownTo(rtinFinest) : undefined
      // Any failure leaves the world to be generated on the main thread (rebuildSteps); a worker
      // that could not run or went silent is not used again.
      const job = requestTerrain(worker, key, seed, settings, undefined, rtinLevels, work.sculpt, work.paths, work.scatter, work.keepOut, work.arch).then(result => {
        this.preparing.delete(key)
        if ('data' in result) {
          // Two worlds at most: the one being entered and perhaps the room's own.
          if (this.prepared.size >= 2) this.prepared.delete(this.prepared.keys().next().value!)
          this.prepared.set(key, { ...result, rtinFinest })
        } else if ('broken' in result) {
          console.warn('Terrain worker unavailable; generating on the main thread.', result.broken)
          if (this.worker === worker) { worker.terminate(); this.worker = null }
        } else console.warn('Terrain worker failed; generating on the main thread.', result.failed)
      })
      this.preparing.set(key, job)
      return job
    } finally {
      longFrames.end('terrain.worker.prepare', spanStart)
    }
  }

  /** Rebuild heights, mesh and collider in place, then notify listeners. */
  /**
   * Sky access (#715): milliseconds of work the last world's grids took in all (spread over frames),
   * milliseconds spent at world build (laying out the texture), the texture's bytes, and how many
   * grids are built.
   */
  skyAccessMs = 0
  skyAccessBootMs = 0
  skyAccessBytes = 0
  skyAccessBuilt = 0
  /** The caves whose darkness is laid out: the grids building stop when it is another world's. */
  private skyAccessOf: object | null = null
  /**
   * Lay out every enclosed space's sky access grid at world build (cheap: an allocation and an
   * upload of zeros, which reads as open sky), then build the grids in 3 ms slices from the first
   * frames, nearest the camera first. Each cave's darkness fades in as its grid lands (#715).
   */
  private buildSkyAccess(changed: GroundTiles | null = null): void {
    const start = performance.now()
    const enclosures: Enclosure[] = this.data.settings?.caves ? worldEnclosures(this.data) : []
    const frames = enclosures.map(enclosureFrame), spaces = { caves: this.data.caves, caverns: this.data.caverns, frames }
    // A reshape that left every cave alone keeps their darkness, built or still building (#542).
    if (changed && sameValue(this.skyAccessOf, spaces, true) && !frames.some(f => changed.touches(f.centreX, f.centreZ, f.radius + 32))) return
    this.skyAccessOf = spaces
    this.skyAccessBytes = beginSkyAccess(frames, this.data.size)
    this.skyAccessBootMs = performance.now() - start
    this.skyAccessMs = 0
    this.skyAccessBuilt = 0
    if (enclosures.length === 0) return
    const live = () => !this.disposed && this.skyAccessOf === spaces
    const self = this
    function* steps(): Generator<undefined, void, unknown> {
      const started = new Set<number>()
      for (;;) {
        if (!live()) return
        const cam = self.game.camera.position
        const i = nearestUnbuilt(cam.x, cam.z, started)
        if (i < 0) return
        started.add(i)
        const out: { grid?: AccessGrid } = {}
        const job = buildEnclosureGridSteps(enclosures[i], out)
        let t = performance.now()
        for (;;) {
          const r = job.next()
          self.skyAccessMs += performance.now() - t
          if (r.done) break
          yield
          if (!live()) return
          t = performance.now()
        }
        if (out.grid) { fillSkyAccess(i, out.grid); self.skyAccessBuilt++ }
        yield
      }
    }
    void runSliced(steps(), 3).catch(error => { console.warn('Sky access build failed', error) })
  }

  /** A preset or a late-join snapshot sets several values at once: regenerate once, when they are all in. */
  private queueRebuild(): void {
    if (this.pending) return
    this.pending = true
    queueMicrotask(() => {
      this.pending = false
      if (this.disposed) return
      if (this.staged) this.regenerateStaged()
      else this.regenerate()
    })
  }

  regenerate(): void {
    longFrames.event('terrain.rebuild')
    // Anything staged is superseded: this builds the current parameters completely, now.
    this.building = 0
    const spanStart = longFrames.start()
    try {
      drain(this.rebuildSteps(0))
      this.built = Promise.resolve()
    } finally {
      longFrames.end('terrain.rebuild', spanStart)
    }
  }

  /**
   * The same rebuild, spread across frames. The heights come from the worker; the ground's
   * simulation (heights, collider) changes in one step together with the listeners that
   * move the player onto it, so physics never sees a mismatched world; the drawn meshes,
   * sea, trees and grass follow a piece per frame.
   */
  regenerateStaged(): Promise<void> {
    longFrames.event('terrain.rebuild.staged')
    const token = ++this.serial, atOnce = this.stagedAtOnce
    this.stagedAtOnce = false
    this.building = token
    // A rebuild that throws must still end: otherwise the ground never reports ready and every
    // later descent's whenReady() would wait on, and reject from, the failed one.
    this.built = runSliced(this.rebuildSteps(token, atOnce), this.stagedBudgetMs ?? 5, atOnce)
      .catch(error => { console.warn('Terrain rebuild failed', error) })
      .finally(() => {
        if (this.building !== token) return
        this.building = 0
        // The sea may have moved while the ground was on its way.
        this.reseatWorldArch()
      })
    return this.built
  }
  private serial = 0

  private *rebuildSteps(token: number, atOnce = false): Generator<SliceStep> {
    const superseded = () => token !== 0 && this.building !== token
    // Overtaken in the frame it was asked in, as build mode's own ask does to a change of world: the
    // heights prepared for this ground are the other's to take, or they are all made a second time.
    if (superseded()) return
    // Each stage is a `mira:terrain ...` user-timing measure, so a frame profile can name it.
    let mark = performance.now()
    const stage = (name: string) => { const now = performance.now(); try { performance.measure(`mira:terrain ${name}`, { start: mark, end: now }) } catch { /* Older engines. */ } mark = now }
    const settings = currentTerrainSettings()
    let key = ProceduralTerrain.key(this.seed, settings), ground = ProceduralTerrain.groundKey(this.seed, settings)
    this.builtKey = key
    this.worldArchSea = archSeaNow()
    if (token !== 0 && !this.prepared.has(key)) {
      // The worker makes one world at a time, so one is asked of it at a time (#542): brush strokes
      // in quick succession wait here, all but the newest give way, and none is timed while it queues.
      while (this.preparing.size && !this.preparing.has(key)) {
        yield this.preparing.values().next().value!
        if (superseded()) return
        this.builtKey = key = ProceduralTerrain.key(this.seed, settings)
        ground = ProceduralTerrain.groundKey(this.seed, settings)
        this.worldArchSea = archSeaNow()
      }
      yield this.prepare(this.seed, settings)
      if (superseded()) return
      mark = performance.now()
    }
    const old = this.data
    const ready = this.prepared.get(key)
    const asked = token !== 0 && token === this.reshapeToken
    if (asked && ready && !realHoleTrial() && this.clip && old.seed === ready.data.seed && old.size === ready.data.size && old.resolution === ready.data.resolution) {
      // The drawn ground is packed before it is stood on, so both change in the same frame (#542).
      if (ready.realHoles) adoptRealHoleState(ready.data, ready.realHoles)
      for (const _ of this.clip.field.prepareSteps(ready.data)) { yield; if (superseded()) return }
      yield
      if (superseded()) return
      mark = performance.now()
    }
    // New ground under the sea: no glide across it, the sea simply stands at the setting.
    this.replacing = true
    try { snapSeaLevel() } finally { this.replacing = false }
    if (ready) {
      const spanStart = longFrames.start()
      try {
        longFrames.event('terrain.worker.adopt')
        this.prepared.delete(key)
        this.data = ready.data
        this.standing = ground
        configureWorldWater(ready.data.size, this.seed)
        this.syncSurfBreaks(ready.data)
        this.lastSeamCorrection = ready.seam
        this.lastGenerateMs = ready.ms
        // The far chunks built with these heights (#762): RtinTerrain takes them on its rebuild.
        // Worker already ran default `applyRealHoleOpenings(data)` before building `ready.rtin`;
        // only skip worker RTIN if an explicit `realHoleTrial()` override mutates heights on main.
        const trialOverride = realHoleTrial()
        this.settleGround(trialOverride ? undefined : ready.realHoles)
        if (ready.rtin && !trialOverride) this.rtin.offer(ready.rtin, ready.rtinFinest, ready.data)
      } finally {
        longFrames.end('terrain.worker.adopt', spanStart)
      }
    } else {
      this.data = this.generate()
      this.settleGround()
    }
    this.fireFlora?.dispose()
    this.fireFlora = null
    // Another world, or this one at another size: its patterns start where its positions say.
    if (!old || old.seed !== this.data.seed || old.size !== this.data.size) resetSeamShift()
    this.mireFlora?.clear()
    this.sampler.data = this.data
    if (this.faunaPlan) this.faunaPlan.ground.data = this.data
    this.starBlooms?.dispose()
    this.starBlooms = null
    this.look.setSummit(this.summitHeight())
    this.look.setZoneTop(alpineRevision(this.data.settings) >= 1 ? zoneTop(this.data) : 0)
    this.look.setFissureBeds(!!this.data.graniteFissures)
    this.lightLake()
    this.look.setRoads(this.data.roads, this.data.size, this.data.layout.spawns)
    this.look.setBenchGround(this.data)
    this.syncFireHistory()
    if (this.clip) {
      const nextMask = realHoleState(this.data) ? this.clip.holeMask : null
      if (this.clip.look.material.maskNode !== nextMask) {
        this.clip.look.material.maskNode = nextMask
        this.clip.look.material.needsUpdate = true
      }
    }
    // A reshape of the same world is told apart from a rebuild: what it left alone stays (#542).
    // Not so where the arch has moved with the sea: all that keeps clear of it is another world's to place.
    const reshaping = asked && old.seed === this.data.seed && old.size === this.data.size && sameValue(old.worldArch ?? null, this.data.worldArch ?? null)
    stage(ready ? 'adopt worker heights' : 'generate')
    const forest = reshaping ? null : this.trees.rebuildSteps()
    const colliderStart = longFrames.start()
    try {
      if (reshaping) this.colliders = reshapeTerrainColliders(this.game.world, this.colliders, this.data, this.colliderX, this.colliderZ)
      else {
        this.unseen?.sleepAll()
        if (this.colliders) for (const c of this.colliders) this.game.world.removeCollider(c, true)
        this.colliderX = 0
        this.colliderZ = 0
        this.colliders = createTerrainColliders(this.game.world, this.data)
        this.unseen?.stopMouths(this.data)
      }
      this.iceDirty = true; this.syncIce()
      // The trunks change with the ground they stand on; the forest is planted further down.
      forest?.next()
    } finally {
      longFrames.end('terrain.collider.replace', colliderStart)
    }
    stage('collider')
    // The maps go on showing the ground they show until a reshape has done the rest, and then take it whole (#542).
    this.mapHold = !reshaping ? -1 : this.mapHold < 0 ? this.version : this.mapHold
    this.version++
    console.info(`terrain regenerated: seed ${this.seed}, ${this.lastGenerateMs.toFixed(0)} ms${ready ? ' off the main thread' : ''}`)
    // Its listeners are told, with the ground it replaced (regeneratedByReshape, groundRiseAt).
    this.byReshape = reshaping
    this.before = reshaping ? new HeightSampler(old) : null
    // What stands on this ground from here on compares itself with everything that moved since all of it last did.
    const moved = reshaping ? changedGround(old, this.data) : null
    const changed = this.owed = this.owed === undefined ? moved : moved && this.owed ? moved.add(this.owed) : null
    const listenersStart = longFrames.start()
    try {
      for (const l of this.listeners) l()
      if (!reshaping) for (const l of this.pictures) l()
    } finally {
      this.before = null
      longFrames.end('terrain.rebuild.listeners', listenersStart)
    }
    stage('listeners')
    if (!reshaping) {
      if (!atOnce) yield
      if (superseded()) return
    }
    mark = performance.now()
    // Before all else that stands on the ground: they are in a crossing's picture, so a driver let go must meet them.
    if (!reshaping) {
      const basesStart = longFrames.start()
      try { this.spaceBases.rebuild() } finally { longFrames.end('terrain.rebuild.spaceBases', basesStart) }
      this.basesVersion = this.version
      stage('spaceBases')
      yield
      if (superseded()) return
      mark = performance.now()
    }
    if (this.data.size === old.size && this.data.resolution === old.resolution) {
      this.clip?.look.setSummit(this.summitHeight())
      this.clip?.look.setZoneTop(alpineRevision(this.data.settings) >= 1 ? zoneTop(this.data) : 0)
      this.clip?.look.setFissureBeds(!!this.data.graniteFissures)
      this.clip?.look.setRoads(this.data.roads, this.data.size, this.data.layout.spawns)
      this.clip?.look.setBenchGround(this.data)
      for (const _ of this.meshes.updateSteps(this.data)) { yield; if (superseded()) return }
    } else {
      const spanStart = longFrames.start()
      try {
        // A new planet size: the chunk grid is sized from the tile, so build it afresh.
        this.replaceMeshes()
      } finally {
        longFrames.end('terrain.mesh.replace', spanStart)
      }
    }
    stage('meshes')
    yield
    if (superseded()) return
    mark = performance.now()
    const volcanicsStart = longFrames.start()
    let waterStands = false
    try {
      waterStands = this.unpictured(() => this.volcanics.rebuild(changed))
    } finally {
      longFrames.end('terrain.rebuild.volcanics', volcanicsStart)
    }
    stage('volcanics')
    yield
    if (superseded()) return
    mark = performance.now()
    // Build the local water field from the bodies just built, inside the covered rebuild.
    // The same water with no shore moved has the same field: it stays.
    const fieldStands = !!changed && waterStands && this.waterLevelMapWhole && !movedShore(changed, this.data, this.seaHere() + 1)
    this.waterLevelMapVersion = fieldStands ? this.version : -1
    const needWaterMap = this.needsWaterLevelMap() && !fieldStands
    const levelStart = longFrames.start()
    try {
      if (!needWaterMap && !fieldStands) clearWaterLevelMap()
    } finally {
      longFrames.end('terrain.rebuild.waterLevel', levelStart)
    }
    if (needWaterMap) {
      const ver = this.version
      this.waterLevelMapVersion = ver
      // Row bands between the rebuild's own yields: no slice carries the whole map.
      for (const _ of this.waterLevelMapSteps(ver)) {
        yield
        if (superseded()) {
          if (this.waterLevelMapVersion === ver) this.waterLevelMapVersion = -1
          return
        }
      }
    }
    stage('waterLevel')
    yield
    if (superseded()) return
    mark = performance.now()
    // The tree prep worker started with the terrain; give it a moment more rather than paint and
    // grow on the main thread. Past the deadline the planting does that work itself.
    if (alpineLandscapeEnabled(this.data)) {
      yield Promise.race([prefetchConiferPrep(!!coniferDeepCrowns.value), new Promise<void>(resolve => setTimeout(resolve, CONIFER_PREP_WAIT_MS))])
      if (superseded()) return
      mark = performance.now()
    }
    // A system a step, in an order that matters: some read what those before them built. In one piece
    // they held the page for 105 ms on a fast desktop (#993), and a reshape is watched (#542).
    for (const standing = this.standingSteps(changed, forest); ;) {
      const start = longFrames.start()
      let name = 'standing'
      let done: boolean | undefined
      try {
        const step = this.unpictured(() => standing.next())
        done = step.done
        if (step.value) name = step.value
      } finally {
        longFrames.end(`terrain.rebuild.${name}`, start)
      }
      stage(name)
      if (done) break
      yield
      if (superseded()) return
      mark = performance.now()
    }
    // Lists of what stands, asked for while some of it was still being made, are made again.
    this.staticObstacleVer = this.solidObstacleGridVer = this.landmarksVer = -1
    yield
    if (superseded()) return
    mark = performance.now()
    const coverStart = longFrames.start()
    try {
      this.cover.rebuild(reshaping)
    } finally {
      longFrames.end('terrain.rebuild.cover', coverStart)
    }
    stage('cover')
    this.owed = undefined
  }

  /** The ground moved since everything on it was last made to match: undefined for none, null for all of it. */
  private owed: GroundTiles | null | undefined

  /**
   * Everything that stands on the ground, one system a step, each named once it is made. `changed`: see
   * SpaceBaseSystem.rebuild. `forest`: the planting still owed where the trunks came with the ground;
   * null in a reshape, which plants the whole forest here and has its bases still to make.
   */
  private *standingSteps(changed: GroundTiles | null, forest: Iterator<undefined, void, unknown> | null): Generator<string | undefined> {
    if (forest) forest.next()
    else this.trees.rebuild()
    yield 'trees'
    this.monument.rebuild(); yield 'monument'
    if (!forest) { this.spaceBases.rebuild(changed); this.basesVersion = this.version; yield 'spaceBases' }
    this.spawnPad.rebuild(); yield 'spawnPad'
    this.benthic.rebuild(); yield 'benthic'
    this.seabed.rebuild(); yield 'seabed'
    this.sunken.rebuild(); yield 'sunken'
    this.caves.rebuild(changed); yield 'caves'
    this.arches.rebuild(); yield 'arches'
    this.caverns.rebuild(changed); yield 'caverns'
    this.rtin.rebuild(); yield 'rtin'
    this.buildSkyAccess(changed); yield 'skyAccess'
    this.cascadeFerns.rebuild(); yield 'cascadeFerns'
    this.tropicFlora.rebuild(); yield 'tropicFlora'
    this.grottos.rebuild(); yield 'grottos'
    this.mireFlora.rebuild()
    this.starBlooms = undefined; yield 'mireFlora'
    this.biomeFlora.rebuild(); yield 'biomeFlora'
    this.marsRocks.rebuild(changed); yield 'marsRocks'
    for (const _ of this.outcroppings.rebuildSteps(changed)) yield 'outcroppings'
    // What bots steer round, if they asked since the ground changed, was kept with the old rocks in it.
    this.solidObstacleGridVer = -1; yield 'outcroppings'
    if (changed) this.jointSlots.reshaped(changed)
    this.lakeFloor.rebuild(undefined, changed)
    this.staticObstacleVer = -1; yield 'lakeFloor'
    this.glacialFlora.rebuild()
    this.fireFlora = undefined; yield 'glacialFlora'
    this.refreshFauna(changed); yield 'fauna'
    this.marsPebbles.rebuild(); yield 'marsPebbles'
    if (!this.byReshape) return
    const grid = this.mapGrid && (yield* this.mapSteps())
    this.mapHold = -1
    if (grid) { this.mapGrid = grid; this.mapKey = this.mapColourKey(); this.mapLayers = undefined }
    for (const l of this.pictures) { yield; l() }
  }

  wrapPosition(p: { x: number; z: number }): boolean {
    const x = wrapCoord(p.x, this.data.size)
    const z = wrapCoord(p.z, this.data.size)
    if (x === p.x && z === p.z) return false
    p.x = x
    p.z = z
    return true
  }

  nearestTo(x: number, z: number, refX: number, refZ: number, out: { x: number; z: number }): { x: number; z: number } {
    out.x = nearestImage(x, refX, this.data.size)
    out.z = nearestImage(z, refZ, this.data.size)
    return out
  }

  private hCacheX = Number.NaN
  private hCacheZ = Number.NaN
  private hCacheVer = -1
  private hCacheVal = 0

  private sampleHeightWrapped(wx: number, wz: number, cellGround?: number): number {
    if (wx === this.hCacheX && wz === this.hCacheZ && this.version === this.hCacheVer) return this.hCacheVal
    const h = cellGround ?? this.sampler.heightAt(wx, wz)
    this.hCacheX = wx; this.hCacheZ = wz; this.hCacheVer = this.version; this.hCacheVal = h
    return h
  }

  /** The ascent adds the snow spur beyond the original valley pilot's rim loop. */
  alpineValleyRoute(descending = false) {
    if (alpineAscentActive(this.data)) return alpineAscentRoute(this.data, descending)
    const route = alpineValleyRoute(this.data)
    return descending ? route.slice().reverse() : route
  }

  /** The ground: on a frozen sea, the ice is the ground (the HUD, bots and everything that stands on it). */
  heightAt(x: number, z: number): number {
    const size = this.data.size, half = size * 0.5
    const wx = x >= -half && x < half ? x : wrapCoord(x, size)
    const wz = z >= -half && z < half ? z : wrapCoord(z, size)
    const h = this.sampleHeightWrapped(wx, wz)
    return Math.max(h, this.iceTopHere(wx, wz), this.inlandIceHeightAt(wx, wz))
  }

  private inlandIceHeightAt(x: number, z: number, normal?: THREE.Vector3): number {
    return this.volcanics?.inlandIceHeightAt(x, z, normal) ?? -Infinity
  }

  /** See Terrain.supportBelow: on a real-hole trial world, a tunnel floor under its roof counts. */
  supportBelow(x: number, y: number, z: number): number {
    return supportBelowAt(this.data, x, y, z, this.heightAt(x, z)).y
  }

  /** See Terrain.viewHeightAt: over a cavern, a lens above the hill's surface stays above it. */
  viewHeightAt(x: number, z: number, y: number): number {
    const ground = this.supportBelow(x, y, z)
    const caverns = this.data.caverns
    if (!caverns || caverns.length === 0) return ground
    const size = this.data.size
    const cx = wrapCoord(x, size), cz = wrapCoord(z, size)
    // The general inset roof query (terrainInsets.ts): inside, the lens is metres under the roof's
    // rock, so only a lens at the surface takes it.
    const roof = insetRoofAt(this.data, cx, cz)
    if (roof === roof && roof - ground > 1 && y > roof - 2) return roof
    return ground
  }

  /**
   * The water at (x, z) and what it can hold (#563, water/waterProperties.ts), written into `out`; null where
   * the local water field has none there, or is not built yet (so nothing marine is assumed while it is pending).
   * One index per world, kept with the world's data; a query allocates nothing.
   */
  waterPropertiesAt(x: number, z: number, out?: WaterBodyProperties): WaterBodyProperties | null {
    const f = localWaterFieldAt(x, z, this.waterFieldScratch)
    if (!f.wet) return null
    const data = this.data
    const probe = this.waterProbe
    // Fresh glacial Alpine basins (#762) are inland freshwater lakes even at sea level, never ocean.
    probe.body = f.sea >= 0.5 && !hasGlacialBasin(data) ? SEA_BODY : INLAND_BODY
    probe.level = f.level
    probe.depth = f.depth
    let world = this.waterWorld
    if (!world || world.lava !== data.lava) {
      world = this.waterWorld = {
        look: Math.round(data.settings.look), seaLevel: seaLevel(), dry: data.settings.dry > 0, size: data.size, lava: data.lava,
        caves: data.caves ?? [], summit: data.layout.summitHeight, snowLine: data.settings.snowLine,
      }
    }
    return waterPropertiesAt(waterBodiesFor(world), x, z, probe, out)
  }
  private readonly waterFieldScratch: LocalWaterField = { wet: false, level: 0, depth: 0, sea: 0 }
  private readonly waterProbe: WaterProbe = { body: null, level: 0, depth: 0 }
  private waterWorld: WaterWorld | null = null

  isInsideCavernAt(x: number, y: number, z: number): boolean {
    return nearCavern(this.data, x, z, 0, y)
  }

  /** See Terrain.isInsideEnclosureAt: caverns of every kind and spring hoods (#724). */
  isInsideEnclosureAt(x: number, y: number, z: number): boolean {
    return insideEnclosureAt(this.data, x, y, z)
  }

  /** See Terrain.groundAt: a cave's floor is rock, whatever the hill over it is (#724). */
  groundAt(x: number, y: number, z: number): SurfaceKind {
    if (insideEnclosureAt(this.data, x, y, z)) return 'rock'
    // On an ice floe (#1019) the wheel is on ice, not on the seabed far below it.
    if (this.iceTop > -Infinity && activeFloes()?.under(x, y, z)) return 'ice'
    return this.surfaceAt(x, z)
  }

  /** Tyre grip on top of the surface kind's: a tipped ice floe sheds its grip (#1019, Floes.gripOn). */
  gripScaleAt(x: number, y: number, z: number): number {
    if (!(this.iceTop > -Infinity)) return 1
    return activeFloes()?.gripOn(x, y, z) || 1
  }

  renderHeightAt(x: number, z: number): number {
    return Math.max(this.meshes.heightAt(x, z), this.inlandIceHeightAt(x, z))
  }

  get renderCellSize(): number { return this.data.cell }
  /** The frozen sea's open leads (#892), for animals planning against them: see `nearestLead` in seaLeads.ts. Empty when the sea is open. */
  seaLeads(): LeadPlan { return this.leads.plan }
  seaLeadRevision(): number { return seaLeadRevision() }
  /** The ice floes adrift in that open water (#1019), for maps; null with none (Terrain.seaFloes). */
  seaFloes(): FloeView | null { return this.iceTop > -Infinity ? activeFloeView() : null }
  floeTopAt(x: number, z: number): number { return this.iceTop > -Infinity ? activeFloes()?.topAt(x, z) ?? -Infinity : -Infinity }
  /** Frozen sea top height, or -Infinity when the sea is not frozen. */
  get iceSurfaceLevel(): number { return this.iceTop }

  normalAt(x: number, z: number, out: THREE.Vector3): THREE.Vector3 {
    const inland = this.inlandIceHeightAt(x, z, out)
    if (inland > this.iceTop && inland > this.sampler.heightAt(x, z)) return out
    if (this.iceTop > -Infinity) {
      const size = this.data.size, half = size * 0.5
      const wx = x >= -half && x < half ? x : wrapCoord(x, size)
      const wz = z >= -half && z < half ? z : wrapCoord(z, size)
      const top = this.iceTopHere(wx, wz)
      if (this.sampleHeightWrapped(wx, wz) < top) {
        const tops = this.leads.tops
        if (top >= this.iceTop || !tops) return out.set(0, 1, 0)
        // On a lead's shelf: the slope of the ice top, from the same triangles the collider has.
        const e = this.data.cell * 0.25
        const dx = iceTopAt(this.data, tops, wx + e, wz) - iceTopAt(this.data, tops, wx - e, wz)
        const dz = iceTopAt(this.data, tops, wx, wz + e) - iceTopAt(this.data, tops, wx, wz - e)
        return out.set(-dx / (2 * e), 1, -dz / (2 * e)).normalize()
      }
    }
    return this.sampler.normalAt(x, z, out)
  }

  private readonly waveCaveLocal = { s: 0, t: 0 }

  /** Damp ocean swell smoothly inside coastal tide-grottos so waves never clip grotto ceilings (#705). */
  private seaCavernWaveScale(x: number, z: number): number {
    const caverns = this.data.caverns
    if (!caverns || caverns.length === 0) return 1
    let minScale = 1
    const size = this.data.size
    for (let i = 0; i < caverns.length; i++) {
      const c = caverns[i]
      if (!isCoastalGrotto(c)) continue
      const dx = wrapDelta(x, c.centreX, size), dz = wrapDelta(z, c.centreZ, size)
      const reach = c.clearRadius + 18
      if (dx * dx + dz * dz > reach * reach) continue
      const cx = c.centreX - dx, cz = c.centreZ - dz
      toLocal(c, cx, cz, this.waveCaveLocal)
      const d = planDistance(c, this.waveCaveLocal.s, this.waveCaveLocal.t)
      if (d >= 16) continue
      const inside = smoothstep(16, -2, d) * smoothstep(-c.apron - 4, c.portal + 4, this.waveCaveLocal.s)
      const scale = 1 - 0.88 * inside
      if (scale < minScale) minScale = scale
    }
    return minScale
  }

  /**
   * Caldera lake, pools and rivers where present, else the global lava plane. A water sea
   * carries the shared waves when they are on (`water.waves`), shrunk in the shallows exactly
   * as the sea material draws them, and damped inside coastal tide-grottos (#705).
   *
   * `y`, when given, is the height of the point asking: inside a seabed dome's air pocket the
   * surface it sees is the moonpool's (dryPocket.ts). Without y, or with no pockets, nothing changes.
   */
  liquidHeightAt(x: number, z: number, y?: number): number {
    if (y !== undefined && DRY_POCKETS.count !== 0) {
      const inside = pocketSurface(x, y, z)
      if (inside === inside) return inside
    }
    const body = this.liquidBodyAt(x, z)
    if (!body) return this.restSurface
    if (body.frozen) return -Infinity
    const rest = this.restSurface
    const scale = body.kind === 'inland'
      ? alpineIceWaveScale(alpineIceLine(this.data), rest)
      : this.seaCavernWaveScale(x, z)
    return rest + scale * liquidWaveOffset(body, x, z, rest - this.restGround)
  }

  /**
   * What no wave there stands over, in any weather. One height for the whole of a sea, though its waves
   * are lower in the shallows, so that floors built out from a shore lie level.
   */
  liquidCrestAt(x: number, z: number): number {
    const body = this.liquidBodyAt(x, z)
    return body && !body.frozen ? this.restSurface + liquidWaveCrest(body) : -Infinity
  }

  /** Vertical speed of the liquid surface at (x, z), m/s: the waves' rise and fall. */
  liquidVerticalSpeedAt(x: number, z: number): number {
    const body = this.liquidBodyAt(x, z)
    if (!body || body.frozen) return 0
    // The sea also rises or falls as a whole while it glides to a new level.
    const scale = body.kind === 'inland'
      ? alpineIceWaveScale(alpineIceLine(this.data), this.restSurface)
      : this.seaCavernWaveScale(x, z)
    return scale * liquidWaveSpeed(body, x, z, this.restSurface - this.restGround) + (body.kind === 'sea' ? seaLevelSpeed() : 0)
  }

  /** Analytic wave normal at (x, z), falling back to +Y outside waves or over frozen liquid. */
  liquidNormalAt(x: number, z: number, out: THREE.Vector3): THREE.Vector3 {
    const body = this.liquidBodyAt(x, z)
    if (!body || body.frozen) return out.set(0, 1, 0)
    const scale = body.kind === 'sea' ? this.seaCavernWaveScale(x, z) : 1
    const slope = liquidWaveSlope(body, x, z, this.restSurface - this.restGround, this.liquidSlopeScratch)
    return out.set(-slope.sx * scale, 1, -slope.sz * scale).normalize()
  }

  surfBreaks(): readonly SurfBreak[] {
    this.maybeResyncSurfBreaks()
    if (!surfBreaksActive(waterSeaFrozen.value, (worldSeaKind.value as number) === 0)) return EMPTY_SURF_BREAKS
    return this.activeSurfBreaks
  }

  private maybeResyncSurfBreaks(): void {
    if (this.data.settings.look !== ARCHIPELAGO_LOOK || this.data.settings.dry > 0) return
    if (shouldResyncSurfBreaks(seaSettled(), seaLevel(), this.surfBreaksSea)) {
      this.syncSurfBreaks(this.data)
    }
  }

  private syncSurfBreaks(data: TerrainData): void {
    const rawSea = seaLevel()
    const sea = Number.isFinite(rawSea) ? rawSea : 0
    this.surfBreaksSea = sea
    this.activeSurfBreaks = placeSurfBreaks(data, sea)
    setActiveSurfBreaks(this.activeSurfBreaks, data.size)
  }

  private activeSurfBreaks: SurfBreak[] = []
  private surfBreaksSea = 0
  private readonly liquidSlopeScratch = { sx: 0, sz: 0 }
  private restSurface = 0
  private restGround = 0
  private inlandBoundsVer = -1
  private hasInland = false
  private inlandMinX = Infinity
  private inlandMaxX = -Infinity
  private inlandMinZ = Infinity
  private inlandMaxZ = -Infinity
  private liquidCacheX = new Float64Array(8)
  private liquidCacheZ = new Float64Array(8)
  private liquidCacheSurf = new Float64Array(8)
  private liquidCacheGround = new Float64Array(8)
  /** 0 = dry (null), 1 = sea, 2 = inland. */
  private liquidCacheCode = new Int8Array(8)
  private liquidCacheCount = 0
  private liquidCacheHead = 0
  private liquidCacheSea = Number.NaN
  private liquidCacheVer = -1
  private liquidCacheKind = -1
  private liquidCacheFrozen = false
  private liquidCacheSeated = false
  private readonly bodies = {
    sea: { kind: 'sea', liquid: 'water', frozen: false } as LiquidBody,
    inland: { kind: 'inland', liquid: 'water', frozen: false } as LiquidBody,
    /** An open lead in a frozen sea (#892): liquid water with no waves. */
    lead: { kind: 'sea', liquid: 'water', frozen: false, still: true } as LiquidBody,
  }

  /** The inland water's bounding box (lake, pools, rivers, spring pools), for maps built over it. */
  inlandBounds(): InlandBounds {
    this.ensureInlandBounds()
    return { any: this.hasInland, minX: this.inlandMinX, maxX: this.inlandMaxX, minZ: this.inlandMinZ, maxZ: this.inlandMaxZ }
  }

  private ensureInlandBounds(): void {
    if (this.inlandBoundsVer === this.version) return
    this.inlandBoundsVer = this.version
    const lava = this.data.lava
    let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity
    let any = false
    const lake = lava.lake
    if (lake) {
      any = true
      if (lake.x - lake.radius < minX) minX = lake.x - lake.radius
      if (lake.x + lake.radius > maxX) maxX = lake.x + lake.radius
      if (lake.z - lake.radius < minZ) minZ = lake.z - lake.radius
      if (lake.z + lake.radius > maxZ) maxZ = lake.z + lake.radius
    }
    const pools = lava.pools
    for (let i = 0; i < pools.length; i++) {
      const p = pools[i]
      any = true
      if (p.x - p.radius < minX) minX = p.x - p.radius
      if (p.x + p.radius > maxX) maxX = p.x + p.radius
      if (p.z - p.radius < minZ) minZ = p.z - p.radius
      if (p.z + p.radius > maxZ) maxZ = p.z + p.radius
    }
    const rivers = lava.rivers
    for (let i = 0; i < rivers.length; i++) {
      const r = rivers[i]
      const b = r.bounds
      const pad = r.width * 0.5 + 0.05
      any = true
      if (b.minX - pad < minX) minX = b.minX - pad
      if (b.maxX + pad > maxX) maxX = b.maxX + pad
      if (b.minZ - pad < minZ) minZ = b.minZ - pad
      if (b.maxZ + pad > maxZ) maxZ = b.maxZ + pad
      const source = r.source
      if (source) {
        if (source.x - source.radius < minX) minX = source.x - source.radius
        if (source.x + source.radius > maxX) maxX = source.x + source.radius
        if (source.z - source.radius < minZ) minZ = source.z - source.radius
        if (source.z + source.radius > maxZ) maxZ = source.z + source.radius
      }
    }
    const caves = this.data.caves ?? []
    for (let i = 0; i < caves.length; i++) {
      const c = caves[i]
      if (!(c.poolRadius > 0)) continue
      any = true
      if (c.poolX - c.poolRadius < minX) minX = c.poolX - c.poolRadius
      if (c.poolX + c.poolRadius > maxX) maxX = c.poolX + c.poolRadius
      if (c.poolZ - c.poolRadius < minZ) minZ = c.poolZ - c.poolRadius
      if (c.poolZ + c.poolRadius > maxZ) maxZ = c.poolZ + c.poolRadius
    }
    const caverns = this.data.caverns ?? []
    for (let i = 0; i < caverns.length; i++) {
      const mp = caverns[i].magmaPool
      if (!mp) continue
      any = true
      if (mp.x - mp.radius < minX) minX = mp.x - mp.radius
      if (mp.x + mp.radius > maxX) maxX = mp.x + mp.radius
      if (mp.z - mp.radius < minZ) minZ = mp.z - mp.radius
      if (mp.z + mp.radius > maxZ) maxZ = mp.z + mp.radius
    }
    this.hasInland = any
    this.inlandMinX = minX; this.inlandMaxX = maxX
    this.inlandMinZ = minZ; this.inlandMaxZ = maxZ
  }

  private syncLiquidCacheState(sea: number, seaKind: number, seaFrozen: boolean, seated: boolean): void {
    if (!this.liquidCacheX) {
      this.liquidCacheX = new Float64Array(8)
      this.liquidCacheZ = new Float64Array(8)
      this.liquidCacheSurf = new Float64Array(8)
      this.liquidCacheGround = new Float64Array(8)
      this.liquidCacheCode = new Int8Array(8)
      this.inlandBoundsVer = -1
      this.liquidCacheSea = Number.NaN
    }
    if (
      sea === this.liquidCacheSea && this.version === this.liquidCacheVer
      && seaKind === this.liquidCacheKind && seaFrozen === this.liquidCacheFrozen
      && seated === this.liquidCacheSeated
    ) return
    this.liquidCacheSea = sea
    this.liquidCacheVer = this.version
    this.liquidCacheKind = seaKind
    this.liquidCacheFrozen = seaFrozen
    this.liquidCacheSeated = seated
    this.liquidCacheCount = 0
    this.liquidCacheHead = 0
    this.bodies.sea.liquid = seaKind === 0 ? 'lava' : 'water'
    this.bodies.sea.frozen = seaFrozen
    this.bodies.inland.liquid = this.data.settings.kind === KIND_VOLCANIC ? 'lava' : 'water'
    this.bodies.inland.frozen = false
    this.ensureInlandBounds()
  }

  private liquidBodyFor(code: number, x: number, z: number): LiquidBody | null {
    if (code === 0) return null
    if (this.inlandIceHeightAt(x, z) > this.restGround) {
      this.restSurface = -Infinity
      return null
    }
    if (code === 1 && this.bodies.sea.frozen && this.leads.tops && iceTopAt(this.data, this.leads.tops, x, z) + this.leads.lift < this.restSurface - LEAD_WATER_EPS) {
      // Open water in a lead (#892): real water, calm, where the ice top lies below the sea.
      return this.bodies.lead
    }
    return code === 1 ? this.bodies.sea : this.bodies.inland
  }

  /**
   * The liquid body at (x, z), or null where the ground is dry. Leaves the rest surface and the
   * ground height there in `restSurface` and `restGround` for the caller. The returned object
   * is reused.
   */
  liquidBodyAt(x: number, z: number): LiquidBody | null {
    const sea = this.seaHere()
    const seaKind = worldSeaKind.value as number
    const seaFrozen = waterSeaFrozen.value
    const seated = Boolean(this.data.settings.riverSeating) && !this.data.settings.waterwaysV2
    this.syncLiquidCacheState(sea, seaKind, seaFrozen, seated)
    const count = this.liquidCacheCount
    const cx = this.liquidCacheX, cz = this.liquidCacheZ
    for (let i = 0; i < count; i++) {
      if (cx[i] === x && cz[i] === z) {
        this.restSurface = this.liquidCacheSurf[i]
        this.restGround = this.liquidCacheGround[i]
        const code = this.liquidCacheCode[i]
        return this.liquidBodyFor(code, x, z)
      }
    }
    const size = this.data.size, half = size * 0.5
    const wx = x >= -half && x < half ? x : wrapCoord(x, size)
    const wz = z >= -half && z < half ? z : wrapCoord(z, size)
    const ground = this.sampleHeightWrapped(wx, wz)
    // Seated rivers (previewParams.ts riverSeating) stand no deeper than a river over the ground.
    let surface = this.hasInland && wx >= this.inlandMinX && wx <= this.inlandMaxX && wz >= this.inlandMinZ && wz <= this.inlandMaxZ
      ? lavaSurfaceAt(this.data.lava, wx, wz, sea, this.waterRivers(sea), seated ? ground : undefined)
      : sea
    if (this.hasInland && this.data.caves?.length) {
      surface = springCavePoolSurfaceAt(this.data.caves, wx, wz, surface)
    }
    if (this.hasInland && this.data.caverns?.length) {
      surface = cavernMagmaPoolSurfaceAt(this.data.caverns, wx, wz, surface)
    }
    this.restSurface = surface
    this.restGround = ground
    const code = surface <= ground ? 0 : surface > sea ? 2 : 1
    const slot = this.liquidCacheHead
    cx[slot] = x; cz[slot] = z
    this.liquidCacheSurf[slot] = surface
    this.liquidCacheGround[slot] = ground
    this.liquidCacheCode[slot] = code
    this.liquidCacheHead = (slot + 1) & 7
    if (count < 8) this.liquidCacheCount = count + 1
    return this.liquidBodyFor(code, wx, wz)
  }

  /**
   * The liquid surface at rest: liquidHeightAt without the sea's waves. A frozen sea has none but in its open
   * leads: bots took its solid ice for deep water and never planned a way across it (#1019).
   */
  liquidLevelAt(x: number, z: number, y?: number): number {
    if (y !== undefined && DRY_POCKETS.count !== 0) {
      const inside = pocketSurface(x, y, z)
      if (inside === inside) return inside
    }
    const level = this.restLevelAt(x, z)
    return this.iceTop > -Infinity && Math.abs(level - this.iceTop) < 0.05 && this.iceTopHere(x, z) === this.iceTop ? -Infinity : level
  }

  private restLevelAt(x: number, z: number, cellGround?: number): number {
    const ice = this.inlandIceHeightAt(x, z)
    if (ice > -Infinity && ice > this.sampler.heightAt(x, z)) return -Infinity
    const sea = this.seaHere()
    const seaKind = worldSeaKind.value as number
    const seaFrozen = waterSeaFrozen.value
    const seated = Boolean(this.data.settings.riverSeating) && !this.data.settings.waterwaysV2
    this.syncLiquidCacheState(sea, seaKind, seaFrozen, seated)
    const count = this.liquidCacheCount
    const cx = this.liquidCacheX, cz = this.liquidCacheZ
    for (let i = 0; i < count; i++) {
      if (cx[i] === x && cz[i] === z) return this.liquidCacheSurf[i]
    }
    const size = this.data.size, half = size * 0.5
    const wx = x >= -half && x < half ? x : wrapCoord(x, size)
    const wz = z >= -half && z < half ? z : wrapCoord(z, size)
    if (!this.hasInland || wx < this.inlandMinX || wx > this.inlandMaxX || wz < this.inlandMinZ || wz > this.inlandMaxZ) {
      return sea
    }
    const rivers = this.waterRivers(sea)
    // The map already sampled this cell. Keep normal cache hits and writes, including across slices.
    const sampled = wx === x && wz === z ? cellGround : undefined
    const ground = seated ? this.sampleHeightWrapped(wx, wz, sampled) : undefined
    let surface = lavaSurfaceAt(this.data.lava, wx, wz, sea, rivers, ground)
    if (this.data.caves?.length) surface = springCavePoolSurfaceAt(this.data.caves, wx, wz, surface)
    if (this.data.caverns?.length) surface = cavernMagmaPoolSurfaceAt(this.data.caverns, wx, wz, surface)
    return surface
  }

  private riversCacheSea = Number.NaN
  private riversCacheVer = -1
  private riversCacheSeated = false
  private riversCacheLines: ReturnType<typeof waterRiverLines> | undefined
  /**
   * The draped river lines when the rivers are drawn draped (water rivers, and lava rivers once
   * rivers are seated; volcanics.ts), so physics floats things on the river that is drawn;
   * undefined otherwise (unseated lava rivers draw their planned lines). See falls.ts drapedRivers.
   */
  private waterRivers(sea: number): readonly (readonly { x: number; y: number; z: number }[])[] | undefined {
    const seated = Boolean(this.data.settings.riverSeating)
    if (sea === this.riversCacheSea && this.version === this.riversCacheVer && seated === this.riversCacheSeated) return this.riversCacheLines
    this.riversCacheSea = sea
    this.riversCacheVer = this.version
    this.riversCacheSeated = seated
    return (this.riversCacheLines = waterRiverLines(this.data, this.sampler, sea))
  }

  /**
   * The world from straight above, for maps: see Terrain.mapColourAt. Returns 0xRRGGBB.
   *
   * Cost: the first call after the world or its sea changes bakes a 256 x 256 grid (65,536
   * height, slope and liquid reads, about 15 to 40 ms on a desktop); every call after that
   * is one array read, so a 160 x 160 minimap redraw costs well under a millisecond. The
   * bake is keyed on the terrain's version, sea level, sea kind and frozen flag, so a new
   * seed or a frozen sea is picked up on the next call.
   */
  mapColourAt(x: number, z: number, layers?: MapSurface): number {
    const key = this.mapColourKey()
    if (key !== this.mapKey || layers !== this.mapLayers) {
      this.mapGrid = drain(this.mapSteps(layers))
      this.mapKey = key
      this.mapLayers = layers
    }
    const n = MAP_GRID, size = this.data.size, half = size * 0.5, invSize = 1 / size
    const wx = x >= -half && x < half ? x : wrapCoord(x, size)
    const wz = z >= -half && z < half ? z : wrapCoord(z, size)
    const ix = Math.min(n - 1, Math.floor((wx * invSize + 0.5) * n)), iz = Math.min(n - 1, Math.floor((wz * invSize + 0.5) * n))
    return this.mapGrid![iz * n + ix]
  }
  private mapSteps(layers?: MapSurface): Generator<undefined, Uint32Array> {
    const sea = this.seaHere(), lava = (worldSeaKind.value as number) === 0
    return mapColourSteps(this.data, this.sampler, { sea, lava, frozen: this.iceTop > -Infinity, snow: this.snowHeight(), open: (x, z) => this.iceTopHere(x, z) < this.iceTop - LEAD_WATER_EPS }, this.waterRivers(sea), layers)
  }
  /** The version whose ground the maps still show, while a reshape is under way; -1 when they are up to date. */
  private mapHold = -1
  private mapColourKeyVer = -1
  private mapColourKeySea = Number.NaN
  private mapColourKeyKind = -1
  private mapColourKeyIce = Number.NaN
  private mapColourKeyStr = ''
  private mapColourKeyLeads = ''
  /** See Terrain.mapColourKey: the inputs of mapColourAt's bake, read without baking. */
  mapColourKey(): string {
    const sea = seaLevel(), kind = worldSeaKind.value as number, ice = this.iceTop, leads = this.leads.key, version = this.mapHold < 0 ? this.version : this.mapHold
    if (
      version !== this.mapColourKeyVer || sea !== this.mapColourKeySea
      || kind !== this.mapColourKeyKind || ice !== this.mapColourKeyIce || leads !== this.mapColourKeyLeads
    ) {
      this.mapColourKeyVer = version; this.mapColourKeySea = sea
      this.mapColourKeyKind = kind; this.mapColourKeyIce = ice; this.mapColourKeyLeads = leads
      this.mapColourKeyStr = `${version}:${sea}:${kind}:${ice}:${leads}`
    }
    return this.mapColourKeyStr
  }
  private mapLayers?: MapSurface
  private mapGrid: Uint32Array | null = null
  private mapKey = ''
  /** Velocity of the water or lava at (x, z), m/s: rivers flow, the sea, lake and pools do not. */
  liquidFlowAt(x: number, z: number, out: { x: number; z: number }): { x: number; z: number } {
    const size = this.data.size, half = size * 0.5
    const wx = x >= -half && x < half ? x : wrapCoord(x, size)
    const wz = z >= -half && z < half ? z : wrapCoord(z, size)
    return liquidFlowAt(this.data.lava, wx, wz, waterRiverMaxSpeed.value, out)
  }

  /** World acceleration (m/s^2) at (x, y, z) from synced caldera magma geysers, landmarks, arches and sunken gates. */
  worldForceAt(x: number, y: number, z: number, out: { x: number; y: number; z: number }, vx = 0, vz = 0): void {
    out.x = 0
    out.y = 0
    out.z = 0
    const t = weatherTime()
    if (this.data.lava.lake) magmaGeyserForce(this.data, t, x, y, z, out)
    if (this.data.monument) monumentForceAt(this.data, t, x, y, z, out)
    const seaKind = worldSeaKind.value as number
    if (seaKind === 1 && !(this.data.settings.dry > 0)) sunkenGateForceAt(this.data, seaLevel(), seaKind, t, x, y, z, out, vx, vz)
    if (this.data.arches && this.data.arches.length > 0) archSlipstreamForceAt(this.data, x, y, z, out, vx, vz)
    if (this.seabed.sites.length > 0) out.y += this.seabed.ventAcceleration(x, y, z)
  }

  waterfallProximity(p: { x: number; y: number; z: number }): number {
    const rivers = this.data.lava.rivers
    if (this.data.settings.dry > 0 || (worldSeaKind.value as number) !== 1 || rivers.length === 0) return 0
    let bestD2 = 9025 // 95^2
    const size = this.data.size, half = size * 0.5
    const px = p.x, py = p.y, pz = p.z
    for (let ri = 0; ri < rivers.length; ri++) {
      const r = rivers[ri], drops = r.drops, pts = r.points
      for (let di = 0; di < drops.length; di++) {
        const drop = drops[di]
        const q = pts[(drop.start + drop.end) >> 1]
        if (!q) continue
        let dx = px - q.x
        if (dx > half) dx -= size; else if (dx < -half) dx += size
        const dy = py - q.y
        let dz = pz - q.z
        if (dz > half) dz -= size; else if (dz < -half) dz += size
        const d2 = dx * dx + dy * dy + dz * dz
        if (d2 < bestD2) bestD2 = d2
      }
    }
    if (bestD2 >= 9025) return 0
    const prox = 1 - Math.sqrt(bestD2) * (1 / 95)
    return prox > 1 ? 1 : prox
  }

  spaceBaseHum(p: { x: number; y: number; z: number }, out: { near: number; dome: number; x: number; z: number }): { near: number; dome: number; x: number; z: number } {
    return this.spaceBases.humAt(p, out)
  }

  monumentProximity(p: { x: number; y: number; z: number }): number {
    const m = this.data.monument
    if (!m) return 0
    const dx = wrapDelta(p.x, m.x, this.data.size)
    const dy = p.y - (m.y + 10)
    const dz = wrapDelta(p.z, m.z, this.data.size)
    const d2 = dx * dx + dy * dy + dz * dz
    if (d2 >= 7225) return 0 // 85^2
    const prox = 1 - Math.sqrt(d2) * (1 / 85)
    return prox > 1 ? 1 : prox
  }

  archDraftIntensity(p: { x: number; y: number; z: number }, v: { x: number; z: number }): number {
    return archDraftIntensityAt(this.data, p.x, p.y, p.z, v.x, v.z)
  }

  /** True when the current world can contain lava anywhere (volcanic planet or lava sea). */
  hasLava(): boolean {
    return this.data.settings.kind === KIND_VOLCANIC || (worldSeaKind.value as number) === 0
  }

  /**
   * What the liquid at (x, z) is, or null where the ground is dry. The sea and everything
   * that flows from the volcano are lava on this world.
   */
  liquidKindAt(x: number, z: number): 'lava' | 'water' | null {
    // Above the sea level it is the lake, a river or a pool; otherwise it is the sea.
    const body = this.liquidBodyAt(x, z)
    return body && !body.frozen ? body.liquid : null
  }

  setPadArrivalGlow(strength: number): void { this.spawnPad.setArrivalGlow(strength) }

  materializationPoint(): SpawnPoint {
    const s = materializationPointOf(this.sampler)
    return { position: new THREE.Vector3(s.x, s.y, s.z), heading: s.heading }
  }

  spawnPoint(index: number): SpawnPoint {
    const s = spawnPointAt(this.sampler, index)
    return { position: new THREE.Vector3(s.x, s.y, s.z), heading: s.heading }
  }

  /**
   * A start beside one of this world's animals, for `?meet=` (creatures/meet.ts): open ground 8
   * to 14 m from where it is at this room time where the ground allows it, facing it. An animal of
   * the water is met on the water by a vehicle that `floats`; one that does not is offered dry
   * ground, if any is in reach. Undefined when none lives here; a refusal, with the reason, when
   * one does and nowhere round it is fit to start on.
   */
  meetStart(animal: string, floats = false, aspect?: number): MeetStart | MeetRefusal | undefined {
    // A place and not an animal (MEET_PLACES): the widest ice floe (#1019).
    if (animal === 'floe') {
      const on = this.iceTop > -Infinity ? floeArrival() : null
      return on ? { position: new THREE.Vector3(on.x, on.y, on.z), heading: on.heading, animal: on } : undefined
    }
    if (meetAtVent(animal)) {
      // On the surface straight above the first vent: its animals are on the bed, and the way to them is down.
      // The sea bed is built late in the entry (#151), often after this is asked: its plan is asked for, not its meshes.
      const site = this.seabed.ventSites()[0]
      const surface = site ? this.liquidHeightAt(site.x, site.z) : NaN
      if (!site || !(surface > site.y)) return undefined
      const at = { x: site.x, y: site.y + site.height, z: site.z }
      if (!floats) return { animal: at, refused: 'its vent is on the sea bed, and only a vehicle that floats starts above it' }
      return { position: new THREE.Vector3(site.x, surface, site.z), heading: 0, animal: at }
    }
    const now = dayNow(), ground = this.meetGround()
    // The first of its kind, and where its first picture would lack something (a bank or a trunk
    // before it, no bench beside it), the next: up to six, and the best of them.
    let found: MeetFound | undefined, rank = Infinity, first: { x: number; z: number } | undefined
    for (let nth = 0; nth < 6 && rank > 0; nth++) {
      let asked = this.fauna?.whereabouts(animal, now, nth)
      // A family with one to offer answers the same for every `nth`.
      if (!asked || (first && asked.x === first.x && asked.z === first.z)) break
      first ??= { x: asked.x, z: asked.z }
      // The same question for the moment the arrival's cover lifts: an animal on its round has walked on by then.
      const next = asked.later ? undefined : this.fauna?.whereabouts(animal, now + MEET_LATER, nth)
      if (next) asked = { ...asked, later: { x: next.x, y: next.y, z: next.z } }
      // And where it has walked to a few seconds into the visit: asked only of one whose place is its own and not a show's or a perch's.
      const then = next ? this.fauna?.whereabouts(animal, now + MEET_LATER + MEET_STAY, nth) : undefined
      if (then && Number.isFinite(then.x + then.y + then.z)) asked = { ...asked, after: { x: then.x, y: then.y, z: then.z } }
      const one = meetFind(asked, ground, floats, aspect)
      const score = meetRank(one?.spot)
      if (one && (!found || score < rank)) { found = one; rank = score }
    }
    if (!found) return undefined
    const { spot, animal: at } = found
    const why = meetRefused(found.refused)
    if (!spot) return { animal: at, refused: why || 'no place was tried' }
    const [from, to] = meetBand(at)
    const far = spot.by === 'near' ? meetSmall(spot)
      ? spot.low === false ? 'met a little further off, so its feet stand over the drag ring' : `no place beside it shows it a tenth of the height${why ? `: ${why}` : ''}` : undefined
      : `${spot.by === 'easy' ? 'no bench under 12 degrees beside it, so ground under 20' : spot.by === 'wide' ? `nothing fit ${from} to ${to} m off` : spot.by === 'flattest' ? 'no bench within 60 m, so the flattest ground in reach'
        : 'nothing within 130 m that a braked vehicle holds on, so the least steep footing: it may roll'}${why ? `: ${why}` : ''}`
    const sight = !spot.seen ? 'no place in reach has it in view, so the ground may hide it' : spot.open ? undefined : 'a trunk or a rock may stand before it'
    const shade = spot.shaded ? 'it stands in shade' : undefined, feet = spot.low ? 'its feet show under the drag ring' : undefined
    const walk = spot.leaves ? 'it is on the move and may leave the picture' : undefined
    const lit = [shade, feet, walk].filter(Boolean).join('; ') || undefined
    const hid = sight && lit ? `${sight}; ${lit}` : sight ?? lit
    const searched = far && hid ? `${far}; ${hid}` : far ?? hid
    // What the place is, when the family said (the narwhals' next surfacing), before how it was found.
    const said = at.note && searched ? `${at.note}; ${searched}` : at.note ?? searched
    // What the first picture should show, for whoever judges it: how far across, and how tall.
    const picture = meetFramed(at) && spot.seen && spot.share !== undefined
      ? `in the picture ${Math.round(spot.at * 100)}% across from the left and ${Math.round(spot.share * 100)}% of its height${
        spot.arm > MEET_CAMERA_BACK + .01 ? `, the camera ${spot.arm.toFixed(0)} m behind the vehicle until it is driven` : ''}` : undefined
    const note = said && picture ? `${picture}; ${said}` : picture ?? said
    return { position: new THREE.Vector3(spot.x, spot.y, spot.z), heading: spot.heading, look: spot.look, arm: spot.arm, tip: spot.tip, animal: at, note }
  }

  /**
   * False where anything solid this terrain keeps a list of stands within `r` of the place: what
   * the animals plan round, every colliding stem at the girth of its collider, and the piers of
   * arches, caves and buildings. The animals' own list gives a tree the radius of a sapling: a
   * start two metres clear by it stood inside the flared foot of a Glacial ice tree, and the
   * buggy was thrown out of it at 11 m/s (the preview integrator's trace, 24 December 2026).
   */
  private startClear = (x: number, z: number, r: number): boolean => {
    if (this.faunaClear?.(x, z, r) === false) return false
    const size = this.wrapSize
    const within = (ox: number, oz: number, radius: number) =>
      Math.hypot(size ? wrapDelta(x, ox, size) : ox - x, size ? wrapDelta(z, oz, size) : oz - z) < r + radius
    let open = true
    this.forEachSolidObstacleNear(x, z, r, (ox, oz, radius) => { if (open && within(ox, oz, radius)) open = false })
    if (!open) return false
    for (const o of this.staticObstacles()) if (!o.airOnly && within(o.x, o.z, o.radius)) return false
    return true
  }

  /** What the start searches ask of this world: its own answers, nothing kept. */
  private meetGround(): MeetGround {
    const up = new THREE.Vector3()
    return {
      heightAt: (x, z) => this.heightAt(x, z),
      liquidHeightAt: (x, z) => this.liquidHeightAt(x, z),
      lavaAt: (x, z) => this.liquidKindAt(x, z) === 'lava',
      upAt: (x, z) => this.normalAt(x, z, up).y,
      clear: this.startClear,
      size: this.wrapSize,
      // By the sun over the place at this moment of the room's clock: a link that sets the hour asks again once it has.
      sunAt: (x, z) => sunWhere(x, z, this.wrapSize),
      // As the chase camera asks (ChaseCamera `armRadius`): the planet it keeps its true distance on, where that is on.
      curve: rigidCurve.value ? curveRadius(this.size, curveParam.value) : undefined,
    }
  }

  /** A start at a place a link asks for, or the nearest place to it a vehicle can be seated (`?start=`). */
  startAt(place: { x: number; z: number; degrees?: number }, floats = false): StartPlace | undefined {
    const spot = startNear(place, this.meetGround(), floats)
    return spot && { position: new THREE.Vector3(spot.x, spot.y, spot.z), heading: spot.heading, moved: spot.moved, why: spot.why }
  }

  thermalVentSites() { return this.seabed.sites }

  /** Road centrelines from the roads pass: the volcano road, the rim ring, plain roads. */
  roadPaths(): readonly TerrainRoadPath[] {
    return this.data.roads
  }

  /** Emitter anchors from the vents pass: in the lake, at river sources, along rivers, at pools. */
  vents(): readonly TerrainVent[] {
    return this.data.vents
  }

  /** Caldera centre, the rim ring road (radius and mean height) and the lava lake. */
  summit(): TerrainSummit | null {
    const v = this.data.layout.volcano
    const rim = this.data.roads.find((r) => r.kind === 'rim')
    let rimHeight = 0
    const landing = this.data.layout.massif ? rim?.points[0] : undefined
    if (landing) {
      rimHeight = landing.y
    } else if (rim && rim.points.length > 0) {
      for (const p of rim.points) rimHeight += p.y
      rimHeight /= rim.points.length
    } else {
      rimHeight = this.sampler.heightAt(v.x + rimRoadRadius(this.data), v.z)
    }
    const lake = this.data.lava.lake
    return {
      x: v.x, z: v.z, rimRadius: rimRoadRadius(this.data), rimHeight,
      ...(landing && { landing }),
      lake: lake ? { radius: lake.radius, surface: lake.surface } : null,
    }
  }

  /** Excavated underwater sea caves and coastal tide-grottos stored in `data.caverns` (#705). */
  seaCaveSites(): readonly CavernPlacement[] {
    const caverns = this.data.caverns
    if (!caverns || caverns.length === 0) return []
    return caverns.filter(isSeaCavern)
  }

  mapSanctum(cave: CavernPlacement): { x: number; z: number } | null {
    return grottoEasterEggPlacement(cave)
  }

  /**
   * Where this world's arch stands (#993), or null while `world.arch` is off: the site this ground
   * was planted round, so the stone, its mark on the map and the crossing never part.
   */
  worldArchSite(): ArchSite | null {
    return worldArch.value ? this.data.worldArch ?? null : null
  }

  /** The place an arch was found on a world ahead of its rebuild, under everything the search reads. */
  private worldArchFound?: { key: string; site: ArchSite }
  private static worldArchKey(recipe: string, seed: number, settings: TerrainSettings, sea: ArchSea, work?: HandWork): string {
    return `${archSeatKey({ recipe, sea })}:${ProceduralTerrain.key(seed, settings, work)}`
  }
  /**
   * Hand over the place the far view's worker found for the arch of a world about to be entered, so
   * the rebuild need not search again in the step that swaps the ground (up to 0.2 s, on Ice). It is
   * used only for that very world: with any other setting or sea the rebuild searches for itself, and
   * so it does where anything was made by hand, which the far view does not know of.
   */
  offerWorldArch(recipe: string, seed: number, settings: TerrainSettings, sea: ArchSea, site: ArchSite): void {
    this.worldArchFound = { key: ProceduralTerrain.worldArchKey(recipe, seed, settings, sea, NO_HAND_WORK), site }
  }
  /** The ground the space bases were last built on. */
  private basesVersion = -1
  /**
   * True while the ground that stands, with its bases, and all that has been set since it was made, is the
   * world last offered: the one in the far view.
   */
  get worldArchAsOffered(): boolean {
    const found = this.worldArchFound, sea = archSeaNow()
    const is = (seed: number, settings: TerrainSettings): boolean =>
      found?.key === ProceduralTerrain.worldArchKey(archRecipe(settings.look), seed, settings, sea)
    return !this.pending && this.basesVersion === this.version && !realHoleTrial() && is(this.data.seed, this.data.settings) && is(this.seed, currentTerrainSettings())
  }

  /**
   * Where the arch belongs on this ground, which nobody has shaped, built on or planted: ground
   * somebody has comes with its arch's place (generate.ts). A pure function of the generated ground,
   * the recipe, the seed and the room's sea setting, so every client finds the same site.
   */
  private findWorldArch(sea: ArchSea): ArchSite {
    const recipe = archRecipe(this.data.settings.look)
    const found = this.worldArchFound
    // A trial of other cave openings changes the ground under the same settings.
    if (found && !realHoleTrial() && found.key === ProceduralTerrain.worldArchKey(recipe, this.data.seed, this.data.settings, sea)) return found.site
    // Always from the forest as generated: a client that cleared its trees for the arch and one
    // that has not must score the same ground, or they could disagree after the sea moves.
    const data = this.worldArchTrees && this.worldArchTrees !== this.data.trees ? { ...this.data, trees: this.worldArchTrees } : this.data
    return archSite(archGroundOf(data, sea), recipe, this.data.seed)
  }

  /**
   * The sea has come to rest at another level, frozen or thawed. Where the arch would now stand
   * somewhere else, rebuild the world with it there: a player who joins later finds it there, and
   * two players in one world must drive at one arch.
   */
  private reseatWorldArch(): void {
    const stands = this.worldArchSite()
    // A rebuild on its way seats the arch by the sea it finds.
    if (!stands || this.disposed || this.pending || this.replacing || this.building !== 0) return
    const sea = archSeaNow(), was = this.worldArchSea
    if (was && was.level === sea.level && was.frozen === sea.frozen) return
    this.worldArchSea = sea
    // Ground made by hand is not the planet it is looked for on. The generator, which has that, looks: a
    // reshape, off the main thread, that leaves everything where it is unless the arch moves.
    if (ProceduralTerrain.key(this.seed, currentTerrainSettings()) !== ProceduralTerrain.key(this.seed, currentTerrainSettings(), NO_HAND_WORK)) { this.reshape(); return }
    const site = this.findWorldArch(sea)
    if (site.wet !== stands.wet || site.pose.p.some((v, i) => v !== stands.pose.p[i]) || site.pose.n.some((v, i) => v !== stands.pose.n[i])) this.queueRebuild()
  }

  /**
   * Make ground just generated the ground as played, in one order for the first load and for every
   * rebuild: the cave openings cut (`holes`: already cut by the worker), Fire's old forest left out,
   * then the arch seated on the result. Two orders once put one world's arch on two different
   * grounds (#993), so two players could have disagreed where it stands.
   */
  private settleGround(holes?: SerializedRealHoleState | null): void {
    if (holes) adoptRealHoleState(this.data, holes)
    else applyRealHoleOpenings(this.data)
    // Fire replaces the old snags and crystal props, including their tree colliders.
    if (this.data.settings.look === 0) { this.data.trees = new Float32Array(0); delete this.data.treePlan }
    this.seatWorldArch()
  }

  /**
   * Give the arch its ground on a world just generated, before anything is planted on it: record
   * the site on the data, where the scenery systems reserve it (sceneryOccupancy.ts), and leave
   * out the forest's plants that stand on the plinth or in the corridor through it.
   *
   * With `world.arch` off this changes nothing: no field is set and `data.trees` is the same
   * array the generator made.
   */
  private seatWorldArch(): void {
    const data = this.data
    this.worldArchTrees = plannedTrees(data)
    if (!worldArch.value) return
    // Ground made by hand comes with it, for the sea there was when it was asked for (generate.ts).
    const site = data.worldArch ??= this.findWorldArch(this.worldArchSea = archSeaNow())
    const cleared = withoutArchPlants(site, data.trees, data.treeOriginalSlots, TREE_STRIDE, data.size, wrapCoord)
    if (!cleared) return
    data.trees = cleared.trees
    if (cleared.slots) data.treeOriginalSlots = cleared.slots
  }

  landmarks(): readonly TerrainLandmark[] {
    const worldArchAt = this.worldArchSite()
    const archesOn = Boolean(worldArches.value)
    const cavesOn = Boolean(worldSpringCaves.value)
    const archsOn = Boolean(worldArchitecture.value)
    const sunkenSites = this.sunken.sites()
    const grottoSites = this.grottos.grottoSites()
    if (
      this.version === this.landmarksVer
      && archesOn === this.landmarksArches
      && cavesOn === this.landmarksCaves
      && archsOn === this.landmarksArchs
      && sunkenSites === this.landmarksSunkenRef
      && grottoSites === this.landmarksGrottosRef
      && worldArchAt === this.landmarksWorldArch
    ) return this.landmarksCache
    const out: TerrainLandmark[] = []
    // Tier 1: Major Space Bases and Arabian Nights Desert Sanctuaries.
    if (this.data.spaceBases) {
      for (const sb of this.data.spaceBases) {
        const isSanctuary = (DESERT_SANCTUARY_IDS as readonly string[]).includes(sb.archetype)
        const kind = isSanctuary ? 'sanctuary' : 'base'
        out.push({ x: sb.x, z: sb.z, kind, color: LANDMARK_DEFAULT_COLORS[kind] })
      }
    }
    // Tier 2: Major exploration landmarks (monument, arches, sunken wrecks, elder groves, caverns, sea caves & spring caves).
    const m = this.data.monument
    if (m) out.push({ x: m.x, z: m.z, kind: 'monument', color: LANDMARK_DEFAULT_COLORS.monument })
    if (archesOn && this.data.arches) {
      for (const a of this.data.arches) out.push({ x: a.x, z: a.z, kind: 'monument', feature: 'arch', color: '#f0c96e' })
    }
    if (worldArchAt) {
      const p = worldArchAt.pose.p
      out.push({ x: p[0], z: p[2], kind: 'worldArch', heading: archHeading(worldArchAt), color: LANDMARK_DEFAULT_COLORS.worldArch })
    }
    for (const s of sunkenSites) out.push(s)
    for (const g of grottoSites) {
      out.push({ x: g.x, z: g.z, kind: 'grove', color: LANDMARK_DEFAULT_COLORS.grove })
    }
    if (this.data.caverns) {
      for (const c of this.data.caverns) {
        const color = isSubmergedCavern(c)
          ? SEA_CAVE_MARKER_COLOR
          : isCoastalGrotto(c)
            ? COASTAL_GROTTO_MARKER_COLOR
            : LANDMARK_DEFAULT_COLORS.cavern
        const feature = isSubmergedCavern(c) ? 'sea' : isCoastalGrotto(c) ? 'grotto'
          : c.kind && c.kind !== 'cavern' ? c.kind : c.through ? 'through-tunnel' : 'inland'
        out.push({ x: c.x, z: c.z, kind: 'cavern', feature, passage: c, color })
      }
    }
    if (cavesOn && this.data.caves) {
      for (const c of this.data.caves) out.push({ x: c.x, z: c.z, kind: 'cavern', feature: 'spring-cave', passage: c, color: '#b494ff' })
    }
    // Tier 3: Minor local features (hot spring pools and launch ramps / minor monolith sites).
    for (const p of this.data.lava.pools) {
      if (p.hotSpring) out.push({ x: p.x, z: p.z, kind: 'spring', color: LANDMARK_DEFAULT_COLORS.spring })
    }
    if (archsOn && this.data.architectures) {
      for (const a of this.data.architectures) {
        const isRamp = a.kind === 'launch-ramp' || a.kind === 'spine-ramp' || a.kind === 'split-kickers'
        const kind = isRamp ? 'ramp' : 'minor'
        out.push({
          x: a.x,
          z: a.z,
          kind,
          heading: Math.atan2(-a.dirX, -a.dirZ),
          color: LANDMARK_DEFAULT_COLORS[kind],
        })
      }
    }
    this.landmarksCache = out
    this.landmarksVer = this.version
    this.landmarksArches = archesOn
    this.landmarksCaves = cavesOn
    this.landmarksArchs = archsOn
    this.landmarksSunkenRef = sunkenSites
    this.landmarksGrottosRef = grottoSites
    this.landmarksWorldArch = worldArchAt
    return out
  }

  staticObstacles(): readonly TerrainStaticObstacle[] {
    const archesOn = Boolean(worldArches.value)
    const cavesOn = Boolean(worldSpringCaves.value)
    const archsOn = Boolean(worldArchitecture.value)
    const marsRocksOn = this.marsRocks.active
    const outcroppingsOn = this.outcroppings.active
    if (
      this.version === this.staticObstacleVer
      && archesOn === this.staticObstacleArches
      && cavesOn === this.staticObstacleCaves
      && archsOn === this.staticObstacleArchs
      && marsRocksOn === this.staticObstacleMarsRocks
      && outcroppingsOn === this.staticObstacleOutcroppings
    ) return this.staticObstacleCache
    const obs: TerrainStaticObstacle[] = []
    const m = this.data.monument
    if (m) obs.push({ x: m.x, z: m.z, radius: m.radius + 2.5, topY: m.y + 45 })
    if (cavesOn && this.data.caves) {
      for (const c of this.data.caves) {
        // Leave the central cave mouth & secret chamber open for driving; mark side piers and air roof (#519).
        const topY = c.y + Math.max(c.archHeight, c.chamberHeight) + c.roofThick
        const off = c.halfWidth + c.wallThick * 0.55
        obs.push({ x: c.x + c.dirZ * off, z: c.z - c.dirX * off, radius: c.wallThick * 0.65, topY })
        obs.push({ x: c.x - c.dirZ * off, z: c.z + c.dirX * off, radius: c.wallThick * 0.65, topY })
        obs.push({ x: c.x, z: c.z, radius: c.halfWidth + c.wallThick, topY: topY + 2, airOnly: true })
      }
    }
    if (archesOn && this.data.arches) {
      for (const a of this.data.arches) {
        const topY = a.y + a.archHeight + a.crownThick
        for (const p of archPierPositions(a)) {
          obs.push({ x: p.x, z: p.z, radius: a.pierRadius + 2.2, topY })
        }
        obs.push({ x: a.x, z: a.z, radius: a.halfSpan + a.pierRadius, topY: topY + 2, airOnly: true })
      }
    }
    if (archsOn && this.data.architectures) {
      for (const a of this.data.architectures) {
        if (a.kind === 'chevron-arcade') {
          // Leave central drive-through lane open while marking side colonnade pier belts as obstacles.
          const sinY = Math.sin(Math.atan2(a.dirX, a.dirZ))
          const cosY = Math.cos(Math.atan2(a.dirX, a.dirZ))
          for (const side of [-1, 1]) {
            for (const dz of [-14, 0, 14]) {
              const lx = side * 8.2
              obs.push({
                x: a.x + lx * cosY + dz * sinY,
                z: a.z - lx * sinY + dz * cosY,
                radius: 3.2,
                topY: a.y + 18,
              })
            }
          }
          obs.push({ x: a.x, z: a.z, radius: a.radius, topY: a.y + 20, airOnly: true })
        } else {
          obs.push({ x: a.x, z: a.z, radius: a.radius * 0.72, topY: a.y + 22 })
        }
      }
    }
    if (this.data.spaceBases && this.data.spaceBases.length) {
      for (const sb of this.data.spaceBases) {
        const topY = sb.y + 42
        obs.push({ x: sb.x, z: sb.z, radius: sb.footprintRadius + 6, topY, airOnly: true })
        for (const d of spaceBaseSolids(sb)) obs.push({ x: d.x, z: d.z, radius: d.r, topY, groundOnly: true })
      }
    }
    if (marsRocksOn) {
      const rocks = this.marsRocks.obstacles()
      for (let i = 0; i < rocks.length; i++) obs.push(rocks[i])
    }
    if (outcroppingsOn) {
      const outcrops = this.outcroppings.obstacles()
      for (let i = 0; i < outcrops.length; i++) obs.push(outcrops[i])
    }
    if (this.lakeFloor.active) {
      const lakeObs = this.lakeFloor.obstacles()
      for (let i = 0; i < lakeObs.length; i++) obs.push(lakeObs[i])
    }
    this.staticObstacleCache = obs
    this.staticObstacleVer = this.version
    this.staticObstacleArches = archesOn
    this.staticObstacleCaves = cavesOn
    this.staticObstacleArchs = archsOn
    this.staticObstacleMarsRocks = marsRocksOn
    this.staticObstacleOutcroppings = outcroppingsOn
    return obs
  }

  forEachSolidObstacleNear(
    x: number,
    z: number,
    queryRadius: number,
    visit: (ox: number, oz: number, radius: number) => void,
  ): void {
    const springs = Boolean(scenerySpringPhysics.value)
    const rocksOn = this.marsRocks.active
    const outcroppingsOn = this.outcroppings.active
    if (
      !this.solidObstacleGrid
      || this.solidObstacleGridVer !== this.version
      || this.solidObstacleGridSprings !== springs
      || this.solidObstacleGridRocks !== rocksOn
      || this.solidObstacleGridOutcroppings !== outcroppingsOn
    ) {
      this.solidObstacleGrid = buildSolidObstacleGrid(
        this.data,
        springs,
        rocksOn ? this.marsRocks.obstacles() : undefined,
        outcroppingsOn ? this.outcroppings.obstacles() : undefined,
      )
      this.solidObstacleGridVer = this.version
      this.solidObstacleGridSprings = springs
      this.solidObstacleGridRocks = rocksOn
      this.solidObstacleGridOutcroppings = outcroppingsOn
    }
    this.solidObstacleGrid.forEachNear(x, z, queryRadius, visit)
  }

  /**
   * Graphics level hook: weaker devices switch to coarser chunks sooner. Nothing is hidden,
   * because the volcano has to stay visible from everywhere, and physics is untouched.
   */
  setRenderQuality(quality: TerrainRenderQuality): void {
    this.lastRenderQuality = quality
    const detail = Math.max(0.25, Math.min(1, quality.detail))
    // Full detail shrinks with the square of the detail share: 250 m, 140 m, 62 m.
    const near = LOD_NEAR * detail * detail
    const far = Math.max(near, Math.min(LOD_FAR * detail, quality.drawDistance * 0.6))
    this.lod = [near, far]
    this.meshes.setLodDistances(near, far)
    const objFar = effectiveFarObjectCap(1800, quality.drawDistance)
    const sunkenFar = effectiveFarObjectCap(1200, quality.drawDistance)
    const wideDraw = Math.max(quality.drawDistance, objFar)
    // Forest out to the level's draw distance: 700 m on the weakest phones, or capture.farObjects when active.
    this.trees.setDrawDistance(objFar)
    this.tropicFlora.setDrawDistance(objFar)
    this.monument.setDrawDistance(objFar)
    this.spaceBases.setRenderQuality(quality)
    this.spawnPad.setDrawDistance(objFar)
    this.benthic.setDrawDistance(wideDraw)
    this.seabed.setDrawDistance(wideDraw)
    this.sunken.setDrawDistance(sunkenFar)
    this.caves.setDrawDistance(objFar)
    this.grottos.setDrawDistance(wideDraw)
    this.biomeFlora.setDrawDistance(wideDraw)
    this.arches.setDrawDistance(objFar)
    this.caverns.setDrawDistance(objFar)
    this.marsRocks.setDrawDistance(wideDraw)
    this.outcroppings.setDrawDistance(wideDraw)
    this.lakeFloor.setDrawDistance(wideDraw)
    this.glacialFlora.setDrawDistance(objFar)
    // The ground shader sheds its close-up grain and glitter first, then its colour extras.
    this.detail = quality.detail
    this.look.setDetail(quality.detail)
    this.clip?.look.setDetail(quality.detail)
    // Grass and flowers: everything on desktop, a thinner and nearer cover on phones and
    // tablets, nothing at the safe level.
    // With the three older levels, pick the cover's budget here. A caller that passes the
    // six-step `quality` presets the cover.* settings itself (PRESET_TABLE in
    // core/quality.ts), and writing them again here would undo a player's own fine-tuning
    // on every automatic level change.
    if ((quality as { quality?: number }).quality === undefined) this.cover.setLevel(quality.level)
    this.ensureWaterLevelMap()
  }

  private needsWaterLevelMap(): boolean {
    this.ensureInlandBounds()
    return waterLevelMapWanted(this.volcanics.flowsAreLava, this.hasWaterSea(), this.hasInland)
  }

  private hasWaterSea(): boolean {
    return this.data.settings.dry <= 0 && !isLandlocked(this.data.settings) && worldSeaKind.value === 1 && !waterSeaFrozen.value
  }

  /**
   * The sea's level for the liquid lookups: a landlocked world (#762) has none, so its sea lies far
   * below any ground or carve and no cell anywhere is sea.
   */
  private seaHere(): number {
    return isLandlocked(this.data.settings) ? LANDLOCKED_SEA : seaLevel()
  }

  private *waterLevelMapSteps(version: number): Generator<void, number> {
    const sea = this.seaHere()
    const wetSea = this.hasWaterSea()
    const lavaFlows = this.volcanics.flowsAreLava
    const build = ++this.waterLevelMapBuild
    this.waterLevelMapWhole = false
    const isCurrent = () => !this.disposed && this.version === version && this.waterLevelMapBuild === build
    const work = yield* buildWaterLevelMapSteps(
      this.data.size,
      wetSea ? sea : -Infinity,
      (x, z, ground) => {
        const surface = this.restLevelAt(x, z, isCurrent() ? ground : undefined)
        if (surface > sea) return lavaFlows ? -Infinity : surface
        return wetSea ? surface : -Infinity
      },
      (x, z) => this.sampler.heightAt(x, z),
      this.inlandBounds(),
      undefined,
      undefined,
      isCurrent,
    )
    if (isCurrent()) this.waterLevelMapWhole = true
    return work
  }

  private ensureWaterLevelMap(): void {
    if (this.disposed || this.waterLevelMapVersion === this.version || !this.needsWaterLevelMap()) return
    const ver = this.version
    this.waterLevelMapVersion = ver
    void runSliced(this.waterLevelMapSteps(ver), 5).catch(error => { console.warn('Water level map failed', error) })
  }

  /** Terrain triangles in view at the current levels of detail, versus at full detail. */
  triangleStats(): TriangleStats {
    this.meshes.updateLod(this.game.camera.position)
    return this.meshes.stats(this.game.camera)
  }

  hasFloraBody(bodyHandle: number): boolean {
    return this.grottos.hasFloraBody(bodyHandle) || this.trees.hasFloraBody(bodyHandle)
      || (this.cascadeFerns?.floraSprings?.hasBody(bodyHandle) ?? false)
      || (this.tropicFlora?.floraSprings?.hasBody(bodyHandle) ?? false)
      || (this.mireFlora?.floraSprings?.hasBody(bodyHandle) ?? false)
      || (this.biomeFlora?.floraSprings?.hasBody(bodyHandle) ?? false)
      || (this.fireFlora?.floraSprings?.hasBody(bodyHandle) ?? false)
      || (this.glacialFlora?.floraSprings?.hasBody(bodyHandle) ?? false)
      || (this.benthic.floraSprings?.hasBody(bodyHandle) ?? false)
      || (this.seabed.floraSprings?.hasBody(bodyHandle) ?? false)
  }

  impulseFloraByBody(bodyHandle: number, ix: number, iy: number, iz: number, hitY?: number): boolean {
    if (this.grottos.impulseFloraByBody(bodyHandle, ix, iy, iz, hitY)) return true
    if (this.trees.impulseFloraByBody(bodyHandle, ix, iy, iz, hitY)) return true
    if (this.cascadeFerns?.floraSprings?.impulseByBody(bodyHandle, ix, iy, iz, hitY)) return true
    if (this.tropicFlora?.floraSprings?.impulseByBody(bodyHandle, ix, iy, iz, hitY)) return true
    if (this.mireFlora?.floraSprings?.impulseByBody(bodyHandle, ix, iy, iz, hitY)) return true
    if (this.biomeFlora?.floraSprings?.impulseByBody(bodyHandle, ix, iy, iz, hitY)) return true
    if (this.fireFlora?.floraSprings?.impulseByBody(bodyHandle, ix, iy, iz, hitY)) return true
    if (this.glacialFlora?.floraSprings?.impulseByBody(bodyHandle, ix, iy, iz, hitY)) return true
    if (this.benthic.floraSprings?.impulseByBody(bodyHandle, ix, iy, iz, hitY)) return true
    return this.seabed.floraSprings?.impulseByBody(bodyHandle, ix, iy, iz, hitY) ?? false
  }

  impulseFloraAt(point: { x: number; y: number; z: number }, dir: { x: number; y: number; z: number }, strength: number): void {
    // Seabed and benthic share one seaWake texture: stamp through seabed only so nothing double-stamps.
    this.seabed.impulseAt(point, dir, Math.min(2, Math.max(0.25, strength)))
  }

  floraLocalOffset(bodyHandle: number, worldPoint: { x: number; y: number; z: number }, out: { x: number; y: number; z: number }): boolean {
    if (this.grottos.floraLocalOffset(bodyHandle, worldPoint, out)) return true
    if (this.trees.floraLocalOffset(bodyHandle, worldPoint, out)) return true
    if (this.cascadeFerns?.floraSprings?.attachOffset(bodyHandle, worldPoint, out)) return true
    if (this.tropicFlora?.floraSprings?.attachOffset(bodyHandle, worldPoint, out)) return true
    if (this.mireFlora?.floraSprings?.attachOffset(bodyHandle, worldPoint, out)) return true
    if (this.biomeFlora?.floraSprings?.attachOffset(bodyHandle, worldPoint, out)) return true
    if (this.fireFlora?.floraSprings?.attachOffset(bodyHandle, worldPoint, out)) return true
    if (this.glacialFlora?.floraSprings?.attachOffset(bodyHandle, worldPoint, out)) return true
    if (this.benthic.floraSprings?.attachOffset(bodyHandle, worldPoint, out)) return true
    return this.seabed.floraSprings?.attachOffset(bodyHandle, worldPoint, out) ?? false
  }

  floraAnchorWorld(bodyHandle: number, localOffset: { x: number; y: number; z: number }, out: THREE.Vector3): boolean {
    if (this.grottos.floraAnchorWorld(bodyHandle, localOffset, out)) return true
    if (this.trees.floraAnchorWorld(bodyHandle, localOffset, out)) return true
    if (this.cascadeFerns?.floraSprings?.anchorWorld(bodyHandle, localOffset, out)) return true
    if (this.tropicFlora?.floraSprings?.anchorWorld(bodyHandle, localOffset, out)) return true
    if (this.mireFlora?.floraSprings?.anchorWorld(bodyHandle, localOffset, out)) return true
    if (this.biomeFlora?.floraSprings?.anchorWorld(bodyHandle, localOffset, out)) return true
    if (this.fireFlora?.floraSprings?.anchorWorld(bodyHandle, localOffset, out)) return true
    if (this.glacialFlora?.floraSprings?.anchorWorld(bodyHandle, localOffset, out)) return true
    if (this.benthic.floraSprings?.anchorWorld(bodyHandle, localOffset, out)) return true
    return this.seabed.floraSprings?.anchorWorld(bodyHandle, localOffset, out) ?? false
  }

  blastFlora(at: { x: number; y: number; z: number }, radius: number, strength: number): number {
    const count = this.grottos.blastFlora(at, radius, strength) + this.trees.blastFlora(at, radius, strength)
      + (this.cascadeFerns?.floraSprings?.blast(at, radius, strength) ?? 0)
      + (this.tropicFlora?.floraSprings?.blast(at, radius, strength) ?? 0)
      + (this.mireFlora?.floraSprings?.blast(at, radius, strength) ?? 0)
      + (this.biomeFlora?.floraSprings?.blast(at, radius, strength) ?? 0)
      + (this.fireFlora?.floraSprings?.blast(at, radius, strength) ?? 0)
      + (this.glacialFlora?.floraSprings?.blast(at, radius, strength) ?? 0)
      + (this.benthic.floraSprings?.blast(at, radius, strength) ?? 0)
      + (this.seabed.floraSprings?.blast(at, radius, strength) ?? 0)
    this.cover.pulse(at.x, at.z, Math.min(24, radius * 1.15), Math.min(1.5, 0.55 + strength * 0.04))
    // Forward to seabed only (NOT benthic too): both share one seaWake texture.
    this.seabed.applyRadialBlast(at, radius, Math.min(2, Math.max(0.25, strength * 0.1)))
    return count
  }

  gustFlora(
    origin: { x: number; y: number; z: number }, dir: { x: number; y: number; z: number },
    range: number, coneCos: number, strength: number,
  ): number {
    const count = this.grottos.gustFlora(origin, dir, range, coneCos, strength)
      + this.trees.gustFlora(origin, dir, range, coneCos, strength)
      + (this.cascadeFerns?.floraSprings?.gust(origin, dir, range, coneCos, strength) ?? 0)
      + (this.tropicFlora?.floraSprings?.gust(origin, dir, range, coneCos, strength) ?? 0)
      + (this.mireFlora?.floraSprings?.gust(origin, dir, range, coneCos, strength) ?? 0)
      + (this.biomeFlora?.floraSprings?.gust(origin, dir, range, coneCos, strength) ?? 0)
      + (this.fireFlora?.floraSprings?.gust(origin, dir, range, coneCos, strength) ?? 0)
      + (this.glacialFlora?.floraSprings?.gust(origin, dir, range, coneCos, strength) ?? 0)
      + (this.benthic.floraSprings?.gust(origin, dir, range, coneCos, strength) ?? 0)
      + (this.seabed.floraSprings?.gust(origin, dir, range, coneCos, strength) ?? 0)
    const reach = Math.min(18, range * 0.45)
    this.cover.pulse(origin.x + dir.x * reach, origin.z + dir.z * reach, Math.min(18, range * 0.5), Math.min(1.4, 0.5 + strength * 0.035))
    // Forward to seabed only (NOT benthic too): both share one seaWake texture.
    this.seabed.applyConeGust(origin, dir, range, coneCos, Math.min(2, Math.max(0.25, strength * 0.12)))
    return count
  }

  pickFloraInCone(
    origin: { x: number; y: number; z: number }, dir: { x: number; y: number; z: number },
    range: number, coneCos: number,
  ): FloraPick | null {
    let best: (FloraPick & { score: number }) | null = null
    for (const pick of [
      this.grottos.pickFloraInCone(origin, dir, range, coneCos),
      this.trees.pickFloraInCone(origin, dir, range, coneCos),
      this.cascadeFerns?.floraSprings?.pickInCone(origin, dir, range, coneCos) ?? null,
      this.tropicFlora?.floraSprings?.pickInCone(origin, dir, range, coneCos) ?? null,
      this.mireFlora?.floraSprings?.pickInCone(origin, dir, range, coneCos) ?? null,
      this.biomeFlora?.floraSprings?.pickInCone(origin, dir, range, coneCos) ?? null,
      this.fireFlora?.floraSprings?.pickInCone(origin, dir, range, coneCos) ?? null,
      this.glacialFlora?.floraSprings?.pickInCone(origin, dir, range, coneCos) ?? null,
      this.benthic.floraSprings?.pickInCone(origin, dir, range, coneCos) ?? null,
      this.seabed.floraSprings?.pickInCone(origin, dir, range, coneCos) ?? null,
    ]) if (pick && (!best || pick.score < best.score)) best = pick
    return best ? { handle: best.handle, x: best.x, y: best.y, z: best.z, local: best.local } : null
  }

  baseLook(): number { return this.data.settings.look }
  /** The key (seed, settings and everything the player shaped, laid and painted) of the ground now standing, or being built. */
  private builtKey = ''
  /** The staged rebuild a reshape started, so its listeners can be told it was one. */
  private reshapeToken = -1
  private byReshape = false
  /** The ground a reshape replaced, while its listeners run. */
  private before: HeightSampler | null = null
  /**
   * Regenerate to what the player shaped, laid and painted. Does nothing when the ground already
   * has it, so a caller may ask whenever any of it might have changed (a stroke, a room's build arriving).
   */
  reshape(): void {
    if (ProceduralTerrain.key(this.seed, currentTerrainSettings()) === this.builtKey) return
    // Named before it starts: a rebuild whose heights are ready may reach its listeners at once.
    this.reshapeToken = this.serial + 1
    void this.regenerateStaged()
  }
  regeneratedByReshape(): boolean { return this.byReshape }
  groundRiseAt(x: number, z: number): number {
    if (!this.before) return 0
    const size = this.data.size
    const wx = wrapCoord(x, size), wz = wrapCoord(z, size)
    const rise = this.sampler.heightAt(wx, wz) - this.before.heightAt(wx, wz)
    return Number.isFinite(rise) ? rise : 0
  }
  /** Bases the player built in this world, drawn and collided by the world's base system (#542). */
  setPlayerBases(placements: readonly SpaceBasePlacement[], arrive?: BaseArrivalCue): void { this.spaceBases.setPlayerBases(placements, arrive) }
  builtSolidAt(x: number, y: number, z: number, rest: number): boolean {
    return builtSolidAt(this.spaceBases.playerColliders(), x, y, z, rest)
  }
  builtPassage(): Passage | null { return builtPassage(this.game.world, this.spaceBases.builtColliders()) }
  /** The piece a player is about to place: see SpaceBaseSystem.setPreview. */
  setBasePreview(placement: SpaceBasePlacement | null): void { this.spaceBases.setPreview(placement) }
  moveBasePreview(x: number, y: number, z: number, yaw: number): void { this.spaceBases.movePreview(x, y, z, yaw) }

  onRegenerate(listener: () => void, picture = false): () => void {
    const told = picture ? this.pictures : this.listeners
    told.add(listener)
    return () => told.delete(listener)
  }

  dispose(): void {
    this.goatTrails.dispose()
    this.jointSlots.dispose()
    this.disposed = true
    this.offDryPockets?.()
    this.starBlooms?.dispose()
    freeBloomSkin(this.bloomSkin.skin)
    this.bloomSkin.skin = undefined
    this.fireFlora?.dispose()
    this.fauna?.dispose()
    this.fauna = undefined
    this.unsubscribe()
    this.unsubscribeSeaLevel()
    releaseFireHistory(this)
    this.building = 0
    this.worker?.terminate(); this.worker = null
    this.game.remove(this.lodSystem)
    this.game.remove(this.volcanics)
    this.game.remove(this.trees)
    this.game.remove(this.monument)
    this.game.remove(this.spaceBases)
    this.game.remove(this.spawnPad)
    this.game.remove(this.benthic)
    this.game.remove(this.seabed)
    this.game.remove(this.sunken)
    this.game.remove(this.caves)
    this.game.remove(this.arches)
    this.game.remove(this.caverns)
    this.game.remove(this.rtin)
    setSkyAccessGrids([], 0)
    this.game.remove(this.cascadeFerns)
    this.game.remove(this.tropicFlora)
    this.game.remove(this.grottos)
    this.game.remove(this.mireFlora)
    this.game.remove(this.biomeFlora)
    this.game.remove(this.marsRocks)
    this.game.remove(this.lakeFloor)
    this.game.remove(this.outcroppings)
    this.game.remove(this.glacialFlora)
    this.game.remove(this.marsPebbles)
    this.game.remove(this.cover)
    this.listeners.clear()
    this.pictures.clear()
    this.game.scene.remove(this.meshes.group)
    this.meshes.dispose()
    this.clip?.look.dispose()
    this.caveRock.dispose()
    this.look.dispose()
    if (this.colliders) {
      for (const c of this.colliders) this.game.world.removeCollider(c, false)
      this.colliders.length = 0
    }
    if (this.ice) { this.game.world.removeCollider(this.ice, false); this.ice = null }
    updateSeaLeadSlots(new Float64Array(0), new Int32Array(1), 0, 0, 0, 0)
    setSeaLeads(false, () => Infinity, null)
    if (getActiveSurfBreaks().breaks === this.activeSurfBreaks) setActiveSurfBreaks([], 2048)
  }
}

const EMPTY_SURF_BREAKS: readonly SurfBreak[] = []
/** What sleeps on the ice does not feel a fixed collider move under it. */
const wakeSleeper = (body: RAPIER.RigidBody): void => { if (body.isDynamic() && body.isSleeping()) body.wakeUp() }
