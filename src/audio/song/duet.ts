/** Original camp tunes. Both players read the same phrase boundaries and
 * pulse. A beat is an eighth note. Degrees run up the scale from zero at
 * the long blade. A fractional beat is a grace stroke, with its own hand. */
import { hashU } from './compose'

/** First stroke strictly after the sampled time, including after a seek. */
export function upcoming(notes: readonly Contact[], time: number) {
  let lo = 0, hi = notes.length
  while (lo < hi) {
    const mid = (lo + hi) >>> 1
    if (notes[mid].time <= time) lo = mid + 1
    else hi = mid
  }
  return lo
}

/** A contact between frames gets one pose at its exact score time. Do not
 * replay missed notes on entry, a clock seek or a return from the background. */
export function contactTime(notes: readonly Contact[], previous: number, time: number) {
  if (!(time > previous && time - previous < .15)) return time
  const hit = notes[upcoming(notes, time) - 1]
  return hit && hit.time > previous ? hit.time : time
}

type Note = readonly [beat: number, degree: number]
type Tap = readonly [beat: number, rim: 0 | 1]
interface Tune {
  name: string
  eighth: number
  bar: number
  call: Note[]
  answer: Note[]
  turn: Note[]
  home: Note[]
  drum: Tap[]
}

export const tunes: readonly Tune[] = [
  {
    name: 'Lantern Snow', eighth: .32, bar: 8,
    call:   [[0, 0], [2, 2], [3, 3], [5, 4], [8, 3], [10, 2], [11, 1]],
    answer: [[0, 0], [2, 2], [3, 3], [5, 2], [8, 1], [9, 2], [11, 0]],
    turn:   [[0, 4], [1, 3], [3, 2], [5, 3], [7.5, 2], [8, 3], [10, 4]],
    home:   [[0, 0], [2, 2], [3, 3], [5, 2], [7, 1], [8, 0]],
    drum: [[0, 0], [3, 1], [6, 1], [8, 0], [10, 1]],
  },
  {
    name: 'Seal Tracks', eighth: .39, bar: 6,
    call:   [[0, 3], [1, 2], [2, 1], [3, 0], [6, 2], [7, 3], [8, 1]],
    answer: [[0, 3], [1, 2], [2, 1], [3, 0], [5, 1], [6, 2], [8, 0]],
    turn:   [[0, 2], [2, 3], [3, 4], [4, 3], [5, 2], [6, 1], [7.5, 2], [8, 3]],
    home:   [[0, 3], [1, 2], [2, 1], [3, 0], [5, 2], [6, 0]],
    drum: [[0, 0], [2, 1], [3, 1], [6, 0], [7, 1]],
  },
  {
    name: 'Blue Hour', eighth: .46, bar: 6,
    call:   [[0, 1], [2, 3], [4, 2], [5, 1], [6, 0], [8, 2]],
    answer: [[0, 1], [2, 3], [4, 2], [5, 1], [6, 0]],
    turn:   [[0, 2], [1, 3], [2, 4], [4, 3], [6, 2], [7, 3], [8, 1]],
    home:   [[0, 1], [2, 3], [3.5, 2], [4, 1], [6, 0]],
    drum: [[0, 0], [4, 1], [6, 0]],
  },
]

export interface Contact {
  time: number
  hand: 'L' | 'R'
  blade: number
  force: number
}
export type IceStroke = Contact & { until: number; phraseStart?: boolean }
export type DrumStroke = Contact & { blade: 0 | 1 }
export interface Duet { ice: IceStroke[]; drum: DrumStroke[] }

/** Compose whole eight bar pieces that fit while both hands are raised.
 * The seed chooses a starting tune and touch. Nothing depends on frame rate
 * or the time a listener arrived. Both instruments breathe after each line. */
export function duet(seed: number, start: number, end: number, first = Math.floor(hashU(seed, Math.floor(start)) * tunes.length)): Duet {
  const ice: IceStroke[] = [], drum: DrumStroke[] = []
  for (let piece = 0; start < end; piece++) {
    const tune = tunes[(first + piece) % tunes.length]
    const { bar, eighth } = tune
    const span = bar * 2 * eighth
    if (start + 4 * span > end) break
    for (const [line, melody] of [tune.call, tune.answer, tune.turn, tune.home].entries()) {
      const from = start + line * span
      // A little lift on offbeats and a gentler reply. Both hands follow
      // the same elastic clock, including the slight pull at the cadence.
      const at = (beat: number) => from + eighth * (beat + (beat % 2 === 1 ? .07 : 0) + (line === 3 && beat >= bar ? .15 : 0))
      const touch = (beat: number) => [1, .86, 1.04, .84][line] * (.94 + .09 * hashU(seed, Math.floor(from), beat * 2))
      const last = melody[melody.length - 1][0]
      for (const [i, [beat, degree]] of melody.entries()) {
        const accent = beat % 1 ? .4 : beat % bar === 0 ? .86 : beat === last ? .74 : beat % 2 ? .54 : .69
        const time = at(beat)
        const until = Math.min(time + 1.05, i + 1 < melody.length ? at(melody[i + 1][0]) : Infinity)
        ice.push({ time, hand: ice.length % 2 ? 'L' : 'R', blade: 4 - degree, force: accent * touch(beat), until, phraseStart: i === 0 })
      }
      for (const [beat, blade] of tune.drum) {
        // A soft anticipation before the second downbeat of the lifted line.
        if (line === 2 && beat === bar) {
          const fill = bar - .75
          drum.push({ time: at(fill), hand: 'R', blade: 1, force: .3 * touch(fill) })
        }
        if (beat > last || (line === 3 && beat > 0 && beat < bar)) continue
        const force = (blade ? .38 : beat ? .58 : .7) * touch(beat)
        drum.push({ time: at(beat), hand: blade ? 'L' : 'R', blade, force })
      }
    }
    start += 4 * span + 3
  }
  return { ice, drum }
}
