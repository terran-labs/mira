/**
 * Slice A (Moonshot B): true transmittance-weighted hit-depth (`tHit`) + wind-advected cloud
 * temporal reprojection (`post.cloudHitReproject`, off by default).
 *
 * Verifies:
 * 1. Off by default (`post.cloudHitReproject = false`) and deferred.
 * 2. Pure math invariants for `cloudMarchHitDepthNorm` and `cloudWindDeltaMeters`.
 * 3. Exact OFF-path shader identity for cloud march, cloud temporal, ground, and water.
 * 4. ON-path compilation across WGSL f16 (< 50 KB), WGSL f32, and GLSL, preserving
 *    `cloudMarchJitter()` (2x2 Bayer) and single-tap bilinear history fetch, with zero
 *    reserved WGSL `meta` keyword and zero MRT struct leak to downstream composite shaders.
 */
import { afterAll, describe, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import { texture, uniform, uv, vec4 } from 'three/tsl'
import { params } from '../../shared/params'
import { qualityLevel, qualityProfile, presetFor } from '../../src/core/quality'
import { postCloudHitReproject } from '../../src/fx/post/params'
import {
  CLOUD_MARCH_DEPTH_RANGE, CLOUD_MARCH_NO_HIT, CloudHitDepthMarch, cloudMarchHitDepthNorm,
} from '../../src/fx/post/cloudHitDepth'
import { cloudVolume } from '../../src/fx/post/clouds'
import { CloudTemporal, cloudWindDeltaMeters } from '../../src/fx/post/cloudTemporal'
import type { CloudInputs } from '../../src/world/Environment'
import { createEnvironment } from '../../src/world/Environment'
import { createTerrainMaterial } from '../../src/world/terrain/material'
import { createWaterSurface } from '../../src/world/water/surface'
import type { Game } from '../../src/core/Game'
import type { Terrain } from '../../src/world/Terrain'
import { shaderScopeErrors } from '../lib/shaderScope'

const saved = params.snapshot('all')
afterAll(() => { params.applySnapshot(saved) })

/** Normalize Three.js's monotonic auto-generated helper ids (`fn178` -> `fnN`) for shader-text equality checks. */
function normalizeShaderIds(src: string): string {
  return src.replace(/\bfn\d+\b/g, 'fnN')
}

function makeRenderer(f16: boolean): THREE.WebGPURenderer {
  const renderer = new THREE.WebGPURenderer({ canvas: {} as HTMLCanvasElement })
  Object.assign(renderer, { _bindings: undefined })
  Object.assign(renderer.backend, { renderer })
  renderer.hasFeature = (name: string) => f16 && name === 'shader-f16'
  ;(renderer as unknown as { hasCompatibility: () => boolean }).hasCompatibility = () => false
  return renderer
}

function buildMaterial(
  mat: THREE.Material,
  Builder: typeof THREE.WGSLNodeBuilder | typeof THREE.GLSLNodeBuilder,
  f16: boolean,
  lights: THREE.Light[] = [],
  scene?: THREE.Scene,
): { vertex: string; fragment: string } {
  const renderer = makeRenderer(f16)
  const geo = new THREE.PlaneGeometry(2, 2)
  const mesh = new THREE.Mesh(geo, mat)
  const targetScene = scene ?? new THREE.Scene()
  const camera = new THREE.PerspectiveCamera()
  targetScene.add(mesh)
  try {
    const b = new Builder(mesh, renderer) as unknown as {
      scene: THREE.Scene
      camera: THREE.Camera
      lightsNode: THREE.LightsNode
      build(): void
      vertexShader: string
      fragmentShader: string
    }
    b.scene = targetScene
    b.camera = camera
    if (lights.length > 0) b.lightsNode = new THREE.LightsNode().setLights(lights)
    b.build()
    return { vertex: b.vertexShader, fragment: b.fragmentShader }
  } finally {
    targetScene.remove(mesh)
    geo.dispose()
  }
}

function makeFixtures() {
  const depthTex = new THREE.DepthTexture(64, 64)
  const depthNode = texture(depthTex)
  const cam = {
    projInv: uniform(new THREE.Matrix4()),
    prevClipFromView: uniform(new THREE.Matrix4()),
    camWorld: uniform(new THREE.Matrix4()),
    camPos: uniform(new THREE.Vector3(0, 20, 0)),
  }
  const clouds: CloudInputs = {
    coverage: 0.55,
    density: 0.85,
    atmosphere: 1,
    elevation: 0.5,
    scale: 0.0002,
    speed: 0.0002,
    worldSize: 2048,
    offset: new THREE.Vector2(0.01, -0.02),
    look: 2,
  }
  const source = {
    sunDirection: new THREE.Vector3(0.5, 0.3, 0.8).normalize(),
    lightDirection: new THREE.Vector3(0.5, 0.3, 0.8).normalize(),
    sunColor: new THREE.Color(1, 0.92, 0.8),
    horizonColor: new THREE.Color(0.5, 0.65, 0.85),
    clouds,
  }
  return { depthTex, depthNode, cam, clouds, source }
}

function compileCloudPass(
  marched: any,
  Builder: typeof THREE.WGSLNodeBuilder | typeof THREE.GLSLNodeBuilder,
  f16: boolean,
): { vertex: string; fragment: string } {
  const renderer = makeRenderer(f16)
  // Trigger setup via a tiny probe consumer so dependencies initialize cleanly.
  const probeMat = new THREE.NodeMaterial()
  probeMat.fragmentNode = vec4(1, 0, 0, 1)
  const probeGeo = new THREE.PlaneGeometry(2, 2)
  const probeMesh = new THREE.Mesh(probeGeo, probeMat)
  try {
    const pb = new Builder(probeMesh, renderer) as unknown as {
      scene: THREE.Scene; camera: THREE.Camera; build(): void
    }
    pb.scene = new THREE.Scene()
    pb.camera = new THREE.PerspectiveCamera()
    marched.setup(pb)
  } finally {
    probeGeo.dispose()
    probeMat.dispose()
  }
  const passMat = (marched as { material?: THREE.Material; _quadMesh?: { material: THREE.Material }; quad?: { material: THREE.Material } }).material
    ?? (marched as { _quadMesh?: { material: THREE.Material } })._quadMesh?.material
    ?? (marched as { quad?: { material: THREE.Material } }).quad?.material
  if (!passMat) throw new Error('Could not locate internal pass material on cloud march node')
  return buildMaterial(passMat, Builder, f16)
}

function compileTemporalPass(
  temporal: CloudTemporal,
  Builder: typeof THREE.WGSLNodeBuilder | typeof THREE.GLSLNodeBuilder,
  f16: boolean,
): { vertex: string; fragment: string } {
  const renderer = makeRenderer(f16)
  const probeMat = new THREE.NodeMaterial()
  probeMat.fragmentNode = vec4(1, 0, 0, 1)
  const probeGeo = new THREE.PlaneGeometry(2, 2)
  const probeMesh = new THREE.Mesh(probeGeo, probeMat)
  try {
    const pb = new Builder(probeMesh, renderer) as unknown as {
      scene: THREE.Scene; camera: THREE.Camera; build(): void
    }
    pb.scene = new THREE.Scene()
    pb.camera = new THREE.PerspectiveCamera()
    temporal.setup(pb)
  } finally {
    probeGeo.dispose()
    probeMat.dispose()
  }
  const passMat = (temporal as unknown as { material: THREE.Material }).material
  return buildMaterial(passMat, Builder, f16)
}

describe('cloud hit-depth and wind reprojection (Slice A)', () => {
  it('defaults to off and is deferred', () => {
    expect(postCloudHitReproject.def.default).toBe(false)
    expect(postCloudHitReproject.def.deferred).toBe(true)
  })

  it('normalizes transmittance-weighted hit depth and falls back cleanly on empty rays', () => {
    expect(cloudMarchHitDepthNorm(1600, 1, 500)).toBeCloseTo(1600 / CLOUD_MARCH_DEPTH_RANGE, 6)
    expect(cloudMarchHitDepthNorm(800, 0.5, 500)).toBeCloseTo(1600 / CLOUD_MARCH_DEPTH_RANGE, 6)
    expect(cloudMarchHitDepthNorm(0, 0, 640)).toBeCloseTo(640 / CLOUD_MARCH_DEPTH_RANGE, 6)
    expect(cloudMarchHitDepthNorm(Number.NaN, 1, Number.NaN)).toBeCloseTo(CLOUD_MARCH_NO_HIT / CLOUD_MARCH_DEPTH_RANGE, 6)
    expect(cloudMarchHitDepthNorm(999999, 1, 500)).toBe(1)
  })

  it('computes exact signed world wind delta and rejects teleport jumps', () => {
    const out: [number, number] = [0, 0]
    // worldSize = 2048, cells = 17 => scale = 1000 * (2048 / 17)
    // Increasing offset.x by +0.0001 shifts features by -scale*0.0001, so prevPos = curPos + scale*0.0001.
    const [dx, dz] = cloudWindDeltaMeters(0.01, 0.02, 0.0101, 0.01995, 17, 2048, out)
    const scale = 1000 * (2048 / 17)
    expect(dx).toBeCloseTo(0.0001 * scale, 6)
    expect(dz).toBeCloseTo(-0.00005 * scale, 6)
    // Teleport jump (> 60 m in one frame) clamps to zero.
    expect(cloudWindDeltaMeters(0, 0, 0.1, 0, 17, 2048)).toEqual([0, 0])
    expect(cloudWindDeltaMeters(Number.NaN, 0, 0.001, 0, 17, 2048)).toEqual([0, 0])
  })

  it('emits identical OFF-path shader text for clouds and temporal resolve across WGSL and GLSL', () => {
    params.set(postCloudHitReproject.def.id, false)
    for (const [label, Builder, f16] of [
      ['WGSL f16', THREE.WGSLNodeBuilder, true],
      ['WGSL f32', THREE.WGSLNodeBuilder, false],
      ['GLSL', THREE.GLSLNodeBuilder, false],
    ] as const) {
      const fA = makeFixtures()
      const fB = makeFixtures()
      const baseMarch = cloudVolume(fA.depthNode, fA.cam, fA.source, {
        scale: 0.35, steps: 16, look: 2, lightTaps: 3, temporalJitter: true, adaptive: true,
      })
      const offMarch = cloudVolume(fB.depthNode, fB.cam, fB.source, {
        scale: 0.35, steps: 16, look: 2, lightTaps: 3, temporalJitter: true, adaptive: true, hitDepth: false,
      })
      expect(offMarch instanceof CloudHitDepthMarch, label).toBe(false)
      const sBase = compileCloudPass(baseMarch, Builder, f16)
      const sOff = compileCloudPass(offMarch, Builder, f16)
      expect(normalizeShaderIds(sOff.fragment), `${label} cloud march OFF`).toBe(normalizeShaderIds(sBase.fragment))
      expect(sOff.fragment, `${label} no CloudMarchOut when OFF`).not.toContain('CloudMarchOut')
      expect(sOff.fragment, `${label} no hitInfo when OFF`).not.toContain('hitInfo')

      const baseTemp = new CloudTemporal(baseMarch, fA.depthNode, fA.cam, 0.35, fA.clouds, { chromaClamp: true })
      const offTemp = new CloudTemporal(offMarch, fB.depthNode, fB.cam, 0.35, fB.clouds, { chromaClamp: true, hitReproject: false })
      const tBase = compileTemporalPass(baseTemp, Builder, f16)
      const tOff = compileTemporalPass(offTemp, Builder, f16)
      expect(normalizeShaderIds(tOff.fragment), `${label} cloud temporal OFF`).toBe(normalizeShaderIds(tBase.fragment))

      baseTemp.dispose(); offTemp.dispose()
      baseMarch.dispose?.(); offMarch.dispose?.()
      fA.depthTex.dispose(); fB.depthTex.dispose()
    }
  })

  it('leaves ground and water shaders byte-for-byte unchanged regardless of post.cloudHitReproject', () => {
    const compileGroundAndWater = (enabled: boolean) => {
      params.set(postCloudHitReproject.def.id, enabled)
      params.set(qualityProfile.def.id, 2)
      params.set(qualityLevel.def.id, 4)
      for (const [id, v] of Object.entries(presetFor(4))) params.set(id, v)
      params.set(postCloudHitReproject.def.id, enabled)

      const scene = new THREE.Scene(), camera = new THREE.PerspectiveCamera()
      const env = createEnvironment(
        { scene, camera, renderer: {}, worldDrawDue: () => false } as unknown as Game,
        { size: 2048, heightAt: () => 0 } as unknown as Terrain,
      )
      const lights = scene.children.filter(o => (o as THREE.Light).isLight) as THREE.Light[]
      const ground = createTerrainMaterial()
      ground.setLook(2, false, false, 50)
      const groundWgsl = buildMaterial(ground.material, THREE.WGSLNodeBuilder, true, lights, scene).fragment
      ground.dispose()
      env.dispose?.()

      const desktopSea = createWaterSurface('sea')
      const desktopWaterWgsl = buildMaterial(desktopSea.material, THREE.WGSLNodeBuilder, true, [new THREE.HemisphereLight()]).fragment
      desktopSea.material.dispose()

      params.set(qualityProfile.def.id, 1)
      const mobileSea = createWaterSurface('sea')
      const mobileWaterWgsl = buildMaterial(mobileSea.material, THREE.WGSLNodeBuilder, true, [new THREE.HemisphereLight()]).fragment
      mobileSea.material.dispose()

      return { groundWgsl, desktopWaterWgsl, mobileWaterWgsl }
    }

    const off = compileGroundAndWater(false)
    const on = compileGroundAndWater(true)
    expect(normalizeShaderIds(on.groundWgsl)).toBe(normalizeShaderIds(off.groundWgsl))
    expect(normalizeShaderIds(on.desktopWaterWgsl)).toBe(normalizeShaderIds(off.desktopWaterWgsl))
    expect(normalizeShaderIds(on.mobileWaterWgsl)).toBe(normalizeShaderIds(off.mobileWaterWgsl))
  })

  it('compiles ON-path hit-depth march and temporal resolve within mobile f16 budget, preserving 2x2 Bayer jitter and zero pipeline leak', () => {
    for (const [label, Builder, f16, lang] of [
      ['WGSL f16', THREE.WGSLNodeBuilder, true, 'wgsl'],
      ['WGSL f32', THREE.WGSLNodeBuilder, false, 'wgsl'],
      ['GLSL', THREE.GLSLNodeBuilder, false, 'glsl'],
    ] as const) {
      const f = makeFixtures()
      const marched = cloudVolume(f.depthNode, f.cam, f.source, {
        scale: 0.35, steps: 16, look: 2, lightTaps: 2, temporalJitter: true, adaptive: true, hitDepth: true,
      })
      expect(marched instanceof CloudHitDepthMarch, label).toBe(true)
      const sMarch = compileCloudPass(marched, Builder, f16)
      expect(shaderScopeErrors(sMarch.vertex, sMarch.fragment, lang), `${label} march scope`).toEqual([])
      expect(sMarch.fragment, `${label} march avoids reserved meta keyword`).not.toMatch(/\bmeta\b/)
      expect(sMarch.fragment, `${label} march emits hitInfo`).toContain('hitInfo')
      // Preserves exact 2x2 Bayer cloudMarchJitter() (0.5, 0.75, golden ratio turn) rather than R2 noise.
      expect(sMarch.fragment, `${label} preserves Bayer 0.61803398875`).toContain('0.61803')
      if (f16) {
        expect(sMarch.fragment.length, `${label} march f16 < 50 KB`).toBeLessThan(50000)
      }

      const temporal = new CloudTemporal(marched, f.depthNode, f.cam, 0.35, f.clouds, { chromaClamp: true, hitReproject: true })
      const sTemp = compileTemporalPass(temporal, Builder, f16)
      expect(shaderScopeErrors(sTemp.vertex, sTemp.fragment, lang), `${label} temporal scope`).toEqual([])
      expect(sTemp.fragment, `${label} temporal avoids reserved meta keyword`).not.toMatch(/\bmeta\b/)
      if (f16) {
        expect(sTemp.fragment.length, `${label} temporal f16 < 50 KB`).toBeLessThan(50000)
      }
      // Keeps today's single bilinear history fetch and honors multi-tap neighborhood UVs:
      // ON path adds strictly 1 texture fetch (hitTexture via textureLoad/texelFetch) vs OFF path.
      const fetchRe = lang === 'wgsl' ? /\b(?:textureSampleLevel|textureLoad)\s*\(/g : /\b(?:textureLod|texelFetch)\s*\(/g
      const fOff = makeFixtures()
      const offMarch = cloudVolume(fOff.depthNode, fOff.cam, fOff.source, {
        scale: 0.35, steps: 16, look: 2, lightTaps: 2, temporalJitter: true, adaptive: true, hitDepth: false,
      })
      const offTemp = new CloudTemporal(offMarch, fOff.depthNode, fOff.cam, 0.35, fOff.clouds, { chromaClamp: true, hitReproject: false })
      const sOffTemp = compileTemporalPass(offTemp, Builder, f16)
      expect((sTemp.fragment.match(fetchRe) ?? []).length, `${label} temporal adds strictly 1 hitTexture fetch`).toBe(
        (sOffTemp.fragment.match(fetchRe) ?? []).length + 1,
      )
      // Guard against PassTextureNode.sample(uv) ignoring custom UV offsets (must have >= 5 distinct sample UV expressions).
      const sampleExprs = new Set(
        [...sTemp.fragment.matchAll(lang === 'wgsl' ? /textureSampleLevel\([^,]+,[^,]+,\s*([^,]+),/g : /textureLod\([^,]+,\s*([^,]+),/g)]
          .map(m => m[1].trim()),
      )
      expect(sampleExprs.size, `${label} temporal samples distinct neighborhood UVs`).toBeGreaterThanOrEqual(5)
      offTemp.dispose()
      offMarch.dispose?.()
      fOff.depthTex.dispose()

      // Downstream composite material sampling `temporal.outputTexture` must not leak CloudMarchOut/hitInfo.
      const compositeMat = new THREE.NodeMaterial()
      compositeMat.fragmentNode = temporal.outputTexture.sample(uv())
      const sComp = buildMaterial(compositeMat, Builder, f16)
      expect(sComp.fragment, `${label} composite has zero CloudMarchOut leak`).not.toContain('CloudMarchOut')
      expect(sComp.fragment, `${label} composite has zero hitInfo leak`).not.toContain('hitInfo')

      compositeMat.dispose()
      temporal.dispose()
      marched.dispose()
      f.depthTex.dispose()
    }
  })
})
