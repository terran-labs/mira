import { timberSite, timberOf, growTimber } from '../timber'
import * as T from 'three/webgpu'
import { attribute, normalView, positionGeometry, smoothstep, vec3 } from 'three/tsl'
import { deferTextureDispose } from '../../../core/textureLifecycle'
import { nearestImage } from '../../../../shared/wrap'
import type { RAPIER } from '../../../core/physics'
import { qualityBudget, qualityLevel, resolvedQualityProfile } from '../../../core/quality'
import { applyCurve, curveDrop } from '../../curve'
import { LOD_FADE_SHOWN, lodDitherKeep, lodFadeValue } from '../../lod/lodFadeNode'
import { lodLevelMesh, putLod, uploadLod } from '../../lod/lodInstances'
import { fireFarDots, lodEdge, LodField, lodHysteresis, lodViewFactor, registerLodKind } from '../../lod/lodTransitions'
import { seaLevel } from '../../seaLevel'
import {
  AstraFloraPhysics,
  cachedAstraChainShape,
  composeTiltedMatrix,
  type SolidTrunkSite,
  type SpringPlantSite,
} from '../astraFloraPhysics'
import { clearLandChainPatch, landChainPatch, landChainPosition, showStemBend, stationaryHistory } from '../chainSlots'
import { impostorGeometry } from '../conifers/coniferImpostor'
import { bakeFireImpostors, fireImpostorMaterial } from './fireImpostor'
import type { BankSources } from '../lavaBanks'
import type { HeightSampler } from '../sampler'
import { rootInGround, usePlantIrradiance } from '../vegBlend'
import { outdoorMinimum } from '../alpineCliffs/surface'
import { firePlantAboveSea, fireSites } from './layout'
import { grow, species, type Level } from './plants'
import { atlas, bakedLights, FIRE_FLORA_NIGHT_BOUNCE, fireSurface } from './surface'

const levels = ['hero', 'mid', 'far'] as const
/**
 * The Fire plants' levels (issue 1015): each plant's own distance for its own size, one with an
 * araucaria's reach (`TREE`, metres) being 1. The last level is an impostor for the three tall kinds
 * and a light mesh for the rosette, which ends at a reach of its own. Before, near and middle shapes
 * were dealt out nearest first from a count, so a tree changed because of what else was in view.
 */
const TREE = 6.3
const view = { detail: 1, small: false }
export const FIRE_LOD = registerLodKind({
  id: 'fire.flora', levels, transition: 'dither', shadow: 'none',
  reaches: () => [(view.small ? 14 : 45) * view.detail, (view.small ? 40 : 105) * view.detail],
})

export interface FireFloraRecord {
  p: ReturnType<typeof fireSites>[number]
  tilt: T.Quaternion
  motion?: { vx: number; vz: number }
}

interface FireFloraEntry extends FireFloraRecord {
  index: number
  variant: number
  size: number
  x: number
  z: number
  d: number
}

/** Build shared solid-trunk and spring-plant physics registrations for Fire flora (#710, #802, #1247). */
export function buildFireFloraPhysics(
  records: readonly FireFloraRecord[],
  midGeometries: readonly [T.BufferGeometry, T.BufferGeometry, T.BufferGeometry, T.BufferGeometry],
  world: RAPIER.World | undefined,
  size: number,
  onTiltDirty?: () => void,
  getSea: () => number = seaLevel,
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
    const visible = () => firePlantAboveSea(p.y, getSea())
    if (p.kind === 'araucaria') {
      trunks.push({ ...timberSite({ ...p, y: baseY }, timberOf(grow, p.kind), p.scale), visible })
    } else if (p.kind === 'fern' || p.kind === 'cycad') {
      springs.push({
        wood: timberOf(grow, p.kind),
        bow: true,
        motion: lean => { entry.motion = lean },
        x: p.x,
        y: baseY,
        z: p.z,
        yaw: p.yaw,
        girth: p.scale,
        scale: p.scale,
        radius: (p.kind === 'fern' ? 3.4 : 2.2) * p.scale,
        shape: p.kind === 'fern' ? fernShape : cycadShape,
        visible,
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
        visible,
        tilt: entry.tilt,
      })
    }
  }
  physics.setSites(size, trunks, springs, getSea)
  return physics
}

export function createFireFlora(
  scene: T.Scene,
  renderer: T.WebGPURenderer,
  sampler: HeightSampler,
  liquid: (x: number, z: number) => number,
  banks: BankSources,
  sun: T.Vector3,
  world?: RAPIER.World,
  grottos?: readonly import('../Grottos').GrottoSite[],
) {
  const sites = fireSites(sampler, liquid, banks, undefined, { grottos })
  if (!sites.length) return null
  const size = sampler.data.size
  const mobile = resolvedQualityProfile() === 'mobile'
  const map = atlas(802, mobile)
  const surface = fireSurface(map, mobile, sun)
  function prepare(material: T.MeshStandardNodeMaterial, batch?: 'instance') {
    if (mobile) material.userData.leanFog = 'fx'
    usePlantIrradiance(material)
    Object.assign(material, { stationaryPositionHistory: stationaryHistory() })
    applyCurve(material, batch)
  }
  // Fronds droop below the crown. Use reach so each leaflet trails with its stalk.
  surface.material.positionNode = landChainPosition(smoothstep(2, 4.5, positionGeometry.xz.length()))
  rootInGround(surface.material, { layers: { fire: true }, wood: attribute('leaf', 'float').oneMinus() })
  prepare(surface.material, 'instance')
  const tiers = species.map((kind) => {
    const meshed: Level[] = kind === 'rosette' ? [0, 1, 2] : [0, 1]
    const count = Math.max(1, sites.filter((p) => p.kind === kind).length)
    return meshed.map((lod) => {
      const geometry = lod === 0 ? growTimber(grow, kind) : grow(kind, lod, 802)
      const level = lodLevelMesh(geometry, surface.material, count, 'Fire ' + kind + ' ' + levels[lod], {
        tinted: false,
      })
      if (kind === 'fern' || kind === 'cycad') level.mesh.userData.chainPatch = landChainPatch()
      scene.add(level.mesh)
      return level
    })
  })
  const baked = bakeFireImpostors(
    renderer,
    tiers.slice(0, 3).map((group) => group[0].mesh.geometry),
    map,
    fireFarDots.value,
    bakedLights(map),
  )
  const farGeometry = impostorGeometry(sites.length)
  const trees = farGeometry.getAttribute('tree') as T.InstancedBufferAttribute
  const forms = farGeometry.getAttribute('form') as T.InstancedBufferAttribute
  const shares = new T.InstancedBufferAttribute(new Float32Array(sites.length).fill(LOD_FADE_SHOWN), 1)
  farGeometry.setAttribute('lodFade', shares)
  trees.setUsage(T.StreamDrawUsage)
  forms.setUsage(T.StreamDrawUsage)
  shares.setUsage(T.StreamDrawUsage)
  const far = { value: 0 }
  // Classify each root once on the CPU: a tree is a mesh, an impostor, or both while one hands
  // over to the other, and then each pixel belongs to one of the two.
  const farMaterial = fireImpostorMaterial(
    baked,
    { near: { value: 0 }, band: { value: 1 }, worldSize: { value: size }, far },
    mobile ? 2 : 3,
    lodDitherKeep(attribute<'float'>('lodFade', 'float')),
    surface.flatLight,
  )
  // Align distant Fire canopy impostors with the same Fire night floor and warm ground bounce
  // as nearby Fire meshes so trees do not drop to black across the mesh-to-impostor boundary (#1317).
  farMaterial.userData.ownNightMinimum = true
  const farNightFloor = outdoorMinimum(normalView, farMaterial.colorNode, null, FIRE_FLORA_NIGHT_BOUNCE).floor.mul(0.82)
  farMaterial.emissiveNode = farMaterial.emissiveNode ? vec3(farMaterial.emissiveNode as never).add(farNightFloor) : farNightFloor
  prepare(farMaterial)
  const impostors = new T.Mesh(farGeometry, farMaterial)
  impostors.name = 'Fire canopy impostors'
  impostors.frustumCulled = false
  impostors.receiveShadow = true
  scene.add(impostors)
  const matrix = new T.Matrix4()
  const root = new T.Vector3()
  const neck = {
    fern: cachedAstraChainShape('fire:fern', tiers[1][1].mesh.geometry).neck,
    cycad: cachedAstraChainShape('fire:cycad', tiers[2][1].mesh.geometry).neck,
  }
  function clearStemBends() {
    for (const tier of tiers) for (const { mesh } of tier) {
      if (mesh.userData.chainPatch !== undefined) clearLandChainPatch(mesh.userData.chainPatch)
    }
  }
  const records: FireFloraEntry[] = sites.map((p, index) => ({
    p,
    index,
    variant: species.indexOf(p.kind),
    size: (tiers[species.indexOf(p.kind)][0].mesh.geometry.boundingSphere!.radius * p.scale) / TREE,
    x: p.x,
    z: p.z,
    d: 0,
    tilt: new T.Quaternion(),
  }))
  const field = new LodField(FIRE_LOD, records.length)
  const largest = records.reduce((most, entry) => (entry.p.kind === 'rosette' ? most : Math.max(most, entry.size)), 0)
  let tiltDirty = false
  let currentSea = seaLevel()
  const physics = buildFireFloraPhysics(
    records,
    [tiers[0][1].mesh.geometry, tiers[1][1].mesh.geometry, tiers[2][1].mesh.geometry, tiers[3][1].mesh.geometry],
    world,
    size,
    () => {
      tiltDirty = true
    },
    () => currentSea,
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
    lastSea = NaN,
    elapsed = 0
  return {
    sites,
    stats,
    surface,
    /** Each plant's level and hand-over, in the order of `sites`. */
    field,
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
    syncColliders(px: number, pz: number, sea = currentSea) {
      currentSea = sea
      physics.syncColliders(px, pz)
    },
    stepSprings(body: RAPIER.RigidBody, dt: number, extraBodies?: readonly RAPIER.RigidBody[], sea = currentSea) {
      currentSea = sea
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
        warmImpostorGeo.setAttribute('lodFade', new T.InstancedBufferAttribute(new Float32Array([LOD_FADE_SHOWN]), 1))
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
      currentSea = sea
      const eye = camera.position
      if (dt > 0) {
        surface.clock.value += dt
        surface.dusk.value = 1 - T.MathUtils.smoothstep(sun.y, -0.06, 0.24)
      }
      const small = mobile || qualityLevel.value <= 2
      elapsed += Math.max(0, Math.min(0.1, dt))
      if (
        !tiltDirty &&
        // A change of level runs on the clock, so it is drawn to its end with a still camera too.
        !field.fading &&
        small === lastSmall &&
        lastSea === sea &&
        Math.abs(lastRotation.dot(camera.quaternion)) > 0.99999 &&
        lastProjection.equals(camera.projectionMatrix) &&
        (eye.x - lastX) ** 2 + (eye.y - lastY) ** 2 + (eye.z - lastZ) ** 2 < 0.25
      ) {
        elapsed = 0
        return
      }
      tiltDirty = false
      clearStemBends()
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
      view.small = small
      view.detail = qualityBudget(resolvedQualityProfile()).detail
      const reaches = FIRE_LOD.reaches(),
        zoom = lodViewFactor(camera.fov)
      // Every tree past this is an impostor. A fifth over the last switch, so a tree leaving at
      // speed is done handing over before it gets there.
      const rosettes = small ? 82 : 155
      const meshes = (1.2 * (1 + lodHysteresis.value) * reaches[1] * largest) / zoom
      const nearLimitSq = Math.max(rosettes, meshes) ** 2
      const visit = (list: typeof records) => {
        for (let i = 0; i < list.length; i++) {
          const entry = list[i]
          const p = entry.p
          if (!firePlantAboveSea(p.y, sea)) continue
          entry.x = nearestImage(p.x, eye.x, size)
          entry.z = nearestImage(p.z, eye.z, size)
          const d2 = (entry.x - eye.x) ** 2 + (p.y - eye.y) ** 2 + (entry.z - eye.z) ** 2
          if (d2 > farSq || (p.kind === 'rosette' && d2 > rosettes * rosettes)) continue
          entry.d = d2
          // Only sort candidates for a mesh. Keep the distant forest in stable
          // planting order so tiny camera movements do not reshuffle the batch.
          if (d2 > nearLimitSq) {
            distant.push(entry)
            continue
          }
          // Draw no trunk behind the driver.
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
      for (const b of batches) b.mesh.count = 0
      stats.hero = stats.mid = stats.far = stats.draws = stats.triangles = 0
      let count = 0,
        moved = false,
        faded = false
      const draw = (entry: (typeof records)[number], level: number, share: number) => {
        const { p, index, variant } = entry
        const batch = tiers[variant][level]
        stats[levels[level]]++
        if (batch) {
          const patch = batch.mesh.userData.chainPatch
          if (patch !== undefined && (p.kind === 'fern' || p.kind === 'cycad')) {
            showStemBend(patch, batch.mesh.count, entry.tilt, neck[p.kind], p.scale, root.set(entry.x, p.y - 0.08 * p.scale, entry.z), entry.motion)
          }
          stats.triangles += putLod(batch, matrix, null, share)
          return
        }
        if (previous[count] !== index) {
          trees.setXYZW(count, p.x, p.y - 0.08, p.z, p.yaw)
          forms.setXYZW(count, p.scale, p.scale, variant, 1)
          previous[count] = index
          moved = true
        }
        if (shares.array[count] !== Math.fround(share)) {
          shares.array[count] = share
          faded = true
        }
        count++
        stats.triangles += 2
      }
      field.begin()
      for (const entry of nearby) {
        const { p, index } = entry,
          distance = Math.sqrt(entry.d)
        const level = field.step(index, (distance * zoom) / entry.size, elapsed, reaches),
          mix = field.mix[index]
        composeTiltedMatrix(
          matrix,
          entry.x,
          p.y - 0.08 * p.scale,
          entry.z,
          p.yaw,
          p.scale,
          p.scale,
          p.scale,
          p.kind === 'fern' || p.kind === 'cycad' ? undefined : entry.tilt,
        )
        if (mix < 1) {
          draw(entry, level, lodFadeValue(mix, false))
          draw(entry, field.from[index], lodFadeValue(mix, true))
        } else draw(entry, level, p.kind === 'rosette' ? lodEdge(distance, rosettes) : LOD_FADE_SHOWN)
      }
      elapsed = 0
      for (const entry of distant) draw(entry, 2, LOD_FADE_SHOWN)
      farGeometry.instanceCount = count
      impostors.visible = count > 0
      if (count) stats.draws++
      if (moved) trees.needsUpdate = forms.needsUpdate = true
      if (faded) shares.needsUpdate = true
      for (const b of batches) if (uploadLod(b)) stats.draws++
    },
    dispose() {
      clearStemBends()
      physics.dispose()
      if (warmMesh) {
        warmMesh.removeFromParent()
        warmMesh.dispose()
        warmMesh = null
      }
      if (warmImpostor) {
        warmImpostor.removeFromParent()
        warmImpostor = null
      }
      if (warmImpostorGeo) {
        warmImpostorGeo.dispose()
        warmImpostorGeo = null
      }
      for (const { mesh } of batches) {
        mesh.removeFromParent()
        mesh.dispose()
        mesh.geometry.dispose()
      }
      impostors.removeFromParent()
      farMaterial.dispose()
      farGeometry.dispose()
      baked.dispose()
      surface.material.dispose()
      deferTextureDispose(map)
    },
  }
}
