import { sleds } from '../../yetiCamp/layout'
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
export function coatRadius(index: number) {
  return coatReach[index] + .025 // half of the five centimetres between coats
}

function walker(one: Resident) {
  return {
    one, radius: coatRadius(one.index),
    time: NaN, settled: 1, legs: one.member.legs, pace: walkSpeed(one),
    x: 0, z: 0, oldX: 0, oldZ: 0, hx: 1, hz: 0, rawX: 0, rawZ: 0, vx: 0, vz: 0,
    steerX: 0, steerZ: 0, stalled: 0, retreat: 0,
    track: [] as { x: number; z: number }[],
    prints: one.pose.feet.map(() => ({ x: 0, z: 0, swing: false, catchUp: 0, rawX: 0, rawZ: 0 })),
  }
}
type Walker = ReturnType<typeof walker>
type Disc = Pick<Walker, 'x' | 'z' | 'oldX' | 'oldZ' | 'radius'>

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
function move(w: Walker, others: Disc[], dt: number, back?: { x: number; z: number }) {
  const continuous = dt >= 0
  const step = dt * Math.min(w.pace, Math.hypot(w.vx, w.vz) + .46)
  // Several neighbours in the same file can all request the same
  // sidestep. Limit the combined request to one stride, and aim back
  // at the route when the walker is already farther away than that.
  const stride = w.one.member.spec.scale * w.one.member.spec.species.walk.stride
  const lead = Math.max(0, stride - Math.hypot(w.rawX - w.x, w.rawZ - w.z))
  const weight = Math.min(1, lead / Math.max(.001, Math.hypot(w.steerX, w.steerZ)))
  let x = back?.x ?? w.rawX + weight * w.steerX, z = back?.z ?? w.rawZ + weight * w.steerZ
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

// In the last stretch of the evening walk the deeper seats have priority.
// A late join or a car can put a follower in front of the file. If the
// leader stalls, retrace the follower's own last few prints, then try again.
// The ordinary step limit and separating planes apply on the way back too.
function yieldTrack(w: Walker, family: Walker[], dt: number) {
  const { member, plan, group, trip } = w.one
  const { phase, cycle, stops } = plan.groups[group]
  const last = member.legs.at(-1)
  const clock = ((w.time + phase) % cycle + cycle) % cycle
  if (dt < 0 || trip || !last || last.to !== stops.length - 1 || clock < last.start - 35) {
    w.track.length = w.retreat = 0
    return
  }
  const tail = w.track.at(-1)
  if (!w.retreat && (!tail || Math.hypot(w.x - tail.x, w.z - tail.z) >= .25)) {
    w.track.push({ x: w.x, z: w.z })
    if (w.track.length > 14) w.track.shift()
  }
  if (!w.retreat && w.track.length > 1 && family.some(b => b.stalled > 2 &&
    (b.one.member.legs.at(-1)?.start ?? Infinity) < last.start &&
    Math.hypot(b.x - w.x, b.z - w.z) < b.radius + w.radius + .3)) {
    w.retreat = 5
  }
  if (w.retreat) {
    w.retreat = Math.max(0, w.retreat - dt)
    while (w.track.length) {
      const p = w.track.at(-1)!
      if (Math.hypot(w.x - p.x, w.z - p.z) > .03) {
        w.steerX = w.steerZ = 0
        return p
      }
      w.track.pop()
    }
    return w
  }
}

// A late forager can be fenced out of its waiting place by the ones
// already there. Part the file along the missing walker's line of travel.
// Keep a stable line while the walker makes progress. If it stalls again,
// the waiting group may have changed shape or the walk home may have begun.
function openLane(w: Walker, walkers: Walker[]) {
  const dx = w.rawX - w.x, dz = w.rawZ - w.z, length = Math.hypot(dx, dz)
  const ux = dx / length, uz = dz / length
  const aside = walkers.map(b => {
    if (b === w || !b.one.member.legs.length || b.one.trip) return
    const x = b.x - w.x, z = b.z - w.z
    const along = x * ux + z * uz, side = z * ux - x * uz
    const width = w.radius + b.radius + .08
    if (along < 0 || along > length + width || Math.abs(side) > 2 * width) return
    const shift = (side < 0 ? -1 : 1) * Math.max(0, width - Math.abs(side) / 2)
    return { x: b.x - shift * uz, z: b.z + shift * ux }
  })
  return { leader: w, aside, opened: w.time }
}

export function yetiCrowd(family: readonly Resident[], site?: YetiGathering) {
  const hearth = site?.hearth
  // Only foragers outside camp can request or give way. A delayed walker
  // may still be at the gathering stop when its planned position is inside.
  const outside = (x: number, z: number) => hearth && Math.hypot(x - hearth.x, z - hearth.z) > 13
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
  let lane: ReturnType<typeof openLane> | undefined
  let frame = NaN, previous = NaN
  return (one: Resident, shown: number) => {
    if (shown !== frame) {
      previous = shown > frame && shown - frame < .6 ? frame : NaN
      frame = shown
      if (lane) {
        const b = lane.leader
        if (b.time !== previous || b.one.trip || !outside(b.x, b.z) ||
          (b.stalled > 2 && previous - lane.opened > 2) ||
          Math.hypot(b.x - b.rawX, b.z - b.rawZ) < .4) lane = undefined
      }
      if (!lane && Number.isFinite(previous)) {
        const late = walkers.find(b => b.stalled > 2 && !b.one.trip &&
          Math.hypot(b.x - b.rawX, b.z - b.rawZ) > 2 && outside(b.x, b.z))
        if (late) lane = openLane(late, walkers)
      }
      for (const w of walkers) { w.oldX = w.x; w.oldZ = w.z }
    }
    const w = walkers[one.index], p = one.pose
    const dt = w.time === previous || w.time === shown ? shown - w.time : -1
    if (w.legs !== one.member.legs) { w.legs = one.member.legs; w.pace = walkSpeed(one) }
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
    w.vx = dt > 0 ? (x - w.rawX) / dt : 0
    w.vz = dt > 0 ? (z - w.rawZ) / dt : 0
    w.time = shown; w.rawX = x; w.rawZ = z
    w.steerX = w.steerZ = 0
    others.length = 0
    for (const obstacle of fixed) others.push(obstacle)
    for (const b of walkers) {
      if (b === w || (b.time !== shown && b.time !== previous)) continue
      // The spare tracks are synchronised. Steering on top of that arc
      // sends the outside walker into the screen. Still clamp every pair.
      if (dt > 0 && !one.yielding) steer(w, b, shown - b.time)
      others.push(b)
    }
    // A stationary neighbor has no prints to retrace. Step to the side,
    // even when the blocked walker's timetable has already moved on.
    const aside = lane && !p.moving && !one.trip && !one.yielding && outside(x, z)
      ? lane.aside[one.index] : undefined
    const back = yieldTrack(w, walkers, dt) ?? aside
    move(w, others, dt, back)
    w.stalled = dt > 0 && !back && Math.hypot(w.x - w.rawX, w.z - w.rawZ) > .3 &&
      Math.hypot(w.x - w.oldX, w.z - w.oldZ) < .08 * dt ? w.stalled + dt : 0
    plant(w, dt)
  }
}
