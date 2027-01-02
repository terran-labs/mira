/**
 * The scout travels with Rey (#2050). It is the one tumbler without a partner for tag, so nobody is left alone.
 *
 * A leg is one record of twelve numbers (shared/creatureEvents.ts): where Rey will be a second after it starts, which
 * way, and what for. While Rey is on the way the scout rolls past that place and keeps its speed a moment longer, so the
 * next record meets a ball that is still rolling. It brakes onto its feet only when Rey stops. Every leg carries its own
 * way home, known to be free before the leg begins: if nothing more is heard, the scout goes home by itself.
 *
 * Everybody builds the same legs from the same records, the world and the plan, never from what was drawn.
 */
import {
  COMPANY, COMPANY_HOPS, COMPANY_SECONDS, CREATURE_COMPANY, CREATURE_EVENT_LEAD, CREATURE_PLANS,
  creatureCooldown, toQuarters, type CreatureEvent,
} from '../../../../shared/creatureEvents'
import { nearestImage } from '../../../../shared/wrap'
import type { SliceStep } from '../../../core/sliced'
import type { WorldPerson } from '../../people'
import { companyEnabled, creatureRoom, creatureRoomEpoch, retellCreatureEvents, takeCreatureEvent } from '../events'
import { Activity, ARES, TUMBLER_RADIUS, TUMBLERS, type AresPlan, type Leg } from './plan'
import { newTumblerState, tumblerPose, tumblerSlope, type TumblerState } from './pose'
import { WayBack } from './wayBack'
import { laid, onTrail, planRun, runMetres, runSpeed, trail, type OnTrail, type Run, type Spot, type Trail, type TrailWorld } from './trail'

/** How it travels, metres and seconds. */
export const SCOUT = {
  /** It is offered to somebody this near who waits this long, or waves. */
  notice: 13, patience: 1.8, arm: 5,
  /** Beside Rey and a little ahead. */
  beside: 2.2, ahead: 2.5,
  /** The fastest it rolls, to catch up and on its way home, and the slowest worth rolling. */
  fastest: 11, slowest: 1.8,
  /** How long it keeps its speed past the place a record names. */
  carry: 2.5,
  gain: 5, brake: 3.4, hardest: 5.5,
  /** Waiting for Rey before it goes home, and the last look at goodbye. */
  hold: 7, farewell: 2.1,
  /** The steepest it rolls, metres up or down for each along. */
  steep: .45,
  /** Under this many metres it goes on its feet. */
  trot: 3, pace: 1.5,
  /** The room takes nothing more than twelve metres from where it last saw Rey. */
  reach: 10,
  /** Where Rey stands further off than this, it comes over. Nearer than that it waits where it is: it would meet them as they walk on. */
  over: 15,
  /** Somebody further off than this for so long has gone on without it. Running alone ends nothing. */
  lost: 60, lostFor: 3,
  /** The least room between the middle of Rey and its own, the same where it only brakes, round a parked vehicle, and between two tumblers. */
  room: 1.1, touch: .65, parked: .6, crowd: .55,
  /** No further from home than this. */
  far: 250,
  /** It invites to its dune this often, and from no further than this. */
  invite: 22, near: 90,
  /** Its dune is this near for the last roll. */
  dune: 14,
} as const

const plan = CREATURE_PLANS.aresScout
const ROUND = 2 * Math.PI * TUMBLER_RADIUS
const { PI, sin, cos, atan2, hypot, abs, max, min, floor, ceil } = Math
const TAU = 2 * PI
const clamp01 = (x: number) => (x < 0 ? 0 : x > 1 ? 1 : x)
const ease = (x: number) => { const k = clamp01(x); return k * k * (3 - 2 * k) }
const mod = (x: number, d: number) => ((x % d) + d) % d
const short = (a: number, b: number) => atan2(sin(b - a), cos(b - a))
const yawOf = (dx: number, dz: number) => atan2(-dz, dx)
const gap = (a: Spot, b: Spot) => hypot(b.x - a.x, b.z - a.z)

/** The world as it was made, which is the same for everybody whenever they come, and what has become of it. */
export interface ScoutWorld extends TrailWorld {
  size: number
  /** The ground as it is now. It stands on this, and the one who asks looks whether the way is still good. */
  now(x: number, z: number): number
  /** Whether nothing a player has built stands within `radius`. Only the one who asks looks: the others have the record. */
  unbuilt?(x: number, z: number, radius: number): boolean
  /** What they have built, another list whenever that changes, and whether something too big to roll round stands there. */
  built?(): unknown
  hall?(x: number, z: number, radius: number): boolean
  /** The ways home, once `worthATrip` has looked for them. */
  back?: WayBack
}

/** A pose of the scout, with how far it has tucked in, 0 to 1 without the easing. */
export interface ScoutState extends TumblerState { tuck: number }
export const newScoutState = (): ScoutState => ({ ...newTumblerState(), tuck: 0 })

/** What it does one after another. Each part starts exactly where the one before it ends. */
type Part = { start: number; end: number } & (
  | { kind: 'roll'; path: Trail; run: Run; from: ScoutState; turn: number; go: number; still: number }
  | { kind: 'trot'; x: number; z: number; yaw: number; metres: number; turn: number; from: ScoutState }
  | { kind: 'stand'; from: ScoutState; face: number; turn: number; cue: number }
  | { kind: 'dune'; from: ScoutState; shift: number; face: number; down: Leg }
  | { kind: 'join'; from: ScoutState; to: ScoutState }
)
export interface ScoutLeg {
  event: CreatureEvent; parts: Part[]; leave: number; since: number; count: number; reach: number
  /** Until somebody needs its way home. Whoever comes late to a long trip has a hundred legs to go through, and one to see. */
  course?: Course
  /** What was built when it looked last, and where it waits before a hall that has come into its way. */
  built?: unknown
  held?: { part: Part & { kind: 'roll' }; i: number; at: number; brake: number }
}

/** Seconds to turn on the spot, no faster than on its ordinary round, and to curl up or open again. */
const turning = (by: number) => abs(by) < .02 ? 0 : max(.25, abs(by) / 2.05)
const TUCK = ARES.furl - .15
/** How much of a turn is done when it begins to curl up. */
const CURLS = .35

const spot: OnTrail = { x: 0, z: 0, dx: 1, dz: 0 }

/** The scout at room time `t` of a part, without its height, slope and blink. Nothing is made here: it runs every frame. */
function samplePart(aresPlan: AresPlan, part: Part, t: number, world: ScoutWorld, out: ScoutState) {
  const age = t - part.start, { from } = part
  if (part.kind === 'dune') {
    tumblerPose(aresPlan, 0, t + part.shift, world.ground, out)
    out.tuck = clamp01(out.curl)
    const turn = ease(age / ARES.turn)
    if (age < ARES.turn) out.yaw = from.yaw + short(from.yaw, part.face) * turn
    out.stand = from.stand * (1 - turn) + out.stand * turn
    out.lookYaw = from.lookYaw * (1 - turn) + out.lookYaw * turn
    out.lookPitch = from.lookPitch * (1 - turn) + out.lookPitch * turn
    return
  }
  // What it held when the part began lets go first.
  const held = 1 - ease(age / .5)
  out.x = from.x; out.z = from.z; out.yaw = from.yaw
  out.stand = from.stand * held; out.lounge = from.lounge * held
  out.lookYaw = from.lookYaw * held; out.lookPitch = from.lookPitch * held
  out.roll = from.roll; out.stride = from.stride; out.trot = 0; out.speed = 0
  out.tuck = from.tuck; out.activity = Activity.Watch; out.piled = 0; out.peek = 0; out.segment = -1
  if (part.kind === 'roll') {
    const { path, run, turn, go, still } = part
    const moved = runMetres(run, age - go)
    onTrail(path, moved, spot)
    out.x = spot.x; out.z = spot.z
    const way = yawOf(spot.dx, spot.dz)
    out.yaw = turn > 0 ? from.yaw + short(from.yaw, way) * ease(age / turn) : way
    out.roll = from.roll + moved / TUMBLER_RADIUS
    out.speed = runSpeed(run, max(0, age - go))
    out.tuck = age < go ? clamp01(max(0, age - turn * CURLS) / TUCK + from.tuck) : age <= still ? 1 : clamp01(1 - (age - still) / TUCK)
    out.activity = Activity.Roam
  } else if (part.kind === 'trot') {
    const { x, z, yaw, metres, turn } = part, travel = part.end - part.start - turn
    const u = travel > 0 ? ease((age - turn) / travel) : 1
    out.x = from.x + (x - from.x) * u; out.z = from.z + (z - from.z) * u
    out.yaw = from.yaw + short(from.yaw, yaw) * (turn > 0 ? ease(age / turn) : 1)
    out.stride = from.stride + TAU * metres * u / .42
    out.trot = ease(min(age - turn, part.end - t) / .4)
    out.speed = travel > 0 && age > turn ? metres * 6 * clamp01((age - turn) / travel) * (1 - clamp01((age - turn) / travel)) / travel : 0
    out.activity = Activity.Roam
  } else if (part.kind === 'stand') {
    const { face, turn, cue } = part, up = ease((age - .3) / .6), down = ease((part.end - t) / .5)
    // A wave, once it faces Rey.
    const waves = max(.6, turn), sway = cue === COMPANY.play || cue === COMPANY.goodbye ? ease((age - waves) / .3) * ease((waves + 1.4 - age) / .4) * ease((part.end - t) / .4) : 0
    out.yaw = from.yaw + short(from.yaw, face) * (turn > 0 ? ease(age / turn) : 1) + .15 * sway * sin(age * 12)
    // Up on its hind legs to look while it waits, down before it goes. What it does already it goes on doing.
    const risen = from.stand + (1 - from.stand) * up
    out.stand = (cue === COMPANY.rest ? from.stand * held : risen * down) * (1 - .25 * sway + .15 * sway * sin(age * 12))
    out.lounge = cue === COMPANY.rest ? (from.lounge + (1 - from.lounge) * ease((age - .6) / 1.2)) * ease((part.end - .4 - t) / 1.2) : out.lounge
    out.lookYaw += .3 * sin(age * .9) * up * down
    out.lookPitch += (.24 + .08 * sin(age * .7)) * up * down
  } else {
    const { to } = part, u = ease(age / max(.01, part.end - part.start))
    out.yaw = from.yaw + short(from.yaw, to.yaw) * u
    out.stand = from.stand + (to.stand - from.stand) * u; out.lounge = from.lounge + (to.lounge - from.lounge) * u
    out.lookYaw = from.lookYaw + (to.lookYaw - from.lookYaw) * u; out.lookPitch = from.lookPitch + (to.lookPitch - from.lookPitch) * u
  }
  out.curl = ease(out.tuck)
}

/** From this long before the soonest it leaves, seconds, what it does hangs on when that will be. */
const SETTLE = .6

const partAt = (parts: readonly Part[], t: number) => {
  let i = parts.length - 1
  while (i > 0 && t < parts[i].start) i--
  return i
}

/** The scout on a leg at room time `t`, and round the vehicles `parked` in its way since. */
export function sampleLeg(aresPlan: AresPlan, leg: ScoutLeg, t: number, world: ScoutWorld, out: ScoutState, parked?: readonly Parked[]): ScoutState {
  if (leg.course && t >= leg.leave - SETTLE) {
    const home = homeward(aresPlan, world, leg.event, { course: leg.course, leave: leg.leave })
    if (home) { leg.parts = home.parts; leg.leave = home.leave; leg.built = undefined }
    leg.course = undefined
  }
  samplePart(aresPlan, leg.parts[partAt(leg.parts, t)], t, world, out)
  if (parked?.length) stepAside(leg.parts, t, parked, leg.event.who, out)
  out.y = world.now(out.x, out.z)
  out.slope = tumblerSlope(out, world.now)
  const wink = mod(t, 4.3)
  out.blink = max(wink < .16 ? sin(PI * wink / .16) : 0, .7 * out.lounge)
  return out
}

/** One leg in the making. `rey`: where the record has them, which no way leads through. */
class Course {
  readonly parts: Part[] = []
  at: ScoutState
  clock: number
  /** How far it rolls to come beside Rey, metres. */
  reach = 0
  /** Whether it gets there, and does not end before a rock. */
  arrives = false
  private readonly known: { from: ScoutState; to: Spot; steep: number; path?: Trail }[] = []
  constructor(private readonly aresPlan: AresPlan, private readonly world: ScoutWorld, from: ScoutState, start: number, readonly rey: Spot) {
    this.at = { ...from }
    this.clock = start
  }
  /** A way over the world as it was made. Where it stands close to Rey already, it only comes no closer. */
  way(along: Spot | undefined, places: readonly Spot[], steep: number, need?: number): Trail | undefined {
    return trail(this.round(), this.at, along, places, steep, need)
  }
  /** Straight from place to place with the corners rounded. */
  laid(places: readonly Spot[], steep: number): Trail | undefined {
    return laid(this.round(), [this.at, ...places], steep)
  }
  private round(): TrailWorld {
    const { world, rey } = this, least = min(SCOUT.room + .3, gap(this.at, rey) - .05)
    return {
      ground: world.ground, liquid: world.liquid,
      clear: (x, z, radius) => hypot(x - rey.x, z - rey.z) >= least && world.clear(x, z, radius),
    }
  }
  add(part: Part) {
    this.parts.push(part)
    const end = newScoutState()
    samplePart(this.aresPlan, part, part.end, this.world, end)
    // Open to the last bit, or it would count as curled up for as long as it stands there.
    end.tuck = end.curl = 0
    this.at = end
    this.clock = part.end
  }
  /**
   * Along a path that is known, `metres` of it at most. It ends on its feet, after whole turns. False where the free
   * part is too short for a ball at this speed to stop in.
   */
  roll(path: Trail, metres: number, cruise: number): boolean {
    const from = this.at, moving = from.speed > 0
    const phase = mod(from.roll / TAU, 1), long = path.s[path.s.length - 1]
    const least = moving ? from.speed * from.speed / (2 * SCOUT.hardest) : 0
    // The stop a whole number of turns allows: the nearest one before, or behind the place when it cannot brake so soon.
    let n = floor(metres / ROUND + phase + 1e-6)
    if ((n - phase) * ROUND < least) n = ceil(least / ROUND + phase)
    while (n > 0 && (n - phase) * ROUND > long) n--
    if (path.s.length < 2 || (n - phase) * ROUND < least - .01) return false
    const run = planRun(max(0, (n - phase) * ROUND), from.speed, cruise, SCOUT.gain, SCOUT.brake)
    onTrail(path, 0, spot)
    const turn = moving ? 0 : turning(short(from.yaw, yawOf(spot.dx, spot.dz)))
    const go = moving ? 0 : max(turn, turn * CURLS + TUCK * (1 - from.tuck)), still = go + run.seconds
    this.add({ kind: 'roll', start: this.clock, end: this.clock + still + TUCK, path, run, from, turn, go, still })
    return true
  }
  trot(to: Spot) {
    const from = this.at, metres = gap(from, to)
    if (metres < .02) return
    const yaw = yawOf(to.x - from.x, to.z - from.z), turn = turning(short(from.yaw, yaw))
    this.add({ kind: 'trot', start: this.clock, end: this.clock + turn + max(.5, metres / SCOUT.pace), from, x: to.x, z: to.z, yaw, metres, turn })
  }
  stand(face: number, seconds: number, cue: number) {
    const from = this.at
    this.add({ kind: 'stand', start: this.clock, end: this.clock + seconds, from, face, turn: turning(short(from.yaw, face)), cue })
  }
  /** Straight, or the way the world was searched for. */
  private home(to: Spot, steep: number): Trail | undefined {
    const straight = this.way(undefined, [to], steep)
    if (straight && !straight.cut) return straight
    const places = this.world.back?.between(this.at, to)
    return places && (this.laid([...places, to], steep) ?? this.way(undefined, [...places, to], steep))
  }
  /** To exactly this place: a roll as far as whole turns take it, and the last steps on its feet. */
  go(to: Spot, steep: number): boolean {
    const d = gap(this.at, to)
    if (d >= SCOUT.trot) {
      // The way home is asked for many ends in a row, and its round stands still for most of them.
      let way = this.known.find(k => k.from === this.at && k.steep === steep && k.to.x === to.x && k.to.z === to.z)
      if (!way) this.known.push(way = { from: this.at, to, steep, path: this.home(to, steep) })
      const { path } = way
      if (!path || path.cut) return false
      if (!this.roll(path, path.s[path.s.length - 1], SCOUT.fastest)) return false
    }
    this.trot(to)
    return true
  }
}

/** The scout's own long roll: the look from the lip and the way down. Without a lip there is none. */
export function duneLegs(aresPlan: AresPlan): { rim: Leg; down: Leg } | undefined {
  const { legs } = aresPlan.routines[0], i = legs.findIndex(l => l.activity === Activity.JoyRoll)
  return i > 0 ? { rim: legs[i - 1], down: legs[i] } : undefined
}

/**
 * Whether its round has the scout on its feet and in one place at `t`, so that somebody can call it away or it can come
 * back: at a stop, and while it turns before it sets off again. It never stands for long.
 */
export function atHome(aresPlan: AresPlan, t: number): boolean {
  const { legs, period, offset } = aresPlan.routines[0], at = mod(t + offset, period)
  const leg = legs.find(l => at >= l.start && at < l.start + l.duration)
  if (!leg) return false
  const local = at - leg.start
  if (leg.turns || leg.activity === Activity.Nap) return local < .1
  return leg.travel || leg.activity === Activity.Rim ? local < ARES.turn - .1 : true
}

/** Metres from a place to the line from `a` that goes on by (dx, dz). */
function pathGap(p: Spot, a: Spot, dx: number, dz: number) {
  const u = clamp01(((p.x - a.x) * dx + (p.z - a.z) * dz) / (dx * dx + dz * dz || 1))
  return hypot(a.x + dx * u - p.x, a.z + dz * u - p.z)
}

/** Where somebody who walks with (vx, vz) and turns by `turn` radians a second is `t` seconds later. */
function onward(p: Spot, vx: number, vz: number, turn: number, t: number, out: Spot): Spot {
  const a = turn * t, along = abs(a) < .02 ? t : sin(a) / turn, aside = abs(a) < .02 ? 0 : (1 - cos(a)) / turn
  out.x = p.x + vx * along + vz * aside; out.z = p.z + vz * along - vx * aside
  return out
}

const still = newTumblerState()
const JOIN = .9
/** A way to Rey's side may be this much longer than the straight line, and the metres it takes to come about. */
const DETOUR = 1.4, TURNING = 8
/** How long it takes to plan a leg and tell the room, about. */
const HEARD = .2
/** As far ahead of somebody it stands when it shows the way. */
const GUIDES = 5
/** How far ahead it asks, with the few frames it needs to work a leg out, and how many pieces of that a frame does. */
const LEAD = CREATURE_EVENT_LEAD + .1, PIECES = 4
/**
 * A tumbler of its own that comes by later than this, seconds, is no reason to stay at home: with Rey there is another
 * leg by then. Only where nobody asks for one would the two brush past each other.
 */
const KIN = 10
/** How long after Rey stops or turns the scout can be on another leg. */
const ANSWER = LEAD + .6

/**
 * Home again: over the lip of its dune when the time allows and it was asked to, else straight to where its round has it
 * then. What time there is to spare it stays where it is, or on the lip looking back at Rey, so it comes home just as
 * its round goes on. Returns when it leaves.
 */
function wayHome(aresPlan: AresPlan, world: ScoutWorld, course: Course, end: number, overDune: boolean): number | undefined {
  const { at, clock, parts } = course, before = parts.length, wait = parts[before - 1]
  const own = overDune ? duneLegs(aresPlan) : undefined
  // Somebody who stands on the slope has it to themselves.
  const dune = own && pathGap(course.rey, { x: own.down.ax, z: own.down.az }, own.down.bx - own.down.ax, own.down.bz - own.down.az) > SCOUT.room + .3 ? own : undefined
  tumblerPose(aresPlan, 0, end, world.ground, still)
  const to: ScoutState = { ...still, tuck: 0 }
  for (const over of dune ? [dune, undefined] : [undefined]) {
    parts.length = before; course.at = at; course.clock = clock
    if (clock + gap(at, to) / SCOUT.fastest + JOIN > end) return
    if (over) {
      if (!course.go({ x: over.down.ax, z: over.down.az }, .7)) continue
      // From the lip it is the very roll of its round, at another time.
      const { offset } = aresPlan.routines[0], length = over.down.start + over.down.duration - over.rim.start - .001
      const lip = course.at, there = course.clock, n = parts.length
      const down = () => {
        course.add({ kind: 'dune', start: course.clock, end: course.clock + length, from: course.at, shift: over.rim.start - offset - course.clock, face: yawOf(over.rim.ex, over.rim.ez), down: over.down })
        return course.go(to, SCOUT.steep)
      }
      if (!down()) continue
      const spare = end - JOIN - course.clock
      if (spare < 0) continue
      parts.length = n; course.at = lip; course.clock = there
      course.stand(yawOf(course.rey.x - lip.x, course.rey.z - lip.z), spare, COMPANY.guide)
      down()
      course.add({ kind: 'join', start: course.clock, end, from: course.at, to })
      return clock
    }
    if (!course.go(to, SCOUT.steep)) continue
    const spare = end - JOIN - course.clock
    if (spare < 0) continue
    parts[before - 1] = { ...wait, end: wait.end + spare }
    for (let i = before; i < parts.length; i++) { parts[i].start += spare; parts[i].end += spare }
    course.add({ kind: 'join', start: end - JOIN, end, from: course.at, to })
    return clock + spare
  }
}

/** Build a leg from its record and the one before it. Nothing here asks who is looking. */
export function buildLeg(aresPlan: AresPlan, world: ScoutWorld, e: CreatureEvent, prior?: ScoutLeg): ScoutLeg | undefined {
  const first = outbound(aresPlan, world, e, prior)
  if (!first || first.leave >= e.end || !atHome(aresPlan, e.end)) return
  return { event: e, parts: first.course.parts, leave: first.leave, course: first.course, built: world.built?.(), since: prior?.since ?? e.start, count: (prior?.count ?? 0) + 1, reach: first.course.reach }
}

/** What it does before it goes home. The way back is another question, asked for several ends. */
function outbound(aresPlan: AresPlan, world: ScoutWorld, e: CreatureEvent, prior?: ScoutLeg): { course: Course; leave: number } | undefined {
  if ((e.after ?? 0) !== (prior?.event.start ?? 0)) return
  const from = newScoutState()
  if (prior) sampleLeg(aresPlan, prior, e.start, world, from)
  else {
    if (!atHome(aresPlan, e.start)) return
    tumblerPose(aresPlan, 0, e.start, world.ground, from)
  }
  // A new leg begins with a ball that is rolling, or with somebody standing still.
  if (from.trot > 0 || (from.speed > 0 && from.tuck < 1) || from.piled > 0) return
  const angle = e.heading! * PI / 180, hx = -sin(angle), hz = -cos(angle)
  const rey = { x: e.x / 4, z: e.z / 4 }, course = new Course(aresPlan, world, from, e.start, rey)
  if (e.cue === COMPANY.goodbye) {
    if (from.speed > 0) {
      const path = course.way({ x: cos(from.yaw), z: -sin(from.yaw) }, [ahead(from, cos(from.yaw), -sin(from.yaw), 14)], SCOUT.steep, 0)
      if (!path || !course.roll(path, 0, from.speed)) return
    } else if (from.tuck > 0) return
    course.stand(yawOf(rey.x - course.at.x, rey.z - course.at.z), SCOUT.farewell, COMPANY.goodbye)
    return { course, leave: course.clock }
  }
  const through = e.cue === COMPANY.follow
  // On the side of Rey it is on already. Where it would stand in the way, a little ahead is enough.
  const side = (from.x - rey.x) * -hz + (from.z - rey.z) * hx < 0 ? -1 : 1
  const lead = e.cue === COMPANY.guide ? GUIDES : SCOUT.ahead
  const to = { x: rey.x - hz * side * SCOUT.beside + hx * lead, z: rey.z + hx * side * SCOUT.beside + hz * lead }
  const d = gap(from, to)
  if (through && d > .8) {
    const speed = max(SCOUT.slowest, min(SCOUT.fastest, d))
    const on = speed * SCOUT.carry + speed * speed / (2 * SCOUT.brake) + ROUND
    // A ball that rolls already curves round after Rey, right back too.
    // From far behind it goes over to its own side early and passes Rey there, not slantwise over the way they walk.
    const behind = (to.x - from.x) * hx + (to.z - from.z) * hz, lane = behind > 8 ? [ahead(to, hx, hz, -.55 * behind)] : []
    const along = from.speed > 0 ? { x: cos(from.yaw), z: -sin(from.yaw) } : undefined, beyond = ahead(to, hx, hz, on)
    // A way that ends before it is there counts with what is missing.
    const metres = (way: Trail, pass: number) => way.passes[pass] ?? way.s[way.s.length - 1] + 2 * hypot(way.x[way.x.length - 1] - to.x, way.z[way.z.length - 1] - to.z)
    let pass = lane.length, path = course.way(along, [...lane, to, beyond], SCOUT.steep, 0)
    if (!path || metres(path, pass) > DETOUR * d + TURNING) {
      // Something big is between them. The map of its ground knows the shortest way round.
      const places = world.back?.between(from, to)
      // From a stop it can set off any way it likes, and then it gets through closer gaps.
      const round = places && ((!along && course.laid([...places, to], SCOUT.steep)) || course.way(along, [...places, to, beyond], SCOUT.steep, 0))
      const at = round && round.passes.length === 1 && !along ? 0 : places?.length ?? 0
      if (round && (!path || metres(round, at) < metres(path, pass))) { path = round; pass = at }
    }
    if (!path) return
    const long = path.s[path.s.length - 1]
    course.reach = metres(path, pass); course.arrives = path.passes[pass] !== undefined
    if (!course.roll(path, min(long, (path.passes[pass] ?? long) + on - ROUND), speed)) return
  } else if (from.speed > 0) {
    // To its place beside Rey. Where the place is how far it needs to brake, it does just that.
    const way = { x: cos(from.yaw), z: -sin(from.yaw) }, there = abs((to.x - from.x) * way.z - (to.z - from.z) * way.x) > .5 || d > from.speed * from.speed / (2 * SCOUT.hardest) + .5
    const path = there ? course.way(way, [to, ahead(to, hx, hz, 14)], SCOUT.steep, 0) : trail(world, from, way, [ahead(from, way.x, way.z, 14)], SCOUT.steep, 0)
    if (!path || !course.roll(path, there ? path.passes[0] ?? 0 : 0, from.speed)) return
  } else if (e.cue !== COMPANY.greet && e.cue !== COMPANY.rest && d > (e.cue === COMPANY.guide ? 2 : 5)) {
    if (from.tuck > 0) return
    if (!course.go(to, SCOUT.steep)) return
  } else if (from.tuck > 0) return
  const leave = course.clock + SCOUT.hold
  course.stand(yawOf(rey.x - course.at.x, rey.z - course.at.z), SCOUT.hold, e.cue!)
  return { course, leave }
}
const ahead = (p: Spot, dx: number, dz: number, metres: number): Spot => ({ x: p.x + dx * metres, z: p.z + dz * metres })

function homeward(aresPlan: AresPlan, world: ScoutWorld, e: CreatureEvent, { course, leave }: { course: Course; leave: number }, prior?: ScoutLeg): ScoutLeg | undefined {
  if (leave >= e.end || !atHome(aresPlan, e.end)) return
  const { at, clock, parts } = course, n = parts.length, wait = parts[n - 1]
  const goes = wayHome(aresPlan, world, course, e.end, e.cue === COMPANY.goodbye)
  const leg = goes === undefined ? undefined : { event: e, parts: [...parts], leave: goes, built: world.built?.(), since: prior?.since ?? e.start, count: (prior?.count ?? 0) + 1, reach: course.reach }
  parts.length = n; parts[n - 1] = wait; course.at = at; course.clock = clock
  return leg
}

/** Whether it could not even be there by `end` as the crow flies. Looked up first, because it costs next to nothing. */
function tooSoon(aresPlan: AresPlan, world: ScoutWorld, { at, clock }: Course, end: number): boolean {
  tumblerPose(aresPlan, 0, end, world.ground, still)
  return clock + gap(at, still) / SCOUT.fastest + JOIN > end
}

/** Whether a world is worth a trip: the scout has a lip of its own, and a way home from most of the ground round it. */
export function* worthATrip(aresPlan: AresPlan, world: ScoutWorld): Generator<SliceStep, boolean> {
  const dune = duneLegs(aresPlan)
  if (!dune) return false
  const back = world.back = new WayBack(world, { x: dune.down.bx, z: dune.down.bz }, SCOUT.far)
  yield* back.fill()
  return back.share > WORTH
}
/** The least share of the ground within reach it has to have a way home from. */
const WORTH = .4

const near = (p: Spot, ref: Spot, size: number) => ({ x: nearestImage(p.x, ref.x, size), z: nearestImage(p.z, ref.z, size) })

/** What this client knows of the scout's company, and what it asks for when it is its own Rey who waits. */
export class ScoutCompany {
  inviting = false
  private leg?: ScoutLeg
  private pending?: ScoutLeg
  /** What it broke off for `leg`: a picture can be drawn a moment behind the room's clock. */
  private before?: ScoutLeg
  /** Which side it tries next where something stood in the way. */
  private aside = 0
  /** The leg it is working out to ask for, a piece in each frame. */
  private asking?: Generator<void, void>
  /** Whether what it met last in `free` was one of the other tumblers. */
  private kin = false
  private readonly here = newScoutState()
  private readonly then = newScoutState()
  private readonly other = newTumblerState()
  private readonly body = newScoutState()
  private readonly seen: Spot = { x: 0, z: 0 }
  private epoch = -1
  private calm = 0
  private idle = 0
  private gone = 0
  /** Which way Rey went, and how fast that turns, radians a second. */
  private course = 0
  private turn = 0
  readonly friends = 'the rust tumbler scout'
  /** How much Rey has turned lately, radians. */
  private sway = 0
  private next = 0
  private now = 0
  /** When the leg begins that it has asked the room for and not heard yet. */
  private sent = 0
  /** How much further ahead it asks, after working one out took too long. */
  private early = 0
  /** The last leg it asked for, with its way home, whether something stands there by now, and when it looked. */
  private going?: ScoutLeg
  private blocked = false
  private looked = 0
  /** How many times in a row it found no way after Rey. */
  private refused = 0
  private invite = 0
  private restUntil = 0
  private lastWho = -1
  constructor(private readonly aresPlan: AresPlan, private readonly world: ScoutWorld, private readonly offered: boolean) {}

  /** True while it is away from its round, and then where it is. */
  sample(t: number, out: ScoutState, parked?: readonly Parked[]): boolean {
    const { pending, leg, before } = this
    const now = pending && t >= pending.event.start ? pending : leg && t >= leg.event.start ? leg : before
    if (!now || t < now.event.start || t >= now.event.end) return false
    sampleLeg(this.aresPlan, now, t, this.world, out, parked)
    waitBefore(now, t, this.world, out)
    return true
  }

  /** Take what the room has agreed. Asked by the map and Search too, when nobody is near enough to draw it. */
  read(t: number) {
    if (this.epoch !== creatureRoomEpoch) {
      this.epoch = creatureRoomEpoch
      this.leg = this.pending = this.before = this.asking = undefined
      this.calm = this.idle = this.gone = this.next = this.sent = this.early = this.restUntil = 0
      retellCreatureEvents(plan, 0, 0)
    }
    if (this.pending && t >= this.pending.event.start) { this.before = this.leg; this.leg = this.pending; this.pending = undefined }
    if (creatureRoom()) for (let e; (e = takeCreatureEvent(plan, 0, 0, t));) {
      const leg = buildLeg(this.aresPlan, this.world, e, e.after ? this.pending ?? this.leg : undefined)
      if (!leg) continue
      if (e.start > t) this.pending = leg
      else { this.before = e.after ? this.pending ?? this.leg : undefined; this.pending = undefined; this.leg = leg }
    }
    if (this.leg && t >= this.leg.event.end) {
      this.restUntil = this.leg.event.end + creatureCooldown(this.leg.event)
      this.lastWho = this.leg.event.who
      this.leg = this.before = undefined
    }
  }

  /** `parked`: the vehicles that stand still. Only the one who asks looks at those. */
  update(t: number, dt: number, rey: WorldPerson | undefined, parked: readonly Parked[] = []) {
    this.read(t)
    this.now = t
    this.inviting = false
    const { aresPlan, world } = this, room = creatureRoom()
    if (!this.offered || !rey || !companyEnabled() || (room && !room.speaksFor(rey.id)) ||
      !Number.isFinite(rey.x + rey.y + rey.z + (rey.vx ?? 0) + (rey.vz ?? 0) + (rey.heading ?? 0) + t)) return
    const prior = this.leg, claim = this.pending ?? prior
    if (claim && claim.event.who !== rey.id) return
    const vx = rey.vx ?? 0, vz = rey.vz ?? 0, speed = hypot(vx, vz)
    this.idle = rey.onFoot && speed < .45 ? this.idle + dt : 0
    const going = atan2(-vx, -vz), bend = dt > 0 ? short(this.course, going) / dt : 0
    // A corner is no bend: after it they go straight on.
    this.turn = speed < 2 || abs(bend) > 1.5 ? 0 : this.turn + (bend - this.turn) * min(1, dt / .3)
    this.sway = speed < 2 ? 0 : this.sway * Math.exp(-dt / 1.5) + abs(bend) * dt
    this.course = going
    const b = this.here
    if (!this.sample(t, b)) tumblerPose(aresPlan, 0, t, world.ground, b)
    this.seen.x = rey.x; this.seen.z = rey.z
    const pos = near(rey, b, world.size), apart = gap(pos, b)
    if (rey.onFoot && speed < 3 && apart <= SCOUT.arm && abs(rey.y - b.y) < 2.5 && claim?.event.cue !== COMPANY.goodbye && (!claim || t < claim.leave)) this.inviting = true
    this.gone = apart > SCOUT.lost ? this.gone + dt : 0
    if (this.pending) this.asking = undefined
    if (this.asking) {
      for (let n = 0; n < PIECES; n++) if (this.asking.next().done) { this.asking = undefined; break }
      return
    }
    if (this.sent) {
      // The room has still to say it. A second one would follow nothing.
      const heard = (this.pending ?? this.leg)?.event.start ?? 0
      if (heard < this.sent - .01 && t < this.sent + .4) return
      this.sent = 0
    }
    if (this.pending || t < this.next) return
    const start = t + LEAD + this.early
    if (!prior) {
      if (!rey.onFoot || speed > 3 || abs(rey.vy ?? 0) > 2 || apart > SCOUT.notice || abs(rey.y - b.y) > 3 || (this.lastWho === rey.id && t < this.restUntil)) { this.calm = 0; return }
      this.calm += min(dt, .25)
      if ((this.calm < SCOUT.patience && !rey.waving && !rey.resting) || !atHome(aresPlan, start)) return
      this.ask(start, rey, parked, pos, COMPANY.greet, rey.heading ?? 0)
      return
    }
    const { event: last } = prior, age = start - last.start
    if (last.cue === COMPANY.goodbye || age < 1 || start >= last.end || prior.count >= COMPANY_HOPS) return
    const s = sampleLeg(aresPlan, prior, start, world, this.then)
    if (start >= prior.leave - SETTLE) return
    const walking = speed >= .45
    if (t > this.looked + .5 || t < this.looked) { this.looked = t; this.blocked = !!this.going && abs(this.going.event.start - last.start) < .01 && !this.stillGood(this.going.parts, t) }
    // It curls up once, not anew for every step Rey takes meanwhile.
    const does = prior.parts[partAt(prior.parts, start)]
    if (walking && last.cue === COMPANY.follow && does.kind === 'roll' && start < does.start + does.go) return
    if (s.trot > 0 || (s.speed > 0 && s.tuck < 1) || (!walking && s.speed === 0 && s.tuck > 0)) return
    const dune = duneLegs(aresPlan), foot = dune && { x: dune.down.bx, z: dune.down.bz }, lip = dune && { x: dune.down.ax, z: dune.down.az }
    const atDune = !!foot && !!lip && prior.count > 3 && min(gap(pos, foot), gap(pos, lip), gap(s, lip)) < SCOUT.dune
    if (!rey.onFoot || this.gone > SCOUT.lostFor ||
      start - prior.since > COMPANY_SECONDS - 62 || prior.count >= COMPANY_HOPS - 2 || (atDune && this.idle > 1.2 && t >= this.invite)) {
      this.ask(start, rey, parked, pos, COMPANY.goodbye, rey.heading ?? 0, prior)
      return
    }
    if (walking) {
      const heading = going + this.turn * (LEAD + 1)
      const will = onward(pos, vx, vz, this.turn, LEAD + 1, { x: 0, z: 0 })
      const reach = gap(pos, will)
      if (reach > SCOUT.reach) { will.x = pos.x + (will.x - pos.x) * SCOUT.reach / reach; will.z = pos.z + (will.z - pos.z) * SCOUT.reach / reach }
      if (last.cue === COMPANY.follow && s.speed > 0 && !this.blocked) {
        // Still right: where it will be a second later is where a new leg would put it.
        const on = sampleLeg(aresPlan, prior, start + 1, world, this.then)
        const turned = abs(short(heading, last.heading! * PI / 180)), runs = on.speed > 0 && age < SCOUT.carry
        if (runs && turned < .2 && abs(gap(on, will) - hypot(SCOUT.beside, SCOUT.ahead)) < 1.1) return
      }
      const far = gap(will, aresPlan.site) > SCOUT.far
      this.refused++
      // Too far from home, or no way after them for a while: it does not roll on to where they were going, it stops and looks.
      if (last.cue === COMPANY.follow && s.speed > 0 && (far || (this.refused > 4 && this.refused % 2))) {
        this.stop(start, rey, parked, prior)
        return
      }
      if (!far) this.ask(start, rey, parked, will, COMPANY.follow, heading, prior)
      return
    }
    const cue = rey.waving || (rey.vy ?? 0) > 2 ? COMPANY.play : rey.resting || this.idle > 6 ? COMPANY.rest : undefined
    if (s.speed > 0) {
      if (last.cue !== COMPANY.follow) return
      // Beside Rey, if there is room to roll there. Else right where it is.
      if (this.refused++ % 2) this.stop(start, rey, parked, prior)
      else this.ask(start, rey, parked, pos, cue ?? COMPANY.guide, last.heading! * PI / 180, prior)
      return
    }
    // Somebody built in its way home, or dug there. It asks for another way while it can.
    if (this.blocked) { this.ask(start, rey, parked, pos, cue ?? COMPANY.rest, rey.heading ?? 0, prior); return }
    if (cue === COMPANY.play && (last.cue !== COMPANY.play || age > 3)) { this.ask(start, rey, parked, pos, cue, rey.heading ?? 0, prior); return }
    if (foot && !rey.resting && t >= this.invite && this.idle > 2.5 && age > 3) {
      const d = gap(pos, foot)
      if (d > SCOUT.dune && d < SCOUT.near) {
        this.ask(start, rey, parked, pos, COMPANY.guide, atan2(pos.x - foot.x, pos.z - foot.z), prior)
        this.invite = t + SCOUT.invite
        return
      }
    }
    if (apart > SCOUT.over && age > 1.5) { this.ask(start, rey, parked, pos, COMPANY.guide, last.heading! * PI / 180, prior); return }
    // Somebody who stays has its company for as long as the chain allows.
    if (age > 4 && start > prior.leave - 3) this.ask(start, rey, parked, pos, cue ?? COMPANY.rest, rey.heading ?? 0, prior)
  }

  /** As short as it can, along the way it is rolling. */
  private stop(start: number, rey: WorldPerson, parked: readonly Parked[], prior: ScoutLeg) {
    const now = sampleLeg(this.aresPlan, prior, start, this.world, this.then), dx = cos(now.yaw), dz = -sin(now.yaw)
    const lead = now.speed * now.speed / (2 * SCOUT.hardest) - GUIDES
    const at = { x: now.x + dx * lead + dz * SCOUT.beside, z: now.z + dz * lead - dx * SCOUT.beside }
    this.aside = 0
    this.ask(start, rey, parked, at, COMPANY.guide, atan2(-dx, -dz), prior, true)
  }

  private ask(start: number, { id, vx = 0, vz = 0 }: WorldPerson, parked: readonly Parked[], at: Spot, cue: number, heading: number, prior?: ScoutLeg, stops = false) {
    this.next = start - LEAD + .15
    if (cue !== COMPANY.goodbye && gap(at, this.aresPlan.site) > SCOUT.far) return
    // Whoever lists the vehicles writes over the list in every frame.
    this.asking = this.plan(start, { id, vx, vz, turn: this.turn }, near(this.seen, this.here, this.world.size), parked.filter(car => car.id !== id).map(car => ({ ...car })), at, cue, heading, prior, stops)
  }

  /** One try. What is in the way here may not be a little to one side, a moment later. */
  private *plan(start: number, rey: { id: number; vx: number; vz: number; turn: number }, pos: Spot, parked: readonly Parked[], at: Spot, cue: number, heading: number, prior?: ScoutLeg, stops = false): Generator<void, void> {
    const { aresPlan, world } = this, t = start - LEAD
    const from = prior ? sampleLeg(aresPlan, prior, start, world, this.body) : this.here
    // Somebody who came closer than that by themselves is only not rolled at.
    const room = min(stops ? SCOUT.touch : SCOUT.room - .1, pathGap(from, pos, rey.vx * LEAD, rey.vz * LEAD) - .05)
    // Further out on the side it is on, so that its way never leads closer past Rey.
    const off = (from.x - at.x) * cos(heading) - (from.z - at.z) * sin(heading), side = off < 0 ? -1 : 1
    // Somebody who picks their way between the rocks is not overtaken: it stays in their track until they walk on.
    const after = cue === COMPANY.follow && (from.x - pos.x) * -sin(heading) + (from.z - pos.z) * -cos(heading) < 0
    let aside = cue === COMPANY.goodbye || cue === COMPANY.greet ? 0 : (!after ? ASIDES : this.sway > RESTLESS ? AFTER : WIDE)[this.aside++ % ASIDES.length]
    const behind = aside === BEHIND
    if (behind) {
      // To where Rey is now, and on in their track: where they can walk there is most often a way for it too.
      if (cue !== COMPANY.follow) return
      aside = -SCOUT.beside
    } else if (aside > abs(off)) aside += 2 * SCOUT.beside
    // A leg passes its place on the side the scout comes from. With the place beyond it that is the other one.
    aside *= side
    const turn = Math.round(heading * 180 / PI), hx = -sin(heading), hz = -cos(heading), base = behind ? ahead(pos, hx, hz, -SCOUT.ahead - 1.5) : at
    // The room measures from where Rey is by the time it hears, and they walk on meanwhile. Who runs is a few steps
    // further or less far by then.
    const there = { x: pos.x + rey.vx * HEARD, z: pos.z + rey.vz * HEARD }
    const dx = base.x - hz * aside - there.x, dz = base.z + hx * aside - there.z, share = min(1, min(SCOUT.reach, 11.6 - .15 * hypot(rey.vx, rey.vz)) / (hypot(dx, dz) || 1))
    const e: CreatureEvent = {
      plan, group: 0, member: 0, kind: CREATURE_COMPANY, who: rey.id, start, end: start, cue, heading: mod(turn, 360),
      after: prior?.event.start ?? 0, x: toQuarters(there.x + dx * share), z: toQuarters(there.z + dz * share),
    }
    const first = outbound(aresPlan, world, e, prior)
    if (!first || (cue === COMPANY.follow && this.strays(first.course, prior!, from, from.speed > 0 ? 1 : 1 + this.refused / 5, e))) return
    yield
    // The soonest it can be home. At goodbye it takes the time for its dune, when that is free.
    let best: ScoutLeg | undefined, second: ScoutLeg | undefined
    const overDune = (leg: ScoutLeg) => leg.parts.some(part => part.kind === 'dune')
    for (let seconds = ceil(first.leave - start) + 1, tries = 0; seconds <= 60 && tries < 8; seconds += .25) {
      const end = start + seconds
      if (prior && end - prior.since > COMPANY_SECONDS) break
      if (!atHome(aresPlan, end) || tooSoon(aresPlan, world, first.course, end)) continue
      const leg = homeward(aresPlan, world, { ...e, end }, first, prior)
      yield
      if (!leg || (best && !overDune(leg))) continue
      tries++
      const until = this.stillGood(leg.parts) ? yield* this.free(leg, rey, pos, room, start, parked) : start
      // In somebody's way before it even leaves: that is the same whenever it does. Later, it may leave at another time.
      if (until < first.leave && !this.kin) return
      // Somebody of its own is there just then. They are off again in a few seconds.
      if (until < leg.event.end) {
        if (this.kin && until > start + KIN) second ??= leg
        seconds += tries
        continue
      }
      best = leg
      if (cue !== COMPANY.goodbye || overDune(leg)) break
    }
    best ??= second
    if (!best) return
    // Somebody crosses the way to its lip just now. It stays with Rey a little longer and asks again.
    const dune = duneLegs(aresPlan)
    if (cue === COMPANY.goodbye && dune && prior && !overDune(best) && prior.leave - start > 2 &&
      min(gap(at, { x: dune.down.bx, z: dune.down.bz }), gap(at, { x: dune.down.ax, z: dune.down.az })) < SCOUT.dune) return
    // Too late for the others to hear it in time. A goodbye has the longest ways to look at, and no hurry: it asks further ahead.
    if (this.now > start - .15) { if (cue === COMPANY.goodbye) this.early = min(.9, this.early + .3); return }
    // Rey has stopped or turned meanwhile. The room knows them a moment late, and would refuse a place further off than that.
    const late = near(this.seen, this.here, world.size), to = { x: e.x / 4, z: e.z / 4 }
    if (max(gap(late, to), gap({ x: late.x - .15 * rey.vx, z: late.z - .15 * rey.vz }, to)) > 11.8) return
    this.going = best
    this.sent = start; this.early = 0
    const agrees = creatureRoom()
    if (agrees) agrees.send(best.event)
    else this.pending = best
    if (!prior) this.invite = t + SCOUT.invite
    this.calm = this.aside = this.refused = 0
    this.next = t + .5
  }

  /**
   * Whether it is the long way round the rocks. Who is on the way already does not change to a longer one, or it would
   * look for another way at every step Rey takes and come along none of them. Who stands and is left behind takes a longer
   * one the longer it waits.
   */
  private strays(course: Course, prior: ScoutLeg, from: Spot, patience: number, e: CreatureEvent): boolean {
    const part = prior.parts[0], last = prior.event
    if (last.cue === COMPANY.follow && part.kind === 'roll' && e.start < part.end) {
      const left = prior.reach - runMetres(part.run, max(0, e.start - part.start - part.go))
      if (left > 4) return course.reach > left + 1.4 * hypot(e.x - last.x, e.z - last.z) / 4 + 3
    }
    return course.reach > (DETOUR * hypot(e.x / 4 - from.x, e.z / 4 - from.z) + TURNING) * (course.arrives ? patience : 1)
  }

  /** Nobody has built in the way, or shaped the ground there so that it could not roll, since the world was made. */
  private stillGood(parts: readonly Part[], after = -Infinity): boolean {
    const { world } = this
    const good = (x: number, z: number) => (world.unbuilt?.(x, z, .5) ?? true) && world.now(x, z) > world.liquid(x, z)
    return parts.every(part => {
      if (part.end < after) return true
      if (part.kind === 'trot') return good(part.x, part.z)
      if (part.kind !== 'roll') return true
      const { x, z, s } = part.path
      const gone = runMetres(part.run, max(0, after - part.start - part.go))
      for (let i = 0, last = world.now(x[0], z[0]); i < s.length && s[i] <= part.run.metres + .5; i++) {
        if (s[i] < gone) { last = world.now(x[i], z[i]); continue }
        const y = world.now(x[i], z[i])
        // As steep as the way was made is good enough. The dune is steeper than what it rolls over elsewhere.
        if (!good(x[i], z[i]) || (i && abs(y - last) > .7 * hypot(x[i] - x[i - 1], z[i] - z[i - 1]) + .02)) return false
        last = y
      }
      return true
    })
  }

  /** It keeps off Rey, where they will both be, off every vehicle that stands, and off the other tumblers at home. Returns until when. */
  private *free(leg: ScoutLeg, { vx, vz, turn }: { vx: number; vz: number; turn: number }, pos: Spot, room: number, start: number, parked: readonly Parked[]): Generator<void, number> {
    const { aresPlan, world, body: s, other } = this, { site } = aresPlan, stands = hypot(vx, vz) < .45
    this.kin = false
    samplePart(aresPlan, leg.parts[0], start, world, s)
    const passes = !stands && (s.x - pos.x) * vx + (s.z - pos.z) * vz < 0
    for (let t = start + .1, n = 1; t < leg.event.end - JOIN; t += .12, n++) {
      if (n % 60 === 0) yield
      samplePart(aresPlan, leg.parts[partAt(leg.parts, t)], t, world, s)
      const ahead = t - start + LEAD
      // A walk is only guessed a moment ahead. They may go a little slower or faster than now, stop at any step, which the
      // scout can only answer a second later, or go on round the bend they are in.
      if (ahead < (stands ? 20 : 4)) {
        const since = stands ? 0 : max(0, ahead - ANSWER), x = stands ? 0 : vx, z = stands ? 0 : vz, a = (this.sway > RESTLESS ? .4 : .85) * since, b = 1.15 * ahead
        guess.x = pos.x + x * a; guess.z = pos.z + z * a
        if (pathGap(s, guess, x * (b - a), z * (b - a)) < room) return t
        // Whoever it overtakes may also veer to either side before it can answer.
        if (passes) for (const veer of VEERS) {
          const c = cos(veer), d = sin(veer), on = b - since
          if (pathGap(s, guess, x * (since - a) + (x * c - z * d) * on, z * (since - a) + (z * c + x * d) * on) < room) return t
        }
        if (!stands && turn) {
          onward(pos, vx, vz, turn, since, guess); onward(pos, vx, vz, turn, ahead, bent)
          if (pathGap(s, guess, bent.x - guess.x, bent.z - guess.z) < room || pathGap(s, bent, pos.x + vx * ahead - bent.x, pos.z + vz * ahead - bent.z) < room) return t
        }
      }
      for (const car of parked) if (hypot(car.x - s.x, car.z - s.z) < car.radius + SCOUT.parked - .1) return t
      if (gap(s, site) < site.radius) for (let i = 1; i < TUMBLERS; i++) {
        tumblerPose(aresPlan, i, t, world.ground, other)
        if (gap(other, s) < SCOUT.crowd) { this.kin = true; return t }
      }
    }
    return leg.event.end
  }
}

/** What it tries one after the other, metres further out than beside Rey. */
const BEHIND = Infinity, ASIDES = [0, 1.5, BEHIND, 3, 5, -6.5], AFTER = [BEHIND, 0, 1.5, 3, 5, -6.5], WIDE = [3, 4.5, BEHIND, 6, 1.5, 0, -6.5]
/** How far somebody may veer while it overtakes them, radians. */
const VEERS = [-.4, -.2, .2, .4]
/** From this much turning within the last second or two, radians, nobody can tell where somebody goes next. */
const RESTLESS = .9

/** `id`: whose it is, if it is a vehicle or somebody on foot. */
export interface Parked extends Spot { radius: number; id?: number }

const guess: Spot = { x: 0, z: 0 }, bent: Spot = { x: 0, z: 0 }
const beside: OnTrail = { x: 0, z: 0, dx: 1, dz: 0 }

/**
 * Round a vehicle that has stopped in the way since the leg was agreed: to the side the way passes on already, most
 * beside the vehicle, and nothing at either end. A pure function of the leg and where the vehicle stands.
 */
function stepAside(parts: readonly Part[], t: number, parked: readonly Parked[], who: number, out: ScoutState) {
  let i = partAt(parts, t)
  const walked = parts[i]
  // Where it stops beside one it stays aside.
  while (i > 0 && parts[i].kind !== 'roll' && parts[i].kind !== 'dune') i--
  const part = parts[i]
  if (part.kind === 'dune') { roundOnDune(part.down, parked, who, out); return }
  if (part.kind !== 'roll') return
  const { path, run } = part, moved = runMetres(run, t - part.start - part.go)
  const on = moved + (walked.kind === 'trot' ? gap(walked.from, out) : 0)
  for (const car of parked) {
    // The one it is with it keeps off by itself. Everybody has to leave out the same one.
    if (car.id === who) continue
    const r = car.radius + SCOUT.parked, reach = 3 * r
    if (abs(out.x - car.x) > reach || abs(out.z - car.z) > reach) continue
    let best = Infinity, at = 0
    for (let k = 0; k < path.s.length && path.s[k] <= run.metres; k++) {
      const d = hypot(path.x[k] - car.x, path.z[k] - car.z)
      if (d < best) { best = d; at = path.s[k] }
    }
    if (best >= r) continue
    onTrail(path, at, beside)
    const side = (car.x - beside.x) * -beside.dz + (car.z - beside.z) * beside.dx > 0 ? -1 : 1
    const off = (r - best) * ease((reach - abs(on - at)) / (2 * r)) * side
    out.x -= beside.dz * off; out.z += beside.dx * off
  }
}

/** The same on the straight roll down its dune: it still leaves from the lip, and arrives at the foot. */
function roundOnDune(down: Leg, parked: readonly Parked[], who: number, out: ScoutState) {
  const long = hypot(down.bx - down.ax, down.bz - down.az), dx = (down.bx - down.ax) / long, dz = (down.bz - down.az) / long
  const on = (out.x - down.ax) * dx + (out.z - down.az) * dz
  for (const car of parked) {
    if (car.id === who) continue
    const r = car.radius + SCOUT.parked, along = (car.x - down.ax) * dx + (car.z - down.az) * dz, across = (car.z - down.az) * dx - (car.x - down.ax) * dz
    const at = max(0, min(long, along)), best = hypot(along - at, across)
    if (best >= r || abs(on - at) > 3 * r) continue
    const lo = max(0, at - 3 * r), hi = min(long, at + 3 * r)
    const near = on < at ? (on - lo) / max(.01, at - r - lo) : (hi - on) / max(.01, hi - at - r)
    const off = (r - best) * ease(near) * (across > 0 ? -1 : 1)
    out.x -= dz * off; out.z += dx * off
  }
}

/** Metres it takes to stop before something that was not there when it set off. */
const SKID = 6

/**
 * Before a hall somebody has built across its way it stops, opens, stands up and waits. Who asks for its ways plans past
 * the hall, but nobody asks after the goodbye. It looks only when something has been built or taken away.
 */
function waitBefore(leg: ScoutLeg, t: number, world: ScoutWorld, out: ScoutState) {
  const built = world.built?.()
  if (built !== leg.built) { leg.built = built; leg.held = firstHall(leg, t, world) }
  const { held } = leg
  if (!held) return
  const { part, at, brake } = held, age = t - part.start, over = (runMetres(part.run, age - part.go) - at) / brake + 1
  if (over <= 0) return
  const slows = Math.exp(-over), moved = at - brake * slows, open = clamp01(max(over - 2.5, (age - part.still) / TUCK)), up = ease(max(over - 4, age - part.still - TUCK))
  onTrail(part.path, moved, spot)
  out.x = spot.x; out.z = spot.z; out.yaw = yawOf(spot.dx, spot.dz)
  out.roll = part.from.roll + moved / TUMBLER_RADIUS; out.stride = part.from.stride
  out.speed = runSpeed(part.run, max(0, age - part.go)) * slows
  out.tuck = 1 - open; out.curl = ease(out.tuck)
  out.stand = up; out.lounge = out.trot = out.piled = out.peek = 0
  out.lookYaw = .3 * sin(age * .9) * up; out.lookPitch = .24 * up
  out.activity = Activity.Watch; out.segment = -1
  out.y = world.now(out.x, out.z)
  out.slope = tumblerSlope(out, world.now)
}

/** The first hall on the way that is left, seen from where it is now. */
function firstHall({ parts, held }: ScoutLeg, t: number, world: ScoutWorld): ScoutLeg['held'] {
  const { hall } = world
  if (!hall) return
  for (let i = held?.i ?? partAt(parts, t), first = true; i < parts.length; i++, first = false) {
    const part = parts[i]
    if (part.kind !== 'roll') continue
    const { path, run } = part, { x, z, s } = path
    let gone = first ? runMetres(run, t - part.start - part.go) : 0
    if (first && held) gone = min(gone, held.at - .01)
    onTrail(path, gone, spot)
    let clear = !hall(spot.x, spot.z, ROOM), last = gone
    for (let k = 0; k < s.length && s[k] <= run.metres; k++) {
      if (s[k] <= gone) continue
      if (!hall(x[k], z[k], ROOM)) { clear = true; last = s[k] }
      else if (clear) return { part, i, at: last, brake: max(.01, min(SKID, last - gone)) }
    }
  }
}
/** Between the scout's middle and a hall's wall, metres: it opens there. */
const ROOM = .8
