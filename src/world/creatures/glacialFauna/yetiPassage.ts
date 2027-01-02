import { DRUM } from '../../yetiCamp/drumSite'
import { wrapDelta } from '../../../../shared/wrap'
import type { WorldPerson } from '../../people'
import { LEVIATHAN_ENVELOPE } from '../../architecture/grammar'
import { chassisGap } from '../../terrain/sceneryContact'
import { legOn, type CreatureGroup, type CreatureMember, type CreaturePath } from '../plan'
import { pathSeat, settlePose, walkPose } from '../pose'
import type { ShieldBounce } from '../shield'
import { coatRadius } from './yetiCrowd'
import type { Resident } from './residents'
import type { YetiGathering } from './yetiLife'

// Across and along the approach, in metres. Alternate small and large
// shoulders, leaving the carrier a clear patch to lower the baby onto.
// The last two coordinates are the same walker's place beside a vehicle.
const places: readonly [number, number, number?, number?][] = [
  [1.12, -4.12, 3.46, -4.23],
  [DRUM.seatX, DRUM.seatZ, -4.84, -2.57],
  [-3.47, -0.52],
  [-1.12, -4, -3.46, -4.32],
  [3.77, -0.58],
  [3.15, -3.18, 4.94, -2.65],
  [4.48, 2.21],
  [-4.64, 1.64],
  [2.23, 3.44, 3.43, 5.14],
  [-2.65, 3.85, -3.45, 4.34],
]

export function seatFamily(site: YetiGathering, ground: (x: number, z: number) => number) {
  const { hearth: h, approach: a } = site
  site.seats.forEach((seat, i) => {
    const [u, v] = places[i]
    const dx = u * a.z + v * a.x, dz = v * a.z - u * a.x, d = Math.hypot(dx, dz)
    seat.x = h.x + dx; seat.z = h.z + dz
    seat.y = ground(seat.x, seat.z)
    seat.hx = -dx / d; seat.hz = -dz / d
    if (i === DRUM.player) {
      const heading = Math.atan2(a.x, a.z) + DRUM.yaw
      seat.hx = Math.sin(heading); seat.hz = Math.cos(heading)
    }
  })
}

/** The rear pair step out from the mouth. Their neighbours give them space,
 * and the front pair widen the way past the fire. Everyone faces the fire
 * throughout and retraces the same footprints when the driver is clear. */
function step(site: YetiGathering, member: CreatureMember, index: number) {
  const { approach: a, hearth: h } = site, seat = site.seats[index]
  const dx = seat.x - h.x, dz = seat.z - h.z
  const [across, along, u, v] = places[index]
  if (u === undefined || v === undefined) return
  const side = Math.sign(across)
  const x = u * a.z + v * a.x - dx, z = v * a.z - u * a.x - dz
  const length = Math.hypot(x, z), n = 1 + Math.ceil(length / .05)
  const path: CreaturePath = { n, length, ds: length / (n - 1), x: new Float64Array(n), z: new Float64Array(n),
    hx: new Float64Array(n), hz: new Float64Array(n), u: new Float64Array(n) }
  for (let i = 0; i < n; i++) {
    const t = i / (n - 1), px = dx + t * x, pz = dz + t * z, r = Math.hypot(px, pz)
    path.x[i] = h.x + px; path.z[i] = h.z + pz
    path.hx[i] = index === DRUM.player ? seat.hx : -px / r
    path.hz[i] = index === DRUM.player ? seat.hz : -pz / r
  }
  const { species, scale } = member.spec
  const leg = legOn(path, species.walk, scale, species.walk.speed * scale, 0)
  const spare = { ...seat }
  pathSeat(path, true, spare)
  return { leg, seat, spare, index, rear: along < 0, time: 0, duration: leg.pre + leg.move + leg.post,
    side, near: false, atSeat: false, arrived: false, until: 0, deadline: 0, detour: 0 }
}

/** The normal and outside places belong to the same family index for the
 * whole round. Reserve both while someone greets a driver or steps away.
 * Apply this to the trip grid after planning the round, so local trips and
 * room proposals (including replays) all reject the same unsafe stops. */
export function reserveSeats(site: YetiGathering, group: CreatureGroup) {
  const grid = group.grid
  if (!grid) return
  const slots = group.members.map((member, i) => {
    const seat = site.seats[i], spare = step(site, member, i)?.spare
    return { seat, spare, radius: coatRadius(i) }
  })
  const even = grid.even
  grid.even = (path, half) => {
    if (even && !even(path, half)) return false
    // sideTrip supplies the half-width of the footprint (0.3 body radii).
    // A return leg ends exactly at its owner's original seat.
    const last = path.n - 1, x = path.x[last], z = path.z[last]
    const home = slots.find(({ seat }) => Math.hypot(path.x[0] - seat.x, path.z[0] - seat.z) < .001)
    for (const slot of slots) {
      const { seat, spare, radius } = slot
      const d = Math.hypot(x - seat.x, z - seat.z)
      if (!home && d < .001) continue
      const reach = radius + (home?.radius ?? half / .3)
      if (d < reach || (spare && Math.hypot(x - spare.x, z - spare.z) < reach)) return false
    }
    return true
  }
}

// Bend the last few metres towards the spare seat. Use each footprint's
// own position so that a planted foot stays still. At the seat the whole
// stance turns as one to face the hearth. The dawn walk retraces it.
type Step = NonNullable<ReturnType<typeof step>>
function bend(p: Step, point: { x: number; z: number; hx: number; hz: number }) {
  const { seat, spare } = p
  const x = point.x - seat.x, z = point.z - seat.z
  const d = Math.hypot(x, z)
  if (d >= 4.5) return
  // The drummer already walks outside the hoop. Start turning back sooner
  // on the parked route to leave the festive hut its full sleeve clearance.
  const t = p.index === DRUM.player ? Math.min(1, Math.max(0, (3.3 - d) / 3.2)) : Math.min(1, (4.5 - d) / 4)
  const w = t * t * (3 - 2 * t) * p.detour
  const angle = w * Math.atan2(seat.hx * spare.hz - seat.hz * spare.hx, seat.hx * spare.hx + seat.hz * spare.hz)
  const c = Math.cos(angle), s = Math.sin(angle)
  point.x = seat.x + (spare.x - seat.x) * w + c * x - s * z
  point.z = seat.z + (spare.z - seat.z) * w + s * x + c * z
  const hx = point.hx
  point.hx = c * hx - s * point.hz
  point.hz = s * hx + c * point.hz
}

// The evening file and its reverse at dawn use the same samples. Check the
// outside track even in an empty camp, before choosing a route or start time.
export function outsideTrack(site: YetiGathering, member: CreatureMember, index: number) {
  const p = step(site, member, index)
  if (!p?.rear) return
  p.detour = 1
  const { hearth: h, approach: a } = site
  const radius = member.spec.species.radius * member.spec.scale
  const point = { x: 0, z: 0, hx: 0, hz: 0 }
  return (path: CreaturePath) => {
    const track = { x: path.x.slice(), z: path.z.slice() }
    for (let i = 0; i < path.n; i++) {
      point.x = path.x[i]
      point.z = path.z[i]
      bend(p, point)
      const u = point.x - h.x, v = point.z - h.z
      // Allow for the widest truck at the lip of the mouth, its tyre
      // shoulders and the space between samples, even on fallback paths.
      const across = Math.abs(u*a.z - v*a.x) - LEVIATHAN_ENVELOPE.width/2
      const forward = u*a.x + v*a.z
      const along = Math.max(forward + MOUTH, -BACK - forward) - LEVIATHAN_ENVELOPE.length/2
      if (Math.hypot(Math.max(0, across), Math.max(0, along)) < radius + TYRES + path.ds) return
      if (point.x === path.x[i] && point.z === path.z[i]) continue
      // The two rear rows spread into the gap between the arch and
      // the sleds. Limit that excursion to the bent segment only.
      const distance = Math.hypot(u, v)
      if (distance < 1.6 + radius + path.ds || distance > 5.85) return
      track.x[i] = point.x
      track.z[i] = point.z
    }
    return track
  }
}

function bendPose(p: Step, one: Resident) {
  const { pose, ground } = one
  bend(p, pose)
  for (const foot of pose.feet) {
    bend(p, foot)
    foot.y = ground(foot.x, foot.z) + foot.lift
  }
  settlePose(one.member, ground, pose)
}

const MOUTH = 4, BACK = 8.6, TYRES = .4

// Recheck before a walker overtakes a braked car. In a tenth of a second
// the braked buggy gives way 13 cm at 1.8 m/s while the walker covers
// 9.5 cm. Even rolling freely it uses less than half the tyre margin.
export const CAMP_COOLDOWN = .1
export function cushionCampBounce(bounce: ShieldBounce, touching: readonly WorldPerson[]) {
  if (bounce.comical) return
  for (const car of touching) {
    if (car.id !== bounce.vehicleId || !car.chassis) continue
    const speed = 1.8
    bounce.vx = bounce.hitX * speed
    bounce.vz = bounce.hitZ * speed
    bounce.vy = car.vy ?? 0
    return
  }
}

// Only the seats at the mouth have a second place to sit around a parked car.
function inMouth(across: number, along: number, height: number) {
  return Math.abs(across) < 2.5 && along >= -BACK && along <= -MOUTH && Math.abs(height) <= 4
}

// The vehicle circle reaches sideways as far as the bumper reaches forwards.
// In the aisle that makes both rows bounce a car with open ground on either side.
// Probe the hull in the vehicle's tile at the height where it meets the walker.
const probe = { x: 0, y: 0, z: 0 }
export function campContact(car: WorldPerson, pose: { x: number; y: number; z: number }, radius: number,
  height: number, site: YetiGathering, size: number, crossingMouth = false) {
  if (!car.chassis) return true
  const dx = size > 0 ? wrapDelta(car.x, pose.x, size) : pose.x - car.x
  const dz = size > 0 ? wrapDelta(car.z, pose.z, size) : pose.z - car.z
  if (dx * dx + dz * dz > (radius + 8) ** 2) return false
  // A driver who stops after the pair committed to the inside route
  // still meets their fields until they have walked clear.
  if (!crossingMouth && (car.vx ?? 0) ** 2 + (car.vz ?? 0) ** 2 < .01) {
    const { hearth: h, approach: a } = site
    const x = wrapDelta(h.x, car.x, size), z = wrapDelta(h.z, car.z, size)
    if (inMouth(x * a.z - z * a.x, x * a.x + z * a.z, car.y - h.y)) return false
  }
  probe.x = car.x + dx
  probe.z = car.z + dz
  // A lifted chassis can clear a child's hips but still hit its head.
  probe.y = Math.max(pose.y, Math.min(pose.y + height, car.y))
  // The outer shoulders of the Behemoth's tyres extend .39 m past its hull.
  return chassisGap(car.chassis, probe) < radius + TYRES
}

export const SEAT_RISE = 1.6

export function campPassage(site: YetiGathering, family: readonly Resident[], size: number) {
  const paths = family.map(one => step(site, one.member, one.index))
  // Each side of the mouth has two seats. A walker on the outside route
  // crosses the other seat, so the pair must use the same route all the
  // way through the turn. The other side has its own arrival time.
  const partners = paths.map(p => p?.rear
    ? paths.find(q => q?.rear && q !== p && q.side === p.side)
    : undefined)
  const { approach: a, hearth: h } = site
  const delta = (from: number, to: number) => size > 0 ? wrapDelta(from, to, size) : to - from
  let open = false, occupied = false, atCamp = false, dt = 0
  return {
    watch(vehicles: readonly WorldPerson[], elapsed: number) {
      dt = Math.min(.1, Math.max(0, elapsed))
      // Once asked, stay clear even if the driver stops midway. A second
      // car still waiting inside must be able to follow the first.
      const held = open && atCamp
      if (!atCamp) for (const p of paths) if (p && !p.rear) p.time = 0
      open = occupied = false
      atCamp = false
      for (const car of vehicles) {
        const x = delta(h.x, car.x), z = delta(h.z, car.z)
        const u = x * a.z - z * a.x, v = x * a.x + z * a.z
        if (Math.abs(car.y - h.y) > 4 || v < -BACK || u < -6.6 || u > 4) continue
        // A long chassis parked nose in already occupies the rear seats.
        // Settle beside it until the driver asks for the rest of the aisle.
        if (inMouth(u, v, car.y - h.y)) occupied = true
        const pullingOut = car.driving || (car.vx ?? 0) * a.x + (car.vz ?? 0) * a.z >= .3
        if ((held && v < 7) || (v <= -2 && pullingOut)) open = true
      }
      // A car following them in can still have the outside route while
      // the file is walking. Never switch after the first turn begins.
      const divert = (occupied || open) && !paths.some(p => p?.rear && p.atSeat)
      for (let i = 0; i < paths.length; i++) {
        const p = paths[i], partner = partners[i]
        if (!p || !partner) continue
        if (p.near && (divert || p.detour > 0)) p.detour = Math.min(1, p.detour + dt / 2)
        // Snapshot both clocks before either walker advances. The first
        // to leave closes the crossing until the next shared stop.
        p.deadline = p.arrived && partner.arrived ? Math.min(p.until, partner.until) - dt : 0
      }
      for (const p of paths) if (p?.rear) p.until = 0
    },
    approach(one: Resident, byFire: boolean, frozen: boolean) {
      const p = paths[one.index]
      if (!p?.rear) return
      const { pose } = one
      const distance = Math.hypot(pose.x - p.seat.x, pose.z - p.seat.z)
      one.crossingMouth = false
      if (distance > 5) {
        if (!frozen) { p.near = p.atSeat = p.arrived = false; p.detour = p.time = 0 }
        return
      }
      // Decide before the first footprint bends. A late driver gets the
      // ordinary sidestep from both walkers once both have come to rest.
      if (!frozen && !p.near) {
        const partner = partners[one.index]
        p.detour = partner?.near ? partner.detour : occupied || open ? 1 : 0
        p.near = true
      }
      if (byFire && !frozen) p.atSeat = true
      one.crossingMouth = p.detour < 1
      if (!p.detour) return
      atCamp = true
      if (byFire && !pose.moving) return
      bendPose(p, one)
    },
    yieldSeat(one: Resident, frozen: boolean) {
      const p = paths[one.index]
      if (!p) return false
      atCamp = true
      const { pose, member, ground } = one
      const partner = partners[one.index]
      // Both use the slower walker's clock. Otherwise one could still
      // step back inside when the other has to leave from the outside.
      const duration = Math.max(p.duration, partner?.duration ?? 0)
      const total = SEAT_RISE + duration
      if (!frozen) {
        // A stopped evening (including joining the room) starts at the
        // destination. Never start the sidestep inside a parked chassis.
        if (p.detour && !p.arrived) p.time = total + SEAT_RISE
        // The tenth of a second between the walk and the turn is not a
        // stop. Hold the first arrival on its chosen side until both turn.
        p.until = pose.until
        if (pose.until > .2) p.arrived = true
        // Start a sidestep only if there is time to retrace it. If already
        // outside when dawn comes, start the walk from that place instead.
        const late = Math.max(0, (partner ? p.deadline : pose.until) - .2)
        const stay = p.rear && p.time >= total && (occupied || open || p.time > late || p.detour < 1)
        const outside = stay || (occupied && p.rear)
        const target = open && late > 0 ? total : outside ? total + SEAT_RISE : 0
        p.time = Math.min(stay ? Infinity : late, p.time + Math.max(-dt, Math.min(dt, target - p.time)))
        if (p.time < total) p.detour = 0
        else if (!p.detour) p.detour = 1
      }
      if (!p.time) return open
      if (p.time < SEAT_RISE) {
        pose[one.activity] *= 1 - p.time / SEAT_RISE
        one.seatUntil = pose.until
        pose.until = Math.min(pose.until, SEAT_RISE - p.time)
      } else if (p.time >= total) {
        const sit = Math.min(1, (p.time - total) / SEAT_RISE)
        pose.look = pose.graze = pose.drink = 0
        pose.rest = Math.min(sit, pose.rest)
        // Preserve the actual heading in the pause either side of a turn.
        bendPose(p, one)
        // A standing host leaves the song. A seated one keeps the same part
        // at the new position, without changing the planned way home.
        if (p.detour === 1 && pose.rest > 0) {
          p.spare.y = pose.y
          one.spareSeat = p.spare
        }
      } else {
        pose.look = pose.graze = pose.drink = pose.rest = 0
        walkPose(member, p.leg, (p.time - SEAT_RISE) * p.duration / duration, p.seat, ground, pose)
        settlePose(member, ground, pose)
      }
      return true
    },
  }
}
