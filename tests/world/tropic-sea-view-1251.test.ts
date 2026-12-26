/**
 * Tropic arrivals greet the player with the sea ahead (#1251).
 *
 * On f8378fd53 (v26.12.2601), landing on the Tropic set the car on a harbour lane behind the crest
 * of the beach: 0 of 41 seeds (including public seed 8526 and all nine hard seeds named on #1251)
 * showed the sea from the real chase camera.
 *
 * These invariants verify that Tropic places a flush coastal balcony with an unobstructed sea view
 * measured from the exact chase camera pinhole (CHASE_STAND + smartArmLift) across public seed 8526,
 * the pictured worlds, and the hard worlds, keeps the harbour to the side or behind, stays
 * deterministic across calls, and leaves every other planet untouched.
 */
import { describe, expect, it } from 'vitest'
import { canonicalSeed } from '../../shared/publicWorldIdentity'
import { seaFromChaseCamera } from '../../src/world/architecture/shoreLanding'
import { curveParam } from '../../src/world/curveParam'
import { settingsForRecipe } from '../../src/world/planetMap'
import { planetById } from '../../src/world/planets'
import { arrivalView } from '../../src/world/terrain/arrivalView'
import { generateTerrain } from '../../src/world/terrain/generate'
import { PAD_DECK_RADIUS } from '../../src/world/terrain/roadConstants'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { baseParts, materializationPointOf } from '../../src/world/terrain/spawn'

const TROPIC = settingsForRecipe(planetById('archipelago')!)
const KEY_SEEDS = [
  canonicalSeed('archipelago'), // public seed 8526
  41, 92109, 12919,             // pictured seeds on #1251
  1, 1009, 20838, 52514, 76271, 115866, 131704, // hard seeds from #1251
]

function realCameraSeaView(sampler: HeightSampler, x: number, z: number, heading: number) {
  const bend = curveParam.def.default * Math.sqrt(Math.PI) / sampler.data.size
  const floor = sampler.heightAt(x, z)
  const carDx = -Math.sin(heading), carDz = -Math.cos(heading)
  const rays = [-15, -7.5, 0, 7.5, 15].map(deg => {
    const a = heading + deg * Math.PI / 180
    return seaFromChaseCamera(
      (u, v) => sampler.heightAt(u, v), x, z, floor, carDx, carDz, 0, bend, false, undefined, -Math.sin(a), -Math.cos(a),
    )
  })
  return {
    armClear: rays.every(r => r !== null),
    avgShown: rays.every(Boolean) ? rays.reduce((s, r) => s + r!.shown, 0) / rays.length : 0,
    centerShown: rays[2]?.shown ?? 0,
    centerShore: rays[2]?.shore ?? 0,
    maxWall: rays.every(Boolean) ? Math.max(...rays.map(r => r!.wall)) : 90,
  }
}

describe('Tropic landing sea sightline (#1251)', () => {
  it.each(KEY_SEEDS)('shows an unobstructed sea view from the real chase camera on arrival: seed %i', seed => {
    const data = generateTerrain(seed, TROPIC)
    const sampler = new HeightSampler(data)
    const spot = materializationPointOf(sampler)
    const sb = data.spaceBases?.[0]
    expect(sb?.featured?.terrace, `seed ${seed} coastal balcony`).toBeDefined()

    // Arrival disc stays completely flush (< 2 cm relief) across PAD_DECK_RADIUS.
    const floor = sampler.heightAt(spot.x, spot.z)
    let relief = 0
    for (let r = PAD_DECK_RADIUS; r > 0; r -= 0.5) {
      for (let i = 0; i < 48; i++) {
        const a = i * Math.PI / 24
        relief = Math.max(relief, Math.abs(sampler.heightAt(spot.x + r * Math.cos(a), spot.z + r * Math.sin(a)) - floor))
      }
    }
    expect(relief, `seed ${seed} flat pad disc`).toBeLessThan(0.02)

    const { armClear, avgShown, centerShown, centerShore, maxWall } = realCameraSeaView(sampler, spot.x, spot.z, spot.heading)
    expect(armClear, `seed ${seed} chase camera arm unobstructed`).toBe(true)
    expect(avgShown, `seed ${seed} avg sea degrees from chase camera`).toBeGreaterThanOrEqual(1.6)
    expect(centerShown, `seed ${seed} centre sea degrees from chase camera`).toBeGreaterThanOrEqual(1.6)
    expect(centerShore, `seed ${seed} dry ground before beach`).toBeGreaterThanOrEqual(22)
    expect(maxWall, `seed ${seed} no wall ahead`).toBeLessThan(12)

    const view = arrivalView(sampler, spot.x, spot.z, spot.heading, baseParts(sampler))
    expect(view.hemmed, `seed ${seed} not hemmed`).toBe(false)
  }, 15_000)

  it('gives public seed 8526 and pictured seed 41 a generous ocean band (>= 3.5 deg) from the real chase camera', () => {
    for (const seed of [canonicalSeed('archipelago'), 41]) {
      const data = generateTerrain(seed, TROPIC)
      const sampler = new HeightSampler(data)
      const spot = materializationPointOf(sampler)
      const { avgShown, centerShown } = realCameraSeaView(sampler, spot.x, spot.z, spot.heading)
      expect(avgShown, `seed ${seed} avg sea degrees`).toBeGreaterThanOrEqual(3.5)
      expect(centerShown, `seed ${seed} centre sea degrees`).toBeGreaterThanOrEqual(3.5)
    }
  }, 20_000)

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
