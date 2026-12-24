/** The horn (#847): in key with the music, never a machine gun, never while paused. */
import { describe, expect, it, vi } from 'vitest'
import { GameAudio, HORN_GAP } from '../../src/audio'
import { HORN_HZ } from '../../src/audio/Cues'
import { muted } from '../../src/audio/params'
import { Score } from '../../src/audio/score/Score'
import { ACCESSORIES, HORN, accessoriesOf } from '../../src/vehicles/accessories'

function fixture(hornHz: number | null) {
  const context = { state: 'running', currentTime: 10 }
  const audio = Object.assign(Object.create(GameAudio.prototype), {
    context, paused: false, score: { hornHz }, cue: vi.fn(), hornAt: -Infinity, mutedHornAt: -Infinity, hornOptions: { hz: HORN_HZ },
  }) as any
  return { audio, context }
}

describe('horn', () => {
  // Bug caught: a held or hammered key stacking horns until the motor is buried.
  it('sounds at most once per gap', () => {
    const { audio, context } = fixture(null)
    audio.horn(); context.currentTime += HORN_GAP / 2; audio.horn()
    expect(audio.cue).toHaveBeenCalledTimes(1)
    context.currentTime += HORN_GAP; audio.horn()
    expect(audio.cue).toHaveBeenCalledTimes(2)
  })
  // Bug caught: a horn that clashes with the chord under it.
  it('takes its pitch from the music, and a fixed pitch without it', () => {
    const playing = fixture(330)
    playing.audio.horn()
    expect(playing.audio.cue.mock.calls[0][2].hz).toBe(330)
    const quiet = fixture(null)
    quiet.audio.horn()
    expect(quiet.audio.cue.mock.calls[0][2].hz).toBe(HORN_HZ)
  })
  // Bug caught: a major third honked over a minor chord.
  it('takes its upper note from the chord', () => {
    const { audio } = fixture(330)
    audio.score.hornMinor = true; audio.horn()
    expect(audio.cue.mock.calls[0][2].ratio).toBe(1.2)
    const major = fixture(330); major.audio.horn()
    expect(major.audio.cue.mock.calls[0][2].ratio).toBe(1.25)
  })
  it('keeps the chord root in one octave whatever octave the bass plays it in', () => {
    const get = Object.getOwnPropertyDescriptor(Score.prototype, 'hornHz')!.get!
    for (const root of [27.5, 55, 61.74, 110, 880]) {
      const hz = get.call({ active: true, synth: { root } }) as number
      expect(hz).toBeGreaterThanOrEqual(261.6)
      expect(hz).toBeLessThan(523.3)
      expect(Math.log2(hz / root) % 1).toBeCloseTo(0, 6)
    }
    expect(get.call({ active: false, synth: { root: 55 } })).toBeNull()
  })
  // Bug caught: the relay sending a horn the player never heard, or a remote horn out of key.
  it('reports each horn that sounded and plays a remote one from its vehicle', () => {
    const { audio } = fixture(330)
    const sent: number[] = []
    audio.onHornSounded = (hz: number) => sent.push(hz)
    audio.horn(); audio.horn()
    expect(sent).toEqual([330])
    Object.assign(audio, { enabled: true, remoteHornOptions: { hz: HORN_HZ } })
    const at = { x: 5, y: 1, z: -3 }
    audio.remoteHorn(at, 440)
    expect(audio.cue.mock.calls[1].slice(0, 2)).toEqual(['horn', at])
    expect(audio.cue.mock.calls[1][2].hz).toBe(330)
    expect(audio.cue.mock.calls[1][3]).toBe(true)
    audio.score = { hornHz: null }
    audio.remoteHorn(at, 99999)
    expect(audio.cue.mock.calls[2][2].hz).toBe(1100)
    audio.enabled = false; audio.remoteHorn(at, 440)
    expect(audio.cue).toHaveBeenCalledTimes(3)
  })
  it('stays silent while paused or before the audio runs', () => {
    const paused = fixture(null); paused.audio.paused = true; paused.audio.horn()
    expect(paused.audio.cue).not.toHaveBeenCalled()
    const asleep = fixture(null); asleep.context.state = 'suspended'; asleep.audio.horn()
    expect(asleep.audio.cue).not.toHaveBeenCalled()
  })
  // Bug caught: a player who muted their own sound could not honk to anyone else.
  it('still tells the room while the player has muted their own sound, at the same pace', () => {
    const { audio, context } = fixture(330)
    const sent: number[] = []
    audio.onHornSounded = (hz: number) => sent.push(hz)
    context.state = 'suspended'
    muted.value = true
    try {
      audio.horn(); audio.horn()
      expect(sent).toEqual([330])
      expect(audio.cue).not.toHaveBeenCalled()
      audio.mutedHornAt = -Infinity; audio.paused = true; audio.horn()
      expect(sent).toEqual([330])
    } finally { muted.value = muted.def.default }
  })
  // Bug caught: a vehicle, or a phone player with no key, left without a horn.
  it('is on every vehicle and asks the input exactly as the key does', () => {
    for (const kind of Object.keys(ACCESSORIES)) expect(accessoriesOf(kind)).toContain(HORN)
    let asked = 0
    HORN.toggle({ requestHorn: () => { asked++ } } as unknown as import('../../src/core/Input').Input)
    expect(asked).toBe(1)
  })
})
