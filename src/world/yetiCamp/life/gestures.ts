import type { YetiCue, YetiHandGoal, YetiContext } from '../../creatures/glacialFauna/yetiLife'
import { hash2 } from '../../terrain/noise'
import { VISITOR_SIGN } from '../../visitorSign'
import { LOOK_UP, WATCH_BEFORE_REPLY, WATCH_DURATION } from '../language/timing'

const { sin } = Math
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

const [sun, horizon, track] = VISITOR_SIGN
// Sweep back along the horizon so the hand starts beside the sun's right edge.
const signSteps = [
  { begin: .14, end: .43, line: sun, draw: true },
  { begin: .43, end: .49, line: [sun[sun.length - 1], horizon[1]], draw: false },
  { begin: .49, end: .65, line: [horizon[1], horizon[0]], draw: true },
  { begin: .65, end: .75, line: [horizon[0], track[0]], draw: false },
  { begin: .75, end: .85, line: track, draw: true },
] as const

/** Turn the palm edge on and draw it back between strokes. */
function sign(hand: YetiHandGoal, t: number, child: boolean): number {
  const amount = hold(t, 1, .14)
  if (!amount) return 0
  let step = 0
  while (step < signSteps.length - 1 && t > signSteps[step].end) step++
  const { line, begin, end, draw } = signSteps[step]
  const u = ease((t - begin) / (end - begin))
  const at = u * (line.length - 1)
  const i = Math.min(Math.floor(at), line.length - 2)
  const from = line[i], to = line[i + 1], progress = at - i
  const edge = draw ? 0 : 4 * u * (1 - u)
  // A guest facing the walker sees the walker's +Z on the left.
  const size = child ? .6 : .72
  const y = .18 + size * (mix(from[1], to[1], progress) - .5)
  const z = .49 - size * (mix(from[0], to[0], progress) - .5)
  hand.x = mix(hand.x, .68 - .14 * edge, amount)
  hand.y = mix(hand.y, y, amount)
  hand.z = mix(hand.z, z, amount)
  hand.palm.x = mix(hand.palm.x, 1 - .9 * edge, amount)
  hand.palm.y = mix(hand.palm.y, line === track ? -.25 * u : 0, amount)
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
