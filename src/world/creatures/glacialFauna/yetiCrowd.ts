import { sleds } from '../../yetiCamp/layout'
import type { CreatureLeg } from '../plan'
import { settlePose } from '../pose'
import type { YetiGathering } from './yetiLife'
import type { Resident } from './residents'

function walkSpeed({ member }: Resident) {
  let speed = 0
  for (const leg of member.legs) if (!leg.still) speed = Math.max(speed, leg.speed)
  return speed || member.spec.species.walk.speed * member.spec.scale
}

// Horizontal reach of the dressed near coat, in metres at the family's
// actual scales. Include a swinging sleeve, and the carrier's whole transfer
// from pack to snow. The route planner's radius describes the feet instead.
const coatReach = [1.38, 1.4, .94, .64, 1.75, .59, .99, 1.4, 1.36, 1.33]
/**
 * Somebody set the hour, and the timetable leapt. Once it has stood still for so long, seconds, whoever it took further than this beyond
 * a walk, metres, is where the new hour has it. The family used to walk there in a straight line, and one who was out in the meadow by day
 * never came to the evening's harp (#1437). A Yeti that is only held up on its way still walks.
 */
const STOOD = 1 / 3, LEAP = 4

export function coatRadius(index: number) {
  return coatReach[index] + .025 // half of the five centimetres between coats
}

function walker(one: Resident) {
  return {
    one, radius: coatRadius(one.index),
    time: NaN, settled: 1, legs: one.member.legs, pace: walkSpeed(one),
    x: 0, z: 0, oldX: 0, oldZ: 0, hx: 1, hz: 0, rawX: 0, rawZ: 0, vx: 0, vz: 0,
    steerX: 0, steerZ: 0,
    /** Where and when its old timetable had it last, when its timetable last changed, and whether it is about to be put elsewhere. */
    fromX: 0, fromZ: 0, fromAt: 0, changed: NaN, leaps: false,
    prints: one.pose.feet.map(() => ({ x: 0, z: 0, swing: false, catchUp: 0, rawX: 0, rawZ: 0 })),
  }
}
type Walker = ReturnType<typeof walker>
export type Disc = Pick<Walker, 'x' | 'z' | 'oldX' | 'oldZ' | 'radius'>

/** Predict the nearest pass on the two intended tracks. The family uses a
 * single unwrapped map. Choose opposite sides of the relative track, splitting
 * the extra distance in proportion to speed so a sitter keeps both feet down. */
function steer(a: Walker, b: Walker, dt: number) {
  const x = a.rawX - b.rawX - b.vx * dt, z = a.rawZ - b.rawZ - b.vz * dt
  const vx = a.vx - b.vx, vz = a.vz - b.vz
  const speed = Math.hypot(vx, vz)
  if (speed < .01) return
  const along = -(x * vx + z * vz) / speed
  const across = (z * vx - x * vz) / speed
  const reach = a.radius + b.radius + .08
  if (Math.abs(across) >= reach || along < -reach) return
  const time = Math.max(0, along - reach) / speed
  if (time >= 1.6) return
  const side = across < 0 ? -1 : 1
  const shift = side * (reach - Math.abs(across)) * (1 - time / 1.6) / speed
  const pace = Math.hypot(a.vx, a.vz)
  const share = pace / (pace + Math.hypot(b.vx, b.vz))
  a.steerX -= vz * shift * share
  a.steerZ += vx * shift * share
}

/** Keep a planted print fixed. Blend the detour into each airborne foot
 * independently, leaving the original stride, lift and turn timing intact. */
function plant(w: Walker, dt: number) {
  const { one } = w, { pose, member, ground } = one
  const dx = w.x - pose.x, dz = w.z - pose.z
  pose.x = w.x; pose.z = w.z
  for (let i = 0; i < pose.feet.length; i++) {
    const foot = pose.feet[i], print = w.prints[i]
    // A crowded approach can outlast the scheduled walk. Finish the
    // detour on alternating feet instead of stretching back to the last
    // two prints while the body catches up. A coarse tick can also skip
    // an entire swing between two different planned prints.
    const skipped = foot.stance && !print.swing &&
      Math.hypot(foot.x - print.rawX, foot.z - print.rawZ) > .001
    print.rawX = foot.x; print.rawZ = foot.z
    if (dt < 0 || skipped || (foot.stance && print.swing && !print.catchUp)) {
      print.x = dx; print.z = dz
    }
    if (dt < 0 || !foot.stance) print.catchUp = 0
    else if (print.catchUp || (!pose.moving && !w.prints[1 - i].catchUp &&
      Math.hypot(dx - print.x, dz - print.z) > .08 * member.spec.scale)) {
      print.catchUp += dt / .32
      if (print.catchUp >= 1) {
        print.x = dx; print.z = dz; print.catchUp = 0
      } else {
        foot.stance = 0
        foot.swing = print.catchUp
        foot.lift = member.spec.scale * .1 * Math.sin(Math.PI * foot.swing)
      }
    }
    print.swing = !foot.stance
    const t = foot.swing * foot.swing * (3 - 2 * foot.swing)
    foot.x += print.x + (dx - print.x) * t
    foot.z += print.z + (dz - print.z) * t
    foot.y = ground(foot.x, foot.z) + foot.lift
    // The height solve also reads the take-off and landing marks.
    const led = pose.sway.led
    if (led?.foot === i) {
      led.from.x += print.x; led.from.z += print.z
      led.to.x += dx; led.to.z += dz
      led.from.y = ground(led.from.x, led.from.z)
      led.to.y = ground(led.to.x, led.to.z)
    }
  }
  // The room timetable can call for a sit before the last detour
  // finishes. Keep walking until the actual stop, then ease into it.
  if (dt < 0) w.settled = 1
  if (dt > 0) {
    const pace = Math.hypot(w.x - w.oldX, w.z - w.oldZ) / dt
    if (!pose.moving && pace > .01 && Math.hypot(dx, dz) > .01) {
      pose.moving = true
      pose.speed = pace
    }
    w.settled = Math.min(1, Math.max(0, w.settled + (pose.moving ? -dt : dt) / 1.6))
  }
  if (w.settled < 1) {
    pose.graze = Math.min(pose.graze, w.settled)
    pose.rest = Math.min(pose.rest, w.settled)
    pose.look = Math.min(pose.look, w.settled)
  }
  if (dt >= 0) {
    const angle = Math.atan2(w.hx * pose.hz - w.hz * pose.hx, w.hx * pose.hx + w.hz * pose.hz)
    const limit = Math.min(.1, 4.8 * dt)
    if (Math.abs(angle) > limit) {
      const turn = Math.sign(angle) * limit
      pose.hx = w.hx * Math.cos(turn) - w.hz * Math.sin(turn)
      pose.hz = w.hz * Math.cos(turn) + w.hx * Math.sin(turn)
    }
  }
  w.hx = pose.hx; w.hz = pose.hz
  settlePose(member, ground, pose)
}

/** Keep both centres on their own sides of the previous separating plane.
 * A walker sees positions already committed this tick and the previous
 * positions of anyone still to move. Standing still therefore remains safe. */
function move(w: Walker, others: Disc[], dt: number) {
  const continuous = dt >= 0
  const step = dt * Math.min(w.one.greeting ? 1.05 : w.pace, Math.hypot(w.vx, w.vz) + .46)
  // Several neighbours in the same file can all request the same
  // sidestep. Limit the combined request to one stride, and aim back
  // at the route when the walker is already farther away than that.
  const stride = w.one.member.spec.scale * w.one.member.spec.species.walk.stride
  const lead = Math.max(0, stride - Math.hypot(w.rawX - w.x, w.rawZ - w.z))
  const weight = Math.min(1, lead / Math.max(.001, Math.hypot(w.steerX, w.steerZ)))
  let x = w.rawX + weight * w.steerX, z = w.rawZ + weight * w.steerZ
  for (let pass = 0; pass < 8; pass++) {
    if (continuous) {
      const dx = x - w.x, dz = z - w.z, d = Math.hypot(dx, dz)
      if (d > step) { x = w.x + dx * step / d; z = w.z + dz * step / d }
    }
    let clear = true
    for (const b of others) {
      const reach = w.radius + b.radius
      const dx = x - b.x, dz = z - b.z
      if (dx * dx + dz * dz > (reach + .6) ** 2) continue
      const nx = continuous ? w.oldX - b.oldX : dx
      const nz = continuous ? w.oldZ - b.oldZ : dz
      const d = Math.hypot(nx, nz)
      const ux = d ? nx / d : 1, uz = d ? nz / d : 0
      const depth = reach - (ux * dx + uz * dz)
      if (depth <= 0) continue
      clear = false
      x += ux * (depth + .00001); z += uz * (depth + .00001)
    }
    if (clear) { w.x = x; w.z = z; return }
  }
  if (continuous) return
  // Joining between two sitters has no previous safe position. Search out
  // from the intended centre until the whole body fits.
  for (let k = 1; ; k++) {
    const r = .1 * Math.sqrt(k)
    w.x = w.rawX + r * Math.cos(k * 2.4)
    w.z = w.rawZ + r * Math.sin(k * 2.4)
    if (others.every(b => Math.hypot(w.x - b.x, w.z - b.z) > w.radius + b.radius)) return
  }
}

/** The point of the walk it is on, or came by, that lies nearest to x, z and is free. */
function nearestOnWalk({ plan, group: g, member }: Resident, shown: number, x: number, z: number, free: (x: number, z: number) => boolean) {
  const { cycle, phase } = plan.groups[g], clock = shown + phase - Math.floor((shown + phase) / cycle) * cycle
  let walk: CreatureLeg | undefined, last: CreatureLeg | undefined
  for (const leg of member.legs) if (!leg.still) {
    if (leg.start <= clock && !(walk && walk.start > leg.start)) walk = leg
    if (!(last && last.start > leg.start)) last = leg
  }
  const path = (walk ?? last)?.path
  let best: { x: number; z: number } | undefined, least = Infinity
  if (path) for (let k = 0; k < path.n; k++) {
    const d = Math.hypot(path.x[k] - x, path.z[k] - z)
    if (d < least && free(path.x[k], path.z[k])) { best = { x: path.x[k], z: path.z[k] }; least = d }
  }
  return best
}

/** `taken`: whether a vehicle stands where this one would be put, or `near` that. */
export function yetiCrowd(family: readonly Resident[], site?: YetiGathering, taken: (one: Resident, x: number, z: number, near: boolean) => boolean = () => false) {
  const hearth = site?.hearth
  // Reserve the full stone ring and another 60 cm for swinging sleeves.
  const fire = hearth && { x: hearth.x, z: hearth.z, oldX: hearth.x, oldZ: hearth.z, radius: 1.99 }
  const fixed: Disc[] = []
  if (fire && site) {
    fixed.push(fire)
    // Keep the outside shoulder off the upturned sled runners on the
    // carrier's side of the hearth. The rack on the far side sits farther out.
    const { approach: a } = site, sled = sleds[0]
    for (const offset of [-1.1, -.45, .15, .8, 1.45]) {
      const u = sled.across + offset * Math.sin(sled.angle)
      const v = sled.along + offset * Math.cos(sled.angle)
      const x = fire.x + u*a.z + v*a.x, z = fire.z + v*a.z - u*a.x
      fixed.push({ x, z, oldX: x, oldZ: z, radius: .9 })
    }
  }
  const walkers = family.map(walker)
  const others: Disc[] = []
  let frame = NaN, previous = NaN
  /** `parked`: vehicles that stand on this walker's way, which it stops for or walks round. */
  return (one: Resident, shown: number, parked?: readonly Disc[]) => {
    if (shown !== frame) {
      previous = shown > frame && shown - frame < .6 ? frame : NaN
      frame = shown
      for (const w of walkers) { w.oldX = w.x; w.oldZ = w.z }
    }
    const w = walkers[one.index], p = one.pose
    let dt = w.time === previous || w.time === shown ? shown - w.time : -1
    if (w.legs !== one.member.legs) {
      w.legs = one.member.legs; w.pace = walkSpeed(one)
      if (Number.isNaN(w.changed)) { w.fromX = w.rawX; w.fromZ = w.rawZ; w.fromAt = w.time }
      w.changed = shown
    }
    // The foot path is allowed closer to the fire than the coat. Aim
    // around its rim before contact so crossing walkers keep their pace.
    let x = p.x, z = p.z
    if (fire) {
      const dx = x - fire.x, dz = z - fire.z
      const r = Math.hypot(dx, dz), reach = fire.radius + w.radius
      if (r > 0 && r < reach) {
        x = fire.x + dx * reach / r
        z = fire.z + dz * reach / r
      }
    }
    if (dt < 0) { w.changed = NaN; w.leaps = one.beside = false }
    let put: { x: number; z: number } | undefined
    if (w.leaps && dt > 0) {
      // Everybody who leaps knows it since the last frame, and those not put down yet are in nobody's way.
      const free = (px: number, pz: number) => fixed.every(b => Math.hypot(px - b.x, pz - b.z) >= w.radius + b.radius) &&
        walkers.every(b => b === w || b.leaps || (b.time !== shown && b.time !== previous) || Math.hypot(px - b.x, pz - b.z) >= w.radius + b.radius)
      put = free(x, z) && !taken(one, x, z, false) ? { x, z } : nearestOnWalk(one, shown, x, z, (px, pz) => free(px, pz) && !taken(one, px, pz, true))
      w.leaps = false
      // With no room anywhere on its walk it goes there on foot, as it always did.
      if (put) { dt = -1; one.beside = put.x !== x || put.z !== z }
    } else if (dt > 0 && shown - w.changed > STOOD) {
      w.leaps = Math.hypot(x - w.fromX, z - w.fromZ) > LEAP + w.pace * (shown - w.fromAt)
      w.changed = NaN
    }
    w.vx = dt > 0 ? (x - w.rawX) / dt : 0
    w.vz = dt > 0 ? (z - w.rawZ) / dt : 0
    w.time = shown; w.rawX = x; w.rawZ = z
    w.steerX = w.steerZ = 0
    others.length = 0
    for (const obstacle of fixed) others.push(obstacle)
    if (parked) for (const car of parked) others.push(car)
    for (const b of walkers) {
      if (b === w || (b.time !== shown && b.time !== previous)) continue
      // The spare tracks are synchronised. Steering on top of that arc
      // sends the outside walker into the screen. Still clamp every pair.
      if (dt > 0 && !one.yielding && (one.trip || b.one.trip)) steer(w, b, shown - b.time)
      others.push(b)
    }
    if (put) { w.x = put.x; w.z = put.z } else move(w, others, dt)
    if (one.beside && Math.hypot(w.x - x, w.z - z) < .1) one.beside = false
    plant(w, dt)
  }
}
