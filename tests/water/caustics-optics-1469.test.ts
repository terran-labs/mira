/**
 * #1469: caustics from the water's optics, in two forms chosen by what the device can carry.
 *
 * The bugs this catches:
 *  - a non-finite or negative light value reaching a lit pixel (a black or white hole in the bed);
 *  - the pattern losing its dark troughs or bright folds (back to a faint additive shimmer), or
 *    aliasing far away instead of settling to plain light;
 *  - a low sun overdriving the pattern instead of easing it out;
 *  - the caustic sun path drifting from the bend the deck and ice shade uses (#1085), so shade and
 *    light would part company;
 *  - the traced map taking a sampled texture on a device that has none to spare, which costs a sun
 *    shadow cascade or, at 16 samplers, the whole ground (#772, #1262);
 *  - the traced map adding a sampler anywhere, or reaching a phone or WebGL 2.
 */
import { afterEach, describe, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import { uniform } from 'three/tsl'
import { params } from '../../shared/params'
import type { Game } from '../../src/core/Game'
import type { Terrain } from '../../src/world/Terrain'
import { presetCell, qualityProfile, type QualityLevel } from '../../src/core/quality'
import {
  BASELINE_SAMPLED_TEXTURES, CAUSTIC_MAP_TEXTURES, GROUND_SAMPLED_TEXTURES, MAX_SUN_CASCADES,
  causticMapFits, noteGrantedSampledTextures, sampledTexturesToRequest, sunCascadesWithin,
} from '../../src/core/textureBudget'
import { Underwater } from '../../src/world/water/underwater'
import { causticMapDevice } from '../../src/world/water/causticMap'
import {
  CAUSTIC_LOOP_SECONDS, CAUSTIC_MAP_TILE, CAUSTIC_MAP_WAVES, CAUSTIC_PEAK, CAUSTIC_PIXEL_WAVES, WATER_REFRACTION,
  causticLight, causticPhase, causticSunPath, causticSunShare,
} from '../../src/world/water/causticOptics'
import { snapSeaLevel } from '../../src/world/seaLevel'
import { resetDrawnSea } from '../../src/world/water/drawnSurface'
import { heightFog, weatherFog } from '../../src/world/weather/fog'

const saved = params.snapshot('all')
function grant(limit: number): void {
  noteGrantedSampledTextures({ backend: { isWebGPUBackend: true, device: { limits: { maxSampledTexturesPerShaderStage: limit } } } })
}
afterEach(() => {
  params.applySnapshot(saved)
  grant(BASELINE_SAMPLED_TEXTURES)
  snapSeaLevel()
  resetDrawnSea()
})

describe('#1469 caustic optics', () => {
  it('gives finite light with dark troughs and bright folds, and never a negative', () => {
    let low = Infinity, high = 0, sum = 0, count = 0
    for (const depth of [0.05, 0.4, 1.8, 4, 9, 30, 200]) {
      for (const seconds of [0, 7.3, 63.9]) {
        for (let i = 0; i < 40; i++) for (let j = 0; j < 40; j++) {
          const v = causticLight(i * 0.11 - 900, j * 0.13 + 1700, depth, 0.01, seconds)
          expect(Number.isFinite(v)).toBe(true)
          expect(v).toBeGreaterThanOrEqual(0)
          expect(v).toBeLessThanOrEqual(CAUSTIC_PEAK)
          if (depth === 1.8) { low = Math.min(low, v); high = Math.max(high, v); sum += v; count++ }
        }
      }
    }
    // Light is gathered, not added: some of the bed is darker than plain light, some brighter.
    expect(low).toBeLessThan(1)
    expect(high).toBeGreaterThan(1)
    expect(high).toBeGreaterThan(low * 2)
    expect(Number.isFinite(sum / count)).toBe(true)
  })

  it('settles to plain light when the pixel is far wider than the waves', () => {
    for (let i = 0; i < 50; i++) {
      const v = causticLight(i * 3.7, i * -2.1, 4, 6, 11)
      expect(Math.abs(v - 1)).toBeLessThan(0.05)
    }
  })

  it('returns to its first frame when the loop comes round', () => {
    for (const w of [...CAUSTIC_PIXEL_WAVES, ...CAUSTIC_MAP_WAVES]) {
      const turn = (causticPhase(w, CAUSTIC_LOOP_SECONDS) - causticPhase(w, 0)) / (2 * Math.PI)
      expect(Math.abs(turn - Math.round(turn))).toBeLessThan(1e-9)
      expect(Math.round(turn)).not.toBe(0)
    }
  })

  it('fits every wave of the traced map to its tile, so the tile has no seam', () => {
    for (const w of CAUSTIC_MAP_WAVES) {
      for (const k of [w.kx, w.kz]) {
        const cycles = k * CAUSTIC_MAP_TILE / (2 * Math.PI)
        expect(Math.abs(cycles - Math.round(cycles))).toBeLessThan(1e-9)
      }
      expect(Number.isFinite(w.amp)).toBe(true)
    }
  })

  it('eases the pattern out as the sun goes down and never overdrives it', () => {
    let last = -1
    for (let i = 0; i <= 100; i++) {
      const share = causticSunShare(i / 100, 0.06)
      expect(Number.isFinite(share)).toBe(true)
      expect(share).toBeGreaterThanOrEqual(last)
      expect(share).toBeLessThanOrEqual(1)
      last = share
    }
    expect(causticSunShare(0, 0.06)).toBe(0)
    expect(causticSunShare(-0.3, 0.06)).toBe(0)
    expect(causticSunShare(0.096, 0.06)).toBeLessThan(causticSunShare(0.7, 0.06))
  })

  it('bends the sun at the surface by water\'s index, as the deck and ice shade does (#1085)', () => {
    const out = { x: 0, z: 0, length: 0 }
    for (const [x, y, z] of [[0, 1, 0], [0.6, 0.8, 0], [-0.5, 0.5, 0.7071], [0.9, 0.3, 0.2]]) {
      const n = Math.hypot(x, y, z), sun = { x: x / n, y: y / n, z: z / n }
      causticSunPath(sun, out)
      const wide = Math.min(0.99, Math.hypot(sun.x, sun.z)) * WATER_REFRACTION
      const cosine = Math.sqrt(1 - wide * wide)
      expect(out.length).toBeCloseTo(1 / cosine, 9)
      // Sideways travel per metre of depth is the tangent of the refracted angle.
      expect(Math.hypot(out.x, out.z)).toBeCloseTo(Math.hypot(sun.x, sun.z) * WATER_REFRACTION / cosine, 9)
      expect(Number.isFinite(out.x + out.z + out.length)).toBe(true)
    }
  })
})

describe('#1469 which devices draw the traced map', () => {
  it('needs one texture more than the ground at its richest, and never costs a sun cascade', () => {
    expect(CAUSTIC_MAP_TEXTURES).toBe(1)
    for (let limit = 1; limit <= 48; limit++) {
      expect(causticMapFits(limit)).toBe(limit >= GROUND_SAMPLED_TEXTURES + CAUSTIC_MAP_TEXTURES)
      // The map never fits before all four cascades do.
      if (causticMapFits(limit)) expect(sunCascadesWithin(MAX_SUN_CASCADES, limit)).toBe(MAX_SUN_CASCADES)
    }
  })

  it('asks the adapter for the map\'s texture only when told to, and never for more than it offers', () => {
    expect(sampledTexturesToRequest(48)).toBe(GROUND_SAMPLED_TEXTURES)
    expect(sampledTexturesToRequest(48, false, CAUSTIC_MAP_TEXTURES)).toBe(GROUND_SAMPLED_TEXTURES + CAUSTIC_MAP_TEXTURES)
    // An adapter at the default is asked for nothing, with or without the map.
    expect(sampledTexturesToRequest(16, false, CAUSTIC_MAP_TEXTURES)).toBeUndefined()
    expect(sampledTexturesToRequest(17, false, CAUSTIC_MAP_TEXTURES)).toBe(17)
    expect(sampledTexturesToRequest(48, true, CAUSTIC_MAP_TEXTURES)).toBe(sampledTexturesToRequest(48, true))
    expect(sampledTexturesToRequest(undefined, false, CAUSTIC_MAP_TEXTURES)).toBe(sampledTexturesToRequest(undefined))
  })

  it('is off on WebGL 2, on a phone, and on a device held to 16 or 17 textures', () => {
    qualityProfile.value = 2
    grant(GROUND_SAMPLED_TEXTURES + CAUSTIC_MAP_TEXTURES)
    expect(causticMapDevice(true)).toBe(true)
    expect(causticMapDevice(false)).toBe(false)
    qualityProfile.value = 1
    expect(causticMapDevice(true)).toBe(false)
    qualityProfile.value = 2
    for (const limit of [16, 17]) { grant(limit); expect(causticMapDevice(true)).toBe(false) }
  })

  it('is asked for by desktop High and above only, and by no phone level', () => {
    const desktop = [0, 1, 2, 3, 4, 5].map(l => presetCell('water.causticMap', l as QualityLevel, 'desktop'))
    const mobile = [0, 1, 2, 3, 4, 5].map(l => presetCell('water.causticMap', l as QualityLevel, 'mobile'))
    expect(desktop).toEqual([0, 0, 0, 1, 1, 1])
    expect(mobile).toEqual([0, 0, 0, 0, 0, 0])
    // Minimal draws no caustics at all.
    expect(presetCell('water.caustics', 0, 'desktop')).toBe(0)
    expect(presetCell('water.caustics', 0, 'mobile')).toBe(0)
  })
})

describe('#1469 what the lit shaders bind', () => {
  const build = (Builder: typeof THREE.WGSLNodeBuilder | typeof THREE.GLSLNodeBuilder, f16: boolean) => {
    const renderer = new THREE.WebGPURenderer({ canvas: {} as HTMLCanvasElement })
    Object.assign(renderer, { _bindings: undefined })
    Object.assign(renderer.backend, { renderer })
    renderer.hasFeature = (name: string) => f16 && name === 'shader-f16'
    ;(renderer as unknown as { hasCompatibility: () => boolean }).hasCompatibility = () => false
    const scene = new THREE.Scene(), camera = new THREE.PerspectiveCamera(), sky = new THREE.HemisphereLight()
    const haze = heightFog(uniform(new THREE.Color(0x6ea0cc)), uniform(0.0002))
    scene.fogNode = weatherFog(haze)
    const terrain = { size: 2048, heightAt: () => -20, liquidKindAt: () => 'water' as const, liquidHeightAt: () => 0 } as unknown as Terrain
    const underwater = new Underwater({ scene, camera } as unknown as Game, terrain)
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshStandardNodeMaterial({ color: 0x336699 }))
    scene.add(mesh, sky)
    try {
      const b = new Builder(mesh, renderer) as unknown as {
        scene: THREE.Scene; camera: THREE.Camera; lightsNode: THREE.LightsNode; fogNode: unknown
        build(): void; fragmentShader: string
      }
      b.scene = scene; b.camera = camera; b.lightsNode = new THREE.LightsNode().setLights([sky]); b.fogNode = scene.fogNode
      b.build()
      return b.fragmentShader
    } finally {
      scene.remove(mesh)
      mesh.geometry.dispose()
      mesh.material.dispose()
      underwater.dispose()
    }
  }
  const textures = (wgsl: string) => [...wgsl.matchAll(/\bvar\s+\w+\s*:\s*(texture_[\w<>, ]+)/g)].length
  const samplers = (wgsl: string) => [...wgsl.matchAll(/\bvar\s+\w+\s*:\s*(sampler(?:_comparison)?)\b/g)].length

  it('adds one texture and no sampler where the map fits, and nothing at all where it does not', () => {
    qualityProfile.value = 2
    grant(BASELINE_SAMPLED_TEXTURES)
    const lean = [build(THREE.WGSLNodeBuilder, false), build(THREE.WGSLNodeBuilder, true)]
    grant(GROUND_SAMPLED_TEXTURES + CAUSTIC_MAP_TEXTURES)
    const rich = [build(THREE.WGSLNodeBuilder, false), build(THREE.WGSLNodeBuilder, true)]
    for (let i = 0; i < 2; i++) {
      expect(lean[i]).toContain('causticPatternWaves')
      // The richer shader keeps the per-pixel form beside the map: a change of level is a uniform.
      expect(rich[i]).toContain('causticPatternWaves')
      expect(rich[i]).toContain('textureLoad')
      expect(textures(rich[i]) - textures(lean[i])).toBe(CAUSTIC_MAP_TEXTURES)
      expect(samplers(rich[i])).toBe(samplers(lean[i]))
    }
  })

  it('never reads the map on a phone, whatever the device granted', () => {
    qualityProfile.value = 1
    grant(48)
    const phone = build(THREE.WGSLNodeBuilder, true)
    grant(BASELINE_SAMPLED_TEXTURES)
    const held = build(THREE.WGSLNodeBuilder, true)
    expect(textures(phone)).toBe(textures(held))
    expect(samplers(phone)).toBe(samplers(held))
    expect(phone).toContain('causticPatternWaves')
  })

  it('builds for WebGL 2 with the per-pixel form', () => {
    qualityProfile.value = 2
    grant(BASELINE_SAMPLED_TEXTURES)
    const glsl = build(THREE.GLSLNodeBuilder, false)
    expect(glsl).toContain('causticPatternWaves')
  })
})
