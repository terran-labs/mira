import { afterEach, describe, expect, it } from 'vitest'
import * as T from 'three/webgpu'
import { params, sandGusts } from '../../shared/params'
import { flashSwitches, readFlashSwitches } from '../../src/core/flashSwitches'
import { presetFor } from '../../src/core/quality'
import {
  DESERT_RIPPLE_FREQ, DESERT_WIND, LOOK_DESERT_SAND, RIPPLE_FOOTPRINT_HI, RIPPLE_FOOTPRINT_LO,
  SAND_CRUST_ROUGHNESS, SAND_POWDER_ROUGHNESS, SAND_ROUGHNESS_MAX, SAND_ROUGHNESS_MIN,
  aeolianRippleConfidence, aeolianWaveCrest, aeolianWaveSlope, sandCraftEnabled, sandPowderCrustRoughness, sandWindExposure,
} from '../../src/world/terrain/aeolianSand'
import { LOOK_GLACIAL } from '../../src/world/terrain/glacialFields'
import { LOOK_MARS } from '../../src/world/terrain/marsRegolith'
import { LOOK_ALPINE } from '../../src/world/terrain/settings'
import { waterSortOf } from '../../src/world/water/acrossSurface'
import {
  SAND_GUST_COUNTS, SAND_HEIGHT_RES, SandGusts, sandGustBiome, sandGustInstanceCount,
} from '../../src/world/weather/SandGusts'
import { validateShaderMesh, wgslReservedKeywordErrors, wgslSyntaxErrors } from '../lib/shaderScope'

const savedSandGusts = sandGusts.value
const savedSandCraft0 = flashSwitches.sandCraft0

afterEach(() => {
  params.set(sandGusts.def.id, savedSandGusts)
  flashSwitches.sandCraft0 = savedSandCraft0
})

function compileGustWgsl(mesh: T.Mesh, f16 = false) {
  const renderer = new T.WebGPURenderer({ canvas: {} as HTMLCanvasElement })
  Object.assign(renderer, { _bindings: undefined })
  Object.assign(renderer.backend, { renderer })
  renderer.hasFeature = (name: string) => f16 && name === 'shader-f16'
  const scene = new T.Scene()
  const camera = new T.PerspectiveCamera(60, 16 / 9, 0.1, 1000)
  scene.add(mesh)
  try {
    const b = new T.WGSLNodeBuilder(mesh, renderer) as unknown as {
      scene: T.Scene
      camera: T.Camera
      build(): void
      vertexShader: string
      fragmentShader: string
      bindings: { fragment: Record<string, { isSampler?: boolean; isSampledTexture?: boolean }[]> }
    }
    b.scene = scene
    b.camera = camera
    b.build()
    const fragBindings = Object.values(b.bindings.fragment).flat()
    const fragSamplers = fragBindings.filter(x => x.isSampler && !x.isSampledTexture)
    const fragTextures = fragBindings.filter(x => x.isSampledTexture)
    return {
      vs: b.vertexShader,
      fs: b.fragmentShader,
      fragSamplers: fragSamplers.length,
      fragTextures: fragTextures.length,
    }
  } finally {
    scene.remove(mesh)
  }
}

describe('Aeolian sand ripples and powder vs crust roughness craft (#1430)', () => {
  it('filters ripples strictly across the 0.42..1.36 pixel-footprint Nyquist band', () => {
    expect(aeolianRippleConfidence(0, DESERT_RIPPLE_FREQ)).toBe(1)
    expect(aeolianRippleConfidence(RIPPLE_FOOTPRINT_LO / DESERT_RIPPLE_FREQ, DESERT_RIPPLE_FREQ)).toBeCloseTo(1, 5)
    const mid = aeolianRippleConfidence(0.85 / DESERT_RIPPLE_FREQ, DESERT_RIPPLE_FREQ)
    expect(mid).toBeGreaterThan(0.1)
    expect(mid).toBeLessThan(0.9)
    expect(aeolianRippleConfidence(RIPPLE_FOOTPRINT_HI / DESERT_RIPPLE_FREQ, DESERT_RIPPLE_FREQ)).toBe(0)
    expect(aeolianRippleConfidence(5, DESERT_RIPPLE_FREQ)).toBe(0)
    expect(aeolianRippleConfidence(Number.NaN, DESERT_RIPPLE_FREQ)).toBe(0)
    expect(aeolianRippleConfidence(-1, DESERT_RIPPLE_FREQ)).toBe(0)
  })

  it('produces smooth bounded asymmetric aeolian crests and exact analytical slopes across all phases', () => {
    let maxPosSlope = 0
    let minNegSlope = 0
    const eps = 1e-4
    for (let i = 0; i < 64; i++) {
      const phase = (i / 64) * Math.PI * 2
      const c = aeolianWaveCrest(phase)
      const s = aeolianWaveSlope(phase)
      const fd = (aeolianWaveCrest(phase + eps) - aeolianWaveCrest(phase - eps)) / (2 * eps)
      expect(Number.isFinite(c)).toBe(true)
      expect(Number.isFinite(s)).toBe(true)
      expect(c).toBeGreaterThanOrEqual(0)
      expect(c).toBeLessThanOrEqual(1)
      expect(s).toBeCloseTo(fd, 3)
      if (s > maxPosSlope) maxPosSlope = s
      if (s < minNegSlope) minNegSlope = s
    }
    // Leeward slip-face is steeper than the windward climb.
    expect(Math.abs(minNegSlope)).toBeGreaterThan(maxPosSlope * 1.4)
    expect(aeolianWaveCrest(Number.NaN)).toBe(0.5)
    expect(aeolianWaveSlope(Number.NaN)).toBe(0)
  })

  it('splits sheltered matte powder troughs from wind-scoured ripple crests above #1322 matte floor', () => {
    const leeward = sandWindExposure(-DESERT_WIND[0] * 0.5, -DESERT_WIND[1] * 0.5, 0.5, -0.3, -0.2)
    const windward = sandWindExposure(DESERT_WIND[0] * 0.5, DESERT_WIND[1] * 0.5, -0.5, 0.3, 0.2)
    expect(windward).toBeGreaterThan(leeward + 0.5)

    const troughRough = sandPowderCrustRoughness(leeward, -0.3)
    const crestRough = sandPowderCrustRoughness(windward, 0.4)
    expect(troughRough).toBeGreaterThan(crestRough + 0.12)
    expect(troughRough).toBeLessThanOrEqual(SAND_ROUGHNESS_MAX)
    expect(crestRough).toBeGreaterThanOrEqual(SAND_ROUGHNESS_MIN)
    // Strictly above matteDielectricSpecular's 0.72 cutoff so twilight slopes never take silver sheen (#1322).
    expect(SAND_ROUGHNESS_MIN).toBeGreaterThan(0.72)
    expect(SAND_POWDER_ROUGHNESS).toBeGreaterThan(SAND_CRUST_ROUGHNESS)
  })

  it('honours ?sandCraft=0 diagnostic fallback cleanly', () => {
    expect(readFlashSwitches('').sandCraft0).toBe(false)
    expect(readFlashSwitches('?sandCraft=0').sandCraft0).toBe(true)
    flashSwitches.sandCraft0 = false
    expect(sandCraftEnabled()).toBe(true)
    flashSwitches.sandCraft0 = true
    expect(sandCraftEnabled()).toBe(false)
    expect(sandGustInstanceCount(2, true)).toBe(0)
  })
})

describe('Bufferless instanceIndex wind-transport SandGusts (#1430)', () => {
  it('activates only on Desert and Mars and never duplicates Glacial or Alpine snow streams', () => {
    expect(sandGustBiome(LOOK_DESERT_SAND)).toBe('desert')
    expect(sandGustBiome(LOOK_MARS)).toBe('mars')
    expect(sandGustBiome(LOOK_GLACIAL)).toBeNull()
    expect(sandGustBiome(LOOK_ALPINE)).toBeNull()
    for (const other of [0, 3, 5, 6, 7, 8]) {
      expect(sandGustBiome(other)).toBeNull()
    }
  })

  it('gates Desktop and Mobile preset tiers cleanly with zero cost on Mobile Medium', () => {
    // Desktop: off at Minimal/Low, light (1) at Medium, full (2) at High..Ultra.
    expect(presetFor(0, 'desktop')['weather.sandGusts']).toBe(0)
    expect(presetFor(1, 'desktop')['weather.sandGusts']).toBe(0)
    expect(presetFor(2, 'desktop')['weather.sandGusts']).toBe(1)
    expect(presetFor(3, 'desktop')['weather.sandGusts']).toBe(2)
    expect(presetFor(5, 'desktop')['weather.sandGusts']).toBe(2)
    // Mobile: strictly 0 at Minimal..Medium, light (1) at High/Cinematic, full (2) at Ultra.
    expect(presetFor(0, 'mobile')['weather.sandGusts']).toBe(0)
    expect(presetFor(1, 'mobile')['weather.sandGusts']).toBe(0)
    expect(presetFor(2, 'mobile')['weather.sandGusts']).toBe(0)
    expect(presetFor(3, 'mobile')['weather.sandGusts']).toBe(1)
    expect(presetFor(5, 'mobile')['weather.sandGusts']).toBe(2)
  })

  it('uses bufferless instancing with zero per-frame JS buffer uploads, only shared depth in the fragment shader, and clean lifecycle', () => {
    const scene = new T.Scene()
    const camera = new T.PerspectiveCamera(60, 16 / 9, 0.1, 1000)
    camera.position.set(10, 14, 10)
    let look = LOOK_GLACIAL
    const ground = {
      size: 512,
      heightAt: (x: number, z: number) => 10 + Math.sin(x * 0.03) * 2 + Math.cos(z * 0.03) * 2,
      liquidHeightAt: () => -50,
      lookIndex: () => look,
    }
    const sky = {
      sunColor: new T.Color(1, 0.94, 0.82),
      lightDirection: new T.Vector3(0.4, 0.8, 0.4).normalize(),
      horizonColor: new T.Color(0.85, 0.78, 0.65),
    }

    params.set(sandGusts.def.id, 2)
    flashSwitches.sandCraft0 = false
    const gusts = new SandGusts({ scene, camera }, ground, sky)
    try {
      // Water transparency sort registration (#736) and shared atmosphere fog.
      expect(waterSortOf(gusts.mesh)).toBe('tracked')
      expect(gusts.mesh.material.fog).toBe(true)

      // Bufferless geometry: ONLY static quad position + uv, ZERO per-instance vertex buffers.
      const attrs = Object.entries(gusts.mesh.geometry.attributes)
      expect(attrs.map(([k]) => k).sort()).toEqual(['position', 'uv'])
      for (const [, attr] of attrs) {
        expect(attr instanceof T.InstancedBufferAttribute).toBe(false)
      }

      // Inactive on Glacial: 0 B heightfield VRAM, hidden, 0 instances.
      gusts.update(0.016)
      expect(gusts.mesh.visible).toBe(false)
      expect(gusts.heightBytes).toBe(0)
      expect(gusts.mesh.geometry.instanceCount).toBe(0)

      // Active on Desert: lazily allocates 256x256 R32F heightfield once, zero per-frame buffer uploads.
      look = LOOK_DESERT_SAND
      gusts.update(0.016)
      expect(gusts.mesh.visible).toBe(true)
      expect(gusts.heightBytes).toBe(SAND_HEIGHT_RES * SAND_HEIGHT_RES * 4)
      expect(gusts.mesh.geometry.instanceCount).toBeGreaterThan(0)
      expect(gusts.mesh.geometry.instanceCount).toBeLessThanOrEqual(SAND_GUST_COUNTS.full)

      const posAttr = gusts.mesh.geometry.getAttribute('position') as T.BufferAttribute
      const uvAttr = gusts.mesh.geometry.getAttribute('uv') as T.BufferAttribute
      const idxAttr = gusts.mesh.geometry.index as T.BufferAttribute
      const posVer = posAttr.version
      const uvVer = uvAttr.version
      const idxVer = idxAttr.version
      for (let f = 0; f < 30; f++) {
        camera.position.x += 0.4
        gusts.update(0.016)
      }
      expect(posAttr.version).toBe(posVer)
      expect(uvAttr.version).toBe(uvVer)
      expect(idxAttr.version).toBe(idxVer)

      // The only fragment texture is the shared opaque depth for soft intersections.
      expect(validateShaderMesh(gusts.mesh)).toEqual([])
      for (const f16 of [false, true]) {
        const built = compileGustWgsl(gusts.mesh, f16)
        expect(built.fragTextures).toBe(1)
        expect(built.fs).toContain('texture_depth_2d')
        expect(built.fragSamplers).toBeLessThanOrEqual(1)
        expect(built.vs).toContain('instance_index')
        expect(wgslSyntaxErrors(built.vs, 'vertex')).toEqual([])
        expect(wgslSyntaxErrors(built.fs, 'fragment')).toEqual([])
        expect(wgslReservedKeywordErrors(built.vs, 'vertex')).toEqual([])
        expect(wgslReservedKeywordErrors(built.fs, 'fragment')).toEqual([])
      }

      // Leaving Desert for Alpine releases heightfield VRAM cleanly back to 0 B.
      look = LOOK_ALPINE
      gusts.update(0.016)
      expect(gusts.mesh.visible).toBe(false)
      expect(gusts.heightBytes).toBe(0)

      // Works on Mars as well.
      look = LOOK_MARS
      params.set(sandGusts.def.id, 1)
      gusts.update(0.016)
      expect(gusts.mesh.visible).toBe(true)
      expect(gusts.mesh.geometry.instanceCount).toBeGreaterThan(0)
      expect(gusts.mesh.geometry.instanceCount).toBeLessThanOrEqual(SAND_GUST_COUNTS.light)

      // ?sandCraft=0 immediately hides gusts and frees VRAM.
      flashSwitches.sandCraft0 = true
      gusts.update(0.016)
      expect(gusts.mesh.visible).toBe(false)
      expect(gusts.heightBytes).toBe(0)
    } finally {
      gusts.dispose()
    }
    expect(waterSortOf(gusts.mesh)).toBeNull()
    expect(gusts.heightBytes).toBe(0)
  })
})
