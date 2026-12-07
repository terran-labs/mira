/**
 * The cloud strata and their light (issue #327). Each case names what a player would see if it
 * failed: cloud on an airless world, a black or white frame from a non-finite colour, layers
 * drawn in the wrong order, or the clouds' light jumping between two frames at dusk.
 */
import { describe, expect, it, vi } from 'vitest'
import * as THREE from 'three/webgpu'
import { RECIPE_IDS } from '../../shared/recipes'
import { params, type Param } from '../../shared/params'
import type { Game } from '../../src/core/Game'
import {
  CLOUD_STRATA, MS_CONTRIBUTION, MS_OCTAVES, NO_CLOUDS, PHASE_CAP, STRATA_GAP, SUN_GONE, SUN_LIFT, beerPowder, cloudPhase, deckThickness, kindProfile, kindTop, layerLightShares, layerSunlight, multiScatter, silverPhase, strataAltitudes, strataFor, twilightGrade, cloudNightScattering, cloudZenith, nightColumnGain,
} from '../../src/fx/post/cloudLook'
import { PostChain } from '../../src/fx/post/PostChain'
import * as P from '../../src/fx/post/params'
import { createEnvironment } from '../../src/world/Environment'
import type { Terrain } from '../../src/world/Terrain'
import { applyPlanet, PLANETS } from '../../src/world/planets'
import { AlienSkyMesh } from '../../src/world/sky/AlienSkyMesh'
import * as aurora from '../../src/world/sky/auroraConfluence'
import * as orbit from '../../src/world/sky/ephemeris'
import { EARTH_RAYLEIGH, type SkyParams } from '../../src/world/sky/skyMath'

const EARTH: SkyParams = { rayleighColor: [...EARTH_RAYLEIGH], rayleigh: 1, turbidity: 2, mieCoefficient: 0.005, mieDirectionalG: 0.8, nightBrightness: 1, atmosphere: 1 }
const finite = (c: readonly number[]) => c.every(v => Number.isFinite(v) && v >= 0)
const sunAt = (y: number): [number, number, number] => [Math.sqrt(1 - y * y), y, 0]

describe('cloud strata by planet', () => {
  it('has a row for every biome, and each planet recipe resolves to one', () => {
    expect(CLOUD_STRATA).toHaveLength(RECIPE_IDS.length)
    for (const planet of PLANETS) {
      const look = planet.values['terrain.look'] as number
      expect(CLOUD_STRATA[look], planet.id).toBeDefined()
    }
  })

  it('draws no cloud of any kind on an airless world', () => {
    const moon = PLANETS.find(p => p.id === 'moon')!
    expect(moon.values['world.atmosphere']).toBe(0)
    const strata = strataFor(moon.values['terrain.look'], 0)
    expect(strata).toBe(NO_CLOUDS)
    for (const amount of [strata.cumulus, strata.mid, strata.cirrus]) expect(amount).toBe(0)
    // Whatever the look, no air means no cloud; and the Moon's own row is empty even with air.
    for (let look = 0; look < CLOUD_STRATA.length; look++) expect(strataFor(look, 0)).toBe(NO_CLOUDS)
    expect(strataFor(RECIPE_IDS.indexOf('moon'), 1)).toBe(NO_CLOUDS)
  })

  it('gives every world with air some cloud, and distinct mixes to different biomes', () => {
    const seen = new Set<string>()
    for (let look = 0; look < CLOUD_STRATA.length; look++) {
      if (RECIPE_IDS[look] === 'moon') continue
      const s = strataFor(look, 1)
      expect(s.cumulus + s.mid + s.cirrus, RECIPE_IDS[look]).toBeGreaterThan(0)
      expect(finite([s.cumulus, s.billow, s.anvil, s.mid, s.lens, s.cirrus, s.ash, ...s.tint]), RECIPE_IDS[look]).toBe(true)
      seen.add(JSON.stringify(s))
    }
    expect(seen.size).toBe(CLOUD_STRATA.length - 1)
    // An unknown look still gets cloud rather than none.
    expect(strataFor(undefined, 1).cumulus).toBeGreaterThan(0)
  })

  it('keeps the layers in order, low deck then mid then cirrus, whatever the sliders say', () => {
    for (const [base, depth, mid, cirrus] of [[300, 160, 640, 980], [1500, 500, 100, 100], [50, 20, 3000, 200], [300, 160, 0, 0]]) {
      for (const strata of CLOUD_STRATA) {
        const top = base + deckThickness(depth, strata, 2)
        const at = strataAltitudes(top, mid, cirrus)
        expect(at.mid).toBeGreaterThanOrEqual(top + STRATA_GAP)
        expect(at.cirrus).toBeGreaterThanOrEqual(at.mid + STRATA_GAP)
      }
    }
  })
})

describe('cloud light', () => {
  it('tints an Alpine night cloud with diffuse skylight under a full aurora', () => {
    const saved = params.snapshot('all')
    applyPlanet('alpine', 373048, { timeOfDay: 15.56 })
    params.set('sky.lobbyCelestial', 1)
    params.set('sky.auroraConfluence', 1)
    params.set('sky.auroraStyle', 0)
    params.set('sky.aurora', 1)
    const ephemeris = vi.spyOn(orbit, 'surfaceSky').mockImplementation((_id, _time, _hour, _lat, _az, sun) => {
      sun.splice(0, 3, ...sunAt(-0.756))
      return [{ id: 'moon', direction: [0, 1, 0], light: [0, -1, 0], phase: 1,
        radius: 0.25, orbitalRadius: 0.25, color: 0xffffff, parent: false }]
    })
    const storm = vi.spyOn(aurora, 'auroraConfluence').mockReturnValue(0)
    const scene = new THREE.Scene()
    const game = { scene, camera: new THREE.PerspectiveCamera(), renderer: {}, worldDrawDue: () => false }
    const env = createEnvironment(game as unknown as Game, { size: 2048, heightAt: () => 0 } as unknown as Terrain)
    try {
      const dome = scene.children.find(o => o instanceof AlienSkyMesh)!
      const hemi = scene.children.find(o => o instanceof THREE.HemisphereLight)!
      env.update!(1, 0)
      const sky = env.clouds.sky!
      const dark = cloudZenith(sky, [0, 0, 0])
      const ambient = hemi.color.clone()
      expect(dark).toEqual(sky.zenith)
      storm.mockReturnValue(1)
      env.update!(1, 0)
      expect(env.sunDirection.y).toBe(-0.756)
      expect(dome.aurora.gate.value * dome.auroraStrength.value).toBe(1)
      const top = cloudZenith(sky, [0, 0, 0])
      const tint = hemi.color.clone().sub(ambient).toArray()
      const scattering = cloudNightScattering(env.sunDirection.y, 1)
      const moonlight = env.sunColor.toArray()
      const horizon = env.horizonColor.toArray()
      const sideScatter = 0.05 + 0.09 * cloudPhase(0) + 0.004 * silverPhase(0)
      expect(Math.max(...moonlight)).toBeGreaterThan(Math.max(...dark))
      // The aurora only tints the diffusely lit cloud top. The ground's overhead
      // light samples the whole auroral contribution and provides its upper bound.
      expect(top.some((radiance, i) => radiance > dark[i])).toBe(true)
      for (let i = 0; i < 3; i++) {
        expect(top[i]).toBeGreaterThanOrEqual(dark[i])
        expect(top[i]).toBeLessThanOrEqual(dark[i] + tint[i])
        // Away from the moon's silver lining the cloud should read against the sky
        // as a silhouette, even with a full moon and peak Alpine aurora together.
        const under = (horizon[i] + sky.toward[i]) * 0.5
        const deck = top[i] * 0.18 + horizon[i] * 0.1
        const shell = top[i] * 0.17 + horizon[i] * 0.1 + under * 0.07
        const diffuse = Math.max(deck, shell) * scattering.ambient
        const direct = moonlight[i] * scattering.moon * sideScatter
        expect(diffuse + direct).toBeLessThan(dark[i])
      }
    } finally {
      ephemeris.mockRestore(); storm.mockRestore()
      env.dispose?.()
      params.applySnapshot(saved)
    }
  })

  it('keeps golden hour and daylight intact and bounds the moonlit detail at every glow setting', () => {
    for (const glow of [0, 0.5, 1, 1.5, 2]) {
      for (const sunY of [0, 0.03, 0.3, 1]) expect(cloudNightScattering(sunY, glow)).toEqual({ ambient: 1, moon: 1, night: 0 })
      const twilight = cloudNightScattering(-0.1, glow)
      const night = cloudNightScattering(-0.756, glow)
      for (const source of ['ambient', 'moon'] as const) {
        expect(twilight[source]).toBeLessThan(1)
        expect(twilight[source]).toBeGreaterThan(night[source])
        expect(night[source]).toBeGreaterThanOrEqual(0)
        if (glow > 0) expect(night[source]).toBeGreaterThan(cloudNightScattering(-0.756, glow - 0.5)[source])
      }
    }
    expect(cloudNightScattering(-0.756, 0).moon).toBe(0)
    expect(cloudNightScattering(-0.756, 0).ambient).toBeGreaterThan(0)
    expect(cloudNightScattering(-0.756, 3)).toEqual(cloudNightScattering(-0.756, 2))
  })

  it('deepens the combined column after dark while preserving its colour, thin edges and clear holes', () => {
    const colour = 0.13
    for (const t of [0, 0.4, 0.91, 0.999, 1]) {
      const deepGain = nightColumnGain(t, x => x + 1, (a, b) => a * b)
      for (const sunY of [1, 0, -0.1, -0.756]) {
        const { night } = cloudNightScattering(sunY, 1)
        const gain = 1 + night * (deepGain - 1)
        const opacity = (1 - t) * gain
        const premultiplied = colour * (1 - t) * gain
        expect(1 - opacity).toBeCloseTo((1 - night) * t + night * t ** 8, 12)
        expect(premultiplied).toBeCloseTo(colour * opacity, 12)
        if (sunY >= 0) expect(gain).toBe(1)
        if (t === 0 || t === 1) expect(opacity).toBe(1 - t)
        else expect(opacity).toBeLessThan(1)
      }
    }
  })

  it('scatters most toward the sun, more back than sideways, and stays finite', () => {
    expect(cloudPhase(1)).toBeGreaterThan(cloudPhase(-1))
    expect(cloudPhase(-1)).toBeGreaterThan(cloudPhase(0))
    expect(silverPhase(1)).toBeGreaterThan(silverPhase(0.9) * 2)
    for (let c = -1; c <= 1; c += 0.01) expect(finite([cloudPhase(c), silverPhase(c)])).toBe(true)
  })

  it('never brightens with depth beyond its lit edge, and never goes negative or non-finite', () => {
    for (const powder of [0, 0.5, 1, 3]) {
      for (let tau = 0; tau < 40; tau += 0.25) expect(finite([beerPowder(tau, 0.3, powder)])).toBe(true)
      expect(beerPowder(40, 0, powder)).toBeLessThan(0.01)
    }
    // Beer's law alone falls with depth; the powder term darkens only thin sunward edges.
    for (let tau = 0; tau < 10; tau += 0.25) expect(beerPowder(tau + 0.25, 0, 0)).toBeLessThanOrEqual(beerPowder(tau, 0, 0))
    expect(beerPowder(0, 0, 1)).toBeLessThan(beerPowder(0, 0, 0))
    expect(finite([beerPowder(-5, -5, -5), beerPowder(0, 0, 0)])).toBe(true)
  })

  it('leaves noon light white and bounds the sunset colours', () => {
    expect(twilightGrade(1, 1, null)).toEqual([1, 1, 1])
    expect(twilightGrade(0.5, 2, [0.4, 0.2, 1])).toEqual([1, 1, 1])
    for (const strength of [0, 0.5, 1, 2, 9]) for (let y = -1; y <= 1; y += 0.01) {
      const c = twilightGrade(y, strength, [0.5, 0.3, 1])
      expect(finite(c)).toBe(true)
      for (const v of c) expect(v).toBeLessThanOrEqual(1)
      if (strength === 0) expect(c).toEqual([1, 1, 1])
    }
    // Warm at sunset: red above blue.
    const sunset = twilightGrade(0.03, 1, null)
    expect(sunset[0]).toBeGreaterThan(sunset[2])
  })

  it('hands each layer from the sun to the moon through darkness, never both at once', () => {
    for (const lift of Object.values(SUN_LIFT)) {
      let previous = layerLightShares(1, lift).sun
      for (let y = 1; y >= -1; y -= 0.002) {
        const { sun, moon } = layerLightShares(y, lift)
        expect(sun * moon).toBe(0)
        expect(finite([sun, moon])).toBe(true)
        // No jump between neighbouring sun heights.
        expect(Math.abs(sun - previous)).toBeLessThan(0.15)
        previous = sun
      }
      const handover = layerLightShares(SUN_GONE - lift, lift)
      expect(handover.sun).toBeLessThan(1e-9)
      expect(handover.moon).toBeLessThan(1e-9)
    }
  })

  it('lights the cirrus after the low deck has lost the sun, and nothing in deep night', () => {
    for (let y = -1; y <= 1; y += 0.01) for (const lift of Object.values(SUN_LIFT)) expect(finite(layerSunlight(sunAt(y), lift, EARTH, 1, [1, 0.6, 0.5]))).toBe(true)
    const dusk = sunAt(-0.1)
    const low = layerSunlight(dusk, SUN_LIFT.low, EARTH, 1, null), cirrus = layerSunlight(dusk, SUN_LIFT.cirrus, EARTH, 1, null)
    expect(Math.max(...low)).toBe(0)
    expect(Math.max(...cirrus)).toBeGreaterThan(0)
    expect(Math.max(...layerSunlight(sunAt(-0.9), SUN_LIFT.cirrus, EARTH, 1, null))).toBe(0)
    // The sun straight overhead has no bearing to lift along: still finite.
    expect(finite(layerSunlight([0, 1, 0], SUN_LIFT.cirrus, EARTH, 1, null))).toBe(true)
  })
})

describe('cloud light scattered many times (look 2)', () => {
  it('never adds energy: bounded by its octaves, finite, and no brighter with depth', () => {
    for (const amount of [0, 0.5, 1, 2, 9]) {
      // The octaves' shares summed, times the most a phase returns.
      const share = MS_CONTRIBUTION * Math.min(2, amount)
      let bound = 0
      for (let i = 0; i < MS_OCTAVES; i++) bound += share ** i
      for (let cos = -1; cos <= 1; cos += 0.05) {
        let previous = Infinity
        for (let tau = 0; tau < 40; tau += 0.25) {
          const light = multiScatter(cos, tau, amount)
          expect(finite([light])).toBe(true)
          expect(light).toBeLessThanOrEqual(bound * PHASE_CAP + 1e-9)
          expect(light).toBeLessThanOrEqual(previous + 1e-12)
          previous = light
        }
      }
    }
    expect(finite([multiScatter(1, -5, -5), multiScatter(Number.NaN, 1, 1) || 0])).toBe(true)
  })

  it('keeps a thick cloud lit where single scattering has gone dark', () => {
    // With the octaves off it is the single-scattering phase under Beer's law.
    expect(multiScatter(0.3, 2, 0)).toBeCloseTo(cloudPhase(0.3) * Math.exp(-2), 9)
    for (const cos of [-1, 0, 0.6]) {
      expect(multiScatter(cos, 6, 1)).toBeGreaterThan(multiScatter(cos, 6, 0) * 5)
      // At the lit edge the octaves add less than the light that scattered once... and no more than their shares.
      expect(multiScatter(cos, 0, 1)).toBeGreaterThan(multiScatter(cos, 0, 0))
    }
  })

  it('stands a tower taller than fair-weather cumulus and that taller than a sheet, all inside the deck', () => {
    expect(kindTop(0)).toBeLessThan(kindTop(0.5))
    expect(kindTop(0.5)).toBeLessThan(kindTop(1))
    for (const kind of [-1, 0, 0.25, 0.5, 0.75, 1, 2]) for (const moisture of [0, 0.5, 1, 3]) {
      expect(kindTop(kind, moisture)).toBeLessThanOrEqual(1)
      for (let h = -0.2; h <= 1.2; h += 0.01) {
        const amount = kindProfile(h, kind, moisture)
        expect(amount).toBeGreaterThanOrEqual(0)
        expect(amount).toBeLessThanOrEqual(1)
        if (h <= 0 || h >= 1) expect(amount).toBe(0)
      }
    }
    // Half way up the deck a sheet has ended and a tower has not.
    expect(kindProfile(0.5, 0)).toBe(0)
    expect(kindProfile(0.5, 1)).toBeGreaterThan(0.5)
  })
})

describe('cloud look in the post chain', () => {
  it('builds the strata graph and rebuilds when the look is switched', () => {
    const pipelineDraw = vi.spyOn(THREE.RenderPipeline.prototype, 'render').mockImplementation(() => {})
    const renderer = {
      toneMapping: THREE.ACESFilmicToneMapping, outputColorSpace: THREE.SRGBColorSpace, toneMappingExposure: 1,
      getDrawingBufferSize: (size: THREE.Vector2) => size.set(640, 360),
    } as unknown as THREE.WebGPURenderer
    const scene = new THREE.Scene(), camera = new THREE.PerspectiveCamera()
    const look = P.postCloudLook as Param<number>, clouds = P.postClouds as Param<number>
    const before = [look.value, clouds.value, P.postOn.value] as const
    const chain = new PostChain({ quality: { postTier: 'lite', postBudget: 1, getQualityState: () => ({ level: 3 }) } }, {
      sunDirection: new THREE.Vector3(0, 1, -1).normalize(),
      clouds: { coverage: 0.5, density: 1, atmosphere: 1, scale: 0.0002, elevation: 0.5, speed: 0, offset: { x: 0, y: 0 }, worldSize: 2048, look: 3 },
    })
    try {
      P.postOn.value = true; clouds.value = 1; look.value = 0
      chain.render(renderer, scene, camera)
      expect(chain.needsLiveBuild()).toBe(false)
      look.value = 1
      expect(chain.needsLiveBuild()).toBe(true)
      expect(() => chain.render(renderer, scene, camera)).not.toThrow()
      expect(chain.needsLiveBuild()).toBe(false)
      // Look 2 (issue 384) is its own graph: the baked noise and the weather map, or an even
      // weather where a source has no terrain behind it, as here.
      look.value = 2
      expect(chain.needsLiveBuild()).toBe(true)
      expect(() => chain.render(renderer, scene, camera)).not.toThrow()
      expect(chain.needsLiveBuild()).toBe(false)
      look.value = 0
      expect(chain.needsLiveBuild()).toBe(true)
    } finally {
      look.value = before[0]; clouds.value = before[1]; P.postOn.value = before[2]
      chain.dispose()
      pipelineDraw.mockRestore()
    }
  })

  it('ships the strata in production and the baked-noise deck in the beta', () => {
    expect(P.postCloudLook.def.default).toBe(1)
    expect(P.postCloudLook.def.betaDefault).toBe(2)
  })
})
