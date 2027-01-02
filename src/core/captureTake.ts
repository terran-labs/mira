/**
 * Takes: record a capture once, film it again with any camera (issue 619, item 4).
 *
 * A capture (Game.beginCapture, tools/cinema.mjs) already runs every clock the picture reads on
 * its own timeline (core/clock.ts), so water, sky, weather, aurora and shader time agree between
 * runs. What does not agree is what the vehicles do: bots decide from a mind whose state was set
 * while the page settled on the wall clock, and the physics starts from wherever that left every
 * body. So a good moment could not be filmed twice.
 *
 * A take is what the networking layer already treats as enough to reproduce a vehicle on another
 * client (Vehicle.getState: body pose, velocities and controls), kept for every fixed physics step
 * of a capture, for the player and every bot, plus once per vehicle a snapshot of the vehicle's own
 * internal state (wheel spin, suspension, wings, roof, motor smoothing: snapshotState below) at the
 * step it first appears. Everything a vehicle draws (wheels, lamps, roof, thrusters, wings, spray,
 * dust, wakes) is computed by the vehicle's own code from those, so it is not stored a second time.
 *
 * Replaying a take, at each fixed step:
 * - before a vehicle applies its forces, its controls are set to the recorded ones (and its internal
 *   state restored at its first recorded step): `input`, called from Vehicle.fixedUpdate;
 * - right after the physics world steps, before anything reads it, every recorded body is put where
 *   the take says, with its recorded velocities: `afterPhysics`, called from Game.step. Physics
 *   still runs, but for recorded bodies its answer is replaced, so they cannot drift.
 * - the bots' minds are quiet: their driving is replaced anyway, and a mind whose state differs
 *   between runs would otherwise still aim gear differently.
 *
 * Steps are matched by their place on the scene's timeline, not by frames, so a replay may use any
 * camera, lens, frame rate or time ramp: a slower ramp draws more frames between the same steps.
 *
 * Not reproduced, by design or not yet: bots' gear and tag beams (a mind's own actions; scenes for
 * film turn them off), grapple and tow cords, chat and banter, anything a person in the room does,
 * and a vehicle kind the replay's fleet does not have at that step (reported, not overridden). Picture
 * systems that count their own time from page load differ between runs whatever the take holds; the
 * clouds, aurora clock, reflection cadence and grass now restart with a capture (Environment.ts,
 * groundcover.ts), the rest are listed in tools/scenes/cinema/README.md. Effects that draw from Math.random inside a stepped
 * frame use the capture's seeded stream (clock.ts); a different camera can change what is culled
 * and so how far down that stream a frame reads, but no picture system found here draws from it
 * (11 December 2026: the callers are audio, interface text, room naming and world generation).
 *
 * Loaded only when a capture asks for it (main.ts capture.record and capture.replay): nothing here
 * is in the first bundle, and outside a capture Game.captureTake is null and nothing runs.
 */
import type { Vehicle } from '../vehicles/Vehicle'
import type { InputState } from './Input'
import { FIXED_DT } from './physics'

/** The take format's version. A replay refuses another. */
export const TAKE_VERSION = 1
/** Numbers per body a step: position 3, rotation 4, linear velocity 3, angular velocity 3. */
const BODY = 13
/** Numbers per control state a step, in INPUT_KEYS order; booleans as 0 or 1. */
const INPUT_KEYS = ['x', 'y', 'z', 'w', 'brakes', 'special', 'fire', 'zorb'] as const
const INPUT = INPUT_KEYS.length

/** A vehicle the take covers, by a key that names the same role in every run: `player`, `bot0`... */
export interface TakeSubject { key: string; vehicle: Vehicle | null }

/** What the take reads from the game, so it can be tested without one. */
export interface TakeSource {
  /** Every vehicle a take covers, in a fixed order of keys. */
  subjects(): readonly TakeSubject[]
  /** Simulation seconds and fixed steps, as Game.time and Game.tick. */
  clock(): { time: number; tick: number }
  /** The bots' minds, quieted during a replay. */
  brains?(): readonly object[]
}

/** One leaf of a vehicle's internal state: its property path and value. */
export type SnapshotValue = number | boolean | string | null | { n: 'NaN' | 'Infinity' | '-Infinity' } | { a: number[] }
export type SnapshotEntry = [path: string[], value: SnapshotValue]

/**
 * A vehicle's internal state at the step it first appears in the take, and its body as that step's
 * forces found it (after any placement), so a replay starts that step from the same pose.
 */
export interface TakeKeyframe { step: number; key: string; kind: string; body: number[]; state: SnapshotEntry[] }

/** A take as held in memory. */
export interface Take {
  version: typeof TAKE_VERSION
  /** Subject keys, in the order every per-step block uses. */
  keys: string[]
  /** Fixed steps recorded. */
  steps: number
  /** Distinct vehicle builds, `kind:config`; kindAt indexes into it. */
  kinds: string[]
  /** steps x keys: the index of the build in `kinds`, or -1 where that subject had no vehicle. */
  kindAt: Int16Array
  /** steps x keys x BODY: the body right after the world stepped. */
  body: Float32Array
  /** steps x keys x INPUT: the controls the step's forces were made from; NaN where none were read. */
  input: Float64Array
  /** Simulation seconds at each step's start (Game.time). */
  time: Float64Array
  keyframes: TakeKeyframe[]
  /** Clocks and seeds at the start, the timeline's place in the steps, the build: set by whoever records. */
  meta: Record<string, unknown>
}

/** A take as JSON: the typed arrays as base64 of their little-endian bytes. */
export interface EncodedTake extends Omit<Take, 'kindAt' | 'body' | 'input' | 'time'> {
  kindAt: string
  body: string
  input: string
  time: string
}

function toBase64(view: ArrayBufferView): string {
  const bytes = new Uint8Array(view.buffer, view.byteOffset, view.byteLength)
  let text = ''
  for (let i = 0; i < bytes.length; i += 0x8000) text += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
  return btoa(text)
}
function fromBase64(text: string): ArrayBuffer {
  const raw = atob(text)
  const bytes = new Uint8Array(raw.length)
  for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i)
  return bytes.buffer
}

export function encodeTake(take: Take): EncodedTake {
  return { ...take, kindAt: toBase64(take.kindAt), body: toBase64(take.body), input: toBase64(take.input), time: toBase64(take.time) }
}

/** Read a take back, checking its version and that every block has the size its counts say. */
export function decodeTake(encoded: EncodedTake): Take {
  if (!encoded || encoded.version !== TAKE_VERSION) throw new Error(`Not a version ${TAKE_VERSION} take`)
  const n = encoded.steps, k = encoded.keys.length
  const take: Take = {
    ...encoded,
    kindAt: new Int16Array(fromBase64(encoded.kindAt)),
    body: new Float32Array(fromBase64(encoded.body)),
    input: new Float64Array(fromBase64(encoded.input)),
    time: new Float64Array(fromBase64(encoded.time)),
  }
  if (take.kindAt.length !== n * k || take.body.length !== n * k * BODY || take.input.length !== n * k * INPUT || take.time.length !== n) {
    throw new Error('The take is damaged: its blocks do not match its step and subject counts')
  }
  return take
}

// ---------------------------------------------------------------------------------------------
// A vehicle's internal state
// ---------------------------------------------------------------------------------------------

/**
 * Properties never snapshotted, at any depth: links to the world and the scene graph (the game,
 * terrain, physics body, drawn object, skin), the identity a run gives a vehicle, the zorb ball
 * (its collider exists only while it is on, so its numbers cannot be set alone) and loading state.
 */
const SKIP_KEYS = new Set([
  'game', 'terrain', 'world', 'body', 'state', 'object', 'skin', 'zorb', 'zorbShield', 'zorbView', 'matrixWalk', 'ridePosition',
  'visualDetails', 'visualDetailList', 'authoredShadow', 'id', 'name', 'isLocal', 'botDriven', '_botDriven', 'config', 'kind', 'spawnSlot',
  'handle', 'disposed', 'detached', 'hiddenReasons', 'skinReady', 'skinAttempts', 'skinRetry', 'mounting', 'sculpting',
  'finishSculpting', 'retryTimer', 'shellStatus', 'retryFailures', 'retryingBody', 'unseenWork', 'massRaw', 'surfaceResponse', 'throttleGesture',
  'flushAv', 'flushLv', 'flushF', 'flushT',
])
const MAX_DEPTH = 4
const MAX_ARRAY = 4096
const MAX_ENTRIES = 50000

/** Objects a snapshot does not walk into: scene graph, GPU resources, physics handles, collections. */
function opaque(value: object, root: object): boolean {
  if (value === root) return true
  const v = value as Record<string, unknown>
  if (v.isObject3D || v.isMaterial || v.isTexture || v.isBufferGeometry || v.isBufferAttribute || v.isNode || v.isCamera) return true
  if (value instanceof Map || value instanceof Set || value instanceof WeakMap || value instanceof WeakSet || value instanceof Promise) return true
  if (typeof v.then === 'function' || typeof v.nodeType === 'number') return true
  // Rapier's objects: a handle into a set the world owns, or anything backed by WebAssembly memory
  // (a pointer written back would point into another object's memory).
  // Bodies and colliders carry a `handle`: a slot in the world's sets that differs from run to run,
  // so one written back would name another collider, or none (a Rapier panic, 11 December 2026).
  if ('rawSet' in v || 'raw' in v || 'rawShape' in v || 'rawSnapshot' in v || '__wbg_ptr' in v || 'handle' in v || 'colliderSet' in v) return true
  // A ray or swept-cylinder caster and its last result (rayCast.ts): scratch and wasm caches, stale after a miss, not state.
  if ('timeOfImpact' in v || 'collider' in v || typeof v.castCylinder === 'function') return true
  // Another vehicle (a tow target, a formation leader): never.
  if (typeof v.fixedUpdate === 'function' && 'body' in v) return true
  return false
}

const isNumberArray = (v: unknown): v is Float32Array | Float64Array | Int32Array | Int16Array | Int8Array | Uint8Array | Uint16Array | Uint32Array | Uint8ClampedArray =>
  ArrayBuffer.isView(v) && !(v instanceof DataView) && !(typeof BigInt64Array !== 'undefined' && (v instanceof BigInt64Array || v instanceof BigUint64Array))

/**
 * Every number, boolean and string a vehicle holds in its own fields, and in the plain objects,
 * arrays, typed arrays and component objects under them (to MAX_DEPTH), as path and value. What a
 * vehicle draws between steps comes from these and its body: wheel spin and suspension, steering,
 * wing and roof positions, motor smoothing, the last two poses it blends between.
 */
export function snapshotState(root: object): SnapshotEntry[] {
  const out: SnapshotEntry[] = []
  const seen = new Set<object>([root])
  const walk = (object: object, path: string[], depth: number): void => {
    for (const key of Object.keys(object)) {
      if (out.length >= MAX_ENTRIES) return
      if (SKIP_KEYS.has(key) || key.startsWith('__')) continue
      const d = Object.getOwnPropertyDescriptor(object, key)
      if (!d || !('value' in d)) continue
      const value = d.value as unknown
      const at = [...path, key]
      if (typeof value === 'number') out.push([at, Number.isFinite(value) ? value : { n: String(value) as 'NaN' | 'Infinity' | '-Infinity' }])
      else if (typeof value === 'boolean' || typeof value === 'string' || value === null) out.push([at, value])
      else if (typeof value === 'object') {
        if (isNumberArray(value)) { if (value.length <= MAX_ARRAY) out.push([at, { a: Array.from(value as ArrayLike<number>) }]); continue }
        if (depth >= MAX_DEPTH || seen.has(value) || opaque(value, root)) continue
        if (Array.isArray(value) && value.length > MAX_ARRAY) continue
        seen.add(value)
        walk(value, at, depth + 1)
      }
    }
  }
  walk(root, [], 0)
  return out
}

/**
 * Put a snapshot back where its paths lead on `root`, leaf by leaf, only where the leaf there is
 * still of the same type (or a typed array of the same length) and writable. Returns how many
 * leaves were set and how many were not.
 */
export function restoreState(root: object, entries: readonly SnapshotEntry[]): { set: number; skipped: number } {
  let set = 0, skipped = 0
  for (const [path, stored] of entries) {
    let parent: unknown = root
    for (let i = 0; i < path.length - 1 && parent; i++) parent = typeof parent === 'object' ? (parent as Record<string, unknown>)[path[i]] : undefined
    if (!parent || typeof parent !== 'object') { skipped++; continue }
    const key = path[path.length - 1]
    const d = Object.getOwnPropertyDescriptor(parent, key)
    if (!d || !('value' in d)) { skipped++; continue }
    const current = d.value as unknown
    if (stored !== null && typeof stored === 'object' && 'a' in stored) {
      if (isNumberArray(current) && current.length === stored.a.length) { (current as Float64Array).set(stored.a); set++ } else skipped++
      continue
    }
    const value = stored !== null && typeof stored === 'object' && 'n' in stored ? Number(stored.n) : stored
    if (!d.writable || (value === null ? current !== null : typeof current !== typeof value)) { skipped++; continue }
    ;(parent as Record<string, unknown>)[key] = value
    set++
  }
  return { set, skipped }
}

// ---------------------------------------------------------------------------------------------
// Recording
// ---------------------------------------------------------------------------------------------

const buildOf = (v: Vehicle) => `${v.kind}:${v.config}`

/** The subjects as a lookup, rebuilt when a vehicle it does not know comes asking (a kind swap). */
class Subjects {
  keys: string[]
  private byVehicle = new Map<Vehicle, number>()
  private list: readonly TakeSubject[] = []
  constructor(private readonly source: TakeSource) {
    this.keys = source.subjects().map(s => s.key)
    this.refresh()
  }
  refresh(): void {
    this.list = this.source.subjects()
    this.byVehicle.clear()
    for (const s of this.list) {
      const i = this.keys.indexOf(s.key)
      if (i >= 0 && s.vehicle && !s.vehicle.detached) this.byVehicle.set(s.vehicle, i)
    }
  }
  indexOf(v: Vehicle): number {
    let i = this.byVehicle.get(v)
    if (i === undefined) { this.refresh(); i = this.byVehicle.get(v) ?? -1; if (i < 0) this.byVehicle.set(v, -1) }
    return i
  }
  vehicleAt(i: number): Vehicle | null {
    for (const s of this.list) if (s.key === this.keys[i]) return s.vehicle && !s.vehicle.detached ? s.vehicle : null
    return null
  }
}

/**
 * Records a take: Game.captureTake while a capture records. `input` is called by every vehicle in
 * its fixed step before it applies forces, `afterPhysics` once a step right after the world steps.
 */
export class TakeRecorder {
  private readonly subjects: Subjects
  private readonly kinds: string[] = []
  private readonly kindAt: number[] = []
  private readonly body: number[] = []
  private readonly controls: number[] = []
  private readonly time: number[] = []
  private readonly keyframes: TakeKeyframe[] = []
  /** The controls each subject's forces were made from in the step under way. */
  private readonly pending: Float64Array
  /** The vehicle each key last had: a new one (first step, or a kind swap) gets a keyframe. */
  private readonly lastVehicle: (Vehicle | null)[]
  private stepIndex = 0
  /** Drawn positions sampled once a recorded frame (sample), for comparing runs. */
  readonly drawn: number[][] = []
  constructor(private readonly source: TakeSource, readonly meta: Record<string, unknown> = {}) {
    this.subjects = new Subjects(source)
    this.pending = new Float64Array(this.subjects.keys.length * INPUT).fill(Number.NaN)
    this.lastVehicle = this.subjects.keys.map(() => null)
  }

  input(v: Vehicle): void {
    const i = this.subjects.indexOf(v)
    if (i < 0) return
    writeInput(v.input, this.pending, i * INPUT)
    if (this.lastVehicle[i] !== v) {
      this.lastVehicle[i] = v
      this.keyframes.push({ step: this.stepIndex, key: this.subjects.keys[i], kind: buildOf(v), body: readBody(v), state: snapshotState(v) })
    }
  }

  afterPhysics(): void {
    this.subjects.refresh()
    const keys = this.subjects.keys.length
    for (let i = 0; i < keys; i++) {
      const v = this.subjects.vehicleAt(i)
      if (!v) { this.kindAt.push(-1); for (let j = 0; j < BODY; j++) this.body.push(0) }
      else {
        const build = buildOf(v)
        let k = this.kinds.indexOf(build)
        if (k < 0) { k = this.kinds.length; this.kinds.push(build) }
        this.kindAt.push(k)
        this.body.push(...readBody(v))
      }
      for (let j = 0; j < INPUT; j++) this.controls.push(this.pending[i * INPUT + j])
    }
    this.pending.fill(Number.NaN)
    this.time.push(this.source.clock().time)
    this.stepIndex++
  }

  /** The drawn position of every subject now, once a recorded frame. */
  sample(): void { this.drawn.push(drawnPositions(this.subjects)) }

  get steps(): number { return this.stepIndex }

  take(): Take {
    return {
      version: TAKE_VERSION, keys: [...this.subjects.keys], steps: this.stepIndex, kinds: [...this.kinds],
      kindAt: Int16Array.from(this.kindAt), body: Float32Array.from(this.body), input: Float64Array.from(this.controls),
      time: Float64Array.from(this.time), keyframes: this.keyframes, meta: { ...this.meta },
    }
  }
}

function readBody(v: Vehicle): number[] {
  const b = v.body, p = b.translation(), q = b.rotation(), lv = b.linvel(), av = b.angvel()
  return [p.x, p.y, p.z, q.x, q.y, q.z, q.w, lv.x, lv.y, lv.z, av.x, av.y, av.z]
}

/** Put a body where `b` (BODY numbers from `o`) says, with its velocities. */
function writeBody(v: Vehicle, b: ArrayLike<number>, o: number): void {
  const body = v.body
  body.setTranslation({ x: b[o], y: b[o + 1], z: b[o + 2] }, true)
  // Rapier normalizes even an identical rotation on write. A change in the last
  // bit can move a swept tire contact several millimetres on the next step.
  const q = body.rotation()
  const recorded = { x: b[o + 3], y: b[o + 4], z: b[o + 5], w: b[o + 6] }
  if (q.x !== recorded.x || q.y !== recorded.y || q.z !== recorded.z || q.w !== recorded.w) {
    body.setRotation(recorded, true)
  }
  body.setLinvel({ x: b[o + 7], y: b[o + 8], z: b[o + 9] }, true)
  body.setAngvel({ x: b[o + 10], y: b[o + 11], z: b[o + 12] }, true)
  v.state.invalidate()
}

function writeInput(input: InputState, out: Float64Array, at: number): void {
  for (let j = 0; j < INPUT; j++) {
    const v = input[INPUT_KEYS[j]]
    out[at + j] = typeof v === 'boolean' ? (v ? 1 : 0) : v
  }
}

function drawnPositions(subjects: Subjects): number[] {
  const row: number[] = []
  for (let i = 0; i < subjects.keys.length; i++) {
    const v = subjects.vehicleAt(i)
    if (v) row.push(v.object.position.x, v.object.position.y, v.object.position.z)
    else row.push(Number.NaN, Number.NaN, Number.NaN)
  }
  return row
}

// ---------------------------------------------------------------------------------------------
// Replaying
// ---------------------------------------------------------------------------------------------

/** What a replay did, for the clip record. */
export interface ReplayReport {
  /** Replay steps run, and how many of them had a recorded step to play. */
  steps: number
  played: number
  /** Steps before the take's first (held at it) and after its last (physics let go). */
  before: number
  after: number
  /** Bodies set from the take, and controls set. */
  bodies: number
  inputs: number
  /** Keyframes put back: leaves set and leaves that no longer matched. */
  keyframes: number
  leavesSet: number
  leavesSkipped: number
  /** Subject steps skipped because the replay's vehicle was another build than the take's, with the first few. */
  buildMismatches: number
  mismatchExamples: string[]
  /** The replay's simulated seconds (Game.time) minus the take's, at the first played step. */
  clockOffset: number | null
  /** Played steps whose difference moved from clockOffset by more than a microsecond. */
  clockMismatches: number
}

/**
 * Plays a take back: Game.captureTake while a capture replays. `offset` is the recorded step a
 * replay step stands for, minus that replay step: 0 when the replay starts its timeline as many
 * steps after the capture began as the recording did.
 */
export class TakePlayer {
  private readonly subjects: Subjects
  /** For each take key, the subject index in this run, or -1. */
  private readonly map: number[]
  private stepIndex = 0
  private readonly keyframeAt = new Map<string, TakeKeyframe>()
  private readonly restored = new WeakSet<Vehicle>()
  private readonly quieted = new Map<object, PropertyDescriptor | undefined>()
  readonly drawn: number[][] = []
  readonly report: ReplayReport = { steps: 0, played: 0, before: 0, after: 0, bodies: 0, inputs: 0, keyframes: 0, leavesSet: 0, leavesSkipped: 0, buildMismatches: 0, mismatchExamples: [], clockOffset: null, clockMismatches: 0 }

  constructor(private readonly take: Take, private readonly source: TakeSource, private readonly offset = 0) {
    this.subjects = new Subjects(source)
    const missing = take.keys.filter(k => !this.subjects.keys.includes(k))
    if (missing.length) throw new Error(`This capture has no ${missing.join(', ')}, which the take records: the replay's fleet must match the recording's`)
    this.map = take.keys.map(k => this.subjects.keys.indexOf(k))
    for (const f of take.keyframes) this.keyframeAt.set(`${f.step}:${f.key}`, f)
    this.quietBrains()
  }

  /** The recorded step this replay step plays: clamped to the take's first, or -1 past its end. */
  private recorded(): { step: number; held: boolean } {
    const k = this.stepIndex + this.offset
    if (k < 0) return { step: 0, held: true }
    if (k >= this.take.steps) return { step: -1, held: false }
    return { step: k, held: false }
  }

  private matches(step: number, t: number, v: Vehicle): boolean {
    const k = this.take.kindAt[step * this.take.keys.length + t]
    if (k < 0) return false
    if (this.take.kinds[k] === buildOf(v)) return true
    this.report.buildMismatches++
    if (this.report.mismatchExamples.length < 5) this.report.mismatchExamples.push(`step ${step} ${this.take.keys[t]}: take ${this.take.kinds[k]}, replay ${buildOf(v)}`)
    return false
  }

  input(v: Vehicle): void {
    const s = this.subjects.indexOf(v)
    if (s < 0) return
    const t = this.map.indexOf(s)
    if (t < 0) return
    const { step, held } = this.recorded()
    if (step < 0 || !this.matches(step, t, v)) return
    // Held before the take's first step, a vehicle keeps its own state; it gets the take's at that step.
    if (!held && !this.restored.has(v)) {
      // The vehicle's own state at the take's step for it: its first, or the step this vehicle was built in.
      const frame = this.keyframeAt.get(`${step}:${this.take.keys[t]}`) ?? this.latestKeyframe(step, this.take.keys[t])
      if (frame && frame.kind === buildOf(v)) {
        const r = restoreState(v, frame.state)
        // The body as the recorded step's forces found it, unless the take holds a later pose for it.
        if (frame.step === step) writeBody(v, frame.body, 0)
        this.report.keyframes++; this.report.leavesSet += r.set; this.report.leavesSkipped += r.skipped
      }
      this.restored.add(v)
    }
    const at = (step * this.take.keys.length + t) * INPUT
    if (Number.isNaN(this.take.input[at])) return
    const input = v.input
    for (let j = 0; j < INPUT; j++) {
      const key = INPUT_KEYS[j], value = this.take.input[at + j]
      if (typeof input[key] === 'boolean') (input as unknown as Record<string, boolean>)[key] = value !== 0
      else (input as unknown as Record<string, number>)[key] = value
    }
    this.report.inputs++
  }

  private latestKeyframe(step: number, key: string): TakeKeyframe | undefined {
    let best: TakeKeyframe | undefined
    for (const f of this.take.keyframes) if (f.key === key && f.step <= step && (!best || f.step > best.step)) best = f
    return best
  }

  afterPhysics(): void {
    this.subjects.refresh()
    this.quietBrains()
    const { step, held } = this.recorded()
    this.report.steps++
    if (step < 0) { this.report.after++; this.stepIndex++; return }
    if (held) this.report.before++
    else {
      this.report.played++
      // The replay's simulated clock against the take's: a constant difference (none when the replay
      // keeps the recording's preroll and lead), so every step plays at the same time on the timeline.
      const difference = this.source.clock().time - this.take.time[step]
      if (this.report.clockOffset === null) this.report.clockOffset = difference
      else if (Math.abs(difference - this.report.clockOffset) > 1e-6) this.report.clockMismatches++
    }
    const keys = this.take.keys.length
    for (let t = 0; t < keys; t++) {
      const s = this.map[t]
      const v = this.subjects.vehicleAt(s)
      if (!v || !this.matches(step, t, v)) continue
      writeBody(v, this.take.body, (step * keys + t) * BODY)
      this.report.bodies++
    }
    this.stepIndex++
  }

  sample(): void { this.drawn.push(drawnPositions(this.subjects)) }

  /**
   * A bot's mind does nothing while the take drives its vehicle: its fixedUpdate is shadowed on the
   * instance until finish. Minds made mid-replay (a kind swap) are quieted at the next step.
   */
  private quietBrains(): void {
    for (const brain of this.source.brains?.() ?? []) {
      if (this.quieted.has(brain)) continue
      this.quieted.set(brain, Object.getOwnPropertyDescriptor(brain, 'fixedUpdate'))
      Object.defineProperty(brain, 'fixedUpdate', { value: () => {}, configurable: true, writable: true })
    }
  }

  /** Give the minds back. Safe to call twice. */
  finish(): ReplayReport {
    for (const [brain, own] of this.quieted) {
      if (own) Object.defineProperty(brain, 'fixedUpdate', own)
      else delete (brain as { fixedUpdate?: unknown }).fixedUpdate
    }
    this.quieted.clear()
    return this.report
  }
}

/**
 * Fixed steps from a recording's or replay's first step to its timeline's start (`timelineAt`,
 * simulation seconds) when the first step starts at `time0`: a cue fires in the first step at or
 * after its time, so this is the index of that step.
 */
export function timelineSteps(time0: number, timelineAt: number, fixedDt: number): number {
  return Math.max(0, Math.ceil((timelineAt - time0) / fixedDt - 1e-6))
}

// ---------------------------------------------------------------------------------------------
// The capture handle's entry points (main.ts capture.take, takeSample, takeEnd)
// ---------------------------------------------------------------------------------------------

/** The part of Game a take needs. */
export interface TakeGame {
  captureTake: { input(vehicle: Vehicle): void; afterPhysics(): void } | null
  readonly capturing: boolean
}

let active: { game: TakeGame; recorder: TakeRecorder | null; player: TakePlayer | null; keys: string[] } | null = null

/**
 * Start recording this capture, or replaying `replay` (an encoded take), from the next fixed step.
 * Call it after Game.beginCapture and before the first step. `timelineAt` is the simulation time
 * the scene's timeline starts at (cues, camera path): the replay plays the recorded step that stood
 * as many steps from the timeline's start as its own. `meta` is kept in a recorded take as it is.
 */
export function startTake(game: TakeGame, source: TakeSource, options: { replay?: EncodedTake | null; timelineAt?: number; fixedDt?: number; meta?: Record<string, unknown> } = {}): { keys: string[]; offset: number; steps: number } {
  if (!game.capturing) throw new Error('A take needs a running capture (capture.begin)')
  if (game.captureTake) throw new Error('A take is already running in this capture')
  active?.player?.finish()
  const time0 = source.clock().time
  const fixedDt = options.fixedDt ?? FIXED_DT
  const own = timelineSteps(time0, options.timelineAt ?? time0, fixedDt)
  if (options.replay) {
    const take = decodeTake(options.replay)
    const recorded = Number(take.meta.timelineSteps ?? 0)
    const offset = recorded - own
    const player = new TakePlayer(take, source, offset)
    active = { game, recorder: null, player, keys: take.keys }
    game.captureTake = player
    return { keys: take.keys, offset, steps: take.steps }
  }
  const recorder = new TakeRecorder(source, { ...options.meta, timelineSteps: own, time0, fixedDt })
  active = { game, recorder, player: null, keys: recorder.take().keys }
  game.captureTake = recorder
  return { keys: active.keys, offset: 0, steps: 0 }
}

/** The capture ended (Game.onCaptureEnded): a replay gives the bots' minds back at once. Its result stays readable. */
export function releaseTake(): void { active?.player?.finish() }

/** Note where every subject is drawn now: once a recorded frame, for comparing runs. */
export function sampleTake(): void {
  active?.recorder?.sample()
  active?.player?.sample()
}

/**
 * Stop the take: a recording returns itself, encoded; a replay gives the minds back and returns
 * its report. Either way, the drawn positions sampled, one row a frame of x, y, z per key.
 */
export function endTake(): { take: EncodedTake | null; report: ReplayReport | null; keys: string[]; drawn: number[][] } | null {
  const a = active
  if (!a) return null
  active = null
  if (a.game.captureTake === a.recorder || a.game.captureTake === a.player) a.game.captureTake = null
  return {
    take: a.recorder ? encodeTake(a.recorder.take()) : null,
    report: a.player ? a.player.finish() : null,
    keys: a.keys,
    drawn: (a.recorder ?? a.player)!.drawn,
  }
}
