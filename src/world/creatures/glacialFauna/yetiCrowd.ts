import { settlePose } from '../pose'
import type { Resident } from './residents'
import { YETI_FAMILY, YETI_RIDER } from './yetiSpecies'

function walker(one: Resident) {
  const { species, scale } = one.member.spec
  return {
    one, radius: species.radius * scale,
    x: 0, z: 0, hx: 1, hz: 0, rawX: 0, rawZ: 0, vx: 0, vz: 0,
    steerX: 0, steerZ: 0,
    prints: one.pose.feet.map(() => ({ x: 0, z: 0, swing: false })),
  }
}
type Walker = ReturnType<typeof walker>
type Disc = Pick<Walker, 'x' | 'z' | 'radius'>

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
function plant(w: Walker, continuous: boolean) {
  const { one } = w, { pose, member, ground } = one
  const dx = w.x - pose.x, dz = w.z - pose.z
  pose.x = w.x; pose.z = w.z
  for (let i = 0; i < pose.feet.length; i++) {
    const foot = pose.feet[i], print = w.prints[i]
    if (!continuous || (foot.stance && print.swing)) {
      print.x = dx; print.z = dz
    }
    print.swing = !foot.stance
    const t = foot.swing * foot.swing * (3 - 2 * foot.swing)
    foot.x += print.x + (dx - print.x) * t
    foot.z += print.z + (dz - print.z) * t
    foot.y = ground(foot.x, foot.z) + foot.lift
  }
  if (continuous) {
    const angle = Math.atan2(w.hx * pose.hz - w.hz * pose.hx, w.hx * pose.hx + w.hz * pose.hz)
    if (Math.abs(angle) > .09) {
      const turn = Math.sign(angle) * .09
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
  const baby = { x: 0, z: 0, radius: YETI_RIDER.scale * YETI_RIDER.species.radius }
  const order = walkers.slice()
  const discs: Disc[] = []
  let last = NaN
  return (shown: number) => {
    const dt = shown - last, continuous = dt >= 0 && dt < .6
    last = shown
    for (const w of walkers) {
      const p = w.one.pose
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
      discs.push(baby)
    }
    order.sort((a, b) => Number(a.one.pose.moving) - Number(b.one.pose.moving) ||
      Number(!!a.one.trip) - Number(!!b.one.trip) || a.one.index - b.one.index)
    discs.push(...order)
    for (let i = discs.length - order.length; i < discs.length; i++) {
      const w = discs[i] as Walker
      let x = w.rawX + w.steerX, z = w.rawZ + w.steerZ
      if (continuous) {
        // Limit the change of course, even when a detour ends on a bend.
        const dx = x - w.x, dz = z - w.z
        const step = dt * Math.min(.94, Math.hypot(w.vx, w.vz) + .46)
        const fraction = Math.min(1, step / (Math.hypot(dx, dz) || 1))
        x = w.x + dx * fraction; z = w.z + dz * fraction
      }
      // Earlier walkers have committed. Later ones still own their previous
      // position, so every walker can always yield by staying put.
      const count = continuous ? discs.length : i
      for (let pass = 0; ; pass++) {
        let clear = true
        for (let j = 0; j < count; j++) {
          if (i === j) continue
          const b = discs[j], reach = w.radius + b.radius
          const dx = x - b.x, dz = z - b.z
          if (dx * dx + dz * dz >= reach * reach) continue
          clear = false
          const d = Math.hypot(dx, dz)
          const push = reach + .00001 - d
          x += d ? push * dx / d : push
          z += d ? push * dz / d : 0
        }
        if (clear) break
        if (pass === 7) {
          if (continuous && !discs.includes(baby)) { x = w.x; z = w.z; break }
          // Joining in a crowd has no previous frame. Move along a free ray.
          x = w.rawX; z = w.rawZ
          for (let j = 0; j < count; j++) if (i !== j) x = Math.max(x, discs[j].x + discs[j].radius + w.radius + .00001)
          break
        }
      }
      w.x = x; w.z = z
      plant(w, continuous)
    }
  }
}
