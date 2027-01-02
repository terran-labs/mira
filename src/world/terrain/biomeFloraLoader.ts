/**
 * Dynamic per-biome / per-world flora and prop loader registry (Moonshot 4, Batch C).
 *
 * Keeps biome-conditional and world-conditional 3D flora/prop renderers out of the initial
 * startup boot bundle by loading each module on demand via dynamic `import()` and preloading
 * the active biome's chunks strictly under cover (`beginEntry` / `prepare` / `rebuildSteps` /
 * `prepareEntryMaterials` / `stageLongestMeshes` / `warmCovered`) before world reveal.
 *
 * All parameter registrations stay in `./biomeFloraParams` so presets, saved rooms, world links,
 * and channel-parity invariants remain intact before any dynamic chunk loads.
 */
import './biomeFloraParams'
import { coniferDeepCrowns } from './biomeFloraParams'
import type * as THREE from 'three/webgpu'
import { drain, type SliceStep } from '../../core/sliced'
import type { CoveredWarm, Game, System } from '../../core/Game'
import type { RAPIER } from '../../core/physics'
import type { FloraPick, RailLine, TerrainLandmark, TerrainRenderQuality, TerrainStaticObstacle } from '../Terrain'
import { ARCHIPELAGO_LOOK } from '../../../shared/water/surfBreaks'
import { glacialGroves, terrainMarsRealism, worldSpaceBases } from '../../../shared/previewParams'
import { worldArches } from './archLayout'
import { worldArchitecture } from './architectureLayout'
import { canopySpace } from './plantOrder'
import { isFeaturePermitted, resolveBiomeContext, grottoVariantFor } from '../biomeCanon'
import { seaLevel } from '../seaLevel'
import { waterSeaFrozen } from '../water/params'
import { alpineLandscapeEnabled } from './alpineValley'
import { LOOK_DESERT, settleDesertFlora, type DesertFloraLayout } from './biomeFlora/desertLayout'
import { fireHistoryOwner, setFireHistory, terrainFireHistory } from './fireHistoryShading'
import type { TerrainData } from './generate'
import { LOOK_GLACIAL } from './glacialFields'
import { glacialFloraPlanSteps, isGlacialWorld, planGlacialFlora, type PlacedGlacialPlant } from './glacialFlora/glacialPlacement'
import { grottoLayoutSteps, grottoWithin, standingGrottos, worldGrottoDensity, worldGrottoSeed, worldGrottos, type GrottoPlant, type GrottoSite } from './grottoLayout'
import type { GroundTiles } from './groundTiles'
import { lakeFloorLayoutSteps, resolveLakeBasins, type LakeFloorLayout, type LakeFloorObstacle } from './lakeFloorLayout'
import { laidOnceSteps, madeGround, settled, type WaterIn } from './madeGround'
import { LOOK_MARS } from './marsRegolith'
import { MARKER, moonMarkerSite, type MoonMarkerSite } from './moonMarkerLayout'
import type { PlantSpace } from './plantSpace'
import type { HeightSampler } from './sampler'
import type { SceneryOccupancy } from './sceneryOccupancy'
import { LOOK_ALPINE, LOOK_MIRE, alpineRevision, hasMarsOceans, isLandlocked, worldSeaKind, type TerrainSettings } from './settings'
import type { FloraWheels, SpringFlora } from './springFlora'
import { settleTropicFlora, type TropicFloraLayout } from './tropicFlora/tropicLayout'
import { hasBasaltRegolith, hasGlacialBasin, isFreshwaterWorld } from './worldTraits'
import type { FreshwaterHabitatAnchors } from '../creatures/worldFauna/lakeHabitat'
import type { BaseArrivalCue, Occupant, SpaceBaseSystem } from '../architecture/SpaceBaseSystem'
import type { SpaceBasePlacement } from '../architecture/spaceBaseLayout'
import type { BaseHumSample } from '../architecture/baseHum'
import type { DdgiSpaceBaseProxy } from '../../fx/gi/ToroidalDDGI'
import type { ThermalVent } from './thermalVents'
import type { TerrainMaterial } from './material'
import type { ClipmapField } from './clipmapField'
import type { TreeSolid, Trees } from './trees'
import type { Monument } from './MonumentSystem'
import type { BenthicReef } from './BenthicReef'
import type { SeabedLife } from './SeabedLife'
import type { SunkenStructures } from './SunkenStructureSystem'
import type { NaturalArches } from './NaturalArches'
import type { ArchipelagoFerns } from './ArchipelagoFerns'
import type { TropicFlora } from './tropicFlora/TropicFlora'
import type { BiomeFloraSystem } from './biomeFlora/BiomeFloraSystem'
import type { Grottos } from './Grottos'
import type { MarsRocks } from './MarsRocks'
import type { MoonMarker } from './MoonMarker'
import type { LakeFloorScenery } from './LakeFloorScenery'
import type { GlacialFlora } from './glacialFlora/GlacialFlora'
import type { MarsPebbles } from './MarsPebbles'
import type { ObsidianField } from './obsidianBlades/field'
import type { GoatTrails } from './goatTrails/GoatTrails'
import type { MoonAlienBase } from '../moonAlienBase'
import type { BloomSkin } from './starBloom/StarBlooms'

export { LOOK_DESERT } from './biomeFlora/desertLayout'
export { coniferDeepCrowns } from './biomeFloraParams'
export { originalLakeFloor } from './lakeFloorLayout'

// ── Cached Dynamic Module Slots ─────────────────────────────────────────────────────────────

const RETRY_BACKOFF_MS = 5000

interface ModuleSlot<T> {
  readonly label: string
  readonly fetcher: () => Promise<T>
  mod?: T
  pending?: Promise<T | undefined>
  retryAt: number
}

function createSlot<T>(label: string, fetcher: () => Promise<T>): ModuleSlot<T> {
  return { label, fetcher, retryAt: 0 }
}

function loadSlot<T>(slot: ModuleSlot<T>): Promise<T | undefined> {
  if (slot.mod) return Promise.resolve(slot.mod)
  if (slot.pending) return slot.pending
  if (typeof performance !== 'undefined' && performance.now() < slot.retryAt) return Promise.resolve(undefined)
  const job = slot.fetcher().then(mod => {
    slot.mod = mod
    slot.retryAt = 0
    return mod
  }).catch(err => {
    if (slot.pending === job) slot.pending = undefined
    slot.retryAt = (typeof performance !== 'undefined' ? performance.now() : Date.now()) + RETRY_BACKOFF_MS
    console.warn(`${slot.label} module failed to load; will retry later`, err)
    return undefined
  })
  slot.pending = job
  return job
}

const slots = {
  fireFlora: createSlot('Fire flora', () => import('./fireFlora/FireFlora')),
  fireHistory: createSlot('Fire history', () => import('./fireHistory')),
  obsidianField: createSlot('Obsidian field', () => import('./obsidianBlades/field')),
  starBlooms: createSlot('Star blooms', () => import('./starBloom/StarBlooms')),
  goatTrails: createSlot('Goat trails', () => import('./goatTrails/GoatTrails')),
  moonAlienBase: createSlot('Moon alien base', () => import('../moonAlienBase')),
  moonMarker: createSlot('Moon marker', () => import('./MoonMarker')),
  tropicFlora: createSlot('Tropic flora', () => import('./tropicFlora/TropicFlora')),
  archipelagoFerns: createSlot('Archipelago ferns', () => import('./ArchipelagoFerns')),
  glacialFlora: createSlot('Glacial flora', () => import('./glacialFlora/GlacialFlora')),
  biomeFlora: createSlot('Biome flora', () => import('./biomeFlora/BiomeFloraSystem')),
  marsRocks: createSlot('Mars rocks', () => import('./MarsRocks')),
  marsPebbles: createSlot('Mars pebbles', () => import('./MarsPebbles')),
  lakeFloor: createSlot('Lake floor scenery', () => import('./LakeFloorScenery')),
  benthicReef: createSlot('Benthic reef', () => import('./BenthicReef')),
  seabedLife: createSlot('Seabed life', () => import('./SeabedLife')),
  sunkenStructures: createSlot('Sunken structures', () => import('./SunkenStructureSystem')),
  naturalArches: createSlot('Natural arches', () => import('./NaturalArches')),
  monument: createSlot('Monument', () => import('./MonumentSystem')),
  grottos: createSlot('Grottos', () => import('./Grottos')),
  trees: createSlot('Trees', () => import('./trees')),
  spaceBases: createSlot('Space bases', () => import('../architecture/SpaceBaseSystem')),
}

// Direct module accessors for optional systems managed directly by ProceduralTerrain
export const loadFireFlora = () => loadSlot(slots.fireFlora)
export const getFireFloraMod = () => slots.fireFlora.mod
export const loadFireHistory = () => loadSlot(slots.fireHistory)
export const getFireHistoryMod = () => slots.fireHistory.mod
export const loadObsidianField = () => loadSlot(slots.obsidianField)
export const getObsidianFieldMod = () => slots.obsidianField.mod
export const loadStarBlooms = () => loadSlot(slots.starBlooms)
export const getStarBloomsMod = () => slots.starBlooms.mod
export const loadGoatTrails = () => loadSlot(slots.goatTrails)
export const getGoatTrailsMod = () => slots.goatTrails.mod
export const loadMoonAlienBase = () => loadSlot(slots.moonAlienBase)
export const getMoonAlienBaseMod = () => slots.moonAlienBase.mod

/** Start the Alpine conifer prep worker lazily without statically importing `coniferPrep.ts`. */
export function prefetchConiferPrepLazy(): Promise<void> {
  return import('./conifers/coniferPrep')
    .then(m => m.prefetchConiferPrep(!!coniferDeepCrowns.value))
    .catch(() => {})
}

/** Release bloom skin resources safely without statically importing `StarBlooms.ts`. */
export function freeLoadedBloomSkin(skin: BloomSkin | undefined): void {
  if (skin) slots.starBlooms.mod?.freeBloomSkin(skin)
}

/** Snapshot of loaded module keys, for diagnostics and regression tests. */
export function loadedBiomeFloraKeys(): string[] {
  return Object.entries(slots).filter(([, s]) => !!s.mod).map(([k]) => k)
}

// ── Biome / World Predicates ────────────────────────────────────────────────────────────────

function wantsWaterSea(settings: TerrainSettings): boolean {
  return settings.dry <= 0 && !hasMarsOceans(settings) && (worldSeaKind.value as number) === 1
}

function wantsSunken(settings: TerrainSettings): boolean {
  return settings.dry <= 0 && !isLandlocked(settings) && !hasMarsOceans(settings) && (worldSeaKind.value as number) === 1
}

function wantsGrottos(settings: TerrainSettings): boolean {
  return Math.round(worldGrottos.value) >= 1
    && grottoVariantFor(resolveBiomeContext({ settings })) !== 'none'
}

function wantsMarsRocks(data: TerrainData): boolean {
  return hasGlacialBasin(data) || hasBasaltRegolith(data, terrainMarsRealism.value)
}

function wantsLakeFloor(data: TerrainData): boolean {
  return resolveLakeBasins(data).length > 0
}

function wantsObsidian(data: TerrainData): boolean {
  return Boolean(data.bladeClusters?.length || data.fireShelves?.length || data.lava?.rivers?.some(r => r.glassLips?.length))
}

/**
 * Start fetching ONLY the dynamic flora/prop chunks relevant to `settings`.
 * Called at `beginWorldAtStart`, `ProceduralTerrain.beginEntry`, and `ProceduralTerrain.prepare`
 * so network downloads overlap with the terrain worker and lobby dive.
 */
export function prefetchBiomeFloraForSettings(settings: TerrainSettings): Promise<void> {
  const look = Math.round(settings.look)
  const wetSea = wantsWaterSea(settings)
  const jobs: Promise<unknown>[] = []

  if (alpineLandscapeEnabled({ settings })) {
    void import('./conifers/coniferPrep').then(m => { void m.prefetchConiferPrep(!!coniferDeepCrowns.value) }).catch(() => {})
  }
  if (look === 0) {
    jobs.push(loadSlot(slots.fireFlora))
    jobs.push(loadSlot(slots.obsidianField))
    if (terrainFireHistory.value > 0) jobs.push(loadSlot(slots.fireHistory))
  } else if (look === 5) {
    jobs.push(loadSlot(slots.obsidianField))
  } else if (look === LOOK_DESERT) {
    jobs.push(loadSlot(slots.biomeFlora))
  } else if (look === LOOK_ALPINE) {
    jobs.push(loadSlot(slots.trees))
    jobs.push(loadSlot(slots.goatTrails))
    if (alpineRevision(settings) >= 1) {
      jobs.push(loadSlot(slots.lakeFloor))
      jobs.push(loadSlot(slots.marsRocks))
    }
  } else if (look === ARCHIPELAGO_LOOK) {
    jobs.push(loadSlot(slots.tropicFlora))
    if (settings.archipelagoCascades) jobs.push(loadSlot(slots.archipelagoFerns))
    jobs.push(loadSlot(slots.trees))
  } else if (look === LOOK_GLACIAL) {
    jobs.push(loadSlot(slots.glacialFlora))
  } else if (look === 6) {
    jobs.push(loadSlot(slots.marsRocks))
  } else if (look === 7) {
    jobs.push(loadSlot(slots.moonMarker))
    jobs.push(loadSlot(slots.moonAlienBase))
  } else if (look === LOOK_MIRE) {
    jobs.push(loadSlot(slots.starBlooms))
    jobs.push(loadSlot(slots.trees))
  } else if (look === LOOK_MARS) {
    jobs.push(loadSlot(slots.marsRocks))
    jobs.push(loadSlot(slots.marsPebbles))
  }

  if (wetSea) {
    jobs.push(loadSlot(slots.benthicReef))
    jobs.push(loadSlot(slots.seabedLife))
    if (wantsSunken(settings)) jobs.push(loadSlot(slots.sunkenStructures))
  }
  if (wantsGrottos(settings)) jobs.push(loadSlot(slots.grottos))
  if ((settings.treeCover ?? 0) > 0 && look !== 0) jobs.push(loadSlot(slots.trees))
  if (worldSpaceBases.value > 0 || hasMarsOceans(settings)) jobs.push(loadSlot(slots.spaceBases))
  jobs.push(loadSlot(slots.monument))
  if (worldArches.value) jobs.push(loadSlot(slots.naturalArches))
  return jobs.length ? Promise.all(jobs).then(() => {}) : Promise.resolve()
}

/**
 * Await all dynamic flora/prop modules required by a concrete `TerrainData`.
 * Used inside async staged rebuilds (`ProceduralTerrain.rebuildSteps`) and covered warm-up
 * so every active system is loaded and precompiled strictly under cover before world reveal.
 */
export function preloadBiomeFloraForWorld(data: TerrainData): Promise<void> {
  const settings = data.settings
  const look = Math.round(settings.look)
  const jobs: Promise<unknown>[] = []

  if (alpineLandscapeEnabled({ settings })) {
    void import('./conifers/coniferPrep').then(m => { void m.prefetchConiferPrep(!!coniferDeepCrowns.value) }).catch(() => {})
  }
  if (look === 0) {
    jobs.push(loadSlot(slots.fireFlora))
    if (terrainFireHistory.value > 0) jobs.push(loadSlot(slots.fireHistory))
  }
  if (wantsObsidian(data)) jobs.push(loadSlot(slots.obsidianField))
  if (look === LOOK_DESERT) jobs.push(loadSlot(slots.biomeFlora))
  if (look === LOOK_ALPINE) jobs.push(loadSlot(slots.goatTrails))
  if (look === ARCHIPELAGO_LOOK) {
    jobs.push(loadSlot(slots.tropicFlora))
    if (settings.archipelagoCascades) jobs.push(loadSlot(slots.archipelagoFerns))
  }
  if (look === LOOK_GLACIAL) jobs.push(loadSlot(slots.glacialFlora))
  if (look === 7 || moonMarkerSite(data.made ?? data)) {
    jobs.push(loadSlot(slots.moonMarker))
    jobs.push(loadSlot(slots.moonAlienBase))
  }
  if (look === LOOK_MIRE) jobs.push(loadSlot(slots.starBlooms))
  if (look === LOOK_MARS) jobs.push(loadSlot(slots.marsPebbles))
  if (wantsMarsRocks(data)) jobs.push(loadSlot(slots.marsRocks))
  if (wantsLakeFloor(data)) jobs.push(loadSlot(slots.lakeFloor))
  if (wantsWaterSea(settings)) {
    jobs.push(loadSlot(slots.benthicReef))
    jobs.push(loadSlot(slots.seabedLife))
    if (wantsSunken(settings)) jobs.push(loadSlot(slots.sunkenStructures))
  }
  if (wantsGrottos(settings)) jobs.push(loadSlot(slots.grottos))
  if (data.trees.length > 0 || alpineLandscapeEnabled(data)) jobs.push(loadSlot(slots.trees))
  if (data.spaceBases?.length || data.riftTraffic || worldSpaceBases.value > 0) jobs.push(loadSlot(slots.spaceBases))
  if (data.monument || (worldArchitecture.value && data.architectures?.length)) jobs.push(loadSlot(slots.monument))
  if (worldArches.value && data.arches?.length) jobs.push(loadSlot(slots.naturalArches))

  return jobs.length ? Promise.all(jobs).then(() => {}) : Promise.resolve()
}

// ── Generic Covered Lazy System Base ────────────────────────────────────────────────────────

abstract class LazyBiomeSystem<M, T extends System> implements System {
  protected inner: T | null = null
  protected disposed = false
  protected exposed = false
  private loading?: Promise<T | null>
  protected pendingDrawDistance?: number

  /** When true, `rebuild()`/`rebuildSteps()` eagerly instantiates an already-loaded module. */
  allowEager = false

  /** True when the underlying class already runs `rebuild()` inside its constructor. */
  protected readonly constructorRebuilds: boolean = false

  constructor(
    protected readonly game: Game,
    protected readonly sampler: HeightSampler,
    private readonly slot: ModuleSlot<M>,
  ) {}

  protected abstract wants(data: TerrainData): boolean
  protected abstract instantiate(mod: M): T

  protected applyPendingState(inst: T): void {
    if (this.pendingDrawDistance !== undefined) {
      const target = inst as unknown as { setDrawDistance?: (d: number) => void }
      target.setDrawDistance?.(this.pendingDrawDistance)
    }
  }

  protected rebuildInner(inst: T): void {
    const target = inst as unknown as { rebuild?: () => void }
    target.rebuild?.()
  }

  /** Instantiate synchronously during build/rebuild only when the caller explicitly preloaded async. */
  protected maybeEager(): T | null {
    return this.allowEager ? this.ensureReadySync() : null
  }

  protected ensureReadySync(): T | null {
    if (this.disposed) return null
    if (!this.wants(this.sampler.data)) {
      this.dropInner()
      return null
    }
    if (this.inner) return this.inner
    if (!this.slot.mod) return null
    const inst = this.instantiate(this.slot.mod)
    this.inner = inst
    this.exposed = false
    this.applyPendingState(inst)
    if (!this.constructorRebuilds) this.rebuildInner(inst)
    return inst
  }

  protected startLoad(runRebuild = true): Promise<T | null> | undefined {
    if (this.disposed) return undefined
    if (!this.wants(this.sampler.data)) {
      this.dropInner()
      return undefined
    }
    if (this.inner) return Promise.resolve(this.inner)
    if (this.slot.mod) {
      const inst = this.ensureReadySync()
      return Promise.resolve(inst)
    }
    if (this.loading) return this.loading
    const data = this.sampler.data
    const job = loadSlot(this.slot).then(mod => {
      if (this.loading === job) this.loading = undefined
      if (!mod || this.disposed || this.sampler.data !== data || !this.wants(data)) return null
      if (this.inner) return this.inner
      const inst = this.instantiate(mod)
      this.inner = inst
      this.exposed = false
      this.applyPendingState(inst)
      if (runRebuild && !this.constructorRebuilds) this.rebuildInner(inst)
      return inst
    })
    this.loading = job
    return job
  }

  protected dropInner(): void {
    if (!this.inner) return
    this.inner.dispose?.()
    this.inner = null
    this.exposed = false
  }

  setDrawDistance(metres: number): void {
    this.pendingDrawDistance = metres
    const target = this.inner as unknown as { setDrawDistance?: (d: number) => void } | null
    target?.setDrawDistance?.(metres)
  }

  prepareEntryMaterials(): void {
    if (this.disposed || !this.wants(this.sampler.data)) return
    const inst = this.ensureReadySync()
    if (inst) inst.prepareEntryMaterials?.()
    else void this.startLoad(true)
  }

  stageLongestMeshes(): Promise<void> | undefined {
    if (this.disposed || !this.wants(this.sampler.data)) return undefined
    const inst = this.ensureReadySync()
    if (inst) return inst.stageLongestMeshes?.()
    return this.startLoad(true)?.then(loaded => loaded?.stageLongestMeshes?.())
  }

  prepareCoveredDraw(): void {
    if (this.disposed || !this.wants(this.sampler.data)) return
    const inst = this.ensureReadySync()
    if (inst) inst.prepareCoveredDraw?.()
    else void this.startLoad(true)
  }

  async warmCovered(warm: CoveredWarm): Promise<void> {
    if (this.disposed || !this.wants(this.sampler.data)) return
    const inst = this.ensureReadySync() ?? await this.startLoad(true)
    if (!inst || this.disposed) return
    inst.prepareCoveredDraw?.()
    if (inst.warmCovered) await inst.warmCovered(warm)
    if (!this.exposed && !this.disposed) {
      let hasMesh = false
      for (const _ of this.precompileMeshes()) { hasMesh = true; break }
      if (hasMesh) warm.draw()
    }
  }

  async warmCpuDuringBatch(yieldFrame: (label: string) => Promise<void>): Promise<void> {
    if (this.disposed || !this.wants(this.sampler.data)) return
    const inst = this.ensureReadySync() ?? await this.startLoad(true)
    if (!inst || this.disposed) return
    if (inst.warmCpuDuringBatch) await inst.warmCpuDuringBatch(yieldFrame)
  }

  async warmAfterScenery(warm: CoveredWarm): Promise<void> {
    if (this.disposed || !this.inner?.warmAfterScenery) return
    await this.inner.warmAfterScenery(warm)
  }

  async finishCovered(turn: () => Promise<void>): Promise<void> {
    if (this.disposed || !this.inner?.finishCovered) return
    await this.inner.finishCovered(turn)
  }

  queueLateShaders(warm: Parameters<NonNullable<System['queueLateShaders']>>[0]): void {
    this.inner?.queueLateShaders?.(warm)
  }

  farGroups() {
    return this.inner?.farGroups?.() ?? []
  }

  *precompileMeshes(): Iterable<THREE.Mesh> {
    const inst = this.ensureReadySync()
    if (!inst?.precompileMeshes) return
    for (const m of inst.precompileMeshes()) {
      this.exposed = true
      yield m
    }
  }

  *precompileQualityMeshes(): Iterable<THREE.Mesh> {
    const inst = this.ensureReadySync()
    const fn = inst?.precompileQualityMeshes ?? inst?.precompileMeshes
    if (!fn) return
    for (const m of fn.call(inst)) {
      this.exposed = true
      yield m
    }
  }

  *precompileReliefMeshes(): Iterable<THREE.Mesh> {
    const inst = this.ensureReadySync()
    const fn = inst?.precompileReliefMeshes ?? inst?.precompileQualityMeshes ?? inst?.precompileMeshes
    if (!fn) return
    for (const m of fn.call(inst)) yield m
  }

  *precompileLongestMeshes(): Iterable<THREE.Mesh> {
    const inst = this.ensureReadySync()
    if (!inst?.precompileLongestMeshes) return
    for (const m of inst.precompileLongestMeshes()) yield m
  }

  update(dt: number, alpha = 0): void {
    if (this.disposed) return
    if (!this.wants(this.sampler.data)) {
      this.dropInner()
      return
    }
    if (!this.inner) {
      if (!this.game.isPreEntry?.() && (this.game as { coveredIdle?: boolean }).coveredIdle !== true) {
        void this.startLoad(true)
      }
      return
    }
    this.inner.update?.(dt, alpha)
  }

  dispose(): void {
    this.disposed = true
    this.loading = undefined
    this.dropInner()
  }
}

// ── Concrete Lazy Proxies ───────────────────────────────────────────────────────────────────

const EMPTY_OBSTACLES: readonly TerrainStaticObstacle[] = []
const EMPTY_LAKE_OBSTACLES: readonly LakeFloorObstacle[] = []
const EMPTY_LANDMARKS: readonly TerrainLandmark[] = []
const EMPTY_COLLIDERS: RAPIER.Collider[] = []
const EMPTY_BASES: readonly SpaceBasePlacement[] = []
const EMPTY_RAILS: readonly RailLine[] = []
const EMPTY_PROXIES: readonly DdgiSpaceBaseProxy[] = []
const EMPTY_TOPS = new Float32Array(0)
const EMPTY_VENTS: ThermalVent[] = []

export class LazyTropicFlora extends LazyBiomeSystem<typeof import('./tropicFlora/TropicFlora'), TropicFlora> {
  private planting?: { data: TerrainData; sea: number; space: PlantSpace; layout: Readonly<TropicFloraLayout> }

  constructor(
    game: Game, sampler: HeightSampler,
    private readonly getRenderer: () => THREE.WebGPURenderer | undefined,
  ) {
    super(game, sampler, slots.tropicFlora)
  }

  protected wants(data: TerrainData): boolean {
    const s = data.settings
    return Math.round(s.look) === ARCHIPELAGO_LOOK && s.dry <= 0 && (worldSeaKind.value as number) === 1 && !waterSeaFrozen.value
  }

  protected instantiate(mod: typeof import('./tropicFlora/TropicFlora')): TropicFlora {
    return new mod.TropicFlora(this.game.scene, this.sampler, this.game.camera, this.getRenderer, this.game.world)
  }

  get floraSprings(): SpringFlora | undefined { return this.inner?.floraSprings }

  *planSteps(): Generator<SliceStep, void> {
    if (this.inner) { yield* this.inner.planSteps(); return }
    const data = this.sampler.data, sea = seaLevel()
    this.planting = undefined
    if (Math.round(data.settings.look) !== ARCHIPELAGO_LOOK) return
    const { space, layout } = yield* settleTropicFlora(data, sea)
    if (this.sampler.data === data) this.planting = { data, sea, space, layout }
  }

  canopySpace(): PlantSpace | undefined {
    if (this.inner) return this.inner.canopySpace()
    drain(this.planSteps())
    return this.planting?.space
  }

  rebuild(): void {
    this.planting = undefined
    if (!this.wants(this.sampler.data)) { this.dropInner(); return }
    if (this.inner) { this.exposed = false; this.inner.rebuild() }
    else this.maybeEager()
  }

  syncSeaLevel(): void {
    this.planting = undefined
    this.inner?.syncSeaLevel()
  }

  syncColliders(px: number, pz: number): void { this.inner?.syncColliders(px, pz) }
  stepSprings(body: RAPIER.RigidBody, dt: number, extraBodies?: readonly RAPIER.RigidBody[]): void {
    this.inner?.stepSprings(body, dt, extraBodies)
  }
}

export class LazyArchipelagoFerns extends LazyBiomeSystem<typeof import('./ArchipelagoFerns'), ArchipelagoFerns> {
  protected override readonly constructorRebuilds = true
  constructor(game: Game, sampler: HeightSampler) {
    super(game, sampler, slots.archipelagoFerns)
  }

  protected wants(data: TerrainData): boolean {
    return isFeaturePermitted(resolveBiomeContext({ settings: data.settings }), 'flora:archipelago-ferns')
      && Boolean(data.settings.archipelagoCascades)
  }

  protected instantiate(mod: typeof import('./ArchipelagoFerns')): ArchipelagoFerns {
    return new mod.ArchipelagoFerns(this.game.scene, this.sampler, this.game.camera, this.game.world)
  }

  get floraSprings(): SpringFlora | undefined { return this.inner?.floraSprings }

  rebuild(watched = false): void {
    if (!this.wants(this.sampler.data)) { this.dropInner(); return }
    if (this.inner) { this.exposed = false; this.inner.rebuild(watched) }
    else this.maybeEager()
  }

  stepSprings(body: RAPIER.RigidBody, dt: number, extraBodies?: readonly RAPIER.RigidBody[]): void {
    this.inner?.stepSprings(body, dt, extraBodies)
  }
}

export class LazyGlacialFlora extends LazyBiomeSystem<typeof import('./glacialFlora/GlacialFlora'), GlacialFlora> {
  protected override readonly constructorRebuilds = true
  private planned?: readonly PlacedGlacialPlant[]
  private plannedGroves?: number
  private pendingRenderer?: () => THREE.WebGPURenderer | undefined
  private pendingDaylight?: number

  constructor(
    game: Game, sampler: HeightSampler,
    private readonly grottos: () => readonly GrottoSite[],
  ) {
    super(game, sampler, slots.glacialFlora)
  }

  protected wants(data: TerrainData): boolean {
    return isGlacialWorld(data)
  }

  protected instantiate(mod: typeof import('./glacialFlora/GlacialFlora')): GlacialFlora {
    return new mod.GlacialFlora(this.game.scene, this.sampler, this.game.camera, this.game.world, this.grottos)
  }

  protected override applyPendingState(inst: GlacialFlora): void {
    super.applyPendingState(inst)
    if (this.pendingRenderer) inst.setRenderer(this.pendingRenderer)
    if (this.pendingDaylight !== undefined) inst.setDaylight(this.pendingDaylight)
  }

  get floraSprings(): SpringFlora | undefined { return this.inner?.floraSprings }

  get layoutChanged(): boolean {
    if (this.inner) return this.inner.layoutChanged
    return !!this.planned && this.plannedGroves !== glacialGroves.value && isGlacialWorld(this.sampler.data)
  }

  setRenderer(getter: () => THREE.WebGPURenderer | undefined): void {
    this.pendingRenderer = getter
    this.inner?.setRenderer(getter)
  }

  setDaylight(daylight: number): void {
    this.pendingDaylight = daylight
    this.inner?.setDaylight(daylight)
  }

  *planSteps(replant = false): Generator<SliceStep, readonly PlacedGlacialPlant[]> {
    if (this.inner) return yield* this.inner.planSteps(replant)
    if (replant) this.planned = undefined
    if (this.planned) return this.planned
    const groves = glacialGroves.value
    const plants = yield* glacialFloraPlanSteps(this.sampler, { grottos: this.grottos() })
    if (!this.planned) {
      this.plannedGroves = groves
      this.planned = plants
    }
    return this.planned
  }

  get plan(): readonly PlacedGlacialPlant[] {
    if (this.inner) return this.inner.plan
    if (!this.planned) {
      this.plannedGroves = glacialGroves.value
      this.planned = planGlacialFlora(this.sampler, { grottos: this.grottos() })
    }
    return this.planned
  }

  relayout(): boolean {
    if (this.inner) return this.inner.relayout()
    if (!this.layoutChanged) return false
    this.planned = undefined
    return true
  }

  *reseatSteps(): Generator<SliceStep, void> {
    this.planned = undefined
    if (!this.wants(this.sampler.data)) { this.dropInner(); return }
    if (this.inner) { this.exposed = false; yield* this.inner.reseatSteps() }
    else this.maybeEager()
  }

  rebuild(): void {
    this.planned = undefined
    if (!this.wants(this.sampler.data)) { this.dropInner(); return }
    if (this.inner) { this.exposed = false; this.inner.rebuild() }
    else this.maybeEager()
  }

  syncColliders(px: number, pz: number): void { this.inner?.syncColliders(px, pz) }
  stepSprings(body: RAPIER.RigidBody, dt: number, extraBodies?: readonly RAPIER.RigidBody[]): void {
    this.inner?.stepSprings(body, dt, extraBodies)
  }
}
Object.defineProperty(LazyGlacialFlora, 'name', { value: 'GlacialFlora' })

export class LazyBiomeFloraSystem extends LazyBiomeSystem<typeof import('./biomeFlora/BiomeFloraSystem'), BiomeFloraSystem> {
  protected override readonly constructorRebuilds = true
  private planting?: { data: TerrainData; sea: number; space: PlantSpace; layout: DesertFloraLayout }
  private pendingRenderer?: () => THREE.WebGPURenderer | undefined
  private pendingFans?: Parameters<BiomeFloraSystem['registerFans']>[0]

  constructor(
    game: Game, sampler: HeightSampler,
    private readonly liquidTop: WaterIn,
    private readonly wet: (x: number, z: number, world: TerrainData) => boolean,
    private readonly leavesSlowWork: () => boolean,
  ) {
    super(game, sampler, slots.biomeFlora)
  }

  protected wants(data: TerrainData): boolean {
    return data.settings.look === LOOK_DESERT
  }

  protected instantiate(mod: typeof import('./biomeFlora/BiomeFloraSystem')): BiomeFloraSystem {
    return new mod.BiomeFloraSystem(this.game.scene, this.game.world, this.sampler, this.game.camera,
      this.liquidTop, this.wet, this.leavesSlowWork)
  }

  protected override applyPendingState(inst: BiomeFloraSystem): void {
    super.applyPendingState(inst)
    if (this.pendingRenderer) inst.setRenderer(this.pendingRenderer)
    if (this.pendingFans) inst.registerFans(this.pendingFans)
  }

  get floraSprings(): SpringFlora | undefined { return this.inner?.floraSprings }
  get reach(): number { return this.inner?.reach ?? 0 }
  get seaChanged(): boolean { return this.inner?.seaChanged ?? false }

  setRenderer(getter: () => THREE.WebGPURenderer | undefined): void {
    this.pendingRenderer = getter
    this.inner?.setRenderer(getter)
  }

  registerFans(sites: Parameters<BiomeFloraSystem['registerFans']>[0]): () => void {
    this.pendingFans = sites
    const release = this.inner?.registerFans(sites)
    return () => {
      if (this.pendingFans === sites) this.pendingFans = undefined
      release?.()
    }
  }

  *planSteps(): Generator<SliceStep, void> {
    if (this.inner) { yield* this.inner.planSteps(); return }
    const data = this.sampler.data, sea = seaLevel()
    if (this.planting?.data === data && this.planting.sea === sea) return
    this.planting = undefined
    if (data.settings.look !== LOOK_DESERT) return
    const { space, layout } = yield* settleDesertFlora(this.sampler, this.liquidTop, this.wet)
    if (this.sampler.data === data) this.planting = { data, sea, space, layout }
  }

  canopySpace(): PlantSpace | undefined {
    if (this.inner) return this.inner.canopySpace()
    drain(this.planSteps())
    return this.planting?.space
  }

  rebuild(): void {
    this.planting = undefined
    if (!this.wants(this.sampler.data)) { this.dropInner(); return }
    if (this.inner) { this.exposed = false; this.inner.rebuild() }
    else this.maybeEager()
  }

  reseat(): void {
    if (this.inner) this.inner.reseat()
    else this.rebuild()
  }

  replant(): void {
    if (this.inner) this.inner.replant()
    else this.rebuild()
  }

  *slowSteps(): Generator<SliceStep, void> {
    if (this.inner) yield* this.inner.slowSteps()
  }

  syncColliders(px: number, pz: number): void { this.inner?.syncColliders(px, pz) }
  stepSprings(body: RAPIER.RigidBody, dt: number, extraBodies?: readonly RAPIER.RigidBody[]): void {
    this.inner?.stepSprings(body, dt, extraBodies)
  }
}

export class LazyMarsRocks extends LazyBiomeSystem<typeof import('./MarsRocks'), MarsRocks> {
  constructor(
    game: Game, sampler: HeightSampler,
    private readonly snowF16: () => boolean,
    private readonly inView: () => boolean,
  ) {
    super(game, sampler, slots.marsRocks)
  }

  protected wants(data: TerrainData): boolean { return wantsMarsRocks(data) }

  protected instantiate(mod: typeof import('./MarsRocks')): MarsRocks {
    return new mod.MarsRocks(this.game.scene, this.game.world, this.sampler, this.game.camera, true, true, this.snowF16, this.inView)
  }

  get active(): boolean { return this.inner?.active ?? false }
  obstacles(): readonly TerrainStaticObstacle[] { return this.inner?.obstacles() ?? EMPTY_OBSTACLES }
  *originalObstacles() { if (this.inner) yield* this.inner.originalObstacles() }

  rebuild(changed?: GroundTiles | null): void {
    if (!this.wants(this.sampler.data)) { this.dropInner(); return }
    if (this.inner) { this.exposed = false; this.inner.rebuild(changed) }
    else this.maybeEager()
  }

  *rebuildSteps(changed?: GroundTiles | null, watched = false): Generator<SliceStep, void> {
    if (!this.wants(this.sampler.data)) { this.dropInner(); return }
    if (this.inner) { this.exposed = false; yield* this.inner.rebuildSteps(changed, watched) }
    else this.maybeEager()
  }

  syncColliders(px: number, pz: number, movers?: readonly RAPIER.RigidBody[]): void {
    this.inner?.syncColliders(px, pz, movers)
  }
}

export class LazyMarsPebbles extends LazyBiomeSystem<typeof import('./MarsPebbles'), MarsPebbles> {
  protected override readonly constructorRebuilds = true
  constructor(
    game: Game, sampler: HeightSampler,
    private readonly look: TerrainMaterial,
    private readonly field: () => ClipmapField | null,
  ) {
    super(game, sampler, slots.marsPebbles)
  }

  protected wants(data: TerrainData): boolean {
    return Math.round(data.settings.look) === LOOK_MARS
  }

  protected instantiate(mod: typeof import('./MarsPebbles')): MarsPebbles {
    return new mod.MarsPebbles(this.game.scene, this.sampler, this.game.camera, this.look, this.field)
  }

  rebuild(): void {
    if (!this.wants(this.sampler.data)) { this.dropInner(); return }
    if (this.inner) { this.exposed = false; this.inner.rebuild() }
    else this.maybeEager()
  }
}

export class LazyMoonMarker extends LazyBiomeSystem<typeof import('./MoonMarker'), MoonMarker> {
  protected override readonly constructorRebuilds = true
  private cachedSite: MoonMarkerSite | null = null
  private cachedObs: readonly TerrainStaticObstacle[] = EMPTY_OBSTACLES

  constructor(game: Game, sampler: HeightSampler) {
    super(game, sampler, slots.moonMarker)
    this.syncSite()
  }

  private syncSite(): void {
    const chosen = moonMarkerSite(madeGround(this.sampler).data)
    const site = chosen ? (settled(this.sampler, 'moon marker', [{ ...chosen, radius: MARKER.width / 2 }], -Infinity)[0] ?? null) : null
    this.cachedSite = site
    this.cachedObs = site ? [{ x: site.x, z: site.z, radius: MARKER.width / 2 + 0.6, topY: site.y + MARKER.height - MARKER.sunk }] : EMPTY_OBSTACLES
  }

  protected wants(data: TerrainData): boolean {
    return Boolean(moonMarkerSite(data.made ?? data))
  }

  protected instantiate(mod: typeof import('./MoonMarker')): MoonMarker {
    return new mod.MoonMarker(this.game.scene, this.game.world, this.sampler, this.game.camera)
  }

  get site(): MoonMarkerSite | null {
    return this.inner ? this.inner.site : this.cachedSite
  }

  obstacles(): readonly TerrainStaticObstacle[] {
    return this.inner ? this.inner.obstacles() : this.cachedObs
  }

  rebuild(): void {
    this.syncSite()
    if (!this.wants(this.sampler.data)) { this.dropInner(); return }
    if (this.inner) { this.exposed = false; this.inner.rebuild() }
    else this.maybeEager()
  }

  syncColliders(px: number, pz: number): void { this.inner?.syncColliders(px, pz) }
}
Object.defineProperty(LazyMoonMarker, 'name', { value: 'MoonMarker' })

export class LazyLakeFloorScenery extends LazyBiomeSystem<typeof import('./LakeFloorScenery'), LakeFloorScenery> {
  private plannedLayout?: LakeFloorLayout
  private plannedObs: readonly LakeFloorObstacle[] = EMPTY_LAKE_OBSTACLES
  private plannedData?: TerrainData

  constructor(game: Game, sampler: HeightSampler) {
    super(game, sampler, slots.lakeFloor)
  }

  protected wants(data: TerrainData): boolean { return wantsLakeFloor(data) }

  protected instantiate(mod: typeof import('./LakeFloorScenery')): LakeFloorScenery {
    return new mod.LakeFloorScenery(this.game.scene, this.game.world, this.sampler, this.game.camera, true)
  }

  private ensurePlan(): LakeFloorLayout | undefined {
    if (this.plannedData === this.sampler.data) return this.plannedLayout
    this.plannedData = this.sampler.data
    if (!this.wants(this.sampler.data)) {
      this.plannedLayout = undefined
      this.plannedObs = EMPTY_LAKE_OBSTACLES
      return undefined
    }
    const layout = drain(lakeFloorLayoutSteps(this.sampler.data, this.sampler))
    this.plannedLayout = layout
    this.plannedObs = layout.lodges.map(l => ({
      x: l.anchor.lodgeCenter.x, z: l.anchor.lodgeCenter.z, radius: l.anchor.lodgeRadius + 0.6, topY: l.waterY + l.domeHeight,
    }))
    return layout
  }

  get active(): boolean {
    if (this.inner) return this.inner.active
    const l = this.ensurePlan()
    return Boolean(l && (l.logs.length > 0 || l.lodges.length > 0))
  }

  habitat(): FreshwaterHabitatAnchors | undefined {
    if (this.inner) return this.inner.habitat()
    const l = this.ensurePlan()
    return l && (l.logs.length > 0 || l.lodges.length > 0) ? l.habitat : undefined
  }

  obstacles(): readonly LakeFloorObstacle[] {
    if (this.inner) return this.inner.obstacles()
    this.ensurePlan()
    return this.plannedObs
  }

  clearShore(x: number, z: number, radius: number): () => void {
    return this.inner?.clearShore(x, z, radius) ?? (() => {})
  }

  *planSteps(): Generator<SliceStep, void> {
    if (this.inner) { yield* this.inner.planSteps(); return }
    if (!this.wants(this.sampler.data)) {
      this.plannedData = this.sampler.data
      this.plannedLayout = undefined
      this.plannedObs = EMPTY_LAKE_OBSTACLES
      return
    }
    const layout = yield* lakeFloorLayoutSteps(this.sampler.data, this.sampler)
    this.plannedData = this.sampler.data
    this.plannedLayout = layout
    this.plannedObs = layout.lodges.map(l => ({
      x: l.anchor.lodgeCenter.x, z: l.anchor.lodgeCenter.z, radius: l.anchor.lodgeRadius + 0.6, topY: l.waterY + l.domeHeight,
    }))
  }

  rebuild(basins?: Parameters<LakeFloorScenery['rebuild']>[0], changed?: GroundTiles | null): void {
    this.plannedData = undefined
    if (!this.wants(this.sampler.data)) { this.dropInner(); return }
    if (this.inner) { this.exposed = false; this.inner.rebuild(basins, changed) }
    else this.maybeEager()
  }

  *rebuildSteps(basins?: Parameters<LakeFloorScenery['rebuildSteps']>[0], changed?: GroundTiles | null): Generator<SliceStep, void> {
    this.plannedData = undefined
    if (!this.wants(this.sampler.data)) { this.dropInner(); return }
    if (this.inner) { this.exposed = false; yield* this.inner.rebuildSteps(basins, changed) }
    else this.maybeEager()
  }

  syncColliders(px: number, pz: number): void { this.inner?.syncColliders(px, pz) }
}

export class LazyBenthicReef extends LazyBiomeSystem<typeof import('./BenthicReef'), BenthicReef> {
  private _holdRebuild?: () => boolean

  constructor(game: Game, sampler: HeightSampler) {
    super(game, sampler, slots.benthicReef)
  }

  protected wants(data: TerrainData): boolean { return wantsWaterSea(data.settings) }

  protected instantiate(mod: typeof import('./BenthicReef')): BenthicReef {
    return new mod.BenthicReef(this.game.scene, this.game.world, this.sampler, this.game.camera, true, true)
  }

  protected override applyPendingState(inst: BenthicReef): void {
    super.applyPendingState(inst)
    if (this._holdRebuild) inst.holdRebuild = this._holdRebuild
  }

  get holdRebuild(): (() => boolean) | null | undefined { return this._holdRebuild }
  set holdRebuild(fn: (() => boolean) | null | undefined) {
    this._holdRebuild = fn ?? undefined
    if (this.inner) this.inner.holdRebuild = fn ?? null
  }

  get floraSprings(): SpringFlora | undefined { return this.inner?.floraSprings }

  rebuild(changed?: GroundTiles | null): void {
    if (!this.wants(this.sampler.data)) { this.dropInner(); return }
    if (this.inner) { this.exposed = false; this.inner.rebuild(changed) }
    else this.maybeEager()
  }

  *aheadSteps(): Generator<SliceStep, void> {
    if (this.inner) yield* this.inner.aheadSteps()
  }

  syncColliders(px: number, pz: number): void { this.inner?.syncColliders(px, pz) }
  interact(body: RAPIER.RigidBody, dt: number): void { this.inner?.interact(body, dt) }
  stepSprings(body: RAPIER.RigidBody, dt: number, extraBodies?: readonly RAPIER.RigidBody[], wheelsOf?: FloraWheels): void {
    this.inner?.stepSprings(body, dt, extraBodies, wheelsOf)
  }
}

export class LazySeabedLife extends LazyBiomeSystem<typeof import('./SeabedLife'), SeabedLife> {
  private _holdRebuild?: () => boolean

  constructor(
    game: Game, sampler: HeightSampler,
    private readonly look: TerrainMaterial,
  ) {
    super(game, sampler, slots.seabedLife)
  }

  protected wants(data: TerrainData): boolean { return wantsWaterSea(data.settings) }

  protected instantiate(mod: typeof import('./SeabedLife')): SeabedLife {
    return new mod.SeabedLife(this.game.scene, this.sampler, this.game.camera, this.game.world, this.look, true)
  }

  protected override applyPendingState(inst: SeabedLife): void {
    super.applyPendingState(inst)
    if (this._holdRebuild) inst.holdRebuild = this._holdRebuild
  }

  get holdRebuild(): (() => boolean) | null | undefined { return this._holdRebuild }
  set holdRebuild(fn: (() => boolean) | null | undefined) {
    this._holdRebuild = fn ?? undefined
    if (this.inner) this.inner.holdRebuild = fn ?? null
  }

  get floraSprings(): SpringFlora | undefined { return this.inner?.floraSprings }

  get sites(): ThermalVent[] { return this.inner?.sites ?? EMPTY_VENTS }
  kelpWithin(x: number, z: number, r: number): boolean { return this.inner?.kelpWithin(x, z, r) ?? false }
  ventAcceleration(x: number, y: number, z: number): number { return this.inner?.ventAcceleration(x, y, z) ?? 0 }

  *planSteps(): Generator<SliceStep, void> { if (this.inner) yield* this.inner.planSteps() }
  *aheadSteps(): Generator<SliceStep, void> { if (this.inner) yield* this.inner.aheadSteps() }

  rebuild(): void {
    if (!this.wants(this.sampler.data)) { this.dropInner(); return }
    if (this.inner) { this.exposed = false; this.inner.rebuild() }
    else this.maybeEager()
  }

  setVehicle(x: number, y: number, z: number, speed = 0, vx = 0, vz = 0): void {
    this.inner?.setVehicle(x, y, z, speed, vx, vz)
  }
  addMover(body: RAPIER.RigidBody): void { this.inner?.addMover(body) }
  syncColliders(px: number, pz: number): void { this.inner?.syncColliders(px, pz) }
  interact(body: RAPIER.RigidBody, dt: number): void { this.inner?.interact(body, dt) }
  stepSprings(body: RAPIER.RigidBody, dt: number, extraBodies?: readonly RAPIER.RigidBody[]): void {
    this.inner?.stepSprings(body, dt, extraBodies)
  }
  impulseAt(point: { x: number; y: number; z: number }, dir: { x: number; y: number; z: number }, strength: number): void {
    this.inner?.impulseAt(point, dir, strength)
  }
  applyRadialBlast(at: { x: number; y: number; z: number }, radius: number, strength: number): void {
    this.inner?.applyRadialBlast(at, radius, strength)
  }
  applyConeGust(origin: { x: number; y: number; z: number }, dir: { x: number; y: number; z: number }, range: number, cosHalfAngle: number, strength: number): void {
    this.inner?.applyConeGust(origin, dir, range, cosHalfAngle, strength)
  }
}

export class LazySunkenStructures extends LazyBiomeSystem<typeof import('./SunkenStructureSystem'), SunkenStructures> {
  protected override readonly constructorRebuilds = true
  constructor(game: Game, sampler: HeightSampler) {
    super(game, sampler, slots.sunkenStructures)
  }

  protected wants(data: TerrainData): boolean { return wantsSunken(data.settings) }

  protected instantiate(mod: typeof import('./SunkenStructureSystem')): SunkenStructures {
    return new mod.SunkenStructures(this.game.scene, this.game.world, this.sampler, this.game.camera, true)
  }

  sites(): readonly TerrainLandmark[] { return this.inner?.sites() ?? EMPTY_LANDMARKS }

  rebuild(changed?: GroundTiles | null): void {
    if (!this.wants(this.sampler.data)) { this.dropInner(); return }
    if (this.inner) { this.exposed = false; this.inner.rebuild(changed) }
    else this.maybeEager()
  }

  syncColliders(px: number, pz: number): void { this.inner?.syncColliders(px, pz) }
}

export class LazyNaturalArches extends LazyBiomeSystem<typeof import('./NaturalArches'), NaturalArches> {
  constructor(
    game: Game, sampler: HeightSampler,
    private readonly look: TerrainMaterial,
  ) {
    super(game, sampler, slots.naturalArches)
  }

  protected wants(data: TerrainData): boolean {
    return Boolean(worldArches.value && data.arches?.length)
  }

  protected instantiate(mod: typeof import('./NaturalArches')): NaturalArches {
    return new mod.NaturalArches(this.game.scene, this.game.world, this.sampler, this.game.camera, this.look, true)
  }

  rebuild(): void {
    if (!this.wants(this.sampler.data)) { this.dropInner(); return }
    if (this.inner) { this.exposed = false; this.inner.rebuild() }
    else this.maybeEager()
  }

  *rebuildSteps(): Generator<SliceStep, void> {
    if (!this.wants(this.sampler.data)) { this.dropInner(); return }
    if (this.inner) { this.exposed = false; yield* this.inner.rebuildSteps() }
    else this.maybeEager()
  }

  syncColliders(px: number, pz: number): void { this.inner?.syncColliders(px, pz) }
}
Object.defineProperty(LazyNaturalArches, 'name', { value: 'NaturalArches' })

export class LazyMonument extends LazyBiomeSystem<typeof import('./MonumentSystem'), Monument> {
  constructor(game: Game, sampler: HeightSampler) {
    super(game, sampler, slots.monument)
  }

  protected wants(data: TerrainData): boolean {
    return Boolean(data.monument || (worldArchitecture.value && data.architectures?.length))
  }

  protected instantiate(mod: typeof import('./MonumentSystem')): Monument {
    return new mod.Monument(this.game.scene, this.game.world, this.sampler, this.game.camera, true, true)
  }

  rebuild(changed?: GroundTiles | null): void {
    if (!this.wants(this.sampler.data)) { this.dropInner(); return }
    if (this.inner) { this.exposed = false; this.inner.rebuild(changed) }
    else this.maybeEager()
  }

  *aheadSteps(): Generator<SliceStep, void> { if (this.inner) yield* this.inner.aheadSteps() }

  syncColliders(px: number, pz: number, movers?: readonly RAPIER.RigidBody[]): void {
    this.inner?.syncColliders(px, pz, movers)
  }
}

export class LazyGrottos extends LazyBiomeSystem<typeof import('./Grottos'), Grottos> {
  private laidSites: GrottoSite[] = []
  private standingSites: GrottoSite[] = []
  private layoutData?: TerrainData
  private _holdRebuild?: () => boolean
  private _tideless?: () => boolean
  private _onLayoutChange?: (replant: () => boolean) => void
  private pendingGarden?: GrottoSite
  private pendingTend?: readonly GrottoPlant[]
  private pendingLanterns?: [number, number, number, number][]

  constructor(
    game: Game, sampler: HeightSampler,
    private readonly liquidTop: WaterIn,
    private readonly wet: (x: number, z: number, world: TerrainData) => boolean,
    private readonly higher?: () => PlantSpace | undefined,
  ) {
    super(game, sampler, slots.grottos)
  }

  protected wants(data: TerrainData): boolean { return wantsGrottos(data.settings) }

  protected instantiate(mod: typeof import('./Grottos')): Grottos {
    return new mod.Grottos(this.game.scene, this.game.world, this.sampler, this.game.camera,
      this.liquidTop, this.wet, true, this.higher, true)
  }

  protected override applyPendingState(inst: Grottos): void {
    super.applyPendingState(inst)
    if (this._holdRebuild) inst.holdRebuild = this._holdRebuild
    if (this._tideless) inst.tideless = this._tideless
    if (this._onLayoutChange) inst.onLayoutChange = this._onLayoutChange
  }

  protected override rebuildInner(inst: Grottos): void {
    inst.rebuild()
    if (this.pendingGarden) inst.plantGarden(this.pendingGarden)
    if (this.pendingTend) inst.tend(this.pendingTend)
    if (this.pendingLanterns) {
      for (let i = 0; i < this.pendingLanterns.length; i++) {
        const l = this.pendingLanterns[i]
        if (l) inst.lantern(l[0], l[1], l[2], l[3], i)
      }
    }
  }

  get holdRebuild(): (() => boolean) | null | undefined { return this._holdRebuild }
  set holdRebuild(fn: (() => boolean) | null | undefined) {
    this._holdRebuild = fn ?? undefined
    if (this.inner) this.inner.holdRebuild = fn ?? null
  }

  get tideless(): (() => boolean) | undefined { return this._tideless }
  set tideless(fn: (() => boolean) | undefined) {
    this._tideless = fn
    if (this.inner) this.inner.tideless = fn
  }

  get onLayoutChange(): ((replant: () => boolean) => void) | undefined { return this._onLayoutChange }
  set onLayoutChange(fn: ((replant: () => boolean) => void) | undefined) {
    this._onLayoutChange = fn
    if (this.inner) this.inner.onLayoutChange = fn
  }

  private *computeLayoutSteps(): Generator<SliceStep, void> {
    const treatment = Math.round(worldGrottos.value), data = this.sampler.data
    this.layoutData = data
    if (treatment < 1 || grottoVariantFor(resolveBiomeContext({ settings: data.settings })) === 'none') {
      this.laidSites = []
      this.standingSites = []
      return
    }
    const ground = madeGround(this.sampler), made = ground.data
    const n = { x: 0, y: 0, z: 0 }
    const seed = worldGrottoSeed.value, density = worldGrottoDensity.value
    const liquid = (x: number, z: number) => this.liquidTop(x, z, made)
    const wet = (x: number, z: number) => this.wet(x, z, made)
    const laid = yield* laidOnceSteps(this.sampler, `grottos ${treatment} ${seed} ${density}`, () =>
      grottoLayoutSteps(
        made,
        (x, z) => ground.heightAt(x, z),
        (x, z) => 1 - ground.normalAt(x, z, n).y,
        liquid,
        wet,
        treatment, seed, density,
        this.higher?.() ?? canopySpace(made, seaLevel(), { sampler: ground, liquid, wet }),
      ))
    this.laidSites = laid
    this.standingSites = standingGrottos(this.sampler, this.liquidTop, laid)
  }

  private ensureLayout(): void {
    if (this.layoutData !== this.sampler.data) drain(this.computeLayoutSteps())
  }

  get footprints(): SceneryOccupancy | undefined { return this.inner?.footprints }
  laid(): readonly GrottoSite[] {
    if (this.inner) return this.inner.laid()
    this.ensureLayout()
    return this.laidSites
  }
  layout(): readonly GrottoSite[] {
    if (this.inner) return this.inner.layout()
    this.ensureLayout()
    return this.standingSites
  }
  grottoSites(): readonly GrottoSite[] { return this.layout() }
  solidWithin(x: number, z: number, r: number): boolean {
    if (this.inner) return this.inner.solidWithin(x, z, r)
    this.ensureLayout()
    return grottoWithin(this.standingSites, this.sampler.data, x, z, r)
  }

  plantGarden(site?: GrottoSite): boolean {
    this.pendingGarden = site
    return this.inner ? this.inner.plantGarden(site) : Boolean(site)
  }
  tend(plants: readonly GrottoPlant[]): void {
    this.pendingTend = plants
    this.inner?.tend(plants)
  }
  lantern(x: number, y: number, z: number, strength: number, index = 0): void {
    (this.pendingLanterns ??= [])[index] = [x, y, z, strength]
    this.inner?.lantern(x, y, z, strength, index)
  }

  rebuild(): void {
    this.layoutData = undefined
    if (!this.wants(this.sampler.data)) {
      this.laidSites = []
      this.standingSites = []
      this.dropInner()
      return
    }
    if (this.inner) { this.exposed = false; this.inner.rebuild() }
    else {
      this.ensureLayout()
      this.maybeEager()
    }
  }

  *rebuildSteps(): Generator<SliceStep, void> {
    this.layoutData = undefined
    if (!this.wants(this.sampler.data)) {
      this.laidSites = []
      this.standingSites = []
      this.dropInner()
      return
    }
    if (this.inner) { this.exposed = false; yield* this.inner.rebuildSteps() }
    else {
      yield* this.computeLayoutSteps()
      this.maybeEager()
    }
  }

  syncColliders(px: number, pz: number, movers?: readonly RAPIER.RigidBody[]): void { this.inner?.syncColliders(px, pz, movers) }
  interact(body: RAPIER.RigidBody, dt: number, extraBodies?: readonly RAPIER.RigidBody[], wheels?: FloraWheels): void {
    this.inner?.interact(body, dt, extraBodies, wheels)
  }
  checkColliderContacts(body: RAPIER.RigidBody, extraBodies?: readonly RAPIER.RigidBody[]): void {
    this.inner?.checkColliderContacts(body, extraBodies)
  }
  hasFloraBody(h: number): boolean { return this.inner?.hasFloraBody(h) ?? false }
  impulseFloraByBody(h: number, ix: number, iy: number, iz: number, hitY?: number): boolean {
    return this.inner?.impulseFloraByBody(h, ix, iy, iz, hitY) ?? false
  }
  floraLocalOffset(h: number, p: { x: number; y: number; z: number }, out: { x: number; y: number; z: number }): boolean {
    return this.inner?.floraLocalOffset(h, p, out) ?? false
  }
  floraAnchorWorld(h: number, local: { x: number; y: number; z: number }, out: THREE.Vector3): boolean {
    return this.inner?.floraAnchorWorld(h, local, out) ?? false
  }
  blastFlora(at: { x: number; y: number; z: number }, radius: number, strength: number): number {
    return this.inner?.blastFlora(at, radius, strength) ?? 0
  }
  gustFlora(origin: { x: number; y: number; z: number }, dir: { x: number; y: number; z: number }, range: number, coneCos: number, strength: number): number {
    return this.inner?.gustFlora(origin, dir, range, coneCos, strength) ?? 0
  }
  pickFloraInCone(origin: { x: number; y: number; z: number }, dir: { x: number; y: number; z: number }, range: number, coneCos: number): (FloraPick & { score: number }) | null {
    return this.inner?.pickFloraInCone(origin, dir, range, coneCos) ?? null
  }
}

export class LazyTrees extends LazyBiomeSystem<typeof import('./trees'), Trees> {
  private pendingRenderer?: Parameters<Trees['setRenderer']>

  constructor(game: Game, sampler: HeightSampler) {
    super(game, sampler, slots.trees)
  }

  protected wants(data: TerrainData): boolean {
    return data.trees.length > 0 || alpineLandscapeEnabled(data)
  }

  protected instantiate(mod: typeof import('./trees')): Trees {
    return new mod.Trees(this.game.scene, this.sampler, this.game.camera, this.game.world, true)
  }

  protected override applyPendingState(inst: Trees): void {
    super.applyPendingState(inst)
    if (this.pendingRenderer) inst.setRenderer(...this.pendingRenderer)
  }

  setRenderer(...args: Parameters<Trees['setRenderer']>): void {
    this.pendingRenderer = args
    this.inner?.setRenderer(...args)
  }

  get tops(): Float32Array { return this.inner?.tops ?? EMPTY_TOPS }
  get strike(): Trees['strike'] | undefined { return this.inner?.strike }
  groveAtlas() { return this.inner?.groveAtlas() }
  boughsNear(x: number, z: number) { return this.inner?.boughsNear(x, z) }

  forEachTreeSolidNear(data: TerrainData, springs: boolean, x: number, z: number, reach: number, visit: (solid: Readonly<TreeSolid>) => void): void {
    const mod = slots.trees.mod
    if (!mod || !data.trees.length) return
    mod.forEachTreeSolidNear(data, springs, x, z, reach, visit, this.tops)
  }

  *planSteps(): Generator<SliceStep, void> { if (this.inner) yield* this.inner.planSteps() }
  *plantReadySteps(): Generator<SliceStep, void> { if (this.inner) yield* this.inner.plantReadySteps() }
  *slowSteps(): Generator<SliceStep, void> { if (this.inner) yield* this.inner.slowSteps() }

  rebuild(): void {
    if (!this.wants(this.sampler.data)) { this.dropInner(); return }
    if (this.inner) { this.exposed = false; this.inner.rebuild() }
    else this.maybeEager()
  }

  *rebuildSteps(): Generator<SliceStep, void> {
    if (!this.wants(this.sampler.data)) { this.dropInner(); return }
    if (this.inner) { this.exposed = false; yield* this.inner.rebuildSteps() }
    else this.maybeEager()
  }

  syncColliders(px: number, pz: number, trunk?: Parameters<Trees['syncColliders']>[2]): void {
    this.inner?.syncColliders(px, pz, trunk)
  }
  interact(body: RAPIER.RigidBody, dt: number, extraBodies?: readonly RAPIER.RigidBody[]): void {
    this.inner?.interact(body, dt, extraBodies)
  }
  hasFloraBody(h: number): boolean { return this.inner?.hasFloraBody(h) ?? false }
  impulseFloraByBody(h: number, ix: number, iy: number, iz: number, hitY?: number): boolean {
    return this.inner?.impulseFloraByBody(h, ix, iy, iz, hitY) ?? false
  }
  floraLocalOffset(h: number, p: { x: number; y: number; z: number }, out: { x: number; y: number; z: number }): boolean {
    return this.inner?.floraLocalOffset(h, p, out) ?? false
  }
  floraAnchorWorld(h: number, local: { x: number; y: number; z: number }, out: THREE.Vector3): boolean {
    return this.inner?.floraAnchorWorld(h, local, out) ?? false
  }
  blastFlora(at: { x: number; y: number; z: number }, radius: number, strength: number): number {
    return this.inner?.blastFlora(at, radius, strength) ?? 0
  }
  gustFlora(origin: { x: number; y: number; z: number }, dir: { x: number; y: number; z: number }, range: number, coneCos: number, strength: number): number {
    return this.inner?.gustFlora(origin, dir, range, coneCos, strength) ?? 0
  }
  pickFloraInCone(origin: { x: number; y: number; z: number }, dir: { x: number; y: number; z: number }, range: number, coneCos: number): (FloraPick & { score: number }) | null {
    return this.inner?.pickFloraInCone(origin, dir, range, coneCos) ?? null
  }
}

export class LazySpaceBaseSystem extends LazyBiomeSystem<typeof import('../architecture/SpaceBaseSystem'), SpaceBaseSystem> {
  private pendingQuality?: TerrainRenderQuality
  private pendingDaylight?: number
  private pendingPlayerBases?: { placements: readonly SpaceBasePlacement[]; arrive?: BaseArrivalCue; occupants?: () => readonly Occupant[] }
  private pendingPreview?: SpaceBasePlacement | null

  constructor(game: Game, sampler: HeightSampler) {
    super(game, sampler, slots.spaceBases)
  }

  protected wants(data: TerrainData): boolean {
    return Boolean(data.spaceBases?.length || data.riftTraffic || this.pendingPlayerBases?.placements.length || this.pendingPreview)
  }

  protected instantiate(mod: typeof import('../architecture/SpaceBaseSystem')): SpaceBaseSystem {
    return new mod.SpaceBaseSystem(this.game.scene, this.game.world, this.sampler, this.game.camera, true, true)
  }

  protected override applyPendingState(inst: SpaceBaseSystem): void {
    super.applyPendingState(inst)
    if (this.pendingQuality) inst.setRenderQuality(this.pendingQuality)
    if (this.pendingDaylight !== undefined) inst.setDaylight(this.pendingDaylight)
    if (this.pendingPlayerBases) {
      inst.setPlayerBases(this.pendingPlayerBases.placements, this.pendingPlayerBases.arrive, this.pendingPlayerBases.occupants)
    }
    if (this.pendingPreview !== undefined) inst.setPreview(this.pendingPreview)
  }

  /** Ensure SpaceBaseSystem is loaded (used by Rift colony before constructing shared materials). */
  async ensureLoaded(): Promise<SpaceBaseSystem | null> {
    return this.ensureReadySync() ?? await this.startLoad(true) ?? null
  }

  get colonyMaterials() { return this.inner?.colonyMaterials }
  get built(): readonly SpaceBasePlacement[] { return this.inner?.built ?? this.pendingPlayerBases?.placements ?? EMPTY_BASES }
  get waits(): boolean { return this.inner?.waits ?? false }
  get lunarSite(): SpaceBasePlacement | undefined { return this.inner?.lunarSite }
  playerColliders(): RAPIER.Collider[] { return this.inner?.playerColliders() ?? EMPTY_COLLIDERS }
  builtColliders(): RAPIER.Collider[] { return this.inner?.builtColliders() ?? EMPTY_COLLIDERS }
  ddgiProxies(): readonly DdgiSpaceBaseProxy[] { return this.inner?.ddgiProxies() ?? EMPTY_PROXIES }
  railsNear(x: number, z: number, radius: number): readonly RailLine[] { return this.inner?.railsNear(x, z, radius) ?? EMPTY_RAILS }
  humAt(p: { x: number; y: number; z: number }, out: BaseHumSample): BaseHumSample {
    if (this.inner) return this.inner.humAt(p, out)
    out.near = 0; out.dome = 0; out.x = 0; out.z = 0
    return out
  }

  setRenderQuality(quality: TerrainRenderQuality): void {
    this.pendingQuality = quality
    this.inner?.setRenderQuality(quality)
  }
  setDaylight(daylight: number): void {
    this.pendingDaylight = daylight
    this.inner?.setDaylight(daylight)
  }
  setPlayerBases(placements: readonly SpaceBasePlacement[], arrive?: BaseArrivalCue, occupants?: () => readonly Occupant[]): void {
    this.pendingPlayerBases = { placements, arrive, occupants }
    if (this.inner) this.inner.setPlayerBases(placements, arrive, occupants)
    else if (placements.length) void this.startLoad(true)
  }
  setPreview(placement: SpaceBasePlacement | null): void {
    this.pendingPreview = placement
    if (this.inner) this.inner.setPreview(placement)
    else if (placement) void this.startLoad(true)
  }
  movePreview(x: number, y: number, z: number, yaw: number): void {
    this.inner?.movePreview(x, y, z, yaw)
  }

  *planSteps(changed?: GroundTiles | null): Generator<SliceStep, void> { if (this.inner) yield* this.inner.planSteps(changed ?? null) }
  *aheadSteps(x: number, z: number): Generator<SliceStep, void> { if (this.inner) yield* this.inner.aheadSteps(x, z) }

  rebuild(changed?: GroundTiles | null): void {
    if (!this.wants(this.sampler.data)) { this.dropInner(); return }
    if (this.inner) { this.exposed = false; this.inner.rebuild(changed ?? null) }
    else this.maybeEager()
  }

  *rebuildSteps(changed?: GroundTiles | null): Generator<SliceStep, void> {
    if (!this.wants(this.sampler.data)) { this.dropInner(); return }
    if (this.inner) { this.exposed = false; yield* this.inner.rebuildSteps(changed ?? null) }
    else this.maybeEager()
  }

  syncColliders(px: number, pz: number, movers?: readonly RAPIER.RigidBody[]): void {
    this.inner?.syncColliders(px, pz, movers)
  }
}

/** Sync fire history lazily without statically importing `fireHistory.ts` into the boot bundle. */
export function syncLazyFireHistory(owner: object, data: TerrainData | undefined, isDisposed: () => boolean): void {
  if (isDisposed()) return
  if (!data || !(terrainFireHistory.value > 0)) { setFireHistory(null, owner); return }
  if (data.fireHistory !== undefined) { setFireHistory(data.fireHistory, owner); return }
  const mod = getFireHistoryMod()
  if (mod) {
    data.fireHistory = mod.buildFireHistory(data)
    setFireHistory(data.fireHistory, owner)
    return
  }
  void loadFireHistory().then(loaded => {
    if (!loaded || isDisposed() || !(terrainFireHistory.value > 0)) return
    if (fireHistoryOwner() !== null && fireHistoryOwner() !== owner) return
    if (data.fireHistory === undefined) data.fireHistory = loaded.buildFireHistory(data)
    setFireHistory(data.fireHistory, owner)
  })
}
