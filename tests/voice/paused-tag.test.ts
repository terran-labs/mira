/**
 * A paused player's name tag says whether their microphone is open (#966). The bug: a player who
 * looks away from the game while the room can still hear them, with nothing on their tag to say so.
 */
import { describe, expect, it } from 'vitest'
import { NetClient, pausedNote } from '../../src/net'

describe('a paused player on the name tags', () => {
  it('looks different with an open microphone, with one that is off, and with no voice at all', () => {
    expect(new Set([pausedNote(true), pausedNote(false), pausedNote(undefined)]).size).toBe(3)
  })

  it('follows the room: an open microphone, then a closed one, then a player who left voice', () => {
    const remote = (paused: boolean) => ({ vehicle: { colors: { body: '#fff' } }, paused, responding: true })
    const net = Object.assign(Object.create(NetClient.prototype), {
      id: 1, tagList: [], mics: new Map(), players: new Map(), remotes: new Map([[2, remote(true)], [3, remote(false)]]),
      game: { host: 0 }, shown: () => true, displayName: (id: number) => `P${id}`,
    }) as { tagList: { id: string; note: string }[]; onMessage(msg: object): void; refreshTags(it: number, holder: number, stuck: object): void }
    const notes = (open: number[], off: number[]) => {
      net.onMessage({ type: 'voice-mics', open, off })
      net.refreshTags(0, 0, {})
      return net.tagList.map(t => t.note)
    }
    // Player 3 is driving: a driving player's tag never changes with their microphone.
    expect(notes([2, 3], [])).toEqual([pausedNote(true), ''])
    expect(notes([], [2, 3])).toEqual([pausedNote(false), ''])
    expect(notes([], [])).toEqual([pausedNote(undefined), ''])
  })
})
