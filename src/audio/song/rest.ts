/**
 * When a song leaves room to talk (#1087). Pure, on the song's own clock, with no audio behind
 * it: a camp can plan its small talk in the gaps, and every player hears it at the same moment.
 */
import { PART_PULSE, songNotes, tribeOf, type SongNote, type Tribe } from './compose'
import { YETI } from './people'

export interface SongRest {
  /** Song seconds the singing stops. Already past while that rest is under way. */
  start: number
  /** Seconds until somebody sings again. 0 for a people who never rest. */
  length: number
  /** The verse it falls in, counted from song time 0. The Yetis rest once a verse. */
  slot: number
}

const notes: SongNote[] = []
let kept: Tribe | undefined, from = 0, start = 0, end = 0, slot = 0

/** The rest under way at song time `t`, or else the next one. The struck pulse goes on through it. */
export function nextRest(tribe: Tribe, t: number, out: SongRest): SongRest {
  out.start = Infinity; out.length = 0; out.slot = 0
  if (!Number.isFinite(t)) return out
  // Asked every frame, it is worked out once a verse.
  if (tribe !== kept || !(t >= from && t < end)) {
    const { bar, people: { form } } = tribe, here = Math.floor(t / bar)
    const kind = (b: number) => form[b - Math.floor(b / form.length) * form.length]
    if (!form.includes('rest') || form.every(k => k === 'rest')) return out
    // The last line can end in the bar before its rest, so a rest just gone may be the one under way.
    for (let b = here - form.length; ; b++) {
      if (kind(b) !== 'rest' || kind(b - 1) === 'rest') continue
      let to = b + 1
      while (kind(to) === 'rest') to++
      start = b * bar
      slot = Math.floor(b / form.length)
      let n = songNotes(tribe, (b - 1) * bar - tribe.step, b * bar, notes), quiet = -Infinity
      for (let i = 0; i < n; i++) if (notes[i].part !== PART_PULSE) quiet = Math.max(quiet, notes[i].time + notes[i].dur)
      if (quiet > -Infinity) start = quiet
      end = Infinity
      n = songNotes(tribe, b * bar, (to + 1) * bar, notes)
      for (let i = 0; i < n; i++) if (notes[i].part !== PART_PULSE) end = Math.min(end, notes[i].time)
      if (end === Infinity) end = to * bar
      if (end > t) break
    }
    kept = tribe; from = t
  }
  out.start = start; out.length = Math.max(0, end - start); out.slot = slot
  return out
}

/**
 * The same for a Yeti camp: its seed, and its shared gesture time (room seconds plus the
 * gathering's phase), as `yetiSpeechAt` takes them.
 */
export function yetiSongRest(seed: number, seconds: number, out: SongRest): SongRest {
  return nextRest(tribeOf(YETI, seed), seconds, out)
}
