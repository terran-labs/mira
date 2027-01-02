import { Vector3 } from 'three/webgpu'
import { drumPhrase, DRUM_OPENING, DRUM_PULSE } from '../../../audio/song/drumVoice'
import { contactTime, upcoming, type DrumStroke as Stroke } from '../../../audio/song/duet'
import { drumStage, type HarpPart } from '../../../audio/song/harpStage'
import { DRUM, drumSite } from '../../yetiCamp/drumSite'
import { harpTuning } from '../../yetiCamp/life/harpTune'
import type { CreaturePose } from '../pose'
import { smooth, type Ground } from '../worldFauna/sculpt'
import type { YetiLook } from './yeti'
import { harpHand, newHarpGesture } from './yetiHarpPlay'
import type { YetiGathering } from './yetiLife'
import { SEAT_RISE } from './yetiPassage'
import type { YetiSkeleton } from './yetiSkeleton'

export interface DrumHit { time: number; hand: 'L' | 'R'; force?: number }
const READY = .28
const RAISED = 2.44
const LAID = new Vector3(0, .101, -1).normalize()

function mallet(side: -1 | 1) {
  return {
    side, gesture: newHarpGesture(), at: new Vector3(), along: new Vector3(),
    rest: new Vector3(side * .26, DRUM.head + .054, .42),
    notes: [] as Stroke[], lift: READY,
  }
}
type Mallet = ReturnType<typeof mallet>

function swing(m: Mallet, t: number, window: number) {
  const { gesture: g, notes, side } = m
  const i = upcoming(notes, t), previous = notes[i - 1], next = notes[i]
  const since = previous ? t - previous.time : Infinity
  const until = next ? next.time - t : Infinity
  // A short roll compresses the recovery and downstroke into the available gap.
  // Each hand reaches zero only at its own contacts, even on overlapping swings.
  const span = since + until
  const rise = smooth(since, 0, Math.min(.18, span * .45))
  const fall = smooth(until, 0, Math.min(.17, span * .45))
  const peak = next ? .4 + .6 * next.force : READY
  const lift = m.lift = rise * fall * (READY + (peak - READY) * (1 - smooth(until, .17, .49)))
  g.arm = smooth(window, .8, 1.7)
  g.held = window >= 1.75
  const up = smooth(window, 1.75, RAISED)
  // Target the felt centre, then work back along the shaft to the palm.
  g.along.set(-side * .68, -.52 + 1.32 * lift, -1).normalize()
  // Carry a rim stroke out toward the stitching while the felt is up.
  const rim = (previous?.blade ?? 0) * (1 - rise) + (next?.blade ?? 0) * (1 - fall)
  g.grip.set(side * (.12 + .32 * rim), DRUM.head + DRUM.felt + .84 * lift, .12 + .23 * lift)
  g.grip.addScaledVector(g.along, -DRUM.shaft).lerp(m.rest, 1 - up)
  g.along.lerp(LAID, 1 - up).normalize()
  g.grip.y += .13 * (1 - g.arm) + .45 * up * (1 - up)
}

export class DrumPlay {
  readonly site: ReturnType<typeof drumSite>
  readonly part: Omit<HarpPart, 'notes'> & { notes: readonly Stroke[] }
  readonly hands = { L: mallet(-1), R: mallet(1) }
  private readonly mallets = [this.hands.L, this.hands.R]
  private previous = NaN
  private start = NaN
  private film?: number
  private directed = false
  private lead = this.hands.R
  raised = false
  age = Infinity
  strength = 0

  // Existing single-beater shots track whichever hand struck last.
  get gesture() { return this.lead.gesture }
  get at() { return this.lead.at }
  get along() { return this.lead.along }
  get scheduled() { return this.directed }

  constructor(plan: YetiGathering, ground: Ground) {
    this.site = drumSite(plan, ground)
    const tuning = harpTuning(plan.seed)
    const bass = tuning.hz[tuning.hz.length - 1] / 4
    this.part = { ...this.site, y: this.site.y + DRUM.head, hz: [bass, bass * 1.5], notes: [], time: NaN }
    this.reset()
  }

  cue(firstBeat?: number) {
    this.film = Number.isFinite(firstBeat) ? firstBeat : undefined
    this.start = NaN
  }

  private score(notes: Stroke[]) {
    if (drumStage.part === this.part) drumStage.part = undefined
    this.previous = NaN
    this.part.notes = notes
    this.hands.L.notes = notes.filter(n => n.hand === 'L')
    this.hands.R.notes = notes.filter(n => n.hand === 'R')
  }

  /** Absolute room seconds. An empty score is a silent take until clearSchedule(). */
  setSchedule(hits: readonly DrumHit[]) {
    const notes = hits.map<Stroke>(({ time, hand, force = 1 }) => {
      if (!Number.isFinite(time) || !Number.isFinite(force) || (hand !== 'L' && hand !== 'R'))
        throw new TypeError('Invalid drum hit')
      return { time, hand, force: Math.max(0, Math.min(1, force)), blade: 0 }
    }).sort((a, b) => a.time - b.time)
    const last = { L: -Infinity, R: -Infinity }
    for (const { hand, time } of notes) {
      if (time === last[hand]) throw new RangeError('One hand cannot strike twice at the same time')
      last[hand] = time
    }
    this.directed = true
    this.cue()
    this.score(notes)
    this.reset()
  }

  clearSchedule() {
    if (!this.directed) return
    this.directed = false
    this.cue()
    this.score([])
    this.reset()
  }

  reset() {
    for (const m of this.mallets) {
      m.gesture.arm = 0
      m.gesture.held = false
      m.lift = READY
      m.at.copy(m.rest)
      m.along.copy(LAID)
    }
    this.lead = this.hands.R
    this.raised = false
    this.age = Infinity
    this.strength = 0
  }

  prepare(clock: number, pose: CreaturePose, look: YetiLook, walks: boolean, accompaniment?: Stroke[], seatUntil?: number) {
    if (!this.directed) {
      if (this.film !== undefined) {
        if (this.start !== this.film) {
          this.start = this.film
          this.score(drumPhrase(this.start, DRUM_PULSE).map((note, i) => ({
            ...note, blade: 0, hand: i < DRUM_OPENING || (i - DRUM_OPENING) % 2 ? 'R' : 'L',
          })))
        }
      } else if (accompaniment !== this.part.notes) {
        if (accompaniment || this.part.notes.length) this.score(accompaniment ?? [])
      }
    }
    const { site, hands: { L, R } } = this
    const notes = this.part.notes
    if (!notes.length) return
    const dx = site.x - pose.x, dz = site.z - pose.z
    if (pose.moving || Math.abs(dx * site.hx + dz * site.hz - 1.747) > .08 ||
        Math.abs(dx * site.hz - dz * site.hx - .120) > .08) return
    const t = this.part.time = contactTime(notes, this.previous, clock)
    this.previous = clock
    // A driver can shorten a long stop to one rise. Fit the entire put-down
    // into that rise without interrupting an earlier scheduled departure.
    const leave = seatUntil === undefined ? pose.until : Math.min(seatUntil, pose.until * RAISED / SEAT_RISE)
    const window = Math.min(t - notes[0].time + 3, notes[notes.length - 1].time + 3 - t,
      (walks || seatUntil !== undefined) && !this.directed ? Math.min(pose.since, leave) : Infinity)
    if (!(window > 0)) return
    this.raised = window >= RAISED
    const stand = smooth(window, 0, 1.05)
    swing(L, t, window)
    swing(R, t, window)
    const last = notes[upcoming(notes, t) - 1]
    if (last) {
      this.lead = this.hands[last.hand]
      this.age = t - last.time
      this.strength = last.force
    }
    const lift = Math.min(L.lift, R.lift)
    look.sit *= 1 - stand
    look.wave *= 1 - stand
    look.huddle *= 1 - stand
    // Keep the shoulders square while the eyes can still follow visitors.
    look.alert += stand * (1 - look.alert)
    if (look.gaze) look.gaze.chest *= 1 - stand
    else look.turn *= 1 - stand
    const reach = stand * (1 - smooth(window, 1.75, RAISED))
    const slope = Math.min(.16, Math.max(0, pose.y - site.y))
    pose.y -= (.21 + slope) * reach
    if (look.cue) {
      const bend = .72 - .22 * lift + .38 * reach
      look.cue.lean += stand * (bend + slope - look.cue.lean)
      look.cue.nod += stand * (.40 - .13 * lift - look.cue.nod)
      look.cue.twist = .07 * stand * (L.lift - R.lift)
      look.cue.sway *= 1 - stand
      look.cue.left.weight *= 1 - stand
      look.cue.right.weight *= 1 - stand
    }
  }

  grip(bones: YetiSkeleton) {
    for (const m of this.mallets) {
      if (!m.gesture.arm) continue
      harpHand(bones, this.site, m.gesture, m, m.side)
    }
  }
}
