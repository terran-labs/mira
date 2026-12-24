/**
 * Bot choreography for filmed shots (issue 535, capture mode).
 *
 * A timeline is plain JSON: cues per bot over simulation time. A cue can swap a bot's vehicle,
 * place it (position, heading, velocity), and set what it does until a given time: the brain's
 * own directives (follow, chase, avoid, goto, stay), a waypoint list at a target speed, or a
 * slot in a formation behind a leader (vee, line abreast, echelon, column), for ground vehicles
 * and for jets through the jet pilot's formation flight. When the timeline ends every bot it
 * touched goes back to its own mind. `window.mira.bots.choreo.play(timeline)` starts one.
 *
 * Capture needs, set by `bots` in the timeline (BotManager.setCapture): exactly that many bots
 * whatever the quality level, simulated here even with no room host, and all present at once
 * with no arrival cloud, so every bot exists at frame 0.
 *
 * Determinism: cues fire in the fixed step whose start is at or after their time (Game.time,
 * never wall time), in timeline order, and every steering decision reads only simulation
 * state. Nothing here draws a random number.
 *
 * The game never moves a player's vehicle for where they drove (AGENTS.md). Choreography
 * places bots; it places the player's own vehicle only when the timeline says `"player": true`,
 * which a capture scene does on purpose.
 */
import { choreoCatchUp, choreoReach, choreoSpacing } from './choreoParams'
import type { InputState } from '../core/Input'
import { forwardOf, headingOf, resolvePoint, type LandmarkTerrain, type PointSpec, type Vec3 } from '../core/CameraPath'
import type { Vehicle } from '../vehicles/Vehicle'
import type { BotBrain, BrainDirective } from './BotBrain'
import type { DriveGoal, Pilot } from './pilot/types'
import { Vector3 } from 'three/webgpu'

// The parameters load with every page (choreoParams.ts); this module loads with the first timeline.
export { choreoCatchUp, choreoReach, choreoSpacing } from './choreoParams'

export type ChoreoActor = number | 'player'
export type ChoreoTarget = 'player' | number
export interface ChoreoPlace {
  at: PointSpec
  /** Degrees, heading convention (0 faces -Z). Or `face` a point. Default 0. */
  heading?: number
  face?: PointSpec
  /** Metres above the surface when `at` gives no height. Default 1.2. */
  up?: number
  /** m/s along the heading, or a full `velocity` [x, y, z]. */
  speed?: number
  velocity?: Vec3
}
export type ChoreoAction = 'follow' | 'chase' | 'avoid' | 'goto' | 'stay' | 'waypoints' | 'formation' | 'free'
export type FormationShape = 'vee' | 'line' | 'echelon' | 'column'
export interface ChoreoCue {
  /** Seconds from the start of the timeline. */
  t: number
  /** A bot index, several, "all", or "player" (placement only, and only with `player: true`). */
  bot: ChoreoActor | ChoreoActor[] | 'all'
  /** Swap the bot's vehicle (BotManager.setBotKind). */
  kind?: string
  /** Put it somewhere now. With several bots, one place each, in order. */
  place?: ChoreoPlace | ChoreoPlace[]
  do?: ChoreoAction
  /** Seconds from the start of the timeline when `do` ends. Default: the timeline's end. */
  until?: number
  /** follow, chase, avoid. */
  target?: ChoreoTarget
  /** goto. */
  at?: PointSpec
  radius?: number
  /** waypoints: places in order, the speed to hold, and what to do after the last. */
  points?: PointSpec[]
  speed?: number
  loop?: boolean
  /** waypoints: metres above the surface a jet holds where a point gives no height. Default 40. */
  altitude?: number
  /**
   * waypoints and formation, jets only: metres above the ground (or water) to fly, in place of the
   * jet pilot's own margin of 14 m or more over the highest ground it scans ahead. At least
   * MIN_JET_CLEARANCE. With `floor` "ahead" (the default) the pilot still scans ahead and to each
   * side; with "below" only the surface directly beneath counts, so a jet can skim a ridge line.
   */
  clearance?: number
  floor?: 'ahead' | 'below'
  /**
   * waypoints, jets only: the world height to fly at, in metres, where a point gives no height.
   * Flown with the surface beneath as the only floor (FIXED_ALTITUDE_MARGIN above it). Refused
   * before anything moves if the route between the points dips under the ground or water.
   */
  fixedAltitude?: number
  /** formation. */
  leader?: ChoreoTarget
  shape?: FormationShape
  /** 1 is the first place behind the leader. Default: the bot's order in `bot`, from 1. */
  slot?: number
  spacing?: number
  /** echelon: 1 to the right (default), -1 to the left. */
  side?: number
  /** Explicit slot, [right, up, back] metres from the leader in its heading frame; overrides shape. */
  offset?: Vec3
}
export interface ChoreoTimeline {
  /** Capture mode: exactly this many bots, local, all present at once. Omit to leave the fleet as it is. */
  bots?: number
  /** Vehicle kind per bot index, applied before the first cue. */
  kinds?: string[]
  /** Allow cues for "player". */
  player?: boolean
  /** Seconds. Default: the latest cue time or `until`. */
  end?: number
  cues: ChoreoCue[]
}

/** What the choreographer needs of BotManager (kept narrow for tests). */
export interface ChoreoHost {
  readonly game: { time?: number }
  readonly terrain: LandmarkTerrain
  readonly vehicles: readonly Vehicle[]
  readonly brainList: readonly BotBrain[]
  readonly localPlayer: Vehicle
  setBotKind(index: number, kind: string): boolean
  /** Capture mode, with the line-up to build; null leaves it and restores the line-up. Throws when it may not start. */
  setCapture(options: { count: number; kinds?: readonly (string | null | undefined)[] } | null): void
  /** Let go of an arrival hold on this vehicle before it is placed. */
  cancelArrival?(vehicle: Vehicle): void
}

interface Owned { directive: BrainDirective; heldRecovery: boolean }

const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v)
function fail(where: string, what: string): never { throw new TypeError(`${where}: ${what}`) }
const ACTIONS: readonly ChoreoAction[] = ['follow', 'chase', 'avoid', 'goto', 'stay', 'waypoints', 'formation', 'free']
const SHAPES: readonly FormationShape[] = ['vee', 'line', 'echelon', 'column']

/** A bot's slot in a formation, [right, up, back] metres from the leader. Slot 1 is the first place. */
export function formationSlot(shape: FormationShape, slot: number, spacing: number, side = 1): Vec3 {
  const k = Math.max(1, Math.floor(slot))
  switch (shape) {
    case 'vee': { const row = Math.ceil(k / 2), s = k % 2 === 1 ? 1 : -1; return [s * row * spacing, 0, row * spacing] }
    case 'line': { const row = Math.ceil(k / 2), s = k % 2 === 1 ? 1 : -1; return [s * row * spacing, 0, 0] }
    case 'echelon': return [(side < 0 ? -1 : 1) * k * spacing, 0, k * spacing]
    case 'column': return [0, 0, k * spacing]
  }
}

export class BotChoreographer {
  private timeline: ChoreoTimeline | null = null
  private start = 0
  private ownClock = 0
  private next = 0
  private endAt = 0
  private cues: ChoreoCue[] = []
  private readonly owned = new Map<number, Owned>()
  private captured = false
  /** Seconds into the playing timeline at the last step, or NaN. */
  time = Number.NaN

  constructor(private readonly host: ChoreoHost) {}

  get active(): boolean { return this.timeline !== null }

  private now(): number {
    const t = this.host.game.time
    return (typeof t === 'number' && Number.isFinite(t) ? t : this.ownClock) - this.start
  }

  /**
   * Start a timeline. Validates it whole first (a TypeError names the bad field), sets capture
   * mode when it asks for `bots`, applies `kinds`, and fires the cues due at time 0 in the next
   * fixed step. `at` is the simulation time of its start: by default now, the same start
   * `camera.playPath` takes when both are called together.
   */
  play(timeline: ChoreoTimeline, options: { at?: number } = {}): { end: number; cues: number; bots: number } {
    const cues = validate(timeline)
    if (options.at !== undefined && !finite(options.at)) fail('play options.at', 'a finite simulation time')
    // Every place, landmarks included, is resolved now: a world without one fails here, before anything moves.
    const resolved = resolveAll(cues, this.host.terrain)
    checkFlightLines(cues, resolved, this.host.terrain)
    if (this.timeline) this.finish()
    this.resolved = resolved
    if (timeline.bots !== undefined) {
      // Kinds go with capture, so each bot is built as the right vehicle and the line-up is restored on release.
      this.host.setCapture({ count: timeline.bots, kinds: timeline.kinds })
      this.captured = true
    } else timeline.kinds?.forEach((kind, i) => { if (kind) this.host.setBotKind(i, kind) })
    const t = this.host.game.time
    this.start = options.at ?? (typeof t === 'number' && Number.isFinite(t) ? t : (this.ownClock = 0))
    this.timeline = timeline
    this.cues = cues
    this.next = 0
    this.endAt = timeline.end ?? cues.reduce((m, c) => Math.max(m, c.t, c.until ?? 0), 0)
    this.time = 0
    return { end: this.endAt, cues: cues.length, bots: this.host.vehicles.length }
  }

  /** End the timeline now: every bot it touched goes back to its own mind. Capture mode stays (see release). */
  stop(): void { if (this.timeline) this.finish() }

  /** Stop, and leave capture mode: the fleet goes back to the room's count, pacing and host. */
  release(): void {
    this.stop()
    if (this.captured) { this.host.setCapture(null); this.captured = false }
  }

  /** One fixed step, before the brains drive (BotManager.fixedUpdate runs first). */
  fixedUpdate(dt: number): void {
    if (!this.timeline) return
    const now = this.now()
    this.time = now
    while (this.next < this.cues.length && this.cues[this.next].t <= now + 1e-9) this.fire(this.cues[this.next++], now)
    if (now >= this.endAt - 1e-9 && this.next >= this.cues.length) this.finish()
    // Only for a host with no simulation clock (Game.time is the clock everywhere it exists).
    this.ownClock += dt
  }

  private finish(): void {
    for (const [index, owned] of this.owned) {
      const brain = this.host.brainList[index]
      if (!brain) continue
      if (brain.directive === owned.directive) { brain.directive = null; brain.mind?.reset() }
      if (owned.heldRecovery) brain.holdRecovery = false
    }
    this.owned.clear()
    this.timeline = null
    this.time = Number.NaN
  }

  private actors(cue: ChoreoCue): ChoreoActor[] {
    if (cue.bot === 'all') return this.host.vehicles.map((_, i) => i)
    return Array.isArray(cue.bot) ? cue.bot : [cue.bot]
  }

  private vehicleOf(target: ChoreoTarget): Vehicle | null {
    const v = target === 'player' ? this.host.localPlayer : this.host.vehicles[target]
    return v && v.body.isValid() ? v : null
  }

  private fire(cue: ChoreoCue, now: number): void {
    const actors = this.actors(cue)
    actors.forEach((actor, order) => {
      if (actor === 'player') {
        // Validation already refused player cues without `player: true`; placement only.
        const place = Array.isArray(cue.place) ? cue.place[order] : cue.place
        if (place) this.place(this.host.localPlayer, place)
        return
      }
      if (cue.kind) this.host.setBotKind(actor, cue.kind)
      const vehicle = this.host.vehicles[actor], brain = this.host.brainList[actor]
      if (!vehicle || !brain || !vehicle.body.isValid()) return
      const place = Array.isArray(cue.place) ? cue.place[order] : cue.place
      if (place) { this.place(vehicle, place); brain.clearTrouble() }
      if (cue.do) this.direct(actor, brain, vehicle, cue, order, now)
    })
  }

  /** Every place in the playing timeline, resolved in `play` (resolveAll). */
  private resolved = new Map<PointSpec, Vec3>()
  /** A place resolved when the timeline started; a copy, so callers may adjust it. */
  private point(spec: PointSpec): Vec3 {
    const p = this.resolved.get(spec)
    if (!p) throw new Error('choreography: a place was not resolved when the timeline started')
    return [p[0], p[1], p[2]]
  }

  private place(vehicle: Vehicle, place: ChoreoPlace): void {
    const at = this.point(place.at)
    const explicitY = (Array.isArray(place.at) && place.at.length === 3) || (!Array.isArray(place.at) && (finite(place.at.y) || finite(place.at.up)))
    if (!explicitY) at[1] += place.up ?? 1.2
    let heading = finite(place.heading) ? place.heading * Math.PI / 180 : 0
    if (place.face) {
      const f = this.point(place.face)
      const dx = f[0] - at[0], dz = f[2] - at[2]
      if (dx * dx + dz * dz > 1e-6) heading = Math.atan2(-dx, -dz)
    }
    this.host.cancelArrival?.(vehicle)
    vehicle.teleport(new Vector3(at[0], at[1], at[2]), heading)
    const v = place.velocity ?? (finite(place.speed) ? (() => { const f = forwardOf(heading); return [f.x * place.speed!, 0, f.z * place.speed!] as Vec3 })() : null)
    if (v) vehicle.body.setLinvel({ x: v[0], y: v[1], z: v[2] }, true)
  }

  private own(index: number, brain: BotBrain, directive: BrainDirective | null): void {
    const before = this.owned.get(index)
    const heldRecovery = before?.heldRecovery ?? !brain.holdRecovery
    // A bot under direction is not hopped back to a pad for being slow or far away; a broken
    // state (lost below the world, a non-finite pose) is still recovered.
    brain.holdRecovery = true
    brain.directive = directive
    brain.mind?.reset()
    if (directive) this.owned.set(index, { directive, heldRecovery })
    else { if (heldRecovery) brain.holdRecovery = false; this.owned.delete(index) }
  }

  private direct(index: number, brain: BotBrain, vehicle: Vehicle, cue: ChoreoCue, order: number, now: number): void {
    const until = cue.until ?? this.endAt
    const left = Math.max(0, until - now)
    const brainUntil = brain.clock + left
    switch (cue.do) {
      case 'free': this.own(index, brain, null); return
      case 'stay': this.own(index, brain, { kind: 'stay', until: brainUntil }); return
      case 'goto': {
        const p = this.point(cue.at!)
        this.own(index, brain, { kind: 'goto', x: p[0], y: p[1], z: p[2], radius: cue.radius ?? 4, until: brainUntil })
        return
      }
      case 'follow': case 'chase': case 'avoid': {
        const other = this.vehicleOf(cue.target!)
        if (!other || other === vehicle) return
        this.own(index, brain, cue.do === 'avoid' ? { kind: 'avoid', threat: other, until: brainUntil } : { kind: cue.do, leader: other, until: brainUntil })
        return
      }
      case 'waypoints': {
        const pilot = brain.mind?.pilot
        if (!pilot) return
        this.own(index, brain, { kind: 'control', step: waypointStep(vehicle, pilot, cue, (spec) => this.point(spec), until, () => this.now()) })
        return
      }
      case 'formation': {
        const pilot = brain.mind?.pilot
        const leader = this.vehicleOf(cue.leader!)
        if (!pilot || !leader || leader === vehicle) return
        const offset = cue.offset ?? formationSlot(cue.shape ?? 'vee', cue.slot ?? order + 1, cue.spacing ?? choreoSpacing.value, cue.side ?? 1)
        this.own(index, brain, { kind: 'control', step: formationStep(vehicle, leader, pilot, offset, () => this.host.vehicles, until, () => this.now(), heightRuleOf(cue)) })
        return
      }
    }
  }
}

/** The least height above the surface a cue's `clearance` may ask of a jet, metres. */
export const MIN_JET_CLEARANCE = 2
/** The floor under a `fixedAltitude`: metres above the surface beneath, should the ground rise. */
export const FIXED_ALTITUDE_MARGIN = 3

/** A cue's height rule for a jet's pilot (DriveGoal.heightRule), or none: the pilot's own margins. */
function heightRuleOf(cue: ChoreoCue): DriveGoal['heightRule'] {
  if (cue.fixedAltitude !== undefined) return { floor: 'below', clearance: FIXED_ALTITUDE_MARGIN }
  if (cue.clearance !== undefined) return { floor: cue.floor ?? 'ahead', clearance: cue.clearance }
  return undefined
}

function blankGoal(): DriveGoal { return { x: 0, z: 0, speed: 0 } }
function clearGoal(goal: DriveGoal): void {
  goal.altitude = undefined; goal.stopWithin = undefined; goal.noReverse = undefined; goal.special = undefined
  goal.keepWings = undefined; goal.targetAltitudeY = undefined; goal.matchSpeed = undefined; goal.avoidPeers = undefined
  goal.subMode = undefined; goal.subDepth = undefined; goal.pose = undefined; goal.heightRule = undefined
}

/** Drive through a list of places at a speed; after the last, stop there (or go round again with `loop`). */
function waypointStep(vehicle: Vehicle, pilot: Pilot, cue: ChoreoCue, point: (spec: PointSpec) => Vec3, until: number, now: () => number): (dt: number, input: InputState) => boolean {
  const points = cue.points!.map((spec) => {
    const p = point(spec)
    const hasY = (Array.isArray(spec) && spec.length === 3) || (!Array.isArray(spec) && (finite(spec.y) || finite(spec.up)))
    return { x: p[0], y: p[1], z: p[2], hasY }
  })
  const speed = cue.speed ?? 12, loop = Boolean(cue.loop)
  const flies = pilot.profile.flies
  const altitude = cue.altitude ?? 40
  const rule = heightRuleOf(cue)
  const goal = blankGoal()
  let index = 0
  return (dt, input) => {
    if (now() >= until - 1e-9 || !vehicle.body.isValid()) return false
    const here = vehicle.body.translation()
    const reach = Math.max(choreoReach.value, flies ? speed * 0.8 : speed * 0.35)
    for (let guard = 0; guard < points.length && index < points.length; guard++) {
      const p = points[index], dx = p.x - here.x, dz = p.z - here.z
      const d = Math.hypot(dx, dz)
      // Passed it: within three reaches and the next point is behind us relative to this one.
      const n = points[index + 1]
      const passed = n !== undefined && d < reach * 3 && (dx * (n.x - p.x) + dz * (n.z - p.z)) < 0
      if (d < reach || passed) index++
      else break
    }
    if (index >= points.length && loop) index = 0
    const last = index >= points.length
    const p = points[Math.min(index, points.length - 1)]
    clearGoal(goal)
    goal.x = p.x; goal.z = p.z; goal.speed = speed
    if (last) goal.stopWithin = flies ? undefined : 3
    if (flies) {
      goal.special = true; goal.keepWings = !last
      goal.altitude = altitude
      if (p.hasY) goal.targetAltitudeY = p.y
      else if (cue.fixedAltitude !== undefined) goal.targetAltitudeY = cue.fixedAltitude
      goal.heightRule = rule
      goal.matchSpeed = speed
    }
    pilot.drive(goal, input, dt)
    return true
  }
}

/** Hold a slot behind a leader: closes on it along the leader's path, steers onto it across. */
function formationStep(vehicle: Vehicle, leader: Vehicle, pilot: Pilot, offset: Vec3, peers: () => readonly Vehicle[], until: number, now: () => number, rule?: DriveGoal['heightRule']): (dt: number, input: InputState) => boolean {
  const goal = blankGoal()
  const flies = pilot.profile.flies
  const avoid: { x: number; y: number; z: number }[] = []
  return (dt, input) => {
    if (now() >= until - 1e-9 || !vehicle.body.isValid() || !leader.body.isValid()) return false
    const here = vehicle.body.translation(), l = leader.body.translation(), lv = leader.body.linvel()
    const lSpeed = Math.hypot(lv.x, lv.z)
    const heading = lSpeed > 3 ? Math.atan2(-lv.x, -lv.z) : headingOf(leader.body.rotation())
    const f = forwardOf(heading), rx = Math.cos(heading), rz = -Math.sin(heading)
    const sx = l.x + rx * offset[0] - f.x * offset[2], sz = l.z + rz * offset[0] - f.z * offset[2]
    const along = (sx - here.x) * f.x + (sz - here.z) * f.z
    clearGoal(goal)
    if (flies) {
      const look = Math.max(55, lSpeed * 1.5)
      goal.x = sx + f.x * look; goal.z = sz + f.z * look
      goal.speed = Math.max(24, lSpeed)
      goal.altitude = 24
      goal.targetAltitudeY = l.y + offset[1]
      goal.matchSpeed = Math.max(24, Math.min(95, lSpeed + along * 0.45))
      goal.special = true; goal.keepWings = true
      goal.heightRule = rule
      avoid.length = 0
      avoid.push({ x: l.x, y: l.y, z: l.z })
      for (const peer of peers()) {
        if (peer === vehicle || peer === leader || !peer.body.isValid()) continue
        const q = peer.body.translation()
        if (Math.abs(q.y - here.y) < 25 && (q.x - here.x) ** 2 + (q.z - here.z) ** 2 < 1600) avoid.push({ x: q.x, y: q.y, z: q.z })
      }
      goal.avoidPeers = avoid
    } else {
      const look = Math.max(8, lSpeed * 0.8)
      const toSlot = Math.hypot(sx - here.x, sz - here.z)
      if (lSpeed < 1 && toSlot < 4) { goal.x = sx; goal.z = sz; goal.speed = 0; goal.stopWithin = 3 }
      else {
        goal.x = sx + f.x * look; goal.z = sz + f.z * look
        goal.speed = Math.max(0, Math.min(lSpeed + 10, lSpeed + along * choreoCatchUp.value))
      }
    }
    pilot.drive(goal, input, dt)
    return true
  }
}

/** Resolve every place in the cues against this world. Throws a TypeError naming the first that cannot be. */
function resolveAll(cues: readonly ChoreoCue[], terrain: LandmarkTerrain): Map<PointSpec, Vec3> {
  const out = new Map<PointSpec, Vec3>()
  const add = (spec: PointSpec | undefined, where: string) => { if (spec !== undefined && !out.has(spec)) out.set(spec, resolvePoint(spec, terrain, where)) }
  cues.forEach((c, i) => {
    const where = `timeline cue at t=${c.t} (${i} in firing order)`
    const places = c.place === undefined ? [] : Array.isArray(c.place) ? c.place : [c.place]
    places.forEach((p, j) => { add(p.at, `${where} place[${j}].at`); add(p.face, `${where} place[${j}].face`) })
    add(c.at, `${where} at`)
    c.points?.forEach((p, j) => add(p, `${where} points[${j}]`))
  })
  return out
}

/** Whether a place gives its own height (`[x, y, z]`, or `y` or `up`), as waypointStep reads it. */
const givesHeight = (spec: PointSpec) => (Array.isArray(spec) && spec.length === 3) ||
  (!Array.isArray(spec) && typeof spec === 'object' && spec !== null && (finite((spec as { y?: unknown }).y) || finite((spec as { up?: unknown }).up)))

/**
 * A waypoint route flown at set heights (`fixedAltitude`, or points with their own height under a
 * `clearance`) is walked before anything moves, every few metres between its points: if the
 * height it would fly at is not MIN_JET_CLEARANCE above the ground or water beneath, the timeline
 * is refused, naming the cue and the place. A route flown relative to the ground needs no check.
 */
function checkFlightLines(cues: readonly ChoreoCue[], resolved: Map<PointSpec, Vec3>, terrain: LandmarkTerrain): void {
  const surface = (x: number, z: number) => Math.max(terrain.heightAt(x, z), terrain.liquidHeightAt?.(x, z) ?? -Infinity)
  cues.forEach((c, i) => {
    if (c.do !== 'waypoints' || !c.points || (c.fixedAltitude === undefined && c.clearance === undefined)) return
    const line = c.points.map((spec) => {
      const p = resolved.get(spec)!
      return { x: p[0], z: p[2], y: givesHeight(spec) ? p[1] : c.fixedAltitude }
    })
    const where = `timeline cue at t=${c.t} (${i} in firing order)`
    for (let k = 0; k < line.length; k++) {
      const a = line[k], b = line[k + 1] ?? a
      if (a.y === undefined || b.y === undefined) continue
      const steps = Math.max(1, Math.ceil(Math.hypot(b.x - a.x, b.z - a.z) / 8))
      for (let j = 0; j <= steps; j++) {
        const u = j / steps, x = a.x + (b.x - a.x) * u, z = a.z + (b.z - a.z) * u, y = a.y + (b.y - a.y) * u
        const under = surface(x, z)
        if (y < under + MIN_JET_CLEARANCE) {
          fail(`${where} points[${k}]${line[k + 1] ? ` to points[${k + 1}]` : ''}`,
            `flies at ${y.toFixed(1)} m over ground or water at ${under.toFixed(1)} m near (${x.toFixed(0)}, ${z.toFixed(0)}); a jet needs ${MIN_JET_CLEARANCE} m`)
        }
      }
    }
  })
}

/** Check a whole timeline before anything moves. Returns its cues in firing order. */
function validate(timeline: ChoreoTimeline): ChoreoCue[] {
  if (!timeline || typeof timeline !== 'object') fail('timeline', 'expected an object')
  if (timeline.bots !== undefined && (!Number.isInteger(timeline.bots) || timeline.bots < 0)) fail('timeline.bots', 'a whole number of bots, 0 or more')
  if (timeline.kinds !== undefined && (!Array.isArray(timeline.kinds) || timeline.kinds.some(k => k !== null && typeof k !== 'string'))) fail('timeline.kinds', 'a list of vehicle kinds')
  if (timeline.end !== undefined && (!finite(timeline.end) || timeline.end < 0)) fail('timeline.end', 'seconds, 0 or more')
  if (!Array.isArray(timeline.cues)) fail('timeline.cues', 'a list of cues')
  const allowPlayer = timeline.player === true
  timeline.cues.forEach((c, i) => {
    const where = `timeline.cues[${i}]`
    if (!c || !finite(c.t) || c.t < 0) fail(`${where}.t`, 'seconds, 0 or more')
    const actors = c.bot === 'all' ? [] : Array.isArray(c.bot) ? c.bot : [c.bot]
    for (const a of actors) {
      if (a === 'player') {
        if (!allowPlayer) fail(`${where}.bot`, 'a cue for the player needs "player": true on the timeline')
        if (c.do || c.kind) fail(`${where}`, 'the player can only be placed')
      } else if (!Number.isInteger(a) || (a as number) < 0) fail(`${where}.bot`, 'a bot index, a list of them, "all" or "player"')
    }
    if (c.until !== undefined && (!finite(c.until) || c.until < c.t)) fail(`${where}.until`, 'seconds, not before t')
    if (c.do !== undefined && !ACTIONS.includes(c.do)) fail(`${where}.do`, ACTIONS.join(', '))
    if ((c.do === 'follow' || c.do === 'chase' || c.do === 'avoid') && c.target !== 'player' && !Number.isInteger(c.target)) fail(`${where}.target`, '"player" or a bot index')
    if (c.do === 'goto' && c.at === undefined) fail(`${where}.at`, 'goto needs a place')
    if (c.do === 'waypoints' && (!Array.isArray(c.points) || !c.points.length)) fail(`${where}.points`, 'at least one place')
    if (c.do === 'formation') {
      if (c.leader !== 'player' && !Number.isInteger(c.leader)) fail(`${where}.leader`, '"player" or a bot index')
      if (c.shape !== undefined && !SHAPES.includes(c.shape)) fail(`${where}.shape`, SHAPES.join(', '))
      if (c.offset !== undefined && !(Array.isArray(c.offset) && c.offset.length === 3 && c.offset.every(finite))) fail(`${where}.offset`, '[right, up, back] metres')
    }
    if (c.clearance !== undefined && (!finite(c.clearance) || c.clearance < MIN_JET_CLEARANCE)) fail(`${where}.clearance`, `metres above the surface, ${MIN_JET_CLEARANCE} or more`)
    if (c.floor !== undefined && c.floor !== 'ahead' && c.floor !== 'below') fail(`${where}.floor`, '"ahead" or "below"')
    if (c.floor !== undefined && c.clearance === undefined) fail(`${where}.floor`, 'goes with a clearance')
    if (c.fixedAltitude !== undefined && !finite(c.fixedAltitude)) fail(`${where}.fixedAltitude`, 'a world height in metres')
    if (c.fixedAltitude !== undefined && c.clearance !== undefined) fail(`${where}.fixedAltitude`, 'give either fixedAltitude or clearance, not both')
    if ((c.clearance !== undefined || c.fixedAltitude !== undefined) && c.do !== 'waypoints' && !(c.do === 'formation' && c.fixedAltitude === undefined)) {
      fail(`${where}`, c.do === 'formation' ? 'a formation flies at its leader\'s height: give the leader fixedAltitude, or this cue a clearance' : 'clearance and fixedAltitude go with "waypoints" or "formation"')
    }
    for (const n of ['speed', 'radius', 'spacing', 'altitude', 'slot'] as const) if (c[n] !== undefined && (!finite(c[n]) || c[n]! < 0)) fail(`${where}.${n}`, 'a number, 0 or more')
    const places = c.place === undefined ? [] : Array.isArray(c.place) ? c.place : [c.place]
    places.forEach((p, j) => {
      if (!p || p.at === undefined) fail(`${where}.place[${j}].at`, 'a place')
      if (p.velocity !== undefined && !(Array.isArray(p.velocity) && p.velocity.length === 3 && p.velocity.every(finite))) fail(`${where}.place[${j}].velocity`, '[x, y, z] m/s')
      for (const n of ['heading', 'speed', 'up'] as const) if (p[n] !== undefined && !finite(p[n])) fail(`${where}.place[${j}].${n}`, 'a finite number')
    })
  })
  return timeline.cues.map((c, i) => ({ c, i })).sort((a, b) => a.c.t - b.c.t || a.i - b.i).map(e => e.c)
}
