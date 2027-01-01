/**
 * The players card's facts and the host's powers (feat/player-info-and-eject). Each case names
 * its bug:
 * - geoOf letting anything finer than a first-level region out of the Worker;
 * - a player who turned location off still shown with it, to anyone;
 * - free text accepted as a device;
 * - a plain host in a public world, or anyone not a moderator, ejecting or muting by forging the
 *   message;
 * - an ejected player rejoining inside the window, or a "none" eject still turned away;
 * - a banish list that silently drops a permanent banish when full;
 * - a host change announced twice, or without who had it;
 * - a bot trait outside 0..1 or unknown kept, or overrides lost when the host changes;
 * - a room-muted player's chat still relayed, or the mute lifted by a reload or a fresh tab;
 * - an eject of a dropped player (its seat held) leaving the seat for them to walk back into.
 */
import { beforeEach, describe, expect, it } from 'vitest'
import { type Peer, Room } from '../../server/room'
import { geoOf, geoFromHeader, geoHeader, type Geo } from '../../server/analytics'
import { BANISH_CAP, BanishList } from '../../server/banish'
import { RoomDO } from '../../server/worker'
import { BOT_ID_BASE, CLOSE_EJECTED, PROTOCOL_VERSION, type ServerMessage, type WireState, encodeState } from '../../shared/protocol'
import { canModerate } from '../../shared/moderation'
import { emptyInputLike } from './helpers'

class FakePeer implements Peer {
  json: ServerMessage[] = []
  closed: number | null = null
  send(data: string | Uint8Array): void { if (typeof data === 'string') this.json.push(JSON.parse(data)) }
  close(code?: number): void { this.closed = code ?? 1000 }
  last<T extends ServerMessage['type']>(type: T): Extract<ServerMessage, { type: T }> | undefined {
    for (let i = this.json.length - 1; i >= 0; i--) if (this.json[i].type === type) return this.json[i] as never
    return undefined
  }
  all<T extends ServerMessage['type']>(type: T): Extract<ServerMessage, { type: T }>[] { return this.json.filter(m => m.type === type) as never }
}
const TEXAS: Geo = geoOf({ country: 'US', continent: 'NA', region: 'Texas', regionCode: 'TX' }, 'production')
let clock = 0
let room: Room
let saved: unknown
function join(name: string, extra: object = {}, geo: Geo = TEXAS): { peer: FakePeer; id: number } {
  const peer = new FakePeer()
  room.connect(peer)
  room.setGeo(peer, geo)
  // Speak as the current client, which declares Alpine relief 4 (public Alpine refuses a hello without it).
  room.receive(peer, JSON.stringify({ type: 'hello', v: PROTOCOL_VERSION, modes: 2, alpineRelief4: true, name, params: {}, ...extra }))
  return { peer, id: peer.last('welcome')?.id ?? 0 }
}
const send = (peer: Peer, msg: object) => room.receive(peer, JSON.stringify(msg))
const roster = (peer: FakePeer, id: number) => {
  let info = peer.last('welcome')?.players.find(p => p.id === id)
  for (const m of peer.json) if ((m.type === 'profile' || m.type === 'join') && m.player.id === id) info = m.player
  return info
}
const make = (name: string) => { room = new Room(name, { now: () => clock, banishes: saved, onBanishes: list => { saved = list } }) }
beforeEach(() => { clock = 100_000; saved = undefined })

describe('location never finer than a first-level region', () => {
  it('lets only country, continent, region and region code out of a full request.cf', () => {
    const cf = {
      country: 'US', continent: 'NA', region: 'Texas', regionCode: 'TX', city: 'Austin', postalCode: '78701', metroCode: '635',
      latitude: '30.27', longitude: '-97.74', timezone: 'America/Chicago', asn: 7922, asOrganization: 'Comcast', colo: 'DFW',
      clientTcpRtt: 12, httpProtocol: 'HTTP/2', tlsVersion: 'TLSv1.3', isEUCountry: '0',
    }
    const g = geoOf(cf, 'production')
    expect(Object.keys(g).sort()).toEqual(['channel', 'continent', 'country', 'region', 'regionCode'])
    expect(g).toMatchObject({ country: 'US', region: 'Texas', regionCode: 'TX' })
    const text = JSON.stringify(geoFromHeader(geoHeader(g)))
    for (const leak of ['Austin', '78701', '30.27', '97.74', 'Chicago', '7922', 'Comcast', 'DFW']) expect(text).not.toContain(leak)
    // Odd region names survive the header; anything that is not a name is dropped.
    expect(geoFromHeader(geoHeader(geoOf({ country: 'FR', region: 'Île-de-France' }))).region).toBe('Île-de-France')
    expect(geoOf({ country: 'US', region: '<b>Texas</b>' }).region).toBe('')
  })
  it('puts region and country on the roster, and nothing when the player turns it off', () => {
    make('friends')
    const a = join('A'), b = join('B', { shareLocation: false })
    expect(roster(a.peer, a.id)).toMatchObject({ country: 'US', region: 'Texas' })
    expect(roster(a.peer, b.id)?.country).toBeUndefined(); expect(roster(a.peer, b.id)?.region).toBeUndefined()
    send(a.peer, { type: 'profile', shareLocation: false })
    for (const p of [a, b]) { expect(roster(p.peer, a.id)?.country).toBeUndefined(); expect(roster(p.peer, a.id)?.region).toBeUndefined() }
    send(a.peer, { type: 'profile', shareLocation: true })
    expect(roster(b.peer, a.id)).toMatchObject({ country: 'US', region: 'Texas' })
    // No region known: country only.
    const c = join('C', {}, geoOf({ country: 'JP' }))
    expect(roster(a.peer, c.id)).toMatchObject({ country: 'JP' }); expect(roster(a.peer, c.id)?.region).toBeUndefined()
  })
  it('keeps only the fixed device words and a strict model', () => {
    make('friends')
    const a = join('A', { deviceLabel: 'Android phone', deviceModel: 'Pixel 9' })
    const b = join('B', { deviceLabel: 'iPhone 18 Pro Max', deviceModel: 'whatever' })
    expect(roster(a.peer, a.id)).toMatchObject({ deviceLabel: 'Android phone', deviceModel: 'Pixel 9' })
    expect(roster(a.peer, b.id)?.deviceLabel).toBeUndefined(); expect(roster(a.peer, b.id)?.deviceModel).toBeUndefined()
  })
})

describe('who may moderate', () => {
  it('is the host in a private room or universe, a creator anywhere, never on oneself or a creator', () => {
    const host = { id: 1, host: true }, guest = { id: 2, host: false }, creator = { id: 3, host: false, role: 'creator' as const }
    expect(canModerate(host, guest, 'private')).toEqual({ ok: true, reason: 'host-private' })
    expect(canModerate(host, guest, 'universe').ok).toBe(true)
    expect(canModerate(host, guest, 'public')).toEqual({ ok: false, reason: 'public-world' })
    expect(canModerate(guest, host, 'private')).toEqual({ ok: false, reason: 'not-host' })
    expect(canModerate(creator, guest, 'public')).toEqual({ ok: true, reason: 'creator' })
    expect(canModerate(host, creator, 'private')).toEqual({ ok: false, reason: 'target-creator' })
    expect(canModerate(host, host, 'private').reason).toBe('self')
    // Whoever started the world is not put out of it by somebody keeping its host seat warm.
    const starter = { ...guest, builder: true }
    expect(canModerate(host, starter, 'private')).toEqual({ ok: false, reason: 'target-builder' })
    expect(canModerate(creator, starter, 'private').ok).toBe(true)
  })
  it('refuses a forged eject or mute from a non-moderator, and a plain host\'s in a public world', () => {
    make('friends')
    const host = join('Host'), guest = join('Guest'), other = join('Other')
    send(guest.peer, { type: 'eject', id: other.id, banish: 'permanent' })
    send(guest.peer, { type: 'mute', id: other.id, muted: true })
    expect(other.peer.closed).toBeNull(); expect(roster(host.peer, other.id)?.muted).toBeUndefined()
    make('public-alpine')
    const first = join('First'), stranger = join('Stranger')
    send(first.peer, { type: 'eject', id: stranger.id, banish: 'permanent' })
    send(first.peer, { type: 'mute', id: stranger.id, muted: true })
    expect(stranger.peer.closed).toBeNull(); expect(roster(first.peer, stranger.id)?.muted).toBeUndefined()
    expect(first.peer.last('welcome')?.roomKind).toBe('public')
  })
})

describe('eject and banish', () => {
  it('ejects with the chosen banish, keeps them out of this world for it, and lets "none" come straight back', () => {
    make('friends')
    const host = join('Host'), guest = join('Guest', { aid: 'a'.repeat(32) })
    send(host.peer, { type: 'eject', id: guest.id, banish: '30m' })
    expect(guest.peer.last('ejected')).toMatchObject({ by: host.id, banish: '30m', seconds: 1800 })
    expect(guest.peer.closed).toBe(CLOSE_EJECTED)
    expect(host.peer.last('game')).toMatchObject({ event: 'eject', actor: host.id, target: guest.id })
    // Back within the window, even from a new tab (no rejoin secret): turned away, told how long.
    clock += 29 * 60_000
    const again = join('Guest', { aid: 'a'.repeat(32) })
    expect(again.peer.last('welcome')).toBeUndefined(); expect(again.peer.closed).toBe(CLOSE_EJECTED)
    expect(again.peer.last('ejected')).toMatchObject({ banish: '30m', seconds: 60 })
    clock += 2 * 60_000
    expect(join('Guest', { aid: 'a'.repeat(32) }).peer.last('welcome')).toBeDefined()
    // "none": removed, and may rejoin at once. (A fresh room: the long wait above left the first host silent, and the room let them go.)
    make('friends')
    const host2 = join('Host'), b = join('B', { aid: 'b'.repeat(32) })
    send(host2.peer, { type: 'eject', id: b.id, banish: 'none' })
    expect(b.peer.last('ejected')).toMatchObject({ banish: 'none', seconds: 0 })
    expect(join('B', { aid: 'b'.repeat(32) }).peer.last('welcome')).toBeDefined()
  })
  it('removes a held seat (dropped, waiting to rejoin): its secret then finds a fresh seat, or the banish', () => {
    for (const banish of ['none', '5m'] as const) {
      make('friends')
      const host = join('Host'), token = 'h'.repeat(24), aid = 'e'.repeat(32)
      const guest = join('Guest', { resume: token, aid })
      room.disconnect(guest.peer)
      // Held, not gone: nobody has been told it left.
      expect(host.peer.all('leave').filter(m => m.id === guest.id)).toHaveLength(0); expect(room.heldCount).toBe(1)
      send(host.peer, { type: 'eject', id: guest.id, banish })
      expect(host.peer.all('leave').filter(m => m.id === guest.id)).toHaveLength(1)
      expect(room.heldCount).toBe(0)
      const back = join('Guest', { resume: token, aid })
      if (banish === 'none') {
        const id = back.peer.last('welcome')?.id
        expect(id).toBeDefined(); expect(id).not.toBe(guest.id)
      } else {
        expect(back.peer.last('welcome')).toBeUndefined(); expect(back.peer.closed).toBe(CLOSE_EJECTED)
      }
    }
  })
  it('keeps a permanent banish across the room emptying and being made again from storage', () => {
    make('friends')
    const host = join('Host'), guest = join('Guest', { aid: 'c'.repeat(32) })
    send(host.peer, { type: 'eject', id: guest.id, banish: 'permanent' })
    make('friends') // a new room object, as after hibernation or a release: only the banish storage carries over
    clock += 365 * 86_400_000
    expect(join('Guest', { aid: 'c'.repeat(32) }).peer.last('ejected')).toMatchObject({ banish: 'permanent', seconds: null })
  })
  it('lists banishes to moderators only, without identities, and lifts one', () => {
    make('friends')
    const host = join('Host'), guest = join('Guest', { aid: 'd'.repeat(32) }), other = join('Other')
    send(host.peer, { type: 'eject', id: guest.id, banish: '24h' })
    send(other.peer, { type: 'banishes' }); expect(other.peer.last('banishes')).toBeUndefined()
    send(host.peer, { type: 'banishes' })
    const list = host.peer.last('banishes')!.list
    expect(list).toEqual([{ ref: expect.any(String), name: 'Guest', seconds: 86_400 }]); expect(JSON.stringify(list)).not.toContain('dddd')
    send(host.peer, { type: 'unbanish', ref: list[0].ref })
    expect(join('Guest', { aid: 'd'.repeat(32) }).peer.last('welcome')).toBeDefined()
  })
  it('refuses a new permanent banish when the list is full of them, rather than dropping one', () => {
    let n = 0
    const list = new BanishList([], () => 0, () => `r${n++}`)
    for (let i = 0; i < BANISH_CAP; i++) expect(list.add({ aid: `p${i}`, name: 'x', until: null })).not.toBe('full')
    expect(list.add({ aid: 'new', name: 'x', until: null })).toBe('full')
    expect(list.add({ aid: 'timed', name: 'x', until: 1000 })).toBe('full')
    expect(list.list()).toHaveLength(BANISH_CAP)
  })
})

describe('host changes and room mute', () => {
  it('announces a host change once, with who had it and why', () => {
    make('friends')
    const host = join('Host'), next = join('Next'), third = join('Third')
    room.disconnect(host.peer)
    clock += 60_000; (room as unknown as { tick?: (n: number) => void }).tick?.(clock)
    const events = third.peer.all('game').filter(m => m.event === 'host')
    expect(events).toHaveLength(1)
    expect(events[0]).toMatchObject({ actor: next.id, from: host.id })
  })
  it('stops relaying a room-muted player\'s chat and tells them why', () => {
    make('friends')
    const host = join('Host'), guest = join('Guest')
    send(host.peer, { type: 'mute', id: guest.id, muted: true })
    expect(roster(host.peer, guest.id)?.muted).toBe(true)
    send(guest.peer, { type: 'chat', text: 'hello' })
    expect(host.peer.all('chat').filter(m => m.from === guest.id)).toHaveLength(0)
    expect(guest.peer.last('chat-refused')?.reason).toBe('muted')
  })
  it('keeps a room mute through a reload and a fresh tab, and lifts it on unmute', () => {
    make('friends')
    const host = join('Host'), aid = 'f'.repeat(32), token = 'm'.repeat(24)
    const guest = join('Guest', { aid, resume: token })
    send(host.peer, { type: 'mute', id: guest.id, muted: true })
    // A fresh tab: no rejoin secret, the same browser's anonymous id.
    room.disconnect(guest.peer); clock += 60_000; (room as unknown as { tick?: (n: number) => void }).tick?.(clock)
    const fresh = join('Guest', { aid })
    expect(roster(host.peer, fresh.id)?.muted).toBe(true)
    send(fresh.peer, { type: 'chat', text: 'hello' }); expect(fresh.peer.last('chat-refused')?.reason).toBe('muted')
    // A reload of a tab with no anonymous id: its rejoin secret.
    const other = join('Other', { resume: 'o'.repeat(24) })
    send(host.peer, { type: 'mute', id: other.id, muted: true })
    room.disconnect(other.peer); clock += 60_000; (room as unknown as { tick?: (n: number) => void }).tick?.(clock)
    expect(roster(host.peer, join('Other', { resume: 'o'.repeat(24) }).id)?.muted).toBe(true)
    send(host.peer, { type: 'mute', id: fresh.id, muted: false })
    expect(roster(host.peer, join('Guest', { aid }).id)?.muted).toBeUndefined()
  })
})

describe('bot personality overrides', () => {
  const botState = (id: number) => encodeState({ id, t: clock / 1000, p: [1, 0, 1], q: [0, 0, 0, 1], v: [0, 0, 0], w: [0, 0, 0], input: emptyInputLike(), bot: true } as WireState)
  it('puts the host\'s own values on the bot\'s roster entry, overrides on top, and takes them from the host only', () => {
    make('friends')
    const host = join('Host'), other = join('Other')
    send(other.peer, { type: 'bot', id: BOT_ID_BASE, kind: 'buggy', traits: { boldness: 0.9 } })
    send(host.peer, { type: 'bot', id: BOT_ID_BASE, kind: 'buggy', traits: { boldness: 0.2, curiosity: 0.4, sociability: 0.6, mischief: 0.8, patience: 1.5 } })
    room.receive(host.peer, botState(BOT_ID_BASE))
    expect(roster(other.peer, BOT_ID_BASE)?.traits).toEqual({ boldness: 0.2, curiosity: 0.4, sociability: 0.6, mischief: 0.8, patience: 1 })
    send(host.peer, { type: 'bot-traits', bot: BOT_ID_BASE, traits: { mischief: 0 } })
    expect(roster(other.peer, BOT_ID_BASE)?.traits).toMatchObject({ boldness: 0.2, mischief: 0 })
    expect(roster(other.peer, BOT_ID_BASE)?.nature).toMatchObject({ mischief: 0.8 })
    // A reset (null) drops the override: back to its nature.
    send(host.peer, { type: 'bot-traits', bot: BOT_ID_BASE, traits: { mischief: null } })
    expect(roster(other.peer, BOT_ID_BASE)?.traits).toMatchObject({ mischief: 0.8 })
  })
  it('gives the current public host control of the count, personality and removal', () => {
    make('public-alpine')
    const host = join('Host'), guest = join('Guest')
    send(host.peer, { type: 'param', id: 'bots.count', value: 3 })
    expect(guest.peer.last('param')).toMatchObject({ id: 'bots.count', value: 3, from: host.id })
    send(guest.peer, { type: 'param', id: 'bots.count', value: 1 })
    expect(guest.peer.last('param')).toMatchObject({ id: 'bots.count', value: 3, from: 0 })
    room.receive(host.peer, botState(BOT_ID_BASE))
    send(guest.peer, { type: 'bot-traits', bot: BOT_ID_BASE, traits: { boldness: 1 } })
    expect(host.peer.last('bot-traits')).toBeUndefined()
    send(guest.peer, { type: 'eject', id: BOT_ID_BASE })
    expect(host.peer.last('leave')).toBeUndefined()
    send(host.peer, { type: 'bot-traits', bot: BOT_ID_BASE, traits: { boldness: 0.8 } })
    expect(guest.peer.last('bot-traits')?.traits).toEqual({ boldness: 0.8 })
    send(host.peer, { type: 'eject', id: BOT_ID_BASE })
    expect(guest.peer.last('leave')).toMatchObject({ id: BOT_ID_BASE })
    expect(guest.peer.last('param')).toMatchObject({ id: 'bots.count', value: 2 })
    room.disconnect(host.peer)
    send(guest.peer, { type: 'param', id: 'bots.count', value: 5 })
    expect(guest.peer.last('param')).toMatchObject({ value: 5, from: guest.id })
  })
  it('clamps to 0..1, drops unknown traits, and keeps them across a host change', () => {
    make('friends')
    const host = join('Host'), other = join('Other')
    room.receive(host.peer, botState(BOT_ID_BASE))
    send(other.peer, { type: 'bot-traits', bot: BOT_ID_BASE, traits: { boldness: 1 } })
    expect(host.peer.last('bot-traits')).toBeUndefined()
    send(host.peer, { type: 'bot-traits', bot: BOT_ID_BASE, traits: { boldness: 7, mischief: -2, evil: 1 } })
    expect(other.peer.last('bot-traits')).toEqual({ type: 'bot-traits', bot: BOT_ID_BASE, traits: { boldness: 1, mischief: 0 } })
    room.disconnect(host.peer); clock += 60_000
    const late = join('Late')
    expect(late.peer.last('welcome')?.botTraits).toEqual({ [BOT_ID_BASE]: { boldness: 1, mischief: 0 } })
    expect(room.snapshot().botTraits).toEqual({ [BOT_ID_BASE]: { boldness: 1, mischief: 0 } })
  })
  it('keeps the host truck build through join and swaps, clearing it on moderator changes', () => {
    make('friends')
    const host = join('Host'), guest = join('Guest')
    send(host.peer, { type: 'bot', id: BOT_ID_BASE, kind: 'cyber', vcfg: 3 })
    room.receive(host.peer, botState(BOT_ID_BASE))
    expect(roster(guest.peer, BOT_ID_BASE)).toMatchObject({ kind: 'cyber', vcfg: 3 })
    send(host.peer, { type: 'bot', id: BOT_ID_BASE, kind: 'cyber', vcfg: 1 })
    expect(guest.peer.last('profile')?.player.vcfg).toBe(1)
    send(host.peer, { type: 'bot-kind', bot: BOT_ID_BASE, kind: 'jet' })
    expect(guest.peer.last('profile')?.player.vcfg).toBeUndefined()
  })
  it('announces Cyber to guests through the ordinary bot profile even when they ignore overrides', () => {
    make('friends')
    const host = join('Host'), guest = join('Guest')
    send(host.peer, { type: 'bot', id: BOT_ID_BASE, kind: 'cyber' })
    room.receive(host.peer, botState(BOT_ID_BASE))
    expect(roster(guest.peer, BOT_ID_BASE)?.kind).toBe('cyber')
    send(host.peer, { type: 'bot-kind', bot: BOT_ID_BASE, kind: 'buggy' })
    send(guest.peer, { type: 'bot-kind', bot: BOT_ID_BASE, kind: 'cyber' })
    expect(roster(guest.peer, BOT_ID_BASE)?.kind).toBe('buggy')
    send(host.peer, { type: 'bot-kind', bot: BOT_ID_BASE, kind: 'cyber' })
    expect(guest.peer.last('profile')?.player).toMatchObject({ id: BOT_ID_BASE, kind: 'cyber' })
    expect(join('Late').peer.last('welcome')?.botKinds).toEqual({ [BOT_ID_BASE]: 'cyber' })
  })
  it('switches bot vehicle kind for the host only, rejects tank/invalid, and persists across host change', () => {
    make('public-alpine')
    const host = join('Host'), guest = join('Guest')
    room.receive(host.peer, botState(BOT_ID_BASE))
    send(guest.peer, { type: 'bot-kind', bot: BOT_ID_BASE, kind: 'jet' })
    expect(roster(guest.peer, BOT_ID_BASE)?.kind).toBe('buggy')
    expect(host.peer.last('bot-kind')).toBeUndefined()
    send(host.peer, { type: 'bot-kind', bot: BOT_ID_BASE, kind: 'tank' })
    expect(roster(guest.peer, BOT_ID_BASE)?.kind).toBe('buggy')
    send(host.peer, { type: 'bot-kind', bot: BOT_ID_BASE, kind: 'jet' })
    expect(guest.peer.last('bot-kind')).toEqual({ type: 'bot-kind', bot: BOT_ID_BASE, kind: 'jet' })
    expect(roster(guest.peer, BOT_ID_BASE)?.kind).toBe('jet')
    send(host.peer, { type: 'bot-kind', bot: BOT_ID_BASE, kind: 'hovercraft' })
    expect(roster(guest.peer, BOT_ID_BASE)?.kind).toBe('hovercraft')
    send(host.peer, { type: 'bot-kind', bot: BOT_ID_BASE, kind: 'buggy-syn3h' })
    expect(roster(guest.peer, BOT_ID_BASE)?.kind).toBe('buggy')
    send(host.peer, { type: 'bot-kind', bot: BOT_ID_BASE, kind: 'jet' })
    room.disconnect(host.peer); clock += 60_000
    const late = join('Late')
    expect(late.peer.last('welcome')?.botKinds).toEqual({ [BOT_ID_BASE]: 'jet' })
    expect(room.snapshot().botKinds).toEqual({ [BOT_ID_BASE]: 'jet' })
  })
  it('shifts bot vehicle, personality overrides, and nature down in lockstep when an earlier bot is ejected (#976)', () => {
    make('friends')
    const host = join('Host'), guest = join('Guest')
    const base0 = { boldness: 0.1, curiosity: 0.2, sociability: 0.3, mischief: 0.4, patience: 0.5 }
    const base1 = { boldness: 0.2, curiosity: 0.3, sociability: 0.4, mischief: 0.5, patience: 0.6 }
    const base2 = { boldness: 0.7, curiosity: 0.6, sociability: 0.5, mischief: 0.4, patience: 0.3 }
    const bases = [base0, base1, base2]
    for (const i of [0, 1, 2]) {
      send(host.peer, { type: 'bot', id: BOT_ID_BASE + i, kind: 'buggy', traits: bases[i] })
      room.receive(host.peer, botState(BOT_ID_BASE + i))
    }
    send(host.peer, { type: 'bot-kind', bot: BOT_ID_BASE + 1, kind: 'jet' })
    send(host.peer, { type: 'bot-traits', bot: BOT_ID_BASE + 1, traits: { boldness: 0.9 } })

    // Eject Bot 1 (slot 0): Bot 2 moves to slot 0 (BOT_ID_BASE), Bot 3 moves to slot 1 (BOT_ID_BASE + 1).
    const beforeEjectLen = guest.peer.json.length
    send(host.peer, { type: 'eject', id: BOT_ID_BASE })
    // Immediately on eject, no bogus profile broadcasts overwrite higher unshifted bot entries.
    expect(guest.peer.json.slice(beforeEjectLen).filter(m => m.type === 'profile')).toEqual([])

    // Host drops the vacated top slot and re-announces the two surviving bots at their shifted ids.
    send(host.peer, { type: 'bot-leave', bot: BOT_ID_BASE + 2 })
    send(host.peer, { type: 'bot', id: BOT_ID_BASE, kind: 'jet', traits: base1 })
    room.receive(host.peer, botState(BOT_ID_BASE))
    send(host.peer, { type: 'bot', id: BOT_ID_BASE + 1, kind: 'buggy', traits: base2 })
    room.receive(host.peer, botState(BOT_ID_BASE + 1))

    // Live guest roster agrees with host: slot 0 is the tuned jet, slot 1 is the untouched buggy.
    expect(roster(guest.peer, BOT_ID_BASE)?.kind).toBe('jet')
    expect(roster(guest.peer, BOT_ID_BASE)?.traits).toEqual({ ...base1, boldness: 0.9 })
    expect(roster(guest.peer, BOT_ID_BASE)?.nature).toEqual(base1)
    expect(roster(guest.peer, BOT_ID_BASE + 1)?.kind).toBe('buggy')
    expect(roster(guest.peer, BOT_ID_BASE + 1)?.traits).toEqual(base2)
    expect(roster(guest.peer, BOT_ID_BASE + 1)?.nature).toEqual(base2)
    expect(guest.peer.all('leave').some(m => m.id === BOT_ID_BASE + 2)).toBe(true)

    // Late joiner and persisted snapshot keep the shifted overrides on BOT_ID_BASE only.
    const late = join('Late')
    expect(late.peer.last('welcome')?.players.find(p => p.id === BOT_ID_BASE + 2)).toBeUndefined()
    expect(late.peer.last('welcome')?.botKinds).toEqual({ [BOT_ID_BASE]: 'jet' })
    expect(late.peer.last('welcome')?.botTraits).toEqual({ [BOT_ID_BASE]: { boldness: 0.9 } })
    expect(room.snapshot().botKinds).toEqual({ [BOT_ID_BASE]: 'jet' })
    expect(room.snapshot().botTraits).toEqual({ [BOT_ID_BASE]: { boldness: 0.9 } })

    // Across a host disconnect/handover the room keeps the shifted overrides on BOT_ID_BASE.
    room.disconnect(host.peer); clock += 60_000
    const afterHostChange = join('AfterHost')
    expect(afterHostChange.peer.last('welcome')?.botKinds).toEqual({ [BOT_ID_BASE]: 'jet' })
    expect(afterHostChange.peer.last('welcome')?.botTraits).toEqual({ [BOT_ID_BASE]: { boldness: 0.9 } })
  })
  it('ejecting slot 1 of 4 bots never stamps D onto C or clears D before sendBots syncs (#976)', () => {
    make('friends')
    const host = join('Host'), guest = join('Guest')
    const baseA = { boldness: 0.1, curiosity: 0.1, sociability: 0.1, mischief: 0.1, patience: 0.1 }
    const baseB = { boldness: 0.2, curiosity: 0.2, sociability: 0.2, mischief: 0.2, patience: 0.2 }
    const baseC = { boldness: 0.3, curiosity: 0.3, sociability: 0.3, mischief: 0.3, patience: 0.3 }
    const baseD = { boldness: 0.4, curiosity: 0.4, sociability: 0.4, mischief: 0.4, patience: 0.4 }
    const bases = [baseA, baseB, baseC, baseD]
    for (const i of [0, 1, 2, 3]) {
      send(host.peer, { type: 'bot', id: BOT_ID_BASE + i, kind: 'buggy', traits: bases[i] })
      room.receive(host.peer, botState(BOT_ID_BASE + i))
    }
    send(host.peer, { type: 'bot-kind', bot: BOT_ID_BASE + 2, kind: 'jet' })
    send(host.peer, { type: 'bot-traits', bot: BOT_ID_BASE + 2, traits: { boldness: 0.9 } })
    send(host.peer, { type: 'bot-kind', bot: BOT_ID_BASE + 3, kind: 'hovercraft' })
    send(host.peer, { type: 'bot-traits', bot: BOT_ID_BASE + 3, traits: { mischief: 0.2 } })

    // Eject B (slot 1): immediately after onEject, only B leaves; C (at +2) and D (at +3) stay intact.
    const mark = guest.peer.json.length
    send(host.peer, { type: 'eject', id: BOT_ID_BASE + 1 })
    const onEjectMsgs = guest.peer.json.slice(mark)
    expect(onEjectMsgs.filter(m => m.type === 'profile')).toEqual([])
    expect(onEjectMsgs.filter(m => m.type === 'leave').map(m => m.id)).toEqual([BOT_ID_BASE + 1])
    expect(roster(guest.peer, BOT_ID_BASE)).toMatchObject({ kind: 'buggy', traits: baseA, nature: baseA })
    expect(roster(guest.peer, BOT_ID_BASE + 2)).toMatchObject({ kind: 'jet', traits: { ...baseC, boldness: 0.9 }, nature: baseC })
    expect(roster(guest.peer, BOT_ID_BASE + 3)).toMatchObject({ kind: 'hovercraft', traits: { ...baseD, mischief: 0.2 }, nature: baseD })

    // Host sendBots() drops vacated tail slot +3 and re-announces shifted C (+1) and D (+2).
    const syncMark = guest.peer.json.length
    send(host.peer, { type: 'bot-leave', bot: BOT_ID_BASE + 3 })
    send(host.peer, { type: 'bot', id: BOT_ID_BASE + 1, kind: 'jet', traits: baseC })
    room.receive(host.peer, botState(BOT_ID_BASE + 1))
    send(host.peer, { type: 'bot', id: BOT_ID_BASE + 2, kind: 'hovercraft', traits: baseD })
    room.receive(host.peer, botState(BOT_ID_BASE + 2))

    const syncMsgs = guest.peer.json.slice(syncMark)
    expect(syncMsgs.filter(m => m.type === 'leave').map(m => m.id)).toEqual([BOT_ID_BASE + 3])
    const joins = syncMsgs.filter(m => m.type === 'join')
    expect(joins).toHaveLength(1)
    expect(joins[0].player).toMatchObject({ id: BOT_ID_BASE + 1, kind: 'jet', traits: { ...baseC, boldness: 0.9 }, nature: baseC })
    // D's update at +2 arrives as a single atomic profile with both D's kind and D's traits/nature.
    const profiles = syncMsgs.filter(m => m.type === 'profile')
    expect(profiles).toHaveLength(1)
    expect(profiles[0].player).toMatchObject({ id: BOT_ID_BASE + 2, kind: 'hovercraft', traits: { ...baseD, mischief: 0.2 }, nature: baseD })

    // Final roster, late joiner welcome, and snapshot agree on A (+0), C (+1), and D (+2).
    const late = join('Late4')
    const welcome = late.peer.last('welcome')!
    expect(roster(late.peer, BOT_ID_BASE)).toMatchObject({ kind: 'buggy', traits: baseA, nature: baseA })
    expect(roster(late.peer, BOT_ID_BASE + 1)).toMatchObject({ kind: 'jet', traits: { ...baseC, boldness: 0.9 }, nature: baseC })
    expect(roster(late.peer, BOT_ID_BASE + 2)).toMatchObject({ kind: 'hovercraft', traits: { ...baseD, mischief: 0.2 }, nature: baseD })
    expect(roster(late.peer, BOT_ID_BASE + 3)).toBeUndefined()
    expect(welcome.botKinds).toEqual({ [BOT_ID_BASE + 1]: 'jet', [BOT_ID_BASE + 2]: 'hovercraft' })
    expect(welcome.botTraits).toEqual({ [BOT_ID_BASE + 1]: { boldness: 0.9 }, [BOT_ID_BASE + 2]: { mischief: 0.2 } })
    expect(room.snapshot().botKinds).toEqual({ [BOT_ID_BASE + 1]: 'jet', [BOT_ID_BASE + 2]: 'hovercraft' })
    expect(room.snapshot().botTraits).toEqual({ [BOT_ID_BASE + 1]: { boldness: 0.9 }, [BOT_ID_BASE + 2]: { mischief: 0.2 } })
  })
  it('keeps the last bot\'s tuning when an earlier bot is ejected and the unused top slot leaves (#976)', () => {
    make('friends')
    const host = join('Host'), guest = join('Guest')
    for (const i of [0, 1, 2]) {
      send(host.peer, { type: 'bot', id: BOT_ID_BASE + i, kind: 'buggy' })
      room.receive(host.peer, botState(BOT_ID_BASE + i))
    }
    send(host.peer, { type: 'bot-kind', bot: BOT_ID_BASE + 2, kind: 'hovercraft' })
    send(host.peer, { type: 'bot-traits', bot: BOT_ID_BASE + 2, traits: { mischief: 0.1 } })

    send(host.peer, { type: 'eject', id: BOT_ID_BASE })
    send(host.peer, { type: 'bot-leave', bot: BOT_ID_BASE + 2 })
    send(host.peer, { type: 'bot', id: BOT_ID_BASE, kind: 'buggy' })
    room.receive(host.peer, botState(BOT_ID_BASE))
    send(host.peer, { type: 'bot', id: BOT_ID_BASE + 1, kind: 'hovercraft' })
    room.receive(host.peer, botState(BOT_ID_BASE + 1))

    expect(roster(guest.peer, BOT_ID_BASE)?.kind).toBe('buggy')
    expect(roster(guest.peer, BOT_ID_BASE + 1)?.kind).toBe('hovercraft')
    expect(roster(guest.peer, BOT_ID_BASE + 1)?.traits).toMatchObject({ mischief: 0.1 })
    const late = join('Late')
    expect(late.peer.last('welcome')?.botKinds).toEqual({ [BOT_ID_BASE + 1]: 'hovercraft' })
    expect(late.peer.last('welcome')?.botTraits).toEqual({ [BOT_ID_BASE + 1]: { mischief: 0.1 } })
    expect(room.snapshot().botKinds).toEqual({ [BOT_ID_BASE + 1]: 'hovercraft' })
    expect(room.snapshot().botTraits).toEqual({ [BOT_ID_BASE + 1]: { mischief: 0.1 } })
  })
})

describe('RoomDO banish storage', () => {
  it('deletes only the room snapshot when emptying, preserving banishes across DO eviction', async () => {
    const store = new Map<string, unknown>()
    const mkState = (sockets: unknown[]) => ({
      storage: {
        get: async (k: string) => store.get(k),
        put: async (k: string, v: unknown) => { store.set(k, v) },
        delete: async (k: string) => store.delete(k),
        deleteAll: async () => { store.clear() },
        setAlarm: async () => {},
      },
      waitUntil: () => {},
      acceptWebSocket: () => {},
      getWebSockets: () => sockets,
      ready: Promise.resolve(),
      blockConcurrencyWhile(fn: () => Promise<void>) {
        this.ready = fn()
        return this.ready
      },
    })
    const makeWs = () => {
      const sent: string[] = []
      let closed = 0
      return {
        sent,
        get closed() { return closed },
        att: { room: 'friends', at: 1000 } as unknown,
        send(d: string) { sent.push(d) },
        close(code?: number) { closed = code ?? 1000 },
        serializeAttachment(v: unknown) { this.att = v },
        deserializeAttachment() { return this.att },
      }
    }
    const env = { ROOMS: { idFromName: () => ({}), get: () => ({ fetch: async () => new Response(null, { status: 204 }) }) } }
    const host = makeWs(), guest = makeWs()
    const first = mkState([host, guest])
    const do1 = new RoomDO(first as never, env as never)
    await first.ready
    do1.webSocketMessage(host as never, JSON.stringify({ type: 'hello', v: PROTOCOL_VERSION, modes: 2, name: 'Host', params: {} }))
    do1.webSocketMessage(guest as never, JSON.stringify({ type: 'hello', v: PROTOCOL_VERSION, modes: 2, name: 'Guest', aid: 'e'.repeat(32), params: {} }))
    const guestId = (JSON.parse(guest.sent.find(s => s.includes('"welcome"'))!) as { id: number }).id
    do1.webSocketMessage(host as never, JSON.stringify({ type: 'eject', id: guestId, banish: 'permanent' }))
    expect(store.has('banishes')).toBe(true)
    do1.webSocketClose(host as never, 1000, '', true)
    expect(store.has('room')).toBe(false)
    expect(store.has('banishes')).toBe(true)

    const again = makeWs()
    const second = mkState([again])
    const do2 = new RoomDO(second as never, env as never)
    await second.ready
    do2.webSocketMessage(again as never, JSON.stringify({ type: 'hello', v: PROTOCOL_VERSION, modes: 2, name: 'Guest', aid: 'e'.repeat(32), params: {} }))
    expect(again.sent.some(s => s.includes('"ejected"'))).toBe(true)
    expect(again.closed).toBe(CLOSE_EJECTED)
  })
})
