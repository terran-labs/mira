import { describe, expect, it } from 'vitest'
import { canonicalSeed } from '../../shared/publicWorldIdentity'
import { settingsForRecipe } from '../../src/world/planetMap'
import { planetById } from '../../src/world/planetRecipes'
import { generateTerrain, terrainChecksum } from '../../src/world/terrain/generate'
import { HeightSampler, sealSeam } from '../../src/world/terrain/sampler'
import { ROAD_FLAT_HALF } from '../../src/world/terrain/roadConstants'
import { buildSeabedLifeLayout } from '../../src/world/terrain/SeabedLife'
import { worldReefLayout } from '../../src/world/terrain/benthic'

const mars = planetById('ares')!
const settings = settingsForRecipe(mars)
const sea = Number(mars.values['world.lavaAltitude'])

describe('Mars oceans', () => {
  it.each([canonicalSeed('ares'), 4, 42, 12345])('leaves seed %i mostly dry, with water in its low basins', seed => {
    const data = generateTerrain(seed, settings)
    sealSeam(data)
    const sampler = new HeightSampler(data)
    let wetCells = 0
    let submergedRoadCells = 0
    for (let i = 0; i < data.heights.length; i++) {
      if (data.heights[i] >= sea) continue
      wetCells++
      if (data.roadDist[i] <= ROAD_FLAT_HALF) submergedRoadCells++
    }
    expect(wetCells).toBeGreaterThan(0)
    expect(wetCells / data.heights.length).toBeLessThan(0.05)
    expect(submergedRoadCells).toBe(0)
    for (const pad of data.layout.spawns) expect(sampler.heightAt(pad.x, pad.z)).toBeGreaterThan(sea)
    // No water feature of any kind; what else the record carries (its tile's size) is no concern here.
    expect(data.lava).toMatchObject({ lake: null, rivers: [], pools: [] })
    expect(data.settings.dry).toBe(0)
  })

  it('keeps the dry Mars heightfield, roads and landmark on the same seed', () => {
    const wet = generateTerrain(4, settings)
    const dry = generateTerrain(4, { ...settings, marsOceans: 0, dry: 1 })
    expect(terrainChecksum(wet)).toBe(terrainChecksum(dry))
    expect(wet.roads).toEqual(dry.roads)
    // The shield road layout retains its dry outlet direction without filling it with water.
    expect(wet.layout.spillway).toEqual(dry.layout.spillway)
    expect(wet.monument).toEqual(dry.monument)
  })

  it('leaves the Martian seabed barren', () => {
    const data = generateTerrain(4, settings)
    const layout = buildSeabedLifeLayout(data, sea, 1, false, true)
    expect(Object.values(layout).every(items => items.length === 0)).toBe(true)
    expect(worldReefLayout(data, sea).instances).toHaveLength(0)
  })
})
