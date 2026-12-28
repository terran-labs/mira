/**
 * Ares residents (issue #863): where each tumbler and skimmer is at a moment of the room clock.
 *
 * Both are pure functions of the plan and the time, so every player sees the same animal in the
 * same place, and asking twice for the same moment gives the same answer to the last bit.
 *
 * A tumbler is a ball or an animal, never both while it moves: it spins only when fully curled
 * and ends every roll on a whole turn, so its feet unfold under it (the model's rule). Balls
 * arriving at the foot of the dune shove the ones already there along a little, which is all
 * the pile is.
 *
 * A skimmer has no path of its own. It flies long arcs round the tumblers wherever they are,
 * a hand's height over the sand, rising as it banks so a wing tip never touches; when the line
 * rolls it drops in behind and weaves in its wake, and at dusk the three glide in to the middle
 * of their ground and settle in a ring, all facing in.
 */
import { ESCORT_SECONDS } from '../../../../shared/creatureEvents'
import { ARES, TUMBLERS, TUMBLER_RADIUS, type AresPlan, type Segment } from './plan'
import { alongside, passParked, type Driver, type Escort, type Park } from './traffic'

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
  /** Which step of the round it is in, and 0..1 lying curled in the pile. */
  segment: number
  piled: number
  /** 1 while a ball at rest in the pile has something to peer out at, else 0. The caller eases it. */
  peek: number
}

export function newTumblerState(): TumblerState {
  return { x: 0, y: 0, z: 0, yaw: 0, slope: 0, curl: 0, roll: 0, stride: 0, trot: 0, stand: 0, lookYaw: 0, lookPitch: 0, blink: 0, speed: 0, segment: 0, piled: 0, peek: 0 }
}

function segmentAt(plan: AresPlan, t: number): number {
  const at = mod(t, plan.cycle), list = plan.segments
  for (let i = list.length - 1; i > 0; i--) if (at >= list[i].start) return i
  return 0
}

const heading = (x: number, z: number) => atan2(-z, x)

/** How far a ball in the pile has still to be shoved by the ones not yet arrived, metres. */
function shoveLeft(roll: Segment, i: number, since: number): number {
  let left = 0
  for (let j = i + 1; j < TUMBLERS; j++) left += ARES.shove * (1 - ease((since - (roll.delay[j] + ARES.furl + roll.travel)) / .45))
  return left
}

interface Flat { x: number; z: number; yaw: number; curl: number; roll: number; stride: number; trot: number; stand: number; look: number; piled: number; local: number }
const flat: Flat = { x: 0, z: 0, yaw: 0, curl: 0, roll: 0, stride: 0, trot: 0, stand: 0, look: 0, piled: 0, local: 0 }

/** Everything about member `i` (or the anchor, `i === TUMBLERS`) that does not need the ground. */
function flatState(plan: AresPlan, index: number, i: number, at: number, out: Flat): Flat {
  const seg = plan.segments[index]
  const since = at - seg.start, local = since - seg.delay[i]
  const from = heading(seg.fx, seg.fz), to = heading(seg.ex, seg.ez)
  out.x = seg.ax[i]; out.z = seg.az[i]; out.yaw = to
  out.curl = out.roll = out.stride = out.trot = out.stand = out.look = out.piled = 0
  out.local = local
  if (seg.kind === 'look') {
    const down = seg.duration - ARES.turn - .9
    out.stand = ease(local / 1) * ease((down - since) / .8)
    out.look = out.stand
    out.yaw = turnTo(from, to, ease((since - (seg.duration - ARES.turn)) / (ARES.turn - .1)))
  } else if (seg.kind === 'roll') {
    const go = clamp01((local - ARES.furl) / seg.travel), e = go * go * (3 - 2 * go)
    const anchor = i === TUMBLERS
    // Into the pile each stops short by what the later arrivals will shove it.
    const short = seg.pile && !anchor ? ARES.shove * (TUMBLERS - 1 - i) : 0
    const dx = seg.bx[i] - seg.ax[i], dz = seg.bz[i] - seg.az[i]
    const shoved = seg.pile && !anchor ? short - shoveLeft(seg, i, since) : 0
    out.x = seg.ax[i] + dx * e + seg.ex * (shoved - short * e)
    out.z = seg.az[i] + dz * e + seg.ez * (shoved - short * e)
    out.roll = TAU * seg.turns[i] * e + (shoved - short * e) / TUMBLER_RADIUS
    // A whole ball a moment before it starts to turn and a moment after it stops.
    const shut = ARES.furl - .15
    out.curl = seg.pile ? ease(local / shut) : ease(local / shut) * ease((ARES.furl + seg.travel + ARES.furl - local) / shut)
    out.piled = seg.pile ? ease((local - ARES.furl - seg.travel) / .3) : 0
  } else if (seg.kind === 'pile') {
    // Still curled where the roll left it, then up one at a time, a step out of the heap, and a look round.
    const open = ease((local - ARES.pileHold) / ARES.furl)
    const step = ease((local - ARES.pileHold - ARES.furl) / seg.travel)
    out.curl = 1 - open
    out.piled = 1 - open
    out.x = seg.ax[i] + (seg.bx[i] - seg.ax[i]) * step
    out.z = seg.az[i] + (seg.bz[i] - seg.az[i]) * step
    const moved = sqrt((seg.bx[i] - seg.ax[i]) ** 2 + (seg.bz[i] - seg.az[i]) ** 2)
    out.trot = ease((local - ARES.pileHold - ARES.furl) / .3) * ease((ARES.pileHold + ARES.furl + seg.travel - local) / .3)
    out.stride = TAU * moved * step / .42
    const up = since - (ARES.pileHold + seg.delay[0] + ARES.furl + seg.travel)
    out.stand = ease(up / 1) * ease((seg.duration - ARES.turn - .9 - since) / .8)
    out.look = out.stand
    out.yaw = turnTo(from, to, ease((since - (seg.duration - ARES.turn)) / (ARES.turn - .1)))
  } else {
    // Round to face the slope, then up it at a trot.
    const go = clamp01((local - ARES.turn) / seg.travel), e = .7 * go + .3 * go * go * (3 - 2 * go)
    const dx = seg.bx[i] - seg.ax[i], dz = seg.bz[i] - seg.az[i]
    out.x = seg.ax[i] + dx * e; out.z = seg.az[i] + dz * e
    out.yaw = turnTo(from, to, ease(since / (ARES.turn - .1)))
    out.trot = ease((local - ARES.turn) / .4) * ease((ARES.turn + seg.travel - local) / .4)
    out.stride = TAU * sqrt(dx * dx + dz * dz) * e / .42
  }
  return out
}

/** Its tilt along the sand for the heading it has. A ball has none. */
export function tumblerSlope({ x, z, yaw, curl }: TumblerState, ground: Ground): number {
  const fx = cos(yaw), fz = -sin(yaw)
  return atan((ground(x + fx * .4, z + fz * .4) - ground(x - fx * .4, z - fz * .4)) / .8) * (1 - curl)
}

/**
 * Tumbler `i` at room time `t`. `gaze`, when given, is something worth a look (a vehicle going
 * by): a standing tumbler turns its head to it, and `peek` says a piled one may open enough to
 * peer out. Where it is never changes for a look.
 */
export function tumblerPose(plan: AresPlan, i: number, t: number, ground: Ground, out: TumblerState, gaze?: { x: number; z: number }, parked?: readonly Park[]): TumblerState {
  const index = segmentAt(plan, t), at = mod(t, plan.cycle)
  const now = flatState(plan, index, i, at, flat)
  const seg = plan.segments[index], originalX = now.x, originalZ = now.z
  if (parked?.length) passParked(now, seg, i, parked)
  const x = now.x, z = now.z
  let yaw = now.yaw
  out.x = x; out.z = z; out.yaw = yaw
  out.curl = now.curl; out.roll = now.roll; out.stride = now.stride; out.trot = now.trot; out.stand = now.stand
  out.segment = index; out.piled = now.piled
  const look = now.look, local = now.local
  // Speed from a tenth of a second either side, inside the same step of the round.
  const lo = max(seg.start, at - .05), hi = min(seg.start + seg.duration, at + .05)
  flatState(plan, index, i, lo, flat)
  if (parked?.length) passParked(flat, seg, i, parked)
  const bx = flat.x, bz = flat.z
  flatState(plan, index, i, hi, flat)
  if (parked?.length) {
    passParked(flat, seg, i, parked)
    if ((abs(x - originalX) + abs(z - originalZ) > .00001) && (out.curl === 1 || out.trot > 0) && abs(flat.x - bx) + abs(flat.z - bz) > .0001) {
      yaw = out.yaw = turnTo(yaw, heading(flat.x - bx, flat.z - bz), max(out.trot, out.curl))
    }
  }
  out.speed = hi > lo ? sqrt((flat.x - bx) ** 2 + (flat.z - bz) ** 2) / (hi - lo) : 0
  out.y = ground(x, z)
  out.slope = tumblerSlope(out, ground)
  // Looking about: a slow sweep with holds, each on its own beat.
  const beat = local * .9 + i * 1.7
  out.lookYaw = .6 * sin(beat) * ease(abs(sin(beat * .5)) * 2.2) * look
  out.lookPitch = (.1 + .14 * sin(beat * .63 + i)) * look
  if (gaze && out.curl < .6) {
    const dx = gaze.x - x, dz = gaze.z - z
    const want = atan2(sin(heading(dx, dz) - yaw), cos(heading(dx, dz) - yaw))
    const heed = max(look, 1 - out.trot) * (1 - out.curl)
    // The model looks right for positive yaw, and right is a turn toward negative heading.
    out.lookYaw += (max(-.75, min(.75, -want)) - out.lookYaw) * heed
    out.lookPitch += (.12 - out.lookPitch) * heed
  }
  // A ball at rest in the pile may open enough to put its nose out.
  out.peek = gaze && out.piled > .5 && seg.kind === 'pile' ? 1 : 0
  const wink = mod(t + i * 1.9, 4.3 + .4 * i)
  out.blink = wink < .16 ? sin(PI * wink / .16) : 0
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
  const index = segmentAt(plan, t), at = mod(t, plan.cycle)
  const seg = plan.segments[index], me = plan.skimmers[j]
  const anchor = flatState(plan, index, TUMBLERS, at, flat)
  const gx = anchor.x, gz = anchor.z
  // In behind a rolling line, out again before it stops.
  let draft = 0
  if (seg.kind === 'roll') {
    const local = anchor.local
    draft = ease((local - ARES.furl) / 3.5) * ease((ARES.furl + seg.travel - local) / 3)
  }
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
  for (const seg of plan.segments) if (seg.kind === 'roll') rolling += seg.travel
  return floor(rolling) / plan.cycle
}
