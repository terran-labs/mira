/**
 * Regression invariants for wrap-seam continuity in `lavaPass` (`src/world/terrain/lava.ts`)
 * and multi-biome determinism:
 * - Hot springs must stay clear of the +-size/2 tile boundary by their full carved/rimmed
 *   footprint (`desert.7777` had a 1.85 m seam step and `desert.90210` had a 21.11 m cliff).
 * - River bank levees and basin rims that reach a tile boundary (`ice.2` had a 1.94 m step)
 *   must wrap toroidally across opposite edges so the wrap seam stays continuous.
 * - Terrain generation must be bit-identical across repeats without calling `Math.random()`.
 */
import { describe, expect, it } from 'vitest'
import { applyPlanet } from '../../src/world/planets'
import { generateTerrain, terrainChecksum } from '../../src/world/terrain/generate'
import { currentTerrainSettings } from '../../src/world/terrain/settings'

function maxRawSeamDelta(heights: Float32Array, n: number): number {
  let maxD = 0
  for (let i = 0; i < n; i++) {
    const dz = Math.abs(heights[i] - heights[(n - 1) * n + i])
    const dx = Math.abs(heights[i * n] - heights[i * n + n - 1])
    if (dz > maxD) maxD = dz
    if (dx > maxD) maxD = dx
  }
  return maxD
}

describe('lavaPass wrap-seam continuity and multi-seed determinism', () => {
  it('keeps raw wrap-seam height delta < 0.5 m on desert.7777, desert.90210, and ice.2', () => {
    for (const [planetId, seed] of [['desert', 7777], ['desert', 90210], ['ice', 2]] as const) {
      applyPlanet(planetId, seed, { fresh: false })
      const d = generateTerrain(seed, currentTerrainSettings())
      const seam = maxRawSeamDelta(d.heights, d.resolution)
      expect(seam, `${planetId}.${seed} raw seam delta`).toBeLessThan(0.5)
      // Verify no hot spring center sits close enough to the edge for its rim to cross +-size/2.
      const half = d.size * 0.5
      for (const p of d.lava.pools) {
        if (!p.hotSpring) continue
        expect(Math.max(Math.abs(p.x), Math.abs(p.z)) + p.radius + 18).toBeLessThan(half)
      }
    }
  })

  it('produces bit-identical heights without touching Math.random()', () => {
    applyPlanet('desert', 90210, { fresh: false })
    const settings = currentTerrainSettings()
    const origRandom = Math.random
    Math.random = () => { throw new Error('Math.random() must not be called in generateTerrain') }
    try {
      const a = generateTerrain(90210, settings)
      const b = generateTerrain(90210, settings)
      expect(terrainChecksum(a)).toBe(terrainChecksum(b))
      expect(a.heights).toEqual(b.heights)
      expect(a.lava).toEqual(b.lava)
    } finally {
      Math.random = origRandom
    }
  })
})
