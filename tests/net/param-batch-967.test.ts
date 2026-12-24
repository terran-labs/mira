/**
 * A whole-world change reaches the room whole (#967).
 *
 * Bug this guards against: pasting a world, resetting a card or replaying the changes of a
 * dropout sent one message per setting in a single tick. The room takes 40 messages a second
 * from a player and dropped the rest without a word, so the sender kept the new world and
 * everyone else, and the saved room, got a mixture of two.
 */
import { describe, expect, it } from 'vitest'
import { Room, type Peer } from '../../server/room'
import { ParamOutbox } from '../../src/net/paramOutbox'
import { params } from '../../shared/params'
import { MAX_JSON_BYTES, MAX_PARAM_BATCH, PROTOCOL_VERSION, type ClientMessage, type ParamWireValue } from '../../shared/protocol'

/** Numeric world settings moved to the top of their range: a world as different as a pasted one. */
function changedWorld(count: number): [string, number][] {
  const out: [string, number][] = []
  for (const p of params.all()) {
    const d = p.def as { id: string; scope?: string; default: unknown; min?: number; max?: number }
    // Terrain settings carry version rules of their own (Alpine relief, revision): not this test's subject.
    if (d.scope !== 'world' || d.id.startsWith('terrain.') || typeof d.default !== 'number') continue
    if (d.min === undefined || d.max === undefined || d.max === d.default) continue
    out.push([d.id, d.max])
    if (out.length === count) break
  }
  return out
}

function roomWithHost(now: () => number) {
  const room = new Room('batch-967', { now })
  const json: { type: string }[] = []
  const peer: Peer = { send(data) { if (typeof data === 'string') json.push(JSON.parse(data)) }, close() {} }
  room.connect(peer)
  room.receive(peer, JSON.stringify({ type: 'hello', v: PROTOCOL_VERSION, modes: 2, name: 'Host', params: {} }))
  return { room, peer, json }
}

describe('a burst of world settings', () => {
  const world = changedWorld(80)

  it('has enough settings to pass the room\'s limit of 40 messages a second', () => {
    expect(world.length).toBeGreaterThan(45)
  })

  it('sent as one batch, stores exactly what the same settings store one at a time', () => {
    let clock = 100_000
    // The reference: one setting a second, far under any limit.
    const slow = roomWithHost(() => clock)
    for (const [id, value] of world) { clock += 1000; slow.room.receive(slow.peer, JSON.stringify({ type: 'param', id, value })) }
    const expected = slow.room.snapshot().params
    expect(world.filter(([id, value]) => expected[id] === value).length).toBeGreaterThan(40)

    const fast = roomWithHost(() => clock)
    expect((fast.json.find(m => m.type === 'welcome') as { paramBatch?: boolean }).paramBatch).toBe(true)
    fast.room.receive(fast.peer, JSON.stringify({ type: 'params', values: Object.fromEntries(world) }))
    expect(fast.room.snapshot().params).toEqual(expected)
    // The sender's next messages in that second are still heard: the batch did not spend the budget.
    fast.room.receive(fast.peer, JSON.stringify({ type: 'ping', t: 1 }))
    expect(fast.json.at(-1)).toMatchObject({ type: 'pong' })
  })

  it('saves the room once for a batch, not once per setting', () => {
    const clock = 100_000
    let writes = 0
    const room = new Room('batch-967-writes', { now: () => clock, onPersist: () => { writes++ } })
    const peer: Peer = { send() {}, close() {} }
    room.connect(peer)
    room.receive(peer, JSON.stringify({ type: 'hello', v: PROTOCOL_VERSION, modes: 2, name: 'Host', params: {} }))
    writes = 0
    room.receive(peer, JSON.stringify({ type: 'params', values: Object.fromEntries(world) }))
    expect(writes).toBe(1)
  })

  it('takes no more than the stated most from one message', () => {
    const clock = 100_000
    const { room, peer } = roomWithHost(() => clock)
    const before = room.snapshot().params
    const many = Object.fromEntries(Array.from({ length: MAX_PARAM_BATCH + 50 }, (_, i) => [`batch967.unknown${i}`, i]))
    room.receive(peer, JSON.stringify({ type: 'params', values: { ...many, [world[0][0]]: world[0][1] } }))
    // The real setting sat past the limit, behind 150 others: not taken.
    expect(room.snapshot().params[world[0][0]]).toBe(before[world[0][0]])
  })
})

describe('the client gathers one tick of world settings into one message', () => {
  function outbox(batches = true) {
    const sent: ClientMessage[] = []
    const ticks: (() => void)[] = []
    const box = new ParamOutbox(m => sent.push(m), () => batches, run => ticks.push(run))
    return { box, sent, endTick: () => { for (const run of ticks.splice(0)) run() } }
  }

  it('a pasted world leaves as one message, in the order set, latest value winning', () => {
    const { box, sent, endTick } = outbox()
    for (const [id, value] of world) box.push(id, value)
    box.push(world[0][0], 1)
    expect(sent).toEqual([])
    endTick()
    expect(sent).toHaveLength(1)
    const values = (sent[0] as { type: 'params'; values: Record<string, ParamWireValue> }).values
    expect(Object.keys(values)).toHaveLength(world.length)
    expect(Object.keys(values).at(-1)).toBe(world[0][0])
    expect(values[world[0][0]]).toBe(1)
  })

  it('a single change, such as a slider move, leaves as a plain param', () => {
    const { box, sent, endTick } = outbox()
    box.push('world.gravity', 3)
    endTick()
    expect(sent).toEqual([{ type: 'param', id: 'world.gravity', value: 3 }])
  })

  it('a very large change is split into messages the room will take', () => {
    const { box, sent, endTick } = outbox()
    for (let i = 0; i < 250; i++) box.push(`some.setting${i}`, 'x'.repeat(40))
    endTick()
    expect(sent.length).toBeGreaterThan(1)
    let total = 0
    for (const m of sent) {
      expect(m.type).toBe('params')
      const values = (m as { values: Record<string, ParamWireValue> }).values
      expect(Object.keys(values).length).toBeLessThanOrEqual(MAX_PARAM_BATCH)
      expect(JSON.stringify(m).length).toBeLessThanOrEqual(MAX_JSON_BYTES)
      total += Object.keys(values).length
    }
    expect(total).toBe(250)
  })

  it('flushes before any other message, so the wire keeps the order of events', () => {
    const { box, sent } = outbox()
    box.push('world.gravity', 3)
    box.push('sun.timeOfDay', 12)
    box.flush()
    sent.push({ type: 'reset' } as ClientMessage)
    expect(sent.map(m => m.type)).toEqual(['params', 'reset'])
  })

  it('an older room that does not say it takes batches gets one param each, as before', () => {
    const { box, sent, endTick } = outbox(false)
    box.push('world.gravity', 3)
    box.push('sun.timeOfDay', 12)
    endTick()
    expect(sent.map(m => m.type)).toEqual(['param', 'param'])
  })
})
