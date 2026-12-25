/**
 * What becomes of a goat that is still in the way when a vehicle is nearly on it (#820). It never hurries
 * off and never pushes a vehicle. With a second or two in hand it gives way as a goat on a trail does, a
 * few plain steps to the side and no more, and wanders back when the vehicle has gone. One with further to
 * go starts sooner, so one at walking pace never catches it short. With no time for that
 * at a walk it does not run: its protective field (shield.ts) picks it up, standing as it was, floats it clear
 * of the vehicle's flank and sets it down there. One that is parked on its way it walks round, by the same rules.
 *
 * It is a picture, not a plan: each client works it out from the vehicles it sees, as it does the field's
 * flash, and the goat's place in the world, its trips and the room's records do not change. Only on which side
 * of a vehicle it goes everybody in a room has to agree (`Rider.agreed`).
 */
import type { CreatureMember, GaitSpec } from './plan'
import { REACH, creatureHip, legReach, settlePose, type CreatureGround, type CreaturePose } from './pose'

/** One hoof: how far it is off the place its pose gives it, and how far into a step, 1 on the ground. */
interface Hoof {
  x: number; z: number; step: number
  /** The print it stands on or lifted from, and the one it is on its way to, in the world: of one that goes with its own stride, off that stride's. No number until that is reckoned. */
  px: number; pz: number; toX: number; toZ: number
  /** How far off where it is reckoned to land that is, since its own walk began or ended under it: no hoof changes its mind in the air. */
  offX: number; offZ: number
  /** Whether it steps by the stride of the goat making way. If not it goes with its own stride, and in the air changes from
   * `fromX`, `fromZ` off that to where it is wanted. Either way it sets about that `late` into the swing, not at once. */
  free: boolean; fromX: number; fromZ: number; late: number
  /** How far into the swing it was when it came off the ground, going with its own stride, or changed to the other. That much
   * higher or lower than this one has it there it was, `over`, metres, and is less and less until it lands. */
  since: number; over: number
}

/** How far a goat is off its place, metres, how high its bubble holds it, and whose vehicle it is making way for. */
export interface BubbleRide {
  x: number; z: number; lift: number
  /** The height it is carried at, metres above the ground of its place, before the lift. */
  y: number
  id?: number
  /** The side of the vehicle it went to, and the way that vehicle was going. */
  side: number; hx: number; hz: number
  /** Whether that vehicle is parked and it is the goat that comes to it. */
  round: boolean
  /** Whether its bubble has it, rather than its feet, and the seconds since it last needed that; and since a vehicle was last in its way. */
  carried: boolean; idle: number; rest: number
  /** How far its body is turned from the way its pose faces, toward where it is walking, and how far it means to turn, radians. */
  turn: number; aim: number
  /** Where its pose had it last. */
  px: number; pz: number
  /** The way it is going off its place, metres a second, and how fast it is turning, radians a second. */
  vx: number; vz: number; spin: number
  /** The fastest its hooves can follow, metres a second. */
  holds: number
  /** How many strides its hooves are ahead of its own walk, half a one at most, or into a stride where it stands. */
  lead: number
  /** Whether it was walking by itself when last seen, how many strides into that, which way it faced and how fast its way turned. */
  walks: boolean; strides: number; hisX: number; hisZ: number; bends: number
  /** The free footing it is on its way to, in the world. */
  spot?: { x: number; z: number }
  hooves: Hoof[]
}
export const newBubbleRide = (): BubbleRide => ({
  x: 0, z: 0, lift: 0, y: 0, side: 1, hx: 1, hz: 0, round: false, carried: false, idle: 0, rest: 0, turn: 0, aim: 0, px: NaN, pz: NaN, vx: 0, vz: 0, spin: 0, holds: Infinity,
  lead: 0, walks: false, strides: 0, hisX: NaN, hisZ: NaN, bends: 0,
  hooves: Array.from({ length: 4 }, () => ({ x: 0, z: 0, step: 1, px: NaN, pz: NaN, toX: 0, toZ: 0, offX: 0, offZ: 0, free: false, fromX: 0, fromZ: 0, late: 0, since: 0, over: 0 })),
})

/** What there is to know of a goat besides its pose. */
export interface Rider {
  radius: number; scale: number
  /** Where each hoof rests when it stands square, body frame at unit scale. */
  legs: readonly { footX: number; footZ: number }[]
  /** Its walk: the order of its feet, and how long and how quick a stride is. */
  walk: GaitSpec
  /** How many seconds before a vehicle would reach it a goat begins to step aside, and how briskly, 1 being its own walk. */
  ahead: number; pace: number
  /** A vehicle slower than this has stopped, metres a second. */
  least: number
  /** Whether it has a field to lift it. */
  field: boolean
  /** Where it will be over the next few seconds and the time now, where that is known. Without it, it is taken to walk straight on. */
  way?: readonly Place[]; now?: number
  /** Its band where they stand now, itself among them at `self`. */
  band?: readonly Companion[]; self?: number
  /** Whether no trunk, boulder or cliff stands within `r` metres of a place in the world. Without it, none does anywhere. */
  clear?: (x: number, z: number, r: number) => boolean
  /** The same step aside for one vehicle as reckoned from what that told the room, alike on every screen: it says on which side. */
  agreed?: (id: number) => BubbleRide | undefined
}
export interface Companion {
  x: number; z: number; radius: number
  /** Its own place, which it is off while it makes room. */
  ownX: number; ownZ: number
}
export interface Place { x: number; z: number; t: number }
export interface Rammer {
  id: number; x: number; y: number; z: number; vx: number; vz: number; hull: number
  /** Half its length, metres, where that is known. Without it, it is taken to be as long as it is wide. */
  long?: number
  /** How fast it is turning, radians a second, from +X toward +Z. Without it, it is taken to go straight on. */
  turn?: number
}

/** Which way a vehicle was going when last seen, and how fast it has been turning lately. */
export interface Heading { hx: number; hz: number; turn: number }
/** How fast a vehicle is turning, evened out over a third of a second or so. A driver's hands are never quite still. */
export function turnRate(was: Heading | undefined, vx: number, vz: number, dt: number): Heading {
  const speed = Math.hypot(vx, vz)
  if (!(speed > .3)) return { hx: was?.hx ?? 1, hz: was?.hz ?? 0, turn: 0 }
  const hx = vx / speed, hz = vz / speed
  if (!was || !(dt > 0)) return { hx, hz, turn: was?.turn ?? 0 }
  const now = Math.max(-1.5, Math.min(1.5, Math.atan2(was.hx * hz - was.hz * hx, was.hx * hx + was.hz * hz) / dt))
  return { hx, hz, turn: was.turn + (now - was.turn) * Math.min(1, dt / .3) }
}

/** The furthest off that a vehicle can be when a goat begins to step aside, metres. */
export const FURTHEST = 24
/** How far ahead a goat with a parked vehicle near looks along its own way, seconds, and how closely. */
const LOOK = 7, GLANCE = .5
/** Where an animal will be over the next few seconds. `seat(t)` is its place at time `t`. */
export const wayAhead = (seat: (t: number) => { x: number; z: number }, now: number): Place[] =>
  Array.from({ length: LOOK / GLANCE }, (_, k) => { const t = now + (k + 1) * GLANCE, { x, z } = seat(t); return { x, z, t } })

/** How a goat's way goes by a vehicle: where it comes nearest and which way it is going there, the seconds until
 * it is within `reach`, and whether it is already going away. Nothing if it stays where it is. */
function passing(v: { x: number; z: number }, at: { x: number; z: number }, way: readonly Place[], now: number, reach: number, delta: (from: number, to: number) => number) {
  let x = delta(v.x, at.x), z = delta(v.z, at.z), t = 0, nearest = Infinity, time: number | undefined, setOff = false, found: { x: number; z: number; hx: number; hz: number; speed: number; t: number; away: boolean } | undefined
  for (const to of way) {
    const then = to.t - now, tx = delta(v.x, to.x), tz = delta(v.z, to.z)
    if (then <= .01) continue
    const ex = tx - x, ez = tz - z, long = Math.hypot(ex, ez)
    if (long > .05) {
      const hx = ex / long, hz = ez / long, on = Math.max(0, Math.min(long, -(x * hx + z * hz))), qx = x + on * hx, qz = z + on * hz, off = Math.hypot(qx, qz), speed = long / (then - t)
      if (off < nearest - .001) { nearest = off; found = { x: qx, z: qz, hx, hz, speed, t: t + on / speed, away: !setOff && on === 0 } }
      if (time === undefined && off < reach) time = t + Math.max(0, -(x * hx + z * hz) - Math.sqrt(Math.max(0, reach * reach - (hx * z - hz * x) ** 2))) / speed
      setOff = true
    }
    x = tx; z = tz; t = then
  }
  return found && { ...found, nearest, time: time ?? found.t }
}

/** Seconds it stands where it stepped to before it walks back, and how fast it turns, radians a second. */
const LINGER = 2.5, TURN = 1.8
/** And how much sooner it sets about going round a parked one, seconds: it has to turn there and back before it is beside it. */
const TURNS = 1.2
/** How fast a goat of unit scale steps sideways, and walks back afterwards; and the fastest it goes on foot, all told, metres a second. */
const PACE = 1.4, BACK = .7, WALK = 2
/** Slower than this a goat of unit scale is as good as standing, and how fast it then edges over before it has turned the way it is going, metres a second. */
const STILL = .5, EDGES = .15
/** Nearer to its place than this it does not turn to walk there, metres: more, and it would be seen to back up as it grazes. */
const NEAR = .25
/** Past a vehicle slower than this a goat is not carried, metres a second: there it would only look like sliding. Its field
 * still takes over where the goat could not stand on either side, or when a driver steers after it until they touch. */
const CREEP = 2
/** Walking faster than this, a goat is on its way somewhere, metres a second. */
const STROLL = .15
/** How far inside the room it likes a goat may be left on foot, metres: beside one that drives, where a parked one leaves it little, and as it goes round a parked one. */
const SNUG = .4, BRUSH = .6
/** How far into the circle about a parked one it may brush on foot, metres: the vehicle does not fill that circle. */
const TOUCH = .2
/** How near a slow vehicle has to be before a goat is carried from it, seconds, and how fast it is then carried, metres a second. */
const LAST = .5, GENTLY = 3
/** Seconds in which it gets up to its pace on foot, or stops, and to its full turn: its first hoof is off the ground before its body has gone anywhere. */
const STEP = .18, GETS = PACE / STEP, SPINS = TURN / STEP
/** How far a hoof of unit scale may be from where its leg rests before its turn to step comes sooner, metres; and the most strides a second at that scale. */
const STRETCH = .3, QUICK = 3
/** How fast it is reckoned to go as it squares up, as a share of its walk, and how much quicker or slower it steps to be in time with its own stride again. */
const SQUARES = .6, CATCH = .25
/** How soon a turn of its own way is taken up, a share a second. */
const SOON = 12
/** How far behind its place a hoof of unit scale may trail in the bubble, metres, and how fast one left further behind is brought in, metres a second. */
const TRAILS = .12, GATHERS = 2.5
/** The fastest that the place a hoof in the air is to land may move, metres a second, for what is reckoned anew at once is no reason to jump;
 * and how fast one goes that changes over with little of its step left. */
const SHIFTS = 5, HURRIES = 4
/** The fastest a bubble goes, metres a second, and how long it keeps hold once the goat could stand clear by itself, seconds. */
const OUT = 9, HOLD = .5
/** How high it floats, metres, and how fast it comes down into a drop it is carried over, metres a second. */
const LIFT = .3, SINK = 1.2
/** How fast it is raised to that height, and how fast it goes up a step in the rock, metres a second. */
export const RAISE = 1, CLIMB = 4
/** How far over on the other side of a vehicle's line a goat goes on to the side it set off for, as a share of the way it has to go. */
const KEEPS = .4
/** How close two of them stand side by side, as a share of the room their bodies take. */
const ABREAST = .9
/** Since when at the most the reckoning all agree on has been done with a vehicle that is still in the way here, seconds. */
const LATELY = .5
/** The tightest circle a goat supposes a vehicle will go on round, one over metres. */
const BEND = .25
/** A vehicle's half width, as a share of the radius of its hull; and how much of that is air beside its wheels, metres. */
const FLANK = .75, HAND = .15
/** The hull of a vehicle that is `beam` metres from its middle to the outside of its wheels. */
export const hullOver = (beam: number) => (beam + HAND) / FLANK
/** How far a goat's body reaches from its middle at unit scale, coat and horns: ahead, behind and to a side, metres. */
export const BODY = { ahead: .84, behind: .65, side: .28 } as const
/** How far from its middle a parked vehicle, which may point any way, has to be kept clear of. */
const girth = (v: Rammer) => Math.max(v.hull, v.long ?? 0)
/** Ground this much higher or lower, metres, is a side to avoid; and the steepest, rise over run, a goat steps onto. */
const STEEP = 1.3, SLOPE = .86
/** How far from its middle a goat of unit scale feels for an edge, and the most one side may be above the other, metres. */
const FEEL = .35, EDGE = .65
/** The same, on ground a bubble may set it down on, off its own place: a slope of .72, as for a bound (plan.ts). Set down across
 * anything steeper, its belly meets the rock. */
const SETTLES = .5
/** The longest it waits in the air for that, seconds: beside a vehicle that has parked, it comes down where it is. */
const ALOFT = 10
/** The underside of a goat of unit scale, as height above the ground it stands on and distance to the side, metres, and how near the rock it may come as it steps aside. */
const BELLY = [[.47, 0], [.56, .14], [.56, -.14]], CLEAR = .06
/** The furthest it is taken from its place, metres, where there is a choice; how far off that it walks on ahead of a driver who follows it; and how
 * much further out it is carried from one who still does, and how fast, metres a second. */
const STRAY = 4.5, FOLLOWED = 8, OUTSIDE = 2, CLEARS = 6
/** Nearer to its place than this nothing solid stands, for it chose that clear; and how closely it looks along its way for what does, metres. */
const OWN = .5, PEER = .4

/** The speed from which it can stop in `left`, slowing by `gets` a second, in frames of `dt`. */
const brakes = (left: number, gets: number, dt: number) => Math.sqrt((gets * dt / 2) ** 2 + 2 * gets * left) - gets * dt / 2
const ease = (v: number) => { const t = v < 0 ? 0 : v > 1 ? 1 : v; return t * t * (3 - 2 * t) }
/** How far through what is left of a swing from `since` on one is that is `step` into it. */
const onward = (step: number, since: number) => Math.max(0, (step - since) / (1 - since))
/** How high a hoof making way is lifted, over the line between its prints: as its own walk lifts one, a short step less than a long one. */
const lifts = (hoof: Hoof, walk: GaitSpec, scale: number) =>
  walk.lift * scale * Math.min(1, .25 + Math.hypot(hoof.toX - hoof.px, hoof.toZ - hoof.pz) / (.5 * walk.stride * scale)) * Math.sin(Math.PI * hoof.step)
/** How high its own stride lifts one: all the way, or, if it came off the ground late, from there. */
const raised = (hoof: Hoof, foot: { swing: number; lift: number }) =>
  hoof.since > 0 ? foot.lift * Math.min(1, Math.sin(Math.PI * onward(foot.swing, hoof.since)) / Math.max(1e-6, Math.sin(Math.PI * foot.swing))) : foot.lift

/**
 * A goat's place is all at once another than `was`, where it had it until now: word of a trip came after that had begun. A goat does
 * not leap there. It stays as it is seen, hoof for hoof, and walks over as one that has made way walks back.
 */
export function stayPut(ride: BubbleRide, was: CreaturePose, at: CreaturePose, delta: (from: number, to: number) => number): void {
  const x = delta(at.x, was.x), z = delta(at.z, was.z)
  ride.x += x; ride.z += z; ride.px -= x; ride.pz -= z
  const turn = ride.turn + Math.atan2(at.hx * was.hz - at.hz * was.hx, at.hx * was.hx + at.hz * was.hz)
  ride.turn = Math.atan2(Math.sin(turn), Math.cos(turn))
  ride.hisX = at.hx; ride.hisZ = at.hz
  if (ride.lift > 0) ride.y += was.y - at.y
  for (const [i, hoof] of ride.hooves.entries()) {
    const hx = delta(at.feet[i].x, was.feet[i].x), hz = delta(at.feet[i].z, was.feet[i].z)
    hoof.x += hx; hoof.z += hz; hoof.fromX += hx; hoof.fromZ += hz
    if (!hoof.free) { hoof.toX += hx; hoof.toZ += hz }
  }
}

/**
 * The shortest way out for a goat that a vehicle on the move has its nose or its flank in, both seen from above as boxes, metres, and `most` at
 * the most; never to where it is `barred`. Nothing where they do not touch, or there is no other way.
 */
function pressed(ride: BubbleRide, at: CreaturePose, goat: Rider, v: Rammer, delta: (from: number, to: number) => number, most: number, barred: (x: number, z: number) => boolean): [number, number] | undefined {
  const speed = Math.hypot(v.vx, v.vz)
  if (!(speed >= goat.least) || !Number.isFinite(v.x + v.y + v.z + v.hull) || Math.abs(v.y - at.y) > 2.5) return
  const wide = FLANK * v.hull - HAND, long = Math.max(wide, v.long ?? 0), { scale } = goat, dx = delta(v.x, at.x) + ride.x, dz = delta(v.z, at.z) + ride.z
  if (Math.hypot(dx, dz) > long + wide + 2 * scale) return
  const hx = v.vx / speed, hz = v.vz / speed, c = Math.cos(ride.turn), s = Math.sin(ride.turn), gx = at.hx * c - at.hz * s, gz = at.hx * s + at.hz * c
  // The middle of its body is a little ahead of where it stands.
  const half = (BODY.ahead + BODY.behind) / 2 * scale, side = BODY.side * scale, on = (BODY.ahead - BODY.behind) / 2 * scale, x = dx + gx * on, z = dz + gz * on
  const level = Math.abs(hx * gx + hz * gz), athwart = Math.abs(hx * gz - hz * gx)
  let least = Infinity, way: [number, number] | undefined
  for (const [ax, az, room] of [
    [hx, hz, long + half * level + side * athwart], [-hz, hx, wide + half * athwart + side * level],
    [gx, gz, half + long * level + wide * athwart], [-gz, gx, side + long * athwart + wide * level],
  ]) {
    const off = x * ax + z * az, deep = room - Math.abs(off), out = Math.sign(off || 1) * Math.min(deep, most)
    if (deep <= 0) return
    if (deep < least && !barred(ride.x + ax * out, ride.z + az * out)) { least = deep; way = [ax * out, az * out] }
  }
  return way
}

/**
 * Move a goat on by `dt` seconds. `delta(from, to)` is the short way round the world, `rise` the ground
 * that far from the goat's place, above it. Returns whether it is off its place at all.
 */
export function stepBubbleRide(ride: BubbleRide, at: CreaturePose, goat: Rider, vehicles: readonly Rammer[], dt: number,
  delta: (from: number, to: number) => number, rise: (dx: number, dz: number) => number): boolean {
  // The clock has jumped and it is somewhere else altogether: whatever it was stepping round is not here.
  const went = Math.abs(delta(ride.px, at.x)) + Math.abs(delta(ride.pz, at.z))
  if (went > 1.5 + 4 * dt) Object.assign(ride, newBubbleRide())
  ride.px = at.x; ride.pz = at.z
  const { hooves } = ride
  const off = () => ride.lift > 0 || ride.x !== 0 || ride.z !== 0 || ride.turn !== 0 || hooves.some(hoof => hoof.x !== 0 || hoof.z !== 0)
  if (!(dt > 0) || !Number.isFinite(at.x + at.y + at.z + goat.radius)) return off()
  // What it is walking already comes off what its legs can add.
  const most = WALK * Math.sqrt(goat.scale) - at.speed, pace = Math.max(.3, Math.min(PACE * goat.pace * Math.sqrt(goat.scale), most)), brisk = Math.max(pace, most)
  // Ground it cannot stand on: too steep a way from its place, or an edge under its belly.
  const f = FEEL * goat.scale
  const spread = (x: number, z: number) => {
    const a = rise(x + f, z), b = rise(x - f, z), c = rise(x, z + f), d = rise(x, z - f)
    return (Math.max(a, b, c, d) - Math.min(a, b, c, d)) / goat.scale
  }
  /** Whether a trunk, a boulder or a cliff stands there. */
  const solid = (x: number, z: number) => goat.clear !== undefined && Math.hypot(x, z) > OWN && !goat.clear(at.x + x, at.z + z, goat.radius)
  const poorFooting = (x: number, z: number) => Math.abs(rise(x, z)) > .2 + SLOPE * Math.hypot(x, z) || spread(x, z) > EDGE || solid(x, z)
  /** Whether one stands there or on the straight way to it. */
  const barred = (x: number, z: number) => {
    const gx = x - ride.x, gz = z - ride.z, n = goat.clear ? Math.ceil(Math.hypot(gx, gz) / PEER) : 0
    for (let k = 1; k <= n; k++) if (solid(ride.x + gx * k / n, ride.z + gz * k / n)) return true
    return false
  }
  /** Whether the ground falls away under any side of it. */
  const drop = (x: number, z: number) => Math.min(rise(x, z), rise(x + f, z), rise(x - f, z), rise(x, z + f), rise(x, z - f)) < -STEEP - SLOPE * Math.hypot(x, z)
  /** The ground that holds it up: on a slope what is under its middle, at an edge the higher side. */
  const floor = (x: number, z: number) =>
    Math.max(rise(x, z), Math.max(rise(x + f, z), rise(x - f, z), rise(x, z + f), rise(x, z - f)) - SLOPE * f)
  const now = goat.now ?? 0, on = FURTHEST / Math.max(STROLL, at.speed)
  const way = goat.way ?? (at.speed > STROLL ? [{ x: at.x + at.hx * FURTHEST, z: at.z + at.hz * FURTHEST, t: now + on }] : [])
  // Stepping to the side as it walks, it goes at a slant: a little quicker than it was, all told, and no more.
  const slant = (speed: number) => Math.min(PACE * goat.pace * Math.sqrt(goat.scale), Math.max(.3, Math.sqrt(Math.max(WALK * WALK * goat.scale, 1.25 * speed * speed) - speed * speed)))
  let soonest = Infinity, tx = 0, tz = 0, going = 0, due = Infinity, top = OUT, pinned: number | undefined, moving = false, late = false, wait = false, seeks = false, kept: { x: number; z: number } | undefined
  /** Whether a parked vehicle stands there, other than one. */
  const taken = (x: number, z: number, but?: number) => vehicles.some(v => v.id !== but && Math.hypot(v.vx, v.vz) < goat.least && Math.abs(v.y - at.y) <= 2.5
    && Math.hypot(delta(v.x, at.x) + x, delta(v.z, at.z) + z) < girth(v) + .5 * goat.radius)
  /** The nearest free footing beside a parked vehicle, sooner where it is not `busy` and not on the far side of one. */
  const chosen = ride.spot
  ride.spot = undefined
  const outside = (busy: (x: number, z: number) => boolean) => {
    const free = (x: number, z: number) => !taken(x, z) && !poorFooting(x, z) && Math.hypot(x, z) <= 2 * STRAY && !barred(x, z)
    const go = (x: number, z: number) => {
      ride.spot = { x: at.x + x, z: at.z + z }
      return { x, z, far: Math.hypot(x - ride.x, z - ride.z), over: taken((x + ride.x) / 2, (z + ride.z) / 2) }
    }
    // Two ways round are often as long: the one it chose it keeps to, or it would dither between them.
    if (chosen) { const x = delta(at.x, chosen.x), z = delta(at.z, chosen.z); if (free(x, z) && !busy(x, z)) return go(x, z) }
    let found: { x: number; z: number } | undefined, least = Infinity
    for (const v of vehicles) {
      if (!(Math.hypot(v.vx, v.vz) < goat.least) || Math.abs(v.y - at.y) > 2.5) continue
      const cx = delta(at.x, v.x), cz = delta(at.z, v.z), room = girth(v) + .95 * goat.radius, from = Math.atan2(ride.z - cz, ride.x - cx)
      // Not the way round that begins over the edge it stands at.
      const rx = ride.x - cx, rz = ride.z - cz, off = Math.max(.01, Math.hypot(rx, rz)), edge = poorFooting(ride.x, ride.z)
      const brink = (x: number, z: number) => { const on = (z - cz) * rx - (x - cx) * rz, s = .1 * Math.sign(on) / off; return !edge && Math.abs(on) > .01 && poorFooting(ride.x - rz * s, ride.z + rx * s) }
      for (let k = 0; k < 16; k++) {
        const x = cx + room * Math.cos(from + k * Math.PI / 8), z = cz + room * Math.sin(from + k * Math.PI / 8)
        if (!free(x, z)) continue
        const far = Math.hypot(x - ride.x, z - ride.z), over = taken((x + ride.x) / 2, (z + ride.z) / 2), cost = far + (busy(x, z) ? 100 : 0) + (over ? 10 : 0) + (brink(x, z) ? 20 : 0)
        if (cost < least) { least = cost; found = { x, z } }
      }
    }
    return found && go(found.x, found.z)
  }
  // One that drives comes first, and one that is parked is then no place to step to. It will still be there afterwards.
  for (const still of [false, true]) for (const v of still && soonest < Infinity ? [] : vehicles) {
    if (!Number.isFinite(v.x + v.y + v.z + v.vx + v.vz + v.hull) || Math.abs(v.y - at.y) > 2.5) continue
    const drives = Math.hypot(v.vx, v.vz), parked = drives < goat.least, mine = ride.id === v.id
    if (parked !== still) continue
    // One that is parked is in the way of a goat that walks up to it, or is about to: seen from the goat, it is the vehicle that comes.
    const meets = parked ? passing(v, at, way, now, girth(v) + goat.radius, delta) : undefined
    const stopped = parked && !meets, speed = meets ? meets.speed : drives
    // One that has stopped beside it keeps the side it had. A goat that stands still is in nobody's way.
    if (stopped && !mine) continue
    const round = meets !== undefined || (stopped && ride.round), same = mine && ride.round === round
    // From where the goat is now, not where it lives: a driver may be following it.
    const hx = stopped ? ride.hx : meets ? -meets.hx : v.vx / speed, hz = stopped ? ride.hz : meets ? -meets.hz : v.vz / speed
    const long = girth(v) + goat.radius
    /** Its way may turn a corner here: from where it is now it goes round a parked vehicle, never over it, as far as there is ground to stand on. */
    const skirt = (x: number, z: number) => {
      const fx = delta(v.x, at.x) + x, fz = delta(v.z, at.z) + z, off = Math.max(.01, Math.hypot(fx, fz)), more = Math.max(0, long - off) / off
      return more > 0 && !poorFooting(x + fx * more, z + fz * more) ? { x: x + fx * more, z: z + fz * more, more: more * off } : { x, z, more: 0 }
    }
    /** Clear of it, it keeps the line it has, but for that. */
    const hold = () => {
      const by = skirt(ride.x, ride.z)
      wait = true
      if (by.more > .02) kept = by
    }
    if (meets?.away) {
      // Its way leads off from here: until the vehicle is behind it.
      if ((mine || ride.x !== 0 || ride.z !== 0) && (delta(v.x, at.x) + ride.x) * hx + (delta(v.z, at.z) + ride.z) * hz > -long) hold()
      continue
    }
    // And one it meets, from where its way comes nearest to that. One it will stop short of is not in its way.
    if (meets && meets.nearest > long) continue
    const dx = (meets ? meets.x : delta(v.x, at.x)) + ride.x, dz = (meets ? meets.z : delta(v.z, at.z)) + ride.z
    // How far on it is along the way the vehicle is going, how far to the side of that, and how far round
    // the way has turned by then. One in a turn is not coming for whoever is straight ahead of it.
    // Once it makes way for a slow one it goes by where the nose of that points: the driver may be steering after it.
    const begun = same && ride.rest === 0
    const bend = parked || (begun && speed < CREEP) ? 0 : Math.max(-BEND, Math.min(BEND, (v.turn ?? 0) / speed)), wind = Math.sign(bend), circle = 1 / Math.abs(bend)
    const place = (x: number, z: number) => {
      const on = x * hx + z * hz, aside = hx * z - hz * x
      if (Math.abs(bend) < .005 || on <= 0) return [on, aside, 0]
      const angle = Math.atan2(on, circle - wind * aside)
      return [circle * angle, wind * (circle - Math.hypot(on, circle - wind * aside)), wind * angle]
    }
    const [along, beside, wound] = place(dx, dz), px = hx * Math.cos(wound) - hz * Math.sin(wound), pz = hz * Math.cos(wound) + hx * Math.sin(wound)
    if (along < -long || along > long + FURTHEST) continue
    // Room beside the vehicle, and for whoever of the band stands between: two abreast do not step to one spot.
    // Which way a parked one points it does not know, so it keeps clear of all of it.
    const flank = (round ? girth(v) : FLANK * v.hull) + goat.radius
    // One that its bubble has from a slow one is set down well out of the way: its driver steers after it, and would be on it again at once.
    let wide = flank + (mine && ride.carried && !parked && speed < CREEP ? OUTSIDE : 0), nudged = false
    for (const [i, c] of (goat.band ?? []).entries()) {
      if (i === goat.self) continue
      // One beside it now will be beside it there.
      const from = (x: number, z: number) => meets ? place(meets.x + delta(at.x, x), meets.z + delta(at.z, z)) : place(delta(v.x, x), delta(v.z, z))
      const [far, inside] = from(c.x, c.z), room = goat.radius + c.radius
      if (inside * beside <= 0 || Math.abs(far - along) >= .8 * room) continue
      // The one whose own place is nearer the vehicle's line goes nearer to it. By where they are just now they would change
      // places on the way, and both end on one spot.
      const theirs = from(c.ownX, c.ownZ)[1] * Math.sign(beside), own = from(at.x, at.z)[1] * Math.sign(beside)
      if (theirs > own || (theirs === own && i > (goat.self ?? 0))) continue
      wide += ABREAST * room
      // Beside a parked one it gives way as that one comes over, and does not wait to be walked into.
      nudged ||= round && Math.abs(inside) > Math.abs(theirs) + .05 && Math.abs(inside) > Math.abs(beside) - ABREAST * room
    }
    const time = stopped ? .5 : meets ? meets.time : Math.max(0, along - long) / speed
    const easy = meets ? slant(at.speed) : pace, best = meets ? easy : brisk
    if (Math.abs(beside) > wide - .02) {
      // Clear. It does not walk back into the way of one it has made room for until that has gone.
      if (mine && Math.abs(beside) < 2 * wide) { if (meets) hold(); else wait ||= round || time <= goat.ahead }
      continue
    }
    const to = (s: number) => { const push = s * wide - beside; return { x: ride.x - pz * push, z: ride.z + px * push, push: Math.abs(push) } }
    const poor = (s: number) => { const spot = to(s); return Math.abs(rise(spot.x, spot.z)) > STEEP || Math.hypot(spot.x, spot.z) > STRAY || poorFooting(spot.x, spot.z) || (!parked && taken(spot.x, spot.z)) || barred(spot.x, spot.z) }
    // It keeps the side it is on, unless it has only just started that way or has time to walk across:
    // never under the vehicle's nose.
    // Which side that is, everybody in a room takes from the same reckoning, which holds to this too: the vehicle as each of them has it
    // is never at quite the same place.
    const shared = goat.agreed?.(v.id), told = shared?.id === v.id && shared.rest < LATELY && shared.round === round && shared.hx * hx + shared.hz * hz > 0 ? shared.side : undefined
    const near = told ?? (beside < 0 ? -1 : 1)
    // As late as will do at an easy walk: the further it has to go, the sooner it starts. Once begun it goes on.
    const need = to(told === undefined && (meets || speed < CREEP) && poor(near) && !poor(-near) ? -near : near).push
    if (nudged && poor(near)) nudged = false
    if (!begun && !nudged && time > Math.max(goat.ahead, .4 + 1.2 * need / (meets ? Math.min(easy, slant(speed)) : pace)) + (meets ? TURNS : 0) || time >= soonest) continue
    soonest = time
    // One already on its way keeps to that until it is well over on the other: with a driver swinging after it, it would turn round at every swing.
    const across = Math.abs(beside) < (begun && !parked ? KEEPS : .15) * wide || to(-near).push <= easy * time
    let side = told ?? (across && same ? ride.side : near)
    // It looks at the footing once, as it sets off. Looking again at every step, on broken ground, it would dither.
    if (told === undefined && across && !begun && poor(side)) {
      // With nowhere to stand on either side, on a ledge no wider than the vehicle, it goes up the hill, poor as that is, and not out over the drop.
      const here = to(side), there = to(-side)
      if (!poor(-side) || rise(there.x, there.z) > rise(here.x, here.z) + .5) side = -side
    }
    const spot = to(side)
    tx = spot.x; tz = spot.z; moving = !stopped
    const by = meets ? skirt(tx, tz) : undefined
    if (by) {
      tx = by.x; tz = by.z
      // With no room for both, it squeezes by at the brink. It is not taken out over the drop for a vehicle that is going nowhere.
      for (let part = .9; part > 0 && drop(tx, tz); part -= .1) { tx = ride.x + (by.x - ride.x) * part; tz = ride.z + (by.z - ride.z) * part }
      if (drop(tx, tz)) { tx = ride.x; tz = ride.z }
    }
    // One that stands by it with nothing to stand on there stays, if it stands well enough outside it. If not it goes to where it can, along the ledge or back.
    if (stopped && poorFooting(tx, tz)) {
      const other = taken(ride.x, ride.z) || poorFooting(ride.x, ride.z) ? outside(() => false) : undefined
      if (other) { tx = other.x; tz = other.z; seeks = true } else { tx = ride.x; tz = ride.z }
    }
    // Nor does it go into a trunk or a cliff: with nothing near that is clear it stays where it is.
    if (barred(tx, tz)) { tx = ride.x; tz = ride.z; const other = to(-side); if (barred(other.x, other.z)) pinned = v.id }
    // On foot, in good time and no faster than that takes; at its briskest walk when an easy one would be late.
    going = Math.min(spot.push > .15 + 1.1 * easy * time ? best : easy, Math.max(.4 * easy, 1.3 * spot.push / Math.max(.05, time - (meets ? TURNS : 0))))
    if (nudged || seeks || (by && by.more > .02)) going = easy
    // Carried only when that would leave it in the way of the vehicle itself: never just to make room for another goat.
    // Of one that drives, its wheels: walking off across them it has its hindquarters to them, and along them it is only as wide as it is.
    const cos = Math.cos(ride.turn), sin = Math.sin(ride.turn), gx = at.hx * cos - at.hz * sin, gz = at.hx * sin + at.hz * cos, athwart = Math.min(1, Math.abs(gx * pz - gz * px)), level = Math.sqrt(1 - athwart * athwart)
    const reach = goat.scale * (BODY.behind * athwart + BODY.side * level)
    const slow = round || speed < CREEP, short = (round ? flank - BRUSH : FLANK * v.hull - HAND + reach) - side * beside
    // And until its nose is there: `time` is a good step before that.
    const left = meets ? meets.t : Math.max(0, along - Math.max(FLANK * v.hull - HAND, v.long ?? 0) - goat.scale * (BODY.side * athwart + (gx * px + gz * pz < 0 ? BODY.ahead : BODY.behind) * level)) / speed
    // Too late for a plain step to the side it walks on ahead of the vehicle as it veers off: one that goes no faster than a goat walks never
    // catches up with it so, however its driver steers. `swift` is what that is worth to the side, metres a second.
    let swift = best
    if (!parked && !ride.carried && short > 0 && pinned !== v.id) {
      const presses = Math.min(1, Math.max(0, short / Math.max(1e-6, best * left) - .7) / .4), onward = presses * Math.min(best * best / speed, .95 * speed, .9 * best), aside = Math.sqrt(best * best - onward * onward)
      const far = Math.max(.8, short) / best, x = ride.x + (px * onward - pz * side * aside) * far, z = ride.z + (pz * onward + px * side * aside) * far
      if (onward > 0 && Math.hypot(x, z) < FOLLOWED && !poorFooting(x, z) && !barred(x, z) && !taken(x, z)) {
        tx = x; tz = z; going = Math.max(going, easy + (best - easy) * presses); swift = aside * speed / Math.max(.2, speed - onward)
      }
    }
    const nowhere = poorFooting(tx, tz)
    due = stopped ? Infinity : time
    late = goat.field && moving && short > 0 && ((!slow || left < LAST) && short > 1.1 * swift * (slow ? Math.max(.1, left) : left) || nowhere)
    // Between a parked one and this it goes where there is room beside the parked one, over it in its bubble if it must: never into it.
    if (!parked && taken(tx, tz)) {
      const free = outside((x, z) => Math.abs(place(delta(v.x, at.x) + x, delta(v.z, at.z) + z)[1]) < flank - SNUG)
      if (free) { tx = free.x; tz = free.z; going = best; late = goat.field && free.far > .1 && (free.over || free.far > 1.1 * best * left) }
    }
    // One the vehicle would clear as it is stays where it is, on its feet or in its bubble, sooner than go over ground that will not hold it.
    if (nowhere && short <= 0 && !seeks) { tx = ride.x; tz = ride.z }
    // A driver swings a slow nose round about as fast as it is gently carried.
    top = !slow ? OUT : round || nowhere ? GENTLY : CLEARS
    ride.id = v.id; ride.side = side; ride.hx = hx; ride.hz = hz; ride.round = round
  }
  // Any it has yet to make room for comes first.
  if (kept && soonest === Infinity) { soonest = .5; tx = kept.x; tz = kept.z; going = slant(at.speed) }
  const pushed = soonest < Infinity
  // It stands a moment where it stepped to, and walks back in its own time.
  ride.rest = pushed || wait ? 0 : ride.rest + dt
  // One that is on its way somewhere goes back to its own line as soon as it is past: that was chosen for its footing.
  const staying = !pushed && (wait || ride.rest < (ride.round && at.speed > STROLL ? 0 : LINGER))
  if (staying) { tx = ride.x; tz = ride.z }
  // Nor does its bubble take it home into a vehicle that has stopped there: it is set down on the nearest free footing.
  let leaving = false
  if (!pushed && !staying && ride.carried && taken(0, 0)) {
    const free = taken(ride.x, ride.z) || poorFooting(ride.x, ride.z) ? outside(() => false) : undefined
    tx = free?.x ?? ride.x; tz = free?.z ?? ride.z; leaving = free !== undefined
  }
  // The bubble lets go as soon as the goat can manage by itself. It has it over any ground it could not stand
  // on, there and back, and until it is down. Its own place it chose for itself.
  ride.idle = late ? 0 : ride.idle + dt
  const away = Math.hypot(ride.x, ride.z) > .3, homeward = !pushed && !staying && !taken(0, 0)
  // One that has just parked beside it may be nearer than that: it was set down by the side of it, not outside the circle about it.
  const beside = homeward || ride.round ? undefined : ride.id
  ride.carried = late || (ride.carried && (ride.idle < HOLD || ride.y > floor(ride.x, ride.z) + .05 || (away && (ride.idle < ALOFT || homeward || leaving) && (spread(ride.x, ride.z) > SETTLES || taken(ride.x, ride.z, beside)))))
    || (goat.field && away && poorFooting(ride.x, ride.z))
  const wasUp = ride.lift > 0, wasX = ride.x, wasZ = ride.z, back = (seeks || (!pushed && !staying)) && !ride.carried
  let gx = tx - wasX, gz = tz - wasZ, gap = Math.hypot(gx, gz)
  // On its way back, or to better ground, it goes along the circle about a parked vehicle that is in between.
  let turned = false
  if (back) for (const v of vehicles) {
    if (!(Math.hypot(v.vx, v.vz) < goat.least) || Math.abs(v.y - at.y) > 2.5) continue
    const rx = wasX - delta(at.x, v.x), rz = wasZ - delta(at.z, v.z), far = Math.max(.01, Math.hypot(rx, rz)), on = (gz * rx - gx * rz) / far
    if (far > girth(v) + .5 * goat.radius + .05 || rx * gx + rz * gz >= 0 || (gap < .3 && !taken(0, 0))) continue
    // Where two of them stand in its way it does not squeeze between: it waits there for one to leave.
    if (turned) { gx = gz = gap = 0; break }
    turned = true
    // Until it is past it; or, where that has taken its place, as near to that as it gets.
    if (taken(0, 0)) gap = Math.abs(on)
    gx = -rz / far * Math.sign(on || 1) * gap; gz = rx / far * Math.sign(on || 1) * gap
  }
  // One that stands, or has all but stopped, turns first and walks after, unless that would make it late. Else it would glide off backwards.
  const c = Math.cos(ride.turn), s = Math.sin(ride.turn), facing = ((at.hx * c - at.hz * s) * gx + (at.hx * s + at.hz * c) * gz) / Math.max(.001, gap)
  let speed = !pushed ? BACK * goat.pace * Math.sqrt(goat.scale) : ride.carried ? Math.min(top, Math.max(pace, 1.5 * gap / Math.max(.12, soonest))) : going
  if (!ride.carried && at.speed < STILL * goat.scale && facing < .7) speed = Math.min(speed, Math.max(EDGES * Math.sqrt(goat.scale), pushed ? 1.1 * gap / Math.max(.05, due) : 0))
  // Its bubble rises with the rock under it: at a step in that it goes slower, sooner than shoot up it, but never too slow to be clear in time.
  if (pushed && ride.carried) for (let k = 0; k < 6; k++) {
    const go = Math.min(1, speed * dt / Math.max(.001, gap))
    if (floor(wasX + gx * go, wasZ + gz * go) - (wasUp ? ride.y : rise(wasX, wasZ)) <= CLIMB * dt) break
    speed = Math.max(speed * .7, Math.min(speed, gap / Math.max(.05, soonest)))
  }
  if (ride.carried) { const part = Math.min(1, speed * dt / Math.max(1e-9, gap)); ride.x += gx * part; ride.z += gz * part } else {
    // On its feet it gets going, and stops, over a step.
    const want = Math.min(speed, brakes(gap, GETS, dt), Math.max(EDGES * Math.sqrt(goat.scale), ride.holds - at.speed)) / Math.max(1e-9, gap), dx = gx * want - ride.vx, dz = gz * want - ride.vz, was = Math.hypot(ride.vx, ride.vz), part = Math.min(1, GETS * dt / Math.max(1e-9, Math.hypot(dx, dz)))
    ride.vx += dx * part; ride.vz += dz * part
    const fast = Math.hypot(ride.vx, ride.vz)
    // It stops there when that is no more than a frame's braking, or an eighth over: its next would take it past.
    if (gap <= fast * dt && gap <= 1.01 * GETS * dt * dt && was <= gap / dt + 1.13 * GETS * dt) { ride.x += gx; ride.z += gz; ride.vx = ride.vz = 0 } else { ride.x += ride.vx * dt; ride.z += ride.vz * dt }
  }
  const setX = ride.x, setZ = ride.z
  // With its place taken there is nowhere to get to: it goes as far as there is ground, and stands there.
  // Nor does the way round one lead into another.
  const deeper = (v: Rammer) => {
    const rx = delta(v.x, at.x), rz = delta(v.z, at.z), far = Math.hypot(rx + ride.x, rz + ride.z)
    return Math.hypot(v.vx, v.vz) < goat.least && Math.abs(v.y - at.y) <= 2.5 && far < girth(v) + .5 * goat.radius - .01 && far < Math.hypot(rx + wasX, rz + wasZ) - 1e-4
  }
  if (back && ((taken(0, 0) && poorFooting(ride.x, ride.z) && !poorFooting(wasX, wasZ)) || vehicles.some(deeper))) { ride.x = wasX; ride.z = wasZ }
  // Walking on beside its own line it comes in to that to go by a trunk or a cliff.
  if (solid(ride.x, ride.z)) { const left = Math.max(0, 1 - (ride.carried ? GENTLY : brisk) * dt / Math.hypot(ride.x, ride.z)); ride.x *= left; ride.z *= left }
  // No vehicle drives through it. One that has caught up with it has its nose or its flank against it and moves it along, on its feet as far
  // as those can follow and in its bubble when they cannot.
  // Into a wall or over a drop it is not moved, nor away from where it stays because nothing beside it is clear: sooner than that it is brushed.
  for (const v of vehicles) {
    if (pinned === v.id) continue
    // Never all at once, for a vehicle heard of late may be right on top of it; nor its own way on top of that.
    const most = Math.max(OUT, 1.15 * Math.hypot(v.vx, v.vz)) * dt, edge = drop(ride.x, ride.z)
    const by = pressed(ride, at, goat, v, delta, most, (x, z) => solid(x, z) || (!edge && drop(x, z)))
    if (!by) continue
    const own = Math.hypot(ride.x - wasX, ride.z - wasZ), left = Math.sqrt(Math.max(0, most * most - by[0] ** 2 - by[1] ** 2)), part = Math.hypot(ride.x - wasX + by[0], ride.z - wasZ + by[1]) > most ? Math.min(1, left / Math.max(1e-9, own)) : 1
    ride.x = wasX + (ride.x - wasX) * part + by[0]; ride.z = wasZ + (ride.z - wasZ) * part + by[1]
    if (goat.field && Math.hypot(ride.x - wasX, ride.z - wasZ) > Math.min(brisk, Math.max(EDGES * Math.sqrt(goat.scale), ride.holds - at.speed)) * dt) { ride.carried = true; ride.idle = 0 }
  }
  // One walking where there is no footing to go round by, and about to walk into a parked vehicle, has its bubble there as before a driven one.
  if (goat.field && !ride.carried && at.speed > STROLL && vehicles.some(v => Math.hypot(v.vx, v.vz) < goat.least && Math.abs(v.y - at.y) <= 2.5
    && Math.hypot(delta(v.x, at.x) + ride.x, delta(v.z, at.z) + ride.z) < girth(v) - TOUCH)) { ride.carried = true; ride.idle = 0 }
  ride.lift += Math.min(RAISE * dt, ((ride.carried ? LIFT : 0) - ride.lift) * Math.min(1, dt * 7))
  if (!ride.carried && ride.lift < .004) ride.lift = 0
  // From the ground it was picked up off it goes level out over a drop, and then gently down.
  ride.y = ride.lift > 0 ? Math.max(floor(ride.x, ride.z), (wasUp ? ride.y : rise(wasX, wasZ)) - SINK * dt) : 0
  if (!pushed && !staying && ride.x === 0 && ride.z === 0) ride.id = undefined
  // More than half a pace and it turns to walk there, as anything on four legs does.
  if (ride.x === 0 && ride.z === 0 && !pushed) ride.aim = 0
  // One already walking faces the way it goes, all told, and straight ahead again once it is clear.
  else if (!ride.carried && at.speed > STROLL) {
    const sx = (ride.x - wasX) / dt, sz = (ride.z - wasZ) / dt
    ride.aim = Math.atan2(at.hx * sz - at.hz * sx, at.speed + at.hx * sx + at.hz * sz)
  }
  // And one that has made room for its own next walk turns to that before it sets off.
  else if (ride.round && gap < .05) ride.aim = 0
  else if (!ride.carried && gap > NEAR) ride.aim = Math.atan2(at.hx * gz - at.hz * gx, at.hx * gx + at.hz * gz)
  // One on its way turns to face ahead again by as much as its next steps can make up.
  const ahead = at.speed > STROLL && Math.abs(ride.aim) < Math.abs(ride.turn), more = Math.atan2(Math.sin(ride.aim - ride.turn), Math.cos(ride.aim - ride.turn))
  if (ride.carried) ride.spin = 0
  else {
    const want = Math.sign(more) * Math.min(ahead ? TURN / 2 : TURN, brakes(Math.abs(more), SPINS, dt), Math.max(.3, ride.holds / (.4 * goat.scale)))
    ride.spin += Math.max(-SPINS * dt, Math.min(SPINS * dt, want - ride.spin))
    if (Math.abs(more) <= Math.abs(ride.spin) * dt && Math.abs(ride.spin) <= 1.5 * SPINS * dt) { ride.turn = ride.aim; ride.spin = 0 } else ride.turn += ride.spin * dt
  }
  // Held up by something, or carried, it goes on from the speed that leaves it.
  if (ride.carried || ride.x !== setX || ride.z !== setZ) {
    const part = Math.min(1 / dt, pace / Math.max(1e-9, Math.hypot(ride.x - wasX, ride.z - wasZ)))
    ride.vx = (ride.x - wasX) * part; ride.vz = (ride.z - wasZ) * part
  }
  // After a frame that long, or one that takes it further than it can bound or past a whole stride, its hooves have all stepped. Seen for the first time they are where its own stride has them.
  const stepped = dt > 2 * STEP * Math.sqrt(goat.scale) || (!Number.isNaN(hooves[0].px) && (went > .25 + 7 * dt || (at.moving && at.stride > (ride.walks ? ride.strides : 0) + 1)))
  walkHooves(ride, at, goat, dt, delta, pushed, pushed && gap > 0 ? speed : 0, rise, stepped, Math.hypot(ride.x - wasX, ride.z - wasZ))
  return off()
}

/**
 * Walk the hooves: one stride for all the ground its body covers, its own way, making way and turning together. A planted
 * hoof stays exactly where it is until its turn to step, and comes down where its leg will rest halfway through its next stand.
 * A bound keeps its own time, for its leaps hang on that: its hooves only land where the body is going.
 */
function walkHooves(ride: BubbleRide, at: CreaturePose, goat: Rider, dt: number, delta: (from: number, to: number) => number, pushed: boolean, wants: number, rise: (dx: number, dz: number) => number, stepped: boolean, moved: number): void {
  const { hooves } = ride, { scale, legs, walk } = goat, arm = legs.reduce((sum, leg) => sum + Math.hypot(leg.footX, leg.footZ), 0) / legs.length * scale
  const bounds = at.moving && at.gait?.bound !== undefined, { phases, duty } = bounds ? at.gait! : walk
  if (Number.isNaN(hooves[0].px)) {
    for (const [i, hoof] of hooves.entries()) {
      const foot = at.feet[i]
      // One about to come down has gone none of the way to anywhere else either.
      Object.assign(hoof, { px: foot.x + hoof.x, pz: foot.z + hoof.z, step: foot.stance ? 1 : Math.min(.99, foot.swing), late: foot.stance ? 0 : foot.swing })
    }
    ride.walks = at.moving; ride.strides = at.stride
  }
  // How far its own stride went, and how fast its own way turns.
  const starts = at.moving !== ride.walks || at.stride < ride.strides || at.stride > ride.strides + 1, went = starts ? 0 : at.stride - ride.strides
  const bend = starts || Number.isNaN(ride.hisX) ? 0 : Math.atan2(ride.hisX * at.hz - ride.hisZ * at.hx, ride.hisX * at.hx + ride.hisZ * at.hz) / dt
  ride.bends = starts ? 0 : ride.bends + (bend - ride.bends) * Math.min(1, dt * SOON)
  if (starts) ride.lead = at.moving && hooves.every(hoof => hoof.step >= 1) ? 0 : ride.strides + ride.lead - at.stride
  ride.walks = at.moving; ride.strides = at.stride; ride.hisX = at.hx; ride.hisZ = at.hz
  const stirs = ride.vx !== 0 || ride.vz !== 0 || ride.spin !== 0, home = ride.x === 0 && ride.z === 0 && ride.turn === 0 && ride.lift === 0
  ride.holds = Infinity
  // In its place, with nothing asked of it, its hooves go with its own stride.
  if (home && !stirs && hooves.every(hoof => !hoof.free && hoof.x === 0 && hoof.z === 0)) {
    for (const [i, hoof] of hooves.entries()) {
      const foot = at.feet[i]
      if (foot.stance) { hoof.px = foot.x; hoof.pz = foot.z }
      Object.assign(hoof, { step: foot.stance ? 1 : Math.min(.999, foot.swing), fromX: 0, fromZ: 0, late: 0, since: 0, toX: 0, toZ: 0 })
    }
    ride.lead = 0
    return
  }
  /** How far off its own print the turned body wants a hoof, `t` seconds from now. */
  const wanted = (i: number, t: number): [number, number] => {
    const c = Math.cos(ride.turn + ride.spin * t) - 1, s = Math.sin(ride.turn + ride.spin * t), { footX, footZ } = legs[i]
    const fx = (footX * at.hx - footZ * at.hz) * scale, fz = (footX * at.hz + footZ * at.hx) * scale
    return [ride.x + ride.vx * t + fx * c - fz * s, ride.z + ride.vz * t + fx * s + fz * c]
  }
  const own = STEP * Math.sqrt(scale)
  if (ride.carried || ride.lift > .02 || stepped) {
    // Off the ground they hang under it, trailing a little, and do nothing: it is not running anywhere.
    for (const [i, hoof] of hooves.entries()) {
      const foot = at.feet[i], [x, z] = wanted(i, 0), dx = hoof.x - x, dz = hoof.z - z, far = Math.max(1e-6, Math.hypot(dx, dz))
      const trails = TRAILS * scale, k = stepped ? 0 : (far - moved > trails ? Math.max(trails, far - moved - GATHERS * dt) : Math.min(trails, far * Math.max(0, 1 - dt * 14))) / far
      hoof.x = x + dx * k; hoof.z = z + dz * k
      if (hoof.free && hoof.step < 1) {
        // One picked up in the middle of a step ends that where it is carried, not over the ground it left.
        const on = ease(onward(hoof.step, hoof.late)), mx = delta(hoof.px + delta(hoof.px, hoof.toX) * on, foot.x + hoof.x), mz = delta(hoof.pz + delta(hoof.pz, hoof.toZ) * on, foot.z + hoof.z)
        hoof.px += mx; hoof.toX += mx; hoof.pz += mz; hoof.toZ += mz
        hoof.step = Math.min(1, hoof.step + dt / own)
      }
      // One that hung straight goes on so until its own stride has that foot on the ground: it would be up in the air at once.
      hoof.free &&= !stepped && (hoof.step < 1 || !foot.stance)
      if (!hoof.free) {
        // One in the middle of its own step, or a leap, goes on from there: taken for a planted one it would be put down, and miss its turn.
        Object.assign(hoof, { step: foot.stance ? 1 : Math.min(.99, foot.swing), fromX: hoof.x, fromZ: hoof.z, late: foot.stance ? 0 : Math.min(.99, foot.swing), toX: hoof.x, toZ: hoof.z })
        if (stepped || foot.stance) hoof.since = 0
      }
      if (!hoof.free || hoof.step >= 1) { hoof.px = foot.x + hoof.x; hoof.pz = foot.z + hoof.z }
    }
    ride.lead = 0
    return
  }
  // Up, down or across a slope a leg reaches less far.
  const gx = at.speed * at.hx + ride.vx, gz = at.speed * at.hz + ride.vz, on = .3 * scale / Math.max(1e-6, Math.hypot(gx, gz)), steep = Math.abs(rise(ride.x + gx * on, ride.z + gz * on) - rise(ride.x - gx * on, ride.z - gz * on)) / (.6 * scale)
  const reach = STRETCH * scale / (1 + 3 * steep), stretch = Math.max(reach, (pushed ? .4 : .55) * walk.duty * walk.stride * scale)
  /** Strides a second at a speed: they lengthen with the root of it, as its own do, as far as its legs reach. */
  const cadence = (speed: number) => Math.max(Math.sqrt(speed * walk.speed / scale) / walk.stride, speed * walk.duty / 2 / stretch)
  const fast = Math.hypot(at.speed * at.hx + ride.vx, at.speed * at.hz + ride.vz, arm * ride.spin), least = cadence(SQUARES * walk.speed * scale), pace = Math.max(cadence(fast), least)
  /** Whether its hooves go by a time of their own. */
  let apart = !bounds && (!at.moving || stirs || ride.lead !== 0)
  // Where a hoof is wanted `t` seconds from now, off where its own stride has that foot: of one that walks, by where its own way leads.
  const print = (i: number, t: number): [number, number] => {
    if (!at.moving) return wanted(i, t)
    const a = ride.bends * t, on = at.speed * t, c = Math.cos(a + ride.turn + ride.spin * t), s = Math.sin(a + ride.turn + ride.spin * t), { footX, footZ } = legs[i]
    const fx = (footX * at.hx - footZ * at.hz) * scale, fz = (footX * at.hz + footZ * at.hx) * scale, ch = Math.cos(a / 2), sh = Math.sin(a / 2)
    return [delta(at.feet[i].x, at.x) + on * (at.hx * ch - at.hz * sh) + ride.x + ride.vx * t + fx * c - fz * s,
      delta(at.feet[i].z, at.z) + on * (at.hx * sh + at.hz * ch) + ride.z + ride.vz * t + fx * s + fz * c]
  }
  const close = home && !stirs ? 1e-6 : .03 * scale
  const placed = (i: number) => { const [x, z] = print(i, 0); return Math.hypot(hooves[i].x - x, hooves[i].z - z) <= close }
  let steps = went
  if (apart) {
    const still = !at.moving && hooves.every(hoof => hoof.step >= 1)
    if (still && !stirs && hooves.every((_, i) => placed(i))) {
      for (const hoof of hooves) { hoof.free = false; if (home) hoof.x = hoof.z = 0 }
      return
    }
    // From a stand a hind hoof goes first, whichever is further from where it is wanted.
    if (still && hooves.every(hoof => !hoof.free)) {
      const far = (i: number) => { const [x, z] = print(i, .2); return Math.hypot(hooves[i].x - x, hooves[i].z - z) }
      ride.lead = phases[far(2) > far(3) ? 2 : 3] + duty - 1e-9
    }
    const quick = QUICK / Math.sqrt(scale)
    if (!at.moving) steps = Math.max(cadence(Math.max(fast, wants)), least) * dt
    else if (pushed) steps = Math.max(0, went + (cadence(fast) - cadence(at.speed)) * dt)
    // With nothing in its way it comes back into step with its own walk.
    if (at.moving && !pushed) { const off = ride.lead - Math.round(ride.lead); ride.lead = off; steps -= Math.max(-CATCH * went, Math.min(CATCH * went, off)) }
    // A hoof that would be left further behind than its leg can reach has its turn sooner.
    for (const [i, hoof] of hooves.entries()) {
      if (hoof.step < 1) continue
      const [x, z] = print(i, 0), [nx, nz] = print(i, .01), go = [nx - x, nz - z], speed = Math.hypot(go[0], go[1]) / .01
      if (speed < .05) continue
      const behind = ((x - hoof.x) * go[0] + (z - hoof.z) * go[1]) / (speed * .01), left = Math.max(.01, stretch - behind) / speed
      const turn = ride.strides - went + ride.lead - phases[i] - duty, wait = Math.ceil(turn) - turn || 1
      steps = Math.max(steps, Math.min(quick, wait / left) * dt)
      // And the body waits for one that even so would be.
      ride.holds = Math.min(ride.holds, Math.max(0, 1.4 * reach - behind) * quick / wait)
    }
    ride.lead += steps - went
    if (at.moving) { ride.lead -= Math.round(ride.lead); if (Math.abs(ride.lead) < 1e-9) ride.lead = 0; apart = stirs || ride.lead !== 0 }
  } else ride.lead = 0
  // A hoof that takes a step of its own beside a bound keeps the pace of a walk.
  const clock = at.stride + ride.lead, goes = apart ? steps : pace * dt
  // Its own stride has hardly begun as it sets off. It is reckoned to be nearly at its pace.
  const his = Math.max(went / dt, .8 * Math.sqrt(1 / scale) * (bounds ? at.gait! : walk).speed / (bounds ? at.gait! : walk).stride)
  /** Where a hoof that is `step` into its own comes down: no further from its rest there than its leg can reach. */
  const lands = (i: number, step: number): [number, number] => {
    const left = (1 - step) * (1 - walk.duty) / pace, [x, z] = print(i, left + walk.duty / 2 / pace), [rx, rz] = print(i, left), part = Math.min(1, stretch / Math.max(1e-6, Math.hypot(x - rx, z - rz)))
    return [rx + (x - rx) * part, rz + (z - rz) * part]
  }
  /** Seconds until one that goes with its own stride is halfway through its next stand. */
  const until = (step: number) => ((1 - step) * (1 - duty) + duty / 2) / his
  // About to bound, or done with it, it can be making way faster than that takes it: whichever hoof is furthest behind then steps by itself,
  // two in the air at the most. One already in a leap ends that first.
  const outruns = bounds && (at.speed < STILL * scale ? 0 : at.speed + .3) < Math.hypot(ride.vx, ride.vz, arm * ride.spin)
  /** `x`, `z`, or, unless it only now sets out, as near to that as the place it lands may move in this frame from `wasX`, `wasZ`. */
  const steady = ([x, z]: [number, number], hoof: Hoof, wasX: number, wasZ: number): [number, number] => {
    if (Number.isNaN(hoof.toX)) return [x, z]
    const far = Math.hypot(x - wasX, z - wasZ), most = SHIFTS * dt
    return far > most ? [wasX + (x - wasX) * most / far, wasZ + (z - wasZ) * most / far] : [x, z]
  }
  let last = -1
  if (outruns) {
    const room = hooves.filter(hoof => hoof.step < 1).length < 2
    let most = .4 * stretch
    for (const [i, hoof] of hooves.entries()) {
      if (hoof.step < 1) continue
      const [x, z] = print(i, 0), far = Math.hypot(delta(at.feet[i].x, hoof.px) - x, delta(at.feet[i].z, hoof.pz) - z)
      if (room && far > most) { most = far; last = i }
      if (at.speed < STILL * scale) ride.holds = Math.min(ride.holds, at.speed + Math.max(0, 1.4 * reach - far) * pace / (1 - walk.duty))
    }
  }
  for (const [i, hoof] of hooves.entries()) {
    const foot = at.feet[i], after = clock - phases[i] - duty
    if (hoof.step >= 1) {
      const waits = apart || i === last || (outruns && foot.stance > 0) || (!foot.stance && foot.swing >= .5)
      // Off its own stride it stays on its print, wherever that stride has the foot.
      if (hoof.free || waits) { hoof.x = delta(foot.x, hoof.px); hoof.z = delta(foot.z, hoof.pz) }
      // From here on in that stride's swing, and from the ground.
      if (!waits && !foot.stance) Object.assign(hoof, { step: 0, fromX: hoof.x, fromZ: hoof.z, late: foot.swing, since: foot.swing, toX: NaN, toZ: NaN })
      hoof.free = waits
      if (waits) {
        if (i !== last && (!apart || Math.floor(after) <= Math.floor(after - steps))) continue
        const [x, z] = lands(i, 0)
        if (!at.moving && Math.hypot(x - hoof.x, z - hoof.z) <= close) continue
        Object.assign(hoof, { step: 0, late: 0, since: 0, over: 0, offX: 0, offZ: 0, toX: NaN, toZ: NaN })
      }
    }
    // One in the air by its own stride goes on by this one, to the print it was on its way to.
    let keeps = starts && hoof.free && hoof.step > 0, on = goes
    if (apart && !hoof.free && hoof.step > 0 && hoof.step < 1 && !foot.stance) {
      const part = onward(foot.swing, hoof.late), k = ease(part), [x, z] = steady(wanted(i, until(foot.swing)), hoof, hoof.toX, hoof.toZ), hereX = hoof.fromX * (1 - k) + x * k, hereZ = hoof.fromZ * (1 - k) + z * k
      const high = raised(hoof, foot)
      // It is as far into its step as it looks, and as far on its way as it is.
      hoof.step = onward(foot.swing, hoof.since); hoof.late = (hoof.step - part) / (1 - part); hoof.free = true; hoof.offX = hoof.offZ = 0
      // Its own stride has already brought it this frame's part of the way.
      on = 0
      keeps = k > .5
      if (keeps) {
        const fx = delta(foot.x, hoof.px), fz = delta(foot.z, hoof.pz)
        hoof.toX = foot.x + fx + (hereX - fx) / k; hoof.toZ = foot.z + fz + (hereZ - fz) / k
      } else {
        // So soon after it lifted that says little of where it was going. It goes on from where it is to where it is reckoned to land, or, with
        // no time for that, toward it.
        const [x, z] = lands(i, hoof.step), go = Math.min(1, HURRIES * (1 - hoof.step) * (1 - walk.duty) / pace / Math.max(1e-6, Math.hypot(x - hereX, z - hereZ))), toX = hereX + (x - hereX) * go, toZ = hereZ + (z - hereZ) * go
        hoof.px = foot.x + (hereX - toX * k) / (1 - k); hoof.pz = foot.z + (hereZ - toZ * k) / (1 - k)
        hoof.toX = foot.x + toX; hoof.toZ = foot.z + toZ
      }
      // And as high.
      const up = (x: number, z: number) => rise(delta(at.x, x), delta(at.z, z)), a = up(hoof.px, hoof.pz), line = a + (up(hoof.toX, hoof.toZ) - a) * k
      hoof.since = hoof.step; hoof.over = high - Math.max(0, line - up(foot.x + hereX, foot.z + hereZ)) - lifts(hoof, walk, scale)
    }
    if (hoof.free) {
      if (keeps) { const [x, z] = lands(i, hoof.step); hoof.offX = delta(foot.x + x, hoof.toX); hoof.offZ = delta(foot.z + z, hoof.toZ) }
      hoof.step = Math.min(1, hoof.step + on / (1 - walk.duty))
      const to = lands(i, hoof.step), [x, z] = steady([to[0] + hoof.offX, to[1] + hoof.offZ], hoof, delta(foot.x, hoof.toX), delta(foot.z, hoof.toZ)), k = ease(onward(hoof.step, hoof.late)), fx = delta(foot.x, hoof.px), fz = delta(foot.z, hoof.pz)
      hoof.x = hoof.step < 1 ? fx + (x - fx) * k : x; hoof.z = hoof.step < 1 ? fz + (z - fz) * k : z
      hoof.toX = foot.x + x; hoof.toZ = foot.z + z
    } else if (hoof.step < 1) {
      const swing = foot.stance ? 1 : foot.swing, k = ease(onward(swing, hoof.late)), [x, z] = steady(wanted(i, until(swing)), hoof, hoof.toX, hoof.toZ)
      hoof.step = foot.stance ? 1 : Math.min(.999, swing)
      // Set down with next to nothing left of its step it comes down where it has got to, no further on than one in a hurry goes.
      const toX = foot.stance ? x : hoof.fromX + (x - hoof.fromX) * k, toZ = foot.stance ? z : hoof.fromZ + (z - hoof.fromZ) * k, part = Math.min(1, OUT * dt / Math.max(1e-9, Math.hypot(toX - hoof.x, toZ - hoof.z)))
      hoof.x += (toX - hoof.x) * part; hoof.z += (toZ - hoof.z) * part
      hoof.toX = x; hoof.toZ = z
      if (foot.stance) hoof.since = 0
    }
    if (hoof.step >= 1) { hoof.px = foot.x + hoof.x; hoof.pz = foot.z + hoof.z }
  }
}

/** Put a pose where the ride has the goat: its body, each hoof on the ground it stands on, and the bubble's lift. */
export function applyBubbleRide(ride: BubbleRide, member: CreatureMember, land: CreatureGround, pose: CreaturePose): void {
  const { scale } = member.spec, held = land(pose.x, pose.z) + ride.y, k = Math.min(1, 3 * ride.lift / LIFT)
  pose.x += ride.x; pose.z += ride.z
  const { hx, hz } = pose, c = Math.cos(ride.turn), s = Math.sin(ride.turn)
  pose.hx = hx * c - hz * s; pose.hz = hx * s + hz * c
  // Carried, the height it is held at is its ground wherever the rock is lower.
  const ground: CreatureGround = ride.lift > 0 ? (x, z) => { const y = land(x, z); return y + Math.max(0, held - y) * k } : land
  for (let i = 0; i < pose.feet.length; i++) {
    const foot = pose.feet[i], hoof = ride.hooves[i]
    if (!hoof) continue
    foot.x += hoof.x; foot.z += hoof.z
    const fx = foot.hx, fz = foot.hz
    foot.hx = fx * c - fz * s; foot.hz = fx * s + fz * c
    const { led } = pose.sway, down = ground(foot.x, foot.z)
    if (!hoof.free) {
      // It goes with its own stride, wherever that is taken.
      if (foot.stance) foot.lift = 0
      else if (hoof.since > 0) { foot.lift = raised(hoof, foot); foot.swing = onward(foot.swing, hoof.since) }
      foot.y = down + foot.lift
      if (led?.foot === i) for (const at of [led.from, led.to]) { at.x += hoof.x; at.z += hoof.z; at.y = ground(at.x, at.z) }
      continue
    }
    foot.stance = hoof.step < 1 ? 0 : 1; foot.swing = hoof.step < 1 ? hoof.step : 0
    if (led?.foot === i) pose.sway.led = undefined
    if (foot.stance) { foot.y = down; foot.lift = 0; continue }
    // Over the line between two prints and clear of the rock.
    const a = ground(hoof.px, hoof.pz), line = a + (ground(hoof.toX, hoof.toZ) - a) * ease(onward(hoof.step, hoof.late))
    foot.y = Math.max(down, Math.max(line, down) + lifts(hoof, member.spec.species.walk, scale) + hoof.over * (1 - ease(onward(hoof.step, hoof.since))))
    foot.lift = foot.y - line
  }
  settlePose(member, ground, pose)
  keepOffRock(member, ground, pose, Math.min(1, Math.hypot(ride.x, ride.z) / .1 + ride.lift / LIFT))
  if (!ride.lift) return
  pose.y += ride.lift
  for (const foot of pose.feet) { foot.y += ride.lift; if (ride.lift > .02) foot.stance = 0 }
}

const hip = { x: 0, y: 0, z: 0 }
/**
 * On broken ground a hoof that is still down in a dip would draw the body after it until the belly met the rock.
 * There the body stays up, and the hoof that no longer reaches comes off the ground, as it would on its next step.
 * `share` brings that in over the first steps from its place, where it stands as it always does, or it would hop.
 */
function keepOffRock(member: CreatureMember, ground: CreatureGround, pose: CreaturePose, share: number): void {
  const { scale, species: { legs } } = member.spec, mid = legs.reduce((sum, leg) => sum + leg.hipY, 0) / legs.length
  const cp = Math.cos(pose.pitch), sp = Math.sin(pose.pitch), cr = Math.cos(pose.roll), sr = Math.sin(pose.roll)
  let up = 0
  // Turned as `creatureHip` turns a hip.
  for (const [high, side] of BELLY) for (let along = -.3; along < .4; along += .3) {
    const on = (along * cp - (high - mid) * sp) * scale, rise = along * sp + (high - mid) * cp, out = (rise * sr + side * cr) * scale
    const rock = ground(pose.x + on * pose.hx - out * pose.hz, pose.z + on * pose.hz + out * pose.hx)
    up = Math.max(up, rock + CLEAR * scale - pose.y - (mid + rise * cr - side * sr) * scale)
  }
  up *= share
  if (!(up > 0)) return
  pose.y += up
  for (const [i, leg] of legs.entries()) {
    const foot = pose.feet[i], far = legReach(leg) * scale * REACH
    creatureHip(pose, member, i, hip)
    const lowest = hip.y - leg.ankle * scale - Math.sqrt(Math.max(0, far * far - (hip.x - foot.x) ** 2 - (hip.z - foot.z) ** 2))
    if (foot.y < lowest) { foot.y = lowest; foot.stance = 0 }
  }
}
