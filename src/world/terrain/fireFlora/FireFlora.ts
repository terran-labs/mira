import * as T from 'three/webgpu'
import { deferTextureDispose } from '../../../core/textureLifecycle'
import { retire } from '../../../core/retire'
import { nearestImage } from '../../../../shared/wrap'
import type { RAPIER } from '../../../core/physics'
import { qualityLevel, resolvedQualityProfile } from '../../../core/quality'
import { applyCurve, curveDrop } from '../../curve'
import {
  AstraFloraPhysics,
  cachedAstraChainShape,
  composeTiltedMatrix,
  type SolidTrunkSite,
  type SpringPlantSite,
} from '../astraFloraPhysics'
import { stationaryHistory } from '../chainSlots'
import { bakeImpostors, impostorGeometry, impostorMaterial } from '../conifers/coniferImpostor'
import type { BankSources } from '../lavaBanks'
import type { WaterIn } from '../madeGround'
import type { HeightSampler } from '../sampler'
import { usePlantIrradiance } from '../vegBlend'
import { fireSites } from './layout'
import { grow, species, type Level } from './plants'
import { atlas, emberLights, fireSurface } from './surface'

export interface FireFloraRecord {
  p: ReturnType<typeof fireSites>[number]
  index: number
  variant: number
  x: number
  z: number
  d: number
  tilt: T.Quaternion
  wasTilted: boolean
}

/** Build shared solid-trunk and spring-plant physics registrations for Fire flora (#710, #802). */
export function buildFireFloraPhysics(
  records: readonly FireFloraRecord[],
  midGeometries: readonly [T.BufferGeometry, T.BufferGeometry, T.BufferGeometry, T.BufferGeometry],
  world: RAPIER.World | undefined,
  size: number,
  onTiltDirty?: () => void,
): AstraFloraPhysics {
  const physics = new AstraFloraPhysics(world, size, onTiltDirty)
  const trunks: SolidTrunkSite[] = []
  const springs: SpringPlantSite[] = []
  const fernShape = cachedAstraChainShape('fire:fern', midGeometries[1])
  const cycadShape = cachedAstraChainShape('fire:cycad', midGeometries[2])
  const rosetteShape = cachedAstraChainShape('fire:rosette', midGeometries[3])
  for (const entry of records) {
    const p = entry.p
    const baseY = p.y - 0.08 * p.scale
    if (p.kind === 'araucaria') {
      trunks.push({
        x: p.x,
        y: baseY,
        z: p.z,
        radius: 0.44 * p.scale,
        height: 9.5 * p.scale,
      })
    } else if (p.kind === 'fern') {
      springs.push({
        x: p.x,
        y: baseY,
        z: p.z,
        yaw: p.yaw,
        girth: p.scale,
        scale: p.scale,
        radius: 3.4 * p.scale,
        shape: fernShape,
        tilt: entry.tilt,
      })
    } else if (p.kind === 'cycad') {
      springs.push({
        x: p.x,
        y: baseY,
        z: p.z,
        yaw: p.yaw,
        girth: p.scale,
        scale: p.scale,
        radius: 2.2 * p.scale,
        shape: cycadShape,
        tilt: entry.tilt,
      })
    } else {
      springs.push({
        x: p.x,
        y: baseY,
        z: p.z,
        yaw: p.yaw,
        girth: p.scale,
        scale: p.scale,
        radius: 1.5 * p.scale,
        shape: rosetteShape,
        soft: true,
        softBend: 0.75,
        tilt: entry.tilt,
      })
    }
  }
  physics.setSites(size, trunks, springs)
  return physics
}

/**
 * What Fire flora draws with, apart from where the plants stand: the leaf atlas, the surface and
 * impostor materials, the plant shapes and the baked impostor views. None of it depends on the
 * ground, so it outlives a rebuild of the plants. Reshaping the land in build mode rebuilds them
 * on every stroke, and a new material each time was a pipeline built in view (#542, #408).
 *
 * One kit is kept per renderer, device class and terrain (the terrain owns the sun vector). When
 * its last user is disposed it waits a short while for the rebuild that usually follows, then
 * frees its GPU memory.
 */
interface FireKit {
  readonly renderer: T.WebGPURenderer
  readonly mobile: boolean
  readonly sun: T.Vector3
  readonly map: T.Texture
  readonly surface: ReturnType<typeof fireSurface>
  /** Plant shapes by species, then level of detail. */
  readonly geometries: T.BufferGeometry[][]
  readonly baked: ReturnType<typeof bakeImpostors>
  readonly uniforms: { near: { value: number }; band: { value: number }; worldSize: { value: number }; far: { value: number } }
  readonly farMaterial: T.MeshStandardNodeMaterial
  users: number
  release: ReturnType<typeof setTimeout> | null
}

/** How long an unused kit waits for the plants to be rebuilt before it is freed, ms. */
const KIT_GRACE_MS = 20_000
let currentKit: FireKit | null = null

function disposeKit(kit: FireKit): void {
  if (kit.release !== null) clearTimeout(kit.release)
  kit.release = null
  if (currentKit === kit) currentKit = null
  kit.farMaterial.dispose()
  kit.baked.dispose()
  kit.surface.material.dispose()
  for (const levels of kit.geometries) for (const geometry of levels) geometry.dispose()
  deferTextureDispose(kit.map)
}

function claimKit(renderer: T.WebGPURenderer, mobile: boolean, sun: T.Vector3, size: number): FireKit {
  let kit = currentKit
  if (kit && (kit.renderer !== renderer || kit.mobile !== mobile || kit.sun !== sun)) {
    // A different world or device class: the old kit goes once nothing draws with it.
    if (kit.users === 0) disposeKit(kit)
    currentKit = kit = null
  }
  if (!kit) {
    const prepare = (material: T.MeshStandardNodeMaterial, batch?: 'instance') => {
      if (mobile) material.userData.leanFog = 'fx'
      usePlantIrradiance(material)
      Object.assign(material, { stationaryPositionHistory: stationaryHistory() })
      applyCurve(material, batch)
    }
    const map = atlas(802, mobile)
    const surface = fireSurface(map, mobile, sun)
    prepare(surface.material, 'instance')
    const geometries = species.map((kind) => {
      const levels: Level[] = kind === 'rosette' ? [0, 1, 2] : [0, 1]
      return levels.map((lod) => grow(kind, lod, 802))
    })
    const baked = bakeImpostors(renderer, geometries.slice(0, 3).map((levels) => levels[0]), map, mobile ? 48 : 80, undefined, emberLights())
    // Classify each root once on the CPU. Near and far never overlap,
    // even when the nearest mesh budget is exhausted inside a dense grove.
    const uniforms = { near: { value: 0 }, band: { value: 1 }, worldSize: { value: size }, far: { value: 0 } }
    const farMaterial = impostorMaterial(baked, uniforms, mobile ? 2 : 3, surface.flatEmbers)
    prepare(farMaterial)
    currentKit = kit = { renderer, mobile, sun, map, surface, geometries, baked, uniforms, farMaterial, users: 0, release: null }
  }
  if (kit.release !== null) { clearTimeout(kit.release); kit.release = null }
  kit.uniforms.worldSize.value = size
  kit.uniforms.far.value = 0
  kit.users++
  return kit
}

function releaseKit(kit: FireKit): void {
  kit.users = Math.max(0, kit.users - 1)
  if (kit.users > 0) return
  if (currentKit !== kit) { disposeKit(kit); return }
  kit.release = setTimeout(() => { kit.release = null; if (kit.users === 0) disposeKit(kit) }, KIT_GRACE_MS)
  ;(kit.release as { unref?: () => void }).unref?.()
}

export function createFireFlora(
  scene: T.Scene,
  renderer: T.WebGPURenderer,
  sampler: HeightSampler,
  liquid: WaterIn,
  banks: BankSources,
  sun: T.Vector3,
  world?: RAPIER.World,
) {
  const sites = fireSites(sampler, liquid, banks)
  if (!sites.length) return null
  const size = sampler.data.size
  const mobile = resolvedQualityProfile() === 'mobile'
  // Materials, shapes and impostor views are kept across rebuilds of the plants (FireKit above).
  const kit = claimKit(renderer, mobile, sun, size)
  const surface = kit.surface
  const tiers = species.map((kind, kindIndex) => {
    const levels: Level[] = kind === 'rosette' ? [0, 1, 2] : [0, 1]
    return levels.map((lod, levelIndex) => {
      const geometry = kit.geometries[kindIndex][levelIndex]
      const mesh = new T.InstancedMesh(geometry, surface.material, [18, 64, 60][lod])
      mesh.instanceMatrix.setUsage(T.StreamDrawUsage)
      mesh.name = 'Fire ' + kind + ' ' + ['hero', 'mid', 'far'][lod]
      mesh.frustumCulled = false
      mesh.visible = false
      mesh.receiveShadow = true
      scene.add(mesh)
      return {
        mesh,
        triangles: geometry.index!.count / 3,
        indices: new Int32Array(mesh.count).fill(-1),
        count: 0,
        dirty: false,
      }
    })
  })
  const farGeometry = impostorGeometry(sites.length)
  const trees = farGeometry.getAttribute('tree') as T.InstancedBufferAttribute
  const forms = farGeometry.getAttribute('form') as T.InstancedBufferAttribute
  trees.setUsage(T.StreamDrawUsage)
  forms.setUsage(T.StreamDrawUsage)
  const far = kit.uniforms.far
  const farMaterial = kit.farMaterial
  const impostors = new T.Mesh(farGeometry, farMaterial)
  impostors.name = 'Fire canopy impostors'
  impostors.frustumCulled = false
  impostors.receiveShadow = true
  scene.add(impostors)
  const matrix = new T.Matrix4()
  const records = sites.map((p, index) => ({
    p,
    index,
    variant: species.indexOf(p.kind),
    x: p.x,
    z: p.z,
    d: 0,
    tilt: new T.Quaternion(),
    wasTilted: false,
  }))
  let tiltDirty = false
  const physics = buildFireFloraPhysics(
    records,
    [tiers[0][1].mesh.geometry, tiers[1][1].mesh.geometry, tiers[2][1].mesh.geometry, tiers[3][1].mesh.geometry],
    world,
    size,
    () => {
      tiltDirty = true
    },
  )
  const CELL = 32
  const cellsPerSide = Math.max(1, Math.round(size / CELL))
  const half = size * 0.5
  const cellKey = (cx: number, cz: number) =>
    (((cz % cellsPerSide) + cellsPerSide) % cellsPerSide) * cellsPerSide +
    (((cx % cellsPerSide) + cellsPerSide) % cellsPerSide)
  const cells = new Map<number, typeof records>()
  for (const entry of records) {
    const key = cellKey(Math.floor((entry.p.x + half) / CELL), Math.floor((entry.p.z + half) / CELL))
    let bucket = cells.get(key)
    if (!bucket) cells.set(key, (bucket = []))
    bucket.push(entry)
  }
  const nearby: typeof records = []
  const distant: typeof records = []
  const batches = tiers.flat()
  const previous = new Int32Array(sites.length).fill(-1)
  const frustum = new T.Frustum(),
    bounds = new T.Sphere()
  const lastRotation = new T.Quaternion(),
    lastProjection = new T.Matrix4()
  const stats = { hero: 0, mid: 0, far: 0, draws: 0, triangles: 0 }
  let warmMesh: T.InstancedMesh | null = null
  let warmImpostor: T.Mesh | null = null
  let warmImpostorGeo: T.InstancedBufferGeometry | null = null
  const warmPos = new T.Vector3(),
    warmQuat = new T.Quaternion(),
    warmScale = new T.Vector3(0.001, 0.001, 0.001)
  let lastX = Infinity,
    lastY = Infinity,
    lastZ = Infinity,
    lastSmall = false,
    lastSea = NaN
  return {
    sites,
    stats,
    surface,
    get floraSprings() {
      return physics.floraSprings
    },
    get solidTrunkCount() {
      return physics.solidTrunkCount
    },
    get springPlantCount() {
      return physics.springPlantCount
    },
    colliderCount() {
      return physics.activeTrunkColliderCount
    },
    syncColliders(px: number, pz: number) {
      physics.syncColliders(px, pz)
    },
    stepSprings(body: RAPIER.RigidBody, dt: number, extraBodies?: readonly RAPIER.RigidBody[]) {
      physics.stepSprings(body, dt, extraBodies)
    },
    *precompileMeshes(camera: T.Camera): Iterable<T.Mesh> {
      if (!warmMesh) {
        warmMesh = new T.InstancedMesh(tiers[0][1].mesh.geometry, surface.material, 1)
        warmMesh.name = 'Fire flora warm-up'
        warmMesh.visible = false
        warmMesh.frustumCulled = false
        warmMesh.receiveShadow = true
        warmMesh.instanceMatrix.setUsage(T.StreamDrawUsage)
        scene.add(warmMesh)
      }
      if (!warmImpostor) {
        warmImpostorGeo = impostorGeometry(1)
        warmImpostorGeo.instanceCount = 1
        const wTrees = warmImpostorGeo.getAttribute('tree') as T.InstancedBufferAttribute
        const wForms = warmImpostorGeo.getAttribute('form') as T.InstancedBufferAttribute
        wTrees.setUsage(T.StreamDrawUsage)
        wForms.setUsage(T.StreamDrawUsage)
        wForms.setXYZW(0, 0.001, 0.001, 0, 1)
        wForms.needsUpdate = true
        warmImpostor = new T.Mesh(warmImpostorGeo, farMaterial)
        warmImpostor.name = 'Fire impostors warm-up'
        warmImpostor.visible = false
        warmImpostor.frustumCulled = false
        warmImpostor.receiveShadow = true
        scene.add(warmImpostor)
      }
      camera.getWorldDirection(warmPos).multiplyScalar(4).add(camera.position)
      warmMesh.setMatrixAt(0, matrix.compose(warmPos, warmQuat.identity(), warmScale))
      warmMesh.instanceMatrix.needsUpdate = true
      const wTrees = warmImpostorGeo!.getAttribute('tree') as T.InstancedBufferAttribute
      wTrees.setXYZW(0, warmPos.x, warmPos.y, warmPos.z, 0)
      wTrees.needsUpdate = true
      yield warmMesh
      yield warmImpostor
    },
    update(dt: number, camera: T.PerspectiveCamera, sea: number) {
      const eye = camera.position
      if (dt > 0) {
        surface.clock.value += dt
        surface.dusk.value = 1 - T.MathUtils.smoothstep(sun.y, -0.06, 0.24)
      }
      const small = mobile || qualityLevel.value <= 2
      if (
        !tiltDirty &&
        small === lastSmall &&
        lastSea === sea &&
        Math.abs(lastRotation.dot(camera.quaternion)) > 0.99999 &&
        lastProjection.equals(camera.projectionMatrix) &&
        (eye.x - lastX) ** 2 + (eye.y - lastY) ** 2 + (eye.z - lastZ) ** 2 < 0.25
      )
        return
      tiltDirty = false
      lastX = eye.x
      lastY = eye.y
      lastZ = eye.z
      lastSmall = small
      lastSea = sea
      lastRotation.copy(camera.quaternion)
      lastProjection.copy(camera.projectionMatrix)
      camera.updateMatrixWorld()
      frustum.setFromProjectionMatrix(matrix.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse))
      far.value = small ? 420 : 900
      nearby.length = 0
      distant.length = 0
      const farSq = far.value * far.value
      const nearLimitSq = (small ? 82 : 155) ** 2
      const visit = (list: typeof records) => {
        for (let i = 0; i < list.length; i++) {
          const entry = list[i]
          const p = entry.p
          if (p.y < sea + 1.3) continue
          entry.x = nearestImage(p.x, eye.x, size)
          entry.z = nearestImage(p.z, eye.z, size)
          const d2 = (entry.x - eye.x) ** 2 + (p.y - eye.y) ** 2 + (entry.z - eye.z) ** 2
          if (d2 > farSq || (p.kind === 'rosette' && d2 > nearLimitSq)) continue
          entry.d = d2
          // Only sort candidates for a mesh. Keep the distant forest in stable
          // planting order so tiny camera movements do not reshuffle the batch.
          if (d2 > nearLimitSq) {
            distant.push(entry)
            continue
          }
          // Do not spend the limited mesh slots on trunks behind the driver.
          // Enclose both the upright and curved positions, including the crown.
          const crown = tiers[entry.variant][0].mesh.geometry.boundingSphere!
          const drop = Math.abs(curveDrop(entry.x, entry.z))
          bounds.center.set(entry.x, p.y + crown.center.y * p.scale - drop * 0.5, entry.z)
          bounds.radius = (crown.radius + Math.hypot(crown.center.x, crown.center.z)) * p.scale + drop * 0.5 + 1
          if (frustum.intersectsSphere(bounds)) nearby.push(entry)
        }
      }
      const span = Math.ceil((far.value + 16) / CELL)
      if (span * 2 + 1 >= cellsPerSide) {
        visit(records)
      } else {
        const cx = Math.floor((eye.x + half) / CELL)
        const cz = Math.floor((eye.z + half) / CELL)
        for (let gz = -span; gz <= span; gz++) {
          for (let gx = -span; gx <= span; gx++) {
            const bucket = cells.get(cellKey(cx + gx, cz + gz))
            if (bucket) visit(bucket)
          }
        }
        distant.sort((a, b) => a.index - b.index)
      }
      nearby.sort((a, b) => a.d - b.d)
      for (const entry of distant) nearby.push(entry)
      for (const b of batches) {
        b.count = 0
        b.dirty = false
      }
      stats.hero = stats.mid = stats.far = stats.draws = stats.triangles = 0
      let count = 0,
        dirty = false
      for (const entry of nearby) {
        const { p, index, variant, x, z, d } = entry
        if (small && stats.triangles >= 69500) break
        const lod =
          d < (small ? 16 : 32) ** 2 && stats.hero < (small ? 3 : 18)
            ? 0
            : d < (small ? 42 : 85) ** 2 && stats.mid < (small ? 6 : 64)
              ? 1
              : 2
        const batch = tiers[variant][lod]
        if (!batch) {
          if (previous[count] !== index) {
            trees.setXYZW(count, p.x, p.y - 0.08, p.z, p.yaw)
            forms.setXYZW(count, p.scale, p.scale, variant, 1)
            previous[count] = index
            dirty = true
          }
          count++
          stats.far++
          stats.triangles += 2
          continue
        }
        if (lod === 2 && batch.count >= (small ? 20 : 60)) continue
        const { mesh, indices } = batch,
          i = batch.count++
        const tilted = entry.tilt.w < 0.9999995 || entry.tilt.x !== 0 || entry.tilt.z !== 0
        if (
          tilted ||
          entry.wasTilted ||
          indices[i] !== index ||
          mesh.instanceMatrix.array[i * 16 + 12] !== Math.fround(x) ||
          mesh.instanceMatrix.array[i * 16 + 14] !== Math.fround(z)
        ) {
          entry.wasTilted = tilted
          composeTiltedMatrix(matrix, x, p.y - 0.08 * p.scale, z, p.yaw, p.scale, p.scale, p.scale, entry.tilt)
          mesh.setMatrixAt(i, matrix)
          indices[i] = index
          batch.dirty = true
        }
        if (lod === 0) stats.hero++
        else if (lod === 1) stats.mid++
        else stats.far++
        stats.triangles += batch.triangles
      }
      farGeometry.instanceCount = count
      impostors.visible = count > 0
      if (count) stats.draws++
      if (dirty) trees.needsUpdate = forms.needsUpdate = true
      for (const b of batches) {
        b.mesh.count = b.count
        b.mesh.visible = b.count > 0
        if (b.count) stats.draws++
        if (b.dirty) b.mesh.instanceMatrix.needsUpdate = true
      }
    },
    dispose() {
      physics.dispose()
      if (warmMesh) {
        warmMesh.removeFromParent()
        retire(warmMesh)
        warmMesh = null
      }
      if (warmImpostor) {
        warmImpostor.removeFromParent()
        retire(warmImpostor)
        warmImpostor = null
      }
      if (warmImpostorGeo) {
        warmImpostorGeo.dispose()
        warmImpostorGeo = null
      }
      for (const { mesh } of batches) {
        mesh.removeFromParent()
        retire(mesh)
      }
      impostors.removeFromParent()
      retire(impostors)
      farGeometry.dispose()
      // The materials, shapes, impostor views and atlas belong to the kit, which outlives this.
      releaseKit(kit)
    },
  }
}
