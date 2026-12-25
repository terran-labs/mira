/**
 * When a pod next shows itself above the water (#1065).
 *
 * A pod cruises a few metres down, and from a vehicle on the surface beside it there is nothing
 * to see: the first dolphin link started in the right place over an empty sea. What shows is a
 * leap, a head put out to look, or a back at a breath, each for a second or two, and each is in
 * the pod's plan. This reads the plan for the next of them, so a visit can start beside the place
 * a little before it happens. Nothing is moved and nothing is kept: the place and the moment are
 * the ones the pod is drawn at.
 */
import type { PodPlan, SwimSea } from './plan'
import { newSwimPose, podPose } from './pose'

export interface PodShow {
  /** A leap clear of the water, a head out to look about, or a back out at a breath. */
  kind: 'leap' | 'look' | 'breath'
  member: number
  /** Room time of its height, and where the animal is then. */
  t: number
  x: number; y: number; z: number
  /** The way it swims there. */
  hx: number; hz: number
}

/**
 * The next time one of the pod is above the water no sooner than `from` seconds after `now`: a
 * leap or a look out if one comes by `to` seconds, else a breath that does, else whichever comes
 * first. Undefined for a pod that does none of them (an empty sea, or one asleep on the bed).
 */
export function nextPodShow(plan: PodPlan, sea: SwimSea, now: number, from: number, to: number): PodShow | undefined {
  const period = plan.path.period, o = plan.options
  if (!plan.members.length || !(period > 0) || !Number.isFinite(now)) return undefined
  const pose = newSwimPose()
  const shown = (kind: PodShow['kind'], member: number, t: number): PodShow => ({ kind, member, t, x: pose.x, y: pose.y, z: pose.z, hx: pose.hx, hz: pose.hz })
  // The plan's own slots, this lap and the next, soonest first.
  let leap: PodShow | undefined
  const lap = Math.floor(now / period)
  for (let c = lap; c <= lap + 1 && !leap; c++) {
    for (const e of plan.events) {
      if (e.kind === 'pass') continue
      const t = c * period + e.start + e.duration / 2
      if (t - now < from) continue
      podPose(plan, sea, e.member, t, pose)
      // A pod at rest neither leaps nor looks out: its slot passes unused.
      if (!(pose.air > .5 || pose.upright > .5)) continue
      leap = shown(pose.air > .5 ? 'leap' : 'look', e.member, t)
      break
    }
  }
  if (leap && leap.t - now <= to) return leap
  // The middle of each member's next breath, on the pod's beat.
  let breath: PodShow | undefined
  if (o.breathEvery > 0 && o.breathFor > 0) {
    for (let m = 0; m < plan.members.length; m++) {
      const middle = plan.members[m].breathLag + o.breathFor / 2
      const first = Math.ceil((now + from - middle) / o.breathEvery) * o.breathEvery + middle
      // No breath is taken from the bed: the first few beats of a rest pass without one.
      for (let k = 0; k < 4; k++) {
        const t = first + k * o.breathEvery
        if (breath && t >= breath.t) break
        podPose(plan, sea, m, t, pose)
        if (pose.breath > .5) { breath = shown('breath', m, t); break }
      }
    }
  }
  if (breath && (breath.t - now <= to || !leap || breath.t < leap.t)) return breath
  return leap
}
