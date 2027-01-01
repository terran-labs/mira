import { afterEach, expect, it } from 'vitest'
import { params } from '../../shared/params'
import { wrapDelta } from '../../shared/wrap'
import { applyWorldLink } from '../../src/world/planets'
import { planBands } from '../../src/world/terrain/alpineCliffs/bands'
import { plantKnobAprons } from '../../src/world/terrain/alpineCliffs/meadow'
import { generateTerrain } from '../../src/world/terrain/generate'
import { plantTalus } from '../../src/world/terrain/graniteBoulders/talus'
import { plantGlacialErratics } from '../../src/world/terrain/MarsRocks'
import { plantAlpineOutcroppings } from '../../src/world/terrain/outcropRecipes'
import { distanceToPolyline } from '../../src/world/terrain/raster'
import { BANK_CLEARANCE, POOL_CLEARANCE } from '../../src/world/terrain/rockWater'
import { HeightSampler, sealSeam } from '../../src/world/terrain/sampler'
import { currentTerrainSettings } from '../../src/world/terrain/settings'
import { plantShoreBoulders } from '../../src/world/terrain/shoreBoulderLayout'

const previous = params.snapshot('world')
afterEach(() => params.applySnapshot(previous, 'preset'))

it.each([856324, 894493, 7])('keeps Alpine %i channels open through all rock passes', seed => {
  applyWorldLink(`alpine.${seed}~terrain.alpineRevision=2`)
  const data = generateTerrain(seed, currentTerrainSettings())
  sealSeam(data)
  const sampler = new HeightSampler(data)
  const { standing, planned } = planBands(sampler, plantAlpineOutcroppings(data, sampler))
  const erratics = plantGlacialErratics(data, sampler)
  const shore = plantShoreBoulders(data, sampler, erratics)
  const rocks = [...standing, ...plantTalus(data, sampler, planned),
    ...plantKnobAprons(data, sampler, standing.filter(it => it.variant)), ...erratics, ...shore]
  const { rivers, pools, lake } = data.lava
  const discs = [...pools, ...(lake ? [lake] : []), ...rivers.flatMap(r => r.source ? [r.source] : [])]
  let minRiver = Infinity, minPool = Infinity
  const bank = []
  for (const rock of rocks) {
    const { x, z, radius } = rock
    let gap = Infinity
    for (const river of rivers) {
      gap = Math.min(gap, distanceToPolyline(river.points, false, x, z) - river.width / 2 - radius)
    }
    minRiver = Math.min(minRiver, gap)
    for (const p of discs) {
      const distance = Math.hypot(wrapDelta(x, p.x, data.size), wrapDelta(z, p.z, data.size))
      minPool = Math.min(minPool, distance - p.radius - radius)
    }
    if (gap < BANK_CLEARANCE + 5 && 'rank' in rock) bank.push(rock)
  }
  expect(minRiver).toBeGreaterThanOrEqual(BANK_CLEARANCE)
  expect(minPool).toBeGreaterThanOrEqual(POOL_CLEARANCE)
  expect(bank.some(r => r.solid && r.rank === 0)).toBe(true)
  expect(bank.some(r => r.kind === 1)).toBe(true)
  expect(bank.some(r => r.kind === 0 && !r.solid)).toBe(true)
}, 60_000)
