/**
 * A paused player's name tag says whether their microphone is open (#966). The bug: a player who
 * looks away from the game while the room can still hear them, with nothing on their tag, on
 * their row in the player list, or in the panel that row opens, to say so.
 */
import { describe, expect, it } from 'vitest'
import { NetClient } from '../../src/net'
import { pausedNote } from '../../src/ui/pausedNote'
import { Scoreboard } from '../../src/ui/Scoreboard'
import { PlayerPanel } from '../../src/ui/players/PlayerPanel'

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

  // Someone on the Everyone channel is heard from anywhere, so the list may be the only place that shows it.
  it('reads the same in the player list as on the tag', () => {
    const row = (micOpen: boolean | undefined, paused = true) => {
      const small = { textContent: '' }
      const entry = { element: { classList: { toggle() {} } }, rich: false, flagsEl: small, scoreEl: { textContent: '' } }
      ;(Scoreboard.prototype as unknown as { updateRow(entry: object, row: object): void }).updateRow
        .call({}, entry, { name: 'Ann', score: 0, self: false, it: false, flags: '(host)', paused, micOpen, muted: false, mutedForAll: false })
      return small.textContent
    }
    for (const micOpen of [true, false, undefined]) expect(row(micOpen)).toBe(`HOST · ${pausedNote(micOpen)}`)
    expect(row(true, false)).toBe('HOST') // playing: the list says nothing of the microphone
  })

  // One place saying only "Paused" while two others name the microphone reads as a fault.
  it('reads the same in the panel that the list opens', () => {
    const status = (micOpen: boolean | undefined, paused = true) => {
      const factStatusEl = { textContent: '' }
      ;(PlayerPanel.prototype as unknown as { sync(p: object, mod: object, traits: null): void }).sync
        .call({ factStatusEl, muteBtns: [], vehicleBtns: [] }, { id: 2, name: 'Ann', bot: false, self: false, paused, micOpen }, { ok: false, reason: 'self' }, null)
      return factStatusEl.textContent
    }
    for (const micOpen of [true, false, undefined]) expect(status(micOpen).toUpperCase()).toBe(pausedNote(micOpen))
    expect(status(true, false)).toBe(status(undefined, false)) // playing: nothing of the microphone here either
  })
})
