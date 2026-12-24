/**
 * Wave 35A (#151): OmegaWheels steel hub/frame uses plain DynamicMeshBatch so Omega's active gear
 * and hidden covered-warm spares emit zero instanced merged16|s showroom PBR duplicates.
 */
import * as THREE from 'three/webgpu'
import { beforeAll, describe, expect, it } from 'vitest'
import { params } from '../../shared/params'
import { initPhysics } from '../../src/core/physics'
import { vehicleShading } from '../../src/core/quality'
import { DynamicMeshBatch } from '../../src/vehicles/skins/dynamicBatch'
import { applySharedPlainShowroom } from '../../src/vehicles/skins/sharedPlain'
import { Omega } from '../../src/vehicles/omega/Omega'
import { OMEGA } from '../../src/vehicles/omega/omegaBody'
import { OmegaWheels } from '../../src/vehicles/omega/omegaWheels'
import { buildStages, validateShaderMesh } from '../lib/shaderScope'
import { harness } from './harness'

beforeAll(initPhysics)

function checkFiniteUnitNormals(mesh: THREE.Mesh): void {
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
    const len = Math.hypot(nor.getX(i), nor.getY(i), nor.getZ(i))
    expect(Number.isFinite(len)).toBe(true)
    expect(len).toBeCloseTo(1, 3)
  }
}

describe('Wave 35A OmegaWheels steel DynamicMeshBatch deduplication (#151)', () => {
  it('eliminates all merged16|s and merged16|p InstancedMeshes across Omega gear and spares with byte-identical WGSL', () => {
    const previous = vehicleShading.value
    params.set(vehicleShading.def.id, 2)
    const h = harness()
    const omega = new Omega(h.game, h.terrain, new THREE.Vector3(0, 2, 0), 0)
    const detachShowroom = applySharedPlainShowroom(omega.object, { metallicPaint: true })
    try {
      const badInstanced: string[] = []
      omega.object.traverse(o => {
        if (!(o instanceof THREE.InstancedMesh)) return
        const mats = Array.isArray(o.material) ? o.material : [o.material]
        for (const m of mats) {
          const role = m.userData.showroom as string | undefined
          if (role && role !== 'tyre' && role !== 'track') {
            badInstanced.push(`${o.name}:${m.name}:${role}`)
          }
        }
      })
      expect(badInstanced).toEqual([])

      // Steel hub on OmegaWheels must share the exact pooled MeshStandardNodeMaterial and emit
      // byte-identical WGSL to a plain non-instanced showroom Mesh on Omega.
      const wheelSteel = omega.gear.meshes[1]
      expect(wheelSteel).toBeInstanceOf(DynamicMeshBatch)
      expect(wheelSteel instanceof THREE.InstancedMesh).toBe(false)
      expect(wheelSteel.parent).toBe(omega.gear.object)
      expect(wheelSteel.visible).toBe(true)
      expect(validateShaderMesh(wheelSteel)).toEqual([])

      const spare = omega.object.getObjectByName('omega-offroad')!
      expect(spare.visible).toBe(false)
      omega.drawCoveredRunningGear(() => {
        expect(spare.visible).toBe(true)
        const steelDraws: THREE.Mesh[] = []
        spare.traverseVisible(o => {
          if (o instanceof THREE.Mesh && !(o instanceof THREE.InstancedMesh)) steelDraws.push(o)
        })
        expect(steelDraws).toHaveLength(1)
        const [spareSteel] = steelDraws
        expect(spareSteel).toBeInstanceOf(DynamicMeshBatch)
        expect(spareSteel).not.toBe(wheelSteel)
        expect(spareSteel.geometry).not.toBe(wheelSteel.geometry)
        expect(spareSteel.geometry.getAttribute('position').count).toBeGreaterThan(0)
      })
      expect(spare.visible).toBe(false)

      let peerPlain: THREE.Mesh | null = null
      omega.object.traverse(o => {
        if (peerPlain || !(o instanceof THREE.Mesh) || o instanceof DynamicMeshBatch || o instanceof THREE.InstancedMesh) return
        if (o.material === wheelSteel.material) peerPlain = o
      })
      expect(peerPlain).not.toBeNull()
      const steelWgsl = buildStages(wheelSteel, THREE.WGSLNodeBuilder)
      const peerWgsl = buildStages(peerPlain!, THREE.WGSLNodeBuilder)
      expect(steelWgsl.vertex).toBe(peerWgsl.vertex)
      expect(steelWgsl.fragment).toBe(peerWgsl.fragment)
    } finally {
      detachShowroom()
      omega.dispose()
      params.set(vehicleShading.def.id, previous)
    }
  })

  it('builds road, offroad, and tracks steel as DynamicMeshBatch, preserves treadReach and triangles, and disposes/adopts cleanly', async () => {
    const down = new THREE.Vector3(0, 1, 0)
    for (const gear of ['road', 'offroad', 'tracks'] as const) {
      const count = gear === 'offroad' ? 6 : 4
      const wheels = new OmegaWheels(gear, count)
      try {
        expect(wheels.meshes).toHaveLength(2)
        expect(wheels.meshes[0]).toBeInstanceOf(THREE.InstancedMesh)
        expect(wheels.meshes[1]).toBeInstanceOf(DynamicMeshBatch)
        expect(wheels.triangles).toBeGreaterThan(0)

        for (let i = 0; i < count; i++) {
          const sx = i % 2 === 0 ? -1 : 1
          const z = -1.6 + Math.floor(i / 2) * 1.6
          wheels.set(i, sx * 1.05, -0.25, z, i < 2 ? 0.25 : 0, 0.7, 1.0, 1.0, 1.5)
        }
        wheels.commit()
        checkFiniteUnitNormals(wheels.meshes[1])

        // Outer tyre/track treadReach ignores inner DynamicMeshBatch steel and matches exact radius.
        const reach = wheels.treadReach(0, down, -1.05, 0, 0, 1, 1, 0)
        expect(reach).not.toBeNull()
        if (gear === 'road') expect(reach!).toBeCloseTo(OMEGA.wheelRadius, 2)
        else if (gear === 'offroad') expect(reach!).toBeGreaterThanOrEqual(OMEGA.wheelRadius - 0.02)
        else expect(reach!).toBeGreaterThan(0.4)

        // Track steel geometry disposal cleanly frees its tiled buffer.
        let steelGeoDisposed = false
        wheels.meshes[1].geometry.addEventListener('dispose', () => { steelGeoDisposed = true })
        wheels.dispose()
        expect(steelGeoDisposed).toBe(true)
      } finally {
        wheels.dispose()
      }
    }

    // Verify adoptGlb cleanly disposes the fallback DynamicMeshBatch steel mesh without throwing.
    const wheelNode = new THREE.Group()
    wheelNode.name = 'omega-wheel'
    const tyreMat = new THREE.MeshStandardMaterial({ name: 'tyre' })
    const rimMat = new THREE.MeshStandardMaterial({ name: 'wheel' })
    const tyreGeo = new THREE.CylinderGeometry(0.5, 0.5, 0.35, 16).rotateZ(Math.PI / 2)
    const rimGeo = new THREE.CylinderGeometry(0.3, 0.3, 0.32, 12).rotateZ(Math.PI / 2)
    wheelNode.add(new THREE.Mesh(tyreGeo, tyreMat), new THREE.Mesh(rimGeo, rimMat))
    const road = new OmegaWheels('road', 4)
    try {
      let fallbackSteelDisposed = false
      road.meshes[1].geometry.addEventListener('dispose', () => { fallbackSteelDisposed = true })
      road.adoptGlb(wheelNode, 1, () => new THREE.MeshStandardMaterial())
      expect(fallbackSteelDisposed).toBe(true)
      expect(road.meshes.length).toBeGreaterThanOrEqual(1)
    } finally {
      road.dispose()
      tyreGeo.dispose()
      rimGeo.dispose()
      tyreMat.dispose()
      rimMat.dispose()
    }
  })
})
