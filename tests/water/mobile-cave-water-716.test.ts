/**
 * Regression invariant for mobile water inside roofed sea-grottos and caves (#715, #724):
 * mobileSea.ts (unlit MeshBasicNodeMaterial on mobile profile) must apply cave sky-access
 * darkening so water inside coastal sea-grottos stays dark instead of glowing with full
 * open-sky reflections, while keeping mobile-sea f16 WGSL strictly <= 50 KB and sea/river unified.
 */
import * as THREE from 'three/webgpu'
import { uniform } from 'three/tsl'
import { afterEach, describe, expect, it } from 'vitest'
import { params } from '../../shared/params'
import { qualityProfile } from '../../src/core/quality'
import type { Game } from '../../src/core/Game'
import type { Terrain } from '../../src/world/Terrain'
import { apronGeometry } from '../../src/world/terrain/volcanics'
import { createWaterSurface } from '../../src/world/water/surface'
import { Underwater } from '../../src/world/water/underwater'
import { heightFog, weatherFog } from '../../src/world/weather/fog'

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

describe('mobileSea cave sky-access darkening (#715, #724)', () => {
  it('darkens mobile sea and river water inside roofed caves in WGSL f16, WGSL f32, and GLSL', () => {
    const ground = { size: 200, heightAt: () => -20 }
    const geo = apronGeometry(ground, 100)
    params.set(qualityProfile.def.id, 1)
    const sea = createWaterSurface('sea')
    const river = createWaterSurface('river')
    try {
      const seaMesh = new THREE.Mesh(geo, sea.material)
      const riverMesh = new THREE.Mesh(geo, river.material)
      const wgslF16 = buildWithFog(seaMesh, THREE.WGSLNodeBuilder, true)
      const riverF16 = buildWithFog(riverMesh, THREE.WGSLNodeBuilder, true)
      const wgslF32 = buildWithFog(seaMesh, THREE.WGSLNodeBuilder, false)
      const glsl = buildWithFog(seaMesh, THREE.GLSLNodeBuilder, false)

      expect(wgslF16.fragment).toContain('skyAccessUv')
      expect(wgslF16.fragment).toContain('skyAccessEval')
      expect(wgslF16.fragment.length).toBeLessThanOrEqual(50_000)
      expect(wgslF16.fragment).toBe(riverF16.fragment)
      expect(wgslF32.fragment).toContain('exp(')
      expect(glsl.fragment).toContain('exp(')
    } finally {
      sea.material.dispose()
      river.material.dispose()
      geo.dispose()
    }
  })
})
