import { growTimber, timberOf } from '../timber'
import * as T from 'three/webgpu'
import { nearestImage } from '../../../../shared/wrap'
import { retire } from '../../../core/retire'
import { qualityBudget, resolvedQualityProfile } from '../../../core/quality'
import { addFade, lodLevelMesh, lodWholeShape, placeLod, uploadLod, type LodLevelMesh } from '../../lod/lodInstances'
import { lodEdge, LodField, lodViewFactor, registerLodKind } from '../../lod/lodTransitions'
import { composeTiltedMatrix } from '../astraFloraPhysics'
import { PlantShadows } from '../plantShadows'
import { DESERT_SHADOWS } from './biomeFloraMaterial'
import { resolvedBiomeReach } from '../mireFlora/reach'
import type { DesertFloraSite } from './desertLayout'
import { grow, species } from './desertSpecies'

const tiers = ['hero', 'mid', 'far'] as const

export function desertBatchSize(count: number): number {
  return Math.ceil(count * 1.25) + 8
}

export function desertPlantReach(range: number, mobile: boolean, scale = mobile ? 1 : resolvedBiomeReach()) {
  const safeScale = Number.isFinite(scale) && scale > 0 ? scale : 1
  return Math.min(range, mobile ? 320 : 760 * safeScale)
}

export interface DesertVariant {
  species: (typeof species)[number]
  hero: T.BufferGeometry
  mid: T.BufferGeometry
  far: T.BufferGeometry
}

export function buildDesertVariant(name: (typeof species)[number]): DesertVariant {
  return {
    species: name,
    hero: growTimber(grow, name),
    mid: grow(name, 1, 802),
    far: grow(name, 2, 802),
  }
}

export function buildDesertVariants(): DesertVariant[] {
  return species.map(buildDesertVariant)
}

/**
 * The Desert plants' levels (issue 1015): each plant's own distance for its own height. The
 * small profile draws its full and mid shapes over a shorter reach, which is what holds its cost;
 * before, a count of full plants and a triangle allowance were dealt out nearest first.
 */
const view = { detail: 1, small: false }
export const DESERT_LOD = registerLodKind({
  id: 'desert.flora', levels: tiers, transition: 'dither', shadow: 'separate',
  reaches: () => [(view.small ? 17 : 40) * view.detail, (view.small ? 75 : 142) * view.detail],
})

interface Plant {
  index: number
  batches: LodLevelMesh[]
  matrix: T.Matrix4
  color: T.Color
  center: T.Vector3
  radius: number
  distance: number
  size: number
  tilt: T.Quaternion
}

export function emptyStats() {
  return { hero: 0, mid: 0, far: 0, triangles: 0, drawCalls: 0 }
}

/** One instanced draw per visible species and level. The three meshes share a silhouette and
 * atlas, and a plant changing level is drawn at both while they hand over (`lod/lodInstances.ts`). */
export class BiomeFloraForest {
  readonly stats = emptyStats()
  readonly tilts: T.Quaternion[] = []
  /** One shape for each plant at every distance: the mid one, or the light one on phones. */
  readonly shadows: PlantShadows
  /** Plants part way through a change of level: while any are, update with a still camera too. */
  get fading() { return this.field.fading }
  private field = new LodField(DESERT_LOD, 0)
  private readonly casters: T.BufferGeometry[] = []
  private readonly casts: number[]
  private readonly batches: LodLevelMesh[][] = []
  /** By species: how many plants its meshes have room for. */
  private readonly room: number[]
  private sites: readonly DesertFloraSite[] = []
  private readonly plants: Plant[] = []
  private readonly visible: Plant[] = []
  private readonly sphere = new T.Sphere()

  constructor(
    private readonly group: T.Group,
    sites: readonly DesertFloraSite[],
    private readonly size: number,
    private readonly material: T.Material,
    private readonly variants: readonly DesertVariant[] = buildDesertVariants(),
  ) {
    this.shadows = new PlantShadows(group, DESERT_SHADOWS)
    const phone = resolvedQualityProfile() === 'mobile'
    this.casts = variants.map(v => {
      const shape = lodWholeShape(phone ? v.far : v.mid, 1)
      this.casters.push(shape)
      return this.shadows.kind(v.species, shape, material)
    })
    this.room = variants.map(() => 0)
    this.plant(sites)
  }

  /**
   * Stand these plants in place of the ones there. The meshes stay (#542): with motion vectors their data fills nine vertex
   * buffers, one past what three can share a shader's description over (retire.ts), so each new mesh is described afresh in view.
   * Each has a quarter and eight more to spare from the start, for a pond that takes one tree lets others stand there. Only a species
   * that outgrows that gets new meshes.
   */
  plant(sites: readonly DesertFloraSite[]): void {
    this.variants.forEach((v, i) => {
      const count = Math.max(1, sites.filter(s => s.species === v.species).length), old = this.batches[i]
      if (count <= this.room[i]) return
      const room = this.room[i] = desertBatchSize(count)
      if (old) for (const { mesh } of old) { mesh.removeFromParent(); retire(mesh) }
      const set = this.batches[i] = tiers.map(t => lodLevelMesh(v[t], this.material, room, v.species + ' ' + t))
      for (const b of set) this.group.add(b.mesh)
      addFade(this.casters[i], room)
    })
    this.sites = sites
    this.field = new LodField(DESERT_LOD, sites.length)
    this.plants.length = this.tilts.length = 0
    this.shadows.replant()
    for (const s of sites) {
      const batches = this.batches[species.indexOf(s.species)]
      const bounds = batches[0].mesh.geometry.boundingSphere!
      const matrix = new T.Matrix4().makeRotationY(s.yaw).scale(new T.Vector3(s.girth, s.height, s.girth))
      const tilt = new T.Quaternion()
      this.tilts.push(tilt)
      this.shadows.plant(this.casts[species.indexOf(s.species)], s.x, s.y, s.z, s.yaw, s.girth, s.height, tilt)
      this.plants.push({
        index: this.plants.length, batches, matrix, color: new T.Color(.85 + .24 * s.tint, .97, 1.1 - .32 * s.tint),
        center: bounds.center.clone().applyMatrix4(matrix),
        radius: bounds.radius * Math.max(s.height, s.girth), distance: 0, size: Math.max(s.height, s.girth), tilt,
      })
    }
    this.shadows.ready(this.size, Math.max(...this.room))
  }

  wood(name: typeof species[number]) { return timberOf(grow, name) }

  /** Access the mid-tier geometry for a species (index aligned to `species`). */
  speciesGeometry(index: number): T.BufferGeometry | undefined {
    return this.batches[index]?.[1]?.mesh.geometry
  }

  /** `fov` in degrees; `dt` the seconds since the last update that drew. */
  update(eye: T.Vector3, frustum: T.Frustum, range: number, mobile: boolean, fov: number, dt: number) {
    const { visible, sphere, stats, field } = this
    visible.length = 0
    const reach = desertPlantReach(range,mobile)
    for (let i = 0; i < this.sites.length; i++) {
      const s = this.sites[i], p = this.plants[i]
      const x = nearestImage(s.x, eye.x, this.size), z = nearestImage(s.z, eye.z, this.size)
      sphere.center.set(x, s.y, z).add(p.center)
      sphere.radius = p.radius
      const d2 = sphere.center.distanceToSquared(eye)
      if (d2 > reach * reach || !frustum.intersectsSphere(sphere)) continue
      composeTiltedMatrix(p.matrix, x, s.y, z, s.yaw, s.girth, s.height, s.girth, p.tilt)
      p.distance = Math.sqrt(d2)
      visible.push(p)
    }
    // Nearest first, so near leaves hide far ones before those are shaded. Order only: no level
    // depends on it.
    visible.sort((a, b) => a.distance - b.distance)

    view.small = mobile
    view.detail = qualityBudget(resolvedQualityProfile()).detail
    const reaches = DESERT_LOD.reaches(), zoom = lodViewFactor(fov)
    for (const set of this.batches) for (const { mesh } of set) mesh.count = 0
    stats.triangles = stats.hero = stats.mid = stats.far = stats.drawCalls = 0
    field.begin()
    for (const p of visible) {
      field.step(p.index, p.distance * zoom / p.size, dt, reaches)
      stats.triangles += placeLod(p.batches, field, p.index, p.matrix, p.color, lodEdge(p.distance, reach))
    }
    for (const set of this.batches) set.forEach((level, k) => {
      stats[tiers[k]] += level.mesh.count
      if (uploadLod(level)) stats.drawCalls++
    })
  }

  dispose() {
    this.shadows.clear()
    for (const shape of this.casters) shape.dispose()
    for (const set of this.batches) for (const { mesh } of set) {
      mesh.removeFromParent()
      // Not disposed at once: the shader goes with its last mesh, and the plants of a stroke would compile it again in view (#542).
      retire(mesh)
      mesh.geometry.dispose()
    }
  }
}
