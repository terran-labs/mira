import * as T from 'three/webgpu'
import { nearestImage } from '../../../../shared/wrap'
import { qualityLevel, resolvedQualityProfile } from '../../../core/quality'
import { applyCurve, curveDrop } from '../../curve'
import { stationaryHistory } from '../chainSlots'
import { bakeImpostors, impostorGeometry, impostorMaterial } from '../conifers/coniferImpostor'
import type { BankSources } from '../lavaBanks'
import type { HeightSampler } from '../sampler'
import { usePlantIrradiance } from '../vegBlend'
import { fireSites } from './layout'
import { grow, species, type Level } from './plants'
import { atlas, fireSurface } from './surface'

export function createFireFlora(
  scene: T.Scene,
  renderer: T.WebGPURenderer,
  sampler: HeightSampler,
  liquid: (x: number, z: number) => number,
  banks: BankSources,
  sun: T.Vector3,
) {
  const sites = fireSites(sampler, liquid, banks)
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
  prepare(surface.material, 'instance')
  const tiers = species.map((kind) => {
    const levels: Level[] = kind === 'rosette' ? [0, 1, 2] : [0, 1]
    return levels.map((lod) => {
      const geometry = grow(kind, lod, 802)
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
  const baked = bakeImpostors(
    renderer,
    tiers.slice(0, 3).map((group) => group[0].mesh.geometry),
    map,
    mobile ? 48 : 80,
  )
  const farGeometry = impostorGeometry(sites.length)
  const trees = farGeometry.getAttribute('tree') as T.InstancedBufferAttribute
  const forms = farGeometry.getAttribute('form') as T.InstancedBufferAttribute
  trees.setUsage(T.StreamDrawUsage)
  forms.setUsage(T.StreamDrawUsage)
  const far = { value: 0 }
  // Classify each root once on the CPU. Near and far never overlap,
  // even when the nearest mesh budget is exhausted inside a dense grove.
  const farMaterial = impostorMaterial(
    baked,
    { near: { value: 0 }, band: { value: 1 }, worldSize: { value: size }, far },
    mobile ? 2 : 3,
  )
  prepare(farMaterial)
  const impostors = new T.Mesh(farGeometry, farMaterial)
  impostors.name = 'Fire canopy impostors'
  impostors.frustumCulled = false
  impostors.receiveShadow = true
  scene.add(impostors)
  const matrix = new T.Matrix4(),
    scale = new T.Vector3()
  const records = sites.map((p, index) => ({ p, index, variant: species.indexOf(p.kind), x: p.x, z: p.z, d: 0 }))
  const nearby: typeof records = []
  const distant: typeof records = []
  const batches = tiers.flat()
  const previous = new Int32Array(sites.length).fill(-1)
  const frustum = new T.Frustum(),
    bounds = new T.Sphere()
  const lastRotation = new T.Quaternion(),
    lastProjection = new T.Matrix4()
  const stats = { hero: 0, mid: 0, far: 0, draws: 0, triangles: 0 }
  let lastX = Infinity,
    lastY = Infinity,
    lastZ = Infinity,
    lastSmall = false,
    lastSea = NaN
  return {
    sites,
    stats,
    surface,
    update(dt: number, camera: T.PerspectiveCamera, sea: number) {
      const eye = camera.position
      if (dt > 0) {
        surface.clock.value += dt
        surface.dusk.value = 1 - T.MathUtils.smoothstep(sun.y, -0.06, 0.24)
      }
      const small = mobile || qualityLevel.value <= 2
      if (
        small === lastSmall &&
        lastSea === sea &&
        Math.abs(lastRotation.dot(camera.quaternion)) > 0.99999 &&
        lastProjection.equals(camera.projectionMatrix) &&
        (eye.x - lastX) ** 2 + (eye.y - lastY) ** 2 + (eye.z - lastZ) ** 2 < 0.25
      )
        return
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
      for (const entry of records) {
        const p = entry.p
        if (p.y < sea + 1.3) continue
        entry.x = nearestImage(p.x, eye.x, size)
        entry.z = nearestImage(p.z, eye.z, size)
        const d2 = (entry.x - eye.x) ** 2 + (p.y - eye.y) ** 2 + (entry.z - eye.z) ** 2
        if (d2 > far.value ** 2 || (p.kind === 'rosette' && d2 > (small ? 82 : 155) ** 2)) continue
        entry.d = d2
        // Only sort candidates for a mesh. Keep the distant forest in stable
        // planting order so tiny camera movements do not reshuffle the batch.
        if (d2 > (small ? 82 : 155) ** 2) {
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
      nearby.sort((a, b) => a.d - b.d)
      for (const entry of distant) nearby.push(entry)
      for (const b of batches) {
        b.count = 0
        b.dirty = false
      }
      stats.hero = stats.mid = stats.far = stats.draws = stats.triangles = 0
      let count = 0,
        dirty = false
      for (const { p, index, variant, x, z, d } of nearby) {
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
        if (
          indices[i] !== index ||
          mesh.instanceMatrix.array[i * 16 + 12] !== Math.fround(x) ||
          mesh.instanceMatrix.array[i * 16 + 14] !== Math.fround(z)
        ) {
          matrix
            .makeRotationY(p.yaw)
            .scale(scale.setScalar(p.scale))
            .setPosition(x, p.y - 0.08 * p.scale, z)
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
      map.dispose()
    },
  }
}
