import { describe, expect, it } from 'vitest'
import { applyPlanet } from '../../src/world/planets'
import { generateTerrain } from '../../src/world/terrain/generate'
import { currentTerrainSettings } from '../../src/world/terrain/settings'
import { waterBodyAt } from '../../src/world/water/waterBody'

describe('waterBodyAt wrap-seam continuity', () => {
  it('resolves the same inland lake/pool water body across wrapped world tiles (±size)', () => {
    applyPlanet('alpine', 4, { fresh: true })
    const data = generateTerrain(4, currentTerrainSettings())
    const lake = data.inlandLakes?.[0] ?? data.lava.pools[0]
    expect(lake).toBeDefined()
    const ground = lake!.surface - 5
    const canonical = waterBodyAt(data, lake!.x, lake!.z, ground, -Infinity, 1)
    expect(canonical).not.toBeNull()
    expect(canonical!.elevation).toBeCloseTo(lake!.surface, 4)

    for (const [ox, oz] of [[data.size, 0], [-data.size, 0], [0, data.size], [data.size, -data.size]] as const) {
      const wrapped = waterBodyAt(data, lake!.x + ox, lake!.z + oz, ground, -Infinity, 1)
      expect(wrapped?.id, `offset (${ox}, ${oz})`).toBe(canonical!.id)
      expect(wrapped?.elevation, `offset (${ox}, ${oz})`).toBe(canonical!.elevation)
    }
  })
})
