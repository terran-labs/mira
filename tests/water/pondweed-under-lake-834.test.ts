/**
 * Issue #834: bright green tufts stood up out of deep snow beside the frozen tarn of Alpine 894493.
 * They were lake pondweed, planted on any ground below the tarn's level within 18 m of its rim: the
 * outlet's channel, which drops away from the lake and holds no lake water. Pondweed grows only
 * under a lake's own open water, never on dry ground beside it and never under ice.
 */
import { afterEach, describe, expect, it } from 'vitest'
import { wrapDelta } from '../../shared/wrap'
import { params } from '../../shared/params'
import { ALPINE_SIERRA_SETTINGS } from '../../shared/alpineSierra'
import { applyPlanet } from '../../src/world/planets'
import { alpineIceLine } from '../../src/world/terrain/alpineIce'
import { buildSeabedLifeLayout } from '../../src/world/terrain/SeabedLife'
import { currentTerrainSettings } from '../../src/world/terrain/settings'
import { sharedTerrain } from '../world/sharedTerrain'

const saved = params.snapshot('all')
afterEach(() => {
  params.applySnapshot(saved)
  applyPlanet('volcanic', 1)
})

/** Pondweed clumps of a fresh Alpine world, split by whether a lake's own open water stands over them. */
function pondweed(seed: number): { under: number; dry: number; iced: number } {
  applyPlanet('alpine', seed)
  for (const [k, v] of Object.entries(ALPINE_SIERRA_SETTINGS)) params.set(k, v)
  const data = sharedTerrain(seed, currentTerrainSettings())
  const ice = Math.fround(alpineIceLine(data))
  const lakes = [data.lava?.lake, ...(data.lava?.pools ?? [])].filter((b): b is NonNullable<typeof b> => !!b)
  let under = 0, dry = 0, iced = 0
  for (const g of buildSeabedLifeLayout(data, 0, 1, false, false).grass) {
    // The lake standing over this clump: its disc holds the clump and its surface is above the bed.
    const lake = lakes.find((b) => b.surface > g.y && Math.hypot(wrapDelta(g.x, b.x, data.size), wrapDelta(g.z, b.z, data.size)) <= b.radius)
    if (!lake) dry++
    else if (Math.fround(lake.surface) >= ice) iced++
    else under++
  }
  return { under, dry, iced }
}

describe('#834 pondweed grows only under open lake water', () => {
  // 894493 is the world of the owner's frame; 16 had a third of its pondweed outside its lakes.
  for (const seed of [894493, 16]) {
    it(`Alpine ${seed}`, () => {
      const got = pondweed(seed)
      // The lakes keep their weed, or the test proves nothing.
      expect(got.under).toBeGreaterThan(100)
      expect(got.dry).toBe(0)
      expect(got.iced).toBe(0)
    })
  }
})
