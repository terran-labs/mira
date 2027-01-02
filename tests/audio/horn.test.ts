/** The horn (#847, #1039): in key with the music, for as long as it is held, and never stuck on. */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { GameAudio } from '../../src/audio'
import { HORN_HZ } from '../../src/audio/Cues'
import { HornBandPlayer, hornTune } from '../../src/audio/hornTunes'
import { HORN_LEAST_HOLD, HORN_LETTING_GO, HORN_LONGEST } from '../../src/audio/HornVoice'
import { muted } from '../../src/audio/params'
import { Score } from '../../src/audio/score/Score'
import { HORN_HOLD_MS, HORN_HZ_MAX } from '../../shared/protocol'
import { ACCESSORIES, HORN, accessoriesOf } from '../../src/vehicles/accessories'

const TOOT = HORN_LEAST_HOLD + HORN_LETTING_GO

/** An audio clock whose oscillators end when it passes their stop time. */
function fixture(hornHz: number | null) {
  const notes: { hz: number; from: number; until: number; onended?: () => void }[] = []
  const param = () => ({ value: 0, setValueAtTime() {}, linearRampToValueAtTime() {}, exponentialRampToValueAtTime() {}, setTargetAtTime() {}, cancelScheduledValues() {} })
  const node = (more: object = {}) => ({ connect: (to: unknown) => to, disconnect() {}, gain: param(), frequency: param(), Q: param(), ...more })
  const context = {
    state: 'running', currentTime: 10, sampleRate: 48000,
    createGain: () => node(), createBiquadFilter: () => node(),
    createPanner: () => node({ positionX: param(), positionY: param(), positionZ: param() }),
    createOscillator() {
      const note = Object.assign(node(), {
        hz: 0, from: Infinity, until: Infinity, detune: param(),
        frequency: { ...param(), setValueAtTime(hz: number) { note.hz = hz }, setTargetAtTime(hz: number) { note.hz = hz } },
        start(at: number) { note.from = at }, stop(at = context.currentTime) { note.until = at },
      }) as (typeof notes)[number]
      notes.push(note)
      return note
    },
  }
  let wall = 5000
  vi.spyOn(performance, 'now').mockImplementation(() => wall)
  const audio = Object.assign(Object.create(GameAudio.prototype), {
    context, paused: false, enabled: true, score: { hornHz, hornMinor: false }, cueStops: new Set(), heldHorns: new Map(), hornNote: {}, cueBus: node(),
    position: { x: 0, y: 0, z: 0 }, cue: vi.fn(), remoteHornOptions: { hz: HORN_HZ },
  }) as any
  /** Let time pass, a frame at a time. */
  const pass = (seconds: number) => {
    for (let left = seconds; left > 1e-9; left -= .01) {
      const step = Math.min(.01, left)
      context.currentTime += step; wall += step * 1000
      for (const note of notes) if (note.until <= context.currentTime) { note.onended?.(); note.onended = undefined }
      if (context.state === 'running' && !audio.paused) audio.updateHorns()
    }
  }
  /** Seconds from now until every note is over. */
  const left = () => Math.max(0, ...notes.map(n => n.until)) - context.currentTime
  return { audio, context, notes, pass, left }
}

afterEach(() => { vi.restoreAllMocks(); muted.value = muted.def.default })

describe('horn', () => {
  // Bug caught: a horn that plays a fixed note however long its key is held (the owner, 24 December 2026).
  it('sounds for as long as it is held, and stops when it is let go', () => {
    const { audio, notes, pass, left } = fixture(null)
    audio.hornDown()
    pass(6)
    expect(notes).toHaveLength(2)
    expect(audio.heldHorns.size).toBe(1)
    audio.hornUp()
    expect(left()).toBeLessThan(TOOT)
    pass(TOOT)
    expect(audio.heldHorns.size).toBe(0); expect(audio.cueStops.size).toBe(0)
  })
  // Bug caught: the "two bits" honked beside the bots landing on the plain horn's note (#1023), or a
  // horn far down the road changing its tune.
  it('plays the note the bots left you when you are beside them, and its own note otherwise', () => {
    for (const [metres, own] of [[20, false], [200, true]] as const) {
      const { audio, notes, pass } = fixture(null)
      const tunes = audio.tunes = new HornBandPlayer()
      audio.score = undefined
      tunes.start(hornTune(1, null), [() => ({ x: metres, y: 0, z: 0 })], 0)
      for (let i = 0; i < 16; i++) tunes.step(8 + i / 8, 1 / 8, i, () => {})
      audio.hornDown(); pass(.3)
      const first = notes[0].hz
      audio.hornUp(); audio.hornDown()
      expect(first === HORN_HZ).toBe(own)
      expect(notes[2].hz).toBe(HORN_HZ)
      if (!own) {
        expect(first).toBeLessThan(HORN_HZ)
        // Bug caught: a held horn left on the tune's note while the music moves on without it.
        audio.score = { hornHz: 500, hornMinor: false }; pass(.05)
        expect(notes[2].hz).toBe(HORN_HZ)
        tunes.stop(); pass(.05)
        expect(notes[2].hz).toBe(500)
      }
      vi.restoreAllMocks()
    }
  })
  // Bug caught: a quick tap cut to a click.
  it('gives a tap a whole toot', () => {
    const { audio, pass, left } = fixture(null)
    audio.hornDown(); audio.hornUp()
    expect(left()).toBeGreaterThanOrEqual(TOOT)
    expect(left()).toBeLessThan(TOOT * 1.5)
    pass(TOOT * 1.5)
    expect(audio.heldHorns.size).toBe(0)
  })
  // Bug caught: a horn left sounding for good because nothing ever said to stop.
  it('ends by itself if the release never comes, or no frame ever runs again', () => {
    const { audio, left } = fixture(null)
    audio.hornDown()
    expect(left()).toBeLessThan(HORN_LONGEST + TOOT)
    audio.heldHorns.clear()
    audio.remoteHornDown(4, () => ({ x: 0, y: 0, z: 0 }), 392)
    expect(audio.heldHorns.get(4).voice.releaseAt - 10).toBeCloseTo(HORN_HOLD_MS / 1000, 6)
  })
  // Bug caught: two quick taps heard as one, or the first one never let go.
  it('sounds each of two quick taps', () => {
    const { audio, notes, pass } = fixture(null)
    audio.hornDown(); pass(.08); audio.hornUp(); pass(.07)
    audio.hornDown(); pass(.08); audio.hornUp(); pass(.4)
    expect(notes).toHaveLength(4)
    expect(audio.heldHorns.size).toBe(0); expect(audio.cueStops.size).toBe(0)
  })
  // Bug caught: a horn that clashes with the chord under it, or a major third honked over a minor chord.
  it('takes its notes from the music, and a fixed pitch without it', () => {
    const playing = fixture(330); playing.audio.score.hornMinor = true
    playing.audio.hornDown()
    expect(playing.notes.map(n => n.hz)).toEqual([330, 330 * 1.2])
    const quiet = fixture(null)
    quiet.audio.hornDown()
    expect(quiet.notes.map(n => n.hz)).toEqual([HORN_HZ, HORN_HZ * 1.25])
  })
  // Bug caught: a long hold left on the old chord, sour under the new one.
  it('moves with the music while it is held', () => {
    const { audio, notes, pass } = fixture(330)
    audio.hornDown(); pass(.5)
    audio.score.hornHz = 440; audio.score.hornMinor = true; pass(.1)
    expect(notes.map(n => n.hz)).toEqual([440, 440 * 1.2])
    expect(notes).toHaveLength(2)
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
  // Bug caught: the others hearing a horn of another length than the one held, or one that never ends.
  it('says when it started and how long it was held', () => {
    const { audio, pass } = fixture(330)
    const said: [string, number][] = []
    audio.onHornDown = (hz: number) => said.push(['down', hz]); audio.onHornUp = (ms: number) => said.push(['up', Math.round(ms)])
    audio.hornDown(); pass(1.5); audio.hornUp(); audio.hornUp()
    expect(said).toEqual([['down', 330], ['up', 1500]])
    audio.hornDown(); pass(.5); audio.endHorns()
    expect(said.slice(2)).toEqual([['down', 330], ['up', 500]])
  })
  it('stays silent while paused or before the audio runs', () => {
    const paused = fixture(null); paused.audio.paused = true; paused.audio.hornDown()
    const asleep = fixture(null); asleep.context.state = 'suspended'; asleep.audio.hornDown()
    expect([...paused.notes, ...asleep.notes]).toEqual([])
  })
  // Bug caught: a player who muted their own sound could not honk to anyone else.
  it('still tells the room while the player has muted their own sound', () => {
    const { audio, context, notes, pass } = fixture(330)
    const said: string[] = []
    audio.onHornDown = () => said.push('down'); audio.onHornUp = () => said.push('up')
    context.state = 'suspended'; muted.value = true
    audio.hornDown(); pass(1); audio.hornUp()
    expect(said).toEqual(['down', 'up'])
    expect(notes).toEqual([])
    audio.paused = true; audio.hornDown()
    expect(said).toHaveLength(2)
  })
  // Bug caught: a vehicle, or a player on the mouse or a screen reader, left without a horn.
  it('is available on every ride except Rey, held by its row and tooted by a plain click', () => {
    for (const kind of Object.keys(ACCESSORIES)) expect(accessoriesOf(kind).includes(HORN)).toBe(kind !== 'rey')
    const said: string[] = []
    const input = { pressHorn: () => said.push('press'), releaseHorn: () => said.push('release') } as unknown as import('../../src/core/Input').Input
    HORN.toggle(input)
    expect(said).toEqual(['press', 'release'])
    HORN.hold!(input, true); HORN.hold!(input, false)
    expect(said).toEqual(['press', 'release', 'press', 'release'])
  })
})

describe('another player\'s horn', () => {
  it('sounds from their vehicle as it moves, for as long as they held it', () => {
    const { audio, pass, left } = fixture(null)
    const at = { x: 5, y: 1, z: -3 }
    audio.remoteHornDown(4, () => at, 440)
    const { positionX } = audio.heldHorns.get(4).node
    pass(1); at.x = 60; pass(.1)
    expect(positionX.value).toBe(60)
    // The message was a tenth of a second late, and the horn was let go at 1.2 s all the same.
    audio.remoteHornUp(4, 1200)
    expect(left()).toBeCloseTo(.1 + HORN_LETTING_GO + .028, 2)
    pass(.5)
    expect(audio.heldHorns.size).toBe(0)
  })
  // Bug caught: a horn hanging in the air where a player who left, or whom you muted, used to be.
  it('ends when there is nobody there to hear it from', () => {
    const { audio, pass } = fixture(null)
    let here = true
    audio.remoteHornDown(4, () => here ? { x: 0, y: 0, z: 0 } : undefined, 440)
    pass(1); here = false; pass(.3)
    expect(audio.heldHorns.size).toBe(0)
    audio.remoteHornDown(4, () => undefined, 440)
    expect(audio.heldHorns.size).toBe(0)
  })
  it('is on the listener\'s own chord, and held to the range with no music', () => {
    const { audio, notes } = fixture(330)
    audio.remoteHornDown(4, () => ({ x: 0, y: 0, z: 0 }), 440)
    expect(notes[0].hz).toBe(330)
    audio.score = undefined
    audio.remoteHornDown(5, () => ({ x: 0, y: 0, z: 0 }), 99999)
    expect(notes[2].hz).toBe(HORN_HZ_MAX)
  })
  // Bug caught: a room full of held horns using up every voice, so nothing else, your own horn included, is heard.
  it('leaves room for everything else however many are held', () => {
    const { audio } = fixture(null)
    for (let id = 1; id <= 40; id++) audio.remoteHornDown(id, () => ({ x: 0, y: 0, z: 0 }), 440)
    expect(audio.cueStops.size).toBeLessThan(16)
    audio.hornDown()
    expect(audio.heldHorns.has(0)).toBe(true)
  })
  it('is one toot from a game that cannot hold it', () => {
    const { audio, notes } = fixture(330)
    const at = { x: 5, y: 1, z: -3 }
    audio.remoteHorn(at, 440)
    expect(audio.cue.mock.calls[0].slice(0, 2)).toEqual(['horn', at])
    expect(audio.cue.mock.calls[0][2].hz).toBe(330)
    expect(audio.cue.mock.calls[0][3]).toBe(true)
    audio.enabled = false; audio.remoteHorn(at, 440); audio.remoteHornDown(4, () => at, 440)
    expect(audio.cue).toHaveBeenCalledTimes(1); expect(notes).toEqual([])
  })
})
