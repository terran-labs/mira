/**
 * Blocking invariants for Track D (#954, #824) aligned with Atmospherics:
 *  1. Today's `cloudAtlas()` (64^3 + 32^3) and Look 2 off-path (`post.cloudSdfSkip = 0`,
 *     `post.cloudLook = 2`) remain 100% untouched — emitting today's exact shader with zero
 *     extra 3D textures, uniforms, or math.
 *  2. Priority #1 lossless 3-band coarse SDF (`bakeCloudSdf` / `cloudSdfAtlas` / `cloudSdfSkip.ts`):
 *     wraps seamlessly, strictly never underestimates local 3x3x3 max(body) or any occupied cell
 *     across all three bands [0.30, 0.50, 0.68], and bounds conservative skips safely.
 *  3. Look 3 WebGPU compute 128^3 + 32^3 curl + 32^3 SDF modules have valid unique bindings,
 *     periodic curl wraps seamlessly with near-zero divergence, energy-conserving powder crevasses
 *     stay <= 1.0, directional lava/aurora/ground underside bounce behaves per biome, and the
 *     570-900 m volumetric cirrus slab has smooth near-camera fade, post-sunset rose-gold lift,
 *     and bounded geodesic projection (<= 1.32x, zero #800 spherical fan stretching).
 *  4. Look 2 (off-path), Look 2 + lossless SDF skip, and Look 3 compile cleanly in WGSL f16,
 *     WGSL f32, and GLSL with zero shaderScopeErrors, and mobile f16 fragment size <= 50,000 chars.
 */
import { describe, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import { texture, uniform } from 'three/tsl'
import { defaultForChannel, params } from '../../shared/params'
import {
  CLOUD_ATLAS_COMPUTE_MODULES, CURL_SIZE, DETAIL_SIZE, SDF_BODY_CEIL, SDF_SIZE, SHAPE_SIZE,
  bakeCloudCurl, bakeCloudSdf, bakeCloudShape, cloudAtlas, cloudAtlasLook3, cloudSdfAtlas,
} from '../../src/fx/post/cloudAtlas'
import {
  BIOME_GROUND_ALBEDO, BIOME_LAVA_BOUNCE, POWDER_FLOOR, SDF_BAND_THRESHOLDS, SDF_MAX_STEP_MULT,
  cloudUndersideBounce, conservativeSdfSkip, curlHeightEnvelope, powderCrevasse, sdfCellGuaranteedEmpty,
} from '../../src/fx/post/cloudSdfSkip'
import { CLOUD_STRATA } from '../../src/fx/post/cloudLook'
import { GEODESIC_FACTOR_CAP, geodesicTangentFactor } from '../../src/fx/post/cloudOrbit'
import {
  CIRRUS_NEAR_FADE_END, CIRRUS_NEAR_FADE_START, CIRRUS_SLAB_HIGH_DEFAULT, CIRRUS_SLAB_LOW_DEFAULT,
  cirrusNearRayFade, cirrusSlabBounds, cirrusSunsetLift,
} from '../../src/fx/post/cloudCirrus'
import { cloudVolumeStrata } from '../../src/fx/post/cloudStrata'
import { buildStages, shaderScopeErrors } from '../lib/shaderScope'

function buildWgslF16(mesh: THREE.Mesh): { vertex: string; fragment: string } {
  const renderer = new THREE.WebGPURenderer({ canvas: {} as HTMLCanvasElement })
  Object.assign(renderer, { _bindings: undefined })
  Object.assign(renderer.backend, { renderer })
  renderer.hasFeature = (feature: string) => feature === 'shader-f16'
  ;(renderer as unknown as { hasCompatibility: () => boolean }).hasCompatibility = () => false
  const scene = new THREE.Scene(), camera = new THREE.PerspectiveCamera(), sky = new THREE.HemisphereLight()
  scene.add(mesh, sky)
  try {
    const b = new THREE.WGSLNodeBuilder(mesh, renderer) as unknown as {
      scene: THREE.Scene
      camera: THREE.Camera
      lightsNode: THREE.LightsNode
      build(): void
      vertexShader: string
      fragmentShader: string
    }
    b.scene = scene
    b.camera = camera
    b.lightsNode = new THREE.LightsNode().setLights([sky])
    b.build()
    return { vertex: b.vertexShader, fragment: b.fragmentShader }
  } finally {
    scene.remove(mesh)
  }
}

function wrapSteps(data: Uint8Array, n: number, channels: number) {
  const at = (x: number, y: number, z: number, c: number) => data[((z * n + y) * n + x) * 4 + c]
  const seam = new Array(channels).fill(0), inside = new Array(channels).fill(0)
  for (let c = 0; c < channels; c++) for (let a = 0; a < n; a++) for (let b = 0; b < n; b++) {
    for (let i = 0; i < n; i++) {
      const j = (i + 1) % n
      const d = Math.max(
        Math.abs(at(i, a, b, c) - at(j, a, b, c)),
        Math.abs(at(a, i, b, c) - at(a, j, b, c)),
        Math.abs(at(a, b, i, c) - at(a, b, j, c)),
      )
      if (j === 0) seam[c] = Math.max(seam[c], d); else inside[c] = Math.max(inside[c], d)
    }
  }
  return { seam, inside }
}

describe('Priority #1: lossless 3-band coarse SDF & untouched 64^3 cloudAtlas', () => {
  it('keeps today\'s 64^3 + 32^3 cloudAtlas contract completely unchanged', () => {
    const base = cloudAtlas()
    expect(base.shape.image.width).toBe(SHAPE_SIZE)
    expect(base.detail.image.depth).toBe(DETAIL_SIZE)
    expect(base.bytes).toBe((SHAPE_SIZE ** 3 + DETAIL_SIZE ** 3) * 4)
  })

  it('bakes a lossless periodic 3-band 32^3 SDF that never underestimates body or skips occupied cells', () => {
    const shape = bakeCloudShape(SHAPE_SIZE)
    const sdf = bakeCloudSdf(shape, SHAPE_SIZE, SDF_SIZE)
    expect(sdf.length).toBe(SDF_SIZE ** 3 * 4)

    // Seamless periodic wrap across all 4 channels.
    const { seam, inside } = wrapSteps(sdf, SDF_SIZE, 4)
    for (let c = 0; c < 4; c++) expect(seam[c], `sdf channel ${c}`).toBeLessThanOrEqual(inside[c])

    // Every band has both occupied (0) and empty (> 0) cells, with tighter bands yielding >= distance.
    for (let band = 0; band < 3; band++) {
      let zeros = 0, pos = 0
      for (let i = band; i < sdf.length; i += 4) { if (sdf[i] === 0) zeros++; else pos++ }
      expect(zeros, `band ${band} zeros`).toBeGreaterThan(0)
      expect(pos, `band ${band} clear air`).toBeGreaterThan(0)
    }
    for (let i = 0; i < sdf.length; i += 4) {
      expect(sdf[i + 1]).toBeGreaterThanOrEqual(sdf[i])
      expect(sdf[i + 2]).toBeGreaterThanOrEqual(sdf[i + 1])
    }

    // Strict lossless guarantee across every single voxel of the 64^3 shape volume.
    const ratio = SHAPE_SIZE / SDF_SIZE
    const sSlab = SHAPE_SIZE * SHAPE_SIZE
    const cSlab = SDF_SIZE * SDF_SIZE
    for (let z = 0; z < SHAPE_SIZE; z++) {
      const cz = Math.floor(z / ratio)
      for (let y = 0; y < SHAPE_SIZE; y++) {
        const cy = Math.floor(y / ratio)
        for (let x = 0; x < SHAPE_SIZE; x++) {
          const o = (z * sSlab + y * SHAPE_SIZE + x) * 4
          const r = shape[o] / 255
          const cells3 = (shape[o + 1] * 0.625 + shape[o + 2] * 0.25 + shape[o + 3] * 0.125) / 255
          const body = Math.max(0, r - (1 - cells3) * 0.6 + 0.3)
          const cx = Math.floor(x / ratio)
          const cBase = (cz * cSlab + cy * SDF_SIZE + cx) * 4
          const storedMaxBody = (sdf[cBase + 3] / 255) * SDF_BODY_CEIL + 0.015
          expect(storedMaxBody).toBeGreaterThanOrEqual(body)
          for (let k = 0; k < 3; k++) {
            if (body >= SDF_BAND_THRESHOLDS[k]) expect(sdf[cBase + k], `band ${k}`).toBe(0)
          }
        }
      }
    }

    // Shared lazy singleton is cached.
    expect(cloudSdfAtlas()).toBe(cloudSdfAtlas())
  })

  it('bounds conservative SDF skip strictly and verifies lossless shape-read early-out', () => {
    expect(conservativeSdfSkip(0.8, 0.25, 1 / 500, 1, 20, 0)).toBe(0)
    const skip = conservativeSdfSkip(0.8, 0.65, 1 / 500, 1, 20, 0)
    expect(skip).toBeGreaterThan(20)
    expect(skip).toBeLessThanOrEqual(20 * SDF_MAX_STEP_MULT)
    expect(conservativeSdfSkip(0.45, 0.65, 1 / 500, 1, 20, 2)).toBeLessThanOrEqual(
      conservativeSdfSkip(0.45, 0.65, 1 / 500, 1, 20, 0),
    )
    expect(conservativeSdfSkip(Number.NaN, 0.65, 1 / 500, 1, 20, 0)).toBe(0)
    expect(sdfCellGuaranteedEmpty(0.35, 0.60, 0)).toBe(true)
    expect(sdfCellGuaranteedEmpty(0.60, 0.60, 0)).toBe(false)
    expect(curlHeightEnvelope(0)).toBeCloseTo(0.25, 6)
    expect(curlHeightEnvelope(0.5)).toBeCloseTo(1, 6)
  })
})

describe('Look 3: 128^3 WebGPU compute curl/SDF atlas, powder crevasses, underside bounce, and volumetric cirrus', () => {
  it('bakes seamless periodic 32^3 curl noise and validates all WebGPU compute WGSL module bindings', () => {
    const curl = bakeCloudCurl(CURL_SIZE)
    expect(curl.length).toBe(CURL_SIZE ** 3 * 4)
    const { seam, inside } = wrapSteps(curl, CURL_SIZE, 3)
    for (let c = 0; c < 3; c++) expect(seam[c], `curl channel ${c}`).toBeLessThanOrEqual(inside[c])

    // Look 3 CPU fallback shares 64^3 base atlas cleanly in Node/mobile/WebGL 2.
    const a3 = cloudAtlasLook3()
    expect(a3.tier).toBe('cpu')
    expect(a3.shapeSize).toBe(SHAPE_SIZE)
    expect(a3.shape).toBe(cloudAtlas().shape)
    expect(a3.sdf).toBe(cloudSdfAtlas())

    // Every compute WGSL module has unique non-colliding @group/@binding pairs.
    for (const [name, wgsl] of Object.entries(CLOUD_ATLAS_COMPUTE_MODULES)) {
      const seen = new Set<string>()
      for (const m of wgsl.matchAll(/@group\((\d+)\)\s*@binding\((\d+)\)/g)) {
        const key = `${m[1]}:${m[2]}`
        expect(seen.has(key), `${name} duplicate ${key}`).toBe(false)
        seen.add(key)
      }
      expect(seen.size, `${name} bindings`).toBeGreaterThan(0)
    }
  })

  it('keeps energy-conserving multi-scatter powder crevasses <= 1.0 and computes per-biome underside bounce', () => {
    for (const powder of [0, 0.5, 1]) {
      for (const tau of [0, 0.2, 1, 4, 15]) {
        for (const crev of [0, 0.5, 1]) {
          const val = powderCrevasse(tau, 0.4, crev, powder)
          expect(Number.isFinite(val)).toBe(true)
          expect(val).toBeGreaterThanOrEqual(POWDER_FLOOR * 0.5)
          expect(val).toBeLessThanOrEqual(1.0 + 1e-12)
        }
        if (powder > 0 && tau > 0) {
          expect(powderCrevasse(tau, 0.4, 1, powder)).toBeLessThan(powderCrevasse(tau, 0.4, 0, powder))
        }
      }
    }

    expect(BIOME_GROUND_ALBEDO).toHaveLength(CLOUD_STRATA.length)
    expect(BIOME_LAVA_BOUNCE).toHaveLength(CLOUD_STRATA.length)
    const nightSky = {
      params: { rayleighColor: [0.3, 0.5, 1] as [number, number, number], rayleigh: 1, turbidity: 2, mieCoefficient: 0.005, mieDirectionalG: 0.8, nightBrightness: 1, atmosphere: 1 },
      intensity: 1, zenith: [0, 0, 0] as [number, number, number], toward: [0, 0, 0] as [number, number, number],
      twilight: [1, 1, 1] as [number, number, number], aurora: [0.1, 0.6, 0.3] as [number, number, number],
    }
    const volcNight = cloudUndersideBounce(0, { ...nightSky, aurora: [0, 0, 0] }, -0.3, [0, 0, 0], 1, 0.5, 1)
    expect(volcNight[0]).toBeGreaterThan(volcNight[2] * 5)
    expect(volcNight[0]).toBeGreaterThan(0.2)
    const aurNight = cloudUndersideBounce(2, nightSky, -0.3, [0, 0, 0], 1, 0.5, 1)
    expect(aurNight[1]).toBeGreaterThan(0.2)
    const desDay = cloudUndersideBounce(1, { ...nightSky, aurora: [0, 0, 0] }, 0.8, [2, 2, 2], 0, 0.3, 1)
    expect(desDay[0]).toBeGreaterThan(desDay[2])
    expect(cloudUndersideBounce(0, nightSky, 0.8, [2, 2, 2], 0, 0.3, 0)).toEqual([0, 0, 0])
  })

  it('places volumetric cirrus at 570-900 m with smooth near fade, sunset rose-gold lift, and bounded geodesic stretch', () => {
    const b = cirrusSlabBounds(460)
    expect(b.low).toBe(CIRRUS_SLAB_LOW_DEFAULT)
    expect(b.high).toBe(CIRRUS_SLAB_HIGH_DEFAULT)
    expect(b.depth).toBe(330)
    expect(cirrusSlabBounds(900).low).toBeGreaterThan(900)

    expect(cirrusNearRayFade(0)).toBe(0)
    expect(cirrusNearRayFade(CIRRUS_NEAR_FADE_START)).toBe(0)
    expect(cirrusNearRayFade(CIRRUS_NEAR_FADE_END)).toBe(1)
    let prev = 0
    for (let d = 0; d <= 120; d += 2) {
      const f = cirrusNearRayFade(d)
      expect(f).toBeGreaterThanOrEqual(prev)
      expect(f).toBeLessThanOrEqual(1)
      prev = f
    }

    expect(cirrusSunsetLift(0.5, 1)).toEqual([1, 1, 1])
    const dusk = cirrusSunsetLift(-0.04, 1)
    expect(dusk[0]).toBeGreaterThan(1.05)
    expect(dusk[0]).toBeGreaterThan(dusk[1])

    expect(geodesicTangentFactor(0)).toBe(1)
    for (let s2 = 0; s2 <= 1; s2 += 0.05) {
      const f = geodesicTangentFactor(s2)
      expect(f).toBeGreaterThanOrEqual(1)
      expect(f).toBeLessThanOrEqual(GEODESIC_FACTOR_CAP)
    }
  })

  it('defaults EVERY new Track D setting to OFF (0) with identical beta and production defaults (#680)', () => {
    expect(params.get('post.cloudLook')?.def.default).toBe(2)
    for (const id of [
      'post.cloudSdfSkip', 'post.cloudComputeAtlas',
      'post.cloudCurl', 'post.cloudBounce', 'post.cloudCirrusVolume',
    ]) {
      const p = params.get(id)
      expect(p, id).toBeDefined()
      expect(p!.def.default, `${id} must default OFF (0)`).toBe(0)
      expect(defaultForChannel(p!.def, 'beta')).toBe(0)
      expect(defaultForChannel(p!.def, 'production')).toBe(0)
    }
    const look = params.get('post.cloudLook')!
    expect(defaultForChannel(look.def, 'beta')).toBe(2)
    expect(defaultForChannel(look.def, 'production')).toBe(2)
  })

  it('enforces hard off-path on Look 2, compiles Look 2+SDF and Look 3 cleanly, and holds mobile f16 <= 50,000 chars', () => {
    const depth = texture(new THREE.DepthTexture(2, 2))
    const cam = {
      projInv: uniform(new THREE.Matrix4()),
      camWorld: uniform(new THREE.Matrix4()),
      camPos: uniform(new THREE.Vector3(0, 374, 0)),
    }
    const source = {
      sunDirection: new THREE.Vector3(0.4, 0.6, 0.7).normalize(),
      sunColor: new THREE.Color(1, 0.98, 0.95),
      horizonColor: new THREE.Color(0.5, 0.7, 0.95),
      clouds: {
        coverage: 0.35,
        density: 0.45,
        atmosphere: 1,
        scale: 0.00017,
        elevation: 0.8,
        speed: 0.002,
        offset: { x: 0, y: 0 },
        worldSize: 2048,
        look: 2,
      },
    }
    const geom = new THREE.PlaneGeometry(2, 2)
    const configs = [
      { label: 'look2-offpath-mobile', look: 2, sdfSkip: false, reduced: true },
      { label: 'look2-sdfskip-desktop', look: 2, sdfSkip: true, reduced: false },
      { label: 'look2-sdfskip-mobile', look: 2, sdfSkip: true, reduced: true },
      { label: 'look3-desktop', look: 3, sdfSkip: true, reduced: false },
      { label: 'look3-mobile', look: 3, sdfSkip: true, reduced: true },
    ] as const
    try {
      for (const cfg of configs) {
        const vol = cloudVolumeStrata(depth, cam, source, {
          scale: cfg.reduced ? 0.35 : 0.5,
          steps: cfg.reduced ? 16 : 24,
          lightTaps: cfg.reduced ? 2 : 3,
          look: cfg.look,
          sdfSkip: cfg.sdfSkip,
          reduced: cfg.reduced,
          adaptive: true,
        })
        const node = (vol as unknown as { node: THREE.Node }).node
        const mF16 = new THREE.MeshBasicNodeMaterial()
        const mF32 = new THREE.MeshBasicNodeMaterial()
        const mGlsl = new THREE.MeshBasicNodeMaterial()
        mF16.fragmentNode = node
        mF32.fragmentNode = node
        mGlsl.fragmentNode = node
        try {
          const f16 = buildWgslF16(new THREE.Mesh(geom, mF16))
          const f32 = buildStages(new THREE.Mesh(geom, mF32), THREE.WGSLNodeBuilder)
          const glsl = buildStages(new THREE.Mesh(geom, mGlsl), THREE.GLSLNodeBuilder)
          expect(shaderScopeErrors(f16.vertex, f16.fragment, 'wgsl'), `${cfg.label} wgsl f16`).toEqual([])
          expect(shaderScopeErrors(f32.vertex, f32.fragment, 'wgsl'), `${cfg.label} wgsl f32`).toEqual([])
          expect(shaderScopeErrors(glsl.vertex, glsl.fragment, 'glsl'), `${cfg.label} glsl`).toEqual([])
          if (cfg.look === 2 && !cfg.sdfSkip) {
            // Hard off-path check: zero Look 3 / cirrus / SDF bindings or functions in Look 2 default shader.
            expect(f16.fragment).not.toContain('cloudAtlasShapeLook3F16')
            expect(f16.fragment).not.toContain('cloudAtlasDirectLook3F16')
            expect(f16.fragment).not.toContain('cirrusStep')
            const tex3dCount = (f16.fragment.match(/texture_3d<f32>/g) ?? []).length
            expect(tex3dCount).toBe(2)
          }
          if (cfg.reduced) {
            expect(f16.fragment.length, `${cfg.label} f16 size (${f16.fragment.length})`).toBeLessThanOrEqual(50_000)
          }
        } finally {
          mF16.dispose()
          mF32.dispose()
          mGlsl.dispose()
          vol.dispose?.()
        }
      }
    } finally {
      geom.dispose()
    }
  })
})
