import * as T from 'three/webgpu'
import { deferTextureDispose } from '../../../core/textureLifecycle'
import { retire } from '../../../core/retire'
import { nearestImage, wrapDistance } from '../../../../shared/wrap'
import { qualityBudget, qualityLevel, resolvedQualityProfile } from '../../../core/quality'
import { LodRing } from '../../lod/lodRing'
import { LOD_FADE_SHOWN, lodFadeValue } from '../../lod/lodFadeNode'
import { LOD_REFERENCE_FOV, lodEdge, LodField, lodViewFactor, registerLodKind, solidMask } from '../../lod/lodTransitions'
import type { WaterIn } from '../madeGround'
import type { HeightSampler, Vec3Like } from '../sampler'
import type { RAPIER } from '../../../core/physics'
import { AstraFloraPhysics, cachedAstraChainShape } from '../astraFloraPhysics'
import { clearLandChainPatch, landChainPatch, showStemBend } from '../chainSlots'
import { bloomGeometry, bloomStem } from './bloomGeometry'
import { mireEdges } from '../mireFlora/mireEdges'
import { MIRE_PHONE_REACH, MIRE_DESKTOP_REACH } from '../mireFlora/reach'
import { bloomSurface, paintVeins } from './bloomSurface'
import type { Site } from './bloomSites'
import { mireBlooms } from '../mireFlora/planting'

/** The most clusters, and plants in one (bloomSites.ts). */
const CLUSTERS = 36, CLUSTER = 4, MOST = CLUSTERS * CLUSTER

export { bloomSites } from './bloomSites'

/** Metres from a vehicle's middle to a bloom it may touch: the longest hull's half length, and the bloom's leaves. */
const UNDER = 9
const levels = ['hero', 'mid', 'far'] as const
/** Reaches in metres at full detail (issue 1015). Phones, and desktops at Medium and below, draw nearer. */
const view = { detail: 1, small: false }
export const STAR_BLOOM_LOD = registerLodKind({
  id: 'mire.starBloom', levels, transition: 'dither', shadow: 'none',
  reaches: () => [(view.small ? 16 : 30) * view.detail, (view.small ? 54 : 90) * view.detail],
})

/**
 * The atlas and material, kept by whoever makes the blooms so a world made again draws them with
 * the meshes already compiled. Shaping the ground makes the world again in play (#542). New ones each time
 * would build their shaders in view: an instanced mesh shares its own with no other.
 */
export type BloomSkin = ReturnType<typeof bloomSkin>
export function freeBloomSkin(skin: BloomSkin | undefined): void {
  if (!skin) return
  for (const { mesh } of skin.outer) clearLandChainPatch(mesh.userData.chainPatch)
  skin.ring.clear()
  skin.edges.dispose()
  for (const { mesh } of skin.beds) {
    clearLandChainPatch(mesh.userData.chainPatch)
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
    const fade = new T.InstancedBufferAttribute(new Float32Array(most).fill(LOD_FADE_SHOWN), 1)
    const mesh = new T.InstancedMesh(geometry, material, most)
    mesh.userData.chainPatch = landChainPatch()
    mesh.name = 'Mire star-bloom ' + level
    mesh.receiveShadow = true
    // The batch can straddle a tile boundary. Cull each plant by range below.
    mesh.frustumCulled = false
    return { mesh, pose, fade, count: 0, moved: false, changed: false, faded: false }
  })
}

function bloomSkin(atlas: ReturnType<typeof paintVeins>, masked: boolean) {
  const surface = bloomSurface(atlas, false)
  const beds = bedsFor(surface, MOST)
  const ring = new LodRing()
  const edges = mireEdges(), edge = bloomSurface(atlas, true)
  const edgeMaterial = edges.prepare(edge.material)
  const outer = beds.map(tier => {
    const mesh = ring.copy(tier.mesh, edgeMaterial)
    mesh.userData.chainPatch = landChainPatch()
    const pose = new T.InstancedBufferAttribute(new Float32Array(MOST * 4), 4)
    mesh.geometry.setAttribute('bloomPose', pose)
    const fade = mesh.geometry.getAttribute('lodFade') as T.InstancedBufferAttribute
    return { ...tier, mesh, pose, fade }
  })
  return { atlas, masked, surface, beds, outer, both: [...beds, ...outer], ring, edge, edges }
}

/**
 * Construct only on world entry. All tiers share one shader, atlas and clock.
 * `parked` says whether a vehicle stands within some metres of a place. The shore is planted again when the water level
 * changes, and a bloom that comes up under a vehicle is not solid until it has driven off. It stands there for everybody:
 * a place left empty for a vehicle would be a bloom that a friend who joins later has and the others have not.
 */
export function createStarBlooms(scene: T.Scene, sampler: HeightSampler, water: WaterIn,
  grottos: readonly Site[], paint = paintVeins, world?: RAPIER.World, parked?: (x: number, z: number, radius: number) => boolean,
  kept?: { skin?: BloomSkin }) {
  const sites = mireBlooms(sampler, water, grottos)
  if (!sites.length) return null
  const size = sampler.data.size
  const masked = solidMask(resolvedQualityProfile() === 'mobile')
  const fresh = () => bloomSkin(paint(802), masked)
  if (kept?.skin && kept.skin.masked !== masked) { freeBloomSkin(kept.skin); kept.skin = undefined }
  const skin = kept ? kept.skin ??= fresh() : fresh()
  const { surface, beds: tiers, ring, outer, both } = skin
  const field = new LodField(STAR_BLOOM_LOD, sites.length)
  for (const { mesh, pose, fade } of both) {
    // Whatever stood here before is laid anew.
    pose.array.fill(0)
    fade.array.fill(LOD_FADE_SHOWN)
    pose.needsUpdate = fade.needsUpdate = true
    mesh.visible = false
  }
  for (const { mesh } of tiers) {
    mesh.count = 0
    scene.add(mesh)
  }
  const physics = new AstraFloraPhysics(world, size)
  const shape = cachedAstraChainShape('mire:star-bloom', tiers[1].mesh.geometry)
  const wood = bloomStem()
  const plants = sites.map(p => ({ p, tilt: new T.Quaternion() }))
  const under = new Set(parked ? sites.filter(p => parked(p.x, p.z, UNDER)) : [])
  physics.setSites(size, [], plants.map(({ p, tilt }) => ({
    ...p, girth: p.scale, radius: 2.5 * p.scale, shape, tilt, wood, bow: true, visible: () => !under.has(p),
  })), () => under.size)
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
      // The three transition meshes share one masked shader. Discover it on
      // the actual hero edge here, before the first in-play LOD change (#1647).
      // LodRing still decides when to use it and owns its removal.
      const edge = outer[0]
      if (!edge.mesh.parent) {
        edge.mesh.count = 0
        scene.add(edge.mesh)
      }
      camera.getWorldDirection(warmPos).multiplyScalar(4).add(camera.position)
      for (const tier of [...tiers, edge]) {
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
      for (const p of under) if (!parked!(p.x, p.z, UNDER)) under.delete(p)
      ring.start(scene)
      skin.edge.seconds.value = surface.seconds.value
      skin.edge.daylight.value = surface.daylight.value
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
      for (const { mesh } of both) clearLandChainPatch(mesh.userData.chainPatch)
      ring.hide()
      physics.dispose()
      for (const { mesh } of tiers) mesh.removeFromParent()
      if (!kept) freeBloomSkin(skin)
    },
  }
}
