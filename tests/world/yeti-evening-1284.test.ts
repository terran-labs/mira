import { expect, it } from 'vitest'
import { planResidents, Residents } from '../../src/world/creatures/glacialFauna/residents'
import { coatRadius } from '../../src/world/creatures/glacialFauna/yetiCrowd'
import { sunDayLength } from '../../src/world/sky/skyParams'
import { settingsForRecipe } from '../../src/world/planetMap'
import { planetById } from '../../src/world/planetRecipes'
import { generateTerrain } from '../../src/world/terrain/generate'
import { HeightSampler, sealSeam } from '../../src/world/terrain/sampler'
import { applyRealHoleOpenings } from '../../src/world/terrain/caves/realHoles'

// A visitor joining the same evening ten seconds later could find three
// walkers blocking each other all night. Plan once per world and replay
// each arrival with a fresh crowd, including joins partway down the aisle.
const seeds = [58, 1, 25, 2, 22, 28, 526290, 373048, 7, 44, 64, 91, 200, 3, 4, 5, 6, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18]
it.each(seeds)('seats the whole family by dusk regardless of join time on %i', seed => {
  const saved = sunDayLength.value
  try {
    sunDayLength.value = 1200
    const data = generateTerrain(seed, settingsForRecipe(planetById('ice')!))
    sealSeam(data)
    applyRealHoleOpenings(data)
    const sampler = new HeightSampler(data)
    const plans = planResidents(data, sampler)
    const { seats } = plans.gathering!
    const group = plans.yeti!.group
    // Check the whole timetable, including a local family that only turns.
    // These three hosts never leave their places to forage.
    for (const i of [0, 3, 5]) {
      const m = group.members[i]
      expect(Math.hypot(m.x - seats[i].x, m.z - seats[i].z)).toBeLessThan(.01)
      expect(m.legs.every(leg => leg.still)).toBe(true)
    }
    const dusk = group.cycle + plans.campRest!.arrive - group.phase
    // A long visit includes the previous foraging leg. A late walker
    // could get trapped outside the waiting group for the entire evening.
    const joins = [130, 110, 120, 150, 140, 100, 90, 75, 60, 45, 30, 15]
    if ([58, 91, 2, 13, 16, 526290].includes(seed)) joins.push(200, 300, 450, 600, 750, 900, 1000)
    // Include the departure past neighbors who have no recent steps to retrace.
    if (seed === 22 || seed === 28) joins.push(170, 250, 350, 520, 680, 820, 1150)
    for (const before of joins) {
      const family = new Residents(plans, sampler, data.size)
      try {
        const dt = .25
        for (let tick = -before / dt; tick <= 0; tick++) {
          const shown = dusk + tick * dt
          family.watch([], shown, dt)
          for (const one of family.yeti) {
            family.advance(one, shown, shown, [], [])
            const { pose: p, index: i } = one
            for (let j = 0; j < i; j++) {
              const q = family.yeti[j].pose
              if ((p.x-q.x)**2 + (p.z-q.z)**2 < (coatRadius(i) + coatRadius(j) - 1e-9)**2)
                throw Error(`Coats ${i} and ${j} touched at ${shown}, joined ${before} s before dusk`)
            }
          }
        }
        const away = family.yeti.map(({ pose: p, index: i }) => {
          const distance = Math.hypot(p.x - seats[i].x, p.z - seats[i].z)
          return distance > .01 || p.moving ? `${i} off by ${distance.toFixed(2)}` : ''
        }).filter(Boolean)
        expect(away, `joined ${before} s before dusk`).toEqual([])
      } finally { family.dispose() }
    }
  } finally { sunDayLength.value = saved }
}, 30_000)
