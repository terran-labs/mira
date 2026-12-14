/**
 * Wave 34A (#151): Eliminate duplicate InstancedMesh showroom PBR pipelines (`merged16|p`, `merged16|m`)
 * on Buggy suspension/shocks/midArms and Omega steel/coilover linkages while preserving 1 draw per batch.
 */
import * as THREE from 'three/webgpu'
import { beforeAll, describe, expect, it } from 'vitest'
import { params } from '../../shared/params'
import { initPhysics } from '../../src/core/physics'
import { vehicleShading } from '../../src/core/quality'
import { MiraBuggySkin } from '../../src/vehicles/skins/MiraBuggySkin'
import { DynamicMeshBatch } from '../../src/vehicles/skins/dynamicBatch'
import type { VehicleDetail } from '../../src/vehicles/skins/mergeStatic'
import { Omega } from '../../src/vehicles/omega/Omega'
import { OmegaLinkage } from '../../src/vehicles/omega/omegaLinkage'
import { buildStages, validateShaderMesh } from '../lib/shaderScope'
import { harness } from './harness'

beforeAll(initPhysics)

function checkFiniteAndUnitNormals(mesh: THREE.Mesh): void {
  const pos = mesh.geometry.getAttribute('position') as THREE.BufferAttribute
  const nor = mesh.geometry.getAttribute('normal') as THREE.BufferAttribute
  expect(pos.count).toBeGreaterThan(0)
  for (let i = 0; i < pos.count; i++) {
    expect(Number.isFinite(pos.getX(i))).toBe(true)
    expect(Number.isFinite(pos.getY(i))).toBe(true)
    expect(Number.isFinite(pos.getZ(i))).toBe(true)
  }
  expect(nor).toBeDefined()
  for (let i = 0; i < nor.count; i++) {
    const nx = nor.getX(i), ny = nor.getY(i), nz = nor.getZ(i)
    const len = Math.hypot(nx, ny, nz)
    expect(Number.isFinite(len)).toBe(true)
    expect(len).toBeCloseTo(1, 3)
  }
}

describe('Wave 34A showroom InstancedMesh deduplication (#151)', () => {
  it('removes all InstancedMeshes from merged16|p and merged16|m showroom pipelines on Buggy and Omega', async () => {
    const previous = vehicleShading.value
    params.set(vehicleShading.def.id, 2)

    const buggyRoot = new THREE.Group()
    const callbacks = new Set<VehicleDetail>()
    buggyRoot.userData.registerVehicleDetail = (fn: VehicleDetail) => {
      callbacks.add(fn)
      return () => callbacks.delete(fn)
    }
    const skin = new MiraBuggySkin()
    buggyRoot.add(skin.object)

    const h = harness()
    const omega = new Omega(h.game, h.terrain, new THREE.Vector3(0, 2, 0), 0)

    try {
      await skin.ready
      callbacks.forEach(fn => fn(0, false, 2))

      // 1. Buggy struts, shocks, and midArms are plain DynamicMeshBatch Meshes (NOT InstancedMesh).
      for (const name of ['Suspension arms', 'Shocks', 'Mid suspension']) {
        const mesh = skin.object.getObjectByName(name) as THREE.Mesh
        expect(mesh, name).toBeInstanceOf(THREE.Mesh)
        expect(mesh, name).toBeInstanceOf(DynamicMeshBatch)
        expect(mesh instanceof THREE.InstancedMesh, `${name} not InstancedMesh`).toBe(false)
        expect((mesh as Partial<THREE.InstancedMesh>).isInstancedMesh, `${name} isInstancedMesh falsy`).toBeFalsy()
      }

      // 2. Omega linkage steel and shocks are plain DynamicMeshBatch Meshes (NOT InstancedMesh).
      expect(omega.linkage).not.toBeNull()
      for (const mesh of [omega.linkage!.steel, omega.linkage!.shocks]) {
        expect(mesh).toBeInstanceOf(THREE.Mesh)
        expect(mesh).toBeInstanceOf(DynamicMeshBatch)
        expect(mesh instanceof THREE.InstancedMesh).toBe(false)
        expect((mesh as unknown as Partial<THREE.InstancedMesh>).isInstancedMesh).toBeFalsy()
        expect(mesh.castShadow).toBe(false)
        expect(mesh.receiveShadow).toBe(true)
      }

      // 3. Zero InstancedMeshes on Buggy or Omega use merged16|p or merged16|m showroom shaders.
      const badInstanced: string[] = []
      const inspectRoot = (label: string, root: THREE.Object3D) => {
        root.traverse(o => {
          if (!(o instanceof THREE.InstancedMesh)) return
          const mats = Array.isArray(o.material) ? o.material : [o.material]
          for (const m of mats) {
            const key = typeof m.customProgramCacheKey === 'function' ? m.customProgramCacheKey() : ''
            if (key.includes('merged16|p') || key.includes('merged16|m')) {
              badInstanced.push(`${label}:${o.name}:${m.name}:${key}`)
            }
          }
        })
      }
      inspectRoot('buggy', skin.object)
      inspectRoot('omega', omega.object)
      expect(badInstanced).toEqual([])

      // 4. Buggy struts/shocks share the exact WGSL vertex & fragment shaders as the plain Buggy body.
      const bodyMesh = skin.object.getObjectByName('Merged static surfaces') as THREE.Mesh
      const strutsMesh = skin.object.getObjectByName('Suspension arms') as THREE.Mesh
      const shocksMesh = skin.object.getObjectByName('Shocks') as THREE.Mesh
      expect(validateShaderMesh(strutsMesh)).toEqual([])
      expect(validateShaderMesh(shocksMesh)).toEqual([])
      const bodyWgsl = buildStages(bodyMesh, THREE.WGSLNodeBuilder)
      const strutsWgsl = buildStages(strutsMesh, THREE.WGSLNodeBuilder)
      expect(strutsWgsl.vertex).toBe(bodyWgsl.vertex)
      expect(strutsWgsl.fragment).toBe(bodyWgsl.fragment)

      // 5. Buggy LOD0/LOD1 suspension updates stay finite with unit normals and accurate getMatrixAt.
      skin.setWheel(0, new THREE.Vector3(-1.1, -0.35, -1.3), 0.2, 0.5, true)
      skin.setWheel(1, new THREE.Vector3(1.1, 0.15, -1.3), 0.2, 0.5, true)
      checkFiniteAndUnitNormals(strutsMesh)
      checkFiniteAndUnitNormals(shocksMesh)
      callbacks.forEach(fn => fn(60, true, 2))
      const midArmsMesh = skin.object.getObjectByName('Mid suspension') as DynamicMeshBatch
      expect(midArmsMesh.visible).toBe(true)
      checkFiniteAndUnitNormals(midArmsMesh)
      const readBack = new THREE.Matrix4()
      midArmsMesh.getMatrixAt(0, readBack)
      expect(new THREE.Vector3().setFromMatrixPosition(readBack).y).toBeCloseTo(-0.35)
    } finally {
      skin.dispose()
      omega.dispose()
      params.set(vehicleShading.def.id, previous)
    }
  })

  it('updates 4-wheel and 6-wheel OmegaLinkage in 1 plain Mesh each with unit inverse-transpose normals and clean disposal', () => {
    for (const wheels of [4, 6] as const) {
      const linkage = new OmegaLinkage(wheels)
      try {
        expect(linkage.object.children).toHaveLength(2)
        expect(linkage.steel).toBeInstanceOf(THREE.Mesh)
        expect(linkage.shocks).toBeInstanceOf(THREE.Mesh)
        expect(linkage.steel instanceof THREE.InstancedMesh).toBe(false)
        expect(linkage.shocks instanceof THREE.InstancedMesh).toBe(false)
        expect(linkage.triangles).toBeGreaterThan(0)

        for (let i = 0; i < wheels; i++) {
          const side = i % 2 === 0 ? -1 : 1
          const axle = Math.floor(i / 2)
          const z = -1.6 + axle * 1.6
          linkage.set(i, side, { x: side * 1.05, y: -0.25 + (i % 3) * 0.12, z, restY: -0.2 })
        }
        linkage.commit()

        checkFiniteAndUnitNormals(linkage.steel)
        checkFiniteAndUnitNormals(linkage.shocks)

        // Verify degenerate zero-length collapse stays finite with unit normals.
        linkage.steel.setMatrixAt(0, new THREE.Matrix4().makeScale(0, 0, 0), true)
        checkFiniteAndUnitNormals(linkage.steel)

        // Verify disposal disposes both dynamic geometries cleanly.
        let steelGeoDisposed = false
        let shocksGeoDisposed = false
        linkage.steel.geometry.addEventListener('dispose', () => { steelGeoDisposed = true })
        linkage.shocks.geometry.addEventListener('dispose', () => { shocksGeoDisposed = true })
        linkage.dispose()
        expect(steelGeoDisposed).toBe(true)
        expect(shocksGeoDisposed).toBe(true)
      } finally {
        linkage.dispose()
      }
    }
  })
})
