/**
 * A world reset (#542). The room drops its build, and the world may keep its key, so nothing else tells
 * a player that what they see is gone. A guest must not go on standing on a base no later joiner sees,
 * and an edit that was waiting to be sent must not bring half of the old build back.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { RoomBuild } from '../../src/build/roomBuild'

const KEY = 'alpine:7'
const deck = (n: number) => Array.from({ length: n }, (_, i) => ({ id: i + 1, k: 'pad', x: i * 80, y: 40, z: 0, r: 0, s: 1, g: 1 as const }))

describe('a world reset', () => {
  afterEach(() => { vi.useRealTimers() })

  it('takes the base off a guest\'s screen and leaves the builder free to offer theirs again', () => {
    vi.useFakeTimers()
    const sent: { h: string }[] = []
    const builder = new RoomBuild(), guest = new RoomBuild()
    builder.onWelcome(true, undefined, { send: m => { sent.push(m) }, builder: () => 1, me: () => 1 })
    guest.onWelcome(true, KEY, { send: () => {}, builder: () => 1, me: () => 2 })
    for (const h of ['p', 's', 'c', 'r']) guest.onPart({ h, w: KEY, rev: 1, i: 0, n: 1, d: h === 'p' ? deck(3) : [], ns: h === 'p' ? [1, 2, 3] : [], as: h === 'p' ? [0, 0, 0] : [] })
    expect(guest.ready(KEY)).toBe(true)
    expect(guest.pieces(KEY)!.length).toBe(3)
    builder.push('p', KEY, deck(3))
    builder.push('p', KEY, deck(4))
    sent.length = 0

    builder.onReset(); guest.onReset()
    expect(guest.pieces(KEY)).toBeNull()
    expect(guest.live).toBe(true)
    // The edit that was waiting out the gap belonged to the old build.
    vi.advanceTimersByTime(10_000)
    expect(sent).toEqual([])
    expect(builder.heldWorld).toBeNull()
    expect(builder.mayEdit).toBe(true)
    builder.push('p', KEY, deck(4))
    expect(sent.map(m => m.h)).toEqual(['p'])
  })
})
