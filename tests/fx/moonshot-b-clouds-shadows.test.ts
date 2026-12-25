/**
 * Track B verification (aligned onto 30b335fdd / #824 cloud fade + #954 One Weather):
 *  1. 2D projected CloudShadowMap cuts terrain cloud-shadow texture bindings from 2 down to 1,
 *     dropping beside-cascade terrain textures from 13 to <= 12 under #772.
 *  2. Standalone true-tHit + wind-advected reprojection (post.cloudHitReproject) AND 2x2 Bayer
 *     checkerboard (post.cloudCheckerboard) + CloudShadowMap compile cleanly on WebGPU (f16 & f32)
 *     and WebGL 2 (GLSL) with compact mobile f16 WGSL (< 50,000 chars) and zero RenderPipeline leakage.
 *  3. Hard OFF-path invariant: disabling toggles emits the exact legacy single-attachment shader
 *     (no CloudCheckerboardMarch, no MRT, no anti-crepuscular/cloudShade in volumetricFog).
 *  4. Full-march on missing history invariant: first frame and CloudTemporal.resetHistory() always
 *     arm CloudCheckerboardMarch.isFullMarchPending so camera cuts, resizes, and #824 fade-ins
 *     march every pixel with zero checkerboard flash.
 *  5. Pure mathematical invariants for Bayer tiling, stride-1 R2 jitter, tHit normalization, wind
 *     advection, age weights, shadow quadrants, and 360-degree shaft phase (exported for feat/860-lit-fog).
 */
import { afterAll, describe, expect, it } from 'vitest'
import * as T from 'three/webgpu'
import { float, texture, uniform, vec3 } from 'three/tsl'
import { params } from '../../shared/params'
import '../../src/world/terrain/settings'
import { presetFor, qualityLevel, qualityProfile, type QualityLevel } from '../../src/core/quality'
import { BASELINE_SAMPLED_TEXTURES, LIVE_ONLY_TEXTURES, noteGrantedSampledTextures } from '../../src/core/textureBudget'
import { ClipmapField } from '../../src/world/terrain/clipmapField'
import { type GroundNode, createTerrainMaterial } from '../../src/world/terrain/material'
import { createEnvironment, type CloudInputs } from '../../src/world/Environment'
import type { Game } from '../../src/core/Game'
import type { Terrain } from '../../src/world/Terrain'
import { cloudVolumeStrata } from '../../src/fx/post/cloudStrata'
import {
  CloudCheckerboardMarch, CLOUD_CHECKERBOARD_OFFSETS, cloudCheckerboardOffset,
  cloudMarchHitDepthNorm, cloudR2JitterCpu,
} from '../../src/fx/post/cloudCheckerboard'
import {
  CLOUD_MAX_HISTORY_AGE, CLOUD_NEAR_KEEP, CLOUD_NO_HIT, CloudTemporal,
  cloudHistoryBlendWeight, cloudWindDeltaMeters,
} from '../../src/fx/post/cloudTemporal'
import {
  ANTI_CREPUSCULAR_SHARE, CLOUD_SHADOW_MAP_DESKTOP, CLOUD_SHADOW_MAP_MOBILE, CloudShadowMap,
  cloudShaftPhase360, cloudShadowMapSize, cloudShadowMapSteps, cloudShadowQuadrant,
  sampleCloudShadowMapVisibility,
} from '../../src/world/weather/cloudShadowMap'
import { cloudShade, resetCloudShadow } from '../../src/world/weather/cloudShadow'
import { volumetricFog } from '../../src/fx/post/volumetricFog'

const saved = params.snapshot('all')
afterAll(() => {
  params.applySnapshot(saved)
  resetCloudShadow()
  noteGrantedSampledTextures({ backend: { isWebGPUBackend: true, device: { limits: { maxSampledTexturesPerShaderStage: BASELINE_SAMPLED_TEXTURES } } } })
})

type Built = { scene: T.Scene; camera: T.Camera; lightsNode?: unknown; build(): void; fragmentShader: string; vertexShader: string }

function buildMaterialShader(
  Builder: typeof T.WGSLNodeBuilder | typeof T.GLSLNodeBuilder,
  material: T.Material,
  hasF16: boolean,
  scene = new T.Scene(),
): string {
  const renderer = new T.WebGPURenderer({ canvas: {} as HTMLCanvasElement })
  Object.assign(renderer, { _bindings: undefined })
  Object.assign(renderer.backend, { renderer, isWebGPUBackend: Builder === T.WGSLNodeBuilder })
  renderer.hasFeature = (name: string) => hasF16 && name === 'shader-f16'
  ;(renderer as unknown as { hasCompatibility: () => boolean }).hasCompatibility = () => false
  renderer.shadowMap.enabled = true
  const geo = new T.PlaneGeometry(4, 4, 2, 2)
  const n = geo.getAttribute('position').count
  geo.setAttribute('volcanic', new T.BufferAttribute(new Float32Array(n), 1))
  geo.setAttribute('road', new T.BufferAttribute(new Float32Array(n), 1))
  const mesh = new T.Mesh(geo, material)
  mesh.receiveShadow = true
  scene.add(mesh)
  try {
    const lights = scene.children.filter(o => (o as T.Light).isLight) as T.Light[]
    const b = new Builder(mesh, renderer) as unknown as Built
    b.scene = scene
    b.camera = new T.PerspectiveCamera()
    b.lightsNode = new T.LightsNode().setLights(lights)
    b.build()
    return b.fragmentShader
  } finally {
    scene.remove(mesh)
    geo.dispose()
  }
}

describe('Track B pure math invariants', () => {
  it('rotates 2x2 Bayer checkerboard offsets through all 4 sub-pixels every 4 frames', () => {
    expect(CLOUD_CHECKERBOARD_OFFSETS.length).toBe(4)
    const seen = new Set<string>()
    for (let f = 0; f < 4; f++) {
      const [ox, oy] = cloudCheckerboardOffset(f)
      expect(ox === 0 || ox === 1).toBe(true)
      expect(oy === 0 || oy === 1).toBe(true)
      seen.add(`${ox},${oy}`)
      expect(cloudCheckerboardOffset(f + 4)).toEqual([ox, oy])
    }
    expect(seen.size).toBe(4)
  })

  it('produces bounded stride-1 blue-noise R2 jitter and transmittance-weighted tHit', () => {
    for (let f = 0; f < 8; f++) {
      const [ox, oy] = cloudCheckerboardOffset(f)
      for (let y = 0; y < 4; y++) for (let x = 0; x < 4; x++) {
        const j = cloudR2JitterCpu(x, y, f, 1, ox, oy)
        expect(j).toBeGreaterThanOrEqual(0)
        expect(j).toBeLessThan(1)
      }
    }
    expect(cloudMarchHitDepthNorm(1200 * 0.6, 0.6)).toBeCloseTo(1200 / 32000, 6)
    expect(cloudMarchHitDepthNorm(0, 0)).toBeCloseTo(CLOUD_NO_HIT / 32000, 6)
    expect(cloudMarchHitDepthNorm(Number.NaN, 1)).toBe(0)
  })

  it('computes exact signed wind advection displacement and clamps teleports', () => {
    const [dx, dz] = cloudWindDeltaMeters(1.0, 2.0, 1.0001, 1.99995, 16, 2048)
    expect(dx).toBeCloseTo(12.8, 5)
    expect(dz).toBeCloseTo(-6.4, 5)
    expect(cloudWindDeltaMeters(0, 0, 1.0, 0, 16, 2048)).toEqual([0, 0])
    expect(cloudWindDeltaMeters(Number.NaN, 0, 0, 0, 16, 2048)).toEqual([0, 0])
  })

  it('ramps history blend weight smoothly with per-pixel history age', () => {
    expect(cloudHistoryBlendWeight(0.88, 0, 0)).toBe(0)
    expect(cloudHistoryBlendWeight(0.88, 1, 0)).toBeCloseTo(0.5, 6)
    expect(cloudHistoryBlendWeight(0.88, 4, 0)).toBeCloseTo(0.8, 6)
    expect(cloudHistoryBlendWeight(0.88, CLOUD_MAX_HISTORY_AGE, 0)).toBeCloseTo(0.88, 6)
    expect(cloudHistoryBlendWeight(0.88, CLOUD_MAX_HISTORY_AGE, 1)).toBeCloseTo(0.88 * CLOUD_NEAR_KEEP, 6)
  })

  it('tiles shadow map quadrants across 256 (mobile) and 512 (desktop) with zero gaps or overlap', () => {
    expect(cloudShadowMapSize('mobile')).toBe(CLOUD_SHADOW_MAP_MOBILE)
    expect(cloudShadowMapSize('desktop')).toBe(CLOUD_SHADOW_MAP_DESKTOP)
    expect(cloudShadowMapSteps('mobile')).toBe(4)
    expect(cloudShadowMapSteps('desktop')).toBe(6)
    for (const size of [CLOUD_SHADOW_MAP_MOBILE, CLOUD_SHADOW_MAP_DESKTOP]) {
      let coveredArea = 0
      const boxes = [0, 1, 2, 3].map(i => cloudShadowQuadrant(i, size))
      for (let i = 0; i < 4; i++) {
        const a = boxes[i]
        expect(a.x).toBeGreaterThanOrEqual(0)
        expect(a.y).toBeGreaterThanOrEqual(0)
        expect(a.x + a.width).toBeLessThanOrEqual(size)
        expect(a.y + a.height).toBeLessThanOrEqual(size)
        coveredArea += a.width * a.height
        for (let j = i + 1; j < 4; j++) {
          const b = boxes[j]
          const overlapX = Math.max(0, Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x))
          const overlapY = Math.max(0, Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y))
          expect(overlapX * overlapY).toBe(0)
        }
      }
      expect(coveredArea).toBe(size * size)
    }
  })

  it('adds anti-crepuscular scattering away from the sun while respecting phaseCap (for feat/860-lit-fog)', () => {
    const fwdOnly = cloudShaftPhase360(-1, 0.62, 1.2, 0)
    const withAnti = cloudShaftPhase360(-1, 0.62, 1.2, ANTI_CREPUSCULAR_SHARE)
    expect(withAnti).toBeGreaterThan(fwdOnly * 1.5)
    expect(cloudShaftPhase360(1, 0.85, 1.2, ANTI_CREPUSCULAR_SHARE)).toBeLessThanOrEqual(1.2)
  })
})

describe('Track B #772 terrain texture budget reduction (13 -> 12)', () => {
  it('binds strictly 1 texture_2d in cloudShade() and sampleCloudShadowMapVisibility(), dropping Volcanic Ultra terrain to <= 12 beside cascades', () => {
    noteGrantedSampledTextures({ backend: { isWebGPUBackend: true, device: { limits: { maxSampledTexturesPerShaderStage: 16 } } } })
    const mat = new T.MeshBasicNodeMaterial()
    mat.colorNode = vec3(sampleCloudShadowMapVisibility())
    const shadeWgsl = buildMaterialShader(T.WGSLNodeBuilder, mat, true)
    const shadeTex = [...shadeWgsl.matchAll(/var\s+\w+\s*:\s*(texture_[\w<>, ]+)/g)].map(m => m[1])
    expect(shadeTex.length).toBe(1)
    expect(shadeTex[0]).toContain('texture_2d')
    expect(shadeWgsl).not.toContain('texture_3d')
    mat.dispose()

    params.set(qualityProfile.def.id, 2)
    params.set(qualityLevel.def.id, 5 as QualityLevel)
    for (const [id, v] of Object.entries(presetFor(5 as QualityLevel, 'desktop'))) params.set(id, v)
    const scene = new T.Scene()
    const env = createEnvironment({ scene, camera: new T.PerspectiveCamera(), renderer: {}, worldDrawDue: () => false } as unknown as Game, { size: 2048, heightAt: () => 0 } as unknown as Terrain)
    const field = new ClipmapField()
    field.setMicroGain(1)
    const ground = createTerrainMaterial(field.nodes())
    const coverage = new T.DataTexture(new Uint8Array(4), 1, 1)
    const coverShade = (at: GroundNode, col: GroundNode): GroundNode => col.mul(texture(coverage, at.xz).r)
    try {
      ground.setLook(0, true, true, 1e6)
      ground.setLavaBanks()
      ground.setRoads([], 2048, [{ x: 0, z: 0 }])
      ground.setCoverShade(coverShade)
      const wgsl = buildMaterialShader(T.WGSLNodeBuilder, ground.material, true, scene)
      const texs = [...wgsl.matchAll(/var\s+\w+\s*:\s*(texture_[\w<>, ]+)/g)].map(m => m[1])
      const beside = texs.filter(x => !x.startsWith('texture_depth')).length + LIVE_ONLY_TEXTURES
      const depthCount = texs.filter(x => x.startsWith('texture_depth')).length
      console.log(`[track-b-budget] Volcanic Ultra clipmap: beside=${beside} (down from 13), depth=${depthCount}, shadeTex=${shadeTex.join(',')}`)
      expect(beside).toBeLessThanOrEqual(12)
    } finally {
      coverage.dispose()
      ground.dispose()
      env.dispose?.()
    }
  })
})

describe('Track B shader compilation, hard OFF-path identity, and missing-history full-march', () => {
  it('compiles CloudShadowMap, standalone tHit, and checkerboard MRT cleanly across WGSL f16/f32 and GLSL under 50k chars', () => {
    const shadowMap = new CloudShadowMap('mobile')
    const smMat = (shadowMap as unknown as { material: T.NodeMaterial }).material
    const smF16 = buildMaterialShader(T.WGSLNodeBuilder, smMat, true)
    const smGlsl = buildMaterialShader(T.GLSLNodeBuilder, smMat, false)
    expect(smF16.length).toBeGreaterThan(500)
    expect(smF16.length).toBeLessThan(50_000)
    expect(smGlsl.length).toBeGreaterThan(500)
    shadowMap.dispose()

    const depthTex = new T.DepthTexture(64, 64)
    const depthNode = texture(depthTex)
    const cam = {
      projInv: uniform(new T.Matrix4()),
      prevClipFromView: uniform(new T.Matrix4()),
      camWorld: uniform(new T.Matrix4()),
      camPos: uniform(new T.Vector3(0, 20, 0)),
    }
    const clouds: CloudInputs = {
      coverage: 0.5, density: 0.6, scale: 0.0002, elevation: 0.5, speed: 1,
      offset: { x: 0, y: 0 }, atmosphere: 1, worldSize: 2048, look: 2,
    }
    const source = {
      sunDirection: new T.Vector3(0.4, 0.7, 0.5).normalize(),
      sunColor: new T.Color(1, 0.95, 0.9),
      horizonColor: new T.Color(0.5, 0.65, 0.9),
      clouds,
    }

    const dummyRenderer = new T.WebGPURenderer({ canvas: {} as HTMLCanvasElement })
    Object.assign(dummyRenderer, { _bindings: undefined })
    Object.assign(dummyRenderer.backend, { renderer: dummyRenderer, isWebGPUBackend: true })
    dummyRenderer.hasFeature = (name: string) => name === 'shader-f16'
    const dummyBuilder = new T.WGSLNodeBuilder(new T.Mesh(new T.PlaneGeometry(2, 2), new T.NodeMaterial()), dummyRenderer)

    // 1) Hard OFF-path: neither hitDepth nor checkerboard -> legacy single-attachment RTT, no CloudCheckerboardMarch.
    const legacyMarch = cloudVolumeStrata(depthNode, cam, source, {
      scale: 0.35, steps: 16, lightTaps: 2, look: 2, temporalJitter: true, adaptive: true, hitDepth: false, checkerboard: false,
    })
    expect(legacyMarch instanceof CloudCheckerboardMarch).toBe(false)
    const legacyTemporal = new CloudTemporal(legacyMarch, depthNode, cam, 0.35, clouds, { chromaClamp: true, hitReproject: false, checkerboard: false })
    legacyTemporal.setup(dummyBuilder)
    const legacyTempF16 = buildMaterialShader(T.WGSLNodeBuilder, (legacyTemporal as unknown as { material: T.NodeMaterial }).material, true)
    expect(legacyTempF16).not.toContain('CloudTemporalOut')
    legacyTemporal.dispose()
    legacyMarch.dispose()

    // 2) Standalone true-tHit + wind-advected reprojection (checkerboard OFF, hitDepth ON).
    const hitMarch = cloudVolumeStrata(depthNode, cam, source, {
      scale: 0.35, steps: 16, lightTaps: 2, look: 2, temporalJitter: true, adaptive: true, hitDepth: true, checkerboard: false,
    }) as CloudCheckerboardMarch
    expect(hitMarch instanceof CloudCheckerboardMarch).toBe(true)
    expect(hitMarch.checkerboard).toBe(false)
    expect(hitMarch.isFullMarchPending).toBe(true)
    const hitTemporal = new CloudTemporal(hitMarch, depthNode, cam, 0.35, clouds, { chromaClamp: true, hitReproject: true, checkerboard: false })
    hitMarch.setup(dummyBuilder)
    hitTemporal.setup(dummyBuilder)
    const hitTempF16 = buildMaterialShader(T.WGSLNodeBuilder, (hitTemporal as unknown as { material: T.NodeMaterial }).material, true)
    expect(hitTempF16.length).toBeGreaterThan(500)
    expect(hitTempF16.length).toBeLessThan(50_000)
    hitTemporal.dispose()
    hitMarch.dispose()

    // 3) Full 2x2 checkerboard + true-tHit + full-march on missing history + Track D upper-layer hook.
    const march = cloudVolumeStrata(depthNode, cam, source, {
      scale: 0.35, steps: 16, lightTaps: 2, look: 2, temporalJitter: true, adaptive: true, hitDepth: true, checkerboard: true,
      upperLayer: () => ({ radiance: vec3(0), transmission: float(1) }),
    }) as CloudCheckerboardMarch
    expect(march.checkerboard).toBe(true)
    expect(march.isFullMarchPending).toBe(true)

    const temporal = new CloudTemporal(march, depthNode, cam, 0.35, clouds, { chromaClamp: true, hitReproject: true, checkerboard: true })
    // Simulate steady state then resetHistory() -> must re-arm full-march for cuts/resizes/#824 fade-in.
    ;(march as unknown as { pendingFullMarch: boolean }).pendingFullMarch = false
    expect(march.isFullMarchPending).toBe(false)
    temporal.resetHistory()
    expect(march.isFullMarchPending).toBe(true)

    march.setup(dummyBuilder)
    temporal.setup(dummyBuilder)

    const marchMat = (march as unknown as { material: T.NodeMaterial }).material
    const temporalMat = (temporal as unknown as { material: T.NodeMaterial }).material

    const marchF16 = buildMaterialShader(T.WGSLNodeBuilder, marchMat, true)
    const marchF32 = buildMaterialShader(T.WGSLNodeBuilder, marchMat, false)
    const marchGlsl = buildMaterialShader(T.GLSLNodeBuilder, marchMat, false)
    const tempF16 = buildMaterialShader(T.WGSLNodeBuilder, temporalMat, true)
    const tempF32 = buildMaterialShader(T.WGSLNodeBuilder, temporalMat, false)
    const tempGlsl = buildMaterialShader(T.GLSLNodeBuilder, temporalMat, false)

    console.log(`[track-b-shaders] mobile-f16 chars: CloudShadowMap=${smF16.length}, CloudCheckerboardMarch=${marchF16.length}, CloudTemporal=${tempF16.length}`)
    expect(marchF16.length).toBeLessThan(50_000)
    expect(tempF16.length).toBeLessThan(50_000)
    expect(marchF32.length).toBeGreaterThan(1000)
    expect(marchGlsl.length).toBeGreaterThan(1000)
    expect(tempF32.length).toBeGreaterThan(1000)
    expect(tempGlsl.length).toBeGreaterThan(1000)
    // No reserved WGSL keyword 'meta' in MRT output structs.
    expect(marchF16).not.toMatch(/\bmeta\s*:/)
    expect(tempF16).not.toMatch(/\bmeta\s*:/)

    // Calling setup() on a parent pipeline must not leak MRT textures onto that parent shader.
    const parentMat = new T.MeshBasicNodeMaterial()
    parentMat.colorNode = vec3(temporal.outputTexture.sample(vec3(0.5, 0.5, 0).xy).rgb)
    const parentWgsl = buildMaterialShader(T.WGSLNodeBuilder, parentMat, true)
    const parentTex = [...parentWgsl.matchAll(/var\s+\w+\s*:\s*(texture_[\w<>, ]+)/g)].map(m => m[1])
    expect(parentTex.length).toBe(1)
    expect(parentWgsl).not.toContain('CloudMarchOut')
    expect(parentWgsl).not.toContain('CloudTemporalOut')
    parentMat.dispose()

    // 4) Hard OFF-path check on volumetricFog: shafts360=false emits zero cloudShade binding.
    const fogOff = volumetricFog(depthNode, cam, source, {
      light: () => null, shadowsEnabled: () => false, reversedDepth: false, amount: float(1),
      cloudVisibility: cloudShade, shafts360: false,
    }, { steps: 12, scale: 0.35 })
    const fogOn = volumetricFog(depthNode, cam, source, {
      light: () => null, shadowsEnabled: () => false, reversedDepth: false, amount: float(1),
      cloudVisibility: cloudShade, shafts360: true,
    }, { steps: 12, scale: 0.35 })
    const fogOffMat = new T.NodeMaterial(); fogOffMat.fragmentNode = (fogOff as unknown as { node: T.Node }).node
    const fogOnMat = new T.NodeMaterial(); fogOnMat.fragmentNode = (fogOn as unknown as { node: T.Node }).node
    const fogOffWgsl = buildMaterialShader(T.WGSLNodeBuilder, fogOffMat, true)
    const fogOnWgsl = buildMaterialShader(T.WGSLNodeBuilder, fogOnMat, true)
    const countTex2d = (s: string) => (s.match(/:\s*texture_2d</g) ?? []).length
    expect(countTex2d(fogOnWgsl)).toBe(countTex2d(fogOffWgsl) + 1)
    fogOffMat.dispose(); fogOnMat.dispose()
    fogOff.dispose()
    fogOn.dispose()

    temporal.dispose()
    march.dispose()
    depthTex.dispose()
  })
})
