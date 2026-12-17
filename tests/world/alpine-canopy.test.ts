import { describe, expect, it } from 'vitest'
import { settingsForRecipe } from '../../src/world/planetMap'
import { PLANETS } from '../../src/world/planets'
import { ALPINE_CROWN_RADIUS } from '../../src/world/terrain/alpineCanopy'
import { ALPINE_VALLEY_SEED, ALPINE_VALLEY_START } from '../../src/world/terrain/alpineValley'
import { SPECIES, TREE_STRIDE } from '../../src/world/terrain/forest'
import { generateTerrain } from '../../src/world/terrain/generate'
import { distanceToPolylineCapped } from '../../src/world/terrain/raster'
import { PAD_VEGETATION_CLEAR, ROAD_SHOULDER } from '../../src/world/terrain/roadConstants'
import { treeContact } from '../../src/world/terrain/trees'

describe('Alpine ascent forest', () => {
  it('plants solid trunks beyond drivable shoulders and keeps the arrival and crest clear', () => {
    const alpine = PLANETS.find(({ id }) => id === 'alpine')!
    const data = generateTerrain(ALPINE_VALLEY_SEED, {
      ...settingsForRecipe(alpine), alpineGranite: 1, alpineValleyPilot: 1, alpineAscent: 1, treeCover: 0.7,
    })
    expect(data.trees.length).toBeGreaterThan(0)
    expect(data.alpineAscent?.crest).toBeDefined()
    const crest = data.alpineAscent!.crest
    let blockedRoad = false, blockedArrival = false, blockedCrest = false, blockedWater = false
    for (let i = 0; i < data.trees.length; i += TREE_STRIDE) {
      const [x, , z, scale, species] = data.trees.subarray(i, i + TREE_STRIDE)
      const crown = ALPINE_CROWN_RADIUS * scale
      expect([SPECIES.alpineFir, SPECIES.alpineHemlock, SPECIES.alpineKrum]).toContain(species)
      expect(treeContact(species, scale, true)).toBe('solid')
      blockedArrival ||= Math.hypot(x - ALPINE_VALLEY_START.x, z - ALPINE_VALLEY_START.z) < crown + PAD_VEGETATION_CLEAR - 0.001
      blockedCrest ||= Math.hypot(x - crest.x, z - crest.z) < crest.turnRadius + crown
      blockedWater ||= data.lava.pools.some(pool => Math.hypot(x - pool.x, z - pool.z) < pool.radius + crown)
      blockedRoad ||= data.roads.some(road => {
        const shoulder = Math.max(ROAD_SHOULDER, road.width * 0.5) + 5
        return distanceToPolylineCapped(road.points, road.closed, x, z, shoulder + crown) < shoulder + crown - 0.001
      })
    }
    expect({ blockedRoad, blockedArrival, blockedCrest, blockedWater }).toEqual({
      blockedRoad: false, blockedArrival: false, blockedCrest: false, blockedWater: false,
    })
  })
})
