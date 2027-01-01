import { describe, expect, it } from 'vitest'
import { canonicalSeed } from '../../shared/publicWorldIdentity'
import { lobbyLook } from '../../src/world/lobbyLook'
import { paintPlanetMap, settingsForRecipe } from '../../src/world/planetMap'
import { planetById } from '../../src/world/planets'
import { buildSkyPlanetTile, SKY_TILE_H, SKY_TILE_W } from '../../src/world/sky/skyPlanetAtlas'
import { generateTerrain } from '../../src/world/terrain/generate'
import { glacialFieldPhases, sampleGlacialField } from '../../src/world/terrain/glacialFields'
import { sampleGrid } from '../../src/world/terrain/surface'

const resolution = 65
const mean = (values: number[]) => values.reduce((sum, value) => sum + value, 0) / values.length

describe('Glacial from orbit', () => {
  it('shows bright, neutral snow and cooler opal ice in their own regions', () => {
    const recipe = planetById('ice')!
    const width = 128, height = 64
    const ice = { blue: [] as number[], lightness: [] as number[] }
    const snow = { blue: [] as number[], lightness: [] as number[] }

    for (const seed of [canonicalSeed('ice'), 7, 42]) {
      const terrain = generateTerrain(seed, settingsForRecipe(recipe), { resolution })
      const { data } = paintPlanetMap(recipe.id, seed, width, height, {}, resolution)
      const phases = glacialFieldPhases(seed)
      const { x: summitX, z: summitZ, radius } = terrain.layout.volcano
      const half = terrain.size / 2
      for (let row = height * 3 / 8; row < height * 5 / 8; row++) {
        const z = ((row + 0.5) / height - 0.5) * terrain.size
        for (let column = width / 4; column < width * 3 / 4; column++) {
          const x = (2 * (column + 0.5) / width - 1) * terrain.size
          // The painter includes a separate polar projection of the real summit. Sample the
          // playable band here, away from coasts and that double-projection.
          if (Math.hypot(x - summitX, z - summitZ) < radius) continue
          if (Math.abs(x) >= half || sampleGrid(terrain, terrain.heights, x, z) <= 18) continue
          const byte = (row * width + column) * 4
          if (data[byte + 3] < 250) continue
          const coverage = sampleGlacialField(x, z, terrain.size, phases)
          const patch = coverage > 0.99 ? ice : coverage < 0.01 ? snow : null
          if (!patch) continue
          const r = data[byte], g = data[byte + 1], b = data[byte + 2]
          patch.blue.push(b - r)
          patch.lightness.push((r + g + b) / 3)
        }
      }
    }

    expect(ice.lightness.length).toBeGreaterThan(10)
    expect(snow.lightness.length).toBeGreaterThan(10)
    // Bug (#1441): half the globe was the Moon's grey, as the ground was.
    expect(mean(snow.lightness)).toBeGreaterThan(190)
    expect(mean(snow.lightness)).toBeGreaterThan(mean(ice.lightness))
    expect(mean(ice.blue)).toBeGreaterThan(mean(snow.blue))
  })

  it('uses the public world geography in the sky tile without night emission', () => {
    const tile = buildSkyPlanetTile('ice')
    const globe = paintPlanetMap('ice', canonicalSeed('ice'), SKY_TILE_W, SKY_TILE_H, {}, resolution)
    const expected = Uint8Array.from(globe.data, (value, i) => i % 4 === 3 ? 0 : value)
    expect(tile).toEqual(expected)
  })

  it('does not let the Glacial material alter the natural Moon look', () => {
    const moon = lobbyLook('moon')
    expect(moon.airDepth).toBe(0)
    expect(moon.gloss).toBe(0)
    expect(moon.night).toBe(0)
    expect(lobbyLook('ice').gloss).toBeGreaterThan(moon.gloss)
    expect(lobbyLook('ice').night).toBe(0)
  })
})
