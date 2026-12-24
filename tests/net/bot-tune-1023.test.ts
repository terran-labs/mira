/**
 * Bots' horn tunes in a shared world (#1023).
 *
 * Bugs this guards against: a guest, or a scripted client, setting everyone's bots honking; a
 * room full of overlapping tunes; a tune only the host hears; and a bot you silenced still
 * playing to you.
 */
import { describe, expect, it, vi } from 'vitest'
import { Room, type Peer } from '../../server/room'
import { decodeHornTune, encodeHornTune, TUNE_BAND_MAX, TUNE_ROOM_GAP, TUNE_WINDOW } from '../../shared/botTune'
import { BOT_ID_BASE, encodeState, PROTOCOL_VERSION, type ServerMessage } from '../../shared/protocol'
import { NetClient } from '../../src/net/index'
import { emptyInputLike } from './helpers'

type Heard = Peer & { got: ServerMessage[] }
const peer = (): Heard => {
  const got: ServerMessage[] = []
  return { got, send(data) { if (typeof data === 'string') got.push(JSON.parse(data)) }, close() {} }
}
const B1 = BOT_ID_BASE, B2 = BOT_ID_BASE + 1
const state = (id = 0) => encodeState({ id, bot: id !== 0, t: 1, p: [0, 0, 0], q: [0, 0, 0, 1], v: [0, 0, 0], w: [0, 0, 0], input: emptyInputLike(), paused: false })
const tunes = (p: Heard) => p.got.filter((m): m is Extract<ServerMessage, { type: 'tune' }> => m.type === 'tune').map(m => m.e)

function room() {
  const clock = { now: 1_000_000 }
  const r = new Room('tunes', { now: () => clock.now })
  const host = peer(), guest = peer()
  for (const [p, name] of [[host, 'Host'], [guest, 'Guest']] as const) {
    r.connect(p); r.receive(p, JSON.stringify({ type: 'hello', v: PROTOCOL_VERSION, modes: 2, name })); r.receive(p, state())
  }
  const report = () => { for (const p of [host, guest]) r.receive(p, state()); r.receive(host, state(B1)); r.receive(host, state(B2)) }
  report()
  /** Time passes with everyone still driving. */
  const pass = (seconds: number) => { for (let i = 0; i < seconds; i++) { clock.now += 1000; report() } }
  const ask = (p: Heard, e: unknown) => r.receive(p, JSON.stringify({ type: 'tune', e }))
  return { r, pass, host, guest, ask, soon: () => clock.now / 1000 + 0.5 }
}

describe('a bot tune in a shared world', () => {
  it('reaches everyone, the host included, exactly once', () => {
    const { host, guest, ask, soon } = room()
    expect(host.got.find(m => m.type === 'welcome')).toMatchObject({ tunes: true })
    const e = [2, soon(), B1, B2]
    ask(host, e)
    expect(tunes(host)).toEqual([e]); expect(tunes(guest)).toEqual([e])
  })

  it('is the host\'s to start, with bots that are here, at about now', () => {
    const { host, guest, ask, soon } = room()
    ask(guest, [2, soon(), B1])
    ask(host, [2, soon(), B1, BOT_ID_BASE + 9])
    ask(host, [2, soon(), 1])
    ask(host, [2, soon() + TUNE_WINDOW + 1, B1])
    ask(host, 'loud')
    expect(tunes(host)).toEqual([]); expect(tunes(guest)).toEqual([])
  })

  it('never overlaps another', () => {
    const { pass, host, guest, ask, soon } = room()
    ask(host, [1, soon(), B1]); ask(host, [2, soon(), B2])
    pass(TUNE_ROOM_GAP - 1)
    ask(host, [2, soon(), B2])
    expect(tunes(guest)).toHaveLength(1)
    pass(1)
    ask(host, [2, soon(), B2])
    expect(tunes(guest)).toHaveLength(2)
  })

  it('leaves out a bot the host has muted', () => {
    const { r, host, guest, ask, soon } = room()
    r.receive(host, JSON.stringify({ type: 'mute', id: B1, muted: true }))
    const start = soon()
    ask(host, [1, start, B1, B2])
    expect(tunes(guest)).toEqual([[1, start, B2]])
  })

  it('comes off the wire whole or not at all', () => {
    const e = { tune: 3, start: 12.5, band: [B1, B2] }
    expect(decodeHornTune(encodeHornTune(e))).toEqual(e)
    const many = Array.from({ length: TUNE_BAND_MAX + 1 }, (_, i) => BOT_ID_BASE + i)
    for (const bad of [null, [], [1, 2], [-1, 2, B1], [1.5, 2, B1], [1, null, B1], [1, 2, B1, B1], [1, 2, 7], [1, 2, ...many]]) expect(decodeHornTune(bad)).toBeNull()
  })
})

describe('a bot tune on a client', () => {
  const client = (muted = new Set<number>()) => {
    const hornTune = vi.fn()
    const net = Object.assign(Object.create(NetClient.prototype), {
      id: 1, conn: { state: 'closed' }, chat: { muted }, clock: { now: () => 100 }, ctx: { audio: { hornTune } }, arrivals: undefined,
      remotes: new Map([[B1, { vehicle: { object: { position: { x: 5, y: 0, z: 0 } } } }]]),
    }) as { onMessage(msg: unknown): void }
    return { net, hornTune }
  }
  it('plays from where each bot is, and a bot you muted, or that has gone, is silent', () => {
    const muted = new Set<number>(), { net, hornTune } = client(muted)
    net.onMessage({ type: 'tune', e: [2, 100.5, B1, B2] })
    const [tune, players, wait] = hornTune.mock.calls[0]
    expect(tune).toBe(2); expect(wait).toBeCloseTo(0.5)
    expect(players.map((p: () => unknown) => p())).toEqual([{ x: 5, y: 0, z: 0 }, undefined])
    muted.add(B1)
    expect(players[0]()).toBeUndefined()
  })
  it('does not play one that is already over', () => {
    const { net, hornTune } = client()
    net.onMessage({ type: 'tune', e: [2, 60, B1] })
    expect(hornTune).not.toHaveBeenCalled()
  })
})
