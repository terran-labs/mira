/**
 * What grows in a base's yard moves nothing else on Glacial (#542).
 *
 * The bug this catches: every plant's place came off one run of random numbers, so the first pine let into a
 * yard moved every later one on the planet. The Yeti family walks round those trunks, and plans its camp by them.
 * Every cell rolls its own now (#1383); a yard must still take nothing from the plants outside it.
 */
import { expect, it } from 'vitest'
import { applyPlanet } from '../../src/world/planets'
import { snapSeaLevel } from '../../src/world/seaLevel'
import { generateTerrain } from '../../src/world/terrain/generate'
import { planGlacialFlora } from '../../src/world/terrain/glacialFlora/glacialPlacement'
import { HeightSampler, sealSeam } from '../../src/world/terrain/sampler'
import { currentTerrainSettings } from '../../src/world/terrain/settings'

it('leaves every plant outside the yard where it was', () => {
  let grew = 0
  for (const seed of [1, 5, 6]) {
    applyPlanet('ice', seed, { nameSeed: 1, resetWorld: true, fresh: true })
    snapSeaLevel()
    const data = generateTerrain(seed, currentTerrainSettings())
    sealSeam(data)
    // Without its plan a base takes up its whole lot, so nothing grows in it.
    const bare = planGlacialFlora(new HeightSampler({ ...data, spaceBases: data.spaceBases?.map(b => ({ ...b, plan: undefined })) }))
    const grown = planGlacialFlora(new HeightSampler(data))
    expect(bare.length, 'plants on the planet').toBeGreaterThan(200)
    expect(grown.slice(0, bare.length), `world ${seed}`).toEqual(bare)
    grew += grown.length - bare.length
  }
  expect(grew, 'plants in the three yards').toBeGreaterThan(0)
}, 60_000)
