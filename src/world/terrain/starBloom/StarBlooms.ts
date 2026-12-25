import * as T from 'three/webgpu'
import { deferTextureDispose } from '../../../core/textureLifecycle'
import { retire } from '../../../core/retire'
import { nearestImage, wrapCoord, wrapDistance } from '../../../../shared/wrap'
import { qualityLevel, resolvedQualityProfile } from '../../../core/quality'
import { forestOccupancy } from '../forest'
import { laidOnce, madeGround, standing, type WaterIn } from '../madeGround'
import { rng } from '../noise'
import { ROAD_FLAT_HALF } from '../roadConstants'
import type { HeightSampler, Vec3Like } from '../sampler'
import { structuralOccupancy } from '../sceneryOccupancy'
import { materializationPointOf } from '../spawn'
import { LOOK_MIRE } from '../SucculentGroves'
import { bloomGeometry } from './bloomGeometry'
import { bloomSurface, paintVeins } from './bloomSurface'
import { spaceBaseDiscs } from '../../architecture/baseFootprint'

type Site = { x: number; z: number }
type WaterLevel = (x: number, z: number) => number

/** The star blooms of a Mire world, on its ground as it now is (madeGround.ts). `grottos`: as mireSites takes them. */
export function bloomSites(now: HeightSampler, water: WaterIn, grottos: readonly Site[]) {
  const made = madeGround(now)
  const laid = laidOnce(now, `blooms ${grottos.map(g => `${g.x},${g.z}`).join()}`, () => layBlooms(made, (x, z) => water(x, z, made.data), grottos))
  return standing(now, 'blooms', water, laid, () => ({ radius: 3, up: .98, dry: -.7, road: ROAD_FLAT_HALF + 6, trees: 3 }))
}

/** The most clusters, and plants in one. */
const CLUSTERS = 36, CLUSTER = 4, MOST = CLUSTERS * CLUSTER

/** Visual vegetation only. Reservations are local to this planting and never enter physics. */
function layBlooms(sampler: HeightSampler, water: WaterLevel, grottos: readonly Site[]) {
  const { data } = sampler
  const sites: (Site & { y: number; yaw: number; scale: number; phase: number; response: number })[] = []
  if (Math.round(data.settings.look) !== LOOK_MIRE) return sites
  const occupied = structuralOccupancy(data), forest = forestOccupancy(data)
  function reserve(p: Site, radius: number) {
    occupied.register({ x: p.x, z: p.z, radius, category: 'star-bloom clearance', clearance: 0 })
  }
  reserve(materializationPointOf(sampler), 42)
  for (const base of data.spaceBases ?? []) {
    for (const d of spaceBaseDiscs(base)) reserve(d, d.r + 10)
    if (base.featured) reserve(base.featured, 36)
  }
  for (const g of grottos) reserve(g, 32)

  const random = rng(data.seed ^ 0x802), size = data.size
  const normal = new T.Vector3()
  function plant(x: number, z: number, margin: number) {
    const y = sampler.heightAt(x, z)
    const depth = water(x, z) - y
    if (!(depth >= -margin && depth <= .7) || sampler.normalAt(x, z, normal).y < .98) return false
    if (occupied.overlaps(x, z, 3, 3) || forest.overlaps(x, z, 3)) return false
    const site = { x, y: y - .075, z, yaw: random() * Math.PI * 2, scale: .86 + random() * .16,
      phase: random() * Math.PI * 2, response: 0 }
    sites.push(site)
    reserve(site, 1)
    return true
  }
  // Scatter the first root along a shoreline, then follow its bank into the clearing.
  const want = Math.min(CLUSTERS, Math.max(6, Math.round(size / 75)))
  for (let i = 0, clusters = 0; i < 6000 && clusters < want; i++) {
    const x = size * (random() - .5), z = size * (random() - .5)
    if (!plant(x, z, i < 4500 ? .45 : 1.6)) continue
    clusters++
    for (let j = 0, count = 1; j < 12 && count < CLUSTER; j++) {
      const a = random() * Math.PI * 2, r = 7 + random() * 12
      if (plant(wrapCoord(x + r * Math.cos(a), size), wrapCoord(z + r * Math.sin(a), size), 1.8)) count++
    }
  }
  return sites
}

const levels = ['hero', 'mid', 'far'] as const

/**
 * The atlas and material, kept by whoever makes the blooms so a world made again draws them with
 * the meshes already compiled. Shaping the ground makes the world again in play (#542). New ones each time
 * would build their shaders in view: an instanced mesh shares its own with no other.
 */
export interface BloomSkin { atlas: ReturnType<typeof paintVeins>; surface: ReturnType<typeof bloomSurface>; beds: ReturnType<typeof bedsFor> }
export function freeBloomSkin(skin: BloomSkin | undefined): void {
  if (!skin) return
  for (const { mesh } of skin.beds) {
    mesh.removeFromParent()
    retire(mesh)
    mesh.geometry.dispose()
  }
  skin.surface.material.dispose()
  deferTextureDispose(skin.atlas)
}

/** One mesh a level, with room for `most` plants. */
function bedsFor({ material }: ReturnType<typeof bloomSurface>, most: number) {
  return levels.map(level => {
    const geometry = bloomGeometry(level)
    const pose = new T.InstancedBufferAttribute(new Float32Array(most * 4), 4)
    geometry.setAttribute('bloomPose', pose)
    const mesh = new T.InstancedMesh(geometry, material, most)
    mesh.name = 'Mire star-bloom ' + level
    mesh.receiveShadow = true
    // The batch can straddle a tile boundary. Cull each plant by range below.
    mesh.frustumCulled = false
    return { mesh, pose, count: 0, moved: false, changed: false }
  })
}

/** Construct only on world entry. All tiers share one shader, atlas and clock. */
export function createStarBlooms(scene: T.Scene, sampler: HeightSampler, water: WaterIn,
  grottos: readonly Site[], paint = paintVeins, kept?: { skin?: BloomSkin }) {
  const sites = bloomSites(sampler, water, grottos)
  if (!sites.length) return null
  const size = sampler.data.size
  const fresh = (): BloomSkin => { const atlas = paint(802), surface = bloomSurface(atlas); return { atlas, surface, beds: bedsFor(surface, MOST) } }
  const skin = kept ? kept.skin ??= fresh() : fresh()
  const { surface, beds: tiers } = skin
  for (const { mesh, pose } of tiers) {
    // Whatever stood here before is laid anew.
    pose.array.fill(0)
    mesh.visible = false
    mesh.count = 0
    scene.add(mesh)
  }
  const translation = new T.Matrix4()
  const warmPos = new T.Vector3()
  const warmScale = new T.Vector3(0.001, 0.001, 0.001)
  const warmQuat = new T.Quaternion()
  return {
    sites,
    surface,
    *precompileMeshes(camera: T.Camera): Iterable<T.Mesh> {
      // Warm every real LOD tier mesh directly (hero, mid, far) so Three.js WebGPU builds
      // each RenderObject's WGSLNodeBuilder graph behind the loading cover instead of on
      // first encounter in play (#408).
      camera.getWorldDirection(warmPos).multiplyScalar(4).add(camera.position)
      for (const tier of tiers) {
        if (tier.mesh.count === 0) {
          tier.mesh.count = 1
          tier.mesh.setMatrixAt(0, translation.compose(warmPos, warmQuat, warmScale))
          tier.mesh.instanceMatrix.needsUpdate = true
          tier.pose.setXYZW(0, 0, 0.001, 0, 0)
          tier.pose.needsUpdate = true
        }
        yield tier.mesh
      }
    },
    update(dt: number, eye: Vec3Like, player: Vec3Like | undefined, daylight: number) {
      if (!Number.isFinite(eye.x + eye.y + eye.z)) return
      const safeDt = Number.isFinite(dt) && dt > 0 ? dt : 0
      const small = resolvedQualityProfile() === 'mobile' || qualityLevel.value <= 2
      const hero = small ? 13 : 30, mid = small ? 43 : 90, far = small ? 105 : 220
      if (safeDt > 0) {
        surface.seconds.value += safeDt
        if (Number.isFinite(daylight)) surface.daylight.value = daylight
      }
      const validPlayer = player && Number.isFinite(player.x + player.y + player.z) ? player : undefined
      for (const tier of tiers) {
        tier.count = 0
        tier.moved = tier.changed = false
      }
      for (const p of sites) {
        const x = nearestImage(p.x, eye.x, size), z = nearestImage(p.z, eye.z, size)
        const d = Math.hypot(x - eye.x, p.y + 2 - eye.y, z - eye.z)
        if (safeDt > 0) {
          const distance = validPlayer ? Math.hypot(wrapDistance(validPlayer.x, validPlayer.z, p.x, p.z, size), validPlayer.y - p.y) : Infinity
          const target = 1 - T.MathUtils.smoothstep(distance, 4, 17)
          p.response = T.MathUtils.damp(p.response, target, 1.8, safeDt)
          if (Math.abs(p.response - target) < .0001) p.response = target
        }
        if (d > far) continue
        const tier = tiers[d < hero ? 0 : d < mid ? 1 : 2]
        const { mesh, pose } = tier
        const i = tier.count++
        if (pose.getZ(i) !== Math.fround(p.phase) || pose.getY(i) === 0 ||
            mesh.instanceMatrix.array[i * 16 + 12] !== Math.fround(x) ||
            mesh.instanceMatrix.array[i * 16 + 14] !== Math.fround(z)) {
          mesh.setMatrixAt(i, translation.makeTranslation(x, p.y, z))
          tier.moved = true
        }
        if (tier.moved || pose.getW(i) !== Math.fround(p.response)) {
          pose.setXYZW(i, p.yaw, p.scale, p.phase, p.response)
          tier.changed = true
        }
      }
      for (const { mesh, pose, count, moved, changed } of tiers) {
        mesh.visible = count > 0
        mesh.count = count
        if (moved) mesh.instanceMatrix.needsUpdate = true
        if (changed) pose.needsUpdate = true
      }
    },
    dispose() {
      for (const { mesh } of tiers) mesh.removeFromParent()
      if (!kept) freeBloomSkin(skin)
    },
  }
}
