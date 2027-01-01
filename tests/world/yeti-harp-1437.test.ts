import { afterEach, describe, expect, it } from 'vitest'
import { tribeOf } from '../../src/audio/song/compose'
import { YETI } from '../../src/audio/song/people'
import { Residents } from '../../src/world/creatures/glacialFauna/residents'
import { coatRadius } from '../../src/world/creatures/glacialFauna/yetiCrowd'
import { FROST_AHEAD, FROST_HALF, harpPoint, harpStayAt } from '../../src/world/creatures/glacialFauna/yetiHarpWalk'
import { creaturePose, newCreaturePose } from '../../src/world/creatures/pose'
import { sunDayLength, sunTimeOfDay } from '../../src/world/sky/skyParams'
import { distanceToPolyline } from '../../src/world/terrain/raster'
import { HARP_BLADES, HARP_LEAD, harpTuning } from '../../src/world/yetiCamp/life/harpTune'
import { harpWorld } from './harpWorld'

// The bugs this file would catch: a Yeti that walks through the harp, a plant or a neighbour, or over
// the frost while it is drawn; one that plays in the air because a car stands on its mark; two friends
// who hear different notes; a family that walks home in a straight line for minutes after somebody sets the hour, or is put
// down in a car or in each other then; a figure that is not the one its own note draws.

const day = sunDayLength.value, hour = sunTimeOfDay.value
afterEach(() => { sunDayLength.value = day; sunTimeOfDay.value = hour })

describe.each([526290, 5, 17])('the ice harp of the family on %i', seed => {
  const { data, plants, plans, sampler } = harpWorld(seed)
  const { harp } = plans, group = plans.yetiPlan.groups[0], hearth = plans.gathering?.hearth
  const player = harp?.player

  it.runIf(harp)('stands clear of the plants, the arrivals and the ways of all who do not play it', () => {
    const frost = harpPoint(harp!, 0, -FROST_AHEAD), { parking } = plans.gathering!
    for (const p of plants) {
      expect(Math.hypot(p.x - harp!.x, p.z - harp!.z)).toBeGreaterThan(p.reach + 1.4)
      expect(Math.hypot(p.x - frost.x, p.z - frost.z)).toBeGreaterThan(p.reach + FROST_HALF)
    }
    expect(Math.hypot(parking.x - harp!.x, parking.z - harp!.z)).toBeGreaterThan(6)
    const { index, out, back } = player!, own = new Set([out.path, back.path])
    for (const [i, { legs }] of group.members.entries()) for (const { path, still } of legs) {
      if (still || own.has(path)) continue
      const line = Array.from(path.x, (x, k) => ({ x, z: path.z[k] }))
      expect(distanceToPolyline(line, false, harp!.x, harp!.z)).toBeGreaterThan(coatRadius(i) + 1.4)
      expect(distanceToPolyline(line, false, frost.x, frost.z)).toBeGreaterThan(FROST_HALF)
    }
    const line = Array.from(out.path.x, (x, k) => ({ x, z: out.path.z[k] }))
    for (const p of plants) if (Math.hypot(p.x - hearth!.x, p.z - hearth!.z) < 100 + p.reach) {
      expect(distanceToPolyline(line, false, p.x, p.z)).toBeGreaterThanOrEqual(coatRadius(index) + p.reach - 1e-6)
    }
  })

  // A crowd that passed at 20 frames a second jammed at 30 (#1284). The other rates are replayed by hand.
  it.runIf(harp)('is played on its mark through a whole day and night, and nobody touches anybody', () => {
    const family = new Residents(plans, sampler, data.size), dt = 1 / 30, played = new Set<number>()
    const other = newCreaturePose(2)
    try {
      for (let t = -group.phase; t < 2 * group.cycle - group.phase; t += dt) {
        family.watch([], t, dt)
        for (const one of family.yeti) {
          family.advance(one, t, t, [], [])
          for (let j = 0; j < one.index; j++) {
            const p = one.pose, q = family.yeti[j].pose
            if (Math.hypot(p.x - q.x, p.z - q.z) < coatRadius(one.index) + coatRadius(j) - 1e-6) {
              throw Error(`Coats ${one.index} and ${j} touched at ${t}`)
            }
          }
        }
        const { player: who, playing, notes } = family.harp!
        if (!playing) continue
        played.add(who)
        const { pose, ground } = family.yeti[who]
        creaturePose(plans.yetiPlan, 0, who, t, ground, other)
        expect(Math.hypot(pose.x - other.x, pose.z - other.z)).toBeLessThan(1e-6)
        if (t > notes[0].time && t < notes.at(-1)!.time) expect(pose.moving).toBe(false)
      }
    } finally { family.dispose() }
    expect([...played]).toEqual([player!.index])
  }, 60_000)

  it.runIf(harp)('gives a friend who joins late the same notes', () => {
    const early = new Residents(plans, sampler, data.size), late = new Residents(plans, sampler, data.size)
    try {
      let heard = 0
      for (let t = -group.phase; t < group.cycle - group.phase; t += 7) {
        const stay = harpStayAt(group, harp!, t)
        if (!stay) continue
        early.harp!.at(stay.from + .01)
        late.harp!.at(t)
        expect(late.harp!.notes).toEqual(early.harp!.notes)
        heard += late.harp!.notes.length
        for (const { time, until } of late.harp!.notes) {
          expect(time).toBeGreaterThan(stay.from + 2)
          expect(until).toBeLessThan(stay.to)
        }
      }
      expect(heard).toBeGreaterThan(0)
    } finally { early.dispose(); late.dispose() }
  })

  it.runIf(harp)('waits short of a car on its mark, plays no note there, and is home again', () => {
    const { index, x, z, out, coming } = player!
    const from = group.members[index].legs.find(l => l.path === out.path)!.start
    const start = from - group.phase + group.cycle
    const stay = harpStayAt(group, harp!, start + out.pre + out.move + out.post + 1)!
    const car = { id: 4, x, y: harp!.y + 1, z, radius: 2.4 }
    const family = new Residents(plans, sampler, data.size), dt = .05
    let near = Infinity
    try {
      for (let t = start - 40; t < stay.to + coming + 25; t += dt) {
        family.watch([car], t, dt)
        for (const one of family.yeti) family.advance(one, t, t, [car], [car])
        expect(family.harp!.playing).toBe(false)
        const { pose } = family.yeti[index]
        near = Math.min(near, Math.hypot(pose.x - x, pose.z - z))
      }
      expect(near).toBeGreaterThan(car.radius + coatRadius(index))
      const { pose, ground } = family.yeti[index], plan = newCreaturePose(2)
      creaturePose(plans.yetiPlan, 0, index, stay.to + coming + 25, ground, plan)
      expect(Math.hypot(pose.x - plan.x, pose.z - plan.z)).toBeLessThan(.5)
    } finally { family.dispose() }
  }, 60_000)

  it.runIf(harp)('is where the new hour has it once somebody has set the hour, and nobody stands in a car or in another', () => {
    const { index } = player!, leg = group.members[index].legs.find(l => l.path === player!.out.path)!
    const arrives = leg.start + leg.pre + leg.move + leg.post, noon = plans.campRest!.arrive / 2 - group.phase, plan = newCreaturePose(2)
    const at = (t: number) => t + group.phase - Math.floor((t + group.phase) / group.cycle) * group.cycle
    const setHour = (value: number) => { sunTimeOfDay.value = (value + 24) % 24; plans.syncCamp!() }
    /** The hour that takes the timetable to `clock` at room time `t`. */
    const hourOf = (clock: number, t: number) => {
      let best = hour, least = Infinity
      const look = (from: number, to: number, step: number) => {
        for (let h = from; h < to; h += step) { setHour(h); const d = Math.abs(at(t) - clock); if (d < least) { best = h; least = d } }
      }
      look(0, 24, .25)
      look(best - .25, best + .25, .005)
      setHour(hour)
      return best
    }
    // Two friends, whose games draw at different rates, and a car that stands on the player's mark.
    const car = { id: 4, x: player!.x, y: harp!.y + 1, z: player!.z, radius: 2.4 }
    const friends = [30, 20].map(rate => ({ family: new Residents(plans, sampler, data.size), dt: 1 / rate, t: noon - 4, fastest: 0 }))
    let cars = [car]
    const run = (until: number) => {
      for (const one of friends) for (; one.t < until; one.t += one.dt) {
        const { family, t, dt } = one
        family.watch(cars, t, dt)
        for (const y of family.yeti) {
          const { x, z } = y.pose
          family.advance(y, t, t, [], cars)
          if (t > noon - 3) one.fastest = Math.max(one.fastest, Math.hypot(y.pose.x - x, y.pose.z - z) / dt)
        }
        for (const a of family.yeti) for (const b of family.yeti) if (a.index < b.index) {
          if (Math.hypot(a.pose.x - b.pose.x, a.pose.z - b.pose.z) < coatRadius(a.index) + coatRadius(b.index) - 1e-6) throw Error(`Coats ${a.index} and ${b.index} touched at ${t - noon}`)
        }
      }
    }
    const off = (family: Residents, i: number, t: number) => {
      const { pose, ground } = family.yeti[i]
      creaturePose(plans.yetiPlan, 0, i, t, ground, plan)
      return Math.hypot(pose.x - plan.x, pose.z - plan.z)
    }
    try {
      run(noon)
      const before = friends[0].family.yeti.map(y => ({ x: y.pose.x, z: y.pose.z })), evening = hourOf(arrives + 3, noon + 1)
      // Somebody drags the hour for a second: nobody is moved about meanwhile, only on foot.
      const way = ((evening - hour) % 24 + 24) % 24
      for (let k = 1; k <= 10; k++) { setHour(hour + way * k / 10); run(noon + k / 10) }
      run(noon + 1.2)
      for (const { fastest } of friends) expect(fastest, 'moved while the hour is still being set').toBeLessThan(4)
      run(noon + 1.6)
      for (const { family, dt } of friends) {
        // Whoever was a few steps away goes those on foot, and coats keep further from the fire than feet do.
        for (const [i, { pose: p }] of family.yeti.entries()) {
          if (i !== index) expect(off(family, i, noon + 1.6), `number ${i} is not where the evening has it, at ${1 / dt} frames`).toBeLessThan(4.5)
          expect(Math.hypot(p.x - car.x, p.z - car.z), `number ${i} was put down in the car`).toBeGreaterThan(car.radius + coatRadius(i))
        }
        const { pose } = family.yeti[index], from = Math.hypot(pose.x - car.x, pose.z - car.z)
        expect(from, 'put down far from the harp').toBeLessThan(9)
        expect(family.harp!.playing).toBe(false)
      }
      const [a, b] = friends.map(({ family }) => family.yeti.map(y => ({ x: y.pose.x, z: y.pose.z })))
      expect(Math.max(...a.map((p, i) => Math.hypot(p.x - before[i].x, p.z - before[i].z))), 'nobody was far away, so this proves nothing').toBeGreaterThan(8)
      for (const [i, p] of a.entries()) expect(Math.hypot(p.x - b[i].x, p.z - b[i].z), `two friends see number ${i} in two places`).toBeLessThan(.25)
      // The car drives off. The player goes the rest of the way and plays what is left, from the beginning of a phrase. The shortest
      // evenings have one phrase only, and nothing is left of that.
      cars = []
      const stay = harpStayAt(group, harp!, noon + 1.6)!, whole = [...friends[0].family.harp!.notes]
      const there = () => { const { x, z } = friends[0].family.yeti[index].pose; return Math.hypot(x - player!.x, z - player!.z) < .1 }
      let came = noon + 1.7
      for (; came < stay.to && !there(); came += .1) run(came)
      expect(came, 'the player never came').toBeLessThan(stay.to)
      run(came + .2)
      // The arrival probe above advances by tenths. Use the actual arrival
      // frame and require both clients to resume on the same complete line.
      const ready = friends[0].family.harp!.came + 2.8 + HARP_LEAD
      const starts = whole.findIndex(note => note.time >= ready && note.phraseStart)
      const left = starts < 0 ? [] : whole.slice(starts)
      console.log(`[late player] world ${seed}: ${(came - stay.from).toFixed(1)} s late, plays ${friends[0].family.harp!.notes.length} of ${whole.length}`)
      if (seed === 526290) expect(left.length).toBeGreaterThanOrEqual(4)
      for (const { family } of friends) {
        expect(family.harp!.playing).toBe(left.length > 0)
        expect(family.harp!.notes.map(note => note.time)).toEqual(left.map(note => note.time))
        expect(family.harp!.drums[0]?.time).toBe(left[0]?.time)
      }
      // And back to noon.
      const end = came + 20
      setHour(hourOf(plans.campRest!.arrive / 2, end))
      run(end + 1.2)
      for (const { family } of friends) for (const i of family.yeti.keys()) expect(off(family, i, end + 1.2), `number ${i} is not where noon has it`).toBeLessThan(4.5)
    } finally {
      for (const { family } of friends) family.dispose()
      setHour(hour)
    }
  }, 60_000)

  it('leaves the shortest day its rounds', () => {
    sunDayLength.value = 720
    plans.syncCamp?.()
    for (const { legs } of group.members) for (let i = 1; i < legs.length; i++) {
      const before = legs[i - 1], leg = legs[i]
      expect((leg.turn ?? leg).start).toBeGreaterThanOrEqual(before.start + before.pre + before.move + before.post - 1e-6)
    }
    sunDayLength.value = day
    plans.syncCamp?.()
  })
})

it('tunes each blade to a pentatonic pitch and its own standing wave', () => {
  for (let seed = 1; seed <= 200; seed++) {
    const { hz, figures } = harpTuning(seed), tribe = tribeOf(YETI, seed)
    const scale = hz[3] / hz[4] < 1.16 ? [5 / 3, 1.5, 1.25, 9 / 8, 1] : [16 / 9, 1.5, 4 / 3, 1.2, 1]
    expect(hz).toHaveLength(HARP_BLADES)
    const base = hz[0] / (figures[0].m ** 2 + figures[0].n ** 2)
    for (const [i, { m, n }] of figures.entries()) {
      expect(m).not.toBe(n)
      expect(hz[i] / (m * m + n * n)).toBeCloseTo(base, 9)
      if (i) expect(hz[i]).toBeLessThan(hz[i - 1])
      const cents = 1200 * Math.log2(hz[i] / (4 * tribe.rootHz * scale[i]))
      expect(Math.abs(cents)).toBeLessThan(10)
    }
  }
})
