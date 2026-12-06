/**
 * Plasma Thunder's charge and aim on the wire (#294): what would break is another player's
 * funnel pointing somewhere the charging player is not aiming, a charge left hanging after it
 * ended, an older client or room choking on the new message, or a flood of them.
 */
import { beforeEach, describe, expect, it } from 'vitest'
import { type Peer, Room } from '../../server/room'
import { CHARGE_AIM_MAX, CHARGE_OFF, ChargeAimReporter, aimBits, cleanChargeAim, packChargeAim, unpackChargeAim } from '../../shared/chargeAim'
import { PROTOCOL_VERSION, STATE_BYTES, type ServerMessage, type WireState, decodeState, encodeState, parseJson } from '../../shared/protocol'

const degreesBetween = (a: readonly number[], b: readonly number[]) =>
  Math.acos(Math.max(-1, Math.min(1, a[0] * b[0] + a[1] * b[1] + a[2] * b[2]))) * 180 / Math.PI

describe('charge aim encoding', () => {
  it('brings any direction back to within a degree, and the charge to within a step', () => {
    let worst = 0
    for (let yaw = -180; yaw <= 180; yaw += 7) for (let pitch = -90; pitch <= 90; pitch += 5) {
      const y = yaw * Math.PI / 180, p = pitch * Math.PI / 180
      const d: [number, number, number] = [Math.sin(y) * Math.cos(p), Math.sin(p), -Math.cos(y) * Math.cos(p)]
      const out = unpackChargeAim(packChargeAim(0.5, d))!
      expect(Math.hypot(...out.d)).toBeCloseTo(1, 6)
      worst = Math.max(worst, degreesBetween(d, out.d))
    }
    expect(worst).toBeLessThan(1)
    for (const charge of [0, 0.01, 0.35, 0.75, 1]) expect(unpackChargeAim(packChargeAim(charge, [0, 0, -1]))!.charge).toBeCloseTo(charge, 1)
  })

  it('reads a direction of any length, and straight ahead for one with none', () => {
    expect(packChargeAim(1, [0, 0, -40])).toBe(packChargeAim(1, [0, 0, -1]))
    for (const bad of [[0, 0, 0], [NaN, 0, 1], [Infinity, 0, 0]] as const) {
      const out = unpackChargeAim(packChargeAim(0.4, bad))!
      expect(degreesBetween(out.d, [0, 0, -1])).toBeLessThan(1)
    }
    expect(unpackChargeAim(packChargeAim(NaN, [1, 0, 0]))!.charge).toBe(0)
  })

  it('stays in range, and takes nothing off the wire but an integer in range', () => {
    for (const d of [[1, 0, 0], [0, 1, 0], [0, -1, 0], [-1e-9, 0, -1], [0, 0, 1]] as const) {
      const packed = packChargeAim(1, d)
      expect(Number.isInteger(packed)).toBe(true)
      expect(packed).toBeGreaterThanOrEqual(0)
      expect(packed).toBeLessThanOrEqual(CHARGE_AIM_MAX)
      expect(cleanChargeAim(packed)).toBe(packed)
    }
    expect(cleanChargeAim(CHARGE_OFF)).toBe(CHARGE_OFF)
    for (const bad of [1.5, -2, CHARGE_AIM_MAX + 1, NaN, Infinity, '12', null, undefined, {}, [3]]) expect(cleanChargeAim(bad)).toBeNull()
    expect(unpackChargeAim(CHARGE_OFF)).toBeNull()
    expect(unpackChargeAim(CHARGE_AIM_MAX + 1)).toBeNull()
  })

  it('leaves the vehicle state record as older clients expect it', () => {
    // Older clients drop any state record that is not exactly this long: the aim must not ride in it.
    expect(STATE_BYTES).toBe(68)
    const state: WireState = { id: 0, t: 1, p: [1, 2, 3], q: [0, 0, 0, 1], v: [0, 0, 0], w: [0, 0, 0], input: { x: 0, y: 0, z: 0, w: 0, brakes: false, special: false, fire: true } }
    expect(encodeState(state).byteLength).toBe(STATE_BYTES)
    expect(decodeState(encodeState(state))!.input.fire).toBe(true)
    // And the new message is an ordinary small control message.
    const text = JSON.stringify({ type: 'charge', c: packChargeAim(1, [0.3, 0.4, -0.8]) })
    expect(text.length).toBeLessThan(40)
    expect(parseJson(text)).toEqual(JSON.parse(text))
  })
})

describe('when a charger speaks', () => {
  it('says nothing with no charge, speaks at once when one starts and once when it ends', () => {
    const r = new ChargeAimReporter()
    expect(r.step(0, -1, [0, 0, -1])).toBeNull()
    const first = r.step(1, 0, [0, 0, -1])
    expect(first).toBe(packChargeAim(0, [0, 0, -1]))
    expect(r.step(1.02, 0.1, [0, 0, -1])).toBeNull()
    expect(r.step(1.4, -1, [0, 0, -1])).toBe(CHARGE_OFF)
    expect(r.step(1.5, -1, [0, 0, -1])).toBeNull()
  })

  it('repeats a turned aim no faster than its pace, and a steady one only to stay heard', () => {
    const r = new ChargeAimReporter(0.15, 0.75)
    const sent: number[] = []
    // Three seconds charging at 60 frames a second, the aim sweeping the whole time.
    for (let f = 0; f <= 180; f++) {
      const t = f / 60, c = r.step(t, Math.min(1, t / 2), [Math.sin(t), 0.2, -Math.cos(t)])
      if (c !== null) sent.push(t)
    }
    expect(sent.length).toBeGreaterThan(10)
    expect(sent.length).toBeLessThanOrEqual(21)
    for (let i = 1; i < sent.length; i++) expect(sent[i] - sent[i - 1]).toBeGreaterThan(0.14)
    // Steady: the charge rises but the aim does not move.
    const steady = new ChargeAimReporter(0.15, 0.75)
    let count = 0
    for (let f = 0; f <= 180; f++) if (steady.step(f / 60, Math.min(1, f / 120), [0, 0, -1]) !== null) count++
    expect(count).toBeGreaterThanOrEqual(4)
    expect(count).toBeLessThanOrEqual(5)
  })

  it('tells two aims apart only when a receiver could', () => {
    expect(aimBits(packChargeAim(0.2, [0, 0, -1]))).toBe(aimBits(packChargeAim(0.9, [0, 0, -1])))
    expect(aimBits(packChargeAim(0.2, [0, 0, -1]))).not.toBe(aimBits(packChargeAim(0.2, [0.1, 0, -1])))
    expect(aimBits(CHARGE_OFF)).toBe(-1)
  })
})

class FakePeer implements Peer {
  json: ServerMessage[] = []
  send(data: string | Uint8Array): void { if (typeof data === 'string') this.json.push(JSON.parse(data)) }
  close(): void {}
  all<T extends ServerMessage['type']>(type: T): Extract<ServerMessage, { type: T }>[] {
    return this.json.filter((m) => m.type === type) as never
  }
}

let clock = 0
let room: Room
function join(name: string, params: Record<string, number | boolean> = {}) {
  const peer = new FakePeer()
  room.connect(peer)
  room.receive(peer, JSON.stringify({ type: 'hello', v: PROTOCOL_VERSION, modes: 2, name, params }))
  return { peer, id: peer.all('welcome')[0]!.id }
}
function state(p: [number, number, number]): Uint8Array {
  return encodeState({ id: 0, t: clock / 1000, p, q: [0, 0, 0, 1], v: [0, 0, 0], w: [0, 0, 0], input: { x: 0, y: 0, z: 0, w: 0, brakes: false, special: false, fire: false } })
}
const send = (peer: Peer, msg: object) => room.receive(peer, JSON.stringify(msg))

describe('charge aim in the room', () => {
  beforeEach(() => { clock = 100_000; room = new Room('test', { now: () => clock }) })

  it('says in its welcome that it relays them, and relays one to everyone but its sender', () => {
    const a = join('A', { 'bigRed.allowed': true })
    const b = join('B')
    const c = join('C')
    expect(a.peer.all('welcome')[0]!.chargeAim).toBe(true)
    room.receive(a.peer, state([0, 0, 0]))
    const aim = packChargeAim(0.3, [0.5, 0.5, -0.7])
    send(a.peer, { type: 'charge', c: aim })
    for (const other of [b, c]) expect(other.peer.all('charge')).toEqual([{ type: 'charge', from: a.id, c: aim }])
    expect(a.peer.all('charge')).toHaveLength(0)
    // What arrives points where the sender aimed.
    const heard = unpackChargeAim(b.peer.all('charge')[0]!.c)!
    expect(degreesBetween(heard.d, [0.5 / Math.hypot(0.5, 0.5, 0.7), 0.5 / Math.hypot(0.5, 0.5, 0.7), -0.7 / Math.hypot(0.5, 0.5, 0.7)])).toBeLessThan(1)
  })

  it('passes on the end of a charge once, and no end for a charge it never relayed', () => {
    const a = join('A', { 'bigRed.allowed': true })
    const b = join('B')
    room.receive(a.peer, state([0, 0, 0]))
    send(a.peer, { type: 'charge', c: CHARGE_OFF })
    expect(b.peer.all('charge')).toHaveLength(0)
    send(a.peer, { type: 'charge', c: packChargeAim(0, [0, 0, -1]) })
    send(a.peer, { type: 'charge', c: CHARGE_OFF })
    send(a.peer, { type: 'charge', c: CHARGE_OFF })
    expect(b.peer.all('charge').map(m => m.c)).toEqual([packChargeAim(0, [0, 0, -1]), CHARGE_OFF])
  })

  it('refuses one with Plasma Thunder off, from a vehicle that has not reported, or that is not a packed aim', () => {
    const off = join('Off', { 'bigRed.allowed': false })
    const b = join('B')
    room.receive(off.peer, state([0, 0, 0]))
    send(off.peer, { type: 'charge', c: packChargeAim(0.5, [0, 0, -1]) })
    expect(b.peer.all('charge')).toHaveLength(0)

    room = new Room('test-2', { now: () => clock })
    const a = join('A', { 'bigRed.allowed': true })
    const c = join('C')
    send(a.peer, { type: 'charge', c: packChargeAim(0.5, [0, 0, -1]) })
    expect(c.peer.all('charge')).toHaveLength(0)
    room.receive(a.peer, state([0, 0, 0]))
    for (const bad of [1.5, -7, CHARGE_AIM_MAX + 1, '5', null, [1], { c: 1 }]) send(a.peer, { type: 'charge', c: bad })
    send(a.peer, { type: 'charge' })
    expect(c.peer.all('charge')).toHaveLength(0)
  })

  it('relays a turning aim no faster than a charger paces itself', () => {
    const a = join('A', { 'bigRed.allowed': true })
    const b = join('B')
    room.receive(a.peer, state([0, 0, 0]))
    // A sender ignoring its own pace: one message every 25 ms for most of a second.
    for (let i = 0; i < 36; i++) {
      send(a.peer, { type: 'charge', c: packChargeAim(i / 36, [Math.sin(i / 10), 0, -Math.cos(i / 10)]) })
      clock += 25
    }
    const relayed = b.peer.all('charge').length
    expect(relayed).toBeGreaterThan(5)
    expect(relayed).toBeLessThanOrEqual(12)
  })
})
