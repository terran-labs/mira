/**
 * One turn at the ice harp (#1437): when the piece sounds, and where the mallet, the hand and the
 * body are at each moment of it. All of it is a function of the room clock, but for one thing: a
 * player who could not reach its mark because a car stands there does not play that piece at all.
 */
import * as THREE from 'three/webgpu'
import { tribeOf } from '../../../audio/song/compose'
import { YETI } from '../../../audio/song/people'
import { nextRest, type SongRest } from '../../../audio/song/rest'
import { HARP_MALLET_REST, HARP_STRIKES, MALLET_HEAD } from '../../yetiCamp/iceHarpShape'
import { HARP_LEAD, harpNotes, type HarpNote } from '../../yetiCamp/life/harpTune'
import { placeOf } from '../chain'
import type { CreatureGroup } from '../plan'
import type { CreaturePose } from '../pose'
import { padTurn } from '../rig'
import { smooth } from '../worldFauna/sculpt'
import { hold, palmPad } from './yetiHands'
import { harpStayAt, PLAYER_ACROSS, PLAYER_BEHIND, type HarpPlayer, type HarpSite } from './yetiHarpWalk'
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

/** What the camp draws of a turn: the piece, and the mallet where the hand has it, in the harp's frame. */
export interface HarpHeld {
  turn: HarpTurn
  /** False while the mallet lies in its rest. */
  held: boolean
  at: THREE.Vector3; along: THREE.Vector3
}

/** Seconds after arriving at which the hand closes on the mallet, and before leaving at which it opens. */
const GRASP = 1.5
/** From the grasp to the raised mallet, and back. */
const RAISE = 1.3
/** How far the head swings back from a blade, and the time of the swing, metres and seconds. */
const BACK = .34, SWING = .34, REBOUND = .45
/** How near its mark a player has to stand, metres. */
const ON_MARK = .1
/** A player who comes to its mark no later than this after its time plays the whole piece, seconds. */
const LATEST = .5
/** One who was held up plays what is left, from the next phrase on, if it is as much as this. */
const WORTH = 4

export class HarpTurn {
  /** The strokes of this piece. Empty while nobody is at the harp. */
  readonly notes: HarpNote[] = []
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

  constructor(readonly harp: HarpSite, private readonly group: CreatureGroup, private readonly seed: number,
    private readonly phase: number) {}

  /** Whose turn it is at room time `t`. */
  at(t: number): void {
    const now = harpStayAt(this.group, this.harp, t)
    if (now?.from === this.stay?.from && now?.player === this.stay?.player) return
    this.stay = now
    this.player = now ? now.player.index : -1
    this.playing = this.decided = this.late = false
    this.notes.length = 0
    this.hushFrom = Infinity; this.hushTo = -Infinity
    if (!now) return
    const ready = now.from + GRASP + RAISE, done = now.to - GRASP - RAISE
    // The family ends its verse, listens for a verse, and begins again after the rest that follows it.
    const tribe = tribeOf(YETI, this.seed), rest: SongRest = { start: 0, length: 0, slot: 0 }
    nextRest(tribe, ready + this.phase, rest)
    if (rest.start < ready + this.phase) nextRest(tribe, rest.start + rest.length + .5, rest)
    const from = rest.start - this.phase
    nextRest(tribe, rest.start + rest.length + .5, rest)
    const to = Math.min(done, rest.start + rest.length - this.phase)
    if (!(to > from)) return
    harpNotes(this.seed, from, to, this.notes)
    if (this.notes.length) { this.hushFrom = from; this.hushTo = to }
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
      const { notes } = this, ready = t + GRASP + RAISE
      const next = notes.findIndex((note, i) => note.time > ready && (!i || note.time - notes[i - 1].until > .1))
      notes.splice(0, next < 0 ? notes.length : next)
      if (notes.length < WORTH) notes.length = 0
      else this.hushFrom = Math.max(this.hushFrom, notes[0].time - HARP_LEAD)
    }
    this.playing = this.notes.length > 0
  }

  /** The family is silent, and so is its small talk. */
  hush(t: number): boolean {
    return this.playing && t >= this.hushFrom && t < this.hushTo
  }

  /** How far the others attend to the evening's piece, 0 to 1. One hears it a little `late`, seconds. */
  heard(t: number, late: number): number {
    return this.playing ? smooth(t, this.hushFrom + 1 + late, this.hushFrom + 3 + late) * (1 - smooth(t, this.hushTo - 3, this.hushTo - 1)) : 0
  }

  /** The stroke sounding at `t`, or the last one before it. */
  strokeBefore(t: number): number {
    if (!this.playing) return -1
    let i = -1
    while (i + 1 < this.notes.length && this.notes[i + 1].time <= t) i++
    return i
  }

  get from() { return this.stay?.from ?? NaN }
  get to() { return this.stay?.to ?? NaN }
}

export interface HarpGesture {
  /** How far the right arm is given over to the mallet, 0 to 1, and whether the mallet is in the hand. */
  arm: number; held: boolean
  /** The grip, the way the shaft points from it, in the harp's frame. */
  grip: THREE.Vector3; along: THREE.Vector3
  squat: number
  /** The blade it attends to, across the harp, and how bent over it. */
  across: number; lean: number
}
export const newHarpGesture = (): HarpGesture =>
  ({ arm: 0, held: false, grip: new V(), along: new V(1, 0, 0), squat: 0, across: 0, lean: 0 })

const head = new V(), raised = new V(), way = new V()

/** Where the head of the mallet is while the piece is played, in the harp's frame. */
export function malletHead(turn: HarpTurn, reach: HarpReach, t: number, out: THREE.Vector3): number {
  const { notes } = turn, i = turn.strokeBefore(t), before = notes[i], next = notes[i + 1]
  const a = reach.strikes[(before ?? next).blade], b = reach.strikes[(next ?? before).blade]
  const over = before && next ? smooth(t, before.time + .18, next.time - SWING - .02) : next ? 1 : 0
  const away = (s: number) => 1 - (1 - clamp(s, 0, 1)) ** 2
  // Off the ice at once, back into the air, and quickest as it meets the next blade.
  const back = BACK * Math.min(before ? away((t - before.time) / REBOUND) : 1, next ? away((next.time - t) / SWING) : 1)
  out.set(lerp(a.x, b.x, over), lerp(a.y, b.y, over) + .3 * back, lerp(a.z, b.z, over) + reach.felt + back)
  return back
}

export function harpGesture(turn: HarpTurn, reach: HarpReach, t: number, out: HarpGesture): HarpGesture {
  const { came: from, to } = turn
  out.arm = out.squat = out.lean = 0
  out.held = false
  if (!turn.playing) return out
  const grasp = from + GRASP, release = to - GRASP, { begun } = turn
  out.arm = smooth(t, Math.max(from + .25, begun), grasp - .1) * (1 - smooth(t, to - 1.2, to - .25))
  out.held = t >= grasp && t < release
  const up = smooth(t, grasp, grasp + RAISE) * (1 - smooth(t, release - RAISE, release))
  out.squat = smooth(t, Math.max(from + .1, begun), grasp - .1) * (1 - smooth(t, grasp + .1, grasp + RAISE)) +
    smooth(t, release - RAISE, release - .1) * (1 - smooth(t, release + .1, to - .1))
  const { rest, shaft } = reach
  const back = malletHead(turn, reach, t, head)
  // The shaft points from the shoulder's side to the blade, and tips up as it swings back.
  way.set(.55 * (head.x - .2), -.1 + 1.1 * back, -1).normalize()
  raised.copy(head).addScaledVector(way, -shaft)
  out.along.copy(rest.along).lerp(way, up).normalize()
  out.grip.copy(rest.at).lerp(raised, up)
  // Out over the edge of the cradle on the way up and down, and down on to the shaft from above.
  const arc = 4 * up * (1 - up)
  out.grip.z += .22 * arc
  if (!out.held) out.grip.y += .2 * (1 - out.arm)
  out.across = lerp(rest.at.x, head.x, up)
  out.lean = .3 * out.squat + .17 * up
  return out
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
  arm.fingers.rotation.z = lerp(arm.fingers.rotation.z, g.held ? 1.12 : .5, g.arm)
  arm.thumb.rotation.x = lerp(arm.thumb.rotation.x, side * (g.held ? -.5 : -.2), g.arm)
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
