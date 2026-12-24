/**
 * The camera rig (issue 619): long, smooth camera moves for filmed shots. A `"type": "rig"` shot
 * of a camera path (CameraPath.ts) builds the lens position from layers, aims it at a smoothed
 * look target and pulls the lens on its own curve:
 *
 *   base     one of
 *              path    world points the lens travels through, on a centripetal Catmull-Rom
 *                      spline, timed by `along` (share of the path's length, 0 to 1, over time)
 *              orbit   circling a subject or a centre: radius, height and angle curves
 *              follow  an offset from a subject in its heading frame (or the world's)
 *   crane    metres added straight up, on a curve
 *   dolly    metres moved toward the look target, on a curve
 *   look     a subject, a point or a second path, followed with critically damped smoothing
 *   lens     `fov` (vertical degrees) or `focal` (millimetres, full-frame), on a curve; `roll`
 *   handheld a very slight seeded drift of the aim (off unless asked for)
 *
 * Curves are a number, or keys `[[t, v], ...]` in seconds of the shot, or `{ "keys": [...],
 * "start": "moving", "end": "moving" }`. Between keys they run on a monotone cubic (Fritsch and
 * Carlson): continuous in value and speed (C1), never overshooting a key, and through middle keys
 * without stopping. They ease out of the first key and into the last, unless that end says
 * "moving", where the curve keeps the speed of its first or last span instead: a move already
 * under way on frame one, or one that carries on past the cut.
 *
 * Subjects and look targets are smoothed by a critically damped spring with velocity
 * feed-forward: suspension jitter is filtered, but a vehicle at speed is followed without the lag
 * a plain spring would leave. It is stepped at a fixed 240 Hz on the shot's own clock, so a run
 * sampled at any frame rate is the same function of time, and two runs of a scene agree.
 *
 * Loaded with CameraPath.ts, only when a path first plays: nothing here is in the first bundle.
 */
import * as THREE from 'three/webgpu'

export type Vec3 = [number, number, number]
/** A key's value: one number, or a vector. */
type Value = number[]

/** A curve over shot seconds: a constant, keys, or keys with how each end moves. */
export type CurveSpec = number | [number, number][] | { keys: [number, number][]; start?: 'still' | 'moving'; end?: 'still' | 'moving' }
export type VecCurveSpec = Vec3 | [number, Vec3][] | { keys: [number, Vec3][]; start?: 'still' | 'moving'; end?: 'still' | 'moving' }

/** What a layer or the look can be tied to: the same references as the other shot types. */
export type RigSubject = 'player' | number | { bot: number }

export interface RigLookSpec {
  /** A vehicle to look at (default: the rig's subject, if it has one). */
  subject?: RigSubject
  /** A fixed point to look at. */
  at?: unknown
  /** Or a second path the look point travels along, timed by `along`. */
  path?: unknown[]
  along?: CurveSpec
  /** Metres added to the look point, in world axes (default [0, 0.8, 0] on a subject, else 0). */
  aim?: VecCurveSpec
  /** Seconds the look point takes to settle on a moving target (critically damped). Default 0.25; 0 is exact. */
  smooth?: number
}

export interface RigSpec {
  /** Seconds the shot lasts; default the last key of any curve. */
  duration?: number
  /** The vehicle the layers and the look refer to unless they name another. */
  subject?: RigSubject
  path?: unknown[]
  along?: CurveSpec
  /** `frame` "heading": `angle` is relative to where the subject points (0 ahead, 90 its left); default "world" (a bearing). */
  orbit?: { subject?: RigSubject; center?: unknown; radius: CurveSpec; height?: CurveSpec; angle?: CurveSpec; frame?: 'heading' | 'world' }
  follow?: { subject?: RigSubject; offset: VecCurveSpec; frame?: 'heading' | 'world' }
  /** Seconds a moving subject's anchor takes to settle (orbit and follow). Default 0.2; 0 is exact. */
  smooth?: number
  crane?: CurveSpec
  dolly?: CurveSpec
  look?: RigLookSpec
  fov?: CurveSpec
  focal?: CurveSpec
  roll?: CurveSpec
  handheld?: boolean | { amount?: number; seed?: number | string; speed?: number }
}

const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v)
function fail(where: string, what: string): never { throw new TypeError(`${where}: ${what}`) }

// --- curves ------------------------------------------------------------------------------------

/**
 * A monotone cubic Hermite curve through keys (Fritsch and Carlson, per component): C1, no
 * overshoot. End slopes are 0 ("still", the default) or the first or last span's slope ("moving").
 */
export class Curve {
  readonly t: number[]
  readonly v: Value[]
  private readonly m: Value[]
  readonly dims: number
  constructor(t: number[], v: Value[], start: 'still' | 'moving' = 'still', end: 'still' | 'moving' = 'still') {
    this.t = t; this.v = v; this.dims = v[0].length
    const n = t.length, d = this.dims
    this.m = v.map(() => new Array(d).fill(0))
    if (n < 2) return
    for (let c = 0; c < d; c++) {
      const h: number[] = [], s: number[] = []
      for (let k = 0; k < n - 1; k++) { h.push(t[k + 1] - t[k]); s.push((v[k + 1][c] - v[k][c]) / (t[k + 1] - t[k])) }
      for (let k = 1; k < n - 1; k++) {
        const a = s[k - 1], b = s[k]
        if (a * b <= 0) { this.m[k][c] = 0; continue }
        const w1 = 2 * h[k] + h[k - 1], w2 = h[k] + 2 * h[k - 1]
        this.m[k][c] = (w1 + w2) / (w1 / a + w2 / b)
      }
      this.m[0][c] = start === 'moving' ? s[0] : 0
      this.m[n - 1][c] = end === 'moving' ? s[n - 2] : 0
    }
  }
  /** The value at `time` (held before the first key and after the last) into `out`. */
  at(time: number, out: number[]): number[] {
    const { t, v, m } = this, n = t.length, d = this.dims
    if (n === 1 || time <= t[0]) { for (let c = 0; c < d; c++) out[c] = v[0][c]; return out }
    if (time >= t[n - 1]) { for (let c = 0; c < d; c++) out[c] = v[n - 1][c]; return out }
    let i = 0
    while (i < n - 2 && time >= t[i + 1]) i++
    const h = t[i + 1] - t[i], s = (time - t[i]) / h, s2 = s * s, s3 = s2 * s
    const h00 = 2 * s3 - 3 * s2 + 1, h10 = s3 - 2 * s2 + s, h01 = -2 * s3 + 3 * s2, h11 = s3 - s2
    for (let c = 0; c < d; c++) out[c] = h00 * v[i][c] + h10 * h * m[i][c] + h01 * v[i + 1][c] + h11 * h * m[i + 1][c]
    return out
  }
  /** The scalar value at `time` (a one-dimensional curve). */
  value(time: number): number { return this.at(time, scalarScratch)[0] }
  get last(): number { return this.t[this.t.length - 1] }
}
const scalarScratch = [0]

/** Read a curve spec. `dims` 1 for a number curve, 3 for a vector curve. */
export function readCurve(spec: unknown, where: string, dims: 1 | 3): Curve {
  const isValue = (x: unknown): boolean => dims === 1 ? finite(x) : Array.isArray(x) && x.length === 3 && x.every(finite)
  const asValue = (x: unknown): Value => dims === 1 ? [x as number] : [...(x as number[])]
  if (isValue(spec)) return new Curve([0], [asValue(spec)])
  const obj = spec && typeof spec === 'object' && !Array.isArray(spec) ? spec as { keys?: unknown; start?: unknown; end?: unknown } : null
  const keys = obj ? obj.keys : spec
  const ends = ['still', 'moving']
  if (obj && obj.start !== undefined && !ends.includes(obj.start as string)) fail(`${where}.start`, 'still or moving')
  if (obj && obj.end !== undefined && !ends.includes(obj.end as string)) fail(`${where}.end`, 'still or moving')
  if (!Array.isArray(keys) || !keys.length) fail(where, dims === 1 ? 'a number, or keys [[t, value], ...]' : '[x, y, z], or keys [[t, [x, y, z]], ...]')
  const pairs = (keys as unknown[]).map((k, j) => {
    if (!Array.isArray(k) || k.length !== 2 || !finite(k[0]) || k[0] < 0 || !isValue(k[1])) fail(`${where}[${j}]`, dims === 1 ? '[t, value]: t seconds from 0' : '[t, [x, y, z]]: t seconds from 0')
    return [k[0] as number, asValue(k[1])] as const
  }).sort((a, b) => a[0] - b[0])
  for (let j = 1; j < pairs.length; j++) if (pairs[j][0] === pairs[j - 1][0]) fail(`${where}[${j}]`, 'two keys at the same time')
  return new Curve(pairs.map((p) => p[0]), pairs.map((p) => p[1]), (obj?.start as 'still' | 'moving') ?? 'still', (obj?.end as 'still' | 'moving') ?? 'still')
}

// --- paths through points ----------------------------------------------------------------------

/** Samples per span for the length table: fine enough that the re-timing's speed steps are < 1%. */
const LENGTH_SAMPLES = 96

/**
 * A centripetal Catmull-Rom spline through points (no cusps or loops on uneven spacing), with a
 * table of its length so it can be travelled at a given share of its length.
 */
export class PointPath {
  private readonly p: THREE.Vector3[]
  private readonly cum: number[] = [0]
  readonly length: number
  constructor(points: Vec3[]) {
    this.p = points.map((q) => new THREE.Vector3(q[0], q[1], q[2]))
    const spans = Math.max(1, this.p.length - 1)
    const prev = new THREE.Vector3(), next = new THREE.Vector3()
    this.point(0, prev)
    for (let i = 1; i <= spans * LENGTH_SAMPLES; i++) {
      this.point(i / (spans * LENGTH_SAMPLES), next)
      this.cum.push(this.cum[i - 1] + next.distanceTo(prev))
      prev.copy(next)
    }
    this.length = this.cum[this.cum.length - 1]
  }
  /** The point at spline parameter u in [0, 1] (spans evenly divided). */
  point(u: number, out: THREE.Vector3): THREE.Vector3 {
    const p = this.p, n = p.length
    if (n === 1) return out.copy(p[0])
    const x = Math.min(Math.max(u, 0), 1) * (n - 1)
    const i = Math.min(Math.floor(x), n - 2), s = x - i
    const p1 = p[i], p2 = p[i + 1]
    // Phantom end points mirror the neighbour, so the spline leaves and arrives along its first and last span.
    const p0 = i > 0 ? p[i - 1] : tmpA.copy(p1).multiplyScalar(2).sub(p2)
    const p3 = i + 2 < n ? p[i + 2] : tmpB.copy(p2).multiplyScalar(2).sub(p1)
    // Centripetal knots (alpha 0.5), Barry and Goldman's pyramid.
    const k = (a: THREE.Vector3, b: THREE.Vector3) => Math.max(Math.sqrt(a.distanceTo(b)), 1e-4)
    const t0 = 0, t1 = t0 + k(p0, p1), t2 = t1 + k(p1, p2), t3 = t2 + k(p2, p3)
    const t = t1 + (t2 - t1) * s
    const lerp = (a: THREE.Vector3, ta: number, b: THREE.Vector3, tb: number, o: THREE.Vector3) => o.copy(a).multiplyScalar((tb - t) / (tb - ta)).addScaledVector(b, (t - ta) / (tb - ta))
    const a1 = lerp(p0, t0, p1, t1, tmpC), a2 = lerp(p1, t1, p2, t2, tmpD), a3 = lerp(p2, t2, p3, t3, tmpE)
    const b1 = lerp(a1, t0, a2, t2, tmpF), b2 = lerp(a2, t1, a3, t3, tmpG)
    return lerp(b1, t1, b2, t2, out)
  }
  /** The point `share` (0 to 1) of the way along the path by length. */
  along(share: number, out: THREE.Vector3): THREE.Vector3 {
    if (this.length === 0) return this.point(0, out)
    const want = Math.min(Math.max(share, 0), 1) * this.length, cum = this.cum
    let lo = 0, hi = cum.length - 1
    while (hi - lo > 1) { const mid = (lo + hi) >> 1; if (cum[mid] <= want) lo = mid; else hi = mid }
    const span = cum[hi] - cum[lo], f = span > 0 ? (want - cum[lo]) / span : 0
    return this.point((lo + f) / (cum.length - 1), out)
  }
}
const tmpA = new THREE.Vector3(), tmpB = new THREE.Vector3(), tmpC = new THREE.Vector3(), tmpD = new THREE.Vector3()
const tmpE = new THREE.Vector3(), tmpF = new THREE.Vector3(), tmpG = new THREE.Vector3()

// --- smoothing ---------------------------------------------------------------------------------

/** The fixed step the smoothing runs at, so any frame rate gives the same motion. */
export const SMOOTH_DT = 1 / 240
/**
 * Metres a second above which a subject's move between two samples is a jump (a cue placing it, a
 * respawn), not motion: it is eased over but never taken as the subject's speed, which would fling
 * the camera after it. Faster than any vehicle in the game.
 */
export const JUMP_SPEED = 150

/**
 * A point that follows a moving target as a critically damped spring with velocity feed-forward:
 * x'' = w^2 (target - x) + 2w (targetVelocity - x'), w = 2 / smooth. A target at constant speed is
 * followed with no lag; jitter faster than `smooth` is filtered. The target's velocity is estimated
 * from its samples and smoothed over the same time.
 */
export class Follower {
  private readonly x = new THREE.Vector3()
  private readonly v = new THREE.Vector3()
  private readonly u = new THREE.Vector3()
  private readonly last = new THREE.Vector3()
  private readonly from = new THREE.Vector3()
  private time = Number.NaN
  private primed = false
  /**
   * @param tile the wrapping world's tile size, metres (0 for none): a target that moves a whole
   * number of tiles between samples crossed the seam, and the follower moves with it (seamJump).
   */
  constructor(private readonly smooth: number, private readonly tile = 0) {}
  /**
   * The world moved by a whole tile at the seam (ChaseCamera.shift, Terrain keepSeam): move the
   * follower's own state with it, so the next sample follows on from the same place on the new copy
   * instead of easing across the world. Velocities are unchanged: a shift is not motion.
   */
  shift(dx: number, dz: number): void {
    this.x.x += dx; this.x.z += dz
    this.last.x += dx; this.last.z += dz
    this.from.x += dx; this.from.z += dz
  }
  /**
   * A target that moved a whole number of tiles since the last sample was re-seated on another copy
   * of the world (a bot kept at its image nearest the player): shift with it. No vehicle covers half
   * a tile (over a kilometre) between two samples, so any such move is a seam jump.
   */
  private seamJump(target: THREE.Vector3): void {
    if (!(this.tile > 0) || !(this.time === this.time)) return
    const kx = Math.round((target.x - this.last.x) / this.tile), kz = Math.round((target.z - this.last.z) / this.tile)
    if (kx || kz) this.shift(kx * this.tile, kz * this.tile)
  }
  /** The smoothed point at `time` for a target now at `target`, into `out`. */
  step(time: number, target: THREE.Vector3, out: THREE.Vector3): THREE.Vector3 {
    if (!Number.isFinite(target.x + target.y + target.z)) return out.copy(this.x)
    if (!(this.smooth > 0) || !Number.isFinite(time)) return out.copy(target)
    if (time >= this.time) this.seamJump(target)
    if (!(time >= this.time) || (time - this.time) > 10) {
      // First sample, clock went back, or a huge clock jump: start settled on the target.
      this.x.copy(target); this.v.set(0, 0, 0); this.u.set(0, 0, 0); this.last.copy(target); this.time = time; this.primed = false
      return out.copy(target)
    }
    const dt = time - this.time
    if (dt > 0) {
      const w = 2 / this.smooth
      const measured = tmpA.copy(target).sub(this.last).multiplyScalar(1 / dt)
      if (measured.length() > JUMP_SPEED) measured.set(0, 0, 0)
      if (!this.primed) {
        // The second sample: the subject was already moving, so start moving with it, not from rest.
        this.u.copy(measured); this.v.copy(measured); this.primed = true
      } else {
        // The target's velocity, smoothed exponentially over `smooth`.
        this.u.lerp(measured, 1 - Math.exp(-dt / this.smooth))
      }
      // Cap sub-step size to <= 0.25 / w so semi-implicit Euler stays unconditionally stable
      // even for very small smooth values (e.g. smooth = 0.001 where w * SMOOTH_DT > 2).
      const maxH = Math.min(SMOOTH_DT, 0.25 / w)
      // If extremely small smooth would require > 2400 sub-steps for this dt, the spring is
      // already > 400 time constants past settled: snap directly to target with measured velocity.
      if (dt / maxH > 2400) {
        this.x.copy(target); this.v.copy(this.u); this.last.copy(target); this.time = time
        return out.copy(this.x)
      }
      // Between samples the target is taken to move in a straight line from where it was, so a
      // subject at constant speed is followed with no lag whatever the frame rate.
      this.from.copy(this.last)
      let done = 0
      while (dt - done > 1e-9) {
        const h = Math.min(maxH, dt - done)
        // The target where this sub-step starts, which is where the point stands: compared at the
        // step's end instead, the point would settle one step ahead of a moving target.
        const goal = tmpD.copy(this.from).lerp(target, done / dt)
        done += h
        tmpB.copy(goal).sub(this.x).multiplyScalar(w * w).addScaledVector(tmpC.copy(this.u).sub(this.v), 2 * w)
        this.v.addScaledVector(tmpB, h)
        this.x.addScaledVector(this.v, h)
      }
      this.last.copy(target)
      this.time = time
    }
    return out.copy(this.x)
  }
}

// --- handheld ----------------------------------------------------------------------------------

/** A seeded number in [0, 1) from a seed and an index (mulberry32 of a string hash). */
function seeded(seed: number | string, index: number): number {
  let h = 2166136261
  for (const ch of `${seed}:${index}`) h = Math.imul(h ^ ch.charCodeAt(0), 16777619)
  h += 0x6d2b79f5
  let t = h
  t = Math.imul(t ^ (t >>> 15), t | 1)
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296
}

/** Slow drift: three incommensurate sines a channel, seeded phases, about +-1 at peak. */
export class Handheld {
  private readonly f: number[] = []
  private readonly ph: number[] = []
  constructor(readonly amount: number, seed: number | string, readonly speed: number) {
    const base = [0.11, 0.27, 0.53]
    for (let i = 0; i < 9; i++) { this.f.push(base[i % 3] * (0.8 + 0.4 * seeded(seed, i))); this.ph.push(seeded(seed, 100 + i) * Math.PI * 2) }
  }
  /** Yaw, pitch and roll offsets in degrees at `time`. */
  at(time: number, out: Vec3): Vec3 {
    for (let c = 0; c < 3; c++) {
      let s = 0
      for (let j = 0; j < 3; j++) { const i = c * 3 + j; s += Math.sin(Math.PI * 2 * this.f[i] * this.speed * time + this.ph[i]) / (j + 1) }
      out[c] = this.amount * s / 1.8333 * (c === 2 ? 0.5 : 1)
    }
    return out
  }
}

// --- the rig -----------------------------------------------------------------------------------

export interface ParsedRig {
  duration: number
  subject: RigSubject | null
  base: { kind: 'path'; path: PointPath; along: Curve }
    | { kind: 'orbit'; subject: RigSubject | null; center: Vec3 | null; radius: Curve; height: Curve; angle: Curve; frame: 'heading' | 'world' }
    | { kind: 'follow'; subject: RigSubject; offset: Curve; frame: 'heading' | 'world' }
  smooth: number
  crane: Curve | null
  dolly: Curve | null
  look: { kind: 'subject'; subject: RigSubject } | { kind: 'point'; at: Vec3 } | { kind: 'path'; path: PointPath; along: Curve }
  aim: Curve
  lookSmooth: number
  fov: Curve | null
  focal: Curve | null
  roll: Curve | null
  handheld: Handheld | null
}

/** Millimetres of a full-frame lens to its vertical field of view in degrees (24 mm tall sensor). */
export const focalToFov = (mm: number): number => 2 * Math.atan(12 / mm) * 180 / Math.PI

export interface RigParseHelpers {
  resolvePoint(spec: unknown, where: string): Vec3
  parseSubject(ref: unknown, where: string): RigSubject | null
}

/** Validate a rig shot and resolve its places. Throws a TypeError naming the bad field. */
export function parseRig(spec: RigSpec, where: string, h: RigParseHelpers): ParsedRig {
  const subject = h.parseSubject(spec.subject, `${where}.subject`)
  const ends: number[] = []
  const curve = (raw: unknown, name: string, dims: 1 | 3 = 1): Curve => { const c = readCurve(raw, `${where}.${name}`, dims); ends.push(c.last); return c }
  const opt = (raw: unknown, name: string): Curve | null => raw === undefined ? null : curve(raw, name)
  const points = (raw: unknown, name: string): PointPath => {
    if (!Array.isArray(raw) || !raw.length) fail(`${where}.${name}`, 'a list of places, at least one')
    return new PointPath(raw.map((p, i) => h.resolvePoint(p, `${where}.${name}[${i}]`)))
  }
  const bases = (['path', 'orbit', 'follow'] as const).filter((k) => spec[k] !== undefined)
  if (bases.length !== 1) fail(where, 'a rig needs exactly one of "path", "orbit" or "follow"')
  let base: ParsedRig['base']
  if (spec.path !== undefined) {
    base = { kind: 'path', path: points(spec.path, 'path'), along: spec.along === undefined ? null! : curve(spec.along, 'along') }
  } else if (spec.orbit !== undefined) {
    const o = spec.orbit
    if (!o || typeof o !== 'object') fail(`${where}.orbit`, '{ radius, height?, angle?, subject? or center? }')
    const os = o.subject !== undefined ? h.parseSubject(o.subject, `${where}.orbit.subject`) : subject
    const center = o.center !== undefined ? h.resolvePoint(o.center, `${where}.orbit.center`) : null
    if (os === null && !center) fail(`${where}.orbit`, 'an orbit needs a subject (its own or the rig\'s) or a center')
    if (o.radius === undefined) fail(`${where}.orbit.radius`, 'metres, a number or keys')
    const oframe = o.frame ?? 'world'
    if (oframe !== 'heading' && oframe !== 'world') fail(`${where}.orbit.frame`, 'heading or world')
    if (oframe === 'heading' && (center || os === null)) fail(`${where}.orbit.frame`, 'heading needs a subject to take the heading of')
    base = { kind: 'orbit', subject: center ? null : os, center, radius: curve(o.radius, 'orbit.radius'), height: curve(o.height ?? 0, 'orbit.height'), angle: curve(o.angle ?? 0, 'orbit.angle'), frame: oframe }
  } else {
    const f = spec.follow!
    if (!f || typeof f !== 'object') fail(`${where}.follow`, '{ offset, subject?, frame? }')
    const fs = f.subject !== undefined ? h.parseSubject(f.subject, `${where}.follow.subject`) : subject
    if (fs === null) fail(`${where}.follow`, 'a follow needs a subject (its own or the rig\'s)')
    if (f.offset === undefined) fail(`${where}.follow.offset`, '[right, up, back] metres, or keys')
    const frame = f.frame ?? 'heading'
    if (frame !== 'heading' && frame !== 'world') fail(`${where}.follow.frame`, 'heading or world')
    base = { kind: 'follow', subject: fs, offset: curve(f.offset, 'follow.offset', 3), frame }
  }
  const lookSpec = spec.look ?? {}
  if (typeof lookSpec !== 'object') fail(`${where}.look`, '{ subject | at | path, aim?, smooth? }')
  let look: ParsedRig['look']
  if (lookSpec.path !== undefined) look = { kind: 'path', path: points(lookSpec.path, 'look.path'), along: lookSpec.along === undefined ? null! : curve(lookSpec.along, 'look.along') }
  else if (lookSpec.at !== undefined) look = { kind: 'point', at: h.resolvePoint(lookSpec.at, `${where}.look.at`) }
  else {
    const ls = lookSpec.subject !== undefined ? h.parseSubject(lookSpec.subject, `${where}.look.subject`)
      : base.kind === 'orbit' && base.subject !== null ? base.subject : base.kind === 'follow' ? base.subject : subject
    if (ls === null) {
      if (base.kind === 'orbit' && base.center) look = { kind: 'point', at: base.center }
      else fail(`${where}.look`, 'say what to look at: a subject, "at" a place, or a "path"')
    } else look = { kind: 'subject', subject: ls }
  }
  const aim = curve(lookSpec.aim ?? (look.kind === 'subject' ? [0, 0.8, 0] : [0, 0, 0]), 'look.aim', 3)
  const smoothOf = (raw: unknown, name: string, dflt: number) => {
    const s = raw ?? dflt
    if (!finite(s) || s < 0 || s > 10) fail(`${where}.${name}`, 'seconds, 0 to 10')
    return s
  }
  if (spec.fov !== undefined && spec.focal !== undefined) fail(where, 'give "fov" or "focal", not both')
  const fov = opt(spec.fov, 'fov'), focal = opt(spec.focal, 'focal')
  for (const [c, name, lo, hi] of [[fov, 'fov', 1, 179], [focal, 'focal', 4, 2000]] as const) {
    if (c && c.v.some((v) => v[0] <= lo || v[0] >= hi)) fail(`${where}.${name}`, `${name === 'fov' ? 'degrees' : 'millimetres'} between ${lo} and ${hi}`)
  }
  let handheld: Handheld | null = null
  if (spec.handheld) {
    const hh = spec.handheld === true ? {} : spec.handheld
    const amount = hh.amount ?? 0.4, speed = hh.speed ?? 1
    if (!finite(amount) || amount < 0 || amount > 5) fail(`${where}.handheld.amount`, 'degrees, 0 to 5')
    if (!finite(speed) || speed <= 0 || speed > 10) fail(`${where}.handheld.speed`, 'more than 0, at most 10')
    handheld = new Handheld(amount, hh.seed ?? 'mira', speed)
  }
  const crane = opt(spec.crane, 'crane'), dolly = opt(spec.dolly, 'dolly'), roll = opt(spec.roll, 'roll')
  const smooth = smoothOf(spec.smooth, 'smooth', 0.2), lookSmooth = smoothOf(lookSpec.smooth, 'look.smooth', 0.25)
  const last = Math.max(0, ...ends)
  const duration = spec.duration ?? last
  if (!finite(duration) || duration < 0) fail(`${where}.duration`, 'seconds, 0 or more')
  if ((base.kind === 'path' && !base.along) || (look.kind === 'path' && !look.along)) {
    if (!(duration > 0)) fail(where, 'a path with no "along" keys needs a "duration" to travel it in')
  }
  // A path with no `along` is travelled once over the shot, easing out and in.
  const travel = () => new Curve([0, duration], [[0], [1]])
  if (base.kind === 'path' && !base.along) base.along = travel()
  if (look.kind === 'path' && !look.along) look.along = travel()
  return { duration, subject, base, smooth, crane, dolly, look, aim, lookSmooth, fov, focal, roll, handheld }
}

/** A subject's drawn centre and frame: `pos` and `quat` written, false when the subject is gone. */
export type SubjectPoser = (ref: RigSubject, frame: 'heading' | 'world', pos: THREE.Vector3, quat: THREE.Quaternion) => boolean

export interface RigPose { position: THREE.Vector3; target: THREE.Vector3; fov: number; roll: number }

const anchor = new THREE.Vector3(), frameQuat = new THREE.Quaternion(), lookRaw = new THREE.Vector3()
const vec3: number[] = [0, 0, 0], drift: Vec3 = [0, 0, 0], toward = new THREE.Vector3(), side = new THREE.Vector3()
const UP = new THREE.Vector3(0, 1, 0)

/** One playing rig: the smoothing state of its anchor and its look. */
export class RigPlayer {
  private readonly anchorFollow: Follower
  private readonly lookFollow: Follower
  /** A heading orbit's subject's forward direction, smoothed like the anchor (as a point 10 m out). */
  private readonly headingFollow: Follower
  /** @param tile the wrapping world's tile size in metres, for seam jumps (0 for none). */
  constructor(readonly rig: ParsedRig, tile = 0) {
    this.anchorFollow = new Follower(rig.smooth, tile)
    this.lookFollow = new Follower(rig.lookSmooth, tile)
    // A direction, not a place: never shifted.
    this.headingFollow = new Follower(rig.smooth)
  }

  /** The world moved a whole tile at the seam: the rig's smoothed anchor and look move with it. */
  shift(dx: number, dz: number): void {
    this.anchorFollow.shift(dx, dz)
    this.lookFollow.shift(dx, dz)
  }

  /** The pose `time` seconds into the shot. False when a subject it needs is gone. */
  sample(time: number, poser: SubjectPoser, fallbackFov: number, out: RigPose): boolean {
    const rig = this.rig, t = Math.min(Math.max(time, 0), rig.duration > 0 ? rig.duration : time)
    const base = rig.base
    // Base position.
    if (base.kind === 'path') base.path.along(base.along.value(t), out.position)
    else if (base.kind === 'orbit') {
      let heading = 0
      if (base.subject !== null) {
        if (!poser(base.subject, base.frame, lookRaw, frameQuat)) return false
        this.anchorFollow.step(time, lookRaw, anchor)
        if (base.frame === 'heading') {
          // The heading frame turns -Z (heading 0) to where the subject points.
          toward.set(0, 0, -10).applyQuaternion(frameQuat)
          this.headingFollow.step(time, toward, toward)
          heading = Math.atan2(-toward.x, -toward.z)
        }
      } else anchor.set(base.center![0], base.center![1], base.center![2])
      const a = heading + base.angle.value(t) * Math.PI / 180, r = base.radius.value(t)
      out.position.set(anchor.x - Math.sin(a) * r, anchor.y + base.height.value(t), anchor.z - Math.cos(a) * r)
    } else {
      if (!poser(base.subject, base.frame, lookRaw, frameQuat)) return false
      this.anchorFollow.step(time, lookRaw, anchor)
      base.offset.at(t, vec3)
      out.position.set(vec3[0], vec3[1], vec3[2]).applyQuaternion(frameQuat).add(anchor)
    }
    if (rig.crane) out.position.y += rig.crane.value(t)
    // Look target, smoothed.
    const look = rig.look
    if (look.kind === 'subject') {
      if (!poser(look.subject, 'world', lookRaw, frameQuat)) return false
    } else if (look.kind === 'point') lookRaw.set(look.at[0], look.at[1], look.at[2])
    else look.path.along(look.along.value(t), lookRaw)
    rig.aim.at(t, vec3)
    lookRaw.x += vec3[0]; lookRaw.y += vec3[1]; lookRaw.z += vec3[2]
    if (look.kind === 'subject') this.lookFollow.step(time, lookRaw, out.target)
    else out.target.copy(lookRaw)
    // Dolly along the line to the look target, never through it.
    if (rig.dolly) {
      toward.copy(out.target).sub(out.position)
      const dist = toward.length()
      if (dist > 1e-6) out.position.addScaledVector(toward, Math.min(rig.dolly.value(t), dist - 0.5) / dist)
    }
    out.fov = rig.fov ? rig.fov.value(t) : rig.focal ? focalToFov(rig.focal.value(t)) : fallbackFov
    out.roll = rig.roll ? rig.roll.value(t) : 0
    // Handheld: turn the aim by a fraction of a degree about the lens.
    if (rig.handheld) {
      rig.handheld.at(time, drift)
      toward.copy(out.target).sub(out.position)
      const dist = toward.length()
      if (dist > 1e-6) {
        side.crossVectors(toward, UP)
        if (side.lengthSq() < 1e-12) side.set(1, 0, 0)
        side.normalize()
        toward.applyAxisAngle(UP, drift[0] * Math.PI / 180).applyAxisAngle(side, drift[1] * Math.PI / 180)
        out.target.copy(out.position).add(toward)
      }
      out.roll += drift[2]
    }
    return true
  }
}
