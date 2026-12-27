/** Vehicle clearance on top of the room's route (#1426). Work in the
 * shark's frame. An obstruction changes the line, never the route clock. */
import { wrapCoord, wrapDelta } from '../../../../shared/wrap'
import type { WorldPerson } from '../../people'
import { bowAround, hull, strokeFraction } from '../swimClearance'
import { cellOf, type WhaleSharkEvent, type WhaleSharkMember, type WhaleSharkPlan } from './plan'
import type { WhaleSharkPose } from './pose'

type Point = { x: number; y: number; z: number }
type Track = { time: number; side: number; down: number }
const fade = (lo: number, hi: number, value: number) => {
  const u = Math.max(0, Math.min(1, (value - lo) / (hi - lo)))
  return 1 - u * u * (3 - 2 * u)
}

/** Relative motion between the ascent and entry. Test the whole swept
 * segment, including a boat that has not reached the landing yet. */
export function clearLeap(plan: WhaleSharkPlan, cars: readonly WorldPerson[], length: number,
  start: Point, end: Point, from: number, to: number, rider?: number): boolean {
  const sx = wrapDelta(start.x, end.x, plan.size), sz = wrapDelta(start.z, end.z, plan.size)
  for (const v of cars) {
    if (v.id === rider) continue
    const vx = v.vx ?? 0, vz = v.vz ?? 0
    const x = wrapDelta(start.x, v.x, plan.size) + from * vx, z = wrapDelta(start.z, v.z, plan.size) + from * vz
    const dx = (to - from) * vx - sx, dz = (to - from) * vz - sz
    const u = Math.max(0, Math.min(1, -(x * dx + z * dz) / (dx * dx + dz * dz || 1)))
    const y = v.y + (v.vy ?? 0) * (from + u * (to - from))
    const r = hull(v) + length * .65
    if (Math.abs(y - plan.sea) < r && (x + u * dx) ** 2 + (z + u * dz) ** 2 < r * r) return false
  }
  return true
}

export class SharkTraffic {
  // A boat leaving after takeoff cannot restart a cancelled leap half way through.
  private readonly leaps = new WeakMap<WhaleSharkEvent, { start: number; clear: boolean }>()
  private readonly tracks = new WeakMap<WhaleSharkMember, Track>()
  constructor(readonly vehicles: () => readonly WorldPerson[], readonly self?: () => number) {}

  skip(plan: WhaleSharkPlan, e: WhaleSharkEvent, length: number, now: number, start: number,
    at: (t: number) => Point): boolean {
    const entry = this.leaps.get(e)
    if (entry && Math.abs(entry.start - start) < .01) return !entry.clear
    const a = start + .18 * e.duration, b = start + .76 * e.duration
    const vehicles = this.vehicles()
    const clear = !vehicles.length || clearLeap(plan, vehicles, length, at(a), at(b), a - now, b - now)
    if (now >= start) this.leaps.set(e, { start, clear })
    return !clear
  }

  /** The same tangent parabola as the manatees. A long lead and a full
   * tail's clearance keep the tips out of the turn until the hull is past.
   * Bias to starboard at dead centre. While the side changes, dip under
   * the obstacle instead of flipping to the other side of it. */
  private offset(plan: WhaleSharkPlan, p: WhaleSharkPose, length: number, cars: readonly WorldPerson[],
    dt: number, rider: number | undefined, visit: boolean, out: Track) {
    const fx = Math.sin(p.yaw), fz = Math.cos(p.yaw)
    const x = p.x + dt * p.vx, z = p.z + dt * p.vz, y = p.y + dt * p.vy
    let side = 0, down = 0, best = Infinity
    for (const car of cars) {
      if (car.id === rider) continue
      const dx = wrapDelta(car.x, x, plan.size) - dt * (car.vx ?? 0)
      const dz = wrapDelta(car.z, z, plan.size) - dt * (car.vz ?? 0)
      const dy = y - car.y - dt * (car.vy ?? 0)
      const r = hull(car), keep = r + .27 * length + .5
      const along = Math.abs(dx * fx + dz * fz), across = dx * fz - dz * fx
      const end = r + length * .58
      const reach = end + (visit ? .35 : 1.65) * length
      if (along >= reach || Math.abs(across) >= keep + 1 || Math.abs(dy) >= keep + 1) continue
      const weight = fade(end, reach, along) * fade(.45 * keep, keep + 1, Math.abs(dy))
      const sign = 1 - 2 * fade(-.95 * keep, .25 * keep, across)
      const move = weight * sign * bowAround(-sign * across, 0, keep)
      if (Math.abs(move) > Math.abs(side) || (Math.abs(move) === Math.abs(side) && car.id < best)) {
        side = move
        best = car.id
      }
    }
    // Evaluate depth after choosing the side, including the other hulls.
    const px = x + side * fz, pz = z - side * fx
    for (const car of cars) {
      if (car.id === rider) continue
      const dx = wrapDelta(car.x, px, plan.size) - dt * (car.vx ?? 0)
      const dz = wrapDelta(car.z, pz, plan.size) - dt * (car.vz ?? 0)
      const dy = y - car.y - dt * (car.vy ?? 0)
      const r = hull(car), keep = r + .22 * length + .4
      const along = Math.abs(dx * fx + dz * fz), across = dx * fz - dz * fx
      const end = r + length * .58
      const weight = fade(end, end + (visit ? .35 : 1.65) * length, along) * fade(.55 * keep, keep + 1, Math.abs(dy))
      if (weight) down = Math.max(down, weight * bowAround(dy, across, keep))
    }
    if ((side || down) && plan.grid.n) {
      const bed = plan.sea - plan.grid.depth[cellOf(plan.grid, plan.size, px, pz)]
      if (y < bed + .12 * length + 1) side = down = 0
      else down = Math.min(down, y - bed - .12 * length - 1)
    }
    out.side = side
    out.down = down
  }

  private readonly here = { time: 0, side: 0, down: 0 }
  private readonly ahead = { ...this.here }
  private readonly behind = { ...this.here }

  bend(plan: WhaleSharkPlan, member: WhaleSharkMember, t: number, p: WhaleSharkPose, visit: boolean, towing: boolean) {
    if (p.mood === 'breach') return
    const cars = this.vehicles(), last = this.tracks.get(member)
    if (!cars.length && !last) return
    const rider = towing ? this.self?.() : undefined
    const { here, ahead, behind } = this
    this.offset(plan, p, member.length, cars, 0, rider, visit, here)
    if (!here.side && !here.down && !last) return
    // Like the manta, bound the movement back when a driver departs.
    // Drawing and physics can ask for the same time or sample out of order.
    const dt = last ? t - last.time : Infinity
    if (last && dt >= 0 && dt < .5) {
      const ds = here.side - last.side, dd = here.down - last.down
      const fraction = strokeFraction(ds * ds + dd * dd, plan.cruise ** 2, dt)
      here.side = last.side + ds * fraction
      here.down = last.down + dd * fraction
    }
    if (!here.side && !here.down) {
      if (dt >= 0) this.tracks.delete(member)
      return
    }
    if (dt >= 0) {
      const save = last ?? { ...here }
      save.time = t; save.side = here.side; save.down = here.down
      if (!last) this.tracks.set(member, save)
    }
    // Centre the tangent on the same curve used for the skin and the tow point.
    this.offset(plan, p, member.length, cars, -.5, rider, visit, behind)
    this.offset(plan, p, member.length, cars, .5, rider, visit, ahead)
    const fx = Math.sin(p.yaw), fz = Math.cos(p.yaw)
    p.x = wrapCoord(p.x + here.side * fz, plan.size)
    p.z = wrapCoord(p.z - here.side * fx, plan.size)
    p.y -= here.down
    const lateral = ahead.side - behind.side, dive = ahead.down - behind.down
    const run = Math.max(2, Math.hypot(p.vx, p.vz))
    p.vx += lateral * fz; p.vz -= lateral * fx; p.vy -= dive
    p.yaw += Math.atan2(lateral, run)
    p.pitch = Math.max(-1.1, Math.min(1.1, p.pitch - Math.atan2(dive, run)))
    const turn = 4 * (ahead.side + behind.side - 2 * here.side) / run
    p.turn += Math.max(-.3, Math.min(.3, turn))
    p.bank += .22 * Math.max(-1, Math.min(1, turn))
    p.speed = Math.hypot(p.vx, p.vy, p.vz)
  }
}
