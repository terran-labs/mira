import { wrapDelta } from '../../../../shared/wrap'
import type { WorldPerson } from '../../people'
import { chassisGap } from '../../terrain/sceneryContact'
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
  return { leg, seat, rear: along < 0, time: 0, duration: leg.pre + leg.move + leg.post }
}

// Only the seats at the mouth have a second place to sit around a parked car.
function inMouth(across: number, along: number, height: number) {
  return Math.abs(across) < 2.5 && along >= -8.6 && along <= -4 && Math.abs(height) <= 4
}

// The vehicle circle reaches sideways as far as the bumper reaches forwards.
// In the aisle that makes both rows bounce a car with open ground on either side.
// Probe the hull in the vehicle's tile at the height where it meets the walker.
const probe = { x: 0, y: 0, z: 0 }
export function campContact(car: WorldPerson, pose: { x: number; y: number; z: number }, radius: number,
  height: number, site: YetiGathering, size: number) {
  if (!car.chassis) return true
  const dx = size > 0 ? wrapDelta(car.x, pose.x, size) : pose.x - car.x
  const dz = size > 0 ? wrapDelta(car.z, pose.z, size) : pose.z - car.z
  if (dx * dx + dz * dz > (radius + 8) ** 2) return false
  if ((car.vx ?? 0) ** 2 + (car.vz ?? 0) ** 2 < .01) {
    const { hearth: h, approach: a } = site
    const x = wrapDelta(h.x, car.x, size), z = wrapDelta(h.z, car.z, size)
    if (inMouth(x * a.z - z * a.x, x * a.x + z * a.z, car.y - h.y)) return false
  }
  probe.x = car.x + dx
  probe.z = car.z + dz
  // A lifted chassis can clear a child's hips but still hit its head.
  probe.y = Math.max(pose.y, Math.min(pose.y + height, car.y))
  // The outer shoulders of the Behemoth's tyres extend .39 m past its hull.
  return chassisGap(car.chassis, probe) < radius + .4
}

const RISE = 1.6

export function campPassage(site: YetiGathering, family: readonly Resident[], size: number) {
  const paths = family.map(one => step(site, one.member, one.index))
  const { approach: a, hearth: h } = site
  const delta = (from: number, to: number) => size > 0 ? wrapDelta(from, to, size) : to - from
  let open = false, occupied = false, atCamp = false, dt = 0
  return {
    watch(vehicles: readonly WorldPerson[], elapsed: number) {
      dt = Math.min(.1, Math.max(0, elapsed))
      // Once asked, stay clear even if the driver stops midway. A second
      // car still waiting inside must be able to follow the first.
      const held = open && atCamp
      open = occupied = false
      if (!atCamp) for (const p of paths) if (p) p.time = 0
      atCamp = false
      for (const car of vehicles) {
        const x = delta(h.x, car.x), z = delta(h.z, car.z)
        const u = x * a.z - z * a.x, v = x * a.x + z * a.z
        if (Math.abs(car.y - h.y) > 4 || v < -8.6 || u < -6.6 || u > 4) continue
        // A long chassis parked nose in already occupies the rear seats.
        // Settle beside it until the driver asks for the rest of the aisle.
        if (inMouth(u, v, car.y - h.y)) occupied = true
        const pullingOut = car.driving || (car.vx ?? 0) * a.x + (car.vz ?? 0) * a.z >= .3
        if ((held && v < 7) || (v <= -2 && pullingOut)) open = true
      }
    },
    yieldSeat(one: Resident, frozen: boolean) {
      const p = paths[one.index]
      if (!p) return false
      atCamp = true
      const { pose, member, ground } = one
      const total = RISE + p.duration
      const target = open ? total : occupied && p.rear ? total + RISE : 0
      if (!frozen) {
        // Leave enough time to get back before the scheduled walk at dawn.
        const room = pose.until - .2
        p.time = Math.max(0, Math.min(room, p.time + Math.max(-dt, Math.min(dt, target - p.time))))
      }
      if (!p.time) return open
      if (p.time < RISE) {
        pose[one.activity] *= 1 - p.time / RISE
        pose.until = Math.min(pose.until, RISE - p.time)
      } else {
        pose.look = pose.graze = pose.drink = pose.rest = 0
        walkPose(member, p.leg, Math.min(p.time, total) - RISE, p.seat, ground, pose)
        settlePose(member, ground, pose)
        pose.moving = p.time < total
        if (p.time > total) pose.rest = Math.min(1, (p.time - total) / RISE)
      }
      return true
    },
  }
}
