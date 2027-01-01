import { cyclePhaseFromSolarHour } from '../../sky/dayCycle'
import type { CreaturePlan } from '../plan'
import { creaturePose, newCreaturePose, type CreatureGround, type CreaturePose } from '../pose'
import type { BearLook, ElkLook } from './models'
import type { ValleyPlan } from './plan'
import { RIDE, rideMother } from './ride'
import { applyCreaturePose } from '../rig'
import type { blackBear } from './models/bear'

// Names only, for the wildlife sound lane (#849).
export const ALPINE_BIG_SOUNDS = ['bear.sniff', 'bear.dig', 'bear.rub', 'bear.sit', 'cub.play',
  'elk.chew', 'elk.drink', 'calf.trot'] as const

const mod = (x: number, n: number) => ((x % n) + n) % n
function smooth(f: number) {
  const x = Math.min(1, Math.max(0, f))
  return x * x * (3 - 2 * x)
}
const during = (t: number, from: number, to: number, fade = 1) => smooth(Math.min(t - from, to - t) / fade)

// Centre the walk to water at sunset. Between trips leave the adults grazing
// and let the calves repeat their lap. A fixed sun still has a living herd.
export function herdClock(t: number, hour: number, dayLength: number) {
  if (!(dayLength > 0)) return mod(t, 144)
  const since = mod(cyclePhaseFromSolarHour(hour) - cyclePhaseFromSolarHour(18), 1)
  const seconds = mod(since * Math.max(144, dayLength) + 61, Math.max(144, dayLength))
  if (seconds < 144) return seconds
  // Only complete play sessions fit. All four have the same planted pose
  // at the beginning and end of this interval.
  const extra = dayLength - 144
  const repeats = Math.floor(extra / 45)
  return repeats ? mod(seconds - 144, extra / repeats) * 36 / (extra / repeats) : 0
}

// Only a riding cub has a paw on another animal. Keep these contact normals
// with the family until the walking layer needs them.
type ValleyBody = Omit<CreaturePose, 'feet'> & {
  feet: (CreaturePose['feet'][number] & { face?: { x: number; y: number; z: number } })[]
}

export function newFrame() {
  const body: ValleyBody = newCreaturePose(4)
  const bear: BearLook = { stand: 0, sit: 0, roll: 0, scratch: 0, sniff: 0, blink: 0, yaw: 0 }
  const elk: ElkLook = { graze: 0, listen: 0, bugle: 0, lie: 0, chew: 0, blink: 0, yaw: 0 }
  const faces = [0, 1, 2, 3].map(() => ({ x: 0, y: 1, z: 0 }))
  return { body, bear, elk, dig: 0, play: 0, climb: 0, ride: -1, faces }
}
export type Frame = ReturnType<typeof newFrame>
export interface Gaze { side: number; weight: number }

/** When a cub's ride begins, on its round's clock: a moment after he has walked up behind her. */
function rideAt(plan: ValleyPlan, i: number): number {
  const { start, pre, move, post } = plan.plan.groups[plan.bears].members[i].legs[2]
  return start + pre + move + post + RIDE.waits
}

/** Sample the same prints even if a camera first sees the cub partway up.
 * Keep the temporary preparation pose out of the live viewer's frame. */
export function prepareBear(plan: ValleyPlan, i: number, ground: CreatureGround, model: ReturnType<typeof blackBear>) {
  const group = plan.plan.groups[plan.bears], member = group.members[i]
  model.rig.tread = ground
  const apply = (frame: Frame) => {
    applyCreaturePose(model.rig, member, frame.body)
    model.pose(frame.bear, frame.ride)
  }
  if (!i) return apply
  const start = rideAt(plan, i) - group.phase
  function sample(seconds: number) {
    const frame = newFrame()
    bearPose(plan, i, start + seconds, ground, frame)
    return frame
  }
  model.prepareRelease(seconds => apply(sample(seconds)))
  return apply
}

function paw(body: CreaturePose, i: number, forward: number, up: number) {
  if (up <= 0) return
  const p = body.feet[i]
  p.stance = 0
  p.lift = up
  p.x += forward * body.hx
  p.z += forward * body.hz
  p.y += up
}

export function bearPose(plan: ValleyPlan, i: number, t: number, ground: CreatureGround, out: Frame, gaze?: Gaze, now = t) {
  const group = plan.plan.groups[plan.bears]
  const time = mod(t + group.phase, group.cycle)
  const { body, bear } = out
  creaturePose(plan.plan, plan.bears, i, t, ground, body)
  const phase = group.members[i].seed % 500 / 100, interest = gaze?.weight ?? 0
  const ride = i ? time - rideAt(plan, i) : -1
  out.ride = ride
  if (i) {
    for (const foot of body.feet) foot.face = undefined
    rideMother(plan, t, ride, ground, group.members[i].spec.scale, out)
  }
  const rub = i ? 0 : during(time, 7, 19, 1.65)
  const sniff = i ? 0 : during(time, 45, 49, 1.6)
  // Up on the hind legs for somebody, while standing about. The cubs have walks and a ride where she has none.
  const [first, later] = [[48, 74], [45.5, 79.5], [48, 66]][i]
  const visitor = interest * Math.max(i ? during(time, 20, 24, 2) : sniff, during(time, first, first + 5), during(time, later, later + 5))
  const side = i === 1 ? -1 : 1
  const play = i ? during(time, 6, 23, 2) : 0
  out.play = play
  out.climb = i ? during(ride, -.5, RIDE.takes + .5, .5) : 0
  // Open the elbows and knees as the cub gathers its paws under its chest.
  bear.brace = during(ride, .35, 1.55, .3) + during(ride, 8.7, 9.6, .28)
  out.dig = i ? 0 : during(time, 49, 64, 2) * (1 - interest)
  const scrape = t * 5.4 + phase
  const lean = play * (.5 + .5 * Math.sin(2.3 * t + side))
  bear.stand = Math.max(rub, .64 * sniff, visitor, i ? during(time, 14, 18) * .45 : 0)
  bear.sit = i ? 0 : during(time, 95, 100, 1.35)
  // A parked visitor can interrupt a walk, never a blink or breath.
  bear.time = now
  bear.gather = i ? 0 : during(time,96.12,99.4,.94)
  bear.chew = during(time,97.12,99.48,.39) * (i ? 0 : .5 + .5*Math.sin(5.7*t))
  bear.roll = i ? during(time, i === 1 ? 18 : 8, i === 1 ? 23 : 13, 1.7) : 0
  bear.scratch = rub * Math.sin(4.38 * t) * (.75 + .25 * Math.sin(1.7 * t))
  bear.sniff = Math.max(interest, sniff, rub, lean, .12 + .12 * Math.sin(2.75 * now + phase))
  bear.blink = Math.max(smooth((Math.cos(1.2 * now + phase) - .972) / .028), rub * (.72 + .27 * Math.sin(2.2 * now)),
    .7 * during(ride, RIDE.lies, RIDE.slides - .4))
  bear.yaw = .79 * (gaze?.side ?? 0) * interest +
    (1 - interest) * (.31 * Math.sin(.72 * now + phase) + .22 * bear.scratch + .24 * lean * side)
  // She levels her back before the first cub is on it and keeps scraping: his paws are planted on
  // the coat of a mother who stands (ride.ts), so any lean would leave them in the air.
  body.pitch -= .31 * out.dig * (1 - smooth((time - 52) / 2))
  body.roll += .13 * lean * side
  if (out.dig) {
    for (let k = 0; k < 2; k++) {
      const u = scrape + k * Math.PI
      const lift = .5 + .5 * Math.sin(u)
      paw(body, k, out.dig * .18 * Math.cos(u), out.dig * (.025 + .16 * lift))
    }
  } else if (play) {
    const pat = lean * (1 - bear.roll) * (1 - bear.stand)
    paw(body, i - 1, .14 * pat, .23 * pat)
  }
}

export function elkPose(plan: ValleyPlan, i: number, t: number, clock: number, land: CreatureGround, out: Frame,
  gaze?: Gaze, route?: CreaturePlan) {
  const { body, elk } = out
  creaturePose(route ?? plan.plan, route ? 0 : plan.elk, i, clock, land, body)
  const phase = plan.plan.groups[plan.elk].members[i].seed % 700 / 100
  const interest = gaze?.weight ?? 0
  const bite = .5 + .5 * Math.sin(.61 * t + phase)
  const sip = .5 + .5 * Math.sin(.85 * t + phase)
  // At a meadow loop boundary the time since arrival wraps. Blend by the
  // actual step times so a grazer doesn't jerk upright as the clock wraps.
  const graze = i < 2 ? 1 - during(clock, 38 + 3.6 * i, 129 - 3.6 * i, 2)
    : (1 - during(clock, 3, 28, 2)) * (1 - during(clock, 39 + 3.6 * i, 129 - 3.6 * i, 2))
  const drink = body.drink * (.78 + .22 * sip)
  const browse = plan.sites.elk!.browse ? body.graze * during(clock, 45, 108) * (.78 + .22 * bite) : 0
  elk.graze = Math.max(drink, browse, graze * (i ? .78 + .22 * bite : .14 * bite)) * (1 - interest)
  elk.listen = (1 - elk.graze) * Math.max(interest, i ? .21 * bite : .78 + .21 * bite)
  elk.yaw = (.27 * Math.sin(.48 * t + phase) * (1 - interest) + .69 * (gaze?.side ?? 0) * interest) * (1 - .75 * drink)
  // The calves have finished their lap and the adults still stand side by side.
  // Turn out of the herd before lifting the face, then let the breath go.
  elk.time = t
  const outward = i === 0 ? during(clock, 28.1, 35.9, 1.28) * (1 - interest) : 0
  elk.bugle = i === 0 ? during(clock, 29.5, 34.6, 1.48) * (1 - interest) : 0
  elk.breath = elk.bugle * smooth((clock - 30.65) / 2.1)
  elk.lie = i === 1 ? during(clock, 7, 23, 3.3) * (1 - interest) : 0
  if (outward) {
    const cow = plan.plan.groups[plan.elk].members[1]
    const side = (cow.z - body.z)*body.hx - (cow.x - body.x)*body.hz
    elk.yaw += ((side < 0 ? .74 : -.74) - elk.yaw) * outward
  }
  elk.graze *= (1 - outward) * (1 - elk.lie)
  elk.listen *= 1 - elk.bugle
  elk.chew = Math.max(elk.graze, elk.lie) * (.5 + .5 * Math.cos(t * 5.1 + phase))
  elk.blink = smooth((Math.cos(1.4 * t + phase) - .972) / .028)
}
