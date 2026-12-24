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
import { pathAt, pathVertexAt, type Dweller, type PodEvent, type PodPlan, type School, type SwimPath, type SwimSea } from './plan'

export type SwimMood = 'travelling' | 'milling' | 'breathing' | 'leaping' | 'spyhop' | 'schooling' | 'home' | 'outing'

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
  mood: SwimMood
}

export function newSwimPose(): SwimPose {
  return { x: 0, y: 0, z: 0, hx: 1, hz: 0, yaw: 0, pitch: 0, roll: 0, speed: 0, breath: 0, air: 0, spin: 0, upright: 0, away: 0, mood: 'travelling' }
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

interface Spot { x: number; y: number; z: number; breath: number; air: number; spin: number; upright: number; mood: SwimMood }
const centre = { x: 0, z: 0 }, ahead = { x: 0, z: 0 }, held = { x: 0, z: 0 }

/** Where the pod's middle is at `t`, corners rounded. */
export function podCentreAt(plan: PodPlan, t: number, out: { x: number; z: number }): void {
  softPathAt(plan.path, t, 1.6, out)
}

function podSpot(plan: PodPlan, sea: SwimSea, m: number, t: number, out: Spot): void {
  const member = plan.members[m], o = plan.options
  const period = plan.path.period
  const tc = t - Math.floor(t / period) * period
  podCentreAt(plan, t, centre)
  podCentreAt(plan, t + 0.5, ahead)
  let hx = ahead.x - centre.x, hz = ahead.z - centre.z
  const hl = Math.hypot(hx, hz)
  if (hl > 1e-6) { hx /= hl; hz /= hl } else { hx = 1; hz = 0 }
  const sway = Math.sin(TAU * (member.sway + member.swayRate * t))
  const right = member.right + 0.5 * sway, back = member.back + 0.4 * Math.cos(TAU * (member.sway + member.swayRate * 0.7 * t))
  // Right of a heading (hx, hz) is (-hz, hx) with +X forward and +Z to the right at zero yaw.
  let x = centre.x - hx * back - hz * right
  let z = centre.z - hz * back + hx * right
  const milling = plan.milling[pathVertexAt(plan.path, t)] === 1
  let mood: SwimMood = milling ? 'milling' : 'travelling'

  const top = sea.sea - SURFACE_CLEAR
  let y = sea.sea - o.cruiseDepth - member.down
  // A breath: the pod's beat, each partner group a moment after the last.
  const beat = t - member.breathLag
  const phase = beat - Math.floor(beat / o.breathEvery) * o.breathEvery
  let breath = 0
  if (phase < o.breathFor) {
    const s = Math.sin(Math.PI * phase / o.breathFor)
    breath = s * s
    y += (top - y) * breath
    if (breath > 0.5) mood = 'breathing'
  }
  let air = 0, spin = 0, upright = 0
  const e = podEventAt(plan, m, tc)
  if (e) {
    const u = (tc - e.start) / e.duration
    // A spy-hop needs the pod idling: under way, the same slot is a leap instead.
    const leap = e.kind === 'leap' || !milling
    if (leap) {
      const height = e.kind === 'leap' ? e.height : 1.2
      const arc = Math.sin(Math.PI * u)
      y += (sea.sea + height - y) * arc
      air = smooth((y - sea.sea) / 0.4)
      spin = e.kind === 'leap' ? TAU * e.turns * smooth((u - 0.2) / 0.6) : 0
      breath = 0
      mood = 'leaping'
    } else {
      const r = smooth(u / 0.25) * smooth((1 - u) / 0.25)
      // Stand where it began, and catch the pod up as it lies down again.
      const t0 = t - (tc - e.start)
      podCentreAt(plan, t0, held)
      x += (held.x - centre.x) * r
      z += (held.z - centre.z) * r
      y += (sea.sea - 0.25 - y) * r
      upright = r
      breath = 0
      mood = 'spyhop'
    }
  }
  // Never below the bed. Only a leap or a head out to look is allowed above the surface line.
  const depth = sea.oceanDepthAt(x, z)
  const floor = Math.min(top, sea.sea - depth + FLOOR_CLEAR)
  if (y < floor) y = floor
  if (y > top && !(air > 0) && !(upright > 0)) y = top
  out.x = x; out.y = y; out.z = z; out.breath = breath; out.air = air; out.spin = spin; out.upright = upright; out.mood = mood
}

const s0: Spot = { x: 0, y: 0, z: 0, breath: 0, air: 0, spin: 0, upright: 0, mood: 'travelling' }
const s1: Spot = { ...s0 }, s2: Spot = { ...s0 }
const STEP = 0.12

function attitude(pose: SwimPose, before: Spot, now: Spot, after: Spot, step: number): void {
  const vx = (after.x - before.x) / (2 * step), vy = (after.y - before.y) / (2 * step), vz = (after.z - before.z) / (2 * step)
  const flat = Math.hypot(vx, vz)
  pose.speed = Math.hypot(flat, vy)
  if (flat > 0.02) { pose.hx = vx / flat; pose.hz = vz / flat }
  pose.yaw = Math.atan2(-pose.hz, pose.hx)
  pose.pitch = flat > 0.02 || Math.abs(vy) > 0.02 ? Math.atan2(vy, Math.max(flat, 0.25)) : 0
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
  attitude(pose, s0, s1, s2, STEP)
  pose.breath = s1.breath; pose.air = s1.air; pose.spin = s1.spin; pose.upright = s1.upright; pose.away = 0; pose.mood = s1.mood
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
  pose.breath = 0; pose.air = 0; pose.spin = 0; pose.upright = 0; pose.away = 0; pose.mood = 'schooling'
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
  pose.breath = 0; pose.air = 0; pose.spin = 0; pose.upright = 0; pose.away = d1.away; pose.mood = d1.mood
  return pose
}
