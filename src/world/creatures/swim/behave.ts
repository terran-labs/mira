/**
 * Swim core (issue #863): what a sea animal does about the people near it.
 *
 * The plan puts every animal somewhere at every second with no player as an input. These
 * behaviours sit on top of that as a weight between 0 and 1 and a place to be: the planned
 * pose is blended toward the place by the weight, and back again when the reason has gone.
 * An animal therefore always has its planned life to return to, and no behaviour here can
 * strand one.
 *
 * Every response is an approach or a look. Nothing here moves an animal away from a person:
 * an animal that wants room leaves by a means it naturally has (a dive, a den), decided by
 * its own family code, and comes back. There is no flee, flinch or alarm to trigger
 * (owner, 18 December 2026: "Animals should never show fear").
 *
 * People are read from the list every client already shares (`world/people.ts`), so every
 * client sees a pod join the same hull. The eases run on the frame's `dt`: with no time
 * passing (a paused game, an Ultra Shot capture) nothing here changes.
 */
import { wrapCoord } from '../../../../shared/wrap'
import { hash2 } from '../../terrain/noise'
import type { WorldPerson } from '../../people'
import type { SwimSea } from './plan'
import type { SwimPose } from './pose'

const smooth = (u: number): number => { const c = u < 0 ? 0 : u > 1 ? 1 : u; return c * c * (3 - 2 * c) }
const unit = (h: number): number => (h >>> 0) / 4294967296

/** Optional real-time solid rock/boulder/cliff clearance predicate for detouring swimmers (#1738). */
export type SwimObstacleCheck = (worldX: number, worldZ: number, radius: number) => boolean

/** True when a swimmer of `radius` at `(x, z)` has at least `minDepth` water, no steep cliff wall within its halo, and clears solid obstacles (#1738). */
export function waterPointClear(
  sea: SwimSea,
  x: number,
  z: number,
  radius: number,
  minDepth: number,
  clear?: SwimObstacleCheck,
): boolean {
  if (clear && !clear(x, z, radius)) return false
  const centerDepth = sea.oceanDepthAt(x, z)
  if (!Number.isFinite(centerDepth) || centerDepth < minDepth) return false
  for (let k = 0; k < 6; k++) {
    const a = (k * Math.PI) / 3
    const px = x + Math.cos(a) * radius
    const pz = z + Math.sin(a) * radius
    const d = sea.oceanDepthAt(px, pz)
    if (!Number.isFinite(d) || d < minDepth * 0.85) return false
    if (Math.abs(d - centerDepth) > radius * 1.15) return false
  }
  return true
}

/** Blend a pose's place toward a target by `w`, keeping it in the water it was given. */
export function leanToward(pose: SwimPose, x: number, y: number, z: number, hx: number, hz: number, w: number): void {
  if (!(w > 0)) return
  pose.x += (x - pose.x) * w
  pose.y += (y - pose.y) * w
  pose.z += (z - pose.z) * w
  const nx = pose.hx + (hx - pose.hx) * w, nz = pose.hz + (hz - pose.hz) * w
  const l = Math.hypot(nx, nz)
  if (l > 1e-6) { pose.hx = nx / l; pose.hz = nz / l; pose.yaw = Math.atan2(-pose.hz, pose.hx) }
}

export interface BowRideOptions {
  /** How far from the pod's middle a hull is noticed, metres. */
  notice: number
  /** Speeds a hull must hold between to be worth riding, m/s. */
  slow: number
  fast: number
  /** Seconds it must hold them before the pod turns to it. */
  steady: number
  /** Shortest and longest ride, seconds, and the rest before another. */
  rideMin: number
  rideMax: number
  rest: number
  /** Seconds to slide onto the bow and to peel away. */
  ease: number
  /** Least water under the hull, metres. */
  minDepth: number
}

export const BOW_RIDE: BowRideOptions = { notice: 90, slow: 3, fast: 19, steady: 2.5, rideMin: 25, rideMax: 50, rest: 45, ease: 5, minDepth: 3 }

/**
 * Bow riding: a pod notices a hull going steadily along the surface, slides onto its bow
 * wave for a while, then peels away to its own business.
 */
export class BowRide {
  /** 0 to 1: how far the pod has moved onto the bow. */
  weight = 0
  /** The hull being ridden, or -1. */
  rider = -1
  private watching = -1
  private steadyFor = 0
  private riding = 0
  private resting = 0
  private limit = 0
  private x = 0; private y = 0; private z = 0; private fx = 1; private fz = 0; private radius = 2

  constructor(private readonly seed: number, private readonly o: BowRideOptions = BOW_RIDE) {}

  private suits(p: WorldPerson, sea: SwimSea, cx: number, cz: number, clear?: SwimObstacleCheck): boolean {
    const speed = Math.hypot(p.vx ?? 0, p.vz ?? 0)
    if (!(speed >= this.o.slow && speed <= this.o.fast)) return false
    if (Math.abs(p.y - sea.sea) > 3) return false
    const dx = wrapCoord(p.x - cx, sea.size), dz = wrapCoord(p.z - cz, sea.size)
    if (dx * dx + dz * dz > this.o.notice * this.o.notice) return false
    return waterPointClear(sea, p.x, p.z, 1.4, this.o.minDepth, clear)
  }

  /** Once a frame. (cx, cz) is where the pod's middle is planned to be. */
  update(dt: number, sea: SwimSea, cx: number, cz: number, vehicles: readonly WorldPerson[], clear?: SwimObstacleCheck): void {
    if (!(dt > 0)) return
    if (this.resting > 0) this.resting -= dt
    let target: WorldPerson | undefined
    if (this.rider >= 0) {
      target = vehicles.find(v => v.id === this.rider)
      this.riding += dt
      // Peel away when the ride has run its length, or the hull stops, speeds off or leaves the water.
      if (!target || this.riding > this.limit || !this.suits(target, sea, cx, cz, clear)) {
        this.rider = -1
        this.resting = this.o.rest
        target = undefined
      }
    } else if (!(this.resting > 0)) {
      // The lowest id that suits, so every client picks the same hull.
      let pick: WorldPerson | undefined
      for (const v of vehicles) if (this.suits(v, sea, cx, cz, clear) && (!pick || v.id < pick.id)) pick = v
      if (pick && pick.id === this.watching) this.steadyFor += dt
      else { this.watching = pick ? pick.id : -1; this.steadyFor = 0 }
      if (pick && this.steadyFor >= this.o.steady) {
        this.rider = pick.id
        this.riding = 0
        this.limit = this.o.rideMin + (this.o.rideMax - this.o.rideMin) * unit(hash2(pick.id, Math.floor(pick.x) ^ Math.floor(pick.z), this.seed))
        target = pick
      }
    }
    if (target) {
      const speed = Math.hypot(target.vx ?? 0, target.vz ?? 0)
      this.x = target.x; this.y = target.y; this.z = target.z; this.radius = target.radius ?? 2
      if (speed > 0.5) { this.fx = (target.vx ?? 0) / speed; this.fz = (target.vz ?? 0) / speed }
    }
    const want = target ? 1 : 0
    const step = dt / this.o.ease
    this.weight += Math.max(-step, Math.min(step, want - this.weight))
  }

  /**
   * Put member `m` of `count` on the bow by the ride's weight: a fan just ahead of the hull,
   * clear of it, near the surface. The pose keeps its breath, leap and spin.
   */
  apply(pose: SwimPose, sea: SwimSea, m: number, count: number, clear?: SwimObstacleCheck): void {
    const w = smooth(this.weight)
    if (!(w > 0)) return
    const row = Math.floor((m + 1) / 2), side = m === 0 ? 0 : m % 2 ? 1 : -1
    const lead = this.radius + 2.2 + row * 1.5, out = side * (0.9 + row * 1.1) * Math.min(1, 4 / Math.max(1, count - 1) + 0.6)
    // The hull's image nearest the animal: a circuit may have carried the pod across the seam.
    const bx = pose.x + wrapCoord(this.x - pose.x, sea.size), bz = pose.z + wrapCoord(this.z - pose.z, sea.size)
    const x = bx + this.fx * lead - this.fz * out, z = bz + this.fz * lead + this.fx * out
    if (!waterPointClear(sea, x, z, 1.35, 1.2, clear)) return
    const depth = sea.oceanDepthAt(x, z)
    // Shallow under the wave, but never lower than the bed allows.
    const y = Math.max(sea.sea - depth + 0.6, sea.sea - 0.7 - 0.25 * row)
    const air = pose.air, wasY = pose.y
    leanToward(pose, x, y, z, this.fx, this.fz, w)
    // A leap in progress keeps its height over the new place.
    if (air > 0) pose.y = Math.max(pose.y, wasY)
  }
}

/** A circle round a guest has room when the water is deeper than this, metres, at every sounding. */
const ROOM_DEPTH = 1.3
/** Soundings round the circle, and how far a guest moves, metres, before it is sounded again. */
const SOUNDINGS = 12, RESOUND = 0.5

export interface VisitOptions {
  /** How near the animal's planned place a person must be, metres. */
  reach: number
  /** A person is patient below this speed, m/s, for this many seconds. */
  still: number
  patience: number
  /** How long a visit lasts, the rest after it, and the ease in and out, seconds. */
  stay: number
  rest: number
  ease: number
  /** How far from the person's hull the animal keeps, metres. */
  standOff: number
  /** Seconds for one slow turn round the person. */
  lap: number
}

export const VISIT: VisitOptions = { reach: 40, still: 1.2, patience: 5, stay: 40, rest: 70, ease: 6, standOff: 2.5, lap: 26 }

/**
 * A curious approach: someone who has stopped and waited is rewarded with a slow close pass.
 * One instance per animal that can be curious.
 */
export class Visit {
  weight = 0
  guest = -1
  private waited = new Map<number, number>()
  private staying = 0
  private resting = 0
  private gx = 0; private gy = 0; private gz = 0; private gr = 2
  private turn = 0
  /** For each person in reach: where the water round them was last sounded, and whether there was room. */
  private room = new Map<number, { x: number; z: number; open: boolean }>()

  /** `bodyRadius` is the animal's own half length: with the guest's hull and the stand-off it sets the circle. */
  constructor(private readonly seed: number, private readonly bodyRadius: number, private readonly o: VisitOptions = VISIT) {}

  /** The circle's radius round a guest whose hull has radius `hull`. */
  private ring(hull: number): number { return hull + this.o.standOff + this.bodyRadius }

  /**
   * Is the whole circle round this person deep enough to swim? Decided before a visit, not during
   * one: a circle that crossed a shoal used to drop the animal back onto its planned path in one
   * frame and return it in another, twenty metres each way. Sounded when the person first comes
   * into reach and again when they have moved, never every frame.
   */
  private roomRound(p: WorldPerson, sea: SwimSea, clear?: SwimObstacleCheck): boolean {
    const had = this.room.get(p.id)
    if (had && (p.x - had.x) ** 2 + (p.z - had.z) ** 2 < RESOUND * RESOUND) return had.open
    const r = this.ring(p.radius ?? 2)
    const bodyClear = Math.max(0.95, this.bodyRadius + 0.35)
    let open = true
    for (let i = 0; i < SOUNDINGS && open; i++) {
      const a = i / SOUNDINGS * Math.PI * 2
      open = waterPointClear(sea, p.x + Math.cos(a) * r, p.z + Math.sin(a) * r, bodyClear, ROOM_DEPTH, clear)
    }
    if (had) { had.x = p.x; had.z = p.z; had.open = open } else this.room.set(p.id, { x: p.x, z: p.z, open })
    return open
  }

  /** Once a frame. (px, pz) is where the animal is planned to be. `busy` holds a visit off (a leap, a den). */
  update(dt: number, sea: SwimSea, px: number, pz: number, people: readonly WorldPerson[], busy = false, clear?: SwimObstacleCheck): void {
    if (!(dt > 0)) return
    if (this.resting > 0) this.resting -= dt
    let near: WorldPerson | undefined
    for (const p of people) {
      const dx = wrapCoord(p.x - px, sea.size), dz = wrapCoord(p.z - pz, sea.size)
      const speed = Math.hypot(p.vx ?? 0, p.vy ?? 0, p.vz ?? 0)
      const inReach = dx * dx + dz * dz < this.o.reach * this.o.reach
      if (!inReach) this.room.delete(p.id)
      const patient = inReach && speed < this.o.still && p.y < sea.sea + 2 && sea.oceanDepthAt(p.x, p.z) > 1.5 && this.roomRound(p, sea, clear)
      const had = this.waited.get(p.id) ?? 0
      const now = patient ? had + dt : 0
      if (now > 0) this.waited.set(p.id, now)
      else this.waited.delete(p.id)
      if (now >= this.o.patience && (!near || p.id < near.id)) near = p
    }
    if (this.guest >= 0) {
      this.staying += dt
      const guest = people.find(p => p.id === this.guest)
      if (!guest || this.staying > this.o.stay || (this.waited.get(guest.id) ?? 0) <= 0) {
        this.guest = -1
        this.resting = this.o.rest
      } else near = guest
    } else if (near && !(this.resting > 0) && !busy) {
      this.guest = near.id
      this.staying = 0
      this.turn = unit(hash2(near.id, 3, this.seed)) < 0.5 ? 1 : -1
    } else near = undefined
    if (near) { this.gx = near.x; this.gy = near.y; this.gz = near.z; this.gr = near.radius ?? 2 }
    const step = dt / this.o.ease
    this.weight += Math.max(-step, Math.min(step, (this.guest >= 0 ? 1 : 0) - this.weight))
  }

  /** Lean the pose onto a slow circle round the guest at room time `t`, by the visit's weight. */
  apply(pose: SwimPose, sea: SwimSea, t: number, clear?: SwimObstacleCheck): void {
    const w = smooth(this.weight)
    if (!(w > 0)) return
    const r = this.ring(this.gr)
    const angle = this.turn * (t / this.o.lap) * Math.PI * 2 + unit(this.seed) * 6.283
    const cs = Math.cos(angle), sn = Math.sin(angle)
    const gx = pose.x + wrapCoord(this.gx - pose.x, sea.size), gz = pose.z + wrapCoord(this.gz - pose.z, sea.size)
    const x = gx + cs * r, z = gz + sn * r
    const bodyClear = Math.max(0.95, this.bodyRadius + 0.35)
    if (clear && !waterPointClear(sea, pose.x + (x - pose.x) * w, pose.z + (z - pose.z) * w, bodyClear, ROOM_DEPTH * 0.85, clear)) return
    const depth = sea.oceanDepthAt(x, z)
    // Level with the guest where the water allows, a little below a guest at the surface.
    const y = Math.min(sea.sea - 0.5, Math.max(sea.sea - depth + 0.7, this.gy - 0.2))
    leanToward(pose, x, y, z, -sn * this.turn, cs * this.turn, w)
  }
}

/**
 * Which way an animal at (x, z) looks: the bearing, in the sense of `rotation.y`, to the nearest
 * hull within `notice` metres, or with none about to the point (fallX, fallZ) away from it.
 */
export function lookBearing(x: number, z: number, size: number, hulls: readonly WorldPerson[], notice: number, fallX: number, fallZ: number): number {
  let tx = fallX, tz = fallZ, best = notice * notice
  for (const v of hulls) {
    const vx = wrapCoord(v.x - x, size), vz = wrapCoord(v.z - z, size)
    const r2 = vx * vx + vz * vz
    if (r2 < best) { best = r2; tx = vx; tz = vz }
  }
  return Math.atan2(-tz, tx)
}

/**
 * A bearing an animal turns to and keeps. What it looks at may change in one frame (a nearer hull
 * arrives, the last one leaves); the animal may not, so the bearing is kept as state and turned the
 * short way at no more than `rate` radians a second. `reset` when it is not looking or not drawn:
 * the next look then starts on its target, unseen.
 */
export class Facing {
  angle = NaN
  reset(): void { this.angle = NaN }
  toward(bearing: number, rate: number, dt: number): number {
    if (Number.isNaN(this.angle)) this.angle = bearing
    else if (dt > 0) {
      const turn = Math.atan2(Math.sin(bearing - this.angle), Math.cos(bearing - this.angle)), most = rate * dt
      this.angle += Math.max(-most, Math.min(most, turn))
    }
    return this.angle
  }
}

/**
 * How crowded a spot is, 0 to 1: the nearest body inside `far` counts fully at `near`.
 * A bottom dweller reads this to decide to slip calmly into its den, and to come out again.
 */
export function crowding(x: number, z: number, size: number, bodies: readonly WorldPerson[], near: number, far: number): number {
  let most = 0
  for (const p of bodies) {
    const dx = wrapCoord(p.x - x, size), dz = wrapCoord(p.z - z, size)
    const d = Math.sqrt(dx * dx + dz * dz) - (p.radius ?? 0)
    const c = smooth((far - d) / (far - near))
    if (c > most) most = c
  }
  return most
}
