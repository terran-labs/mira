/**
 * Biome-agnostic spherical instanced 3D outcropping engine (#762).
 *
 * Any biome supplies an `OutcropRecipe` (archetype geometry builders, shared material/PBR
 * pack binding, deterministic planet-wide placement) while this core engine owns:
 *   - Lazy per-recipe geometry/material lifecycle (zero GPU/network work on non-matching
 *     biomes or in the lobby).
 *   - Full-planet wrapping (`nearestImage`) across the `[-size/2, size/2)` toroidal sphere.
 *   - Zero-allocation spherical horizon culling (`overHorizon`) and curve-drop padded
 *     frustum compaction (`mesh.count = visibleCount`), keeping strictly <= 4 draw calls,
 *     1 mobile WebGPU pipeline (`leanFog = 'fx'`, uniform shadow flags), and bounded
 *     triangles even with 150-180 planet-wide outcroppings.
 *   - Streamed Rapier triangle mesh colliders strictly for ground-level `solid` outcroppings
 *     and bot/Daydream obstacle entries (`obstacles()` -> `SolidObstacleGrid`).
 */
import * as THREE from 'three/webgpu'
import RAPIER from '@dimforge/rapier3d-compat'
import type { System } from '../../core/Game'
import { effectiveFarObjectCap } from '../../core/captureLimits'
import { resolvedQualityProfile } from '../../core/quality'
import { retire } from '../../core/retire'
import { nearestImage, wrapCoord, wrapDelta } from '../../../shared/wrap'
import { inArchClearing } from '../arch/archClearing'
import type { ArchSite } from '../arch/contract'
import { horizonState, markStaticCurveTree, overHorizon } from '../curve'
import { freezeMatrix } from '../staticMatrix'
import type { TerrainStaticObstacle } from '../Terrain'
import type { TerrainData } from './generate'
import { sameValue, type GroundTiles } from './groundTiles'
import type { HeightSampler } from './sampler'
import { snowKey } from './snowKey'
import { MAX_PIECES, composeBands } from './alpineCliffs/bands'
import { CliffRock } from './alpineCliffs/cliffRock'
import { ShoreBoulders, type GraniteInstance } from './ShoreBoulders'
import { graniteSurface, graniteCollider } from './graniteBoulders/collision'
import { outsideCliffs, plantTalus } from './graniteBoulders/talus'
import { plantFissureDebris } from './alpineGeo/fissureDressing'
import { forestOccupancy } from './forest'
import { waterBodyAt } from '../water/waterBody'
import { defineParam } from '../../../shared/params'
import { CliffView } from './alpineCliffs/lod'

/** Share of the clefts' loose scree planted (#820): 0 none, 1 all. Blocks with colliders are always planted. Read when a world's scenery is built. */
export const fissureDebrisShare = defineParam<number>({
  group: 'Terrain', scope: 'client', id: 'terrain.fissureScree',
  label: 'Scree at cleft walls and rims', default: 1, min: 0, max: 1, step: 0.05,
})

export type OutcropArchetype = 0 | 1 | 2 | 3
export const OUTCROP_ARCHETYPES = 4

export interface TerrainOutcropping {
  x: number
  y: number
  z: number
  sx: number
  sy: number
  sz: number
  yaw: number
  pitch: number
  roll: number
  radius: number
  archetype: OutcropArchetype
  solid: boolean
  footMinY: number
  footMaxY: number
  skirtBottomY: number
  /** World height correction for the dip of an instanced granite shelf. */
  dipCorrection?: number
  /** Contact table offset and the fallback ground plane for this site. */
  ground?: THREE.Vector4
  /** Highest world Y of the outcrop crown, used for conservative spherical horizon culling. */
  topY: number
}

export interface OutcropMaterialBundle {
  material: THREE.MeshStandardNodeMaterial
  /** Optional hook called on rebuild to refresh biome uniforms (e.g., snowLine, zoneTop). */
  syncTerrain?(data: TerrainData): void
  bakeContacts?(sampler: HeightSampler, items: TerrainOutcropping[], shell: THREE.BufferGeometry): void
  /** The same after a brush stroke, a few a step: an item that has its ground already keeps it (#542). */
  rebakeContacts?(sampler: HeightSampler, items: TerrainOutcropping[], shell: THREE.BufferGeometry): Generator<undefined>
  /** Optional hook for binding a biome KTX2 PBR texture array. */
  setPbrRockArray?(tex: THREE.Texture | null): void
}

export interface OutcropRecipe {
  readonly id: string
  readonly groupName: string
  readonly meshPrefix: string
  matches(data: TerrainData): boolean
  plant(data: TerrainData, sampler: HeightSampler): TerrainOutcropping[]
  buildGeometry(archetype: OutcropArchetype, mobile: boolean): THREE.BufferGeometry
  createMaterial(mobile: boolean): OutcropMaterialBundle
}

/** The outcroppings that stand clear of the world arch's plinth and the corridor through it (#993). */
export function outsideArchClearing<T extends Pick<TerrainOutcropping, 'x' | 'z' | 'sx' | 'sz' | 'radius'>>(items: T[], site: ArchSite, size: number): T[] {
  const px = site.pose.p[0], pz = site.pose.p[2]
  return items.filter(it => {
    // A cliff wall reaches as far as its longer side; a boulder as far as its radius.
    const reach = Math.max(it.radius, Math.max(it.sx, it.sz) * 0.56)
    return !inArchClearing(site, wrapCoord(it.x - px, size), wrapCoord(it.z - pz, size), reach)
  })
}

export interface OutcropStats {
  total: number
  visible: number
  byArchetype: [number, number, number, number]
  visibleByArchetype: [number, number, number, number]
  solid: number
  drawCalls: number
  triangles: number
  visibleTriangles: number
}

const STREAM_ACTIVATE_R = 190
const STREAM_PRUNE_R = 240
const STREAM_STEP = 8
const MOVER_ACTIVATE_R = 100
const MOVER_PRUNE_R = 135
const MOVER_POLL_TICKS = 15

/** Close shadow-caster frustum bypass radius on desktop so side shadows never pop in/out. */
const DESKTOP_SHADOW_KEEP_SQ = 220 * 220
/** Default maximum horizontal draw distance (metres) when curved horizon does not clip sooner. */
const DEFAULT_DRAW_DISTANCE = 1350
/** Camera movement threshold (m) before re-compacting visible instances. */
const CULL_MOVE_STEP = 6
/** Camera forward-dot threshold (~5 deg turn) before re-compacting visible instances. */
const CULL_TURN_DOT = 0.996

/** Mobile visible triangle budget cap so high-detail LOD1 cliff walls stay strictly within Phone Medium budgets. */
const MOBILE_VISIBLE_TRI_BUDGET = 13_800

interface SolidOutcropSpec {
  x: number
  y: number
  z: number
  item: TerrainOutcropping | GraniteInstance
  geometry: THREE.BufferGeometry
  collider: RAPIER.Collider | null
  wx: number
  wz: number
}

interface RecipeAssets {
  geometries: [THREE.BufferGeometry, THREE.BufferGeometry, THREE.BufferGeometry, THREE.BufferGeometry]
  matBundle: OutcropMaterialBundle
}

interface MobilePick {
  index: number
  batch: ArchetypeBatch
  distance: number
  selected: boolean
}

interface ArchetypeBatch {
  archetype: OutcropArchetype
  mesh: THREE.InstancedMesh
  items: TerrainOutcropping[]
  triPerInst: number
  picks: MobilePick[]
}

const usesButtresses = (recipe: OutcropRecipe) => recipe.id === 'alpine-granite'

/** Which rock this is, from one layout of a world to the next. */
const at = (it: { x: number; z: number }) => it.x + ',' + it.z
/** Whether changed ground may lie under a cliff, or beside it where its foot is shaded. */
const touched = (it: TerrainOutcropping, changed: GroundTiles) => changed.touches(it.x, it.z, Math.max(it.radius, it.sx, it.sz) * 1.5 + 8)

export class TerrainOutcroppings implements System {
  readonly group = new THREE.Group()
  private readonly recipeAssets = new Map<string, RecipeAssets>()
  private activeRecipe: OutcropRecipe | null = null
  /** What stands, as laid out: compared before a reshape rebuilds any of it. Put another list here and rockOver() answers for that one. */
  private items: readonly TerrainOutcropping[] = []
  private batches: ArchetypeBatch[] = []
  private readonly candidates: MobilePick[] = []
  private talus?: ShoreBoulders
  private stones: readonly GraniteInstance[] = []
  private snow = ''
  /** The cliffs' talus as drawn, collided and listed for bots: one array feeds all three (#821). */
  talusStones: readonly GraniteInstance[] = []
  /** The clefts' fallen blocks and scree (#820), drawn, collided and listed with the talus. */
  fissureStones: readonly GraniteInstance[] = []
  private cliffView: CliffView | null = null
  private cliffRock: CliffRock | null = null
  private solidSpecs: SolidOutcropSpec[] = []
  private solidObstaclesList: TerrainStaticObstacle[] = []
  private size = 0
  private drawDistance = DEFAULT_DRAW_DISTANCE
  private lastCamX = NaN
  private lastCamY = NaN
  private lastCamZ = NaN
  private lastFwdX = NaN
  private lastFwdY = NaN
  private lastFwdZ = NaN
  private lastInvR = NaN
  private lastEyeAngle = NaN
  private lastProjectionX = NaN
  private lastProjectionY = NaN
  private cullDirty = true
  private syncX = NaN
  private syncZ = NaN
  private moverSyncTick = 0
  private lastMoverCount = 0
  private moverCoords = new Float64Array(0)
  private readonly syncPos = { x: 0, y: 0, z: 0 }
  private readonly matScratch = new THREE.Matrix4()
  private readonly quatScratch = new THREE.Quaternion()
  private readonly eulerScratch = new THREE.Euler()
  private readonly posScratch = new THREE.Vector3()
  private readonly scaleScratch = new THREE.Vector3()
  private readonly fwdScratch = new THREE.Vector3()
  private readonly frustum = new THREE.Frustum()
  private readonly projScreen = new THREE.Matrix4()
  private readonly box = new THREE.Box3()
  private lastActive = false
  stats: OutcropStats = emptyStats()

  constructor(
    private readonly scene: THREE.Scene,
    private readonly world: RAPIER.World,
    private readonly sampler: HeightSampler,
    private readonly camera: THREE.Camera,
    private readonly recipes: readonly OutcropRecipe[],
    private readonly streamColliders = false,
  ) {
    this.group.name = 'terrain-outcroppings'
    freezeMatrix(this.group)
    this.scene.add(this.group)
    this.rebuild()
  }

  get active(): boolean {
    return this.lastActive
  }

  get material(): THREE.MeshStandardNodeMaterial | null {
    const recipe = this.activeRecipe ?? this.recipes[0]
    return recipe ? this.ensureRecipeAssets(recipe).matBundle.material : null
  }

  /** Forward optional biome PBR array hook to the active (or first registered) recipe material. */
  setPbrRockArray(tex: THREE.Texture | null): void {
    const recipe = this.activeRecipe ?? this.recipes[0]
    if (!recipe) return
    this.ensureRecipeAssets(recipe).matBundle.setPbrRockArray?.(tex)
  }

  obstacles(): readonly TerrainStaticObstacle[] {
    return this.solidObstaclesList
  }

  /** Whether a cliff's rock stands above the ground within `r` of a spot: all of it, where obstacles() has a circle in the middle (#820). */
  rockOver(x: number, z: number, r: number): boolean {
    if (!this.cliffView) return false // Only Alpine has these cliffs.
    // Made when first asked about a list, so whatever lays the cliffs out anew need not remember it.
    if (this.cliffRock?.cliffs !== this.items) this.cliffRock = new CliffRock(this.items, this.batches[0].mesh.geometry, this.sampler)
    return this.cliffRock.over(x, z, r)
  }

  /**
   * Whether a crag or a fallen stone is drawn over the disc. `obstacles()` gives a cliff the disc a vehicle steers
   * round, about half its width; this is its whole footprint, long side along the cliff. Asked while planning only.
   */
  drawnOver(x: number, z: number, radius: number): boolean {
    const size = this.size
    for (const batch of this.batches) for (const it of batch.items) {
      const dx = wrapDelta(x, it.x, size), dz = wrapDelta(z, it.z, size), s = Math.sin(it.yaw), c = Math.cos(it.yaw)
      if (((dx * c - dz * s) / (it.sx + radius)) ** 2 + ((dx * s + dz * c) / (it.sz + radius)) ** 2 < 1) return true
    }
    for (const stone of this.talusStones) if (wrapDelta(x, stone.x, size) ** 2 + wrapDelta(z, stone.z, size) ** 2 < (stone.radius + radius) ** 2) return true
    return false
  }

  setDrawDistance(distance: number): void {
    const next = Math.max(260, effectiveFarObjectCap(DEFAULT_DRAW_DISTANCE, distance))
    if (next !== this.drawDistance) {
      this.drawDistance = next
      this.cullDirty = true
    }
  }

  private ensureRecipeAssets(recipe: OutcropRecipe): RecipeAssets {
    const mobile = resolvedQualityProfile() === 'mobile'
    const key = usesButtresses(recipe) && mobile ? recipe.id + ':mobile' : recipe.id
    let assets = this.recipeAssets.get(key)
    if (!assets) {
      assets = {
        geometries: [
          recipe.buildGeometry(0, mobile),
          recipe.buildGeometry(1, mobile),
          recipe.buildGeometry(2, mobile),
          recipe.buildGeometry(3, mobile),
        ],
        matBundle: recipe.createMaterial(mobile),
      }
      this.recipeAssets.set(key, assets)
    }
    return assets
  }

  rebuild(changed: GroundTiles | null = null): void {
    for (const _ of this.rebuildSteps(changed)) { /* All of it now. */ }
  }

  /**
   * The same, a piece at a time: laying the cliffs out is most of the work, and touches nothing that
   * stands. `changed` is where a reshape moved the ground (null: another world). Cliffs and talus that
   * come out as they are, on ground that did not move, keep their meshes and colliders (#542).
   */
  *rebuildSteps(changed: GroundTiles | null = null): Generator<undefined> {
    const data = this.sampler.data
    const recipe = this.recipes.find(r => r.matches(data)) ?? null
    const procedural = !!recipe && usesButtresses(recipe)
    const anchors = recipe ? recipe.plant(data, this.sampler) : []
    yield
    const composed = procedural ? composeBands(this.sampler, anchors) : anchors
    // The world arch (#993) keeps its plinth and corridor. Absent while `world.arch` is off: the same list.
    const items = data.worldArch ? outsideArchClearing(composed, data.worldArch, data.size) : composed
    yield
    const assets = recipe && items.length ? this.ensureRecipeAssets(recipe) : null
    // Planted, then cleared of stones buried in any cliff (#821); survivors keep their poses.
    // The clefts' fallen blocks and scree (#820) join the same batch: no draw of their own. They are
    // planted after the cliffs' talus, so that keeps its poses, and cleared of cliffs the same way.
    const fallen = procedural && assets ? this.fallenFromClefts(data) : []
    const debris = procedural && assets ? outsideCliffs([...plantTalus(data, this.sampler, items), ...fallen], items, assets.geometries[0], data.size) : []
    const snow = snowKey(data)
    const kept = changed && recipe === this.activeRecipe && data.size === this.size && snow === this.snow ? changed : null
    if (kept && this.stands(items, debris, kept)) {
      assets?.matBundle.syncTerrain?.(data)
      return
    }
    yield
    if (kept && procedural && assets && this.batches[0]?.mesh.geometry === assets.geometries[0]) {
      const old = new Map(this.items.map(it => [at(it), it]))
      const sites = items.map(it => { const was = old.get(at(it)); return was && !touched(it, kept) && sameValue(was, it, true) ? was : it })
      if (assets.matBundle.rebakeContacts) yield* assets.matBundle.rebakeContacts(this.sampler, sites, assets.geometries[0])
      assets.matBundle.syncTerrain?.(data)
      this.adopt(sites, debris, fallen, assets, kept)
      return
    }
    this.clear()
    this.size = data.size
    this.activeRecipe = recipe
    this.items = items
    this.snow = snow
    if (!recipe) return
    this.lastActive = items.length > 0
    if (!items.length) return

    this.group.name = recipe.groupName
    const { geometries, matBundle } = this.ensureRecipeAssets(recipe)
    matBundle.syncTerrain?.(data)
    matBundle.bakeContacts?.(this.sampler, items, geometries[0])
    if (procedural) this.cliffView = new CliffView()

    if (procedural) this.setTalus(debris, fallen)
    this.setSolids(items, debris, procedural ? [geometries[0], geometries[0], geometries[0], geometries[0]] : geometries)

    const mobile = resolvedQualityProfile() === 'mobile'
    for (let arch = 0; arch < OUTCROP_ARCHETYPES; arch++) {
      const list = items.filter(it => it.archetype === arch)
      if (!list.length && !procedural) continue
      const geo = geometries[arch]
      // Alpine retains the source buckets for diagnostics, but any visible
      // site may be compacted into any of the four distance batches. They hold
      // as many as a world may have, so a brush stroke needs no new mesh (#542).
      const mesh = new THREE.InstancedMesh(geo, matBundle.material, procedural ? MAX_PIECES : list.length)
      mesh.name = `${recipe.meshPrefix}-${arch}`
      // Uniform shadow flags across all archetypes: strictly 1 WebGPU pipeline on mobile.
      mesh.receiveShadow = true
      mesh.castShadow = !mobile
      for (let i = 0; !procedural && i < list.length; i++) {
        const it = list[i]
        this.writeInstanceMatrix(mesh, i, it, it.x, it.z)
      }
      mesh.count = procedural ? 0 : list.length
      mesh.instanceMatrix.needsUpdate = true
      // Compaction moves instances across the planet seam. The original aggregate
      // sphere is stale there. update() already culls each wrapped placement.
      mesh.frustumCulled = false
      freezeMatrix(mesh)
      this.group.add(mesh)
      const triPerInst = Math.round((geo.index ? geo.index.count : geo.getAttribute('position').count) / 3)
      this.batches.push({ archetype: arch as OutcropArchetype, mesh, items: [], triPerInst, picks: [] })
    }
    this.fillBatches(items, procedural)
    markStaticCurveTree(this.group)
    if (procedural) this.refreshVisibility()
  }

  private stands(items: readonly TerrainOutcropping[], debris: readonly GraniteInstance[], changed: GroundTiles): boolean {
    return sameValue(this.items, items, true) && !items.some(it => touched(it, changed)) && this.talusStands(debris, changed)
  }

  private talusStands(debris: readonly GraniteInstance[], changed: GroundTiles): boolean {
    return sameValue(this.stones, debris, true) && !debris.some(s => changed.touches(s.x, s.z, s.radius + 8))
  }

  /**
   * The cliffs of the same world after a brush stroke, in the meshes that stand: a mesh made while somebody
   * plays costs the renderer a program for it (#542). `sites` that came out as they were are the old ones.
   */
  private adopt(sites: TerrainOutcropping[], debris: GraniteInstance[], fallen: readonly GraniteInstance[], assets: RecipeAssets, changed: GroundTiles): void {
    this.items = sites
    this.lastActive = sites.length > 0
    if (!this.talusStands(debris, changed)) this.setTalus(debris, fallen)
    const shell = assets.geometries[0]
    this.setSolids(sites, debris, [shell, shell, shell, shell])
    this.fillBatches(sites, true)
    this.refreshVisibility()
  }

  private fallenFromClefts(data: TerrainData): GraniteInstance[] {
    const trees = forestOccupancy(data), sampler = this.sampler, arch = data.worldArch
    return plantFissureDebris(data, sampler, (x, z, r) =>
      (!!arch && inArchClearing(arch, wrapCoord(x - arch.pose.p[0], data.size), wrapCoord(z - arch.pose.p[2], data.size), r)) || trees.overlaps(x, z, r, 0.3) || !!waterBodyAt(data, x, z, sampler.heightAt(x, z) - 2, 0, 1), fissureDebrisShare.value)
  }

  /** `fallen`: those of the stones that came from a cleft. */
  private setTalus(debris: GraniteInstance[], fallen: readonly GraniteInstance[]): void {
    const fromClefts = new Set(fallen)
    this.stones = debris
    this.talusStones = fallen.length ? debris.filter(s => !fromClefts.has(s)) : debris
    this.fissureStones = debris.filter(s => fromClefts.has(s))
    if (!debris.length) { this.talus?.clear(); return }
    this.talus ??= new ShoreBoulders(this.scene, true)
    this.talus.group.name = 'granite-talus'
    this.talus.rebuild(debris, this.sampler.data.size, this.sampler)
  }

  /** What is solid and what bots drive round. A rock that stood here already keeps its body: something may lean on it. */
  private setSolids(items: readonly TerrainOutcropping[], debris: readonly GraniteInstance[], shells: RecipeAssets['geometries']): void {
    const stood = new Map(this.solidSpecs.map(s => [at(s.item), s]))
    this.solidSpecs = []
    this.solidObstaclesList = []
    const stand = (it: TerrainOutcropping | GraniteInstance, geometry: THREE.BufferGeometry) => {
      const old = stood.get(at(it))
      if (!old || !sameValue(old.item, it, true)) { this.addSolidCollider(it, geometry); return }
      stood.delete(at(it))
      old.item = it
      this.solidSpecs.push(old)
    }
    for (const it of items) if (it.solid) {
      stand(it, shells[it.archetype])
      const radius = it.archetype <= 1 ? Math.max(2.5, Math.min(it.sx, it.sz) * 0.56) : it.radius * 0.88 + 0.6
      this.solidObstaclesList.push({ x: it.x, z: it.z, radius, topY: it.topY })
    }
    for (const stone of debris) if (stone.solid) {
      stand(stone, this.talus!.colliderShape(stone.form))
      this.solidObstaclesList.push({ x: stone.x, z: stone.z, radius: stone.radius, topY: stone.y + stone.sy })
    }
    for (const { collider } of stood.values()) if (collider?.isValid()) this.world.removeCollider(collider, true)
    // Streamed bodies are made as somebody comes near: look again from where they are.
    this.syncX = this.syncZ = NaN
  }

  private fillBatches(items: readonly TerrainOutcropping[], procedural: boolean): void {
    const count: [number, number, number, number] = [0, 0, 0, 0]
    let triangles = 0
    for (const batch of this.batches) {
      batch.items = items.filter(it => it.archetype === batch.archetype)
      batch.picks = batch.items.map((_, index) => ({ index, batch, distance: 0, selected: false }))
      count[batch.archetype] = batch.items.length
      triangles += (procedural ? this.batches[0].triPerInst : batch.triPerInst) * batch.items.length
    }
    this.stats = {
      total: items.length, visible: items.length, byArchetype: count, visibleByArchetype: [...count],
      solid: this.solidSpecs.length, drawCalls: this.batches.length, triangles, visibleTriangles: triangles,
    }
    this.cullDirty = true
  }

  private writeInstanceMatrix(mesh: THREE.InstancedMesh, i: number, it: TerrainOutcropping, wx: number, wz: number, morph = 0): void {
    this.eulerScratch.set(it.pitch, it.yaw, it.roll, 'YXZ')
    this.quatScratch.setFromEuler(this.eulerScratch)
    this.matScratch.compose(
      this.posScratch.set(wx, it.y, wz),
      this.quatScratch,
      this.scaleScratch.set(it.sx, it.sy, it.sz),
    )
    mesh.setMatrixAt(i, this.matScratch)
    const tile = mesh.geometry.getAttribute('cliffTile')
    if (tile) {
      // The cliff shells are upright. Rotate and scale local morph offsets
      // with the same yaw as the instance, independently of tile translation.
      const m = this.matScratch.elements
      tile.setXYZ(i, wx - it.x, wz - it.z, it.sy * morph)
      const ground = it.ground!
      mesh.geometry.getAttribute('cliffGround').setXYZW(i, ground.x, ground.y, ground.z, ground.w)
      const dip = it.dipCorrection ?? 0
      mesh.geometry.getAttribute('cliffDip').setXY(i, dip, dip * morph)
      mesh.geometry.getAttribute('cliffMorph').setXYZW(i, m[0] * morph, m[8] * morph, m[2] * morph, m[10] * morph)
    }
  }

  private makeColliderDesc(s: SolidOutcropSpec, tx: number, tz: number): RAPIER.ColliderDesc {
    const it = s.item
    this.eulerScratch.set(it.pitch, it.yaw, it.roll, 'YXZ')
    return graniteCollider(graniteSurface(s.geometry, it))
      .setRotation(this.quatScratch.setFromEuler(this.eulerScratch))
      .setTranslation(tx, it.y, tz).setFriction(0.85).setRestitution(0.12)
  }

  private addSolidCollider(it: TerrainOutcropping | GraniteInstance, geometry: THREE.BufferGeometry): void {
    const spec: SolidOutcropSpec = {
      x: it.x, y: it.y, z: it.z, item: it, geometry,
      collider: null, wx: NaN, wz: NaN,
    }
    if (this.streamColliders) {
      this.solidSpecs.push(spec)
      return
    }
    spec.collider = this.world.createCollider(this.makeColliderDesc(spec, it.x, it.z))
    spec.wx = it.x
    spec.wz = it.z
    this.solidSpecs.push(spec)
  }

  syncColliders(px: number, pz: number, movers?: readonly RAPIER.RigidBody[]): void {
    if (!this.solidSpecs.length || !Number.isFinite(px + pz)) return
    const size = this.size
    const pos = this.syncPos

    if (!this.streamColliders) {
      if (Math.abs(px - this.syncX) < STREAM_STEP && Math.abs(pz - this.syncZ) < STREAM_STEP) return
      this.syncX = px
      this.syncZ = pz
      for (let i = 0; i < this.solidSpecs.length; i++) {
        const s = this.solidSpecs[i]
        const wx = nearestImage(s.x, px, size)
        const wz = nearestImage(s.z, pz, size)
        if (wx === s.wx && wz === s.wz) continue
        s.wx = wx
        s.wz = wz
        if (s.collider && s.collider.isValid()) {
          pos.x = wx; pos.y = s.y; pos.z = wz
          s.collider.setTranslation(pos)
        }
      }
      return
    }

    const moved = !(Math.abs(px - this.syncX) < STREAM_STEP && Math.abs(pz - this.syncZ) < STREAM_STEP)
    const moverCount = movers?.length ?? 0
    if (!moved) {
      if (moverCount === 0) {
        if (this.lastMoverCount === 0) return
        this.lastMoverCount = 0
        this.moverSyncTick = 0
      } else if (moverCount === this.lastMoverCount) {
        if (++this.moverSyncTick < MOVER_POLL_TICKS) return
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
        const m = movers[i]
        if (!m.isValid()) continue
        const t = m.translation()
        this.moverCoords[activeMovers * 2] = t.x
        this.moverCoords[activeMovers * 2 + 1] = t.z
        activeMovers++
      }
    }

    const actSq = STREAM_ACTIVATE_R * STREAM_ACTIVATE_R
    const pruneSq = STREAM_PRUNE_R * STREAM_PRUNE_R
    const mActSq = MOVER_ACTIVATE_R * MOVER_ACTIVATE_R
    const mPruneSq = MOVER_PRUNE_R * MOVER_PRUNE_R

    for (let i = 0; i < this.solidSpecs.length; i++) {
      const s = this.solidSpecs[i]
      const wx = nearestImage(s.x, px, size)
      const wz = nearestImage(s.z, pz, size)
      const pd2 = (wx - px) * (wx - px) + (wz - pz) * (wz - pz)
      let tx = wx, tz = wz, keep = false

      if (s.collider !== null) {
        if (pd2 <= pruneSq) keep = true
        else if (activeMovers > 0) {
          for (let j = 0; j < activeMovers; j++) {
            const mx = this.moverCoords[j * 2], mz = this.moverCoords[j * 2 + 1]
            const mwx = nearestImage(s.x, mx, size), mwz = nearestImage(s.z, mz, size)
            if ((mwx - mx) * (mwx - mx) + (mwz - mz) * (mwz - mz) <= mPruneSq) {
              tx = mwx; tz = mwz; keep = true; break
            }
          }
        }
        if (!keep) {
          if (s.collider.isValid()) this.world.removeCollider(s.collider, true)
          s.collider = null; s.wx = NaN; s.wz = NaN
        } else if (tx !== s.wx || tz !== s.wz) {
          s.wx = tx; s.wz = tz
          if (s.collider.isValid()) {
            pos.x = tx; pos.y = s.y; pos.z = tz
            s.collider.setTranslation(pos)
          }
        }
      } else {
        if (pd2 <= actSq) keep = true
        else if (activeMovers > 0) {
          for (let j = 0; j < activeMovers; j++) {
            const mx = this.moverCoords[j * 2], mz = this.moverCoords[j * 2 + 1]
            const mwx = nearestImage(s.x, mx, size), mwz = nearestImage(s.z, mz, size)
            if ((mwx - mx) * (mwx - mx) + (mwz - mz) * (mwz - mz) <= mActSq) {
              tx = mwx; tz = mwz; keep = true; break
            }
          }
        }
        if (keep) {
          s.collider = this.world.createCollider(this.makeColliderDesc(s, tx, tz))
          s.wx = tx; s.wz = tz
        }
      }
    }
  }

  /** Force an immediate spherical horizon + frustum compaction on the next or current frame. */
  refreshVisibility(): void {
    this.cullDirty = true
    this.update()
  }

  /**
   * Spherical horizon + curve-drop frustum compaction: wraps each planet-wide outcropping to its
   * nearest tile image, culls everything over the curved horizon or outside the padded view
   * frustum, compacts visible matrices into slots 0..visibleCount-1, and updates `mesh.count`.
   * Zero per-frame heap allocations; keeps <= 4 draw calls.
   */
  update(): void {
    if (!this.batches.length || this.size <= 0) return
    const cam = this.camera
    const camX = cam.position.x
    const camY = cam.position.y
    const camZ = cam.position.z
    this.talus?.update(camX, camZ)
    const hs = horizonState()

    cam.getWorldDirection(this.fwdScratch)
    const fx = this.fwdScratch.x
    const fy = this.fwdScratch.y
    const fz = this.fwdScratch.z

    const movedSq = (camX - this.lastCamX) ** 2 + (camY - this.lastCamY) ** 2 + (camZ - this.lastCamZ) ** 2
    const turnDot = fx * this.lastFwdX + fy * this.lastFwdY + fz * this.lastFwdZ
    const horizonChanged = hs.invR !== this.lastInvR || Math.abs(hs.eyeAngleMargin - this.lastEyeAngle) > 0.004
    const projection = cam.projectionMatrix.elements
    const resized = projection[0] !== this.lastProjectionX || projection[5] !== this.lastProjectionY
    const cliffs = this.cliffView
    const step = cliffs ? 0.35 : CULL_MOVE_STEP
    if (!this.cullDirty && !resized && !horizonChanged && movedSq < step * step && turnDot >= CULL_TURN_DOT) {
      return
    }

    this.cullDirty = false
    this.lastCamX = camX
    this.lastCamY = camY
    this.lastCamZ = camZ
    this.lastFwdX = fx
    this.lastFwdY = fy
    this.lastFwdZ = fz
    this.lastInvR = hs.invR
    this.lastEyeAngle = hs.eyeAngleMargin
    this.lastProjectionX = projection[0]
    this.lastProjectionY = projection[5]

    // Build frustum when the camera has a real projection matrix (tests with bare cameras skip frustum safely).
    const useFrustum = cam.projectionMatrix.elements[0] !== 0
    if (useFrustum) {
      this.projScreen.multiplyMatrices(cam.projectionMatrix, cam.matrixWorldInverse)
      this.frustum.setFromProjectionMatrix(this.projScreen)
    }

    const size = this.size
    const curved = hs.invR > 0
    const inv2R = curved ? 0.5 / hs.R : 0
    const mobile = resolvedQualityProfile() === 'mobile'
    const maxDist = mobile ? Math.min(this.drawDistance, 1120) : this.drawDistance
    const pad = 26
    this.candidates.length = 0

    let totalVis = 0
    let totalVisTris = 0
    let activeDraws = 0
    const visByArch = this.stats.visibleByArchetype
    visByArch.fill(0)
    if (cliffs) cliffs.count = 0

    for (let b = 0; b < this.batches.length; b++) {
      const batch = this.batches[b]
      const mesh = batch.mesh
      const items = batch.items
      const keepCloseShadows = mesh.castShadow
      let vis = 0

      for (let i = 0; i < items.length; i++) {
        const it = items[i]
        const wx = nearestImage(it.x, camX, size)
        const wz = nearestImage(it.z, camZ, size)
        const dx = wx - camX
        const dz = wz - camZ
        const d2 = dx * dx + dz * dz
        const limit = maxDist + it.radius
        if (d2 > limit * limit) continue

        // Exact conservative spherical horizon test: hides everything behind the curved planet.
        if (curved && overHorizon(wx, wz, it.radius + 10, it.topY + 6)) continue

        // Curve-drop padded frustum test (preserving close desktop shadow casters so side shadows never pop).
        if (useFrustum && (!keepCloseShadows || d2 >= DESKTOP_SHADOW_KEEP_SQ)) {
          const hdx = wx - hs.x
          const hdz = wz - hs.z
          const farCorner = Math.hypot(hdx, hdz) + it.radius
          const drop = inv2R > 0 ? Math.min(hs.R, farCorner * farCorner * inv2R) : 0
          // The camera can turn by almost five degrees before the next compact.
          const rPad = it.radius + pad + Math.sqrt(d2) * 0.09
          this.box.min.set(wx - rPad, it.skirtBottomY - drop - pad, wz - rPad)
          this.box.max.set(wx + rPad, it.topY + pad, wz + rPad)
          if (!this.frustum.intersectsBox(this.box)) continue
        }

        if (cliffs) {
          cliffs.add(it, wx, wz, d2, camY)
          visByArch[it.archetype]++
        } else if (mobile) {
          // Spend the shared budget by distance to the rock, across all four
          // archetypes. Give the last frame's picks a small lead in a tie.
          const pick = batch.picks[i]
          pick.distance = Math.sqrt(d2) - it.radius - (pick.selected ? CULL_MOVE_STEP : 0)
          this.candidates.push(pick)
        } else {
          this.writeInstanceMatrix(mesh, vis++, it, wx, wz)
        }
      }
      mesh.count = vis
    }

    if (cliffs) {
      const scale = mobile ? cliffs.scale(this.batches, MOBILE_VISIBLE_TRI_BUDGET) : 1
      for (let i = 0; i < cliffs.count; i++) {
        const lod = cliffs.lod(i, mobile, scale)
        const { mesh } = this.batches[lod]
        this.writeInstanceMatrix(mesh, mesh.count++, cliffs.sites[i], cliffs.x[i], cliffs.z[i],
          cliffs.morph(i, lod, mobile, scale))
      }
    } else if (mobile) {
      let remaining = MOBILE_VISIBLE_TRI_BUDGET
      this.candidates.sort((a, b) => a.distance - b.distance)
      for (const batch of this.batches) for (const pick of batch.picks) pick.selected = false
      for (const pick of this.candidates) {
        const cost = pick.batch.triPerInst
        if (cost > remaining) continue
        pick.selected = true
        remaining -= cost
      }
    }

    for (const batch of this.batches) {
      const mesh = batch.mesh
      // Preserve planting order in the buffer as the distance ranking changes.
      if (!cliffs && mobile) for (const pick of batch.picks) {
        if (!pick.selected) continue
        const it = batch.items[pick.index]
        this.writeInstanceMatrix(mesh, mesh.count++, it, nearestImage(it.x, camX, size), nearestImage(it.z, camZ, size))
      }
      const vis = mesh.count
      mesh.visible = vis > 0
      if (vis > 0) {
        mesh.instanceMatrix.needsUpdate = true
        const tile = mesh.geometry.getAttribute('cliffTile')
        if (tile) tile.needsUpdate = true
        const morph = mesh.geometry.getAttribute('cliffMorph')
        if (morph) morph.needsUpdate = true
        const ground = mesh.geometry.getAttribute('cliffGround')
        if (ground) ground.needsUpdate = true
        const dip = mesh.geometry.getAttribute('cliffDip')
        if (dip) dip.needsUpdate = true
        activeDraws++
      }
      if (!cliffs) visByArch[batch.archetype] = vis
      totalVis += vis
      totalVisTris += vis * batch.triPerInst
    }

    this.stats.visible = totalVis
    this.stats.visibleByArchetype = visByArch
    this.stats.visibleTriangles = totalVisTris
    this.stats.drawCalls = activeDraws
  }

  /**
   * Before a covered draw: give every batch with nothing in view one piece to draw (#1045).
   *
   * three shares one shader graph between instanced meshes only while the geometry's attributes
   * and the instance matrix fit in eight vertex buffers (Instance.js, canReferenceInstanceData).
   * The cliff shell carries eight attributes of its own, so each distance batch builds a graph of
   * its own for the picture and for every sun shadow cascade the first time it is drawn. A batch
   * with no instance is not drawn at all. The farthest batch is empty at most entries, and was
   * first drawn, and built, when the camera next saw a distant wall: the production probe caught
   * it at a vehicle switch. The next update() compacts the batches to what is really in view.
   */
  prepareCoveredDraw(): void {
    this.talus?.prepareCovered()
    const first = this.batches.find(batch => batch.items.length > 0)?.items[0]
    for (const batch of this.batches) {
      const mesh = batch.mesh
      if (mesh.count > 0) continue
      // A cliff batch draws any site, so the world's first serves it; other recipes draw their own list.
      const it = this.cliffView ? first : batch.items[0]
      if (!it) continue
      this.writeInstanceMatrix(mesh, 0, it, it.x, it.z)
      mesh.count = 1
      mesh.instanceMatrix.needsUpdate = true
      for (const name of ['cliffTile', 'cliffMorph', 'cliffGround', 'cliffDip']) {
        const attribute = mesh.geometry.getAttribute(name)
        if (attribute) attribute.needsUpdate = true
      }
    }
    this.cullDirty = true
  }

  /** Every batch and every talus level for covered shader precompile: each cliff batch has shader graphs of its own. */
  *precompileMeshes(): Iterable<THREE.Mesh> {
    if (this.talus) yield* this.talus.precompileMeshes()
    for (const batch of this.batches) yield batch.mesh
  }

  precompileQualityMeshes(): Iterable<THREE.Mesh> {
    return this.precompileMeshes()
  }

  private clear(): void {
    this.talus?.clear()
    this.talusStones = []
    this.items = []
    this.stones = []
    this.fissureStones = []
    this.cliffView = null
    this.cliffRock = null
    for (let i = 0; i < this.solidSpecs.length; i++) {
      const c = this.solidSpecs[i].collider
      if (c && c.isValid()) this.world.removeCollider(c, true)
    }
    this.solidSpecs = []
    this.solidObstaclesList = []
    this.syncX = NaN
    this.syncZ = NaN
    this.moverSyncTick = 0
    this.lastMoverCount = 0
    for (let i = 0; i < this.batches.length; i++) {
      this.group.remove(this.batches[i].mesh)
      retire(this.batches[i].mesh)
    }
    this.batches = []
    this.candidates.length = 0
    this.activeRecipe = null
    this.lastActive = false
    this.cullDirty = true
    this.stats = emptyStats()
  }

  dispose(): void {
    this.talus?.dispose()
    this.talus = undefined
    this.clear()
    for (const assets of this.recipeAssets.values()) {
      for (let i = 0; i < assets.geometries.length; i++) assets.geometries[i].dispose()
      assets.matBundle.material.dispose()
    }
    this.recipeAssets.clear()
    this.group.parent?.remove(this.group)
  }
}

function emptyStats(): OutcropStats {
  return {
    total: 0,
    visible: 0,
    byArchetype: [0, 0, 0, 0],
    visibleByArchetype: [0, 0, 0, 0],
    solid: 0,
    drawCalls: 0,
    triangles: 0,
    visibleTriangles: 0,
  }
}
