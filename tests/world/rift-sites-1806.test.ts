import { expect, it } from 'vitest'
import { canonicalNameSeed } from '../../shared/publicWorldIdentity'
import { applyPlanet } from '../../src/world/planets'
import { snapSeaLevel } from '../../src/world/seaLevel'
import { finishRift } from '../../src/world/riftTraffic/plan'
import { applyRealHoleOpenings } from '../../src/world/terrain/caves/realHoles'
import { generateTerrain } from '../../src/world/terrain/generate'
import { sealSeam } from '../../src/world/terrain/sampler'
import { currentTerrainSettings } from '../../src/world/terrain/settings'
import { riftPlanningSea } from '../../src/world/terrain/terrainWorkerClient'

it('connects Spoketown and the port when the first sites have no usable road', () => {
  const seed = 1020
  applyPlanet('ares', seed, { fresh: true, nameSeed: canonicalNameSeed('ares'), resetWorld: true })
  snapSeaLevel()
  const data = generateTerrain(seed, currentTerrainSettings())
  sealSeam(data)
  applyRealHoleOpenings(data)
  finishRift(data, riftPlanningSea())
  expect(data.riftStart).toBeDefined()
  expect(data.riftTraffic?.town).toBeDefined()
  expect(data.riftTraffic?.plots?.length).toBeGreaterThan(0)
  expect(data.riftTraffic?.port).toBeDefined()
  expect(data.riftTraffic?.points.length).toBeGreaterThan(0)
})
