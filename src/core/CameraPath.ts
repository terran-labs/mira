/**
 * Camera paths for filmed shots (issue 535, capture mode).
 *
 * A path is plain JSON: a list of shots, each cut in hard at its start time, each with
 * keyframes over simulation time. ChaseCamera applies the sampled pose exactly, with no
 * easing toward it, so a capture rendered slower than real time still lands every frame
 * where the scene file says. `window.mira.camera.playPath(path)` starts one.
 *
 * Shot types:
 *   free    lens and look target in world space ("position", "target")
 *   follow  lens at an offset from a vehicle, in its heading frame, its full frame or the world
 *   orbit   lens circling a point or a vehicle ("radius", "height", "angle")
 *   track   lens on its own keyed path (fixed or moving), always aimed at a vehicle
 *   rig     long smooth moves built from layers (cameraRig.ts, issue 619): a spline path timed
 *           by an eased share of its length, or an orbit or follow of a moving subject; crane
 *           and dolly on top; a damped look-at; a lens curve; optional handheld drift
 *
 * Interpolation: position-like channels (position, target, offset, aim) run through a
 * Catmull-Rom spline over the key times, at even pace unless a key says `ease`. Field of
 * view, roll, radius, height and angle ease in and out of each key unless a key says
 * `"ease": "linear"`. A channel no key gives takes its default.
 *
 * Places may be world coordinates, `[x, z]` on the surface, or a landmark (see
 * `resolvePoint`): the volcano's summit, a bearing on its rim, a spawn pad. Landmarks are
 * resolved once when the path starts, so the path costs nothing per frame beyond the spline.
 *
 * Time is the caller's simulation time (Game.time, blended by the render alpha), never wall
 * time. Nothing here reads a clock.
 */
import * as THREE from 'three/webgpu'
import { camPathClearance, pathBotSource, type PathSubject } from './cameraPathShared'
import { parseRig, RigPlayer, type ParsedRig, type RigSpec } from './cameraRig'

export type Vec3 = [number, number, number]

/** Heading and bearing convention, shared with Vehicle.teleport: radians about +Y, 0 faces -Z. */
export function forwardOf(heading: number): { x: number; z: number } {
  return { x: -Math.sin(heading), z: -Math.cos(heading) }
}
/** Heading in the same convention from a body rotation. */
export function headingOf(q: { x: number; y: number; z: number; w: number }): number {
  return Math.atan2(2 * (q.x * q.z + q.w * q.y), 1 - 2 * (q.x * q.x + q.y * q.y))
}

/**
 * A place given relative to something the world already knows. Bearings are degrees in the
 * heading convention (0 faces -Z, 90 faces -X). `out` is metres along the bearing: from the
 * caldera's rim for "rim", from the landmark for the rest. `up` is metres above the surface
 * (ground or liquid, whichever is higher) at the resolved point; `y` an absolute height
 * instead.
 *   origin   (0, 0)
 *   summit   centre of the main volcano's caldera (Terrain.summit)
 *   rim      the caldera rim's ring road at `bearing`
 *   landing  the summit road's arrival on the rim, where the world has one
 *   spawn    spawn pad `index` (Terrain.spawnPoint)
 *   road     `along` metres along the first road of kind `road` (default "volcano", which
 *            climbs to the rim), negative from its far end; `bearing` is then ignored and
 *            `out` and `right` are taken in the road's direction of travel there
 */
export interface LandmarkPoint {
  /** Omitted: `x` and `z` are world coordinates (with `up` or `y` for the height). */
  landmark?: 'origin' | 'summit' | 'rim' | 'landing' | 'spawn' | 'road'
  x?: number
  z?: number
  road?: string
  along?: number
  bearing?: number
  out?: number
  /** Metres to the right of the bearing, after `out`. */
  right?: number
  up?: number
  y?: number
  index?: number
}
export type PointSpec = Vec3 | [number, number] | LandmarkPoint

export interface LandmarkTerrain {
  heightAt(x: number, z: number): number
  liquidHeightAt?(x: number, z: number): number | null | undefined
  viewHeightAt?(x: number, z: number, y: number): number
  summit?(): { x: number; z: number; rimRadius: number; rimHeight: number; landing?: { x: number; y: number; z: number } } | null
  spawnPoint?(index: number): { position: { x: number; y: number; z: number }; heading: number }
  roadPaths?(): readonly { kind: string; points: readonly { x: number; y: number; z: number }[] }[]
  /** The wrapping world's tile size, metres: a subject moving a whole tile crossed the seam. */
  readonly size?: number
}

/** The point `along` metres down a polyline (negative from its far end) and the travel heading there. */
export function alongRoad(points: readonly { x: number; z: number }[], along: number): { x: number; z: number; heading: number } {
  const n = points.length
  let total = 0
  for (let i = 1; i < n; i++) total += Math.hypot(points[i].x - points[i - 1].x, points[i].z - points[i - 1].z)
  let d = Math.max(0, Math.min(total, along < 0 ? total + along : along))
  for (let i = 1; i < n; i++) {
    const a = points[i - 1], b = points[i], len = Math.hypot(b.x - a.x, b.z - a.z)
    if (d <= len || i === n - 1) {
      const s = len > 0 ? Math.min(1, d / len) : 0
      return { x: a.x + (b.x - a.x) * s, z: a.z + (b.z - a.z) * s, heading: Math.atan2(-(b.x - a.x), -(b.z - a.z)) }
    }
    d -= len
  }
  return { x: points[0].x, z: points[0].z, heading: 0 }
}

/** The higher of ground and liquid at (x, z). */
export function surfaceAt(terrain: LandmarkTerrain, x: number, z: number): number {
  const ground = terrain.heightAt(x, z)
  const liquid = terrain.liquidHeightAt?.(x, z)
  return liquid != null && Number.isFinite(liquid) && liquid > ground ? liquid : ground
}

const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v)
function fail(where: string, what: string): never { throw new TypeError(`${where}: ${what}`) }

/** Resolve a place to world coordinates. Throws a TypeError naming `where` when it cannot. */
export function resolvePoint(spec: PointSpec, terrain: LandmarkTerrain, where = 'point'): Vec3 {
  if (Array.isArray(spec)) {
    if (spec.length === 3 && spec.every(finite)) return [spec[0], spec[1], spec[2]]
    if (spec.length === 2 && spec.every(finite)) {
      const y = surfaceAt(terrain, spec[0], spec[1])
      if (!finite(y)) fail(where, 'no finite surface height there')
      return [spec[0], y, spec[1]]
    }
    fail(where, 'expected [x, y, z] or [x, z] of finite numbers')
  }
  if (!spec || typeof spec !== 'object') fail(where, 'expected an array or a landmark object')
  let bearing = finite(spec.bearing) ? spec.bearing * Math.PI / 180 : 0
  const out = finite(spec.out) ? spec.out : 0
  let x = 0, z = 0
  switch (spec.landmark) {
    case undefined:
      if (!finite(spec.x) || !finite(spec.z)) fail(where, 'a place object needs a "landmark", or finite "x" and "z"')
      x = spec.x; z = spec.z
      break
    case 'origin': break
    case 'summit': case 'rim': case 'landing': {
      const s = terrain.summit?.()
      if (!s) fail(where, `this world has no volcano summit for landmark "${spec.landmark}"`)
      if (spec.landmark === 'landing') {
        if (!s.landing) fail(where, 'this world\'s volcano has no landing')
        x = s.landing.x; z = s.landing.z
      } else { x = s.x; z = s.z }
      if (spec.landmark === 'rim') {
        const f = forwardOf(bearing)
        x += f.x * s.rimRadius; z += f.z * s.rimRadius
      }
      break
    }
    case 'road': {
      const kind = spec.road ?? 'volcano'
      const road = terrain.roadPaths?.().find(r => r.kind === kind)
      if (!road || road.points.length < 2) fail(where, `this world has no "${kind}" road`)
      const p = alongRoad(road.points, finite(spec.along) ? spec.along : 0)
      x = p.x; z = p.z; bearing = p.heading
      break
    }
    case 'spawn': {
      if (!terrain.spawnPoint) fail(where, 'this world has no spawn pads')
      const index = spec.index ?? 0
      if (!Number.isInteger(index) || index < 0) fail(where, 'a spawn "index" must be a whole number, 0 or more')
      const p = terrain.spawnPoint(index).position
      x = p.x; z = p.z
      break
    }
    default: fail(where, `unknown landmark "${String((spec as { landmark?: unknown }).landmark)}"`)
  }
  const f = forwardOf(bearing)
  const right = finite(spec.right) ? spec.right : 0
  // Right of a heading h is forward(h - 90 degrees): (cos h, -sin h).
  x += f.x * out + Math.cos(bearing) * right
  z += f.z * out - Math.sin(bearing) * right
  for (const [name, v] of [['bearing', spec.bearing], ['out', spec.out], ['right', spec.right], ['up', spec.up], ['y', spec.y], ['along', spec.along]] as const) {
    if (v !== undefined && !finite(v)) fail(where, `"${name}" must be a finite number`)
  }
  const y = finite(spec.y) ? spec.y : surfaceAt(terrain, x, z) + (finite(spec.up) ? spec.up : 0)
  if (!finite(x) || !finite(y) || !finite(z)) fail(where, 'did not resolve to a finite place in this world')
  return [x, y, z]
}

// The subject type, the bots' registry and the clearance parameter load with every page
// (cameraPathShared.ts); this module loads with the first path.
export { camPathClearance, pathBotSource, setPathBotSource, type PathSubject } from './cameraPathShared'
/** 'player', a bot's index in BotManager.vehicles, or `{ "bot": n }`. */
export type SubjectRef = 'player' | number | { bot: number }


export type Ease = 'linear' | 'in' | 'out' | 'inOut'
export interface CameraKey {
  /** Seconds from the start of the shot. */
  t: number
  /** free, track: where the lens is. */
  position?: PointSpec
  /** free, orbit without a subject: what it looks at. */
  target?: PointSpec
  /** follow: the lens's offset from the subject, [right, up, back] metres in the shot's frame. */
  offset?: Vec3
  /** follow, orbit, track: the look point's offset from the subject (or orbit centre), same frame. */
  aim?: Vec3
  /** orbit: metres from the centre, metres above it, and bearing in degrees (heading convention). */
  radius?: number
  height?: number
  angle?: number
  /** Vertical field of view, degrees. */
  fov?: number
  /** Degrees about the view axis; positive banks the camera left (three's rotateZ). */
  roll?: number
  /** How the segment from this key to the next is timed. */
  ease?: Ease
}
export interface CameraShot extends Omit<RigSpec, 'subject'> {
  /** Seconds from the start of the path at which this shot cuts in. Default 0. */
  at?: number
  type: 'free' | 'follow' | 'orbit' | 'track' | 'rig'
  subject?: SubjectRef
  /** follow and track: frame of `offset` and `aim`. Default 'heading' (the subject's yaw only). */
  frame?: 'heading' | 'vehicle' | 'world'
  /** orbit without a subject: the centre. */
  center?: PointSpec
  /** Every type but rig: the keys. A rig shot is described by its layers instead (cameraRig.ts). */
  keys?: CameraKey[]
}
export interface CameraPathSafety {
  /** Keep the lens `clearance` above the ground. Default true. */
  ground?: boolean
  /** Keep the lens `clearance` above water and lava. Default true; off for underwater and through-surface moves. */
  liquid?: boolean
  /** Metres. Default camera.pathClearance. */
  clearance?: number
}
export interface CameraPathSpec extends Omit<RigSpec, 'subject'> {
  /** Shots, cut in hard at their `at`. Or give one shot's `type`, `subject`, `keys`... at the top level. */
  shots?: CameraShot[]
  type?: CameraShot['type']
  subject?: SubjectRef
  frame?: CameraShot['frame']
  center?: PointSpec
  keys?: CameraKey[]
  /** Seconds. Default: the end of the last shot's last key. */
  duration?: number
  /** After `duration`: hold the last pose until stopPath (default) or hand back to the chase camera. */
  end?: 'hold' | 'release'
  /** true (default), false (no clamps) or per-surface settings. */
  safety?: boolean | CameraPathSafety
  /** Field of view when no key gives one. Default 50. */
  fov?: number
}


type VecChannel = 'position' | 'target' | 'offset' | 'aim'
type NumChannel = 'radius' | 'height' | 'angle' | 'fov' | 'roll'
interface VecTrack { t: number[]; v: Vec3[]; ease: (Ease | undefined)[] }
interface NumTrack { t: number[]; v: number[]; ease: (Ease | undefined)[] }
interface ParsedShot {
  at: number
  end: number
  type: CameraShot['type']
  subject: SubjectRef | null
  frame: 'heading' | 'vehicle' | 'world'
  center: Vec3 | null
  vec: Partial<Record<VecChannel, VecTrack>>
  num: Partial<Record<NumChannel, NumTrack>>
  /** A rig shot's layers (cameraRig.ts); the tracks above are empty. */
  rig: ParsedRig | null
}
export interface ParsedCameraPath {
  shots: ParsedShot[]
  duration: number
  end: 'hold' | 'release'
  ground: boolean
  liquid: boolean
  clearance: number | null
  fov: number
}

const VEC: readonly VecChannel[] = ['position', 'target', 'offset', 'aim']
const NUM: readonly NumChannel[] = ['radius', 'height', 'angle', 'fov', 'roll']
const EASES: readonly Ease[] = ['linear', 'in', 'out', 'inOut']

function parseSubject(ref: unknown, where: string): SubjectRef | null {
  if (ref === undefined || ref === null) return null
  if (ref === 'player') return 'player'
  if (typeof ref === 'number' && Number.isInteger(ref) && ref >= 0) return ref
  if (typeof ref === 'object' && Number.isInteger((ref as { bot?: unknown }).bot) && (ref as { bot: number }).bot >= 0) return { bot: (ref as { bot: number }).bot }
  return fail(where, 'subject must be "player", a bot index or { "bot": n }')
}

/** Validate a path and resolve every place in it. Throws a TypeError naming the bad field. */
export function parseCameraPath(spec: CameraPathSpec, terrain: LandmarkTerrain): ParsedCameraPath {
  if (!spec || typeof spec !== 'object') fail('path', 'expected an object')
  const rawShots: CameraShot[] = Array.isArray(spec.shots) ? spec.shots
    // A rig at the top level carries all its layers; the other types only these fields.
    : spec.type === 'rig' ? [{ ...spec, at: 0, type: 'rig' } as CameraShot]
    : spec.type ? [{ at: 0, type: spec.type, subject: spec.subject, frame: spec.frame, center: spec.center, keys: spec.keys ?? [] }]
      : fail('path', 'give "shots", or a single shot\'s "type" and "keys"')
  if (!rawShots.length) fail('path.shots', 'at least one shot')
  const shots: ParsedShot[] = rawShots.map((s, i) => {
    const where = `path.shots[${i}]`
    if (!['free', 'follow', 'orbit', 'track', 'rig'].includes(s?.type)) fail(`${where}.type`, 'one of free, follow, orbit, track, rig')
    const at = s.at ?? 0
    if (!finite(at) || at < 0) fail(`${where}.at`, 'a time in seconds, 0 or more')
    if (s.type === 'rig') {
      const rig = parseRig(s as RigSpec, where, {
        resolvePoint: (p, w) => resolvePoint(p as PointSpec, terrain, w),
        parseSubject: (r, w) => parseSubject(r, w),
      })
      return { at, end: at + rig.duration, type: 'rig' as const, subject: rig.subject, frame: 'world' as const, center: null, vec: {}, num: {}, rig }
    }
    if (!Array.isArray(s.keys) || !s.keys.length) fail(`${where}.keys`, 'at least one key')
    const rawKeys = s.keys
    const subject = parseSubject(s.subject, `${where}.subject`)
    if ((s.type === 'follow' || s.type === 'track') && subject === null) fail(`${where}.subject`, `a ${s.type} shot needs a subject`)
    const frame = s.frame ?? (s.type === 'follow' ? 'heading' : 'world')
    if (!['heading', 'vehicle', 'world'].includes(frame)) fail(`${where}.frame`, 'one of heading, vehicle, world')
    const center = s.center !== undefined ? resolvePoint(s.center, terrain, `${where}.center`) : null
    if (s.type === 'orbit' && !center && subject === null) fail(where, 'an orbit needs a center or a subject')
    const keys = [...rawKeys].map((k, j) => {
      if (!k || !finite(k.t) || k.t < 0) fail(`${where}.keys[${j}].t`, 'a time in seconds, 0 or more')
      if (k.ease !== undefined && !EASES.includes(k.ease)) fail(`${where}.keys[${j}].ease`, EASES.join(', '))
      return k
    }).sort((a, b) => a.t - b.t)
    const vec: ParsedShot['vec'] = {}, num: ParsedShot['num'] = {}
    for (const ch of VEC) {
      const track: VecTrack = { t: [], v: [], ease: [] }
      keys.forEach((k, j) => {
        const raw = k[ch]
        if (raw === undefined) return
        const v = ch === 'offset' || ch === 'aim'
          ? (Array.isArray(raw) && raw.length === 3 && raw.every(finite) ? [raw[0], raw[1], raw[2]] as Vec3 : fail(`${where}.keys[${j}].${ch}`, '[x, y, z] of finite numbers'))
          : resolvePoint(raw as PointSpec, terrain, `${where}.keys[${j}].${ch}`)
        track.t.push(k.t); track.v.push(v); track.ease.push(k.ease)
      })
      if (track.t.length) vec[ch] = track
    }
    for (const ch of NUM) {
      const track: NumTrack = { t: [], v: [], ease: [] }
      keys.forEach((k, j) => {
        const raw = k[ch]
        if (raw === undefined) return
        if (!finite(raw)) fail(`${where}.keys[${j}].${ch}`, 'a finite number')
        if (ch === 'fov' && (raw <= 1 || raw >= 179)) fail(`${where}.keys[${j}].fov`, 'degrees between 1 and 179')
        track.t.push(k.t); track.v.push(raw); track.ease.push(k.ease)
      })
      if (track.t.length) num[ch] = track
    }
    if (s.type === 'free' && (!vec.position || !vec.target)) fail(where, 'a free shot needs "position" and "target" keys')
    if (s.type === 'track' && !vec.position) fail(where, 'a track shot needs "position" keys')
    if (s.type === 'follow' && !vec.offset) fail(where, 'a follow shot needs "offset" keys')
    if (s.type === 'orbit' && !num.radius) fail(where, 'an orbit needs "radius" keys')
    return { at, end: at + keys[keys.length - 1].t, type: s.type, subject, frame, center, vec, num, rig: null }
  }).sort((a, b) => a.at - b.at)
  const last = shots[shots.length - 1]
  const duration = spec.duration ?? Math.max(last.end, last.at)
  if (!finite(duration) || duration < 0) fail('path.duration', 'seconds, 0 or more')
  const end = spec.end ?? 'hold'
  if (end !== 'hold' && end !== 'release') fail('path.end', 'hold or release')
  const safety = spec.safety ?? true
  const ground = typeof safety === 'boolean' ? safety : safety.ground ?? true
  const liquid = typeof safety === 'boolean' ? safety : safety.liquid ?? true
  const clearance = typeof safety === 'object' && safety.clearance !== undefined ? safety.clearance : null
  if (clearance !== null && (!finite(clearance) || clearance < 0)) fail('path.safety.clearance', 'metres, 0 or more')
  const fov = spec.fov ?? 50
  if (!finite(fov) || fov <= 1 || fov >= 179) fail('path.fov', 'degrees between 1 and 179')
  return { shots, duration, end, ground, liquid, clearance, fov }
}

function eased(s: number, ease: Ease): number {
  switch (ease) {
    case 'linear': return s
    case 'in': return s * s
    case 'out': return s * (2 - s)
    default: return s * s * (3 - 2 * s)
  }
}
/** Index i of the segment [t[i], t[i+1]] holding `time`, or -1 before the first key, n-1 after the last. */
function segment(t: readonly number[], time: number): number {
  if (time <= t[0]) return -1
  for (let i = 0; i < t.length - 1; i++) if (time < t[i + 1]) return i
  return t.length - 1
}
/** Catmull-Rom over non-uniform key times (Hermite with central-difference tangents, one-sided at the ends). */
function sampleVec(track: VecTrack, time: number, out: Vec3): Vec3 {
  const { t, v } = track, n = t.length, i = segment(t, time)
  if (i < 0 || n === 1) { out[0] = v[0][0]; out[1] = v[0][1]; out[2] = v[0][2]; return out }
  if (i >= n - 1) { const l = v[n - 1]; out[0] = l[0]; out[1] = l[1]; out[2] = l[2]; return out }
  const h = t[i + 1] - t[i]
  const s = eased(h > 0 ? (time - t[i]) / h : 1, track.ease[i] ?? 'linear')
  const s2 = s * s, s3 = s2 * s
  const h00 = 2 * s3 - 3 * s2 + 1, h10 = s3 - 2 * s2 + s, h01 = -2 * s3 + 3 * s2, h11 = s3 - s2
  const a = i > 0 ? i - 1 : i, b = i + 2 < n ? i + 2 : i + 1
  const ta = t[i + 1] - t[a], tb = t[b] - t[i]
  for (let c = 0; c < 3; c++) {
    const m0 = ta > 0 ? (v[i + 1][c] - v[a][c]) / ta * h : 0
    const m1 = tb > 0 ? (v[b][c] - v[i][c]) / tb * h : 0
    out[c] = h00 * v[i][c] + h10 * m0 + h01 * v[i + 1][c] + h11 * m1
  }
  return out
}
function sampleNum(track: NumTrack, time: number): number {
  const { t, v } = track, n = t.length, i = segment(t, time)
  if (i < 0 || n === 1) return v[0]
  if (i >= n - 1) return v[n - 1]
  const h = t[i + 1] - t[i]
  const s = eased(h > 0 ? (time - t[i]) / h : 1, track.ease[i] ?? 'inOut')
  return v[i] + (v[i + 1] - v[i]) * s
}

export interface CameraPose { position: THREE.Vector3; target: THREE.Vector3; fov: number; roll: number }
export interface PathContext {
  terrain: LandmarkTerrain
  /** The player's vehicle (ChaseCamera's own). */
  player: PathSubject | null
  /** Render blend between the last two physics steps, for the subject's drawn pose. */
  alpha: number
}

const scratchVec: Vec3 = [0, 0, 0]
const ZERO: Vec3 = [0, 0, 0]
const scratchVec2: Vec3 = [0, 0, 0]
const subjectPos = new THREE.Vector3()
const subjectQuat = new THREE.Quaternion()
/** The subject's drawn orientation (Vehicle.drawnQuaternion), between its last two physics steps. */
const drawnQuat = new THREE.Quaternion()
const local = new THREE.Vector3()

/**
 * A path being played. `sample(time)` writes the pose for `time` seconds after its start into
 * `out` and returns false when a shot's subject is missing (the caller then holds the last pose).
 */
export class CameraPathPlayer {
  /** World shift accumulated by a wrapping world's seam (ChaseCamera.shift). */
  private shiftX = 0
  private shiftZ = 0
  /** A rig shot's smoothing state, one player per rig shot, made when it first plays. */
  private readonly rigs = new Map<ParsedShot, RigPlayer>()
  /**
   * @param clock the path's own seconds while it returns a finite number (a filmed shot's camera
   * clock, issue 619); otherwise the caller's simulation time from `start`.
   */
  constructor(readonly path: ParsedCameraPath, readonly start: number, readonly clock: (() => number) | null = null) {}

  /**
   * The world moved a whole tile at the seam (ChaseCamera.shift): fixed places shift with it, and
   * every rig's smoothing state too, in the same step, so the camera's pose relative to a subject
   * that crossed is continuous rather than eased across the world (issue 619).
   */
  shift(dx: number, dz: number): void {
    this.shiftX += dx; this.shiftZ += dz
    for (const rig of this.rigs.values()) rig.shift(dx, dz)
  }

  shotAt(time: number): ParsedShot {
    const shots = this.path.shots
    let shot = shots[0]
    for (let i = 1; i < shots.length; i++) if (time >= shots[i].at) shot = shots[i]
    return shot
  }

  private subject(ref: SubjectRef | null, ctx: PathContext): PathSubject | null {
    if (ref === null) return null
    const found = ref === 'player' ? ctx.player : pathBotSource()?.()[typeof ref === 'number' ? ref : ref.bot] ?? null
    return found && found.body.isValid() ? found : null
  }

  /** Subject's drawn centre into subjectPos and its frame into subjectQuat (identity for 'world'). */
  private subjectPose(subject: PathSubject, frame: ParsedShot['frame'], alpha: number): void {
    if (subject.drawnCentre) subject.drawnCentre(alpha, subjectPos)
    else subjectPos.copy(subject.object.position)
    if (frame === 'world') subjectQuat.identity()
    else {
      const q = subject.drawnQuaternion ? subject.drawnQuaternion(alpha, drawnQuat) : subject.body.rotation()
      if (frame === 'vehicle') subjectQuat.set(q.x, q.y, q.z, q.w)
      else subjectQuat.setFromAxisAngle(local.set(0, 1, 0), headingOf(q))
    }
  }

  sample(time: number, ctx: PathContext, out: CameraPose): boolean {
    const path = this.path
    const shot = this.shotAt(time)
    const u = Math.max(0, time - shot.at)
    const sx = this.shiftX, sz = this.shiftZ
    const vec = (ch: VecChannel, fallback: Vec3 | null): Vec3 | null => {
      const track = shot.vec[ch]
      if (!track) return fallback
      return sampleVec(track, u, ch === 'target' ? scratchVec2 : scratchVec)
    }
    const num = (ch: NumChannel, fallback: number): number => {
      const track = shot.num[ch]
      return track ? sampleNum(track, u) : fallback
    }
    if (shot.rig) {
      let rig = this.rigs.get(shot)
      if (!rig) this.rigs.set(shot, rig = new RigPlayer(shot.rig, ctx.terrain.size ?? 0))
      const poser = (ref: SubjectRef, frame: 'heading' | 'world', pos: THREE.Vector3, quat: THREE.Quaternion): boolean => {
        const found = this.subject(ref, ctx)
        if (!found) return false
        this.subjectPose(found, frame, ctx.alpha)
        pos.copy(subjectPos); quat.copy(subjectQuat)
        return true
      }
      if (!rig.sample(u, poser, path.fov, out)) return false
      // A wrapping world's seam: fixed places shift with it; subjects already carry it.
      if (sx || sz) {
        const r = shot.rig
        if (r.base.kind === 'path' || (r.base.kind === 'orbit' && r.base.subject === null)) { out.position.x += sx; out.position.z += sz }
        if (r.look.kind !== 'subject') { out.target.x += sx; out.target.z += sz }
      }
      return this.keepClear(out, ctx)
    }
    const subject = this.subject(shot.subject, ctx)
    if (shot.subject !== null && !subject) return false
    if (subject) this.subjectPose(subject, shot.frame, ctx.alpha)
    switch (shot.type) {
      case 'free': {
        const p = vec('position', null)!
        out.position.set(p[0] + sx, p[1], p[2] + sz)
        const t = vec('target', null)!
        out.target.set(t[0] + sx, t[1], t[2] + sz)
        break
      }
      case 'follow': {
        const o = vec('offset', null)!
        out.position.copy(local.set(o[0], o[1], o[2]).applyQuaternion(subjectQuat)).add(subjectPos)
        const a = vec('aim', ZERO)!
        out.target.copy(local.set(a[0], a[1], a[2]).applyQuaternion(subjectQuat)).add(subjectPos)
        break
      }
      case 'track': {
        const p = vec('position', null)!
        out.position.set(p[0] + sx, p[1], p[2] + sz)
        const a = vec('aim', ZERO)!
        out.target.copy(local.set(a[0], a[1], a[2]).applyQuaternion(subjectQuat)).add(subjectPos)
        break
      }
      case 'orbit': {
        const centre = subject ? subjectPos : local.set(shot.center![0] + sx, shot.center![1], shot.center![2] + sz)
        const cx = centre.x, cy = centre.y, cz = centre.z
        const angle = num('angle', 0) * Math.PI / 180, radius = num('radius', 10), height = num('height', 0)
        const f = forwardOf(angle)
        out.position.set(cx + f.x * radius, cy + height, cz + f.z * radius)
        const fixedTarget = !subject && shot.vec.target ? vec('target', null) : null
        if (fixedTarget) out.target.set(fixedTarget[0] + sx, fixedTarget[1], fixedTarget[2] + sz)
        else { const a = vec('aim', ZERO)!; out.target.set(cx + a[0], cy + a[1], cz + a[2]) }
        break
      }
    }
    out.fov = num('fov', path.fov)
    out.roll = num('roll', 0)
    return this.keepClear(out, ctx)
  }

  /** With safety on, keep the lens its clearance above the ground and liquid. Always true. */
  private keepClear(out: CameraPose, ctx: PathContext): boolean {
    const path = this.path
    if (path.ground || path.liquid) {
      const clearance = path.clearance ?? camPathClearance.value
      const p = out.position, terrain = ctx.terrain
      if (path.ground) {
        const ground = terrain.viewHeightAt ? terrain.viewHeightAt(p.x, p.z, p.y) : terrain.heightAt(p.x, p.z)
        if (p.y < ground + clearance) p.y = ground + clearance
      }
      if (path.liquid) {
        const liquid = terrain.liquidHeightAt?.(p.x, p.z)
        if (liquid != null && Number.isFinite(liquid) && p.y < liquid + clearance && liquid > terrain.heightAt(p.x, p.z)) p.y = liquid + clearance
      }
    }
    return true
  }
}
