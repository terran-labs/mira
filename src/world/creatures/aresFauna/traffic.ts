import { nearestImage } from '../../../../shared/wrap'
import type { WorldPerson } from '../../people'
import { TUMBLERS, type AresPlan, type Segment } from './plan'

interface Point { x: number; z: number }
export interface Park extends Point { radius: number }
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

export function parkedCars(out: Park[], vehicles: readonly WorldPerson[], site: AresPlan['site'], size: number,
  ground: (x: number, z: number) => number, speed: (id: number) => number) {
  let n = 0
  for (const v of vehicles) {
    if (!Number.isFinite(v.x + v.y + v.z) || hypot(v.vx ?? speed(v.id), v.vz ?? 0) > .45) continue
    const x = nearestImage(v.x, site.x, size), z = nearestImage(v.z, site.z, size), radius = reach(v) + .85
    if (hypot(x - site.x, z - site.z) > site.radius + radius || abs(v.y - ground(x, z)) > radius) continue
    const car = out[n++] ??= { x, z, radius }
    car.x = x; car.z = z; car.radius = radius
  }
  out.length = n
  if (n < 2) return
  // Close neighbours can leave no passage. Take the outside of the pair in the
  // same order on every client, regardless of which car is local.
  out.sort((a, b) => a.x - b.x || a.z - b.z || a.radius - b.radius)
  for (let i = 0; i < out.length; i++) {
    const a = out[i]
    for (let j = i + 1; j < out.length; j++) {
      const b = out[j], dx = b.x - a.x, dz = b.z - a.z, d = hypot(dx, dz)
      if (d >= a.radius + b.radius) continue
      const r = max(a.radius, b.radius, (d + a.radius + b.radius) / 2)
      if (d > 0) { a.x += dx * (r - a.radius) / d; a.z += dz * (r - a.radius) / d }
      a.radius = r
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
    const angle = abs(atan2(cross, dot)) - alpha - beta
    const u = (along - lo) / (hi - lo)
    if (angle <= 0) {
      p.x = a.x + (b.x - a.x) * u; p.z = a.z + (b.z - a.z) * u
      continue
    }
    const first = sqrt(max(0, ax * ax + az * az - r * r)), last = sqrt(max(0, bx * bx + bz * bz - r * r))
    const arc = r * angle, travel = u * (first + arc + last)
    const theta = atan2(az, ax) + (cross < 0 ? -1 : 1) * (alpha + min(arc, max(0, travel - first)) / r)
    const x = car.x + r * cos(theta), z = car.z + r * sin(theta)
    const end = travel < first ? a : b
    const back = travel < first ? 1 - travel / first : travel > first + arc && last > 0 ? (travel - first - arc) / last : 0
    p.x = x + (end.x - x) * back; p.z = z + (end.z - z) * back
  }
}

/** Only climb. Keep the plan view on the shared path, including the final glide
 * down to the night ring. A blocked landing place stays airborne until clear. */
export function overfly(p: Point & { y: number; settle: number; amplitude: number }, vehicles: readonly WorldPerson[], size: number) {
  const low = p.y
  for (const v of vehicles) {
    if (!Number.isFinite(v.x + v.y + v.z)) continue
    const dx = nearestImage(v.x, p.x, size) - p.x, dz = nearestImage(v.z, p.z, size) - p.z
    const r = reach(v), climb = 9 + .35 * hypot(v.vx ?? 0, v.vz ?? 0)
    const gap = hypot(dx, dz) - r - 1.5
    if (gap >= climb || abs(v.y - low) > r + 2) continue
    const share = min(1, 1 - gap / climb)
    // Even the lowered wing clears the roof. A Zorb's top is a full radius up.
    const height = v.y + max(1.5, r) + .85
    p.y = max(p.y, low + (height - low) * share * share * (3 - 2 * share))
  }
  if (p.y > low && p.settle > 0) {
    const up = min(1, (p.y - low) / .17)
    p.settle *= 1 - up
    p.amplitude += up * .22
  }
}

export const ESCORT_SECONDS = 9
export interface Escort {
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
export function alongside(p: Point, site: AresPlan['site'], age: number, ride: Escort, v: Driver, dt: number) {
  const x = v.x + dt * v.vx, z = v.z + dt * v.vz
  const gapToFlight = hypot(x - p.x, z - p.z)
  // A fast car can cross the whole playground in four seconds. Let the
  // skimmer fall away with distance rather than racing back from the edge.
  const edge = site.radius - hypot(x - site.x, z - site.z)
  const share = smooth(age / 3) * smooth((ESCORT_SECONDS - age) / 3) * smooth((68 - gapToFlight) / 58) * smooth((edge - 10) / 32)
  const along = 3 * Math.sin(age * .8)
  let dx = (p.x - x) * (1 - share) + (9 * ride.sideX - along * ride.sideZ) * share
  let dz = (p.z - z) * (1 - share) + (9 * ride.sideZ + along * ride.sideX) * share
  // A turn by the driver can cut across the approach or the way home.
  const gap = hypot(dx, dz)
  if (gap < 9) {
    const r = 8 + .25 * (max(0, gap - 7) ** 2)
    dx = r * (gap ? dx / gap : ride.sideX)
    dz = r * (gap ? dz / gap : ride.sideZ)
  }
  p.x = x + dx; p.z = z + dz
}
