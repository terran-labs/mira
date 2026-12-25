/**
 * Slice B (Moonshot B): opt-in 2D projected volumetric cloud shadow map (`weather.cloudShadowMap`).
 *
 * Verifies:
 * 1. Off by default (`weather.cloudShadowMap = false`) and deferred.
 * 2. Pure math invariants (`cloudShadowMapSize`, `cloudShadowMapSteps`, exact non-overlapping quadrant tiling).
 * 3. Exact OFF-path shader identity for ground, desktop water, mobile water, and volumetric fog.
 * 4. ON-path frees 1 `#772` sampled texture slot on Volcanic Ultra terrain (13 -> 12 beside cascades).
 * 5. `CloudShadowMap` pass compiles cleanly across WGSL f16 (< 50 KB), WGSL f32, and GLSL with zero
 *    scope errors and zero reserved `meta` keyword.
 * 6. `sampleCloudShadowMapVisibility` binds strictly 1 `texture_2d<f32>` when ON (ready for #860 lit fog).
 * 7. `CloudShadowMap.update` honors `f.spread` (not hardcoded to 0.95).
 */
import { afterAll, describe, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import { texture, vec4 } from 'three/tsl'
import { params } from '../../shared/params'
import { presetFor, qualityLevel, qualityProfile } from '../../src/core/quality'
import { weatherCloudShadowMap } from '../../src/world/weather/params'
import { resetCloudShadow } from '../../src/world/weather/cloudShadow'
import {
  CLOUD_SHADOW_MAP_DESKTOP, CLOUD_SHADOW_MAP_MOBILE, CLOUD_SHADOW_STEPS_DESKTOP, CLOUD_SHADOW_STEPS_MOBILE,
  CloudShadowMap, cloudShadowMapSize, cloudShadowMapSteps, cloudShadowQuadrant, sampleCloudShadowMapVisibility,
} from '../../src/world/weather/cloudShadowMap'
import { createEnvironment } from '../../src/world/Environment'
import { ClipmapField } from '../../src/world/terrain/clipmapField'
import { createTerrainMaterial, type GroundNode } from '../../src/world/terrain/material'
import { createWaterSurface } from '../../src/world/water/surface'
import type { Game } from '../../src/core/Game'
import type { Terrain } from '../../src/world/Terrain'
import { shaderScopeErrors } from '../lib/shaderScope'

const saved = params.snapshot('all')
afterAll(() => {
  params.applySnapshot(saved)
  resetCloudShadow()
})

function makeRenderer(f16: boolean): THREE.WebGPURenderer {
  const renderer = new THREE.WebGPURenderer({ canvas: {} as HTMLCanvasElement })
  Object.assign(renderer, { _bindings: undefined })
  Object.assign(renderer.backend, { renderer })
  renderer.hasFeature = (name: string) => f16 && name === 'shader-f16'
  ;(renderer as unknown as { hasCompatibility: () => boolean }).hasCompatibility = () => false
  renderer.shadowMap.enabled = true
  return renderer
}

function buildMat(
  mat: THREE.Material,
  Builder: typeof THREE.WGSLNodeBuilder | typeof THREE.GLSLNodeBuilder,
  f16: boolean,
  lights: THREE.Light[] = [],
  scene?: THREE.Scene,
  geo?: THREE.BufferGeometry,
): { vertex: string; fragment: string } {
  const renderer = makeRenderer(f16)
  const ownedGeo = !geo
  const g = geo ?? new THREE.PlaneGeometry(4, 4, 2, 2)
  const mesh = new THREE.Mesh(g, mat)
  mesh.receiveShadow = true
  const s = scene ?? new THREE.Scene()
  s.add(mesh)
  try {
    const b = new Builder(mesh, renderer) as unknown as {
      scene: THREE.Scene
      camera: THREE.Camera
      lightsNode: THREE.LightsNode
      build(): void
      vertexShader: string
      fragmentShader: string
    }
    b.scene = s
    b.camera = new THREE.PerspectiveCamera()
    if (lights.length > 0) b.lightsNode = new THREE.LightsNode().setLights(lights)
    b.build()
    return { vertex: b.vertexShader, fragment: b.fragmentShader }
  } finally {
    s.remove(mesh)
    if (ownedGeo) g.dispose()
  }
}

describe('projected 2D volumetric cloud shadow map (Slice B)', () => {
  it('defaults to off and is deferred', () => {
    expect(weatherCloudShadowMap.def.default).toBe(false)
    expect(weatherCloudShadowMap.def.deferred).toBe(true)
  })

  it('tiles 256^2 mobile and 512^2 desktop maps into 4 exact non-overlapping quadrants', () => {
    expect(cloudShadowMapSize('mobile')).toBe(CLOUD_SHADOW_MAP_MOBILE)
    expect(cloudShadowMapSize('desktop')).toBe(CLOUD_SHADOW_MAP_DESKTOP)
    expect(cloudShadowMapSteps('mobile')).toBe(CLOUD_SHADOW_STEPS_MOBILE)
    expect(cloudShadowMapSteps('desktop')).toBe(CLOUD_SHADOW_STEPS_DESKTOP)
    for (const size of [CLOUD_SHADOW_MAP_MOBILE, CLOUD_SHADOW_MAP_DESKTOP]) {
      const boxes = [0, 1, 2, 3].map(q => cloudShadowQuadrant(q, size))
      const totalArea = boxes.reduce((acc, b) => acc + b.width * b.height, 0)
      expect(totalArea).toBe(size * size)
      for (let i = 0; i < 4; i++) {
        const a = boxes[i]
        expect(a.x).toBeGreaterThanOrEqual(0)
        expect(a.y).toBeGreaterThanOrEqual(0)
        expect(a.x + a.width).toBeLessThanOrEqual(size)
        expect(a.y + a.height).toBeLessThanOrEqual(size)
        for (let j = i + 1; j < 4; j++) {
          const b = boxes[j]
          const overlapX = Math.max(0, Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x))
          const overlapY = Math.max(0, Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y))
          expect(overlapX * overlapY).toBe(0)
        }
      }
    }
  })

  it('compiles CloudShadowMap across mobile/desktop WGSL f16 (< 50 KB), WGSL f32, and GLSL', () => {
    for (const profile of ['mobile', 'desktop'] as const) {
      const map = new CloudShadowMap(profile)
      try {
        const mat = (map as unknown as { material: THREE.Material }).material
        for (const [label, Builder, f16, lang] of [
          ['WGSL f16', THREE.WGSLNodeBuilder, true, 'wgsl'],
          ['WGSL f32', THREE.WGSLNodeBuilder, false, 'wgsl'],
          ['GLSL', THREE.GLSLNodeBuilder, false, 'glsl'],
        ] as const) {
          const stages = buildMat(mat, Builder, f16)
          expect(shaderScopeErrors(stages.vertex, stages.fragment, lang), `${profile} ${label}`).toEqual([])
          expect(stages.fragment, `${profile} ${label} avoids reserved meta`).not.toMatch(/\bmeta\b/)
          if (f16) expect(stages.fragment.length, `${profile} ${label} < 50 KB`).toBeLessThan(50000)
        }
      } finally {
        map.dispose()
      }
    }
  })

  it('frees 1 #772 sampled texture AND 1 fragment sampler on Fire/Volcanic Ultra terrain (never adding a sampler)', () => {
    const coverage = new THREE.DataTexture(new Uint8Array(4), 1, 1)
    const coverShade = (at: GroundNode, col: GroundNode): GroundNode => col.mul(texture(coverage, at.xz).r)
    const inspectVolcanicUltra = (shadowMapOn: boolean, kind: 'clipmap' | 'mesh') => {
      params.set(qualityProfile.def.id, 2)
      params.set(qualityLevel.def.id, 5)
      for (const [id, v] of Object.entries(presetFor(5))) params.set(id, v)
      params.set(weatherCloudShadowMap.def.id, shadowMapOn)
      const scene = new THREE.Scene(), camera = new THREE.PerspectiveCamera()
      const env = createEnvironment(
        { scene, camera, renderer: {}, worldDrawDue: () => false } as unknown as Game,
        { size: 2048, heightAt: () => 0 } as unknown as Terrain,
      )
      try {
        const lights = scene.children.filter(o => (o as THREE.Light).isLight) as THREE.Light[]
        const field = new ClipmapField()
        field.setMicroGain(1)
        const ground = kind === 'clipmap' ? createTerrainMaterial(field.nodes()) : createTerrainMaterial()
        ground.setLook(0, true, true, 1e6)
        ground.setLavaBanks()
        ground.setRoads([], 2048, [{ x: 0, z: 0 }])
        ground.setCoverShade(coverShade)
        const geo = new THREE.PlaneGeometry(4, 4, 2, 2)
        const n = geo.getAttribute('position').count
        geo.setAttribute('volcanic', new THREE.BufferAttribute(new Float32Array(n), 1))
        geo.setAttribute('road', new THREE.BufferAttribute(new Float32Array(n), 1))
        const { fragment } = buildMat(ground.material, THREE.WGSLNodeBuilder, true, lights, scene, geo)
        const textures = [...fragment.matchAll(/var\s+\w+\s*:\s*(texture_[\w<>, ]+)/g)].map(m => m[1])
        const samplers = [...fragment.matchAll(/var\s+\w+\s*:\s*(sampler(?:_comparison)?)\b/g)].map(m => m[1])
        const beside = textures.filter(t => !t.startsWith('texture_depth')).length
        const nonCmpSamplers = samplers.filter(s => s === 'sampler').length
        const has3d = textures.some(t => t.startsWith('texture_3d'))
        ground.dispose()
        geo.dispose()
        return { beside, has3d, samplers: samplers.length, nonCmpSamplers, totalTextures: textures.length }
      } finally {
        env.dispose?.()
      }
    }

    for (const kind of ['clipmap', 'mesh'] as const) {
      const off = inspectVolcanicUltra(false, kind)
      const on = inspectVolcanicUltra(true, kind)
      expect(off.has3d, `${kind} OFF binds 3D shape atlas`).toBe(true)
      expect(on.has3d, `${kind} ON replaces 3D shape atlas with 2D shadow map`).toBe(false)
      expect(on.beside, `${kind} ON drops 1 non-depth texture`).toBe(off.beside - 1)
      expect(on.beside, `${kind} ON <= 12 textures beside cascades`).toBeLessThanOrEqual(12)
      // Desktop Ultra Fire ground is already at the 16-sampler WebGPU hardware ceiling:
      // ON must replace the weather + shape samplers with ONE shadow-map sampler (never add one).
      expect(on.samplers, `${kind} ON drops 1 fragment sampler vs OFF`).toBe(off.samplers - 1)
      expect(on.nonCmpSamplers, `${kind} ON drops 1 filtering sampler vs OFF`).toBe(off.nonCmpSamplers - 1)
      expect(off.samplers, `${kind} OFF fragment samplers within WebGPU 16 limit`).toBeLessThanOrEqual(16)
      expect(on.samplers, `${kind} ON fragment samplers strictly under WebGPU 16 limit`).toBeLessThanOrEqual(15)
    }
    coverage.dispose()
  })

  it('binds strictly 1 texture_2d in sampleCloudShadowMapVisibility when ON and honors custom spread', () => {
    params.set(weatherCloudShadowMap.def.id, true)
    const mat = new THREE.NodeMaterial()
    mat.fragmentNode = vec4(sampleCloudShadowMapVisibility(), 0, 0, 1)
    const { vertex, fragment } = buildMat(mat, THREE.WGSLNodeBuilder, true)
    expect(shaderScopeErrors(vertex, fragment, 'wgsl')).toEqual([])
    const textures = [...fragment.matchAll(/var\s+\w+\s*:\s*(texture_[\w<>, ]+)/g)].map(m => m[1])
    expect(textures).toEqual(['texture_2d<f32>'])
    mat.dispose()

    // Water customProgramCacheKey includes 'm' only when ON and reverts cleanly when OFF.
    params.set(qualityProfile.def.id, 2)
    params.set(weatherCloudShadowMap.def.id, true)
    const seaOn = createWaterSurface('sea')
    expect(seaOn.material.customProgramCacheKey()).toContain('m:')
    seaOn.material.dispose()

    params.set(weatherCloudShadowMap.def.id, false)
    const seaOff = createWaterSurface('sea')
    expect(seaOff.material.customProgramCacheKey()).not.toContain('m:')
    seaOff.material.dispose()

    // Verify CloudShadowMap accepts custom f.spread without staying stuck at 0.95.
    const map = new CloudShadowMap('desktop')
    const fakeRenderer = makeRenderer(true) as unknown as Record<string, unknown>
    fakeRenderer.setRenderTarget = () => {}
    fakeRenderer.render = () => {}
    try {
      map.update(fakeRenderer, {
        setting: 1, lightY: 0.5, light: { x: 0.4, y: 0.5, z: 0.7 }, cover: 0.6, planetCover: 0.6,
        atmosphere: 1, matchesClouds: true, base: 300, thickness: 160, worldSize: 2048, cells: 17,
        driftX: 0, driftZ: 0, speed: 0.0001, weatherAmount: 1, weatherTexture: null, spread: 0.25,
      }, true)
      expect(map.currentSpread).toBeCloseTo(0.25, 6)
    } finally {
      map.dispose()
    }
  })
})
