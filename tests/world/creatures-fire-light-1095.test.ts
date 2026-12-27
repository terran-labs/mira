import { Vector4 } from 'three/webgpu'
import { expect, it } from 'vitest'
import { fireLightAt } from '../../src/world/creatures/fireLight'
import type { TerrainData } from '../../src/world/terrain/generate'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { fireBaseGround } from '../../src/world/terrain/fireFlora/layout'
import { settingsForRecipe } from '../../src/world/planetMap'
import { PLANETS } from '../../src/world/planetRecipes'
import { singerPlace } from '../../src/world/chime/sites'
import { sharedTerrain } from './sharedTerrain'

it('loses the warm reflection behind a ridge and away from the lava', () => {
  // A cold, level road with a pool just beyond its end.
  const flat = new Float32Array(9)
  const land = new HeightSampler({ cell: 64, resolution: 3, size: 128, heights: flat, roadDist: flat } as TerrainData)
  const banks = { worldSize: 128, strips: [], discs: [{ x: 10, z: 0, radius: 10, surface: 0 }] }
  const see = (distance: number) => fireLightAt(land, banks, -distance, 2, 0, false, new Vector4())
  const near = see(5), far = see(20)
  expect(near.x).toBeGreaterThan(0)
  expect(near.y).toBeLessThan(0)
  expect(near.w).toBeGreaterThan(far.w)
  expect(far.w).toBeGreaterThan(0)
  expect(see(35).w).toBe(0)
  land.heightAt = x => Math.abs(x+2) < 1 ? 5 : 0
  expect(see(5).w).toBe(0)
})

it('finds the hot glass by the singer even on a dry court well away from a bank', () => {
  const data = sharedTerrain(982014, settingsForRecipe(PLANETS.find(p => p.id === 'volcanic')!))
  const land = new HeightSampler(data), { x, y, z } = singerPlace(data)!
  const { banks } = fireBaseGround(land)
  for (const half of [true, false]) {
    const light = fireLightAt(land, banks, x, y+1.5, z, half, new Vector4())
    expect(light.w).toBeGreaterThan(0)
    expect(light.y).toBeLessThan(0)
  }
})
