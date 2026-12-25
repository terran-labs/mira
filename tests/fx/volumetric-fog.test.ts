/**
 * Volumetric fog and land shadows (issues 328 and 357), what must stay true: a level below
 * Cinematic never builds or draws the fog, Minimal and Low never read the land shadow,
 * production ships the land shadow off, their numbers stay finite and bounded whatever a slider, a look or
 * a broken input gives them, lit ground never shades itself, and without shadow maps, at night
 * or in a liquid the fog falls back to nothing drawn, never to a wrong picture.
 */
import { describe, expect, it, vi } from 'vitest'
import * as THREE from 'three/webgpu'
import { applyChannelDefaults, type Param, type ParamValue } from '../../shared/params'
import { LEVELS, presetFor, type QualityLevel } from '../../src/core/quality'
import { PostChain, type PostGraphPreset } from '../../src/fx/post/PostChain'
import * as P from '../../src/fx/post/params'
import {
  FOG_ALTITUDE_FLOOR, FOG_BEAM_KNEE, FOG_CASCADE_SLOTS, FOG_PHASE_CAP, FOG_SHADE_MOST, beamShare, fogDensityAt, henyeyGreenstein, marchShare, usableCascades,
  fogSunShaftShare, volumetricFogAmount, volumetricFogSpec,
} from '../../src/fx/post/volumetricFog'
import { DIM_FROM } from '../../src/world/sky/dimLight'
import { SHAFT_LOOKS, shaftLook } from '../../src/world/weather/shaftLooks'
import {
  LAND_EDGE_REACH, LAND_SHADOW_MOST, blurShade, landEdgeSpan, createTerrainShade, landShadow, landShadowAmount, landShadowSky, landShadowSkyShare, landShadowSoftHeight, landShadowSoftness, landShadowStrength,
  landSunlightAt, sampleShadeGround, sweepTerrainShade,
} from '../../src/world/weather/terrainShade'

const levels = LEVELS.map((_, i) => i as QualityLevel)

it('keeps moonlit mist without projecting daytime sun shafts across a night sky', () => {
  const moonY = 0.48
  expect(fogSunShaftShare(-0.756, moonY)).toBe(0)
  expect(fogSunShaftShare(-0.1, moonY)).toBeGreaterThan(0)
  expect(fogSunShaftShare(-0.1, moonY)).toBeLessThan(1)
  expect(fogSunShaftShare(0.5, 0.5)).toBe(1)
  expect(fogSunShaftShare(0.5, -0.1)).toBe(0)
  expect(volumetricFogAmount(1, 1, 0)).toBe(1)
})

describe('volumetric fog quality placement', () => {
  it('gives march steps to Cinematic and Ultra only', () => {
    expect(levels.map(level => presetFor(level)['post.volumetricFogSteps'])).toEqual([0, 0, 0, 0, 12, 16])
  })
  it('enables fog only where the level has march steps', () => {
    const strength = P.postVolumetricFog.def.default
    expect(strength).toBeGreaterThan(0)
    expect(levels.map(level => presetFor(level)['post.volumetricFog'])).toEqual([0, 0, 0, 0, strength, strength])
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
      [P.postVolumetricFog, 0], [P.postFroxelFog, 0], [P.postFroxelSun, 0], [P.postOn, true], [P.postBloom, 0], [P.postShafts, 0], [P.postFlare, 0], [P.postAO, 0], [P.postGI, 0],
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

describe('sun shaft looks and march', () => {
  it('covers the whole sight line with steps that never go backwards, however they are gathered', () => {
    for (const near of [Number.NaN, -4, 1, 1.7, 3, 99]) for (const steps of [8, 12, 16, 24]) {
      expect(marchShare(0, steps, near)).toBe(0)
      expect(marchShare(steps, steps, near)).toBe(1)
      for (let i = 1; i <= steps; i++) expect(marchShare(i, steps, near)).toBeGreaterThan(marchShare(i - 1, steps, near))
    }
    // Gathered steps put more of them near the camera than even ones do.
    expect(marchShare(4, 12, P.postVolumetricFogNear.def.default)).toBeLessThan(marchShare(4, 12, 1))
  })
  it('never glows more than the sunlit air gives, and keeps an open sky\'s share whatever it is handed', () => {
    for (const open of [Number.NaN, -1, 0, 0.16, 1, 5]) {
      let last = -Infinity
      for (const shadowed of [Number.NaN, -1, 0, 0.05, FOG_BEAM_KNEE, 0.7, 1, 9]) {
        const share = beamShare(shadowed, open)
        expect(share).toBeGreaterThanOrEqual(0)
        expect(share).toBeLessThanOrEqual(1)
        if (Number.isFinite(shadowed)) { expect(share).toBeGreaterThanOrEqual(last); last = share }
      }
      expect(beamShare(1, open)).toBe(1)
    }
    expect(beamShare(0, 0.4)).toBeCloseTo(0.4, 9)
  })
  it('offers three looks and the plain sliders, each within what the pass is capped at', () => {
    expect(SHAFT_LOOKS).toHaveLength(4)
    expect(P.postVolumetricFogLook.def.max).toBe(SHAFT_LOOKS.length - 1)
    for (const look of SHAFT_LOOKS) {
      expect(look.open).toBeGreaterThan(0)
      expect(look.rays).toBeGreaterThanOrEqual(0)
      expect(look.rays).toBeLessThanOrEqual(1)
      expect(look.open).toBeLessThanOrEqual(1)
      for (const value of [look.glow, look.forward, look.phaseCap, look.open, look.mist, look.trough, look.troughMost, look.fill, look.land, ...look.tint]) {
        expect(Number.isFinite(value)).toBe(true)
      }
      expect(look.phaseCap).toBeLessThanOrEqual(FOG_PHASE_CAP)
      expect(look.troughMost).toBeLessThanOrEqual(FOG_SHADE_MOST)
      // A trough never takes all the light, and a look never turns the scattering backward.
      expect(look.troughMost).toBeLessThan(1)
      expect(P.postVolumetricFogAnisotropy.def.default + look.forward).toBeGreaterThan(0)
      for (const value of [look.glow, look.mist, look.trough, look.fill, look.land, ...look.tint]) expect(value).toBeGreaterThan(0)
    }
    // Look 0 is the sliders alone; a value off the list reads as one on it.
    expect(SHAFT_LOOKS[0]).toMatchObject({ glow: 1, forward: 0, open: 1, rays: 0, mist: 1, trough: 1, fill: 1, land: 1, tint: [1, 1, 1] })
    for (const bad of [Number.NaN, -3, 17, Infinity]) expect(SHAFT_LOOKS).toContain(shaftLook(bad))
    expect(shaftLook(2)).toBe(SHAFT_LOOKS[2])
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

describe('land shadow on surfaces', () => {
  const cells = 64, size = 640, cell = size / cells
  const wall = new Float32Array(cells * cells)
  for (let j = 0; j < cells; j++) wall[j * cells + cells / 2] = 100
  const strength = landShadowStrength.def.default

  it('is read at Medium and above only, on both production and beta', () => {
    const row = () => levels.map(level => presetFor(level)['light.landShadow'])
    expect(landShadow.def.default).toBe(1)
    expect(row()).toEqual([0, 0, 1, 1, 1, 1])
    try {
      applyChannelDefaults('beta')
      expect(row()).toEqual([0, 0, 1, 1, 1, 1])
    } finally {
      applyChannelDefaults('production')
    }
  })
  // Without this a hill's dark side at noon would brighten, or a shaded meadow go blacker, with the easing on (#1151).
  it('gives the sky light back only toward sunset, and never takes more for it', () => {
    const sky = Number(landShadowSky.def.default), share = (y: number, ease: number) => landShadowSkyShare(landShadowAmount(1, strength, y), sky, strength, y, ease)
    for (const ease of [0.5, 1, 7]) {
      for (const y of [DIM_FROM, 0.5, 1]) expect(share(y, ease)).toBe(share(y, 0))
      for (let y = 0; y <= DIM_FROM; y += 0.01) {
        expect(share(y, ease)).toBeGreaterThanOrEqual(0)
        expect(share(y, ease)).toBeLessThanOrEqual(share(y, 0))
      }
    }
    for (const bad of [Number.NaN, Infinity, -Infinity]) for (const got of [share(bad, 1), share(0.1, bad), landShadowSkyShare(bad, sky, strength, 0.1, 1), landShadowSkyShare(0.5, bad, strength, 0.1, 1)]) {
      expect(Number.isFinite(got)).toBe(true)
      expect(got).toBeGreaterThanOrEqual(0)
    }
  })
  it('takes none of the sun while off, at night or from a broken input, and never all of it', () => {
    expect(landShadowAmount(0, 1, 0.5)).toBe(0)
    expect(landShadowAmount(1, 1, 0)).toBe(0)
    expect(landShadowAmount(1, 1, -0.3)).toBe(0)
    for (const bad of [Number.NaN, Infinity, -Infinity]) {
      for (const amount of [landShadowAmount(bad, 1, 0.5), landShadowAmount(1, bad, 0.5), landShadowAmount(1, 1, bad), landShadowAmount(1, 1, 0.5, bad)]) {
        expect(Number.isFinite(amount)).toBe(true)
        expect(amount).toBeGreaterThanOrEqual(0)
        expect(amount).toBeLessThanOrEqual(LAND_SHADOW_MOST)
      }
    }
    for (const look of SHAFT_LOOKS) expect(landShadowAmount(1, landShadowStrength.def.max!, 1, look.land)).toBeLessThanOrEqual(LAND_SHADOW_MOST)
    // It comes in as the light rises: no jump at the horizon.
    expect(landShadowAmount(1, strength, 0.001)).toBeLessThan(0.01)
    expect(landShadowAmount(1, strength, 0.2)).toBeCloseTo(strength, 6)
    for (const y of [Number.NaN, -1, 0, 0.01, 0.3, 1, 4]) for (const metres of [landShadowSoftness.def.min!, landShadowSoftness.def.max!]) {
      const soft = landShadowSoftHeight(metres, y)
      expect(Number.isFinite(soft) && soft > 0).toBe(true)
    }
  })
  it('never shades lit ground, whatever the cells miss of it', () => {
    // Where the shadow's top is the ground itself the surface is lit at any height: a hollow
    // or a bump the coarse cells did not sample must not shade itself.
    const rough = new Float32Array(cells * cells)
    for (let i = 0; i < rough.length; i++) rough[i] = 40 * Math.sin(i * 0.37) + 25 * Math.cos(i * 0.011)
    const signed = new Float32Array(cells * cells)
    const shade = sweepTerrainShade(rough, cells, size, { x: 1, y: 0.3, z: 0.2 }, 1 / 770, undefined, undefined, signed)
    for (let i = 0; i < shade.length; i++) {
      if (shade[i] !== rough[i]) continue
      for (const off of [-30, -3, 0, 3, 30]) expect(landSunlightAt(0, 0, rough[i], rough[i] + off, 2, strength)).toBe(1)
    }
    // Smoothing keeps both fields finite and in range, and puts no shadow on a world with none.
    const clear = blurShade(shade, rough, cells), edge = blurShade(shade, rough, cells, signed)
    for (let i = 0; i < clear.length; i++) {
      if (!(clear[i] >= 0) || !Number.isFinite(clear[i]) || !(edge[i] >= -LAND_EDGE_REACH - 1e-6) || !(edge[i] <= LAND_EDGE_REACH + 1e-6)) throw new Error(`cell ${i}: ${clear[i]} ${edge[i]}`)
      // A lit cell with lit cells all round it is lit: its edge field is not above nothing.
    }
    expect(Math.max(...blurShade(rough, rough, cells))).toBe(0)
    // A world with no shadow: the sweep of a light below the horizon leaves every cell lit.
    const none = new Float32Array(cells * cells)
    sweepTerrainShade(rough, cells, size, { x: 1, y: -0.2, z: 0 }, 1 / 770, undefined, undefined, none)
    expect(Math.max(...blurShade(rough, rough, cells, none))).toBeLessThan(0)
  })
  it('throws a peak\'s shadow far across low ground under a low sun, and none toward the sun', () => {
    // A 100 m wall on a planet of radius 770 m, the sun 2.9 degrees up: the shadow runs some
    // 350 m before the planet's curve ends it.
    const low = { x: 1, y: 0.05, z: 0 }
    const signed = new Float32Array(cells * cells)
    const shade = sweepTerrainShade(wall, cells, size, low, 1 / 770, undefined, undefined, signed)
    const soft = landShadowSoftHeight(landShadowSoftness.def.default, 0.05), span = landEdgeSpan(landShadowSoftness.def.default, 0.05)
    const clear = blurShade(shade, wall, cells), edge = blurShade(shade, wall, cells, signed)
    const sunlight = (i: number, height = 0) => landSunlightAt(edge[5 * cells + i], clear[5 * cells + i], wall[5 * cells + i], height, soft, strength, span)
    for (const metres of [20, 100, 200, 300]) expect(sunlight(cells / 2 - metres / cell), `${metres} m`).toBeCloseTo(1 - strength, 6)
    // Past where the curve ends it, and on the sunward side, the ground is in full sun.
    expect(sunlight(cells - 9)).toBe(1) // 410 m down the shadow, round the tile's edge
    // The sunward side stays lit right up to the crest, and the crest itself.
    for (let i = cells / 2; i < cells / 2 + 20; i++) expect(sunlight(i)).toBe(1)
    // What stands taller than the shadow has its top in the sun, and its foot in shade.
    const top = clear[5 * cells + cells / 2 - 10]
    expect(sunlight(cells / 2 - 10, top + soft)).toBe(1)
    expect(sunlight(cells / 2 - 10, 1)).toBeLessThan(0.5)
    // A higher sun shortens it.
    const highSigned = new Float32Array(cells * cells)
    const high = sweepTerrainShade(wall, cells, size, { x: 1, y: 1, z: 0 }, 1 / 770, undefined, undefined, highSigned)
    expect(landSunlightAt(blurShade(high, wall, cells, highSigned)[5 * cells + cells / 2 - 20], 0, 0, 0, soft, strength, landEdgeSpan(landShadowSoftness.def.default, Math.SQRT1_2))).toBe(1)
  })
  it('sweeps nothing while the land shadow is off', () => {
    const terrain = { size, heightAt: (x: number) => (Math.abs(x) < cell ? 100 : 0), onRegenerate: () => () => {} }
    const shade = createTerrainShade(terrain as never)
    const was = landShadow.value
    try {
      ;(landShadow as Param<number>).value = 0
      shade.cast({ x: 1, y: 0.2, z: 0 })
      expect(shade.sweeps).toBe(0)
      ;(landShadow as Param<number>).value = 1
      shade.cast({ x: 1, y: 0.2, z: 0 })
      expect(shade.sweeps).toBe(1)
      // The moon or the sun below the horizon casts none, and asks for no sweep.
      shade.cast({ x: 0, y: -1, z: 0.2 })
      expect(shade.sweeps).toBe(1)
    } finally {
      ;(landShadow as Param<number>).value = was
      shade.dispose()
    }
  })
})
