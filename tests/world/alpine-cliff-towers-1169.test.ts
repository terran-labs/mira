/**
 * Cliff pieces are faces of a mountain, not towers on it (#1169). A piece is about 60 m wide, and one
 * set to the height of a summit a few metres wide stood on the peak like a sea stack: 41 of 115 on seed
 * 349433 stood over 15 m clear of the ground behind them, the worst 97 m.
 */
import { afterAll, expect, it } from 'vitest'
import { applyPlanet } from '../../src/world/planets'
import { composeBands } from '../../src/world/terrain/alpineCliffs/bands'
import { generateTerrain } from '../../src/world/terrain/generate'
import { plantAlpineOutcroppings } from '../../src/world/terrain/outcropRecipes'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { currentTerrainSettings } from '../../src/world/terrain/settings'

afterAll(() => applyPlanet('volcanic', 1, { nameSeed: 0 }))

it.each([349433, 894493])('seed %i: every cliff piece has the mountain behind it', seed => {
  applyPlanet('alpine', seed, { nameSeed: 0, fresh: true })
  const data = generateTerrain(seed, currentTerrainSettings())
  const sampler = new HeightSampler(data)
  const pieces = composeBands(sampler, plantAlpineOutcroppings(data, sampler))
  expect(pieces.length).toBeGreaterThan(0)
  for (const p of pieces) {
    const nx = Math.sin(p.yaw), nz = Math.cos(p.yaw), back = p.sz * 1.1
    // The middle of three spots along its back, so that one gully behind it is not a fault.
    const behind = [-0.6, 0, 0.6].map(k => sampler.heightAt(p.x - nx * back + nz * p.sx * k, p.z - nz * back - nx * p.sx * k)).sort((a, b) => a - b)[1]
    expect(p.topY - behind, `piece at ${p.x.toFixed(0)}, ${p.z.toFixed(0)}`).toBeLessThan(20)
  }
})
