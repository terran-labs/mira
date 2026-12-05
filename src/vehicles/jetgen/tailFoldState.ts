/**
 * When the jet's tail ring is stowed and how fast it gets there (issue #287, TailFold.ts).
 *
 * Pure rules, read by Jet.ts every frame on every copy of a jet: the player's own, other
 * players' and bots'. They use only what every copy already has (the hover or flight mode the
 * input carries, the body's speed, the gear and the liquid at its position), so nothing new
 * crosses the network and every screen shows the same fold.
 */
import { jetTailFold, jetTailFoldTime } from '../../../shared/previewParams'

export { jetTailFold, jetTailFoldTime }

/**
 * In flight mode the ring stows for slow manoeuvring on the gear or under a liquid: below this
 * share of the stall speed it folds, and it stays folded until the jet is past the higher share,
 * so a jet working round either speed does not flap its tail.
 */
export const TAIL_STOW_SPEED = .4
export const TAIL_UNFOLD_SPEED = .7

export interface TailFoldQuery {
  /** Hover mode (the belly ports carry the jet). */
  hover: boolean
  /** Inside a zorb ball, where every mechanism rests. */
  zorbed: boolean
  /** Speed, m/s. */
  speed: number
  /** The stall speed (jet.stall), m/s. */
  stall: number
  /** The landing gear is more than half way down. */
  gearDown: boolean
  /** The jet's origin is under a liquid's surface. */
  submerged: boolean
  /** What this rule said last time, for its speed band. */
  stowed: boolean
}

/**
 * Whether the tail ring should be stowed. Hover mode is always stowed, so the ring is the sign
 * of the mode: gone, the jet hovers; out, it flies. In flight mode it is out, except while the
 * jet is slow on its gear or slow under a liquid (a landing roll, a taxi, nosing along a
 * seabed), and it comes out again as the jet picks up speed.
 */
export function tailFoldWanted(q: TailFoldQuery): boolean {
  if (Number(jetTailFold.value) <= 0) return false
  if (q.hover || q.zorbed) return true
  if (!(q.gearDown || q.submerged)) return false
  return q.speed < q.stall * (q.stowed ? TAIL_UNFOLD_SPEED : TAIL_STOW_SPEED)
}

/**
 * The fold a moment later: toward stowed (1) or flight (0) at a steady rate that covers the
 * whole fold in `time` seconds. It never jumps, so a change of mind part way simply turns it
 * round. A fold that has not been set yet (not a number) starts at its goal: a jet appears
 * already in the right shape. A long frame counts as a tenth of a second at most, as the jet's
 * other moving parts take it (GameJet.update), so a hitch does not skip part of the fold.
 */
export function stepTailFold(fold: number, stow: boolean, dt: number, time = jetTailFoldTime.value): number {
  const goal = stow ? 1 : 0
  if (!Number.isFinite(fold)) return goal
  const step = Math.max(0, Math.min(Number.isFinite(dt) ? dt : 0, .1)) / Math.max(.05, time)
  return goal > fold ? Math.min(goal, fold + step) : Math.max(goal, fold - step)
}
