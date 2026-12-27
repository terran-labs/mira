import { afterEach, describe, expect, it } from 'vitest'
import { tribeOf } from '../../src/audio/song/compose'
import { YETI } from '../../src/audio/song/people'
import { Residents } from '../../src/world/creatures/glacialFauna/residents'
import { coatRadius } from '../../src/world/creatures/glacialFauna/yetiCrowd'
import { FROST_AHEAD, FROST_HALF, harpPoint, harpStayAt } from '../../src/world/creatures/glacialFauna/yetiHarpWalk'
import { creaturePose, newCreaturePose } from '../../src/world/creatures/pose'
import { sunDayLength } from '../../src/world/sky/skyParams'
import { distanceToPolyline } from '../../src/world/terrain/raster'
import { HARP_BLADES, harpNotes, harpTuning } from '../../src/world/yetiCamp/life/harpTune'
import { harpWorld } from './harpWorld'

// The bugs this file would catch: a Yeti that walks through the harp, a plant or a neighbour, or over
// the frost while it is drawn; one that plays in the air because a car stands on its mark; two friends
// who hear different notes; a figure that is not the one its own note draws.

const day = sunDayLength.value
afterEach(() => { sunDayLength.value = day })

describe.each([526290, 5, 17])('the ice harp of the family on %i', seed => {
  const { data, plants, plans, sampler } = harpWorld(seed)
  const { harp } = plans, group = plans.yetiPlan.groups[0], hearth = plans.gathering?.hearth
  const players = [harp?.day, harp?.evening].filter(p => p !== undefined)

  it.runIf(harp)('stands clear of the plants, the arrivals and the ways of all who do not play it', () => {
    const frost = harpPoint(harp!, 0, -FROST_AHEAD), { parking } = plans.gathering!
    for (const p of plants) {
      expect(Math.hypot(p.x - harp!.x, p.z - harp!.z)).toBeGreaterThan(p.reach + 1.4)
      expect(Math.hypot(p.x - frost.x, p.z - frost.z)).toBeGreaterThan(p.reach + FROST_HALF)
    }
    expect(Math.hypot(parking.x - harp!.x, parking.z - harp!.z)).toBeGreaterThan(6)
    const walkers = harp!.listener ? [...players, harp!.listener] : players
    const own = new Set(walkers.flatMap(p => [p.out.path, p.back.path]))
    for (const [i, { legs }] of group.members.entries()) for (const { path, still } of legs) {
      if (still || own.has(path)) continue
      const line = Array.from(path.x, (x, k) => ({ x, z: path.z[k] }))
      expect(distanceToPolyline(line, false, harp!.x, harp!.z)).toBeGreaterThan(coatRadius(i) + 1.4)
      expect(distanceToPolyline(line, false, frost.x, frost.z)).toBeGreaterThan(FROST_HALF)
    }
    for (const { index, out } of walkers) {
      const line = Array.from(out.path.x, (x, k) => ({ x, z: out.path.z[k] }))
      for (const p of plants) if (Math.hypot(p.x - hearth!.x, p.z - hearth!.z) < 100 + p.reach) {
        expect(distanceToPolyline(line, false, p.x, p.z)).toBeGreaterThanOrEqual(coatRadius(index) + p.reach - 1e-6)
      }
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
        const { player, playing, notes } = family.harp!
        if (!playing) continue
        played.add(player)
        const { pose, ground } = family.yeti[player]
        creaturePose(plans.yetiPlan, 0, player, t, ground, other)
        expect(Math.hypot(pose.x - other.x, pose.z - other.z)).toBeLessThan(1e-6)
        if (t > notes[0].time && t < notes.at(-1)!.time) expect(pose.moving).toBe(false)
      }
    } finally { family.dispose() }
    expect([...played].sort()).toEqual(players.map(p => p.index).sort())
  }, 60_000)

  it.runIf(harp?.listener)('has the young one crouched beside the harp while it is played by day', () => {
    const { index, x, z } = harp!.listener!, pose = newCreaturePose(2)
    let heard = 0
    for (let t = -group.phase; t < group.cycle - group.phase; t += 1) {
      const stay = harpStayAt(group, harp!, t)
      if (!stay || stay.evening || t < stay.from + 12 || t > stay.to - 2) continue
      creaturePose(plans.yetiPlan, 0, index, t, () => 0, pose)
      if (Math.hypot(pose.x - x, pose.z - z) < .05 && !pose.moving) heard++
    }
    expect(heard).toBeGreaterThan(8)
  })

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
    for (const { index, x, z, out, coming } of players) {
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

it('tunes every family five true modes of one plate, in the scale it sings in', () => {
  for (let seed = 1; seed <= 200; seed++) {
    const { hz, figures } = harpTuning(seed), tribe = tribeOf(YETI, seed), scale = [...tribe.cents, tribe.octave]
    expect(hz).toHaveLength(HARP_BLADES)
    const base = hz[0] / (figures[0].m ** 2 + figures[0].n ** 2)
    for (const [i, { m, n }] of figures.entries()) {
      expect(m).not.toBe(n)
      expect(hz[i] / (m * m + n * n)).toBeCloseTo(base, 9)
      if (i) expect(hz[i]).toBeLessThan(hz[i - 1])
      const cents = 1200 * Math.log2(hz[i] / (4 * tribe.rootHz))
      // A quarter of a semitone is where a note begins to sound wrong beside the voices.
      expect(Math.min(...scale.map(note => Math.abs(note - cents)))).toBeLessThan(26)
    }
    const notes = harpNotes(seed, 100, 100 + tribe.verse)
    expect(notes.at(-1)?.blade).toBe(HARP_BLADES - 1)
    for (const { blade } of notes) expect(figures[blade]).toBeDefined()
  }
})
