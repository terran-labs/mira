/** Bots' horn tunes (#1023): the scores, and keeping time with the music. */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { GameAudio } from '../../src/audio'
import { HORN_TUNES, HornBandPlayer, hornTune, NOTE_GAP, pickHornTune, stepsPerBeat, type HornSound } from '../../src/audio/hornTunes'
import { botTunes } from '../../src/audio/params'
import { TUNE_BAND_MAX, TUNE_ROOM_GAP } from '../../shared/botTune'
import { SOUNDSCAPE_CATALOG, type SoundscapeTarget } from '../../src/audio/score/soundscapes'
import { worldThemeFor } from '../../src/audio/score/WorldThemes'

const themes = (Object.keys(SOUNDSCAPE_CATALOG) as SoundscapeTarget[]).flatMap(t => { const theme = worldThemeFor(SOUNDSCAPE_CATALOG[t][0]); return theme ? [theme] : [] })
/** Every tune anyone can hear, with the tempos the music has when they hear it. */
const heard = [
  ...themes.map(theme => ({ tune: hornTune(0, theme)!, bpms: [theme.restBpm, theme.cruiseBpm] })),
  ...HORN_TUNES.flatMap(tune => tune ? [{ tune, bpms: [58, 75, 88, 110, 130] }] : []),
]
const seat = (i: number) => () => ({ x: i, y: 0, z: 0 })
function perform(index: number, bots: number, bpm: number, theme = themes[0]) {
  const player = new HornBandPlayer(), notes: { bot: number; degree: number; upper: number; time: number; seconds: number }[] = []
  const sound: HornSound = (p, degree, upper, time, seconds) => notes.push({ bot: p()!.x, degree, upper, time, seconds })
  player.start(hornTune(index, theme), Array.from({ length: bots }, (_, i) => seat(i)), 0.4)
  const step = 15 / bpm
  for (let i = 3; player.playing && i < 2000; i++) player.step(i * step, step, i % 16, sound)
  return { notes, done: !player.playing, step }
}

afterEach(() => { botTunes.value = botTunes.def.default })

describe('horn tunes', () => {
  // Bug caught: a melody whose notes smear into one long honk, or one that drones on, at some world's tempo.
  it('keeps every note apart and is over before the room would allow another', () => {
    for (const { tune, bpms } of heard) for (const bpm of bpms) {
      const step = 15 / bpm, n = stepsPerBeat(tune, step), at = tune.notes.map(note => note[0] * n)
      expect(at.every(Number.isInteger), tune.title).toBe(true)
      for (let i = 1; i < at.length; i++) expect((at[i] - at[i - 1]) * step, `${tune.title} at ${bpm}`).toBeGreaterThanOrEqual(NOTE_GAP - 1e-9)
      expect(at[at.length - 1] * step, `${tune.title} at ${bpm}`).toBeLessThan(TUNE_ROOM_GAP - 1)
    }
  })

  // Bug caught: a tune at half its pace, which sounded like somebody honking for attention (by ear, on the ice world).
  it('stays near its own pace at the tempo of every world', () => {
    for (const { tune } of heard) if (tune.beat > .15) for (const theme of themes) for (const bpm of [theme.restBpm, theme.cruiseBpm]) {
      const pace = stepsPerBeat(tune, 15 / bpm) * 15 / bpm / tune.beat
      expect(pace, `${tune.title} at ${bpm}`).toBeGreaterThan(.6); expect(pace, `${tune.title} at ${bpm}`).toBeLessThan(1.7)
    }
  })

  // Bug caught: a note given to a bot that is not there, so the tune has holes.
  it('plays every note of the melody whatever the size of the band', () => {
    for (let index = 0; index < HORN_TUNES.length; index++) for (let bots = 1; bots <= TUNE_BAND_MAX; bots++) {
      const { notes, done } = perform(index, bots, 88)
      expect(done).toBe(true)
      expect(new Set(notes.map(n => n.time)).size).toBe(hornTune(index, themes[0])!.notes.length)
      if (bots > 1) expect(new Set(notes.map(n => n.bot)).size).toBeGreaterThan(1)
      for (const n of notes) expect(n.upper).toBeGreaterThan(n.degree)
    }
  })

  // Bug caught: a tune that starts between the beats of the music it is meant to belong to.
  it('begins on a half bar of the music, after everyone has been told', () => {
    const { notes, step } = perform(2, 2, 88)
    expect(notes[0].time).toBeGreaterThanOrEqual(0.4)
    expect(Math.round(notes[0].time / step) % 8).toBe(0)
  })

  it('does not repeat itself, and keeps Jingle Bells for December', () => {
    const jingle = HORN_TUNES.findIndex(t => t?.title === 'Jingle Bells')
    for (let last = -1; last < HORN_TUNES.length; last++) for (let month = 1; month <= 12; month++) {
      const picks = new Set(Array.from({ length: 50 }, (_, i) => pickHornTune(i / 50, last, month)))
      expect(picks.has(last)).toBe(false)
      expect(picks.has(jingle)).toBe(month === 12 && last !== jingle)
    }
  })
})

describe('horn tunes in the game', () => {
  function fixture(score?: object) {
    const context = { state: 'running', currentTime: 10 }, notes: { x: number; hz: number; ratio: number; delay: number; seconds: number; level: number }[] = []
    const audio = Object.assign(Object.create(GameAudio.prototype), {
      context, paused: false, enabled: true, score, tunes: new HornBandPlayer(), tuneOptions: {}, tunesAt: 0, notes, position: { x: 0, y: 0, z: 0 }, worldSize: () => 0,
      cue: (_: string, at: { x: number }, o: any) => { notes.push({ x: at.x, ...o }) },
    }) as any
    // Fields a prototype does not carry.
    audio.tuneSound = (...note: unknown[]) => audio.tuneNote(...note)
    audio.tuneStep = (t: number, s: number, p: number) => audio.tunes.step(t, s, p, audio.tuneSound)
    return { audio, context }
  }
  const run = (audio: any, context: { currentTime: number }, seconds: number) => { for (let t = 0; t < seconds; t += 1 / 30) { context.currentTime = 10 + t; audio.updateTunes(context.currentTime) } }

  // Bug caught: no tune at all for a player who has the music turned off.
  it('plays with the music off', () => {
    const { audio, context } = fixture()
    audio.hornTune(1, [seat(1), seat(2)], 0.5)
    run(audio, context, 12)
    expect(audio.notes.filter((n: any) => n.x === 1).length).toBeGreaterThan(4)
    expect(audio.notes.some((n: any) => n.x === 2)).toBe(true)
    expect(audio.tunes.playing).toBe(false)
    for (const n of audio.notes) { expect(n.hz).toBeGreaterThan(200); expect(n.hz).toBeLessThan(1100); expect(n.delay).toBeGreaterThanOrEqual(0); expect(n.ratio).toBeGreaterThan(1); expect(n.ratio).toBeLessThan(2); expect(n.level).toBeGreaterThan(0) }
  })

  // Bug caught: a listener across the map paying for horns they cannot hear.
  it('makes no horn that is too far away to hear', () => {
    const { audio, context } = fixture()
    audio.hornTune(1, [seat(900), seat(2)], 0); run(audio, context, 12)
    expect(audio.notes.length).toBeGreaterThan(0)
    expect(audio.notes.every((n: any) => n.x === 2)).toBe(true)
  })

  // Bug caught: the melody fading out as it passes down the line, so nobody can name the tune.
  it('keeps a reply within hearing of the first bot, and leaves the notes they play together alone', () => {
    const { audio, context } = fixture()
    audio.hornTune(4, [seat(8), seat(14), seat(24)], 0); run(audio, context, 12)
    const by = (x: number) => audio.notes.filter((n: any) => n.x === x).map((n: any) => n.level) as number[]
    const lead = by(8)[0], near = by(14), far = by(24)
    const db = (level: number, metres: number) => 20 * Math.log10(level / lead * 8 / metres)
    expect(db(near[0], 14)).toBeGreaterThanOrEqual(-4.01); expect(db(far[0], 24)).toBeCloseTo(-5.54, 1)
    const together = by(8).at(-1)
    expect(near.at(-1)).toBe(together); expect(far.at(-1)).toBe(together)
  })

  // Bug caught: a bot dancing on its own dropping its voice for the punchline, the notes written for the whole band.
  it('gives one bot playing by itself the same level from first note to last', () => {
    const { audio, context } = fixture()
    audio.hornTune(1, [seat(12)], 0); run(audio, context, 12)
    expect(audio.notes.length).toBeGreaterThan(4)
    expect(new Set(audio.notes.map((n: any) => n.level)).size).toBe(1)
  })

  // Bug caught: the end of a tune blurted out minutes later, when you come back from a pause.
  it('is over once the game has been paused', () => {
    const { audio, context } = fixture(), clock = vi.spyOn(performance, 'now').mockReturnValue(1000)
    try {
      audio.hornTune(2, [seat(1), seat(2)], 0); run(audio, context, 1)
      const before = audio.notes.length
      clock.mockReturnValue(61_000)
      run(audio, context, 12)
      expect(before).toBeGreaterThan(0); expect(audio.notes).toHaveLength(before)
    } finally { clock.mockRestore() }
  })

  // Bug caught: the setting leaving a tune half played, or not stopping the next one.
  it('stops when the setting is turned off, and starts none', () => {
    const { audio, context } = fixture()
    audio.hornTune(2, [seat(1), seat(2)], 0); run(audio, context, 1)
    botTunes.value = false
    const before = audio.notes.length
    run(audio, context, 5); audio.hornTune(1, [seat(1)], 0); run(audio, context, 5)
    expect(before).toBeGreaterThan(0); expect(audio.notes).toHaveLength(before)
  })
})
