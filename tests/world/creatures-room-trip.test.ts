import { afterEach, expect, it } from 'vitest'
import { generateTerrain } from '../../src/world/terrain/generate'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { forestOccupancy } from '../../src/world/terrain/forest'
import { defaultTerrainSettings, KIND_ALPINE, LOOK_ALPINE } from '../../src/world/terrain/settings'
import { planCreatures } from '../../src/world/creatures/plan'
import { creaturePose, creatureStanding, newCreaturePose } from '../../src/world/creatures/pose'
import { visitPose } from '../../src/world/creatures/visit'
import { creatureTrip, followCreatureTrip, planHold, proposeCreatureTrip, receiveCreatureEvent, refuseCreatureEvent, resetCreatureEvents, retellCreatureEvents, setCreatureRoom, type CreatureTripState } from '../../src/world/creatures/events'
import { CREATURE_ASIDE, CREATURE_PLAN_SHAPES, CREATURE_SCALE_MAX, CREATURE_PLANS, CREATURE_TRIP_LIMITS, CREATURE_VISIT, decodeCreatureEvent, encodeCreatureEvent, type CreatureEvent } from '../../shared/creatureEvents'
import { SIERRA_DEER_FAMILY, SIERRA_PAD_KEEP_OUT } from '../../src/world/creatures/worldFauna/species'

it('gives each creature plan its own number so visits cannot reach another family', () => {
  const numbers = Object.values(CREATURE_PLANS)
  expect(new Set(numbers).size).toBe(numbers.length)
})

// Two clients given the same room record must draw the same animal in the same place at every
// room time; otherwise players standing side by side watch the fawn walk to different spots.
// Each client here builds its own world and plan from the seed, as a real client does.
function client(seed: number) {
  const terrain = generateTerrain(seed, {
    ...defaultTerrainSettings(), kind: KIND_ALPINE, look: LOOK_ALPINE, alpineAscent: 1, alpineRelief: 4,
  })
  const sampler = new HeightSampler(terrain)
  const ground = (x: number, z: number) => sampler.heightAt(x, z)
  const pad = SIERRA_PAD_KEEP_OUT, trees = forestOccupancy(terrain)
  const plan = planCreatures({
    seed, ground, water: 0,
    clear: (x: number, z: number, r: number) => Math.hypot(x - pad.x, z - pad.z) > pad.radius + r && !trees.overlaps(x, z, r),
  }, [SIERRA_DEER_FAMILY])
  return { plan, ground }
}

afterEach(() => { setCreatureRoom(undefined); resetCreatureEvents() })

it('plays one record as the same trip on two clients, at the same room times', () => {
  const seed = 373048
  const sender = client(seed), receiver = client(seed)
  // The room refuses any animal not in the declared shape: a family that grew would never agree.
  expect(CREATURE_PLAN_SHAPES[CREATURE_PLANS.sierraDeer]).toEqual(sender.plan.groups.map(g => g.members.length))
  // The room's reach for a step aside assumes no larger animal: a bigger one's honest steps would be refused.
  for (const herd of sender.plan.groups) for (const m of herd.members) expect(m.spec.scale).toBeLessThanOrEqual(CREATURE_SCALE_MAX)
  const sent: CreatureEvent[] = []
  setCreatureRoom({ active: () => true, speaksFor: id => id === 7, send: e => sent.push(e) })
  const fawn = 1, seat = { x: 0, z: 0, hx: 1, hz: 0 }
  const base = 1_800_000_000
  let visits = 0, asides = 0
  for (let second = 0; second < sender.plan.groups[0].cycle && (visits < 4 || asides < 4); second += 7) {
    const now = base + second
    if (creatureStanding(sender.plan, 0, fawn, now, seat) < 14) continue
    for (let k = 0; k < 8; k++) {
      const a = k * Math.PI / 4, x = seat.x + 8 * Math.cos(a), z = seat.z + 8 * Math.sin(a)
      const kind = visits <= asides ? CREATURE_VISIT : CREATURE_ASIDE
      // Not for someone this client does not speak for.
      expect(proposeCreatureTrip(sender.plan, CREATURE_PLANS.sierraDeer, 0, fawn, kind, now, x, z, 8)).toBeUndefined()
      const before = sent.length
      const built = proposeCreatureTrip(sender.plan, CREATURE_PLANS.sierraDeer, 0, fawn, kind, now, x, z, 7)
      if (!built) continue
      // An honest trip is one the room accepts: no shorter or longer than its kind's limits.
      const limits = CREATURE_TRIP_LIMITS[kind]
      expect(built.end - built.start).toBeGreaterThanOrEqual(limits.least)
      expect(built.end - built.start).toBeLessThanOrEqual(limits.most)
      expect(sent.length).toBe(before + 1)
      // Through the wire, as the room relays it.
      const wire = JSON.parse(JSON.stringify(encodeCreatureEvent(sent.at(-1)!)))
      const record = decodeCreatureEvent(wire)!
      expect(record, JSON.stringify(wire)).not.toBeNull()
      expect(record.start).toBeGreaterThan(now)
      const mine = creatureTrip(sender.plan, record), theirs = creatureTrip(receiver.plan, record)
      expect(mine, 'the sender can play its own record').toBeDefined()
      expect(theirs, 'another client can build it').toEqual(mine)
      const p = newCreaturePose(4), q = newCreaturePose(4)
      for (let t = record.start - 0.5; t < record.end + 1; t += 0.1) {
        creaturePose(sender.plan, 0, fawn, t, sender.ground, p)
        creaturePose(receiver.plan, 0, fawn, t, receiver.ground, q)
        expect(visitPose(sender.plan.groups[0], mine!, t, sender.ground, p)).toBe(visitPose(receiver.plan.groups[0], theirs!, t, receiver.ground, q))
        expect(q, `room time ${t}`).toEqual(p)
      }
      if (kind === CREATURE_ASIDE && !asides) {
        // An unanswered step starts locally. A late refusal skips the remaining wait,
        // leaving the rest of the walk intact and the feet in exactly the same place.
        const local: CreatureTripState = { pending: built }
        followCreatureTrip(sender.plan, record.plan, 0, fawn, record.start, local)
        expect(local.trip).toBe(built)
        const { out, hold, end } = built
        const halfway = built.start + out.pre + out.move + out.post + hold / 2
        visitPose(sender.plan.groups[0], built, halfway, sender.ground, p)
        refuseCreatureEvent(record)
        followCreatureTrip(sender.plan, record.plan, 0, fawn, halfway, local)
        expect(local.trip).toBe(built)
        expect(built.end).toBeCloseTo(end - hold / 2)
        visitPose(sender.plan.groups[0], built, halfway, sender.ground, q)
        expect(q.x).toBeCloseTo(p.x)
        expect(q.z).toBeCloseTo(p.z)
        // The room agrees: the record is what plays, the same trip.
        receiveCreatureEvent(record)
        const agreed: CreatureTripState = { pending: mine }
        followCreatureTrip(sender.plan, CREATURE_PLANS.sierraDeer, 0, fawn, record.start - 0.25, agreed)
        expect(agreed.trip).toEqual(mine)
        expect(agreed.pending).toBeUndefined()
        resetCreatureEvents()
      }
      if (kind === CREATURE_VISIT) visits++; else asides++
      break
    }
  }
  expect(visits, 'found visits to check').toBeGreaterThanOrEqual(2)
  expect(asides, 'found steps aside to check').toBeGreaterThanOrEqual(2)
  // A record for an animal this world does not have, or a kind it does not know, builds nothing.
  const any = decodeCreatureEvent(encodeCreatureEvent(sent[0]))!
  expect(creatureTrip(receiver.plan, { ...any, member: 9 })).toBeUndefined()
  expect(creatureTrip(receiver.plan, { ...any, kind: 9 })).toBeUndefined()
  expect(creatureTrip(receiver.plan, { ...any, end: any.end + 5 })).toBeUndefined()
})

it('follows an animal that breaks off its trip once more, for somebody who has just reconnected', () => {
  // Reconnecting brings all the trips of that chain again. Whoever is on the second one by then must not wait
  // for the first: the animal would go home on their screen and stand somewhere else on everybody else's.
  const { plan } = client(373048), key = CREATURE_PLANS.alpineGoats, fawn = 1, seat = { x: 0, z: 0, hx: 1, hz: 0 }
  plan.groups[0].aside = { pace: 1 }
  let checked = 0
  for (let start = 1_800_000_000; start < 1_800_000_000 + plan.groups[0].cycle && checked < 3; start += 7) {
    if (creatureStanding(plan, 0, fawn, start, seat) < 0) continue
    const chain: CreatureEvent[] = [], send = (e: CreatureEvent) => chain.push(e)
    const first = planHold(plan, key, 0, fawn, start, start + 10, 7, undefined, send)
    const second = first && planHold(plan, key, 0, fawn, start + 6, start + 20, 8, first, send)
    const third = second && planHold(plan, key, 0, fawn, start + 14, start + 30, 7, second, send)
    if (!third || chain.length < 3) continue
    checked++
    const follow = (state: CreatureTripState, now: number) => { followCreatureTrip(plan, key, 0, fawn, now, state); return state.trip?.start }
    resetCreatureEvents(chain.slice(0, 2))
    const back: CreatureTripState = {}
    expect(follow(back, start + 7), 'is on the second trip').toBe(second.start)
    // The line drops and comes back, and then the animal is asked once more.
    resetCreatureEvents(chain.slice(0, 2))
    expect(follow(back, start + 12), 'stays on it').toBe(second.start)
    receiveCreatureEvent(chain[2])
    expect(follow(back, start + 13.5), 'goes on to the third').toBe(third.start)
    // So does somebody who reconnects with the third already agreed, or only joins now.
    const late: CreatureTripState = { trip: second }
    resetCreatureEvents(chain)
    expect(follow(late, start + 13.5)).toBe(third.start)
    resetCreatureEvents(chain)
    expect(follow({}, start + 13.5)).toBe(third.start)
    retellCreatureEvents(key, 0, fawn)
    expect(follow({}, start + 14.5)).toBe(third.start)
  }
  expect(checked, 'found chains to check').toBeGreaterThan(0)
})

it('sends nothing without a room', () => {
  // Offline the fauna decides locally and never reaches for a plan here.
  expect(proposeCreatureTrip({ groups: [] } as never, CREATURE_PLANS.sierraDeer, 0, 1, CREATURE_VISIT, 1_800_000_000, 8, 0, 7)).toBeUndefined()
})
