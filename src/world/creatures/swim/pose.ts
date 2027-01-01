/**
 * Swim core (issue #863): a plan and the room clock in, an animal's place and attitude out.
 *
 * Everything here is a pure function of the plan and the time asked for, so two clients asking
 * about the same second get the same pose, and a paused game that keeps asking about one second
 * keeps getting one pose. Heading, pitch, bank and speed are read off the animal's own track by
 * differences, so a body always points the way it is going, whatever the track does.
 *
 * Every body centre is kept between the sea floor and the surface. The only times one is
 * allowed higher are a planned leap, a breath and a spy-hop, each reported on the pose so a test
 * (and the splash code) can tell them from a fault.
 */
import { pathAt, pathVertexAt, type Dweller, type Hopper, type PodEvent, type PodPlan, type School, type SwimPath, type SwimSea } from './plan'

export type SwimMood = 'travelling' | 'milling' | 'resting' | 'breathing' | 'leaping' | 'spyhop' | 'schooling' | 'home' | 'outing'

export interface SwimPose {
  x: number
  y: number
  z: number
  /** Unit heading in the horizontal plane. */
  hx: number
  hz: number
  /** Heading as a turn about +Y (root.rotation.y, with +X forward at zero). */
  yaw: number
  /** Nose up, radians. */
  pitch: number
  /** Bank into a turn, radians, right side down positive. */
  roll: number
  /** Metres a second through the water. */
  speed: number
  /** 0 to 1: at the surface taking a breath. */
  breath: number
  /** 0 to 1: clear of the water in a planned leap. */
  air: number
  /** Radians turned about the body axis so far in a spinning leap. */
  spin: number
  /** 0 to 1: standing on the tail with the head out to look round. */
  upright: number
  /** 0 to 1: away from the den (bottom dwellers). */
  away: number
  /** 0 to 1: settled on the bed for a rest. */
  rest: number
  /** 0 to 1: the share of that rest spent afloat at the surface, where no bed was fit to lie on. */
  afloat: number
  mood: SwimMood
}

export function newSwimPose(): SwimPose {
  return { x: 0, y: 0, z: 0, hx: 1, hz: 0, yaw: 0, pitch: 0, roll: 0, speed: 0, breath: 0, air: 0, spin: 0, upright: 0, away: 0, rest: 0, afloat: 0, mood: 'travelling' }
}

const TAU = Math.PI * 2
const smooth = (u: number): number => { const c = u < 0 ? 0 : u > 1 ? 1 : u; return c * c * (3 - 2 * c) }
const a = { x: 0, z: 0 }, b = { x: 0, z: 0 }, c = { x: 0, z: 0 }

/** The path with its corners rounded: the mean of three points `soft` seconds apart. */
export function softPathAt(path: SwimPath, t: number, soft: number, out: { x: number; z: number }): void {
  pathAt(path, t - soft, a); pathAt(path, t, b); pathAt(path, t + soft, c)
  out.x = (a.x + 2 * b.x + c.x) / 4
  out.z = (a.z + 2 * b.z + c.z) / 4
}

/** Least water kept between a body centre and the bed, and between it and the surface. */
export const FLOOR_CLEAR = 0.6
export const SURFACE_CLEAR = 0.12

/** Hold a height between the bed and the surface at (x, z). */
export function inWater(sea: SwimSea, x: number, z: number, y: number, clear = FLOOR_CLEAR): number {
  const depth = sea.oceanDepthAt(x, z)
  const top = sea.sea - SURFACE_CLEAR
  const floor = Math.min(top, sea.sea - depth + clear)
  return y < floor ? floor : y > top ? top : y
}

// ---------------------------------------------------------------------------------------
// Pods

/** The event a member is in at circuit time `tc`, if any. */
export function podEventAt(plan: PodPlan, member: number, tc: number): PodEvent | null {
  for (const e of plan.events) {
    if (e.start > tc) break
    if (e.member === member && e.kind !== 'pass' && tc < e.start + e.duration) return e
  }
  return null
}

/** Who holds the strand of seaweed at `t`, and how far through a hand-over it is. Null when nobody does. */
export function podPassAt(plan: PodPlan, t: number): { from: number; to: number; u: number } | null {
  if (!(plan.path.period > 0)) return null
  const tc = t - Math.floor(t / plan.path.period) * plan.path.period
  for (const e of plan.events) {
    if (e.start > tc) break
    if (e.kind === 'pass' && tc < e.start + e.duration) return { from: e.member, to: e.turns, u: (tc - e.start) / e.duration }
  }
  return null
}

interface Spot { x: number; y: number; z: number; hx: number; hz: number; breath: number; air: number; spin: number; upright: number; rest: number; afloat: number; hold: number; mood: SwimMood }

/** Seconds an animal takes to sink onto the bed for a rest, and to lift off it. */
export const REST_EASE = 14
/** Fastest a settling animal sinks, metres a second, where the rest is long enough to allow it. */
export const REST_SINK = 0.4
/** How far above the bed a resting body's centre lies. */
export const REST_CLEAR = 0.3
/** How far a member drifts from its place in the pod, metres each way. */
export const MEMBER_DRIFT = 0.25
/** How far a leaping member drops back under water, then runs ahead through the air, metres. */
export /** A spy-hopping animal's middle above the surface line, metres. */
const SPYHOP_RISE = 0.1
const LEAP_RUN = 1.2
/** Steepest a leaping body points, radians: a spinner's leap is a low arc. */
export const LEAP_PITCH = 0.8
/** Seconds over which a member's heading passes to the plan's before a rest, and back after it. */
export const REST_TURN = 5
/** How far under the surface line a body sleeping afloat hangs. */
export const FLOAT_UNDER = 0.1
const centre = { x: 0, z: 0 }, ahead = { x: 0, z: 0 }

/** Where the pod's middle is at `t`, corners rounded. */
export function podCentreAt(plan: PodPlan, t: number, out: { x: number; z: number }): void {
  softPathAt(plan.path, t, 1.6, out)
}

// Distance along a path at each vertex, then its whole length: worked out once per path.
const pathLengths = new WeakMap<SwimPath, Float64Array>()
function lengthsOf(path: SwimPath): Float64Array {
  let d = pathLengths.get(path)
  if (!d) {
    const n = path.xz.length / 2
    d = new Float64Array(n + 1)
    for (let i = 0; i < n; i++) {
      const j = (i + 1) % n, wrap = i + 1 === n ? 1 : 0
      const dx = path.xz[j * 2] + wrap * path.shiftX - path.xz[i * 2], dz = path.xz[j * 2 + 1] + wrap * path.shiftZ - path.xz[i * 2 + 1]
      d[i + 1] = d[i] + Math.sqrt(dx * dx + dz * dz)
    }
    pathLengths.set(path, d)
  }
  return d
}

/** How far along its path a pod's middle has swum at `t`, metres (any t; it grows by the path's length each circuit). */
function distanceAt(path: SwimPath, d: Float64Array, t: number): number {
  const n = path.xz.length / 2
  const laps = Math.floor(t / path.period)
  const u = t - laps * path.period
  let lo = 0, hi = n
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1
    if (path.at[mid] <= u) lo = mid
    else hi = mid
  }
  const span = path.at[lo + 1] - path.at[lo]
  return laps * d[n] + d[lo] + (d[lo + 1] - d[lo]) * (span > 0 ? (u - path.at[lo]) / span : 0)
}

/** The point `q` metres along a path (any q). Straight between vertices. */
function pointAlong(path: SwimPath, d: Float64Array, q: number, out: { x: number; z: number }): void {
  const n = path.xz.length / 2, total = d[n]
  const laps = Math.floor(q / total)
  const r = q - laps * total
  let lo = 0, hi = n
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1
    if (d[mid] <= r) lo = mid
    else hi = mid
  }
  const j = (lo + 1) % n, wrap = lo + 1 === n ? 1 : 0
  const span = d[lo + 1] - d[lo]
  const f = span > 0 ? (r - d[lo]) / span : 0
  const ax = path.xz[lo * 2], az = path.xz[lo * 2 + 1]
  out.x = ax + (path.xz[j * 2] + wrap * path.shiftX - ax) * f + laps * path.shiftX
  out.z = az + (path.xz[j * 2 + 1] + wrap * path.shiftZ - az) * f + laps * path.shiftZ
}

/** Half the stretch of path, metres, a member's heading is read across. */
const HEADING_REACH = 6
/** Half the stretch of path, metres, a member's own corner is rounded across. */
const CORNER_REACH = 1.5
const p0 = { x: 0, z: 0 }, p1 = { x: 0, z: 0 }, p2 = { x: 0, z: 0 }

// Tiny 4-slot ring cache for pod-level path lookups shared across all members of a pod
// at the same timestamp (`t - STEP`, `t`, `t + STEP`), avoiding 6x redundant binary searches.
interface PodTimeCache {
  plan: PodPlan | null
  sea: SwimSea | null
  t: number
  tc: number
  vertex: number
  hold: number
  rest: number
  kind: number
  swum: number
  milling: boolean
  lengths: Float64Array | null
}
const podCache: PodTimeCache[] = Array.from({ length: 4 }, () => ({
  plan: null, sea: null, t: NaN, tc: 0, vertex: 0, hold: 0, rest: 0, kind: 0, swum: 0, milling: false, lengths: null,
}))
let podCacheNext = 0

function podAtTime(plan: PodPlan, sea: SwimSea, t: number): PodTimeCache {
  for (let i = 0; i < 4; i++) {
    const c = podCache[i]
    if (c.plan === plan && c.sea === sea && c.t === t) return c
  }
  const slot = podCache[podCacheNext]
  podCacheNext = (podCacheNext + 1) & 3
  const path = plan.path, period = path.period
  const tc = t - Math.floor(t / period) * period
  const vertex = pathVertexAt(path, t)
  const stretch = Math.min(REST_TURN, (path.at[vertex + 1] - path.at[vertex]) * 0.5)
  const hold = plan.resting[vertex] > 0 ? 1
    : plan.resting[vertex + 1] > 0 ? smooth(1 - (path.at[vertex + 1] - tc) / stretch)
      : vertex > 0 && plan.resting[vertex - 1] > 0 ? 1 - smooth((tc - path.at[vertex]) / stretch) : 0
  let rest = 0
  const kind = plan.resting[vertex]
  if (kind > 0) {
    podCentreAt(plan, t, centre)
    const from = path.at[vertex], to = path.at[vertex + 1]
    const drop = kind === 2 ? 0 : Math.max(0, sea.oceanDepthAt(centre.x, centre.z) - plan.options.cruiseDepth)
    const ease = Math.min((to - from) * 0.3, Math.max(REST_EASE, drop * 1.5 / REST_SINK))
    rest = smooth((tc - from) / ease) * smooth((to - tc) / ease)
  }
  const lengths = lengthsOf(path)
  const swum = (distanceAt(path, lengths, t - 1.6) + 2 * distanceAt(path, lengths, t) + distanceAt(path, lengths, t + 1.6)) / 4
  slot.plan = plan; slot.sea = sea; slot.t = t
  slot.tc = tc; slot.vertex = vertex; slot.hold = hold; slot.rest = rest; slot.kind = kind
  slot.swum = swum; slot.milling = plan.milling[vertex] === 1; slot.lengths = lengths
  return slot
}

function podSpot(plan: PodPlan, sea: SwimSea, m: number, t: number, out: Spot): void {
  const member = plan.members[m], o = plan.options, path = plan.path
  const cached = podAtTime(plan, sea, t)
  const { tc, hold, rest, kind, swum, milling } = cached
  const lengths = cached.lengths!
  out.hold = hold
  // A settled animal lies still: the drift within the pod dies away with the rest.
  const sway = Math.sin(TAU * (member.sway + member.swayRate * t)) * (1 - rest)
  const right = member.right + MEMBER_DRIFT * sway, back = member.back + MEMBER_DRIFT * 0.8 * Math.cos(TAU * (member.sway + member.swayRate * 0.7 * t)) * (1 - rest)
  // Each member swims the pod's own path, its place behind the leader measured along the path
  // and not straight back: round a corner the pod bends like a line of swimmers and nobody is
  // swung through the water on the end of a rigid arm. The middle's speed changes are eased
  // (the same 1.6 s the middle's corners are rounded by) and the spacing holds at any speed.
  const q = swum - back
  pointAlong(path, lengths, q - CORNER_REACH, p0); pointAlong(path, lengths, q, p1); pointAlong(path, lengths, q + CORNER_REACH, p2)
  const cx = (p0.x + 2 * p1.x + p2.x) / 4, cz = (p0.z + 2 * p1.z + p2.z) / 4
  // Its heading is the path's across a few metres either side. Where the path doubles back
  // that stretch is short end to end: the pod closes into single file through the turn and
  // opens out again after it, which is also what keeps the heading from snapping round.
  pointAlong(path, lengths, q - HEADING_REACH, p0); pointAlong(path, lengths, q + HEADING_REACH, p2)
  let hx = p2.x - p0.x, hz = p2.z - p0.z
  const hl = Math.hypot(hx, hz)
  if (hl > 1e-6) { hx /= hl; hz /= hl } else { hx = 1; hz = 0 }
  const open = Math.min(1, hl / (HEADING_REACH * 1.7))
  out.hx = hx; out.hz = hz
  // Right of a heading (hx, hz) is (-hz, hx) with +X forward and +Z to the right at zero yaw.
  let x = cx - hz * right * open
  let z = cz + hx * right * open
  let mood: SwimMood = milling ? 'milling' : 'travelling'

  const top = sea.sea - SURFACE_CLEAR
  let y = sea.sea - o.cruiseDepth - member.down
  // A breath: the pod's beat, each partner group a moment after the last.
  const beat = t - member.breathLag
  const phase = beat - Math.floor(beat / o.breathEvery) * o.breathEvery
  let breath = 0
  // No breath is taken from the bed: a resting dive is a long one, and it surfaces after. The
  // breath fades as the animal settles, so one under way when the rest begins is not cut short.
  if (phase < o.breathFor && rest < 1) {
    const s = Math.sin(Math.PI * phase / o.breathFor)
    breath = s * s * (1 - rest)
    y += (top - y) * breath
    if (breath > 0.5) mood = 'breathing'
  }
  let air = 0, spin = 0, upright = 0
  const e = rest > 0 ? null : podEventAt(plan, m, tc)
  if (e) {
    const u = (tc - e.start) / e.duration
    // A spy-hop needs the pod idling: under way, the same slot is a leap instead.
    const leap = e.kind === 'leap' || !milling
    if (leap) {
      const height = e.kind === 'leap' ? e.height : 1.2
      const arc = Math.sin(Math.PI * u)
      // A low arc, not a jump on the spot: it drops back a little as it gathers itself, then
      // drives forward, fastest at the top, and is back in its place as it goes under.
      const run = -LEAP_RUN * Math.sin(TAU * u) * arc
      x += hx * run; z += hz * run
      y += (sea.sea + height - y) * arc
      air = smooth((y - sea.sea) / 0.4)
      spin = e.kind === 'leap' ? TAU * e.turns * smooth((u - 0.2) / 0.6) : 0
      breath = 0
      mood = 'leaping'
    } else {
      const r = smooth(u / 0.25) * smooth((1 - u) / 0.25)
      // It keeps its place in the pod as it stands: the pod only idles along while it mills, and
      // one that stopped dead would have the swimmers behind it in its own lane swim through it.
      // Its middle comes just clear of the surface, so most of the animal stands above the line:
      // what stays below is bent by the water into a wriggle (frame 05, e2fe67d50).
      y += (sea.sea + SPYHOP_RISE - y) * r
      upright = r
      breath = 0
      mood = 'spyhop'
    }
  }
  // Never below the bed. Only a leap or a head out to look is allowed above the surface line.
  const depth = sea.oceanDepthAt(x, z)
  const floor = Math.min(top, sea.sea - depth + FLOOR_CLEAR)
  if (y < floor) y = floor
  // Settling starts from where the swimming animal already is, the bed's clearance included,
  // so there is no step at the moment the rest begins.
  if (rest > 0) {
    // On the bed, or afloat just under the surface line where the plan found no bed to lie on.
    const lie = kind === 2 ? Math.max(floor, top - FLOAT_UNDER) : Math.min(top, sea.sea - depth + REST_CLEAR)
    y += (lie - y) * rest
    if (rest > 0.5) mood = 'resting'
  }
  if (y > top && !(air > 0) && !(upright > 0)) y = top
  out.rest = rest; out.afloat = kind === 2 ? rest : 0
  out.x = x; out.y = y; out.z = z; out.breath = breath; out.air = air; out.spin = spin; out.upright = upright; out.mood = mood
}

const s0: Spot = { x: 0, y: 0, z: 0, hx: 1, hz: 0, breath: 0, air: 0, spin: 0, upright: 0, rest: 0, afloat: 0, hold: 0, mood: 'travelling' }
const s1: Spot = { ...s0 }, s2: Spot = { ...s0 }
const STEP = 0.12

function attitude(pose: SwimPose, before: Spot, now: Spot, after: Spot, step: number): void {
  const vx = (after.x - before.x) / (2 * step), vy = (after.y - before.y) / (2 * step), vz = (after.z - before.z) / (2 * step)
  const flat = Math.hypot(vx, vz)
  pose.speed = Math.hypot(flat, vy)
  if (flat > 0.02) { pose.hx = vx / flat; pose.hz = vz / flat }
  pose.yaw = Math.atan2(-pose.hz, pose.hx)
  pose.pitch = flat > 0.02 || Math.abs(vy) > 0.02 ? Math.atan2(vy, Math.max(flat, 0.25)) : 0
  if (now.mood === 'leaping') pose.pitch = Math.max(-LEAP_PITCH, Math.min(LEAP_PITCH, pose.pitch))
  // Bank into the turn: how far the heading swings between the two halves of the step.
  const ax = now.x - before.x, az = now.z - before.z, bx = after.x - now.x, bz = after.z - now.z
  const cross = ax * bz - az * bx, dot = ax * bx + az * bz
  const turn = Math.abs(cross) + Math.abs(dot) > 1e-9 ? Math.atan2(cross, dot) / step : 0
  const bank = turn * flat * 0.09
  pose.roll = bank > 0.7 ? 0.7 : bank < -0.7 ? -0.7 : bank
}

/** One pod member at room time `t`. */
export function podPose(plan: PodPlan, sea: SwimSea, m: number, t: number, pose: SwimPose): SwimPose {
  if (!(plan.path.period > 0) || !plan.members[m]) return pose
  podSpot(plan, sea, m, t - STEP, s0)
  podSpot(plan, sea, m, t + STEP, s2)
  podSpot(plan, sea, m, t, s1)
  pose.x = s1.x; pose.y = s1.y; pose.z = s1.z
  // Too slow to read a heading from its own motion, it faces the way the plan does, so the
  // pose never depends on the frame before it.
  pose.hx = s1.hx; pose.hz = s1.hz
  attitude(pose, s0, s1, s2, STEP)
  // The plan's heading takes over in the seconds before a rest, holds through it and hands
  // back after. A member's own motion is the path plus its slow drift within the pod, and once
  // the path stands still the drift alone points anywhere: following it swung a turtle's head
  // a sixth of a turn in a quarter of a second as it came to rest.
  const w = s1.hold
  if (w > 0) {
    const mx = pose.hx + (s1.hx - pose.hx) * w, mz = pose.hz + (s1.hz - pose.hz) * w, ml = Math.hypot(mx, mz)
    if (ml > 1e-6) { pose.hx = mx / ml; pose.hz = mz / ml; pose.yaw = Math.atan2(-pose.hz, pose.hx) }
  }
  pose.breath = s1.breath; pose.air = s1.air; pose.spin = s1.spin; pose.upright = s1.upright; pose.away = 0; pose.rest = s1.rest; pose.afloat = s1.afloat; pose.mood = s1.mood
  return pose
}

// ---------------------------------------------------------------------------------------
// Schools

/** How many times faster than the fish a turn travels back through a school. */
export const TURN_WAVE = 6

function fishSpot(school: School, sea: number, f: number, t: number, out: Spot): void {
  const fish = school.fish[f]
  // A turn passes back through a school several times faster than the fish swim (measured in
  // real schools at five to ten times): each fish takes the leader's heading a moment late,
  // by its place in the school, and keeps its station behind along that heading.
  const lag = fish.back / (TURN_WAVE * Math.max(0.1, school.speed))
  softPathAt(school.path, t - lag, 0.8, centre)
  softPathAt(school.path, t - lag + 0.4, 0.8, ahead)
  let hx = ahead.x - centre.x, hz = ahead.z - centre.z
  const hl = Math.hypot(hx, hz)
  if (hl > 1e-6) { hx /= hl; hz /= hl } else { hx = 1; hz = 0 }
  const w = TAU * (fish.phase + t * 0.11)
  const across = fish.across + 0.18 * Math.sin(w)
  const behind = fish.back * (1 - 1 / TURN_WAVE)
  out.x = centre.x - hx * behind - hz * across
  out.z = centre.z - hz * behind + hx * across
  const y = school.y + fish.up + 0.12 * Math.sin(w * 1.7 + 1)
  const top = sea - 0.3, floor = Math.min(top, school.floor + 0.3)
  out.y = y < floor ? floor : y > top ? top : y
}

/** One fish of a school at room time `t`. */
export function schoolFishPose(school: School, sea: number, f: number, t: number, pose: SwimPose): SwimPose {
  fishSpot(school, sea, f, t - STEP, s0)
  fishSpot(school, sea, f, t + STEP, s2)
  fishSpot(school, sea, f, t, s1)
  pose.x = s1.x; pose.y = s1.y; pose.z = s1.z
  attitude(pose, s0, s1, s2, STEP)
  pose.breath = 0; pose.air = 0; pose.spin = 0; pose.upright = 0; pose.away = 0; pose.rest = 0; pose.afloat = 0; pose.mood = 'schooling'
  return pose
}

/** Where a school's middle is, for culling and for deciding which school a hull is near. */
export function schoolCentreAt(school: School, t: number, out: { x: number; z: number }): void {
  softPathAt(school.path, t, 0.8, out)
}

/** A body other things swim round: a hull, a diver, a larger animal. */
export interface SwimBody { x: number; y: number; z: number; radius: number }

/**
 * Part round a body and close behind it. Moves (x, y, z) out along the line from the body's
 * middle by a share of how far inside its reach the point is; a point outside is untouched,
 * so the school is whole again as soon as the body has gone. Stateless: nothing to settle.
 */
export function partAround(p: { x: number; y: number; z: number }, bodies: readonly SwimBody[], margin: number): void {
  for (const body of bodies) {
    const reach = body.radius + margin
    const dx = p.x - body.x, dy = p.y - body.y, dz = p.z - body.z
    const d2 = dx * dx + dy * dy + dz * dz
    if (d2 >= reach * reach) continue
    const d = Math.sqrt(d2)
    const push = (reach - d) * 0.85 * smooth((reach - d) / margin + 0.35)
    if (d > 1e-4) { p.x += dx / d * push; p.y += dy / d * push * 0.5; p.z += dz / d * push }
    else p.x += push
  }
}

// ---------------------------------------------------------------------------------------
// Bottom dwellers

/** Seconds an animal takes to come out of its den, and to settle back into it. */
export const DEN_EASE = 4

function dwellerSpot(d: Dweller, sea: SwimSea, hover: number, t: number, out: Spot & { away: number }): void {
  const tc = t - d.leaves - Math.floor((t - d.leaves) / d.cycle) * d.cycle
  const out_ = tc < d.path.period
  let x = d.x, z = d.z, away = 0
  if (out_) {
    softPathAt(d.path, tc, 1.2, centre)
    away = smooth(tc / DEN_EASE) * smooth((d.path.period - tc) / DEN_EASE)
    // The rounded path cuts the corner at the den: draw the ends back onto the den itself.
    x = d.x + (centre.x - d.x) * away
    z = d.z + (centre.z - d.z) * away
  }
  const depth = sea.oceanDepthAt(x, z)
  const floor = depth > 0 ? sea.sea - depth : d.y
  out.x = x; out.z = z
  out.y = Math.min(sea.sea - SURFACE_CLEAR, floor + hover * away + 0.02)
  out.away = away
  out.mood = out_ ? 'outing' : 'home'
}

const d0 = { ...s0, away: 0 }, d1 = { ...s0, away: 0 }, d2 = { ...s0, away: 0 }

/** A bottom dweller at room time `t`; `hover` is how far off the bed it travels when out. */
export function dwellerPose(d: Dweller, sea: SwimSea, hover: number, t: number, pose: SwimPose): SwimPose {
  dwellerSpot(d, sea, hover, t - STEP, d0)
  dwellerSpot(d, sea, hover, t + STEP, d2)
  dwellerSpot(d, sea, hover, t, d1)
  pose.x = d1.x; pose.y = d1.y; pose.z = d1.z
  attitude(pose, d0, d1, d2, STEP)
  pose.breath = 0; pose.air = 0; pose.spin = 0; pose.upright = 0; pose.away = d1.away; pose.rest = 0; pose.afloat = 0; pose.mood = d1.mood
  return pose
}

// ---------------------------------------------------------------------------------------
// Hoppers at the water's edge

/** Seconds a hop takes, and how high its arc rises, metres. */
export const HOP_SECONDS = 0.55
export const HOP_HEIGHT = 0.16
/** How far under the surface a perched hopper's body sits: its eyes are out, the rest is in. */
export const PERCH_UNDER = 0.03
/** Seconds after landing a hopper may hold its back fin up, as one greets another. */
export const FLAG_SECONDS = 2.6

const perchOf = (h: Hopper, k: number): number => {
  const n = h.perches.length / 2
  return ((hashStep(h.seed, k) % n) + n) % n
}
// A small integer mix for the perch a hopper is on in slot k: the same on every client.
function hashStep(seed: number, k: number): number {
  let x = (seed ^ Math.imul(k | 0, 0x9e3779b1)) | 0
  x = Math.imul(x ^ (x >>> 15), 0x85ebca6b)
  x = Math.imul(x ^ (x >>> 13), 0xc2b2ae35)
  return (x ^ (x >>> 16)) >>> 0
}

function hopperSpot(h: Hopper, sea: number, t: number, out: Spot): void {
  const k = Math.floor((t + h.lag) / h.every)
  const into = t + h.lag - k * h.every
  const a = perchOf(h, k), b = perchOf(h, k + 1)
  const ax = h.perches[a * 2], az = h.perches[a * 2 + 1], bx = h.perches[b * 2], bz = h.perches[b * 2 + 1]
  // Perched: its back just under the surface, or on the mud where the water is thinner than it.
  const rest = (i: number): number => Math.max(h.beds[i] + 0.025, sea - PERCH_UNDER)
  const w = (into - (h.every - HOP_SECONDS)) / HOP_SECONDS
  if (w > 0 && a !== b) {
    const s = smooth(w)
    out.x = ax + (bx - ax) * s; out.z = az + (bz - az) * s
    out.air = Math.sin(Math.PI * w)
    out.y = rest(a) + (rest(b) - rest(a)) * s + HOP_HEIGHT * out.air
    out.mood = 'leaping'
  } else {
    out.x = ax; out.z = az; out.y = rest(a); out.air = 0
    out.mood = 'home'
  }
  // The way it faces: along the hop it last made, turning to the next one before it goes.
  const p = perchOf(h, k - 1)
  let ix = ax - h.perches[p * 2], iz = az - h.perches[p * 2 + 1]
  let ox = bx - ax, oz = bz - az
  const il = Math.hypot(ix, iz), ol = Math.hypot(ox, oz)
  if (il > 1e-6) { ix /= il; iz /= il } else { ix = 1; iz = 0 }
  if (ol > 1e-6) { ox /= ol; oz /= ol } else { ox = ix; oz = iz }
  const turn = smooth((into - (h.every - HOP_SECONDS - 1.6)) / 1.4)
  const mx = ix + (ox - ix) * turn, mz = iz + (oz - iz) * turn, ml = Math.hypot(mx, mz)
  if (ml > 1e-6) { out.hx = mx / ml; out.hz = mz / ml } else { out.hx = ox; out.hz = oz }
  // The flag: up for a moment after one landing in three, never during a hop.
  const flagged = hashStep(h.seed ^ 0x5bd1, k) % 3 === 0 && into < FLAG_SECONDS && out.air === 0
  out.upright = flagged ? Math.sin(Math.PI * into / FLAG_SECONDS) ** 2 : 0
  out.breath = 0; out.spin = 0; out.rest = 0
}

const h1: Spot = { ...s0 }

/**
 * A hopper at room time `t`. `air` is the arc of a hop (0 on a perch), `upright` how far its
 * back fin is raised. Its heading is planned, never read from the frame before.
 */
export function hopperPose(h: Hopper, sea: number, t: number, pose: SwimPose): SwimPose {
  if (h.perches.length < 4) return pose
  hopperSpot(h, sea, t, h1)
  pose.x = h1.x; pose.y = h1.y; pose.z = h1.z
  pose.hx = h1.hx; pose.hz = h1.hz
  pose.yaw = Math.atan2(-pose.hz, pose.hx)
  // Nose up as it leaves, down as it lands.
  const k = Math.floor((t + h.lag) / h.every)
  const w = (t + h.lag - k * h.every - (h.every - HOP_SECONDS)) / HOP_SECONDS
  pose.pitch = h1.air > 0 ? 0.6 * Math.cos(Math.PI * w) : 0
  pose.roll = 0
  pose.speed = h1.air > 0 ? 1 : 0
  pose.breath = 0; pose.air = h1.air; pose.spin = 0; pose.upright = h1.upright; pose.away = 0; pose.rest = 0; pose.afloat = 0; pose.mood = h1.mood
  return pose
}

// ---------------------------------------------------------------------------------------
// Rhythms shared by more than one animal

/** 0 by day, 1 by night, easing through dusk (17 to 20 h) and dawn (5 to 8 h). `hour` is the sun's, 0 to 24. */
export function nightShare(hour: number): number {
  const h = hour - Math.floor(hour / 24) * 24
  return h >= 12 ? smooth((h - 17) / 3) : 1 - smooth((h - 5) / 3)
}

/**
 * A trip to the surface for a gulp of air, and the slow drift back down: 0 on the bed, 1 at
 * the surface. One trip every `every` seconds on the animal's own offset: `up` seconds rising,
 * a moment at the top, `down` seconds sinking. Pure in the seed and the clock.
 */
export function gulpAt(seed: number, t: number, every: number, up: number, down: number): { share: number; sinking: number } {
  const lag = ((seed >>> 0) % 4096) / 4096 * every
  const into = t + lag - Math.floor((t + lag) / every) * every
  const top = 1.2
  if (into < up) { gulp.share = smooth(into / up); gulp.sinking = 0 }
  else if (into < up + top) { gulp.share = 1; gulp.sinking = 0 }
  else if (into < up + top + down) { const w = (into - up - top) / down; gulp.share = 1 - smooth(w); gulp.sinking = Math.sin(Math.PI * w) }
  else { gulp.share = 0; gulp.sinking = 0 }
  return gulp
}
const gulp = { share: 0, sinking: 0 }
