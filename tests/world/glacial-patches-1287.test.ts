import { expect, it } from 'vitest'
import { wrapDelta } from '../../shared/wrap'
import { settingsForRecipe } from '../../src/world/planetMap'
import { planetById } from '../../src/world/planetRecipes'
import { generateTerrain } from '../../src/world/terrain/generate'
import { GLACIAL_GROVE, planGlacialFlora } from '../../src/world/terrain/glacialFlora/glacialPlacement'
import { HeightSampler, sealSeam } from '../../src/world/terrain/sampler'

it('leaves drivable gaps between small groups of Glacial plants on the public meadow', () => {
  const data = generateTerrain(526290, settingsForRecipe(planetById('ice')!))
  sealSeam(data)
  const plants = planGlacialFlora(new HeightSampler(data))
  // Fixed landscape reference from the meadow preview, independent of which
  // camp the installed resident planner picks. Include both sides of the approach.
  const meadow = plants.filter(p => Math.hypot(p.x + 580.5, p.z + 199.48) < 150)
  const remaining = new Set(meadow)
  const distance = (p: typeof plants[number], q: typeof plants[number]) =>
    Math.hypot(wrapDelta(p.x, q.x, data.size), wrapDelta(p.z, q.z, data.size))
  let groups = 0
  for (const p of remaining) {
    remaining.delete(p)
    const group = [p]
    // Follow chains of neighbours so a thin bridge cannot join two patches.
    for (const member of group) for (const q of remaining) {
      if (distance(member, q) >= GLACIAL_GROVE.minRadius) continue
      group.push(q)
      remaining.delete(q)
    }
    expect(group.length).toBeLessThanOrEqual(GLACIAL_GROVE.maxPlants)
    for (const q of group) expect(distance(p, q)).toBeLessThanOrEqual(2 * GLACIAL_GROVE.maxRadius)
    if (group.length > 1) groups++
  }
  expect(groups).toBeGreaterThan(1)
  expect(planGlacialFlora(new HeightSampler({ ...data, settings: { ...data.settings, look: 2 } }))).toEqual([])
})
