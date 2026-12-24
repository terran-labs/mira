/**
 * The horn reaches the other players (#847), for as long as it is held and no longer (#1039).
 *
 * Bugs this guards against: a honk nobody else hears; a honk echoed back to the player who
 * sounded it (they would hear it twice); a horn left sounding for the others by a player who
 * dropped out, paused or lost a message; a scripted client turning one vehicle into a car alarm
 * for the whole room; and a number that is not a pitch reaching every
 * player's speakers.
 */
import { describe, expect, it, vi } from 'vitest'
import { HORN_RELAY_MS, Room, type Peer } from '../../server/room'
import { hornsPerMinute, hornSecondsPerMinute } from '../../src/audio/hornLimits'
import { cleanHornHz, cleanHornMs, encodeState, HORN_HOLD_MS, HORN_HZ_MAX, HORN_HZ_MIN, HORN_TOOT_MS, PROTOCOL_VERSION, type ServerMessage } from '../../shared/protocol'
import { NetClient } from '../../src/net/index'
import { emptyInputLike } from './helpers'

const HORNS_PER_MINUTE = hornsPerMinute.def.default as number, HORN_MS_PER_MINUTE = (hornSecondsPerMinute.def.default as number) * 1000

type Heard = Peer & { got: ServerMessage[] }
const peer = (): Heard => {
  const got: ServerMessage[] = []
  return { got, send(data) { if (typeof data === 'string') got.push(JSON.parse(data)) }, close() {} }
}
const hello = (name: string) => JSON.stringify({ type: 'hello', v: PROTOCOL_VERSION, modes: 2, name })
const state = (paused = false) =>
  encodeState({ id: 0, t: 1, p: [0, 0, 0], q: [0, 0, 0, 1], v: [0, 0, 0], w: [0, 0, 0], input: emptyInputLike(), paused })
const horn = (hz: unknown) => JSON.stringify({ type: 'horn', hz })
const press = JSON.stringify({ type: 'horn', hz: 392, hold: true })
const letGo = (ms: unknown) => JSON.stringify({ type: 'horn', end: ms })
type Horn = Extract<ServerMessage, { type: 'horn' }>
const horns = (p: Heard) => p.got.filter((m): m is Extract<Horn, { hz: number }> => m.type === 'horn' && 'hz' in m)
const ends = (p: Heard) => p.got.flatMap(m => m.type === 'horn' && 'end' in m ? [m.end] : [])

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

  it('passes on quick taps and nothing faster than fingers', () => {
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

describe('a horn held in a shared world', () => {
  /** Time passes with A still driving, in steps the room would see. */
  const drive = ({ r, clock, a }: ReturnType<typeof room>, ms: number) => {
    for (let left = ms; left > 0; left -= 100) { clock.now += Math.min(100, left); r.receive(a, state()) }
  }
  // Bug caught: the others hearing a fixed toot, or a horn that never ends (the owner, 24 December 2026).
  it('starts for the others when pressed and ends when let go, with how long it was held', () => {
    const at = room(), { r, a, b, c, id } = at
    r.receive(a, press)
    expect(horns(b)).toEqual([{ type: 'horn', from: id(a), hz: 392, hold: true }])
    drive(at, 3000)
    expect(ends(b)).toEqual([])
    r.receive(a, letGo(2950)); r.receive(a, letGo(2950))
    expect(ends(b)).toEqual([2950]); expect(ends(c)).toEqual([2950]); expect(ends(a)).toEqual([])
  })
  it('is ended by the room if it goes on too long, and a late release is then nothing', () => {
    const at = room(), { r, a, b } = at
    r.receive(a, press); drive(at, HORN_HOLD_MS + 500)
    expect(ends(b)).toEqual([HORN_HOLD_MS])
    r.receive(a, letGo(HORN_HOLD_MS + 500))
    expect(ends(b)).toHaveLength(1)
  })
  // Bug caught: each way a release can go missing, leaving the horn on for everyone else.
  it('is ended by the room when its player pauses, falls silent, drops, or is muted', () => {
    const cases: ((at: ReturnType<typeof room>) => void)[] = [
      ({ r, a }) => r.receive(a, state(true)),
      ({ r, clock, b }) => { clock.now += 2000; r.receive(b, state()) },
      ({ r, a }) => r.disconnect(a),
      ({ r, b, c, a, id }) => { void c; r.receive(a, state()); r.receive(a, JSON.stringify({ type: 'mute', id: id(b), muted: true })) },
    ]
    for (const [i, happens] of cases.entries()) {
      const at = room(), honker = i === 3 ? at.b : at.a, listener = at.c
      at.r.receive(honker, press); at.clock.now += 400; at.r.receive(honker, state())
      expect(ends(listener)).toEqual([])
      happens(at); at.r.receive(listener, state())
      expect(ends(listener)).toHaveLength(1)
    }
  })
  it('ends the last one before the next begins, if its release was lost', () => {
    const at = room(), { r, a, b } = at
    r.receive(a, press); drive(at, 1000); r.receive(a, press)
    expect(b.got.flatMap(m => m.type === 'horn' ? ['end' in m ? 'off' : 'on'] : [])).toEqual(['on', 'off', 'on'])
  })
  // Bug caught: one player leaning on the horn all day in a public world.
  it('gives one vehicle only so much horn a minute, however it is spent', () => {
    const at = room(), { r, a, b } = at
    for (let i = 0; i < 5; i++) { r.receive(a, press); drive(at, 9000); r.receive(a, letGo(9e9)); drive(at, 500) }
    expect(ends(b).reduce((sum, ms) => sum + ms, 0)).toBeLessThanOrEqual(HORN_MS_PER_MINUTE)
    expect(horns(b).length).toBe(ends(b).length)
    drive(at, 60_000); r.receive(a, press)
    expect(horns(b).length).toBe(ends(b).length + 1)
  })
  // Bug caught: a scripted client that holds for ten seconds, says it was nothing, and does it all minute.
  it('charges the minute what the others heard, whatever the player says it was', () => {
    const at = room(), { r, clock, a, b } = at
    let sounded = 0
    for (let i = 0; i < 8; i++) {
      const before = horns(b).length, began = clock.now
      r.receive(a, press)
      // To the release, or to the room ending it first.
      for (let held = 0; held < 9900 && ends(b).length < horns(b).length; held += 100) drive(at, 100)
      if (horns(b).length > before) sounded += clock.now - began
      r.receive(a, letGo(0)); drive(at, 200)
    }
    expect(sounded).toBeGreaterThan(HORN_MS_PER_MINUTE / 2)
    expect(sounded).toBeLessThanOrEqual(HORN_MS_PER_MINUTE + 500)
  })
  // Bug caught: the others hearing a tap half as long again as the player who tapped it.
  it('passes a tap on as short as it was', () => {
    const at = room(), { r, a, b } = at
    r.receive(a, press); drive(at, 100); r.receive(a, letGo(85))
    expect(ends(b)).toEqual([85])
  })
  it('takes a length that is not one as however long the room heard it', () => {
    const at = room(), { r, a, b } = at
    for (const bad of [null, 'long', {}]) { r.receive(a, press); drive(at, 700); r.receive(a, letGo(bad)); drive(at, 200) }
    expect(ends(b)).toEqual([700, 700, 700])
    expect(cleanHornMs(-5)).toBe(0); expect(cleanHornMs(9e9)).toBe(HORN_HOLD_MS); expect(cleanHornMs(NaN)).toBeNull()
  })
  // Bug caught: a listener left with a horn from somebody who is gone, or whom they just muted.
  it('is heard from the vehicle only while there is one to hear', () => {
    const down = vi.fn(), up = vi.fn(), muted = new Set<number>()
    const client = Object.assign(Object.create(NetClient.prototype, { connected: { value: true, writable: true } }), {
      id: 1, players: new Map(), chat: { muted }, ctx: { audio: { remoteHornDown: down, remoteHornUp: up } },
      remotes: new Map([[2, { vehicle: { object: { position: { x: 5, y: 0, z: 0 } } } }]]),
    })
    client.onMessage({ type: 'horn', from: 2, hz: 392, hold: true })
    expect(down).toHaveBeenCalledTimes(1)
    const at = down.mock.calls[0][1] as () => unknown
    expect(at()).toEqual({ x: 5, y: 0, z: 0 })
    muted.add(2); expect(at()).toBeUndefined(); muted.clear()
    client.connected = false; expect(at()).toBeUndefined(); client.connected = true
    client.remotes.clear(); expect(at()).toBeUndefined()
    client.onMessage({ type: 'horn', from: 2, end: 1500 })
    expect(up).toHaveBeenCalledWith(2, 1500)
    client.onMessage({ type: 'horn', from: 1, hz: 392, hold: true })
    expect(down).toHaveBeenCalledTimes(1)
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
    const client = Object.assign(Object.create(NetClient.prototype, { connected: { value: true, writable: true } }), {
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
