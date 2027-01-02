/**
 * Ares residents (issue #863): where each tumbler and skimmer is at a moment of the room clock.
 *
 * Both are pure functions of the plan and the time, so every player sees the same animal in the
 * same place, and asking twice for the same moment gives the same answer to the last bit.
 *
 * A tumbler is a ball or an animal, never both while it moves: it spins only when fully curled
 * and ends every roll on a whole turn, so its feet unfold under it (the model's rule).
 *
 * A skimmer has no path of its own. It flies long arcs round the tumblers wherever they are,
 * a hand's height over the sand, rising as it banks so a wing tip never touches; when the line
 * rolls it drops in behind and weaves in its wake, and at dusk the three glide in to the middle
 * of their ground and settle in a ring, all facing in.
 */
import { ESCORT_SECONDS } from '../../../../shared/creatureEvents'
import { Activity, ARES, type AresPlan, type Leg, type Routine } from './plan'
import { alongside, joinRoll, passParked, type Driver, type Escort, type Park } from './traffic'

const { PI, sin, cos, atan2, atan, sqrt, abs, min, max, floor } = Math
const TAU = PI * 2
const clamp01 = (x: number) => (x < 0 ? 0 : x > 1 ? 1 : x)
const ease = (x: number) => { const k = clamp01(x); return k * k * (3 - 2 * k) }
const mod = (x: number, d: number) => ((x % d) + d) % d
/** From angle a toward b by the short way. */
const turnTo = (a: number, b: number, k: number) => a + atan2(sin(b - a), cos(b - a)) * k
/**
 * The heading one frame on: `want` itself when it is within `step` of the last one drawn, else that much of the way.
 * The timetable can ask for any turn in no time: a car's stop moves a tumbler's arc, a skimmer all but stands still
 * and flies back the way it came. No animal turns its body round in a frame for it (#1148).
 */
export function turnAtMost(was: number, want: number, step: number): number {
  const left = atan2(sin(want - was), cos(want - was))
  return abs(left) <= step ? want : was + (left < 0 ? -step : step)
}

export type Ground = (x: number, z: number) => number

export interface TumblerState {
  x: number; y: number; z: number
  /** Heading, radians: the root's rotation about Y. Local +X is forward. */
  yaw: number
  /** Nose-up tilt to lie along the slope, radians; 0 while it is a ball. */
  slope: number
  curl: number
  roll: number
  stride: number
  trot: number
  stand: number
  lookYaw: number
  lookPitch: number
  blink: number
  /** Metres per second over the ground. */
  speed: number
  activity: Activity
  lounge: number
  segment: number
  piled: number
  /** 1 while a dozing Tumbler has something to peer out at, else 0. The caller eases it. */
  peek: number
}

export function newTumblerState(): TumblerState {
  return { x: 0, y: 0, z: 0, yaw: 0, slope: 0, curl: 0, roll: 0, stride: 0, trot: 0, stand: 0, lookYaw: 0, lookPitch: 0, blink: 0, speed: 0, activity: Activity.Watch, lounge: 0, segment: 0, piled: 0, peek: 0 }
}

function legAt(routine: Routine, at: number): number {
  const list = routine.legs
  for (let i = list.length - 1; i > 0; i--) if (at >= list[i].start) return i
  return 0
}

const heading = (x: number, z: number) => atan2(-z, x)
const flat = { x: 0, z: 0 }

/** Finite speed and zero motion at either end, including the loop seam. */
function progress(s: Leg, local: number) {
  return s.travel ? ease((local - (s.turns ? ARES.furl : ARES.turn)) / s.travel) : 0
}

function place(s: Leg, u: number, parked?: readonly Park[]) {
  flat.x = s.ax + (s.bx - s.ax) * u
  flat.z = s.az + (s.bz - s.az) * u
  if (parked?.length) passParked(flat, s, parked)
}

/** Its tilt along the sand for the heading it has. A ball has none. */
export function tumblerSlope({ x, z, yaw, curl }: TumblerState, ground: Ground): number {
  const fx = cos(yaw), fz = -sin(yaw)
  return atan((ground(x + fx * .4, z + fz * .4) - ground(x - fx * .4, z - fz * .4)) / .8) * (1 - curl)
}

const sand = { x: 0, y: 0, z: 0 }
/** A parked car can leave the body several metres from the scheduled
 * point, even when the heading already matches. Tilt at the actual feet. */
export function followRoll(state: TumblerState, from: { x: number; y: number; z: number }, heading: number,
  parks: readonly Park[], dt: number, ground: Ground, limit?: number) {
  const { x, z, yaw } = state
  // The scout rolls in long hops. Its way is joined along the sand, and the height of the hop goes on top: a hop
  // counted as a climb would use up the whole frame and hold it in the air.
  const hop = limit === undefined ? 0 : state.y - ground(x, z)
  if (limit !== undefined) { state.y -= hop; sand.x = from.x; sand.y = ground(from.x, from.z); sand.z = from.z; from = sand }
  joinRoll(state, from, parks, dt, ground, limit)
  state.y += hop
  state.yaw = turnAtMost(heading, state.yaw, dt * ARES.tumbleTurn)
  if (x !== state.x || z !== state.z || yaw !== state.yaw) state.slope = tumblerSlope(state, ground)
}

/**
 * Tumbler `i` at room time `t`. `gaze`, when given, is something worth a look (a vehicle going
 * by). Where it is never changes for a look.
 */
export function tumblerPose(plan: AresPlan, i: number, t: number, ground: Ground, out: TumblerState, gaze?: { x: number; z: number }, parked?: readonly Park[]): TumblerState {
  const routine = plan.routines[i], { legs, personality } = routine
  const at = mod(t + routine.offset, routine.period), index = legAt(routine, at)
  const s = legs[index], prev = legs[(index + legs.length - 1) % legs.length]
  const local = at - s.start, left = s.duration - local, u = progress(s, local)
  const act = s.activity, moving = s.travel > 0, rolling = s.turns > 0
  const hold = ease(min(local, left) / min(1, s.duration / 2))
  const facing = heading(s.ex, s.ez)
  const from = heading(prev.ex, prev.ez)
  let yaw = turnTo(from, facing, ease(local / min(ARES.turn, s.duration)))
  place(s, u, parked)
  const x = flat.x, z = flat.z
  const diverted = abs(x - s.ax - (s.bx - s.ax) * u) + abs(z - s.az - (s.bz - s.az) * u) > .00001
  const lo = max(0, local - .05), hi = min(s.duration, local + .05)
  place(s, progress(s, lo), parked)
  const bx = flat.x, bz = flat.z
  place(s, progress(s, hi), parked)
  const vx = flat.x - bx, vz = flat.z - bz
  out.speed = sqrt(vx * vx + vz * vz) / (hi - lo)
  out.x = x; out.z = z; out.y = ground(x, z)
  out.segment = index; out.activity = act
  out.curl = rolling ? ease(min(local, left) / (ARES.furl - .15)) : act === Activity.Nap ? hold : 0
  out.piled = act === Activity.Nap ? hold : 0
  out.roll = TAU * s.turns * u
  out.stride = TAU * sqrt((s.bx - s.ax) ** 2 + (s.bz - s.az) ** 2) * u / .42
  out.trot = moving && !rolling ? ease(min(local - ARES.turn, left) / .4) : 0
  if (diverted && abs(vx) + abs(vz) > .0001) yaw = turnTo(yaw, heading(vx, vz), max(out.curl, out.trot))
  const { curiosity, playfulness, boldness } = personality
  const beat = local * (.65 + curiosity * .55) + i * 1.7
  const rim = act === Activity.Rim ? ease((local - ARES.turn) / .45) * ease(left / .4) : 0
  out.yaw = yaw + rim * (.08 + .12 * playfulness) * sin(local * 12)
  out.slope = tumblerSlope(out, ground)
  const watch = act === Activity.Watch ? hold : 0
  out.stand = watch * (.65 + .35 * curiosity) + rim * (.36 + .19 * sin(local * 12))
  out.lounge = act === Activity.Lounge ? hold : 0
  const dig = act === Activity.Dig ? hold : 0
  const sniff = act === Activity.Forage ? hold : 0
  out.lookYaw = .6 * sin(beat) * (watch + .52 * out.lounge) + .24 * sin(beat * 3) * (dig + sniff)
  out.lookPitch = (.1 + .14 * sin(beat * .63 + i)) * watch + .17 * rim
    - (.32 + .09 * sin(beat * 10)) * dig - (.22 + .1 * sin(beat * 4)) * sniff
  // A visitor has to catch this particular animal's attention. Only the most curious sleepers peek.
  out.peek = gaze && act === Activity.Nap && curiosity > .66 && min(local, left) > 2
    ? ease((10 - Math.hypot(gaze.x - x, gaze.z - z)) / 6) * ease(2 * sin(beat) - 1) : 0
  if (gaze && !rolling && act !== Activity.Nap && act !== Activity.Rim) {
    const dx = gaze.x - x, dz = gaze.z - z
    const interest = ease((15 + 30 * curiosity - sqrt(dx * dx + dz * dz)) / 9)
      * ease(.58 + .7 * sin(t * (.39 + .2 * boldness) + i * 2.1))
    const want = heading(dx, dz) - yaw
    const heed = interest * (1 - .88 * out.trot) * (1 - .7 * dig)
    out.lookYaw += (max(-.75, min(.75, -atan2(sin(want), cos(want)))) - out.lookYaw) * heed
    out.lookPitch += (.12 - out.lookPitch) * heed
  }
  const wink = mod(t + i * 1.9, 4.3 + .4 * i)
  out.blink = max(wink < .16 ? sin(PI * wink / .16) : 0, out.lounge * (.5 + .45 * sin(beat)))
  return out
}

export interface SkimmerState {
  x: number; y: number; z: number
  yaw: number
  /** Nose-up tilt along the slope, radians. */
  slope: number
  ripple: number
  amplitude: number
  bank: number
  settle: number
  look: number
  blink: number
  speed: number
  /** 0 flying free .. 1 in the tumblers' wake. */
  draft: number
}

export function newSkimmerState(): SkimmerState {
  return { x: 0, y: 0, z: 0, yaw: 0, slope: 0, ripple: 0, amplitude: 0, bank: 0, settle: 0, look: 0, blink: 0, speed: 0, draft: 0 }
}

/** 0 by day .. 1 through the night: the ring gathers over the first half hour after sunset. */
export function nightShare(hour: number): number {
  const h = mod(hour, 24)
  return h >= 12 ? ease((h - 18) / .6) : 1 - ease((h - 5.4) / .6)
}

const spot = { x: 0, z: 0, draft: 0 }

/** Where skimmer `j` is over the ground, before the height is known. */
function skimmerSpot(plan: AresPlan, j: number, t: number, night: number, out: typeof spot, ride?: Escort) {
  const scout = plan.routines[0], at = mod(t + scout.offset, scout.period)
  const seg = scout.legs[legAt(scout, at)], me = plan.skimmers[j]
  const local = at - seg.start, u = progress(seg, local)
  const gx = seg.ax + (seg.bx - seg.ax) * u, gz = seg.az + (seg.bz - seg.az) * u
  const draft = seg.turns ? ease((local - ARES.furl) / 3.5) * ease((ARES.furl + seg.travel - local) / 3) : 0
  const angle = me.rate * t + me.phase
  const r = me.radius + me.swell * sin(.071 * t + j * 2.3)
  const ax = r * cos(angle), az = r * sin(angle)
  const back = 3.2 + 1.7 * j, weave = (.9 + .2 * j) * sin(.95 * t + j * 2.1)
  const dx = -seg.ex * back - seg.ez * weave, dz = -seg.ez * back + seg.ex * weave
  const fx = gx + ax + (dx - ax) * draft, fz = gz + az + (dz - az) * draft
  const home = ease(night)
  out.x = fx + (me.ringX - fx) * home
  out.z = fz + (me.ringZ - fz) * home
  out.draft = draft * (1 - home)
  if (ride) alongside(out, plan.site, t - ride.start, ride)
}

/** Try both sides of a straight dust trail. A straight blend through the
 * centre of a car could swing a skimmer through half a circle in a frame.
 * Check the whole pass before leaving the flock, including the way back. */
export function escortArc(plan: AresPlan, start: number, who: number, v: Driver): Escort | undefined {
  const speed = Math.hypot(v.vx, v.vz)
  if (!(speed > 0)) return
  let best: Escort | undefined, cost = Infinity
  for (let j = 0; j < plan.skimmers.length; j++) {
    skimmerSpot(plan, j, start, 0, spot)
    const from = Math.hypot(spot.x - v.x, spot.z - v.z)
    if (from < 9 || from > 50) continue
    skimmerSpot(plan, j, start + ESCORT_SECONDS, 0, spot)
    if (Math.hypot(spot.x - v.x - v.vx * ESCORT_SECONDS, spot.z - v.z - v.vz * ESCORT_SECONDS) < 9) continue
    for (const side of [-1, 1]) {
      const ride = { ...v, by: j, who, start, sideX: -side * v.vz / speed, sideZ: side * v.vx / speed }
      let x = 0, z = 0, peak = 0, closest = Infinity, change = 0, vx = 0, vz = 0
      for (let k = 0; k <= 4 * ESCORT_SECONDS; k++) {
        const age = k / 4
        skimmerSpot(plan, j, start + age, 0, spot, ride)
        // Sweep each chord in the driver's frame, allowing for the wire's
        // quarter metres. Reject a tight pass instead of clipping its speed.
        const px = spot.x - v.x - age * v.vx, pz = spot.z - v.z - age * v.vz
        if (k) {
          const dx = px - x, dz = pz - z, length2 = dx * dx + dz * dz
          const u = length2 ? clamp01(-(x * dx + z * dz) / length2) : 0
          closest = min(closest, Math.hypot(x + u * dx, z + u * dz))
          const nextX = 4 * dx + v.vx, nextZ = 4 * dz + v.vz
          if (k > 1) change = max(change, Math.hypot(nextX - vx, nextZ - vz))
          vx = nextX; vz = nextZ
          peak = max(peak, Math.hypot(vx, vz))
        }
        x = px; z = pz
      }
      if (closest < 8.5 || peak > 28) continue
      const price = from + peak + 2 * change
      if (price < cost) { best = ride; cost = price }
    }
  }
  return best
}

/**
 * Skimmer at room time t, including any arc alongside a passing driver. `was`, when given, is the heading it was
 * last drawn at, and `step` the most it may turn from there.
 */
export function skimmerPose(plan: AresPlan, j: number, t: number, hour: number, ground: Ground, out: SkimmerState, ride?: Escort, was?: number, step = 0): SkimmerState {
  const night = nightShare(hour), me = plan.skimmers[j]
  const D = ride ? .02 : .3
  skimmerSpot(plan, j, t - D, night, spot, ride)
  const x0 = spot.x, z0 = spot.z
  skimmerSpot(plan, j, t + D, night, spot, ride)
  const x2 = spot.x, z2 = spot.z
  skimmerSpot(plan, j, t, night, spot, ride)
  const x = spot.x, z = spot.z
  const v1x = spot.x - x0, v1z = spot.z - z0, v2x = x2 - spot.x, v2z = z2 - spot.z
  const speed = sqrt((x2 - x0) ** 2 + (z2 - z0) ** 2) / (2 * D)
  const settle = ease((night - .92) / .08)
  // From the way it flies to the way it will rest. Mix the two directions, not the angle between them: that
  // changes sides as they pass opposite, and the body jumped with it. Flight counts for less as it dies away (#1148).
  const rest = ease((night - .7) / .3), fly = (1 - rest) / (2 * D * max(speed, .2))
  const wayX = (x2 - x0) * fly + me.inX * rest, wayZ = (z2 - z0) * fly + me.inZ * rest
  const want = wayX || wayZ ? heading(wayX, wayZ) : heading(me.inX, me.inZ)
  const yaw = was === undefined ? want : turnAtMost(was, want, step)
  // Bank into the turn: the heading's rate, by how fast it is going.
  const a1 = atan2(v1z, v1x), a2 = atan2(v2z, v2x)
  const rate = speed > .2 ? atan2(sin(a2 - a1), cos(a2 - a1)) / D : 0
  const air = 1 - settle
  const bank = max(-.5, min(.5, rate * speed / 9.8 * 1.3)) * air * clamp01(speed / 2)
  out.x = x; out.z = z; out.yaw = yaw
  out.bank = bank
  out.settle = settle
  out.speed = speed
  out.draft = spot.draft
  out.ripple = mod(t * me.beat + j * 1.3, TAU)
  out.amplitude = (.22 + .5 * clamp01(speed / 9) + .2 * spot.draft) * air + .04 * settle * (.5 + .5 * sin(t * .4 + j))
  // A hand's height over the highest sand under it, more as it banks so the low wing tip clears.
  const fx = cos(yaw), fz = -sin(yaw)
  const nose = ground(x + fx * .6, z + fz * .6), tail = ground(x - fx * .5, z - fz * .5), mid = ground(x, z)
  const hover = (.17 + .03 * sin(t * 1.7 + j * 2)) * air + 1.04 * abs(sin(bank))
  out.y = max(mid, nose * air + mid * settle, tail * air + mid * settle) + hover
  out.slope = atan((nose - tail) / 1.1)
  // Eyes on stalks: into the turn in the air, slowly about once settled.
  out.look = max(-.65, min(.65, bank * 1.1 * air + .4 * sin(t * .23 + j * 2.4) * settle))
  const wink = mod(t + j * 2.3, 5.1 + .5 * j)
  out.blink = max(wink < .18 ? sin(PI * wink / .18) : 0, settle * ease((sin(t * .11 + j * 1.9) - .2) / .3) * .9)
  return out
}

/** How many whole seconds of the round a tumbler spends as a ball, for tools. */
export function rollingShare(plan: AresPlan): number {
  let rolling = 0
  for (const seg of plan.routines[0].legs) if (seg.turns) rolling += seg.travel
  return floor(rolling) / plan.cycle
}
