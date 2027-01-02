/**
 * The procedural world as a `Terrain`: generation, the Rapier heightfield, the chunked
 * mesh, and in-place regeneration when the seed or a terrain parameter changes.
 */
import { DRY_POCKETS, dryPockets, onDryPockets, pocketSurface, type DryPocket } from '../water/dryPocket'
import { zoneTop } from './elevationZones'
import { zoneSnowAspect, zoneSnowHold, zoneSnowLine, zoneSnowOn, zoneSnowSoftness, zoneWindScour } from './elevationZonesShader'
import { bakedCavityAt, cachedCavity, sampleCavity, shadeSteps } from './cavity'
import { shaderF16Enabled } from '../../core/shaderF16'
import { type TerrainSnowQuery, evalTerrainSnowCover, glacialHeldCover } from './snowCover'
import { publishLandHulls, type PartingVehicle } from './landParting'
import * as THREE from 'three/webgpu'
import { params, surfaceSeaIceFriction, worldLavaAltitude, worldSeed } from '../../../shared/params'
import { onSeaSettled, seaLevel, seaLevelSpeed, seaSettled, snapSeaLevel } from '../seaLevel'
import { nearestImage, wrapCoord, wrapDelta, wrapDistance } from '../../../shared/wrap'
import { meetPlain, meetReply, meetSteps, type MeetGround, type MeetReply, type Whereabouts } from '../creatures/meet'
import { activeAbyssalFauna } from '../water/activeAbyssalFauna'
import { dayNow } from '../sky/dayCycle'
import { sunWhere } from '../sky/sunWhere'
import { captureFarObjects, effectiveFarObjectCap } from '../../core/captureLimits'
import { longFrames } from '../../core/longFrames'
import { buildWaterLevelMapSteps, clearWaterLevelMap, type InlandBounds } from '../weather/waterLevelMap'
import { recordInitialTerrainGeneration, recordStartupPhase } from '../../core/diagnostics'
import type { Game, System } from '../../core/Game'
import { FIXED_DT, type RAPIER } from '../../core/physics'
import { glacialGroves, scenerySpringPhysics, terrainBenchGround, terrainClipmap } from '../../../shared/previewParams'
import { benchGroundSteps } from './alpineGeo/benchGround'
import { createClipmap } from './clipmap'
import { ClipmapField, GroundReader } from './clipmapField'
import { currentFootGround, setFootGround } from './vegBlend'
import { updateGroundPatch, type GroundPatch } from './groundPatch'
import { curveParam, syncCurveObject, updateCurve } from '../curve'
import { comesOutAt, comingOut } from '../comingOut'
import { localTerrainCeiling, updateGroundClearance } from './limbEase'
import { AlienSkyMesh } from '../sky/AlienSkyMesh'
import { geographyOf, type GeographyPlace } from '../guide/geography'
import { isHotSpringExposed, resolveBiomeContext, riverDropExposure, worldHasMoltenLava } from '../biomeCanon'
import type { FloraPick, GatheringSite, MeetSoFar, MeetStart, RailLine, SpawnPoint, Terrain, TerrainLandmark, TerrainRenderQuality, TerrainRoadPath, TerrainStaticObstacle, TerrainSummit, TerrainVent } from '../Terrain'
import { BUILT_BASE_COLOR, LANDMARK_DEFAULT_COLORS } from '../../../shared/mapParams'
import { recipeIdForLook } from '../../../shared/recipes'
import { archClearingDiscs, inArchClearing } from '../arch/archClearing'
import { archForest } from '../arch/archForest'
import { type ArchGround, type ArchSea, archGroundOf, archHeading, archSite, archSiteSteps } from '../arch/archLayout'
import type { ArchSite } from '../arch/contract'
import { worldArch } from '../arch/params'
import type { UnseenSolids } from '../arch/unseenSolids'
import { DESERT_SANCTUARY_IDS } from '../architecture/grammar'
import { GroundTiles, NotingSampler, changedGround, changedGroundSteps, movedShore, movedThings, movedWater, sameValue } from './groundTiles'
import { LampCaves, type LampCave } from './caves/lampCave'
import { LampIces, type LampIce } from './lampIce'
import { createTerrainColliders, recenterTerrainColliders, reshapeTerrainColliders, terrainColliderSteps } from './collider'
import { adoptRealHoleState, applyRealHoleOpenings, buriedInCaveRock, realHoleTrial, supportBelowAt, type SerializedRealHoleState } from './caves/realHoles'
import { createSeaIceColliders, raiseSeaIceCollider, recenterSeaIceColliders, seaFrozen, seaLeadRevision, setSeaLeads, updateSeaLeadSlots } from './seaIce'
import { LeadKeeper } from './leadKeeper'
import { LEAD_WATER_EPS, NO_SEA_LEVEL, leadEdgeAt, leadWallTilesSteps, shelfGeometrySteps, iceTopAt, type LeadPlan, type WallTile } from './seaLeads'
import { activeFloeView, activeFloes } from './floes/mount'
import type { FloeView } from './floes/Floes'
import type { IcePlace, IcePose, IceSeat, Quat, Vec3 } from './floes/place'
import { alpineIceLine, alpineIceWaveScale, terrainSnowHeight } from './alpineIce'
import { RIVER_WIDEN } from './riverConstants'
import { lavaSurfaceAt, liquidFlowAt, riverProfileAt, riverStripAt, riverSurfaceRevision } from './lava'
import { magmaGeyserForce } from './geysers'
import { chimePlates } from '../chime/params'
import { chimeObstacles, chimeSearchSteps, chimeSites, singerClearings, singerPlace } from '../chime/sites'
import { slabObstacles } from '../creatures/drylandFauna/lizards/slab'
import { monumentForceAt } from './monumentLayout'
import { Monument } from './MonumentSystem'
import { type BaseDisc, spaceBaseOverhangs, spaceBaseSolids, spaceBaseSteerSolids, spaceBaseTop } from '../architecture/baseFootprint'
import { SpaceBaseSystem, type BaseArrivalCue, type Occupant } from '../architecture/SpaceBaseSystem'
import { jumps, loopRows } from '../architecture/lunarCircuit'
import { periluneSite } from '../architecture/perilune'
import { builtSolidAt } from '../../build/builtSolid'
import { builtPassage, type Passage } from '../../build/builtPassage'
import type { SpaceBasePlacement } from '../architecture/spaceBaseLayout'
import { baseMap, builtPlaces } from '../architecture/baseMap'
import { worldArchitecture } from './architectureLayout'
import { archDraftIntensityAt, archPierPositions, archSlipstreamForceAt, worldArches } from './archLayout'
import { NaturalArches } from './NaturalArches'
import { MaterializationPad } from './MaterializationPad'
import { BenthicReef } from './BenthicReef'
import { SeabedLife } from './SeabedLife'
import { LakeFloorScenery, originalLakeFloor } from './LakeFloorScenery'
import { SunkenStructures } from './SunkenStructureSystem'
import { sunkenGateForceAt } from './sunkenStructures'
import { springCavePoolSurfaceAt } from './springCaveLayout'
import { cavernPoolAt, springBed, floorAt, FLOOR_LIFT } from './caves/cavernShape'
import { Caverns } from './caves/Caverns'
import { CaveGlowWorms } from './caves/glowWorms/CaveGlowWorms'
import { RtinTerrain } from './rtin/RtinTerrain'
import { type RtinBuild, levelsDownTo } from './rtin/rtinMesh'
import { rtinFinest as rtinFinest_, rtinOn } from './rtin/rtinParams'
import { ArchipelagoFerns } from './ArchipelagoFerns'
import { TropicFlora } from './tropicFlora/TropicFlora'
import { nearCavern } from './caves/cavernLayout'
import { cavesAlone } from './caves/cavernStands'
import { grottoEasterEggPlacement } from './caves/grottoEasterEggs'
import { CAVERN_REACH, type CavernPlacement, planDistance, toLocal } from './caves/cavernShape'
import { insetHoleCells, insetRoofAt } from './terrainInsets'
import { flashSwitches } from '../../core/flashSwitches'
import { insideEnclosureAt } from './caves/enclosurePlan'
import { COASTAL_GROTTO_MARKER_COLOR, SEA_CAVE_MARKER_COLOR, isCoastalGrotto, isSeaCavern, isSubmergedCavern } from './caves/seaCaveLayout'
import { smoothstep } from './noise'
import { resolvedQualityProfile } from '../../core/quality'
import { type CaveRock, createCaveRock } from './caves/rockMaterial'
import { lightMap, lightMapFloor, lightMapOpen, takeSkySettings } from '../weather/skyReach'
import { weatherTime } from '../weather/wind'
import { waterRiverLines } from '../water/falls'
import { seaWaves, setWaterClock } from '../water/seaWaves'
import { configureLiquidWaves, liquidWaveCrest, liquidWaveOffset, liquidWaveSlope, liquidWaveSpeed, type LiquidBody } from '../water/liquidWaves'
import { ARCHIPELAGO_LOOK, getActiveSurfBreaks, placeSurfBreaks, setActiveSurfBreaks, shouldResyncSurfBreaks, surfBreaksActive, type SurfBreak } from '../../../shared/water/surfBreaks'
import { waterRiverMaxSpeed, waterSeaFrozen } from '../water/params'
import { type TerrainData, generateTerrain } from './generate'
import { type GlacialFieldPhases, LOOK_GLACIAL, glacialFieldPhases, sampleGlacialField } from './glacialFields'
import { type SliceStep, drain, LateJob, runSliced } from '../../core/sliced'
import { LOOK_ALPINE, type TerrainSettings } from './settings'
import { type TerrainResult, requestTerrain, riftPlanningSea } from './terrainWorkerClient'
import { WorkerCaves } from './caves/caveWorkerClient'
import { type BootGround, terrainKey, terrainKeys } from './bootTerrain'
import { archOnPlanet, type ArchSeat, archSeatKey } from '../arch/archGround'
import { archSeaNow, groundKey, handWork, hasHandWork, NO_HAND_WORK } from './handWork'
import { type TerrainMaterial, createTerrainMaterial, inlandWaterFor, terrainBlendWidth } from './material'
import { lavaPackFits } from '../../core/textureBudget'
import { attachTerrainPbrRenderer, fetchTerrainPbrPackAhead, terrainPbrPackFor, terrainPbrPackForEntry } from './pbrTerrainPacks'
import { SnowDeformSystem, snowDeformCompiled } from './snowDeform'
import { LOD_FAR, LOD_NEAR, type TerrainMeshes, type TriangleStats, createTerrainMeshes } from './mesh'
import { rimRoadRadius } from './roads'
import { alpineAscentActive, alpineAscentRoute, alpineLandscapeEnabled, alpineValleyActive, alpineValleyRoute } from './alpineValley'
import { type WaterIn, builtOn, madeGround, madeWorld, sameWorld } from './madeGround'
import { piecesChanged } from '../creatures/ways'
import { HeightSampler, sealSeam } from './sampler'
import type { SculptStamp } from './sculpt'
import { hasPaths, pathTuning, type PlayerPaths } from './playerPaths'
import { KIND_VOLCANIC, TERRAIN_PARAM_IDS, alpineRevision, currentTerrainSettings, hasMarsOceans, isLandlocked, terrainRoadStyle, worldSeaKind } from './settings'

/** The sea of a world that has none, metres: under any ground or carve. */
const NO_SEA = -10_000
const NO_RAILS: readonly RailLine[] = []
/** A road somebody built this far over the ground is driven under, m. The tallest vehicle is 4 m. */
const DRIVE_UNDER = 6
import { paletteFor } from './palettes'
import { bakeMapColours, mapColourSteps, MAP_GRID, type MapSurface } from './mapColours'
import { type SurfaceInput, type SurfaceKind, classifySurface, volcanicSoilShareAt } from './surface'
import { faunaGround } from './faunaGround'
import { LOOK_KALRAITH, LOOK_OBSIDIAN } from './regionalGeology'
import { arrivalPlacesOf, materializationPointOf, spawnPointAt } from './spawn'
import { riftPortraitYaw } from './arrivalView'
import { GroundCover, coverMergeSupported } from './groundcover'
import { carrySeamShift, resetSeamShift, seamShift } from './seamShift'
import { Grottos } from './Grottos'
import { createStarBlooms, freeBloomSkin, type BloomSkin } from './starBloom/StarBlooms'
import { MireFlora } from './mireFlora/MireFlora'
import { mireLaid, mirePlants, mireWater } from './mireFlora/planting'
import { LOOK_MIRE } from './SucculentGroves'
import { ObsidianFlora } from './obsidianFlora/ObsidianFlora'
import { BadlandsFlora } from './badlandsFlora/BadlandsFlora'
import { BiomeFloraSystem, LOOK_DESERT } from './biomeFlora/BiomeFloraSystem'
import { MarsRocks } from './MarsRocks'
import { LOOK_MARS } from './marsRegolith'
import { MoonMarker } from './MoonMarker'
import { alienBaseSteps, type MoonAlienBase } from '../moonAlienBase'
import type { RockShell } from './graniteBoulders/rockShell'
import { type PreparedSites, TerrainOutcroppings } from './TerrainOutcroppings'
import { ObsidianField } from './obsidianBlades/field'
import { obsidianObstacles } from './obsidianBlades/obstacles'
import { DEFAULT_OUTCROP_RECIPES } from './outcropRecipes'
import { MARS_OUTCROP_RECIPE, refreshMarsGround } from './marsButtes'
import { GlacialFlora } from './glacialFlora/GlacialFlora'
import { glacialFootprint } from './glacialFlora/plantFootprints'
import { fireFootprint } from './fireFlora/plantFootprints'
import { GoatTrails } from './goatTrails/GoatTrails'
import { adoptFireArrival, FIRE_BANK_MARGIN, fireBaseGround, fireFootprints, fireLaidSteps, fireSiteSteps } from './fireFlora/layout'
import { MarsPebbles } from './MarsPebbles'
import { timberImpact } from './timber'
import { Trees, forEachTreeSolidNear, type TreeSolid } from './trees'
import type { createFireFlora } from './fireFlora/FireFlora'
import { plantedSolidWithin } from './plantedSolids'
import { buildSolidObstacleGrid, SolidObstacleGrid } from './solidObstacleGrid'
import { prefetchConiferPrep } from './conifers/coniferPrep'
import { coniferDeepCrowns } from './conifers/coniferForest'

/** How long a rebuild waits for the tree prep worker before planting without it. */
const CONIFER_PREP_WAIT_MS = 2500
import { castSteps, hasCast, reshapeCastSteps, type CastHandle } from '../creatures/cast'
import { ALPINE_FAUNA_RECIPE, type WorldFaunaContext } from '../creatures/worldFauna'
import { headlightAnimals } from '../creatures/worldFauna/coatLight'

interface SlowSystem { slowSteps(): Iterator<unknown> }
import { leadsMoveBears } from '../creatures/glacialFauna/habitat'
import { Keepsakes } from '../creatures/keepsakes'
import { hasGlacialBasin } from './worldTraits'
import { TREE_STRIDE, forestOccupancy, plannedTrees } from './forest'
import { SceneryOccupancy, shelfDiscs } from './sceneryOccupancy'
import { Volcanics } from './volcanics'
import { activeVehicles, type Vehicle } from '../../vehicles/Vehicle'
import { groundColour } from '../../vehicles/effects/groundTone'
import { caveBounce, caveMouthSky } from './caves/caveBounce'
import { type Enclosure, buildEnclosureGridSteps, enclosureFrame, worldEnclosures } from './caves/skyAccess'
import { type AccessGrid } from './caves/skyAccessParams'
import { beginSkyAccess, fillSkyAccess, followSkyAccess, nearestUnbuilt, setSkyAccessGrids } from './caves/skyAccessNodes'
import { buildFireHistory } from './fireHistory'
import { fireHistoryOwner, releaseFireHistory, setFireHistory, terrainFireHistory } from './fireHistoryShading'
import { buildFireFissures } from './fireFissures'
import { releaseFireFissures, setFireFissures } from './volcanicRifts'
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
export interface SeamVehicle extends PartingVehicle {
  readonly zorbed?: boolean
  shiftBy(dx: number, dz: number): void
  /** What is drawn of it: `userData.materializing` is true until it has landed (Materialize.ts). */
  object?: THREE.Object3D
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

/**
 * Fetch the ground photographs of the world these settings describe (without them, the one in the
 * parameters), whether or not there is a terrain yet. A lava world waits until the device has said
 * how many textures it gives, because without room for the pack nothing may be downloaded.
 */
export function fetchGroundFor(settings: TerrainSettings = currentTerrainSettings(), priority?: RequestPriority): void {
  // As setLook will choose it (material.ts), but for a lava world on a device without room for a pack: it gets none either way.
  const full = settings.kind === KIND_VOLCANIC && !lavaPackFits()
  fetchTerrainPbrPackAhead(full ? null : terrainPbrPackFor({ look: settings.look, ascent: alpineLandscapeEnabled({ settings }), relief: settings.alpineRelief ?? 0 }), priority)
}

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
  data!: TerrainData
  /** Milliseconds the last generation took (generation only, not upload). */
  lastGenerateMs = 0
  /** Nodes inspected during the latest syncSceneCurve pass (diagnostic perf counter). */
  lastCurveNodesVisited = 0
  private sampler!: HeightSampler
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
  private meshes!: TerrainMeshes
  /** The last render quality request, re-applied when the meshes are rebuilt or capture far-object reach changes. */
  private lod: [number, number] | null = null
  private lastRenderQuality: TerrainRenderQuality | null = null
  private look!: TerrainMaterial
  private clip: { field: ClipmapField; look: TerrainMaterial; snow: boolean } | null = null

  private detail = 1
  private disposed = false
  private offDryPockets?: () => void
  private waterLevelMapVersion = -1
  private waterLevelMapBuild = 0
  /** The map drawn is a finished one for the water standing: a reshape elsewhere may leave it. */
  private waterLevelMapWhole = false
  private unsubscribeSeaLevel!: () => void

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

  /** Fire's fissures (#898) come with the world from its generation; a world made without that pass traces them here. */
  private syncFireFissures(): void {
    const data = this.data
    if (this.disposed || !data) return
    if (data.fireFissures === undefined) data.fireFissures = buildFireFissures(data)
    setFireFissures(data.fireFissures, this)
  }

  private usesSnowField() {
    const look = this.data.settings.look
    return snowDeformCompiled() && (look === LOOK_GLACIAL || look === LOOK_ALPINE)
  }

  private makeMeshes(): TerrainMeshes {
    return drain(this.meshSteps(false))
  }

  private *meshSteps(deferCavity: boolean): Generator<SliceStep, TerrainMeshes> {
    // The Caverns system below draws every cavern's own ground, so the grid under it is hidden (#762).
    if (!terrainClipmap.value) {
      this.groundReader.follow(null)
      return createTerrainMeshes(this.data, this.look.material, insetHoleCells)
    }
    const field = new ClipmapField()
    this.groundReader.follow(field)
    field.setInsetHoles(true)
    const snow = this.usesSnowField()
    const look = createTerrainMaterial(field.nodes(snow), this.look.roadField)
    this.clip = { field, look, snow }
    look.setSummit(this.summitHeight())
    look.setZoneTop(alpineRevision(this.data.settings) >= 1 ? zoneTop(this.data) : 0)
    look.setRoads(this.data.roads, this.data.size, this.data.layout.spawns)
    this.syncFireHistory()
    this.syncFireFissures()
    if (this.look.coverShade) look.setCoverShade(this.look.coverShade)
    look.setDetail(this.detail)
    this.lightLake()
    yield
    if (deferCavity) yield* field.prepareSteps(this.data, false)
    yield
    return createClipmap(this.data, look.material, field, undefined, deferCavity ? { deferCavity: true } : undefined)
  }

  private refreshMarsGround() {
    if (this.outcroppings) refreshMarsGround(this.outcroppings, this.clip?.look.material ?? null)
  }

  private replaceMeshes() {
    this.game.scene.remove(this.meshes.group)
    this.meshes.dispose()
    this.clip?.look.dispose()
    if (this.clip?.snow && !this.usesSnowField()) this.snowDeform?.releaseTargets(true)
    this.clip = null
    this.meshes = this.makeMeshes()
    this.caverns?.refreshGroundMaterial()
    this.refreshMarsGround()
    this.rtin?.refreshMaterial()
    if (this.lod) this.meshes.setLodDistances(...this.lod)
    this.meshes.updateLod(this.game.camera.position)
    this.game.scene.add(this.meshes.group)
  }
  /** The drawn ground's height, lean and rock at any place, for the feet of plants (#1067). */
  private readonly groundReader = new GroundReader()
  /** The terrain's colliders: one heightfield, or chunks with the real-hole trial (caves/realHoles.ts). */
  private colliders: RAPIER.Collider[] = []
  private readonly listeners = new Set<() => void>()
  /** Told after a reshape has settled, one a frame: see Terrain.onRegenerate. */
  private readonly pictures = new Set<() => void | Iterable<undefined>>()
  afterRockRebuild?: Terrain['afterRockRebuild']
  private unsubscribe!: () => void
  private readonly builders = new Map<string, { steps: () => Iterator<unknown>; crossingsOnly: boolean }>()
  private pending = false
  /** A change of weather.lightMap or its dials on its way to the land (weather/skyReach.ts), or null. */
  private light: Generator<void> | null = null
  /** How many of those the land has put in: a capture script reads it to know that a switch has landed. */
  lightCommits = 0
  private lodSystem!: System
  private wasRound = false
  private cameraLed = false
  /** How much of the next physics step has passed in this picture, 0 to 1, and the time the animals have in it, seconds. */
  private share = 0
  private animalsAt = -Infinity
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
   * `share` is how much of the next physics step has passed: the game's time stands still between two of those, and an animal that goes by that alone
   * stops in every sixth picture at 60 a second, beside vehicles that do not (#820). A picture drawn again, for a capture, keeps what it had.
   */
  afterCamera(share = this.share): void {
    this.cameraLed = true
    this.share = share
    this.followCamera()
    this.volcanics.afterCamera()
    this.caverns.afterCamera()
    // After a pause or a stall the game drops what it had of a step: the animals wait for it then, and never go back by that little.
    const at = this.game.time + share * FIXED_DT
    if (at >= this.animalsAt || at < this.animalsAt - FIXED_DT) this.animalsAt = at
    this.fauna?.update(this.animalsAt)
    this.colony?.draw(this.colonyFrame)
    this.colonyFrame = 0
    this.goatTrails?.update(this.fauna?.goats?.bands(), this.game.camera, this.game.worldInView && !comingOut())
    this.goatTrails?.wearSeams?.(this.fauna?.goats)
  }
  private fauna?: CastHandle
  private snowFamily?: CastHandle['glacial']
  /**
   * False where a trunk, a rock or a player's piece fills the disc: what the animals plan round, kept for a visit that starts beside one.
   * Bodies and nests belong in it. Ground kept free for an animal's own walk does not: a link's lens may stand over a path,
   * and a start keeps off the way through `MeetAbout.way`. A path in here closed every place beside the Chime (#1095).
   */
  private faunaClear?: (x: number, z: number, radius: number) => boolean
  /** Ground kept free for the Chime's own walk and its glass, which the other animals plan round. */
  private faunaReserved: readonly { x: number; z: number; radius: number }[] = []
  /** `faunaClear` as the world was made, and off the Chime's plates and paths: homes are chosen on it, and Kalraith's glass plants find the herd's walk with it. */
  private faunaMade?: (x: number, z: number, radius: number) => boolean

  /** What the animals living here planned their rounds from. Their ground keeps following the world. */
  private faunaPlan: { data: TerrainData; trees: ArrayLike<number>; rocks: number[]; plants: number[]; habitat: unknown; profile: string } | null = null
  /** All that had moved when some of them were asked last, while a later stroke keeps the rest from it: a tree cut and planted again
   * between the two shows in neither world, and those who were asked may live by the one without it. */
  private faunaMoved?: GroundTiles | null
  /** The ground they are given: one for as long as the terrain lasts, and it follows the world. */
  private faunaSampler?: NotingSampler
  /** What they leave to themselves when a stroke has them made again (creatures/keepsakes.ts). */
  private readonly faunaKeep = new Keepsakes()

  /**
   * What the animals plan round, and the same as the world was made (creatures/home.ts). Fire's plants are as every client
   * plans them: a wider plant-free margin somebody sets for themselves moves no animal. The marsh is as it is drawn: frogs
   * live on its plants, so they plan with the ones that grew.
   */
  private *faunaFlora(): Generator<SliceStep, Pick<WorldFaunaContext, 'plants' | 'grove' | 'asMade'>> {
    const now = this.sampler, look = Math.round(this.data.settings.look)
    if (look === LOOK_MIRE) {
      const grottos = this.grottos.laid(), waterAt = this.openWaterIn
      const plants = mirePlants(now, waterAt, grottos)
      // Only the live grove needs moving pads. Fresh callbacks would invalidate the original home on every stroke.
      return {
        grove: { grottos, ...plants, waterAt, geckos: () => this.geckoRaves, cups: () => this.mireFlora?.cups, tiltAt: (x, z) => this.mireFlora?.tiltAt(x, z) },
        asMade: { grove: { grottos, waterAt, ...(this.data.made ? mireLaid(now, waterAt, grottos) : plants) } },
      }
    }
    if (look !== 0) return { plants: (yield* this.glacialFlora.planSteps()).map(glacialFootprint) }
    const grottos = this.grottos.laid(), sites = yield* fireLaidSteps(now, { grottos })
    const asMade = { plants: fireFootprints(this.data, sites) }
    if (!this.data.made) return { ...asMade, asMade }
    const { liquid, banks } = fireBaseGround(now)
    return { plants: (yield* fireSiteSteps(now, liquid, banks, FIRE_BANK_MARGIN, { grottos })).map(fireFootprint), asMade }
  }

  /** The world the animals live in, and the open leads they were planned round. */
  private faunaData?: TerrainData
  private faunaLeads: LeadPlan | null = null
  /** The water level the animals and the star-blooms were planned by. */
  private faunaSea?: number
  private bloomSea?: number

  /**
   * The leads were planned again under a world that stands: the sea moved, or the host changed how many there are. Where that
   * reaches a shore of the polar bears, they are made again behind the veil, as for somebody who joins now. The seals
   * and penguins find new places by themselves (iceFauna/index.ts). Changes made while the veil is up are run one after the
   * other under it, so each asks again: the first makes the animals for the leads of that moment, and the rest find it done.
   * A rebuild on its way makes the animals itself, and asks again here once it is done: the settings of a world being entered
   * arrive before its ground, and a veil for the bears left behind would cover the crossing (#993).
   */
  private replanBears(): void {
    const data = this.data
    const moved = () => {
      const shores = this.fauna?.glacial?.plans.shores
      return !this.disposed && this.ready && !!shores && this.data === data && this.faunaData === data && leadsMoveBears(shores, this.faunaLeads, this.leads.plan)
    }
    if (!moved()) return
    const apply = () => { if (moved()) this.refreshFauna(new GroundTiles(data.size)) }
    if (this.game.quality) this.game.quality.preparePostChange('Moving the bears to solid ice', apply)
    else apply()
  }

  /**
   * The Mire's water has settled at another level. The trees stay. The pads, lotuses and star-blooms are planted along the
   * new shore, and the animals that live on them move in the same step behind the veil, as for somebody who joins now.
   */
  private replantShore(): void {
    const data = this.data
    const moved = () => !this.disposed && !this.leavesSlowWork() && sameWorld(this.data, data) && data.settings.look === LOOK_MIRE && seaSettled() &&
      [this.mireFlora.plantedSea, this.bloomSea, this.faunaSea].some(planted => planted !== undefined && planted !== seaLevel())
    if (!moved()) return
    const apply = () => {
      // Two changes can wait for one veil: the first plants for the level of that moment, and the second finds it done.
      if (!moved()) return
      // The mushrooms come back where they were, without the bed the Waft had planted: it looks for a dry one again.
      this.grottos.rebuild()
      this.mireFlora.rebuild()
      this.starBlooms?.dispose()
      this.bloomSkin.skin?.ring.leave()
      this.starBlooms = this.bloomSea = undefined
      this.refreshFauna()
    }
    if (this.game.quality) this.game.quality.preparePostChange('Moving the Mire plants', apply)
    else apply()
  }

  /** Whether a vehicle stands within `radius` metres of a place. */
  private readonly vehicleNear = (x: number, z: number, radius: number): boolean => {
    const f = this.seam, size = this.data.size
    if (!f) return false
    const near = (body: RAPIER.RigidBody) => {
      if (!body.isValid()) return false
      const p = body.translation()
      return wrapDistance(p.x, p.z, x, z, size) < radius
    }
    return near(f.player.body) || f.others().some(v => near(v.body))
  }

  private fireRefresh?: LateJob
  /** `changed`: where a reshape moved the ground (null: another world). Animals whose own country is as they planned it live on (#542). */
  private refreshFauna(changed: GroundTiles | null = null): void {
    this.fireRefresh?.drop()
    // A stroke whose rebuild is still on its way to them, or half way through them, has moved ground of theirs too.
    if (changed && this.owed !== undefined) changed = this.owed && changed.add(this.owed)
    if (this.data.settings.look !== 0) return drain(this.faunaSteps(changed))
    // Grotto placement can change during play. A synchronous drain would
    // turn every spoke of Fire's bank survey back into one long frame.
    this.fireRefresh = new LateJob(this.faunaSteps(changed))
    void this.fireRefresh.sliced(1)
  }

  /**
   * The newest making of the animals. A stroke's takes a second or two, and the sea, the leads or the mushrooms can have them made anew
   * meanwhile: the older one finds that out before its next piece and stops. Going on, it left a second set in the scene that nobody moved.
   */
  private faunaMaking?: Generator<SliceStep, void>
  private *faunaSteps(changed: GroundTiles | null = null, crossingAt?: WorldFaunaContext['crossingAt']): Generator<SliceStep, void> {
    const making = this.faunaMaking = this.makeFauna(changed, crossingAt)
    try {
      for (;;) {
        const step = making.next()
        if (step.done) return
        yield step.value
        if (this.faunaMaking !== making) return
      }
    } finally {
      making.return()
      if (this.faunaMaking === making) this.faunaMaking = undefined
    }
  }

  private *makeFauna(changed: GroundTiles | null, crossingAt?: WorldFaunaContext['crossingAt']): Generator<SliceStep, void> {
    const data = this.data
    if (!hasCast(data)) {
      this.dropFauna()
      return
    }
    const started = performance.now(), profile = resolvedQualityProfile(), before = this.faunaPlan
    const living = changed && before?.profile === profile ? this.fauna : undefined
    // Gone at once unless they may live on: until the last piece nothing may take the old animals for this world's (`replanBears`).
    if (!living) this.dropFauna()
    this.faunaData = data
    this.faunaLeads = this.leads.plan
    this.faunaSea = seaLevel()
    // Both searches before anything asks for what they find.
    if (data.made) yield* chimeSearchSteps(data.made)
    yield* chimeSearchSteps(data)
    yield
    const trees = plannedTrees(data), habitat = this.lakeFloor?.habitat(), flora = yield* this.faunaFlora()
    yield
    const rocks = [this.marsRocks, this.outcroppings, this.obsidian, this.lakeFloor].flatMap(s => s ? [...s.obstacles()].flatMap(o => [o.x, o.radius, o.z]) : [])
    const plants = flora.grove?.plants ? flora.grove.plants.flatMap(p => [p.x, p.y, p.z, p.scale])
      : (flora.plants ?? []).flatMap(p => [p.x, p.reach, p.z, p.trunkRadius])
    const forest = forestOccupancy(data), solid = new SceneryOccupancy(data.size)
    for (let i = 0; i < rocks.length; i += 3) solid.register({ x: rocks[i], z: rocks[i + 2], radius: rocks[i + 1], clearance: 0, category: 'rock' })
    // Both the first home and the walks on today's ground keep off the whole way, including the causeways.
    const archWay = data.worldArch && archClearingDiscs(data.worldArch)
    if (archWay) for (const disc of archWay) solid.register({ ...disc, clearance: 0, category: 'worldArch' })
    const natural = (x: number, z: number, r: number) => !forest.overlaps(x, z, r) && !solid.overlaps(x, z, r)
    this.faunaClear = (x: number, z: number, r: number) => natural(x, z, r) && !builtOn(data, x, z, r)
    // Reserve both paths and the glass for herd planning even if the host hides the plates, and as the world was
    // made with them: no brush stroke moves them (#542). The visitor camera sees through empty paths and checks
    // the actual plates through the solid obstacle list.
    const world = data.made ?? data
    const reserved = this.faunaReserved = [...chimeObstacles(world, 'steer'), ...singerClearings(world)]
    const free = (x: number, z: number, r: number) => reserved.every(p => (x - p.x) ** 2 + (z - p.z) ** 2 >= (r + p.radius) ** 2)
    const woods = forestOccupancy(world)
    const shapedAlpine = data.made && ALPINE_FAUNA_RECIPE.matches(world)
    const original = shapedAlpine ? this.outcroppings?.original : undefined
    let originalSolids: SceneryOccupancy | undefined
    if (shapedAlpine) {
      // A guest arriving after a stroke must choose the same first home as the host.
      const occupied = new SceneryOccupancy(world.size)
      originalSolids = occupied
      const add = (x: number, z: number, radius: number) => occupied.register({ x, z, radius, clearance: 0, category: 'rock' })
      for (const rock of this.marsRocks.originalObstacles()) add(rock.x, rock.z, rock.radius)
      for (const rock of original?.obstacles ?? []) add(rock.x, rock.z, rock.radius)
      for (const { anchor } of (yield* originalLakeFloor(this.sampler)).lodges) add(anchor.lodgeCenter.x, anchor.lodgeCenter.z, anchor.lodgeRadius + .6)
    }
    if (world.bladeClusters?.length || world.fireShelves?.length || world.lava?.rivers?.some(r => r.glassLips?.length)) {
      yield
      originalSolids ??= new SceneryOccupancy(world.size)
      for (const rock of obsidianObstacles(world.bladeClusters ?? [], world.fireShelves ?? [], world.lava?.rivers)) {
        originalSolids.register({ ...rock, clearance: 0, category: 'rock' })
      }
    }
    if (archWay) {
      originalSolids ??= new SceneryOccupancy(world.size)
      for (const disc of archWay) originalSolids.register({ ...disc, clearance: 0, category: 'worldArch' })
    }
    const clear = this.faunaMade = (x: number, z: number, r: number) =>
      !woods.overlaps(x, z, r) && free(x, z, r) && !originalSolids?.overlaps(x, z, r)
    // Families outlive a stroke, so all they are given here answers for the world of the moment.
    const ground = this.faunaSampler ??= new NotingSampler(data)
    ground.data = data
    /** The ground they are given, by what counts as solid: with the player's pieces, and without (WorldFaunaContext.unbuilt). */
    const solids = (solid: () => NonNullable<WorldFaunaContext['clear']>) => {
      const clear: NonNullable<WorldFaunaContext['clear']> = (x, z, r) => {
        ground.note(x, z)
        return solid()(x, z, r) && this.faunaReserved.every(p => (x - p.x) ** 2 + (z - p.z) ** 2 >= (r + p.radius) ** 2)
      }
      return {
        clear,
        open: (x: number, z: number, r: number) => {
          ground.note(x, z, r)
          return clear(x, z, r) && !this.outcroppings?.rockOver(x, z, r)
        },
        bare: (x: number, z: number, r: number) => {
          ground.note(x, z)
          return solid()(x, z, r) && !this.outcroppings?.drawnOver(x, z, r)
        },
      }
    }
    const context: WorldFaunaContext = {
      ...(crossingAt && { crossingAt }),
      interiorVisible: placement => this.caverns.interiorVisible(placement),
      cavesAtWork: () => this.caverns.atWork,
      data,
      game: this.game,
      sampler: ground,
      liquidHeightAt: (x, z) => { ground.note(x, z); return this.liquidHeightAt(x, z) },
      lavaBanks: this.volcanics.banks,
      ...solids(() => this.faunaClear ?? natural),
      ...(data.built?.length && { unbuilt: solids(() => natural) }),
      ...faunaGround(ground, worldLavaAltitude.value),
      lakeHabitat: habitat,
      ...(data.settings.look === LOOK_DESERT && {
        desertPlants: this.biomeFlora.canopySpace(),
        desertPlantReach: () => this.biomeFlora.reach,
        desertSprings: sites => this.biomeFlora.registerFans(sites),
      }),
      ...flora,
      asMade: {
        ...flora.asMade, clear,
        ...(shapedAlpine && {
          open: (x: number, z: number, r: number) => clear(x, z, r) && !original?.rockOver(x, z, r),
          bare: (x: number, z: number, r: number) => clear(x, z, r) && !original?.drawnOver(x, z, r),
          stillWater: faunaGround(madeWorld(ground), worldLavaAltitude.value).stillWater,
        }),
      },
      grove: flora.grove ?? {
        waterAt: this.plantWaterAt, grottos: this.grottos.laid(),
        clearShore: (x, z, r) => this.lakeFloor.clearShore(x, z, r),
      },
      groveAtlas: () => this.trees.groveAtlas(),
      garden: this.grottos,
      leads: this.faunaLeads,
      look: this.look,
      drawnGround: {
        heightAt: (x, z) => this.renderHeightAt(x, z),
        patchAt: (x, z, radius, out) => this.updateGroundPatch(x, z, radius, out),
      },
    }
    const plan = { data, trees, rocks, plants, habitat, profile }
    if (changed && living && before) {
      /** Everything a plan could hang on that is not as it was. Null: it could be anywhere. */
      let moved: GroundTiles | null | undefined
      this.fauna = yield* reshapeCastSteps(living, context, asked => {
        if (moved === undefined) {
          moved = sameValue(before.data.caves, data.caves, true) && sameValue(before.habitat, habitat) ? movedWater(before.data.lava, data.lava, data.size) : null
          moved?.add(changed).add(movedThings(before.trees, trees, TREE_STRIDE, data.size))
            .add(movedThings(before.rocks, rocks, 3, data.size)).add(movedThings(before.plants, plants, 4, data.size))
          if (moved && this.faunaMoved !== undefined) moved = this.faunaMoved && moved.add(this.faunaMoved)
          this.faunaMoved = moved
        }
        return !!moved && !moved.meets(asked)
      }, this.faunaKeep)
      // Not before: closed early, the next one asks what has moved since the last time everybody was asked.
      this.faunaPlan = plan
      this.faunaMoved = undefined
      // The trails and the ground cover both ask for it, and find it baked.
      if (terrainBenchGround.value > 0) yield* benchGroundSteps(data)
      this.syncFaunaTrails(true)
      return
    }
    this.fauna = yield* castSteps(context, undefined, this.faunaKeep)
    this.faunaPlan = plan
    this.faunaMoved = undefined
    this.syncFaunaTrails(false)
    // The animals' own share of opening a world (#1113), in `miraStartup.phases` and as `mira:world animals`.
    if (!changed) recordStartupPhase('world animals', started, `look ${Math.round(data.settings.look)}`)
    // The leads can be planned again between two pieces. Nobody has seen these animals yet, so no veil.
    const shores = this.fauna?.glacial?.plans.shores
    if (shores && leadsMoveBears(shores, this.faunaLeads, this.leads.plan)) yield* this.makeFauna(changed, crossingAt)
  }

  /** Cache the live cast on mount or reshape, before the cover replants.
   * The glacial getter searches the cast. Keep that work out of the per-frame snow pass. */
  private syncFaunaTrails(reshaped: boolean): void {
    this.snowFamily = snowDeformCompiled() ? this.fauna?.glacial : undefined
    const bands = this.fauna?.goats?.bands()
    if (!bands) {
      this.goatTrails?.dispose()
      this.goatTrails = undefined
      return
    }
    this.goatTrails ??= new GoatTrails(this.game.scene, this.sampler, { at: (x, z) => this.snowAt(x, z), sun: this.sunDirScratch })
    if (reshaped) this.goatTrails.snowMoved()
    this.goatTrails.update(bands, this.game.camera, reshaped || (this.game.worldInView && !comingOut()))
  }

  private dropFauna(): void {
    this.goatTrails?.dispose()
    this.goatTrails = undefined
    this.fauna?.dispose()
    this.fauna = undefined
    this.snowFamily = undefined
    this.faunaPlan = null
    this.faunaMoved = undefined
    this.faunaKeep.dispose()
  }
  /** Worn paths where the mountain goats walk (#820): a look, and bare ground for the cover. */
  private goatTrails?: GoatTrails
  /** The sea, lava lake, rivers and vents drawn from the generated data. */
  private volcanics!: Volcanics
  private trees!: Trees
  private fireFlora?: ReturnType<typeof createFireFlora>
  private fireFloraMod?: typeof import('./fireFlora/FireFlora')
  private fireFloraImport?: Promise<typeof import('./fireFlora/FireFlora') | undefined>
  private fireFloraRetryAt = 0
  private monument!: Monument
  private spaceBases!: SpaceBaseSystem
  private spawnPad!: MaterializationPad
  private benthic!: BenthicReef
  private seabed!: SeabedLife
  private sunken!: SunkenStructures
  private arches!: NaturalArches
  /** The prototype cavern (#288). Builds nothing unless the world has one (terrain.caves). */
  caverns!: Caverns
  /** Glow worm colonies on the damp roofs of this world's caves (#1003). */
  glowWorms!: CaveGlowWorms
  /** Far terrain as static error-bounded chunks (#762, rtin/), drawn beyond the clipmap's exact rings. */
  rtin!: RtinTerrain
  private cascadeFerns!: ArchipelagoFerns
  private tropicFlora!: TropicFlora
  /** One rock material shared by all excavated caverns. */
  private caveRock!: CaveRock
  /** Mushroom grottos on eligible land. */
  private grottos!: Grottos
  // Undefined until the first world update after planting, null when no blooms grow.
  private starBlooms?: ReturnType<typeof createStarBlooms>
  private readonly bloomSkin: { skin?: BloomSkin } = {}
  /** Plant them again on this ground now, where the world is being played (`standingSteps`). */
  private replantBlooms?: () => void
  private replantFire?: () => void
  private mireFlora!: MireFlora
  get geckoConcert() { return this.mireFlora?.geckos?.concert }
  get geckoRaves() { return this.mireFlora?.geckos?.here }
  prepareGeckoVisit() { return this.mireFlora.prepareGeckoVisit() }
  showGeckoVisit() {
    this.afterCamera()
    this.mireFlora.update(0)
  }
  private obsidianFlora!: ObsidianFlora
  private badlandsFlora!: BadlandsFlora
  /** Keep each vehicle's wheel and hull footprint for foliage contact. */
  private readonly partVehicles: SeamVehicle[] = []
  /** Snapshot of the live ?snowDeform=1 toroidal buffer state for diagnostics & captures (#1576). */
  snowDeformStats() { return this.snowDeform?.stats() ?? null }

  /** Field-switched (?snowDeform=1) 512x512 toroidal snow-rut deformation buffer (#1576). */
  private readonly snowDeform = new SnowDeformSystem()
  /** Reusable multi-tier procedural biome flora system (active on Desert, #802). */
  biomeFlora!: BiomeFloraSystem
  /** Fractured dark basaltic float rocks and crater boulder fields on Mars (#486). */
  private marsRocks!: MarsRocks
  /** The one stone that stands on the Moon (#1100). On no map or label. */
  private moonMarker!: MoonMarker
  alienBase?: MoonAlienBase
  private colony?: import('../riftTraffic/colony').ColonyPart
  private stagedColony?: import('../riftTraffic/colony').ColonyPart
  private colonySwept = false
  private colonyFailure?: string
  private cancelColonyRetry?: () => void
  private cancelColonyWarm?: () => void
  private colonyFrame = 0
  private colonyReady?: Promise<void>
  private colonyCover?: Promise<void>
  private colonyLifetime?: System

  get spoketownStatus(): string | undefined {
    if (!this.data?.riftTraffic) {
      if (this.data?.timings?.riftTraffic !== undefined) return 'failed (no safe town and port route)'
      return
    }
    if (this.colonyFailure) return 'failed (' + this.colonyFailure + ')'
    return this.colony && !this.colony.waiting ? 'ready' : this.colonyReady ? 'building' : undefined
  }

  private dropColony() {
    this.colonyReady = undefined
    this.colonyCover = undefined
    this.cancelColonyRetry?.()
    this.cancelColonyRetry = undefined
    this.colonyFailure = undefined
    this.landmarksVer = -1
    this.cancelColonyWarm?.()
    this.cancelColonyWarm = undefined
    this.stagedColony?.dispose()
    this.stagedColony = undefined
    this.colonySwept = false
    this.colony?.dispose()
    this.colony = undefined
  }

  private standColony(late = false) {
    const built = this.stagedColony
    if (!built) return
    this.cancelColonyWarm?.()
    this.cancelColonyWarm = undefined
    this.stagedColony = undefined
    this.colony = built
    built.stand?.(late)
    built.fixedUpdate(0)
    built.draw(0)
  }

  private warmLateColony() {
    const staged = this.stagedColony
    if (!staged || this.cancelColonyWarm) return
    const data = this.data
    this.cancelColonyWarm = this.game.warmHiddenMeshes([...staged.meshes()], () => {
      if (!this.disposed && this.data === data && this.stagedColony === staged) this.standColony(true)
    })
  }

  private loadColony(previous?: unknown) {
    // A browser can cache a failed fetch by URL. Only vary the query
    // for this origin's own hashed colony chunk.
    const address = previous && /https?:\/\/[^\s"']+/.exec(String(previous))?.[0]
    if (typeof address === 'string' && typeof location !== 'undefined' && URL.canParse(address)) {
      const url = new URL(address)
      if (url.origin === location.origin && /^\/assets\/colony-[\w-]+\.js$/.test(url.pathname)) {
        url.search = '?retry=' + Date.now()
        return import(/* @vite-ignore */ url.href) as Promise<typeof import('../riftTraffic/colony')>
      }
    }
    return import('../riftTraffic/colony')
  }

  private async fetchColony(stale: () => boolean, releaseCover: () => void) {
    let failure: unknown
    try { return await this.loadColony() } catch (error) { failure = error }
    const start = performance.now()
    for (const at of [600, 3000, 10000, 30000]) {
      if (stale()) return
      await new Promise<void>(resolve => {
        const timer = setTimeout(resolve, Math.max(0, at - (performance.now() - start)))
        this.cancelColonyRetry = () => { clearTimeout(timer); resolve() }
      })
      if (stale()) return
      this.cancelColonyRetry = undefined
      try { return await this.loadColony(failure) } catch (error) { failure = error }
      // Only the first retry belongs to the covered scenery sweep.
      // A longer outage must leave time for the rest of the world.
      if (at === 600) releaseCover()
    }
    throw failure
  }

  private prepareColony() {
    this.dropColony()
    const data = this.data, plan = data.riftTraffic
    // Game releases systems in reverse order. Drop the borrowed meshes
    // before the base releases either material, even during a partial boot.
    if (plan && !this.colonyLifetime) {
      let checkIn = 0
      this.colonyLifetime = this.game.add({
        farGroups: () => (this.colony ?? this.stagedColony)?.farGroups?.() ?? [],
        // A cover can also expire before its sweep ever reaches this system.
        update: dt => {
          if (this.stagedColony && this.game.worldInView && !this.game.isPreEntry?.()) this.warmLateColony()
          if (this.colony?.waiting && (checkIn -= dt) <= 0) {
            checkIn = .2
            this.colony.stand?.(true)
          }
        },
        warmAfterScenery: async warm => {
          // A new entry can reuse the same ground after a failed load.
          if (!this.colonyReady && this.data.riftTraffic && !this.disposed) this.prepareColony()
          const ready = this.colonyReady
          if (!ready) return
          try {
            const cover = this.colonyCover ?? ready
            await (warm.wait ? warm.wait(cover) : cover)
            if (ready !== this.colonyReady) return
            const built = this.colony ?? this.stagedColony
            if (!built) return
            if (built.warm) await built.warm(warm)
            if (ready !== this.colonyReady || !this.stagedColony) return
            if (!this.colonySwept) warm.draw()
            this.standColony()
          } catch (error) {
            // The deadline belongs to the cover, not the build. A new world
            // cancels it through dropColony, even if the data is reused.
            void ready.then(() => {
              if (ready === this.colonyReady) this.warmLateColony()
            })
            throw error
          }
        },
        dispose: () => {
          this.colonyLifetime = undefined
          this.dropColony()
        },
      }, 'Rift colony')
    }
    if (!plan) return
    // A second visit can reuse the same data and lifetime. Only this build owns its result.
    const stale = (): boolean => this.disposed || this.data !== data || this.colonyReady !== ready
    let releaseCover!: () => void
    const offline = new Promise<void>(resolve => { releaseCover = resolve })
    const ready: Promise<void> = this.fetchColony(stale, releaseCover).then(async mod => {
      if (!mod || stale()) return
      const colony = await mod.makeColony({ game: this.game, ground: this.sampler, plan, materials: this.spaceBases.colonyMaterials, staged: true }, stale)
      if (stale()) { colony?.dispose(); return }
      if (!colony) throw Error('incomplete build')
      this.stagedColony = colony
    }).catch(error => {
      if (stale()) return
      this.colonyFailure = String(error).replace(/https?:\/\/\S+/g, 'module').replace(/\s+/g, ' ').slice(0, 160) || 'unknown error'
      this.colonyReady = undefined
      this.landmarksVer = -1
    })
    this.colonyReady = ready
    this.colonyCover = Promise.race([ready, offline])
  }

  /** `changed`: the ground a stroke moved. The base stays where it would be the same one (#1557). */
  private *rebuildAlienBase(changed?: GroundTiles | null): Generator<SliceStep, void> {
    const { scene, world, camera } = this.game, old = this.alienBase
    const next = yield* alienBaseSteps(scene, world, this.sampler, camera, this.moonMarker.site, old, changed)
    if (next === old) return
    if (old) this.game.remove(old)
    this.alienBase = next
    if (next) this.game.add(next, 'Alien base')
  }
  /** Monumental 3D instanced biome terrain outcroppings (#762). */
  outcroppings!: TerrainOutcroppings
  obsidian?: ObsidianField

  private *rebuildObsidian(changed?: GroundTiles | null) {
    const { bladeClusters, fireShelves, size } = this.data
    if (!bladeClusters?.length && !fireShelves?.length && !this.data.lava?.rivers?.some(r => r.glassLips?.length)) {
      if (this.obsidian) this.game.remove(this.obsidian)
      this.obsidian = undefined
      return
    }
    const { game, sampler } = this
    const field = this.obsidian ??= game.add(new ObsidianField(game.scene, game.world, game.camera), 'Obsidian')
    const sea = this.seaHere()
    yield* field.rebuildSteps(bladeClusters ?? [], fireShelves ?? [], (x, z) => sampler.heightAt(x, z), size, this.data.lava ? {
      cell: this.data.cell, lava: this.data.lava, rivers: this.waterRivers(sea), fissures: this.data.fireFissures, sea,
    } : undefined, changed)
  }

  /** Freshwater lake-floor fallen logs, woven beaver lodges/dams, and spring bubbles (#762). */
  lakeFloor!: LakeFloorScenery
  /** Live procedural Glacial Frost-Crowned Bristlecones and Crystalline Ice-Lotuses (#802). */
  glacialFlora!: GlacialFlora
  private marsPebbles!: MarsPebbles
  private cover!: GroundCover
  private staticObstacleCache: TerrainStaticObstacle[] = []
  private staticObstacleVer = -1
  /** What players built here, for bots to go round, and who asked to hear when that changes. */
  private playerBases: readonly SpaceBasePlacement[] = []
  private builtHeard: readonly SpaceBasePlacement[] | undefined
  private readonly builtListeners = new Set<() => void>()
  private staticObstacleArches = false
  private staticObstacleArchs = false
  private staticObstacleMarsRocks = false
  private staticObstacleMarker?: readonly TerrainStaticObstacle[]
  private staticObstacleCamp?: readonly TerrainStaticObstacle[]
  private staticObstacleSlabs?: readonly TerrainStaticObstacle[]
  private staticObstacleOutcroppings = false
  private staticObstacleChime = false
  private solidObstacleGrid: SolidObstacleGrid | null = null
  /** `staticObstacles` by place, without what only flyers meet, and the list it was made from. */
  private groundObstacles?: { of: readonly TerrainStaticObstacle[]; grid: SolidObstacleGrid }
  private solidObstacleGridVer = -1
  private solidObstacleGridSprings = false
  private solidObstacleGridRocks = false
  private solidObstacleGridMarker?: readonly TerrainStaticObstacle[]
  private solidObstacleGridCamp?: readonly TerrainStaticObstacle[]
  private solidObstacleGridSlabs?: readonly TerrainStaticObstacle[]
  private solidObstacleGridOutcroppings = false
  private solidObstacleGridChime = false
  private landmarksCache: TerrainLandmark[] = []
  private landmarksVer = -1
  private landmarksArches = false
  private landmarksArchs = false
  private landmarksGrottosRef: readonly unknown[] | null = null
  private landmarksBuiltRef: readonly unknown[] | null = null
  private landmarksSunkenRef: readonly unknown[] | null = null
  private landmarksWorldArch: ArchSite | null = null
  /** The sea the arch was last placed for. */
  private worldArchSea: ArchSea | null = null
  /** True while a rebuild stops the sea's glide, on ground about to be replaced. */
  private replacing = false
  private landmarksSkyFloorRef: TerrainLandmark | null = null
  private landmarksHomeRef?: { x: number; z: number }
  private landmarksSea = Number.NaN
  private landmarksIceLine = Number.NaN

  /**
   * `boot`: this world's ground as the terrain worker generated it while the renderer started
   * (bootTerrain.ts, #866). Without it, or when it is for other settings, the ground is generated here.
   */
  constructor(private readonly game: Game, private seed: number, boot?: BootGround, deferBuild = false) {
    if (!deferBuild) drain(this.buildSteps(boot))
  }

  /**
   * The same world built a piece at a time, for the lobby that is on screen meanwhile (firstWorld.ts).
   * Closed early, it takes back everything it had made and leaves the boot worker to its owner.
   */
  static *build(game: Game, seed: number, boot?: BootGround): Generator<SliceStep, ProceduralTerrain> {
    const settings = currentTerrainSettings()
    let fallback: typeof import('../riftTraffic/plan').finishRift | undefined
    if (hasMarsOceans(settings) && (!boot?.result || boot.key !== terrainKey(seed, settings))) {
      yield import('../riftTraffic/plan').then(m => { fallback = m.finishRift })
    }
    const terrain = new ProceduralTerrain(game, seed, boot, true)
    terrain.riftPlanner = fallback
    let whole = false
    try {
      yield* terrain.buildSteps(boot)
      whole = true
      return terrain
    } finally {
      if (!whole) {
        terrain.worker = undefined
        terrain.dispose()
      }
    }
  }

  private riftPlanner?: typeof import('../riftTraffic/plan').finishRift

  private finishRiftFallback() {
    if (!this.riftPlanner || !hasMarsOceans(this.data.settings)) return
    const start = performance.now()
    this.riftPlanner(this.data, riftPlanningSea())
    try { performance.measure('mira:terrain Rift fallback', { start }) } catch { /* Older engines. */ }
  }

  private *buildSteps(boot?: BootGround): Generator<SliceStep, void> {
    const { game, seed } = this
    // A setting changed between two pieces: every part that reads it later has the new value, and
    // what this terrain itself does about it is done at the end.
    const keys = terrainKeys(seed, currentTerrainSettings()), changed = new Set<string>()
    this.unsubscribe = params.onChange(id => { changed.add(id) })
    // Single player: waves follow simulated time. Networking may swap in the server clock.
    setWaterClock(() => game.time)
    attachTerrainPbrRenderer(game.renderer)
    // An Alpine boot world's trees: the prep worker paints and grows meanwhile; the forest is
    // planted at the covered entry, when its result can have arrived (trees.ts plantDeferredConifers).
    if (alpineLandscapeEnabled({ settings: currentTerrainSettings() })) void prefetchConiferPrep(!!coniferDeepCrowns.value)
    resetSeamShift()
    // As in rebuildSteps: the sea stands at this world's level, also when the page opened on a world with another (#866).
    snapSeaLevel()
    // Keep the boot worker for later worlds. After a boot timeout there is none yet (undefined) and
    // one is made on the next request; it is null only after an error event (bootTerrain.ts).
    if (boot) this.worker = boot.worker
    const ready = boot?.result && boot.key === keys.worker ? boot.result : null
    if (ready) {
      // The ground only: a boot request carries no far chunks (bootTerrain.ts), so the far terrain
      // asks for them on its first rebuild, at the level the graphics level has set by then.
      this.builtKey = keys.standing
      this.adoptWorkerGround(ready, currentTerrainSettings(), groundKey(seed, currentTerrainSettings()))
    } else {
      this.data = this.generate()
      this.useWorkerCaves(null)
      this.settleGround()
      this.finishRiftFallback()
      if (!boot && !realHoleTrial()) WorkerCaves.afterReload(this.data, ground => {
        if (this.disposed || ground !== this.data || this.preparing.size || this.prepared.size) return
        const worker = this.terrainWorker()
        if (worker) this.useWorkerCaves(WorkerCaves.forGround(worker, ground))
      })
    }
    recordInitialTerrainGeneration(this.lastGenerateMs, ready ? 'worker' : 'main')
    this.sampler = new HeightSampler(this.data)
    if (this.data.riftTraffic) void import('../riftTraffic/colony').catch(() => {})
    ObsidianFlora.prefetch(this.data)
    takeSkySettings()
    yield
    // Nothing without weather.lightMap. With it, before anything that reads the land's shade.
    yield* shadeSteps(this.data)
    this.look = createTerrainMaterial()
    setFootGround({
      reader: this.groundReader, look: this.look, camera: game.camera,
      world: () => this.data, heightAt: (x, z) => this.sampler.heightAt(x, z),
    })
    this.look.setSummit(this.summitHeight())
    this.look.setZoneTop(alpineRevision(this.data.settings) >= 1 ? zoneTop(this.data) : 0)
    this.lightLake()
    yield
    this.look.setRoads(this.data.roads, this.data.size, this.data.layout.spawns)
    yield
    this.syncFireHistory()
    yield
    this.syncFireFissures()
    yield
    this.meshes = yield* this.meshSteps(true)
    game.scene.add(this.meshes.group)
    yield
    this.colliders = yield* terrainColliderSteps(game.world, this.data)
    yield
    if (yield* this.leads.syncSteps(this.data, this.version, this.seaIsIce())) yield* this.handOverLeads()
    yield
    this.syncIce()
    yield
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
      this.bloomSea = seaLevel()
      this.starBlooms = createStarBlooms(game.scene, this.sampler, this.openWaterIn, this.grottos.laid(), undefined, game.world, this.vehicleNear, this.bloomSkin)
    }
    const prefetchFireFlora = (): Promise<typeof import('./fireFlora/FireFlora') | undefined> | undefined => {
      if (this.data.settings.look !== 0 || !isFloraActive()) return undefined
      if (this.fireFloraMod) return Promise.resolve(this.fireFloraMod)
      // Only consume the module under cover. Even when it is ready at the
      // tap, let the first ground draw submit before constructing the atlas.
      return this.loadFireFlora()?.then(mod => this.fireFloraMod = mod)
    }
    let fireExposed = false
    const buildFireFlora = () => {
      if (this.disposed || this.data.settings.look !== 0 || !isFloraActive()) return
      if (this.fireFlora !== undefined || !this.fireFloraMod) return
      const { liquid, banks } = fireBaseGround(this.sampler)
      fireExposed = false
      this.fireFlora = this.fireFloraMod.createFireFlora(game.scene, game.renderer, this.sampler,
        liquid, banks, this.sunDirScratch, game.world, this.grottos.laid())
    }
    this.replantBlooms = ensureStarBlooms
    this.replantFire = buildFireFlora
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
      const town = this.colony ?? this.stagedColony
      if (town) {
        yield* town.meshes()
        this.colonySwept = true
      }
      if (this.clip) yield* (this.meshes.group.children as THREE.Mesh[])
      if (this.starBlooms) yield* this.starBlooms.precompileMeshes(game.camera)
      if (this.fireFlora) {
        yield* this.fireFlora.precompileMeshes(game.camera)
        fireExposed = true
      }
    }.bind(this)
    this.lodSystem = game.add({
      // A ring of the clipmap: all of them, and the far chunks, wear one shader.
      entryGround: () => this.clip ? this.meshes.group.children.find(mesh => mesh.visible) : undefined,
      // The ground draw starts the import for a direct entry. Give the two
      // forest shaders a place in the first world draw, before the fleet.
      // A slow import still goes through warmCovered below.
      stageLongestMeshes: () => this.fireFloraMod ? undefined : this.fireFloraImport?.then(() => {}),
      precompileLongestMeshes: () => this.fireFlora?.precompileMeshes(game.camera) ?? [],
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
        await this.goatTrails?.warm(yieldFrame)
      },
      // The forest and its impostors can finish loading after the first world sweep.
      // Include them in discovery before the batch closes, alongside the obsidian grove.
      warmCovered: async warm => {
        if (this.disposed || (this.fireFlora && fireExposed)) return
        const data = this.data
        const modPromise = prefetchFireFlora()
        if (modPromise) {
          const mod = await modPromise
          if (this.disposed || this.data !== data || !mod) return
          if (this.fireFlora === null) this.fireFlora = undefined
          buildFireFlora()
          await warm.yieldFrame('Fire flora')
          if (this.fireFlora && !fireExposed) warm.draw()
        }
      },
      // Behind the veil of a settings change: a change of light, giving the browser its turn between slices.
      warmClimbLooks: async ({ yieldFrame }) => {
        while (this.light && !this.disposed) {
          this.stepLight(8)
          await new Promise<void>(resolve => setTimeout(resolve, 0))
          await yieldFrame('Applying land light')
        }
      },
      // Bots and their LOD materials may arrive after the camera update in the same frame.
      prepareWorldDraw: () => {
        if (!isCoveredIdle()) this.clip?.field.ensureCavityBuilt()
        this.syncSceneCurve()
      },
      // Before each physics step, and before the vehicles' own steps: carry things across
      // the seam and keep the ground under them.
      fixedUpdate: dt => { this.keepSeam(dt); this.syncIce(); this.followBuilt(); this.colony?.fixedUpdate(dt) },
      // Until something calls afterCamera() itself, do the camera-dependent work here.
      update: dt => {
        this.colonyFrame = dt
        if (!isCoveredIdle()) this.clip?.field.ensureCavityBuilt()
        // No veil to wait for, or it was given up before the terrain's turn: the change is still taken, a little a frame.
        if (this.light && !game.isApplyingQuality) this.stepLight(4)
        this.stepMapColours()
        if (!this.cameraLed) this.followCamera()
        ensureStarBlooms()
        this.starBlooms?.update(dt, game.camera.position, this.seam?.player.body.translation(),
          Math.max(0, Math.min(1, this.sunDirScratch.y * 5)), game.camera.fov)
        if (this.fireFlora && game.isPreEntry?.()) {
          this.fireFlora.dispose()
          this.fireFlora = undefined
        }
        if (this.data.settings.look === 0 && !game.isPreEntry?.() && !isCoveredIdle()) {
          startFireFloraLoad()
          this.fireFlora?.update(dt, game.camera, seaLevel())
        }
        if (!isCoveredIdle()) {
          this.snowDeform?.update(
            game.renderer,
            dt,
            game.camera.position.x,
            game.camera.position.z,
            this.data.settings.look,
            this.partVehicles,
            sampleHeight,
            snowContact,
            0, 0,
            this.snowFamily,
            this.data.size,
          )
        }
      },
    }, 'Terrain and collider')
    const clearance = { initialized: false, groundY: 0, lastX: 0, lastZ: 0, lastMs: 0 }
    const sampleHeight = (x: number, z: number) => this.sampler.heightAt(x, z)
    // Glacial holds snow across opal ice too (#1441). Feet and wheels must
    // agree here or a walker leaves no prints across the camp clearing.
    const snowContact = (x: number, z: number) => {
      if (this.isSeaIceAt(x, z)) return false
      const kind = this.surfaceAt(x, z)
      return kind === 'snow' || kind === 'ice'
    }
    this.followCamera = () => {
      {
        // Curved horizon. Every material in the scene must take the same bend or its objects
        // float against the ground, so while the curve is on, the scene is walked every frame
        // (a few hundred objects) and anything new (a joined vehicle, rebuilt particles) is
        // bent too. The sky is left alone. Nothing is touched while the curve is 0.
        // Filter once for both terrain renderers, before any horizon culling.
        // A cliff below the camera must not change the radius in one frame.
        const eye = game.camera.position
        const ceiling = localTerrainCeiling(sampleHeight, eye.x, eye.z)
        const groundHeight = updateGroundClearance(clearance, eye.x, eye.z, ceiling, performance.now())
        updateCurve(eye, this.size, groundHeight)
        // The open leads nearest the camera, for the ice's look (#892).
        { const plan = this.leads.plan; updateSeaLeadSlots(plan.caps, plan.shapes, plan.shelf, this.data.size, game.camera.position.x, game.camera.position.z, this.iceFrozen ? seaLevel() : NO_SEA_LEVEL, plan) }
        // The caverns nearest the camera, for the shaders' sky access (#715).
        followSkyAccess(game.camera.position.x, game.camera.position.z)
        // After the curve: level of detail also hides chunks that are over the horizon.
        this.meshes.updateLod(eye, groundHeight)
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
          // Sunlight on open ground drives the daylight bounce inside cavern mouths (#602).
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
    yield
    this.volcanics = new Volcanics(
      game.scene, this.sampler,
      () => game.renderer.toneMappingExposure,
      dayExposure,
      game.camera,
      () => (game as { coveredIdle?: boolean }).coveredIdle === true,
      game.world,
      true,
      true, this.leavesSlowWork,
    )
    yield* this.volcanics.rebuildSteps()
    game.add(this.volcanics, 'Lava and sea')
    // From here on the first open leads of a visit build their shaders behind the settings veil, never in view (#1019).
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
    yield
    this.trees = new Trees(game.scene, this.sampler, game.camera, game.world, true)
    this.trees.setRenderer(() => game.renderer, () => game.worldInView === true && !game.isPreEntry?.() && !this.leavesSlowWork(),
      (meshes, ready) => game.warmHiddenMeshes(meshes, ready))
    yield* this.trees.rebuildSteps()
    game.add(this.trees, 'Trees')
    yield
    this.monument = game.add(new Monument(game.scene, game.world, this.sampler, game.camera, true, true), 'Landmark')
    yield
    this.spaceBases = new SpaceBaseSystem(game.scene, game.world, this.sampler, game.camera, true, true)
    game.add(this.spaceBases, 'Space bases')
    // The base owns both materials from construction. Build the sites together.
    if (this.data.riftTraffic) this.prepareColony()
    yield* this.spaceBases.rebuildSteps()
    yield
    this.spawnPad = game.add(new MaterializationPad(game.scene, this.sampler, game.camera), 'Materialization pad')
    yield
    this.benthic = game.add(new BenthicReef(game.scene, game.world, this.sampler, game.camera, true, true), 'Benthic reef')
    yield
    this.seabed = game.add(new SeabedLife(game.scene, this.sampler, game.camera, game.world, this.look, true), 'Seabed life')
    // A staged rebuild replants both, and the grottos, in its trees stage; until then a replant for the new sea would
    // be on the old ground and thrown away (#904).
    const replantComing = () => this.building !== 0
    this.benthic.holdRebuild = this.seabed.holdRebuild = replantComing
    yield
    this.sunken = game.add(new SunkenStructures(game.scene, game.world, this.sampler, game.camera, true), 'Sunken structures')
    this.caveRock = createCaveRock(this.look)
    yield
    this.arches = game.add(new NaturalArches(game.scene, game.world, this.sampler, game.camera, this.look, true), 'Natural arches')
    yield* this.arches.rebuildSteps()
    this.caverns = new Caverns(game.scene, game.world, this.sampler, game.camera, this.look, this.caveRock, Boolean(game.camera), true, () => this.clip?.look.material ?? null, true)
    // Under the cover of an entry (the shell holds `staged` from before the world changes until
    // the entry warm-up returns) the distant caverns wait for that warm-up, which builds them in
    // pieces while the pipelines compile. Left to the game's next update() they were all built in one
    // frame in front of it: 245 ms on a Pixel 11 Pro (#904). A first visit has them to build from the
    // tap, through a dive or a direct entry that sets no `staged`: there the undrawn world says so (#904).
    this.caverns.holdFarFlush = () => this.warmUpComing() || this.leavesSlowWork()
    // The room has placed the player before the covered preparation begins (Shell.waitForEntryWorld). With no room
    // the vehicle still stands on the pad then, and goes to its saved place afterwards: either may be the landing.
    this.caverns.landings = () => {
      const at = this.seam?.player.body.translation()
      return at ? [at, ...[...game.pendingResumes?.() ?? []].map(({ p }) => ({ x: p[0], z: p[2] }))] : []
    }
    this.caverns.settled = () => game.landingSettled
    // Nothing is asked for during the fall, behind a cover or while a photograph or a new level is being made (#1130).
    this.caverns.warmBehind = () => {
      const player = this.seam?.player
      const busy = this.warmUpComing() || this.leavesSlowWork() || !game.worldInView || game.isApplyingQuality || game.quality?.isUltraCapturing
      return !player || player.object?.userData.materializing === true || busy ? null : meshes => game.warmHiddenMeshes(meshes)
    }
    this.caverns.fromWorker = this.workerCaves
    yield* this.caverns.rebuildSteps()
    game.add(this.caverns, 'Caverns')
    yield
    // The caves that can hold a colony, and the materials. The colonies are planned later, a few milliseconds a frame.
    this.glowWorms = game.add(new CaveGlowWorms(game.scene, this.sampler, game.camera, (x, z) => this.liquidLevelAt(x, z),
      () => game.renderer.toneMappingExposure, () => this.playerMotion(), c => this.caverns.hangingRoots(c)), 'Cave glow worms')
    yield
    this.rtin = game.add(new RtinTerrain(game.scene, this.sampler, game.camera as THREE.PerspectiveCamera | undefined,
      () => this.clip?.look.material ?? null, () => this.clip?.field.farReach.value ?? 0,
      game, () => this.terrainWorker()), 'Far terrain')
    // Sky access in every cavern (#715): built with the world, under the entry cover.
    yield
    this.buildSkyAccess()
    yield
    this.cascadeFerns = game.add(new ArchipelagoFerns(game.scene, this.sampler, game.camera, game.world), 'Cascade ferns')
    yield
    this.tropicFlora = game.add(new TropicFlora(game.scene, this.sampler, game.camera, () => game.renderer, game.world), 'Tropic flora')
    yield
    yield* this.tropicFlora.planSteps()
    this.biomeFlora = new BiomeFloraSystem(game.scene, game.world, this.sampler, game.camera,
      this.dryLineIn, (x, z, world) => this.dryLineIn(x, z, world) > this.groundIn(world).heightAt(x, z), this.leavesSlowWork)
    yield* this.biomeFlora.planSteps()
    yield
    // Solid ice is dry for a vehicle. A mushroom still needs soil above the waterline,
    // even if a lead opens or freezes over after the first player arrives.
    // The Mire's stay where level 0 puts them, for the trees stand round them.
    const mire = () => this.data.settings.look === LOOK_MIRE
    const grottoWater: WaterIn = (x, z, world) => mire() ? mireWater(this.groundIn(world))(x, z) : this.belowIceIn(x, z, world)
    this.grottos = new Grottos(game.scene, game.world, this.sampler, game.camera,
      grottoWater, (x, z, world) => this.groundIn(world).heightAt(x, z) <= grottoWater(x, z, world), true,
      () => this.tropicFlora.canopySpace() ?? this.biomeFlora.canopySpace(), true)
    this.grottos.holdRebuild = replantComing
    this.grottos.tideless = mire
    yield* this.grottos.rebuildSteps()
    game.add(this.grottos, 'Grottos')
    yield
    this.mireFlora = game.add(new MireFlora(game.scene, this.sampler, game.camera,
      isFloraActive, () => this.grottos.laid(), this.openWaterIn, () => this.sunDirScratch.y, game.world,
      () => this.seam?.player.state?.translation() ?? this.seam?.player.body.translation(), this.caverns, game,
      (x,z) => this.renderHeightAt(x,z), () => {
        ensureStarBlooms()
        return this.starBlooms?.sites ?? []
      }), 'Mire flora')
    yield
    this.obsidianFlora = game.add(new ObsidianFlora(game.scene, this.sampler, game.camera, isFloraActive, () => this.grottos.laid(),
      () => {
        const { liquid, banks } = fireBaseGround(this.sampler)
        return {
          liquid, banks,
          animals: this.faunaMade && { clear: this.faunaMade, sea: worldLavaAltitude.value },
        }
      }), 'Obsidian flora')
    yield
    this.badlandsFlora = game.add(new BadlandsFlora(game.scene, this.sampler, game.camera, isFloraActive, () => this.grottos.laid(), game.world, () => game.renderer?.coordinateSystem), 'Badlands flora')
    yield
    game.add(this.biomeFlora, 'Biome flora')
    this.biomeFlora.setRenderer(() => game.renderer)
    const snowF16 = () => {
      const r = game.renderer as unknown as { backend?: { isWebGPUBackend?: boolean }; hasFeature?: (name: string) => boolean }
      return shaderF16Enabled.value && r?.backend?.isWebGPUBackend !== false && typeof r?.hasFeature === 'function' && r.hasFeature('shader-f16') === true
    }
    this.marsRocks = new MarsRocks(game.scene, game.world, this.sampler, game.camera, true, true, snowF16,
      () => game.worldInView && !game.isApplyingQuality)
    yield
    yield* this.marsRocks.rebuildSteps()
    game.add(this.marsRocks, 'Mars basalt rocks')
    yield
    this.moonMarker = game.add(new MoonMarker(game.scene, game.world, this.sampler, game.camera), 'Moon stone')
    drain(this.rebuildAlienBase())
    yield
    this.outcroppings = new TerrainOutcroppings(game.scene, game.world, this.sampler, game.camera, DEFAULT_OUTCROP_RECIPES, true, true)
    yield* this.outcroppings.rebuildSteps()
    game.add(this.outcroppings, 'Terrain outcroppings')
    yield* this.rebuildObsidian()
    this.refreshMarsGround()
    yield
    this.lakeFloor = new LakeFloorScenery(game.scene, game.world, this.sampler, game.camera, true)
    yield* this.lakeFloor.rebuildSteps()
    game.add(this.lakeFloor, 'Lake floor scenery')
    yield
    this.glacialFlora = game.add(new GlacialFlora(game.scene, this.sampler, game.camera, game.world,
      () => this.grottos.laid()), 'Glacial flora')
    this.glacialFlora.setRenderer(() => game.renderer)
    // The WebGL fallback builds the whole choir synchronously. Wait for
    // the cloud on that path. WebGPU can plan the cast during the dive.
    if (game.backend !== 'webgpu' && boot?.cover) yield boot.cover
    // After the trees and the rocks: the animals plan their routes round both.
    yield* this.faunaSteps()
    yield
    this.marsPebbles = game.add(new MarsPebbles(game.scene, this.sampler, game.camera, this.look, () => this.clip?.field ?? null), 'Mars pebbles')
    yield
    this.cover = game.add(new GroundCover(
      game.scene, this.sampler, game.camera,
      () => game.renderer.toneMappingExposure / Math.max(1e-3, dayExposure()),
      this.look,
      () => this.grottos.footprints,
      coverMergeSupported(game.renderer),
      (x, z) => this.liquidHeightAt(x, z),
      () => this.goatTrails?.map,
      this.leavesSlowWork,
    ), 'Ground cover')
    this.cover.setRenderer(() => game.renderer)
    this.cover.replantComing = () => this.owed !== undefined
    // The cover thins under drawn snow (#807), read with the noise backend surfaceAt uses.
    this.cover.snowF16 = snowF16
    this.cover.feet = () => this.mireFlora.feet
    this.clip?.look.setCoverShade(this.look.coverShade)
    const scene = game.scene
    const coverVehicles: THREE.Object3D[] = []
    this.cover.setVehicles(() => collectGroundCoverVehicles(scene, coverVehicles))
    // The Alpine forest, if its worker has answered by now: planted here it is not part of the entry.
    yield* this.trees.plantReadySteps()

    // Checking the water in Grottos.update can itself signal that the sea has
    // settled. Join that change before sampling the Desert canopy in the open.
    let desertChange: { mushrooms?: () => boolean } | undefined
    // Fire and Glacial reserve the mushrooms before planning both plants and homes.
    // Update them together so an arriving player gets the same world as the host.
    this.grottos.onLayoutChange = replant => {
      const look = this.data.settings.look
      if (look === LOOK_DESERT && desertChange) {
        desertChange.mushrooms = replant
        return
      }
      if (look !== LOOK_GLACIAL && look !== 0) { replant(); return }
      const apply = () => {
        if (this.disposed || !replant()) return
        if (look === LOOK_GLACIAL) this.glacialFlora.rebuild()
        else {
          this.fireFlora?.dispose()
          this.fireFlora = undefined
          buildFireFlora()
          this.obsidianFlora.rebuild()
        }
        this.refreshFauna()
      }
      if (game.quality) game.quality.preparePostChange('Moving plants', apply)
      else apply()
    }

    const follow = (id: string) => {
      // Only the terrain that owns the history follows the slider: a terrain being replaced never reloads its old world (#685).
      if (id === terrainFireHistory.def.id) { if (fireHistoryOwner() === this) this.syncFireHistory(); return }
      if (id === terrainClipmap.def.id) {
        const apply = () => { if (!this.disposed && !!this.clip !== !!terrainClipmap.value) this.replaceMeshes() }
        if (game.quality) game.quality.preparePostChange('Applying terrain detail', apply)
        else apply()
        return
      }
      if (id === lightMap.def.id || id === lightMapFloor.def.id || id === lightMapOpen.def.id) {
        // With the light map off its dials change nothing: no veil for them.
        if (id !== lightMap.def.id && lightMap.value < 0.5) return
        const apply = () => { this.light = this.landLight() }
        if (game.quality) game.quality.preparePostChange('Applying land light', apply)
        else apply()
        return
      }
      // The layout switch moves the Glacial plants on the same ground, and the animals plan round them: both behind the veil in play.
      if (id === glacialGroves.def.id) {
        if (!this.glacialFlora.layoutChanged) return
        const apply = () => { if (!this.disposed && this.glacialFlora.relayout()) this.refreshFauna() }
        if (game.quality) game.quality.preparePostChange('Moving the Glacial plants', apply)
        else apply()
        return
      }
      // It picks the animals' shader, so they are made again, where the room's clock has them (#1233).
      if (id === headlightAnimals.def.id) {
        const apply = () => {
          if (this.disposed) return
          this.mireFlora.rebuild() // the geckos come with the Mire's plants
          this.refreshFauna()
        }
        if (game.quality) game.quality.preparePostChange('Lighting the animals', apply)
        else apply()
        return
      }
      if (id === captureFarObjects.def.id) {
        if (this.lastRenderQuality) this.setRenderQuality(this.lastRenderQuality)
        return
      }
      // The sea kind only recolours: no regeneration.
      if (id === worldSeaKind.def.id || id === waterSeaFrozen.def.id) {
        this.lightLake()
        this.waterLevelMapVersion = -1
        this.waterLevelMapWhole = false
        this.waterLevelMapBuild++
        clearWaterLevelMap()
        this.ensureWaterLevelMap()
        this.tropicFlora.rebuild()
        // After the rest of a preset or a room's settings, which arrive in the same step.
        queueMicrotask(() => { void this.reseatWorldArch() })
      }
      if (id.startsWith('zones.')) this.goatTrails?.snowMoved()
      // The world arch (#993) reserves ground: trees, rocks and ground cover keep off its plinth and
      // the corridor through it, and that is decided when the world is planted. So turning it on or
      // off in a built world rebuilds the world like any other terrain setting; without this the
      // arch rose with the forest still standing in its doorway (first drives, 24 December 2026).
      if (!TERRAIN_PARAM_IDS.has(id) && id !== worldArch.def.id) return
      if (id === worldSeed.def.id) this.seed = worldSeed.value
      this.queueRebuild()
    }
    this.unsubscribe()
    this.unsubscribe = params.onChange(follow)
    const sameGround = terrainKeys(worldSeed.value, currentTerrainSettings()).standing === keys.standing
    for (const id of changed) if (!sameGround || !TERRAIN_PARAM_IDS.has(id)) follow(id)
    // Not a setting: what the players of this world built and shaped arrived meanwhile (#542).
    if (!sameGround && !this.pending) this.reshape()
    this.unsubscribeSeaLevel = onSeaSettled(() => {
      this.waterLevelMapVersion = -1
      this.waterLevelMapWhole = false
      this.ensureWaterLevelMap()
      this.tropicFlora.syncSeaLevel()
      this.replantShore()
      if (this.biomeFlora.seaChanged && !desertChange) {
        const data = this.data
        desertChange = {}
        const apply = () => {
          const replant = desertChange?.mushrooms
          desertChange = undefined
          if (this.disposed) return
          const changed = this.data === data && this.biomeFlora.seaChanged
          if (changed) this.biomeFlora.replant()
          // The deferred callback also clears the grottos' pending flag. A
          // smaller tide change can miss their rounded key but move a tree.
          if (!replant?.() && changed) this.grottos.rebuild()
        }
        if (game.quality) game.quality.preparePostChange('Moving the Desert plants', apply)
        else apply()
      }
      void this.reseatWorldArch()
    })
    // The sea may have moved while the world was going up, with nobody listening yet.
    void this.reseatWorldArch()
  }

  private static readonly isSkyMesh = (o: unknown) => o instanceof AlienSkyMesh

  /**
   * Take the light settings as they stand and shade again whatever keeps a copy: the atlas and the cliffs' feet. Each
   * gets its copy ready to one side, in steps, and hands back a commit. The commits share one step with no baking in it,
   * so half a change never shows and the job can be dropped at any step before that.
   */
  private *landLight(): Generator<void> {
    const { data } = this
    takeSkySettings()
    yield* shadeSteps(data)
    const commits = [this.clip && (yield* this.clip.field.relight(data)), yield* this.outcroppings.relight()]
    yield
    for (const commit of commits) commit?.()
    this.lightCommits++
  }
  /** Go on with a change of light for about `ms`. */
  private stepLight(ms: number): void {
    const from = performance.now()
    while (this.light && performance.now() - from < ms) if (this.light.next().done) this.light = null
  }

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
      const settings = currentTerrainSettings(), work = handWork(settings)
      this.builtKey = terrainKeys(this.seed, settings, work).standing
      this.standing = groundKey(this.seed, settings, work.sculpt, work.paths, work.arch ?? null)
      const data = generateTerrain(this.seed, settings, {
        sculpt: work.sculpt, ...(hasPaths(work.paths) ? { paths: work.paths, pathTuning: pathTuning() } : {}),
        scatter: work.scatter, scatterKeepOut: work.keepOut, made: !this.holdsMade(this.seed, settings, work.arch),
        // Here the page can seat the arch on the finished ground. Only edits need the site before then.
        ...(work.arch && hasHandWork(work)
          ? { arch: archOnPlanet(work.arch) } : {}),
      })
      if (data.made) { sealSeam(data.made); applyRealHoleOpenings(data.made) }
      if (work.arch) this.worldArchSea = work.arch.sea
      this.keepMade(data, currentTerrainSettings(), work.arch)
      configureWorldWater(data.size, this.seed)
      this.syncSurfBreaks(data)
      // Its seam and its caves' openings are still to come: the next stroke looks again, as whoever arrives after it does.
      this.surfBreaksOf = undefined
      // The far row and column are the image of the first: make them identical so the
      // height field, mesh and collider are exactly periodic.
      this.lastSeamCorrection = sealSeam(data)
      this.lastGenerateMs = performance.now() - t
      return data
    } finally {
      longFrames.end('terrain.generate', spanStart)
    }
  }

  /** The standing world with nothing shaped on it, and the world it is (madeGround.ts, #542): one, kept while its shaped self is here. */
  private made: { key: string; data: TerrainData } | null = null
  private madeKey(seed: number, settings: TerrainSettings, arch?: ArchSeat): string {
    const key = `${seed | 0}:${JSON.stringify(settings)}`
    // A different clearing needs a fresh forest and its own planting reservations.
    return arch ? `${key}:arch:${archSeatKey(arch)}` : key
  }
  private holdsMade(seed: number, settings: TerrainSettings, arch?: ArchSeat): boolean {
    return this.made?.key === this.madeKey(seed, settings, arch)
  }

  /** Give a shaped world just adopted the unshaped one its scenery is laid on; an unshaped one is kept as its own. */
  private keepMade(data: TerrainData, settings: TerrainSettings, arch?: ArchSeat): void {
    const key = this.madeKey(data.seed, settings, arch)
    if (data.shaped && !data.made) {
      if (this.made?.key === key) data.made = this.made.data
      else { sealSeam(data.made = generateTerrain(data.seed, settings)); applyRealHoleOpenings(data.made) }
    }
    // Fire replaces the old snags and crystal props, including their tree colliders.
    if (data.settings.look === 0) for (const world of data.made ? [data, data.made] : [data]) { world.trees = new Float32Array(0); delete world.treePlan }
    // Shaped and put back as it was, it keeps the one its scenery was laid on: the next stroke starts from that.
    if (data.made || this.made?.key !== key) this.made = { key, data: data.made ?? data }
  }

  private summitHeight(): number {
    return this.data.layout.summitHeight
  }

  private colliderX = 0
  private colliderZ = 0
  private seam: SeamFollowers | null = null
  private readonly playerMotionScratch = { x: 0, z: 0, speed: 0 }

  /** Where the player's vehicle is and how fast it goes (m/s), or null before there is one. */
  private playerMotion(): { x: number; z: number; speed: number } | null {
    const body = this.seam?.player.body
    if (!body?.isValid()) return null
    const at = body.translation(), v = body.linvel(), out = this.playerMotionScratch
    out.x = at.x
    out.z = at.z
    out.speed = Math.hypot(v.x, v.y, v.z)
    return out
  }

  /**
   * Tell the terrain who lives on it, so a wrapping world can carry them across its seam.
   * `player` is the vehicle this client drives; `camera` follows it; `others` are every
   * other vehicle simulated here (bots, and remote players near enough to be physical).
   */
  followSeam(followers: SeamFollowers): void {
    this.seam = followers
  }

  /** What an entry does for the goats as its cover lifts (`prepareArrivalColliders`), a piece at a time behind a crossing's picture. The grass is planted later, round the worn ground. */
  private *goatExitSteps(x: number, z: number): Generator<SliceStep, void> {
    const goats = this.fauna?.goats, trails = this.goatTrails
    if (!goats || !trails) return
    yield* goats.seamSteps(x, z)
    yield* trails.entrySteps({ x, z }, goats)
    trails.wearSeams(goats)
  }

  prepareArrivalColliders(x: number, z: number): void {
    // If shader preparation timed out, finish the remaining slices before the cover lifts.
    const goats = this.fauna?.goats
    if (this.goatTrails) goats?.prepareSeam(x, z)
    this.goatTrails?.finishEntry({ x, z }, goats)
    if (goats && this.goatTrails) {
      this.goatTrails.wearSeams(goats)
      if (goats.seams.size && this.goatTrails.map) this.cover.clearTread(this.goatTrails.map)
    }
    for (const { member } of this.fauna?.living ?? []) member.finishEntry?.()
    this.caverns.prepareArrival(x, z)
  }

  preparePortalCave(x: number, y: number, z: number): void {
    this.caverns?.preparePortalCave(x, y, z)
  }

  settleHalls(at?: { x: number; z: number }): Promise<void> | undefined {
    const p = at ?? this.playerMotion()
    return p ? this.caverns?.settleHalls(p.x, p.z) : undefined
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
      this.snowDeform?.shiftTile(dx, dz)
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
    this.partVehicles.length = 0
    this.partVehicles.push(f.player)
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
      this.partVehicles.push(v)
    }
    if (Math.abs(px - this.colliderX) > 96 || Math.abs(pz - this.colliderZ) > 96) this.moveCollider(px, pz)
    // Behind a crossing's picture what it does not show is met only once it is seen (#993).
    const unseen = this.unseen, hidden = unseen?.hiding === true
    unseen?.follow(px, pz)
    if (!unseen) this.seabed.syncColliders(px, pz)
    this.trees.syncColliders(px, pz, unseen?.trunk)
    if (!unseen) this.monument.syncColliders(px, pz, otherBodies)
    this.spaceBases.syncColliders(px, pz, otherBodies)
    const liveSea = seaLevel()
    if (!unseen) this.syncScenery(f.player.body, px, p.y, pz, otherBodies, liveSea)
    else if (!hidden) unseen.during(() => {
      this.seabed.syncColliders(px, pz)
      this.monument.syncColliders(px, pz, otherBodies)
      this.syncScenery(f.player.body, px, p.y, pz, otherBodies, liveSea)
    })
    // Every hull near the camera, for the ferns' and rosettes' leaves to part round (issue 710).
    publishLandHulls(this.partVehicles, size, dt)
    if (scenerySpringPhysics.value > 0 && !hidden) {
      this.trees.interact(f.player.body, dt, otherBodies)
      // Giant ferns and Astra living biome flora on jointed springs (issue 710, #802).
      this.cascadeFerns.stepSprings(f.player.body, dt, otherBodies)
      this.tropicFlora.stepSprings(f.player.body, dt, otherBodies)
      this.mireFlora.stepSprings(f.player.body, dt, otherBodies, this.wheelsOf)
      this.starBlooms?.physics.stepSprings(f.player.body, dt, otherBodies)
      this.biomeFlora.stepSprings(f.player.body, dt, otherBodies)
      this.fireFlora?.stepSprings(f.player.body, dt, otherBodies, liveSea)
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
    timberImpact(this.game.world, f.player.body, dt, f.player.zorbed, this.trees.strike)
    for (const v of others) {
      if (v !== f.player && v.body.isValid()) timberImpact(this.game.world, v.body, dt, v.zorbed)
    }
    otherBodies.length = 0
  }

  private syncScenery(player: RAPIER.RigidBody, px: number, py: number, pz: number, otherBodies: RAPIER.RigidBody[], liveSea: number): void {
    this.fauna?.glacial?.syncColliders?.(player, otherBodies)
    this.fauna?.forest?.house.syncColliders(player, otherBodies)
    this.benthic.syncColliders(px, pz)
    this.sunken.syncColliders(px, pz)
    this.arches.syncColliders(px, pz)
    this.caverns.syncColliders(px, pz, otherBodies)
    this.grottos.syncColliders(px, pz, otherBodies)
    this.tropicFlora.syncColliders(px, pz)
    this.mireFlora.syncColliders(px, pz)
    this.starBlooms?.physics.syncColliders(px, pz)
    this.badlandsFlora.syncColliders(px, pz)
    this.biomeFlora.syncColliders(px, pz)
    this.fireFlora?.syncColliders(px, pz, liveSea)
    this.glacialFlora.syncColliders(px, pz)
    this.marsRocks.syncColliders(px, pz, otherBodies)
    this.moonMarker.syncColliders(px, pz)
    this.alienBase?.syncColliders({ x: px, y: py, z: pz })
    this.outcroppings.syncColliders(px, pz, otherBodies)
    this.obsidian?.syncColliders(px, pz, otherBodies)
    this.lakeFloor.syncColliders(px, pz)
  }

  /** From a crossing until its world is shown (#993): what its picture does not show is not solid. Null at any other time. */
  get unseen(): UnseenSolids | null { return this.hides }
  set unseen(unseen: UnseenSolids | null) {
    this.hides = unseen
    if (!unseen || this.hidesUpdates) return
    this.hidesUpdates = true
    // These make some of their solids in an update of their own: what a rebuild left for later, or what a sea that moved
    // calls for. Theirs is wrapped at the first such crossing, so a game without one runs as it always has.
    const makers: System[] = [this.volcanics, this.monument, this.benthic, this.seabed, this.sunken, this.caverns, this.grottos]
    for (const system of makers) {
      const update = system.update
      if (update) system.update = (dt, alpha) => this.unpictured(() => update.call(system, dt, alpha))
    }
  }
  private hides: UnseenSolids | null = null
  private hidesUpdates = false
  private unpictured(make: () => void): void {
    if (this.unseen) this.unseen.during(make)
    else make()
  }

  /** The frozen sheet and any submerged exit slopes. */
  private ice: RAPIER.Collider[] = []
  private iceFrozen = false
  private iceX = NaN
  private iceZ = NaN
  private iceSea = NaN
  /** The grid it was built on, points a side and metres apart, and how slippery it is; no points before there is any. */
  private iceGrid = 0
  private iceCell = 0
  private iceSlip = 0
  /** The ice sheet's top on solid ice, or -Infinity when the sea is open. */
  private iceTop = -Infinity
  /** Open leads in the frozen sea (#892): the plan, and the ice top on the terrain's grid (null with no leads, when the ice is the flat slab). */
  private leads = new LeadKeeper()
  /** The walls at the edges of `leads.plan`: ground shaped in a lead cuts its shelf again, and leaves them as they are. */
  private leadWalls: { plan: LeadPlan; tiles: WallTile[] } | null = null
  /** Plan the leads again when the world, the settled sea level or their shape changes, and hand them to the ice, the map and the animals. */
  private syncLeads(frozen: boolean): void {
    if (this.leads.sync(this.data, this.version, frozen)) drain(this.handOverLeads())
  }
  /**
   * The leads just planned, handed on. In pieces for the first world (#866), where nothing plans anew
   * meanwhile. Whoever runs these steps later must check between them that the plan is still the current one.
   */
  private *handOverLeads(): Generator<SliceStep, void> {
    const publish = yield* this.leadSteps(this.data, this.leads)
    publish()
  }
  /** The shelf and walls can be cut ahead of time. Publish them only with their ground. */
  private *leadSteps(data: TerrainData, leads: LeadKeeper): Generator<SliceStep, () => void> {
    const { plan, tops } = leads
    const shelf = tops ? yield* shelfGeometrySteps(data, plan, tops) : null
    const tiles = this.leadWalls?.plan === plan ? this.leadWalls.tiles : tops ? yield* leadWallTilesSteps(plan) : []
    return () => {
      this.leads = leads
      this.leadWalls = { plan, tiles }
      setSeaLeads(Boolean(tops), (x, z) => leadEdgeAt(plan, x, z), shelf, plan, tiles)
      this.liquidCacheCount = 0
      this.replanBears()
    }
  }
  /** The sheet slopes into each lead and can dip below the bed. No frozen sea gives -Infinity. */
  private iceTopHere(x: number, z: number): number {
    if (!(this.iceTop > -Infinity)) return -Infinity
    const { tops, lift } = this.leads
    if (!tops) return this.iceTop
    const top = iceTopAt(this.data, tops, x, z) + lift
    return top < this.iceTop - LEAD_WATER_EPS ? top : this.iceTop
  }
  private seaIsIce(data = this.data): boolean {
    return seaFrozen() && data.settings.dry <= 0 && !isLandlocked(data.settings) && (worldSeaKind.value as number) === 1
  }

  /** A submerged lead shelf is the drivable bottom. A wheel below the sheet also sees the bed. */
  private onSheet(top: number, y?: number): boolean {
    return this.data.settings.look !== LOOK_GLACIAL ||
      (top === this.iceTop && (y === undefined || y >= top - LEAD_WATER_EPS))
  }
  /** Keep the ice with the heightfield's window and the sea level, or remove it. */
  private syncIce(): void {
    // The lobby can request Glacial while a vehicle is still in the previous sea.
    // Swap ice with the heightfield, before the rebuild listeners seat vehicles (#1903).
    if (this.groundPending) return
    const frozen = this.seaIsIce()
    this.syncLeads(frozen)
    const sea = frozen ? seaLevel() : NaN
    const tops = this.leads.tops, plannedAt = tops ? this.leads.plan.sea : null
    const { resolution, cell } = this.data, slip = surfaceSeaIceFriction.value
    // Nothing else goes into it: a stroke that cut none of it afresh (LeadKeeper.tops) leaves it as solid as it was (#1504).
    const sameShape = resolution === this.iceGrid && cell === this.iceCell && slip === this.iceSlip && frozen === this.iceFrozen && tops === this.iceBuiltTops
    if (sameShape) {
      if (!frozen) return
      const moved = this.colliderX !== this.iceX || this.colliderZ !== this.iceZ
      const lifted = sea !== this.iceSea
      if (!moved && !lifted) return
      if (this.ice.length) {
        if (moved) {
          this.ice = recenterSeaIceColliders(this.game.world, this.ice, this.data, this.colliderX, this.colliderZ, plannedAt ?? sea, tops, plannedAt !== null ? sea - plannedAt : undefined)
          this.iceX = this.colliderX; this.iceZ = this.colliderZ
        }
        if (lifted) {
          // Only the sea moved (a glide): the same ice, carried with it. What sleeps on it has to feel it go.
          for (const ice of this.ice) raiseSeaIceCollider(ice, sea, plannedAt)
          this.game.world.forEachRigidBody(wakeSleeper)
          this.iceSea = this.iceTop = sea
        }
        return
      }
    }
    this.iceGrid = resolution; this.iceCell = cell; this.iceSlip = slip
    this.iceFrozen = frozen
    this.iceBuiltTops = tops
    this.iceX = this.colliderX; this.iceZ = this.colliderZ; this.iceSea = sea
    for (const ice of this.ice) this.game.world.removeCollider(ice, true)
    this.ice.length = 0
    if (frozen) {
      this.ice = createSeaIceColliders(this.game.world, this.data, this.colliderX, this.colliderZ, plannedAt ?? sea, tops)
      if (plannedAt !== null) for (const ice of this.ice) raiseSeaIceCollider(ice, sea, plannedAt)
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

  /** Signed hollow under a wheel, using the same bake as Fire's surface. */
  fireCavityAt(x: number, z: number): number {
    return (this.clip?.field.cavity.value ?? 0) > 0.5 ? bakedCavityAt(this.data, x, z) : 0
  }

  /**
   * What the ground is made of at (x, z): the CPU's reading of the rules the material draws
   * with (see surface.ts). Two grid reads, a height and a normal; no allocation.
   */
  surfaceAt(x: number, z: number, contactY?: number): SurfaceKind {
    // One combined height + normal lookup instead of separate heightAt/normalAt calls.
    const height = this.sampler.heightAndNormalAt(x, z, this.surfaceNormal)
    if (height < this.inlandIceHeightAt(x, z)) return 'ice'
    // The lead's downhill ramp shares a grid with the sheet, but drives like the wet bed.
    // A two-dimensional query still sees solid ice above a submerged contact.
    const top = this.iceTopHere(x, z)
    if (height < top && this.onSheet(top, contactY)) return 'ice'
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
      // Water queries deliberately hide the sea beneath an intact sheet from bots and boats.
      q.waterDepth = look === LOOK_GLACIAL ? Math.max(0, this.iceTop - height) : 0
    }
    q.volcanicSoil = look === LOOK_KALRAITH || look === LOOK_OBSIDIAN ? volcanicSoilShareAt(this.sampler, x, z, height) : undefined
    const rev = alpineRevision(data.settings)
    const zt = look === 2 && rev >= 1 ? zoneTop(data) : 0
    q.alpineRev = rev
    q.zoneTop = zt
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
    const glacial = look === LOOK_GLACIAL
    const needsCavity = glacial || look === LOOK_MARS || (look === 2 && ascent && (relief === 4 || relief === 3))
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
    if (glacial) {
      const land = smoothstep(0, 1, height - q.sea)
      const field = land > 0 ? sampleGlacialField(x, z, size, this.glacialPhases) : 0
      sq.glacialField = field
      sq.glacialLand = land
      const held = glacialHeldCover(sq)
      q.glacialIce = held * field
      q.snowCover = held * (1 - field)
    } else {
      q.glacialIce = undefined
      q.snowCover = evalTerrainSnowCover(sq)
    }
    return classifySurface(q)
  }

  /** The share of snow drawn at (x, z), 0 to 1, by the rules surfaceAt reads. */
  private snowAt(x: number, z: number): number {
    this.surfaceQuery.snowCover = 0
    this.surfaceAt(x, z)
    return this.surfaceQuery.snowCover ?? 0
  }

  /**
   * While true, a change of world rebuilds in slices across frames instead of in one go, with
   * the heights generated off the main thread. The shell sets it while the galaxy covers the
   * world, where a half-built world cannot be seen. See regenerateStaged.
   */
  get staged(): boolean { return this.stagedNow }
  set staged(on: boolean) {
    const was = this.stagedNow
    this.stagedNow = on
    // The shell clears this before it lets the world draw again. Whatever the entry warm-up left
    // of the deferred caverns (it timed out, or threw) is built here, still under the cover,
    // and not on the first frame in view (#904). Usually nothing is left and this costs nothing.
    if (was && !on && this.building === 0) this.caverns.flushDeferredFar()
  }
  private stagedNow = false
  /** Milliseconds of a staged rebuild's work a frame; unset, 5. A crossing holding a vehicle gives it more. */
  stagedBudgetMs: number | (() => number) | undefined
  /**
   * For the next staged rebuild alone (#993): a vehicle is held for this ground, so it begins behind the
   * draw of the frame that asked for it, and the bases the vehicle must meet come down in the same piece.
   */
  stagedAtOnce = false
  /**
   * What is too slow for one frame, three systems leave for a covered entry (`System.warmCpuDuringBatch`): the
   * caverns' far rock, the inland water and lava, the Desert's plants. In a world that changes
   * without one, each does all of its own in its next frame. While this is true a staged rebuild does it
   * instead, a piece at a time behind that system's step: for a change behind a cover that is no entry.
   * The ground cover does as they do, and plants nothing before its new ground is there. The far conifers' pictures
   * are baked by an entry's covered draws, and here between the frames.
   */
  spreadsSlowWork = false
  /** That cover has gone, and the rebuild under way is the last that spreads its slow work. */
  private spreadsLast = false
  /** Asked by those systems. Once the rebuild has ended, what comes up is theirs again. */
  private readonly leavesSlowWork = (): boolean => this.spreadsSlowWork && !this.ready
  /**
   * True from such a change of the settings until its ground is in: they are the next world's already, and
   * whatever is worked out from both together would be of a world that never exists.
   */
  get awaitsGround(): boolean { return this.spreadsSlowWork && this.groundPending }
  private get groundPending(): boolean { return this.pending || (this.building !== 0 && this.groundOf !== this.building) }
  /** The staged rebuild whose ground is in. */
  private groundOf = 0
  /**
   * On with such a cover, off as it goes. A rebuild that is not done by then goes on in view as it began, a
   * piece at a time: finished in one go it would stop the picture for as long as all that is left takes.
   */
  spreadSlowWork(on: boolean, covered?: () => boolean): void {
    if (!on) this.finishPart?.(false)
    // What is still to be made keeps asking for the exit, until the rebuild has ended.
    if (!on && this.ready) comesOutAt(null)
    this.crossingCovered = on ? covered : undefined
    this.spreadsLast = !on && !this.ready
    this.spreadsSlowWork = on || this.spreadsLast
  }
  /** Only the ring's full screen picture can hide a system while it is being replaced.
   * Keep its live update out of the builder, especially the sea's own rebuild on a level change.
   * Before uncovering or replacing the world, finish just that system so its normal clear owns
   * every mesh and solid. A cast still being planned can instead take its families back. */
  private crossingCovered?: () => boolean
  private finishPart?: (replacing: boolean) => void
  private *underCover(job: Generator<SliceStep, unknown>, system?: System): Generator<SliceStep, void> {
    if (!this.crossingCovered?.()) { drain(job); return }
    const update = system?.update, paused = () => {}
    const finish = (replacing: boolean) => {
      this.finishPart = undefined
      if (system && update) system.update = update
      if (!system && replacing) job.return(undefined)
      else if (system === this.spaceBases) drain(job)
      else this.unpictured(() => drain(job))
    }
    try {
      for (;;) {
        let step!: IteratorResult<SliceStep, unknown>
        // Other scenery is already wrapped by standingSteps' caller. Bases must stay solid.
        if (system === this.volcanics) this.unpictured(() => { step = job.next() })
        else step = job.next()
        if (step.done) return
        if (system && update) system.update = paused
        this.finishPart = finish
        yield step.value
        if (this.finishPart !== finish) return
        this.finishPart = undefined
        if (system && update) system.update = update
        if (!this.crossingCovered?.()) { finish(false); return }
      }
    } finally {
      if (this.finishPart === finish) finish(true)
    }
  }

  private rebuildEnded(): void {
    // Also after a rebuild that failed: Rey would find no rail for the rest of the visit.
    this.oldRails = false
    // A tide that settled between two pieces must not start another cast beside the first.
    if (this.spreadsSlowWork && this.ready && this.data.settings.look === LOOK_MIRE) this.replantShore()
    this.crossingEnded()
  }
  /** A crossing whose picture has gone asks for its pieces and its exit no longer. One still covered keeps both. */
  private crossingEnded(): void {
    if (!this.spreadsLast) return
    this.spreadsLast = this.spreadsSlowWork = false
    comesOutAt(null)
  }
  private *slowSteps(name: string, system: SlowSystem): Generator<SliceStep> {
    if (this.spreadsSlowWork) yield* this.pieces(name, system.slowSteps())
  }
  /** What a system waits for it yields, and that is waited for here too. */
  private *pieces(name: string, steps: Iterator<unknown>): Generator<SliceStep> {
    try {
      for (let more = true; more;) {
        const start = longFrames.start()
        let wait: unknown
        // Whoever meets it before it is seen meets nothing: solid and drawn go together here too.
        try { this.unpictured(() => { const step = steps.next(); more = step.done !== true; wait = step.value }) } catch (error) {
          // The rest of the world is still to come. What is left of this is the system's own again.
          console.warn(`Terrain rebuild: ${name} failed`, error)
          more = false
        } finally { longFrames.end(`terrain.slow.${name}`, start) }
        yield wait as SliceStep
      }
    } finally { steps.return?.() }
  }
  /** The rebuild in progress, if any. A newer one supersedes it. */
  private building = 0
  private built: Promise<void> = Promise.resolve()
  /** True when the ground is the one in the parameters: no rebuild is queued or in progress. */
  get ready(): boolean { return this.building === 0 && !this.pending }

  /**
   * True while work with a place in the entry warm-up should wait for it: an entry holds the world,
   * its ground is still being replaced, or no frame of it is being drawn (#904).
   */
  private warmUpComing(): boolean {
    return this.staged || this.building !== 0 || (this.game as { coveredIdle?: boolean }).coveredIdle === true
  }

  /**
   * What the first step of a world nobody has entered would build in one frame, a piece at a time,
   * for a lobby with nothing to do (#866). `eye` is where the camera will first look from and
   * `vehicle` where the player stands. Whatever is not finished when it is closed is built by the
   * entry as before, and it ends by itself once another world is asked for: that one's rebuild
   * clears what was made here like anything else of the old world.
   */
  *aheadSteps(eye: { x: number; z: number }, vehicle: { x: number; z: number }): Generator<SliceStep, void> {
    const version = this.version
    const parts = [
      () => this.cover.aheadSteps(eye.x, eye.z),
      () => this.benthic.aheadSteps(),
      () => this.seabed.aheadSteps(),
      () => this.spaceBases.aheadSteps(vehicle.x, vehicle.z),
      () => this.monument.aheadSteps(),
      () => this.mapAheadSteps(),
      // Last: an entry builds these in pieces already.
      () => this.caverns.aheadSteps(),
    ]
    for (const part of parts) {
      const job = part()
      try {
        for (;;) {
          if (this.disposed || this.version !== version || !this.ready) return
          if (job.next().done) break
          yield
        }
      } finally { job.return() }
    }
  }

  /** Resolves when the world in the parameters is fully built (now, if it already is). */
  whenReady(): Promise<void> { return this.built }

  beginEntry(settings: TerrainSettings = currentTerrainSettings()): void {
    fetchGroundFor(settings)
    // Only fetch the module during the flight. The actual atlas needs the
    // selected world and renderer under cover. The covered load handles retry.
    if (settings.look === 0) void this.loadFireFlora()
  }

  private loadFireFlora() {
    if (this.fireFloraImport) return this.fireFloraImport
    if (performance.now() < this.fireFloraRetryAt) return undefined
    const job = import('./fireFlora/FireFlora').catch(err => {
      if (this.fireFloraImport === job) this.fireFloraImport = undefined
      this.fireFloraRetryAt = performance.now() + 5000
      console.warn('Fire flora module failed to load; will retry later', err)
      return undefined
    })
    this.fireFloraImport = job
    return job
  }

  entryGround(): Promise<void> { return terrainPbrPackForEntry() }

  /** Worlds generated off the main thread, by seed and settings, and the requests in flight. */
  private readonly prepared = new Map<string, TerrainResult & { rtinFinest: number; sites?: PreparedSites }>()
  private readonly preparing = new Map<string, Promise<void>>()
  private worker: Worker | null | undefined
  /** Workers ended for silence in a row since one last delivered a world: the second is not replaced. */
  private silentWorkers = 0
  /** The world whose last request got no answer: it is not asked of a worker a second time running. */
  private unansweredKey: string | null = null
  /**
   * The terrain worker, made on first use. Undefined is "none yet", null is "never this visit":
   * where workers cannot run, after an error event, or after two silent ones in a row.
   */
  terrainWorker(): Worker | null {
    if (this.worker === undefined) {
      try { this.worker = typeof Worker === 'undefined' ? null : new Worker(new URL('./terrainWorker.ts', import.meta.url), { type: 'module' }) } catch { this.worker = null }
    }
    return this.worker
  }
  /** The ground now standing, by name (handWork.ts): what a player's strokes and roads made of it. */
  private standing = ''
  madeWith(sculpt: readonly SculptStamp[], paths: PlayerPaths): boolean {
    return this.standing === groundKey(this.seed, currentTerrainSettings(), sculpt, paths)
  }

  /** The caves the worker is meshing for the ground in use (#904). Null when it was generated here. */
  private workerCaves: WorkerCaves | null = null
  private useWorkerCaves(next: WorkerCaves | null): void {
    if (next !== this.workerCaves) this.workerCaves?.close()
    this.workerCaves = next
    if (this.caverns) this.caverns.fromWorker = next
  }

  /**
   * Take a world the terrain worker generated as this terrain's ground. The one place this is done,
   * for the first world (the constructor, #866) and every later one (rebuildSteps), so the two
   * cannot come to disagree about a world's water, seam, openings or where its arch stands. It ends
   * in `settleGround`, as ground generated here does: no other way leads to a ground as played.
   * Returns the far chunks built with these heights when they may be used, else null: the worker
   * opened the default real holes before it built them, so an explicit `realHoleTrial()` override,
   * which changes the heights here, leaves them unusable, and the caves that follow too.
   * `ground`: its name, for `madeWith`.
   */
  private adoptWorkerGround(ready: TerrainResult, settings: TerrainSettings, ground: string): RtinBuild | null {
    this.data = ready.data
    this.standing = ground
    // The worker found the site on the requested sea. A trial can change the ground on this page.
    if (ready.data.worldArch && !ready.data.shaped && realHoleTrial()) delete ready.data.worldArch
    const sea = ready.data.worldArch && this.worldArchSea
    this.keepMade(ready.data, settings, worldArch.value ? { recipe: this.worldArchRecipe(ready.data), sea: sea ?? archSeaNow() } : undefined)
    this.useWorkerCaves(realHoleTrial() ? null : ready.caves ?? null)
    configureWorldWater(ready.data.size, this.seed)
    this.syncSurfBreaks(ready.data)
    this.lastSeamCorrection = ready.seam
    this.lastGenerateMs = ready.ms
    const trialOverride = realHoleTrial()
    this.settleGround(trialOverride ? undefined : ready.realHoles)
    if (!trialOverride && ready.fireArrival) {
      const start = performance.now()
      if (adoptFireArrival(this.data, ready.fireArrival)) {
        recordStartupPhase('Fire worker sites adopted', start, `seed ${this.data.seed}, ${ready.fireArrival.sites.length} plants`)
      }
    }
    return ready.rtin && !trialOverride ? ready.rtin : null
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
    const key = terrainKey(seed, settings, work)
    if (this.prepared.has(key)) return Promise.resolve()
    const known = this.preparing.get(key)
    if (known) return known
    // One wait per world: a request that got no answer at the tap is not made again when the dive
    // reaches the rebuild, which generates on the main thread at once. Another world asks afresh.
    if (key === this.unansweredKey) return Promise.resolve()
    this.unansweredKey = null
    const spanStart = longFrames.start()
    try {
      const worker = this.terrainWorker()
      if (!worker) return Promise.resolve()
      longFrames.event('terrain.worker.request')
      const rtinFinest = Number(rtinFinest_.value) || 1
      const rtinLevels = rtinOn.value > 0.5 ? levelsDownTo(rtinFinest) : undefined
      // Any failure leaves the world to be generated on the main thread (rebuildSteps). What
      // becomes of the worker is judged apart from the request (#866):
      // - heard at work on another job: alive, kept.
      // - an error event or failed post: it cannot run here. Never again this visit (null).
      // - not a word for any request for the whole allowance: most likely its script is still
      //   downloading. This instance is ended and the next world makes a fresh one (undefined).
      //   A second silent worker in a row is not replaced, which bounds the waiting: no world
      //   waits more than one allowance, and a visit spends at most two on silent workers.
      // A dive prepares ground before starting the rebuild. The rebuild's own
      // request and the view through an arch both need the heights immediately.
      const flight = !this.building && !work.arch
      const job = requestTerrain(worker, key, seed, settings, undefined, rtinLevels, true, { ...work, made: !this.holdsMade(seed, settings, work.arch) }, flight).then(result => {
        if ('data' in result) {
          if (result.data.riftTraffic) void import('../riftTraffic/colony').catch(() => {})
          let sites: PreparedSites | undefined
          if (this.outcroppings && MARS_OUTCROP_RECIPE.matches(result.data)) {
            try { sites = this.outcroppings.prepareSites(result.data) }
            catch (error) { console.warn('Mars rock preparation failed. Rebuilding with the terrain.', error) }
          }
          // Two worlds at most: the one being entered and perhaps the room's own.
          if (this.prepared.size >= 2) {
            const [oldest, unused] = this.prepared.entries().next().value!
            unused.caves?.close()
            this.prepared.delete(oldest)
          }
          this.prepared.set(key, { ...result, rtinFinest, sites })
          this.silentWorkers = 0
        } else if ('broken' in result) {
          console.warn(result.dead ? 'Terrain worker unavailable; generating on the main thread.' : 'Terrain worker busy; generating this world on the main thread.', result.broken)
          this.unansweredKey = key
          if (result.dead && this.worker === worker) {
            worker.terminate()
            this.worker = result.dead === 'silent' && ++this.silentWorkers < 2 ? undefined : null
          }
        } else console.warn('Terrain worker failed; generating on the main thread.', result.failed)
      }).finally(() => this.preparing.delete(key))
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
  /** Which of them still have their grid to build, or to build again. */
  private readonly skyAccessDue = new Set<number>()
  /**
   * Lay out every enclosed space's sky access grid at world build (cheap: an allocation and an
   * upload of zeros, which reads as open sky), then build the grids in 3 ms slices from the first
   * frames, nearest the camera first. Each cave's darkness fades in as its grid lands (#715).
   */
  private buildSkyAccess(changed: GroundTiles | null = null): void {
    const start = performance.now()
    const enclosures: Enclosure[] = this.data.settings?.caves ? worldEnclosures(this.data) : []
    const frames = enclosures.map(enclosureFrame), spaces = { caves: this.data.caves, caverns: cavesAlone(this.data), frames }
    // The same caves after a reshape keep their darkness, built or still building, but for those whose ground moved (#542). Theirs
    // stands until the new is worked out: laid out afresh, every cave of the world stood in daylight for a second after a stroke.
    const same = !!changed && sameValue(this.skyAccessOf, spaces, true), due = this.skyAccessDue
    const moved = frames.flatMap((f, i) => !same || changed!.touches(f.centreX, f.centreZ, f.radius + 32) ? [i] : [])
    if (same && !moved.length) return
    this.skyAccessOf = spaces
    if (!same) {
      due.clear()
      this.skyAccessBytes = beginSkyAccess(frames, this.data.size)
    }
    for (const i of moved) due.add(i)
    this.skyAccessBootMs = performance.now() - start
    this.skyAccessMs = 0
    this.skyAccessBuilt = enclosures.length - due.size
    if (enclosures.length === 0) return
    const live = () => !this.disposed && this.skyAccessOf === spaces
    const self = this
    function* steps(): Generator<undefined, void, unknown> {
      const started = new Set(enclosures.keys())
      for (const i of due) started.delete(i)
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
        due.delete(i)
        self.skyAccessBuilt = enclosures.length - due.size
        if (out.grid) fillSkyAccess(i, out.grid)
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
      if (this.staged || hasMarsOceans(currentTerrainSettings())) this.regenerateStaged()
      else this.regenerate()
    })
  }

  regenerate(): void {
    this.finishPart?.(true)
    longFrames.event('terrain.rebuild')
    // Anything staged is superseded: this builds the current parameters completely, now.
    this.building = 0
    const spanStart = longFrames.start()
    try {
      drain(this.rebuildSteps(0))
      this.built = Promise.resolve()
    } finally {
      this.rebuildEnded()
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
    this.finishPart?.(true)
    longFrames.event('terrain.rebuild.staged')
    const token = ++this.serial, atOnce = this.stagedAtOnce
    // A crossing given up on the way ends here: what overtakes its rebuild is a world like any other. A dig is
    // not, it goes on with the same ground, and with what the crossing has still to make there.
    if (this.building !== 0 && token !== this.reshapeToken) this.crossingEnded()
    this.stagedAtOnce = false
    this.building = token
    // A rebuild that throws must still end: otherwise the ground never reports ready and every
    // later descent's whenReady() would wait on, and reject from, the failed one.
    this.built = runSliced(this.rebuildSteps(token, atOnce), this.stagedBudgetMs ?? 5, atOnce)
      .catch(error => { console.warn('Terrain rebuild failed', error) })
      .finally(() => {
        if (this.building !== token) return
        this.building = 0
        this.rebuildEnded()
        // The sea may have moved while the ground was on its way, and the leads with it.
        void this.reseatWorldArch()
        this.replanBears()
      })
    return this.built
  }
  private serial = 0

  /** Keep the old ground live right up to the swap. Only the worker's finished openings are
   * safe to use ahead of time. Closing terrainColliderSteps removes all its parked chunks. */
  private *crossingGround(data: TerrainData, site: ArchSite, atOnce: boolean): Generator<SliceStep, {
    colliders: RAPIER.Collider[]; publishIce?: () => void
  } | undefined> {
    let publishIce: (() => void) | undefined
    if (this.seaIsIce(data) && (!data.shaped || data.made)) {
      // Reserve the site on the ground the keeper plans against, as seatWorldArch will at the swap.
      const leads = new LeadKeeper(), made = data.made ?? data, previous = made.worldArch
      made.worldArch = site
      try {
        yield* leads.syncSteps(data, this.version + 1, true)
        publishIce = yield* this.leadSteps(data, leads)
      } finally { made.worldArch = previous }
    }
    const [x, , z] = atOnce ? site.pose.p : [0, 0, 0], { cell } = data
    const colliders = yield* terrainColliderSteps(this.game.world, data, Math.round(x / cell) * cell, Math.round(z / cell) * cell, true)
    return { colliders, publishIce }
  }

  private *rebuildSteps(token: number, atOnce = false): Generator<SliceStep> {
    this.fireRefresh?.drop()
    // The exit of a world given up on the way is no place in the next one.
    comesOutAt(null)
    const superseded = () => token !== 0 && this.building !== token
    // Overtaken in the frame it was asked in, as build mode's own ask does to a change of world: the
    // heights prepared for this ground are the other's to take, or they are all made a second time.
    if (superseded()) return
    // Each stage is a `mira:terrain ...` user-timing measure, so a frame profile can name it.
    let mark = performance.now()
    const stage = (name: string) => { const now = performance.now(); try { performance.measure(`mira:terrain ${name}`, { start: mark, end: now }) } catch { /* Older engines. */ } mark = now }
    const settings = currentTerrainSettings()
    let keys = terrainKeys(this.seed, settings), ground = groundKey(this.seed, settings)
    this.builtKey = keys.standing
    // A staged world is one being entered, perhaps another than the tap named (a room's welcome, a saved world).
    // A brush stroke is no entry: asked again there, photographs left out of the visit would come in view.
    if (token !== 0 && token !== this.reshapeToken) this.beginEntry(settings)
    if (worldArch.value) this.worldArchSea = archSeaNow()
    if (token !== 0 && !this.prepared.has(keys.worker)) {
      // The worker makes one world at a time, so one is asked of it at a time (#542): brush strokes
      // in quick succession wait here, all but the newest give way, and none is timed while it queues.
      while (this.preparing.size && !this.preparing.has(keys.worker)) {
        yield this.preparing.values().next().value!
        if (superseded()) return
        keys = terrainKeys(this.seed, settings)
        this.builtKey = keys.standing
        ground = groundKey(this.seed, settings)
        if (worldArch.value) this.worldArchSea = archSeaNow()
      }
      yield this.prepare(this.seed, settings)
      if (superseded()) return
      mark = performance.now()
    }
    const old = this.data
    const ready = this.prepared.get(keys.worker)
    if (!ready && token && !this.riftPlanner && hasMarsOceans(settings)) {
      yield import('../riftTraffic/plan').then(m => { this.riftPlanner = m.finishRift })
      if (superseded()) return
    }
    const asked = token !== 0 && token === this.reshapeToken
    let compared: { tiles: GroundTiles | null } | null = null
    if (asked && ready && !realHoleTrial() && this.clip && old.seed === ready.data.seed && old.size === ready.data.size && old.resolution === ready.data.resolution) {
      // The drawn ground is packed before it is stood on, so both change in the same frame (#542).
      if (ready.realHoles) adoptRealHoleState(ready.data, ready.realHoles)
      // With the light as it now is, or the shade is worked out twice, the second time between the new colliders and the drawn ground.
      takeSkySettings()
      for (const _ of this.clip.field.prepareSteps(ready.data)) { yield; if (superseded()) return }
      // And compared with the ground it replaces, unless its openings are still to be cut on this thread.
      if (ready.realHoles || !ready.data.caverns?.length) {
        const job = changedGroundSteps(old, ready.data)
        for (let step = job.next(); ; step = job.next()) {
          if (step.done) { compared = { tiles: step.value }; break }
          yield
          if (superseded()) return
        }
      }
      yield
      if (superseded()) return
      mark = performance.now()
    }
    let parked: { colliders: RAPIER.Collider[]; publishIce?: () => void } | undefined
    if (token && !asked && worldArch.value && this.crossingCovered?.() && ready?.realHoles && !realHoleTrial()) {
      const sea = archSeaNow()
      const site = ready.data.worldArch ?? this.worldArchKnown(sea, ready.data)
      if (site) {
        adoptRealHoleState(ready.data, ready.realHoles)
        const steps = this.crossingGround(ready.data, site, atOnce)
        const cancel = () => { steps.return(undefined) }
        try {
          this.finishPart = cancel
          for (;;) {
            const step = steps.next()
            if (step.done) { parked = step.value; break }
            yield step.value
            if (superseded()) return
            // A host can move the ring by moving the sea without requesting new heights.
            // Drop the parked window and ice. The ordinary swap uses the sea as it now stands.
            const now = archSeaNow()
            if (now.level !== sea.level || now.frozen !== sea.frozen) break
          }
        } finally {
          if (this.finishPart === cancel) this.finishPart = undefined
          cancel()
        }
      }
    }
    // New ground under the sea: no glide across it, the sea simply stands at the setting.
    this.replacing = true
    try { snapSeaLevel() } finally { this.replacing = false }
    this.groundOf = token
    if (ready) {
      const spanStart = longFrames.start()
      try {
        longFrames.event('terrain.worker.adopt')
        this.prepared.delete(keys.worker)
        // The far chunks built with these heights (#762): RtinTerrain takes them on its rebuild.
        const rtin = this.adoptWorkerGround(ready, settings, ground)
        if (rtin) this.rtin.offer(rtin, ready.rtinFinest, ready.data)
      } finally {
        longFrames.end('terrain.worker.adopt', spanStart)
      }
    } else {
      this.data = this.generate()
      this.useWorkerCaves(null)
      this.settleGround()
      this.finishRiftFallback()
    }
    // A reshape of the same world is told apart from a rebuild: what it left alone stays (#542).
    // The settings are asked too: a host's other biome keeps the seed, and a guest still on the way in asks for it as for a stroke.
    const reshaping = asked && old.seed === this.data.seed && old.size === this.data.size && sameValue(old.settings, this.data.settings) && sameValue(old.worldArch ?? null, this.data.worldArch ?? null)
    // Its plants stand where they are until `standingSteps` comes to them, and are not begun anew on the way there.
    if (!reshaping || !this.fireFlora) {
      this.fireFlora?.dispose()
      this.fireFlora = null
    }
    // Another world, or this one at another size: its patterns start where its positions say.
    if (!old || old.seed !== this.data.seed || old.size !== this.data.size) resetSeamShift()
    if (!reshaping) {
      this.mireFlora?.clear()
      this.bloomSkin.skin?.ring.leave()
      this.badlandsFlora?.clear()
    }
    this.sampler.data = this.data
    // The new plan and sampler now agree. Let the colony build during the
    // terrain steps below. A watched reshape keeps the old sites until replanting.
    if (!reshaping) this.prepareColony()
    if (reshaping) this.obsidianFlora?.shaped()
    // The next camera callback would otherwise run the old animals against the new ground.
    if (!reshaping && this.spreadsSlowWork && this.fauna) this.dropFauna()
    if (this.faunaSampler) this.faunaSampler.data = this.data
    if (!reshaping || !this.starBlooms) {
      this.starBlooms?.dispose()
      this.starBlooms = null
      this.bloomSea = undefined
    }
    this.look.setSummit(this.summitHeight())
    this.look.setZoneTop(alpineRevision(this.data.settings) >= 1 ? zoneTop(this.data) : 0)
    this.lightLake()
    this.look.setRoads(this.data.roads, this.data.size, this.data.layout.spawns)
    this.syncFireHistory()
    this.syncFireFissures()
    stage(ready ? 'adopt worker heights' : 'generate')
    // A crossing can let the driver go before the scenery stands. Change trunks with the ground.
    const crossing = !reshaping && (atOnce || !!this.unseen || !!this.data.worldArch)
    if (crossing) this.oldRails = true
    const covered = () => crossing && token !== 0 && !asked && this.crossingCovered?.() === true
    const forest = crossing ? this.trees.rebuildSteps() : undefined
    const colliderStart = longFrames.start()
    try {
      // A dig can keep whole ground chunks and the same ice sheet and exit slopes.
      // They must still carry the driver while the picture hides the scenery.
      this.unseen?.sleepAll(new Set([...this.ice, ...(reshaping ? this.colliders : parked?.colliders ?? [])]))
      if (reshaping) this.colliders = reshapeTerrainColliders(this.game.world, this.colliders, this.data, this.colliderX, this.colliderZ)
      else {
        if (this.colliders) for (const c of this.colliders) this.game.world.removeCollider(c, true)
        // A vehicle held for this ground comes out at its ring (#993): made round the world's middle, the ground would be made again round the vehicle in the next step.
        const [x, , z] = (atOnce && this.worldArchSite()?.pose.p) || [0, 0, 0], { cell } = this.data
        this.colliderX = Math.round(x / cell) * cell
        this.colliderZ = Math.round(z / cell) * cell
        this.colliders = parked?.colliders ?? createTerrainColliders(this.game.world, this.data, this.colliderX, this.colliderZ)
        if (parked) for (const c of parked.colliders) c.setEnabled(true)
      }
      this.unseen?.stopMouths(this.data)
      forest?.next()
    } finally {
      longFrames.end('terrain.collider.replace', colliderStart)
    }
    stage('collider')
    // The maps go on showing the ground they show until a reshape has done the rest, and then take it whole (#542).
    this.mapHold = !reshaping ? -1 : this.mapHold < 0 ? this.version : this.mapHold
    this.version++
    // After the version moves on, or the leads would be planned again at the next step.
    parked?.publishIce?.()
    if (!reshaping) {
      if (this.data.settings.look === LOOK_GLACIAL || this.data.settings.look === LOOK_ALPINE) this.snowDeform?.clear()
      else this.snowDeform?.releaseTargets()
    }
    this.syncIce()
    console.info(`terrain regenerated: seed ${this.seed}, ${this.lastGenerateMs.toFixed(0)} ms${ready ? ' off the main thread' : ''}`)
    // Its listeners are told, with the ground it replaced (regeneratedByReshape, groundRiseAt).
    this.byReshape = reshaping
    this.before = reshaping ? new HeightSampler(old) : null
    // What stands on this ground from here on compares itself with everything that moved since all of it last did.
    const moved = this.movedNow = reshaping ? compared ? compared.tiles : changedGround(old, this.data) : null
    const changed = this.owed = this.owed === undefined ? moved : moved && this.owed ? moved.add(this.owed) : null
    const listenersStart = longFrames.start()
    // The local and room listeners can seat the same body. Keep just one check, local to
    // this generator so a superseded staged rebuild never runs it on the next world.
    const rockChecks = new Map<RAPIER.RigidBody, () => void>()
    this.afterRockRebuild = (body, check) => rockChecks.set(body, check)
    try {
      for (const l of this.listeners) l()
      if (!reshaping) for (const l of this.pictures) l()
    } finally {
      this.before = this.movedNow = null
      this.afterRockRebuild = undefined
      longFrames.end('terrain.rebuild.listeners', listenersStart)
    }
    stage('listeners')
    if (!reshaping && !atOnce) {
      yield
      if (superseded()) return
    }
    if (crossing) {
      // The bases are visible in the crossing picture. They must be solid before release.
      if (covered()) {
        yield
        if (superseded()) return
        for (const step of this.underCover(this.spaceBases.rebuildSteps(changed), this.spaceBases)) {
          yield step
          if (superseded()) return
        }
      } else this.spaceBases.rebuild(changed)
      this.basesVersion = this.version
      this.oldRails = false
      stage('spaceBases')
      yield
      if (superseded()) return
    }
    mark = performance.now()
    // The land's wider sky before anything that reads its shade: the atlas, the cave pits and the cliffs.
    this.light = null
    takeSkySettings()
    for (const _ of shadeSteps(this.data)) { yield; if (superseded()) return }
    // A shader with a snow storage binding cannot follow us onto a dry world.
    const snowChanged = this.clip && this.clip.snow !== this.usesSnowField()
    if (!snowChanged && this.data.size === old.size && this.data.resolution === old.resolution) {
      if (covered() && this.clip) {
        for (const _ of this.clip.field.prepareSteps(this.data)) { yield; if (superseded()) return }
      }
      this.clip?.look.setSummit(this.summitHeight())
      this.clip?.look.setZoneTop(alpineRevision(this.data.settings) >= 1 ? zoneTop(this.data) : 0)
      this.clip?.look.setRoads(this.data.roads, this.data.size, this.data.layout.spawns)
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
      if (covered()) {
        for (const step of this.underCover(this.volcanics.rebuildSteps(), this.volcanics)) {
          yield step
          if (superseded()) return
        }
      } else if (!asked) this.unpictured(() => { waterStands = this.volcanics.rebuild(changed) })
      else {
        // The old water stands until a stroke's is whole. Overtaken, the rest of it is laid at once, as all of it was: it is this ground's.
        const data = this.data, water = this.volcanics.reshapeSteps(changed)
        try {
          for (;;) {
            let step!: IteratorResult<SliceStep, boolean>
            this.unpictured(() => { step = water.next() })
            if (step.done) { waterStands = step.value; break }
            yield step.value
            if (superseded()) return
          }
        } finally { if (this.data === data) drain(water); else water.return(false) }
      }
    } finally {
      longFrames.end('terrain.rebuild.volcanics', volcanicsStart)
    }
    stage('volcanics')
    yield
    if (superseded()) return
    for (const step of this.slowSteps('volcanics', this.volcanics)) { yield step; if (superseded()) return }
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
    // Even under cover, building these systems together held the page for 105 ms on desktop.
    // Check for a newer rebuild after every pause, including those inside a system.
    const standing = this.standingSteps(changed, rockChecks, ready?.sites, forest, covered)
    try {
      for (;;) {
        const treesStart = longFrames.start()
        let step!: IteratorResult<SliceStep, void>
        try {
          if (this.unseen) this.unpictured(() => { step = standing.next() })
          else step = standing.next()
        } finally { longFrames.end('terrain.rebuild.trees', treesStart) }
        if (step.done) break
        yield step.value
        if (superseded()) return
      }
    } finally {
      standing.return()
    }
    // Lists of what stands, asked for while some of it was still being made, are made again.
    this.staticObstacleVer = this.solidObstacleGridVer = this.landmarksVer = -1
    stage('trees')
    yield
    if (superseded()) return
    mark = performance.now()
    for (const [name, { steps, crossingsOnly }] of this.builders) {
      if (crossingsOnly && !this.spreadsSlowWork) continue
      for (const step of this.pieces(name, steps())) { yield step; if (superseded()) return }
      stage(name)
    }
    const coverStart = longFrames.start()
    try {
      this.unpictured(() => this.cover.rebuild(reshaping, changed))
    } finally {
      longFrames.end('terrain.rebuild.cover', coverStart)
    }
    stage('cover')
    for (const step of this.slowSteps('cover', this.cover)) { yield step; if (superseded()) return }
    // A synchronous replacement drains every step before a shader promise can settle.
    // Leave the new crowns to the forest's own frame updates in that case.
    if (this.building) {
      for (const step of this.slowSteps('trees', this.trees)) { yield step; if (superseded()) return }
    }
    this.owed = undefined
  }

  /** The ground moved since everything on it was last made to match: undefined for none, null for all of it. */
  private owed: GroundTiles | null | undefined

  /**
   * Everything that stands on the ground, one system a step during a staged rebuild. `changed`: see
   * SpaceBaseSystem.rebuild. `rockChecks`: vehicles to look at again once the rocks stand. `sites`: the rocks' places, if known.
   */
  private *standingSteps(changed: GroundTiles | null, rockChecks: ReadonlyMap<RAPIER.RigidBody, () => void>, sites?: PreparedSites, forest?: Generator<SliceStep, void>, covered = () => false): Generator<SliceStep, void> {
    const watched = this.byReshape, look = Math.round(this.data.settings.look)
    // Only a covered crossing can pause inside a live system.
    const crossing = !!forest, pause = watched || crossing || this.building !== 0
    // A meet link can change seeds after the lobby has built its world: keep the entry's own pieces for the Yeti village.
    const village = !watched && !crossing && !!this.data.caverns?.some(c => c.yetiSanctuary)
    // The long searches first, while the old forest and the old seabed still stand, and the shapes of the bases on this ground.
    if (watched && !crossing) for (const steps of [this.trees.planSteps(), this.seabed.planSteps(), this.lakeFloor.planSteps(), this.spaceBases.planSteps(changed)]) { yield* steps; yield }
    if (forest && covered()) yield* this.underCover(forest, this.trees)
    else if (forest) drain(forest)
    else this.trees.rebuild()
    if (pause) yield
    this.monument.rebuild(changed); if (pause) yield
    if (!crossing) { this.spaceBases.rebuild(changed); this.oldRails = false; if (pause) yield }
    this.spawnPad.rebuild(); if (pause) yield
    this.benthic.rebuild(changed); if (pause) yield
    this.seabed.rebuild(); if (pause) yield
    this.sunken.rebuild(changed); if (pause) yield
    this.arches.rebuild(); if (pause) yield
    if (covered()) yield* this.underCover(this.caverns.rebuildSteps(), this.caverns)
    else if (village) yield* this.caverns.rebuildSteps()
    else this.caverns.rebuild(changed)
    if (pause) yield
    if (this.spreadsSlowWork) yield* this.caverns.slowSteps()
    this.glowWorms.rebuild(changed); if (pause) yield
    this.rtin.rebuild(); if (pause) yield
    this.buildSkyAccess(changed); if (pause) yield
    this.cascadeFerns.rebuild(watched); if (pause) yield
    // The great trees first: the mushrooms are seated against them, and every other plant against the mushrooms (#1016).
    if (covered()) yield* this.underCover(this.tropicFlora.planSteps(), this.tropicFlora)
    else if (crossing) drain(this.tropicFlora.planSteps())
    else yield* this.tropicFlora.planSteps()
    this.tropicFlora.rebuild(); if (pause) yield
    if (covered()) yield* this.underCover(this.biomeFlora.planSteps(), this.biomeFlora)
    else if (crossing) drain(this.biomeFlora.planSteps())
    else yield* this.biomeFlora.planSteps()
    if (covered()) yield* this.underCover(this.grottos.rebuildSteps(), this.grottos)
    else if (crossing) drain(this.grottos.rebuildSteps())
    else yield* this.grottos.rebuildSteps()
    if (pause) yield
    // The grove can start its band search at the next pause. Let it ask for this shore's blooms.
    const mireCrossing = crossing && look === LOOK_MIRE
    if (mireCrossing) this.starBlooms = undefined
    // Where a stroke is watched the old plants stand until the new take their place in the same step.
    this.mireFlora.reseat(); if (pause) yield
    if (watched) yield* this.obsidianFlora.reseatSteps()
    else { this.obsidianFlora.rebuild(); if (pause) yield }
    if (watched) yield* this.badlandsFlora.reseatSteps()
    else { this.badlandsFlora.rebuild(); if (pause) yield }
    if (!mireCrossing) {
      this.starBlooms?.dispose()
      this.starBlooms = undefined
      if (watched) { this.replantBlooms?.(); yield }
    }
    if (watched) this.biomeFlora.reseat()
    else this.biomeFlora.rebuild()
    if (pause) yield
    if (this.spreadsSlowWork) yield* this.biomeFlora.slowSteps()
    if (watched) yield* this.marsRocks.rebuildSteps(changed, true)
    else if (covered()) yield* this.underCover(this.marsRocks.rebuildSteps(changed), this.marsRocks)
    else this.marsRocks.rebuild(changed)
    if (pause) yield
    this.moonMarker.rebuild(); if (pause) yield
    if (watched) yield* this.rebuildAlienBase(changed)
    else drain(this.rebuildAlienBase())
    if (pause) yield
    if (watched) this.prepareColony()
    if (watched) { yield* this.outcroppings.rebuildSteps(changed, true, sites); yield }
    else {
      if (covered()) yield* this.underCover(this.outcroppings.rebuildSteps(null, false, sites), this.outcroppings)
      else this.outcroppings.rebuild(sites)
      if (crossing) this.solidObstacleGridVer = -1
      if (pause) yield
    }
    // The checks need the new surface even when a saved spot is far from the landing.
    // Glass stages disabled hulls and private buffers until one atomic swap.
    // It can keep yielding after a crossing reveals the world. Finishing
    // all remaining sites on uncover would stall the first driving frame.
    // Under the galaxy cover use the same task yields as the animals below.
    // Keep the frame pacing for an edit or crossing that the driver can see.
    if (this.staged && !watched && !crossing) {
      for (const _ of this.rebuildObsidian(changed)) yield 'task'
    } else yield* this.rebuildObsidian(changed)
    for (const [body, check] of rockChecks) if (body.isValid()) check()
    this.refreshMarsGround()
    if (covered()) yield* this.underCover(this.lakeFloor.rebuildSteps(undefined, changed), this.lakeFloor)
    else this.lakeFloor.rebuild(undefined, changed)
    if (pause) yield
    if (crossing) this.staticObstacleVer = -1
    if (watched && look === 0) {
      // Which plants the lava leaves is found a few at a time while the old ones stand, and kept for the replanting below.
      const { liquid, banks } = fireBaseGround(this.sampler)
      yield* fireSiteSteps(this.sampler, liquid, banks, FIRE_BANK_MARGIN, { grottos: this.grottos.laid() })
      yield
    }
    this.fireFlora?.dispose()
    this.fireFlora = undefined
    if (watched && look === 0) { this.replantFire?.(); yield }
    // With the animals that live among them.
    if (covered() && look === LOOK_GLACIAL) yield* this.underCover(this.glacialFlora.planSteps(true), this.glacialFlora)
    else if (watched) yield* this.glacialFlora.reseatSteps()
    else this.glacialFlora.rebuild()
    this.fireRefresh?.drop()
    if (pause && !watched) yield
    // Where the driver comes out: at the ring, or at the pad of a room that has none. Said with no picture too, or one
    // that is taken away on the way: only the pieces end with it.
    const ring = this.data.worldArch?.pose.p, at = !crossing || !this.spreadsSlowWork ? null : ring ? { x: ring[0], y: ring[1], z: ring[2] } : this.materializationPoint().position
    comesOutAt(at && { x: at.x, y: at.y, z: at.z })
    if (at) {
      for (const job of [() => this.faunaSteps(null, { x: at.x, z: at.z }), () => this.goatExitSteps(at.x, at.z)]) {
        if (covered()) yield* this.underCover(job())
        else drain(job())
      }
    } else if (crossing) drain(this.faunaSteps())
    else if (watched) { yield* this.faunaSteps(changed); yield }
    // Under the galaxy, yield for input and cancellation without spending a
    // refresh on every slice of the Yeti family or Fire's forest and residents.
    else if (village || look === 0) for (const step of this.faunaSteps()) yield step ?? (this.staged ? 'task' : undefined)
    else this.refreshFauna()
    if (pause && !watched) yield
    this.marsPebbles.rebuild()
    if (!watched) return
    yield
    // The maps take the new ground whole.
    const sea = this.seaHere(), grid = this.mapGrid && (yield* mapColourSteps(this.data, this.sampler, this.pictureAt(sea).water, this.waterRivers(sea)))
    this.mapHold = -1
    if (grid) {
      this.picture = this.pictureAt(sea)
      this.mapGrid = grid
      this.pendingMap = this.filteredMap = undefined
    }
    for (const l of this.pictures) { yield; const drawn = l(); if (drawn) yield* drawn }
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

  guardSupport(x: number, y: number, z: number) {
    const h = this.heightAt(x, z)
    const support = supportBelowAt(this.data, x, y, z, h)
    // With no support below the probe, the fallback height may be a roof.
    // Only a probe inside solid ground needs the exterior tunnelling guard.
    if (support.kind === 'none' && y < h && buriedInCaveRock(this.data, x, y, z, h)) support.kind = 'exterior'
    return support
  }

  /** See Terrain.lampCave. */
  lampCave(x: number, y: number, z: number, dirX: number, dirZ: number, reach: number): LampCave | null {
    return this.lampCaves.find(x, y, z, dirX, dirZ, reach)
  }
  /** See LampCave.mouthRock. */
  mouthRock(c: CavernPlacement): THREE.BufferGeometry | null { return this.caverns?.mouthRock(c) ?? null }
  private readonly lampCaves = new LampCaves(this)

  /** See Terrain.lampIce. A slab afloat is ice with an edge all round it (#1019). */
  lampIce(x: number, y: number, z: number, reach: number): LampIce | null {
    const slab = this.iceTop > -Infinity ? activeFloes()?.lampIce(x, y, z) : null
    return slab ?? this.lampIces.find(x, y, z, reach)
  }
  private readonly lampIces = new LampIces(this)

  /** See Terrain.viewHeightAt: over a cavern, a lens above the hill's surface stays above it. */
  viewHeightAt(x: number, z: number, y: number): number {
    const filter = !flashSwitches.cameraCaves0
    const ground = filter ? supportBelowAt(this.data, x, y, z, this.heightAt(x, z), true).y : this.supportBelow(x, y, z)
    const caverns = this.data.caverns
    if (!caverns || caverns.length === 0) return ground
    const size = this.data.size
    const cx = wrapCoord(x, size), cz = wrapCoord(z, size)
    // The general inset roof query (terrainInsets.ts): inside, the lens is metres under the roof's
    // rock, so only a lens at the surface takes it.
    const roof = insetRoofAt(this.data, cx, cz, filter ? ground : undefined)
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

  /** See Terrain.isInsideEnclosureAt: caverns of every kind (#724). */
  isInsideEnclosureAt(x: number, y: number, z: number): boolean {
    return insideEnclosureAt(this.data, x, y, z)
  }

  /** See Terrain.groundAt: a cave's floor is rock, whatever the hill over it is (#724). */
  groundAt(x: number, y: number, z: number): SurfaceKind {
    if (insideEnclosureAt(this.data, x, y, z)) {
      if (waterSeaFrozen.value && Math.abs(y - this.inlandIceHeightAt(x, z)) < 0.1) return 'ice'
      return 'rock'
    }
    // On an ice floe (#1019) the wheel is on ice, not on the seabed far below it.
    if (this.iceTop > -Infinity && activeFloes()?.under(x, y, z)) return 'ice'
    return this.surfaceAt(x, z, y)
  }

  /** Tyre grip on a slab adrift as a share of level slab grip, 0 where there is none (#1019, Floes.gripOn). */
  slabGripAt(x: number, y: number, z: number): number {
    if (!(this.iceTop > -Infinity)) return 0
    return activeFloes()?.gripOn(x, y, z) ?? 0
  }

  /** True when (x, y, z) sits on the fixed sea-ice sheet rather than land terrain (#1277). */
  isSeaIceAt(x: number, z: number, y?: number): boolean {
    if (!(this.iceTop > -Infinity)) return false
    if (!Number.isFinite(x) || !Number.isFinite(z)) return false
    if (y !== undefined && insideEnclosureAt(this.data, x, y, z)) return false
    const top = this.iceTopHere(x, z)
    if (!(top > -Infinity)) return false
    if (!this.onSheet(top, y)) return false
    if (y !== undefined && Number.isFinite(y) && Math.abs(y - top) > 1.5) return false
    const size = this.data.size, half = size * 0.5
    const wx = x >= -half && x < half ? x : wrapCoord(x, size)
    const wz = z >= -half && z < half ? z : wrapCoord(z, size)
    return this.sampleHeightWrapped(wx, wz) < top && this.inlandIceHeightAt(wx, wz) <= top
  }

  setBurrows(sites: readonly { x: number; z: number; radius: number }[]): void { this.cover.setBurrows(sites) }

  updateGroundPatch(x: number, z: number, radius: number, out: GroundPatch): boolean {
    return updateGroundPatch(this.clip?.field, this.data.cell, x, z, radius, out)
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
  icePlace(vehicle: Vehicle): IcePlace | null { return this.iceTop > -Infinity ? activeFloes()?.placeOf(vehicle) ?? null : null }
  icePose(place: IcePlace, room = false): IcePose | null { return this.iceTop > -Infinity ? activeFloes()?.poseOfPlace(place, room) ?? null : null }
  iceSince(p: Vec3, q: Quat, t: number): IcePose | null { return this.iceTop > -Infinity ? activeFloes()?.poseSince(p, q, t) ?? null : null }
  iceSeat(who: number, pose: IcePose, rest: number, t: number, last?: IceSeat | null): IceSeat | null { return this.iceTop > -Infinity ? activeFloes()?.seatOf(who, pose, rest, t, last) ?? null : null }
  iceShown(seat: IceSeat, pose: IcePose, carried: number): IcePose | null { return this.iceTop > -Infinity ? activeFloes()?.poseShown(seat, pose, carried) ?? null : null }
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

  // A crossing can time out after the ground changes but before its bases replace the old ones.
  private oldRails = false
  railsNear(x: number, z: number, radius: number): readonly RailLine[] {
    if (this.oldRails) return NO_RAILS
    return this.spaceBases?.railsNear(x, z, radius) ?? NO_RAILS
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
      ? alpineIceWaveScale(alpineIceLine(this.data, waterSeaFrozen.value), rest)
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
      ? alpineIceWaveScale(alpineIceLine(this.data, waterSeaFrozen.value), this.restSurface)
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
    // Breaks are picked over the whole sea: they stay where the made world has them (madeGround.ts), so a stroke need not look again.
    const world = data.made ?? data
    if (world !== this.surfBreaksOf || sea !== this.surfBreaksSea) this.activeSurfBreaks = placeSurfBreaks(world, sea)
    this.surfBreaksOf = world
    this.surfBreaksSea = sea
    setActiveSurfBreaks(this.activeSurfBreaks, data.size)
  }

  private activeSurfBreaks: SurfBreak[] = []
  private surfBreaksSea = 0
  private surfBreaksOf?: TerrainData
  private readonly liquidSlopeScratch = { sx: 0, sz: 0 }
  visitLensWater(visit: (mesh: THREE.Mesh, iceLine: number) => void): void {
    this.volcanics.visitLensWater(visit)
  }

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
  /** 0 = dry (null), 1 = sea, 2 = inland, 3 = cave spring. */
  private liquidCacheCode = new Int8Array(8)
  private liquidCacheCount = 0
  private liquidCacheHead = 0
  private liquidCacheSea = Number.NaN
  private liquidCacheVer = -1
  private liquidCacheRibbon = -1
  private liquidCacheKind = -1
  private liquidCacheFrozen = false
  private liquidCacheSeated = false
  private readonly bodies = {
    sea: { kind: 'sea', liquid: 'water', frozen: false } as LiquidBody,
    inland: { kind: 'inland', liquid: 'water', frozen: false } as LiquidBody,
    spring: { kind: 'inland', liquid: 'water', frozen: false, still: true } as LiquidBody,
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
      const pad = r.width * 0.5 + 0.05 + (this.data.settings.kind === KIND_VOLCANIC && !r.glassLips?.length ? 0 : RIVER_WIDEN)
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
      const mp = caverns[i].magmaPool ?? caverns[i].mineralPool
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
      && seated === this.liquidCacheSeated && this.liquidCacheRibbon === riverSurfaceRevision
    ) return
    this.liquidCacheSea = sea
    this.liquidCacheVer = this.version
    this.liquidCacheRibbon = riverSurfaceRevision
    this.liquidCacheKind = seaKind
    this.liquidCacheFrozen = seaFrozen
    this.liquidCacheSeated = seated
    this.liquidCacheCount = 0
    this.liquidCacheHead = 0
    this.bodies.sea.liquid = seaKind === 0 ? 'lava' : 'water'
    this.bodies.sea.frozen = seaFrozen
    this.bodies.inland.liquid = resolveBiomeContext({ settings: this.data.settings, sea, seaKind }).hasMoltenInland ? 'lava' : 'water'
    this.bodies.inland.frozen = seaFrozen && this.bodies.inland.liquid === 'water'
    this.ensureInlandBounds()
  }

  private liquidBodyFor(code: number, x: number, z: number): LiquidBody | null {
    if (code === 0) return null
    if (code === 3 && !this.bodies.inland.frozen) return this.bodies.spring
    if (code === 3 || this.inlandIceHeightAt(x, z) > this.restGround) {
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
    let ground = this.sampleHeightWrapped(wx, wz)
    let spring = false
    // Seated rivers (previewParams.ts riverSeating) stand no deeper than a river over the ground.
    let surface = this.hasInland && wx >= this.inlandMinX && wx <= this.inlandMaxX && wz >= this.inlandMinZ && wz <= this.inlandMaxZ
      ? lavaSurfaceAt(this.data.lava, wx, wz, sea, this.waterRivers(sea), seated ? ground : undefined)
      : sea
    if (this.hasInland && this.data.caves?.length) {
      surface = springCavePoolSurfaceAt(this.data.caves, wx, wz, surface)
    }
    if (this.hasInland && this.data.caverns?.length) {
      const c = cavernPoolAt(this.data.caverns, wx, wz, surface)
      // The surface sampler sees the mountain roof above a real opening.
      // Sample the driven bed here, leaving the exterior height intact.
      if (c?.magmaPool) surface = c.magmaPool.surface
      else if (c?.mineralPool) {
        const s = (wx - c.x) * c.dirX + (wz - c.z) * c.dirZ
        ground = springBed(c, wx, wz, floorAt(c, s) + FLOOR_LIFT)
        surface = c.mineralPool.surface
        spring = true
      }
    }
    this.restSurface = surface
    this.restGround = ground
    const code = surface <= ground ? 0 : spring ? 3 : surface > sea ? 2 : 1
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
    return this.exposedLevelAt(x, z, riverStripAt)
  }

  private exposedLevelAt(x: number, z: number, readStrip: typeof riverStripAt): number {
    const level = this.restLevelAt(x, z, undefined, readStrip)
    return this.iceTop > -Infinity && Math.abs(level - this.iceTop) < 0.05 && this.iceTopHere(x, z) === this.iceTop ? -Infinity : level
  }

  private restLevelAt(x: number, z: number, cellGround?: number, readStrip = riverProfileAt): number {
    // The sampled river can extend past the last ribbon triangle at a bank.
    // Never let bots or rain effects find liquid in that margin.
    if (waterSeaFrozen.value && this.data.settings.kind !== KIND_VOLCANIC) {
      const sea = this.seaHere()
      return this.waterBelowIce(x, z, cellGround, readStrip) > sea ? -Infinity : sea
    }
    const ice = this.inlandIceHeightAt(x, z)
    if (ice > -Infinity && ice > this.sampler.heightAt(x, z)) return -Infinity
    return this.waterBelowIce(x, z, cellGround, readStrip)
  }

  private waterBelowIce(x: number, z: number, cellGround?: number, readStrip = riverProfileAt): number {
    const sea = this.seaHere()
    const seaKind = worldSeaKind.value as number
    const seaFrozen = waterSeaFrozen.value
    const seated = Boolean(this.data.settings.riverSeating) && !this.data.settings.waterwaysV2
    // Only live queries share the vehicle cache. Plans must agree before,
    // during and after the renderer replaces the ribbon.
    if (readStrip === riverStripAt) {
      this.syncLiquidCacheState(sea, seaKind, seaFrozen, seated)
      for (let i = 0; i < this.liquidCacheCount; i++) {
        if (this.liquidCacheX[i] === x && this.liquidCacheZ[i] === z) return this.liquidCacheSurf[i]
      }
    } else this.ensureInlandBounds()
    const size = this.data.size, half = size * 0.5
    const wx = x >= -half && x < half ? x : wrapCoord(x, size)
    const wz = z >= -half && z < half ? z : wrapCoord(z, size)
    if (!this.hasInland || wx < this.inlandMinX || wx > this.inlandMaxX || wz < this.inlandMinZ || wz > this.inlandMaxZ) {
      return sea
    }
    const rivers = this.waterRivers(sea)
    // Reuse the ground sample if the caller already has it.
    const sampled = wx === x && wz === z ? cellGround : undefined
    const ground = seated ? this.sampleHeightWrapped(wx, wz, sampled) : undefined
    let surface = lavaSurfaceAt(this.data.lava, wx, wz, sea, rivers, ground, readStrip)
    if (this.data.caves?.length) surface = springCavePoolSurfaceAt(this.data.caves, wx, wz, surface)
    if (this.data.caverns?.length) {
      const c = cavernPoolAt(this.data.caverns, wx, wz, surface)
      surface = c?.magmaPool?.surface ?? c?.mineralPool?.surface ?? surface
    }
    return surface
  }

  private groundIn(world: TerrainData): HeightSampler {
    return world === this.data.made ? madeGround(this.sampler) : this.sampler
  }
  private madeRivers: { world: TerrainData; sea: number; lines: ReturnType<typeof waterRiverLines> } | null = null

  /**
   * The liquid at rest in the standing world or in the one it was made as: what plantings are laid by (madeGround.ts). No waves, so
   * every player gets the same. Whoever has lived on since before the last stroke asks about the ground of that time: that is the standing one.
   */
  private readonly waterIn: WaterIn = (x, z, world) => {
    if (world !== this.data.made) return this.restLevelAt(x, z)
    const level = this.madeWaterBelowIce(x, z, world), sea = this.seaHere()
    // Inland water is ground on a frozen world (#1450), as in restLevelAt: otherwise a first stroke lays its plants by other water.
    return level > sea && waterSeaFrozen.value && world.settings.kind !== KIND_VOLCANIC ? -Infinity : level
  }

  private madeWaterBelowIce(x: number, z: number, world: TerrainData): number {
    const sea = this.seaHere(), ground = this.groundIn(world), wx = wrapCoord(x, world.size), wz = wrapCoord(z, world.size)
    let rivers = this.madeRivers
    if (rivers?.world !== world || rivers.sea !== sea) rivers = this.madeRivers = { world, sea, lines: waterRiverLines(world, ground, sea) }
    const seated = Boolean(world.settings.riverSeating) && !world.settings.waterwaysV2
    let surface = lavaSurfaceAt(world.lava, wx, wz, sea, rivers.lines, seated ? ground.heightAt(wx, wz) : undefined, riverProfileAt)
    if (world.caves?.length) surface = springCavePoolSurfaceAt(world.caves, wx, wz, surface)
    if (world.caverns?.length) {
      const c = cavernPoolAt(world.caverns, wx, wz, surface)
      surface = c?.magmaPool?.surface ?? c?.mineralPool?.surface ?? surface
    }
    return surface
  }

  /** The same below any ice: a mushroom needs soil above the water a frozen lake hides. */
  private readonly belowIceIn: WaterIn = (x, z, world) => world === this.data.made ? this.madeWaterBelowIce(x, z, world) : this.waterBelowIce(x, z)

  /** The same where a frozen sea counts as ground to stand on. */
  private readonly dryLineIn: WaterIn = (x, z, world) => {
    const level = this.waterIn(x, z, world)
    return waterSeaFrozen.value && level <= this.seaHere() ? -Infinity : level
  }

  private readonly plantWaterAt = (x: number, z: number): number => this.openWaterIn(x, z, this.data)

  /** The same for what lives only in open water: no level at all under lava or ice. */
  private readonly openWaterIn: WaterIn = (x, z, world) => {
    const level = this.waterIn(x, z, world)
    if (level <= this.groundIn(world).heightAt(x, z)) return level
    const shut = level > this.seaHere() ? world.settings.kind === KIND_VOLCANIC : (worldSeaKind.value as number) === 0 || waterSeaFrozen.value
    return shut ? NaN : level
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

  private pictureAt(sea: number) {
    const version = this.mapVersion, kind = worldSeaKind.value, frozen = this.iceTop > -Infinity
    const { key: leads, tops, plan } = this.leads
    // The lead grid is in the plan's coordinates. Its live vertical lift cancels the ice's motion.
    const open = tops ? (x: number, z: number) => iceTopAt(this.data, tops, x, z) < plan.sea - LEAD_WATER_EPS : undefined
    const water = { sea, lava: kind === 0, frozen, snow: this.snowHeight(), open }
    return { version, kind, frozen, leads, water, key: `${version}:${sea}:${kind}:${frozen}:${leads}` }
  }
  private picture?: ReturnType<ProceduralTerrain['pictureAt']>
  private pendingMap?: { sea: number; leads: string; steps: Generator<void, Uint32Array> }
  private mapGrid?: Uint32Array
  private filteredMap?: { layers: MapSurface; grid: Uint32Array }

  /** Neither the map readers nor a single pixel can advance the glide or fire its listeners. */
  mapPictureKey(): string {
    const p = this.picture
    const newWorld = !p || p.version !== this.mapVersion
    if (newWorld || p.kind !== worldSeaKind.value || p.frozen !== (this.iceTop > -Infinity)
      || (p.leads !== this.leads.key && this.leads.plan.sea === p.water.sea)) {
      this.picture = this.pictureAt(newWorld ? this.seaHere() : p.water.sea)
      this.pendingMap = this.mapGrid = this.filteredMap = undefined
    }
    return this.picture!.key
  }

  /** Keep the previous picture visible until all 256 rows of its replacement are ready. */
  private stepMapColours(): void {
    if (!this.picture) return
    this.mapPictureKey()
    const p = this.picture
    if (p.water.sea === worldLavaAltitude.value || isLandlocked(this.data.settings) || !seaSettled()) {
      this.pendingMap = undefined
      return
    }
    const sea = seaLevel()
    // The physics step replans frozen leads on settlement. Wait for that same coastline.
    if (p.frozen && this.leads.plan.sea !== sea) return
    const start = performance.now()
    if (this.pendingMap?.sea !== sea || this.pendingMap.leads !== this.leads.key) {
      const { water, leads } = this.pictureAt(sea)
      this.pendingMap = { sea, leads, steps: mapColourSteps(this.data, this.sampler, water, this.waterRivers(sea)) }
    }
    do {
      const row = this.pendingMap.steps.next()
      if (row.done) {
        this.picture = this.pictureAt(sea)
        this.mapGrid = row.value
        this.pendingMap = this.filteredMap = undefined
        return
      }
    } while (performance.now() - start < 3)
  }

  /** The sky and the default minimap share a grid. A custom palette cannot evict it. */
  mapColourAt(x: number, z: number, layers?: MapSurface): number {
    this.mapPictureKey()
    const { water } = this.picture!
    if (layers && this.filteredMap?.layers !== layers) {
      this.filteredMap = { layers, grid: bakeMapColours(this.data, this.sampler, water, this.waterRivers(water.sea), layers) }
    }
    const grid = layers ? this.filteredMap!.grid
      : this.mapGrid ??= bakeMapColours(this.data, this.sampler, water, this.waterRivers(water.sea))
    const n = MAP_GRID, size = this.data.size, half = size * 0.5, invSize = 1 / size
    const wx = x >= -half && x < half ? x : wrapCoord(x, size)
    const wz = z >= -half && z < half ? z : wrapCoord(z, size)
    const ix = Math.min(n - 1, Math.floor((wx * invSize + 0.5) * n)), iz = Math.min(n - 1, Math.floor((wz * invSize + 0.5) * n))
    return grid[iz * n + ix]
  }
  /** The version whose ground the maps still show, while a reshape is under way; -1 when they are up to date. */
  private mapHold = -1
  private get mapVersion(): number { return this.mapHold < 0 ? this.version : this.mapHold }

  /** The map's first picture, before anybody asks for it. A reader who could not wait has made it already. */
  private *mapAheadSteps(): Generator<SliceStep, void> {
    const key = this.mapPictureKey()
    if (this.mapGrid) return
    const { water } = this.picture!
    const grid = yield* mapColourSteps(this.data, this.sampler, water, this.waterRivers(water.sea))
    if (key === this.mapPictureKey()) this.mapGrid ??= grid
  }
  private mapColourKeyVer = -1
  private mapColourKeySea = Number.NaN
  private mapColourKeyKind = -1
  private mapColourKeyIce = Number.NaN
  private mapColourKeyStr = ''
  private mapColourKeyLeads = ''
  /** Keep the live sea and ice levels here so deep-water animals clear as the sea moves. */
  mapColourKey(): string {
    const sea = seaLevel(), kind = worldSeaKind.value as number, ice = this.iceTop, version = this.mapVersion
    // Only keep the old world's key until the next ground arrives. A brush stroke can run while the sea moves.
    const awaited = (this.staged || this.spreadsSlowWork) && this.groundPending && version === this.mapColourKeyVer
    if (!awaited && (
      version !== this.mapColourKeyVer || sea !== this.mapColourKeySea
      || kind !== this.mapColourKeyKind || ice !== this.mapColourKeyIce || this.leads.key !== this.mapColourKeyLeads
    )) {
      this.mapColourKeyVer = version; this.mapColourKeySea = sea
      this.mapColourKeyKind = kind; this.mapColourKeyIce = ice; this.mapColourKeyLeads = this.leads.key
      this.mapColourKeyStr = `${version}:${sea}:${kind}:${ice}:${this.leads.key}`
    }
    return this.mapColourKeyStr
  }
  /** Velocity of the water or lava at (x, z), m/s: rivers flow, the sea, lake and pools do not. */
  liquidFlowAt(x: number, z: number, out: { x: number; z: number }): { x: number; z: number } {
    if (waterSeaFrozen.value && this.data.settings.kind !== KIND_VOLCANIC) {
      out.x = out.z = 0
      return out
    }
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
    const sea = this.seaHere()
    const iceLine = Math.fround(alpineIceLine(this.data, waterSeaFrozen.value))
    let bestD2 = 9025 // 95^2
    const size = this.data.size, half = size * 0.5
    const px = p.x, py = p.y, pz = p.z
    for (let ri = 0; ri < rivers.length; ri++) {
      const r = rivers[ri], drops = r.drops, pts = r.points
      for (let di = 0; di < drops.length; di++) {
        const drop = drops[di]
        // Only exposed liquid waterfall reaches emit liquid waterfall audio (#1296 P1).
        if (riverDropExposure(r, drop, sea, iceLine, false, 1) !== 'liquid') continue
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

  /** True when the current world actually carries molten lava (never Moon or Mars on shape 0, #1296 P1). */
  hasLava(): boolean {
    return worldHasMoltenLava(resolveBiomeContext({
      settings: this.data.settings,
      layout: this.data.layout,
      sea: this.seaHere(),
      seaKind: worldSeaKind.value as number,
    }))
  }

  ddgiSpaceBases() {
    return this.spaceBases.ddgiProxies()
  }

  ddgiLook(): number {
    return this.data.settings.look
  }

  ddgiLavaSea(): boolean {
    return (worldSeaKind.value as number) === 0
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
    return { position: new THREE.Vector3(s.x, s.y, s.z), get heading() { return s.heading } }
  }

  canyonStart() {
    const start = this.data.riftStart
    if (!start || this.data.shaped || this.data.built?.length) return
    const { x, y, z, heading, beside } = start
    return { position: new THREE.Vector3(x, y, z), heading, beside }
  }

  arrivalPlaces() { return arrivalPlacesOf(this.sampler) }

  canyonPortraitYaw(x: number, z: number) { return riftPortraitYaw(this.sampler, x, z) }

  spawnPoint(index: number): SpawnPoint {
    const s = spawnPointAt(this.sampler, index)
    return { position: new THREE.Vector3(s.x, s.y, s.z), heading: s.heading }
  }

  /** A link can resolve before the cover has finished building the meshes.
   * Use the same site selection in that case and on the fast arrival path. */
  private runwayStart(animal: string, others?: readonly { x: number; z: number }[]): MeetStart | undefined {
    const site = this.spaceBases?.lunarSite ?? (this.sampler && periluneSite(this.sampler))
    if (!site) return
    const line = animal.split('-')[1]
    const jump = jumps[['low', 'medium', 'steep'].indexOf(line)]
    const entry = line === 'bank' ? loopRows().at(-1)! : loopRows()[0]
    const x = site.x + (jump?.x ?? entry.centre[0])
    const z = site.z + (jump?.start ?? (line === 'bank' ? -194 : entry.centre[2] + 8))
    const position = new THREE.Vector3(x, site.y + 1.15, z)
    if (others?.some(p => Math.hypot(wrapDelta(x, p.x, this.wrapSize), wrapDelta(z, p.z, this.wrapSize)) < 8)) return
    return { position, deckY: site.y, heading: 0, look: 0, animal: { x: site.x, y: site.y, z: site.z },
      home: site.x, hour: 10, beside: [], note: 'Perilune ' + (line ?? 'loop') }
  }

  /** A start beside a Yeti or a polar bear, for `?meet=` (creatures/meet.ts). They are met where they are; nothing is moved. */
  meetStart(animal: string, aspect?: number, others?: readonly { x: number; y: number; z: number }[], slot?: number, mine?: { x: number; z: number }): MeetReply | undefined {
    if (animal.startsWith('perilune')) return this.runwayStart(animal, others)
    this.fireRefresh?.now()
    return meetReply(animal, (t, name = animal) => this.whereabouts(name, t), dayNow(), this.meetGround(), aspect, others, slot, mine)
  }

  /** The same, a view at a time: for a look that no frame waits for. One that the land changes under begins again on the new. */
  *meetSteps(animal: string, aspect?: number, others?: readonly { x: number; y: number; z: number }[], slot?: number, mine?: { x: number; z: number }, soFar?: (one: MeetSoFar) => void): Generator<SliceStep, MeetReply | undefined> {
    if (animal.startsWith('perilune')) return this.runwayStart(animal, others)
    for (;;) {
      // Fire's animals can be planned anew a piece at a time. Meanwhile there are none to ask, and a link would end at the pad.
      if (this.fireRefresh) yield* this.fireRefresh.steps()
      const { data } = this, reply = yield* meetSteps(animal, (t, name = animal) => this.whereabouts(name, t), dayNow(), this.meetGround(), aspect, others, slot, mine,
        // A place on land that has changed since is none.
        soFar && (one => soFar({ home: one.home, hour: one.hour, wanders: one.wanders, get found() { return one.found }, start: () => data === this.data ? one.start() : undefined })))
      if (data === this.data) return reply
    }
  }

  meetPlain(animal: string, aspect?: number, others?: readonly { x: number; y: number; z: number }[], slot?: number): MeetStart | undefined {
    if (animal.startsWith('perilune')) return this.runwayStart(animal, others)
    this.fireRefresh?.now()
    return meetPlain(animal, (t, name = animal) => this.whereabouts(name, t), dayNow(), this.meetGround(), aspect, others, slot)
  }
  meetAsked = 0

  /** Where one of them is now, by the plan that draws it, or as it is drawn where that can differ: for a link's lens that goes with it. */
  meetWhere(animal: string): { x: number; y: number; z: number } | undefined {
    const now = this.whereabouts(animal, dayNow()), at = now?.drawnAt === undefined ? now : this.whereabouts(animal, now.drawnAt), drawn = at?.drawn?.()
    return at && drawn ? { ...at, ...drawn } : at
  }
  /** The deep sea's animals are none of the land's cast: they answer for themselves. */
  private whereabouts(animal: string, t: number): Whereabouts | undefined { return this.fauna?.whereabouts?.(animal, t) ?? activeAbyssalFauna?.whereabouts(animal, t) }

  /**
   * False where anything solid this terrain keeps a list of stands within `r` of the place: what the animals plan round, every
   * colliding stem at the girth of its collider, and the piers of arches, caves and buildings. A start clear by the animals'
   * list alone stood inside the flared foot of a Glacial ice tree, and the buggy was thrown out of it (24 December 2026).
   * The planters that are not in `data.trees` are asked where their colliders come from (`plantedSolids.ts`): a friend who joined
   * somebody at Fire's tortoises could be seated against a tree (25 December 2026).
   */
  meetClear(x: number, z: number, r: number, rayY?: number): boolean {
    if (this.faunaClear?.(x, z, r) === false || plantedSolidWithin(x, z, r) || this.grottos.solidWithin(x, z, r) || this.seabed.kelpWithin(x, z, r)) return false
    const size = this.wrapSize
    // Only sight lines may pass above the deck. Its wall still blocks them.
    // The nearby grid returns wrapped float32 copies of the static discs.
    const slabs = rayY === undefined ? undefined : slabObstacles(this.data)
    const within = (ox: number, oz: number, radius: number) =>
      Math.hypot(size ? wrapDelta(x, ox, size) : ox - x, size ? wrapDelta(z, oz, size) : oz - z) < r + radius &&
      !slabs?.some(o => o.deck && o.topY + .04 < rayY! &&
        (o.x === ox && o.z === oz && o.radius === radius ||
          Math.fround(o.radius) === radius && Math.abs(wrapDelta(Math.fround(o.x), ox, size)) < 1e-6 &&
          Math.abs(wrapDelta(Math.fround(o.z), oz, size)) < 1e-6))
    let open = true
    const visit = (ox: number, oz: number, radius: number) => { if (open && within(ox, oz, radius)) open = false }
    this.forEachSolidObstacleNear(x, z, r, visit)
    if (open) this.groundObstacleGrid().forEachNear(x, z, r, visit)
    return open
  }
  /**
   * A link's search asks `meetClear` eighty thousand times beside the black bears. Going through Alpine's whole list of rocks for
   * each was more than half of a search that held the entry cover for twelve seconds on a phone (#1065).
   */
  private groundObstacleGrid(): SolidObstacleGrid {
    const of = this.staticObstacles()
    if (this.groundObstacles?.of !== of) {
      const all = of.filter(o => !o.airOnly), list = (pick: (o: TerrainStaticObstacle) => number) => Float32Array.from(all, pick)
      this.groundObstacles = { of, grid: new SolidObstacleGrid(this.data.size, list(o => o.x), list(o => o.z), list(o => o.radius), all.length) }
    }
    return this.groundObstacles!.grid
  }

  /** What a link's start asks of this world: its own answers, nothing kept. */
  private meetGround(): MeetGround {
    const up = new THREE.Vector3()
    const rawVis = params.get('water.underVisibility')?.value
    // One search asks about the same few animals over and over.
    const boughs = new Map<string, ReturnType<Trees['boughsNear']>>()
    return {
      boughs: (x, z) => {
        const key = `${x},${z}`
        if (!boughs.has(key)) boughs.set(key, this.trees?.boughsNear(x, z))
        return boughs.get(key)
      },
      heightAt: (x, z) => { this.meetAsked++; return this.heightAt(x, z) },
      liquidHeightAt: (x, z) => { this.meetAsked++; return this.exposedLevelAt(x, z, riverProfileAt) },
      lavaAt: (x, z) => this.liquidKindAt(x, z) === 'lava', upAt: (x, z) => this.normalAt(x, z, up).y,
      clear: (x, z, r, rayY) => { this.meetAsked++; return this.meetClear(x, z, r, rayY) }, size: this.wrapSize, sunAt: (x, z) => sunWhere(x, z, this.wrapSize),
      ...(typeof rawVis === 'number' && Number.isFinite(rawVis) ? { waterVisibility: rawVis } : {}),
    }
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
  /** The same, found in play for a sea that has moved. `worldArchSearch` counts those searches: a newer one ends the older. */
  private worldArchMoved?: { key: string; site: ArchSite }
  private worldArchSearch = 0
  private static worldArchKey(recipe: string, seed: number, settings: TerrainSettings, sea: ArchSea, work = handWork(settings)): string {
    return terrainKey(seed, settings, { ...work, arch: { recipe, sea } })
  }
  /**
   * Hand over the place the far view's worker found for the arch of a world about to be entered, so
   * the rebuild need not search again in the step that swaps the ground (up to 0.2 s, on Ice). It is
   * used only for that very world: with any other setting or sea the rebuild searches for itself.
   */
  offerWorldArch(recipe: string, seed: number, settings: TerrainSettings, sea: ArchSea, site: ArchSite): void {
    this.worldArchFound = { key: ProceduralTerrain.worldArchKey(recipe, seed, settings, sea, NO_HAND_WORK), site }
  }
  /** The ground the space bases were last built on. */
  private basesVersion = -1
  /**
   * True while the ground that stands, with its bases, and all that has been set since it was made, is the
   * world last offered: the one in the far view. Never on a frozen sea with open leads. The view has that ice
   * whole, and a driver let go behind it would drive into water they cannot see.
   */
  get worldArchAsOffered(): boolean {
    const found = this.worldArchFound, sea = archSeaNow()
    const is = (seed: number, settings: TerrainSettings): boolean =>
      found?.key === ProceduralTerrain.worldArchKey(recipeIdForLook(Math.round(settings.look)) ?? 'volcanic', seed, settings, sea)
    return !this.pending && !this.data.shaped && !this.leads.tops && this.basesVersion === this.version && !realHoleTrial() && is(this.data.seed, this.data.settings) && is(this.seed, currentTerrainSettings())
  }

  /**
   * Where the arch belongs on this ground. A pure function of the generated ground, the recipe, the
   * seed and the room's sea setting, so every client finds the same site.
   */
  private findWorldArch(sea: ArchSea): ArchSite {
    return this.worldArchKnown(sea) ?? archSite(this.worldArchGround(sea), this.worldArchRecipe(), this.data.seed)
  }
  private worldArchRecipe(data = this.data): string { return recipeIdForLook(Math.round(data.settings.look)) ?? 'volcanic' }
  /** The place already found under everything the search reads: by the far view's worker, or while the sea moved in play. */
  private worldArchKnown(sea: ArchSea, data = this.data): ArchSite | undefined {
    // A trial of other cave openings changes the ground under the same settings.
    if (realHoleTrial()) return undefined
    const key = ProceduralTerrain.worldArchKey(this.worldArchRecipe(data), data.seed, data.settings, sea)
    return [this.worldArchFound, this.worldArchMoved].find(found => found?.key === key)?.site
  }
  private worldArchGround(sea: ArchSea): ArchGround {
    return archGroundOf(this.data, sea)
  }

  /**
   * The sea has come to rest at another level, frozen or thawed. Where the arch would now stand
   * somewhere else, rebuild the world with it there: a player who joins later finds it there, and
   * two players in one world must drive at one arch. The place is looked for a little a frame: whoever is
   * driving meanwhile must not feel a host's hand on the sea.
   */
  private async reseatWorldArch(): Promise<void> {
    // A rebuild on its way seats the arch by the sea it finds.
    const settled = (): boolean => this.worldArchSite() !== null && !this.disposed && !this.pending && !this.replacing && this.building === 0
    if (!settled()) return
    const sea = archSeaNow(), was = this.worldArchSea
    if (was && was.level === sea.level && was.frozen === sea.frozen) return
    this.worldArchSea = sea
    // The generator has the original ground and knows which edits the new site must hold back.
    if (this.data.shaped) { this.reshape(); return }
    const { data } = this, search = ++this.worldArchSearch, over = (): boolean => search !== this.worldArchSearch || data !== this.data || !settled()
    let site = this.worldArchKnown(sea)
    if (!site) {
      try {
        const steps = archSiteSteps(this.worldArchGround(sea), this.worldArchRecipe(), data.seed)
        const job = function* (): Generator<void> {
          for (;;) {
            // The sea has moved again, or this ground is on its way out.
            if (over()) return
            const step = steps.next()
            if (step.done) { site = step.value.site; return }
            yield
          }
        }
        await runSliced(job(), 3)
      } catch (error) {
        console.warn('World arch: the look for its place in this sea failed', error)
        // The next time the sea comes to rest it is looked for again.
        if (search === this.worldArchSearch) this.worldArchSea = was
      }
      if (over() || !site) return
      // For the rebuild, which would look for it again in one piece.
      if (!realHoleTrial()) this.worldArchMoved = { key: ProceduralTerrain.worldArchKey(this.worldArchRecipe(), data.seed, data.settings, sea), site }
    }
    const stands = this.worldArchSite()!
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
    if (this.data.settings.look === 0 && (this.data.trees.length || this.data.treePlan)) { this.data.trees = new Float32Array(0); delete this.data.treePlan }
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
    if (!worldArch.value) return
    if (!data.worldArch || !this.worldArchSea) this.worldArchSea = archSeaNow()
    const site = data.worldArch ??= this.findWorldArch(this.worldArchSea)
    // A resident keeps the cleared world through a dig. A newcomer gets the original
    // forest from the worker. Give both the same standing trees before planning homes.
    if (data.made) {
      data.made.worldArch = site
      this.clearArchScenery(data.made, site)
    }
    this.clearArchScenery(data, site)
  }

  private clearArchScenery(data: TerrainData, site: ArchSite): void {
    // Fire lays glass before the site is known. Drop whole clusters and ramps from both
    // the mesh and solid plan. The far view already draws just the ground beneath, and the
    // site was chosen on it. A ramp could stand right in the doorway (seeds 24 and 36).
    const [x, , z] = site.pose.p
    const clear = (c: { x: number; z: number; radius: number }) =>
      !inArchClearing(site, wrapCoord(c.x - x, data.size), wrapCoord(c.z - z, data.size), c.radius)
    if (data.bladeClusters?.length) data.bladeClusters = data.bladeClusters.filter(clear)
    if (data.fireShelves?.length) data.fireShelves = data.fireShelves.filter(s => shelfDiscs(s).every(clear))
    if (data.archTreeRows) return
    const cleared = archForest(data, site, this.worldArchSea!)
    if (!cleared) return
    // Keep the full plan for placement and site searches, and the standing trees' old
    // row numbers for walks. The renderer already has its own slots for their looks.
    data.treePlan ??= data.trees
    data.archTreeRows = cleared.keep
    data.trees = cleared.trees
    if (cleared.slots) data.treeOriginalSlots = cleared.slots
  }

  private geographyCache: readonly GeographyPlace[] = []
  private geographyKey = ''
  geography(): readonly GeographyPlace[] {
    // The sea and inland ice line decide which peaks, lakes and drops are exposed; whole metres are enough.
    const wet = this.data.settings.dry <= 0
    const sea = wet ? this.seaHere() : -Infinity
    const iceLine = Math.fround(alpineIceLine(this.data, waterSeaFrozen.value))
    const key = `${this.version}:${Number.isFinite(sea) ? Math.round(sea) : 'dry'}:${worldSeaKind.value}:${Math.round(iceLine)}`
    if (key !== this.geographyKey) {
      this.geographyKey = key
      const ctx = resolveBiomeContext({ settings: this.data.settings, layout: this.data.layout, sea, seaKind: worldSeaKind.value as number, seaFrozen: waterSeaFrozen.value })
      const liquid = ctx.hasMoltenLava ? 'lava' : (wet && !ctx.marsOceans) || this.data.inlandLakes?.length ? 'water' : null
      this.geographyCache = geographyOf({ data: this.data, heightAt: (x, z) => this.sampler.heightAt(x, z), sea, liquid, seaFrozen: waterSeaFrozen.value })
    }
    return this.geographyCache
  }

  /**
   * The sky floor's centre stone among the landmarks (#1089). seabed/skyFloor/mount.ts finds the site and says so
   * here, so the stone, the map's mark and Search are one place. A new object only when it moves.
   */
  private skyFloorMark: TerrainLandmark | null = null
  setSkyFloor(at: { x: number; z: number } | null): void {
    const mark = this.skyFloorMark
    if (at ? mark?.x === at.x && mark.z === at.z : !mark) return
    this.skyFloorMark = at && { x: at.x, z: at.z, kind: 'skyfloor', color: LANDMARK_DEFAULT_COLORS.skyfloor }
  }

  gatheringSites(): GatheringSite[] {
    const sites: GatheringSite[] = []
    const { caverns, riftTraffic } = this.data
    const hearth = caverns?.find(c => c.yetiSanctuary)?.yetiSanctuary
    if (hearth) sites.push({ kind: 'hearth', x: hearth.hearthX, y: hearth.hearthY, z: hearth.hearthZ })
    if (riftTraffic) {
      const { town, port } = riftTraffic
      sites.push({ kind: 'town', x: town.x, y: town.y, z: town.z }, { kind: 'port', x: port.x, y: port.y, z: port.z })
    }
    const singer = singerPlace(this.data)
    const court = singer && chimeSites(this.data)[singer.site]
    if (court?.sanctuary) sites.push({ kind: 'choir', x: court.x, y: court.y, z: court.z })
    return sites
  }

  yetiHarp() { return this.fauna?.glacial?.plans.harp ?? null }

  landmarks(): readonly TerrainLandmark[] {
    const worldArchAt = this.worldArchSite()
    const site = this.fauna?.forest?.home
    const redwood = site?.hollow ?? site?.log
    const archesOn = Boolean(worldArches.value)
    const archsOn = Boolean(worldArchitecture.value)
    const sunkenSites = this.sunken.sites()
    const grottoSites = this.grottos.grottoSites()
    const built = this.spaceBases.built
    const sea = this.data.settings.dry <= 0 ? this.seaHere() : -Infinity
    const seaKey = Number.isFinite(sea) ? Math.round(sea * 10) : -Infinity
    const iceLine = Math.fround(alpineIceLine(this.data, waterSeaFrozen.value))
    if (
      this.version === this.landmarksVer
      && archesOn === this.landmarksArches
      && archsOn === this.landmarksArchs
      && sunkenSites === this.landmarksSunkenRef
      && grottoSites === this.landmarksGrottosRef
      && worldArchAt === this.landmarksWorldArch
      && this.skyFloorMark === this.landmarksSkyFloorRef
      && redwood === this.landmarksHomeRef
      && seaKey === this.landmarksSea
      && iceLine === this.landmarksIceLine
      && built === this.landmarksBuiltRef
    ) return this.landmarksCache
    const out: TerrainLandmark[] = []
    if (this.alienBase) out.push(this.alienBase.mark)
    if (this.data.riftTraffic && this.colonyReady) {
      const { x, z } = this.data.riftTraffic.town
      out.push({ x, z, kind: 'base', baseKind: 'spoketown', color: LANDMARK_DEFAULT_COLORS.base })
    }
    // Tier 1: Major Space Bases and Arabian Nights Desert Sanctuaries.
    if (this.data.spaceBases) {
      for (const sb of this.data.spaceBases) {
        const isSanctuary = (DESERT_SANCTUARY_IDS as readonly string[]).includes(sb.archetype)
        const kind = isSanctuary ? 'sanctuary' : 'base'
        out.push({ x: sb.x, z: sb.z, kind, color: LANDMARK_DEFAULT_COLORS[kind], ...(sb.plan && { base: baseMap(sb.plan, sb.yaw) }) })
      }
    }
    for (const { x, z, base } of builtPlaces(built, this.size)) out.push({ x, z, kind: 'base', built: true, base, color: BUILT_BASE_COLOR })
    // Tier 2: Major exploration landmarks (monument, arches, sunken wrecks, elder groves, caverns and sea caves).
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
    if (this.skyFloorMark) out.push(this.skyFloorMark)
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
    // Tier 3: Minor local features (only exposed unfrozen hot spring pools, #1296 P1; launch ramps & overlooks).
    const landmarkCtx = resolveBiomeContext({ settings: this.data.settings, layout: this.data.layout, sea, seaKind: worldSeaKind.value as number, seaFrozen: waterSeaFrozen.value })
    for (const p of this.data.lava.pools) {
      if (isHotSpringExposed(landmarkCtx, p)) out.push({ x: p.x, z: p.z, kind: 'spring', color: LANDMARK_DEFAULT_COLORS.spring })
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
    if (redwood) out.push({ x: redwood.x, z: redwood.z, kind: 'grove', redwoodHome: true })
    this.landmarksHomeRef = redwood
    this.landmarksCache = out
    this.landmarksVer = this.version
    this.landmarksArches = archesOn
    this.landmarksArchs = archsOn
    this.landmarksSunkenRef = sunkenSites
    this.landmarksGrottosRef = grottoSites
    this.landmarksWorldArch = worldArchAt
    this.landmarksSkyFloorRef = this.skyFloorMark
    this.landmarksSea = seaKey
    this.landmarksIceLine = iceLine
    this.landmarksBuiltRef = built
    return out
  }

  staticObstacles(): readonly TerrainStaticObstacle[] {
    const camp = this.fauna?.glacial?.campObstacles?.() ?? this.fauna?.forest?.house.obstacles
    const slabs = slabObstacles(this.data)
    const archesOn = Boolean(worldArches.value)
    const archsOn = Boolean(worldArchitecture.value)
    const marsRocksOn = this.marsRocks.active
    const marker = this.moonMarker.obstacles()
    const outcroppingsOn = this.outcroppings.active
    const chimeOn = Boolean(chimePlates.value)
    if (
      this.version === this.staticObstacleVer
      && chimeOn === this.staticObstacleChime
      && archesOn === this.staticObstacleArches
      && archsOn === this.staticObstacleArchs
      && marsRocksOn === this.staticObstacleMarsRocks
      && marker === this.staticObstacleMarker
      && camp === this.staticObstacleCamp
      && slabs === this.staticObstacleSlabs
      && outcroppingsOn === this.staticObstacleOutcroppings
    ) return this.staticObstacleCache
    // List the new ground before the render systems finish changing worlds.
    const obs: TerrainStaticObstacle[] = [...marker, ...obsidianObstacles(this.data.bladeClusters ?? [], this.data.fireShelves ?? [], this.data.lava?.rivers)]
    if (this.alienBase) obs.push(...this.alienBase.obstacles)
    if (camp) obs.push(...camp)
    const m = this.data.monument
    if (m) obs.push({ x: m.x, z: m.z, radius: m.radius + 2.5, topY: m.y + 45 })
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
    const list = (sb: SpaceBasePlacement, under?: (d: BaseDisc) => boolean) => {
      obs.push({ x: sb.x, z: sb.z, radius: sb.footprintRadius + 6, topY: spaceBaseTop(sb), airOnly: true })
      // Its parts, each at its own height, follow the whole: a flying bot that goes in among them reads these instead.
      for (const d of spaceBaseSolids(sb)) obs.push({ x: d.x, z: d.z, radius: d.r, topY: d.top, groundOnly: true, ...(under?.(d) ? { airOnly: true } : {}) })
      for (const d of spaceBaseOverhangs(sb)) obs.push({ x: d.x, z: d.z, radius: d.r, topY: d.top, airOnly: true, groundOnly: true })
    }
    for (const sb of this.data.spaceBases ?? []) list(sb)
    // A bridge somebody built high over a valley must not close the valley. What stands on the seabed is in nobody's way.
    for (const sb of this.playerBases) if (!sb.underSea) list(sb, d => this.drivenUnder(d))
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
    // The Chime's ash plates (issue 1095), so bots plan a route round the glass.
    if (chimeOn) obs.push(...chimeObstacles(this.data, 'route'))
    if (slabs) obs.push(...slabs)
    this.staticObstacleCache = obs
    this.staticObstacleVer = this.version
    this.staticObstacleChime = chimeOn
    this.staticObstacleArches = archesOn
    this.staticObstacleArchs = archsOn
    this.staticObstacleMarsRocks = marsRocksOn
    this.staticObstacleMarker = marker
    this.staticObstacleCamp = camp
    this.staticObstacleSlabs = slabs
    this.staticObstacleOutcroppings = outcroppingsOn
    return obs
  }

  forEachTreeSolidNear(x: number, z: number, reach: number, visit: (solid: Readonly<TreeSolid>) => void): void {
    forEachTreeSolidNear(this.data, Boolean(scenerySpringPhysics.value), x, z, reach, visit, this.trees.tops)
  }

  rocksNear(x: number, z: number, reach: number): readonly RockShell[] {
    const rocks = this.outcroppings?.rocksNear(x, z, reach) ?? []
    return this.obsidian ? [...rocks, ...this.obsidian.rocksNear(x, z, reach)] : rocks
  }

  forEachSolidObstacleNear(
    x: number,
    z: number,
    queryRadius: number,
    visit: (ox: number, oz: number, radius: number, core?: number) => void,
  ): void {
    const springs = Boolean(scenerySpringPhysics.value)
    const rocksOn = this.marsRocks.active
    const camp = this.fauna?.glacial?.campObstacles?.() ?? this.fauna?.forest?.house.obstacles
    const slabs = slabObstacles(this.data)
    const marker = this.moonMarker.obstacles()
    const outcroppingsOn = this.outcroppings.active
    const chimeOn = Boolean(chimePlates.value)
    if (
      !this.solidObstacleGrid
      || this.solidObstacleGridChime !== chimeOn
      || this.solidObstacleGridVer !== this.version
      || this.solidObstacleGridSprings !== springs
      || this.solidObstacleGridRocks !== rocksOn
      || this.solidObstacleGridMarker !== marker
      || this.solidObstacleGridCamp !== camp
      || this.solidObstacleGridSlabs !== slabs
      || this.solidObstacleGridOutcroppings !== outcroppingsOn
    ) {
      this.solidObstacleGrid = buildSolidObstacleGrid(
        this.data,
        springs,
        rocksOn ? this.marsRocks.obstacles() : undefined,
        this.alienBase ? [...marker, ...this.alienBase.obstacles] : marker,
        outcroppingsOn ? this.outcroppings.obstacles() : undefined,
        obsidianObstacles(this.data.bladeClusters ?? [], this.data.fireShelves ?? [], this.data.lava?.rivers),
        camp,
        chimeOn ? chimeObstacles(this.data, 'steer') : undefined,
        slabs,
      )
      this.solidObstacleGridChime = chimeOn
      this.solidObstacleGridVer = this.version
      this.solidObstacleGridSprings = springs
      this.solidObstacleGridRocks = rocksOn
      this.solidObstacleGridMarker = marker
      this.solidObstacleGridCamp = camp
      this.solidObstacleGridSlabs = slabs
      this.solidObstacleGridOutcroppings = outcroppingsOn
    }
    this.solidObstacleGrid.forEachNear(x, z, queryRadius, visit)
    // The planet's bases, then what players built (#542).
    const own = this.data.spaceBases?.length ?? 0, count = own + this.playerBases.length
    if (count > 0) {
      const size = this.data.size, half = size * 0.5
      for (let bi = 0; bi < count; bi++) {
        const built = bi >= own, sb = built ? this.playerBases[bi - own] : this.data.spaceBases![bi]
        if (built && sb.underSea) continue
        const outer = Math.max(sb.footprintRadius, sb.gradeRadius ?? 0) + 12 + queryRadius
        let bdx = sb.x - x
        if (bdx > half || bdx < -half) bdx = wrapDelta(x, sb.x, size)
        if (bdx > outer || bdx < -outer) continue
        let bdz = sb.z - z
        if (bdz > half || bdz < -half) bdz = wrapDelta(z, sb.z, size)
        if (bdz > outer || bdz < -outer) continue
        if (bdx * bdx + bdz * bdz > outer * outer) continue
        const parts = spaceBaseSteerSolids(sb)
        for (let pi = 0; pi < parts.length; pi++) {
          const d = parts[pi]
          const reach = queryRadius + d.r
          let dx = d.x - x
          if (dx > half || dx < -half) dx = wrapDelta(x, d.x, size)
          if (dx > reach || dx < -reach) continue
          let dz = d.z - z
          if (dz > half || dz < -half) dz = wrapDelta(z, d.z, size)
          if (dz > reach || dz < -reach) continue
          if (dx * dx + dz * dz <= reach * reach && !(built && this.drivenUnder(d))) visit(x + dx, z + dz, d.r)
        }
      }
    }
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
    this.grottos.setDrawDistance(wideDraw)
    this.biomeFlora.setDrawDistance(wideDraw)
    this.arches.setDrawDistance(objFar)
    this.caverns.setDrawDistance(objFar)
    this.marsRocks.setDrawDistance(wideDraw)
    this.moonMarker.setDrawDistance(objFar)
    if (this.alienBase) this.alienBase.drawDistance = objFar
    this.outcroppings.setDrawDistance(wideDraw)
    this.obsidian?.setDrawDistance(wideDraw)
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
    return waterLevelMapWanted(this.volcanics.flowsAreLava, this.hasWaterSea(), this.hasInland && !waterSeaFrozen.value)
  }

  private hasWaterSea(): boolean {
    return this.data.settings.dry <= 0 && !isLandlocked(this.data.settings) && worldSeaKind.value === 1 && !waterSeaFrozen.value
  }

  /**
   * The sea's level for the liquid lookups: a landlocked world (#762) and a dry one have none, so their
   * sea lies far below any ground or carve and no cell anywhere is sea. The Moon's deepest craters reach
   * under its own sea setting, and the lookups found water there that nobody could see (#1225).
   */
  private seaHere(): number {
    return this.data.settings.dry > 0 || isLandlocked(this.data.settings) ? NO_SEA : seaLevel()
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
        const surface = this.restLevelAt(x, z, isCurrent() ? ground : undefined, riverStripAt)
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
      || (this.starBlooms?.physics.floraSprings?.hasBody(bodyHandle) ?? false)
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
    if (this.starBlooms?.physics.floraSprings?.impulseByBody(bodyHandle, ix, iy, iz, hitY)) return true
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
    if (this.starBlooms?.physics.floraSprings?.attachOffset(bodyHandle, worldPoint, out)) return true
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
    if (this.starBlooms?.physics.floraSprings?.anchorWorld(bodyHandle, localOffset, out)) return true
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
      + (this.starBlooms?.physics.floraSprings?.blast(at, radius, strength) ?? 0)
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
      + (this.starBlooms?.physics.floraSprings?.gust(origin, dir, range, coneCos, strength) ?? 0)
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
      this.starBlooms?.physics.floraSprings?.pickInCone(origin, dir, range, coneCos) ?? null,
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
  /** The ground a reshape replaced, and where it moved, while its listeners run. */
  private before: HeightSampler | null = null
  private movedNow: GroundTiles | null = null
  /**
   * Regenerate to what the player shaped, laid and painted. Does nothing when the ground already
   * has it, so a caller may ask whenever any of it might have changed (a stroke, a room's build arriving).
   */
  reshape(): void {
    if (terrainKeys(this.seed, currentTerrainSettings()).standing === this.builtKey) return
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
  groundMovedNear(x: number, z: number, reach: number): boolean { return this.movedNow?.touches(x, z, reach) ?? true }
  /** Bases the player built in this world, drawn and collided by the world's base system (#542). */
  setPlayerBases(placements: readonly SpaceBasePlacement[], arrive?: BaseArrivalCue, occupants?: () => readonly Occupant[]): void {
    this.spaceBases.setPlayerBases(placements, arrive, occupants)
    this.followBuilt()
  }
  /** True while a change of the bases waits for a vehicle to drive clear of it (#1507). */
  basesWait(): boolean { return this.spaceBases.waits }
  /** Tells everybody who goes round the bases which of them stand: at once, or later when one had to wait for a vehicle. */
  private followBuilt(): void {
    const now = this.spaceBases.built, before = this.playerBases
    // The same list until one of them changes: build mode hands them over again after every change that touched none.
    if (now === this.builtHeard) return
    this.builtHeard = now
    if (now.length === before.length && now.every((p, i) => p === before[i])) return
    this.playerBases = [...now]
    piecesChanged(this.wrapSize)
    this.staticObstacleVer = -1
    for (const listener of this.builtListeners) listener()
  }
  /** A road somebody built high enough over the ground to drive under. */
  private drivenUnder({ x, z, road }: BaseDisc): boolean { return road !== undefined && road > this.heightAt(x, z) + DRIVE_UNDER }
  onBuilt(listener: () => void): () => void {
    this.builtListeners.add(listener)
    return () => { this.builtListeners.delete(listener) }
  }
  builtSolidAt(x: number, y: number, z: number, rest: number): boolean {
    return builtSolidAt(this.spaceBases.playerColliders(), x, y, z, rest)
  }
  builtPassage(): Passage | null { return builtPassage(this.game.world, this.spaceBases.builtColliders()) }
  /** The piece a player is about to place: see SpaceBaseSystem.setPreview. */
  setBasePreview(placement: SpaceBasePlacement | null): void { this.spaceBases.setPreview(placement) }
  moveBasePreview(x: number, y: number, z: number, yaw: number): void { this.spaceBases.movePreview(x, y, z, yaw) }

  onRegenerate(listener: () => void | Iterable<undefined>, picture = false): () => void {
    const told: Set<typeof listener> = picture ? this.pictures : this.listeners
    told.add(listener)
    return () => told.delete(listener)
  }

  buildsWithGround(name: string, steps: () => Iterator<unknown>, crossingsOnly = false): () => void {
    this.builders.set(name, { steps, crossingsOnly })
    return () => { if (this.builders.get(name)?.steps === steps) this.builders.delete(name) }
  }

  dispose(): void {
    this.finishPart?.(true)
    comesOutAt(null)
    this.disposed = true
    if (this.colonyLifetime) this.game.remove(this.colonyLifetime)
    this.dropColony()
    this.offDryPockets?.()
    this.fireRefresh?.drop()
    // A world dropped while it was being built (`build`) has only some of its parts.
    const remove = (system: System | undefined) => { if (system) this.game.remove(system) }
    this.starBlooms?.dispose()
    freeBloomSkin(this.bloomSkin.skin)
    this.bloomSkin.skin = undefined
    this.fireFlora?.dispose()
    this.dropFauna()
    this.unsubscribe?.()
    this.unsubscribeSeaLevel?.()
    releaseFireHistory(this)
    releaseFireFissures(this)
    this.building = 0
    this.useWorkerCaves(null)
    this.worker?.terminate(); this.worker = null
    remove(this.lodSystem)
    remove(this.volcanics)
    remove(this.trees)
    remove(this.monument)
    remove(this.spaceBases)
    remove(this.spawnPad)
    remove(this.benthic)
    remove(this.seabed)
    remove(this.sunken)
    remove(this.arches)
    remove(this.caverns)
    remove(this.glowWorms)
    remove(this.rtin)
    setSkyAccessGrids([], 0)
    remove(this.cascadeFerns)
    remove(this.tropicFlora)
    remove(this.grottos)
    remove(this.mireFlora)
    remove(this.obsidianFlora)
    remove(this.badlandsFlora)
    remove(this.biomeFlora)
    remove(this.marsRocks)
    remove(this.moonMarker)
    remove(this.alienBase)
    remove(this.lakeFloor)
    remove(this.outcroppings)
    remove(this.obsidian)
    remove(this.glacialFlora)
    remove(this.marsPebbles)
    remove(this.cover)
    this.snowDeform?.dispose()
    this.listeners.clear()
    this.builders.clear()
    this.pictures.clear()
    this.builtListeners.clear()
    if (this.meshes) {
      this.game.scene.remove(this.meshes.group)
      this.meshes.dispose()
    }
    this.clip?.look.dispose()
    this.caveRock?.dispose()
    if (this.look && currentFootGround()?.look === this.look) setFootGround(null)
    this.groundReader.dispose()
    this.look?.dispose()
    if (this.colliders) {
      for (const c of this.colliders) this.game.world.removeCollider(c, false)
      this.colliders.length = 0
    }
    for (const ice of this.ice) this.game.world.removeCollider(ice, false)
    this.ice.length = 0
    updateSeaLeadSlots(new Float64Array(0), new Int32Array(1), 0, 0, 0, 0)
    setSeaLeads(false, () => Infinity, null)
    if (getActiveSurfBreaks().breaks === this.activeSurfBreaks) setActiveSurfBreaks([], 2048)
  }
}

const EMPTY_SURF_BREAKS: readonly SurfBreak[] = []
/** What sleeps on the ice does not feel a fixed collider move under it. */
const wakeSleeper = (body: RAPIER.RigidBody): void => { if (body.isDynamic() && body.isSleeping()) body.wakeUp() }
