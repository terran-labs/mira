import { CREATURE_ASIDE, CREATURE_EVENT_LEAD, CREATURE_PLANS, ESCORT_SECONDS, creatureKey, toQuarters, type CreatureEvent } from '../../../../shared/creatureEvents'
import { nearestImage, wrapCoord } from '../../../../shared/wrap'
import { creatureKept, creatureRoom, creatureRoomEpoch, currentCreatureEvent } from '../events'
import type { WorldPerson } from '../../people'
import { ARES, TUMBLERS, type AresPlan, type Segment } from './plan'

interface Point { x: number; z: number }
export interface Park extends Point { radius: number; anchor: Point }
const { abs, acos, atan2, ceil, cos, hypot, max, min, sin, sqrt } = Math

/** All five tracks, including the climb and the short walk out of the heap. The same
 * lines are used for every arrival, however long a visitor leaves the car there. */
export function roundWay(plan: AresPlan): Point[] {
  const way: Point[] = []
  for (const s of plan.segments) {
    if (s.kind === 'look') continue
    for (let i = 0; i < TUMBLERS; i++) {
      const dx = s.bx[i] - s.ax[i], dz = s.bz[i] - s.az[i]
      const steps = ceil(hypot(dx, dz) / 2)
      for (let k = 0; k < steps; k++) way.push({ x: s.ax[i] + dx * k / steps, z: s.az[i] + dz * k / steps })
    }
  }
  return way
}

/** Use the corners, including the wheels. The radius used for shield contact on a
 * standard Buggy is smaller than the distance to a rear wheel. */
function reach(v: WorldPerson) {
  return max(v.radius ?? v.hull ?? 0, hypot(v.beam ?? 0, v.long ?? 0)) || 2.6
}

/** One obstacle for the whole file. The first tumbler approaching a parked
 * vehicle gives the room its position. A later arrival gets the same point,
 * even if its copy of the car has yet to settle on the other side of the track. */
export function parking(site: AresPlan['site'], size: number, ground: (x: number, z: number) => number) {
  const key = CREATURE_PLANS.aresTumblers
  const slots = Array.from({ length: TUMBLERS }, (_, member) => creatureKey({ plan: key, group: 0, member }))
  const claims: (CreatureEvent | undefined)[] = []
  const stops = new Map<number, Point & { retry: number; seen: number }>()
  const cars: Park[] = []
  let epoch = -1, welcomed = -Infinity
  const arrived = new Set<number>()

  return function update(now: number, vehicles: readonly WorldPerson[], file?: readonly { state: Point }[],
    tracks?: ReadonlyMap<number, Driver & { speed: number; braking: number }>) {
    const room = creatureRoom()
    if (epoch !== creatureRoomEpoch) {
      epoch = creatureRoomEpoch; welcomed = now
      stops.clear(); arrived.clear()
    }
    for (let i = 0; i < slots.length; i++) claims[i] = room && currentCreatureEvent(slots[i], now)
    let n = 0
    for (const v of vehicles) {
      if (!Number.isFinite(v.x + v.y + v.z)) continue
      const x = nearestImage(v.x, site.x, size), z = nearestImage(v.z, site.z, size)
      const radius = max(4.2, reach(v) + 1.6)
      if (hypot(x - site.x, z - site.z) > site.radius + radius + 10 || abs(v.y - ground(x, z)) > radius) continue
      const track = tracks?.get(v.id), speed = track?.speed ?? hypot(v.vx ?? 0, v.vz ?? 0)
      const agreed = room && claims.find(e => e?.who === v.id)
      if (room) arrived.add(v.id)
      let stop = stops.get(v.id)
      const slow = speed < .65
      // Anticipate a braking driver's stopping point while there is time to
      // turn. A car accelerating out of the way leaves the detour in place
      // until the back wheels have cleared it.
      const predict = track && speed < 8 && track.braking > 2 ? speed / (2 * track.braking) : 0
      if (!stop && !slow && !agreed && !predict) continue
      if (!stop) {
        stop = { x: x + (track?.vx ?? 0) * predict, z: z + (track?.vz ?? 0) * predict, retry: -Infinity, seen: now }
        stops.set(v.id, stop)
      }
      if (agreed) {
        stop.x = nearestImage(agreed.x / 4, site.x, size)
        stop.z = nearestImage(agreed.z / 4, site.z, size)
      } else if (room && slow && file && now >= stop.retry && room.speaksFor(v.id)) {
        const start = now + CREATURE_EVENT_LEAD
        let member = -1, best = radius + 16
        for (let i = 0; i < file.length; i++) {
          const p = file[i].state, d = hypot(x - p.x, z - p.z)
          if (d < best && !claims[i] && creatureKept(key, 0, i, v.id, now, start) !== undefined) {
            best = d; member = i
          }
        }
        if (member >= 0) {
          room.send({ plan: key, group: 0, member, who: v.id, kind: CREATURE_ASIDE, start, end: start + 20,
            x: toQuarters(wrapCoord(x, size)), z: toQuarters(wrapCoord(z, size)) })
          stop.retry = start + 2
        }
      }
      const d = hypot(x - stop.x, z - stop.z)
      if (!slow && !predict && d > radius + 2) continue
      if (slow && d > radius * 3) { stop.x = x; stop.z = z }
      stop.seen = now
      // Keep the side chosen on arrival even if the car creeps right through
      // the centre line. The last metre of the margin covers interpolation.
      const follow = slow && d > 1 ? 1 - 1 / d : 0
      const car = cars[n++] ??= { x, z, radius, anchor: stop }
      car.x = stop.x + (x - stop.x) * follow
      car.z = stop.z + (z - stop.z) * follow
      car.anchor = stop; car.radius = radius
    }
    // The welcome can precede the first vehicle state. The record supplies
    // the same nominal Buggy clearance until the actual hull is available.
    if (room && now - welcomed < 1) for (const e of claims) {
      if (!e || arrived.has(e.who)) continue
      const x = nearestImage(e.x / 4, site.x, size), z = nearestImage(e.z / 4, site.z, size)
      cars[n++] = { x, z, radius: 4.2, anchor: { x, z } }
    }
    for (const [id, stop] of stops) if (stop.seen !== now) stops.delete(id)
    cars.length = n
    if (n > 1) mergeParks(cars)
    return cars
  }
}

function mergeParks(out: Park[]) {
  // Close neighbours can leave no passage. Take the outside of the pair in the
  // same order on every client, regardless of which car is local.
  out.sort((a, b) => a.x - b.x || a.z - b.z || a.radius - b.radius)
  for (let i = 0; i < out.length; i++) {
    const a = out[i]
    for (let j = i + 1; j < out.length; j++) {
      const b = out[j], dx = b.x - a.x, dz = b.z - a.z, d = hypot(dx, dz)
      // A gap narrower than a standing tumbler is not a passage either.
      if (d >= a.radius + b.radius + 1.08) continue
      const r = max(a.radius, b.radius, (d + a.radius + b.radius) / 2)
      if (d > 0) { a.x += dx * (r - a.radius) / d; a.z += dz * (r - a.radius) / d }
      a.radius = r; a.anchor = a
      out.splice(j, 1)
      i = -1
      break
    }
  }
}

/** A stop covered by a car moves to its edge. Both legs that meet there use the same stop. */
function outside(x: number, z: number, car: Park): Point {
  const dx = x - car.x, dz = z - car.z, d = hypot(dx, dz)
  if (d >= car.radius) return { x, z }
  if (!d) return { x: x + car.radius, z }
  return { x: car.x + dx * car.radius / d, z: car.z + dz * car.radius / d }
}

/** Replace only the obstructed stretch by its two tangents and the shorter arc
 * between them. Keep the timetable, distributing its travel over the new length. */
export function passParked(p: Point, s: Segment, i: number, cars: readonly Park[]) {
  for (const car of cars) {
    const r = car.radius
    if (abs(p.x - car.x) > 4 * r || abs(p.z - car.z) > 4 * r) continue
    const dx = s.bx[i] - s.ax[i], dz = s.bz[i] - s.az[i], length = hypot(dx, dz)
    if (!length) { Object.assign(p, outside(p.x, p.z, car)); continue }
    const ux = dx / length, uz = dz / length
    const centre = (car.x - s.ax[i]) * ux + (car.z - s.az[i]) * uz
    const nearest = max(0, min(length, centre))
    if (hypot(s.ax[i] + nearest * ux - car.x, s.az[i] + nearest * uz - car.z) >= r) continue
    const lo = max(0, centre - 3 * r), hi = min(length, centre + 3 * r)
    // A last shove, or roundoff at the end of a segment, can be just past the
    // endpoint. It still belongs at the same stop as the following segment.
    const along = min(length, max(0, (p.x - s.ax[i]) * ux + (p.z - s.az[i]) * uz))
    if (along < lo || along > hi || hi <= lo) continue
    const a = outside(s.ax[i] + ux * lo, s.az[i] + uz * lo, car)
    const b = outside(s.ax[i] + ux * hi, s.az[i] + uz * hi, car)
    const ax = a.x - car.x, az = a.z - car.z, bx = b.x - car.x, bz = b.z - car.z
    const cross = ax * bz - az * bx, dot = ax * bx + az * bz
    const alpha = acos(min(1, r / hypot(ax, az))), beta = acos(min(1, r / hypot(bx, bz)))
    // A car creeping across the line must not reverse the arc midway.
    const side = ux * (car.anchor.z - s.az[i]) - uz * (car.anchor.x - s.ax[i]) < -.25 ? -1 : 1
    const sweep = abs(atan2(cross, dot))
    const angle = (side * cross < 0 ? 2 * Math.PI - sweep : sweep) - alpha - beta
    const u = (along - lo) / (hi - lo)
    if (angle <= 0) {
      p.x = a.x + (b.x - a.x) * u; p.z = a.z + (b.z - a.z) * u
      continue
    }
    const first = sqrt(max(0, ax * ax + az * az - r * r)), last = sqrt(max(0, bx * bx + bz * bz - r * r))
    const arc = r * angle, travel = u * (first + arc + last)
    const theta = atan2(az, ax) + side * (alpha + min(arc, max(0, travel - first)) / r)
    const x = car.x + r * cos(theta), z = car.z + r * sin(theta)
    const end = travel < first ? a : b
    const back = travel < first ? 1 - travel / first : travel > first + arc && last > 0 ? (travel - first - arc) / last : 0
    p.x = x + (end.x - x) * back; p.z = z + (end.z - z) * back
  }
}

type Position = Point & { y: number }

/** If the driver brakes halfway through a roll, reach the new arc over
 * several frames. Spend the same travel budget uphill as on flat ground.
 * Roll round the edge instead of cutting a chord through a parked car. */
export function joinRoll(p: Position & { yaw: number; speed: number }, from: Position, cars: readonly Park[],
  dt: number, ground: (x: number, z: number) => number) {
  const step = dt * ARES.tumbleLimit
  let dx = p.x - from.x, dz = p.z - from.z
  if (hypot(dx, dz, p.y - from.y) <= step) return
  for (const car of cars) {
    const x = from.x - car.x, z = from.z - car.z, d = hypot(x, z)
    const radius = car.radius - .1
    if (d < 1e-6 || d > car.radius + step || dx * x + dz * z >= 0) continue
    const f = min(1, step / hypot(dx, dz))
    if (hypot(x + f * dx, z + f * dz) >= radius) continue
    const side = x * dz - z * dx < 0 ? -1 : 1
    dx = -side * z; dz = side * x
  }
  let scale = min(1, step / hypot(dx, dz))
  for (let k = 0; k < 4; k++) {
    const x = from.x + dx * scale, z = from.z + dz * scale, y = ground(x, z)
    const d = hypot(x - from.x, z - from.z, y - from.y)
    if (d <= step + 1e-9) {
      p.x = x; p.y = y; p.z = z
      // Face the way it rolls, but only ahead. When a car's stop moves the arc, the catch-up can lead
      // back down the path: a ball gives way for that moment without turning right round (#1148).
      const way = atan2(-dz, dx)
      if (cos(way - p.yaw) > 0) p.yaw = way
      p.speed = d / dt
      return
    }
    scale *= .995 * step / d
  }
  p.x = from.x; p.y = from.y; p.z = from.z; p.speed = 0
}

/** Only climb. Keep the plan view on the shared path, including the final glide
 * down to the night ring. A blocked landing place stays airborne until clear. */
export function overfly(p: Position & { settle: number; amplitude: number }, vehicles: readonly WorldPerson[], size: number,
  dt: number, ground: (x: number, z: number) => number, previous?: Position) {
  const low = p.y, from = previous?.y ?? low
  // Leave the shared horizontal flight intact. A fast crossing leaves less
  // speed for the climb, so start before the roof reaches the flight path.
  const vx = previous ? (p.x - previous.x) / dt : 0, vz = previous ? (p.z - previous.z) / dt : 0
  const spare = sqrt(max(0, ARES.flightLimit ** 2 - vx * vx - vz * vz))
  const rise = min(18, spare), fall = min(10, spare)
  for (const v of vehicles) {
    if (!Number.isFinite(v.x + v.y + v.z)) continue
    const dx = nearestImage(v.x, p.x, size) - p.x, dz = nearestImage(v.z, p.z, size) - p.z
    const r = reach(v), distance = hypot(dx, dz), gap = distance - r - 1.05
    const air = 1 - p.settle
    const sx = vx - (v.vx ?? 0), sz = vz - (v.vz ?? 0), vy = v.vy ?? 0
    const closing = max(0, (dx * sx + dz * sz) / max(.001, distance))
    const approach = 9 * air + .35 * max(closing, hypot(v.vx ?? 0, v.vz ?? 0))
    if (gap >= approach) continue

    // Allow time for both wings to pass under a descending vehicle. Once
    // underneath, never switch to a climb through its floor.
    const enter = min(1.5, max(0, gap) / max(.01, closing))
    // On a dune a car on its wheels can be metres above the wing.
    const roof = v.y + max(1.5, r) + .85
    if (from < v.y && v.y - ground(v.x, v.z) > 1.5) {
      // Allow for a turn prolonging the pass. Above a full second of
      // climbing height, let the aircraft fly over.
      const climb = (roof - low) / max(.01, rise - vy)
      const clear = enter + climb + 2 * (r + 1.05) / max(.01, hypot(sx, sz))
      if (gap <= 0 || v.y - low > rise || v.y + min(0, vy) * clear - low > r) continue
    }

    // Even the lowered wing clears the roof. A Zorb's top is a full radius up.
    const meet = roof + max(0, vy) * enter
    const profile = gap <= 0 ? 1 : smooth(1 - gap / approach)
    const earliest = meet - rise * enter
    p.y = max(p.y, low + (meet - low) * profile, earliest)
  }
  if (previous) p.y = max(from - fall * dt, min(from + rise * dt, p.y))
  if (p.y > low && p.settle > 0) {
    const up = min(1, (p.y - low) / .17)
    p.settle *= 1 - up
    p.amplitude += up * .22
  }
}

export interface Escort extends Driver {
  by: number
  who: number
  start: number
  /** Which shoulder to fly beside, chosen once on the way in. */
  sideX: number
  sideZ: number
}
export interface Driver extends Point { vx: number; vz: number }

function smooth(u: number) {
  const k = min(1, max(0, u))
  return k * k * (3 - 2 * k)
}

/** Ease alongside the driver's dust, then peel off before leaving open country.
 * Evaluate this at the two tangent samples too, so the nose leads the curved path. */
export function alongside(p: Point, site: AresPlan['site'], age: number, ride: Escort) {
  if (age <= 0 || age >= ESCORT_SECONDS) return
  const x = ride.x + age * ride.vx, z = ride.z + age * ride.vz
  const gapToFlight = hypot(x - p.x, z - p.z)
  // A fast car can cross the whole playground in four seconds. Let the
  // skimmer fall away with distance rather than racing back from the edge.
  const edge = site.radius - hypot(x - site.x, z - site.z)
  const speed = hypot(ride.vx, ride.vz)
  const share = smooth(age / 3) * smooth((ESCORT_SECONDS - age) / 3) * smooth((68 - gapToFlight) / 58) *
    smooth((edge - 10) / 32) * min(1, 14 / speed)
  const along = 3 * Math.sin(age * .8)
  const dx = (p.x - x) * (1 - share) + (9 * ride.sideX - along * ride.sideZ) * share
  const dz = (p.z - z) * (1 - share) + (9 * ride.sideZ + along * ride.sideX) * share

  // Make a lane beside the car, rather than turning tightly round its nose.
  // Blend the lateral clearance over six metres and start the move sooner
  // for a faster car. Leave the two ends on the original flight and tangent.
  const ahead = abs(dx * ride.sideZ - dz * ride.sideX)
  const across = dx * ride.sideX + dz * ride.sideZ
  const room = across < 6 ? 9 - across : max(0, 12 - across) ** 2 / 12
  const move = room * smooth(age / 1.2) * smooth((ESCORT_SECONDS - age) / 1.2) *
    (1 - smooth((ahead - 9) / max(18, 1.5 * speed)))
  p.x = x + dx + move * ride.sideX
  p.z = z + dz + move * ride.sideZ
}
