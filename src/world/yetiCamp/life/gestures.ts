import type { YetiCue, YetiHandGoal, YetiContext } from '../../creatures/glacialFauna/yetiLife'
import { hash2 } from '../../terrain/noise'
import { LOOK_UP, WATCH_BEFORE_REPLY, WATCH_DURATION } from '../language/timing'

const { sin, cos } = Math
const clamp = (t: number) => Math.min(1, Math.max(0, t))
const mix = (a: number, b: number, t: number) => a + (b - a) * t
function ease(t: number): number {
  t = clamp(t)
  return t * t * (3 - 2 * t)
}
const hold = (t: number, duration: number, edge: number) => ease(t / edge) * ease((duration - t) / edge)

/** A hand drifts in toward the heat and rolls to warm the other edge. */
function warm(hand: YetiHandGoal, side: number, time: number, reach: number): void {
  const roll = sin(time * .81)
  hand.x = .61 + .15 * reach
  hand.y = -.32 + .08 * reach + .04 * roll
  hand.z = side * (.38 - .1 * reach + .035 * sin(time))
  hand.palm.x = .86
  hand.palm.y = -.5
  hand.palm.z = side * (.48 * roll - .2)
  hand.weight = .42 + .55 * reach
}

/** Lift from the warming pose, tracing the visitor mark on a plane facing the guest.
 * The pad turns edge on while crossing the open gap, then turns out for one inward stroke. */
function sign(hand: YetiHandGoal, t: number, child: boolean): number {
  // Keep the palm fully raised until the inward stroke has ended, then lower it.
  const amount = hold(t, 1, .14)
  if (!amount) return 0
  const arc = ease((t - .15) / .42)
  const lift = ease((t - .57) / .12)
  const stroke = ease((t - .69) / .15)
  const angle = .62 - (Math.PI + 1.24) * arc
  const radius = child ? .25 : .3
  const y = .18 + radius * mix(sin(angle), 1 - 1.14 * stroke, lift)
  const z = .49 + radius * cos(angle) * (1 - lift)
  const edge = 4 * lift * (1 - lift)
  hand.x = mix(hand.x, .68 - .14 * edge, amount)
  hand.y = mix(hand.y, y, amount)
  hand.z = mix(hand.z, z, amount)
  hand.palm.x = mix(hand.palm.x, 1 - .9 * edge, amount)
  hand.palm.y = mix(hand.palm.y, -.25 * stroke, amount)
  hand.palm.z = mix(hand.palm.z, edge, amount)
  hand.weight = mix(hand.weight, 1, amount)
  return amount
}

/** An open palm offered toward the gap, then drawn back to the circle. */
function welcome(hand: YetiHandGoal, amount: number): void {
  hand.x = mix(hand.x, .78, amount)
  hand.y = mix(hand.y, .24, amount)
  hand.z = mix(hand.z, -.73, amount)
  hand.palm.x = mix(hand.palm.x, .55, amount)
  hand.palm.y = mix(hand.palm.y, .84, amount)
  hand.palm.z *= 1 - amount
  hand.weight = mix(hand.weight, 1, amount)
}

/** Lift the open palms from the warmth, turning them skyward as they rise. */
function liftPalm(hand: YetiHandGoal, side: number, amount: number): void {
  hand.x = mix(hand.x, .48, amount)
  hand.y = mix(hand.y, .96, amount)
  hand.z = mix(hand.z, side * .91, amount)
  hand.palm.x = mix(hand.palm.x, .68, amount)
  hand.palm.y = mix(hand.palm.y, .72, amount)
  hand.palm.z = mix(hand.palm.z, -side * .14, amount)
  hand.weight = mix(hand.weight, 1, amount)
}

function finish(hand: YetiHandGoal, weight: number): void {
  const p = hand.palm, length = Math.sqrt(p.x * p.x + p.y * p.y + p.z * p.z)
  p.x /= length
  p.y /= length
  p.z /= length
  hand.weight *= weight
}

export function gestures(index: number, seconds: number, out: YetiCue, context: YetiContext, weight: number): void {
  const { gathering, speech } = context
  if (!gathering) return
  const shared = seconds + gathering.phase
  const habit = hash2(index, 1087, gathering.seed) / 4294967296
  const local = shared * (.83 + .31 * habit) + habit * 35
  const reach = .5 + .5 * sin(.62 * local + .64 * sin(.21 * local))
  warm(out.left, -1, local, reach)
  warm(out.right, 1, local - .67, .5 + .5 * sin(.53 * local))

  // Keep the quiet interval distinct from the silent fallback lesson below.
  if (context.sunset) {
    const { alignment, weight: light } = context.sunset
    const lift = index === 0 ? light * alignment : 0
    if (lift > 0) {
      liftPalm(out.left, -1, lift)
      liftPalm(out.right, 1, lift)
    }
    out.nod = weight * (.08 * reach * (1 - light) - .12 * lift)
    out.lean = weight * .12 * reach * (1 - light)
    out.sit = weight
    finish(out.left, weight)
    finish(out.right, weight)
    return
  }

  // With speech present the entire family follows that exchange, including its rests.
  // Silent gatherings use the same clock with a different pause before each lesson.
  const cycle = Math.floor(shared / 27)
  const beat = shared - cycle * 27
  const start = 4 + 6 * hash2(cycle, 3, gathering.seed) / 4294967296
  const elapsed = speech ? -speech.untilCall : beat - start
  const delay = speech ? speech.replyDelay : 2.3
  const lesson = !speech || (!speech.skipped && speech.meaning === 'visitor')
  const teacher = index === 0, child = index === 3
  const teaching = lesson && teacher ? sign(out.right, (elapsed + .22) / (delay + .32), false) : 0
  const reply = lesson && child ? sign(out.right, (elapsed - delay + .12) / 2, true) : 0
  const watch = !lesson ? 0 : child ? -hold(elapsed + LOOK_UP, delay + LOOK_UP, .32)
    : teacher ? hold(elapsed - delay + WATCH_BEFORE_REPLY, WATCH_DURATION, .45) : 0
  const hello = speech ? (!speech.skipped && speech.meaning === 'welcome' && teacher ? hold(elapsed + .16, 2.1, .48) : 0)
    : teacher ? hold(beat - 18, 2.6, .6) : 0
  if (hello) welcome(out.left, hello)
  const praise = lesson && teacher ? hold(elapsed - delay - 1.4, .82, .4) : 0
  out.turn = weight * (.51 * watch + .08 * sin(.4 * local) - .21 * hello)
  out.tilt = weight * (.11 * watch + .05 * sin(.58 * local) - .09 * reply)
  out.nod = weight * (.08 * reach + .16 * praise - .09 * (reply + hello) + .1 * watch)
  out.lean = weight * (.12 * reach + .06 * (teaching + reply + hello))
  out.sway = weight * (.037 * sin(.49 * local) + .045 * (teaching + reply - hello))
  out.sit = weight
  const mouth = speech ? (speech.speaker === index ? speech.voiceOpen : 0) : context.voiceOpen ?? 0
  out.voiceOpen = weight * clamp(mouth)
  finish(out.left, weight)
  finish(out.right, weight)
}
