/**
 * Glowing wake (issue #958, src/world/water/seaGlowOccurrence.ts and seaGlow.ts). Each case names
 * what a player would see if it failed: two players in one room disagreeing about whether tonight
 * glows; a glow on lava, the Moon, a mountain lake, a frozen sea or the Mire; a glow by day; the
 * sea snapping alight or dark at some hour; a night that glows until midnight and not after; a
 * hard line or a black hole in the plankton where the world wraps; or a broken number reaching
 * the shader. No brightness, rarity or colour is pinned: those are tuned by eye.
 */
import { afterEach, describe, expect, it } from 'vitest'
import { params } from '../../shared/params'
import { seaGlowFrequency, waterSeaGlow } from '../../shared/previewParams'
import { RECIPE_IDS } from '../../shared/recipes'
import { PLANETS } from '../../src/world/planetRecipes'
import { waterSeaFrozen } from '../../src/world/water/params'
import { seaGlowUniforms, setSeaGlowWorld, updateSeaGlow } from '../../src/world/water/seaGlow'
import {
  SEA_GLOW_PATCH_FLOOR, SEA_GLOW_WORLD_AFFINITY, seaGlowDarkness, seaGlowNight, seaGlowNightChance, seaGlowOccurrence,
  seaGlowPatch, seaGlowPatches, seaGlowWorld, seaGlowWorldAffinity,
} from '../../src/world/water/seaGlowOccurrence'

const look = (id: string): number => RECIPE_IDS.indexOf(id as (typeof RECIPE_IDS)[number])
const ARCHIPELAGO = look('archipelago')
const MIDNIGHT = -1
/** Nights that glow out of the first `count`, at midnight, for a world and frequency. */
const glowingNights = (lookIdx: number, seed: number, frequency: number, count = 400): number[] => {
  const out: number[] = []
  for (let n = 1; n <= count; n++) if (seaGlowOccurrence(lookIdx, seed, n, MIDNIGHT, frequency) > 0) out.push(n)
  return out
}

describe('which nights glow', () => {
  it('is the same for everyone holding the same seed, look and clock', () => {
    for (const seed of [0, 7, 123456, -42]) {
      for (let days = 0; days < 60; days += 0.137) {
        const a = seaGlowOccurrence(ARCHIPELAGO, seed, days, -0.4, 0.5)
        expect(seaGlowOccurrence(ARCHIPELAGO, seed, days, -0.4, 0.5)).toBe(a)
      }
    }
    // Different worlds do not all share one calendar.
    expect(glowingNights(ARCHIPELAGO, 1, 0.5)).not.toEqual(glowingNights(ARCHIPELAGO, 2, 0.5))
  })

  it('happens on some nights and not others at natural rarity, every night at full, never when off', () => {
    const natural = glowingNights(ARCHIPELAGO, 99, 0.5)
    expect(natural.length).toBeGreaterThan(0)
    expect(natural.length).toBeLessThan(400)
    expect(glowingNights(ARCHIPELAGO, 99, 1).length).toBe(400)
    expect(glowingNights(ARCHIPELAGO, 99, 0).length).toBe(0)
    expect(seaGlowFrequency.def).toMatchObject({ scope: 'world', default: 0 })
  })

  it('stays dark at every frequency on lava, the Moon, the Mire, ice and the mountain lake world', () => {
    expect(SEA_GLOW_WORLD_AFFINITY.length).toBe(RECIPE_IDS.length)
    for (const id of ['volcanic', 'obsidian', 'moon', 'swamp', 'ice', 'alpine']) {
      const idx = look(id)
      expect(idx, id).toBeGreaterThanOrEqual(0)
      for (const frequency of [0.25, 0.5, 1]) {
        expect(seaGlowNightChance(idx, frequency), id).toBe(0)
        expect(glowingNights(idx, 5, frequency, 60), id).toEqual([])
      }
    }
    for (const bad of [-1, 99, Number.NaN, Infinity]) expect(seaGlowWorldAffinity(bad)).toBe(0)
  })

  it('only gives a chance to planets whose own recipe has an open water sea', () => {
    for (const planet of PLANETS) {
      const idx = Number(planet.values['terrain.look'])
      if (!(seaGlowWorldAffinity(idx) > 0)) continue
      expect(planet.values['world.seaKind'], planet.id).toBe(1)
      expect(planet.values['world.seaFrozen'] === true, planet.id).toBe(false)
      expect(Number(planet.values['terrain.dry'] ?? 0), planet.id).toBe(0)
    }
  })

  it('needs open, salt, living water whatever the look says', () => {
    const sea = { seaKind: 1, frozen: false, dry: false, marine: true, mountainLake: false }
    expect(seaGlowWorld(sea)).toBe(true)
    for (const off of [{ seaKind: 0 }, { frozen: true }, { dry: true }, { marine: false }, { mountainLake: true }]) {
      expect(seaGlowWorld({ ...sea, ...off }), JSON.stringify(off)).toBe(false)
    }
  })
})

describe('how a glow night comes and goes', () => {
  it('is dark by day and comes up through dusk with no jump', () => {
    expect(seaGlowDarkness(0.5)).toBe(0)
    expect(seaGlowDarkness(-0.5)).toBe(1)
    expect(seaGlowDarkness(Number.NaN)).toBe(0)
    let previous = 0
    for (let sunY = 1; sunY >= -1; sunY -= 0.002) {
      const dark = seaGlowDarkness(sunY)
      expect(dark).toBeGreaterThanOrEqual(previous)
      expect(dark - previous).toBeLessThan(0.03)
      previous = dark
    }
    for (let days = 0; days < 30; days += 0.01) expect(seaGlowOccurrence(ARCHIPELAGO, 3, days, 0.6, 1)).toBe(0)
  })

  it('is one night across midnight: the evening and the small hours agree', () => {
    for (let n = 1; n <= 200; n++) {
      expect(seaGlowNight(n - 0.2)).toBe(seaGlowNight(n + 0.2))
      const evening = seaGlowOccurrence(ARCHIPELAGO, 11, n - 0.2, MIDNIGHT, 0.5)
      const smallHours = seaGlowOccurrence(ARCHIPELAGO, 11, n + 0.2, MIDNIGHT, 0.5)
      expect(evening > 0, `night ${n}`).toBe(smallHours > 0)
    }
  })

  it('never steps as the clock runs, even where the sun stays down through noon', () => {
    for (const frequency of [0.5, 1]) {
      let previous = seaGlowOccurrence(ARCHIPELAGO, 21, 0, MIDNIGHT, frequency)
      for (let days = 0.0005; days < 40; days += 0.0005) {
        const now = seaGlowOccurrence(ARCHIPELAGO, 21, days, MIDNIGHT, frequency)
        expect(Math.abs(now - previous), `day ${days}`).toBeLessThan(0.02)
        previous = now
      }
    }
  })

  it('gives a finite strength from 0 to 1 for any input', () => {
    const odd = [Number.NaN, Infinity, -Infinity, -1e12, 1e12, 0, -0.5, 3.7]
    for (const a of odd) for (const b of odd) for (const c of odd) {
      for (const value of [seaGlowOccurrence(a, b, c, a, b), seaGlowOccurrence(ARCHIPELAGO, a, b, c, 1), seaGlowOccurrence(ARCHIPELAGO, 1, a, b, c)]) {
        expect(Number.isFinite(value)).toBe(true)
        expect(value).toBeGreaterThanOrEqual(0)
        expect(value).toBeLessThanOrEqual(1)
      }
    }
  })
})

describe('the plankton patches', () => {
  it('are the same for everyone on a night, differ between nights, and never go black or past full', () => {
    const tonight = seaGlowPatches(ARCHIPELAGO, 77, 12, 2048)
    expect(seaGlowPatches(ARCHIPELAGO, 77, 12, 2048)).toEqual(tonight)
    const tomorrow = seaGlowPatches(ARCHIPELAGO, 77, 13, 2048)
    expect([tomorrow.px, tomorrow.pz]).not.toEqual([tonight.px, tonight.pz])
    let least = Infinity, most = -Infinity
    for (let x = -1024; x <= 1024; x += 37) for (let z = -1024; z <= 1024; z += 41) {
      const v = seaGlowPatch(x, z, tonight)
      expect(Number.isFinite(v)).toBe(true)
      least = Math.min(least, v); most = Math.max(most, v)
    }
    expect(least).toBeGreaterThanOrEqual(SEA_GLOW_PATCH_FLOOR - 1e-9)
    expect(most).toBeLessThanOrEqual(1 + 1e-9)
    // Some bays are better than others.
    expect(most - least).toBeGreaterThan(0.3)
  })

  it('meet across the seam of a wrapping world', () => {
    for (const size of [1024, 2048, 4096]) {
      const p = seaGlowPatches(ARCHIPELAGO, 5, 3, size)
      for (let t = -size / 2; t < size / 2; t += 97) {
        expect(seaGlowPatch(t + size, 40, p)).toBeCloseTo(seaGlowPatch(t, 40, p), 6)
        expect(seaGlowPatch(40, t + size, p)).toBeCloseTo(seaGlowPatch(40, t, p), 6)
      }
    }
    const open = seaGlowPatches(ARCHIPELAGO, 5, 3, 0)
    for (const k of [open.kx, open.kxWarp, open.kz, open.kzWarp]) expect(Number.isFinite(k) && k > 0).toBe(true)
  })
})

describe('the gate the sea shaders read', () => {
  const settings = (over: Record<string, number>) => ({ size: 2048, settings: { dry: 0, kind: 1, look: ARCHIPELAGO, ...over } }) as unknown as Parameters<typeof setSeaGlowWorld>[0]
  afterEach(() => {
    params.set(seaGlowFrequency.def.id, seaGlowFrequency.def.default)
    params.set(waterSeaGlow.def.id, waterSeaGlow.def.default)
    params.set('world.seaKind', 1)
    params.set(waterSeaFrozen.def.id, false)
    setSeaGlowWorld(null)
  })

  it('is 0 as shipped, so the sea is drawn as it was', () => {
    setSeaGlowWorld(settings({}))
    expect(updateSeaGlow(ARCHIPELAGO, 1, 5, MIDNIGHT)).toBe(0)
    expect(seaGlowUniforms.gate.value).toBe(0)
  })

  it('opens on a glow night on a salt sea and closes for day, lava, ice, a dry world, a lake and the brightness at 0', () => {
    params.set(seaGlowFrequency.def.id, 1)
    params.set('world.seaKind', 1)
    setSeaGlowWorld(settings({}))
    expect(updateSeaGlow(ARCHIPELAGO, 1, 5, MIDNIGHT)).toBeGreaterThan(0)
    expect(seaGlowUniforms.gate.value).toBeGreaterThan(0)
    expect(updateSeaGlow(ARCHIPELAGO, 1, 5, 0.7)).toBe(0)

    params.set('world.seaKind', 0)
    expect(updateSeaGlow(ARCHIPELAGO, 1, 5, MIDNIGHT), 'lava sea').toBe(0)
    params.set('world.seaKind', 1)
    params.set('world.seaFrozen', true)
    expect(updateSeaGlow(ARCHIPELAGO, 1, 5, MIDNIGHT), 'frozen sea').toBe(0)
    params.set('world.seaFrozen', false)

    setSeaGlowWorld(settings({ dry: 1 }))
    expect(updateSeaGlow(ARCHIPELAGO, 1, 5, MIDNIGHT), 'dry world').toBe(0)
    // The Sierra's mountain lake (glacialBasin.ts isSierra): Alpine kind, ascent 1, relief 3.
    setSeaGlowWorld(settings({ kind: 2, alpineAscent: 1, alpineRelief: 3 }))
    expect(updateSeaGlow(ARCHIPELAGO, 1, 5, MIDNIGHT), 'mountain lake').toBe(0)
    setSeaGlowWorld(null)
    expect(updateSeaGlow(ARCHIPELAGO, 1, 5, MIDNIGHT), 'no world').toBe(0)

    setSeaGlowWorld(settings({}))
    params.set(waterSeaGlow.def.id, 0)
    expect(updateSeaGlow(ARCHIPELAGO, 1, 5, MIDNIGHT), 'brightness 0').toBe(0)
  })

})
