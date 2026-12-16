import { describe, expect, it } from 'vitest'
import { canonicalSeed } from '../../shared/publicWorldIdentity'
import { settingsForRecipe } from '../../src/world/planetMap'
import { planetById } from '../../src/world/planetRecipes'
import { defaultPasses, generateTerrain } from '../../src/world/terrain/generate'
import { glacialFieldPhases, LOOK_GLACIAL, sampleGlacialField } from '../../src/world/terrain/glacialFields'

const glacial = planetById('ice')!
const canonical = canonicalSeed(glacial.id)

describe('Glacial visual regions', () => {
  it('selects Glacial without selecting the Alpine Moon', () => {
    expect(glacial.values['terrain.look']).toBe(LOOK_GLACIAL)
    expect(planetById('moon')?.values['terrain.look']).not.toBe(LOOK_GLACIAL)
  })

  it('makes a seed-stable field with continuous wraps in both tile axes', () => {
    const phases = glacialFieldPhases(canonical)
    expect(glacialFieldPhases(canonical)).toEqual(phases)
    expect(glacialFieldPhases(canonical + 1)).not.toEqual(phases)

    const size = 2048
    let samplesInTransition = 0
    for (let i = 0; i < 64; i++) {
      const x = -size / 2 + 29 * i
      const z = size / 2 - 31 * i
      const mask = sampleGlacialField(x, z, size, phases)
      if (mask > 0 && mask < 1) samplesInTransition++
      expect(mask).toBeGreaterThanOrEqual(0)
      expect(mask).toBeLessThanOrEqual(1)
      expect(sampleGlacialField(x + size, z, size, phases)).toBeCloseTo(mask, 10)
      expect(sampleGlacialField(x, z - size, size, phases)).toBeCloseTo(mask, 10)
    }
    expect(samplesInTransition).toBeGreaterThan(0)
  })

  it.each([canonical, 1, 42])('keeps substantial dry land of both surfaces for seed %s', seed => {
    const settings = settingsForRecipe(glacial)
    // Sample the unmodified elevation shape. The shared visual field only reads X/Z.
    const shape = defaultPasses().find(pass => pass.name === 'shape')!
    const resolution = 65
    const data = generateTerrain(seed, settings, { resolution, passes: [shape] })
    const datum = Number(glacial.values['world.lavaAltitude'])
    const phases = glacialFieldPhases(seed)
    let dry = 0
    let ice = 0
    let rock = 0
    for (let z = 0; z < resolution - 1; z++) {
      for (let x = 0; x < resolution - 1; x++) {
        const i = z * resolution + x
        if (Math.min(data.heights[i], data.heights[i + 1], data.heights[i + resolution], data.heights[i + resolution + 1]) <= datum) continue
        dry++
        const mask = sampleGlacialField((x + 0.5) * data.cell - data.size / 2, (z + 0.5) * data.cell - data.size / 2, data.size, phases)
        if (mask >= 0.9) ice++
        if (mask <= 0.1) rock++
      }
    }
    // Catch a field that puts nearly all of one surface below the sea or off the island.
    expect(ice).toBeGreaterThan(dry * 0.15)
    expect(rock).toBeGreaterThan(dry * 0.15)
  })
})
