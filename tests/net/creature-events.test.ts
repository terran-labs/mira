/**
 * Animals' trips agreed by the room (#762, shared/creatureEvents.ts). What a player would see
 * as a bug: an animal starting two trips at once on different screens (two records for one
 * animal), a trip conjured by someone it does not concern, an animal held for a person who left,
 * a newcomer seeing the animal somewhere other than where everyone else sees it, or a record
 * that does not survive the wire.
 */
import { beforeEach, describe, expect, it } from 'vitest'
import { type Peer, Room } from '../../server/room'
import {
  CREATURE_ASIDE, CREATURE_EVENT_LEAD, CREATURE_EVENT_WINDOW, VISIT_FAR, VISIT_STILL_SPEED, toQuarters, CREATURE_LIVE_PER_PERSON, CREATURE_PLAN_SHAPES, CREATURE_PLANS, CREATURE_REVISIT_COOLDOWN, CREATURE_TRIP_LIMITS, CREATURE_TRIP_MAX,
  BIGFOOT_ASIDE_SECONDS, CREATURE_VISIT, CREATURE_CHAIN_MOST, CREATURE_CHAIN_SECONDS, GOATS_PER_BAND, GOAT_ASIDE_FAR, GOAT_ASIDE_WALK, GOAT_TRIP_MAX,
  creatureCooldown, creatureTripReach, decodeCreatureEvent, encodeCreatureEvent, type CreatureEvent,
} from '../../shared/creatureEvents'
import { BOT_ID_BASE, MAX_JSON_BYTES, PROTOCOL_VERSION, type ServerMessage, encodeState } from '../../shared/protocol'

describe('creature record on the wire', () => {
  it('comes back exactly, at the extremes of every field', () => {
    const cases: CreatureEvent[] = [
      { plan: 1, group: 0, member: 1, kind: CREATURE_VISIT, start: 1_800_000_000.5, end: 1_800_000_013.123456789, x: -412, z: 880, who: 3 },
      { plan: 1, group: 0, member: 2, kind: 255, start: 0.25, end: 0.25 + CREATURE_TRIP_MAX, x: 8000, z: -8000, who: 0xffff },
      { plan: 1, group: 0, member: 0, kind: CREATURE_ASIDE, start: 2 ** 31 + 0.5, end: 2 ** 31 + 0.75, x: 0, z: 0, who: BOT_ID_BASE + 63 },
      { plan: 2, group: 5, member: 3, kind: CREATURE_ASIDE, start: 1_800_000_000.5, end: 1_800_000_090.484375, x: -8000, z: 12, who: 9, from: [-8000 + 4 * GOAT_ASIDE_WALK, 12], after: 1_799_999_990.5 },
    ]
    for (const e of cases) {
      const text = JSON.stringify({ type: 'creature', e: encodeCreatureEvent(e) })
      expect(decodeCreatureEvent(JSON.parse(text).e)).toEqual(e)
    }
  })

  it('refuses anything out of shape or range, and any animal its plan does not have', () => {
    const good = encodeCreatureEvent({ plan: 1, group: 0, member: 1, kind: 1, start: 100, end: 110, x: 4, z: 8, who: 2 })
    expect(decodeCreatureEvent(good)).not.toBeNull()
    const bad: unknown[] = [null, 'x', {}, good.slice(0, 8), [...good, 1]]
    const shape = CREATURE_PLAN_SHAPES[CREATURE_PLANS.sierraDeer]
    for (const [i, value] of [[0, 256], [0, 0], [0, 9], [1, shape.length], [2, shape[0]], [2, 255], [1, -1], [2, 1.5], [3, 0], [4, Number.NaN], [5, 100], [5, 100 + CREATURE_TRIP_MAX + 1],
      [6, 8001], [7, 0.25], [8, 0], [8, 0x10000], [3, '1']] as const) {
      const copy: unknown[] = [...good]; copy[i] = value; bad.push(copy)
    }
    // A goat's step aside says where from: no further than a goat walks, and after a trip that came before it.
    const goat = encodeCreatureEvent({ plan: 2, group: 0, member: 1, kind: CREATURE_ASIDE, start: 100, end: 130, x: 4, z: 8, who: 2, from: [4, 0], after: 90 })
    expect(decodeCreatureEvent(goat)).not.toBeNull()
    bad.push(goat.slice(0, 9), goat.slice(0, 11), [...goat, 1], [...good, 4, 0, 0])
    for (const [i, value] of [[6, 4 + 4 * GOAT_ASIDE_WALK], [7, 1 + 4 * GOAT_ASIDE_WALK], [9, 0.5], [9, null], [9, 1e9], [10, Number.NaN], [11, 100], [11, -1], [11, '90'], [5, 100 + GOAT_TRIP_MAX + 1]] as const) {
      const copy: unknown[] = [...goat]; copy[i] = value; bad.push(copy)
    }
    for (const raw of bad) expect(decodeCreatureEvent(raw), JSON.stringify(raw)).toBeNull()
  })
})

class FakePeer implements Peer {
  json: ServerMessage[] = []
  longest = 0
  send(data: string | Uint8Array): void { if (typeof data === 'string') { this.longest = Math.max(this.longest, data.length); this.json.push(JSON.parse(data)) } }
  close(): void {}
  all<T extends ServerMessage['type']>(type: T): Extract<ServerMessage, { type: T }>[] {
    return this.json.filter((m) => m.type === type) as never
  }
}

let clock = 0
let room: Room
function join(name: string, largeWelcome = true) {
  const peer = new FakePeer()
  room.connect(peer)
  room.receive(peer, JSON.stringify({ type: 'hello', v: PROTOCOL_VERSION, modes: 2, name, ...(largeWelcome ? { largeWelcome: true } : {}) }))
  return { peer, id: peer.all('welcome')[0]!.id }
}
const send = (peer: Peer, msg: object) => room.receive(peer, JSON.stringify(msg))
const now = () => clock / 1000
const trip = (who: number, over: Partial<CreatureEvent> = {}): CreatureEvent =>
  ({ plan: 1, group: 0, member: 1, kind: CREATURE_VISIT, start: now() + 0.5, end: now() + 12, x: -40, z: 22, who, ...over })
/** A goat's step aside, setting off from two metres short of where it goes. */
const goatSteps = (who: number, over: Partial<CreatureEvent> = {}): CreatureEvent => {
  const e = trip(who, { plan: CREATURE_PLANS.alpineGoats, kind: CREATURE_ASIDE, after: 0, ...over })
  return { from: [e.x, e.z - 8], ...e }
}
const offer = (peer: Peer, e: CreatureEvent) => send(peer, { type: 'creature', e: encodeCreatureEvent(e) })
// Where each player stands and how fast it moves. The default trip's target, (-10, 5.5), is
// 4.5 m from HERE: a patient visitor's distance.
const HERE: [number, number, number] = [-10, 0, 10]
const at = new Map<Peer, { p: [number, number, number]; v: [number, number, number] }>()
function place(peer: Peer, p: [number, number, number], v: [number, number, number] = [0, 0, 0], id = 0, bot = false) {
  if (!bot) at.set(peer, { p, v })
  room.receive(peer, encodeState({ id, bot, t: now(), p, q: [0, 0, 0, 1], v, w: [0, 0, 0], input: { x: 0, y: 0, z: 0, w: 0, brakes: false, special: false, fire: false } }))
}
/** A claim from a client reporting its vehicle as it goes, as a real one does twenty times a second. */
const propose = (peer: Peer, e: CreatureEvent) => {
  const here = at.get(peer) ?? { p: HERE, v: [0, 0, 0] as [number, number, number] }
  place(peer, here.p, here.v)
  offer(peer, e)
}
const heard = (peer: FakePeer) => peer.all('creature').map(m => decodeCreatureEvent(m.e))

describe('creature records in the room', () => {
  beforeEach(() => { clock = 1_800_000_000_000; room = new Room('test', { now: () => clock }) })

  it('keeps the existing room numbers and skips the forest walker on both sides of an older connection', () => {
    const { sierraDeer, alpineGoats, glacialYeti, glacialBears, alpineBigfoot } = CREATURE_PLANS
    expect([sierraDeer, alpineGoats, glacialYeti, glacialBears, alpineBigfoot]).toEqual([1, 2, 3, 4, 5])
    const a = join('A'), b = join('B')
    const walker = goatSteps(a.id, { plan: alpineBigfoot, member: 0 })
    const visit = trip(a.id, { plan: alpineBigfoot, member: 0 })
    const deer = trip(a.id)
    expect(decodeCreatureEvent(encodeCreatureEvent(visit))).toEqual(visit)
    expect(decodeCreatureEvent(encodeCreatureEvent({ ...walker, member: 1 }))).toBeNull()
    // Older rooms and clients run the same shape check before reading
    // any plan-specific fields. Recreate that table for this exchange.
    const shape = CREATURE_PLAN_SHAPES[alpineBigfoot]
    Reflect.deleteProperty(CREATURE_PLAN_SHAPES, alpineBigfoot)
    try {
      propose(a.peer, walker)
      propose(a.peer, visit)
      propose(a.peer, deer)
      expect(heard(b.peer)).toEqual([deer])
      const welcome = [walker, deer, visit].map(encodeCreatureEvent)
      expect(welcome.flatMap(raw => decodeCreatureEvent(raw) ?? [])).toEqual([deer])
    } finally { Reflect.set(CREATURE_PLAN_SHAPES, alpineBigfoot, shape) }
    propose(a.peer, walker)
    expect(heard(b.peer)).toEqual([deer, walker])
  })

  it('says in its welcome that it agrees trips, and relays an accepted one to everyone, its sender included', () => {
    const a = join('A'), b = join('B')
    expect(a.peer.all('welcome')[0]!.creatures).toEqual([])
    const e = trip(a.id)
    propose(a.peer, e)
    expect(heard(a.peer)).toEqual([e])
    expect(heard(b.peer)).toEqual([e])
  })

  it('refuses a second trip for an animal on one, a sender who is not the person named, a stranger, and a start far from its clock', () => {
    const a = join('A'), b = join('B')
    propose(a.peer, trip(a.id))
    // Another person's trip for the same animal while the first is live: first accepted wins.
    propose(b.peer, trip(b.id, { kind: CREATURE_ASIDE }))
    // B speaking for A, and for someone not in the room.
    propose(b.peer, trip(a.id, { member: 2 }))
    propose(b.peer, trip(999, { member: 2 }))
    // A non-host speaking for a bot.
    propose(b.peer, trip(BOT_ID_BASE, { member: 2 }))
    // Starts outside the window either way.
    propose(b.peer, trip(b.id, { member: 2, start: now() + CREATURE_EVENT_WINDOW + 0.5, end: now() + 14 }))
    propose(b.peer, trip(b.id, { member: 2, start: now() - CREATURE_EVENT_WINDOW - 0.5, end: now() + 8 }))
    expect(heard(b.peer)).toHaveLength(1)
    // Once the first trip is over, the animal is free again.
    clock += 12_000
    const next = trip(b.id)
    propose(b.peer, next)
    expect(heard(a.peer).at(-1)).toEqual(next)
  })

  it('accepts a host speaking for a bot it drives, and frees that animal when the bot goes', () => {
    const host = join('Host'), guest = join('Guest')
    const bot = BOT_ID_BASE + 2
    place(host.peer, [0, 0, 0], [0, 0, 0], bot, true)
    propose(guest.peer, trip(bot))
    expect(heard(guest.peer)).toHaveLength(0)
    propose(host.peer, trip(bot, { kind: CREATURE_ASIDE }))
    expect(heard(guest.peer)).toHaveLength(1)
    send(host.peer, { type: 'bot-leave', bot })
    propose(guest.peer, trip(guest.id))
    expect(heard(guest.peer)).toHaveLength(2)
  })

  it('frees an animal at once when its person leaves, and still hands the trip to a newcomer until it ends', () => {
    const a = join('A'), b = join('B')
    const e = trip(a.id)
    propose(a.peer, e)
    room.disconnect(a.peer)
    // B may start the animal on a new trip immediately; nothing waits on A.
    clock += 1000
    const next = trip(b.id, { end: now() + 9 })
    propose(b.peer, next)
    expect(heard(b.peer)).toEqual([e, next])
    // A newcomer is shown the trip everyone present is playing.
    const c = join('C')
    expect(c.peer.all('welcome')[0]!.creatures!.map(decodeCreatureEvent)).toEqual([next])
    // A trip whose person left still reaches a newcomer while it lasts.
    const d0 = join('D0')
    propose(d0.peer, trip(d0.id, { member: 0 }))
    room.disconnect(d0.peer)
    const d = join('D')
    expect(d.peer.all('welcome')[0]!.creatures!.map(decodeCreatureEvent)).toContainEqual(trip(d0.id, { member: 0 }))
    // And none once it has ended.
    clock += CREATURE_TRIP_MAX * 1000
    expect(join('E').peer.all('welcome')[0]!.creatures).toEqual([])
  })

  // One person must not be able to hold every animal, or flood the welcome everyone else receives.
  it('holds a person to a few live trips at once, and refuses an animal or plan the room does not know', () => {
    const a = join('A'), b = join('B')
    // The largest family sets the limit: a vehicle passing Glacial's Yeti file makes several step aside (#1012).
    // It is also enough for every goat of a band on its shelf to make way at once (#820).
    expect(CREATURE_LIVE_PER_PERSON).toBeGreaterThanOrEqual(GOATS_PER_BAND)
    const plan = CREATURE_PLANS.glacialYeti
    expect(CREATURE_LIVE_PER_PERSON).toBeLessThan(CREATURE_PLAN_SHAPES[plan][0])
    for (let member = 0; member <= CREATURE_LIVE_PER_PERSON; member++) propose(a.peer, trip(a.id, { kind: CREATURE_ASIDE, plan, member }))
    expect(heard(b.peer).map(e => e!.member)).toEqual([...Array(CREATURE_LIVE_PER_PERSON).keys()])
    clock += 13_000
    for (const over of [{ plan: 9 }, { plan: 5 }, { plan: 0 }, { group: 1 }, { member: 3 }, { member: 200 }]) propose(b.peer, trip(b.id, over))
    expect(heard(b.peer)).toHaveLength(CREATURE_LIVE_PER_PERSON)
  })

  it('makes the same person wait before the same animal visits them again, but not anyone else', () => {
    const a = join('A'), b = join('B')
    const first = trip(a.id)
    propose(a.peer, first)
    clock = (first.end + 1) * 1000
    propose(a.peer, trip(a.id))
    expect(heard(b.peer)).toHaveLength(1)
    clock = (first.end + CREATURE_REVISIT_COOLDOWN + 1) * 1000
    const second = trip(a.id)
    propose(a.peer, second)
    expect(heard(b.peer).at(-1)).toEqual(second)
    // Someone else may have the animal as soon as A's visit is over.
    clock = (second.end + 0.1) * 1000
    const other = trip(b.id)
    propose(b.peer, other)
    expect(heard(b.peer).at(-1)).toEqual(other)
  })

  it('keeps its live trips out of an old client\'s welcome, and hands them to a current one', () => {
    const people = [join('P0'), join('P1'), join('P2')]
    for (const [member, p] of people.entries()) propose(p.peer, trip(p.id, { kind: CREATURE_ASIDE, member }))
    expect(heard(people[0].peer)).toHaveLength(3)
    const old = join('Old', false)
    expect(old.peer.longest).toBeLessThanOrEqual(MAX_JSON_BYTES)
    expect(old.peer.all('welcome')[0]!.creatures).toBeUndefined()
    expect(join('New').peer.all('welcome')[0]!.creatures).toHaveLength(3)
  })

  // A trip of no real length never counts against anyone; a long aside could hold an animal.
  it('refuses a trip shorter or longer than its kind allows, one already over, and a kind it does not know', () => {
    const a = join('A')
    propose(a.peer, trip(a.id, { kind: CREATURE_ASIDE, end: now() + 0.5 + 0.001 }))
    propose(a.peer, trip(a.id, { kind: CREATURE_ASIDE, end: now() + 0.5 + 0.9 }))
    propose(a.peer, trip(a.id, { end: now() + 0.5 + 2.4 }))
    propose(a.peer, trip(a.id, { kind: CREATURE_ASIDE, end: now() + 0.5 + 45 }))
    propose(a.peer, trip(a.id, { kind: 3 }))
    // Inside the window and the right length, but over before anyone could see it.
    propose(a.peer, trip(a.id, { kind: CREATURE_ASIDE, start: now() - 2, end: now() - 1 }))
    propose(a.peer, trip(a.id, { start: now() - 2, end: now() + 1 }))
    expect(heard(a.peer)).toHaveLength(0)
    propose(a.peer, trip(a.id, { kind: CREATURE_ASIDE, end: now() + 0.5 + 1 }))
    propose(a.peer, trip(a.id, { member: 2, end: now() + 0.5 + 2.5 }))
    expect(heard(a.peer)).toHaveLength(2)
  })

  // The room keeps nothing for animals that do not exist or trips already over, so a flood from
  // one client leaves every real animal free for everyone else.
  it('lets another person claim an animal at once after one client floods it with 300 claims', () => {
    const a = join('A'), b = join('B')
    for (let i = 0; i < 300; i++) {
      clock += 25
      const n = i % 3
      propose(a.peer, n === 0 ? trip(a.id, { group: 1 + (i % 200), member: i % 250, kind: CREATURE_ASIDE })
        : n === 1 ? trip(a.id, { member: 3 + (i % 250) })
          : trip(a.id, { member: i % 3, kind: CREATURE_ASIDE, start: now() - 2, end: now() - 1 }))
    }
    expect(heard(b.peer)).toHaveLength(0)
    const mine = trip(b.id)
    propose(b.peer, mine)
    expect(heard(b.peer)).toEqual([mine])
  })

  // Chained steps aside would let one client keep an animal the room cannot see a vehicle near.
  it('refuses the same person stepping the same animal aside again at once, but not anyone else', () => {
    const a = join('A'), b = join('B')
    const first = trip(a.id, { kind: CREATURE_ASIDE, end: now() + 6 })
    propose(a.peer, first)
    clock = (first.end + 0.1) * 1000
    propose(a.peer, trip(a.id, { kind: CREATURE_ASIDE, end: now() + 6 }))
    expect(heard(b.peer)).toHaveLength(1)
    const other = trip(b.id, { kind: CREATURE_ASIDE, end: now() + 6 })
    propose(b.peer, other)
    expect(heard(b.peer).at(-1)).toEqual(other)
    clock = (Math.max(first.end + CREATURE_TRIP_LIMITS[CREATURE_ASIDE].cooldown, other.end) + 0.1) * 1000
    const again = trip(a.id, { kind: CREATURE_ASIDE, end: now() + 6 })
    propose(a.peer, again)
    expect(heard(b.peer).at(-1)).toEqual(again)
  })

  it('Nothing an attacker can send may lock another player out for longer than one honest trip of one animal', () => {
    const attacker = join('Attacker'), other = join('Other')
    const shape = CREATURE_PLAN_SHAPES[CREATURE_PLANS.sierraDeer]
    // The attacker sends an honest-shaped claim for every animal, as visits and steps aside in
    // turn, at its full message budget for three minutes; the other player tries each animal
    // twice a second. Longest wait the other player sees for each animal, in seconds:
    const waitingSince: number[] = [], longest: number[] = [], mineUntil: number[] = []
    const longestTrip = Math.max(...Object.values(CREATURE_TRIP_LIMITS).map(l => l.most))
    for (let step = 0; step < 180 * 40; step++) {
      clock += 25
      const member = step % shape[0], kind = step % 2 ? CREATURE_VISIT : CREATURE_ASIDE
      propose(attacker.peer, trip(attacker.id, { member, kind, end: now() + 0.5 + CREATURE_TRIP_LIMITS[kind].most }))
      if (step % 20) continue
      for (let m = 0; m < shape[0]; m++) {
        // Not while its own trip still holds the animal: that is no lock-out.
        if (now() < (mineUntil[m] ?? -Infinity)) continue
        const before = heard(other.peer).filter(e => e!.who === other.id).length
        propose(other.peer, trip(other.id, { member: m, kind: CREATURE_ASIDE, end: now() + 2 }))
        const got = heard(other.peer).filter(e => e!.who === other.id).length > before
        if (got) { waitingSince[m] = Number.NaN; mineUntil[m] = heard(other.peer).at(-1)!.end }
        else {
          if (Number.isNaN(waitingSince[m] ?? Number.NaN)) waitingSince[m] = now()
          longest[m] = Math.max(longest[m] ?? 0, now() - waitingSince[m])
        }
      }
    }
    // One trip, started its lead after the claim, and the half second between the other's tries.
    for (let m = 0; m < shape[0]; m++) expect(longest[m], `animal ${m}`).toBeLessThanOrEqual(longestTrip + CREATURE_EVENT_LEAD + 0.5)
    // And the other player did get each animal, more than once.
    for (let m = 0; m < shape[0]; m++) expect(heard(other.peer).filter(e => e!.who === other.id && e!.member === m).length).toBeGreaterThan(1)
  })

  // A client must not claim an animal it is nowhere near: the room checks where it reports itself.
  it('refuses a claim from a person far from its target, from one not reporting, and a visit from one on the move', () => {
    const a = join('A'), b = join('B')
    place(a.peer, [200, 0, 200])
    propose(a.peer, trip(a.id))
    propose(a.peer, trip(a.id, { kind: CREATURE_ASIDE, member: 2 }))
    // B never reported a state, then reported one that has gone stale.
    offer(b.peer, trip(b.id))
    place(b.peer, HERE)
    clock += 2000
    offer(b.peer, trip(b.id))
    // Beside the animal but driving: no visit.
    place(b.peer, HERE, [VISIT_STILL_SPEED + 1, 0, 0])
    offer(b.peer, trip(b.id))
    expect(heard(a.peer)).toHaveLength(0)
  })

  it('accepts an honest claim at the edge of its range, a fast vehicle\'s farther on, and refuses one just past it', () => {
    const a = join('A')
    const visit = CREATURE_TRIP_LIMITS[CREATURE_VISIT].reach, aside = CREATURE_TRIP_LIMITS[CREATURE_ASIDE]
    expect(visit).toBeGreaterThanOrEqual(VISIT_FAR)
    // Targets due north of the player, in quarter metres.
    const north = (metres: number) => ({ x: toQuarters(HERE[0]), z: toQuarters(HERE[2] + metres) })
    place(a.peer, HERE)
    propose(a.peer, trip(a.id, { ...north(visit + 0.5), member: 0 }))
    propose(a.peer, trip(a.id, { ...north(visit - 0.5), member: 0 }))
    const speed = 20
    place(a.peer, HERE, [speed, 0, 0])
    const far = aside.reach + speed * aside.reachSeconds
    propose(a.peer, trip(a.id, { ...north(far + 0.5), kind: CREATURE_ASIDE, member: 1 }))
    propose(a.peer, trip(a.id, { ...north(far - 0.5), kind: CREATURE_ASIDE, member: 1 }))
    expect(heard(a.peer).map(e => [e!.member, e!.kind])).toEqual([[0, CREATURE_VISIT], [1, CREATURE_ASIDE]])
    // A goat notices a vehicle from further off, and the room allows it exactly that much more.
    const goat = { plan: CREATURE_PLANS.alpineGoats, kind: CREATURE_ASIDE }, ledge = creatureTripReach(goat, speed)
    expect(ledge).toBeGreaterThan(GOAT_ASIDE_FAR)
    propose(a.peer, goatSteps(a.id, { ...north(ledge + 0.5), member: 2 }))
    propose(a.peer, goatSteps(a.id, { ...north(ledge - 0.5), member: 3 }))
    expect(heard(a.peer).at(-1)).toMatchObject({ plan: goat.plan, member: 3 })
    expect(heard(a.peer)).toHaveLength(3)
  })

  // A deer walks its paces and comes back. A goat walks both ways, to a ledge its band has moved on to.
  it('holds a deer no longer than a deer needs, and a goat no longer than a goat does', () => {
    const a = join('A')
    propose(a.peer, trip(a.id, { kind: CREATURE_ASIDE, end: now() + 0.5 + CREATURE_TRIP_LIMITS[CREATURE_ASIDE].most + 1 }))
    propose(a.peer, goatSteps(a.id, { member: 2, end: now() + 0.5 + GOAT_TRIP_MAX + 1 }))
    expect(heard(a.peer)).toHaveLength(0)
    const e = goatSteps(a.id, { member: 2, end: now() + 0.5 + GOAT_TRIP_MAX })
    propose(a.peer, e)
    expect(heard(a.peer)).toEqual([e])
  })

  it.each([
    [CREATURE_PLANS.alpineGoats, GOAT_TRIP_MAX],
    [CREATURE_PLANS.alpineBigfoot, BIGFOOT_ASIDE_SECONDS],
  ])('refuses a longer step aside or a chain that overruns the shared limit for plan %i', (plan, limit) => {
    const a = join('A'), b = join('B')
    const first = goatSteps(a.id, { plan, member: 0, end: now() + .5 + limit })
    propose(a.peer, { ...first, end: first.end + .5 })
    expect(heard(b.peer)).toEqual([])
    propose(a.peer, first)
    expect(heard(b.peer)).toEqual([first])

    // A second driver can interrupt the trip but cannot restart the clock.
    // On the shorter goat route a third link is needed to reach the cap.
    clock += 40000
    let previous = first
    if (plan === CREATURE_PLANS.alpineGoats) {
      previous = goatSteps(b.id, { plan, member: 0, after: first.start, end: now() + limit })
      propose(b.peer, previous)
      clock += 60000
    }
    const last = goatSteps(b.id, { plan, member: 0, after: previous.start, end: first.start + CREATURE_CHAIN_SECONDS })
    expect(last.end - last.start).toBeLessThan(limit)
    propose(b.peer, { ...last, end: last.end + .5 })
    expect(heard(a.peer).at(-1)).toEqual(previous)
    propose(b.peer, last)
    expect(heard(a.peer).at(-1)).toEqual(last)
  })

  it('keeps the ordinary visit limit when Bigfoot walks over to a parked driver', () => {
    const a = join('A')
    const e = trip(a.id, { plan: CREATURE_PLANS.alpineBigfoot, member: 0, end: now() + .5 + CREATURE_TRIP_MAX })
    propose(a.peer, { ...e, end: e.end + 1 })
    propose(a.peer, e)
    expect(heard(a.peer)).toEqual([e])
  })

  // Two drivers meet the same goat. Each client knows where it is only from the trip it was on.
  it('lets a goat break off the trip it is on for another vehicle, but only the trip it is really on', () => {
    const a = join('A'), b = join('B'), c = join('C')
    // On no trip at all: nobody could build one that follows it.
    propose(c.peer, goatSteps(c.id, { after: now() - 5 }))
    expect(heard(c.peer)).toHaveLength(0)
    const first = goatSteps(a.id, { end: now() + 30 })
    propose(a.peer, first)
    clock += 5000
    // C has not heard of the first; and a deer's trip is never broken off.
    propose(c.peer, goatSteps(c.id, { end: now() + 20 }))
    propose(c.peer, goatSteps(c.id, { end: now() + 20, after: first.start - 0.5 }))
    const second = goatSteps(b.id, { end: now() + 30, after: first.start })
    propose(b.peer, second)
    // C answered the first at the same moment: B was heard first.
    propose(c.peer, goatSteps(c.id, { end: now() + 20, after: first.start }))
    expect(heard(c.peer)).toEqual([first, second])
    // Whoever joins now needs both, to know where the goat walked from.
    expect(join('D').peer.all('welcome')[0]!.creatures!.map(decodeCreatureEvent)).toEqual([first, second])
    clock = second.end * 1000 + 1
    expect(join('E').peer.all('welcome')[0]!.creatures).toEqual([])
  })

  it('lets nobody keep one goat for ever by breaking off trip after trip', () => {
    const a = join('A'), b = join('B')
    let last = goatSteps(a.id, { end: now() + 20 }), taken = 0
    const from = last.start
    propose(a.peer, last)
    for (let i = 0; i < 15; i++) {
      clock += 4000
      const next = goatSteps(a.id, { end: now() + 60, after: last.start })
      propose(a.peer, next)
      if (heard(b.peer).at(-1)!.start === next.start) { last = next; taken++ }
    }
    expect(taken).toBe(CREATURE_CHAIN_MOST - 1)
    expect(last.end - from).toBeLessThanOrEqual(CREATURE_CHAIN_SECONDS)
    clock = (last.end + 0.1) * 1000
    // Then it is anybody's; the same person waits, though not as long as for a deer.
    propose(a.peer, goatSteps(a.id))
    expect(heard(b.peer).at(-1)).toEqual(last)
    const other = goatSteps(b.id, { end: now() + 5 })
    propose(b.peer, other)
    expect(heard(b.peer).at(-1)).toEqual(other)
    expect(creatureCooldown(other)).toBeLessThan(CREATURE_TRIP_LIMITS[CREATURE_ASIDE].cooldown)
  })

  it('gives colluders across the map nothing, and an honest player by the fawn its visit within one trip', () => {
    const a = join('A'), b = join('B'), c = join('C')
    place(a.peer, [300, 0, -300]); place(b.peer, [-300, 0, 300])
    for (let step = 0; step < 40 * 20; step++) {
      clock += 25
      const p = step % 2 ? a : b
      propose(p.peer, trip(p.id, { member: step % 3, kind: step % 4 < 2 ? CREATURE_VISIT : CREATURE_ASIDE }))
    }
    expect(heard(c.peer)).toHaveLength(0)
    const mine = trip(c.id)
    propose(c.peer, mine)
    expect(heard(c.peer)).toEqual([mine])
  })

  // A reported speed is the sender's word: an absurd one must not stretch a step aside's reach.
  it('does not let a far-away claim through on a state reporting a huge speed', () => {
    const a = join('A')
    place(a.peer, [5000, 0, 5000], [1e30, 0, 0])
    offer(a.peer, trip(a.id, { kind: CREATURE_ASIDE }))
    place(a.peer, [5000, 0, 5000], [0, 0, 1e30])
    offer(a.peer, trip(a.id, { kind: CREATURE_ASIDE, member: 2 }))
    expect(heard(a.peer)).toHaveLength(0)
  })
})
