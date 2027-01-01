import { expect, it } from 'vitest'
import { canonicalNameSeed, canonicalSeed } from '../../shared/publicWorldIdentity'
import { applyPlanet } from '../../src/world/planets'
import { CLEAR_LANE_HALF, clearLaneDistance, toLocal } from '../../src/world/terrain/caves/cavernShape'
import { generateTerrain } from '../../src/world/terrain/generate'
import { plantMouthStones } from '../../src/world/terrain/graniteBoulders/mouthStones'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { currentTerrainSettings } from '../../src/world/terrain/settings'

// A player drives into a cave: no loose stone lies in the lane every cave keeps clear, and none of them stops a wheel.
it('keeps the loose stones of Alpine\'s cave mouths to their walls', () => {
  const seed = canonicalSeed('alpine')
  applyPlanet('alpine', seed, { nameSeed: canonicalNameSeed('alpine'), fresh: true })
  const data = generateTerrain(seed, currentTerrainSettings()), stones = plantMouthStones(data, new HeightSampler(data)), caves = data.caverns ?? []
  expect(caves.length).toBeGreaterThan(0)
  expect(stones.length, 'some stones').toBeGreaterThan(0)
  for (const stone of stones) {
    expect(stone.solid).toBe(false)
    for (const c of caves) {
      const { s, t } = toLocal(c, stone.x, stone.z, { s: 0, t: 0 })
      expect(clearLaneDistance(c, s, t), `a stone in the way at ${stone.x}, ${stone.z}`).toBeGreaterThan(CLEAR_LANE_HALF + stone.sx)
    }
  }
  const near = caves.map(c => stones.filter(s => Math.hypot(s.x - c.x, s.z - c.z) < c.clearRadius + 30).length)
  console.log(`MOUTH STONES ${stones.length} in all, by cave ${near.join(' ')}`)
}, 60_000)
