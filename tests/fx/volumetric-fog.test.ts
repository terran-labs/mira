/**
 * Volumetric fog (issue 328), what must stay true: a level below Cinematic never builds or
 * draws it, production ships it off, its numbers stay finite and bounded whatever a slider or
 * a broken input gives it, and without shadow maps, at night or in a liquid it falls back to
 * nothing drawn, never to a wrong picture.
 */
import { describe, expect, it, vi } from 'vitest'
import * as THREE from 'three/webgpu'
import { applyChannelDefaults, type Param, type ParamValue } from '../../shared/params'
import { LEVELS, presetFor, type QualityLevel } from '../../src/core/quality'
import { PostChain, type PostGraphPreset } from '../../src/fx/post/PostChain'
import * as P from '../../src/fx/post/params'
import {
  FOG_ALTITUDE_FLOOR, FOG_CASCADE_SLOTS, fogDensityAt, henyeyGreenstein, usableCascades, volumetricFogAmount, volumetricFogSpec,
} from '../../src/fx/post/volumetricFog'
import { sampleShadeGround, sweepTerrainShade } from '../../src/world/weather/terrainShade'

const levels = LEVELS.map((_, i) => i as QualityLevel)

describe('volumetric fog quality placement', () => {
  it('gives march steps to Cinematic and Ultra only', () => {
    expect(levels.map(level => presetFor(level)['post.volumetricFogSteps'])).toEqual([0, 0, 0, 0, 12, 16])
  })
  it('ships off in production at every level and on in beta only where a level has steps', () => {
    const strengths = () => levels.map(level => presetFor(level)['post.volumetricFog'])
    expect(P.postVolumetricFog.def.default).toBe(0)
    expect(strengths()).toEqual([0, 0, 0, 0, 0, 0])
    try {
      applyChannelDefaults('beta')
      expect(strengths()).toEqual([0, 0, 0, 0, 1, 1])
    } finally {
      applyChannelDefaults('production')
    }
    expect(strengths()).toEqual([0, 0, 0, 0, 0, 0])
  })
  it('is off unless both the switch and the level steps are on, whatever the inputs', () => {
    expect(volumetricFogSpec(1, 0, 0.3).steps).toBe(0)
    expect(volumetricFogSpec(0, 16, 0.3).steps).toBe(0)
    expect(volumetricFogSpec(1, Number.NaN, 0.3).steps).toBe(0)
    expect(volumetricFogSpec(Number.NaN, 12, 0.3).steps).toBe(0)
    expect(volumetricFogSpec(1, 12, 0.3)).toEqual({ steps: 12, scale: 0.3 })
    // A hand-set value never leaves the range the pass was built for.
    expect(volumetricFogSpec(1, 400, 5)).toEqual({ steps: 24, scale: 0.35 })
    expect(volumetricFogSpec(2, 2, Number.NaN)).toEqual({ steps: 8, scale: 0.3 })
  })
  it('builds the same post graph as fog off where the level has no steps, and its own where it has', () => {
    const draw = vi.spyOn(THREE.RenderPipeline.prototype, 'render').mockImplementation(() => {})
    const patched = [
      [P.postOn, true], [P.postBloom, 0], [P.postShafts, 0], [P.postFlare, 0], [P.postAO, 0], [P.postGI, 0],
      [P.postContact, 0], [P.postClouds, 0], [P.postDebug, 0], [P.postMotionBlur, 0], [P.postHeat, 0], [P.postTemporal, false],
    ] as const
    const original = patched.map(([param]) => param.value)
    const renderer = {
      toneMapping: THREE.ACESFilmicToneMapping, outputColorSpace: THREE.SRGBColorSpace, toneMappingExposure: 1,
      shadowMap: { enabled: true }, getDrawingBufferSize: (size: THREE.Vector2) => size.set(800, 450),
    } as unknown as THREE.WebGPURenderer
    const chain = new PostChain({ quality: { postTier: 'full', getQualityState: () => ({ level: 4 }) } }, { sunDirection: new THREE.Vector3(0, 1, -1).normalize() })
    const preset = (level: QualityLevel, values: Record<string, number>): PostGraphPreset => ({ level, tier: level > 3 ? 'full' : 'lite', value: id => values[id] })
    try {
      for (const [param, value] of patched) (param as Param<ParamValue>).value = value
      chain.render(renderer, new THREE.Scene(), new THREE.PerspectiveCamera())
      const high = (fog: number) => chain.coveredVariantKey(preset(3, { 'post.volumetricFog': fog, 'post.volumetricFogSteps': 0 }))
      const cinematic = (fog: number) => chain.coveredVariantKey(preset(4, { 'post.volumetricFog': fog, 'post.volumetricFogSteps': 12, 'post.volumetricFogScale': 0.3 }))
      expect(high(1)).toBe(high(0))
      expect(cinematic(1)).not.toBe(cinematic(0))
      expect(cinematic(1)).not.toBe(chain.coveredVariantKey(preset(5, { 'post.volumetricFog': 1, 'post.volumetricFogSteps': 16, 'post.volumetricFogScale': 0.35 })))
      // The graph itself builds, with no sun in the scene and no shadow maps.
      const builds = chain.builds
      ;(P.postVolumetricFog as Param<number>).value = 1
      chain.render(renderer, new THREE.Scene(), new THREE.PerspectiveCamera())
      expect(chain.builds).toBe(builds + 1)
    } finally {
      chain.dispose()
      draw.mockRestore()
      ;(P.postVolumetricFog as Param<number>).value = P.postVolumetricFog.def.default
      patched.forEach(([param], i) => { (param as Param<ParamValue>).value = original[i] })
    }
  })
})

describe('volumetric fog scattering', () => {
  it('keeps the phase finite and non-negative for any angle and any g', () => {
    for (const g of [-5, -0.95, -0.4, 0, 0.3, 0.6, 0.9, 0.95, 1, 7, Number.MAX_VALUE]) {
      for (const cosine of [-3, -1, -0.5, 0, 0.5, 0.999, 1, 3]) {
        const phase = henyeyGreenstein(cosine, g)
        expect(Number.isFinite(phase), `g ${g} cos ${cosine}`).toBe(true)
        expect(phase).toBeGreaterThanOrEqual(0)
      }
    }
  })
  it('scatters no more light than arrives: the phase integrates to 1 over the sphere', () => {
    const g = P.postVolumetricFogAnisotropy
    for (const value of [g.def.min!, g.def.default, g.def.max!]) {
      let sum = 0
      const n = 20000
      for (let i = 0; i < n; i++) sum += henyeyGreenstein(-1 + (2 * (i + 0.5)) / n, value) * (2 / n) * 2 * Math.PI
      expect(sum).toBeCloseTo(1, 2)
    }
  })
  it('thins with height, never grows below the sea and never exceeds its sea-level density', () => {
    const density = P.postVolumetricFogDensity.def.max!
    let last = Infinity
    for (const above of [-500, -1, 0, 1, 40, 400, 4000, 1e9]) {
      for (const falloff of [0, P.postVolumetricFogHeight.def.min!, P.postVolumetricFogHeight.def.max!]) {
        const sigma = fogDensityAt(above, density, falloff)
        expect(Number.isFinite(sigma)).toBe(true)
        expect(sigma).toBeGreaterThanOrEqual(density * FOG_ALTITUDE_FLOOR - 1e-12)
        expect(sigma).toBeLessThanOrEqual(density)
      }
      const here = fogDensityAt(above, density, 80)
      expect(here).toBeLessThanOrEqual(last)
      last = here
    }
    expect(fogDensityAt(100, -1, 80)).toBe(0)
  })
})

describe('volumetric fog fallbacks', () => {
  it('shows nothing with the lens in a liquid and never returns a non-finite amount', () => {
    expect(volumetricFogAmount(1, 1, 0)).toBe(1)
    expect(volumetricFogAmount(1, 1, 1)).toBe(0)
    expect(volumetricFogAmount(1, 1, 7)).toBe(0)
    expect(volumetricFogAmount(1, 0, 0)).toBe(0)
    for (const bad of [Number.NaN, Infinity, -Infinity]) {
      for (const amount of [volumetricFogAmount(bad, 1, 0), volumetricFogAmount(1, bad, 0), volumetricFogAmount(1, 1, bad)]) {
        expect(Number.isFinite(amount)).toBe(true)
        expect(amount).toBeGreaterThanOrEqual(0)
        expect(amount).toBeLessThanOrEqual(1)
      }
    }
  })

  const cascade = (size: number) => ({ shadow: { matrix: new THREE.Matrix4(), bias: -0.00002, map: { depthTexture: { image: { width: size, height: size } } } } })
  const sun = (node: unknown, castShadow = true) => ({ castShadow, shadow: { shadowNode: node } }) as unknown as THREE.DirectionalLight

  it('reads no cascades with shadows off, no light, a sleeping node or maps not yet made', () => {
    const lights = [cascade(2048), cascade(2048), cascade(2048)]
    expect(usableCascades(sun({ enabled: { value: true }, lights }), true)).toHaveLength(3)
    // ?shadows=0 and levels without shadows: Environment sleeps the node and shrinks its maps to 1x1.
    expect(usableCascades(sun({ enabled: { value: false }, lights }), true)).toEqual([])
    expect(usableCascades(sun({ enabled: { value: true }, lights: [cascade(1), cascade(1)] }), true)).toEqual([])
    expect(usableCascades(sun({ enabled: { value: true }, lights }), false)).toEqual([])
    expect(usableCascades(sun({ enabled: { value: true }, lights }, false), true)).toEqual([])
    expect(usableCascades(null, true)).toEqual([])
    // Before the shadow node's first setup it has no cascade lights, and a cascade may have no map.
    expect(usableCascades(sun({ enabled: { value: true } }), true)).toEqual([])
    expect(usableCascades(sun(undefined), true)).toEqual([])
    expect(usableCascades(sun({ lights: [{ shadow: { matrix: new THREE.Matrix4(), bias: 0, map: null } }] }), true)).toEqual([])
  })
  it('uses cascades in order up to its slots, stopping at the first one missing', () => {
    const gap = { enabled: { value: true }, lights: [cascade(2048), cascade(1), cascade(2048)] }
    expect(usableCascades(sun(gap), true)).toHaveLength(1)
    const many = { enabled: { value: true }, lights: Array.from({ length: 7 }, () => cascade(1024)) }
    expect(usableCascades(sun(many), true)).toHaveLength(FOG_CASCADE_SLOTS)
  })
})

describe('terrain shade', () => {
  // A flat plain with one 100 m wall across it at x = 0: its shadow is known exactly.
  const cells = 64, size = 640, cell = size / cells
  const wall = new Float32Array(cells * cells)
  for (let j = 0; j < cells; j++) wall[j * cells + cells / 2] = 100
  const at = (shade: Float32Array, i: number, j = 5) => shade[j * cells + i]

  it('throws the shadow away from the light, falling by the light\'s pitch, and leaves the lit side alone', () => {
    // Light toward +x at a pitch of 1 in 2: the shadow lies toward -x and loses 5 m a cell.
    const shade = sweepTerrainShade(wall, cells, size, { x: 2, y: 1, z: 0 })
    expect(at(shade, cells / 2)).toBe(100)
    expect(at(shade, cells / 2 - 1)).toBeCloseTo(100 - cell * 0.5, 3)
    expect(at(shade, cells / 2 - 10)).toBeCloseTo(100 - 10 * cell * 0.5, 3)
    expect(at(shade, cells / 2 - 21)).toBe(0)
    for (let i = cells / 2 + 1; i < cells; i++) expect(at(shade, i)).toBe(0)
    // The same wall lit from the other side shades the other side.
    const other = sweepTerrainShade(wall, cells, size, { x: -2, y: 1, z: 0 })
    expect(at(other, cells / 2 + 10)).toBeCloseTo(100 - 10 * cell * 0.5, 3)
    expect(at(other, cells / 2 - 1)).toBe(0)
  })
  it('never puts the shadow under the ground, and stays finite for any light', () => {
    const rough = new Float32Array(cells * cells)
    for (let i = 0; i < rough.length; i++) rough[i] = 40 * Math.sin(i * 0.37) + 25 * Math.cos(i * 0.011)
    const lights = [
      { x: 1, y: 0.02, z: 0.3 }, { x: -0.2, y: 0.5, z: -1 }, { x: 0, y: 1, z: 0 }, { x: 1, y: 0, z: 0 }, { x: 1, y: -0.4, z: 1 },
      { x: 0, y: 0, z: 0 }, { x: Number.NaN, y: 1, z: 0 }, { x: 1, y: Infinity, z: 0 }, { x: 0.7, y: 0.001, z: -0.7 },
    ]
    for (const light of lights) for (const invRadius of [0, 1 / 770, Number.NaN]) {
      const shade = sweepTerrainShade(rough, cells, size, light, invRadius)
      for (let i = 0; i < shade.length; i++) {
        if (!Number.isFinite(shade[i]) || shade[i] < rough[i]) throw new Error(`cell ${i} light ${JSON.stringify(light)}: ${shade[i]} under ${rough[i]}`)
      }
    }
    // A light overhead, at the horizon or below it shades nothing.
    expect(sweepTerrainShade(wall, cells, size, { x: 0, y: 1, z: 0 })).toEqual(wall)
    expect(sweepTerrainShade(wall, cells, size, { x: 1, y: -0.2, z: 0 })).toEqual(wall)
  })
  it('ends a grazing shadow where the planet curves away, short of wrapping round the tile', () => {
    const grazing = { x: 1, y: 0.01, z: 0 }
    const flat = sweepTerrainShade(wall, cells, size, grazing)
    const round = sweepTerrainShade(wall, cells, size, grazing, 1 / 770)
    // On a flat world this light's shadow crosses the whole tile; on the planet it is gone by
    // sqrt(2 R h) = 392 m from the wall.
    expect(at(flat, cells / 2 + 4)).toBeGreaterThan(50)
    expect(at(round, cells / 2 - 20)).toBeGreaterThan(0)
    expect(at(round, cells / 2 + 4)).toBe(0)
    for (let i = 0; i < round.length; i++) expect(round[i]).toBeLessThanOrEqual(flat[i] + 1e-3)
  })
  it('samples the ground at cell centres and reads a broken height as sea level', () => {
    const ground = sampleShadeGround({ size: 80, heightAt: (x, z) => (x > 0 && z > 0 ? Number.NaN : x + z) }, 4)
    expect(ground[0]).toBe(-60)
    expect(ground[1]).toBe(-40)
    expect(ground[15]).toBe(0)
  })
})
