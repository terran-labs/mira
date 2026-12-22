/**
 * #212: Seamless still/flowing water meshing on landlocked Alpine worlds (#762).
 *
 * Under WebGPU refraction (`whole = 1` in surface.ts), a seated river's confluence ribbon
 * extends over its receiving lake/pool at full opacity (`settle = 1`, `thin = 1`), relying
 * on the river and the receiving still water sharing the same material so the settled overlap
 * produces identical pixels.
 *
 * Bug caught in live WebGPU verification on `alpine.4`: landlocked Alpine pools and lakes
 * rendered with `calmLake.material` (`0x2e5f52 / 0x0a2c35`, `calmLakeOptics`), while rivers
 * still bound `newRiver.material` (ocean-blue palette, no calm optics), stamping two razor-sharp
 * bright-blue rectangles inside Alpine river-mouth ponds.
 */
import { afterEach, describe, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import { applyPlanet } from '../../src/world/planets'
import { generateTerrain } from '../../src/world/terrain/generate'
import { HeightSampler, sealSeam } from '../../src/world/terrain/sampler'
import { currentTerrainSettings } from '../../src/world/terrain/settings'
import { Volcanics } from '../../src/world/terrain/volcanics'
import { trackedAcrossWater } from '../../src/world/water/acrossSurface'

type Entry = { mesh: THREE.Mesh; worldUv: boolean }

afterEach(() => {
  applyPlanet('volcanic', 1, { nameSeed: 0 })
})

describe('Alpine river-to-calm-lake material parity (#212)', () => {
  it('binds rivers and receiving calm-lake pools to the exact same Calm lake material on Alpine Rev 2', () => {
    applyPlanet('alpine', 4, { nameSeed: 1 })
    const data = generateTerrain(4, {
      ...currentTerrainSettings(),
      alpineAscent: 1,
      alpineRelief: 4,
      alpineRevision: 2,
      landlocked: 0,
    })
    sealSeam(data)
    const sampler = new HeightSampler(data)
    const camera = new THREE.PerspectiveCamera()
    camera.position.set(0, 50, 0)
    const volcanics = new Volcanics(new THREE.Scene(), sampler, () => 1, () => 1, camera)
    try {
      const inner = volcanics as unknown as {
        meshes: Entry[]
        fallMaterial: THREE.Material
        newRiver: { material: THREE.Material }
        calmLake: { material: THREE.Material } | null
      }
      expect(inner.calmLake).not.toBeNull()
      const calmMat = inner.calmLake!.material
      const riverMeshes = inner.meshes.filter(e => !e.worldUv && e.mesh.material === calmMat)
      const mismatchedRivers = inner.meshes.filter(e => !e.worldUv && e.mesh.material === inner.newRiver.material)
      const calmPools = inner.meshes.filter(e => e.worldUv && e.mesh.material === calmMat)

      expect(calmPools.length).toBeGreaterThan(0)
      expect(riverMeshes.length).toBeGreaterThan(0)
      // Zero flowing rivers on landlocked Alpine may use the mismatched ocean-blue newRiver material.
      expect(mismatchedRivers.length).toBe(0)
      // Calm-lake rivers still register as 'above' for underwater render-order sorting (#738),
      // while still calm lakes keep their own WATER_RENDER_ORDER.
      for (const { mesh } of riverMeshes) expect(trackedAcrossWater().get(mesh)).toBe('above')
      for (const { mesh } of calmPools) expect(trackedAcrossWater().has(mesh)).toBe(false)
    } finally {
      volcanics.dispose()
    }
  })

  it('preserves standard Inland water material on non-landlocked Archipelago worlds', () => {
    applyPlanet('archipelago', 1, { nameSeed: 1 })
    const data = generateTerrain(1, currentTerrainSettings())
    sealSeam(data)
    const sampler = new HeightSampler(data)
    const camera = new THREE.PerspectiveCamera()
    camera.position.set(0, 50, 0)
    const volcanics = new Volcanics(new THREE.Scene(), sampler, () => 1, () => 1, camera)
    try {
      const inner = volcanics as unknown as {
        meshes: Entry[]
        newRiver: { material: THREE.Material }
        calmLake: { material: THREE.Material } | null
      }
      const rivers = inner.meshes.filter(e => !e.worldUv && e.mesh.material === inner.newRiver.material)
      expect(inner.calmLake).toBeNull()
      expect(rivers.length).toBeGreaterThan(0)
    } finally {
      volcanics.dispose()
    }
  })
})
