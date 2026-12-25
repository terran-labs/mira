/**
 * Who is talking (#852). The bugs these would catch: a player the listener has muted shown as
 * speaking, a mark that outlives the speech or the voice session, and a mark on someone silent.
 * The level threshold and hold time are tuning and are not pinned here.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { VoiceControl } from '../../src/voice/VoiceControl'
import { voiceDuckHold } from '../../shared/params'

/** The dip's hold as tuned now, so retuning it moves these reads with it. */
const DIP_HOLD_MS = voiceDuckHold.def.default

afterEach(() => vi.unstubAllGlobals())

function control(mutedIds: Set<number>, setSpeechPresence?: (presence: number) => void) {
  const makeEl = (): unknown => Object.assign(new EventTarget(), {
    className: '', textContent: '', type: '', hidden: false, open: false, disabled: false, title: '',
    classList: { toggle: vi.fn(), add: vi.fn(), remove: vi.fn() },
    dataset: {} as Record<string, string>,
    add: vi.fn(), setAttribute: vi.fn(), getAttribute: () => null, append: vi.fn(), remove: vi.fn(), replaceChildren: vi.fn(),
    querySelector: () => makeEl(),
  })
  vi.stubGlobal('window', new EventTarget())
  vi.stubGlobal('Option', class { constructor(public text = '', public value = '') {} })
  vi.stubGlobal('document', Object.assign(new EventTarget(), { activeElement: null, body: makeEl(), createElement: () => makeEl() }))
  const vc = new VoiceControl({
    switches: { elementVoice: false, listenOnly: false, echoCancellation: true, relayOnly: false },
    name: id => `P${id}`, otherHumans: () => 2,
    audio: { voiceContext: {} as AudioContext, unlock: async () => {}, attachSpeech: () => undefined, setSpeechPresence },
    send: () => {}, position: () => undefined,
    muted: id => mutedIds.has(id), mutedIds: () => [...mutedIds], setMuted: () => {}, onMuteChange: () => () => {},
    isHost: () => false,
  })
  const levels = new Map<number, number>()
  const presences = new Map<number, number>()
  const inner = vc as unknown as { speakers: Map<number, unknown>; readLevels(now: number): void; clear(): void }
  const join = (id: number) => inner.speakers.set(id, { level: () => levels.get(id) ?? 0, presence: () => presences.get(id) ?? 1, position: () => {}, dispose: () => {} })
  return { vc, levels, presences, join, read: (now: number) => inner.readLevels(now), leave: (id: number) => inner.speakers.delete(id), clear: () => inner.clear() }
}

describe('who is talking', () => {
  it('marks a heard speaker, never a silent one, and drops the mark after the speech ends', () => {
    const { vc, levels, join, read } = control(new Set())
    join(2); join(3)
    levels.set(2, 1) // far above any threshold
    read(1_000)
    expect(vc.isSpeaking(2)).toBe(true)
    expect(vc.isSpeaking(3)).toBe(false)
    expect(vc.anySpeaking).toBe(true)
    levels.set(2, 0)
    read(60_000) // long after any hold
    expect(vc.isSpeaking(2)).toBe(false)
    expect(vc.anySpeaking).toBe(false)
    vc.dispose()
  })

  it('never marks a player this listener has muted, even mid-sentence', () => {
    const muted = new Set<number>()
    const { vc, levels, join, read } = control(muted)
    join(2)
    levels.set(2, 1)
    read(1_000)
    expect(vc.isSpeaking(2)).toBe(true)
    muted.add(2)
    read(2_000)
    expect(vc.isSpeaking(2)).toBe(false)
    vc.dispose()
  })

  it('clears every mark when the speaker leaves or voice ends', () => {
    const { vc, levels, join, read, leave, clear } = control(new Set())
    join(2); join(3)
    levels.set(2, 1); levels.set(3, 1)
    read(1_000)
    leave(2)
    read(2_000)
    expect(vc.isSpeaking(2)).toBe(false)
    expect(vc.isSpeaking(3)).toBe(true)
    clear()
    expect(vc.anySpeaking).toBe(false)
    vc.dispose()
  })

  // The dip under speech (#854). The bug: the game left quiet after the speech or the session ends.
  it('asks the game to dip only while a heard voice speaks, and always releases it', () => {
    const asked: number[] = []
    const { vc, levels, join, read, clear } = control(new Set(), presence => asked.push(presence))
    join(2)
    read(1_000)
    expect(asked).toEqual([]) // silence asks for nothing
    levels.set(2, 1)
    read(2_000)
    expect(asked.at(-1)).toBeGreaterThan(0)
    levels.set(2, 0)
    read(60_000)
    expect(asked.at(-1)).toBe(0)
    levels.set(2, 1)
    read(61_000)
    expect(asked.at(-1)).toBeGreaterThan(0)
    clear() // voice ends mid-sentence
    expect(asked.at(-1)).toBe(0)
    vc.dispose()
  })

  // The bug: the motor surging back between two phrases of one sentence.
  it('keeps the dip through a pause between phrases, after the mark has gone, then releases it', () => {
    const asked: number[] = []
    const { vc, levels, join, read } = control(new Set(), presence => asked.push(presence))
    join(2)
    levels.set(2, 1)
    read(1_000)
    levels.set(2, 0)
    read(1_000 + DIP_HOLD_MS - 100) // a pause inside the dip's own hold, whatever it is tuned to
    expect(asked.at(-1)).toBeGreaterThan(0)
    read(1_000 + DIP_HOLD_MS * 3)
    expect(asked.at(-1)).toBe(0)
    vc.dispose()
  })

  // The bug: a friend says "gotta go" and leaves voice; the game stayed quiet for as long as the
  // player was alone in voice, because nothing read levels with nobody left to read.
  it('releases the dip after the only speaker leaves mid-hold', () => {
    const asked: number[] = []
    const { vc, levels, join, read, leave } = control(new Set(), presence => asked.push(presence))
    join(2)
    levels.set(2, 1)
    read(1_000)
    expect(asked.at(-1)).toBeGreaterThan(0)
    levels.set(2, 0)
    read(1_000 + DIP_HOLD_MS - 100) // the mark has gone, the dip is still held
    leave(2)
    read(1_000 + DIP_HOLD_MS * 3)
    expect(asked.at(-1)).toBe(0)
    vc.dispose()
  })

  it('asks for no dip under a voice too far away to be present', () => {
    const asked: number[] = []
    const { vc, levels, presences, join, read } = control(new Set(), presence => asked.push(presence))
    join(2)
    presences.set(2, 0)
    levels.set(2, 1)
    read(1_000)
    expect(asked.every(presence => presence === 0)).toBe(true)
    vc.dispose()
  })
})
