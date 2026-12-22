/**
 * Blocking regression tests for connected-room World Reset payload size:
 * with 300+ registered world parameters, sending all world defaults in a `reset` frame
 * exceeded MAX_JSON_BYTES (8192) (~9,940 chars) and clients dropped the message on the floor,
 * leaving modified sliders (such as world.gravity) un-reset.
 */
import { describe, expect, it } from 'vitest'
import { defineParam, params, worldGravity } from '../../shared/params'
import { MAX_JSON_BYTES, PROTOCOL_VERSION, parseJson, type ClientMessage, type ServerMessage } from '../../shared/protocol'
import { Room, type Peer } from '../../server/room'
import { applyRoomWorld } from '../../src/net/params'

// Ensure the registry has enough world parameters that a full unfiltered snapshot exceeds MAX_JSON_BYTES.
const PAD_PARAMS = Array.from({ length: 280 }, (_, i) =>
  defineParam({
    id: `test.resetPadParamLongName_${String(i).padStart(3, '0')}`,
    label: `Reset pad ${i}`,
    group: 'World',
    scope: 'world',
    default: 0.5,
    min: 0,
    max: 10,
    step: 0.1,
  }),
)

class RecordingPeer implements Peer {
  readonly raw: string[] = []
  send(data: string | Uint8Array): void {
    if (typeof data === 'string') this.raw.push(data)
  }
  close(): void {}
}

describe('connected-room world reset payload stays within MAX_JSON_BYTES', () => {
  it('delivers host reset cleanly under MAX_JSON_BYTES and restores modified world.gravity via applyRoomWorld', () => {
    const room = new Room('public-alpine')
    const host = new RecordingPeer()
    room.connect(host)
    room.receive(host, JSON.stringify({
      type: 'hello', v: PROTOCOL_VERSION, name: 'Host', kind: 'buggy',
      largeWelcome: true, sparseWorld: true, alpineRelief4: true,
    } satisfies ClientMessage))

    // Verify full unfiltered snapshot really would exceed MAX_JSON_BYTES (reproducing the 9,940-char bug).
    expect(JSON.stringify(room.snapshot().params).length).toBeGreaterThan(MAX_JSON_BYTES)

    // Modify world.gravity locally and on the room.
    params.set(worldGravity.def.id, 7.5, 'local')
    room.receive(host, JSON.stringify({ type: 'param', id: worldGravity.def.id, value: 7.5 } satisfies ClientMessage))

    const startIdx = host.raw.length
    room.receive(host, JSON.stringify({ type: 'reset' } satisfies ClientMessage))
    const frames = host.raw.slice(startIdx)
    expect(frames.length).toBeGreaterThan(0)

    const oversized: number[] = []
    const parsed: ServerMessage[] = []
    for (const raw of frames) {
      expect(raw.length).toBeLessThanOrEqual(MAX_JSON_BYTES)
      const msg = parseJson<ServerMessage>(raw, 'welcome', len => oversized.push(len))
      expect(msg).not.toBeNull()
      if (msg) parsed.push(msg)
    }
    expect(oversized).toEqual([])

    const reset = parsed.find((m): m is Extract<ServerMessage, { type: 'reset' }> => m.type === 'reset')
    expect(reset).toBeDefined()
    applyRoomWorld(reset!.params)
    for (const m of parsed) if (m.type === 'param') params.set(m.id, m.value, 'remote')

    expect(worldGravity.value).toBe(worldGravity.def.default)
  })

  it('falls back cleanly under MAX_JSON_BYTES even when 250+ sliders were edited before reset', () => {
    const room = new Room('heavy-custom-room')
    const host = new RecordingPeer()
    const edited: Record<string, number> = {}
    for (let i = 0; i < PAD_PARAMS.length; i++) {
      const p = PAD_PARAMS[i]
      params.set(p.def.id, 4.2, 'local')
      edited[p.def.id] = 4.2
    }
    room.connect(host)
    room.receive(host, JSON.stringify({
      type: 'hello', v: PROTOCOL_VERSION, name: 'Host', kind: 'buggy',
      params: edited, largeWelcome: true, sparseWorld: true, alpineRelief4: true,
    } satisfies ClientMessage))

    const startIdx = host.raw.length
    room.receive(host, JSON.stringify({ type: 'reset' } satisfies ClientMessage))
    const frames = host.raw.slice(startIdx)
    expect(frames.length).toBeGreaterThan(0)

    const oversized: number[] = []
    let sawReset = false
    for (const raw of frames) {
      expect(raw.length).toBeLessThanOrEqual(MAX_JSON_BYTES)
      const msg = parseJson<ServerMessage>(raw, 'welcome', len => oversized.push(len))
      expect(msg).not.toBeNull()
      if (msg?.type === 'reset') {
        sawReset = true
        applyRoomWorld(msg.params)
      } else if (msg?.type === 'param') {
        params.set(msg.id, msg.value, 'remote')
      }
    }
    expect(oversized).toEqual([])
    expect(sawReset).toBe(true)
    expect(PAD_PARAMS[0].value).toBe(0.5)
    expect(PAD_PARAMS[PAD_PARAMS.length - 1].value).toBe(0.5)
  })
})
