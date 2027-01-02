/**
 * Several people building in one world at once (#542). The owner, 24 December 2026: "By default,
 * only the host may build, but I want the host to be able to turn on building for all players in
 * any world they are the host of." What must stay true, each a fault a player would meet:
 *  - everybody ends with the same build in the same order, whoever's edit the room took first;
 *  - a world starts closed, and only whoever started it opens or closes it, whoever holds the host seat;
 *  - a guest takes away nothing that is not theirs, builds on nobody, and cannot fill the world;
 *  - nothing is doubled or lost by a dropped connection or a room that slept;
 *  - what friends built comes back with whoever started the world, under their names.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Room } from '../../server/room'
import { BUILDER_PARAMS, BUILD_BASE_WEIGHT, BUILD_HALVES, BUILD_LIMITS, BUILD_REACH, BUILD_SENDS_PER_10S, buildEveryone, buildGuestShare, guestLimit, type WirePiece } from '../../shared/buildState'
import { encodeState, tileSize } from '../../shared/protocol'
import { params } from '../../shared/params'
import { PUBLIC_EMPTY_MS } from '../../shared/publicRooms'
import { dailyPublicPlanet, UTC_DAY_MS } from '../../shared/publicWorldIdentity'
import { gatesOf } from '../../src/build/course'
import { PIECE_KINDS, PlacementCache, type BuildPiece } from '../../src/build/playerBase'
import { SEND_GAP_MS } from '../../src/build/roomBuild'
import { publicOffer } from '../../src/net/publicWorlds'
import { planetById } from '../../src/world/planetRecipes'
import type { SculptStamp } from '../../src/world/terrain/sculpt'
import { joinRoom } from './joinRoom'

const KEY = 'mira:7:3', OTHER = 'mira:8:3'
let clock = 0
let room: Room
type Client = ReturnType<typeof joinRoom>
const join = (name: string, ...rest: [reads?: boolean, resume?: string, copy?: undefined, aid?: string, params?: Record<string, unknown>, extra?: Record<string, unknown>]) => joinRoom(room, name, ...rest)
const say = (who: Client, msg: object) => room.receive(who.peer, JSON.stringify(msg))
const open = (who: Client, on = true) => say(who, { type: 'param', id: buildEveryone.def.id, value: on })
const pad = (x: number, z = 0, k = 'pad'): WirePiece => ({ id: 1, k, x, y: 40, z, r: 0, s: 1, g: 1 })
const hill = (x: number, r = 20): SculptStamp => ({ t: 0, x, z: 300, r, a: 4 })
const add = (who: Client, piece: WirePiece) => { const was = who.copy.pieces(KEY) ?? []; who.copy.push('p', KEY, [...was, piece], was); return who.copy.pieces(KEY)!.at(-1)! }
const remove = (who: Client, piece: WirePiece) => { const was = who.copy.pieces(KEY)!; who.copy.push('p', KEY, was.filter(p => p !== piece), was) }
const xs = (who: Client) => who.copy.pieces(KEY)!.map(p => p.x)
/** Let every wait pass and every message arrive. */
const settle = (...who: Client[]) => { for (let i = 0; i < 4; i++) { clock += SEND_GAP_MS; vi.advanceTimersByTime(SEND_GAP_MS); for (const w of who) w.pump() } }

beforeEach(() => {
  vi.useFakeTimers()
  clock = 100_000
  room = new Room('build', { now: () => clock })
  // The room says who may build and the game's own copy of the setting follows it (net/index.ts).
  params.set(buildEveryone.def.id, true, 'remote')
})
afterEach(() => { vi.useRealTimers(); params.set(buildEveryone.def.id, false, 'remote') })

it('only whoever started the world moves what stands in it, and a refused move changes nothing', () => {
  const host = join('Host'), sam = join('Sam')
  open(host); add(host, pad(0)); settle(host, sam); add(sam, pad(100)); settle(host, sam)
  const lift = (who: Client, lift: unknown) => { say(who, { type: 'build-edit', h: 'p', w: KEY, q: 9000 + Math.floor(clock), add: [], drop: [], lift }); settle(host, sam) }
  const ys = (who: Client) => who.copy.pieces(KEY)!.map(p => p.y)
  lift(sam, [[2, 90]])
  for (const bad of [[[1, 'high']], [[1]], [7], 'up', [[1, 50], [2, 1e9]]]) lift(host, bad)
  for (const who of [host, sam, join('Late')]) expect(ys(who)).toEqual([40, 40])
  lift(host, [[1, 44], [2, 45.5], [99, 60]])
  for (const who of [host, sam, join('Later')]) expect(ys(who)).toEqual([44, 45.5])
})

it('a whole base takes the room of the many pieces it is made of, from the world and from a guest\'s share', () => {
  const host = join('Host'), sam = join('Sam')
  open(host); add(host, pad(0, -900)); settle(host, sam)
  const base = (x: number, z = 0) => pad(x, z, 'base-star'), bases = (who: Client) => who.copy.pieces(KEY)!.filter(p => p.k === 'base-star').length
  const share = Math.floor(guestLimit('piece', buildGuestShare.value) / BUILD_BASE_WEIGHT)
  for (let i = 0; i < share + 2; i++) { add(sam, base(i * 200, 900)); settle(sam, host) }
  expect(bases(host)).toBe(share)
  expect(sam.copy.allowance('piece').used).toBe(share * BUILD_BASE_WEIGHT)
  // The pad takes one, so the last base does not fit.
  const most = Math.floor((BUILD_LIMITS.piece - 1) / BUILD_BASE_WEIGHT)
  for (let i = 0; i < most + 2; i++) { add(host, base(i * 200)); settle(host, sam) }
  for (const who of [host, sam, join('Late')]) expect(bases(who)).toBe(most)
})

describe('two people building at once', () => {
  it('leaves everybody with one build in one order, each edit that crossed another among them', () => {
    const host = join('Host'), sam = join('Sam'), ann = join('Ann')
    open(host)
    add(host, pad(0)); settle(host, sam, ann)
    // Both build before either hears of the other's.
    add(sam, pad(100)); add(ann, pad(200)); add(host, pad(-100))
    expect(xs(sam)).toEqual([0, 100])
    expect(xs(ann)).toEqual([0, 200])
    settle(ann, sam, host)
    expect(xs(host).slice().sort((a, b) => a - b)).toEqual([-100, 0, 100, 200])
    for (const who of [sam, ann, join('Late')]) expect(xs(who)).toEqual(xs(host))
    // Taking your own away takes nothing else.
    remove(ann, ann.copy.pieces(KEY)!.find(p => p.x === 200)!)
    add(sam, pad(300))
    settle(host, sam, ann)
    expect(xs(ann)).toEqual(xs(host))
    expect(xs(host)).not.toContain(200)
    expect(xs(host)).toContain(300)
  })

  it('makes the same bases and the same course of it on every screen', () => {
    const host = join('Host'), sam = join('Sam')
    open(host)
    add(host, pad(0, 0, 'garden')); settle(host, sam)
    add(sam, pad(300, 0, 'gate')); add(host, pad(500, 0, 'gate')); add(host, pad(8, 6, 'garden'))
    settle(sam, host)
    const made = (who: Client) => {
      const pieces = who.copy.pieces(KEY) as readonly BuildPiece[]
      return JSON.stringify([new PlacementCache().placements({ v: 1, n: 0, pieces }, { look: 0, ground: () => 30 }), gatesOf(pieces)])
    }
    expect(made(sam)).toBe(made(host))
    expect(made(join('Late'))).toBe(made(host))
  })

  it('gives someone who joins between two edits the same build', () => {
    const host = join('Host'), sam = join('Sam')
    open(host)
    add(host, pad(0)); settle(host, sam)
    add(sam, pad(100))
    const late = join('Late')
    add(host, pad(200))
    settle(host, sam, late)
    expect(xs(late)).toEqual(xs(host))
    expect(xs(late).length).toBe(3)
  })
})

describe('who may build', () => {
  it('is only whoever started the world, until they open it, and again once they close it', () => {
    const host = join('Host'), sam = join('Sam')
    add(host, pad(0)); settle(host, sam)
    // A game that offers building anyway: the room is what says no, and the piece goes again.
    add(sam, pad(100))
    expect(xs(sam)).toEqual([0, 100])
    settle(host, sam)
    expect(xs(sam)).toEqual([0])
    expect(sam.peer.of('build-no').at(-1)!.why).toBe('closed')
    open(sam)
    add(sam, pad(100)); settle(host, sam)
    expect(xs(host)).toEqual([0])
    open(host)
    add(sam, pad(100)); settle(host, sam)
    expect(xs(host)).toEqual([0, 100])
    open(host, false)
    remove(sam, sam.copy.pieces(KEY)!.at(-1)!); settle(host, sam)
    expect(xs(host)).toEqual([0, 100])
    expect(xs(sam)).toEqual([0, 100])
  })

  it('starts closed on an emptied Alpine too, which keeps its ground and takes a newcomer\'s other settings', () => {
    const alpine = { 'terrain.kind': 2, 'terrain.alpineAscent': 1, 'terrain.alpineRelief': 4, 'world.seed': 4242 }
    const host = join('Host', true, '', undefined, '', alpine)
    room.disconnect(host.peer)
    for (let t = 0; t < 400; t++) { clock += 1000; room.tick() }
    join('Next', true, '', undefined, '', { ...alpine, 'world.seed': 7, 'world.gravity': 3, [buildEveryone.def.id]: true })
    expect(room.snapshot().params).toMatchObject({ 'world.seed': 4242, 'world.gravity': 3, [buildEveryone.def.id]: false })
  })

  /** A planet's public room stays on today's UTC daily planet across the full 24-hour day (#2063). */
  const visit = (name: string, pair: { seed: number; nameSeed: number }, resume = '', copy?: Client['copy'], extra: Record<string, unknown> = {}, more = {}) =>
    joinRoom(room, name, true, resume, copy, '', { ...planetById('ice')!.values, 'world.seed': pair.seed, 'world.nameSeed': pair.nameSeed, ...more }, { sparseWorld: true, ...extra })

  it('starts closed for whoever comes while an emptied public planet stays on today\'s daily world, and whoever had opened it may say so again', () => {
    for (const wait of [PUBLIC_EMPTY_MS - 5000, PUBLIC_EMPTY_MS + 5000]) for (const says of [undefined, false, true]) {
      clock = Date.UTC(2027, 0, 1, 12, 0, 0)
      const daily = dailyPublicPlanet('ice', clock)
      room = new Room('public-ice', { now: () => clock })
      const host = visit('Host', daily)
      open(host)
      say(host, { type: 'param', id: buildGuestShare.def.id, value: buildGuestShare.def.max })
      add(host, pad(0)); settle(host)
      const closed = Object.fromEntries([...BUILDER_PARAMS].map(id => [id, new Room('public-ice').snapshot().params[id]]))
      expect(room.snapshot().params[buildEveryone.def.id]).toBe(true)
      room.disconnect(host.peer)
      for (let t = 0; t < wait; t += 1000) { clock += 1000; room.tick() }
      const next = visit('Next', { seed: 9, nameSeed: 9 }, '', undefined, { startedWorld: says }, { [buildEveryone.def.id]: true })
      const returns = says === true, what = `${wait} ms, says ${says}`
      // Somebody new says nothing of it and builds here at once. Somebody cut off from a world another started waits for them.
      expect(next.copy.isBuilder, what).toBe(says !== false)
      expect(room.snapshot().params, what).toMatchObject({ ...closed, 'world.seed': daily.seed, [buildEveryone.def.id]: returns })
      expect(next.welcome.params[buildEveryone.def.id] ?? false, what).toBe(returns)
    }
  })

  it('leaves the daily planet under a base whose builder was cut off, however long nobody was there', () => {
    clock = Date.UTC(2027, 0, 1, 12, 0, 0)
    const daily = dailyPublicPlanet('ice', clock)
    const nextDay = dailyPublicPlanet('ice', clock + UTC_DAY_MS)
    room = new Room('public-ice', { now: () => clock })
    const secret = 'h'.repeat(32), host = visit('Host', daily, secret)
    add(host, pad(0)); settle(host)
    const started = host.drop(), stands = host.copy.stands
    room.disconnect(host.peer)
    const away = PUBLIC_EMPTY_MS + 5000
    for (let t = 0; t < away; t += 1000) { clock += 1000; room.tick() }
    const back = visit('Host', publicOffer(daily, away, started && stands, 'ice', clock), secret, host.copy, { startedWorld: started })
    expect(room.snapshot().params).toMatchObject({ 'world.seed': daily.seed, 'world.nameSeed': daily.nameSeed })
    expect(back.copy.isBuilder).toBe(true)
    // Same UTC day stays on today's daily planet; across midnight UTC non-builders roll to the new day while a standing base keeps its planet.
    expect(publicOffer(daily, away, false, 'ice', clock)).toEqual(daily)
    expect(publicOffer(daily, away, false, 'ice', clock + UTC_DAY_MS)).toEqual(nextDay)
    expect(publicOffer(daily, away, true, 'ice', clock + UTC_DAY_MS)).toEqual(daily)
    expect(publicOffer(daily, PUBLIC_EMPTY_MS - 1, false, 'ice', clock + UTC_DAY_MS)).toEqual(daily)
  })

  it('waits after a deploy for whoever started the world, then goes to the host until they come or something stands', () => {
    const back = (name: string, startedWorld: boolean) => join(name, true, '', undefined, '', {}, { startedWorld })
    const wait = (ms: number, who: Client) => { clock += ms; room.tick(); who.pump(); return who.copy.isBuilder }
    const sam = back('Sam', false)
    expect(sam.copy.isBuilder).toBe(false)
    expect(wait(15_000, sam)).toBe(false)
    // Kept through the room's sleep.
    expect(room.snapshot().builder!.due).toBeGreaterThan(clock)
    expect(wait(10_000, sam)).toBe(true)
    const host = back('Host', true)
    sam.pump()
    expect([host.copy.isBuilder, sam.copy.isBuilder]).toEqual([true, false])
    // Said by anybody else, it takes nothing from whoever has the world.
    expect(back('Ann', true).copy.isBuilder).toBe(false)

    room = new Room('second', { now: () => clock })
    const eve = back('Eve', false)
    expect(wait(21_000, eve)).toBe(true)
    add(eve, pad(0)); settle(eve)
    expect(back('Late', true).copy.isBuilder).toBe(false)
    expect(eve.copy.isBuilder).toBe(true)
  })

  it('does not follow the host seat, and a world never starts open', () => {
    const host = join('Host', true, '', undefined, '', { [buildEveryone.def.id]: true }), sam = join('Sam')
    expect(host.welcome.params[buildEveryone.def.id] ?? false).toBe(false)
    add(host, pad(0)); settle(host, sam)
    ;(room as unknown as { host: number }).host = sam.welcome.id
    open(sam)
    add(sam, pad(100)); settle(host, sam)
    expect(xs(host)).toEqual([0])
    // Seat or no seat, whoever started it still says.
    open(host)
    add(sam, pad(100)); settle(host, sam)
    expect(xs(host)).toEqual([0, 100])
  })
})

describe('what a guest may not do', () => {
  it('take away what is not theirs, though whoever started the world may take away anything', () => {
    const host = join('Host'), sam = join('Sam')
    open(host)
    add(host, pad(0)); settle(host, sam)
    add(sam, pad(100)); settle(host, sam)
    const theirs = sam.peer.of('build').find(m => m.h === 'p' && m.ns.length)!.ns[0]
    say(sam, { type: 'build-edit', h: 'p', w: KEY, q: 900, add: [], drop: [theirs] })
    // A whole half would take everybody's away.
    say(sam, { type: 'build', h: 'p', w: KEY, q: 901, i: 0, n: 1, d: [] })
    settle(host, sam)
    expect(xs(host)).toEqual([0, 100])
    remove(host, host.copy.pieces(KEY)!.at(-1)!); settle(host, sam)
    expect(xs(sam)).toEqual([0])
  })

  it('wipe the build with Reset world, though anybody may reset a world nothing stands in', () => {
    const host = join('Host'), sam = join('Sam')
    open(host)
    add(host, pad(0)); settle(host, sam)
    add(sam, pad(100)); settle(host, sam)
    // Sam's own piece among them, and the sliders unlocked: still not theirs to clear.
    say(sam, { type: 'reset' }); settle(host, sam)
    expect(host.peer.of('reset')).toEqual([])
    expect(xs(host)).toEqual([0, 100])
    expect(xs(join('Late'))).toEqual([0, 100])
    say(host, { type: 'reset' }); settle(host, sam)
    expect(host.peer.of('reset').length).toBe(1)
    expect(join('Later').welcome.buildWorld).toBeUndefined()
    // Nothing stands now, so the room's usual rule holds. Who may build is still not a guest's to change.
    open(host)
    say(sam, { type: 'reset' }); settle(host, sam)
    expect(host.peer.of('reset').length).toBe(2)
    say(host, { type: 'build', h: 'p', w: KEY, q: 50, i: 0, n: 1, d: [] })
    say(sam, { type: 'build-edit', h: 'p', w: KEY, q: 60, add: [pad(300)], drop: [] })
    expect(xs(join('Last'))).toEqual([300])
  })

  it('fill the world, alone or between them, and whoever started it can still build', () => {
    const host = join('Host'), most = guestLimit('piece', buildGuestShare.value)
    open(host)
    add(host, pad(0)); settle(host)
    let stood = 0
    // Eight guests with every piece they can get.
    for (let g = 0; g < 8; g++) {
      const guest = join(`Guest ${g}`, true, '', undefined, String(g).repeat(32).slice(0, 32))
      const was = guest.copy.pieces(KEY)!
      guest.copy.push('p', KEY, [...was, ...Array.from({ length: most + 5 }, (_, i) => pad(-900 + i * 30, -900 + g * 40))], was)
      settle(guest, host)
      // One edit is refused whole, so ask again for what is left, piece by piece.
      for (let i = 0; i < most + 5; i++) { clock += 1000; say(guest, { type: 'build-edit', h: 'p', w: KEY, q: 1000 + i, add: [pad(-900 + i * 30, -900 + g * 40)], drop: [] }) }
      settle(host)
      const own = host.copy.pieces(KEY)!.length - 1 - stood
      expect(own).toBeLessThanOrEqual(most)
      stood += own
    }
    expect(stood).toBeLessThanOrEqual(BUILD_LIMITS.piece * 0.75)
    expect(stood).toBeGreaterThan(most * 3)
    add(host, pad(700)); settle(host)
    expect(xs(host)).toContain(700)
  })

  it('build on somebody\'s vehicle or outside the world, shape the ground under a base, or paint with a brush wider than theirs', () => {
    const host = join('Host'), sam = join('Sam')
    open(host)
    add(host, pad(0, 300)); settle(host, sam)
    // The host's vehicle, parked at 200, 0.
    room.receive(host.peer, encodeState({ id: host.welcome.id, t: 1, p: [200, 41, 0], q: [0, 0, 0, 1], v: [0, 0, 0], w: [0, 0, 0], input: { x: 0, y: 0, z: 0 }, speed: 0 } as never))
    const refused = () => sam.peer.of('build-no').at(-1)?.why
    add(sam, pad(205)); settle(host, sam)
    expect(refused()).toBe('near')
    // Trees may go round a vehicle they were told of, and never up through one they were not.
    const plant = (v?: number[], k: 0 | 1 = 0) => { const was = sam.copy.scatter(KEY)!, n = sam.peer.of('build-no').length; sam.copy.push('c', KEY, [...was, { k, x: 215, z: 0, r: 30, d: 0.5, s: 7, ...(v ? { v } : {}) }], was); settle(host, sam); return sam.peer.of('build-no').length === n ? 'planted' : refused() }
    expect([plant(), plant([260, 0]), plant([201, 1]), plant(undefined, 1)]).toEqual(['near', 'near', 'planted', 'planted'])
    // Past the world's edge the piece would stand on ground nobody can reach, though its number is one a build may hold.
    const edge = tileSize(1) / 2
    add(sam, pad(edge + 40)); settle(host, sam)
    expect(refused()).toBe('size')
    const dig = (stamp: SculptStamp) => { const was = sam.copy.land(KEY)!; sam.copy.push('s', KEY, [...was, stamp], was); settle(host, sam) }
    dig(hill(10))
    expect(refused()).toBe('owner')
    dig(hill(600, 150))
    expect(refused()).toBe('size')
    // Every refusal took the thing off their own screen again.
    expect(sam.copy.land(KEY)!.length).toBe(0)
    expect(xs(sam)).toEqual([0])
    dig(hill(600)); add(sam, pad(300)); settle(host, sam)
    expect(host.copy.land(KEY)!.length).toBe(1)
    expect(xs(host)).toEqual([0, 300])
  })

  it('shut friends out by coming back as somebody new until the list of builders is full', () => {
    const host = join('Host'), one = (g: number) => String(g).padStart(32, '0')
    open(host)
    add(host, pad(0)); settle(host)
    for (let g = 1; g <= 70; g++) {
      const made = join(`New ${g}`, true, '', undefined, one(g))
      clock += 1000
      say(made, { type: 'build-edit', h: 'c', w: KEY, q: 1, add: [[0, g * 9 - 400, 0, 5, 1, g]], drop: [] })
      room.disconnect(made.peer)
    }
    // Every one of them left something, so every place in the list is taken.
    expect(host.peer.of('build-edit').filter(m => m.h === 'c').length).toBe(70)
    const pike = join('Pike', true, '', undefined, one(900))
    add(pike, pad(100)); settle(pike, host)
    expect(pike.peer.of('build-no')).toEqual([])
    expect(xs(host)).toEqual([0, 100])
    // Still nobody's but theirs and the builder's to take away, and theirs again when they return.
    remove(pike, pike.copy.pieces(KEY)!.find(p => p.x === 100)!); settle(pike, host)
    expect(xs(host)).toEqual([0])
  })

  it('make the room repeat itself: a refused whole build is answered with the real one only so often', () => {
    const host = join('Host'), sam = join('Sam')
    add(host, pad(0)); settle(host, sam)
    const before = sam.peer.of('build').length
    for (let i = 0; i < 400; i++) { clock += 25; say(sam, { type: 'build', h: 'p', w: KEY, q: i + 1, i: 0, n: 1, d: [] }) }
    // Ten seconds of it. Each answer is every half once.
    expect(sam.peer.of('build').length - before).toBeLessThanOrEqual(BUILD_SENDS_PER_10S * BUILD_HALVES.length)
    expect(sam.peer.of('build').length).toBeGreaterThan(before)
  })

  it('send everybody an edit that changes nothing', () => {
    const host = join('Host'), sam = join('Sam')
    open(host)
    add(host, pad(0)); settle(host, sam)
    const heard = host.peer.of('build-edit').length
    say(sam, { type: 'build-edit', h: 'p', w: KEY, q: 1, add: [], drop: [999] })
    expect(host.peer.of('build-edit').length).toBe(heard)
    // Its sender is answered, so nothing of theirs waits for ever.
    expect(sam.peer.of('build-edit').at(-1)?.q).toBe(1)
  })

  it('empty the world by naming another, while whoever started it may take the room there', () => {
    const host = join('Host'), sam = join('Sam')
    open(host)
    add(host, pad(0)); settle(host, sam)
    add(sam, pad(100)); settle(host, sam)
    say(sam, { type: 'build-edit', h: 'p', w: OTHER, q: 50, add: [pad(1)], drop: [] })
    expect(xs(join('Late'))).toEqual([0, 100])
    host.copy.push('p', OTHER, [pad(5)], []); settle(host, sam)
    expect(sam.copy.heldWorld).toBe(OTHER)
    expect(sam.copy.pieces(OTHER)!.map(p => p.x)).toEqual([5])
  })
})

describe('nothing doubled and nothing lost', () => {
  it('takes an edit sent twice once', () => {
    const host = join('Host'), sam = join('Sam')
    open(host)
    add(host, pad(0)); settle(host, sam)
    const msg = { type: 'build-edit', h: 'p', w: KEY, q: 7, add: [pad(100)], drop: [] }
    say(sam, msg); say(sam, msg)
    expect(xs(join('Late'))).toEqual([0, 100])
  })

  it('takes an edit once when the connection drops before its answer', () => {
    const token = 'guest-token-0123456789abcdef'
    const host = join('Host'), sam = join('Sam', true, token)
    open(host)
    add(host, pad(0)); settle(host, sam)
    add(sam, pad(100))
    room.disconnect(sam.peer)
    const back = joinRoom(room, 'Sam', true, token, sam.copy)
    settle(host, back)
    expect(xs(back)).toEqual([0, 100])
    expect(xs(host)).toEqual([0, 100])
    // And it is still theirs to take away.
    remove(back, back.copy.pieces(KEY)!.at(-1)!); settle(host, back)
    expect(xs(host)).toEqual([0])
  })

  it('never gives a number twice after a restart, and gets back what the restart lost', () => {
    const kept: Record<string, unknown> = {}
    const store = (key: string, value: unknown | null) => { if (value === null) delete kept[key]; else kept[key] = JSON.parse(JSON.stringify(value)) }
    const tokens = ['owner-token-0123456789abcdef', 'guest-token-0123456789abcdef']
    room = new Room('build', { now: () => clock, onBuildStore: store })
    const host = join('Host', true, tokens[0]), sam = join('Sam', true, tokens[1])
    open(host)
    add(host, pad(0)); settle(host, sam)
    clock += 3000; room.tick()
    const saved = JSON.parse(JSON.stringify(room.snapshot()))
    // Built after the last save: the room that wakes knows nothing of it.
    add(sam, pad(100)); settle(host, sam)
    const given = sam.peer.of('build-edit').flatMap(m => m.add.map((_, i) => m.n + i))
    room = new Room('build', { now: () => clock, onBuildStore: () => {} })
    room.restore(saved, kept)
    const back = joinRoom(room, 'Sam', true, tokens[1], sam.copy), host2 = joinRoom(room, 'Host', true, tokens[0], host.copy)
    settle(back, host2)
    expect(xs(back)).toEqual([0, 100])
    expect(xs(host2)).toEqual([0, 100])
    const late = join('Late')
    expect(late.peer.of('build').find(m => m.h === 'p')!.ns.some(n => given.includes(n))).toBe(false)
  })
})

describe('a world friends built in, opened again', () => {
  it('comes back with everything in it, each piece under its maker\'s name', () => {
    const host = join('Host'), names = new Map([[100, 'Sam'], [200, 'Ann']])
    const saved = [pad(0), pad(100), pad(200)]
    host.copy.offer('p', KEY, saved, p => names.get((p as WirePiece).x))
    settle(host)
    const guest = join('Guest')
    for (const who of [host, guest]) {
      expect(xs(who)).toEqual([0, 100, 200])
      expect(who.copy.pieces(KEY)!.slice(1).map(p => who.copy.maker(p)?.name)).toEqual(['Sam', 'Ann'])
    }
    expect(host.copy.maker(host.copy.pieces(KEY)![0])).toBeNull()
    // Anybody calling themselves Sam does not get Sam's piece.
    open(host)
    const sam = join('Sam')
    remove(sam, sam.copy.pieces(KEY)![1]); settle(host, sam)
    expect(xs(host)).toEqual([0, 100, 200])
  })
})

it('knows how far each piece reaches, as the library says', () => {
  expect(Object.fromEntries(PIECE_KINDS.filter(k => k.form !== 'span').map(k => [k.id, Math.ceil(k.radius)]))).toEqual({ ...BUILD_REACH })
})
