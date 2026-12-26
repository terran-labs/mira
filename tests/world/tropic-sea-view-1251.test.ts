/**
 * Tropic arrivals greet the player with the sea ahead (#1251).
 *
 * On f8378fd53 (v26.12.2601), landing on the Tropic set the car on a harbour lane behind the crest
 * of the beach: 0 of 41 seeds (including public seed 8526 and all nine hard seeds named on #1251)
 * showed the sea in the landing view.
 *
 * These invariants verify that Tropic places a level shore terrace with an unobstructed sea view
 * across public seed 8526 and the hard worlds, keeps the harbour to the side or behind, stays
 * deterministic across calls, and leaves every other planet untouched.
 */
import { describe, expect, it } from 'vitest'
import { canonicalSeed } from '../../shared/publicWorldIdentity'
import { seaAlong } from '../../src/world/architecture/shoreLanding'
import { curveParam } from '../../src/world/curveParam'
import { settingsForRecipe } from '../../src/world/planetMap'
import { planetById } from '../../src/world/planets'
import { arrivalView } from '../../src/world/terrain/arrivalView'
import { generateTerrain } from '../../src/world/terrain/generate'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { baseParts, materializationPointOf } from '../../src/world/terrain/spawn'

const TROPIC = settingsForRecipe(planetById('archipelago')!)
const HARD_AND_KEY_SEEDS = [
  canonicalSeed('archipelago'), // public seed 8526
  41, 92109, 12919,             // pictured seeds on #1251
  1, 13, 1009, 20838, 52514, 76271, 107947, 115866, 131704, // the 9 hard seeds named on #1251
]

function seaAheadDegrees(sampler: HeightSampler, x: number, z: number, heading: number) {
  const bend = curveParam.def.default * Math.sqrt(Math.PI) / sampler.data.size
  const eye = sampler.heightAt(x, z) + 3
  const rays = [-15, -7.5, 0, 7.5, 15].map(deg => {
    const a = heading + deg * Math.PI / 180
    return seaAlong((u, v) => sampler.heightAt(u, v), x, z, eye, -Math.sin(a), -Math.cos(a), 0, bend)
  })
  return {
    avgShown: rays.reduce((s, r) => s + r.shown, 0) / rays.length,
    centerShown: rays[2].shown,
    minShore: Math.min(...rays.map(r => r.shore)),
    maxWall: Math.max(...rays.map(r => r.wall)),
  }
}

describe('Tropic landing sea sightline (#1251)', () => {
  it.each(HARD_AND_KEY_SEEDS)('shows an unobstructed sea view on arrival: seed %i', seed => {
    const data = generateTerrain(seed, TROPIC)
    const sampler = new HeightSampler(data)
    const spot = materializationPointOf(sampler)
    const sb = data.spaceBases?.[0]
    expect(sb?.featured?.terrace, `seed ${seed} terrace`).toBeDefined()

    const { avgShown, centerShown, minShore, maxWall } = seaAheadDegrees(sampler, spot.x, spot.z, spot.heading)
    expect(avgShown, `seed ${seed} avg sea degrees`).toBeGreaterThanOrEqual(2.5)
    expect(centerShown, `seed ${seed} centre sea degrees`).toBeGreaterThanOrEqual(2.5)
    expect(minShore, `seed ${seed} water not at bumper`).toBeGreaterThanOrEqual(45)
    expect(maxWall, `seed ${seed} no wall ahead`).toBeLessThan(12)

    const view = arrivalView(sampler, spot.x, spot.z, spot.heading, baseParts(sampler))
    expect(view.hemmed, `seed ${seed} not hemmed`).toBe(false)
    expect(view.closed, `seed ${seed} not closed`).toBe(false)
    expect(view.kept, `seed ${seed} sea heading kept by arrivalView`).toBe(true)
  }, 15_000)

  it('produces identical landing coordinates and heading for every player in the same world', () => {
    const seed = canonicalSeed('archipelago')
    const a = materializationPointOf(new HeightSampler(generateTerrain(seed, TROPIC)))
    const b = materializationPointOf(new HeightSampler(generateTerrain(seed, TROPIC)))
    expect(b).toEqual(a)
  }, 15_000)

  it('does not add a shore terrace to any non-Tropic planet', () => {
    for (const id of ['alpine', 'desert', 'ice'] as const) {
      const data = generateTerrain(canonicalSeed(id), settingsForRecipe(planetById(id)!))
      expect(data.spaceBases?.[0]?.featured?.terrace, id).toBeUndefined()
    }
  }, 20_000)
})
