import { describe, expect, it } from 'vitest'
import { paintCombinedDesertMap, paintPlanetMap, settingsForRecipe } from '../../src/world/planetMap'
import { planetById } from '../../src/world/planetRecipes'
import { DESERT_PROTOTYPE, desertDuneHeight, desertErgAt, desertProvinces } from '../../src/world/terrain/desertProvinces'
import { generateTerrain, shapeHeight, shapePass, terrainChecksum } from '../../src/world/terrain/generate'
import { ROAD_FLAT_HALF } from '../../src/world/terrain/roadConstants'
import { HeightSampler, sealSeam } from '../../src/world/terrain/sampler'
import { combinedDesertSettings, hasMarsOceans } from '../../src/world/terrain/settings'

const mars = settingsForRecipe(planetById('ares')!)

describe('private combined Desert', () => {
  it('wraps the provinces and ridges and leaves a shield-sized rock province', () => {
    const size = 2048
    const shieldZ = -260
    const field = desertProvinces(1947, shieldZ, 480, size)
    let bare = 0, sandy = 0
    for (let z = -size / 2; z < size / 2; z += 64) {
      for (let x = -size / 2; x < size / 2; x += 64) {
        const erg = desertErgAt(x, z, size, field)
        expect(desertErgAt(x + size, z - size, size, field)).toBeCloseTo(erg, 8)
        expect(desertDuneHeight(x - size, z + size, size, field)).toBeCloseTo(desertDuneHeight(x, z, size, field), 8)
        if (erg === 0) bare++
        if (erg === 1) sandy++
      }
    }
    expect(bare).toBeGreaterThan(64)
    expect(sandy).toBeGreaterThan(64)
    expect(desertErgAt(0, shieldZ, size, field)).toBe(0)
    expect(desertErgAt(400, shieldZ, size, field)).toBe(0)
  })

  it('preserves water basins, dry roads and the shield in the combined terrain', () => {
    const seed = 4
    const original = generateTerrain(seed, mars)
    const settings = combinedDesertSettings(mars)
    const data = generateTerrain(seed, settings)
    sealSeam(data)
    const sampler = new HeightSampler(data)
    expect(hasMarsOceans(data.settings)).toBe(true)
    expect(data.settings.dry).toBe(0)
    expect(data.layout.massif).toBe(1)
    expect(data.layout.volcano).toEqual(original.layout.volcano)
    expect(data.layout.mesas).toHaveLength(0)
    expect(data.layout.peaks).toHaveLength(0)
    expect(data.lava).toEqual({ lake: null, rivers: [], pools: [] })
    expect(terrainChecksum(data)).not.toBe(terrainChecksum(original))
    expect(original.layout.desert).toBeUndefined()
    expect(mars.combinedDesert).toBeUndefined()

    const sea = DESERT_PROTOTYPE.sea
    let wet = 0, wetRoad = 0
    for (let i = 0; i < data.heights.length; i++) {
      if (data.heights[i] >= sea) continue
      wet++
      if (data.roadDist[i] <= ROAD_FLAT_HALF) wetRoad++
    }
    expect(wet).toBeGreaterThan(0)
    expect(wet).toBeLessThan(data.heights.length / 20)
    expect(wetRoad).toBe(0)
    expect(data.roads.length).toBeGreaterThan(0)
    for (const pad of data.layout.spawns) expect(sampler.heightAt(pad.x, pad.z)).toBeGreaterThan(sea)
  })

  it('uses the same shape for the analytic sampler and the shaped grid', () => {
    const settings = combinedDesertSettings(mars)
    const { layout, heights, resolution, cell, size } = generateTerrain(49, settings, { resolution: 65, passes: [shapePass] })
    for (const [ix, iz] of [[1, 1], [8, 26], [24, 32], [56, 48], [63, 63]]) {
      const x = ix * cell - size / 2, z = iz * cell - size / 2
      expect(shapeHeight(layout, settings, x, z)).toBeCloseTo(heights[iz * resolution + ix], 3)
    }
  })

  it('changes the globe only through the explicit preview painter', () => {
    const original = paintPlanetMap('ares', 4, 64, 32, {}, 65)
    const combined = paintCombinedDesertMap(4, 64, 32, 65)
    expect(combined.data).not.toEqual(original.data)
    expect(combined.data).toEqual(paintCombinedDesertMap(4, 64, 32, 65).data)
    expect(original.data).toEqual(paintPlanetMap('ares', 4, 64, 32, {}, 65).data)
  })
})
