/**
 * Ground animals (issue #762): a plan and a moment on the room clock give one animal's body
 * and feet. Stateless: any client asking about the same moment gets the same answer, which is
 * what lets a late joiner see the herd mid-stride exactly where everyone else does.
 *
 * Feet never slide. Footfalls are keyed to strides travelled along the path (`path.u`), not to
 * time: footfall k of a leg is one fixed world point, the foot stands on it for the planted
 * share of the stride and swings to footfall k + 1 for the rest. An animal steps off by
 * lifting its first feet before its body moves, and squares up after it stops, so the feet it
 * arrives on are the feet it grazes on and the feet it leaves from.
 *
 * The body rides the feet: height from all four, pitch from fore against hind, roll from left
 * against right, then lowered as far as the longest planted leg needs.
 */
import type { CreatureActivity, CreatureGroup, CreatureLeg, CreatureMember, CreaturePath, CreaturePlan, GaitSpec, LegSpec } from './plan'

export interface CreatureFoot {
  x: number; y: number; z: number
  /** Unit heading of the sole. */
  hx: number; hz: number
  /** 1 while planted. A planted foot's x, y, z are identical from frame to frame. */
  stance: 0 | 1
  /** 0 to 1 through the swing, 0 when planted. */
  swing: number
  /** Height above the line between its two footfalls, 0 when planted. */
  lift: number
}

export interface CreaturePose {
  /** Body origin: on the ground under the body's middle when standing square. */
  x: number; y: number; z: number
  hx: number; hz: number
  /** three.js rotation.y that turns local +X onto the heading. */
  yaw: number
  /** Nose up, radians; and right side down, radians. Both turn about the hip line. */
  pitch: number
  roll: number
  /** Metres a second over the ground. */
  speed: number
  /** Strides into the current walk, for anything that keeps time with the feet. */
  stride: number
  moving: boolean
  /** How far into each activity the animal is, 0 to 1. At most one is above 0. */
  graze: number; look: number; rest: number; drink: number
  /** Seconds since it last arrived, and until it next steps off. */
  since: number; until: number
  feet: CreatureFoot[]
}

export function newCreaturePose(legs: number): CreaturePose {
  return {
    x: 0, y: 0, z: 0, hx: 1, hz: 0, yaw: 0, pitch: 0, roll: 0, speed: 0, stride: 0, moving: false,
    graze: 0, look: 0, rest: 0, drink: 0, since: 0, until: 0,
    feet: Array.from({ length: legs }, () => ({ x: 0, y: 0, z: 0, hx: 1, hz: 0, stance: 1 as const, swing: 0, lift: 0 })),
  }
}

const mod = (x: number, d: number) => ((x % d) + d) % d
const clamp01 = (x: number) => x < 0 ? 0 : x > 1 ? 1 : x
const ease = (t: number) => t * t * (3 - 2 * t)

interface Seat { x: number; z: number; hx: number; hz: number }
const seat: Seat = { x: 0, z: 0, hx: 1, hz: 0 }
const from: Seat & { y: number } = { x: 0, z: 0, hx: 1, hz: 0, y: 0 }
const to: Seat & { y: number } = { x: 0, z: 0, hx: 1, hz: 0, y: 0 }

function pathAt(path: CreaturePath, s: number, out: Seat): number {
  const f = Math.min(path.n - 1, Math.max(0, s / path.ds))
  const i = Math.min(path.n - 2, Math.floor(f)), t = f - i
  out.x = path.x[i] + (path.x[i + 1] - path.x[i]) * t
  out.z = path.z[i] + (path.z[i + 1] - path.z[i]) * t
  const hx = path.hx[i] + (path.hx[i + 1] - path.hx[i]) * t
  const hz = path.hz[i] + (path.hz[i + 1] - path.hz[i]) * t
  const inv = 1 / Math.sqrt(hx * hx + hz * hz)
  out.hx = hx * inv; out.hz = hz * inv
  return path.u[i] + (path.u[i + 1] - path.u[i]) * t
}

/** Distance along the path at which `u` strides have been taken. */
function distanceAt(path: CreaturePath, u: number): number {
  let lo = 0, hi = path.n - 1
  if (u <= path.u[0]) return 0
  if (u >= path.u[hi]) return path.length
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1
    if (path.u[mid] <= u) lo = mid
    else hi = mid
  }
  return (lo + (u - path.u[lo]) / (path.u[hi] - path.u[lo])) * path.ds
}

/** Distance covered `t` seconds into the moving part of a leg, and the speed there. */
function travelled(leg: CreatureLeg, t: number): [number, number] {
  const { speed, ramp, move, path } = leg
  if (t <= 0) return [0, 0]
  if (t >= move) return [path.length, 0]
  if (t < ramp) return [speed * t * t / (2 * ramp), speed * t / ramp]
  if (t < move - ramp) return [speed * (t - ramp * .5), speed]
  const left = move - t
  return [path.length - speed * left * left / (2 * ramp), speed * left / ramp]
}

function place(at: Seat, member: CreatureMember, foot: number, out: Seat): void {
  const leg = member.spec.species.legs[foot], scale = member.spec.scale
  out.x = at.x + (leg.footX * at.hx - leg.footZ * at.hz) * scale
  out.z = at.z + (leg.footX * at.hz + leg.footZ * at.hx) * scale
  out.hx = at.hx; out.hz = at.hz
}

/** Where footfall `k` of one foot lands on leg `index`. */
function footfall(member: CreatureMember, index: number, foot: number, k: number, gait: GaitSpec, out: Seat): void {
  const leg = member.legs[index], path = leg.path
  const phase = gait.phases[foot]
  if (k < 0) {
    // Before the first step the foot is where the last walk left it.
    const before = member.legs[(index + member.legs.length - 1) % member.legs.length].path
    pathAt(before, before.length, seat)
  } else {
    const u = k + phase + gait.duty * .5
    pathAt(path, u >= path.u[path.n - 1] ? path.length : distanceAt(path, u), seat)
  }
  place(seat, member, foot, out)
}

export type CreatureGround = (x: number, z: number) => number

/**
 * Fill `out` for one member at room time `t` (seconds). Returns the activity of the stop it is
 * at or heading for.
 */
export function creaturePose(plan: CreaturePlan, group: number, index: number, t: number,
  ground: CreatureGround, out: CreaturePose): CreatureActivity {
  const herd: CreatureGroup = plan.groups[group], member = herd.members[index]
  const species = member.spec.species, scale = member.spec.scale
  const count = species.legs.length
  out.graze = out.look = out.rest = out.drink = 0
  out.pitch = out.roll = 0
  let activity: CreatureActivity = 'graze'
  let bob = 0, rock = 0

  if (!member.legs.length) {
    // A group with nowhere to walk still lives where it stands.
    seat.x = member.x; seat.z = member.z; seat.hx = member.hx; seat.hz = member.hz
    out.x = seat.x; out.z = seat.z; out.hx = seat.hx; out.hz = seat.hz
    out.speed = 0; out.stride = 0; out.moving = false
    const round = mod(t + (member.seed >>> 0) % 97, 26)
    out.since = round; out.until = 26 - round
    out.graze = ease(clamp01(Math.min(round - 1, 17 - round) / 1.6))
    for (let i = 0; i < count; i++) {
      const foot = out.feet[i]
      place(seat, member, i, foot)
      foot.y = ground(foot.x, foot.z); foot.stance = 1; foot.swing = 0; foot.lift = 0
    }
  } else {
    const clock = mod(t + herd.phase, herd.cycle)
    let active = -1, arrived = 0, since = Infinity, until = Infinity, into = 0
    for (let i = 0; i < member.legs.length; i++) {
      const leg = member.legs[i]
      const tau = mod(clock - leg.start, herd.cycle), whole = leg.pre + leg.move + leg.post
      if (tau < whole) { active = i; into = tau }
      const ago = mod(clock - leg.start - whole, herd.cycle), ahead = mod(leg.start - clock, herd.cycle)
      if (ago < since) { since = ago; arrived = i }
      if (ahead < until) until = ahead
    }
    if (active >= 0) {
      const leg = member.legs[active], gait = leg.gait, path = leg.path
      const end = path.u[path.n - 1]
      const stepOff = -(1 - gait.duty)
      let u: number, s = 0, speed = 0
      if (into < leg.pre) u = stepOff * (1 - into / leg.pre)
      else if (into < leg.pre + leg.move) {
        [s, speed] = travelled(leg, into - leg.pre)
        u = pathAt(path, s, seat)
      } else {
        s = path.length
        u = end + (1 - gait.duty * .5) * clamp01((into - leg.pre - leg.move) / leg.post)
      }
      const pace = clamp01(speed / leg.speed)
      const bound = gait.bound
      let surge = 0
      if (bound) {
        // Faster through the air than on the ground. The shift is zero-mean over a stride and
        // scaled by pace, so it fades out as the animal pulls up and the feet never feel it.
        const mid = bound.at + bound.span * .5
        surge = bound.surge * gait.stride * scale * pace * Math.sin(2 * Math.PI * (u - mid)) / (2 * Math.PI)
      }
      pathAt(path, Math.min(path.length, Math.max(0, s + surge)), seat)
      out.x = seat.x; out.z = seat.z; out.hx = seat.hx; out.hz = seat.hz
      out.speed = speed; out.stride = u; out.moving = true
      out.since = 0; out.until = 0
      activity = herd.stops[leg.to].activity
      if (bound) {
        // An arc through the air; nose up as it leaves, nose down as the fore feet reach.
        const w = mod(u - bound.at, 1)
        if (w < bound.span) {
          const f = w / bound.span
          bob = gait.bob * scale * pace * Math.sin(Math.PI * f)
          rock = gait.rock * pace * Math.cos(Math.PI * f)
        } else rock = -gait.rock * pace * Math.cos(Math.PI * (w - bound.span) / (1 - bound.span))
      } else {
        bob = gait.bob * scale * pace * Math.sin(2 * Math.PI * gait.bobRate * u)
        rock = gait.rock * pace * Math.sin(2 * Math.PI * u)
      }
      const reach = .5 * gait.stride * scale
      for (let i = 0; i < count; i++) {
        const foot = out.feet[i]
        const cycle = u - gait.phases[i], k = Math.floor(cycle), part = cycle - k
        footfall(member, active, i, k, gait, from)
        from.y = ground(from.x, from.z)
        if (part < gait.duty) {
          foot.x = from.x; foot.y = from.y; foot.z = from.z; foot.hx = from.hx; foot.hz = from.hz
          foot.stance = 1; foot.swing = 0; foot.lift = 0
          continue
        }
        footfall(member, active, i, k + 1, gait, to)
        const step = Math.sqrt((to.x - from.x) ** 2 + (to.z - from.z) ** 2)
        if (step < 1e-6) {
          // A step onto the spot the foot already stands on is no step at all.
          foot.x = from.x; foot.y = from.y; foot.z = from.z; foot.hx = from.hx; foot.hz = from.hz
          foot.stance = 1; foot.swing = 0; foot.lift = 0
          continue
        }
        to.y = ground(to.x, to.z)
        const w = (part - gait.duty) / (1 - gait.duty), e = ease(w)
        foot.x = from.x + (to.x - from.x) * e
        foot.z = from.z + (to.z - from.z) * e
        const hx = from.hx + (to.hx - from.hx) * e, hz = from.hz + (to.hz - from.hz) * e
        const inv = 1 / Math.sqrt(hx * hx + hz * hz)
        foot.hx = hx * inv; foot.hz = hz * inv
        const lift = gait.lift * scale * Math.min(1, .25 + step / reach) * Math.sin(Math.PI * w)
        // The body rides the straight line between footfalls; the foot itself clears the ground.
        const line = from.y + (to.y - from.y) * e
        foot.y = Math.max(line, ground(foot.x, foot.z)) + lift
        foot.stance = 0; foot.swing = w; foot.lift = foot.y - line
      }
    } else {
      // Standing at a stop on the feet it arrived on, easing round to face the way it leaves.
      const leg = member.legs[arrived], next = member.legs[(arrived + 1) % member.legs.length]
      pathAt(leg.path, leg.path.length, seat)
      for (let i = 0; i < count; i++) {
        const foot = out.feet[i]
        place(seat, member, i, foot)
        foot.y = ground(foot.x, foot.z); foot.stance = 1; foot.swing = 0; foot.lift = 0
      }
      const turn = ease(clamp01(since / (since + until)))
      const hx = seat.hx + (next.path.hx[0] - seat.hx) * turn, hz = seat.hz + (next.path.hz[0] - seat.hz) * turn
      const inv = 1 / Math.sqrt(hx * hx + hz * hz)
      out.x = seat.x; out.z = seat.z; out.hx = hx * inv; out.hz = hz * inv
      out.speed = 0; out.stride = 0; out.moving = false
      out.since = since; out.until = until
      activity = herd.stops[leg.to].activity
      out[activity] = ease(clamp01(Math.min(since - .4, until - 1) / 1.6))
    }
  }
  out.yaw = Math.atan2(-out.hz, out.hx)

  // The body follows the ground it stands over, sampled under its shoulders, haunches and
  // flanks. That is smooth in where the animal is, so the trunk never twitches with a footfall;
  // the legs then take up the difference between the trunk and each foot.
  let foreX = 0, hindX = 0, foreN = 0, hindN = 0, half = 0
  for (const leg of species.legs) {
    if (leg.fore) { foreX += leg.hipX; foreN++ } else { hindX += leg.hipX; hindN++ }
    half += Math.abs(leg.footZ)
  }
  foreX *= scale / foreN; hindX *= scale / hindN
  half = Math.max(.02, 1.6 * scale * half / count)
  const mid = (foreX + hindX) * .5
  const fore = ground(out.x + foreX * out.hx, out.z + foreX * out.hz)
  const hind = ground(out.x + hindX * out.hx, out.z + hindX * out.hz)
  const right = ground(out.x + mid * out.hx - half * out.hz, out.z + mid * out.hz + half * out.hx)
  const left = ground(out.x + mid * out.hx + half * out.hz, out.z + mid * out.hz - half * out.hx)
  out.pitch = Math.max(-.42, Math.min(.42, Math.atan2(fore - hind, foreX - hindX))) + rock
  out.roll = Math.max(-.2, Math.min(.2, .6 * Math.atan2(left - right, 2 * half)))
  out.y = (fore + hind + left + right) * .25 + bob

  // No leg may be asked to reach further than its bones: lower the body until all can. Feet
  // in the air count too, so the body does not drop on the frame a foot lands.
  let drop = 0
  for (let i = 0; i < count; i++) {
    const leg = species.legs[i], foot = out.feet[i]
    creatureHip(out, member, i, hip)
    const far = legReach(leg) * scale * REACH
    const flat = (hip.x - foot.x) ** 2 + (hip.z - foot.z) ** 2
    drop = Math.max(drop, hip.y - foot.y - leg.ankle * scale - Math.sqrt(Math.max(0, far * far - flat)))
  }
  out.y -= drop
  return activity
}

/** The furthest a leg is asked to straighten, as a share of its bones. */
export const REACH = .995
export const legReach = (leg: LegSpec) => leg.upper + leg.lower + leg.cannon
const hip = { x: 0, y: 0, z: 0 }

/** World position of a leg's hip or shoulder pivot for a pose. The rig places its joints the same way. */
export function creatureHip(pose: CreaturePose, member: CreatureMember, index: number,
  out: { x: number; y: number; z: number }): void {
  const legs = member.spec.species.legs, scale = member.spec.scale, leg = legs[index]
  let mid = 0
  for (const each of legs) mid += each.hipY
  mid /= legs.length
  const cp = Math.cos(pose.pitch), sp = Math.sin(pose.pitch), cr = Math.cos(pose.roll), sr = Math.sin(pose.roll)
  const lx = leg.hipX * scale, ly = (leg.hipY - mid) * scale, lz = leg.hipZ * scale
  const px = lx * cp - ly * sp, py = lx * sp + ly * cp
  const qy = py * cr - lz * sr, qz = py * sr + lz * cr
  out.x = pose.x + px * pose.hx - qz * pose.hz
  out.y = pose.y + mid * scale + qy
  out.z = pose.z + px * pose.hz + qz * pose.hx
}
