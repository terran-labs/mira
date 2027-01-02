/** Shared camp plan and requests to the Yeti rig (#1087). No renderer or local clock. */
import { DEFAULT_DAYLIGHT } from '../../sky/skyMath'
import { gestures } from '../../yetiCamp/life/gestures'
export { gatheringAt, gatheringSites, nearbySites } from '../../yetiCamp/life/site'

export interface YetiPoint { x: number; y: number; z: number }
export interface YetiSeat extends YetiPoint {
  hx: number; hz: number
  /** From the smallest walking child (0) to the largest adult (1). */
  size: number
}
export interface YetiGathering {
  /** A family whose old walking file cannot reach the seats stays around its fire. */
  local?: boolean
  seed: number
  /** Add to room seconds once to get the family's shared gesture time. */
  phase: number
  /** Nearest stop on the original round. */
  stop: number
  hearth: YetiPoint
  /** Local +Z from fire to visitor. Local +X is (z, -x). */
  approach: { x: number; z: number }
  parking: { x: number; z: number }
  /** One world position and inward unit heading per walker, in group order. */
  seats: YetiSeat[]
}

/** Adult chest metres before scaling. +X forward, +Y up, +Z right. */
export interface YetiHandGoal extends YetiPoint {
  /** Outward pad normal. Ignored with the goal at zero weight. */
  palm: YetiPoint
  weight: number
}
export interface YetiCue {
  left: YetiHandGoal
  right: YetiHandGoal
  /** Radians. Positive means down, right, right ear down, forward, right respectively. */
  nod: number; turn: number; tilt: number; lean: number; sway: number
  sit: number; voiceOpen: number
  /** Shoulders turned to the left over still feet, for the player of the ice harp. */
  twist?: number
}
export interface YetiContext {
  gathering?: YetiGathering
  /** Local hour at home. */
  hour: number
  sunset?: number
  /** Ease 0 to 1 on arrival, back to 0 before walking. */
  settled: number
  carrying?: boolean
  steppingAside?: boolean
  visiting?: boolean
  voiceOpen?: number
  /** Share of the lesson gesture while the family starts or ends listening to the harp. */
  signWeight?: number
  /** One exchange shared by all the walkers, sampled at seconds + gathering.phase. */
  speech?: { speaker: number; voiceOpen: number; meaning: string; untilCall: number; replyDelay: number; skipped?: boolean }
}

const hand = (): YetiHandGoal => ({ x: 0, y: 0, z: 0, palm: { x: 0, y: 0, z: 0 }, weight: 0 })
export function newYetiCue(): YetiCue {
  return { left: hand(), right: hand(), nod: 0, turn: 0, tilt: 0, lean: 0, sway: 0, sit: 0, voiceOpen: 0, twist: 0 }
}

function clearHand(goal: YetiHandGoal): void {
  goal.x = goal.y = goal.z = goal.weight = 0
  goal.palm.x = goal.palm.y = goal.palm.z = 0
}

export function cueFor(index: number, seconds: number, out: YetiCue, context: YetiContext): YetiCue {
  clearHand(out.left)
  clearHand(out.right)
  out.nod = out.turn = out.tilt = out.lean = out.sway = out.sit = out.voiceOpen = out.twist = 0
  if (!context.gathering?.seats[index] || context.steppingAside || context.carrying || context.visiting) return out
  const weight = gatheringWeight(context.hour, context.sunset) * Math.min(1, context.settled)
  if (weight > 0 && Number.isFinite(seconds)) gestures(index, seconds, out, context, weight)
  return out
}

export function atFire(gathering: YetiGathering | undefined, index: number, x: number, z: number, spare?: YetiPoint): boolean {
  const seat = spare ?? gathering?.seats[index]
  return !!seat && Math.hypot(x - seat.x, z - seat.z) <= .35
}

/** Dusk through dawn, with two hours of twilight on each side. */
export function gatheringWeight(hour: number, sunset = DEFAULT_DAYLIGHT.sunset): number {
  const sinceSunset = Math.max(hour, 24 - hour) - sunset
  const t = Math.max(0, Math.min(1, (sinceSunset + 1) / 2))
  return t * t * (3 - 2 * t)
}
