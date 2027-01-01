/**
 * One turn at the ice harp (#1437): when the piece sounds, and where the mallet, the hand and the
 * body are at each moment of it. All of it is a function of the room clock, but for one thing: a
 * player who could not reach its mark because a car stands there does not play that piece at all.
 */
import * as THREE from 'three/webgpu'
import { harpStage } from '../../../audio/song/harpStage'
import { contactTime, duet, upcoming, type DrumStroke, type IceStroke } from '../../../audio/song/duet'
import { HARP_MALLET_REST, HARP_STRIKES, MALLET_HEAD } from '../../yetiCamp/iceHarpShape'
import { HARP_BLADES, HARP_LEAD, HARP_RING } from '../../yetiCamp/life/harpTune'
import { placeOf } from '../chain'
import type { CreatureGroup } from '../plan'
import type { CreaturePose } from '../pose'
import { padTurn } from '../rig'
import { smooth } from '../worldFauna/sculpt'
import { hold, palmPad } from './yetiHands'
import { harpPoint, harpStayAt, PLAYER_ACROSS, PLAYER_BEHIND, type HarpPlayer, type HarpSite } from './yetiHarpWalk'
import type { YetiCue } from './yetiLife'
import type { YetiSkeleton } from './yetiSkeleton'

const { clamp, lerp } = THREE.MathUtils
const V = THREE.Vector3

/** What the harp's shape has to say to the hands, in its own metres (yetiCamp/iceHarpShape.ts). */
export interface HarpReach {
  strikes: readonly Readonly<THREE.Vector3>[]
  rest: { at: Readonly<THREE.Vector3>; along: Readonly<THREE.Vector3> }
  /** From the grip to the middle of the head, and the head's radius. */
  shaft: number; felt: number
}
export const HARP_REACH: HarpReach = { strikes: HARP_STRIKES, rest: HARP_MALLET_REST, shaft: MALLET_HEAD.x, felt: .1 }

export interface HarpHit { time: number; hand: 'L' | 'R'; blade?: number; force?: number }

/** Seconds after arriving at which the hand closes on the mallet, and before leaving at which it opens. */
const GRASP = 1.5
/** From the grasp to the raised mallet, and back. */
const RAISE = 1.3
/** How far the head swings back from a blade, and the time of the swing, metres and seconds. */
const BACK = .26, SWING = .34, REBOUND = .45
/** How near its mark a player has to stand, metres. */
const ON_MARK = .1
/** A player who comes to its mark no later than this after its time plays the whole piece, seconds. */
const LATEST = .5
/** One who was held up plays what is left, from the next phrase on, if it is as much as this. */
const WORTH = 4

export class HarpTurn {
  /** The strokes of this piece. Empty while nobody is at the harp. */
  notes: IceStroke[] = []
  drums: DrumStroke[] = []
  scheduled = false

  setSchedule(hits: readonly HarpHit[]) {
    const notes = hits.map(({ time, hand, blade = 2, force = 1 }) => {
      if (!Number.isFinite(time) || !Number.isFinite(force) || (hand !== 'L' && hand !== 'R') ||
          !Number.isInteger(blade) || blade < 0 || blade >= HARP_BLADES) throw new TypeError('Invalid harp hit')
      return { time, hand, blade, force: clamp(force, 0, 1), until: time + HARP_RING }
    }).sort((a, b) => a.time - b.time)
    const last = { L: -Infinity, R: -Infinity }
    for (const note of notes) {
      if (last[note.hand] === note.time) throw new RangeError('One hand cannot strike twice at the same time')
      last[note.hand] = note.time
    }
    this.resetTurn()
    this.scheduled = true
    this.notes = notes
    this.playing = notes.length > 0
    if (this.playing) {
      this.player = this.harp.player.index
      this.begun = this.came = notes[0].time - GRASP - RAISE - HARP_LEAD
    }
  }

  private resetTurn() {
    const part = harpStage.part
    if (part && part.notes === this.notes) harpStage.part = undefined
    this.stay = undefined
    this.begun = this.came = NaN
    this.player = -1
    this.playing = this.decided = this.late = false
    this.notes = []
    this.drums = []
    this.hushFrom = Infinity
    this.hushTo = -Infinity
  }

  clearSchedule() {
    if (!this.scheduled) return
    this.scheduled = false
    this.resetTurn()
  }
  /** The player's place in the family, or -1, and whether it holds its mark and so plays. */
  player = -1
  playing = false
  /** Room time at which this player's arm may begin to move, and from which the mallet is taken up. */
  begun = NaN
  came = NaN
  /** Room seconds between which the family leaves the evening to the harp. */
  private hushFrom = Infinity
  private hushTo = -Infinity
  private stay?: { player: HarpPlayer; from: number; to: number }
  private decided = false
  private late = false

  constructor(readonly harp: HarpSite, private readonly group: CreatureGroup, private readonly seed: number) {}

  /** Whose turn it is at room time `t`. */
  at(t: number): void {
    if (this.scheduled) return
    const now = harpStayAt(this.group, this.harp, t)
    if (now?.from === this.stay?.from && now?.player === this.stay?.player) return
    this.stay = now
    this.player = now ? now.player.index : -1
    this.playing = this.decided = this.late = false
    this.notes = []
    this.drums = []
    this.hushFrom = Infinity; this.hushTo = -Infinity
    if (!now) return
    const ready = now.from + GRASP + RAISE, done = now.to - GRASP - RAISE
    const score = duet(this.seed, ready + HARP_LEAD, done - HARP_RING)
    this.notes = score.ice
    this.drums = score.drum
    if (this.notes.length) {
      this.hushFrom = ready
      this.hushTo = this.notes[this.notes.length - 1].time + HARP_RING
    }
  }

  /**
   * Decide, as it arrives, whether this player got to its mark. Whoever sees it later finds it as far along as everybody else does.
   * One held up by a car on its way takes up the mallet when it gets there, and the strokes it was too late for never sound.
   */
  settle(t: number, pose: CreaturePose): void {
    const { stay } = this
    if (!stay || this.decided || !(t >= stay.from)) return
    if (Math.hypot(pose.x - stay.player.x, pose.z - stay.player.z) >= ON_MARK) {
      this.late = t > stay.from + LATEST
      return
    }
    this.decided = true
    this.begun = this.late ? t : Math.min(t, stay.from + LATEST)
    this.came = this.late ? t : stay.from
    if (this.late) {
      // Give both players the full windup. A late pickup cannot cut into a
      // downstroke, and the frost's fade duration cannot change a phrase.
      const { notes } = this, ready = t + GRASP + RAISE + HARP_LEAD
      const next = notes.findIndex(note => note.phraseStart && note.time >= ready)
      notes.splice(0, next < 0 ? notes.length : next)
      if (notes.length < WORTH) notes.length = 0
      else this.hushFrom = Math.max(this.hushFrom, notes[0].time - HARP_LEAD)
      this.drums = notes.length ? this.drums.filter(n => n.time >= notes[0].time) : []
    }
    this.playing = this.notes.length > 0
  }

  /** The family is silent, and so is its small talk. */
  hush(t: number): boolean {
    return this.playing && t >= this.hushFrom && t < this.hushTo
  }

  /** Spoken and silent lessons run on different clocks. Return the hands to
   * the fire and the child's gaze to rest where the clocks change over. */
  signWeight(t: number): number {
    return this.playing ? smooth(Math.min(Math.abs(t - this.hushFrom), Math.abs(t - this.hushTo)), 0, .6) : 1
  }

  /** How far the others attend to the evening's piece, 0 to 1. One hears it a little `late`, seconds. */
  heard(t: number, late: number): number {
    return this.playing ? smooth(t, this.hushFrom + 1 + late, this.hushFrom + 3 + late) * (1 - smooth(t, this.hushTo - 3, this.hushTo - 1)) : 0
  }

  /** The stroke sounding at `t`, or the last one before it. */
  strokeBefore(t: number): number {
    if (!this.playing) return -1
    return upcoming(this.notes, t) - 1
  }

  get from() { return this.scheduled && this.playing ? this.came : this.stay?.from ?? NaN }
  get to() { return this.scheduled && this.notes.length ? this.notes[this.notes.length - 1].until + RAISE + GRASP : this.stay?.to ?? NaN }
}

export interface HarpGesture {
  /** How far the arm is given over to the mallet, 0 to 1, and whether the mallet is in the hand. */
  arm: number; held: boolean
  /** The grip, the way the shaft points from it, in the harp's frame. */
  grip: THREE.Vector3; along: THREE.Vector3
  lift: number; squat: number; cross: number
  /** The blade it attends to, across the harp, and how bent over it. */
  across: number; lean: number
}
export const newHarpGesture = (): HarpGesture =>
  ({ arm: 0, held: false, grip: new V(), along: new V(1, 0, 0), lift: 1, cross: 0, squat: 0, across: 0, lean: 0 })

const head = new V(), raised = new V(), way = new V()

/** Where the head of the mallet is while the piece is played, in the harp's frame. */
export function malletHead(turn: HarpTurn, reach: HarpReach, t: number, out: THREE.Vector3, side = 1): number {
  const { notes } = turn, hand = side > 0 ? 'R' : 'L'
  let i = turn.strokeBefore(t), j = i + 1
  while (i >= 0 && notes[i].hand !== hand) i--
  while (j < notes.length && notes[j].hand !== hand) j++
  const before = notes[i], next = notes[j]
  const since = before ? t - before.time : Infinity, until = next ? next.time - t : Infinity
  const span = since + until
  const rise = smooth(since, 0, Math.min(REBOUND, span * .48))
  const fall = smooth(until, 0, Math.min(SWING, span * .48))
  // Between strokes each hand returns to its own side. In a fast run it
  // travels directly to the next blade while the other hand is free to tap.
  const ready = reach.strikes[side > 0 ? 3 : 1]
  const a = before ? reach.strikes[before.blade] : ready
  const b = next ? reach.strikes[next.blade] : ready
  const moving = span < 1.4 ? smooth(since / span, 0, 1) : smooth(since, .02, .68)
  out.copy(a).lerp(span < 1.4 ? b : ready, moving)
  if (span >= 1.4) out.lerp(b, 1 - smooth(until, .02, .68))
  const back = BACK * rise * fall * (.7 + .3 * (next?.force ?? 1))
  out.y += .3 * back
  out.z += reach.felt + back
  return back
}

const leftRest = { at: HARP_MALLET_REST.at.clone(), along: HARP_MALLET_REST.along.clone().negate() }
leftRest.at.x *= -1

export function harpGesture(turn: HarpTurn, reach: HarpReach, t: number, out: HarpGesture, side = 1): HarpGesture {
  const { came: from, to } = turn
  out.arm = out.squat = out.lean = 0
  out.cross = 0
  out.lift = 1
  out.held = false
  if (!turn.playing) return out
  const grasp = from + GRASP, release = to - GRASP, { begun } = turn
  out.arm = smooth(t, Math.max(from + .25, begun), grasp - .1) * (1 - smooth(t, to - 1.2, to - .25))
  out.held = t >= grasp && t < release
  const up = smooth(t, grasp, grasp + RAISE) * (1 - smooth(t, release - RAISE, release))
  out.squat = smooth(t, Math.max(from + .1, begun), grasp - .1) * (1 - smooth(t, grasp + .1, grasp + RAISE)) +
    smooth(t, release - RAISE, release - .1) * (1 - smooth(t, release + .1, to - .1))
  const rest = side > 0 ? reach.rest : leftRest
  const back = malletHead(turn, reach, t, head, side)
  out.lift = back / BACK
  const centre = turn.scheduled ? 0 : PLAYER_ACROSS
  out.cross = smooth(-side * (head.x - centre), .04, 1.5) * up
  way.set(1.1 * (head.x - centre - side * .6), -.28 + .6 * back, -1).normalize()
  raised.copy(head).addScaledVector(way, -reach.shaft)
  out.along.copy(rest.along).lerp(way, up).normalize()
  out.grip.copy(rest.at).lerp(raised, up)
  out.grip.z += .88 * up * (1 - up)
  if (!out.held) out.grip.y += .2 * (1 - out.arm)
  out.across = lerp(rest.at.x, head.x, up)
  out.lean = .32 * out.squat + .22 * up
  return out
}

function beater(side: 1 | -1) {
  const rest = side > 0 ? HARP_REACH.rest : leftRest
  const gesture = newHarpGesture()
  return { side, rest, gesture, at: new V(), along: new V(), get lift() { return gesture.lift } }
}

/** Both mallets follow one score, including the exact room clock during a take. */
export class HarpHeld {
  readonly hands = { L: beater(-1), R: beater(1) }
  readonly pair = [this.hands.L, this.hands.R]
  readonly mark
  held = false
  time = NaN
  private previous = NaN
  // Keep the original right-hand grip available to existing callers.
  get at() { return this.hands.R.at }
  get along() { return this.hands.R.along }
  constructor(readonly turn: HarpTurn) {
    const { harp } = turn
    this.mark = { ...harpPoint(harp, 0, PLAYER_BEHIND), hx: harp.hx, hz: harp.hz }
    this.reset()
  }
  /** Absolute room seconds. Omitted blades use the centre, and [] reserves a silent take. */
  setSchedule(hits: readonly HarpHit[]) { this.turn.setSchedule(hits); this.previous = NaN; this.reset() }
  clearSchedule() { this.turn.clearSchedule(); this.previous = NaN; this.reset() }

  reset() {
    this.held = false
    for (const m of this.pair) {
      m.gesture.held = false
      m.gesture.lift = 1
      m.at.copy(m.rest.at)
      m.along.copy(m.rest.along)
    }
  }

  prepare(clock: number) {
    const t = this.time = contactTime(this.turn.notes, this.previous, clock)
    this.previous = clock
    for (const m of this.pair) harpGesture(this.turn, HARP_REACH, t, m.gesture, m.side)
    const { L, R } = this.hands
    const body = R.gesture
    const middle = (L.gesture.across + R.gesture.across) / 2
    // On the original offset mark, the left arm needs help on the low blade.
    body.across = this.turn.scheduled ? middle : lerp(middle, L.gesture.across, .55 * L.gesture.cross)
    return body
  }

  grip(bones: YetiSkeleton) {
    for (const m of this.pair) {
      // Protract the shoulder for a crossover instead of lengthening the arm.
      const arm = bones.arms.find(a => a.s === m.side)!
      arm.clavicle.rotation.y += m.side * 1.55 * m.gesture.cross
      harpHand(bones, this.turn.harp, m.gesture, m, m.side)
    }
    this.held = this.hands.R.gesture.held
  }
}

/** The body's share, before it is posed: knees, back and shoulders. */
export function harpBody(g: HarpGesture, cue: YetiCue, pose: CreaturePose, scale: number): void {
  pose.y -= .42 * scale * g.squat
  cue.lean += g.lean
  cue.twist = -.42 * (g.across + .15) * g.arm
  cue.nod += .16 * g.arm + .2 * g.squat
}

/** Where the head turns to watch the blade that is struck next, radians to the left. */
export const harpGaze = (g: HarpGesture) => -.55 * Math.atan2(g.across - PLAYER_ACROSS, PLAYER_BEHIND)

const at = new V(), fingers = new V(), palm = new V(), along = new V(), pole = new V(), pad = new V()
const turnTo = new THREE.Quaternion(), into = new THREE.Quaternion(), frame = new THREE.Quaternion(), wrist = new THREE.Quaternion()
const UP = new V(0, 1, 0)
/** From the shaft towards the hand, beside the way to the shoulder, in the body's frame. */
const OVER = new V(.3, .8, .4), OVER_LEFT = new V(.3, .8, -.4)
/** From the pad of the palm to the middle of the shaft in it. */
const THICK = .034

/** The harp's frame, turned from the world's. The harp stands level. */
export const harpTurnOf = (harp: Pick<HarpSite, 'hx' | 'hz'>, out: THREE.Quaternion) =>
  out.setFromAxisAngle(UP, Math.atan2(-harp.hx, -harp.hz))

/**
 * Close either hand on the shaft. Returns how far short of the grip the arm stopped, metres. With
 * the mallet in the hand, `out` gets where the hand really carries it, in the harp's frame.
 */
export function harpHand(b: YetiSkeleton, harp: Pick<HarpSite, 'x' | 'y' | 'z' | 'hx' | 'hz'>, g: HarpGesture, out: { at: THREE.Vector3; along: THREE.Vector3 }, side: 1 | -1 = 1): number {
  if (!g.arm) return 0
  const { root } = b, scale = root.scale.x
  const arm = b.arms.find(one => one.s === side)!
  // From the harp's frame into the body's.
  into.copy(root.quaternion).invert().multiply(harpTurnOf(harp, frame))
  along.copy(g.along).applyQuaternion(into)
  at.copy(g.grip).applyQuaternion(frame)
  at.x += harp.x - root.position.x; at.y += harp.y - root.position.y; at.z += harp.z - root.position.z
  at.divideScalar(scale).applyQuaternion(wrist.copy(root.quaternion).invert())
  // A hand can close round a shaft from any side of it. This one comes from where the arm is, and a little from
  // above. Fixed over the shaft, as it was, the wrist met its stop before most of the blades and the felt stopped
  // up to 31 cm off the ice.
  placeOf(arm.upper, root, fingers)
  fingers.sub(at).normalize().add(side > 0 ? OVER : OVER_LEFT).negate()
  fingers.addScaledVector(along, -fingers.dot(along)).normalize()
  // The head comes out past the little finger, so the elbow stays outside and never crosses the chest.
  palm.crossVectors(along, fingers).multiplyScalar(side)
  padTurn(fingers.negate(), palm, turnTo)
  at.addScaledVector(palm, -THICK / scale)
  const short = hold(b, arm, at, turnTo, pole.set(0, -.35, side * .9), g.arm)
  // Close the fingers over the last part of the reach so the hand
  // is already closed when the mallet starts following the palm.
  const curl = smooth(g.arm, .8, 1)
  arm.fingers.rotation.z = lerp(arm.fingers.rotation.z, lerp(.5, 1.12, curl), g.arm)
  arm.thumb.rotation.x = lerp(arm.thumb.rotation.x, side * lerp(-.2, -.5, curl), g.arm)
  if (g.held) {
    placeOf(arm.foot, root, at, wrist)
    at.add(palmPad(b, pad).applyQuaternion(wrist)).add(palm.set(THICK / scale, 0, 0).applyQuaternion(wrist))
    at.multiplyScalar(scale).applyQuaternion(root.quaternion).add(root.position)
    at.x -= harp.x; at.y -= harp.y; at.z -= harp.z
    out.at.copy(at).applyQuaternion(frame.invert())
    out.along.set(0, 0, side).applyQuaternion(wrist).applyQuaternion(root.quaternion).applyQuaternion(frame).normalize()
  }
  return short * scale
}
