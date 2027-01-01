import { afterAll, describe, expect, it } from 'vitest'
import { applyPlanet } from '../../src/world/planets'
import '../../src/world/terrain/settings'
import { currentTerrainSettings } from '../../src/world/terrain/settings'
import { generateTerrain } from '../../src/world/terrain/generate'

afterAll(() => applyPlanet('volcanic', 1, { nameSeed: 0 }))

describe('Alpine lakeside cliff cuts', () => {
  it.each([4, 7, 1, 373048, 4242, 856324])('leaves shallow recesses out of current seed %i', seed => {
    applyPlanet('alpine', seed, { fresh: true, nameSeed: 625311224 })
    const data = generateTerrain(seed, currentTerrainSettings())
    expect(data.caverns?.some(c => c.shelter || c.kind === 'burrow')).toBe(false)
    if (seed === 856324) {
      expect(data.caverns?.some(c => Math.hypot(c.x + 391, c.z + 457) < 20)).toBe(false)
      expect(data.caverns?.some(c => c.through && c.loops?.length)).toBe(true)
    }
  })
})
