// Two friends must leave their own seats, keep both musicians playing,
// plant each foot beside the truck and sit back down without a jump.
import { expect, it } from 'vitest'
import type { WorldPerson } from '../../src/world/people'
import { Residents } from '../../src/world/creatures/glacialFauna/residents'
import { coatRadius } from '../../src/world/creatures/glacialFauna/yetiCrowd'
import { harpStayAt } from '../../src/world/creatures/glacialFauna/yetiHarpWalk'
import { newYetiCue } from '../../src/world/creatures/glacialFauna/yetiLife'
import { welcomeCue } from '../../src/world/creatures/glacialFauna/yetiGreeting'
import { DRUM } from '../../src/world/yetiCamp/drumSite'
import { harpWorld } from './harpWorld'

const gap = (a: { x: number; z: number }, b: typeof a) => Math.hypot(a.x - b.x, a.z - b.z)

const worlds = new Map<number, ReturnType<typeof harpWorld>>()

it.each([[526290, true, 0], [5, true, 0], [526290, false, 0], [5, false, 0], [526290, true, 2.45], [5, true, -2.45], [526290, true, 'walk']] as const)(
  'walks out and back on Glacial %i with harp playing = %s and offset %s', (seed, playing, offset) => {
  if (!worlds.has(seed)) worlds.set(seed, harpWorld(seed))
  const { data, sampler, plans } = worlds.get(seed)!
  const { hearth: h, approach: a, seats } = plans.gathering!
  const harp = plans.harp!, group = plans.yetiPlan.groups[0]
  const family = new Residents(plans, sampler, data.size)
  const dusk = group.cycle + plans.campRest!.arrive - group.phase
  let start = dusk
  while (!harpStayAt(group, harp, start) && start < dusk + group.cycle) start += 1
  expect(harpStayAt(group, harp, start)).toBeDefined()
  const at = (u: number, v: number) => {
    const x = h.x + a.z*u + a.x*v, z = h.z - a.x*u + a.z*v
    return { x, z, y: sampler.heightAt(x, z) + .92 }
  }
  const u = offset === 'walk' ? 0 : offset
  const rey: WorldPerson = { id: 17, vehicle: 'rey', ...at(u, 11.3), long: .36, beam: .36, radius: 1.25 }
  const parked: WorldPerson = { id: 11, vehicle: 'omega', ...at(u ? 0 : 3.7, u ? 12 : 12.8), beam: 1.2, long: 2.25, heading: Math.atan2(a.x, a.z) }
  const people = [{ id: 17, ...at(u, 11.3) }]
  const dt = seed === 5 ? .1 : 1 / 30
  const footprints = family.yeti.map(one => one.pose.feet.map(f => ({ ...f, stance: 0 as number })))
  const last = seats.map(s => ({ ...s }))
  const welcomed = new Set<number>(), returned = new Set<number>(), rising = new Set<number>()
  const arms = new Set<number>()
  const pair = () => family.yeti.filter(one => one.greeting)
  const tick = (t: number, vehicles: WorldPerson[]) => {
    const shown = start + t
    family.watch(vehicles, shown, dt)
    for (const one of family.yeti) family.advance(one, shown, shown, people, vehicles)
  }
  // A bot, the driver still in the truck, and a hoverboard must all leave the seats alone.
  let before = -24
  start = (playing ? start : dusk) + 3
  for (const vehicle of [{ ...rey, id: 77 }, { ...parked, id: 17 }, { ...rey, long: .86 }]) {
    for (let i = 0; i < 8; i++) tick(before++ * dt, [vehicle])
    expect(pair()).toHaveLength(0)
  }
  for (let frame = 0; frame < 45 / dt; frame++) {
    const t = frame * dt
    if (offset === 'walk') Object.assign(rey, at(0, Math.max(11.3, 16 - 1.4*t)))
    if (t >= 21) Object.assign(rey, at(0, 24))
    Object.assign(people[0], rey)
    tick(t, [rey, parked])
    if (offset === 'walk' && t < .7) expect(pair()).toHaveLength(0)
    for (const one of pair()) {
      const { index, pose: p, greeting: g } = one
      if (index === harp.player.index || index === DRUM.player) throw Error('A musician left the performance')
      if (g!.stage === 'rise' && p.rest > 0 && p.rest < 1) rising.add(index)
      if (g!.stage === 'return') returned.add(index)
      if (g!.stage === 'welcome' && t < 21) {
        welcomed.add(index)
        const cue = newYetiCue()
        welcomeCue(g!, cue, start + t)
        if (cue.left.weight > 0 && cue.right.weight > 0) arms.add(index)
        if (gap(p, rey) < 2.5 || gap(p, rey) > 4 || (rey.x - p.x)*p.hx + (rey.z - p.z)*p.hz < 0)
          throw Error('The guest has no room or a friend faces away')
      }
      if (!(gap(p, last[index]) <= 1.1*dt && gap(p,h) > 2 + coatRadius(index) - .001 &&
        gap(p, rey) > coatRadius(index) + .45 && Math.hypot(Math.max(0, Math.abs((p.x - parked.x)*a.z - (p.z - parked.z)*a.x) - parked.beam!),
          Math.max(0, Math.abs((p.x - parked.x)*a.x + (p.z - parked.z)*a.z) - parked.long!)) > coatRadius(index)))
        throw Error(`Walker ${index} jumped or clipped at ${t} s`)
      Object.assign(last[index], p)
      for (const [i, f] of p.feet.entries()) {
        const was = footprints[index][i]
        if (!Number.isFinite(p.y + p.yaw + f.y) || f.stance && (Math.abs(f.y - one.ground(f.x,f.z)) > 1e-5 ||
          was.stance && gap(f,was) > 1e-5)) throw Error(`Walker ${index} lost a plant at ${t} s, ground ${f.y - one.ground(f.x,f.z)} stride ${gap(f,was)}`)
        Object.assign(was, f)
      }
    }
    if (frame === 1 && playing) expect(family.harp!.player).toBe(harp.player.index)
  }
  expect(welcomed.size).toBe(2)
  expect(rising).toEqual(welcomed)
  expect(arms).toEqual(welcomed)
  expect(returned).toEqual(welcomed)
  expect(pair()).toHaveLength(0)
  for (const i of returned) {
    expect(gap(family.yeti[i].pose, seats[i])).toBeLessThan(.01)
    expect(family.yeti[i].pose.rest).toBe(1)
  }
})
