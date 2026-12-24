/**
 * The horn reaches the other players (#847).
 *
 * Bugs this guards against: a honk nobody else hears; a honk echoed back to the player who
 * sounded it (they would hear it twice); a held key or a scripted client turning one vehicle
 * into a car alarm for the whole room; and a number that is not a pitch reaching every
 * player's speakers.
 */
import { describe, expect, it, vi } from 'vitest'
import { HORN_RELAY_MS, HORNS_PER_MINUTE, Room, type Peer } from '../../server/room'
import { cleanHornHz, encodeState, HORN_HZ_MAX, HORN_HZ_MIN, PROTOCOL_VERSION, type ServerMessage } from '../../shared/protocol'
import { NetClient } from '../../src/net/index'
import { emptyInputLike } from './helpers'

type Heard = Peer & { got: ServerMessage[] }
const peer = (): Heard => {
  const got: ServerMessage[] = []
  return { got, send(data) { if (typeof data === 'string') got.push(JSON.parse(data)) }, close() {} }
}
const hello = (name: string) => JSON.stringify({ type: 'hello', v: PROTOCOL_VERSION, modes: 2, name })
const state = (paused = false) =>
  encodeState({ id: 0, t: 1, p: [0, 0, 0], q: [0, 0, 0, 1], v: [0, 0, 0], w: [0, 0, 0], input: emptyInputLike(), paused })
const horn = (hz: unknown) => JSON.stringify({ type: 'horn', hz })
const horns = (p: Heard) => p.got.filter((m): m is Extract<ServerMessage, { type: 'horn' }> => m.type === 'horn')

function room() {
  const clock = { now: 1_000_000 }
  const r = new Room('horn', { now: () => clock.now })
  const a = peer(), b = peer(), c = peer()
  for (const [p, name] of [[a, 'A'], [b, 'B'], [c, 'C']] as const) { r.connect(p); r.receive(p, hello(name)); r.receive(p, state()) }
  const id = (p: Heard) => (p.got.find(m => m.type === 'welcome') as Extract<ServerMessage, { type: 'welcome' }>).id
  return { r, clock, a, b, c, id }
}

describe('a horn in a shared world', () => {
  it('is heard by everyone else, from the player who sounded it, and not by that player', () => {
    const { r, a, b, c, id } = room()
    r.receive(a, horn(392))
    expect(horns(b)).toEqual([{ type: 'horn', from: id(a), hz: 392 }])
    expect(horns(c)).toEqual([{ type: 'horn', from: id(a), hz: 392 }])
    expect(horns(a)).toEqual([])
  })

  it('tells a joining client that this room relays horns', () => {
    const { a } = room()
    expect(a.got.find(m => m.type === 'welcome')).toMatchObject({ horn: true })
  })

  it('passes on the game\'s own pace and nothing faster', () => {
    const { r, clock, a, b } = room()
    r.receive(a, horn(392))
    clock.now += HORN_RELAY_MS - 1
    r.receive(a, state()); r.receive(a, horn(392))
    expect(horns(b)).toHaveLength(1)
    clock.now += 1
    r.receive(a, horn(392))
    expect(horns(b)).toHaveLength(2)
  })

  it('stops one vehicle honking all minute, then lets it honk again', () => {
    const { r, clock, a, b } = room()
    for (let i = 0; i < HORNS_PER_MINUTE * 3; i++) { r.receive(a, state()); r.receive(a, horn(392)); clock.now += HORN_RELAY_MS }
    expect(horns(b)).toHaveLength(HORNS_PER_MINUTE)
    clock.now += 60_000
    r.receive(a, state()); r.receive(a, horn(392))
    expect(horns(b)).toHaveLength(HORNS_PER_MINUTE + 1)
  })

  it('drops what is not a pitch and holds a pitch to the range', () => {
    const { r, clock, a, b } = room()
    for (const bad of [null, 'loud', Number.NaN, {}, [440]]) { r.receive(a, horn(bad)); clock.now += HORN_RELAY_MS }
    r.receive(a, '{"type":"horn","hz":1e999}'); clock.now += HORN_RELAY_MS
    r.receive(a, '{"type":"horn"}'); clock.now += HORN_RELAY_MS
    r.receive(a, state())
    expect(horns(b)).toEqual([])
    r.receive(a, horn(5)); clock.now += HORN_RELAY_MS; r.receive(a, state())
    r.receive(a, horn(90_000))
    expect(horns(b).map(m => m.hz)).toEqual([HORN_HZ_MIN, HORN_HZ_MAX])
  })

  it('is not passed on from a paused vehicle or one that has stopped reporting', () => {
    const { r, clock, a, b } = room()
    r.receive(a, state(true)); r.receive(a, horn(392))
    expect(horns(b)).toEqual([])
    r.receive(a, state()); clock.now += 5_000
    r.receive(a, horn(392))
    expect(horns(b)).toEqual([])
  })
})

/** Bug caught: a player you silenced, or the host silenced, still has the horn to bother you with. */
describe('a muted player\'s horn', () => {
  it('is not passed on while the host has them muted, and is again once unmuted', () => {
    const { r, clock, a, b, c, id } = room()
    r.receive(a, JSON.stringify({ type: 'mute', id: id(b), muted: true }))
    r.receive(b, horn(392))
    expect(horns(a)).toEqual([])
    expect(horns(c)).toEqual([])
    r.receive(a, JSON.stringify({ type: 'mute', id: id(b), muted: false }))
    clock.now += HORN_RELAY_MS
    r.receive(b, state()); r.receive(b, horn(392))
    expect(horns(a)).toHaveLength(1)
  })

  it('is not played to a player who muted them, and is to one who did not', () => {
    const remoteHorn = vi.fn(), muted = new Set<number>()
    const client = Object.assign(Object.create(NetClient.prototype), {
      id: 1, players: new Map(), chat: { muted }, ctx: { audio: { remoteHorn } },
      remotes: new Map([[2, { vehicle: { object: { position: { x: 5, y: 0, z: 0 } } } }]]),
    }) as { onMessage(msg: unknown): void }
    client.onMessage({ type: 'horn', from: 2, hz: 392 })
    expect(remoteHorn).toHaveBeenCalledTimes(1)
    muted.add(2)
    client.onMessage({ type: 'horn', from: 2, hz: 392 })
    expect(remoteHorn).toHaveBeenCalledTimes(1)
  })
})

describe('a pitch off the wire', () => {
  it('is a finite number in range, or nothing', () => {
    expect(cleanHornHz(392)).toBe(392)
    expect(cleanHornHz(261.63)).toBe(261.6)
    expect(cleanHornHz(-1)).toBe(HORN_HZ_MIN)
    expect(cleanHornHz(Infinity)).toBeNull()
    expect(cleanHornHz('392')).toBeNull()
  })
})
