import * as THREE from 'three/webgpu'
import { describe, expect, it } from 'vitest'
import { DynamicMeshBatch } from '../../src/vehicles/skins/dynamicBatch'

describe('DynamicMeshBatch matrix caching and normal transforms (#1553)', () => {
  it('skips redundant vertex/normal transforms and GPU uploads for unchanged non-dyadic float64 matrices', () => {
    const template = new THREE.BoxGeometry(0.4, 1.2, 0.3)
    const material = new THREE.MeshStandardMaterial()
    const batch = new DynamicMeshBatch(template, material, 4)

    // Non-dyadic values (0.1, 0.3, 0.7, sin/cos of 0.37 rad) round under Float32Array
    // and previously defeated the dirty check on every single frame.
    const m = new THREE.Matrix4().compose(
      new THREE.Vector3(0.1, -0.3, 0.7),
      new THREE.Quaternion().setFromEuler(new THREE.Euler(0.37, -0.61, 0.19)),
      new THREE.Vector3(1.1, 0.9, 1.3),
    )

    const pos = batch.geometry.getAttribute('position') as THREE.BufferAttribute
    const nor = batch.geometry.getAttribute('normal') as THREE.BufferAttribute

    batch.setMatrixAt(0, m)
    const vPos1 = pos.version
    const vNor1 = nor.version
    expect(vPos1).toBeGreaterThan(0)
    expect(vNor1).toBeGreaterThan(0)

    // Repeating the exact same matrix must be a no-op with zero buffer re-uploads.
    batch.setMatrixAt(0, m)
    expect(pos.version).toBe(vPos1)
    expect(nor.version).toBe(vNor1)

    // Any real change still updates vertices, normals, and attribute versions.
    m.elements[12] += 1e-4
    batch.setMatrixAt(0, m)
    expect(pos.version).toBe(vPos1 + 1)
    expect(nor.version).toBe(vNor1 + 1)

    // Transformed normals remain exact unit vectors under non-uniform scale.
    const nArr = nor.array as Float32Array
    const vertCount = template.getAttribute('position').count
    for (let i = 0; i < vertCount; i++) {
      const o = i * 3
      const len = Math.hypot(nArr[o], nArr[o + 1], nArr[o + 2])
      expect(len).toBeCloseTo(1, 4)
    }

    batch.geometry.dispose()
    template.dispose()
    material.dispose()
  })
})
