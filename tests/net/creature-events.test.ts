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
  CREATURE_ASIDE, CREATURE_EVENT_WINDOW, CREATURE_LIVE_PER_PERSON, CREATURE_REVISIT_COOLDOWN, CREATURE_ROOM_LIVE_MAX, CREATURE_TRIP_LIMITS, CREATURE_TRIP_MAX,
  CREATURE_VISIT, decodeCreatureEvent, encodeCreatureEvent, type CreatureEvent,
} from '../../shared/creatureEvents'
import { BOT_ID_BASE, MAX_JSON_BYTES, PROTOCOL_VERSION, type ServerMessage, encodeState } from '../../shared/protocol'

describe('creature record on the wire', () => {
  it('comes back exactly, at the extremes of every field', () => {
    const cases: CreatureEvent[] = [
      { plan: 1, group: 0, member: 1, kind: CREATURE_VISIT, start: 1_800_000_000.5, end: 1_800_000_013.123456789, x: -412, z: 880, who: 3 },
      { plan: 255, group: 255, member: 255, kind: 255, start: 0.25, end: 0.25 + CREATURE_TRIP_MAX, x: 8000, z: -8000, who: 0xffff },
      { plan: 0, group: 0, member: 0, kind: CREATURE_ASIDE, start: 2 ** 31 + 0.5, end: 2 ** 31 + 0.75, x: 0, z: 0, who: BOT_ID_BASE + 63 },
    ]
    for (const e of cases) {
      const text = JSON.stringify({ type: 'creature', e: encodeCreatureEvent(e) })
      expect(decodeCreatureEvent(JSON.parse(text).e)).toEqual(e)
    }
  })

  it('refuses anything out of shape or range', () => {
    const good = encodeCreatureEvent({ plan: 1, group: 0, member: 1, kind: 1, start: 100, end: 110, x: 4, z: 8, who: 2 })
    expect(decodeCreatureEvent(good)).not.toBeNull()
    const bad: unknown[] = [null, 'x', {}, good.slice(0, 8), [...good, 1]]
    for (const [i, value] of [[0, 256], [1, -1], [2, 1.5], [3, 0], [4, Number.NaN], [5, 100], [5, 100 + CREATURE_TRIP_MAX + 1],
      [6, 8001], [7, 0.25], [8, 0], [8, 0x10000], [3, '1']] as const) {
      const copy: unknown[] = [...good]; copy[i] = value; bad.push(copy)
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
const propose = (peer: Peer, e: CreatureEvent) => send(peer, { type: 'creature', e: encodeCreatureEvent(e) })
const heard = (peer: FakePeer) => peer.all('creature').map(m => decodeCreatureEvent(m.e))

describe('creature records in the room', () => {
  beforeEach(() => { clock = 1_800_000_000_000; room = new Room('test', { now: () => clock }) })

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
    room.receive(host.peer, encodeState({ id: bot, bot: true, t: now(), p: [0, 0, 0], q: [0, 0, 0, 1], v: [0, 0, 0], w: [0, 0, 0], input: { x: 0, y: 0, z: 0, w: 0, brakes: false, special: false, fire: false } }))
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
  it('holds a person to a few live trips at once, and refuses a plan the room does not know', () => {
    const a = join('A'), b = join('B')
    for (let member = 0; member <= CREATURE_LIVE_PER_PERSON; member++) propose(a.peer, trip(a.id, { kind: CREATURE_ASIDE, member }))
    expect(heard(b.peer).map(e => e!.member)).toEqual([...Array(CREATURE_LIVE_PER_PERSON).keys()])
    propose(b.peer, trip(b.id, { plan: 2, member: 9 }))
    propose(b.peer, trip(b.id, { plan: 0, member: 9 }))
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

  it('caps a room at its live trips, keeps them from an old client\'s welcome, and hands them to a current one', () => {
    // Past twelve people only so a room reaches its cap quickly; churn reaches it in a real one.
    room = new Room('test-big', { now: () => clock, maxPlayers: 40 })
    const people = Array.from({ length: Math.ceil(CREATURE_ROOM_LIVE_MAX / CREATURE_LIVE_PER_PERSON) + 2 }, (_, i) => join(`P${i}`))
    for (const [g, p] of people.entries()) {
      for (let member = 0; member < CREATURE_LIVE_PER_PERSON; member++) propose(p.peer, trip(p.id, { kind: CREATURE_ASIDE, group: g, member }))
    }
    expect(heard(people[0].peer)).toHaveLength(CREATURE_ROOM_LIVE_MAX)
    const old = join('Old', false)
    expect(old.peer.longest).toBeLessThanOrEqual(MAX_JSON_BYTES)
    expect(old.peer.all('welcome')[0]!.creatures).toBeUndefined()
    expect(join('New').peer.all('welcome')[0]!.creatures).toHaveLength(CREATURE_ROOM_LIVE_MAX)
  })

  // A trip of no real length never counts against anyone; a long aside could hold an animal.
  it('refuses a trip shorter or longer than its kind allows, and a kind it does not know', () => {
    const a = join('A')
    propose(a.peer, trip(a.id, { kind: CREATURE_ASIDE, end: now() + 0.5 + 0.001 }))
    propose(a.peer, trip(a.id, { kind: CREATURE_ASIDE, member: 2, end: now() + 0.5 + 0.9 }))
    propose(a.peer, trip(a.id, { member: 3, end: now() + 0.5 + 2.4 }))
    propose(a.peer, trip(a.id, { kind: CREATURE_ASIDE, member: 4, end: now() + 0.5 + 45 }))
    propose(a.peer, trip(a.id, { kind: 3, member: 5 }))
    expect(heard(a.peer)).toHaveLength(0)
    propose(a.peer, trip(a.id, { kind: CREATURE_ASIDE, end: now() + 0.5 + 1 }))
    propose(a.peer, trip(a.id, { member: 3, end: now() + 0.5 + 2.5 }))
    expect(heard(a.peer)).toHaveLength(2)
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
})
