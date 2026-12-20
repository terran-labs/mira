import * as T from 'three/webgpu'
import { expect, it, vi } from 'vitest'
import { params } from '../../shared/params'
import { vehicleShading } from '../../src/core/quality'
import { createLiquidState } from '../../src/vehicles/lava'
import { OmegaLinkage } from '../../src/vehicles/omega/omegaLinkage'
import { OmegaWheels } from '../../src/vehicles/omega/omegaWheels'
import { DynamicMeshBatch } from '../../src/vehicles/skins/dynamicBatch'
import { MiraBuggySkin } from '../../src/vehicles/skins/MiraBuggySkin'
import { detailDistances, type VehicleDetail } from '../../src/vehicles/skins/mergeStatic'
import { applySharedPlainShowroom } from '../../src/vehicles/skins/sharedPlain'
import {
  climbShowroomStandIns,
  drawCoveredShowroomVariant,
  showroomSourcesOf,
  showroomWarm,
} from '../../src/vehicles/skins/showroom'

it.each(['Buggy', 'Omega'])('warms %s dynamic batches without cloning their constructor or owning their buffers', async kind => {
  const previous = vehicleShading.value
  params.set(vehicleShading.def.id, 2)
  const scene = new T.Scene(), owner = new T.Group()
  owner.userData.vehicleHeat = createLiquidState()
  const callbacks = new Set<VehicleDetail>()
  owner.userData.registerVehicleDetail = (callback: VehicleDetail) => {
    callbacks.add(callback)
    return () => callbacks.delete(callback)
  }
  scene.add(owner)
  const tick = (distance: number) => callbacks.forEach(callback => callback(distance, true, 2))
  const buggy = kind === 'Buggy' ? new MiraBuggySkin() : undefined
  const linkage = kind === 'Omega' ? new OmegaLinkage(4) : undefined
  const wheels = linkage ? new OmegaWheels('road', 4) : undefined
  let detach: (() => void) | undefined
  const buffersDisposed = vi.fn()
  const warmStats = { ...showroomWarm }

  try {
    if (buggy) {
      owner.add(buggy.object)
      await buggy.ready
    } else if (linkage && wheels) {
      owner.add(linkage.object, wheels.object)
      detach = applySharedPlainShowroom(owner, { metallicPaint: true })
    }
    const batch = linkage?.mesh ?? buggy?.object.getObjectByName('Suspension arms')
    const tyre = wheels?.meshes.find(mesh => mesh instanceof T.InstancedMesh)
      ?? buggy?.object.getObjectByName('Smooth tyres and chrome rings')
    if (!(batch instanceof T.Mesh) || !(tyre instanceof T.InstancedMesh)) {
      throw new Error('Expected a dynamic suspension batch and instanced tyres')
    }
    if (buggy) expect(batch).toBeInstanceOf(DynamicMeshBatch)
    if (linkage) {
      expect(batch.constructor).toBe(T.Mesh)
      expect(showroomSourcesOf(batch)).toHaveLength(2)
      expect((batch.geometry.getAttribute('position') as T.BufferAttribute).usage).toBe(T.StreamDrawUsage)
    }
    const geometry = batch.geometry
    geometry.addEventListener('dispose', buffersDisposed)
    batch.position.set(0.12, -0.23, 0.34)
    batch.rotation.y = 0.2
    batch.scale.set(1, 0.9, 1.1)
    const caster = batch.castShadow, tyreCaster = tyre.castShadow

    const checkProxies = (proxies: readonly T.Object3D[]) => {
      const proxy = proxies.find(o => o instanceof T.Mesh && o.geometry === geometry)
      const tyreProxy = proxies.find(o => o instanceof T.Mesh && o.geometry === tyre.geometry)
      if (!(proxy instanceof T.Mesh) || !(tyreProxy instanceof T.InstancedMesh)) {
        throw new Error('The draw requires both a suspension proxy and instanced tyre proxy')
      }
      expect(proxy.constructor).toBe(T.Mesh)
      expect(proxy.position.toArray()).toEqual(batch.position.toArray())
      expect(proxy.quaternion.toArray()).toEqual(batch.quaternion.toArray())
      expect(proxy.scale.toArray()).toEqual(batch.scale.toArray())
      expect(proxy.castShadow).toBe(caster)
      expect(proxy.receiveShadow).toBe(batch.receiveShadow)
      expect(proxy.visible).toBe(true)
      expect(proxy.frustumCulled).toBe(false)
      expect(showroomSourcesOf(proxy)).toBe(showroomSourcesOf(batch))
      expect(tyreProxy.count).toBe(tyre.count)
      expect(tyreProxy.instanceMatrix).not.toBe(tyre.instanceMatrix)
      expect(tyreProxy.instanceMatrix.array).toEqual(tyre.instanceMatrix.array)
      expect(tyreProxy.castShadow).toBe(tyreCaster)
      return { proxy, tyreProxy }
    }

    tick(detailDistances().paint * 2)
    const warm = scene.getObjectByName('Showroom warm')
    const approach = checkProxies(warm?.children ?? [])
    expect(approach.proxy.material).toBe(batch.material)
    expect(showroomWarm.abandoned).toBe(warmStats.abandoned)
    const approachTyreDisposed = vi.fn()
    approach.tyreProxy.addEventListener('dispose', approachTyreDisposed)
    tick(0)
    expect(warm?.parent).toBeNull()
    expect(approachTyreDisposed).toHaveBeenCalledOnce()
    expect(buffersDisposed).not.toHaveBeenCalled()

    const nearMaterial = batch.material
    const climbTyreDisposed = vi.fn()
    drawCoveredShowroomVariant(scene, 0, () => {
      const plainMaterial = batch.material
      expect(plainMaterial).not.toBe(nearMaterial)
      const climb = checkProxies(climbShowroomStandIns(scene))
      expect(climb.proxy.material).toBe(nearMaterial)
      expect(batch.material).toBe(plainMaterial)
      climb.tyreProxy.addEventListener('dispose', climbTyreDisposed)
      checkProxies(climbShowroomStandIns(scene))
    })
    await Promise.resolve()
    expect(batch.material).toBe(nearMaterial)
    expect(climbTyreDisposed).toHaveBeenCalledOnce()
    expect(buffersDisposed).not.toHaveBeenCalled()
    expect(showroomWarm.proxies).toBe(warmStats.proxies)
  } finally {
    detach?.()
    buggy?.dispose()
    wheels?.dispose()
    linkage?.dispose()
    params.set(vehicleShading.def.id, previous)
  }
  expect(buffersDisposed).toHaveBeenCalledOnce()
})
