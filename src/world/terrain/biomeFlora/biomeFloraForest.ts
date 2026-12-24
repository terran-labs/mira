import * as T from 'three/webgpu'
import { nearestImage } from '../../../../shared/wrap'
import { resolvedQualityProfile } from '../../../core/quality'
import { composeTiltedMatrix } from '../astraFloraPhysics'
import { PlantShadows } from '../plantShadows'
import { DESERT_SHADOWS } from './biomeFloraMaterial'
import type { DesertFloraSite } from './desertLayout'
import { grow, species, type Tier } from './desertSpecies'

const tiers = ['hero', 'mid', 'far'] as const

export interface DesertVariant {
  species: (typeof species)[number]
  hero: T.BufferGeometry
  mid: T.BufferGeometry
  far: T.BufferGeometry
}

export function buildDesertVariant(name: (typeof species)[number]): DesertVariant {
  return {
    species: name,
    hero: grow(name, 0, 802),
    mid: grow(name, 1, 802),
    far: grow(name, 2, 802),
  }
}

export function buildDesertVariants(): DesertVariant[] {
  return species.map(buildDesertVariant)
}

function batch(geometry: T.BufferGeometry, material: T.Material, count: number, name: string) {
  const mesh = new T.InstancedMesh(geometry, material, count)
  mesh.name = name
  mesh.frustumCulled = false
  mesh.receiveShadow = true
  mesh.visible = false
  mesh.instanceMatrix.setUsage(T.StreamDrawUsage)
  mesh.setColorAt(0, new T.Color())
  mesh.instanceColor!.setUsage(T.StreamDrawUsage)
  mesh.count = 0
  return { mesh, cost: geometry.index!.count / 3 }
}

type Batch = ReturnType<typeof batch>
interface Plant {
  batches: Batch[]
  matrix: T.Matrix4
  color: T.Color
  center: T.Vector3
  radius: number
  distance: number
  tier: Tier
  tilt: T.Quaternion
}

export function emptyStats() {
  return { hero: 0, mid: 0, far: 0, triangles: 0, drawCalls: 0 }
}

/** One instanced draw per visible species and tier. The three meshes share
 * a silhouette and atlas, so the distance tiers need no offscreen bake. */
export class BiomeFloraForest {
  readonly stats = emptyStats()
  readonly tilts: T.Quaternion[] = []
  /** One shape for each plant at every distance: the mid one, or the light one on phones. */
  readonly shadows: PlantShadows
  private readonly batches: Batch[][] = []
  private readonly plants: Plant[] = []
  private readonly visible: Plant[] = []
  private readonly sphere = new T.Sphere()

  constructor(
    group: T.Group,
    private readonly sites: readonly DesertFloraSite[],
    private readonly size: number,
    material: T.Material,
    variants: readonly DesertVariant[] = buildDesertVariants(),
  ) {
    for (const v of variants) {
      const count = Math.max(1, sites.filter(s => s.species === v.species).length)
      const set = tiers.map(t => batch(v[t], material, count, v.species + ' ' + t))
      for (const b of set) group.add(b.mesh)
      this.batches.push(set)
    }
    this.shadows = new PlantShadows(group, DESERT_SHADOWS)
    const phone = resolvedQualityProfile() === 'mobile'
    const casts = variants.map(v => this.shadows.kind(v.species, phone ? v.far : v.mid, material))
    for (const s of sites) {
      const batches = this.batches[species.indexOf(s.species)]
      const bounds = batches[0].mesh.geometry.boundingSphere!
      const matrix = new T.Matrix4().makeRotationY(s.yaw).scale(new T.Vector3(s.girth, s.height, s.girth))
      const tilt = new T.Quaternion()
      this.tilts.push(tilt)
      this.shadows.plant(casts[species.indexOf(s.species)], s.x, s.y, s.z, s.yaw, s.girth, s.height, tilt)
      this.plants.push({
        batches, matrix, color: new T.Color(.85 + .24 * s.tint, .97, 1.1 - .32 * s.tint),
        center: bounds.center.clone().applyMatrix4(matrix),
        radius: bounds.radius * Math.max(s.height, s.girth), distance: 0, tier: 2, tilt,
      })
    }
    this.shadows.ready(size)
  }

  /** Access the mid-tier geometry for a species (index aligned to `species`). */
  speciesGeometry(index: number): T.BufferGeometry | undefined {
    return this.batches[index]?.[1]?.mesh.geometry
  }

  update(eye: T.Vector3, frustum: T.Frustum, range: number, mobile: boolean) {
    const { visible, sphere, stats } = this
    visible.length = 0
    const reach = Math.min(range, mobile ? 320 : 760)
    for (let i = 0; i < this.sites.length; i++) {
      const s = this.sites[i], p = this.plants[i]
      const x = nearestImage(s.x, eye.x, this.size), z = nearestImage(s.z, eye.z, this.size)
      sphere.center.set(x, s.y, z).add(p.center)
      sphere.radius = p.radius
      const d2 = sphere.center.distanceToSquared(eye)
      if (d2 > reach * reach || !frustum.intersectsSphere(sphere)) continue
      composeTiltedMatrix(p.matrix, x, s.y, z, s.yaw, s.girth, s.height, s.girth, p.tilt)
      p.distance = Math.sqrt(d2)
      p.tier = 2
      visible.push(p)
    }
    visible.sort((a, b) => a.distance - b.distance)

    // Reserve distant silhouettes first. Charge only the difference when
    // upgrading, so a grove of large crowns cannot exhaust the phone budget.
    let total = 0
    for (let i = 0; i < visible.length; i++) {
      const cost = visible[i].batches[2].cost
      if (mobile && total + cost > 24000) {
        visible.length = i
        break
      }
      total += cost
    }
    let heroes = 0
    for (const p of visible) {
      if (p.distance > (mobile ? 17 : 40) || heroes >= (mobile ? 6 : 14)) break
      const extra = p.batches[0].cost - p.batches[2].cost
      if (mobile && total + extra > 47500) continue
      p.tier = 0
      total += extra
      heroes++
    }
    for (const p of visible) {
      if (p.distance > (mobile ? 65 : 142)) break
      if (p.tier === 0) continue
      const extra = p.batches[1].cost - p.batches[2].cost
      if (mobile && total + extra > 68000) continue
      p.tier = 1
      total += extra
    }

    stats.triangles = total
    stats.hero = stats.mid = stats.far = stats.drawCalls = 0
    for (const set of this.batches) for (const { mesh } of set) mesh.count = 0
    for (const p of visible) {
      const mesh = p.batches[p.tier].mesh
      mesh.setMatrixAt(mesh.count, p.matrix)
      mesh.setColorAt(mesh.count++, p.color)
      stats[tiers[p.tier]]++
    }
    for (const set of this.batches) for (const { mesh } of set) {
      mesh.visible = mesh.count > 0
      if (!mesh.visible) continue
      stats.drawCalls++
      for (const attr of [mesh.instanceMatrix, mesh.instanceColor!]) {
        attr.clearUpdateRanges()
        attr.addUpdateRange(0, mesh.count * attr.itemSize)
        attr.needsUpdate = true
      }
    }
  }

  dispose() {
    this.shadows.clear()
    for (const set of this.batches) for (const { mesh } of set) {
      mesh.removeFromParent()
      mesh.dispose()
      mesh.geometry.dispose()
    }
  }
}
