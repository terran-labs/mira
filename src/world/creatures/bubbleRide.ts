/**
 * What becomes of a goat that is still in the way when a vehicle is nearly on it (#820). It never hurries
 * off and never pushes a vehicle. With a second or two in hand it gives way as a goat on a trail does, a
 * few plain steps and no more, and wanders back when the vehicle has gone. With no time for that its protective
 * field (shield.ts) takes the weight off its hooves, keeps it clear of the vehicle's flank as it trots aside,
 * and sets it down there. Nothing shows: the owner's field is invisible until something touches the animal.
 *
 * It is a picture, not a plan: each client works it out from the vehicles it sees, as it does the field's
 * flash, and the goat's place in the world, its trips and the room's records do not change.
 */
import type { CreatureMember } from './plan'
import { settlePose, type CreatureGround, type CreaturePose } from './pose'

/** One hoof: how far it stands off the place its pose gives it, where its step began, and how far into that step it is. */
interface Hoof { x: number; z: number; fromX: number; fromZ: number; step: number }

/** How far a goat is off its place, metres, how high its bubble holds it, and whose vehicle it is making way for. */
export interface BubbleRide {
  x: number; z: number; lift: number
  /** The height it is carried at, metres above the ground of its place, before the lift. */
  y: number
  id?: number
  /** The side of the vehicle it went to, and the way that vehicle was going. */
  side: number; hx: number; hz: number
  /** Whether its bubble has it, rather than its feet, and the seconds since it last needed that. */
  carried: boolean; idle: number
  /** How far through a pair of steps its legs are while it is carried, 0 to 1. */
  beat: number
  hooves: Hoof[]
}
export const newBubbleRide = (): BubbleRide => ({
  x: 0, z: 0, lift: 0, y: 0, side: 1, hx: 1, hz: 0, carried: false, idle: 0, beat: 0,
  hooves: Array.from({ length: 4 }, () => ({ x: 0, z: 0, fromX: 0, fromZ: 0, step: 1 })),
})

/** The goat where its own round or trip has it, and how fast it is walking there. */
export interface Rider { x: number; y: number; z: number; radius: number; scale: number; speed: number }
export interface Rammer { id: number; x: number; y: number; z: number; vx: number; vz: number; hull: number }

/** Seconds before the vehicle arrives that the goat begins to step aside, and the furthest off it can be, metres. */
const AHEAD = 2.4, FURTHEST = 12
/** How fast a goat of unit scale steps sideways, and walks back afterwards, metres a second. */
const PACE = 1.4, BACK = .7
/** Seconds a hoof is off the ground in a step at unit scale, shorter on shorter legs, and how high it goes, metres. */
const STEP = .18, RISE = .1
/** The fastest a bubble goes, metres a second, and how long it keeps hold once the goat could stand clear by itself, seconds. */
const OUT = 9, HOLD = .5
/** How high it floats, metres, and how fast it comes down into a drop it is carried over, metres a second. */
const LIFT = .12, SINK = 1.2
/** A vehicle's half width, as a share of the radius of its hull. */
const FLANK = .75
/** Ground this much higher or lower, metres, is a side to avoid; and the steepest, rise over run, a goat steps onto. */
const STEEP = 1.3, SLOPE = .86
/** How far from its middle a goat of unit scale feels for an edge, and the most one side may be above the other, metres. */
const FEEL = .35, EDGE = .65
/** The furthest it is taken from its place, metres, where there is a choice. */
const STRAY = 4.5
/** Slower than this a vehicle has stopped, metres a second. */
const STOPPED = .3

const ease = (v: number) => { const t = v < 0 ? 0 : v > 1 ? 1 : v; return t * t * (3 - 2 * t) }

/**
 * Move a goat on by `dt` seconds. `delta(from, to)` is the short way round the world, `rise` the ground
 * that far from the goat's place, above it. Returns whether it is off its place at all.
 */
export function stepBubbleRide(ride: BubbleRide, goat: Rider, vehicles: readonly Rammer[], dt: number,
  delta: (from: number, to: number) => number, rise: (dx: number, dz: number) => number): boolean {
  const { hooves } = ride
  const off = () => ride.lift > 0 || ride.x !== 0 || ride.z !== 0 || hooves.some(hoof => hoof.x !== 0 || hoof.z !== 0)
  if (!(dt > 0) || !Number.isFinite(goat.x + goat.y + goat.z + goat.radius)) return off()
  // What it is walking already comes off what its legs can add.
  const full = PACE * Math.sqrt(goat.scale), pace = Math.max(.75 * full, full - goat.speed)
  // Ground it cannot stand on: too steep a way from its place, or an edge under its belly.
  const f = FEEL * goat.scale
  const poorFooting = (x: number, z: number) => {
    if (Math.abs(rise(x, z)) > .2 + SLOPE * Math.hypot(x, z)) return true
    const a = rise(x + f, z), b = rise(x - f, z), c = rise(x, z + f), d = rise(x, z - f)
    return Math.max(a, b, c, d) - Math.min(a, b, c, d) > EDGE * goat.scale
  }
  /** The ground that holds it up: on a slope what is under its middle, at an edge the higher side. */
  const floor = (x: number, z: number) =>
    Math.max(rise(x, z), Math.max(rise(x + f, z), rise(x - f, z), rise(x, z + f), rise(x, z - f)) - SLOPE * f)
  let soonest = Infinity, tx = 0, tz = 0, going = 0, moving = false, late = false, wait = false
  for (const v of vehicles) {
    if (!Number.isFinite(v.x + v.y + v.z + v.vx + v.vz + v.hull) || Math.abs(v.y - goat.y) > 2.5) continue
    const speed = Math.hypot(v.vx, v.vz), stopped = speed < STOPPED, mine = ride.id === v.id
    // One that has stopped beside it keeps the side it had. One parked before the goat came is not in its way.
    if (stopped && !mine) continue
    // From where the goat is now, not where it lives: a driver may be following it.
    const dx = delta(v.x, goat.x) + ride.x, dz = delta(v.z, goat.z) + ride.z
    const hx = stopped ? ride.hx : v.vx / speed, hz = stopped ? ride.hz : v.vz / speed
    const long = v.hull + goat.radius, wide = FLANK * v.hull + goat.radius, lead = Math.min(FURTHEST, Math.max(.6, speed * AHEAD))
    const along = dx * hx + dz * hz, beside = hx * dz - hz * dx
    if (along < -long || along > long + lead) continue
    if (Math.abs(beside) > wide - .02) {
      // Clear. It does not walk back into the way of one it has made room for until that has gone.
      wait ||= mine && Math.abs(beside) < 2 * wide
      continue
    }
    const time = stopped ? .5 : Math.max(0, along - long) / speed
    if (time >= soonest) continue
    soonest = time
    const to = (s: number) => { const push = s * wide - beside; return { x: ride.x - hz * push, z: ride.z + hx * push, push: Math.abs(push) } }
    const poor = (s: number) => { const at = to(s); return Math.abs(rise(at.x, at.z)) > STEEP || Math.hypot(at.x, at.z) > STRAY }
    // It keeps the side it is on, unless it has only just started that way or has time to walk across:
    // never under the vehicle's nose.
    const near = beside < 0 ? -1 : 1, across = Math.abs(beside) < .15 * wide || to(-near).push <= pace * time
    let side = across && mine ? ride.side : near
    if (across && poor(side) && !poor(-side)) side = -side
    const at = to(side)
    tx = at.x; tz = at.z; moving = !stopped
    late = moving && (at.push > .15 + 1.1 * pace * time || poorFooting(tx, tz))
    // On foot, in good time and no faster than that takes.
    going = Math.min(pace, Math.max(.4 * pace, 1.3 * at.push / Math.max(.05, time)))
    ride.id = v.id; ride.side = side; ride.hx = hx; ride.hz = hz
  }
  const pushed = soonest < Infinity
  if (!pushed && wait) { tx = ride.x; tz = ride.z }
  // The bubble lets go as soon as the goat can manage by itself. It has it over any ground it could not stand
  // on, there and back, and until it is down. Its own place it chose for itself.
  ride.idle = late ? 0 : ride.idle + dt
  ride.carried = late || (ride.carried && (ride.idle < HOLD || ride.y > floor(ride.x, ride.z) + .05)) || (Math.hypot(ride.x, ride.z) > .3 && poorFooting(ride.x, ride.z))
  const wasUp = ride.lift > 0, wasX = ride.x, wasZ = ride.z, gx = tx - wasX, gz = tz - wasZ, gap = Math.hypot(gx, gz)
  const reach = (!pushed ? BACK * Math.sqrt(goat.scale) : ride.carried ? Math.min(OUT, Math.max(pace, 1.5 * gap / Math.max(.12, soonest))) : going) * dt
  if (gap <= reach) { ride.x = tx; ride.z = tz } else { ride.x += gx / gap * reach; ride.z += gz / gap * reach }
  ride.lift += ((ride.carried ? LIFT : 0) - ride.lift) * Math.min(1, dt * 7)
  if (!ride.carried && ride.lift < .004) ride.lift = 0
  // From the ground it was picked up off it goes level out over a drop, and then gently down.
  ride.y = ride.lift > 0 ? Math.max(floor(ride.x, ride.z), (wasUp ? ride.y : rise(wasX, wasZ)) - SINK * dt) : 0
  if (!pushed && !wait && ride.x === 0 && ride.z === 0) ride.id = undefined
  walkHooves(ride, (ride.x - wasX) / dt, (ride.z - wasZ) / dt, goat.scale, dt)
  return off()
}

/** Keep the hooves under the body: a planted one stays exactly where it is until its turn to step. */
function walkHooves(ride: BubbleRide, vx: number, vz: number, scale: number, dt: number): void {
  const { hooves } = ride, time = STEP * Math.sqrt(scale)
  if (ride.carried || ride.lift > .02) {
    // Off the ground they hang under it, trailing a little, and go on stepping: it trots, it does not slide.
    ride.beat = (ride.beat + dt / (2 * time)) % 1
    for (const [i, hoof] of hooves.entries()) {
      const dx = hoof.x - ride.x, dz = hoof.z - ride.z, k = Math.min(Math.max(0, 1 - dt * 14), .12 * scale / Math.max(1e-6, Math.hypot(dx, dz)))
      hoof.x = hoof.fromX = ride.x + dx * k; hoof.z = hoof.fromZ = ride.z + dz * k
      hoof.step = Math.min(1, 2 * ((ride.beat + (i === 0 || i === 3 ? 0 : .5)) % 1))
    }
    return
  }
  ride.beat = 0
  // A hoof lands ahead of the body by half of what the body will do while it is down.
  const goalX = ride.x + vx * time / 2, goalZ = ride.z + vz * time / 2
  let stepping = false
  for (const hoof of hooves) {
    if (hoof.step >= 1) continue
    hoof.step = Math.min(1, hoof.step + dt / time)
    const k = ease(hoof.step)
    if (hoof.step === 1) { hoof.x = goalX; hoof.z = goalZ } else {
      hoof.x = hoof.fromX + (goalX - hoof.fromX) * k; hoof.z = hoof.fromZ + (goalZ - hoof.fromZ) * k
    }
    stepping ||= hoof.step < 1
  }
  if (stepping) return
  // Then the pair that is further behind goes: a foreleg and the hind leg across from it.
  const behind = (i: number) => Math.hypot(goalX - hooves[i].x, goalZ - hooves[i].z)
  const pair = Math.max(behind(0), behind(3)) >= Math.max(behind(1), behind(2)) ? [0, 3] : [1, 2]
  if (Math.max(behind(pair[0]), behind(pair[1])) <= (vx || vz ? .06 * scale : 0)) return
  for (const i of pair) { const hoof = hooves[i]; hoof.fromX = hoof.x; hoof.fromZ = hoof.z; hoof.step = 0 }
}

/** Put a pose where the ride has the goat: its body, each hoof on the ground it stands on, and the bubble's lift. */
export function applyBubbleRide(ride: BubbleRide, member: CreatureMember, land: CreatureGround, pose: CreaturePose): void {
  const { scale } = member.spec, held = land(pose.x, pose.z) + ride.y, k = Math.min(1, 3 * ride.lift / LIFT)
  pose.x += ride.x; pose.z += ride.z
  // Carried, the height it is held at is its ground wherever the rock is lower.
  const ground: CreatureGround = ride.lift > 0 ? (x, z) => { const y = land(x, z); return y + Math.max(0, held - y) * k } : land
  for (let i = 0; i < pose.feet.length; i++) {
    const foot = pose.feet[i], hoof = ride.hooves[i]
    if (!hoof) continue
    const above = foot.stance ? 0 : foot.lift, up = hoof.step < 1 ? RISE * scale * Math.sin(Math.PI * hoof.step) : 0
    foot.x += hoof.x; foot.z += hoof.z
    foot.y = ground(foot.x, foot.z) + Math.max(above, up)
    if (hoof.step < 1) { foot.stance = 0; foot.swing = Math.max(foot.swing, hoof.step) }
  }
  settlePose(member, ground, pose)
  if (!ride.lift) return
  pose.y += ride.lift
  for (const foot of pose.feet) { foot.y += ride.lift; if (ride.lift > .02) foot.stance = 0 }
}
