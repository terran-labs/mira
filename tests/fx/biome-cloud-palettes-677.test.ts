/**
 * Obsidian lava-aligned sky variation and biome-accented cloud palettes across all atmospheric
 * worlds (issue #677).
 */
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import { params } from '../../shared/params'
import { RECIPE_IDS } from '../../shared/recipes'
import type { Game } from '../../src/core/Game'
import { CLOUD_STRATA, NO_CLOUDS, cloudPalette, sierraCloudSheets, strataFor } from '../../src/fx/post/cloudLook'
import { BIOME_LOOKS } from '../../src/fx/post/looks'
import { createEnvironment } from '../../src/world/Environment'
import { PLANETS, applyPlanet } from '../../src/world/planets'
import type { Terrain } from '../../src/world/Terrain'
import { AlienSkyMesh } from '../../src/world/sky/AlienSkyMesh'
import { createAtmoState, planetarySkyRadiance, updateAtmoState } from '../../src/world/sky/planetaryAtmo'
import { glowTint, luminance, type RGB, type SkyParams, type Vec3 } from '../../src/world/sky/skyMath'
import { PLANET_WEATHER } from '../../src/world/weather/planetWeather'
import { buildStages, shaderScopeErrors } from '../lib/shaderScope'

const sunAt = (y: number): Vec3 => [Math.sqrt(Math.max(0, 1 - y * y)), y, 0]
const unit = (x: number, y: number, z: number): Vec3 => {
  const m = Math.hypot(x, y, z) || 1
  return [x / m, y / m, z / m]
}
const isWhite = (c: RGB) => Math.abs(c[0] - 1) < 1e-4 && Math.abs(c[1] - 1) < 1e-4 && Math.abs(c[2] - 1) < 1e-4

describe('Obsidian lava-aligned sky variation (#677)', () => {
  const obsidian = PLANETS.find(p => p.id === 'obsidian')!
  const skyParams: SkyParams = {
    rayleighColor: [
      Number(obsidian.values['sky.rayleighR']),
      Number(obsidian.values['sky.rayleighG']),
      Number(obsidian.values['sky.rayleighB']),
    ],
    rayleigh: Number(obsidian.values['sky.rayleigh']),
    turbidity: Number(obsidian.values['sky.turbidity']),
    mieCoefficient: Number(obsidian.values['sky.mieCoefficient']),
    mieDirectionalG: Number(obsidian.values['sky.mieDirectionalG']),
    nightBrightness: Number(obsidian.values['sky.nightBrightness']),
    atmosphere: Number(obsidian.values['world.atmosphere']),
  }

  it('orders Rayleigh channels R < G < B to eliminate green/teal transmission and leans glowTint warm', () => {
    const [rR, rG, rB] = skyParams.rayleighColor
    expect(rR).toBeLessThan(rG)
    expect(rG).toBeLessThan(rB)

    const glow = glowTint(skyParams)
    expect(glow[0]).toBeGreaterThan(glow[1])
    expect(glow[1]).toBeGreaterThanOrEqual(glow[2])
  })

  it('creates real zenith-to-horizon volcanic ember variation on both beta and production sun paths', () => {
    for (const sunPath of [1, 0]) {
      const state = createAtmoState()
      updateAtmoState(state, skyParams, 770, 720, 1, 10, sunPath)

      // Owner screenshot elevation (17.03h, sunY = 0.222): sunward horizon is warmer (higher R/B)
      // than zenith, with zero green/teal dominance.
      const sun17 = sunAt(0.222)
      const zen17 = planetarySkyRadiance(unit(0, 1, 0), sun17, 20, state, skyParams, [0, 0, 0])
      const hor17 = planetarySkyRadiance(unit(0.99, 0.1, 0), sun17, 20, state, skyParams, [0, 0, 0])
      expect(hor17[0] / Math.max(hor17[2], 1e-6)).toBeGreaterThan(zen17[0] / Math.max(zen17[2], 1e-6))
      expect(hor17[0]).toBeGreaterThan(hor17[1])

      // Sunset (sunY = 0.06): molten crimson/ember horizon (R strictly dominant over both G and B,
      // and full amber-orange R > G > B along the Earth-like grazing sun path).
      const sunLow = sunAt(0.06)
      const horLow = planetarySkyRadiance(unit(0.99, 0.08, 0), sunLow, 20, state, skyParams, [0, 0, 0])
      expect(horLow[0]).toBeGreaterThan(horLow[1])
      expect(horLow[0]).toBeGreaterThan(horLow[2])
      if (sunPath > 0) expect(horLow[1]).toBeGreaterThan(horLow[2])
    }
  })

  it('preserves #666 restrained fog/aerial budgets and harmonizes BIOME_LOOKS.obsidian with lava', () => {
    const w = PLANET_WEATHER.obsidian
    expect(Number(w['weather.hazeDensity'])).toBeLessThanOrEqual(0.0011)
    expect(Number(w['weather.aerialRayleigh'])).toBe(0.14)
    expect(Number(w['weather.aerialMie'])).toBeLessThanOrEqual(0.15)
    expect(Math.max(Number(w['weather.hazeTintR']), Number(w['weather.hazeTintG']), Number(w['weather.hazeTintB']))).toBeCloseTo(0.48, 6)

    const look = BIOME_LOOKS.obsidian
    expect(look.gain[0]).toBeGreaterThan(look.gain[2])
    expect(look.lift[0]).toBeGreaterThanOrEqual(look.lift[2])
  })
})

describe('biome-accented cloud palettes across all 9 atmospheric worlds (#677)', () => {
  it('keeps the dense deck and its shadows when night or a storm ends fair Sierra daylight', () => {
    expect(sierraCloudSheets(1, 0.1, 0.1, 0)).toBeGreaterThan(0)
    expect(sierraCloudSheets(0, 0.1, 0.1, 0)).toBe(0)
    expect(sierraCloudSheets(1, 1, 0.1, 0)).toBe(0)
    expect(sierraCloudSheets(1, 0.1, 1, 0)).toBe(0)
    expect(sierraCloudSheets(1, 0.1, 0.1, 1)).toBe(0)
  })

  it('lifts glacial cloud bases in daylight while keeping the original night palette', () => {
    const alpine = strataFor(RECIPE_IDS.indexOf('alpine'), 1)
    const day = cloudPalette(alpine)
    const glacialDay = cloudPalette(alpine, 0, undefined, 1)
    expect(luminance(glacialDay.shade)).toBeGreaterThan(luminance(day.shade))
    expect(luminance(glacialDay.shade)).toBeLessThan(luminance(glacialDay.lit))
    expect(cloudPalette(alpine, 1, undefined, 1)).toEqual(cloudPalette(alpine, 1))
  })

  it('gives every atmospheric biome a distinct, non-white coalesced top and shadow palette while Moon stays airless', () => {
    const moonLook = RECIPE_IDS.indexOf('moon')
    expect(strataFor(moonLook, 0)).toBe(NO_CLOUDS)
    expect(strataFor(moonLook, 1)).toBe(NO_CLOUDS)

    const palettes = new Set<string>()
    for (let look = 0; look < CLOUD_STRATA.length; look++) {
      const id = RECIPE_IDS[look]
      if (id === 'moon') continue
      const strata = strataFor(look, 1)
      const day = cloudPalette(strata, 0)
      const night = cloudPalette(strata, 1)

      expect(isWhite(day.lit), `${id} sunlit top should not be plain white`).toBe(false)
      expect(isWhite(day.shade), `${id} shadowed base should not be plain white`).toBe(false)
      expect(luminance(day.shade), `${id} shadowed base should be deeper than sunlit top`).toBeLessThan(luminance(day.lit))

      for (let i = 0; i < 3; i++) {
        expect(Number.isFinite(day.lit[i]) && day.lit[i] > 0, `${id} lit[${i}]`).toBe(true)
        expect(Number.isFinite(day.shade[i]) && day.shade[i] > 0, `${id} shade[${i}]`).toBe(true)
        expect(day.shadeRatio[i], `${id} shadeRatio[${i}]`).toBeGreaterThanOrEqual(0.15)
        expect(day.shadeRatio[i], `${id} shadeRatio[${i}]`).toBeLessThanOrEqual(2.5)
        expect(night.shadeRatio[i], `${id} night shadeRatio[${i}]`).toBeGreaterThanOrEqual(0.15)
        expect(night.shadeRatio[i], `${id} night shadeRatio[${i}]`).toBeLessThanOrEqual(2.5)
      }
      // Night lifts shadowed bases partway toward lit tops so dark ash decks never crush to black.
      expect(luminance(night.shade), `${id} night shade lift`).toBeGreaterThan(luminance(day.shade))

      palettes.add(`${day.lit.join(',')}|${day.shade.join(',')}`)
    }
    expect(palettes.size).toBe(CLOUD_STRATA.length - 1)
  })

  it('aligns each world palette chromatically with its biome atmosphere', () => {
    const pal = (id: (typeof RECIPE_IDS)[number]) => cloudPalette(strataFor(RECIPE_IDS.indexOf(id), 1), 0)

    // Obsidian & Volcanic & Badlands & Desert & Mars: warm crests (R > B).
    for (const id of ['obsidian', 'volcanic', 'badlands', 'desert', 'ares'] as const) {
      const p = pal(id)
      expect(p.lit[0], `${id} warm sunlit crest`).toBeGreaterThan(p.lit[2] * 1.4)
    }
    // Obsidian: deep smoked ember-ash bases with warm molten crimson-copper sunlit rims.
    const obs = pal('obsidian')
    expect(obs.lit[0]).toBeGreaterThan(obs.lit[1] * 1.5)
    expect(luminance(obs.shade)).toBeLessThan(0.25)

    // Ice: cool glacial silver-cerulean crests and deep sapphire-cyan bases.
    const ice = pal('ice')
    expect(ice.lit[2]).toBeGreaterThan(ice.lit[0])
    expect(ice.shade[2]).toBeGreaterThan(ice.shade[0] * 2)

    // Mire (swamp): Bioluminescent Spore-Veil pale-jade rims and deep cavern emerald-teal bellies (#1321).
    const mire = pal('swamp')
    expect(mire.lit[1]).toBeGreaterThan(mire.lit[0] * 2)
    expect(mire.lit[2]).toBeGreaterThan(mire.lit[0] * 1.5)
    expect(mire.shade[1]).toBeGreaterThan(mire.shade[0] * 2)
    expect(mire.shade[2]).toBeGreaterThan(mire.shade[0] * 2)

    // Alpine & Archipelago: warm sunlit peaks over cool cobalt/cerulean undersides.
    for (const id of ['alpine', 'archipelago'] as const) {
      const p = pal(id)
      expect(p.lit[0], `${id} warm sunlit top`).toBeGreaterThan(p.lit[2])
      expect(p.shade[2], `${id} cool atmospheric underside`).toBeGreaterThan(p.shade[0] * 2)
    }
  })
})

describe('AlienSkyMesh flat-cloud palette compilation and Environment sync (#677)', () => {
  for (const [lang, Builder] of [['wgsl', THREE.WGSLNodeBuilder], ['glsl', THREE.GLSLNodeBuilder]] as const) {
    it(`compiles AlienSkyMesh with cloudLitTint and cloudShadeTint cleanly in ${lang}`, () => {
      const sky = new AlienSkyMesh()
      try {
        const { vertex, fragment } = buildStages(sky, Builder)
        expect(shaderScopeErrors(vertex, fragment, lang)).toEqual([])
      } finally {
        sky.geometry.dispose()
        ;(sky.material as THREE.Material).dispose()
      }
    })
  }

  it('syncs biome cloud palettes onto AlienSkyMesh uniforms in Environment.update', () => {
    const saved = params.snapshot('all')
    const scene = new THREE.Scene()
    const game = { scene, camera: new THREE.PerspectiveCamera(), renderer: {}, worldDrawDue: () => false }
    const env = createEnvironment(game as unknown as Game, { size: 2048, heightAt: () => 0 } as unknown as Terrain)
    try {
      const dome = scene.children.find(o => o instanceof AlienSkyMesh)!
      params.set('sky.lobbyCelestial', 0)
      for (const id of ['obsidian', 'ice', 'swamp'] as const) {
        applyPlanet(id, 7, { source: 'preset', timeOfDay: 12 })
        env.update!(1, 0)
        const expected = cloudPalette(strataFor(RECIPE_IDS.indexOf(id), 1), 0)
        expect(dome.cloudLitTint.value.x, `${id} lit.r`).toBeCloseTo(expected.lit[0], 5)
        expect(dome.cloudLitTint.value.y, `${id} lit.g`).toBeCloseTo(expected.lit[1], 5)
        expect(dome.cloudLitTint.value.z, `${id} lit.b`).toBeCloseTo(expected.lit[2], 5)
        expect(dome.cloudShadeTint.value.x, `${id} shade.r`).toBeCloseTo(expected.shade[0], 5)
        expect(dome.cloudShadeTint.value.y, `${id} shade.g`).toBeCloseTo(expected.shade[1], 5)
        expect(dome.cloudShadeTint.value.z, `${id} shade.b`).toBeCloseTo(expected.shade[2], 5)
      }
    } finally {
      env.dispose?.()
      params.applySnapshot(saved)
    }
  })

  it('keeps s.horizon un-tinted for horizon-haze fallback while applying shadeRatio to s.horizonShade', () => {
    const strata = readFileSync(new URL('../../src/fx/post/cloudStrata.ts', import.meta.url), 'utf8')
    expect(strata).toContain('s.horizonShade.set(s.horizon.x * sr0, s.horizon.y * sr1, s.horizon.z * sr2)')
    expect(strata).not.toContain('s.horizon.set(s.horizon.x * sr0')
    expect(strata).toContain('horizonShade = frameVec(f => f.horizonShade)')
    expect(strata).toContain('horizonShade.mul(atlasLook ? 0.1 * FILL_GAIN : 0.1)')
  })
})
