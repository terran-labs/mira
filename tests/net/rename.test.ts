/**
 * Renaming in play: an optional `name` on the profile message (shared/protocol.ts). The room
 * treats it as it treats a name at hello, limits how often it may change, and changes nothing
 * else about the player.
 */
import { beforeEach, describe, expect, it } from 'vitest'
import { MASKED_WORDS, filterName, nameFiltered } from '../../shared/chat'
import { BanishList } from '../../server/banish'
import { sha256Hex } from '../../server/log'
import { type Peer, Room } from '../../server/room'
import { PROTOCOL_VERSION, RENAME_INTERVAL_MS, type PlayerInfo, type ServerMessage } from '../../shared/protocol'
import { knownPlayers } from './known-players'

class FakePeer implements Peer {
  json: ServerMessage[] = []
  send(data: string | Uint8Array): void { if (typeof data === 'string') this.json.push(JSON.parse(data)) }
  close(): void {}
  all<T extends ServerMessage['type']>(type: T): Extract<ServerMessage, { type: T }>[] { return this.json.filter(m => m.type === type) as never }
  last<T extends ServerMessage['type']>(type: T): Extract<ServerMessage, { type: T }> | undefined { return this.all(type).at(-1) }
}

let clock = 0
let room: Room
const SECRET = 'rename-secret-0123456789'
function join(name: string, extra: object = {}): { peer: FakePeer; id: number } {
  const peer = new FakePeer()
  room.connect(peer)
  room.receive(peer, JSON.stringify({ type: 'hello', v: PROTOCOL_VERSION, modes: 2, name, params: {}, ...extra }))
  return { peer, id: peer.last('welcome')!.id }
}
const send = (peer: Peer, msg: object) => room.receive(peer, JSON.stringify(msg))
const roster = (peer: FakePeer) => peer.last('profile')?.player

beforeEach(() => { clock = 100_000; room = new Room('test', { now: () => clock }) })

describe('rename in play', () => {
  it('cleans and de-duplicates the new name as at hello, and tells everyone', () => {
    const a = join('Ann'), b = join('Bob')
    send(b.peer, { type: 'profile', name: '  <Zib>wick\u0007  ' })
    expect(roster(a.peer)).toMatchObject({ id: b.id, name: 'Zibwick' })
    expect(roster(b.peer)).toMatchObject({ id: b.id, name: 'Zibwick' })
    clock += RENAME_INTERVAL_MS
    send(b.peer, { type: 'profile', name: 'ann' })
    expect(roster(a.peer)!.name).toBe('ann 2')
    // Renaming to your own name does not collide with yourself.
    clock += RENAME_INTERVAL_MS
    send(b.peer, { type: 'profile', name: 'ann 2' })
    expect(roster(a.peer)!.name).toBe('ann 2')
  })

  it('changes only the name: id, host, score, vehicle, colours and rejoin secret stay', () => {
    const a = join('Ann', { kind: 'jet', colors: ['#112233', '#445566'], resume: SECRET }), b = join('Bob')
    const before = { ...knownPlayers(b.peer.json).find(p => p.id === a.id)! }
    expect(b.peer.last('welcome')!.game.host).toBe(a.id)
    send(a.peer, { type: 'profile', name: 'Pippo' })
    expect(roster(b.peer)).toEqual({ ...before, name: 'Pippo' } satisfies PlayerInfo)
    // A dropout and rejoin with the same secret is the same player, still host, with the new name.
    room.disconnect(a.peer)
    clock += 1000
    const back = join('Ann', { resume: SECRET }), welcome = back.peer.last('welcome')!
    expect(back.id).toBe(a.id)
    expect(welcome.game.host).toBe(a.id)
    expect(welcome.players.find(p => p.id === a.id)!.name).toBe('Pippo')
  })

  it('takes one rename per interval; a later one in the window is ignored and the sender told its name', () => {
    const a = join('Ann'), b = join('Bob')
    send(b.peer, { type: 'profile', name: 'One' })
    const seen = a.peer.all('profile').length
    for (let i = 0; i < 20; i++) { clock += 50; send(b.peer, { type: 'profile', name: `Spam ${i}` }) }
    // Nobody else hears the flood.
    expect(a.peer.all('profile').length).toBe(seen)
    expect(roster(a.peer)!.name).toBe('One')
    // The sender is told the name it still has.
    expect(roster(b.peer)!.name).toBe('One')
    clock += RENAME_INTERVAL_MS
    send(b.peer, { type: 'profile', name: 'Two' })
    expect(roster(a.peer)!.name).toBe('Two')
  })

  it('a rate-limited rename still applies colours sent with it', () => {
    const a = join('Ann'), b = join('Bob')
    send(b.peer, { type: 'profile', name: 'One' })
    send(b.peer, { type: 'profile', name: 'Two', colors: ['#aa0000', '#00aa00'] })
    expect(roster(a.peer)).toMatchObject({ name: 'One', colors: ['#aa0000', '#00aa00'] })
  })

  it('a profile without a name, as an older client sends, leaves the name alone', () => {
    const a = join('Ann'), b = join('Bob')
    send(b.peer, { type: 'profile', colors: ['#aa0000', '#00aa00'] })
    expect(roster(a.peer)).toMatchObject({ name: 'Bob', colors: ['#aa0000', '#00aa00'] })
  })

  // An older client's handler replaces its roster entry with `player` (src/net/index.ts before
  // this change did exactly `players.set(msg.player.id, msg.player)`), so the broadcast must be
  // a whole, ordinary PlayerInfo in the message shape it already knows.
  it('the broadcast an older client receives is the existing profile message with a full PlayerInfo', () => {
    const a = join('Ann'), b = join('Bob')
    send(b.peer, { type: 'profile', name: 'Pippo' })
    const msg = a.peer.last('profile')!
    expect(Object.keys(msg).sort()).toEqual(['player', 'type'])
    expect(Object.keys(msg.player).sort()).toEqual(Object.keys(b.peer.last('welcome')!.players.find(p => p.id === b.id)!).sort())
  })
})

it('keeps chat-filtered names out of welcomes, joins and rename broadcasts', () => {
  const viewer = join('Observer')
  const blocked = MASKED_WORDS[0]
  const sender = join(blocked)
  expect(viewer.peer.last('join')?.player.name).toBe(`Player ${sender.id}`)
  expect(sender.peer.last('welcome')!.players.find(p => p.id === sender.id)?.name).toBe(`Player ${sender.id}`)
  send(sender.peer, { type: 'profile', name: 'Pilot' })
  clock += RENAME_INTERVAL_MS
  send(sender.peer, { type: 'profile', name: blocked.toUpperCase() })
  expect(roster(viewer.peer)?.name).toBe(`Player ${sender.id}`)
})

describe('name filter bypass hardening (#249)', () => {
  const CREATOR_KEY = 'CreatorTestKey0123456789abcdefgh'
  const CREATOR_HASH = sha256Hex(CREATOR_KEY)

  it('blocks separator-joined and invisible-character obfuscated whole words while allowing legitimate punctuation', () => {
    const word = MASKED_WORDS[0]
    const splitMid = `${word.slice(0, 1)}\u200b${word.slice(1)}`
    const softHyphen = `${word.slice(0, 1)}\u00ad${word.slice(1)}`
    const obfuscated = [
      `x_${word}`,
      `pro-${word}`,
      `hi.${word}`,
      `a/${word}`,
      `a\\${word}`,
      `${word}_99`,
      splitMid,
      softHyphen,
      `x\u200b_\u200b${word}`,
      `pro-\ufeff${word}`,
    ]
    for (const candidate of obfuscated) {
      expect(nameFiltered(candidate)).toBe(true)
      const joined = join(candidate)
      expect(joined.peer.last('welcome')!.players.find(p => p.id === joined.id)?.name).toBe(`Player ${joined.id}`)
      room.disconnect(joined.peer)
    }

    // Legitimate player names with underscores, hyphens, dots and slashes still pass cleanly.
    const cleanNames = ['sky_rider', 'pro-driver.99', 'a/b-c_1', 'pro_grape']
    for (const good of cleanNames) {
      expect(nameFiltered(good)).toBe(false)
      const joined = join(good)
      expect(joined.peer.last('welcome')!.players.find(p => p.id === joined.id)?.name).toBe(good)
      room.disconnect(joined.peer)
    }
  })

  it('enforces the name filter for authenticated creators too', () => {
    room = new Room('test', { now: () => clock, creatorKeySha256: CREATOR_HASH, reservedNames: 'Admin' })
    const viewer = join('Observer')
    const word = MASKED_WORDS[0]
    // Creator cannot bypass the filter at hello, even with a separator-obfuscated name.
    const creator = join(`x_${word}`, { creator: CREATOR_KEY })
    const welcomeSelf = creator.peer.last('welcome')!.players.find(p => p.id === creator.id)!
    expect(welcomeSelf.role).toBe('creator')
    expect(welcomeSelf.name).toBe(`Player ${creator.id}`)
    // Creator can take a reserved name, then still gets blocked on a filtered rename.
    send(creator.peer, { type: 'profile', name: 'Admin' })
    expect(roster(viewer.peer)?.name).toBe('Admin')
    clock += RENAME_INTERVAL_MS
    send(creator.peer, { type: 'profile', name: `pro-${word}` })
    expect(roster(viewer.peer)?.name).toBe(`Player ${creator.id}`)
  })

  it('filters stored rosters on restore, adopt and rejoin, and masks BanishList.list() entries', () => {
    const word = MASKED_WORDS[0]
    const clean = join('Pilot', { resume: SECRET })
    const snap = room.snapshot()
    expect(snap.roster?.length).toBeGreaterThan(0)
    // Simulate a legacy saved roster containing an obfuscated disallowed name before filtering existed.
    const legacySnap = {
      ...snap,
      roster: (snap.roster ?? []).map(entry => entry.info.id === clean.id
        ? { ...entry, info: { ...entry.info, name: `x_${word}` } }
        : entry),
    }

    // Restored roster + rejoin with resume secret scrubs the disallowed name.
    const restored = new Room('test', { now: () => clock })
    restored.restore(legacySnap)
    const backPeer = new FakePeer()
    restored.connect(backPeer)
    restored.receive(backPeer, JSON.stringify({ type: 'hello', v: PROTOCOL_VERSION, modes: 2, name: `pro-${word}`, params: {}, resume: SECRET }))
    expect(backPeer.last('welcome')!.players.find(p => p.id === clean.id)?.name).toBe(`Player ${clean.id}`)

    // Direct hibernation adopt also scrubs a disallowed name from an older socket attachment.
    const adoptedRoom = new Room('test', { now: () => clock })
    const adoptedPeer = new FakePeer()
    const info = room.info(clean.peer)!
    adoptedRoom.adopt(adoptedPeer, { ...info, name: `hi.${word}` }, SECRET)
    expect(adoptedRoom.info(adoptedPeer)?.name).toBe(`Player ${clean.id}`)

    // BanishList.list() masks obfuscated disallowed names while preserving legitimate punctuation.
    const banishes = new BanishList([
      { ref: 'b1', aid: 'a1', name: `x_${word}`, until: null },
      { ref: 'b2', aid: 'a2', name: `${word.slice(0, 1)}\u200b${word.slice(1)}`, until: null },
      { ref: 'b3', aid: 'a3', name: 'sky_rider', until: null },
    ], () => clock)
    const listed = banishes.list()
    expect(listed.find(b => b.ref === 'b1')?.name).not.toContain(word)
    expect(listed.find(b => b.ref === 'b1')?.name).toContain('*')
    expect(listed.find(b => b.ref === 'b2')?.name).not.toContain(word)
    expect(listed.find(b => b.ref === 'b2')?.name).toContain('*')
    expect(listed.find(b => b.ref === 'b3')?.name).toBe('sky_rider')
    expect(filterName('pro-driver.99')).toBe('pro-driver.99')
  })
})
