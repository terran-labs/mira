/** Bots' horn tunes (#1023): the scores, and keeping time with the music. */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { GameAudio } from '../../src/audio'
import { HORN_TUNES, HornBandPlayer, hornTune, NOTE_GAP, pickHornTune, stepsPerBeat, type HornNote, type HornSound, type HornTune } from '../../src/audio/hornTunes'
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
/** Everything the band plays when nobody joins in. */
const alone = (tune: HornTune): HornNote[] => [...tune.notes, ...(tune.gap?.own ?? []).map(([beat, ...note]): HornNote => [tune.gap!.until + beat, ...note])]
/** The music writes its notes this long before they are heard; a honk answers what is heard. */
const AHEAD = .35
/** `honks` are when a horn nearby sounds, on the clock the notes are heard by, and whose it is; the degrees they were given come back. */
function perform(index: number, bots: number, bpm: number, theme = themes[0], honks: readonly (readonly [at: number, who?: number])[] = []) {
  const player = new HornBandPlayer(), notes: { bot: number; degree: number; upper: number; time: number; seconds: number }[] = []
  const sound: HornSound = (p, degree, upper, time, seconds) => notes.push({ bot: p()!.x, degree, upper, time, seconds })
  player.start(hornTune(index, theme), Array.from({ length: bots }, (_, i) => seat(i)), 0.4)
  const step = 15 / bpm
  const waiting = [...honks], given: (number | undefined)[] = []
  for (let i = 3; player.playing && i < 2000; i++) {
    while (waiting.length && waiting[0][0] <= i * step - AHEAD) { const [at, who = 0] = waiting.shift()!; given.push(player.honk(who, at)) }
    player.step(i * step, step, i % 16, sound, i * step - AHEAD)
  }
  return { notes, given, done: !player.playing, step }
}

afterEach(() => { botTunes.value = botTunes.def.default })

describe('horn tunes', () => {
  // Bug caught: a melody whose notes smear into one long honk, or one that drones on, at some world's tempo.
  it('keeps every note apart and is over before the room would allow another', () => {
    for (const { tune, bpms } of heard) for (const bpm of bpms) {
      const step = 15 / bpm, n = stepsPerBeat(tune, step), at = alone(tune).map(note => note[0] * n)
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
      expect(new Set(notes.map(n => n.time)).size).toBe(alone(hornTune(index, themes[0])!).length)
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

  // The bots stop before the "two bits" of Shave and a Haircut and leave them to the player (#1023).
  // Bugs caught: in slow music the second honk refused and played over by the band (at 78 a minute and
  // below, on the very beat), and no time to notice that the gap is yours.
  it('gives a player the two bits at every tempo, early, late or on the beat, and answers them', () => {
    for (const bpm of [58, 64, 78, 84, 88, 110]) {
      const [shave, , , , cut] = perform(1, 3, bpm).notes, beat = (cut.time - shave.time) / 3
      for (const [first, second] of [[0, 0], [-.04, -.04], [.04, .04], [.5, .5], [0, .4]]) {
        const at = [cut.time + 2 * beat + first, cut.time + 3 * beat + second], { notes, given, done } = perform(1, 3, bpm, themes[0], [[at[0]], [at[1]]])
        const where = `${bpm} a minute, ${first} and ${second} s late`
        expect(given, where).toEqual([-1, 0])
        const answer = notes.filter(n => n.time > cut.time)
        expect(answer[0].time, where).toBeGreaterThan(at[1])
        // The whole band answers with a chord climbing in three, not the note the player already played.
        expect(new Set(answer.map(n => n.time)).size, where).toBe(3)
        expect(done).toBe(true)
      }
    }
  })
  // Bug caught: two friends honking together, each taking the other's note.
  it('gives every player both notes, together or in turn', () => {
    const [shave, , , , cut] = perform(1, 3, 64).notes, beat = (cut.time - shave.time) / 3, two = cut.time + 2 * beat, bits = two + beat
    expect(perform(1, 3, 64, themes[0], [[two, 0], [two + .02, 7], [bits, 0], [bits + .02, 7]]).given).toEqual([-1, -1, 0, 0])
    // A friend's music runs up to half a bar ahead of ours. Bug caught: their two honks ending our turn before we had it.
    for (const bpm of [58, 78, 110]) for (const ahead of [.5, 1, 120 / bpm]) {
      const [first, , , , last] = perform(1, 3, bpm).notes, b = (last.time - first.time) / 3, due = [last.time + 2 * b, last.time + 3 * b]
      const honks = [[due[0] - ahead, 7], [due[1] - ahead, 7], [due[0], 0], [due[1], 0]].sort((x, y) => x[0] - y[0]) as [number, number][]
      const { given, notes } = perform(1, 3, bpm, themes[0], honks), where = `${bpm} a minute, a friend ${ahead} s ahead`
      expect(given.filter((_, i) => honks[i][1] === 0), where).toEqual([-1, 0])
      expect(notes.find(n => n.time > last.time)!.time, where).toBeGreaterThan(due[1])
      // Nor do they hurry us: we may come in as late as we could alone.
      const slow = [[due[0], 7], [due[1], 7], [due[0] + .6, 0], [due[1] + .6, 0]].sort((x, y) => x[0] - y[0]) as [number, number][]
      expect(perform(1, 3, bpm, themes[0], slow).given.filter((_, i) => slow[i][1] === 0), where).toEqual([-1, 0])
    }
    // Somebody honking for reasons of their own during the call has not used up anybody's note.
    expect(perform(1, 3, 64, themes[0], [[cut.time - beat, 7], [two, 0], [bits, 0]]).given).toEqual([undefined, -1, 0])
  })
  // Bug caught: a tune left hanging for ever, waiting for somebody who never honks, or honks only once.
  it('finishes by itself for whoever does not join in, or gives up half way', () => {
    const last = (r: ReturnType<typeof perform>) => new Set(r.notes.filter(n => n.time > r.notes[4].time).map(n => n.time)).size
    const quiet = perform(1, 3, 88), cut = quiet.notes[4].time, half = perform(1, 3, 88, themes[0], [[cut + .7]])
    expect(quiet.done).toBe(true); expect(last(quiet)).toBe(2)
    expect(half.given).toEqual([-1]); expect(half.done).toBe(true); expect(last(half)).toBe(1)
  })
  // Bug caught: your ordinary horn changing its note because some bots were in the middle of a tune.
  it('leaves a honk alone before the gap, after it, and in every other tune', () => {
    const [shave, , , , cut] = perform(1, 3, 88).notes, beat = (cut.time - shave.time) / 3
    expect(perform(1, 3, 88, themes[0], [[cut.time - beat], [cut.time + 5.2 * beat]]).given).toEqual([undefined, undefined])
    for (let index = 0; index < HORN_TUNES.length; index++) if (index !== 1) {
      expect(perform(index, 3, 88, themes[0], [[1], [2], [3], [4], [5], [6]]).given.every(d => d === undefined)).toBe(true)
    }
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
