/** Vehicle clearance on top of the room's route (#1426). Work in the
 * shark's frame. An obstruction changes the line, never the route clock. */
import { wrapCoord, wrapDelta } from '../../../../shared/wrap'
import type { WorldPerson } from '../../people'
import { bowAround, hull, strokeFraction } from '../swimClearance'
import { cellOf, type WhaleSharkEvent, type WhaleSharkMember, type WhaleSharkPlan } from './plan'
import type { WhaleSharkPose } from './pose'

type Point = { x: number; y: number; z: number }
type Offset = { x: number; z: number; down: number }
type Track = Offset & { time: number }
const empty: readonly WorldPerson[] = []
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

/** Room below the belly at the applied position. Start the climb
 * before crossing a cell edge, even after the vehicle has gone.
 * The bed rises at most half a metre per metre of approach here. */
function diveRoom(plan: WhaleSharkPlan, x: number, y: number, z: number, length: number): number {
  const { grid, size } = plan, { cell, n, depth } = grid
  if (!n) return Infinity
  const index = cellOf(grid, size, x, z), col = index % n, row = Math.floor(index / n)
  const u = wrapCoord(x, size) + size / 2 - col * cell
  const v = wrapCoord(z, size) + size / 2 - row * cell
  const bottom = plan.sea - y + .12 * length + 1
  let room = depth[index] - bottom
  for (let j = -1; j <= 1; j++) for (let i = -1; i <= 1; i++) {
    const next = depth[((row + j + n) % n) * n + (col + i + n) % n] - bottom
    if (next >= room) continue
    const dx = i < 0 ? u : i > 0 ? cell - u : 0
    const dz = j < 0 ? v : j > 0 ? cell - v : 0
    room = Math.min(room, Math.max(0, next) + .5 * Math.max(dx, dz))
  }
  return room
}

export class SharkTraffic {
  // A boat leaving after takeoff cannot restart a cancelled leap half way through.
  private readonly leaps = new WeakMap<WhaleSharkEvent, { start: number; clear: boolean }>()
  private readonly tracks = new WeakMap<WhaleSharkMember, Track>()
  constructor(readonly vehicles: () => readonly WorldPerson[], readonly self?: () => number) {}

  // Bin the vehicles once per step on the route's wrapping grid. A
  // distant boat costs no hull or steering calculations per animal.
  private plan?: WhaleSharkPlan
  private longest = 0
  private time = NaN
  private readonly cells: WorldPerson[][] = []
  private readonly used: WorldPerson[][] = []

  private nearby(plan: WhaleSharkPlan, t: number, p: Point): readonly WorldPerson[] {
    const { grid, size } = plan, { n, cell } = grid
    if (!n) return this.vehicles()
    if (this.plan !== plan) {
      this.plan = plan
      this.time = NaN
      this.longest = 0
      for (const f of plan.families) for (const m of f.members) this.longest = Math.max(this.longest, m.length)
    }
    if (this.time !== t) {
      this.time = t
      for (const bucket of this.used) bucket.length = 0
      this.used.length = 0
      for (const v of this.vehicles()) {
        const c = cellOf(grid, size, v.x, v.z), col = c % n, row = Math.floor(c / n)
        // Include the lead, the possible lateral offset and the other
        // side of a pair of hulls before discarding a whole cell.
        const reach = Math.ceil((3 * this.longest + 2 * hull(v) + 2) / cell)
        for (let j = -reach; j <= reach; j++) for (let i = -reach; i <= reach; i++) {
          const id = ((row + j + n) % n) * n + (col + i + n) % n
          const bucket = this.cells[id] ??= []
          if (!bucket.length) this.used.push(bucket)
          bucket.push(v)
        }
      }
    }
    return this.used.length ? this.cells[cellOf(grid, size, p.x, p.z)] ?? empty : empty
  }

  skip(plan: WhaleSharkPlan, e: WhaleSharkEvent, length: number, now: number, start: number,
    at: (t: number) => Point): boolean {
    const entry = this.leaps.get(e)
    if (entry && Math.abs(entry.start - start) < .01) return !entry.clear
    const a = start + .18 * e.duration, b = start + .76 * e.duration
    const vehicles = this.vehicles()
    const clear = !vehicles.length || clearLeap(plan, vehicles, length, at(a), at(b), a - now, b - now)
    // A boat can arrive during the gathering dip. Commit to a clear
    // launch only at takeoff, but never restart a cancelled leap.
    if (now >= a || (!clear && now >= start)) this.leaps.set(e, { start, clear })
    return !clear
  }

  /** The same tangent parabola as the manatees. A long lead and a full
   * tail's clearance keep the tips out of the turn until the hull is past.
   * Bias to starboard at dead centre. While the side changes, dip under
   * the obstacle instead of flipping to the other side of it. */
  private offset(plan: WhaleSharkPlan, p: WhaleSharkPose, length: number, cars: readonly WorldPerson[],
    dt: number, rider: number | undefined, visit: boolean, out: Offset, last: Track, step: number) {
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
    // A cell boundary can change the target by several metres at a
    // corner. Clip the goal, then limit the step in world axes.
    let tx = side * fz, tz = -side * fx
    const { grid } = plan, bottom = plan.sea - y + .12 * length + 1
    if (side && grid.n && grid.depth[cellOf(grid, plan.size, x + tx, z + tz)] < bottom) {
      const cell = grid.cell
      const u = (wrapCoord(x, plan.size) + plan.size / 2) % cell
      const v = (wrapCoord(z, plan.size) + plan.size / 2) % cell
      tx = Math.max(-u, Math.min(tx, cell - u - .001))
      tz = Math.max(-v, Math.min(tz, cell - v - .001))
    }
    const dx = tx - last.x, dz = tz - last.z
    const fraction = strokeFraction(dx * dx + dz * dz, step * step, 1)
    out.x = fraction < 1 ? last.x + dx * fraction : tx
    out.z = fraction < 1 ? last.z + dz * fraction : tz
    if (!out.x && !out.z && !last.down && !cars.length) {
      out.down = 0
      return false
    }
    // Check the bed and hulls where this stroke actually ends.
    const px = x + out.x, pz = z + out.z
    const room = diveRoom(plan, px, y, pz, length)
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
    // Negative room calls for a climb, bounded by the water surface
    // and the same stroke allowance as the dive.
    const target = Math.max(Math.min(0, y - plan.sea + .12 * length + 1), Math.min(down, room))
    out.down = Math.max(last.down - step, Math.min(last.down + step, target))
    return fraction < 1 || out.down !== target
  }

  private readonly here = { x: 0, z: 0, down: 0 }
  private readonly ahead = { ...this.here }
  private readonly behind = { ...this.here }

  bend(plan: WhaleSharkPlan, member: WhaleSharkMember, t: number, p: WhaleSharkPose, visit: boolean, towing: boolean) {
    let last = this.tracks.get(member)
    // Only an observer's very first pose may start part way round a hull.
    // Remember even a completely clear stroke. A clock correction
    // spends no movement, but becomes the origin of the next step.
    // Keeping a high water mark would freeze steering until it caught up.
    const dt = last ? Math.max(0, t - last.time) : Infinity
    if (!last) {
      last = { time: t, x: 0, z: 0, down: 0 }
      this.tracks.set(member, last)
    }
    last.time = t
    const cars = p.mood === 'breach' ? empty : this.nearby(plan, t, p)
    if (!cars.length && !last.x && !last.z && !last.down) return
    const rider = towing ? this.self?.() : undefined
    const { here, ahead, behind } = this
    // Split the half metre allowance between lateral and vertical motion.
    const step = dt === Infinity ? Infinity : Math.min(.5 * Math.SQRT1_2, plan.cruise * dt)
    const limited = this.offset(plan, p, member.length, cars, 0, rider, visit, here, last, step)
    if (!here.x && !here.z && !here.down) {
      last.x = last.z = last.down = 0
      return
    }
    // A newly arrived hull must not bank the whole skin towards a
    // future offset several metres beyond this stroke.
    const reach = limited ? step : Infinity
    this.offset(plan, p, member.length, cars, -.5, rider, visit, behind, last, reach)
    this.offset(plan, p, member.length, cars, .5, rider, visit, ahead, last, reach)
    const fx = Math.sin(p.yaw), fz = Math.cos(p.yaw)
    last.x = here.x; last.z = here.z; last.down = here.down
    p.x = wrapCoord(p.x + here.x, plan.size)
    p.z = wrapCoord(p.z + here.z, plan.size)
    p.y -= here.down
    const lateral = (ahead.x - behind.x) * fz - (ahead.z - behind.z) * fx
    const dive = ahead.down - behind.down
    const run = Math.max(2, Math.hypot(p.vx, p.vz))
    p.vx += lateral * fz; p.vz -= lateral * fx; p.vy -= dive
    p.yaw += Math.atan2(lateral, run)
    p.pitch = Math.max(-1.1, Math.min(1.1, p.pitch - Math.atan2(dive, run)))
    const turn = 4 * ((ahead.x + behind.x - 2 * here.x) * fz - (ahead.z + behind.z - 2 * here.z) * fx) / run
    p.turn += Math.max(-.3, Math.min(.3, turn))
    p.bank += .22 * Math.max(-1, Math.min(1, turn))
    p.speed = Math.hypot(p.vx, p.vy, p.vz)
  }
}
