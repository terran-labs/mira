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
import { legDistance } from './plan'
import type {
  CreatureActivity, CreatureGroup, CreatureLeg, CreatureMember, CreaturePath, CreaturePlan, CreatureStagger, GaitSpec, LegSpec,
} from './plan'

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
  /** The gait it is moving in. None while it stands. */
  gait?: GaitSpec
  /** How far into each activity the animal is, 0 to 1. At most one is above 0. */
  graze: number; look: number; rest: number; drink: number
  /** Seconds since it last arrived, and until it next steps off. */
  since: number; until: number
  feet: CreatureFoot[]
  sway: CreatureSway
}

/**
 * What the gait adds to the trunk, from `walkPose` or `standPose` for `settlePose`. Each pose has its own: an animal is
 * also posed at moments to come, to see where its way leads, while it is being posed now.
 */
export interface CreatureSway {
  bob: number; rock: number
  /** The foot in the air to or from the print it has ahead of the others, both its prints and how far it is between them, 0 to 1. */
  led?: { foot: number; part: number; from: { x: number; y: number; z: number }; to: { x: number; y: number; z: number } }
}

export function newCreaturePose(legs: number): CreaturePose {
  return {
    x: 0, y: 0, z: 0, hx: 1, hz: 0, yaw: 0, pitch: 0, roll: 0, speed: 0, stride: 0, moving: false,
    graze: 0, look: 0, rest: 0, drink: 0, since: 0, until: 0,
    feet: Array.from({ length: legs }, () => ({ x: 0, y: 0, z: 0, hx: 1, hz: 0, stance: 1 as const, swing: 0, lift: 0 })),
    sway: { bob: 0, rock: 0 },
  }
}

const mod = (x: number, d: number) => ((x % d) + d) % d
const clamp01 = (x: number) => x < 0 ? 0 : x > 1 ? 1 : x
const ease = (t: number) => t * t * (3 - 2 * t)

/** Where an animal stands and faces, and the foot it has ahead of the others there. */
type Seat = { x: number; z: number; hx: number; hz: number; ahead?: CreatureStagger }
const seat: Seat = { x: 0, z: 0, hx: 1, hz: 0 }
const from: Seat & { y: number } = { x: 0, z: 0, hx: 1, hz: 0, y: 0 }
const to: Seat & { y: number } = { x: 0, z: 0, hx: 1, hz: 0, y: 0 }

function pathAt(path: CreaturePath, s: number, out: Seat): number {
  const f = Math.min(path.n - 1, Math.max(0, s / path.ds))
  const i = Math.min(path.n - 2, Math.floor(f)), t = f - i
  if (t === 0 || t === 1) {
    // Exactly on a sample: hand it back untouched, so a seat read here matches bit for bit
    // wherever else it is read.
    const k = i + t
    out.x = path.x[k]; out.z = path.z[k]; out.hx = path.hx[k]; out.hz = path.hz[k]
    return path.u[k]
  }
  out.x = path.x[i] + (path.x[i + 1] - path.x[i]) * t
  out.z = path.z[i] + (path.z[i + 1] - path.z[i]) * t
  const hx = path.hx[i] + (path.hx[i + 1] - path.hx[i]) * t
  const hz = path.hz[i] + (path.hz[i + 1] - path.hz[i]) * t
  const len = Math.sqrt(hx * hx + hz * hz)
  if (len > 1e-9) { out.hx = hx / len; out.hz = hz / len }
  else { out.hx = path.hx[i]; out.hz = path.hz[i] }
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

/** Speed `t` seconds into the moving part of a leg. */
function legSpeed(leg: CreatureLeg, t: number): number {
  if (t <= 0 || t >= leg.move) return 0
  return leg.speed * Math.min(1, t / leg.ramp, (leg.move - t) / leg.ramp)
}

function place(at: Seat, member: CreatureMember, foot: number, out: Seat): void {
  const leg = member.spec.species.legs[foot], scale = member.spec.scale
  const x = at.ahead?.foot === foot ? leg.footX + at.ahead.by : leg.footX
  out.x = at.x + (x * at.hx - leg.footZ * at.hz) * scale
  out.z = at.z + (x * at.hz + leg.footZ * at.hx) * scale
  out.hx = at.hx; out.hz = at.hz
}

/** Where the feet stand before the first step of the leg being walked. */
const origin: Seat = { x: 0, z: 0, hx: 1, hz: 0 }

/** Where footfall `k` of one foot lands on a leg, and whether that is the print it has ahead of the others. */
function footfall(member: CreatureMember, leg: CreatureLeg, foot: number, k: number, gait: GaitSpec, out: Seat): boolean {
  const path = leg.path
  // Before the first step the foot is where the animal was standing.
  let standing = k < 0
  if (!standing) {
    const u = k + gait.phases[foot] + gait.duty * .5, last = u >= path.u[path.n - 1]
    const s = last ? path.length : distanceAt(path, u)
    pathAt(path, s, seat)
    seat.ahead = last ? path.ahead : undefined
    // A foot that stood ahead has had its first short step already. Going straight on it waits for one that
    // carries it further, or it would lift only to come down in its own print. Turning, it steps at once.
    standing = !last && !leg.still && origin.ahead?.foot === foot && s < 1.5 * origin.ahead.by * member.spec.scale
      && seat.hx * origin.hx + seat.hz * origin.hz > .9
  }
  const at = standing ? origin : seat
  place(at, member, foot, out)
  return at.ahead?.foot === foot
}

export type CreatureGround = (x: number, z: number) => number
export type CreatureSeat = Seat

/** The seat `s` metres along a path. */
export function seatOnPath(path: CreaturePath, s: number, out: CreatureSeat): void {
  pathAt(path, s, out)
  out.ahead = undefined
}

/** The seat at the start or the end of a path, with the foot it ends on ahead of the others. */
export function pathSeat(path: CreaturePath, end: boolean, out: CreatureSeat): CreatureSeat {
  pathAt(path, end ? path.length : 0, out)
  out.ahead = end ? path.ahead : undefined
  return out
}

/**
 * Body and feet `into` seconds into walking one leg, having stood at `start` before it. Fills
 * everything but the trunk's height and tilt; `settlePose` finishes it.
 */
export function walkPose(member: CreatureMember, leg: CreatureLeg, into: number, start: CreatureSeat,
  ground: CreatureGround, out: CreaturePose): void {
  const gait = leg.gait, path = leg.path
  const species = member.spec.species, scale = member.spec.scale, count = species.legs.length
  let bob = 0, rock = 0
  origin.x = start.x; origin.z = start.z; origin.hx = start.hx; origin.hz = start.hz; origin.ahead = start.ahead
  const end = path.u[path.n - 1]
  const stepOff = -(1 - gait.duty)
  let u: number, s = 0, speed = 0
  if (into < leg.pre) u = stepOff * (1 - into / leg.pre)
  else if (into < leg.pre + leg.move) {
    s = legDistance(leg, into - leg.pre)
    speed = legSpeed(leg, into - leg.pre)
    u = pathAt(path, s, seat)
  } else {
    s = path.length
    u = end + (1 - gait.duty * .5) * clamp01((into - leg.pre - leg.move) / leg.post)
  }
  // A turn on the spot steps without travelling.
  if (leg.still) speed = 0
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
  out.speed = speed; out.stride = u; out.moving = true; out.gait = gait
  out.since = 0; out.until = 0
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
  const { sway } = out
  sway.led = undefined
  for (let i = 0; i < count; i++) {
    const foot = out.feet[i]
    const cycle = u - gait.phases[i], k = Math.floor(cycle), part = cycle - k
    const leaves = footfall(member, leg, i, k, gait, from)
    from.y = ground(from.x, from.z)
    if (part < gait.duty) {
      foot.x = from.x; foot.y = from.y; foot.z = from.z; foot.hx = from.hx; foot.hz = from.hz
      foot.stance = 1; foot.swing = 0; foot.lift = 0
      continue
    }
    const comes = footfall(member, leg, i, k + 1, gait, to)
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
    const hLen = Math.sqrt(hx * hx + hz * hz)
    if (hLen > 1e-9) { foot.hx = hx / hLen; foot.hz = hz / hLen }
    else { foot.hx = from.hx; foot.hz = from.hz }
    const lift = gait.lift * scale * Math.min(1, .25 + step / reach) * Math.sin(Math.PI * w)
    // The body rides the straight line between footfalls; the foot itself clears the ground.
    const line = from.y + (to.y - from.y) * e
    foot.y = Math.max(line, ground(foot.x, foot.z)) + lift
    foot.stance = 0; foot.swing = w; foot.lift = foot.y - line
    if (leaves || comes) sway.led = { foot: i, part: e, from: { x: from.x, y: from.y, z: from.z }, to: { x: to.x, y: to.y, z: to.z } }
  }
  sway.bob = bob; sway.rock = rock
}

/** Standing on `at`: square, but for a foot it has ahead there. `settlePose` finishes it. */
export function standPose(member: CreatureMember, at: CreatureSeat, ground: CreatureGround, out: CreaturePose): void {
  const count = member.spec.species.legs.length
  for (let i = 0; i < count; i++) {
    const foot = out.feet[i]
    place(at, member, i, foot)
    foot.y = ground(foot.x, foot.z); foot.stance = 1; foot.swing = 0; foot.lift = 0
  }
  out.x = at.x; out.z = at.z; out.hx = at.hx; out.hz = at.hz
  out.speed = 0; out.stride = 0; out.moving = false; out.gait = undefined
  out.sway.bob = 0; out.sway.rock = 0; out.sway.led = undefined
}

/** Fit the trunk to the ground and the feet after `walkPose` or `standPose`. */
export function settlePose(member: CreatureMember, ground: CreatureGround, out: CreaturePose): void {
  const species = member.spec.species, scale = member.spec.scale, count = species.legs.length
  const { bob, rock, led } = out.sway
  out.yaw = Math.atan2(-out.hz, out.hx)
  if (!count) {
    // A swimmer has no feet: it rides the surface it was given as the ground.
    out.pitch = rock; out.roll = 0
    out.y = ground(out.x, out.z) + bob
    return
  }

  // The body follows the ground it stands over, sampled under its shoulders, haunches and
  // flanks. That is smooth in where the animal is, so the trunk never twitches with a footfall;
  // the legs then take up the difference between the trunk and each foot.
  let foreX = 0, hindX = 0, foreN = 0, hindN = 0, half = 0
  for (const leg of species.legs) {
    if (leg.fore) { foreX += leg.hipX; foreN++ } else { hindX += leg.hipX; hindN++ }
    half += Math.abs(leg.footZ)
  }
  foreX = foreN > 0 ? foreX * scale / foreN : 0
  hindX = hindN > 0 ? hindX * scale / hindN : 0
  // A biped balances between its chest and its tail root, not between two pairs of legs.
  if (species.trunk) { foreX = species.trunk.fore * scale; hindX = species.trunk.aft * scale }
  half = Math.max(.02, 1.6 * scale * half / count)
  const mid = (foreX + hindX) * .5
  const fore = ground(out.x + foreX * out.hx, out.z + foreX * out.hz)
  const hind = ground(out.x + hindX * out.hx, out.z + hindX * out.hz)
  const right = ground(out.x + mid * out.hx - half * out.hz, out.z + mid * out.hz + half * out.hx)
  const left = ground(out.x + mid * out.hx + half * out.hz, out.z + mid * out.hz - half * out.hx)
  const spanX = foreX - hindX
  const lean = species.tilt?.pitch ?? .42, bank = species.tilt?.roll ?? .2
  out.pitch = (Math.abs(spanX) > 1e-6 ? Math.max(-lean, Math.min(lean, Math.atan2(fore - hind, spanX))) : 0) + rock
  out.roll = Math.max(-bank, Math.min(bank, .6 * Math.atan2(left - right, 2 * half)))
  out.y = (fore + hind + left + right) * .25 + bob

  // No leg may be asked to reach further than its bones: lower the body until all can. Feet
  // in the air count too, so the body does not drop on the frame a foot lands.
  let drop = 0
  for (let i = 0; i < count; i++) {
    const leg = species.legs[i], foot = out.feet[i]
    creatureHip(out, member, i, hip)
    // A foot that reaches ahead down a bank holds the body low. It gives that up over the whole of the step, not with
    // the lift of the hoof. Between two prints a leg never needs more than its way along makes of what they need.
    drop = Math.max(drop, led?.foot !== i ? tooHigh(leg, scale, foot)
      : Math.max(0, tooHigh(leg, scale, led.from)) * (1 - led.part) + Math.max(0, tooHigh(leg, scale, led.to)) * led.part)
  }
  out.y -= drop
}

/** How far `hip` is above where its leg, all but straight, would still have the foot at `at`. */
function tooHigh(leg: LegSpec, scale: number, at: { x: number; y: number; z: number }): number {
  const far = legReach(leg) * scale * REACH
  const flat = (hip.x - at.x) ** 2 + (hip.z - at.z) ** 2
  return hip.y - at.y - leg.ankle * scale - Math.sqrt(Math.max(0, far * far - flat))
}

const here: CreatureSeat = { x: 0, z: 0, hx: 1, hz: 0 }

/**
 * Fill `out` for one member at room time `t` (seconds). Returns the activity of the stop it is
 * at or heading for.
 */
export function creaturePose(plan: CreaturePlan, group: number, index: number, t: number,
  ground: CreatureGround, out: CreaturePose): CreatureActivity {
  const herd: CreatureGroup = plan.groups[group], member = herd.members[index]
  out.graze = out.look = out.rest = out.drink = 0
  out.pitch = out.roll = 0
  let activity: CreatureActivity = 'graze'

  const safeT = Number.isFinite(t) ? t : 0
  if (!member.legs.length) {
    // A group with nowhere to walk still lives where it stands.
    here.x = member.x; here.z = member.z; here.hx = member.hx; here.hz = member.hz; here.ahead = undefined
    standPose(member, here, ground, out)
    const round = mod(safeT + (member.seed >>> 0) % 97, 26)
    out.since = round; out.until = 26 - round
    out.graze = ease(clamp01(Math.min(round - 1, 17 - round) / 1.6))
  } else {
    const clock = mod(safeT + herd.phase, herd.cycle)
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
      const leg = member.legs[active]
      // It walks off the feet the last walk left it on, or the feet it turned round on.
      if (leg.turn) pathSeat(leg.path, false, here)
      else pathSeat(member.legs[(active + member.legs.length - 1) % member.legs.length].path, true, here)
      walkPose(member, leg, into, here, ground, out)
      out.since = 0; out.until = 0
      activity = herd.stops[leg.to].activity
    } else {
      // Standing at a stop on the feet it arrived on, easing round to face the way it leaves.
      const leg = member.legs[arrived], next = member.legs[(arrived + 1) % member.legs.length]
      activity = herd.stops[leg.to].activity
      const about = next.turn
      const turning = about ? mod(clock - about.start, herd.cycle) : Infinity
      if (about && turning < about.pre + about.move + about.post) {
        // Coming about on the spot, stepping round, before it leaves.
        walkPose(member, about, turning, pathSeat(leg.path, true, here), ground, out)
        out.since = since; out.until = 0
      } else if (about && until < mod(about.start - clock, herd.cycle)) {
        // Turned, and waiting the last moment before it steps off.
        standPose(member, pathSeat(next.path, false, here), ground, out)
        out.since = since; out.until = until
      } else {
        standPose(member, pathSeat(leg.path, true, here), ground, out)
        if (about) until = mod(about.start - clock, herd.cycle)
        else {
          // With no turn to make, the body eases the last degree or two onto the way out.
          const total = since + until
          const turn = total > 0 ? ease(clamp01(since / total)) : 0
          const hx = here.hx + (next.path.hx[0] - here.hx) * turn, hz = here.hz + (next.path.hz[0] - here.hz) * turn
          const hLen = Math.sqrt(hx * hx + hz * hz)
          if (hLen > 1e-9) { out.hx = hx / hLen; out.hz = hz / hLen }
          else { out.hx = here.hx; out.hz = here.hz }
        }
        out.since = since; out.until = until
        out[activity] = ease(clamp01(Math.min(since - .4, until - 1) / 1.6))
      }
    }
  }
  settlePose(member, ground, out)
  return activity
}

/**
 * Where a member is standing at room time `t`: fills `out` with the seat its feet are on and
 * returns the seconds until it next steps off, or -1 while it is walking.
 */
export function creatureStanding(plan: CreaturePlan, group: number, index: number, t: number, out: CreatureSeat): number {
  const herd = plan.groups[group], member = herd.members[index]
  if (!member.legs.length || !Number.isFinite(t)) return -1
  const clock = mod(t + herd.phase, herd.cycle)
  let arrived = 0, since = Infinity, until = Infinity
  for (let i = 0; i < member.legs.length; i++) {
    const leg = member.legs[i], whole = leg.pre + leg.move + leg.post
    if (mod(clock - leg.start, herd.cycle) < whole) return -1
    const ago = mod(clock - leg.start - whole, herd.cycle), ahead = mod(leg.start - clock, herd.cycle)
    if (ago < since) { since = ago; arrived = i }
    if (ahead < until) until = ahead
  }
  // An animal that turns round before it leaves is standing only until the turn begins.
  const about = member.legs[(arrived + 1) % member.legs.length].turn
  if (about) {
    const turning = mod(clock - about.start, herd.cycle)
    if (turning < about.pre + about.move + about.post || until < mod(about.start - clock, herd.cycle)) return -1
    until = mod(about.start - clock, herd.cycle)
  }
  pathSeat(member.legs[arrived].path, true, out)
  return until
}

const legSpan = (leg: CreatureLeg) => leg.pre + leg.move + leg.post

/** What an animal is in the middle of: a leg, `into` seconds after it began, and the seat it set off from. */
export interface CreatureStep { leg: CreatureLeg; into: number; from: CreatureSeat }

/** The step of its round a member is taking at room time `t`, or nothing while it stands, with its seat in `out`. */
export function roundStep(herd: CreatureGroup, index: number, t: number, out: CreatureSeat): CreatureStep | undefined {
  const member = herd.members[index], { legs } = member
  if (!legs.length) { out.x = member.x; out.z = member.z; out.hx = member.hx; out.hz = member.hz; out.ahead = undefined; return }
  const clock = mod(t + herd.phase, herd.cycle)
  let arrived = 0, since = Infinity
  for (let i = 0; i < legs.length; i++) {
    const leg = legs[i], into = mod(clock - leg.start, herd.cycle), before = legs[(i + legs.length - 1) % legs.length]
    if (into < legSpan(leg)) return { leg, into, from: pathSeat(leg.turn ? leg.path : before.path, !leg.turn, { x: 0, z: 0, hx: 1, hz: 0 }) }
    const turn = leg.turn, turning = turn ? mod(clock - turn.start, herd.cycle) : Infinity
    if (turn && turning < legSpan(turn)) return { leg: turn, into: turning, from: pathSeat(before.path, true, { x: 0, z: 0, hx: 1, hz: 0 }) }
    if (into - legSpan(leg) < since) { since = into - legSpan(leg); arrived = i }
  }
  // Turned and about to leave, it already faces the way it goes.
  const next = legs[(arrived + 1) % legs.length]
  const turned = next.turn && mod(next.start - clock, herd.cycle) < mod(next.turn.start - clock, herd.cycle)
  pathSeat(turned ? next.path : legs[arrived].path, !turned, out)
}

/** A seat of the round and when, in seconds after the time asked about, the member is standing on it. */
export interface CreatureRest { seat: CreatureSeat; arrive: number; leave: number }

/** The next `count` seats a member stands on from room time `t`, the one it is on or walking to first. */
export function roundRests(herd: CreatureGroup, index: number, t: number, count: number): CreatureRest[] {
  const { legs } = herd.members[index], rests: CreatureRest[] = []
  if (!legs.length || !Number.isFinite(t)) return rests
  const clock = mod(t + herd.phase, herd.cycle)
  // The leg it last set off on: the one whose start is the shortest while ago.
  let last = 0, ago = Infinity
  for (let i = 0; i < legs.length; i++) {
    const since = mod(clock - (legs[i].turn ?? legs[i]).start, herd.cycle)
    if (since < ago) { ago = since; last = i }
  }
  let begun = -ago
  for (let k = 0; k < Math.min(count, legs.length); k++) {
    const leg = legs[(last + k) % legs.length], next = legs[(last + k + 1) % legs.length]
    const first = (leg.turn ?? leg).start, over = begun + mod((next.turn ?? next).start - first, herd.cycle)
    const arrive = begun + mod(leg.start - first, herd.cycle) + legSpan(leg)
    rests.push({ seat: pathSeat(leg.path, true, { x: 0, z: 0, hx: 1, hz: 0 }), arrive: Math.max(0, arrive), leave: over })
    begun = over
  }
  return rests
}

/** The furthest a leg is asked to straighten, as a share of its bones. */
export const REACH = .995
export const legReach = (leg: LegSpec) => leg.upper + leg.lower + leg.cannon
const hip = { x: 0, y: 0, z: 0 }

/** World position of a leg's hip or shoulder pivot for a pose. The rig places its joints the same way. */
export function creatureHip(pose: CreaturePose, member: CreatureMember, index: number,
  out: { x: number; y: number; z: number }): void {
  const legs = member.spec.species.legs, scale = member.spec.scale, leg = legs[index]
  if (!legs.length || !leg) { out.x = pose.x; out.y = pose.y; out.z = pose.z; return }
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

/**
 * A long leg clears a whole root, rather than tracing its top with a toe.
 * walkPose has already reconstructed the world prints, including the turn at
 * either end. Keep its planted feet exactly. Read the same two prints to set
 * the height of each arc before lift off. A gap without two sound landings is
 * rejected when planning the route, never crossed by extending a shin.
 */
export function archedWalkPose(member: CreatureMember, leg: CreatureLeg, into: number,
  start: CreatureSeat, ground: CreatureGround, out: CreaturePose, probes: readonly number[], phase = 0): void {
  walkPose(member, leg, into, start, ground, out)
  const { gait } = leg
  for (let i = 0; i < out.feet.length; i++) {
    const foot = out.feet[i]
    if (foot.stance) continue
    const k = Math.floor(out.stride - gait.phases[i])
    footfall(member, leg, i, k, gait, from)
    footfall(member, leg, i, k + 1, gait, to)
    const a = ground(from.x, from.z), b = ground(to.x, to.z)
    const dx = to.x - from.x, dz = to.z - from.z
    let rise = 0
    for (let j = 1; j < 10; j++) {
      const part = j / 10
      const h = ground(from.x + dx * part, from.z + dz * part)
      rise = Math.max(rise, (h - a - (b - a) * part) / (4 * part * (1 - part)))
    }
    const t = ease(foot.swing), line = a + (b - a) * t
    const lift = Math.min(gait.lift * member.spec.scale, .55 * Math.hypot(dx, dz))
    foot.y = Math.max(foot.y, line + (rise + lift) * 4 * t * (1 - t))
    foot.lift = foot.y - line
  }
  // The second pair feel ahead. Their tips tap the surface in turn, independent
  // of the two supporting tripods. They never contribute to the body's balance.
  for (let j = 0; j < probes.length; j++) {
    const i = probes[j], foot = out.feet[i], spec = member.spec.species.legs[i]
    const p = mod(phase + out.stride + j * .5, 1), wave = Math.sin(p * Math.PI) ** 2
    const scale = member.spec.scale
    const x = (spec.footX - .19 * wave) * scale
    const z = spec.footZ * (1 + .24 * Math.sin(2 * Math.PI * p)) * scale
    foot.x = out.x + x * out.hx - z * out.hz
    foot.z = out.z + z * out.hx + x * out.hz
    foot.lift = .18 * wave * scale
    foot.y = ground(foot.x, foot.z) + foot.lift
    foot.stance = 0
    foot.swing = p
    foot.hx = out.hx
    foot.hz = out.hz
  }
  settlePose(member, ground, out)
}
