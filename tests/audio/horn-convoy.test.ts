/** Musical convoy (#869): players' horns share one chord; with the setting off, every horn is the plain one. */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { GameAudio, convoyHorn } from '../../src/audio'
import { HORN_HZ } from '../../src/audio/Cues'
import { hornConvoy } from '../../src/audio/params'
import { NetClient } from '../../src/net/index'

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
  // Bug caught: the setting not turning it off, for you or for the horns you hear.
  it('turned off, every horn is the plain one', () => {
    hornConvoy.value = false
    const audio = fixture(); audio.hornVoice = () => 2
    audio.horn(); audio.remoteHorn({ x: 0, y: 0, z: 0 }, 440, 1)
    for (const call of audio.cue.mock.calls) { expect(call[2].hz).toBe(300); expect(call[2].ratio).toBe(1.25) }
  })
  it('when on, pitches my horn by my place and theirs by theirs, and still reports the root', () => {
    hornConvoy.value = true
    const audio = fixture(); audio.hornVoice = () => 1
    const sent: number[] = []; audio.onHornSounded = (hz: number) => sent.push(hz)
    audio.horn()
    expect(audio.cue.mock.calls[0][2].hz).toBeCloseTo(375, 6)
    expect(sent).toEqual([300])
    audio.remoteHorn({ x: 0, y: 0, z: 0 }, 440, 2)
    expect(audio.cue.mock.calls[1][2].hz).toBeCloseTo(225, 6)
  })
  // Bug caught: two friends left in an old room, numbers 1 and 4, honking the same notes; or
  // someone alone in a room, or with only bots, never getting the plain horn.
  it('gives the people present different parts, whatever their numbers, and one person the plain horn', () => {
    const client = Object.assign(Object.create(NetClient.prototype), { players: new Map() }) as {
      players: Map<number, { id: number; bot?: boolean }>; hornPlace(id: number): number
    }
    const here = (...people: { id: number; bot?: boolean }[]) => { client.players = new Map(people.map(p => [p.id, p])) }
    here({ id: 9 }, { id: 1 }, { id: 4 }, { id: 2, bot: true })
    expect([1, 4, 9].map(id => client.hornPlace(id))).toEqual([0, 1, 2])
    here({ id: 7 }, { id: 3, bot: true })
    expect(client.hornPlace(7)).toBe(0)
  })
})
