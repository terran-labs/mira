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
import { HARP_HORN, HARP_PAST, HarpAnswer } from '../../src/world/yetiCamp/life/harpAnswer'
import { HARP_TOPS } from '../../src/world/yetiCamp/iceHarpShape'
import { harpWorld } from './harpWorld'

// The bugs this file would catch: a Yeti that walks through the harp, a plant or a neighbour, or over
// the frost while it is drawn; one that plays in the air because a car stands on its mark; two friends
// who hear different notes; a figure that is not the one its own note draws; a harp that rings for a parked
// car, or over the Yeti who plays it.

const day = sunDayLength.value
afterEach(() => { sunDayLength.value = day })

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

describe('the ice harp with nobody at it', () => {
  const site = { x: 990, y: 40, z: -7, hx: .6, hz: -.8 }, size = 2000
  /** Drives a vehicle past at `speed`, `away` metres before the blades, and hands back the notes. */
  const pass = (speed: number, away: number, fps = 60, way = 1, taken = false) => {
    const harp = new HarpAnswer(site, size), t0 = 1_800_000_000.3
    for (let i = 0; i * speed / fps < 24; i++) {
      const p = harpPoint(site, way * (i * speed / fps - 12), -away)
      harp.update(t0 + i / fps, [{ id: 3, x: p.x > size / 2 ? p.x - size : p.x, y: 40.6, z: p.z }], taken)
    }
    return harp.notes.map(note => ({ ...note, time: note.time - t0 }))
  }

  it('rings each blade once as a vehicle passes it, whichever way it goes and however few frames there are', () => {
    for (const speed of [2, 9, 25]) for (const fps of [20, 60]) for (const way of [1, -1]) {
      const notes = pass(speed, 4, fps, way)
      expect(notes.map(n => n.blade)).toEqual(way > 0 ? [0, 1, 2, 3, 4] : [4, 3, 2, 1, 0])
      for (const { blade, time } of notes) expect(time).toBeCloseTo((12 + way * HARP_TOPS[blade].x) / speed, 1)
      for (let i = 1; i < notes.length; i++) expect(notes[i].time).toBeGreaterThan(notes[i - 1].time)
    }
    expect(pass(2, 4)[0].force).toBeLessThan(pass(9, 4)[0].force)
  })

  it('is silent for one too far off, one that stands there, and while a Yeti plays', () => {
    expect(pass(9, HARP_PAST + .5)).toEqual([])
    expect(pass(9, 4, 60, 1, true)).toEqual([])
    // Parked beside a blade, trembling on its springs.
    const harp = new HarpAnswer(site, size)
    for (let i = 0; i < 900; i++) harp.update(5000 + i / 60, [{ id: 3, ...harpPoint(site, .002 * (i % 2 ? 1 : -1), -4), y: 40.6 }], false)
    expect(harp.notes).toEqual([])
  })

  it('runs up all five once for each press of a horn near by', () => {
    const harp = new HarpAnswer(site, size)
    let t = 5000
    const wait = (seconds: number) => { for (const end = t + seconds; t < end; t += 1 / 60) harp.update(t, [], false) }
    const near = harpPoint(site, 0, -HARP_HORN + 1), far = harpPoint(site, 0, -HARP_HORN - 1)
    wait(1); harp.horn({ ...far, y: 40 }); wait(4)
    expect(harp.notes).toEqual([])
    harp.horn({ ...near, y: 40 }); wait(.5); harp.horn({ ...near, y: 40 }); wait(5)
    expect(harp.notes.map(n => n.blade)).toEqual([4, 3, 2, 1, 0])
    harp.horn({ ...near, y: 40 }); wait(3)
    expect(harp.notes).toHaveLength(10)
  })
})
