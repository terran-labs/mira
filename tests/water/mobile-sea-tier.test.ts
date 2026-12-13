import { afterEach, describe, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import { uniform } from 'three/tsl'
import { params } from '../../shared/params'
import { qualityProfile } from '../../src/core/quality'
import type { Game } from '../../src/core/Game'
import type { Terrain } from '../../src/world/Terrain'
import { apronGeometry } from '../../src/world/terrain/volcanics'
import { buildBedTexture, createWaterSurface } from '../../src/world/water/surface'
import { Underwater } from '../../src/world/water/underwater'
import { heightFog, weatherFog } from '../../src/world/weather/fog'
import { shaderScopeErrors } from '../lib/shaderScope'

afterEach(() => {
  params.set(qualityProfile.def.id, qualityProfile.def.default)
})

function buildWithFog(
  mesh: THREE.Mesh,
  Builder: typeof THREE.WGSLNodeBuilder | typeof THREE.GLSLNodeBuilder,
  f16: boolean,
): { vertex: string; fragment: string } {
  const renderer = new THREE.WebGPURenderer({ canvas: {} as HTMLCanvasElement })
  Object.assign(renderer, { _bindings: undefined })
  Object.assign(renderer.backend, { renderer })
  renderer.hasFeature = (name: string) => f16 && name === 'shader-f16'
  ;(renderer as unknown as { hasCompatibility: () => boolean }).hasCompatibility = () => false
  const scene = new THREE.Scene(), camera = new THREE.PerspectiveCamera(), sky = new THREE.HemisphereLight()
  const haze = heightFog(uniform(new THREE.Color(0x6ea0cc)), uniform(0.0002))
  scene.fogNode = weatherFog(haze)
  const game = { scene, camera } as unknown as Game
  const terrain = { size: 2048, heightAt: () => -20, liquidKindAt: () => 'water' as const, liquidHeightAt: () => 0 } as unknown as Terrain
  const underwater = new Underwater(game, terrain)
  scene.add(mesh, sky)
  try {
    const b = new Builder(mesh, renderer) as unknown as {
      scene: THREE.Scene; camera: THREE.Camera; lightsNode: THREE.LightsNode; fogNode: unknown; build(): void; vertexShader: string; fragmentShader: string
    }
    b.scene = scene; b.camera = camera; b.lightsNode = new THREE.LightsNode().setLights([sky])
    b.fogNode = scene.fogNode
    b.build()
    return { vertex: b.vertexShader, fragment: b.fragmentShader }
  } finally {
    scene.remove(mesh)
    underwater.dispose()
  }
}

describe('compile-time mobile water:sea shader tier (#445)', () => {
  it('activates only for sea on mobile profile, compiles cleanly to WGSL f16/f32 and GLSL, and shrinks FS WGSL sharply', () => {
    const ground = { size: 200, heightAt: () => -20 }
    const geo = apronGeometry(ground, 100)

    params.set(qualityProfile.def.id, 2)
    const desktopSea = createWaterSurface('sea')
    const desktopRiver = createWaterSurface('river')

    params.set(qualityProfile.def.id, 1)
    const mobileSea = createWaterSurface('sea')
    const mobileRiver = createWaterSurface('river')
    const mobileStill = createWaterSurface('still')

    const desktopMesh = new THREE.Mesh(geo, desktopSea.material)
    const mobileMesh = new THREE.Mesh(geo, mobileSea.material)

    try {
      // Desktop sea and all river/still surfaces remain on MeshStandardNodeMaterial.
      expect(desktopSea.material).toBeInstanceOf(THREE.MeshStandardNodeMaterial)
      expect(desktopRiver.material).toBeInstanceOf(THREE.MeshStandardNodeMaterial)
      expect(mobileRiver.material).toBeInstanceOf(THREE.MeshStandardNodeMaterial)
      expect(mobileStill.material).toBeInstanceOf(THREE.MeshStandardNodeMaterial)

      // Mobile sea uses the single-pass MeshBasicNodeMaterial tier with its own cache key.
      expect(mobileSea.material).toBeInstanceOf(THREE.MeshBasicNodeMaterial)
      expect(mobileSea.material.lights).toBe(false)
      expect(mobileSea.material.transparent).toBe(true)
      expect(mobileSea.material.depthWrite).toBe(false)
      expect(mobileSea.material.forceSinglePass).toBe(true)
      expect(mobileSea.material.toneMapped).toBe(true)
      expect(mobileSea.material.positionNode).toBeTruthy()
      expect(mobileSea.material.opacityNode).toBeTruthy()
      expect(mobileSea.material.customProgramCacheKey()).toBe('water:sea:mobile-sea')
      expect(mobileSea.material.customProgramCacheKey()).not.toBe(desktopSea.material.customProgramCacheKey())

      // Public WaterSurface API works cleanly (bed, colours, sun, null & CubeTexture env, wave update).
      const bed = buildBedTexture({ heights: new Float32Array(9), resolution: 3, size: 8 }, 0)
      const cube = new THREE.CubeTexture()
      mobileSea.setColours(0x2fc4bd, 0x0a3562)
      mobileSea.setBed(bed)
      mobileSea.setIceLine(120)
      mobileSea.setSun(new THREE.Vector3(0.4, 0.6, 0.5), new THREE.Color(1, 0.96, 0.9))
      mobileSea.setEnvironment(cube)
      expect(mobileSea.material.envMap).toBe(cube)
      mobileSea.setEnvironment(null)
      expect(mobileSea.material.envMap).toBeNull()
      mobileSea.setWaveSource(() => ({ components: [{ kx: 0.08, kz: 0.04, amplitude: 0.4, phase: 0.2 }], shoalDepth: 6 }))
      mobileSea.update(0)
      mobileSea.setWaveSource(null)
      mobileSea.update(0)
      bed.texture.dispose()
      cube.dispose()

      // Validate WGSL (f16 + f32) and GLSL compilation WITH real Underwater + weatherFog scene fogNode.
      const desktopF16 = buildWithFog(desktopMesh, THREE.WGSLNodeBuilder, true)
      const mobileF16 = buildWithFog(mobileMesh, THREE.WGSLNodeBuilder, true)
      const mobileF32 = buildWithFog(mobileMesh, THREE.WGSLNodeBuilder, false)
      const mobileGlsl = buildWithFog(mobileMesh, THREE.GLSLNodeBuilder, false)

      expect(shaderScopeErrors(desktopF16.vertex, desktopF16.fragment, 'wgsl'), 'Desktop Sea WGSL f16').toEqual([])
      expect(shaderScopeErrors(mobileF16.vertex, mobileF16.fragment, 'wgsl'), 'Mobile Sea WGSL f16').toEqual([])
      expect(shaderScopeErrors(mobileF32.vertex, mobileF32.fragment, 'wgsl'), 'Mobile Sea WGSL f32').toEqual([])
      expect(shaderScopeErrors(mobileGlsl.vertex, mobileGlsl.fragment, 'glsl'), 'Mobile Sea GLSL').toEqual([])

      // Mobile sea FS WGSL with scene fog must stay compact (<= 40 KB and < 35% of desktop).
      console.log(
        `[mobile-sea-tier] FS WGSL bytes (with Underwater+weatherFog): desktop-f16=${desktopF16.fragment.length} B, mobile-f16=${mobileF16.fragment.length} B, mobile-f32=${mobileF32.fragment.length} B`,
      )
      expect(mobileF16.fragment.length).toBeLessThanOrEqual(40_000)
      expect(mobileF16.fragment.length).toBeLessThan(desktopF16.fragment.length * 0.35)
    } finally {
      geo.dispose()
      desktopSea.material.dispose()
      desktopRiver.material.dispose()
      mobileSea.material.dispose()
      mobileRiver.material.dispose()
      mobileStill.material.dispose()
    }
  }, 60_000)
})
