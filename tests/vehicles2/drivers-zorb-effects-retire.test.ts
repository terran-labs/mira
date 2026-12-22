import { describe, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import { freeRetired, RETIRE_FRAMES, type RetireRenderer } from '../../src/core/retire'
import { ZorbShield, acquireZorbShieldShared, releaseZorbShieldShared } from '../../src/vehicles/zorb'
import { ArrivalLook, ArrivalMaterials, arrivalSilhouette } from '../../src/vehicles/effects/arrivalLook'
import { GroundPools } from '../../src/vehicles/effects/pools'
import { RibbonBatch } from '../../src/vehicles/effects/RibbonBatch'
import { GeckoDriver } from '../../src/vehicles/drivers/GeckoDriver'

function flushRetired(): void {
  const renderer: RetireRenderer = { _objects: { _renderObjects: new Set() } }
  for (let i = 0; i < RETIRE_FRAMES + 1; i++) freeRetired(renderer)
}

function trackDispose(objects: readonly THREE.Object3D[]): Set<THREE.Object3D> {
  const disposed = new Set<THREE.Object3D>()
  for (const obj of objects) obj.addEventListener('dispose', () => { disposed.add(obj) })
  return disposed
}

describe('drivers, zorb shield, and vehicle effects retire detached WebGPU meshes', () => {
  it('retires all four ZorbShield meshes while shared shield material remains leased', () => {
    const shared = acquireZorbShieldShared()
    const scene = new THREE.Scene()
    const shield = new ZorbShield(scene)
    const meshes = [shield.mesh, shield.beyond, shield.morph, shield.morphBeyond]
    const disposed = trackDispose(meshes)

    shield.dispose()
    shield.dispose()
    flushRetired()

    for (const mesh of meshes) {
      expect(disposed.has(mesh), `expected ZorbShield mesh "${mesh.name || 'beyond'}" to fire dispose`).toBe(true)
    }
    expect(shared.shield).toBeDefined()
    releaseZorbShieldShared()
  })

  it('arrivalSilhouette frees its own Object3D without disposing the live vehicle instanceMatrix', () => {
    const geo = new THREE.BoxGeometry(1, 1, 1)
    const mat = new THREE.MeshBasicMaterial()
    const live = new THREE.InstancedMesh(geo, mat, 4)
    let liveMatrixDisposed = false
    live.instanceMatrix.addEventListener('dispose', () => { liveMatrixDisposed = true })

    const ghost = arrivalSilhouette(live, mat)
    const disposed = trackDispose([ghost])
    ghost.dispose()

    expect(disposed.has(ghost)).toBe(true)
    expect(liveMatrixDisposed).toBe(false)
    live.dispose()
    geo.dispose()
    mat.dispose()
  })

  it('retires ArrivalLook meshes when disposed with shared ArrivalMaterials', () => {
    const materials = new ArrivalMaterials()
    const terrain = { heightAt: () => 0, normalAt: (_x: number, _z: number, out: THREE.Vector3) => out.set(0, 1, 0) }
    const look = new ArrivalLook(2, terrain as never, materials)
    look.prepareSilhouetteWarmup()
    const meshes: THREE.Mesh[] = []
    look.object.traverse(o => { if (o instanceof THREE.Mesh) meshes.push(o) })
    expect(meshes.length).toBeGreaterThan(4)
    const disposed = trackDispose(meshes)

    look.dispose()
    flushRetired()

    for (const mesh of meshes) expect(disposed.has(mesh)).toBe(true)
    materials.dispose()
  })

  it('disposes both GroundPools and RibbonBatch halves cleanly', () => {
    const pools = new GroundPools(4)
    const poolDisposed = trackDispose([pools.mesh, pools.beyond])
    pools.dispose()
    expect(poolDisposed.has(pools.mesh)).toBe(true)
    expect(poolDisposed.has(pools.beyond)).toBe(true)

    const ribbon = new RibbonBatch(16, undefined, true, 1)
    const ribbonDisposed = trackDispose([ribbon.mesh, ribbon.beyond])
    ribbon.dispose()
    expect(ribbonDisposed.has(ribbon.mesh)).toBe(true)
    expect(ribbonDisposed.has(ribbon.beyond)).toBe(true)
  })

  it('retires GeckoDriver meshes on dispose', () => {
    const driver = new GeckoDriver()
    const meshes: THREE.Mesh[] = []
    driver.object.traverse(o => { if (o instanceof THREE.Mesh) meshes.push(o) })
    expect(meshes.length).toBeGreaterThan(0)
    const disposed = trackDispose(meshes)

    driver.dispose()
    flushRetired()

    for (const mesh of meshes) expect(disposed.has(mesh)).toBe(true)
  })
})
