/**
 * Songs by rule (#1087): what a tribe sings, as a pure function of its people, its seed and the
 * song's clock. No audio here. Two players in one room hand this the same seed and the same room
 * time and get the same notes, whatever their frame rates, so they hear the same verse together.
 *
 * A tribe (tribeOf) owns, from its seed alone:
 *  - a scale of five or six pitches in unequal steps across a slightly stretched or squeezed
 *    octave, redrawn until it is not a subset of the twelve equal semitones;
 *  - a drone on its root and on whichever of its pitches lies nearest a fifth;
 *  - a bar of 7 to 13 steps and a pattern of strokes across it;
 *  - a small pool of call and answer motifs and one refrain.
 *
 * A verse walks the people's form, a bar per section: a caller's line, the group's answer
 * (picking up on the caller's last pitch a step early, so the two overlap), a second call, an
 * answer, the refrain, a rest. Each verse picks its calls and answers from the pool and varies
 * them (moved a scale degree, the tail left hanging, the last note held). The refrain is never
 * varied: it is what a listener learns to recognise.
 */
import type { SongPeople, SongSection } from './people'

export const PART_CALL = 0
export const PART_ANSWER = 1
export const PART_REFRAIN = 2
export const PART_PULSE = 3

/** A uniform number in [0, 1) from three integers. Non-finite inputs count as 0. */
export function hashU(seed: number, a: number, b = 0): number {
  let h = Number.isFinite(seed) ? seed | 0 : 0
  h = Math.imul(h ^ (h >>> 16), 0x7feb352d)
  h ^= Math.imul(((Number.isFinite(a) ? a | 0 : 0) + 0x9e3779b9) | 0, 0x85ebca6b)
  h = Math.imul(h ^ (h >>> 15), 0x846ca68b)
  h ^= Math.imul(((Number.isFinite(b) ? b | 0 : 0) + 0x165667b1) | 0, 0xc2b2ae35)
  h = Math.imul(h ^ (h >>> 16), 0x45d9f3b)
  return ((h ^ (h >>> 13)) >>> 0) / 4294967296
}

const lerp = (range: readonly [number, number], u: number) => range[0] + (range[1] - range[0]) * u
const pick = (range: readonly [number, number], u: number) => Math.min(range[1], range[0] + Math.floor(u * (range[1] - range[0] + 1)))

export interface Motif {
  n: number
  /** Step each note starts on, from the bar's first step. -1 is a pickup in the bar before. */
  start: Int8Array
  len: Uint8Array
  /** Scale degree; the tribe's octave is every `cents.length` degrees. */
  degree: Int8Array
  /** Index into the tribe's syllables. */
  syl: Uint8Array
}

export interface Tribe {
  people: SongPeople
  seed: number
  /** Cents above the root of each degree; the first is 0. */
  cents: number[]
  /** The tribe's octave in cents. */
  octave: number
  rootHz: number
  /** The drone's two pitches (Hz) and the slow beat inside each (Hz). */
  droneHz: [number, number]
  droneBeat: [number, number]
  /** Degree of the drone's upper pitch. */
  fifth: number
  /** Seconds per step, steps per bar, seconds per bar and per verse. */
  step: number
  steps: number
  bar: number
  verse: number
  /** Per step: 0 nothing, 1 a low stroke, 2 a high one. Empty for a people without a pulse. */
  pulse: Uint8Array
  calls: Motif[]
  answers: Motif[]
  refrain: Motif
  /** [onset, vowel] indices into the people's tongue. The refrain's words come first. */
  syllables: (readonly [number, number])[]
  refrainSyllables: number
}

export interface SongNote {
  /** Song seconds. */
  time: number
  dur: number
  /** Scale degree, or for a stroke 1 low and 2 high. */
  degree: number
  part: number
  syl: number
  /** The phrase's last note: held a little, and the breath after it. */
  last: boolean
}

/** Every degree's distance from the nearest equal semitone, counted when 25 cents or more. */
function strange(cents: readonly number[]): boolean {
  let off = 0
  for (let i = 1; i < cents.length; i++) {
    const r = ((cents[i] % 100) + 100) % 100
    if (Math.min(r, 100 - r) >= 25) off++
  }
  return off >= 2
}

function buildScale(people: SongPeople, seed: number): { cents: number[]; octave: number } {
  const n = pick(people.scale.degrees, hashU(seed, 100))
  const [lo, hi] = people.scale.step
  for (let attempt = 0; attempt < 32; attempt++) {
    const octave = lerp(people.scale.octave, hashU(seed, 101, attempt))
    let sum = 0
    const w: number[] = []
    for (let i = 0; i < n; i++) { w.push(1 + 2.2 * hashU(seed, 110 + i, attempt)); sum += w[i] }
    const cents = [0]
    let ok = true
    for (let i = 0; i < n; i++) {
      const size = (w[i] / sum) * octave
      if (size < lo || size > hi) ok = false
      if (i < n - 1) cents.push(cents[i] + size)
    }
    if (ok && strange(cents)) return { cents, octave }
  }
  // No draw passed (rare): five equal steps, or six alternating narrow and wide. Neither sits on
  // the semitone grid.
  const octave = people.scale.octave[0], cents = [0]
  for (let i = 0; i < n - 1; i++) cents.push(cents[i] + (n === 5 ? octave / 5 : (i % 2 ? 8 : 5) * octave / (n * 6.5)))
  return { cents, octave }
}

const clampInt = (v: number, lo: number, hi: number) => (v < lo ? lo : v > hi ? hi : v)

function makeMotif(people: SongPeople, seed: number, salt: number, kind: SongSection, steps: number, degrees: number, fifth: number, syllables: number, refrainSyllables: number, wordEnds: readonly number[]): Motif {
  const u = (k: number) => hashU(seed, salt, k)
  const starts: number[] = [], lens: number[] = []
  // A call leaves room at the end for the answer to come in; every line leaves a breath.
  const limit = steps - 2 - (kind === 'call' ? Math.floor(u(1) * 2) : 0)
  let pos = kind === 'answer' ? -1 : 0
  for (let i = 0; pos < limit && i < 24; i++) {
    let len = 1 + Math.floor(u(10 + i) ** 1.6 * people.longest)
    if (pos + len > limit) len = limit - pos
    if (limit - (pos + len) === 1) len++
    starts.push(pos); lens.push(len); pos += len
  }
  // A refrain has room for its first word: a short bar can draw one long note, which is split.
  while (kind === 'refrain' && starts.length < (wordEnds[0] ?? 1)) {
    const long = lens.indexOf(Math.max(...lens)), first = lens[long] >> 1
    if (first < 1) break
    starts.splice(long + 1, 0, starts[long] + first); lens.splice(long, 1, first, lens[long] - first)
  }
  const n = starts.length
  // The last note is never a short one.
  if (n > 1 && lens[n - 1] < 2) { lens[n - 2] = Math.max(1, lens[n - 2] - 1); starts[n - 1]--; lens[n - 1]++ }
  const degree = new Int8Array(n)
  if (kind === 'call') {
    // Starts near the top and falls, coming to rest above the root.
    let d = degrees + Math.floor(u(2) * 3) - 1
    for (let i = 0; i < n; i++) {
      degree[i] = d
      const r = u(40 + i)
      d = clampInt(d + (r < 0.42 ? -1 : r < 0.62 ? -2 : r < 0.8 ? 0 : 1), 1, degrees + 3)
    }
    degree[n - 1] = u(3) < 0.5 ? fifth : clampInt(2 + Math.floor(u(4) * 2), 1, degrees - 1)
  } else if (kind === 'answer') {
    // Lower, moving by step, home on the root.
    let d = fifth
    for (let i = 0; i < n; i++) {
      degree[i] = d
      const r = u(40 + i)
      d = clampInt(d + (r < 0.45 ? -1 : r < 0.7 ? 0 : 1), 0, degrees)
    }
    degree[n - 1] = 0
  } else {
    // The refrain rises to one peak and comes home.
    const peak = degrees - 1 + Math.floor(u(2) * 2), top = Math.max(1, Math.floor(n * (0.35 + 0.25 * u(3))))
    for (let i = 0; i < n; i++) {
      const t = i <= top ? i / top : 1 - (i - top) / Math.max(1, n - 1 - top)
      degree[i] = clampInt(Math.round(t * peak + (u(40 + i) - 0.5) * 1.2), 0, degrees + 2)
    }
    degree[0] = u(5) < 0.5 ? 0 : fifth
    degree[n - 1] = 0
  }
  const syl = new Uint8Array(n)
  // The refrain sings whole words: notes left over after the last one that fits hold its last syllable.
  const rounds = n - n % refrainSyllables
  let whole = rounds
  for (const end of wordEnds) if (rounds + end <= n) whole = Math.max(whole, rounds + end)
  if (whole === 0) whole = n
  for (let i = 0; i < n; i++) {
    syl[i] = kind === 'refrain' ? Math.min(i, whole - 1) % refrainSyllables : refrainSyllables + Math.floor(u(70 + i) * (syllables - refrainSyllables))
  }
  return { n, start: Int8Array.from(starts), len: Uint8Array.from(lens), degree, syl }
}

const tribes = new Map<string, Tribe>()
/** The tribe asked for last: the frame loop asks for the same one every time, without building a key. */
let lastTribe: Tribe | undefined

/** The tribe of `people` with `seed`. Built once and kept; always finite. */
export function tribeOf(people: SongPeople, seed: number): Tribe {
  const s = Number.isFinite(seed) ? seed | 0 : 0
  if (lastTribe && lastTribe.seed === s && lastTribe.people === people) return lastTribe
  const key = `${people.id}:${s}`
  const kept = tribes.get(key)
  if (kept && kept.people === people) return lastTribe = kept
  const { cents, octave } = buildScale(people, s)
  const degrees = cents.length
  let fifth = 1
  for (let i = 1; i < degrees; i++) if (Math.abs(cents[i] - 700) < Math.abs(cents[fifth] - 700)) fifth = i
  const rootHz = lerp(people.root, hashU(s, 120))
  const step = lerp(people.step, hashU(s, 121))
  const steps = pick(people.bar, hashU(s, 122))
  const pulse = new Uint8Array(people.pulse ? steps : 0)
  if (people.pulse) {
    const strokes = Math.min(steps, pick(people.pulse.strokes, hashU(s, 123)))
    // Strokes spread as evenly as an odd bar allows, the first on the bar's first step.
    for (let i = 0; i < steps; i++) if ((i * strokes) % steps < strokes) pulse[i] = i === 0 || hashU(s, 130, i) < 0.4 ? 1 : 2
  }
  const tongue = people.tongue
  const syllables: (readonly [number, number])[] = []
  const wordEnds: number[] = []
  for (const word of tongue.refrainWords(s)) { for (const syllable of word) syllables.push(syllable); wordEnds.push(syllables.length) }
  const refrainSyllables = Math.max(1, syllables.length)
  if (!syllables.length) syllables.push([0, 0])
  const open: number[] = []
  for (let i = 0; i < tongue.vowels.length; i++) if (i !== tongue.hum) open.push(i)
  for (let i = 0; i < 8; i++) {
    syllables.push([Math.floor(hashU(s, 140, i) * tongue.onsets.length), open.length ? open[Math.floor(hashU(s, 141, i) * open.length)] : 0])
  }
  const motif = (salt: number, kind: SongSection) => makeMotif(people, s, salt, kind, steps, degrees, fifth, syllables.length, refrainSyllables, wordEnds)
  const calls: Motif[] = [], answers: Motif[] = []
  for (let i = 0; i < Math.max(1, people.pool.calls); i++) calls.push(motif(200 + i, 'call'))
  for (let i = 0; i < Math.max(1, people.pool.answers); i++) answers.push(motif(300 + i, 'answer'))
  const tribe: Tribe = {
    people, seed: s, cents, octave, rootHz, fifth,
    droneHz: [rootHz, rootHz * 2 ** (cents[fifth] / 1200)],
    droneBeat: [0.12 + 0.3 * hashU(s, 124), 0.12 + 0.3 * hashU(s, 125)],
    step, steps, bar: step * steps, verse: step * steps * people.form.length,
    pulse, calls, answers, refrain: motif(400, 'refrain'), syllables, refrainSyllables,
  }
  if (tribes.size > 64) tribes.clear()
  tribes.set(key, tribe)
  return lastTribe = tribe
}

/** Hz of a scale degree. Degrees below 0 and above the scale wrap into the tribe's octaves. */
export function degreeHz(tribe: Tribe, degree: number): number {
  const n = tribe.cents.length, d = Number.isFinite(degree) ? Math.round(degree) : 0
  const octave = Math.floor(d / n)
  return tribe.rootHz * 2 ** ((octave * tribe.octave + tribe.cents[d - octave * n]) / 1200)
}

/** The variation a verse applies to one of its bars. Written into `v`; no allocation. */
interface Variant { motif: Motif | null; shift: number; drop: boolean; hold: boolean }
const variant: Variant = { motif: null, shift: 0, drop: false, hold: false }
function variantOf(tribe: Tribe, bar: number, out: Variant): Variant {
  const form = tribe.people.form, verse = Math.floor(bar / form.length), section = bar - verse * form.length
  const kind = form[section]
  const u = (k: number) => hashU(tribe.seed, 9000 + section * 16 + k, verse)
  out.shift = 0; out.drop = out.hold = false
  if (kind === 'rest') { out.motif = null; return out }
  if (kind === 'refrain') { out.motif = tribe.refrain; return out }
  const pool = kind === 'call' ? tribe.calls : tribe.answers
  out.motif = pool[Math.floor(u(0) * pool.length)]
  const r = u(1)
  out.shift = r < 0.22 ? 1 : r < 0.42 ? -1 : 0
  if (kind === 'call' && out.motif.n > 2) {
    const t = u(2)
    out.drop = t < 0.25
    out.hold = t >= 0.25 && t < 0.5
  }
  return out
}

const pickupFrom: Variant = { motif: null, shift: 0, drop: false, hold: false }

function note(out: SongNote[], count: number): SongNote {
  return out[count] ?? (out[count] = { time: 0, dur: 0, degree: 0, part: 0, syl: 0, last: false })
}

/** The longest window songNotes will fill in one call, in seconds. */
export const SONG_WINDOW_MAX = 600

/**
 * Every note and stroke that starts in song time [from, to), into `out` (reused, grown only
 * when a window holds more notes than any before). Returns how many. The same tribe and the
 * same window give the same notes, and a window split anywhere gives the same notes in two parts.
 */
export function songNotes(tribe: Tribe, from: number, to: number, out: SongNote[]): number {
  if (!Number.isFinite(from) || !Number.isFinite(to) || !(to > from)) return 0
  const end = Math.min(to, from + SONG_WINDOW_MAX)
  const { bar, step, steps, people } = tribe
  const form = people.form, degrees = tribe.cents.length
  let count = 0
  // A pickup starts in the bar before its own, so look one bar past the window.
  const first = Math.floor(from / bar), last = Math.floor(end / bar) + 1
  for (let b = first; b <= last; b++) {
    const t0 = b * bar
    const section = b - Math.floor(b / form.length) * form.length, kind = form[section]
    if (tribe.pulse.length && b < last) {
      // One bar in four leaves a stroke out, never the first: the hand is a person's, not a clock's.
      const skip = hashU(tribe.seed, 8000, b) < 0.25 ? 1 + Math.floor(hashU(tribe.seed, 8001, b) * (steps - 1)) : -1
      for (let i = 0; i < steps; i++) {
        if (!tribe.pulse[i] || i === skip) continue
        const time = t0 + i * step
        if (time < from || time >= end) continue
        const n = note(out, count++)
        n.time = time; n.dur = step; n.degree = tribe.pulse[i]; n.part = PART_PULSE; n.syl = 0; n.last = false
      }
    }
    const v = variantOf(tribe, b, variant)
    const m = v.motif
    if (!m) continue
    const part = kind === 'call' ? PART_CALL : kind === 'answer' ? PART_ANSWER : PART_REFRAIN
    const sung = v.drop ? m.n - 1 : m.n
    for (let i = 0; i < sung; i++) {
      const time = t0 + m.start[i] * step
      if (time < from || time >= end) continue
      const final = i === sung - 1
      let degree = m.degree[i], len = m.len[i]
      if (part === PART_ANSWER) {
        // The group comes in on the caller's last pitch, then goes its own way home.
        if (i === 0 && m.start[0] < 0 && form[(section + form.length - 1) % form.length] === 'call') {
          const c = variantOf(tribe, b - 1, pickupFrom), cm = c.motif!
          degree = clampInt(cm.degree[c.drop ? cm.n - 2 : cm.n - 1] + c.shift, 0, degrees + 3)
        } else if (!final) degree = clampInt(degree + v.shift, 0, degrees + 1)
      } else if (part === PART_CALL) {
        degree = clampInt(degree + v.shift, 1, degrees + 4)
        if (v.hold && final) len += 1
      }
      const n = note(out, count++)
      n.time = time; n.dur = len * step; n.degree = degree; n.part = part; n.syl = m.syl[i]; n.last = final
    }
  }
  return count
}

/**
 * Who calls: among the seated, the one the tribe's seed favours, and an adult if there is one.
 * Stable while others come and go. -1 with nobody seated.
 */
export function callerOf(tribe: Tribe, singers: readonly { size: number; seated: boolean }[]): number {
  let best = -1, bestScore = Infinity
  for (let i = 0; i < singers.length; i++) {
    if (!singers[i].seated) continue
    const score = hashU(tribe.seed, 500, i) + (singers[i].size < tribe.people.childBelow ? 1 : 0)
    if (score < bestScore) { bestScore = score; best = i }
  }
  return best
}

/**
 * Whether a singer sings a part. One alone hums every line to themself; with company a caller
 * calls, the group answers, and everyone sings the refrain.
 */
export function sings(part: number, isCaller: boolean, seatedCount: number): boolean {
  if (seatedCount <= 0 || part === PART_PULSE) return false
  if (part === PART_REFRAIN || seatedCount < 2) return true
  return part === PART_CALL ? isCaller : !isCaller
}

export interface SungNote {
  hz: number
  /** Seconds this singer lands after the note's time: a group is never exactly together. */
  late: number
  /** Cents this singer sits off the pitch. */
  detune: number
}

/** How singer `index` of `size` (0 child to 1 largest adult) sings `n`. Pure and finite. */
export function sungNote(tribe: Tribe, index: number, size: number, n: SongNote, isCaller: boolean, out: SungNote): SungNote {
  const people = tribe.people, degrees = tribe.cents.length
  let degree = n.degree
  if (!isCaller && n.part !== PART_CALL && hashU(tribe.seed, 600, index) < people.parallel) degree += 2
  if ((Number.isFinite(size) ? size : 1) < people.childBelow) degree += degrees
  out.hz = degreeHz(tribe, degree)
  out.late = n.part === PART_CALL ? 0 : people.loose * (0.25 * hashU(tribe.seed, 601, index) + 0.75 * hashU(tribe.seed, 602 + index, Math.round(n.time * 16)))
  out.detune = (hashU(tribe.seed, 603, index) - 0.5) * 22
  return out
}

export interface SingerPose {
  /** 0 silent to 1 in full voice. */
  singing: number
  /** 0 the tribe's lowest sung pitch to 1 its highest. */
  pitch: number
  /** 0 a closed mouth to 1 wide open. */
  open: number
  /** PART_CALL, PART_ANSWER, PART_REFRAIN, or -1 while silent. */
  part: number
  /** 0..1 through the current step, for a nod or a sway on the pulse. */
  beat: number
  /** 0..1 through the current bar. */
  bar: number
}

const poseNotes: SongNote[] = []
export const POSE_ATTACK = 0.09, POSE_RELEASE = 0.14

/**
 * What a singer's body should be doing at song time `t`, for mouths, chests and hands. A pure
 * function of the tribe and the clock, so it is the same on every client and does not depend on
 * whether this player can hear the song (muted, far away, or with no audio at all).
 */
export function singerPose(tribe: Tribe, t: number, isCaller: boolean, seatedCount: number, out: SingerPose): SingerPose {
  out.singing = 0; out.pitch = 0; out.open = 0; out.part = -1; out.beat = 0; out.bar = 0
  if (!Number.isFinite(t)) return out
  const beat = t / tribe.step, bar = t / tribe.bar
  out.beat = beat - Math.floor(beat); out.bar = bar - Math.floor(bar)
  // The last note can fill a spare step in the motif and then be held for one more.
  const reach = (tribe.people.longest + 2) * tribe.step
  const n = songNotes(tribe, t - reach, t + 1e-6, poseNotes)
  const tongue = tribe.people.tongue
  for (let i = 0; i < n; i++) {
    const s = poseNotes[i]
    if (s.part === PART_PULSE || !sings(s.part, isCaller, seatedCount) || t < s.time || t >= s.time + s.dur) continue
    const into = t - s.time, left = s.time + s.dur - t
    const level = Math.min(1, into / POSE_ATTACK, left / POSE_RELEASE)
    if (level < out.singing) continue
    out.singing = level
    out.pitch = Math.min(1, Math.max(0, s.degree / (tribe.cents.length + 3)))
    out.open = seatedCount < 2 ? 0 : tongue.vowels[tribe.syllables[s.syl][1]]?.open ?? 0.5
    out.part = s.part
  }
  return out
}
