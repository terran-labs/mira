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
import { qualityLevel, qualityProfile } from '../../src/core/quality'
import { mobileSeaWgsl } from '../../src/core/mobileSeaWgsl'
import { createEnvironment } from '../../src/world/Environment'
import { drain } from '../../src/core/sliced'
import type { Game } from '../../src/core/Game'
import type { Terrain } from '../../src/world/Terrain'
import { prepareSongRings } from '../../src/world/creatures/seaFauna/songRings'
import { applyPlanet } from '../../src/world/planets'
import { snapSeaLevel } from '../../src/world/seaLevel'
import { caveMinimumRadiance } from '../../src/world/terrain/caves/skyAccessNodes'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { createSeaIceMaterial } from '../../src/world/terrain/seaIce'
import { currentTerrainSettings } from '../../src/world/terrain/settings'
import { apronGeometry, Volcanics } from '../../src/world/terrain/volcanics'
import { createWaterSurface } from '../../src/world/water/surface'
import { Underwater } from '../../src/world/water/underwater'
import { heightFog, weatherFog } from '../../src/world/weather/fog'
import { sharedTerrain } from '../world/sharedTerrain'

afterEach(() => {
  params.set(qualityLevel.def.id, qualityLevel.def.default)
  params.set(qualityProfile.def.id, qualityProfile.def.default)
})

function buildWithFog(
  mesh: THREE.Mesh,
  Builder: typeof THREE.WGSLNodeBuilder | typeof THREE.GLSLNodeBuilder,
  f16: boolean,
  fog: 'haze' | 'sky' | false = 'haze',
): { vertex: string; fragment: string; song: boolean; least: boolean } {
  const renderer = new THREE.WebGPURenderer({ canvas: {} as HTMLCanvasElement })
  Object.assign(renderer, { _bindings: undefined })
  Object.assign(renderer.backend, { renderer })
  renderer.hasFeature = (name: string) => f16 && name === 'shader-f16'
  ;(renderer as unknown as { hasCompatibility: () => boolean }).hasCompatibility = () => false
  const scene = new THREE.Scene(), camera = new THREE.PerspectiveCamera(), sky = new THREE.HemisphereLight()
  const haze = heightFog(uniform(new THREE.Color(0x6ea0cc)), uniform(0.0002))
  scene.fogNode = weatherFog(haze)
  const game = { scene, camera, renderer: {}, worldDrawDue: () => false } as unknown as Game
  const terrain = { size: 2048, heightAt: () => -20, liquidKindAt: () => 'water' as const, liquidHeightAt: () => 0 } as unknown as Terrain
  const env = fog === 'sky' ? createEnvironment(game, terrain) : null
  const underwater = new Underwater(game, terrain)
  scene.add(mesh, sky)
  try {
    const b = new Builder(mesh, renderer) as unknown as {
      scene: THREE.Scene; camera: THREE.Camera; lightsNode: THREE.LightsNode; fogNode: unknown; uniforms: { fragment: Array<{ node: unknown }> }; build(): void; vertexShader: string; fragmentShader: string
      getBindings(): Array<{ bindings: Array<{ texture?: THREE.Texture }> }>
    }
    b.scene = scene; b.camera = camera; b.lightsNode = new THREE.LightsNode().setLights([sky])
    b.fogNode = fog ? scene.fogNode : null
    b.build()
    const song = b.getBindings().some(group =>
      group.bindings.some(binding => binding.texture?.name === 'Standing waves of the whale song'))
    return { vertex: b.vertexShader, fragment: b.fragmentShader, song, least: b.uniforms.fragment.some(u => u.node === caveMinimumRadiance) }
  } finally {
    scene.remove(mesh)
    underwater.dispose()
    env?.dispose?.()
  }
}

describe('mobileSea cave sky-access darkening (#715, #724)', () => {
  it('keeps the cave minimum on frozen hall pools without relying on fog (#1555)', () => {
    const geo = new THREE.PlaneGeometry(10, 10)
    geo.setAttribute('iceShore', new THREE.BufferAttribute(new Float32Array(8), 2))
    try {
      for (const profile of [1, 2]) {
        params.set(qualityProfile.def.id, profile)
        const ice = createSeaIceMaterial()
        try { expect(buildWithFog(new THREE.Mesh(geo, ice), THREE.WGSLNodeBuilder, false, false).least, `profile ${profile}`).toBe(true) } finally { ice.dispose() }
      }
    } finally { geo.dispose() }
  })

  it('leaves a pool deep in a cave the least light the rock round it has, on phones and computers (#1555)', () => {
    const geo = apronGeometry({ size: 200, heightAt: () => -20 }, 100)
    try {
      for (const profile of [1, 2]) {
        params.set(qualityProfile.def.id, profile)
        const { material } = createWaterSurface('sea')
        // Without fog: the fog has a least light of its own, and it would answer for the water.
        try { expect(buildWithFog(new THREE.Mesh(geo, material), THREE.WGSLNodeBuilder, false, false).least, `profile ${profile}`).toBe(true) } finally { material.dispose() }
      }
    } finally { geo.dispose() }
  })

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

  it('binds Song Rings only on Tropic when travelling from Fire and back (#1089)', () => {
    params.set(qualityProfile.def.id, 1)
    params.set(qualityLevel.def.id, 2)
    const world = (planet: string) => {
      applyPlanet(planet, 373048)
      params.set('world.seaKind', 1) // Show the water shader even on Fire.
      snapSeaLevel()
      return sharedTerrain(373048, currentTerrainSettings(), { resolution: 129 })
    }
    drain(prepareSongRings()) // A resident map must not put a sampler in other worlds.
    const ground = new HeightSampler(world('volcanic'))
    const water = new Volcanics(new THREE.Scene(), ground)
    const pending: Array<() => void> = []
    water.veil = (_, apply) => pending.push(apply)
    const active = () => {
      const material = water['newSea'].material
      expect(water['clip']?.material).toBe(material)
      expect(water['apron']?.material).toBe(material)
      return material
    }
    const compile = () => {
      const sea = active(), river = water['newRiver'].material
      expect(water['newStill'].material).toBe(river)
      expect(river.customProgramCacheKey()).not.toBe(sea.customProgramCacheKey())
      const shader = (m: THREE.Material) => buildWithFog(new THREE.Mesh(water['apron']!.geometry, m), THREE.WGSLNodeBuilder, true)
      const ocean = shader(sea)
      // The river binds its own level and waves. Only the sea uniform enables the light.
      expect(shader(river)).toEqual(ocean)
      return ocean
    }
    try {
      const ocean = active(), fire = compile()
      expect(fire.song).toBe(false)
      expect(mobileSeaWgsl(fire.fragment)).toBe(fire.fragment)
      expect(fire.fragment.length).toBeLessThanOrEqual(50_000)
      expect(water['singingOcean']).toBeUndefined()
      expect(water['singingRiver']).toBeUndefined()
      const plain = water['newRiver'].material

      ground.data = world('archipelago')
      water.rebuild()
      expect(active()).toBe(ocean)
      expect(water['newRiver'].material).toBe(plain)
      // The veil can open after both the warm triangle and the real ribbons exist.
      water['ensureWarmInlandMesh'](false, 2)
      const inland = water['meshes'].filter(({ mesh }) => mesh.material === plain)
      expect(pending).toHaveLength(1)
      pending.shift()!()
      const tropic = compile()
      expect(water['newRiver'].material).not.toBe(plain)
      expect(water['warmInlandMesh']!.material).toBe(water['newRiver'].material)
      for (const { mesh } of inland) expect(mesh.material).toBe(water['newRiver'].material)
      expect(tropic.song).toBe(true)
      expect(tropic.fragment.length, 'Tropic phone sea with Song Rings (#1571)').toBeLessThanOrEqual(50_000)
      // Include the fog banks, sun and atmosphere that a real visit binds.
      const full = buildWithFog(new THREE.Mesh(water['apron']!.geometry, active()), THREE.WGSLNodeBuilder, true, 'sky')
      expect(full.song).toBe(true)
      const device = mobileSeaWgsl(full.fragment)
      expect(device.length, 'Tropic phone sea with sky and Song Rings').toBeLessThanOrEqual(50_000)
      console.log(`[Tropic sky] ${full.fragment.length} generated, ${device.length} sent to WebGPU`)
      expect(active().customProgramCacheKey()).not.toBe(ocean.customProgramCacheKey())
      console.log(`[mobile sea f16] Fire ${fire.fragment.length}, Tropic ${tropic.fragment.length} characters`)

      ground.data = world('volcanic')
      water.rebuild()
      expect(active()).toBe(ocean)
      expect(water['newRiver'].material).toBe(plain)
      const back = compile()
      expect(back.song).toBe(false)
      expect(back.fragment).toBe(fire.fragment)
    } finally {
      water.dispose()
      applyPlanet('volcanic', 1)
      snapSeaLevel()
    }
  })
})
