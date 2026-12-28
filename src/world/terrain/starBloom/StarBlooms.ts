import * as T from 'three/webgpu'
import { deferTextureDispose } from '../../../core/textureLifecycle'
import { nearestImage, wrapCoord, wrapDistance } from '../../../../shared/wrap'
import { qualityBudget, qualityLevel, resolvedQualityProfile } from '../../../core/quality'
import { LodRing } from '../../lod/lodRing'
import { LOD_FADE_SHOWN, lodFadeValue } from '../../lod/lodFadeNode'
import { LOD_REFERENCE_FOV, lodEdge, LodField, lodViewFactor, registerLodKind, solidMask } from '../../lod/lodTransitions'
import { forestOccupancy } from '../forest'
import { rng } from '../noise'
import type { HeightSampler, Vec3Like } from '../sampler'
import { structuralOccupancy } from '../sceneryOccupancy'
import { materializationPointOf } from '../spawn'
import type { RAPIER } from '../../../core/physics'
import { AstraFloraPhysics, cachedAstraChainShape } from '../astraFloraPhysics'
import { clearLandChainPatch, landChainPatch, showStemBend } from '../chainSlots'
import { bloomGeometry, bloomStem } from './bloomGeometry'
import { MIRE_PHONE_REACH, MIRE_DESKTOP_REACH } from '../mireFlora/reach'
import { bloomSurface, paintVeins } from './bloomSurface'
import { spaceBaseDiscs } from '../../architecture/baseFootprint'
import { isFeaturePermitted, resolveBiomeContext } from '../../biomeCanon'

type Site = { x: number; z: number }
type WaterLevel = (x: number, z: number) => number

/** Placement stays independent of camera distance and the state of the flower. */
export function bloomSites(sampler: HeightSampler, water: WaterLevel, grottos: readonly Site[]) {
  const { data } = sampler
  const sites: (Site & { y: number; yaw: number; scale: number; phase: number; response: number })[] = []
  if (!isFeaturePermitted(resolveBiomeContext({ settings: data.settings }), 'flora:mire-star-blooms')) return sites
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
  const want = Math.min(36, Math.max(6, Math.round(size / 75)))
  for (let i = 0, clusters = 0; i < 6000 && clusters < want; i++) {
    const x = size * (random() - .5), z = size * (random() - .5)
    if (!plant(x, z, i < 4500 ? .45 : 1.6)) continue
    clusters++
    for (let j = 0, count = 1; j < 12 && count < 4; j++) {
      const a = random() * Math.PI * 2, r = 7 + random() * 12
      if (plant(wrapCoord(x + r * Math.cos(a), size), wrapCoord(z + r * Math.sin(a), size), 1.8)) count++
    }
  }
  return sites
}

const levels = ['hero', 'mid', 'far'] as const
/** Reaches in metres at full detail (issue 1015). Phones, and desktops at Medium and below, draw nearer. */
const view = { detail: 1, small: false }
export const STAR_BLOOM_LOD = registerLodKind({
  id: 'mire.starBloom', levels, transition: 'dither', shadow: 'none',
  reaches: () => [(view.small ? 16 : 30) * view.detail, (view.small ? 54 : 90) * view.detail],
})

/** Construct only on world entry. All tiers share one shader, atlas and clock. */
export function createStarBlooms(scene: T.Scene, sampler: HeightSampler, water: WaterLevel,
  grottos: readonly Site[], paint = paintVeins, world?: RAPIER.World) {
  const sites = bloomSites(sampler, water, grottos)
  if (!sites.length) return null
  const size = sampler.data.size
  const atlas = paint(802)
  const masked = solidMask(resolvedQualityProfile() === 'mobile')
  const surface = bloomSurface(atlas, false)
  const field = new LodField(STAR_BLOOM_LOD, sites.length)
  const tiers = levels.map(level => {
    const geometry = bloomGeometry(level)
    const pose = new T.InstancedBufferAttribute(new Float32Array(sites.length * 4), 4)
    geometry.setAttribute('bloomPose', pose)
    const fade = new T.InstancedBufferAttribute(new Float32Array(sites.length).fill(LOD_FADE_SHOWN), 1)
    const mesh = new T.InstancedMesh(geometry, surface.material, sites.length)
    mesh.userData.chainPatch = landChainPatch()
    mesh.name = 'Mire star-bloom ' + level
    mesh.receiveShadow = true
    // The batch can straddle a tile boundary. Cull each plant by range below.
    mesh.frustumCulled = false
    mesh.visible = false
    mesh.count = 0
    scene.add(mesh)
    return { mesh, pose, fade, count: 0, moved: false, changed: false, faded: false }
  })
  const ring = new LodRing()
  let edgeSurface: typeof surface | undefined
  const edgeMaterial = () => (edgeSurface = bloomSurface(atlas, true)).material
  const outer = tiers.map(tier => {
    const mesh = ring.copy(tier.mesh, edgeMaterial)
    mesh.userData.chainPatch = landChainPatch()
    const pose = new T.InstancedBufferAttribute(new Float32Array(sites.length * 4), 4)
    mesh.geometry.setAttribute('bloomPose', pose)
    const fade = mesh.geometry.getAttribute('lodFade') as T.InstancedBufferAttribute
    return { ...tier, mesh, pose, fade }
  })
  const both = [...tiers, ...outer]
  const physics = new AstraFloraPhysics(world, size)
  const shape = cachedAstraChainShape('mire:star-bloom', tiers[1].mesh.geometry)
  const wood = bloomStem()
  const plants = sites.map(p => ({ p, tilt: new T.Quaternion() }))
  physics.setSites(size, [], plants.map(({ p, tilt }) => ({
    ...p, girth: p.scale, radius: 2.5 * p.scale, shape, tilt, wood, bow: true,
  })))
  const root = new T.Vector3()
  const translation = new T.Matrix4()
  const warmPos = new T.Vector3()
  const warmScale = new T.Vector3(0.001, 0.001, 0.001)
  const warmQuat = new T.Quaternion()
  return {
    sites,
    physics,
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
    update(dt: number, eye: Vec3Like, player: Vec3Like | undefined, daylight: number, fov = LOD_REFERENCE_FOV) {
      if (!Number.isFinite(eye.x + eye.y + eye.z)) return
      const safeDt = Number.isFinite(dt) && dt > 0 ? dt : 0
      const small = resolvedQualityProfile() === 'mobile' || qualityLevel.value <= 2
      const far = small ? MIRE_PHONE_REACH : MIRE_DESKTOP_REACH
      view.small = small
      view.detail = qualityBudget(resolvedQualityProfile()).detail
      const reaches = STAR_BLOOM_LOD.reaches(), zoom = lodViewFactor(fov)
      if (safeDt > 0) {
        surface.seconds.value += safeDt
        if (Number.isFinite(daylight)) surface.daylight.value = daylight
      }
      ring.start(scene)
      if (edgeSurface) {
        edgeSurface.seconds.value = surface.seconds.value
        edgeSurface.daylight.value = surface.daylight.value
      }
      const active = ring.ready ? both : tiers
      const validPlayer = player && Number.isFinite(player.x + player.y + player.z) ? player : undefined
      for (const tier of active) {
        clearLandChainPatch(tier.mesh.userData.chainPatch)
        tier.count = 0
        tier.moved = tier.changed = tier.faded = false
      }
      field.begin()
      for (let index = 0; index < plants.length; index++) {
        const { p, tilt } = plants[index]
        const x = nearestImage(p.x, eye.x, size), z = nearestImage(p.z, eye.z, size)
        const d = Math.hypot(x - eye.x, p.y + 2 - eye.y, z - eye.z)
        if (safeDt > 0) {
          const distance = validPlayer ? Math.hypot(wrapDistance(validPlayer.x, validPlayer.z, p.x, p.z, size), validPlayer.y - p.y) : Infinity
          const target = 1 - T.MathUtils.smoothstep(distance, 4, 17)
          p.response = T.MathUtils.damp(p.response, target, 1.8, safeDt)
          if (Math.abs(p.response - target) < .0001) p.response = target
        }
        if (d >= far) continue
        const level = field.step(index, d * zoom / p.scale, safeDt, reaches), mix = field.mix[index]
        const scale = p.scale, left = lodEdge(d, far, index)
        const changing = ring.ready && masked && mix < 1
        const batch = changing || (ring.ready && left < 1) ? outer : tiers
        for (const leaving of changing ? [false, true] : [false]) {
          const tier = batch[leaving ? field.from[index] : level]
          const { mesh, pose, fade } = tier
          const i = tier.count++
          showStemBend(mesh.userData.chainPatch, i, tilt, shape.neck, scale, root.set(x, p.y, z))
          if (pose.getZ(i) !== Math.fround(p.phase) || pose.getY(i) !== Math.fround(scale) ||
              mesh.instanceMatrix.array[i * 16 + 12] !== Math.fround(x) ||
              mesh.instanceMatrix.array[i * 16 + 14] !== Math.fround(z)) {
            mesh.setMatrixAt(i, translation.makeTranslation(x, p.y, z))
            tier.moved = true
          }
          if (tier.moved || pose.getW(i) !== Math.fround(p.response)) {
            pose.setXYZW(i, p.yaw, scale, p.phase, p.response)
            tier.changed = true
          }
          const share = changing ? lodFadeValue(mix, leaving, left) : left
          if (fade.array[i] !== Math.fround(share)) {
            fade.array[i] = share
            tier.faded = true
          }
        }
      }
      for (const { mesh, pose, fade, count, moved, changed, faded } of active) {
        mesh.visible = count > 0
        mesh.count = count
        if (moved) mesh.instanceMatrix.needsUpdate = true
        if (changed) pose.needsUpdate = true
        if (faded) fade.needsUpdate = true
      }
    },
    dispose() {
      for (const { mesh } of outer) clearLandChainPatch(mesh.userData.chainPatch)
      ring.clear()
      physics.dispose()
      for (const { mesh } of tiers) {
        clearLandChainPatch(mesh.userData.chainPatch)
        mesh.removeFromParent()
        mesh.dispose()
        mesh.geometry.dispose()
      }
      surface.material.dispose()
      deferTextureDispose(atlas)
    },
  }
}
