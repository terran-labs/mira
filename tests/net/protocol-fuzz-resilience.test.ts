import { describe, expect, it } from 'vitest'
import { Room, type Peer } from '../../server/room'
import { decodeState, encodeState, PROTOCOL_VERSION, STATE_BYTES, type ServerMessage, type WireState } from '../../shared/protocol'

const baseState: WireState = {
  id: 0,
  t: 1731600000.5,
  p: [12, 4, -8],
  q: [0, 0, 0, 1],
  v: [5, 0, -10],
  w: [0, 0.2, 0],
  input: { x: 0, y: 0, z: 0, w: 0, brakes: false, special: false, fire: false },
}

class FakePeer implements Peer {
  readonly texts: ServerMessage[] = []
  readonly binaries: Uint8Array[] = []
  closed: { code?: number; reason?: string } | null = null
  send(data: string | Uint8Array): void {
    if (typeof data === 'string') this.texts.push(JSON.parse(data) as ServerMessage)
    else this.binaries.push(new Uint8Array(data))
  }
  close(code?: number, reason?: string): void {
    this.closed = { code, reason }
  }
}

describe('protocol binary state hardening', () => {
  it('rejects degenerate quaternions, extreme Float32 coordinates/velocities, and extreme timestamps', () => {
    expect(decodeState(encodeState({ ...baseState, q: [0, 0, 0, 0] }))).toBeNull()
    expect(decodeState(encodeState({ ...baseState, q: [1e-40, 1e-40, 1e-40, 1e-40] }))).toBeNull()
    expect(decodeState(encodeState({ ...baseState, q: [1e38, 1e38, 1e38, 1e38] }))).toBeNull()
    expect(decodeState(encodeState({ ...baseState, q: [3, 0, 0, 0] }))).toBeNull()
    expect(decodeState(encodeState({ ...baseState, p: [1e38, 0, 0] }))).toBeNull()
    expect(decodeState(encodeState({ ...baseState, p: [0, -1e38, 0] }))).toBeNull()
    expect(decodeState(encodeState({ ...baseState, v: [1e38, 0, 0] }))).toBeNull()
    expect(decodeState(encodeState({ ...baseState, w: [0, 1e38, 0] }))).toBeNull()
    expect(decodeState(encodeState({ ...baseState, t: 1e308 }))).toBeNull()
    expect(decodeState(encodeState({ ...baseState, t: -1e308 }))).toBeNull()
  })

  it('normalizes slightly unnormalized valid quaternions to unit length', () => {
    const decoded = decodeState(encodeState({ ...baseState, q: [0, 0, 0, 1.5] }))!
    expect(decoded).not.toBeNull()
    expect(Math.hypot(...decoded.q)).toBeCloseTo(1, 5)
    expect(decoded.q[3]).toBeCloseTo(1, 5)
  })

  it('rejects truncated, oversize, and unknown-opcode binary frames across 0..255', () => {
    expect(decodeState(new Uint8Array(0))).toBeNull()
    expect(decodeState(new Uint8Array(1))).toBeNull()
    expect(decodeState(new Uint8Array(3))).toBeNull()
    expect(decodeState(new Uint8Array(STATE_BYTES - 1))).toBeNull()
    expect(decodeState(new Uint8Array(STATE_BYTES + 1))).toBeNull()
    for (let op = 0; op < 256; op++) {
      if (op === 1 || op === 2) continue
      const buf = encodeState(baseState)
      buf[0] = op
      expect(decodeState(buf)).toBeNull()
    }
  })
})

describe('room hostile fuzz and prototype-pollution resilience', () => {
  it('blocks __proto__, constructor, and prototype param IDs from storage, broadcast, and welcome replay', () => {
    let clock = 10_000
    const room = new Room('fuzz-proto', { now: () => clock })
    const attacker = new FakePeer()
    room.connect(attacker)
    room.receive(attacker, JSON.stringify({
      type: 'hello',
      v: PROTOCOL_VERSION,
      name: 'Attacker',
      params: JSON.parse('{"__proto__":1,"constructor":2,"prototype":3}'),
    }))
    room.receive(attacker, '{"__proto__":{"polluted":true},"type":"param","id":"__proto__","value":1}')
    room.receive(attacker, '{"type":"param","id":"constructor","value":2}')
    room.receive(attacker, '{"type":"param","id":"prototype","value":3}')

    const observer = new FakePeer()
    room.connect(observer)
    room.receive(observer, JSON.stringify({ type: 'hello', v: PROTOCOL_VERSION, name: 'Observer' }))
    const welcome = observer.texts.find((m): m is Extract<ServerMessage, { type: 'welcome' }> => m.type === 'welcome')!
    expect(welcome).toBeDefined()
    expect(Object.prototype.hasOwnProperty.call(welcome.params, '__proto__')).toBe(false)
    expect(Object.prototype.hasOwnProperty.call(welcome.params, 'constructor')).toBe(false)
    expect(Object.prototype.hasOwnProperty.call(welcome.params, 'prototype')).toBe(false)
    expect(({} as { polluted?: unknown }).polluted).toBeUndefined()
  })

  it('drops hostile zero-quat, 1e38, and 1e308 binary states without relaying them to honest peers', () => {
    let clock = 10_000
    const room = new Room('fuzz-bin', { now: () => clock })
    const honest = new FakePeer()
    const attacker = new FakePeer()
    room.connect(honest)
    room.receive(honest, JSON.stringify({ type: 'hello', v: PROTOCOL_VERSION, name: 'Honest' }))
    room.connect(attacker)
    room.receive(attacker, JSON.stringify({ type: 'hello', v: PROTOCOL_VERSION, name: 'Attacker' }))
    honest.binaries.length = 0

    for (const bad of [
      encodeState({ ...baseState, t: clock / 1000, q: [0, 0, 0, 0] }),
      encodeState({ ...baseState, t: clock / 1000, p: [1e38, 1e38, 1e38], q: [1e38, 1e38, 1e38, 1e38], v: [1e38, 1e38, 1e38] }),
      encodeState({ ...baseState, t: 1e308 }),
    ]) {
      room.receive(attacker, bad)
    }
    expect(honest.binaries).toHaveLength(0)

    // Subsequent valid state from attacker still relays normally.
    room.receive(attacker, encodeState({ ...baseState, t: clock / 1000 }))
    expect(honest.binaries).toHaveLength(1)
    const relayed = decodeState(honest.binaries[0])!
    expect(relayed).not.toBeNull()
    expect(Math.hypot(...relayed.q)).toBeCloseTo(1, 5)
  })
})
