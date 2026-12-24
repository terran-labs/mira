/**
 * The painted deck (issue 954) stands where the march's deck stands.
 *
 * The bug this catches: a player whose graphics level drops from one that marches clouds to one
 * that paints them sees every cloud jump to another place, change size or vanish, because the two
 * renderers read the weather map, the wind drift or the deck's heights differently.
 *
 * The march keeps its placement inside cloudStrata.ts. Until that file exports it, the checks
 * here compare the painted deck with the two independent copies that already exist: cloudLook.ts
 * `localCover` (the cover formula the march and its ground shadows share) and
 * cloudShadow.ts `cloudShadowPlace`, and read the march's private constants from its source.
 */
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { COVER_MOST, coverNeed, deckThickness, localCover, strataFor } from '../../src/fx/post/cloudLook'
import {
  ANVIL_COVER, BASE_BLEED, BASE_SHADE, CREASE_CUT, EXTINCTION, FILL_GAIN, GROUND_BOUNCE, PAINTED_TAPS_2, PAINTED_TAPS_3, PROFILE_CUT, SHADOW_GAIN,
  SUN_EXTINCTION, SUN_GAIN, deckCoverInput, deckNoisePlace, deckPlacement, type DeckPlacementInputs, type DeckPlacementSettings,
} from '../../src/world/sky/paintedDeck'
import { advanceCloudDrift } from '../../src/world/weather/clouds'
import { cloudShadowPlace } from '../../src/world/weather/cloudShadow'
import { buildWeatherMap, sampleWeatherMap } from '../../src/world/weather/weatherMap'

const settings: DeckPlacementSettings = { base: 300, depth: 160, billow: 1, spread: 0.95, breakup: 1, weather: 1 }
const WORLD = 4096
const ground = { size: WORLD, heightAt: (x: number, z: number) => 120 * Math.max(0, Math.sin(x * 0.004) * Math.cos(z * 0.003)) }

function sky(look: number, coverage: number, offset = { x: 0, y: 0 }): DeckPlacementInputs {
  return { coverage, density: 0.4, scale: 0.0002, elevation: 0.5, offset, atmosphere: 1, worldSize: WORLD, look }
}

describe('painted deck placement', () => {
  it('takes the same cover from the weather map as the march and its shadows, at every place', () => {
    for (const look of [0, 2, 3, 6, 8]) {
      const map = buildWeatherMap(ground, 894493, look)
      for (const coverage of [0.15, 0.4, 0.9]) {
        const clouds = sky(look, coverage)
        const p = deckPlacement(clouds, settings)
        for (let i = 0; i < 40; i++) {
          const x = (i * 733.1) % WORLD - WORLD / 2, z = (i * 1291.7) % WORLD - WORLD / 2
          const w = sampleWeatherMap(map, x, z)
          const painted = Math.max(0, Math.min(COVER_MOST, deckCoverInput(p, w.coverage, w.lift)))
          expect(painted).toBeCloseTo(localCover(p.cover, clouds.coverage, w.coverage, w.lift, settings.weather), 6)
          // The shadow under a cloud is cut at the same threshold the painted cloud is.
          const shadow = cloudShadowPlace(map, x, 0, z, { x: 0, y: 1, z: 0 }, p.base, p.cover, clouds.coverage, settings.weather)
          expect(coverNeed(painted)).toBeCloseTo(shadow.need, 6)
        }
      }
    }
  })

  it('reads the shape noise at the march\'s scale and moves it with the same wind drift', () => {
    const offset = { x: 0, y: 0 }
    const clouds = sky(2, 0.4, offset)
    const at: [number, number] = [0, 0]
    for (let step = 0; step < 50; step++) {
      // No terrain: the airless branch of the drift, which still moves the offset each frame.
      advanceCloudDrift(offset, 0.0003, 1 / 60 * (1 + step), null)
      const p = deckPlacement(clouds, settings)
      // cloudStrata.ts refresh: cells = round(worldSize * scale / 0.024), tiles = round(cells / 4),
      // tileScale = tiles / worldSize, driftTile = offset * 1000 * tiles / cells.
      const cells = Math.max(1, Math.round(WORLD * clouds.scale / 0.024)), tiles = Math.max(1, Math.round(cells / 4))
      for (const [x, z] of [[0, 0], [512.5, -1900], [-2047, 2047]] as const) {
        deckNoisePlace(p, x, z, at)
        expect(at[0]).toBeCloseTo(x * tiles / WORLD + offset.x * 1000 * tiles / cells, 9)
        expect(at[1]).toBeCloseTo(z * tiles / WORLD + offset.y * 1000 * tiles / cells, 9)
      }
    }
    expect(offset.x).not.toBe(0)
  })

  it('stands at the march\'s base and thickness', () => {
    for (const look of [0, 2, 4, 8]) {
      const p = deckPlacement(sky(look, 0.4), settings)
      expect(p.base).toBe(settings.base * (0.5 + 0.5))
      expect(p.thickness).toBe(deckThickness(settings.depth, strataFor(look, 1), settings.billow))
    }
  })

  it('has no cloud on an airless world', () => {
    const p = deckPlacement({ ...sky(7, 0.4), atmosphere: 0 }, settings)
    expect(p.cover).toBe(0)
    expect(p.density).toBe(0)
  })

  it('weights its taps to the whole column', () => {
    for (const taps of [PAINTED_TAPS_2, PAINTED_TAPS_3]) {
      expect(taps.reduce((sum, [, share]) => sum + share, 0)).toBeCloseTo(1, 9)
      for (const [at] of taps) { expect(at).toBeGreaterThan(0); expect(at).toBeLessThan(1) }
    }
  })

  // TODO(954, merge): delete once cloudStrata.ts exports these and paintedDeck.ts imports them.
  it('mirrors the numbers the march keeps private', () => {
    const march = readFileSync(new URL('../../src/fx/post/cloudStrata.ts', import.meta.url), 'utf8')
    const mine: Record<string, number> = {
      EXTINCTION, SUN_EXTINCTION, ANVIL_COVER, BASE_SHADE, CREASE_CUT, PROFILE_CUT, BASE_BLEED, GROUND_BOUNCE, SUN_GAIN, FILL_GAIN, SHADOW_GAIN,
    }
    for (const [name, value] of Object.entries(mine)) {
      const found = new RegExp(`\\b${name} = ([0-9.]+)`).exec(march)
      expect(found, `${name} is no longer declared in cloudStrata.ts as a plain number`).not.toBeNull()
      expect(Number(found![1]), name).toBe(value)
    }
  })
})
