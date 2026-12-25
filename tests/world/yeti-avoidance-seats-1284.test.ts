import { expect, it } from 'vitest'
import { planResidents, Residents } from '../../src/world/creatures/glacialFauna/residents'
import { sunDayLength } from '../../src/world/sky/skyParams'
import { settingsForRecipe } from '../../src/world/planetMap'
import { planetById } from '../../src/world/planetRecipes'
import { generateTerrain } from '../../src/world/terrain/generate'
import { HeightSampler, sealSeam } from '../../src/world/terrain/sampler'
import { applyRealHoleOpenings } from '../../src/world/terrain/caves/realHoles'

// At dusk on 526290 the fourth walker stepped through the elder, then
// stopped 25 cm from its centre. On 58 even the ordinary walk clipped.
it.each([526290, 58])('keeps every Glacial walker and seat separate through traffic on %i', seed => {
  const saved = sunDayLength.value
  try {
    sunDayLength.value = 1200
    const data = generateTerrain(seed, settingsForRecipe(planetById('ice')!))
    sealSeam(data)
    applyRealHoleOpenings(data)
    const sampler = new HeightSampler(data)
    const plans = planResidents(data, sampler)
    const { hearth: h, approach: a, seats } = plans.gathering!
    const group = plans.yeti!.group
    const family = new Residents(plans, sampler, data.size)
    const radii = group.members.map(m => m.spec.scale * m.spec.species.radius)
    const start = group.cycle + plans.campRest!.arrive - group.phase
    const car = { id: 1, x: 0, y: h.y + 1, z: 0, driving: false }
    let walked = false, stepped = false, outside = false
    const dt = .05
    for (let tick = -2400; tick <= 2600; tick++) {
      const t = tick * dt, shown = start + t
      const across = t < 50 ? ((t - 2) % 20 - 4) * 9 : 0
      const along = t < 50 ? -3 : Math.max(-5.2, 12 - (t - 50) * 2, -5.2 + (t - 80) * 2)
      car.x = h.x + across * a.z + along * a.x
      car.z = h.z - across * a.x + along * a.z
      car.driving = t >= 80
      const cars = t >= 2 && t < 96 ? [car] : []
      family.watch(cars, shown, dt)
      for (const one of family.yeti) family.advance(one, shown, shown, cars, cars)
      const occupied = new Set<number>()
      for (const { pose: p, index: i, trip, spareSeat } of family.yeti) {
        walked ||= t < 0 && p.speed > 0
        stepped ||= !!trip
        outside ||= !!spareSeat
        for (let j = 0; j < i; j++) {
          const q = family.yeti[j].pose
          const gap = Math.hypot(p.x - q.x, p.z - q.z) - radii[i] - radii[j]
          if (!(gap >= -1e-9)) throw Error(`Walkers ${i} and ${j} at ${t} s, gap ${gap}`)
        }
        for (const [j, seat] of seats.entries()) {
          if (trip && Math.hypot(trip.far.x - seat.x, trip.far.z - seat.z) < radii[i] + radii[j])
            throw Error(`Walker ${i} targeted reserved seat ${j} at ${t} s`)
          if (p.moving || Math.hypot(p.x - seat.x, p.z - seat.z) > .35) continue
          if (occupied.has(j) || i !== j) throw Error(`Walker ${i} took seat ${j} at ${t} s`)
          occupied.add(j)
        }
      }
      if (tick === 2600) expect(occupied.size).toBe(seats.length)
    }
    expect({ walked, stepped, outside }).toEqual({ walked: true, stepped: true, outside: true })
    family.dispose()
  } finally { sunDayLength.value = saved }
})
