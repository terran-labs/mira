import { wrapDelta } from '../../../../shared/wrap'
import type { WorldPerson } from '../../people'
import { legOn, type CreatureMember, type CreaturePath } from '../plan'
import { settlePose, walkPose } from '../pose'
import type { Resident } from './residents'
import type { YetiGathering } from './yetiLife'

/** The rear pair step out from the mouth. Their neighbours give them space,
 * and the front pair widen the way past the fire. Everyone faces the fire
 * throughout and retraces the same footprints when the driver is clear. */
function step(site: YetiGathering, member: CreatureMember, index: number) {
  const { approach: a, hearth: h } = site, seat = site.seats[index]
  const dx = seat.x - h.x, dz = seat.z - h.z
  const across = dx * a.z - dz * a.x, along = dx * a.x + dz * a.z
  if (Math.abs(across) > 3) return
  const side = Math.sign(across)
  const [u, v] = along > 0 ? [3.55, 2.72] : Math.abs(across) < 2 ? [3.48, -3.26] : [4.34, -1.99]
  const x = side * u * a.z + v * a.x - dx, z = v * a.z - side * u * a.x - dz
  const length = Math.hypot(x, z), n = 1 + Math.ceil(length / .05)
  const path: CreaturePath = { n, length, ds: length / (n - 1), x: new Float64Array(n), z: new Float64Array(n),
    hx: new Float64Array(n), hz: new Float64Array(n), u: new Float64Array(n) }
  for (let i = 0; i < n; i++) {
    const t = i / (n - 1), px = dx + t * x, pz = dz + t * z, r = Math.hypot(px, pz)
    path.x[i] = h.x + px; path.z[i] = h.z + pz
    path.hx[i] = -px / r; path.hz[i] = -pz / r
  }
  const { species, scale } = member.spec
  const leg = legOn(path, species.walk, scale, species.walk.speed * scale, 0)
  return { leg, seat, time: 0, duration: leg.pre + leg.move + leg.post }
}

const RISE = 1.6

export function campPassage(site: YetiGathering, family: readonly Resident[], size: number) {
  const paths = family.map(one => step(site, one.member, one.index))
  const { approach: a, hearth: h } = site
  const delta = (from: number, to: number) => size > 0 ? wrapDelta(from, to, size) : to - from
  let open = false, dt = 0
  return {
    watch(vehicles: readonly WorldPerson[], elapsed: number) {
      dt = Math.min(.1, Math.max(0, elapsed))
      // Once asked, stay clear even if the driver stops midway. A second
      // car still waiting inside must be able to follow the first.
      open = vehicles.some(car => {
        const x = delta(h.x, car.x), z = delta(h.z, car.z)
        const u = x * a.z - z * a.x, v = x * a.x + z * a.z
        if (Math.abs(car.y - h.y) > 4 || v < -8.6 || u < -6.6 || u > 4) return false
        if (open) return v < 7
        if (v > -2) return false
        return car.driving || (car.vx ?? 0) * a.x + (car.vz ?? 0) * a.z >= .3
      })
    },
    yieldSeat(one: Resident, frozen: boolean) {
      const p = paths[one.index]
      if (!p) return false
      const { pose, member, ground } = one
      const total = RISE + p.duration
      if (!frozen) {
        // Leave enough time to get back before the scheduled walk at dawn.
        const room = pose.until - .2
        p.time = Math.max(0, Math.min(total, room, p.time + (open && room > p.time ? dt : -dt)))
      }
      if (!p.time) return open
      if (p.time < RISE) {
        pose[one.activity] *= 1 - p.time / RISE
        pose.until = Math.min(pose.until, RISE - p.time)
      } else {
        pose.look = pose.graze = pose.drink = pose.rest = 0
        walkPose(member, p.leg, p.time - RISE, p.seat, ground, pose)
        settlePose(member, ground, pose)
        pose.moving = p.time < total
      }
      return true
    },
  }
}
