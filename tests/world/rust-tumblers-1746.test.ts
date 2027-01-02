import { describe, expect, it } from 'vitest'
import { Activity, APART, ARES, planAres, TUMBLERS, type AresWorld, type Routine } from '../../src/world/creatures/aresFauna/plan'
import { followRoll, newTumblerState, tumblerPose, tumblerSlope } from '../../src/world/creatures/aresFauna/pose'

const pad = { x: 0, z: 0 }
const sand: AresWorld = {
  seed: 1746, ground: () => 10, liquid: () => -100, clear: () => true, windX: 1, windZ: 0,
}
const centre = planAres(sand, pad)!.site
// A distinct crest, with a gentle shoulder behind the lip.
const ridge = { ...sand, ground: (x: number) => 30 - Math.abs(x - centre.x) * .29 }
const hill = planAres(ridge, pad)!
const sample = (i: number, t: number) => tumblerPose(hill, i, t, ridge.ground, newTumblerState())
const timeOf = (r: Routine, activity: Activity) => {
  const leg = r.legs.find(s => s.activity === activity)!
  return leg.start + leg.duration / 2 - r.offset
}

describe('individual Rust Tumblers (#1746)', () => {
  it('keeps the tilt on the near bank as a delayed tumbler turns back onto its route', () => {
    const bank = (x: number) => .35 * Math.abs(x - 4)
    const dt = 1 / 60
    const from = { x: 0, y: bank(0), z: 0 }
    let heading = 1.5 * ARES.tumbleTurn * dt
    // The timetable is already over the ridge. The heading catches
    // up in frame two, well before the feet can reach the other slope.
    for (let frame = 0; frame < 3; frame++) {
      const next = { ...newTumblerState(), x: 8, y: bank(8) }
      next.slope = tumblerSlope(next, bank)
      followRoll(next, from, heading, [], dt, bank)
      expect(next.y).toBeCloseTo(bank(next.x), 8)
      expect(next.slope).toBeCloseTo(tumblerSlope(next, bank), 8)
      Object.assign(from, { x: next.x, y: next.y, z: next.z })
      heading = next.yaw
    }
  })

  it('replays individual temperaments and independent wake times from the world seed', () => {
    const rs = hill.routines
    expect(rs).toEqual(planAres(ridge, pad)!.routines)
    expect(rs).toHaveLength(TUMBLERS)
    for (const key of Object.keys(rs[0].personality) as (keyof Routine['personality'])[]) {
      expect(new Set(rs.map(r => r.personality[key])).size).toBe(TUMBLERS)
    }
    const events = rs.map(r => {
      const nap = r.legs.find(s => s.activity === Activity.Nap)!
      return nap.start + nap.duration - r.offset
    })
    for (let i = 0; i < rs.length; i++) {
      const t = events[i]
      expect(sample(i, t - 2).curl).toBe(1)
      expect(sample(i, t + .1).curl).toBe(0)
      expect(rs.filter((_, j) => sample(j, t - .05).activity === Activity.Nap && sample(j, t + .05).activity === Activity.Watch)).toHaveLength(1)
    }
  })

  it('never sends two of them over the same ground at the same moment, in this round or any later one (#1303)', () => {
    const now = Array.from({ length: TUMBLERS }, newTumblerState)
    for (const seed of [1746, 7919, 31676, 95028]) for (const world of [{ ...sand, seed }, { ...ridge, seed }]) {
      const plan = planAres(world, pad)!, [{ period }] = plan.routines
      // One length for all: a round without a meeting is followed by another.
      for (const r of plan.routines) expect(r.period).toBe(period)
      let closest = Infinity
      for (let t = 0; t < period; t += .05) {
        for (let i = 0; i < TUMBLERS; i++) tumblerPose(plan, i, t, world.ground, now[i])
        for (let i = 0; i < TUMBLERS; i++) for (let j = 0; j < i; j++) {
          closest = Math.min(closest, Math.hypot(now[i].x - now[j].x, now[i].z - now[j].z))
        }
      }
      // The plan looks twenty times a second too, but not at the same instants.
      expect(closest, `seed ${seed}`).toBeGreaterThan(APART - .1)
    }
  })

  it('sniffs on foot, digs in place, stretches out and naps even on flat land', () => {
    const plan = planAres(sand, pad)!
    for (const [i, r] of plan.routines.entries()) {
      const at = (act: Activity) => tumblerPose(plan, i, timeOf(r, act), sand.ground, newTumblerState())
      expect(at(Activity.Forage).speed).toBeGreaterThan(0)
      expect(at(Activity.Dig).lookPitch).toBeLessThan(0)
      expect(at(Activity.Dig).speed).toBe(0)
      expect(at(Activity.Lounge).lounge).toBe(1)
      expect(at(Activity.Nap).curl).toBe(1)
      expect(r.legs.some(s => s.activity === Activity.JoyRoll)).toBe(false)
    }
  })

  it('looks beyond a flat starting patch for a safe run, without taking a sheer drop', () => {
    const flatRadius = 95
    const ground = (x: number, z: number) => {
      const d = Math.hypot(x - centre.x, z - centre.z)
      return 10 + Math.max(0, Math.min(55, d - flatRadius)) * .2
    }
    const plan = planAres({ ...sand, ground }, pad)!
    expect(plan.dune).toBe(true)
    const cliff = planAres({ ...sand, ground: (x, z) => Math.hypot(x - centre.x, z - centre.z) < flatRadius ? 10 : 80 }, pad)!
    expect(cliff.dune).toBe(false)
  })

  it('climbs to the lip, wiggles, then rolls downhill and unfolds on whole turns', () => {
    for (const [i, r] of hill.routines.entries()) {
      const j = r.legs.findIndex(s => s.activity === Activity.Climb)
      expect(j).toBeGreaterThanOrEqual(0)
      const [climb, rim, roll] = r.legs.slice(j, j + 3)
      expect([rim.activity, roll.activity]).toEqual([Activity.Rim, Activity.JoyRoll])
      expect(ridge.ground(climb.bx)).toBeGreaterThan(ridge.ground(climb.ax))
      expect(Math.abs(climb.bx - centre.x)).toBeLessThan(.51)
      const t = rim.start + ARES.turn + .5 - r.offset
      expect(sample(i, t).yaw).not.toBe(sample(i, t + .1).yaw)
      const go = roll.start + ARES.furl - r.offset
      const mid = sample(i, go + roll.travel / 2)
      expect(mid.curl).toBe(1)
      expect(mid.y).toBeLessThan(sample(i, go).y)
      const done = sample(i, go + roll.travel + .8)
      expect(done.y).toBeLessThan(mid.y)
      expect(Math.sin(done.roll)).toBeCloseTo(0, 8)
    }
  })

  it('chases a friend, trades the lead and separates again', () => {
    for (const [i, r] of hill.routines.entries()) {
      if (r.partner < 0 || i > r.partner) continue
      const friend = hill.routines[r.partner]
      expect(friend.partner).toBe(i)
      const together = timeOf(r, Activity.Chase)
      const a = sample(i, together), b = sample(r.partner, together)
      expect(b.activity).toBe(Activity.Chase)
      expect(Math.hypot(a.x - b.x, a.z - b.z)).toBeLessThan(6)
      expect(timeOf(r, Activity.Tag)).toBeGreaterThan(timeOf(friend, Activity.Tag))
      const after = timeOf(r, Activity.Tag) + 7
      expect(sample(i, after).activity).not.toBe(sample(r.partner, after).activity)
    }
  })

  it('stays on the ground through every transition and across each loop seam', () => {
    for (const [i, r] of hill.routines.entries()) for (const leg of r.legs) {
      const t = leg.start - r.offset
      const a = sample(i, t - .01), b = sample(i, t + .01)
      expect(a.y).toBe(ridge.ground(a.x))
      expect(Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z)).toBeLessThanOrEqual(ARES.tumbleLimit * .02)
      expect(Math.abs(Math.sin((a.yaw - b.yaw) / 2))).toBeLessThan(.06)
    }
  })
})
