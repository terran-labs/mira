/**
 * Ground changed in one place on Glacial moves the plants of that place, and no others (#1383).
 *
 * The bug this catches: the first planting pass drew every plant from one run of random numbers. Once a spring
 * cave was taken out, flowers on low snow grew elsewhere 800 m away, and none of the Yeti family's walks ended
 * at one any more.
 */
import { expect, it } from 'vitest'
import { wrapDelta } from '../../shared/wrap'
import { settingsForRecipe } from '../../src/world/planetMap'
import { planetById } from '../../src/world/planetRecipes'
import { generateTerrain, SEA_LEVEL } from '../../src/world/terrain/generate'
import { glacialFieldPhases, sampleGlacialField } from '../../src/world/terrain/glacialFields'
import { planGlacialFlora, type PlacedGlacialPlant } from '../../src/world/terrain/glacialFlora/glacialPlacement'
import { HeightSampler, sealSeam } from '../../src/world/terrain/sampler'

it('keeps the flowers on low snow where they are when a clearing opens far away', () => {
  const data = generateTerrain(526290, settingsForRecipe(planetById('ice')!))
  sealSeam(data)
  const sampler = new HeightSampler(data), phases = glacialFieldPhases(data.seed), caves = data.caves ?? []
  const place = (p: PlacedGlacialPlant): string => `${p.kind} ${p.x} ${p.z}`
  const flowers = planGlacialFlora(sampler).filter(p => p.kind !== 'bristlecone' && p.y < SEA_LEVEL + 7 && sampleGlacialField(p.x, p.z, data.size, phases) > .9)
  expect(flowers.length).toBeGreaterThan(30)
  // Not every clearing shows it: with one run of dice some flowers have nothing after them. The worst one counts.
  let worst = 1
  for (let i = 0; i < flowers.length; i += 4) {
    const spot = flowers[i]
    data.caves = [...caves, { x: spot.x, z: spot.z, clearRadius: 20 } as typeof caves[number]]
    const after = new Set(planGlacialFlora(sampler).map(place))
    expect(after.has(place(spot)), 'a flower in the clearing').toBe(false)
    const far = flowers.filter(p => Math.hypot(wrapDelta(spot.x, p.x, data.size), wrapDelta(spot.z, p.z, data.size)) > 60)
    worst = Math.min(worst, far.filter(p => after.has(place(p))).length / far.length)
  }
  // The groves share out a world's plants, so one or two may still gain or lose their last flower.
  expect(worst).toBeGreaterThan(.9)
}, 60_000)
