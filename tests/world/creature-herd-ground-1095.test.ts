/**
 * The herds plan on ground that leaves the Chime her glass and the two paths she walks (#1095). The bug this catches: a join
 * handed them the ground with only trees and rocks taken out, so that Fire's herd could be planned through the glass.
 */
import { expect, it, vi } from 'vitest'
import { canonicalSeed } from '../../shared/publicWorldIdentity'
import { Keepsakes } from '../../src/world/creatures/keepsakes'
import type { WorldFaunaContext } from '../../src/world/creatures/worldFauna'
import { chimeObstacles, singerClearings } from '../../src/world/chime/sites'
import { applyPlanet } from '../../src/world/planets'
import { generateTerrain } from '../../src/world/terrain/generate'
import { ProceduralTerrain } from '../../src/world/terrain/ProceduralTerrain'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { currentTerrainSettings } from '../../src/world/terrain/settings'

const handed = vi.hoisted(() => [] as unknown[])
vi.mock('../../src/world/creatures/cast', async original => ({
  ...await original<typeof import('../../src/world/creatures/cast')>(), castSteps: function* (ctx: unknown) { handed.push(ctx) },
}))

it("the ground Fire's herds plan on refuses the Chime's plates and her paths", () => {
  const seed = canonicalSeed('volcanic')
  applyPlanet('volcanic', seed, { nameSeed: 1, fresh: true })
  const data = generateTerrain(seed, currentTerrainSettings()), plates = chimeObstacles(data, 'steer'), paths = singerClearings(data)
  expect(plates.length, 'plates on the public world').toBeGreaterThan(0)
  expect(paths.length, 'paths on the public world').toBe(2)
  const terrain = Object.assign(Object.create(ProceduralTerrain.prototype), {
    data, sampler: new HeightSampler(data), marsRocks: { obstacles: () => [] }, grottos: { laid: () => [] },
    leads: { plan: null }, faunaKeep: new Keepsakes(),
    volcanics: { banks: [] },
  }) as { refreshFauna(): void; fireRefresh: { now(): void }; faunaClear(x: number, z: number, r: number): boolean }
  terrain.refreshFauna()
  terrain.fireRefresh.now()
  const { clear } = handed[0] as WorldFaunaContext
  for (const { x, z } of [...plates, ...paths]) {
    // Nothing else stands there in this bare world, so it is the Chime's own ground that is refused.
    expect(terrain.faunaClear(x, z, .5), `trees and rocks leave ${x}, ${z} free`).toBe(true)
    expect(clear!(x, z, .5), `the herds are kept off ${x}, ${z}`).toBe(false)
  }
})
