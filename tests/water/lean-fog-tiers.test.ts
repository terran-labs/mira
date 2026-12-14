import { describe, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import { uniform } from 'three/tsl'
import type { Game } from '../../src/core/Game'
import type { Terrain } from '../../src/world/Terrain'
import { Underwater } from '../../src/world/water/underwater'
import { heightFog, weatherFog } from '../../src/world/weather/fog'
import { createFogBanks } from '../../src/world/weather/fogBanks'
import { createFallMaterial } from '../../src/world/water/falls'
import { createOpaqueStoneMaterial } from '../../src/world/terrain/BenthicReef'
import { createTerrainMaterial } from '../../src/world/terrain/material'
import { caveRockGeometry, createCaveRock } from '../../src/world/terrain/caves/rockMaterial'
import { createArchitecturalSolidMaterial } from '../../src/world/terrain/MonumentSystem'
import { createGeodesicGlassMaterial, createSpaceBaseSolidMaterial } from '../../src/world/architecture/biosphereFx'
import { headlampMaterial } from '../../src/vehicles/effects/headlampOptics'
import { applyShowroom } from '../../src/vehicles/skins/showroom'
import { params } from '../../shared/params'
import { qualityProfile, vehicleShading } from '../../src/core/quality'
import { shaderScopeErrors } from '../lib/shaderScope'

function buildWithFog(
  mesh: THREE.Mesh,
  Builder: typeof THREE.WGSLNodeBuilder | typeof THREE.GLSLNodeBuilder,
  f16: boolean,
  liquid: 'water' | null = 'water',
): { vertex: string; fragment: string } {
  const renderer = new THREE.WebGPURenderer({ canvas: {} as HTMLCanvasElement })
  Object.assign(renderer, { _bindings: undefined })
  Object.assign(renderer.backend, { renderer })
  renderer.hasFeature = (name: string) => f16 && name === 'shader-f16'
  ;(renderer as unknown as { hasCompatibility: () => boolean }).hasCompatibility = () => false
  const scene = new THREE.Scene(), camera = new THREE.PerspectiveCamera(), sky = new THREE.HemisphereLight()
  const terrain = {
    size: 2048,
    heightAt: () => -20,
    liquidKindAt: () => liquid,
    liquidHeightAt: () => (liquid ? 0 : -1000),
  } as unknown as Terrain
  const banks = createFogBanks(terrain)
  const fogColor = uniform(new THREE.Color(0x6ea0cc))
  const sunDir = new THREE.Vector3(0.4, 0.6, 0.5).normalize()
  const sunCol = new THREE.Color(1, 0.96, 0.9)
  const haze = heightFog(
    fogColor,
    uniform(0.0002),
    {
      direction: () => sunDir,
      color: () => sunCol,
      sky: () => sky.color,
      fxColor: fogColor,
    },
    banks.input,
  )
  scene.fogNode = weatherFog(haze)
  const game = { scene, camera } as unknown as Game
  const underwater = new Underwater(game, terrain)
  scene.add(mesh, sky)
  try {
    const b = new Builder(mesh, renderer) as unknown as {
      scene: THREE.Scene
      camera: THREE.Camera
      lightsNode: THREE.LightsNode
      fogNode: unknown
      build(): void
      vertexShader: string
      fragmentShader: string
    }
    b.scene = scene
    b.camera = camera
    b.lightsNode = new THREE.LightsNode().setLights([sky])
    b.fogNode = scene.fogNode
    b.build()
    return { vertex: b.vertexShader, fragment: b.fragmentShader }
  } finally {
    scene.remove(mesh)
    underwater.dispose()
    banks.dispose()
  }
}

describe('opt-in leanFog tiers in Underwater fogNode (#151)', () => {
  it('compiles fx, underwater, and vehicle tiers cleanly across WGSL f16/f32 and GLSL with large WGSL savings', () => {
    const geo = new THREE.BoxGeometry(1, 1, 1)
    const make = (tier?: 'fx' | 'underwater' | 'vehicle', physical = false) => {
      const m = physical
        ? new THREE.MeshPhysicalNodeMaterial({ color: 0x336699, roughness: 0.4, clearcoat: 1 })
        : new THREE.MeshStandardNodeMaterial({ color: 0x336699, roughness: 0.7 })
      if (tier) m.userData.leanFog = tier
      return new THREE.Mesh(geo, m)
    }

    const fullMesh = make(undefined)
    const fxMesh = make('fx')
    const underMesh = make('underwater')
    const vehMesh = make('vehicle', true)
    const fullPhysMesh = make(undefined, true)

    try {
      const fullF16 = buildWithFog(fullMesh, THREE.WGSLNodeBuilder, true, 'water')
      const fxF16 = buildWithFog(fxMesh, THREE.WGSLNodeBuilder, true, 'water')
      const underF16 = buildWithFog(underMesh, THREE.WGSLNodeBuilder, true, 'water')
      const vehF16 = buildWithFog(vehMesh, THREE.WGSLNodeBuilder, true, 'water')
      const fullPhysF16 = buildWithFog(fullPhysMesh, THREE.WGSLNodeBuilder, true, 'water')

      const fxF32 = buildWithFog(fxMesh, THREE.WGSLNodeBuilder, false, 'water')
      const underF32 = buildWithFog(underMesh, THREE.WGSLNodeBuilder, false, 'water')
      const vehF32 = buildWithFog(vehMesh, THREE.WGSLNodeBuilder, false, 'water')

      const fxGlsl = buildWithFog(fxMesh, THREE.GLSLNodeBuilder, false, 'water')
      const underGlsl = buildWithFog(underMesh, THREE.GLSLNodeBuilder, false, 'water')
      const vehGlsl = buildWithFog(vehMesh, THREE.GLSLNodeBuilder, false, 'water')

      for (const [label, st, lang] of [
        ['full-f16', fullF16, 'wgsl'],
        ['fx-f16', fxF16, 'wgsl'],
        ['underwater-f16', underF16, 'wgsl'],
        ['vehicle-f16', vehF16, 'wgsl'],
        ['fx-f32', fxF32, 'wgsl'],
        ['underwater-f32', underF32, 'wgsl'],
        ['vehicle-f32', vehF32, 'wgsl'],
        ['fx-glsl', fxGlsl, 'glsl'],
        ['underwater-glsl', underGlsl, 'glsl'],
        ['vehicle-glsl', vehGlsl, 'glsl'],
      ] as const) {
        expect(shaderScopeErrors(st.vertex, st.fragment, lang), label).toEqual([])
      }

      // Every leanFog tier drops >= 17 KB (with fogBanks) and >= 30 KB on 'fx' of planetary weatherFog WGSL.
      expect(fullF16.fragment.length - fxF16.fragment.length).toBeGreaterThanOrEqual(30_000)
      expect(fullF16.fragment.length - underF16.fragment.length).toBeGreaterThanOrEqual(17_000)
      expect(fullPhysF16.fragment.length - vehF16.fragment.length).toBeGreaterThanOrEqual(17_000)

      // 'underwater' and 'vehicle' keep underwater seabed caustics + Beer-Lambert extinction; 'fx' omits caustics.
      expect(underF16.fragment).toContain('applyCausticF16')
      expect(vehF16.fragment).toContain('applyCausticF16')
      expect(fxF16.fragment).not.toContain('applyCausticF16')
      expect(underF16.fragment.length).toBeGreaterThan(fxF16.fragment.length)

      // Dry-world (!includeWater && !includeLava) still applies lean air haze and drops full weatherFog.
      const dryFull = buildWithFog(fullMesh, THREE.WGSLNodeBuilder, true, null)
      const dryUnder = buildWithFog(underMesh, THREE.WGSLNodeBuilder, true, null)
      const dryVeh = buildWithFog(vehMesh, THREE.WGSLNodeBuilder, true, null)
      const dryFx = buildWithFog(fxMesh, THREE.WGSLNodeBuilder, true, null)
      expect(shaderScopeErrors(dryUnder.vertex, dryUnder.fragment, 'wgsl'), 'dry-under').toEqual([])
      expect(shaderScopeErrors(dryVeh.vertex, dryVeh.fragment, 'wgsl'), 'dry-veh').toEqual([])
      expect(shaderScopeErrors(dryFx.vertex, dryFx.fragment, 'wgsl'), 'dry-fx').toEqual([])
      expect(dryFull.fragment.length - dryUnder.fragment.length).toBeGreaterThanOrEqual(17_000)
      expect(dryFull.fragment.length - dryFx.fragment.length).toBeGreaterThanOrEqual(17_000)
    } finally {
      geo.dispose()
      for (const m of [fullMesh, fxMesh, underMesh, vehMesh, fullPhysMesh]) (m.material as THREE.Material).dispose()
    }
  })

  it('tags production materials with the right leanFog tier and gates horizon materials to mobile', () => {
    const prevProfile = qualityProfile.value
    const fallMat = createFallMaterial()
    const stoneMat = createOpaqueStoneMaterial({ name: 'test-stone' })
    const opticsMat = headlampMaterial(uniform(1), uniform(0))
    const terrainLook = createTerrainMaterial()
    const prevShade = params.get(vehicleShading.def.id)!.value
    params.set(vehicleShading.def.id, 2)
    const root = new THREE.Group()
    const geo = new THREE.BoxGeometry(1, 1, 1)
    const paintSrc = new THREE.MeshStandardMaterial({ color: 0x2266cc, name: 'paint' })
    paintSrc.userData.showroom = 'paint'
    const glassSrc = new THREE.MeshStandardMaterial({ color: 0x030508, transparent: true, opacity: 0.86, name: 'glass' })
    glassSrc.userData.showroom = 'trim'
    const paintMesh = new THREE.Mesh(geo, paintSrc)
    const glassMesh = new THREE.Mesh(geo, glassSrc)
    root.add(paintMesh, glassMesh)
    const disposeShowroom = applyShowroom(root, () => {}, true)
    try {
      expect(fallMat.userData.leanFog).toBe('fx')
      expect(opticsMat.userData.leanFog).toBe('fx')
      expect(stoneMat.userData.leanFog).toBe('underwater')
      expect((paintMesh.material as THREE.Material).userData.leanFog).toBe('vehicle')
      expect((glassMesh.material as THREE.Material).userData.leanFog).toBe('fx')
      expect(terrainLook.material.userData.leanFog).toBeUndefined()

      terrainLook.setLook(0, false, false, 1e6)

      // Desktop profile: horizon-spanning / terrain-welded materials stay on full planetary weatherFog.
      params.set(qualityProfile.def.id, 2) // desktop
      const deskCave = createCaveRock(terrainLook)
      const deskArch = createArchitecturalSolidMaterial()
      const deskSbSolid = createSpaceBaseSolidMaterial(uniform(0))
      const deskSbGlass = createGeodesicGlassMaterial(uniform(new THREE.Color(0x88ccff)))
      try {
        expect(deskCave.material.userData.leanFog).toBeUndefined()
        expect(deskArch.name).toBe('architectural-solid')
        expect(deskArch.userData.leanFog).toBeUndefined()
        expect(deskSbSolid.userData.leanFog).toBeUndefined()
        expect(deskSbGlass.userData.leanFog).toBeUndefined()
      } finally {
        deskCave.dispose()
        deskArch.dispose()
        deskSbSolid.dispose()
        deskSbGlass.dispose()
      }

      // Mobile profile: horizon-spanning / terrain-welded props opt into leanFog ('underwater' / 'fx').
      params.set(qualityProfile.def.id, 1) // mobile
      const cave = createCaveRock(terrainLook)
      const archSolid = createArchitecturalSolidMaterial()
      const sbSolid = createSpaceBaseSolidMaterial(uniform(0))
      const sbGlass = createGeodesicGlassMaterial(uniform(new THREE.Color(0x88ccff)))
      const caveGeo = caveRockGeometry('lean-fog-cave', {
        positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]),
        normals: new Float32Array([0, 1, 0, 0, 1, 0, 0, 1, 0]),
        volcanic: new Float32Array([0, 0, 0]),
        skin: new Float32Array([1, 0.5, 0]),
        light: new Float32Array([1, 1, 1]),
        glow: new Float32Array([0, 0, 0]),
        indices: new Uint32Array([0, 1, 2]),
      })
      const archGeo = new THREE.BoxGeometry(1, 1, 1)
      archGeo.setAttribute('color', new THREE.BufferAttribute(new Float32Array(archGeo.attributes.position.count * 3), 3))
      archGeo.setAttribute('surf', new THREE.BufferAttribute(new Float32Array(archGeo.attributes.position.count * 3), 3))
      const caveMesh = new THREE.Mesh(caveGeo, cave.material)
      const archMesh = new THREE.Mesh(archGeo, archSolid)
      try {
        expect(cave.material.userData.leanFog).toBe('underwater')
        expect(archSolid.name).toBe('architectural-solid')
        expect(archSolid.userData.leanFog).toBe('underwater')
        expect(sbSolid.userData.leanFog).toBe('underwater')
        expect(sbGlass.userData.leanFog).toBe('fx')

        const caveLean = buildWithFog(caveMesh, THREE.WGSLNodeBuilder, true, 'water')
        delete cave.material.userData.leanFog
        const caveFull = buildWithFog(caveMesh, THREE.WGSLNodeBuilder, true, 'water')
        cave.material.userData.leanFog = 'underwater'
        expect(shaderScopeErrors(caveLean.vertex, caveLean.fragment, 'wgsl'), 'cave-rock lean').toEqual([])
        expect(caveFull.fragment.length - caveLean.fragment.length).toBeGreaterThanOrEqual(17_000)
        expect(caveLean.fragment).toContain('applyCausticF16')

        const archLean = buildWithFog(archMesh, THREE.WGSLNodeBuilder, true, 'water')
        delete archSolid.userData.leanFog
        const archFull = buildWithFog(archMesh, THREE.WGSLNodeBuilder, true, 'water')
        archSolid.userData.leanFog = 'underwater'
        expect(shaderScopeErrors(archLean.vertex, archLean.fragment, 'wgsl'), 'architectural-solid lean').toEqual([])
        expect(archFull.fragment.length - archLean.fragment.length).toBeGreaterThanOrEqual(17_000)
        expect(archLean.fragment).toContain('applyCausticF16')
      } finally {
        caveGeo.dispose()
        archGeo.dispose()
        cave.dispose()
        archSolid.dispose()
        sbSolid.dispose()
        sbGlass.dispose()
      }
    } finally {
      disposeShowroom()
      geo.dispose()
      paintSrc.dispose()
      glassSrc.dispose()
      fallMat.dispose()
      stoneMat.dispose()
      opticsMat.dispose()
      terrainLook.dispose()
      params.set(vehicleShading.def.id, prevShade)
      params.set(qualityProfile.def.id, prevProfile)
    }
  })
})
