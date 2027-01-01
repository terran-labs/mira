import { expect, it, vi } from 'vitest'
import { canonicalNameSeed } from '../../shared/publicWorldIdentity'
import { applyPlanet } from '../../src/world/planets'
import { finishRift } from '../../src/world/riftTraffic/plan'
import * as race from '../../src/world/riftTraffic/raceCrater'
import { snapSeaLevel } from '../../src/world/seaLevel'
import { applyRealHoleOpenings } from '../../src/world/terrain/caves/realHoles'
import { generateTerrain } from '../../src/world/terrain/generate'
import { ROAD_FLAT_HALF } from '../../src/world/terrain/roads'
import { sealSeam } from '../../src/world/terrain/sampler'
import { currentTerrainSettings } from '../../src/world/terrain/settings'
import { riftPlanningSea } from '../../src/world/terrain/terrainWorkerClient'

it.each([1018, 679662])('keeps the drive out of the Rift bowl dry and clear on %i', (seed) => {
  applyPlanet('ares', seed, { fresh: true, nameSeed: canonicalNameSeed('ares'), resetWorld: true })
  snapSeaLevel()
  const data = generateTerrain(seed, currentTerrainSettings())
  sealSeam(data)
  applyRealHoleOpenings(data)
  const sea = riftPlanningSea()
  // Capture the finished streets and cuts just before the extra earthwork.
  const build = race.shapeRaceCrater
  let before!: Float32Array
  const spy = vi.spyOn(race, 'shapeRaceCrater').mockImplementationOnce((terrain, level) => {
    before = terrain.heights.slice()
    return build(terrain, level)
  })
  try {
    finishRift(data, sea)
  } finally {
    spy.mockRestore()
  }
  const crater = data.raceCrater
  expect(crater).toBeDefined()
  if (!crater) return
  const { heights, size, resolution } = data
  let change = 0,
    clearance = Infinity,
    lowest = Infinity
  for (let i = 0; i < heights.length; i++) {
    if (heights[i] === before[i]) continue
    change = Math.max(change, Math.abs(heights[i] - before[i]))
    clearance = Math.min(clearance, data.roadDist[i])
    lowest = Math.min(lowest, heights[i], before[i])
  }
  expect(change).toBeGreaterThan(0)
  expect(change).toBeLessThanOrEqual(race.MAX_RACE_CUT)
  expect(clearance).toBeGreaterThanOrEqual(ROAD_FLAT_HALF)
  expect(lowest).toBeGreaterThan(sea)
  expect(heights.subarray(0, resolution)).toEqual(heights.subarray(-resolution))
  for (let row = 0; row < resolution; row++) {
    expect(heights[row * resolution]).toBe(heights[(row + 1) * resolution - 1])
  }
  for (const rock of data.marsRocks ?? []) {
    expect(race.onRaceCourse(crater, size, rock.x, rock.z, rock.radius)).toBe(false)
  }
})
