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
  const sampler = new HeightSampler(data), phases = glacialFieldPhases(data.seed)
  const plants = planGlacialFlora(sampler)
  const flowers = plants.filter(p => p.kind !== 'bristlecone' && p.y < SEA_LEVEL + 7 && sampleGlacialField(p.x, p.z, data.size, phases) > .9)
  // The northernmost flower on low snow: with one run of dice, all the others there came after it.
  const spot = flowers.reduce((a, p) => p.z < a.z ? p : a)
  data.caves = [...(data.caves ?? []), { x: spot.x, z: spot.z, clearRadius: 20 } as NonNullable<typeof data.caves>[number]]
  const place = (p: PlacedGlacialPlant): string => `${p.kind} ${p.x} ${p.z}`
  const after = new Set(planGlacialFlora(sampler).map(place))
  expect(after.has(place(spot)), 'a flower in the clearing').toBe(false)
  const far = flowers.filter(p => Math.hypot(wrapDelta(spot.x, p.x, data.size), wrapDelta(spot.z, p.z, data.size)) > 60)
  expect(far.length).toBeGreaterThan(20)
  // A world's plants are shared out among its groves, so one or two may still gain or lose their last flower.
  expect(far.filter(p => after.has(place(p))).length / far.length).toBeGreaterThan(.9)
}, 30_000)
