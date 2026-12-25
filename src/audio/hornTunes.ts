/**
 * The tunes bots play on their horns (issue 1023), and the player that times them.
 *
 * The owner, 24 December 2026: "Sometimes when bots are following each other around and doing
 * silly little dances and things, you should teach them to play their horns in actual simple
 * musical scores."
 *
 * A tune is a short list of notes as scale degrees and beats, so it lands in whatever key and
 * tempo the listener's own music is in: the same tune turns minor in a minor world. Its parts
 * are passed along the line of bots, each sounded from its own vehicle, and the last notes are
 * everyone together. The melodies are old and out of copyright, and the first is the world's
 * own theme. Nothing here is a recording: each note is the game's horn (Cues.ts) at a pitch.
 */
import { CUE_NEAR } from './Cues'
import type { WorldTheme } from './score/WorldThemes'

/** Every bot in the band, spread over a chord built on the note. */
export const ALL = -1
/** Beat, scale degree above the tonic (0 is the tonic, 7 an octave up), length in beats, and which bot. */
export type HornNote = readonly [beat: number, degree: number, length: number, part: number]
/**
 * A gap the band leaves for whoever is listening to fill on their own horn. The melody stops, and
 * each honk is the next note of it. Nobody has to: the band waits a little and finishes alone.
 */
export interface HornGap {
  /** The notes their honks land on, in turn, as scale degrees. */
  readonly degrees: readonly number[]
  /** The beat from which a honk is one of those notes, the first on which the band answers, and the one on which it gives up waiting. */
  readonly from: number
  readonly due: number
  readonly until: number
  /** The band's own ending, counted from when it comes in. A note already honked is left out. */
  readonly own: readonly HornNote[]
  /** What it plays back once every note is filled, counted the same way. */
  readonly cheer: readonly HornNote[]
}
export interface HornTune {
  readonly title: string
  /** Seconds a beat lasts when there is no music to keep time with. */
  readonly beat: number
  /** Only in these months, 1 to 12, on the host's calendar. */
  readonly months?: readonly number[]
  readonly notes: readonly HornNote[]
  readonly gap?: HornGap
}

/** Notes in a row, one after the next from `at`: degrees with their lengths in beats. */
function line(at: number, part: number, ...notes: readonly (readonly [degree: number, length: number])[]): HornNote[] {
  let beat = at
  return notes.map(([degree, length]) => { const note: HornNote = [beat, degree, length, part]; beat += length; return note })
}

const SHAVE: HornTune = {
  title: 'Shave and a Haircut', beat: .5,
  // One bot calls and stops, as anyone who knows the joke would. The two bits are yours; if you
  // leave them until the next bar, everyone answers for you.
  notes: line(0, 0, [0, 1], [-3, .5], [-3, .5], [-2, 1], [-3, 1]),
  gap: { degrees: [-1, 0], from: 3.5, due: 7, until: 8, own: line(0, ALL, [-1, 1], [0, 1]), cheer: line(0, ALL, [0, .5], [2, .5], [4, 1]) },
}
/** By index, which is what travels: add at the end, never reorder. Index 0 is the world's own theme. */
export const HORN_TUNES: readonly (HornTune | null)[] = [
  null,
  SHAVE,
  {
    // Each phrase is sung twice, so the next bot in line answers the one before.
    title: 'Frère Jacques', beat: .42,
    notes: [
      ...line(0, 0, [0, 1], [1, 1], [2, 1], [0, 1]), ...line(4, 1, [0, 1], [1, 1], [2, 1], [0, 1]),
      ...line(8, 2, [2, 1], [3, 1], [4, 2]), ...line(12, 3, [2, 1], [3, 1], [4, 2]),
      ...line(16, 0, [0, 1], [-3, 1], [0, 2]), ...line(20, ALL, [0, 1], [-3, 1], [0, 2]),
    ],
  },
  {
    // Beethoven's melody, a bar to each bot.
    title: 'Ode to Joy', beat: .42,
    notes: [
      ...line(0, 0, [2, 1], [2, 1], [3, 1], [4, 1]), ...line(4, 1, [4, 1], [3, 1], [2, 1], [1, 1]),
      ...line(8, 2, [0, 1], [0, 1], [1, 1], [2, 1]), ...line(12, 3, [1, 1], [0, 1]), [14, 0, 2, ALL],
    ],
  },
  {
    // The one every novelty car horn plays. It starts half a beat in, so its long notes land on the beat.
    title: 'La Cucaracha', beat: .5,
    notes: [
      ...line(.5, 0, [-3, .5], [-3, .5], [-3, .5], [0, 1.5], [2, 1]),
      ...line(4.5, 1, [-3, .5], [-3, .5], [-3, .5], [0, 1.5], [2, 1]),
      ...line(10, 2, [0, 1.5], [0, .5], [-1, .5], [-1, .5], [-2, .5], [-2, .5]), [14, -3, 1.5, ALL],
    ],
  },
  {
    title: 'Jingle Bells', beat: .4, months: [12],
    notes: [
      ...line(0, 0, [2, 1], [2, 1], [2, 2]), ...line(4, 1, [2, 1], [2, 1], [2, 2]),
      ...line(8, 2, [2, 1], [4, 1], [0, 1.5], [1, .5]), [12, 2, 2, ALL],
    ],
  },
]

/**
 * Tune `index` for a listener whose music is on `theme`, or null for one this build does not have. The
 * world's own tune is its theme's call, played by the first bot, and its closing phrase by the
 * second, in the sixteenths the music itself is written in. Where a world has no theme, or its
 * music is off, that is Shave and a Haircut instead.
 */
export function hornTune(index: number, theme: WorldTheme | null): HornTune | null {
  if (index !== 0) return HORN_TUNES[index] ?? null
  if (!theme) return SHAVE
  const [call, , close] = theme.phrases
  return {
    title: theme.title, beat: .15,
    notes: [
      ...call.map(([step, degree, gate]): HornNote => [step, degree, gate, 0]),
      ...close.map(([step, degree, gate], i): HornNote => [32 + step, degree, gate, i === close.length - 1 ? ALL : 1]),
    ],
  }
}

/** Which tune next: any that fits the month, but never the one just played. `random` is 0 to 1. */
export function pickHornTune(random: number, last: number, month: number): number {
  const open = HORN_TUNES.flatMap((tune, i) => i !== last && (!tune?.months || tune.months.includes(month)) ? [i] : [])
  return open[Math.min(open.length - 1, Math.max(0, Math.floor(random * open.length)))]
}

/** The least time between two notes, seconds: closer and one honk runs into the next. A little more, and several worlds play Jingle Bells at half its pace. */
export const NOTE_GAP = .15
/** The longest a horn is held, seconds. */
const HOLD_MAX = .6

/**
 * Sixteenths of the music in one beat of the tune: the count that comes nearest the tune's own
 * pace while keeping its notes apart and each on a sixteenth.
 */
export function stepsPerBeat(tune: HornTune, step: number): number {
  let gap = Infinity, grid = 1
  for (let i = 0; i < tune.notes.length; i++) {
    const beat = tune.notes[i][0]
    if (beat % 1) grid = .5
    if (i) gap = Math.min(gap, beat - tune.notes[i - 1][0])
  }
  let best = 8, off = Infinity
  for (const n of [1, 2, 4, 8]) {
    if (n * grid < 1 || n * gap * step < NOTE_GAP) continue
    const far = Math.abs(Math.log2(n * step / tune.beat))
    if (far < off) { off = far; best = n }
  }
  return best
}

/** One bot: where its horn is now, or undefined when it has gone or is not to be heard. */
export type HornPlayer = () => { x: number; y: number; z: number } | undefined
/** Sound one horn: whose, its two notes as scale degrees, when on the audio clock, for how long, and whether it is the only horn on that note. */
export type HornSound = (player: HornPlayer, degree: number, upper: number, time: number, seconds: number, alone: boolean) => void

/** The most a reply is lifted, and how far under the first bot's horn it may be before it is: 4 dB. */
const REPLY = 10 ** (4 / 20)
/**
 * How much to lift a reply so that the melody is not lost with distance as it passes down the
 * line: by ear, the third bot's part vanished behind the music. Not for the notes everyone plays,
 * which carry anyway. Distances in metres from the listener, the first bot's and this one's.
 */
export function replyLift(first: number, own: number): number {
  const loud = (metres: number): number => CUE_NEAR / Math.max(CUE_NEAR, metres) // The positioned cues' own falloff.
  return Math.min(REPLY, Math.max(1, loud(first) / REPLY / loud(own)))
}

/** The local player's place among the horns sounding. Players in a room are numbered from 1. */
export const OWN_HORN = 0
/** After one honk of two, how late the next may be, seconds, before the band plays it instead. */
const HONK_LATE = .6

/** Times one tune, a sixteenth at a time. It keeps no clock of its own: the music's steps drive it. */
export class HornBandPlayer {
  private tune: HornTune | null = null
  /** What is being played: the tune's notes, then its ending, whose beats count from `from`. */
  private notes: readonly HornNote[] = []
  private from = 0
  private players: readonly HornPlayer[] = []
  private startAt = 0
  private perBeat = 0
  private count = 0
  private next = 0
  /** When the last step it was given ends and how long it was: where a clock of our own carries on from. */
  private until = 0
  private seconds = 0
  /** The gap in the tune: when it opens on the audio clock, how many of its notes each horn has had and when it last sounded, and whether the band has moved on. */
  private opens = Infinity
  private readonly taken = new Map<number, { had: number; at: number }>()
  private closed = false

  get playing(): boolean { return this.tune !== null }
  /** The first bot in line, who leads. */
  get first(): HornPlayer | undefined { return this.players[0] }

  start(tune: HornTune | null, players: readonly HornPlayer[], startAt: number): void {
    if (!tune || !players.length || !Number.isFinite(startAt)) return
    this.tune = tune; this.notes = tune.notes; this.players = players; this.startAt = startAt
    this.perBeat = this.count = this.next = this.until = this.seconds = this.from = 0
    this.opens = Infinity; this.closed = false; this.taken.clear()
  }

  stop(): void { this.tune = null; this.players = [] }

  /**
   * Horn `who` sounds at `now` on the audio clock. If the band has left it a note, the degree that
   * is. Every horn has the whole gap to itself: two players honking together both land on the melody.
   */
  honk(who: number, now: number): number | undefined {
    const gap = this.tune?.gap, had = this.taken.get(who)?.had ?? 0
    if (!gap || this.closed || !(now >= this.opens) || had >= gap.degrees.length) return undefined
    this.taken.set(who, { had: had + 1, at: now })
    return gap.degrees[had]
  }

  /**
   * The melody has stopped at its gap: whether the band comes in on this step, and with what. Notes
   * are written up to a third of a second before they are heard, and a honk answers what is heard, so
   * how long to wait for one goes by `now` and only where an answer lands goes by the step's `time`.
   * Another player's music, and so their honks, may be a beat ahead of ours: theirs never end our turn.
   */
  private comeIn(gap: HornGap, time: number, now: number): boolean {
    if (this.count % this.perBeat !== 0 || this.count < (this.taken.has(OWN_HORN) ? gap.due : gap.until) * this.perBeat) return false
    const beat = this.perBeat * this.seconds
    let most = 0
    for (const { had, at } of this.taken.values()) {
      if (had < gap.degrees.length ? now < at + beat + HONK_LATE : time < at + beat * .75) return false
      most = Math.max(most, had)
    }
    this.closed = true; this.next = 0
    this.notes = most < gap.degrees.length ? gap.own.slice(most) : gap.cheer
    this.from = this.count / this.perBeat - this.notes[0][0]
    return true
  }

  /** One sixteenth of the music, `seconds` long from `time`, written at `now`; `position` counts them from a bar line. */
  step(time: number, seconds: number, position: number, sound: HornSound, now = time): void {
    const tune = this.tune
    if (!tune) return
    this.until = time + seconds; this.seconds = seconds
    if (!this.perBeat) {
      // Wait for the half bar, so the tune falls in with the music.
      if (time < this.startAt || position % 8 !== 0) return
      this.perBeat = stepsPerBeat(tune, seconds)
      if (tune.gap) this.opens = time + tune.gap.from * this.perBeat * seconds
    }
    if (this.next >= this.notes.length && !(tune.gap && this.comeIn(tune.gap, time, now))) { this.count++; return }
    while (this.next < this.notes.length && (this.from + this.notes[this.next][0]) * this.perBeat <= this.count) {
      const [, degree, length, part] = this.notes[this.next++]
      const hold = Math.min(HOLD_MAX, Math.max(NOTE_GAP, length * this.perBeat * seconds * .8)), n = this.players.length
      if (part !== ALL) sound(this.players[part % n], degree, degree + 2, time, hold, true)
      // Together, three horns share the chord on this note: its lower two notes, its upper two, and its outer two.
      else for (let i = 0; i < n && i < 3; i++) {
        const low = i === 1 ? degree + 2 : i === 2 ? degree - 3 : degree
        sound(this.players[i], low, i === 2 ? degree : low + 2, time, hold, n === 1)
      }
    }
    this.count++
    if (this.next >= this.notes.length && (!tune.gap || this.closed)) this.stop()
  }

  /**
   * With no music playing: the same steps from a steady clock, as far as `ahead` seconds from
   * `now`, at the tune's own pace. Music turned off part way through leaves the pace it had.
   */
  free(now: number, ahead: number, sound: HornSound): void {
    while (this.tune) {
      const time = Math.max(this.until, this.startAt, now)
      if (time >= now + ahead) return
      this.step(time, this.perBeat ? this.seconds : this.tune.beat / 4, 0, sound, now)
    }
  }
}
