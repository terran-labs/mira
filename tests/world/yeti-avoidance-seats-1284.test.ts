import { expect, it } from 'vitest'
import { planResidents, Residents } from '../../src/world/creatures/glacialFauna/residents'
import { coatRadius } from '../../src/world/creatures/glacialFauna/yetiCrowd'
import { harpStayAt } from '../../src/world/creatures/glacialFauna/yetiHarpWalk'
import { bodiesOverlap } from '../../src/world/creatures/plan'
import { sunDayLength } from '../../src/world/sky/skyParams'
import { settingsForRecipe } from '../../src/world/planetMap'
import { planetById } from '../../src/world/planetRecipes'
import { generateTerrain } from '../../src/world/terrain/generate'
import { HeightSampler, sealSeam } from '../../src/world/terrain/sampler'
import { applyRealHoleOpenings } from '../../src/world/terrain/caves/realHoles'

// At dusk on 526290 the fourth walker stepped through the elder, then
// stopped 25 cm from its centre. On 58 even the ordinary walk clipped.
function meadow(seed: number) {
  const data = generateTerrain(seed, settingsForRecipe(planetById('ice')!))
  sealSeam(data)
  applyRealHoleOpenings(data)
  return data
}

const worlds = new Map<number, ReturnType<typeof meadow>>()
const replays = [526290, 58].flatMap(seed => [20, 30, 60].map(fps => ({ seed, fps })))
it.each(replays)('keeps every walker separate through traffic and the harp player’s return on $seed at $fps fps', ({ seed, fps }) => {
  const saved = sunDayLength.value
  try {
    sunDayLength.value = 1200
    const data = worlds.get(seed) ?? meadow(seed)
    worlds.set(seed, data)
    const sampler = new HeightSampler(data)
    const plans = planResidents(data, sampler)
    const { hearth: h, approach: a, seats } = plans.gathering!
    const group = plans.yeti!.group
    const family = new Residents(plans, sampler, data.size)
    const radii = group.members.map(m => m.spec.scale * m.spec.species.radius)
    const start = group.cycle + plans.campRest!.arrive - group.phase
    const dawn = 2 * group.cycle - group.phase
    const car = { id: 1, x: 0, y: h.y + 1, z: 0, driving: false }
    let walked = false, stepped = false, outside = false
    const dt = 1 / fps
    let left = false, turned = false
    const feet = family.yeti.map(one => one.pose.feet.map(() => ({ x: 0, z: 0, planted: false })))
    // Replay dusk, then join the same camp with a parked car before dawn.
    // The driver leaves five seconds before the first Yeti turns to leave.
    const depart = Math.min(...group.members.filter(m => m.legs.length).map(({ legs: [leg] }) => (leg.turn ?? leg).start))
    // On public Glacial the harp player performs for the nine listeners at
    // the fire. Follow the player home through the last turn into its seat.
    const dusk = 130 * fps
    const music = plans.harp && harpStayAt(group, plans.harp, start + dusk * dt)
    const home = music ? Math.ceil((music.to + music.player.coming + 1 - start) / dt) : dusk
    for (let tick = -120 * fps; tick <= home + 120 * fps; tick++) {
      const morning = tick > home
      const t = (morning ? tick - home - 20 * fps : tick) * dt
      const shown = morning ? dawn + depart + t : start + t
      const across = !morning && t < 50 ? ((t - 2) % 20 - 4) * 9 : 0
      const along = morning ? -5.2 + Math.max(0, t + 5) * 1.5
        : t < 50 ? -3 : Math.max(-5.2, 12 - (t - 50) * 2, -5.2 + (t - 80) * 2)
      car.x = h.x + across * a.z + along * a.x
      car.z = h.z - across * a.x + along * a.z
      car.driving = morning ? t > -5 : t >= 80
      const present = morning ? t < 10 : t >= 2 && t < 96
      const cars = present ? [car] : []
      family.watch(cars, shown, dt)
      for (const one of family.yeti) family.advance(one, shown, shown, cars, cars)
      const occupied = new Set<number>()
      for (const { pose: p, index: i, trip, spareSeat } of family.yeti) {
        walked ||= !morning && t < 0 && p.speed > 0
        left ||= morning && t > 0 && p.speed > 0
        for (const [k, foot] of p.feet.entries()) {
          const last = feet[i][k]
          if (trip && foot.stance && last.planted && Math.hypot(foot.x - last.x, foot.z - last.z) > 1e-6)
            throw Error(`Walker ${i} slid a planted foot on a detour at ${t} s`)
          last.x = foot.x; last.z = foot.z; last.planted = !!foot.stance
        }
        stepped ||= !!trip
        outside ||= !!spareSeat
        if (i === 1 && spareSeat && !turned) {
          // On the rotated meadow the second walker turned on the spare
          // while the carrier turned on seat 4. Replay those two headings
          // in the camp's frame so moving the whole site cannot hide it.
          const other = seats[4]
          const along = (x: number, z: number) => x * a.x + z * a.z
          const across = (x: number, z: number) => x * a.z - z * a.x
          const dx = other.x - spareSeat.x, dz = other.z - spareSeat.z
          expect(bodiesOverlap(0, 0, -.82107415, .57082155, radii[i],
            across(dx, dz), along(dx, dz), -.69939879, .71473165, radii[4])).toBe(false)
          turned = true
        }
        for (let j = 0; j < i; j++) {
          const q = family.yeti[j].pose
          const gap = Math.hypot(p.x - q.x, p.z - q.z) - coatRadius(i) - coatRadius(j)
          if (!(gap >= -1e-9)) throw Error(`Walkers ${i} and ${j} at ${t} s, gap ${gap}`)
        }
        for (const [j, seat] of seats.entries()) {
          if (spareSeat && i !== j && Math.hypot(spareSeat.x - seat.x, spareSeat.z - seat.z) < radii[i] + radii[j])
            throw Error(`Spare ${i} overlaps seat ${j} at ${t} s`)
          if (trip && Math.hypot(trip.far.x - seat.x, trip.far.z - seat.z) < radii[i] + radii[j])
            throw Error(`Walker ${i} targeted reserved seat ${j} at ${t} s`)
          if (p.moving || Math.hypot(p.x - seat.x, p.z - seat.z) > .35) continue
          if (occupied.has(j) || i !== j) throw Error(`Walker ${i} took seat ${j} at ${t} s`)
          occupied.add(j)
        }
      }
      if (tick === dusk && music) {
        const player = music.player, pose = family.yeti[player.index].pose
        expect(family.harp?.player).toBe(player.index)
        expect(occupied.has(player.index)).toBe(false)
        expect(occupied.size + 1).toBe(seats.length)
        expect(family.harp?.playing).toBe(true)
        expect(pose.moving).toBe(false)
        expect(Math.hypot(pose.x - player.x, pose.z - player.z)).toBeLessThan(.1)
      }
      if (tick === home) expect(occupied.size).toBe(seats.length)
    }
    expect({ walked, stepped, outside, left, turned }).toEqual({ walked: true, stepped: true, outside: true, left: true, turned: true })
    family.dispose()
  } finally { sunDayLength.value = saved }
})
