/**
 * A place on an ice floe (issue #1019), kept in the slab's own frame.
 *
 * A floe drifts, turns and rocks on the room's clock, which runs on while a player is away. A spot
 * kept in the world's frame is open water by the time they are back; kept in the slab's frame it is
 * still the spot they parked on. Everything that has to outlast a gap in a player's own time keeps
 * one of these: a pause (Floes.ts `carry`), the word a paused game sends the room (net/index.ts
 * `sendHeartbeat`), a paused player on somebody else's screen (net/RemotePlayer.ts) and the pose
 * saved for a reload (core/resume.ts).
 *
 * The slab is named by its home, not its number in the plan: a plan made afresh, with other
 * settings or another seed, numbers its slabs differently, and a place on a slab that is no longer
 * there must be no place at all.
 */
import * as THREE from 'three/webgpu'

export type Vec3 = [number, number, number]
export type Quat = [number, number, number, number]
/** Position, rotation, velocity and spin, in the world's frame. */
export interface IcePose { p: Vec3; q: Quat; v: Vec3; w: Vec3 }
/** The same four in a slab's frame, the speed over the ice, and the slab's home. */
export interface IcePlace extends IcePose { home: [number, number] }
/** Where another player's vehicle was on slab `floe` by the last word of it, as their screen had the slab: metres off its ice and inside its outline too. */
export interface IceSeat { floe: number; place: IcePlace; off: number; inside: number; seen: IceSeen }
/** A slab as another player's game has it: its six numbers at room time `t` and a step before, how they had them there, and how fast it was catching up. */
export interface IceSeen { t: number; how: 'theirs' | 'followed' | 'none'; closing: number; s: Float64Array; was: Float64Array }

/** Where a slab lies at one moment, and a step of `h` seconds later. */
export interface IceFrame { p: THREE.Vector3; q: THREE.Quaternion; pNext: THREE.Vector3; qNext: THREE.Quaternion; h: number }
export const newIceFrame = (): IceFrame => ({ p: new THREE.Vector3(), q: new THREE.Quaternion(), pNext: new THREE.Vector3(), qNext: new THREE.Quaternion(), h: 1 / 60 })

const _d = new THREE.Vector3(), _local = new THREE.Vector3(), _ice = new THREE.Vector3(), _u = new THREE.Vector3()
const _inv = new THREE.Quaternion(), _r = new THREE.Quaternion()
const wrapDelta = (d: number, size: number): number => size > 0 ? d - size * Math.round(d / size) : d

/** The velocity of the ice itself at `local`, a point in the slab's frame. */
function iceVelocity(f: IceFrame, local: THREE.Vector3, out: THREE.Vector3): THREE.Vector3 {
  out.copy(local).applyQuaternion(f.qNext).add(f.pNext)
  _u.copy(local).applyQuaternion(f.q).add(f.p)
  return out.sub(_u).divideScalar(f.h)
}

/** How the slab lying at `f` moves at a point of the world: `v` there, and its spin `w`. */
export function iceMotion(f: IceFrame, size: number, at: { x: number; y: number; z: number }, v: { x: number; y: number; z: number }, w: { x: number; y: number; z: number }): void {
  _inv.copy(f.q).invert()
  _local.set(wrapDelta(at.x - f.p.x, size), at.y - f.p.y, wrapDelta(at.z - f.p.z, size)).applyQuaternion(_inv)
  iceVelocity(f, _local, _ice)
  v.x = _ice.x; v.y = _ice.y; v.z = _ice.z
  // The turn from one moment to the next, as twice its small half angle.
  _r.copy(f.qNext).multiply(_inv)
  const k = (_r.w < 0 ? -2 : 2) / f.h
  w.x = _r.x * k; w.y = _r.y * k; w.z = _r.z * k
}

/** A pose in the world, as a place on the slab lying at `f`. `size` is the wrapping world's side. */
export function toIce(f: IceFrame, size: number, home: [number, number], pose: IcePose): IcePlace {
  _inv.copy(f.q).invert()
  _local.copy(_d.set(wrapDelta(pose.p[0] - f.p.x, size), pose.p[1] - f.p.y, wrapDelta(pose.p[2] - f.p.z, size))).applyQuaternion(_inv)
  const p = _local.toArray() as Vec3
  iceVelocity(f, _local, _ice)
  const v = _d.fromArray(pose.v).sub(_ice).applyQuaternion(_inv).toArray() as Vec3
  const w = _d.fromArray(pose.w).applyQuaternion(_inv).toArray() as Vec3
  const q = _r.fromArray(pose.q).premultiply(_inv).normalize().toArray() as Quat
  return { home, p, q, v, w }
}

/** A place on the slab lying at `f`, as a pose in the world: the same spot, the same heading on it, the same speed over it. */
export function fromIce(f: IceFrame, place: IcePlace): IcePose {
  _local.fromArray(place.p)
  iceVelocity(f, _local, _ice)
  const v = _d.fromArray(place.v).applyQuaternion(f.q).add(_ice).toArray() as Vec3
  const w = _d.fromArray(place.w).applyQuaternion(f.q).toArray() as Vec3
  const q = _r.fromArray(place.q).premultiply(f.q).normalize().toArray() as Quat
  return { p: _local.applyQuaternion(f.q).add(f.p).toArray() as Vec3, q, v, w }
}

const numbers = (v: unknown, count: number, max: number): boolean => Array.isArray(v) && v.length === count && v.every(n => typeof n === 'number' && Number.isFinite(n) && Math.abs(n) <= max)

/** Whether something read back from storage is a place at all. */
export function isIcePlace(v: unknown): v is IcePlace {
  if (!v || typeof v !== 'object') return false
  const s = v as IcePlace
  return numbers(s.home, 2, 1e6) && numbers(s.p, 3, 1e3) && numbers(s.q, 4, 1.001) && Math.abs(Math.hypot(...s.q) - 1) <= 0.01
    && numbers(s.v, 3, 500) && numbers(s.w, 3, 100)
}
