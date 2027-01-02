import { beforeEach, describe, expect, it } from 'vitest'
import { RoomRegistry } from '../../server/registry'
import { worldName } from '../../src/world/worldName'
import { IDLE_RESET_MS, LEFT_RESET_MS, type Peer, Room } from '../../server/room'
import { REJOIN_GRACE } from '../../src/modes/params'
import { canonicalNameSeed, canonicalSeed, dailyPublicPlanet, publicRoomSlot, UTC_DAY_MS } from '../../shared/publicWorldIdentity'
import { dailyPublicPlanetFor } from '../../shared/dailyPublicNames'
import { planetById } from '../../src/world/planetRecipes'
import { previewFixture } from '../core/previewFixture'
import { defineParam, params } from '../../shared/params'
import { BOT_ID_BASE, DEFAULT_COLORS, DEFAULT_SKIN, DEFAULT_TRIM, PROTOCOL_VERSION, MAX_BOTS, MAX_ROOM_PLAYERS, MAX_EXTRA_ROOM_PARAMS, MAX_JSON_BYTES, parseJson, type ServerMessage, type WireState, decodeState, encodeState } from '../../shared/protocol'
import { roomName } from '../../server/util'
import { emptyInputLike } from './helpers'
import { knownPlayers } from './known-players'
import { knownParams } from './known-params'

defineParam<number>(previewFixture)

class FakePeer implements Peer {
  json: ServerMessage[] = []
  bin: Uint8Array[] = []
  closed = false
  send(data: string | Uint8Array): void {
    if (typeof data === 'string') this.json.push(JSON.parse(data))
    else this.bin.push(data)
  }
  close(): void {
    this.closed = true
  }
  last<T extends ServerMessage['type']>(type: T): Extract<ServerMessage, { type: T }> | undefined {
    for (let i = this.json.length - 1; i >= 0; i--) if (this.json[i].type === type) return this.json[i] as never
    return undefined
  }
  all<T extends ServerMessage['type']>(type: T): Extract<ServerMessage, { type: T }>[] {
    return this.json.filter((m) => m.type === type) as never
  }
}

let clock = 0
let room: Room

// Updated for #2063 (Daily 24-Hour Public Worlds, Midnight UTC): occupied rooms never replace their planet on idle reset,
// and default public rooms stay on today's UTC daily planet all day instead of rerolling every 15 seconds.
describe.each([['public-archipelago', 'archipelago'], ['public-swamp#2', 'swamp']])('%s planet identity', (name, recipe) => {
  const biome = planetById(recipe)!.values

  it('keeps its biome and daily identity on occupied idle reset, and preserves the world on rejoin', () => {
    room = new Room(name, { now: () => clock })
    const resume = 's'.repeat(32)
    const a = join('A', { 'terrain.look': 0, 'world.seed': 1, 'world.nameSeed': 0 }, { resume, largeWelcome: true, sparseWorld: true })
    const expected = dailyPublicPlanetFor(recipe, clock, publicRoomSlot(name) ?? 1)
    const first = knownParams(a.peer.json)
    const pair = { 'world.seed': expected.seed, 'world.nameSeed': expected.nameSeed }
    expect(first).toMatchObject(pair)
    expect(room.snapshot().params).toMatchObject({ ...biome, ...pair })
    send(a.peer, { type: 'reset' })
    expect(a.peer.last('reset')!.params).toMatchObject({ ...biome, ...pair })
    // Keep the paused socket alive until the room's own idle reset fires: settings reset, planet stays intact.
    for (let elapsed = 0; elapsed <= IDLE_RESET_MS * 2 && a.peer.last('reset')?.reason !== 'idle'; elapsed += 1000) {
      clock += 1000
      room.receive(a.peer, state([0, 1, 0], undefined, { paused: true }))
    }
    expect(a.peer.last('reset')).toMatchObject({ reason: 'idle', params: { ...biome, ...pair } })
    room.disconnect(a.peer)
    expect(join('A', {}, { resume, largeWelcome: true }).peer.last('welcome')).toMatchObject({ id: a.id, params: { ...biome, ...pair } })
  })

  it('repairs a persisted generic reset and preserves a deliberately edited world', () => {
    room = new Room(name, { now: () => clock })
    const saved = room.snapshot()
    saved.params = { 'world.seed': 1, 'world.nameSeed': 0, 'bots.count': 2 }
    room.restore(saved)
    expect(room.snapshot().params).toMatchObject({ ...biome, 'bots.count': 2, 'world.nameSeed': expect.any(Number) })
    saved.params = { ...biome, 'terrain.look': 0, 'world.seed': 123, 'world.nameSeed': 456 }
    room.restore(saved)
    expect(room.snapshot().params).toMatchObject(saved.params)
  })
})

function join(name: string, params: Record<string, number | boolean> = {}, extra: object = {}): { peer: FakePeer; id: number } {
  const peer = new FakePeer()
  room.connect(peer)
  room.receive(peer, JSON.stringify({ type: 'hello', v: PROTOCOL_VERSION, modes: 2, name, params, ...extra }))
  const welcome = peer.last('welcome')!
  return { peer, id: welcome.id }
}

function state(p: [number, number, number], v: [number, number, number] = [0, 0, 0], extra: Partial<WireState> = {}): Uint8Array {
  const s: WireState = { id: 0, t: clock / 1000, p, q: [0, 0, 0, 1], v, w: [0, 0, 0], input: emptyInputLike(), ...extra }
  return encodeState(s)
}

const send = (peer: Peer, msg: object) => room.receive(peer, JSON.stringify(msg))

beforeEach(() => {
  clock = 100_000
  room = new Room('test', { now: () => clock })
})

describe.each(['alpine', 'ice', 'volcanic'] as const)('public %s planet lifetime', recipe => {
  const address = 'public-' + recipe
  const caps = { largeWelcome: true, alpineRelief4: true, sparseWorld: true }
  const offer = (pair: { seed: number; nameSeed: number }) => ({
    ...planetById(recipe)!.values, 'world.seed': pair.seed, 'world.nameSeed': pair.nameSeed,
  })

  // Updated for #2063: empty public rooms stay on today's UTC daily planet past 15 s (resetting custom settings only),
  // and roll to the next UTC day's daily planet once empty after midnight UTC.
  it.each([true, false])('stays on today\'s daily planet past vacancy and rotates after midnight UTC (clean leave %s)', clean => {
    clock = Date.UTC(2027, 0, 1, 12, 0, 0)
    const day1 = dailyPublicPlanet(recipe, clock)
    const resume = 'h'.repeat(32)
    room = new Room(address, { now: () => clock })
    const first = join('First', offer({ seed: 99, nameSeed: 100 }), { ...caps, resume })
    const identity = { 'world.seed': day1.seed, 'world.nameSeed': day1.nameSeed }
    expect(knownParams(first.peer.json)).toMatchObject(identity)
    send(first.peer, { type: 'param', id: 'world.gravity', value: 4 })
    const leave = (peer: FakePeer) => {
      room.receive(peer, state([12, 35, 57]))
      if (clean) send(peer, { type: 'leave' })
      room.disconnect(peer)
    }
    leave(first.peer)
    const stored = room.snapshot()
    room = new Room(address, { now: () => clock })
    room.restore(stored)
    clock += LEFT_RESET_MS - 1
    const back = join('First', offer({ seed: 97, nameSeed: 98 }), { ...caps, resume })
    expect(knownParams(back.peer.json)).toMatchObject({ ...identity, 'world.gravity': 4 })
    if (!clean) expect(back.id).toBe(first.id)
    leave(back.peer)
    // Past LEFT_RESET_MS on the same UTC day: custom gravity resets, daily planet stays identical.
    clock += LEFT_RESET_MS + 60_000
    const laterSameDay = join('Later', offer({ seed: 555, nameSeed: 666 }), caps)
    expect(knownParams(laterSameDay.peer.json)).toMatchObject(identity)
    expect(knownParams(laterSameDay.peer.json)['world.gravity']).not.toBe(4)
    // Leave cleanly and cross midnight UTC: next visitor wakes up on the new UTC day's daily planet.
    send(laterSameDay.peer, { type: 'leave' })
    room.disconnect(laterSameDay.peer)
    clock = Date.UTC(2027, 0, 2, 0, 0, 1)
    const day2 = dailyPublicPlanet(recipe, clock)
    expect(day2).not.toEqual(day1)
    expect(day2).not.toEqual({ seed: canonicalSeed(recipe), nameSeed: canonicalNameSeed(recipe) })
    const nextDay = join('NextDay', offer({ seed: 777, nameSeed: 888 }), caps)
    expect(knownParams(nextDay.peer.json)).toMatchObject({ 'world.seed': day2.seed, 'world.nameSeed': day2.nameSeed })
  })

  it('shows the occupied daily world and rejects a competing preview and gravity', () => {
    clock = Date.UTC(2027, 0, 1, 14, 0, 0)
    const daily = dailyPublicPlanet(recipe, clock)
    room = new Room(address, { now: () => clock })
    const first = join('First', offer({ seed: 3824, nameSeed: 47323 }), caps)
    send(first.peer, { type: 'param', id: 'world.gravity', value: 4 })
    const directory = new RoomRegistry()
    const report = room.presence()
    directory.report(address, report.players, clock, recipe, report.active, report.held, report.seed, room.worldNameSeed)
    const summary = directory.publicSummary(clock, 12)
    expect(summary.byRecipe[0].sample[0]).toMatchObject(daily)
    expect(summary.byRecipe[0].sample[0].name).toBe(worldName(daily.nameSeed, daily.seed))
    const second = join('Second', { ...offer({ seed: 87, nameSeed: 88 }), 'world.gravity': 2 }, caps)
    expect(knownParams(second.peer.json)).toMatchObject({ 'world.seed': daily.seed, 'world.nameSeed': daily.nameSeed, 'world.gravity': 4 })
    // Crossing midnight UTC while occupied never disturbs players already inside.
    clock += UTC_DAY_MS
    room.receive(first.peer, state([1, 2, 3]))
    expect(room.snapshot().params).toMatchObject({ 'world.seed': daily.seed, 'world.nameSeed': daily.nameSeed })
  })
})

describe('Room', () => {
  it('admits the last player to a full roster with a complete world snapshot', () => {
    const settings = Object.fromEntries(Array.from({ length: MAX_EXTRA_ROOM_PARAMS }, (_, i) =>
      [`world.setting.${i}.${'x'.repeat(43)}`, i + 0.25]))
    const host = join('Host', settings, { largeWelcome: true })
    for (let i = 0; i < MAX_ROOM_PLAYERS - 1; i++) {
      room.receive(host.peer, state([i, 0, 0], [0, 0, 0], { bot: true, id: BOT_ID_BASE + i }))
    }
    for (let i = 1; i < MAX_ROOM_PLAYERS - 1; i++) join(`Driver ${i}`, {}, { largeWelcome: true })
    const bob = join('Bob', {}, { largeWelcome: true })
    const packet = JSON.stringify(bob.peer.last('welcome'))
    expect(packet.length).toBeGreaterThan(MAX_JSON_BYTES)
    const decoded = parseJson<Extract<ServerMessage, { type: 'welcome' }>>(packet, 'welcome')
    expect(decoded?.id).toBe(bob.id)
    expect(decoded?.players).toHaveLength(MAX_ROOM_PLAYERS)
    expect(decoded?.params).toEqual(room.snapshot().params)

    // A frozen page can still recover its seat and all world values from legacy-sized frames.
    const oldRoom = new Room('legacy')
    const alice = new FakePeer(), guest = new FakePeer()
    oldRoom.connect(alice)
    oldRoom.receive(alice, JSON.stringify({ type: 'hello', v: PROTOCOL_VERSION, name: 'Alice', params: settings }))
    oldRoom.connect(guest)
    oldRoom.receive(guest, JSON.stringify({ type: 'hello', v: PROTOCOL_VERSION, name: 'Guest' }))
    const first = guest.last('welcome')!
    expect(first.id).toBeGreaterThan(0)
    expect(guest.json.every(msg => parseJson(JSON.stringify(msg)) !== null)).toBe(true)
    expect(Object.assign({}, first.params, Object.fromEntries(guest.all('param').map(msg => [msg.id, msg.value])))).toEqual(oldRoom.snapshot().params)
    expect(parseJson(JSON.stringify({ type: 'chat', text: 'x'.repeat(MAX_JSON_BYTES) }), 'hello')).toBeNull()
  })

  it('preserves world overrides for a late join while keeping sparse welcomes minimal', () => {
    const caps = { largeWelcome: true, sparseWorld: true }
    join('Host', { 'game.mode': 0, 'world.futureSwitch': false }, caps)
    const guest = join('Guest', { 'game.mode': 2 }, caps)
    expect(knownParams(guest.peer.json)).toEqual({ 'game.mode': 0, 'world.futureSwitch': false })
    expect(knownParams(join('Earlier page').peer.json)).toEqual(room.snapshot().params)
  })

  it('assigns ids and slots and tells everyone about joins', () => {
    const a = join('Ann', { 'game.mode': 0 })
    const b = join('Bob')
    expect(a.id).not.toBe(b.id)
    expect(a.peer.last('welcome')!.slot).toBe(0)
    expect(b.peer.last('welcome')!.slot).toBe(1)
    expect(knownPlayers(b.peer.json).map((p) => p.name)).toEqual(['Ann', 'Bob'])
    expect(a.peer.last('join')!.player.name).toBe('Bob')
    // The first player becomes "it" by default.
    expect(b.peer.last('welcome')!.game.it).toBe(a.id)
  })

  it('reuses the lowest free slot', () => {
    join('A')
    const b = join('B')
    join('C')
    room.disconnect(b.peer)
    expect(join('D').peer.last('welcome')!.slot).toBe(1)
  })

  it('relays state to others with the sender id stamped by the server', () => {
    const a = join('A')
    const b = join('B')
    const forged = encodeState({ ...decodeState(state([1, 2, 3]))!, id: b.id })
    room.receive(a.peer, forged)
    expect(a.peer.bin.length).toBe(0)
    expect(b.peer.bin.length).toBe(1)
    const got = decodeState(b.peer.bin[0])!
    expect(got.id).toBe(a.id)
    expect(got.p[1]).toBeCloseTo(2)
  })

  it('sends late joiners the last state of everyone present', () => {
    const a = join('A')
    room.receive(a.peer, state([5, 0, 5]))
    const c = join('C')
    expect(c.peer.bin.length).toBe(1)
    expect(decodeState(c.peer.bin[0])!.id).toBe(a.id)
  })

  it('ignores messages before hello', () => {
    const p = new FakePeer()
    room.connect(p)
    room.receive(p, state([0, 0, 0]))
    send(p, { type: 'param', id: 'world.gravity', value: 3 })
    expect(p.json.length).toBe(0)
  })

  it('clamps known shared parameters, stores and rebroadcasts them', () => {
    const a = join('A')
    const b = join('B')
    send(a.peer, { type: 'param', id: 'world.gravity', value: 1000 })
    expect(b.peer.last('param')).toEqual({ type: 'param', id: 'world.gravity', value: 18.81, from: a.id })
    // The sender hears the clamped value too.
    expect(a.peer.last('param')!.value).toBe(18.81)
    expect(knownParams(join('Late').peer.json)['world.gravity']).toBe(18.81)
  })

  it('passes unknown ids with a basic type check and rejects junk', () => {
    const a = join('A')
    send(a.peer, { type: 'param', id: 'sky.turbidity', value: 4.5 })
    send(a.peer, { type: 'param', id: 'sky.bad', value: 'x'.repeat(50) })
    send(a.peer, { type: 'param', id: 'bad id with spaces', value: 1 })
    send(a.peer, { type: 'param', id: 'sky.inf', value: 1e300 })
    const params = knownParams(join('Late').peer.json)
    expect(params['sky.turbidity']).toBe(4.5)
    expect(params['sky.bad']).toBeUndefined()
    expect(params['bad id with spaces']).toBeUndefined()
    expect(params['sky.inf']).toBeUndefined()
  })

  it('adopts the first player world into an empty room only', () => {
    join('Host', { 'world.seed': 42, 'world.gravity': -5 })
    const late = join('Late', { 'world.seed': 7 })
    const params = knownParams(late.peer.json)
    expect(params['world.seed']).toBe(42)
    expect(params['world.gravity']).toBe(0.81)
  })

  it('passes "it" on by ramming, with a cooldown, and checks distance', () => {
    const a = join('A', { 'game.mode': 0 })
    const b = join('B')
    expect(a.peer.last('game')!.game.it).toBe(a.id)
    room.receive(a.peer, state([0, 0, 0]))
    room.receive(b.peer, state([3, 0, 0]))

    // Joining counts as a tag, so nothing changes in the first seconds.
    send(b.peer, { type: 'ram', other: a.id })
    expect(b.peer.last('game')!.game.it).toBe(a.id)

    clock += 3100
    room.receive(a.peer, state([0, 0, 0]))
    room.receive(b.peer, state([3, 0, 0]))
    send(b.peer, { type: 'ram', other: a.id })
    expect(a.peer.last('game')).toMatchObject({ game: { it: b.id }, event: 'ram' })

    // Cooldown: the immediate counter ram from A's client does nothing.
    send(a.peer, { type: 'ram', other: b.id })
    expect(a.peer.last('game')!.game.it).toBe(b.id)

    clock += 3100
    room.receive(a.peer, state([0, 0, 0]))
    room.receive(b.peer, state([300, 0, 0]))
    send(a.peer, { type: 'ram', other: b.id })
    expect(a.peer.last('game')!.game.it).toBe(b.id) // too far apart to be a real ram

    room.receive(b.peer, state([2, 0, 0]))
    send(a.peer, { type: 'ram', other: b.id })
    expect(a.peer.last('game')!.game.it).toBe(a.id)
  })

  it('validates laser shots and applies the tag rules on hits reported by the victim', () => {
    const a = join('A', { 'game.mode': 0 }) // it
    const b = join('B')
    clock += 3100
    room.receive(a.peer, state([0, 0, 0]))
    room.receive(b.peer, state([0, 0, -50]))
    const shot = (id: number) => ({ id, o: [0, 0.5, -2], d: [0, 0, -1], boost: 0, t: clock / 1000 })

    send(a.peer, { type: 'fire', shot: shot(1) })
    expect(b.peer.last('fire')).toMatchObject({ from: a.id, shot: { id: 1 } })
    expect(a.peer.last('fire')).toBeUndefined()

    // Rate limited.
    send(a.peer, { type: 'fire', shot: shot(2) })
    expect(b.peer.all('fire').length).toBe(1)

    // A shot that never happened cannot be claimed.
    send(b.peer, { type: 'hit', shooter: a.id, shot: 99 })
    expect(b.peer.last('hit')).toBeUndefined()

    // "it" hits B: a point for A.
    send(b.peer, { type: 'hit', shooter: a.id, shot: 1 })
    expect(a.peer.last('hit')).toEqual({ type: 'hit', shooter: a.id, victim: b.id, shot: 1 })
    expect(a.peer.last('game')).toMatchObject({ event: 'score', game: { it: a.id, scores: { [a.id]: 1 } } })
    // The same shot cannot score twice.
    send(b.peer, { type: 'hit', shooter: a.id, shot: 1 })
    expect(a.peer.all('hit').length).toBe(1)

    // B shoots "it" after the cooldown and takes the role.
    clock += 3100
    room.receive(a.peer, state([0, 0, 0]))
    room.receive(b.peer, state([0, 0, -50]))
    send(b.peer, { type: 'fire', shot: { id: 1, o: [0, 0.5, -48], d: [0, 0, 1], boost: 0, t: clock / 1000 } })
    send(a.peer, { type: 'hit', shooter: b.id, shot: 1 })
    expect(b.peer.last('game')).toMatchObject({ event: 'laser', game: { it: b.id } })
  })

  it('relays no tag beam while the host has switched beams off', () => {
    const a = join('A', { 'laser.allowed': false })
    const b = join('B')
    clock += 3100
    room.receive(a.peer, state([0, 0, 0]))
    room.receive(b.peer, state([0, 0, -50]))
    send(a.peer, { type: 'fire', shot: { id: 1, o: [0, 0.5, -2], d: [0, 0, -1], boost: 0, t: clock / 1000 } })
    send(b.peer, { type: 'fire', shot: { id: 1, o: [0, 0.5, -48], d: [0, 0, 1], boost: 0, t: clock / 1000 } })
    expect(a.peer.all('fire')).toEqual([])
    expect(b.peer.all('fire')).toEqual([])
    // A shot the room never relayed cannot be claimed as a hit.
    send(b.peer, { type: 'hit', shooter: a.id, shot: 1 })
    expect(a.peer.all('hit')).toEqual([])
  })

  it('rejects shots fired from somewhere the shooter is not', () => {
    const a = join('A')
    const b = join('B')
    room.receive(a.peer, state([0, 0, 0]))
    send(a.peer, { type: 'fire', shot: { id: 1, o: [500, 0, 0], d: [0, 0, -1], boost: 0, t: clock / 1000 } })
    expect(b.peer.last('fire')).toBeUndefined()
  })

  it('hands "it" on and announces when a player leaves', () => {
    const a = join('A', { 'game.mode': 0 })
    const b = join('B')
    room.disconnect(a.peer)
    expect(b.peer.last('leave')).toEqual({ type: 'leave', id: a.id })
    // A was both "it" and host: the room hears about each.
    expect(b.peer.all('game').slice(-2)).toMatchObject([{ event: 'leave', game: { it: b.id } }, { event: 'host', actor: b.id, game: { it: b.id, host: b.id } }])
    expect(room.playerCount).toBe(1)
    expect(b.peer.last('game')!.game.scores[a.id]).toBeUndefined()
  })

  it('answers pings with the server clock', () => {
    const a = join('A')
    send(a.peer, { type: 'ping', t: 12.5 })
    expect(a.peer.last('pong')).toEqual({ type: 'pong', t: 12.5, serverTime: clock / 1000 })
  })

  it('survives a snapshot and restore', () => {
    const a = join('A', { 'game.mode': 0 })
    send(a.peer, { type: 'param', id: 'laser.speed', value: 300 })
    const snap = room.snapshot()
    const again = new Room('test', { now: () => clock })
    again.restore(snap)
    const p = new FakePeer()
    again.adopt(p, room.info(a.peer)!)
    expect(again.playerCount).toBe(1)
    const late = new FakePeer()
    again.connect(late)
    again.receive(late, JSON.stringify({ type: 'hello', v: PROTOCOL_VERSION, modes: 2, name: 'L', params: {} }))
    const w = late.last('welcome')!
    expect(knownParams(late.json)['laser.speed']).toBe(300)
    expect(w.game.it).toBe(a.id)
    expect(w.id).toBeGreaterThan(a.id)
  })
})

describe('Room host lock', () => {
  it('makes the first player host and lets only the host lock', () => {
    const a = join('A')
    const b = join('B')
    expect(b.peer.last('welcome')!.game).toMatchObject({ host: a.id, locked: false })
    send(b.peer, { type: 'lock', locked: true })
    expect(a.peer.last('game')!.game.locked).toBe(false)
    send(a.peer, { type: 'lock', locked: true })
    expect(b.peer.last('game')).toMatchObject({ event: 'lock', game: { locked: true, host: a.id } })
  })

  it('rejects non host changes while locked and snaps the sender back', () => {
    const a = join('A')
    const b = join('B')
    send(a.peer, { type: 'lock', locked: true })
    // A may have had its settings as param messages with its welcome: count only what follows.
    const heardByA = a.peer.all('param').length
    send(b.peer, { type: 'param', id: 'world.gravity', value: 3 })
    expect(b.peer.last('param')).toEqual({ type: 'param', id: 'world.gravity', value: 9.81, from: 0 })
    expect(a.peer.all('param').length).toBe(heardByA)
    // The host still can.
    send(a.peer, { type: 'param', id: 'world.gravity', value: 3 })
    expect(b.peer.last('param')).toEqual({ type: 'param', id: 'world.gravity', value: 3, from: a.id })
    send(a.peer, { type: 'lock', locked: false })
    send(b.peer, { type: 'param', id: 'world.gravity', value: 4 })
    expect(a.peer.last('param')!.value).toBe(4)
  })

  it('passes host to the longest connected player, keeping the lock', () => {
    const a = join('A')
    const b = join('B')
    const c = join('C')
    send(a.peer, { type: 'lock', locked: true })
    room.disconnect(a.peer)
    expect(c.peer.last('game')).toMatchObject({ game: { host: b.id, locked: true } })
    send(c.peer, { type: 'param', id: 'world.gravity', value: 3 })
    expect(c.peer.last('param')!.from).toBe(0)
    send(b.peer, { type: 'lock', locked: false })
    expect(c.peer.last('game')!.game.locked).toBe(false)
  })
})

describe('Room identity', () => {
  it('validates vehicle kind and colours at join and on change', () => {
    const a = join('A', {}, { kind: 'buggy-syn3h', colors: ['#FF0000', '#00ff00'] })
    const b = join('B', {}, { kind: 'tank<script>', colors: ['red', 'blue'] })
    const players = knownPlayers(b.peer.json)
    expect(players[0]).toMatchObject({ kind: 'buggy-syn3h', colors: ['#ff0000', '#00ff00'] })
    expect(players[1]).toMatchObject({ kind: 'buggy', colors: DEFAULT_COLORS })
    send(b.peer, { type: 'profile', kind: 'buggy-classic', colors: ['#123456', '#abcdef'] })
    expect(a.peer.last('profile')!.player).toMatchObject({ id: b.id, kind: 'buggy-classic', colors: ['#123456', '#abcdef'] })
    // An unknown kind is rejected; jet, hovercraft and tank are real kinds now.
    send(b.peer, { type: 'profile', kind: 'submarine' })
    expect(a.peer.all('profile').length).toBe(1)
  })

  it('relays skin independently and clears a custom tone when orange is selected', () => {
    const a = join('A', {}, { colors: ['#112233', '#445566'], trim: '#123456', skin: '#AABBCC' })
    const b = join('B')
    const c = join('C', {}, { skin: 'invalid', largeWelcome: true })
    const players = c.peer.last('welcome')!.players
    expect(players[0].skin).toBe('#aabbcc')
    expect(players[1].skin).toBeUndefined()
    expect(players[2].skin).toBeUndefined()
    send(a.peer, { type: 'profile', skin: '#21bfad' })
    expect(b.peer.last('profile')!.player).toMatchObject({ colors: ['#112233', '#445566'], trim: '#123456', skin: '#21bfad' })
    send(a.peer, { type: 'profile', trim: '#445577' })
    expect(b.peer.last('profile')!.player.skin).toBe('#21bfad')
    send(a.peer, { type: 'profile', skin: DEFAULT_SKIN })
    expect(b.peer.last('profile')!.player.skin).toBeUndefined()
  })

  it('carries the trim colour beside the pair, absent for gloss black and for older clients (issue 529)', () => {
    // Bugs this catches: a chosen trim lost on the way to other players; an older client that never
    // sends one, or junk, planting a trim; a third entry breaking the colour pair older rooms check.
    const a = join('A', {}, { kind: 'buggy', colors: ['#112233', '#445566'], trim: '#AA00CC' })
    const b = join('B', {}, { kind: 'buggy', colors: ['#112233', '#445566'] })
    const c = join('C', {}, { kind: 'buggy', colors: ['#112233', '#445566'], trim: 'purple', largeWelcome: true })
    const players = c.peer.last('welcome')!.players
    expect(players[0]).toMatchObject({ colors: ['#112233', '#445566'], trim: '#aa00cc' })
    expect(players[0].colors).toHaveLength(2)
    expect(players[1].trim).toBeUndefined()
    expect(players[2].trim).toBeUndefined()
    // A profile sets it; one without `trim` (an older client) keeps it; the default clears it.
    send(b.peer, { type: 'profile', colors: ['#112233', '#445566'], trim: '#00ff88' })
    expect(a.peer.last('profile')!.player).toMatchObject({ id: b.id, trim: '#00ff88' })
    send(b.peer, { type: 'profile', kind: 'jet' })
    expect(a.peer.last('profile')!.player).toMatchObject({ id: b.id, kind: 'jet', trim: '#00ff88' })
    send(b.peer, { type: 'profile', trim: DEFAULT_TRIM })
    expect(a.peer.last('profile')!.player.trim).toBeUndefined()
  })

  it('keeps and relays a vehicle configuration, and treats anything but a small whole number as the standard build', () => {
    // Bug this catches: a guest sees a six-wheeled truck as the standard one, or a hostile
    // client plants an arbitrary value in every other player's player list (issue 450).
    const a = join('A', {}, { kind: 'buggy', vcfg: 3 })
    const b = join('B', {}, { kind: 'buggy', vcfg: 99 })
    const c = join('C', {}, { kind: 'buggy', vcfg: '2', largeWelcome: true })
    const players = c.peer.last('welcome')!.players
    expect(players[0].vcfg).toBe(3)
    expect('vcfg' in players[1]).toBe(false)
    expect('vcfg' in players[2]).toBe(false)
    // A change of configuration alone is announced to the others.
    send(b.peer, { type: 'profile', vcfg: 2 })
    expect(a.peer.last('profile')!.player).toMatchObject({ id: b.id, kind: 'buggy', vcfg: 2 })
    // The same again changes nothing and is not re-announced; nor is a value that cleans to the same.
    const count = a.peer.all('profile').length
    send(b.peer, { type: 'profile', vcfg: 2 })
    expect(a.peer.all('profile').length).toBe(count)
    // Back to the standard build: the field goes.
    send(b.peer, { type: 'profile', vcfg: 1.5 })
    expect('vcfg' in a.peer.last('profile')!.player).toBe(false)
    // A configuration belongs to its kind: a new kind sent without one starts at the standard build.
    send(a.peer, { type: 'profile', kind: 'jet' })
    expect(b.peer.last('profile')!.player).toMatchObject({ id: a.id, kind: 'jet' })
    expect('vcfg' in b.peer.last('profile')!.player).toBe(false)
  })

  it('turns room names into safe slugs', () => {
    expect(roomName('My Room!')).toBe('my-room')
    expect(roomName('')).toBe('lobby')
    expect(roomName('x'.repeat(80)).length).toBe(32)
  })
})

describe('Room bots', () => {
  const botState = (n: number, p: [number, number, number]) => state(p, [0, 0, 0], { id: BOT_ID_BASE + n, bot: true })

  it('relays bot states only from the host and announces new bots', () => {
    const host = join('Host')
    const b = join('B')
    room.receive(b.peer, botState(0, [1, 0, 0]))
    expect(host.peer.bin.length).toBe(0)
    room.receive(host.peer, botState(0, [1, 0, 0]))
    expect(b.peer.last('join')!.player).toMatchObject({ id: BOT_ID_BASE, bot: true })
    const got = decodeState(b.peer.bin.at(-1)!)!
    expect(got).toMatchObject({ id: BOT_ID_BASE, bot: true })
    // A late joiner learns about the bot.
    expect(join('Late', {}, { largeWelcome: true }).peer.last('welcome')!.players.some((p) => p.bot)).toBe(true)
  })

  it('counts rams and laser hits against bots, judged by the host', () => {
    const host = join('Host', { 'game.mode': 0 }) // it
    const b = join('B')
    clock += 3100
    room.receive(host.peer, state([0, 0, 0]))
    room.receive(host.peer, botState(0, [0, 0, -30]))
    room.receive(b.peer, state([50, 0, 0]))
    // Host ("it") shoots the bot: only the host may report it.
    send(host.peer, { type: 'fire', shot: { id: 1, o: [0, 0.5, -2], d: [0, 0, -1], boost: 0, t: clock / 1000 } })
    send(b.peer, { type: 'hit', shooter: host.id, shot: 1, victim: BOT_ID_BASE })
    expect(b.peer.last('hit')).toBeUndefined()
    send(host.peer, { type: 'hit', shooter: host.id, shot: 1, victim: BOT_ID_BASE })
    expect(b.peer.last('hit')).toMatchObject({ victim: BOT_ID_BASE })
    expect(b.peer.last('game')!.game.scores[host.id]).toBe(1)

    // Bot touches the host: "it" passes to the bot after the cooldown.
    clock += 3100
    room.receive(host.peer, state([0, 0, 0]))
    room.receive(host.peer, botState(0, [0, 0, -3]))
    send(host.peer, { type: 'ram', other: BOT_ID_BASE })
    expect(b.peer.last('game')).toMatchObject({ event: 'ram', game: { it: BOT_ID_BASE } })
  })

  it('expires bots the host stops sending and passes "it" back to a person', () => {
    const host = join('Host', { 'game.mode': 0 })
    const b = join('B')
    clock += 3100
    room.receive(host.peer, state([0, 0, 0]))
    room.receive(host.peer, botState(0, [0, 0, -3]))
    send(host.peer, { type: 'ram', other: BOT_ID_BASE })
    expect(b.peer.last('game')!.game.it).toBe(BOT_ID_BASE)
    clock += 6000
    send(b.peer, { type: 'ping', t: 1 })
    expect(b.peer.last('leave')).toEqual({ type: 'leave', id: BOT_ID_BASE })
    expect(b.peer.last('game')!.game.it).toBe(host.id)
  })

  it('drops a bot the host says it removed at once, for everyone, without waiting for the expiry', () => {
    const host = join('Host')
    const b = join('B')
    room.receive(host.peer, botState(0, [0, 0, 0]))
    send(host.peer, { type: 'bot-leave', bot: BOT_ID_BASE })
    expect(b.peer.last('leave')).toEqual({ type: 'leave', id: BOT_ID_BASE })
    expect(join('Late', {}, { largeWelcome: true }).peer.last('welcome')!.players.some((p) => p.bot)).toBe(false)
  })

  it('does not let anyone but the host remove a bot', () => {
    const host = join('Host')
    const b = join('B')
    room.receive(host.peer, botState(0, [0, 0, 0]))
    send(b.peer, { type: 'bot-leave', bot: BOT_ID_BASE })
    send(b.peer, { type: 'bot-leave', bot: b.id })
    expect(b.peer.last('leave')).toBeUndefined()
    expect(host.peer.last('leave')).toBeUndefined()
  })

  it('treats a bot that comes back with the same id as a new one', () => {
    const host = join('Host')
    const b = join('B')
    room.receive(host.peer, botState(0, [0, 0, 0]))
    send(host.peer, { type: 'bot-leave', bot: BOT_ID_BASE })
    room.receive(host.peer, botState(0, [4, 0, 0]))
    expect(b.peer.all('join').filter((m) => m.player.id === BOT_ID_BASE)).toHaveLength(2)
  })

  it('lets the new host take over bots', () => {
    const host = join('Host')
    const b = join('B')
    room.receive(host.peer, botState(0, [0, 0, 0]))
    room.disconnect(host.peer)
    const c = join('C')
    room.receive(b.peer, botState(0, [5, 0, 0]))
    expect(decodeState(c.peer.bin.at(-1)!)!.p[0]).toBeCloseTo(5)
  })
})

describe('Room mixed bot fleets', () => {
  const botAt = (n: number) => state([n * 5, 0, 0], [0, 0, 0], { id: BOT_ID_BASE + n, bot: true })

  it('tells guests each bot\'s vehicle kind as the host announces it', () => {
    const host = join('Host')
    const guest = join('Guest', {}, { largeWelcome: true })
    // The kind comes before the bot's first state, so the bot is born as that vehicle.
    send(host.peer, { type: 'bot', id: BOT_ID_BASE + 1, kind: 'hovercraft' })
    room.receive(host.peer, botAt(0))
    room.receive(host.peer, botAt(1))
    const joined = guest.peer.all('join').map((m) => [m.player.id, m.player.kind])
    expect(joined).toEqual([[BOT_ID_BASE, 'buggy'], [BOT_ID_BASE + 1, 'hovercraft']])
    // A late joiner gets the same from the player list.
    const late = join('Late', {}, { largeWelcome: true })
    expect(late.peer.last('welcome')!.players.filter((p) => p.bot).map((p) => p.kind)).toEqual(['buggy', 'hovercraft'])
    // The slot changes vehicle: everyone is told once.
    send(host.peer, { type: 'bot', id: BOT_ID_BASE, kind: 'jet' })
    send(host.peer, { type: 'bot', id: BOT_ID_BASE, kind: 'jet' })
    expect(guest.peer.all('profile').map((m) => [m.player.id, m.player.kind])).toEqual([[BOT_ID_BASE, 'jet']])
  })

  it('takes bot kinds only from the host, and only real kinds for real bot ids', () => {
    const host = join('Host')
    const guest = join('Guest', {}, { largeWelcome: true })
    room.receive(host.peer, botAt(0))
    send(guest.peer, { type: 'bot', id: BOT_ID_BASE, kind: 'tank' })
    send(host.peer, { type: 'bot', id: BOT_ID_BASE, kind: 'starship' })
    send(host.peer, { type: 'bot', id: guest.id, kind: 'tank' })
    send(host.peer, { type: 'bot', id: BOT_ID_BASE + 5000, kind: 'tank' })
    send(host.peer, { type: 'bot', id: 'x', kind: 'tank' })
    expect(guest.peer.all('profile')).toEqual([])
    expect(join('Late', {}, { largeWelcome: true }).peer.last('welcome')!.players.find((p) => p.bot)!.kind).toBe('buggy')
  })
})

describe('Room paused players', () => {
  it('relays heartbeats but a paused player cannot ram or be rammed', () => {
    const a = join('A', { 'game.mode': 0 })
    const b = join('B')
    clock += 3100
    room.receive(a.peer, state([0, 0, 0], [0, 0, 0], { paused: true }))
    room.receive(b.peer, state([2, 0, 0]))
    expect(decodeState(b.peer.bin.at(-1)!)!.paused).toBe(true)
    send(b.peer, { type: 'ram', other: a.id })
    expect(b.peer.last('game')!.game.it).toBe(a.id)
  })
})

describe('Room King of the Hill', () => {
  const zone = { x: 100, z: 0, inner: 20, outer: 40, yMin: 40, yMax: 80 }
  const inside: [number, number, number] = [130, 50, 0]
  const elsewhere: [number, number, number] = [0, 0, 0]
  const botState = (n: number, p: [number, number, number], v: [number, number, number] = [0, 0, 0]) =>
    state(p, v, { id: BOT_ID_BASE + n, bot: true })
  const moving: [number, number, number] = [5, 0, 0]

  /** Host and B in a KotH room with a zone; returns them after the mode switch. */
  function setup() {
    const host = join('Host')
    const b = join('B')
    send(host.peer, { type: 'param', id: 'game.mode', value: 1 })
    send(host.peer, { type: 'zone', zone })
    return { host, b }
  }
  /** Advance the clock in 250 ms steps, with everyone repeating their positions. */
  function run(seconds: number, positions: [FakePeer, Uint8Array][]) {
    for (let t = 0; t < seconds * 4; t++) {
      clock += 250
      for (const [peer, s] of positions) room.receive(peer, s)
    }
  }

  it('switches rule sets on game.mode and resets scores', () => {
    const host = join('Host', { 'game.mode': 0 })
    const b = join('B')
    clock += 3100
    room.receive(host.peer, state([0, 0, 0]))
    room.receive(b.peer, state([0, 0, -50]))
    send(host.peer, { type: 'fire', shot: { id: 1, o: [0, 0.5, -2], d: [0, 0, -1], boost: 0, t: clock / 1000 } })
    send(b.peer, { type: 'hit', shooter: host.id, shot: 1 })
    expect(b.peer.last('game')!.game.scores[host.id]).toBe(1)
    send(b.peer, { type: 'param', id: 'game.mode', value: 1 })
    expect(host.peer.last('game')).toMatchObject({ event: 'mode', game: { mode: 1, scores: { [host.id]: 0 } } })
  })

  it('only the host may set the zone, and it is sanity checked', () => {
    const { host, b } = setup()
    expect(b.peer.last('game')!.game.koth.zone).toEqual(zone)
    send(b.peer, { type: 'zone', zone: { ...zone, x: 0 } })
    send(host.peer, { type: 'zone', zone: { ...zone, outer: 1e9 } })
    expect(b.peer.last('game')!.game.koth.zone).toEqual(zone)
  })

  it('scores a point a second for a player alone in the zone', () => {
    const { host, b } = setup()
    run(3, [[host.peer, state(inside)], [b.peer, state(elsewhere)]])
    const g = b.peer.last('game')!.game
    expect(g.koth.holder).toBe(host.id)
    expect(g.scores[host.id]).toBeGreaterThanOrEqual(2)
    expect(g.scores[host.id]).toBeLessThanOrEqual(3)
    expect(b.peer.all('game').some((m) => m.event === 'capture')).toBe(true)
  })

  it('does not score when contested, and respects the height band', () => {
    const { host, b } = setup()
    run(3, [[host.peer, state(inside)], [b.peer, state([100, 50, 30])]])
    let g = host.peer.last('game')!.game
    expect(g.koth.contested).toBe(true)
    expect(g.koth.holder).toBe(0)
    expect(g.scores[host.id]).toBe(0)
    // B under the zone (below yMin) does not count.
    run(2, [[host.peer, state(inside)], [b.peer, state([100, 0, 30])]])
    g = host.peer.last('game')!.game
    expect(g.koth.holder).toBe(host.id)
  })

  it('moving bots contest but never score', () => {
    const { host, b } = setup()
    run(2, [[host.peer, botState(0, inside, moving)], [b.peer, state(elsewhere)]])
    let g = b.peer.last('game')!.game
    expect(g.koth.holder).toBe(0)
    expect(g.scores[BOT_ID_BASE] ?? 0).toBe(0)
    run(3, [[host.peer, botState(0, inside, moving)], [host.peer, state(elsewhere)], [b.peer, state(inside)]])
    g = b.peer.last('game')!.game
    expect(g.koth.contested).toBe(true)
    expect(g.scores[b.id]).toBe(0)
  })

  it('credits a dunk to the last player to touch, within the window only', () => {
    const { host, b } = setup()
    run(4, [[host.peer, state([0, 0, 0])], [b.peer, state([3, 0, 0])]])
    send(host.peer, { type: 'ram', other: b.id })
    clock += 2000
    send(b.peer, { type: 'stuck' })
    expect(b.peer.last('game')).toMatchObject({ event: 'dunk', actor: host.id, target: b.id, game: { scores: { [host.id]: 10 } } })
    expect(b.peer.last('game')!.game.koth.out[b.id]).toBeGreaterThan(clock / 1000)
    // A second report while still stuck is ignored.
    send(b.peer, { type: 'stuck' })
    expect(b.peer.all('game').filter((m) => m.event === 'dunk' || m.event === 'stuck').length).toBe(1)
    // A stuck player does not hold the hill until the return delay has passed.
    run(1, [[b.peer, state(inside)], [host.peer, state(elsewhere)]])
    expect(host.peer.last('game')!.game.koth.holder).not.toBe(b.id)
    run(3, [[b.peer, state(inside)], [host.peer, state(elsewhere)]])
    expect(host.peer.last('game')!.game.koth.holder).toBe(b.id)

    // Too long after the contact: stuck, but nobody's dunk. A tab with an older bundle still
    // sends the old message name, which means the same.
    run(1, [[host.peer, state([0, 0, 0])], [b.peer, state([3, 0, 0])]])
    send(host.peer, { type: 'ram', other: b.id })
    run(6, [[host.peer, state([0, 0, 0])], [b.peer, state([300, 0, 0])]])
    send(b.peer, { type: 'died', cause: 'fell' })
    expect(b.peer.last('game')).toMatchObject({ event: 'stuck', actor: b.id })
    expect(b.peer.last('game')!.game.scores[host.id]).toBe(10)
  })

  // Bug caught: a player sitting in lava inside the zone counting again after the old return
  // delay, now that players are never lifted out (the owner's rule, AGENTS.md).
  it('a held stuck report keeps a player off the hill until it crawls free', () => {
    const { host, b } = setup()
    run(1, [[host.peer, state(elsewhere)], [b.peer, state(inside)]])
    send(b.peer, { type: 'stuck', held: true })
    run(8, [[b.peer, state(inside)], [host.peer, state(elsewhere)]])
    expect(host.peer.last('game')!.game.koth.holder).not.toBe(b.id)
    send(b.peer, { type: 'freed' })
    run(3, [[b.peer, state(inside)], [host.peer, state(elsewhere)]])
    expect(host.peer.last('game')!.game.koth.holder).toBe(b.id)
  })

  it('announces a winner at the target, pauses, then resets', () => {
    const { host, b } = setup()
    send(host.peer, { type: 'param', id: 'koth.targetScore', value: 5 })
    run(6, [[host.peer, state(inside)], [b.peer, state(elsewhere)]])
    const win = b.peer.all('game').find((m) => m.event === 'win')!
    expect(win).toMatchObject({ actor: host.id, game: { koth: { winner: host.id } } })
    expect(win.game.scores[host.id]).toBe(5)
    // No scoring during the pause.
    run(3, [[host.peer, state(inside)], [b.peer, state(elsewhere)]])
    expect(b.peer.last('game')!.game.scores[host.id]).toBe(5)
    run(4, [[host.peer, state(inside)], [b.peer, state(elsewhere)]])
    const reset = b.peer.all('game').find((m) => m.event === 'reset')!
    expect(reset.game.scores[host.id]).toBe(0)
    expect(reset.game.koth.winner).toBe(0)
  })
})

describe('Room King of the Hill with bots', () => {
  const zone = { x: 100, z: 0, inner: 20, outer: 40, yMin: 40, yMax: 80 }
  const inside: [number, number, number] = [130, 50, 0]
  const bot = (p: [number, number, number], v: [number, number, number] = [0, 0, 0]) =>
    state(p, v, { id: BOT_ID_BASE, bot: true })
  function run(seconds: number, positions: [FakePeer, Uint8Array][]) {
    for (let t = 0; t < seconds * 4; t++) {
      clock += 250
      for (const [peer, s] of positions) room.receive(peer, s)
    }
  }

  it('a parked bot does not block the hill', () => {
    const host = join('Host')
    const b = join('B')
    send(host.peer, { type: 'param', id: 'game.mode', value: 1 })
    send(host.peer, { type: 'zone', zone })
    run(3, [[host.peer, bot([128, 50, 4])], [host.peer, state([0, 0, 0])], [b.peer, state(inside)]])
    const g = host.peer.last('game')!.game
    expect(g.koth.holder).toBe(b.id)
    expect(g.scores[b.id]).toBeGreaterThanOrEqual(2)
  })

  it('dunking a bot in the lava earns the bonus; only the host may report it', () => {
    const host = join('Host')
    const b = join('B')
    send(host.peer, { type: 'param', id: 'game.mode', value: 1 })
    run(1, [[host.peer, bot([3, 0, 0], [3, 0, 0])], [host.peer, state([50, 0, 0])], [b.peer, state([0, 0, 0])]])
    send(b.peer, { type: 'ram', other: BOT_ID_BASE })
    send(b.peer, { type: 'stuck', bot: BOT_ID_BASE })
    expect(host.peer.all('game').some((m) => m.event === 'dunk')).toBe(false)
    send(host.peer, { type: 'stuck', bot: BOT_ID_BASE })
    expect(host.peer.last('game')).toMatchObject({ event: 'dunk', actor: b.id, target: BOT_ID_BASE, game: { scores: { [b.id]: 10 } } })
    expect(host.peer.last('game')!.game.koth.out[BOT_ID_BASE]).toBeGreaterThan(0)
  })
})

describe('Room idle reset', () => {
  const GRAVITY_DEFAULT = () => new Room('fresh').snapshot().params['world.gravity']
  const parked = (p: Peer) => room.receive(p, state([0, 0, 0], [0, 0, 0], { paused: true }))
  const live = (p: Peer) => room.receive(p, state([0, 0, 0]))

  // #965, the owner on 23 December 2026: a room never resets its world while a person is still
  // connected to it, "Never in private rooms". Paused and background tabs included.
  it('never resets a private room under a connected player, paused or in a hidden tab, however long', () => {
    const a = join('A', { ...planetById('desert')!.values, 'world.seed': 4242, 'world.nameSeed': 77 }, { sparseWorld: true })
    send(a.peer, { type: 'param', id: 'world.gravity', value: 3 })
    send(a.peer, { type: 'param', id: 'game.mode', value: 1 })
    // An hour of heartbeats only: Escape, or a tab in the background.
    for (let t = 0; t < 3600; t++) { clock += 1000; parked(a.peer) }
    expect(a.peer.all('reset')).toEqual([])
    expect(room.snapshot().params['terrain.look']).toBe(planetById('desert')!.values['terrain.look'])
    expect(room.snapshot().params['world.seed']).toBe(4242)
    expect(room.snapshot().params['world.gravity']).toBe(3)
    // A visitor joins that world; they do not bring another one in over the parked player.
    const b = join('Visitor', { 'world.gravity': 9, 'world.seed': 5 })
    expect(knownParams(b.peer.json)['world.gravity']).toBe(3)
    expect(knownParams(b.peer.json)['world.seed']).toBe(4242)
    expect(a.peer.all('reset')).toEqual([])
  })

  it('keeps a private room for a paused player when an active one leaves', () => {
    const a = join('A')
    const b = join('B')
    send(a.peer, { type: 'param', id: 'world.gravity', value: 3 })
    clock += 20_000
    parked(b.peer)
    live(a.peer)
    room.disconnect(a.peer)
    // Far past both limits (15 s after an active player left, five minutes idle): B is still here.
    for (let t = 0; t < 400; t++) { clock += 1000; parked(b.peer) }
    expect(b.peer.all('reset')).toEqual([])
    expect(room.snapshot().params['world.gravity']).toBe(3)
  })

  it('keeps the same ground under a parked player in a private room when a Sierra visitor joins', () => {
    const a = join('Parked')
    for (let elapsed = 0; elapsed < IDLE_RESET_MS * 2; elapsed += 1000) {
      clock += 1000
      parked(a.peer)
    }
    const before = room.snapshot().params['terrain.alpineRelief']
    const b = join('Visitor', {
      'terrain.kind': 2, 'terrain.alpineAscent': 1, 'terrain.alpineRelief': 4,
    }, { alpineRelief4: true })
    // The parked player is connected, so the room was never vacant and the visitor's world is not taken.
    expect(a.peer.all('reset')).toEqual([])
    expect(knownParams(b.peer.json)['terrain.alpineRelief']).toBe(before)
    expect(room.snapshot().params['terrain.alpineRelief']).toBe(before)
  })

  // Bug caught (#973): alone on Alpine, a slow reload kept the mountains and the place but put
  // gravity, sea, sky and game settings back to defaults, because the room refused the whole offer.
  it('a returning Alpine host brings back gravity without changing the ground', () => {
    const alpine = { 'terrain.kind': 2, 'terrain.alpineAscent': 1, 'terrain.alpineRelief': 4, 'world.seed': 4242 }
    const a = join('A', alpine, { alpineRelief4: true, sparseWorld: true })
    send(a.peer, { type: 'param', id: 'world.gravity', value: 3 })
    live(a.peer)
    // The page unloads (it says it is leaving) and takes more than the 15 s left reset to come back.
    send(a.peer, { type: 'leave' })
    room.disconnect(a.peer)
    for (let t = 0; t < 20; t++) { clock += 1000; room.tick() }
    expect(room.snapshot().params['world.gravity']).toBe(GRAVITY_DEFAULT())
    expect(room.snapshot().params['world.seed']).toBe(4242)
    // It offers its own settings back, on another seed and relief to show the ground is not taken.
    const back = join('A', { ...alpine, 'world.seed': 7, 'terrain.alpineRelief': 2, 'world.gravity': 3 }, { alpineRelief4: true, sparseWorld: true })
    expect(knownParams(back.peer.json)['world.gravity']).toBe(3)
    expect(knownParams(back.peer.json)['world.seed']).toBe(4242)
    expect(room.snapshot().params).toMatchObject({ 'world.gravity': 3, 'world.seed': 4242, 'terrain.alpineRelief': 4 })
  })

  it('a returning public-alpine host brings back day length, sky, weather and gravity after idle reset (#973)', () => {
    room = new Room('public-alpine', { now: () => clock })
    const first = join('A', { 'terrain.kind': 2, 'terrain.look': 2 }, { alpineRelief4: true, sparseWorld: true })
    const canonical = room.snapshot().params
    for (const [id, value] of Object.entries({
      'world.gravity': 3, 'sun.dayLength': 1800, 'weather.cloudCoverage': 0.8,
      'sky.exposure': 0.35, 'weather.alpineValleyMist': 0, 'bots.count': 0,
    })) send(first.peer, { type: 'param', id, value })
    live(first.peer)
    send(first.peer, { type: 'leave' })
    room.disconnect(first.peer)
    for (let t = 0; t < 20; t++) { clock += 1000; room.tick() }
    expect(room.snapshot().params['world.gravity']).toBe(GRAVITY_DEFAULT())
    expect(room.snapshot().params['weather.alpineValleyMist']).toBe(1)

    // Returning host sends a sparse Alpine offer: weather.alpineValleyMist=0 is omitted (default).
    const back = join('A', {
      'terrain.kind': 2, 'terrain.look': 2, 'terrain.alpineAscent': 1, 'terrain.alpineRelief': 4,
      'world.seed': canonical['world.seed'], 'world.nameSeed': canonical['world.nameSeed'],
      'world.gravity': 3, 'sun.dayLength': 1800, 'weather.cloudCoverage': 0.8, 'sky.exposure': 0.35, 'bots.count': 0,
    }, { alpineRelief4: true, sparseWorld: true })
    expect(knownParams(back.peer.json)).toMatchObject({
      'world.gravity': 3, 'sun.dayLength': 1800, 'weather.cloudCoverage': 0.8,
      'sky.exposure': 0.35, 'bots.count': 0,
    })
    expect(room.snapshot().params).toMatchObject({
      'world.seed': canonical['world.seed'], 'world.nameSeed': canonical['world.nameSeed'],
      'terrain.alpineRelief': 4, 'world.gravity': 3, 'sun.dayLength': 1800,
      'weather.cloudCoverage': 0.8, 'sky.exposure': 0.35, 'weather.alpineValleyMist': 0, 'bots.count': 0,
    })
  })

  // Bug caught (#995): back 20 s after a dropped connection, a player kept their seat but found
  // the default world, because the 15 s left reset ran out inside the 30 s the seat is held.
  it('keeps the world for a dropped player who takes their held place back', () => {
    const resume = 'h'.repeat(32)
    const a = join('A', { 'game.rejoin': true }, { resume })
    send(a.peer, { type: 'param', id: 'world.gravity', value: 3 })
    live(a.peer)
    room.disconnect(a.peer)
    expect(room.heldCount).toBe(1)
    for (let t = 0; t < 20; t++) { clock += 1000; room.tick() }
    expect(room.snapshot().params['world.gravity']).toBe(3)
    const back = join('A', {}, { resume })
    expect(back.id).toBe(a.id)
    expect(knownParams(back.peer.json)['world.gravity']).toBe(3)
    // Dropped again and not back before the hold runs out: the empty room resets as before.
    live(back.peer)
    room.disconnect(back.peer)
    for (let t = 0; t < REJOIN_GRACE + 2; t++) { clock += 1000; room.tick() }
    expect(room.heldCount).toBe(0)
    expect(room.snapshot().params['world.gravity']).toBe(GRAVITY_DEFAULT())
  })

  it.each([false, true])('a public room keeps the same ground for a parked player and a Sierra visitor after its idle reset (parked support %s)', supported => {
    room = new Room('lobby', { now: () => clock })
    const a = join('Parked', {}, supported ? { alpineRelief4: true } : {})
    for (let elapsed = 0; elapsed < IDLE_RESET_MS * 2 && !a.peer.last('reset'); elapsed += 1000) {
      clock += 1000
      parked(a.peer)
    }
    expect(a.peer.last('reset')?.reason).toBe('idle')
    const before = room.snapshot().params['terrain.alpineRelief']
    const b = join('Visitor', {
      'terrain.kind': 2, 'terrain.alpineAscent': 1, 'terrain.alpineRelief': 4,
    }, { alpineRelief4: true })
    const expected = supported ? 4 : before
    expect(a.peer.last('reset')?.reason).toBe(supported ? 'join' : 'idle')
    expect(a.peer.last('reset')?.params['terrain.alpineRelief'] ?? 0).toBe(expected)
    expect(knownParams(b.peer.json)['terrain.alpineRelief']).toBe(expected)
    expect(room.snapshot().params['terrain.alpineRelief']).toBe(expected)
  })

  it('keeps the world while someone plays, even past the idle limit', () => {
    const a = join('A')
    send(a.peer, { type: 'param', id: 'sun.timeOfDay', value: 23 })
    for (let t = 0; t < 7 * 60; t++) { clock += 1000; live(a.peer) }
    expect(knownParams(join('B').peer.json)['sun.timeOfDay']).toBe(23)
  })

  it('forgets a private world once its hidden tab has gone, and the next visitor brings theirs', () => {
    const a = join('A')
    send(a.peer, { type: 'param', id: 'sun.timeOfDay', value: 23 })
    send(a.peer, { type: 'param', id: 'world.gravity', value: 3 })
    send(a.peer, { type: 'param', id: 'game.rejoin', value: false })
    // A's tab is hidden for ten minutes, heartbeats only: the world stands.
    for (let t = 0; t < 10 * 60; t++) { clock += 1000; parked(a.peer) }
    expect(a.peer.last('reset')).toBeUndefined()
    // The tab closes. The idle limit runs from now, not from when A last drove.
    room.disconnect(a.peer)
    for (let t = 0; t < 4 * 60; t++) { clock += 1000; room.tick() }
    expect(room.snapshot().params['world.gravity']).toBe(3)
    for (let t = 0; t < 61; t++) { clock += 1000; room.tick() }
    expect(room.snapshot().params['world.gravity']).toBe(GRAVITY_DEFAULT())
    // Only now does the next visitor bring their own world.
    const b = join('B', { 'sun.timeOfDay': 12 })
    expect(knownParams(b.peer.json)['sun.timeOfDay']).toBe(12)
  })

  it('a public room forgets a world held only by a hidden tab, and the next visitor brings theirs', () => {
    room = new Room('lobby', { now: () => clock })
    const a = join('A')
    send(a.peer, { type: 'param', id: 'sun.timeOfDay', value: 23 })
    send(a.peer, { type: 'param', id: 'world.gravity', value: 3 })
    send(a.peer, { type: 'param', id: 'game.rejoin', value: false })
    // A's tab is hidden: heartbeats only.
    for (let t = 0; t < 4 * 60; t++) { clock += 1000; parked(a.peer) }
    expect(a.peer.last('reset')).toBeUndefined()
    // Five minutes from the end of the 10 s join grace.
    for (let t = 0; t < 71; t++) { clock += 1000; parked(a.peer) }
    const reset = a.peer.last('reset')!
    expect(reset.reason).toBe('idle')
    expect(reset.params['world.gravity']).toBe(GRAVITY_DEFAULT())
    expect(reset.params['game.rejoin']).toBe(true)
    expect(reset.params['sun.timeOfDay']).toBeUndefined()
    // Only once per idle spell.
    for (let t = 0; t < 400; t++) { clock += 1000; parked(a.peer) }
    expect(a.peer.all('reset')).toHaveLength(1)
    // The next visitor brings their own world, and the parked player is told.
    const b = join('B', { 'sun.timeOfDay': 12 })
    expect(knownParams(b.peer.json)['sun.timeOfDay']).toBe(12)
    expect(a.peer.last('reset')).toMatchObject({ reason: 'join', params: { 'sun.timeOfDay': 12 } })
  })

  it('a public room resets 15 s after the last active player leaves, but not on a quick reload', () => {
    room = new Room('public-swamp', { now: () => clock })
    const a = join('A')
    const b = join('B')
    send(a.peer, { type: 'param', id: 'world.gravity', value: 3 })
    clock += 20_000
    parked(b.peer)
    live(a.peer)
    room.disconnect(a.peer)
    // A reloads within a few seconds and finds the world as it was.
    clock += 3000
    parked(b.peer)
    const back = join('A2')
    expect(knownParams(back.peer.json)['world.gravity']).toBe(3)
    room.disconnect(back.peer)
    for (let t = 0; t < 14; t++) { clock += 1000; parked(b.peer) }
    expect(b.peer.last('reset')).toBeUndefined()
    clock += 2000
    parked(b.peer)
    expect(b.peer.last('reset')!.params['world.gravity']).toBe(new Room('public-swamp').snapshot().params['world.gravity'])
  })

  it('resets mode, lock and hill with the world', () => {
    const a = join('A')
    send(a.peer, { type: 'param', id: 'game.mode', value: 1 })
    send(a.peer, { type: 'param', id: 'game.rejoin', value: false })
    send(a.peer, { type: 'lock', locked: true })
    send(a.peer, { type: 'zone', zone: { x: 0, z: 0, inner: 0, outer: 20, yMin: -10, yMax: 20 } })
    live(a.peer)
    room.disconnect(a.peer)
    for (let t = 0; t < 20; t++) { clock += 1000; room.tick() }
    // Back to the default, which is Explore: an idle room does not restart a game.
    const snap = room.snapshot()
    expect(snap.params['game.mode']).toBe(2)
    expect(snap.locked).toBe(false)
    expect(snap.zone ?? null).toBeNull()
  })

  it('lets the host, or anyone while unlocked, reset the world to defaults', () => {
    const a = join('A')
    const b = join('B')
    send(a.peer, { type: 'param', id: 'world.gravity', value: 3 })
    send(a.peer, { type: 'lock', locked: true })
    send(b.peer, { type: 'reset' })
    expect(a.peer.last('reset')).toBeUndefined()
    send(a.peer, { type: 'reset' })
    expect(b.peer.last('reset')).toMatchObject({ reason: 'host', from: a.id })
    expect(b.peer.last('reset')!.params['world.gravity']).toBe(GRAVITY_DEFAULT())
    // A host reset is not an idle one: a newcomer gets the defaults, not their own world.
    expect(knownParams(join('C', { 'world.gravity': 9 }).peer.json)['world.gravity']).toBe(GRAVITY_DEFAULT())
    // Unlocked (the reset unlocks), anyone may.
    send(b.peer, { type: 'reset' })
    expect(a.peer.last('reset')).toMatchObject({ from: b.id })
  })

  it('preserves all host-only params on unlocked guest reset while clearing them on host reset', () => {
    const a = join('Host')
    const b = join('Guest')
    send(a.peer, { type: 'param', id: 'world.gravity', value: 3 })
    send(a.peer, { type: 'param', id: 'bots.count', value: 3 })
    send(a.peer, { type: 'param', id: 'chat.on', value: false })
    send(a.peer, { type: 'param', id: 'bots.chatter', value: false })
    send(a.peer, { type: 'param', id: 'bots.chatterLevel', value: 2 })
    send(a.peer, { type: 'param', id: 'bots.rescue', value: false })

    // Unlocked guest reset clears world sliders but keeps every HOST_ONLY_PARAMS choice.
    send(b.peer, { type: 'reset' })
    const guestReset = a.peer.last('reset')!
    expect(guestReset).toMatchObject({ reason: 'host', from: b.id })
    expect(guestReset.params['world.gravity']).toBe(GRAVITY_DEFAULT())
    expect(guestReset.params['bots.count']).toBe(3)
    expect(guestReset.params['chat.on']).toBe(false)
    expect(guestReset.params['bots.chatter']).toBe(false)
    expect(guestReset.params['bots.chatterLevel']).toBe(2)
    expect(guestReset.params['bots.rescue']).toBe(false)

    // Host reset restores everything including host-only params back to defaults.
    send(a.peer, { type: 'reset' })
    const hostReset = b.peer.last('reset')!
    expect(hostReset).toMatchObject({ reason: 'host', from: a.id })
    expect(hostReset.params['chat.on']).toBe(true)
    expect(hostReset.params['bots.chatter']).toBe(true)
    expect(hostReset.params['bots.chatterLevel']).toBe(1)
    expect(hostReset.params['bots.rescue']).toBe(true)
  })

  it('a Durable Object woken tomorrow keeps tonight\'s private world only for a socket still connected', () => {
    const a = join('A')
    send(a.peer, { type: 'param', id: 'world.gravity', value: 3 })
    live(a.peer)
    parked(a.peer)
    const snap = room.snapshot()
    const hello = (name: string) => JSON.stringify({ type: 'hello', v: PROTOCOL_VERSION, modes: 2, name, params: { 'world.gravity': 7 } })
    // Hibernated with a parked socket still open; a visitor arrives the next morning and joins
    // that player's world (#965: never reset under a connected person in a private room).
    clock += 10 * 3600_000
    const again = new Room('test', { now: () => clock })
    again.restore(snap)
    const hidden = new FakePeer()
    again.adopt(hidden, room.info(a.peer)!)
    const late = new FakePeer()
    again.connect(late)
    again.receive(late, hello('L'))
    expect(knownParams(late.json)['world.gravity']).toBe(3)
    expect(hidden.last('reset')).toBeUndefined()
    // Nobody connected at the wake: last night's world is not restored, the visitor brings theirs.
    const empty = new Room('test', { now: () => clock })
    empty.restore(snap)
    const late2 = new FakePeer()
    empty.connect(late2)
    empty.receive(late2, hello('M'))
    expect(knownParams(late2.json)['world.gravity']).toBe(7)
  })
})

describe('Room rebuilt after a deploy', () => {
  it('keeps the world, forgets departed players\' scores, and does not hand a lock to a new host', () => {
    const host = join('Host')
    const b = join('B')
    send(host.peer, { type: 'param', id: 'world.gravity', value: 15 })
    send(host.peer, { type: 'lock', locked: true })
    const stored = room.snapshot()
    expect(stored.locked).toBe(true)

    // The object is reset: a new Room from storage, every socket gone. B is back first.
    room = new Room('test', { now: () => clock })
    room.restore(stored)
    clock += 3000
    const b2 = join('B', { 'world.gravity': 15 })
    const welcome = b2.peer.last('welcome')!
    expect(knownParams(b2.peer.json)['world.gravity']).toBe(15)
    expect(welcome.game.host).toBe(b2.id)
    expect(welcome.game.locked).toBe(false)
    expect(Object.keys(welcome.game.scores)).toEqual([String(b2.id)])
    expect(b2.id).not.toBe(host.id)
    expect(b2.id).not.toBe(b.id)
    // The old host returns as an ordinary player and may edit the world again.
    const h2 = join('Host', { 'world.gravity': 15 })
    send(h2.peer, { type: 'param', id: 'world.gravity', value: 12 })
    expect(b2.peer.last('param')).toMatchObject({ id: 'world.gravity', value: 12 })
    expect(Object.keys(h2.peer.last('welcome')!.game.scores).sort()).toEqual([String(b2.id), String(h2.id)].sort())
  })
})

describe('Room rejoin as the same player (game.rejoin)', () => {
  const SECRET_A = 'a'.repeat(32)
  const SECRET_B = 'b'.repeat(32)
  const on = { 'game.rejoin': true }
  const here = () => state([0, 0, 0])

  it('removes an intentional departure before socket close, including from the saved roster', () => {
    const a = join('A', on, { resume: SECRET_A })
    const b = join('B', {}, { resume: SECRET_B })
    send(a.peer, { type: 'leave' })
    room.disconnect(a.peer)
    expect(b.peer.last('leave')).toEqual({ type: 'leave', id: a.id })
    expect(room.heldCount).toBe(0)
    expect(room.snapshot().roster?.map(p => p.info.id)).toEqual([b.id])
  })

  it('can be switched off: a secret changes nothing and a dropout is a leave', () => {
    const a = join('A', { 'game.rejoin': false }, { resume: SECRET_A })
    const b = join('B', {}, { resume: SECRET_B })
    room.disconnect(a.peer)
    expect(b.peer.last('leave')).toEqual({ type: 'leave', id: a.id })
    expect(room.playerCount).toBe(1)
    expect(room.heldCount).toBe(0)
    const again = join('A', {}, { resume: SECRET_A })
    expect(again.id).not.toBe(a.id)
    expect(room.snapshot().roster).toBeUndefined()
  })

  it('preserves a stored explicit opt-out when the room wakes', () => {
    join('A', { 'game.rejoin': false }, { resume: SECRET_A })
    const saved = room.snapshot()
    room = new Room('test', { now: () => clock })
    room.restore(saved)
    const back = join('A', {}, { resume: SECRET_A })
    expect(knownParams(back.peer.json)['game.rejoin']).toBe(false)
    room.disconnect(back.peer)
    expect(room.heldCount).toBe(0)
  })

  it('holds a dropped player\'s place and gives it back to the same secret, telling nobody', () => {
    // Fresh rooms preserve the same player without any URL flag or slider change.
    const a = join('A', {}, { resume: SECRET_A })
    const b = join('B', {}, { resume: SECRET_B })
    send(a.peer, { type: 'lock', locked: true })
    send(a.peer, { type: 'param', id: 'game.mode', value: 1 })
    send(a.peer, { type: 'zone', zone: { x: 100, z: 0, inner: 20, outer: 40, yMin: 40, yMax: 80 } })
    for (let t = 0; t < 12; t++) { clock += 250; room.receive(a.peer, state([130, 50, 0])); room.receive(b.peer, here()) }
    const score = b.peer.last('game')!.game.scores[a.id]
    expect(score).toBeGreaterThanOrEqual(2)
    const joinsBefore = b.peer.all('join').length

    room.disconnect(a.peer)
    expect(b.peer.all('leave')).toEqual([])
    expect(room.playerCount).toBe(2)
    expect(room.heldCount).toBe(1)
    expect(room.connectionCount).toBe(2)
    // Five seconds of wifi trouble later, the same tab is back.
    for (let t = 0; t < 5; t++) { clock += 1000; room.receive(b.peer, here()) }
    const back = join('Someone else entirely', {}, { resume: SECRET_A })
    const welcome = back.peer.last('welcome')!
    expect(back.id).toBe(a.id)
    expect(welcome.slot).toBe(a.peer.last('welcome')!.slot)
    expect(knownPlayers(back.peer.json).map((p) => p.name)).toEqual(['A', 'B'])
    expect(welcome.game.host).toBe(a.id)
    expect(welcome.game.locked).toBe(true)
    expect(welcome.game.scores[a.id]).toBeGreaterThanOrEqual(score)
    expect(room.heldCount).toBe(0)
    expect(b.peer.all('leave')).toEqual([])
    expect(b.peer.all('join').length).toBe(joinsBefore)
    // It is a full player again: its states reach B and it may use the host's lock.
    room.receive(back.peer, state([1, 2, 3]))
    expect(decodeState(b.peer.bin.at(-1)!)!.id).toBe(a.id)
    send(back.peer, { type: 'lock', locked: false })
    expect(b.peer.last('game')!.game.locked).toBe(false)
  })

  it('lets a held place go after thirty seconds, as an ordinary leave', () => {
    const a = join('A', on, { resume: SECRET_A })
    const b = join('B', {}, { resume: SECRET_B })
    room.disconnect(a.peer)
    for (let t = 0; t < 29; t++) { clock += 1000; room.receive(b.peer, here()) }
    expect(room.heldCount).toBe(1)
    for (let t = 0; t < 2; t++) { clock += 1000; room.receive(b.peer, here()) }
    expect(room.heldCount).toBe(0)
    expect(b.peer.last('leave')).toEqual({ type: 'leave', id: a.id })
    expect(b.peer.last('game')!.game.host).toBe(b.id)
    // Too late: the secret now makes a new player.
    expect(join('A', {}, { resume: SECRET_A }).id).not.toBe(a.id)
  })

  it('passes "it" on from a held place after eight seconds, like any absent player', () => {
    const a = join('A', { ...on, 'game.mode': 0 }, { resume: SECRET_A })
    const b = join('B', {}, { resume: SECRET_B })
    for (let t = 0; t < 11; t++) { clock += 1000; room.receive(a.peer, here()); room.receive(b.peer, here()) }
    room.disconnect(a.peer)
    for (let t = 0; t < 15; t++) { clock += 1000; room.receive(b.peer, here()) }
    expect(b.peer.last('game')!.game.it).toBe(b.id)
    expect(room.heldCount).toBe(1)
  })

  it('never gives one secret to two connections, and ignores a malformed one', () => {
    const a = join('A', on, { resume: SECRET_A })
    const copy = join('Copy', {}, { resume: SECRET_A })
    expect(copy.id).not.toBe(a.id)
    // The duplicate has no secret of its own: dropping it is an ordinary leave.
    room.disconnect(copy.peer)
    expect(a.peer.last('leave')).toEqual({ type: 'leave', id: copy.id })
    const short = join('Short', {}, { resume: 'abc' })
    room.disconnect(short.peer)
    expect(a.peer.last('leave')).toEqual({ type: 'leave', id: short.id })
    expect(room.heldCount).toBe(0)
  })

  it('releases every held place when the rule is turned off', () => {
    const a = join('A', on, { resume: SECRET_A })
    const b = join('B', {}, { resume: SECRET_B })
    room.disconnect(b.peer)
    expect(room.heldCount).toBe(1)
    send(a.peer, { type: 'param', id: 'game.rejoin', value: false })
    clock += 100
    room.receive(a.peer, here())
    expect(room.heldCount).toBe(0)
    expect(a.peer.last('leave')).toEqual({ type: 'leave', id: b.id })
  })

  it('survives everyone dropping at once and the room being rebuilt from storage', () => {
    let stored = room.snapshot()
    room = new Room('test', { now: () => clock, onPersist: (s) => { stored = s } })
    const host = join('Host', on, { resume: SECRET_A })
    const b = join('B', {}, { resume: SECRET_B })
    send(host.peer, { type: 'param', id: 'world.gravity', value: 15 })
    send(host.peer, { type: 'lock', locked: true })
    expect(stored.roster!.map((r) => r.info.name)).toEqual(['Host', 'B'])
    // No secret is ever sent to a player.
    expect(JSON.stringify([...host.peer.json, ...b.peer.json])).not.toContain(SECRET_A)
    expect(JSON.stringify([...host.peer.json, ...b.peer.json])).not.toContain(SECRET_B)

    // A release resets the room: a new object from storage, no sockets. B is back first.
    clock += 3000
    room = new Room('test', { now: () => clock, onPersist: (s) => { stored = s } })
    room.restore(stored)
    expect(room.heldCount).toBe(2)
    const b2 = join('B', { 'world.gravity': 3 }, { resume: SECRET_B })
    expect(b2.id).toBe(b.id)
    const w = b2.peer.last('welcome')!
    // The room's world stands (B does not bring one), the host is still the host, the lock holds.
    expect(knownParams(b2.peer.json)['world.gravity']).toBe(15)
    expect(w.game.host).toBe(host.id)
    expect(w.game.locked).toBe(true)
    expect(knownPlayers(b2.peer.json).map((p) => p.id).sort()).toEqual([host.id, b.id].sort())
    const h2 = join('Host', {}, { resume: SECRET_A })
    expect(h2.id).toBe(host.id)
    expect(room.heldCount).toBe(0)
    send(h2.peer, { type: 'lock', locked: false })
    expect(b2.peer.last('game')!.game.locked).toBe(false)
    // A newcomer gets a fresh id, not one of theirs.
    const c = join('C')
    expect([host.id, b.id]).not.toContain(c.id)
  })

  it('after hibernation, connected players take their places: nobody is listed twice', () => {
    let stored = room.snapshot()
    room = new Room('test', { now: () => clock, onPersist: (s) => { stored = s } })
    const host = join('Host', on, { resume: SECRET_A })
    const b = join('B', {}, { resume: SECRET_B })
    send(host.peer, { type: 'lock', locked: true })
    const infoHost = room.info(host.peer)!
    const infoB = room.info(b.peer)!
    // The object hibernates and wakes: a new Room, restored, then the live sockets adopted
    // with the info and secret kept in their attachments.
    clock += 20_000
    room = new Room('test', { now: () => clock, onPersist: (s) => { stored = s } })
    room.restore(stored)
    expect(room.heldCount).toBe(2)
    const hostPeer = new FakePeer()
    const bPeer = new FakePeer()
    room.adopt(hostPeer, infoHost, SECRET_A)
    room.adopt(bPeer, infoB, SECRET_B)
    expect(room.heldCount).toBe(0)
    expect(room.playerCount).toBe(2)
    // The host drops and returns: still the host, and the list has exactly two players.
    room.disconnect(hostPeer)
    expect(room.heldCount).toBe(1)
    const back = join('Host', {}, { resume: SECRET_A })
    expect(back.id).toBe(infoHost.id)
    expect(knownPlayers(back.peer.json).map((p) => p.id).sort()).toEqual([infoHost.id, infoB.id].sort())
    expect(back.peer.last('welcome')!.game).toMatchObject({ host: infoHost.id, locked: true })
    expect(bPeer.all('leave')).toEqual([])
    // Thirty seconds later nothing lingers.
    for (let t = 0; t < 35; t++) { clock += 1000; room.receive(bPeer, state([0, 0, 0])); room.receive(back.peer, state([1, 0, 0])) }
    expect(room.heldCount).toBe(0)
    expect(room.playerCount).toBe(2)
  })

  it('does not hold places from a roster older than the grace time', () => {
    let stored = room.snapshot()
    room = new Room('test', { now: () => clock, onPersist: (s) => { stored = s } })
    join('Host', on, { resume: SECRET_A })
    clock += 60_000
    room = new Room('test', { now: () => clock })
    room.restore(stored)
    expect(room.heldCount).toBe(0)
  })

  it('keeps the original dropout deadline across saves and hibernation wakes', () => {
    const a = join('A', on, { resume: SECRET_A })
    room.disconnect(a.peer)
    clock += 20_000
    const saved = room.snapshot()
    room = new Room('test', { now: () => clock })
    room.restore(saved)
    expect(room.heldCount).toBe(1)
    clock += REJOIN_GRACE * 1000 - 20_000 + 1
    room.tick()
    expect(room.heldCount).toBe(0)
  })

  // A page load counts its shot ids from 1 (src/gear/Lasers.ts), and the rejoin secret outlives a
  // reload (session storage). A room that still remembered the last page's missed shots refused
  // the new page's first ones in silence: seen by the shooter only, tagging nobody.
  describe('shot ids after a reload', () => {
    const PAGE_1 = '1'.repeat(32)
    const PAGE_2 = '2'.repeat(32)
    const shot = (id: number) => ({ id, o: [0, 0.5, -2], d: [0, 0, -1], boost: 0, t: clock / 1000 })
    function pair() {
      const a = join('A', { ...on, 'game.mode': 0 }, { resume: SECRET_A, page: PAGE_1 })
      const b = join('B', {}, { resume: SECRET_B })
      clock += 10_000
      room.receive(a.peer, here())
      room.receive(b.peer, state([0, 0, -30]))
      send(a.peer, { type: 'fire', shot: shot(1) })
      expect(b.peer.all('fire')).toHaveLength(1)
      return { a, b }
    }

    it('relays a reloaded page\'s shots from its first, and lets them tag', () => {
      const { a, b } = pair()
      room.disconnect(a.peer)
      clock += 3000
      const back = join('A', {}, { resume: SECRET_A, page: PAGE_2 })
      expect(back.id).toBe(a.id)
      room.receive(back.peer, here())
      room.receive(b.peer, state([0, 0, -30]))
      send(back.peer, { type: 'fire', shot: shot(1) })
      expect(b.peer.all('fire')).toHaveLength(2)
      send(b.peer, { type: 'hit', shooter: a.id, shot: 1 })
      expect(back.peer.last('hit')).toEqual({ type: 'hit', shooter: a.id, victim: b.id, shot: 1 })
    })

    it('still refuses a repeated id from the same page after its own reconnect', () => {
      const { a, b } = pair()
      room.disconnect(a.peer)
      clock += 3000
      const back = join('A', {}, { resume: SECRET_A, page: PAGE_1 })
      room.receive(back.peer, here())
      send(back.peer, { type: 'fire', shot: shot(1) })
      expect(b.peer.all('fire')).toHaveLength(1)
    })
  })
})

describe('Room relayed shoves', () => {
  it('passes a rammer\'s push to the rammed player only, clamped, in any mode', () => {
    const a = join('A')
    const b = join('B')
    const c = join('C')
    clock += 3100
    room.receive(a.peer, state([0, 0, 0], [0, 0, -20]))
    room.receive(b.peer, state([0, 0, -3]))
    room.receive(c.peer, state([50, 0, 0]))
    send(a.peer, { type: 'ram', other: b.id, push: [0, 0, -13] })
    expect(b.peer.last('shove')).toEqual({ type: 'shove', from: a.id, push: [0, 0, -13] })
    expect(a.peer.last('shove')).toBeUndefined()
    expect(c.peer.last('shove')).toBeUndefined()
  })

  it('caps a push at what the two speeds allow, remembering the speed from before the impact', () => {
    const a = join('A')
    const b = join('B')
    clock += 3100
    room.receive(a.peer, state([0, 0, 0], [0, 0, -20]))
    room.receive(b.peer, state([0, 0, -3]))
    // A's next state is from after the impact: it has stopped. The push is still judged
    // against the 20 m/s it had a moment ago: at most 20 * 0.65 = 13 m/s.
    clock += 100
    room.receive(a.peer, state([0, 0, -1], [0, 0, 0]))
    send(a.peer, { type: 'ram', other: b.id, push: [0, 0, -900] })
    const push = b.peer.last('shove')!.push
    expect(push[0]).toBeCloseTo(0)
    expect(push[2]).toBeCloseTo(-13)
    // Half a second on, that speed is forgotten: two vehicles at rest cannot shove.
    clock += 700
    room.receive(a.peer, state([0, 0, -1], [0, 0, 0]))
    room.receive(b.peer, state([0, 0, -3]))
    send(a.peer, { type: 'ram', other: b.id, push: [0, 0, -900] })
    expect(b.peer.all('shove').length).toBe(1)
    // A chase: both moving, the cap is on the sum of their speeds.
    room.receive(a.peer, state([0, 0, -1], [0, 0, -22]))
    room.receive(b.peer, state([0, 0, -3], [0, 0, -10]))
    send(a.peer, { type: 'ram', other: b.id, push: [0, 0, -7.8] })
    expect(b.peer.last('shove')!.push[2]).toBeCloseTo(-7.8)
  })

  it('relays one push per pair in half a second', () => {
    const a = join('A')
    const b = join('B')
    const c = join('C')
    clock += 3100
    room.receive(a.peer, state([0, 0, 0], [0, 0, -20]))
    room.receive(b.peer, state([0, 0, -3]))
    room.receive(c.peer, state([3, 0, 0]))
    for (let i = 0; i < 5; i++) send(a.peer, { type: 'ram', other: b.id, push: [0, 0, -13] })
    expect(b.peer.all('shove').length).toBe(1)
    // Another pair is not held back by the first.
    send(a.peer, { type: 'ram', other: c.id, push: [13, 0, 0] })
    expect(c.peer.all('shove').length).toBe(1)
    clock += 400
    room.receive(a.peer, state([0, 0, 0], [0, 0, -20]))
    send(a.peer, { type: 'ram', other: b.id, push: [0, 0, -13] })
    expect(b.peer.all('shove').length).toBe(1)
    clock += 200
    room.receive(a.peer, state([0, 0, 0], [0, 0, -20]))
    send(a.peer, { type: 'ram', other: b.id, push: [0, 0, -13] })
    expect(b.peer.all('shove').length).toBe(2)
  })

  it('relays nothing without a valid push, from too far away, to a parked player or to a bot', () => {
    const a = join('A')
    const b = join('B')
    clock += 3100
    room.receive(a.peer, state([0, 0, 0], [0, 0, -20]))
    room.receive(b.peer, state([0, 0, -3]))
    send(a.peer, { type: 'ram', other: b.id })
    send(a.peer, { type: 'ram', other: b.id, push: [1, NaN, 0] })
    send(a.peer, { type: 'ram', other: b.id, push: 'hard' })
    expect(b.peer.all('shove')).toEqual([])
    // Out of reach: the server does not believe the ram at all.
    room.receive(b.peer, state([0, 0, -300]))
    send(a.peer, { type: 'ram', other: b.id, push: [0, 0, -13] })
    expect(b.peer.all('shove')).toEqual([])
    // Parked (hidden tab): frozen on its owner's screen, so it is not pushed.
    room.receive(b.peer, state([0, 0, -3], [0, 0, 0], { paused: true }))
    send(a.peer, { type: 'ram', other: b.id, push: [0, 0, -13] })
    expect(b.peer.all('shove')).toEqual([])
    // A bot is pushed where it is simulated, by the rammer's copy on the host.
    room.receive(a.peer, state([0, 0, -3], [0, 0, 0], { id: BOT_ID_BASE, bot: true }))
    send(b.peer, { type: 'ram', other: BOT_ID_BASE, push: [0, 0, -13] })
    expect(a.peer.all('shove')).toEqual([])
  })
})

describe('Room with strangers', () => {
  /** Advance the clock one second at a time, each listed peer sending its state every step. */
  function run(seconds: number, states: [FakePeer, () => Uint8Array][]) {
    for (let t = 0; t < seconds; t++) {
      clock += 1000
      for (const [peer, make] of states) room.receive(peer, make())
    }
  }
  const here = () => state([0, 0, 0])
  const parked = () => state([0, 0, 0], [0, 0, 0], { paused: true })

  it('takes twelve players, turns the thirteenth away, and reuses a freed place', () => {
    const players = Array.from({ length: MAX_ROOM_PLAYERS }, (_, i) => join(`P${i}`))
    expect(room.playerCount).toBe(MAX_ROOM_PLAYERS)
    expect(new Set(players.map((p) => p.peer.last('welcome')!.slot)).size).toBe(MAX_ROOM_PLAYERS)
    const late = new FakePeer()
    room.connect(late)
    room.receive(late, JSON.stringify({ type: 'hello', v: PROTOCOL_VERSION, modes: 2, name: 'Late', params: {} }))
    expect(late.last('error')).toEqual({ type: 'error', message: 'room is full' })
    expect(late.closed).toBe(true)
    expect(late.last('welcome')).toBeUndefined()
    expect(room.playerCount).toBe(MAX_ROOM_PLAYERS)

    room.disconnect(players[5].peer)
    const next = join('Next')
    expect(next.peer.last('welcome')!.slot).toBe(5)
    expect(room.playerCount).toBe(MAX_ROOM_PLAYERS)
  })

  it('caps a solo room at eleven bots and rejects the twelfth bot slot', () => {
    const host = join('Host')
    for (let i = 0; i < MAX_ROOM_PLAYERS; i++) {
      room.receive(host.peer, state([i, 0, 0], [0, 0, 0], { bot: true, id: BOT_ID_BASE + i }))
    }
    const guest = join('Guest', {}, { largeWelcome: true })
    const roster = guest.peer.last('welcome')!.players
    const botIds = roster.filter(p => p.bot).map(p => p.id)
    // Two humans now occupy the room, so joining Guest trimmed one bot down to 10 (12 total).
    expect(roster).toHaveLength(MAX_ROOM_PLAYERS)
    expect(botIds).toHaveLength(MAX_ROOM_PLAYERS - 2)
    expect(botIds).not.toContain(BOT_ID_BASE + (MAX_ROOM_PLAYERS - 1))
  })

  it('gives incoming humans priority by trimming highest-id bots before welcome and broadcast', () => {
    const host = join('Host')
    const others = Array.from({ length: 8 }, (_, i) => join(`P${i + 2}`))
    expect(room.playerCount).toBe(9)
    for (let i = 0; i < 4; i++) {
      room.receive(host.peer, state([i, 0, 0], [0, 0, 0], { bot: true, id: BOT_ID_BASE + i }))
    }
    // 4th bot exceeded 9 + 3 = 12, so only ids +0, +1, +2 joined.
    expect(host.peer.all('join').filter(m => m.player.bot).map(m => m.player.id)).toEqual([BOT_ID_BASE, BOT_ID_BASE + 1, BOT_ID_BASE + 2])

    // 10th human arrives: highest bot (+2) leaves for existing peers before welcome; newcomer sees 10 humans + 2 bots.
    const p10 = join('P10', {}, { largeWelcome: true })
    expect(p10.peer.all('leave')).toEqual([])
    expect(host.peer.all('leave').map(m => m.id)).toEqual([BOT_ID_BASE + 2])
    expect(others[0].peer.all('leave').map(m => m.id)).toEqual([BOT_ID_BASE + 2])
    const roster = p10.peer.last('welcome')!.players
    expect(roster).toHaveLength(12)
    expect(roster.filter(p => !p.bot)).toHaveLength(10)
    expect(roster.filter(p => p.bot).map(p => p.id)).toEqual([BOT_ID_BASE, BOT_ID_BASE + 1])
  })

  it('drops all bots at 12 humans, rejects the 13th, and admits one bot back when a human leaves', () => {
    const host = join('Host')
    const peers = [host, ...Array.from({ length: 9 }, (_, i) => join(`P${i + 2}`))]
    for (let i = 0; i < 2; i++) {
      room.receive(host.peer, state([i, 0, 0], [0, 0, 0], { bot: true, id: BOT_ID_BASE + i }))
    }
    peers.push(join('P11', {}, { largeWelcome: true }), join('P12', {}, { largeWelcome: true }))
    expect(room.playerCount).toBe(12)
    expect(peers.at(-1)!.peer.last('welcome')!.players.filter(p => p.bot)).toEqual([])
    expect(host.peer.all('leave').map(m => m.id)).toEqual([BOT_ID_BASE + 1, BOT_ID_BASE])

    const late = new FakePeer()
    room.connect(late)
    room.receive(late, JSON.stringify({ type: 'hello', v: PROTOCOL_VERSION, modes: 2, name: 'Late', params: {} }))
    expect(late.last('error')).toEqual({ type: 'error', message: 'room is full' })
    expect(late.closed).toBe(true)

    room.disconnect(peers[11].peer)
    room.receive(host.peer, state([0, 0, 0], [0, 0, 0], { bot: true, id: BOT_ID_BASE }))
    room.receive(host.peer, state([1, 0, 0], [0, 0, 0], { bot: true, id: BOT_ID_BASE + 1 }))
    expect(host.peer.all('join').filter(m => m.player.id === BOT_ID_BASE)).toHaveLength(2)
    expect(host.peer.all('join').filter(m => m.player.id === BOT_ID_BASE + 1)).toHaveLength(1)
  })

  it('tells players with the same name apart', () => {
    const names = ['Sam', 'sam', 'Sam', 'Sam 2'].map((n) => join(n, {}, { largeWelcome: true }).peer.last('welcome')!)
    const list = names.at(-1)!.players.map((p) => p.name)
    expect(list).toEqual(['Sam', 'sam 2', 'Sam 3', 'Sam 2 2'])
    // The number fits inside the name limit.
    const long = 'x'.repeat(24)
    join(long)
    const twin = join(long, {}, { largeWelcome: true }).peer.last('welcome')!.players.at(-1)!.name
    expect(twin).toBe(`${'x'.repeat(22)} 2`)
    // A name freed by leaving can be taken again.
    const c = join('Casey')
    room.disconnect(c.peer)
    expect(join('Casey', {}, { largeWelcome: true }).peer.last('welcome')!.players.at(-1)!.name).toBe('Casey')
  })

  it('passes "it" on when its holder parks for eight seconds, and not before', () => {
    const a = join('A', { 'game.mode': 0 })
    const b = join('B')
    const c = join('C')
    expect(b.peer.last('game')?.game.it ?? a.id).toBe(a.id)
    // Everyone plays past the join grace.
    run(11, [[a.peer, here], [b.peer, here], [c.peer, here]])
    // A locks their phone: heartbeats say parked.
    run(7, [[a.peer, parked], [b.peer, here], [c.peer, here]])
    expect(c.peer.last('game')?.game.it ?? a.id).toBe(a.id)
    run(2, [[a.peer, parked], [b.peer, here], [c.peer, here]])
    expect(c.peer.last('game')).toMatchObject({ event: 'leave', game: { it: b.id } })
    // A comes back and is just another player.
    run(3, [[a.peer, here], [b.peer, here], [c.peer, here]])
    expect(c.peer.last('game')!.game.it).toBe(b.id)
  })

  it('keeps "it" with a holder who is back within eight seconds, or when nobody else is playing', () => {
    const a = join('A', { 'game.mode': 0 })
    const b = join('B')
    run(11, [[a.peer, here], [b.peer, here]])
    run(6, [[a.peer, parked], [b.peer, here]])
    run(6, [[a.peer, here], [b.peer, here]])
    run(6, [[a.peer, parked], [b.peer, here]])
    expect(b.peer.last('game')?.game.it ?? a.id).toBe(a.id)
    // Both parked: there is nobody to pass it to.
    run(20, [[a.peer, parked], [b.peer, parked]])
    expect(b.peer.last('game')?.game.it ?? a.id).toBe(a.id)
  })

  it('passes "it" on from a holder whose states simply stop', () => {
    const a = join('A', { 'game.mode': 0 })
    const b = join('B')
    run(11, [[a.peer, here], [b.peer, here]])
    run(15, [[b.peer, here]])
    expect(b.peer.last('game')).toMatchObject({ event: 'leave', game: { it: b.id } })
    expect(room.playerCount).toBe(2)
  })

  it('closes a connection that has been silent for three minutes, but not a parked tab', () => {
    const a = join('A')
    const gone = join('Gone')
    const hidden = join('Hidden')
    for (let t = 0; t < 185; t++) {
      clock += 1000
      room.receive(a.peer, here())
      // A long hidden tab is throttled to one heartbeat a minute.
      if (t % 60 === 0) room.receive(hidden.peer, parked())
    }
    expect(gone.peer.closed).toBe(true)
    expect(a.peer.all('leave')).toEqual([{ type: 'leave', id: gone.id }])
    expect(hidden.peer.closed).toBe(false)
    expect(room.playerCount).toBe(2)
  })

  it('carries a King of the Hill round on when the host leaves', () => {
    const zone = { x: 100, z: 0, inner: 20, outer: 40, yMin: 40, yMax: 80 }
    const onHill = () => state([130, 50, 0])
    const host = join('Host')
    const b = join('B')
    const c = join('C')
    send(host.peer, { type: 'param', id: 'game.mode', value: 1 })
    send(host.peer, { type: 'zone', zone })
    run(5, [[host.peer, here], [b.peer, onHill], [c.peer, here]])
    const before = c.peer.last('game')!.game
    expect(before.koth.holder).toBe(b.id)
    expect(before.scores[b.id]).toBeGreaterThanOrEqual(4)

    room.disconnect(host.peer)
    expect(c.peer.last('game')).toMatchObject({ event: 'host', actor: b.id, game: { host: b.id, mode: 1 } })
    run(5, [[b.peer, onHill], [c.peer, here]])
    const after = c.peer.last('game')!.game
    expect(after.koth.zone).toEqual(zone)
    expect(after.koth.holder).toBe(b.id)
    expect(after.scores[b.id]).toBeGreaterThan(before.scores[b.id])
    expect(after.scores[host.id]).toBeUndefined()
    // The new host may move the hill; the others still may not.
    send(c.peer, { type: 'zone', zone: { ...zone, x: 50 } })
    expect(c.peer.last('game')!.game.koth.zone).toEqual(zone)
    send(b.peer, { type: 'zone', zone: { ...zone, x: 50 } })
    expect(c.peer.last('game')!.game.koth.zone).toMatchObject({ x: 50 })
  })
})

describe('Room does not believe absurd speeds', () => {
  // A modified client's state can claim any velocity. Checks that give leeway for speed must
  // not turn that claim into reach.
  const liar: [number, number, number] = [0, 0, -10_000]

  it('refuses a tag beam whose origin is far from its sender, whatever speed the sender claims', () => {
    const a = join('A')
    const b = join('B')
    clock += 3100
    room.receive(a.peer, state([0, 0, 0], liar))
    room.receive(b.peer, state([0, 0, -800]))
    // Beside B, 800 m from A: inside "8 m plus half a second of travel" only if 10 km/s is believed.
    send(a.peer, { type: 'fire', shot: { id: 1, o: [0, 1, -795], d: [0, 0, -1], boost: 0, t: clock / 1000 } })
    expect(b.peer.last('fire')).toBeUndefined()
    // Nor may it add thousands of m/s to the beam.
    send(a.peer, { type: 'fire', shot: { id: 2, o: [0, 1, -2], d: [0, 0, -1], boost: 5000, t: clock / 1000 } })
    expect(b.peer.last('fire')).toBeUndefined()
    // A fast vehicle still gets its honest leeway: 100 m/s allows 58 m and a boost of 150.
    send(a.peer, { type: 'fire', shot: { id: 3, o: [0, 1, -50], d: [0, 0, -1], boost: 140, t: clock / 1000 } })
    expect(b.peer.last('fire')).toMatchObject({ from: a.id, shot: { id: 3 } })
  })

  it('does not pass "it" by a ram from across the world, nor relay its shove', () => {
    const a = join('A', { 'game.mode': 0 })
    const b = join('B')
    clock += 3100
    room.receive(a.peer, state([0, 0, 0], liar))
    room.receive(b.peer, state([0, 0, -800]))
    send(a.peer, { type: 'ram', other: b.id, push: [0, 0, -30] })
    expect(b.peer.last('game')?.game.it ?? a.id).toBe(a.id)
    expect(b.peer.all('shove')).toEqual([])
    // Within what 100 m/s allows (10 + 30 m) it still counts.
    room.receive(b.peer, state([0, 0, -35]))
    send(a.peer, { type: 'ram', other: b.id, push: [0, 0, -30] })
    expect(b.peer.last('game')).toMatchObject({ event: 'ram', game: { it: b.id } })
    // And the relayed shove is bounded by the believed speed: 100 x 0.65 is over the 30 cap.
    expect(Math.hypot(...b.peer.last('shove')!.push)).toBeLessThanOrEqual(30.001)
  })

  it('applies the same to Big Red, which also keeps its own switch and its own clock', () => {
    const a = join('A', { 'bigRed.allowed': true })
    const b = join('B')
    clock += 3100
    room.receive(a.peer, state([0, 0, 0], liar))
    room.receive(b.peer, state([0, 0, -800]))
    const red = (id: number, o: [number, number, number]) => send(a.peer, { type: 'fire', shot: { id, o, d: [0, 0, -1], boost: 0, t: clock / 1000, k: 'red' } })
    red(1, [0, 1, -795])
    expect(b.peer.last('fire')).toBeUndefined()
    red(2, [0, 1, -2])
    expect(b.peer.all('fire')).toHaveLength(1)
    // A second one inside the recharge (2.5 s) is refused; an ordinary beam is not held back by it.
    red(3, [0, 1, -2])
    send(a.peer, { type: 'fire', shot: { id: 4, o: [0, 1, -2], d: [0, 0, -1], boost: 0, t: clock / 1000 } })
    expect(b.peer.all('fire').map((m) => [m.shot.id, m.shot.k ?? 'beam'])).toEqual([[2, 'red'], [4, 'beam']])
    // An unknown kind is refused outright.
    send(a.peer, { type: 'fire', shot: { id: 5, o: [0, 1, -2], d: [0, 0, -1], boost: 0, t: clock / 1000, k: 'blue' } })
    expect(b.peer.all('fire')).toHaveLength(2)
  })
})

describe('Room rejoin when the new hello beats the old close (game.rejoin)', () => {
  const SECRET_A = 'a'.repeat(32)
  const SECRET_B = 'b'.repeat(32)
  const here = () => state([0, 0, 0])
  /** Two players, A the host and "it" with a score in Tag; both have been talking. */
  function setup() {
    const a = join('A', { 'game.mode': 1 }, { resume: SECRET_A })
    const b = join('B', {}, { resume: SECRET_B })
    for (let t = 0; t < 4; t++) { clock += 250; room.receive(a.peer, here()); room.receive(b.peer, here()) }
    return { a, b }
  }

  it('takes over a quiet place: same id, host and "it", one entry, the old socket closed', () => {
    const { a, b } = setup()
    const before = b.peer.last('game')?.game ?? a.peer.last('welcome')!.game
    // A's connection dies without a close reaching the room; B keeps talking.
    for (let t = 0; t < 3; t++) { clock += 1000; room.receive(b.peer, here()) }
    const back = join('A', {}, { resume: SECRET_A })
    const welcome = back.peer.last('welcome')!
    expect(back.id).toBe(a.id)
    expect(welcome.game.host).toBe(a.id)
    expect(welcome.game.it).toBe(before.it)
    expect(knownPlayers(back.peer.json).map((p) => p.id)).toEqual([a.id, b.id].sort((x, y) => x - y))
    expect(room.playerCount).toBe(2)
    expect(room.heldCount).toBe(0)
    expect(a.peer.closed).toBe(true)
    expect(b.peer.all('leave')).toEqual([])
    // It is the full player: its states reach B under its own id.
    room.receive(back.peer, state([1, 2, 3]))
    expect(decodeState(b.peer.bin.at(-1)!)!.id).toBe(a.id)
  })

  it('ignores the old close when it arrives after the takeover: no ghost, no leave, no new host', () => {
    const { a, b } = setup()
    for (let t = 0; t < 3; t++) { clock += 1000; room.receive(b.peer, here()) }
    const back = join('A', {}, { resume: SECRET_A })
    room.disconnect(a.peer)
    for (let t = 0; t < 40; t++) { clock += 1000; room.receive(back.peer, here()); room.receive(b.peer, here()) }
    expect(room.playerCount).toBe(2)
    expect(room.heldCount).toBe(0)
    expect(b.peer.all('leave')).toEqual([])
    expect(b.peer.last('game')?.game.host ?? back.peer.last('welcome')!.game.host).toBe(a.id)
    // Its settings still count as the host's.
    send(back.peer, { type: 'lock', locked: true })
    expect(b.peer.last('game')!.game.locked).toBe(true)
  })

  it('keeps a live duplicate tab a stranger, and the original keeps the host role', () => {
    const { a, b } = setup()
    // A is still talking when a copy of its tab says hello with the same secret.
    clock += 200
    room.receive(a.peer, here())
    const copy = join('Copy', {}, { resume: SECRET_A })
    expect(copy.id).not.toBe(a.id)
    expect(a.peer.closed).toBe(false)
    expect(copy.peer.last('welcome')!.game.host).toBe(a.id)
    expect(room.playerCount).toBe(3)
    room.disconnect(copy.peer)
    expect(b.peer.last('leave')).toEqual({ type: 'leave', id: copy.id })
  })

  it('leaves the ordinary order alone: close, held place, then the hello takes it back', () => {
    const { a, b } = setup()
    room.disconnect(a.peer)
    expect(room.heldCount).toBe(1)
    clock += 2000
    room.receive(b.peer, here())
    const back = join('A', {}, { resume: SECRET_A })
    expect(back.id).toBe(a.id)
    expect(back.peer.last('welcome')!.game.host).toBe(a.id)
    expect(room.heldCount).toBe(0)
    expect(room.playerCount).toBe(2)
    expect(b.peer.all('leave')).toEqual([])
  })
})

describe('Room rejoin from the same page load (hello page marker)', () => {
  const SECRET = 'a'.repeat(32)
  const PAGE_1 = 'p'.repeat(32)
  const PAGE_2 = 'q'.repeat(32)
  const here = () => state([0, 0, 0])

  it('takes the place back at once when the same page reconnects, though its old socket spoke just now', () => {
    const a = join('A', {}, { resume: SECRET, page: PAGE_1 })
    const b = join('B')
    clock += 200
    room.receive(a.peer, here())
    // 200 ms later the same page says hello again: its socket died a moment ago.
    clock += 300
    const back = join('A', {}, { resume: SECRET, page: PAGE_1 })
    expect(back.id).toBe(a.id)
    expect(back.peer.last('welcome')!.game.host).toBe(a.id)
    expect(a.peer.closed).toBe(true)
    expect(room.playerCount).toBe(2)
    expect(b.peer.all('leave')).toEqual([])
    // The late close of the replaced socket changes nothing.
    room.disconnect(a.peer)
    expect(room.playerCount).toBe(2)
    expect(room.heldCount).toBe(0)
  })

  it('keeps another page with the same secret a stranger while the first is live', () => {
    const a = join('A', {}, { resume: SECRET, page: PAGE_1 })
    clock += 200
    room.receive(a.peer, here())
    const copy = join('Copy', {}, { resume: SECRET, page: PAGE_2 })
    expect(copy.id).not.toBe(a.id)
    expect(a.peer.closed).toBe(false)
    expect(copy.peer.last('welcome')!.game.host).toBe(a.id)
  })
})

describe('Room pending handshake timeout', () => {
  const here = () => state([0, 0, 0])

  it('keeps a newly opened socket alive for slow startup past 10 s and welcomes hello at 15 s', () => {
    const a = join('Alice')
    const bob = new FakePeer()
    room.connect(bob)
    for (let s = 1; s <= 15; s++) {
      clock += 1000
      room.receive(a.peer, here())
    }
    expect(bob.closed).toBe(false)
    room.receive(bob, JSON.stringify({ type: 'hello', v: PROTOCOL_VERSION, modes: 2, name: 'Bob', params: {} }))
    expect(bob.closed).toBe(false)
    expect(bob.last('welcome')?.id).toBeTypeOf('number')
    expect(room.playerCount).toBe(2)
  })

  it('closes an idle pending socket after 60 s on another tick, but processes a late hello that speaks first', () => {
    const a = join('Alice')
    const stale = new FakePeer()
    room.connect(stale)
    clock += 61_000
    room.receive(a.peer, here())
    expect(stale.closed).toBe(true)

    const late = new FakePeer()
    room.connect(late)
    clock += 61_000
    room.receive(late, JSON.stringify({ type: 'hello', v: PROTOCOL_VERSION, modes: 2, name: 'Late', params: {} }))
    expect(late.closed).toBe(false)
    expect(late.last('welcome')?.id).toBeTypeOf('number')
    expect(room.playerCount).toBe(2)
  })
})

describe('Tag and KotH away/leave reassignment edge cases', () => {
  const here = () => state([0, 0, 0])
  const parked = () => state([0, 0, 0], [0, 0, 0], { paused: true })

  it('hands "it" to an active player when "it" leaves and an earlier joiner is paused or held', () => {
    const a = join('PausedHost', { 'game.mode': 0 })
    const b = join('LeavingIt')
    const c = join('ActiveGuest')
    // Move past cooldown and pass "it" to B via ram.
    clock += 4000
    room.receive(a.peer, state([0, 0, 0]))
    room.receive(b.peer, state([2, 0, 0]))
    room.receive(c.peer, state([20, 0, 0]))
    send(a.peer, { type: 'ram', other: b.id })
    expect(c.peer.last('game')?.game.it).toBe(b.id)

    // A pauses; B leaves -> C (active) must become "it", not paused A.
    clock += 1000
    room.receive(a.peer, parked())
    room.receive(c.peer, state([20, 0, 0]))
    room.disconnect(b.peer)
    expect(c.peer.last('game')).toMatchObject({ event: 'leave', game: { it: c.id } })
  })

  it('passes "it" on after 8 s even when the holder pauses or drops during join grace', () => {
    const a = join('EarlyDrop', { 'game.mode': 0, 'game.rejoin': true }, { resume: 'secret-early-drop-0001' })
    const b = join('ActiveSecond')
    // Within 2 s of join (< JOIN_GRACE_MS), A sends a state then disconnects into a held place.
    clock += 1000
    room.receive(a.peer, here())
    room.receive(b.peer, here())
    room.disconnect(a.peer)
    // After 9 s of active ticks from B, "it" must already have moved to B (not stalled behind 10 s join grace).
    for (let s = 0; s < 9; s++) {
      clock += 1000
      room.receive(b.peer, here())
    }
    expect(b.peer.last('game')).toMatchObject({ event: 'leave', game: { it: b.id } })
  })

  // #944: "Bots may play with me: no" is a preference about bots. It never makes a player away.
  it('a player who said no to bots still holds the hill and keeps the room and its world alive', () => {
    const a = join('Shy', { 'game.mode': 1 }, { play: false })
    send(a.peer, { type: 'param', id: 'sun.timeOfDay', value: 23 })
    send(a.peer, { type: 'zone', zone: { x: 0, z: 0, inner: 0, outer: 20, yMin: -10, yMax: 20 } })
    for (let i = 0; i < 3; i++) { clock += 1000; room.receive(a.peer, here()) }
    expect(a.peer.last('game')?.game.koth.holder).toBe(a.id)
    // Alone and driving for longer than the idle limit: the world is never reset under them.
    for (let i = 0; i < 400; i++) { clock += 1000; room.receive(a.peer, here()) }
    expect(a.peer.all('reset')).toEqual([])
    expect(room.snapshot().params['sun.timeOfDay']).toBe(23)
  })

  it('a player who says no to bots while "it" in Tag keeps "it"', () => {
    const a = join('Shy', { 'game.mode': 0 }, { play: false })
    const b = join('B')
    // Well past IT_ABSENT_MS (8 s), both driving: nothing takes "it" from its first holder.
    for (let s = 0; s < 30; s++) {
      clock += 1000
      room.receive(a.peer, here())
      room.receive(b.peer, here())
    }
    expect(b.peer.all('game').filter((m) => m.event === 'leave')).toEqual([])
    expect(join('Probe').peer.last('welcome')!.game.it).toBe(a.id)
  })

  it('excludes a player in the lobby (race-ready, not driving) from holding the KotH hill immediately', () => {
    const a = join('LobbyHill', { 'game.mode': 1 })
    send(a.peer, { type: 'zone', zone: { x: 0, z: 0, inner: 0, outer: 20, yMin: -10, yMax: 20 } })
    clock += 1000
    room.receive(a.peer, here())
    clock += 1000
    room.receive(a.peer, here())
    expect(a.peer.last('game')?.game.koth.holder).toBe(a.id)

    // Exit world opens the lobby over a running game: the client says it is not driving, and the
    // next tick must clear the hill holder without waiting for state expiry.
    send(a.peer, { type: 'race-ready', driving: false })
    clock += 500
    room.tick()
    expect(a.peer.last('game')?.game.koth.holder).toBe(0)
    // Back in the world, the hill is theirs to take again.
    send(a.peer, { type: 'race-ready', driving: true })
    for (let i = 0; i < 2; i++) { clock += 1000; room.receive(a.peer, here()) }
    expect(a.peer.last('game')?.game.koth.holder).toBe(a.id)
  })
})
