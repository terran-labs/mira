/** Musical convoy (#869): with the setting on, players' horns share one chord; off, nothing changes. */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { GameAudio, convoyHorn } from '../../src/audio'
import { HORN_HZ } from '../../src/audio/Cues'
import { hornConvoy } from '../../src/audio/params'

function fixture(hornMinor = false) {
  const audio = Object.assign(Object.create(GameAudio.prototype), {
    context: { state: 'running', currentTime: 10 }, paused: false, enabled: true, score: { hornHz: 300, hornMinor },
    cue: vi.fn(), hornAt: -Infinity, hornOptions: { hz: HORN_HZ }, remoteHornOptions: { hz: HORN_HZ },
  }) as any
  return audio
}
/** Whether `hz` is a note of the chord on `root`, in any octave. */
function inChord(hz: number, root: number, minor: boolean): boolean {
  const semis = ((12 * Math.log2(hz / root)) % 12 + 12) % 12
  return [0, minor ? 3.16 : 3.86, 7.02].some(tone => Math.abs(semis - tone) < 0.05 || Math.abs(semis - tone - 12) < 0.05 || Math.abs(semis - tone + 12) < 0.05)
}

afterEach(() => { hornConvoy.value = hornConvoy.def.default })

describe('musical convoy', () => {
  // Bug caught: a part that honks a note outside the chord, on a major or a minor one.
  it('gives every player number two notes of the chord', () => {
    for (const minor of [false, true]) for (let voice = 0; voice < 9; voice++) {
      const o = convoyHorn(voice, 300, minor, { hz: 0 })
      expect(inChord(o.hz!, 300, minor)).toBe(true)
      expect(inChord(o.hz! * o.ratio!, 300, minor)).toBe(true)
      expect(o.ratio!).toBeGreaterThan(1); expect(o.ratio!).toBeLessThan(2)
    }
    expect(convoyHorn(Number.NaN, 300, false, { hz: 0 }).hz).toBe(300)
  })
  it('gives neighbouring player numbers different parts', () => {
    const lows = [0, 1, 2].map(voice => convoyHorn(voice, 300, false, { hz: 0 }).hz)
    expect(new Set(lows).size).toBe(3)
  })
  // Bug caught: the experiment changing anyone's horn before the owner turns it on (#680).
  it('is off by default, and then every horn is the plain one', () => {
    expect(hornConvoy.def.default).toBe(false)
    const audio = fixture(); audio.hornVoice = 2
    audio.horn(); audio.remoteHorn({ x: 0, y: 0, z: 0 }, 440, 1)
    for (const call of audio.cue.mock.calls) { expect(call[2].hz).toBe(300); expect(call[2].ratio).toBe(1.25) }
  })
  it('when on, pitches my horn by my number and theirs by theirs, and still reports the root', () => {
    hornConvoy.value = true
    const audio = fixture(); audio.hornVoice = 1
    const sent: number[] = []; audio.onHornSounded = (hz: number) => sent.push(hz)
    audio.horn()
    expect(audio.cue.mock.calls[0][2].hz).toBeCloseTo(375, 6)
    expect(sent).toEqual([300])
    audio.remoteHorn({ x: 0, y: 0, z: 0 }, 440, 2)
    expect(audio.cue.mock.calls[1][2].hz).toBeCloseTo(225, 6)
  })
})
