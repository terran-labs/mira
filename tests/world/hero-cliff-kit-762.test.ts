/**
 * Production Hybrid Hero Cliff Kit invariants (#762):
 *  - All committed Alpine Hero Cliff Kit GLBs under src/assets/terrain/cliffs/ decode cleanly
 *    via meshopt, are texture-free, carry POSITION/NORMAL/TEXCOORD_0/TANGENT, fit normalized
 *    [-1..1] x [-0.50..+1.00] coordinates, and meet exact desktop LOD0 / mobile LOD1 tri budgets.
 *  - The 2-layer baked normal+AO KTX2 array passes header inspection, and the entire kit stays
 *    under 650 KiB raw.
 *  - Strictly lazy loading: zero hero cliff kit requests on Volcanic, rev-0 Alpine, or before
 *    entering a biome with a hero cliff recipe.
 *  - `TerrainOutcroppings.applyHeroCliffKit` cleanly upgrades archetypes 0 & 1 to the Hero Cliff
 *    Kit (1 shared material / pipeline, `leanFog = 'fx'` on mobile, uniform shadow flags) while
 *    keeping hillside archetypes 2 & 3 on Path A procedural outcrops, staying <= 14k visible tris
 *    on Phone Medium and passing full WGSL shader validation (PBR & procedural fallback, f32/f16).
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import { params } from '../../shared/params'
import { qualityProfile } from '../../src/core/quality'
import { shaderF16Enabled } from '../../src/core/shaderF16'
import { parseMeshoptGlb } from '../../src/vehicles/skins/meshoptGlb'
import { updateCurve } from '../../src/world/curve'
import { applyPlanet } from '../../src/world/planets'
import { generateTerrain } from '../../src/world/terrain/generate'
import { sierraBasinFrame } from '../../src/world/terrain/glacialBasinFrame'
import {
  HERO_CLIFF_SKIRT_LOCAL_Y, createHeroCliffMaterial, heroCliffKitLoadCount,
  resetHeroCliffKitStateForTest, type LoadedHeroCliffKit,
} from '../../src/world/terrain/heroCliffKit'
import { extractNormalizedCliffGeometry } from '../../src/world/terrain/heroCliffKitLoad'
import { DEFAULT_OUTCROP_RECIPES } from '../../src/world/terrain/outcropRecipes'
import { terrainPbrRocks } from '../../src/world/terrain/pbrTerrainPacks'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { currentTerrainSettings } from '../../src/world/terrain/settings'
import { TerrainOutcroppings } from '../../src/world/terrain/TerrainOutcroppings'
// @ts-expect-error Plain Node gate script shared with build verification.
import { inspectTerrainCliffKtx2, inspectVehicleGlb } from '../../tools/check-shipped-assets.mjs'
import { validateShaderMesh } from '../lib/shaderScope'

const CLIFFS_DIR = join(process.cwd(), 'src/assets/terrain/cliffs')

afterAll(() => {
  resetHeroCliffKitStateForTest()
  applyPlanet('volcanic', 1, { nameSeed: 0 })
})

async function loadLocalGeometry(filename: string): Promise<{ geo: THREE.BufferGeometry; tris: number; bytes: number }> {
  const buf = readFileSync(join(CLIFFS_DIR, filename))
  expect(inspectVehicleGlb(buf), `${filename} GLB gate`).toEqual([])
  const gltf = await parseMeshoptGlb(buf)
  const { geo, tris } = extractNormalizedCliffGeometry(gltf.scene, filename)
  return { geo, tris, bytes: buf.byteLength }
}

function dummyCliffArrayTexture(): THREE.DataArrayTexture {
  const data = new Uint8Array(4 * 4 * 2 * 4)
  for (let i = 0; i < data.length; i += 4) {
    data[i] = 128
    data[i + 1] = 128
    data[i + 2] = 220
    data[i + 3] = 255
  }
  const tex = new THREE.DataArrayTexture(data, 4, 4, 2)
  tex.colorSpace = THREE.NoColorSpace
  tex.needsUpdate = true
  return tex
}

describe('Production Hybrid Hero Cliff Kit (#762)', () => {
  it('ships valid, compact, texture-free meshopt GLBs (LOD0 + mobile LOD1) and 2-layer KTX2 maps under 650 KiB total', async () => {
    const specs = [
      { file: 'alpine-cliff-face.glb', minTris: 2800, maxTris: 4000 },
      { file: 'alpine-cliff-wing.glb', minTris: 2400, maxTris: 3400 },
      { file: 'alpine-cliff-face-lod1.glb', minTris: 700, maxTris: 1200 },
      { file: 'alpine-cliff-wing-lod1.glb', minTris: 600, maxTris: 1050 },
    ]
    let totalBytes = 0

    for (const sp of specs) {
      const { geo, tris, bytes } = await loadLocalGeometry(sp.file)
      totalBytes += bytes
      try {
        expect(bytes, `${sp.file} size`).toBeLessThanOrEqual(100 * 1024)
        expect(tris, `${sp.file} tris`).toBeGreaterThanOrEqual(sp.minTris)
        expect(tris, `${sp.file} tris`).toBeLessThanOrEqual(sp.maxTris)
        expect(geo.getAttribute('position')).toBeDefined()
        expect(geo.getAttribute('normal')).toBeDefined()
        const uvAttr = geo.getAttribute('uv')
        expect(uvAttr).toBeDefined()
        expect(geo.getAttribute('tangent')).toBeDefined()
        for (let i = 0; i < uvAttr.count; i++) {
          const u = uvAttr.getX(i), v = uvAttr.getY(i)
          expect(u, `${sp.file} uv.x`).toBeGreaterThanOrEqual(-0.01)
          expect(u, `${sp.file} uv.x`).toBeLessThanOrEqual(1.01)
          expect(v, `${sp.file} uv.y`).toBeGreaterThanOrEqual(-0.01)
          expect(v, `${sp.file} uv.y`).toBeLessThanOrEqual(1.01)
        }
        const box = geo.boundingBox!
        expect(box.min.y, `${sp.file} skirt bottom`).toBeGreaterThanOrEqual(HERO_CLIFF_SKIRT_LOCAL_Y - 0.03)
        expect(box.min.y, `${sp.file} skirt bottom`).toBeLessThanOrEqual(HERO_CLIFF_SKIRT_LOCAL_Y + 0.03)
        expect(box.max.y, `${sp.file} crown top`).toBeGreaterThanOrEqual(0.95)
        expect(box.max.y, `${sp.file} crown top`).toBeLessThanOrEqual(1.05)
        expect(Math.abs(box.min.x)).toBeLessThanOrEqual(1.05)
        expect(Math.abs(box.max.x)).toBeLessThanOrEqual(1.05)
      } finally {
        geo.dispose()
      }
    }

    const mapsBuf = readFileSync(join(CLIFFS_DIR, 'alpine-cliff-maps.ktx2'))
    expect(inspectTerrainCliffKtx2(mapsBuf)).toEqual([])
    expect(mapsBuf.readUInt32LE(32)).toBe(2) // 2 layers: Face=0, Wing=1
    totalBytes += mapsBuf.byteLength
    expect(totalBytes, 'total Alpine Hero Cliff Kit raw bytes').toBeLessThanOrEqual(650 * 1024)
  })

  it('makes zero lazy hero cliff kit requests on Volcanic worlds or Alpine revision 0', () => {
    resetHeroCliffKitStateForTest()
    const fakeWorld = { createCollider: () => ({ isValid: () => false }), removeCollider: () => {} } as unknown as import('@dimforge/rapier3d-compat').World

    applyPlanet('volcanic', 1, { nameSeed: 1, fresh: true })
    // New Fire worlds generate their own columns. Neither those nor legacy
    // worlds without basalt should request the Alpine kit.
    for (const volcanicBasalt of [0, 1]) {
      const volcData = generateTerrain(1, { ...currentTerrainSettings(), volcanicBasalt })
      const volcSys = new TerrainOutcroppings(new THREE.Scene(), fakeWorld, new HeightSampler(volcData), new THREE.PerspectiveCamera(), DEFAULT_OUTCROP_RECIPES, true)
      try {
        if (!volcanicBasalt) expect(volcSys.active).toBe(false)
        expect(heroCliffKitLoadCount('alpine')).toBe(0)
      } finally {
        volcSys.dispose()
      }
    }

    applyPlanet('alpine', 373048, { nameSeed: 1, fresh: true })
    const rev0Data = generateTerrain(373048, { ...currentTerrainSettings(), alpineRevision: 0 })
    const rev0Sys = new TerrainOutcroppings(new THREE.Scene(), fakeWorld, new HeightSampler(rev0Data), new THREE.PerspectiveCamera(), DEFAULT_OUTCROP_RECIPES, true)
    try {
      expect(rev0Sys.active).toBe(false)
      expect(heroCliffKitLoadCount('alpine')).toBe(0)
    } finally {
      rev0Sys.dispose()
    }
  })

  it('cleanly upgrades archetypes 0 & 1 to Hybrid Hero Cliffs, keeps archetypes 2 & 3 procedural, stays within Phone Medium tri budget, and passes WGSL validation', async () => {
    const prevProfile = qualityProfile.value
    const prevF16 = shaderF16Enabled.value
    const prevPbr = terrainPbrRocks.value
    params.set(qualityProfile.def.id, 1) // mobile

    const face = await loadLocalGeometry('alpine-cliff-face-lod1.glb')
    const wing = await loadLocalGeometry('alpine-cliff-wing-lod1.glb')
    const mapsTex = dummyCliffArrayTexture()

    applyPlanet('alpine', 373048, { nameSeed: 1, fresh: true })
    const data = generateTerrain(373048, { ...currentTerrainSettings(), alpineRevision: 1 })
    const sampler = new HeightSampler(data)
    const frame = sierraBasinFrame(data)
    const scene = new THREE.Scene()
    const camera = new THREE.PerspectiveCamera(58, 390 / 844, 0.2, 2400)
    const fakeWorld = { createCollider: () => ({ isValid: () => false }), removeCollider: () => {} } as unknown as import('@dimforge/rapier3d-compat').World
    const sys = new TerrainOutcroppings(scene, fakeWorld, sampler, camera, DEFAULT_OUTCROP_RECIPES, true)

    try {
      expect(sys.active).toBe(true)
      expect(sys.stats.heroKitActive).toBe(false)

      const kit: LoadedHeroCliffKit = {
        id: 'alpine',
        tier: 'mobile',
        faceGeo: face.geo,
        wingGeo: wing.geo,
        mapsTexture: mapsTex as unknown as THREE.CompressedArrayTexture,
        faceTris: face.tris,
        wingTris: wing.tris,
        wireBytes: 515_000,
        totalMs: 12,
      }
      sys.applyHeroCliffKit(kit)
      expect(sys.stats.heroKitActive).toBe(true)

      camera.position.set(frame.view.eye.x, frame.nearShore.y + 2, frame.view.eye.z)
      camera.lookAt(
        frame.view.eye.x + frame.view.dirX * 300,
        frame.nearShore.y + 40,
        frame.view.eye.z + frame.view.dirZ * 300,
      )
      camera.updateProjectionMatrix()
      camera.updateMatrixWorld(true)
      updateCurve(camera.position, data.size)
      sys.refreshVisibility()

      expect(sys.stats.drawCalls).toBeGreaterThan(0)
      expect(sys.stats.drawCalls).toBeLessThanOrEqual(4)
      expect(sys.stats.visibleTriangles).toBeLessThanOrEqual(14_000)

      // Archetypes 0 & 1 share 1 Hero Cliff material with cliffMapLayer 0 & 1; archetypes 2 & 3 stay Path A procedural.
      const meshes: THREE.InstancedMesh[] = []
      sys.group.traverse(o => { if (o instanceof THREE.InstancedMesh) meshes.push(o) })
      const heroMeshes = meshes.filter(m => m.name.includes('-hero-'))
      const procMeshes = meshes.filter(m => !m.name.includes('-hero-'))
      expect(heroMeshes.length).toBe(2)
      expect(procMeshes.length).toBe(2)
      expect(heroMeshes[0].material).toBe(heroMeshes[1].material)
      expect((heroMeshes[0].material as THREE.Material).userData.leanFog).toBe('fx')
      expect(heroMeshes.map(m => m.userData.cliffMapLayer).sort()).toEqual([0, 1])
      for (const m of meshes) {
        expect(m.receiveShadow).toBe(true)
        expect(m.castShadow).toBe(false)
      }
      const warm = [...sys.precompileMeshes()]
      const cliffMaterials = new Set(meshes.map(mesh => mesh.material))
      expect(cliffMaterials.size).toBe(2)
      expect(warm.filter(mesh => cliffMaterials.has(mesh.material))).toHaveLength(2)
      // All debris forms share a third material. Warm it just once.
      expect(warm.filter(mesh => !cliffMaterials.has(mesh.material))).toHaveLength(1)

      // Full WGSL compilation check on Hero Cliff material in PBR & procedural fallback modes (f32 & f16).
      for (const pbr of [1, 0]) {
        params.set(terrainPbrRocks.def.id, pbr)
        for (const f16 of [false, true]) {
          shaderF16Enabled.value = f16
          const bundle = createHeroCliffMaterial('alpine', mapsTex)
          try {
            const testMesh = new THREE.InstancedMesh(face.geo, bundle.material, 2)
            testMesh.userData.cliffMapLayer = 0
            expect(validateShaderMesh(testMesh), `heroCliff pbr=${pbr} f16=${f16}`).toEqual([])
          } finally {
            bundle.dispose()
          }
        }
      }

      // Alpine rev 2 multi-lake world also upgrades cleanly to Hybrid Hero Cliffs within <= 4 draws & <= 14k mobile tris.
      const rev2Data = generateTerrain(373048, { ...currentTerrainSettings(), alpineAscent: 1, alpineRelief: 4, alpineRevision: 2, landlocked: 0 })
      const rev2Sampler = new HeightSampler(rev2Data)
      const rev2Scene = new THREE.Scene()
      const rev2Sys = new TerrainOutcroppings(rev2Scene, fakeWorld, rev2Sampler, camera, DEFAULT_OUTCROP_RECIPES, true)
      try {
        expect(rev2Sys.active).toBe(true)
        rev2Sys.applyHeroCliffKit(kit)
        expect(rev2Sys.stats.heroKitActive).toBe(true)
        const sp = rev2Data.layout.spawns[0]
        const prim = rev2Data.inlandLakes!.find(l => l.primary)!
        camera.position.set(sp.x, rev2Sampler.heightAt(sp.x, sp.z) + 4, sp.z)
        camera.lookAt(prim.x, prim.surface + 20, prim.z)
        camera.updateMatrixWorld(true)
        updateCurve(camera.position, rev2Data.size)
        rev2Sys.refreshVisibility()
        expect(rev2Sys.stats.drawCalls).toBeGreaterThan(0)
        expect(rev2Sys.stats.drawCalls).toBeLessThanOrEqual(4)
        expect(rev2Sys.stats.visibleTriangles).toBeLessThanOrEqual(14_000)
      } finally {
        rev2Sys.dispose()
      }
    } finally {
      sys.dispose()
      face.geo.dispose()
      wing.geo.dispose()
      mapsTex.dispose()
      params.set(terrainPbrRocks.def.id, prevPbr)
      shaderF16Enabled.value = prevF16
      params.set(qualityProfile.def.id, prevProfile)
    }
  })
})
