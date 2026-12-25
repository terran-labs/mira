/**
 * Slice B (Moonshot B): opt-in 2D projected volumetric cloud shadow map (`weather.cloudShadowMap`).
 *
 * Verifies:
 * 1. Off by default (`weather.cloudShadowMap = false`) and deferred.
 * 2. Pure math invariants (`cloudShadowMapSize`, `cloudShadowMapSteps`, exact non-overlapping quadrant tiling).
 * 3. `CloudShadowMap` pass compiles cleanly across WGSL f16 (< 50 KB), WGSL f32, and GLSL with zero
 *    scope errors and zero reserved `meta` keyword.
 * 4. Fire/Volcanic Ultra & Cinematic terrain + water: ON drops 1 `#772` sampled texture AND 1 fragment
 *    sampler (`samplers <= 15`, never adding a sampler), and adds 0 uniform buffers (`<= 12`).
 * 5. 20-live-frame amortization: 1 full draw + 19 single-quadrant draws cycling 0..3, 0 draws at
 *    night (`strength === 0` even when `forceFull = true`), and 1 full redraw on `weatherLayout` clock jump.
 * 6. `sampleCloudShadowMapVisibility` binds strictly 1 `texture_2d<f32>` when ON, water cache key toggles,
 *    and `CloudShadowMap.update` honors `f.spread`.
 * 7. Ground-truth accuracy check vs 48-step `cloudStrata` density raymarch on Alpine, Swamp, and Volcanic
 *    at each world's real default weather (noon and 25 deg sun, 256 ground points per case).
 */
import { afterAll, describe, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import { texture, vec4 } from 'three/tsl'
import { params } from '../../shared/params'
import '../../src/world/terrain/settings'
import { presetFor, qualityLevel, qualityProfile, type QualityLevel } from '../../src/core/quality'
import { LIVE_ONLY_TEXTURES } from '../../src/core/textureBudget'
import { weatherCloudShadowMap } from '../../src/world/weather/params'
import { CLOUD_SHADOW_DARKEST, resetCloudShadow } from '../../src/world/weather/cloudShadow'
import {
  CLOUD_SHADOW_MAP_DESKTOP, CLOUD_SHADOW_MAP_MOBILE, CLOUD_SHADOW_STEPS_DESKTOP, CLOUD_SHADOW_STEPS_MOBILE,
  CloudShadowMap, cloudShadowMapSize, cloudShadowMapSteps, cloudShadowQuadrant,
  evalCloudRaySunlightCpu, evalLegacyCloudShadowCpu, sampleCloudShadowMapVisibility,
  type CloudShadowMapFrame, type CloudTruthInputs,
} from '../../src/world/weather/cloudShadowMap'
import { buildWeatherMap } from '../../src/world/weather/weatherMap'
import { SHAPE_SIZE, cloudAtlas } from '../../src/fx/post/cloudAtlas'
import { columnExtremes } from '../../src/fx/post/cloudColumns'
import { deckThickness, strataFor } from '../../src/fx/post/cloudLook'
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

function wgslStageBudgets(code: string) {
  const textures = [...code.matchAll(/var\s+\w+\s*:\s*(texture_[\w<>, ]+)/g)].map(m => m[1])
  const samplers = [...code.matchAll(/var\s+\w+\s*:\s*(sampler(?:_comparison)?)\b/g)].map(m => m[1])
  const uniformBuffers = [...code.matchAll(/var\s*<\s*uniform\s*>/g)].length
  return {
    beside: textures.filter(t => !t.startsWith('texture_depth')).length,
    depth: textures.filter(t => t.startsWith('texture_depth')).length,
    totalTextures: textures.length,
    has3d: textures.some(t => t.startsWith('texture_3d')),
    samplers: samplers.length,
    nonCmpSamplers: samplers.filter(s => s === 'sampler').length,
    cmpSamplers: samplers.filter(s => s === 'sampler_comparison').length,
    uniformBuffers,
    liveBesideTextures: textures.filter(t => !t.startsWith('texture_depth')).length + LIVE_ONLY_TEXTURES,
    liveTotalTextures: textures.length + LIVE_ONLY_TEXTURES,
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

  it('frees 1 #772 sampled texture AND 1 fragment sampler on Fire/Volcanic Cinematic & Ultra with 0 added uniform buffers', () => {
    const coverage = new THREE.DataTexture(new Uint8Array(4), 1, 1)
    const coverShade = (at: GroundNode, col: GroundNode): GroundNode => col.mul(texture(coverage, at.xz).r)
    const inspectVolcanic = (level: QualityLevel, shadowMapOn: boolean, kind: 'clipmap' | 'mesh') => {
      params.set(qualityProfile.def.id, 2)
      params.set(qualityLevel.def.id, level)
      for (const [id, v] of Object.entries(presetFor(level))) params.set(id, v)
      params.set(weatherCloudShadowMap.def.id, shadowMapOn)
      const scene = new THREE.Scene(), camera = new THREE.PerspectiveCamera()
      const env = createEnvironment(
        { scene, camera, renderer: {}, worldDrawDue: () => false } as unknown as Game,
        { size: 2048, heightAt: () => 0 } as unknown as Terrain,
      )
      try {
        const lights = scene.children.filter(o => (o as THREE.Light).isLight) as THREE.Light[]
        const field = new ClipmapField()
        field.setMicroGain(level >= 4 ? 1 : 0)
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
        const b = wgslStageBudgets(fragment)
        ground.dispose()
        geo.dispose()
        return b
      } finally {
        env.dispose?.()
      }
    }

    for (const level of [4, 5] as const) {
      for (const kind of ['clipmap', 'mesh'] as const) {
        const off = inspectVolcanic(level, false, kind)
        const on = inspectVolcanic(level, true, kind)
        console.log(`FIRE L${level} ${kind} OFF:`, JSON.stringify(off), 'ON:', JSON.stringify(on))
        expect(off.has3d, `L${level} ${kind} OFF binds 3D shape atlas`).toBe(true)
        expect(on.has3d, `L${level} ${kind} ON replaces 3D shape atlas with 2D shadow map`).toBe(false)
        expect(on.beside, `L${level} ${kind} ON drops 1 non-depth texture`).toBe(off.beside - 1)
        expect(on.beside, `L${level} ${kind} ON <= 12 textures beside cascades`).toBeLessThanOrEqual(12)
        // Fire ground on desktop Ultra already sits at WebGPU's 16-sampler ceiling:
        // ON must replace weather + shape samplers with ONE shadow-map sampler (never add one).
        expect(on.samplers, `L${level} ${kind} ON drops 1 fragment sampler vs OFF`).toBe(off.samplers - 1)
        expect(on.nonCmpSamplers, `L${level} ${kind} ON drops 1 filtering sampler vs OFF`).toBe(off.nonCmpSamplers - 1)
        expect(off.samplers, `L${level} ${kind} OFF fragment samplers <= 16`).toBeLessThanOrEqual(16)
        expect(on.samplers, `L${level} ${kind} ON fragment samplers <= 15`).toBeLessThanOrEqual(15)
        // Uniform buffer budget (WebGPU default 12 per stage, c13cdd63 noted 11/12 on Cinematic).
        expect(on.uniformBuffers, `L${level} ${kind} ON adds 0 uniform buffers`).toBeLessThanOrEqual(off.uniformBuffers)
        expect(on.uniformBuffers, `L${level} ${kind} ON uniform buffers <= 12`).toBeLessThanOrEqual(12)
      }
    }
    coverage.dispose()
  })

  it('amortizes 1 quadrant per frame over 20 live frames, skips night draws, and redraws full on weatherLayout clock jump', () => {
    const map = new CloudShadowMap('desktop')
    const fakeRenderer = makeRenderer(true) as unknown as Record<string, unknown>
    const rendered: { scissorTest: boolean; x: number; y: number; w: number; h: number }[] = []
    fakeRenderer.setRenderTarget = () => {}
    fakeRenderer.render = () => {
      const rt = map.renderTarget
      rendered.push({
        scissorTest: rt.scissorTest,
        x: rt.scissor.x, y: rt.scissor.y, w: rt.scissor.z, h: rt.scissor.w,
      })
    }

    const baseFrame = (): CloudShadowMapFrame => ({
      setting: 1, lightY: 0.65, light: { x: 0.4, y: 0.65, z: 0.64 }, cover: 0.3, planetCover: 0.3,
      atmosphere: 1, matchesClouds: true, base: 300, thickness: 160, worldSize: 2048, cells: 17,
      driftX: 0, driftZ: 0, speed: 0.000008, weatherAmount: 1, weatherTexture: null,
      weatherVersion: 1, weatherLayout: 1, spread: 0.95, breakup: 1, density: 0.4,
    })

    try {
      // 20 live sunlit frames: frame 1 draws full, frames 2..20 draw 1 quadrant each (cycling 0,1,2,3).
      const quadSeq: number[] = []
      for (let i = 0; i < 20; i++) {
        const f = baseFrame()
        f.driftX = i * 0.001
        const drew = map.update(fakeRenderer, f, false)
        expect(drew).toBe(true)
        if (i > 0) quadSeq.push(map.lastQuadrant)
      }
      expect(map.fullDrawCount).toBe(1)
      expect(map.quadrantDrawCount).toBe(19)
      expect(rendered.length).toBe(20)
      expect(rendered[0].scissorTest).toBe(false)
      for (let i = 1; i < 20; i++) expect(rendered[i].scissorTest).toBe(true)
      expect(quadSeq.slice(0, 8)).toEqual([0, 1, 2, 3, 0, 1, 2, 3])

      // Night / strength === 0 draws NOTHING even if forceFull is true.
      const night = baseFrame()
      night.lightY = -0.2
      night.light = { x: 0.4, y: -0.2, z: 0.9 }
      expect(map.update(fakeRenderer, night, false)).toBe(false)
      expect(map.update(fakeRenderer, night, true)).toBe(false)
      expect(rendered.length).toBe(20)

      // Clock jump moving weatherLayout alone (version unchanged) forces exactly 1 full redraw.
      const jumped = baseFrame()
      jumped.weatherLayout = 2
      expect(map.update(fakeRenderer, jumped, false)).toBe(true)
      expect(map.fullDrawCount).toBe(2)
      expect(rendered[20].scissorTest).toBe(false)

      // Custom spread is honored (not stuck at 0.95).
      const customSpread = baseFrame()
      customSpread.weatherLayout = 2
      customSpread.spread = 0.25
      map.update(fakeRenderer, customSpread, false)
      expect(map.currentSpread).toBeCloseTo(0.25, 6)
    } finally {
      map.dispose()
    }
  })

  it('binds strictly 1 texture_2d in sampleCloudShadowMapVisibility and toggles water cache key cleanly', () => {
    params.set(weatherCloudShadowMap.def.id, true)
    const mat = new THREE.NodeMaterial()
    mat.fragmentNode = vec4(sampleCloudShadowMapVisibility(), 0, 0, 1)
    const { vertex, fragment } = buildMat(mat, THREE.WGSLNodeBuilder, true)
    expect(shaderScopeErrors(vertex, fragment, 'wgsl')).toEqual([])
    const b = wgslStageBudgets(fragment)
    expect(b.totalTextures).toBe(1)
    expect(b.samplers).toBe(1)
    expect(b.has3d).toBe(false)
    mat.dispose()

    params.set(qualityProfile.def.id, 2)
    params.set(weatherCloudShadowMap.def.id, true)
    const seaOn = createWaterSurface('sea')
    expect(seaOn.material.customProgramCacheKey()).toContain('m:')
    const seaOnWgsl = buildMat(seaOn.material, THREE.WGSLNodeBuilder, true).fragment
    seaOn.material.dispose()

    params.set(weatherCloudShadowMap.def.id, false)
    const seaOff = createWaterSurface('sea')
    expect(seaOff.material.customProgramCacheKey()).not.toContain('m:')
    const seaOffWgsl = buildMat(seaOff.material, THREE.WGSLNodeBuilder, true).fragment
    seaOff.material.dispose()

    const wOn = wgslStageBudgets(seaOnWgsl), wOff = wgslStageBudgets(seaOffWgsl)
    expect(wOn.uniformBuffers).toBeLessThanOrEqual(wOff.uniformBuffers)
    expect(wOn.uniformBuffers).toBeLessThanOrEqual(12)
  })

  it('matches 48-step cloudStrata raymarch truth far closer than legacy single-slice shade across Alpine, Swamp, and Volcanic (noon & 25 deg)', () => {
    const atlas = cloudAtlas()
    const shapeBytes = atlas.shape.image.data as Uint8Array
    // Procedural heightfield giving realistic ridges and valleys for orographic weather maps.
    const hillGround = {
      size: 2048,
      heightAt: (x: number, z: number) =>
        Math.max(0, 65 + 55 * Math.sin(x * 0.0042) * Math.cos(z * 0.0038) + 35 * Math.sin((x + z) * 0.007)),
    }
    const worlds: { name: string; look: number; seed: number; planetCover: number }[] = [
      { name: 'Alpine', look: 2, seed: 4, planetCover: 0.30 },
      { name: 'Swamp', look: 5, seed: 7, planetCover: 0.45 },
      { name: 'Volcanic', look: 0, seed: 11, planetCover: 0.18 },
    ]
    const angles: { name: string; light: { x: number; y: number; z: number } }[] = [
      { name: 'noon(90d)', light: { x: 0, y: 1, z: 0 } },
      { name: 'low(25d)', light: { x: Math.cos(25 * Math.PI / 180), y: Math.sin(25 * Math.PI / 180), z: 0.15 } },
    ]
    // Normalize low sun vector.
    for (const a of angles) {
      const l = Math.hypot(a.light.x, a.light.y, a.light.z)
      a.light.x /= l; a.light.y /= l; a.light.z /= l
    }

    for (const w of worlds) {
      const weather = buildWeatherMap(hillGround, w.seed, w.look, 0, 128)
      const strata = strataFor(w.look, 1)
      const usualKind = Math.min(1, Math.max(0, 0.1 + 0.42 * Math.min(1, strata.billow) + 0.4 * strata.anvil))
      const [slabLow, slabHigh] = columnExtremes(weather.data, 0.95, usualKind, 1)
      for (const ang of angles) {
        const inp: CloudTruthInputs = {
          weather,
          shapeBytes,
          shapeSize: SHAPE_SIZE,
          light: ang.light,
          base: 300,
          thickness: deckThickness(160, strata, 1),
          worldSize: 2048,
          cells: 17,
          cover: Math.min(1, w.planetCover * strata.cumulus),
          planetCover: w.planetCover,
          density: 0.4,
          weatherAmount: 1,
          spread: 0.95,
          breakup: 1,
          usualKind,
          anvilScale: strata.anvil * 0.3,
          strength: CLOUD_SHADOW_DARKEST,
          slabLow,
          slabHigh,
        }
        let maeLeg = 0, mae4 = 0, mae6 = 0
        let mseLeg = 0, mse4 = 0, mse6 = 0
        let shadedPts = 0
        const N = 256
        for (let i = 0; i < N; i++) {
          // 16x16 deterministic grid across the 2048m world.
          const gx = ((i % 16) + 0.5) / 16 * 2048 - 1024
          const gz = (Math.floor(i / 16) + 0.5) / 16 * 2048 - 1024
          const gy = hillGround.heightAt(gx, gz)
          const truth = evalCloudRaySunlightCpu(inp, gx, gy, gz, 48)
          const leg = evalLegacyCloudShadowCpu(inp, gx, gy, gz)
          const s4 = evalCloudRaySunlightCpu(inp, gx, gy, gz, 4)
          const s6 = evalCloudRaySunlightCpu(inp, gx, gy, gz, 6)
          if (truth < 0.98) shadedPts++
          const eL = leg - truth, e4 = s4 - truth, e6 = s6 - truth
          maeLeg += Math.abs(eL); mae4 += Math.abs(e4); mae6 += Math.abs(e6)
          mseLeg += eL * eL; mse4 += e4 * e4; mse6 += e6 * e6
        }
        const row = {
          world: w.name, angle: ang.name, shadedPts,
          legacyMAE: +(maeLeg / N).toFixed(4), legacyRMSE: +Math.sqrt(mseLeg / N).toFixed(4),
          map4MAE: +(mae4 / N).toFixed(4), map4RMSE: +Math.sqrt(mse4 / N).toFixed(4),
          map6MAE: +(mae6 / N).toFixed(4), map6RMSE: +Math.sqrt(mse6 / N).toFixed(4),
        }
        console.log('TRUTH:', JSON.stringify(row))
        expect(row.map6MAE, `${w.name} ${ang.name}: 6-step map MAE < legacy MAE`).toBeLessThan(row.legacyMAE)
        expect(row.map4MAE, `${w.name} ${ang.name}: 4-step map MAE < legacy MAE`).toBeLessThan(row.legacyMAE)
        expect(row.map6RMSE, `${w.name} ${ang.name}: 6-step map RMSE < legacy RMSE`).toBeLessThan(row.legacyRMSE)
      }
    }
  })
})
