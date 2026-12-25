import { settlePose } from '../pose'
import type { Resident } from './residents'
import { YETI_FAMILY, YETI_RIDER } from './yetiSpecies'

function walkSpeed({ member }: Resident) {
  let speed = 0
  for (const leg of member.legs) if (!leg.still) speed = Math.max(speed, leg.speed)
  return speed || member.spec.species.walk.speed * member.spec.scale
}

function walker(one: Resident) {
  const { species, scale } = one.member.spec
  return {
    one, radius: species.radius * scale,
    legs: one.member.legs, pace: walkSpeed(one),
    x: 0, z: 0, oldX: 0, oldZ: 0, hx: 1, hz: 0, rawX: 0, rawZ: 0, vx: 0, vz: 0,
    steerX: 0, steerZ: 0,
    prints: one.pose.feet.map(() => ({ x: 0, z: 0, swing: false })),
  }
}
type Walker = ReturnType<typeof walker>
type Disc = Pick<Walker, 'x' | 'z' | 'oldX' | 'oldZ' | 'radius'>

/** Predict the nearest pass on the two intended tracks. The family uses a
 * single unwrapped map. Choose opposite sides of the relative track, splitting
 * the extra distance in proportion to speed so a sitter keeps both feet down. */
function steer(a: Walker, b: Walker) {
  const x = a.rawX - b.rawX, z = a.rawZ - b.rawZ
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
  b.steerX += vz * shift * (1 - share)
  b.steerZ -= vx * shift * (1 - share)
}

/** Keep a planted print fixed. Blend the detour into each airborne foot
 * independently, leaving the original stride, lift and turn timing intact. */
function plant(w: Walker, dt: number) {
  const { one } = w, { pose, member, ground } = one
  const dx = w.x - pose.x, dz = w.z - pose.z
  pose.x = w.x; pose.z = w.z
  for (let i = 0; i < pose.feet.length; i++) {
    const foot = pose.feet[i], print = w.prints[i]
    if (dt < 0 || (foot.stance && print.swing)) {
      print.x = dx; print.z = dz
    }
    print.swing = !foot.stance
    const t = foot.swing * foot.swing * (3 - 2 * foot.swing)
    foot.x += print.x + (dx - print.x) * t
    foot.z += print.z + (dz - print.z) * t
    foot.y = ground(foot.x, foot.z) + foot.lift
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

/** Solve all ten intentions before animation, singing or shields see any of
 * them. During a step, keep the discs on their original sides of the common
 * tangent. Even between frames they cannot exchange places through each other. */
export function yetiCrowd(family: readonly Resident[]) {
  const walkers = family.map(walker)
  const carrier = walkers.find(w => YETI_FAMILY[w.one.index].carries)
  const baby = { x: 0, z: 0, oldX: 0, oldZ: 0, radius: YETI_RIDER.scale * YETI_RIDER.species.radius }
  const order = walkers.slice()
  const discs: Disc[] = []
  let last = NaN
  return (shown: number) => {
    const dt = shown - last, continuous = dt >= 0 && dt < .6
    last = shown
    for (const w of walkers) {
      const p = w.one.pose
      if (w.legs !== w.one.member.legs) { w.legs = w.one.member.legs; w.pace = walkSpeed(w.one) }
      w.oldX = w.x; w.oldZ = w.z
      w.vx = continuous && dt ? (p.x - w.rawX) / dt : 0
      w.vz = continuous && dt ? (p.z - w.rawZ) / dt : 0
      w.rawX = p.x; w.rawZ = p.z
      w.steerX = w.steerZ = 0
    }
    for (let i = 1; i < walkers.length; i++) for (let j = 0; j < i; j++) steer(walkers[i], walkers[j])

    // A child on the snow stands at the carrier's right hand (ride).
    // Reserve its landing spot throughout the transfer.
    discs.length = 0
    if (carrier && !carrier.one.free) {
      const p = carrier.one.pose, scale = carrier.one.member.spec.scale
      baby.x = p.x + (.57 * p.hx - .95 * p.hz) * scale
      baby.z = p.z + (.57 * p.hz + .95 * p.hx) * scale
      baby.oldX = baby.x; baby.oldZ = baby.z
      discs.push(baby)
    }
    order.sort((a, b) => Number(a.one.pose.moving) - Number(b.one.pose.moving) ||
      Number(!!a.one.trip) - Number(!!b.one.trip) || a.one.index - b.one.index)
    const first = discs.length
    discs.push(...order)
    for (let i = 0; i < order.length; i++) {
      const w = order[i]
      const speed = Math.hypot(w.vx, w.vz)
      const step = dt * Math.min(w.pace, speed + .46)
      let x = w.rawX + w.steerX, z = w.rawZ + w.steerZ
      // Earlier walkers have committed. Later ones still own their previous
      // position, so every walker can always yield by staying put.
      const count = continuous ? discs.length : first + i
      for (let pass = 0; ; pass++) {
        if (continuous) {
          const dx = x - w.x, dz = z - w.z, d = Math.hypot(dx, dz)
          if (d > step) { x = w.x + dx * step / d; z = w.z + dz * step / d }
        }
        let clear = true
        for (let j = 0; j < count; j++) {
          const b = discs[j]
          if (b === w) continue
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
        if (clear) break
        if (pass === 7) {
          if (continuous) { x = w.x; z = w.z; break }
          // At a clock seek there is no previous position. Find the first
          // clear spot near the desired centre if wedged between two sitters.
          for (let k = 1; ; k++) {
            const r = .1 * Math.sqrt(k)
            x = w.rawX + r * Math.cos(k * 2.4)
            z = w.rawZ + r * Math.sin(k * 2.4)
            if (discs.slice(0, count).every(b => Math.hypot(x - b.x, z - b.z) > w.radius + b.radius)) break
          }
          break
        }
      }
      w.x = x; w.z = z
      plant(w, continuous ? dt : -1)
    }
  }
}
