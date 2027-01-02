/**
 * The red-tailed hawk in Rey's company (#2050): it leaves its perch for somebody who waits below or waves,
 * flies ahead along their way, hangs on the wind until they catch up, and banks onto its own round again.
 *
 * The room agrees each leg as one companion record (shared/creatureEvents.ts). A leg is an ordinary
 * `FlightPath` on the same clock as the round: the still knots the hawk leaves from, its own knots out to
 * where it hangs and home again, then the round's own knots from where it joins. `flightPose` draws it, so
 * wings, bank and nose need nothing new, and both ends meet the curve beside them.
 *
 * Every client builds a leg from its record, the leg before it and the land as the world was made, never
 * from a drawn frame:
 *  - x, z is where the guest stood, and the heading is the way they go. The hawk hangs further along it.
 *  - `end` is the time of a knot of the round. It names where the hawk comes home, and so how long it can
 *    hang first. With no further record it simply flies that way home.
 *
 * Only the guest's own client searches. It tries one whole leg a frame and offers only one whose air is
 * clear all the way home.
 */
import {
  COMPANY, COMPANY_HOPS, COMPANY_SECONDS, CREATURE_COMPANY, CREATURE_EVENT_LEAD, CREATURE_PLANS, CREATURE_TRIP_LIMITS,
  creatureCooldown, toQuarters, type CreatureEvent,
} from '../../../../shared/creatureEvents'
import { nearestImage } from '../../../../shared/wrap'
import type { WorldPerson } from '../../people'
import { companyEnabled, creatureRoom, creatureRoomEpoch, retellCreatureEvents, takeCreatureEvent } from '../events'
import {
  MODE_FLAP, MODE_GLIDE, MODE_KITE, MODE_PERCH, requiredClearance, sampleSegment,
  type FlightMode, type FlightPath, type FlightSample, type Knot,
} from '../flight/plan'
import { flightPose, newFlightPose, pitchSteps, type FlightPose } from '../flight/pose'

/** How the hawk keeps company. Metres, seconds and metres a second. */
export const HAWK_COMPANY = {
  /** Somebody this near under its perch, and no further below it, is company. */
  near: 14, below: 14,
  /** From further off, and while it hangs on the wind, it comes for a wave. */
  wave: 45, waveBelow: 80,
  /** Seconds of quiet under the perch that count as an invitation. */
  patience: 1.8,
  /** It looks at its guest this long before it leaves the perch. */
  look: 1.9,
  /** How far ahead of its guest it hangs, and how far before somebody who has stopped. */
  ahead: 34, beside: 10,
  /** Height over open ground there, and the least it keeps on the way. */
  high: 7, low: 4.5,
  /** Open means no trunk or rock within this. Elsewhere it keeps over the trees, as on its round. */
  open: 8,
  speed: 12, push: 5,
  /** For somebody who runs, it does not stop: it flies on at this speed toward a place this far ahead of them. */
  runs: 9, hurry: 14, farAhead: 78,
  /** The steepest it climbs or sinks, metres a second. */
  climb: 7, sink: 8,
  /** A guest this near has caught up. */
  caught: 15,
  /** Further off than this for so many seconds, the guest has gone their own way. However fast they go, speed alone never ends it. */
  lost: 60, lostFor: 3,
  /** The least and the longest it hangs in one place before it must start home. */
  wait: 5, most: 26,
  /** It hangs this long before it turns round to look for its guest, and turns this slowly. */
  turnAfter: 2.2, turn: 2.2,
  /** How far it turns its head, radians. */
  gaze: 1.1,
} as const

const C = HAWK_COMPANY
const plan = CREATURE_PLANS.alpineHawk
const MOST = CREATURE_TRIP_LIMITS[CREATURE_COMPANY].most
/** Room in front of a leg on its own clock, so no look a moment back falls off its start. */
const MARGIN = 3
/** The round's knots a leg keeps after the one it joins at. Its last knots and theirs then give one curve. */
const TAIL = 2

type Point = { x: number; z: number }
type Way = Point & { y: number; dx: number; dz: number }

export interface HawkLand {
  /** Side of a wrapping world, or 0. */
  size: number
  /** Ground or water, whichever is higher, as the world was made. */
  surface(x: number, z: number): number
  clear?(x: number, z: number, radius: number): boolean
  canopy: number
}

export interface HawkLeg {
  event: CreatureEvent
  path: FlightPath
  /** When it is off its seat or its hover, hangs, and starts home, room seconds. */
  depart: number
  arrive: number
  leave: number
  hang: Way
  guest: Point
  /** When this company began, and its legs so far. */
  since: number
  count: number
  /** The head turns from the look it had. */
  prior?: HawkLeg
}

const ease = (u: number) => { const v = Math.max(0, Math.min(1, u)); return v * v * (3 - 2 * v) }
const gap = (a: Point, b: Point) => Math.hypot(b.x - a.x, b.z - a.z)
const wrapAngle = (a: number) => Math.atan2(Math.sin(a), Math.cos(a))

/** Knot `g` of a round that goes on for ever, in room seconds. */
function roundKnot(round: FlightPath, g: number): Knot {
  const n = round.knots.length - 1, lap = Math.floor(g / n), k = round.knots[g - lap * n]
  return { ...k, t: k.t - round.phase + lap * round.period }
}

/** The last knot of the round at or before room time `t`. */
function roundIndex(round: FlightPath, t: number): number {
  const n = round.knots.length - 1, lap = Math.floor((t + round.phase) / round.period)
  const within = t + round.phase - lap * round.period
  let i = 0
  while (i < n - 1 && round.knots[i + 1].t <= within) i++
  return lap * n + i
}

/**
 * Where a leg that starts at room time `t` can part from what the hawk is doing: the knots to keep, in room seconds,
 * and which of them holds `t`. At rest that is its seat or its hover. In flight, on a leg, it is three knots on: all
 * that `flightPose` reads round `t` is then the same on both curves.
 */
function origin(round: FlightPath, prior: HawkLeg | undefined, t: number): { knots: Knot[]; still: boolean } | undefined {
  let knots: Knot[]
  if (prior) {
    const all = prior.path.knots, { phase } = prior.path
    let i = 2
    while (i < all.length - 2 && all[i + 1].t - phase <= t) i++
    const a = all[i], still = a.still && all[i + 1].still
    if (!still && (t < prior.depart || all[i + 4].t - phase > prior.arrive + .001)) return
    knots = all.slice(i - 2, still ? i + 2 : i + 4).map(k => ({ ...k, t: k.t - phase }))
  } else {
    const g = roundIndex(round, t)
    knots = [g - 2, g - 1, g, g + 1].map(j => roundKnot(round, j))
  }
  const a = knots[2], b = knots[3], still = a.still && b.still && a.x === b.x && a.z === b.z
  return a.t <= t && t < b.t && (still || prior) ? { knots, still } : undefined
}

/** Lay knots along one smooth bend from `a` to `b`, from rest and to rest where asked, and return its seconds. */
function bend(a: Way, b: Way, from: boolean, rest: boolean, cruise: number, mode: FlightMode, out: Knot[]): number {
  const d = gap(a, b), pull = Math.min(d * .4, 45)
  const x1 = a.x + a.dx * pull, z1 = a.z + a.dz * pull, x2 = b.x - b.dx * pull, z2 = b.z - b.dz * pull
  const at = (u: number) => {
    const v = 1 - u, p = v * v * v, q = 3 * v * v * u, r = 3 * v * u * u, s = u * u * u
    return { x: p * a.x + q * x1 + r * x2 + s * b.x, z: p * a.z + q * z1 + r * z2 + s * b.z }
  }
  const fine = 48, along = [0]
  let last: Point = a
  for (let i = 1; i <= fine; i++) { const p = at(i / fine); along.push(along[i - 1] + gap(last, p)); last = p }
  const length = along[fine]
  // It gathers way from rest and loses it again at one steady push.
  const ends = Number(from) + Number(rest)
  const speed = ends ? Math.min(cruise, Math.sqrt(2 * C.push * length / ends)) : cruise, run = speed * speed / (2 * C.push)
  const seconds = (length + ends * run) / speed
  const when = (s: number) => from && s < run ? 2 * Math.sqrt(s * run) / speed
    : rest && length - s < run ? seconds - 2 * Math.sqrt(Math.max(0, length - s) * run) / speed
    : (s + (from ? run : 0)) / speed
  const n = Math.max(2, Math.ceil(length / 14))
  let j = 0
  last = a
  for (let i = 1; i < n; i++) {
    const s = length * i / n
    while (along[j + 1] < s) j++
    const p = at((j + (s - along[j]) / Math.max(1e-6, along[j + 1] - along[j])) / fine), step = gap(last, p) || 1
    out.push({ ...p, y: a.y + (b.y - a.y) * ease(s / length), t: when(s), mode, still: false, fx: (p.x - last.x) / step, fz: (p.z - last.z) / step })
    last = p
  }
  return seconds
}

const look = {} as FlightSample

/** The clear air the hawk needs under it: a little over open ground, its round's own clearance over trees. */
function need(land: HawkLand, round: FlightPath, x: number, z: number): number {
  if (land.clear?.(x, z, C.open) === false) return requiredClearance(land.canopy, round.perches, x, z)
  let near = Infinity
  for (const p of round.perches) near = Math.min(near, gap(p, { x, z }))
  return C.low * ease(near / 25)
}

/**
 * Raise the leg's own knots, `free` up to the last but one, until the whole way from `first` to `last` is clear. False
 * where that cannot be had, or only too steeply.
 */
function clearWay(land: HawkLand, round: FlightPath, knots: Knot[], first: number, free: number, last: number): boolean {
  // Raising a knot moves nothing sideways, so what each look needs is asked of the land once.
  const floors: Float64Array[] = []
  for (let i = first; i < last; i++) {
    const a = knots[i], b = knots[i + 1]
    const n = a.still && b.still ? 1 : Math.max(4, Math.ceil(gap(a, b) / 2)), floor = new Float64Array(n + 1)
    for (let j = 0; j <= n; j++) {
      const p = sampleSegment(knots, i, a.t + (b.t - a.t) * j / n, look)
      floor[j] = land.surface(p.x, p.z) + need(land, round, p.x, p.z)
      if (!Number.isFinite(floor[j])) return false
    }
    floors.push(floor)
  }
  const own = (i: number) => i >= free && i < last - 1
  for (let pass = 0; ; pass++) {
    let short = 0
    const raise = new Float64Array(knots.length)
    for (let i = first; i < last; i++) {
      const a = knots[i], b = knots[i + 1], floor = floors[i - first], n = floor.length - 1
      for (let j = 0; j <= n; j++) {
        const lack = floor[j] - sampleSegment(knots, i, a.t + (b.t - a.t) * j / n, look).y
        if (lack <= 1e-6) continue
        const k = (j < n / 2 && own(i)) || !own(i + 1) ? i : i + 1
        if (!own(k)) { if (lack > .05) return false; continue }
        raise[k] = Math.max(raise[k], lack + .3)
        short = Math.max(short, lack)
      }
    }
    if (!short) break
    if (pass === 12) return false
    for (let i = first; i <= last; i++) knots[i].y += raise[i]
    // It climbs toward trees from well before them, and comes down well after: the lower knot rises, as on its round.
    const ease = (i: number) => {
      const a = knots[i], b = knots[i + 1], h = (b.t - a.t) * .62
      if (own(i)) a.y = Math.max(a.y, b.y - C.climb * h)
      if (own(i + 1)) b.y = Math.max(b.y, a.y - C.sink * h)
    }
    for (let i = first; i < last; i++) ease(i)
    for (let i = last - 1; i >= first; i--) ease(i)
    // Where it hangs is several knots in one place.
    for (let i = first; i < last; i++) if (own(i) && own(i + 1) && knots[i].still && knots[i + 1].still) {
      let to = i + 1
      while (own(to + 1) && knots[to + 1].still) to++
      const y = Math.max(...knots.slice(i, to + 1).map(k => k.y))
      for (; i <= to; i++) knots[i].y = y
    }
  }
  for (let i = first; i < last; i++) {
    const a = knots[i], h = knots[i + 1].t - a.t
    for (let j = 0; j <= 4; j++) {
      const { vy } = sampleSegment(knots, i, a.t + h * j / 4, look)
      if (vy > C.climb || vy < -C.sink) return false
    }
  }
  return true
}

/** The leg a record describes, or nothing where this world or this hawk has no such leg. */
export function hawkLeg(round: FlightPath, land: HawkLand, e: CreatureEvent, prior?: HawkLeg): HawkLeg | undefined {
  if ((e.after ?? 0) !== (prior?.event.start ?? 0) || e.heading === undefined || round.period < MOST + 4 * MARGIN) return
  const from = origin(round, prior, e.start)
  if (!from) return
  const join = roundIndex(round, e.end + .01) - TAIL
  if (Math.abs(roundKnot(round, join + TAIL).t - e.end) > .01) return
  const home = roundKnot(round, join), after = roundKnot(round, join + 1)
  if (home.mode === MODE_PERCH || after.mode === MODE_PERCH) return
  const leaving = e.cue === COMPANY.goodbye, aside = e.cue === COMPANY.rest, running = e.cue === COMPANY.follow
  const a = from.knots[2], perched = a.mode === MODE_PERCH
  // Where and when it turns onto its own way, and how it faces there.
  const off: Way = { x: a.x, y: a.y, z: a.z, dx: 1, dz: 0 }
  let depart = e.start + (leaving ? 0 : perched ? C.look : .25)
  const knots = from.still ? from.knots.slice(0, 3) : from.knots
  if (from.still) {
    const { yaw } = flightPose(prior?.path ?? round, e.start, newFlightPose())
    off.dx = Math.cos(yaw); off.dz = -Math.sin(yaw)
    // A seat keeps its own two knots: its wings open and fold by the time from each.
    if (!perched) knots.push({ ...a, t: e.start, mode: MODE_KITE, fx: off.dx, fz: off.dz })
  } else {
    const k = knots[knots.length - 1]
    off.x = k.x; off.y = k.y; off.z = k.z; off.dx = k.fx; off.dz = k.fz
    depart = k.t
  }
  const first = from.still ? knots.length - 1 : 2
  const angle = e.heading * Math.PI / 180, dx = -Math.sin(angle), dz = -Math.cos(angle)
  const guest = { x: nearestImage(e.x / 4, a.x, land.size), z: nearestImage(e.z / 4, a.z, land.size) }
  const far = aside ? C.beside : running ? C.farAhead : C.ahead
  const hang: Way = { x: guest.x + dx * far, z: guest.z + dz * far, y: 0, dx, dz }
  let arrive = e.start, free = knots.length
  if (leaving || gap(off, hang) < 6) {
    // A seat or a way through the air is nowhere to hang.
    if (perched || !from.still) return
    Object.assign(hang, off)
  } else {
    hang.y = land.surface(hang.x, hang.z) + Math.max(C.high, need(land, round, hang.x, hang.z))
    if (from.still) knots.push({ ...a, t: depart, fx: off.dx, fz: off.dz, mode: perched ? MODE_PERCH : MODE_KITE })
    free = knots.length
    const d = gap(off, hang), cx = (hang.x - off.x) / d, cz = (hang.z - off.z) / d
    // A little to one side and back, never a ruled line. Alternate legs bend the other way.
    const side = (prior?.count ?? 0) % 2 ? -.35 : .35, s = Math.hypot(1, side)
    // Coming back to somebody it arrives across them, not through a turn on the spot.
    if (dx * cx + dz * cz < .2) { hang.dx = cx; hang.dz = cz }
    const out: Knot[] = [], start = from.still ? { ...off, dx: (cx - cz * side) / s, dz: (cz + cx * side) / s } : off
    arrive = depart + bend(start, hang, from.still, true, running ? C.hurry : C.speed, MODE_FLAP, out)
    for (const k of out) knots.push({ ...k, t: k.t + depart })
    knots.push({ x: hang.x, y: hang.y, z: hang.z, t: arrive, mode: MODE_KITE, still: true, fx: hang.dx, fz: hang.dz })
  }
  // The way home is laid first from where it hangs: its length says when it has to leave.
  const next = roundKnot(round, join + 1), before = roundKnot(round, join - 1)
  let hx = next.x - before.x, hz = next.z - before.z
  const hl = Math.hypot(hx, hz)
  const d = gap(hang, home) || 1
  if (hl > 1) { hx /= hl; hz /= hl } else { hx = (home.x - hang.x) / d; hz = (home.z - hang.z) / d }
  const back: Knot[] = []
  const gx = guest.x - hang.x, gz = guest.z - hang.z, gl = Math.hypot(gx, gz) || 1
  const seconds = bend({ ...hang, dx: (home.x - hang.x) / d, dz: (home.z - hang.z) / d }, { x: home.x, y: home.y, z: home.z, dx: hx, dz: hz }, true, home.still, C.speed, MODE_GLIDE, back)
  const leave = home.t - seconds
  const least = leaving ? .8 : C.wait
  if (leave < arrive + least) return
  const still = (t: number, x: number, z: number) => knots.push({ x: hang.x, y: hang.y, z: hang.z, t, mode: MODE_KITE, still: true, fx: x, fz: z })
  let yx = hang.dx, yz = hang.dz
  if (!leaving && leave - arrive > C.turnAfter + C.turn + 1) {
    const t = aside ? .2 : C.turnAfter
    still(arrive + t, yx, yz)
    yx = gx / gl; yz = gz / gl
    still(arrive + t + C.turn, yx, yz)
  }
  still(leave, yx, yz)
  for (const k of back) knots.push({ ...k, t: k.t + leave, mode: k.y > hang.y + 2 && k.t < seconds * .7 ? MODE_FLAP : MODE_GLIDE })
  const joined = knots.length
  for (let i = 0; i <= TAIL + 2; i++) knots.push(roundKnot(round, join + i))
  if (!clearWay(land, round, knots, first, free, joined + 1)) return
  hang.y = knots[joined - back.length - 1].y
  // Put the leg on the round's own clock, a whole number of the nose's steps along: `pitchAt` then reads the same moments in both.
  const step = round.period / pitchSteps(round.period)
  const base = Math.floor((e.start + round.phase - MARGIN) / step) * step - round.phase
  for (const k of knots) k.t -= base
  if (prior) prior.prior = undefined
  return {
    event: e, path: { knots, period: round.period, perches: round.perches, phase: -base },
    depart, arrive, leave, hang, guest, since: prior?.since ?? e.start, count: (prior?.count ?? 0) + 1, prior,
  }
}

/**
 * The land as it is now, for the guest's own client to check before it offers a leg. The leg itself is built on the
 * land as it was made, so it is the same for somebody who comes after the next stroke. A hill, a house or a tree that
 * somebody has put in the way sends the hawk another way.
 */
function blockedNow(leg: HawkLeg, land: HawkLand, now: HawkLand): boolean {
  const { knots, phase } = leg.path
  for (let i = 0; i < knots.length - 1; i++) {
    const a = knots[i], b = knots[i + 1]
    if (b.t - phase <= leg.depart || a.t - phase >= leg.event.end) continue
    const n = Math.max(1, Math.ceil(gap(a, b) / 3))
    for (let j = 0; j <= n; j++) {
      const p = sampleSegment(knots, i, a.t + (b.t - a.t) * j / n, look), over = p.y - now.surface(p.x, p.z)
      // On the round's own knots near its next seat the round itself has less.
      if (a.t - phase < leg.leave && over < C.low * .7 && p.y - land.surface(p.x, p.z) >= C.low * .7) return true
      if (over < land.canopy * .8 && now.clear?.(p.x, p.z, 4) === false && land.clear?.(p.x, p.z, 4) !== false) return true
    }
  }
  return false
}

/** Where the head turns and how much, from the record alone: -1 to 1 of the way to the guest. */
function gazeAt(leg: HawkLeg, f: FlightPose, t: number, out: { yaw: number; weight: number }) {
  const angle = wrapAngle(Math.atan2(-(leg.guest.z - f.z), leg.guest.x - f.x) - f.yaw)
  // Straight above somebody there is no side to turn to.
  const near = ease((Math.hypot(leg.guest.x - f.x, leg.guest.z - f.z) - 1.5) / 6)
  const hanging = leg.event.cue === COMPANY.goodbye ? 1 - ease((t - leg.leave + .6) / .6)
    : Math.max(f.perched * ease((t - leg.event.start) / .7), ease((t - leg.arrive) / .8) * (1 - ease((t - leg.leave + .8) / .8)))
  // It loses interest behind the shoulder, before the bearing wraps.
  const facing = Math.max(0, Math.min(1, Math.cos(angle) + .5))
  out.yaw = Math.max(-C.gaze, Math.min(C.gaze, angle))
  out.weight = hanging * facing * near
}

const WAYS = [0, 20, -20, 40, -40, 65, -65, 100, -100] as const

export class HawkCompany {
  /** What the prompt calls it, after "Wave to". */
  readonly friends = 'the red-tailed hawk'
  /** Rey could be greeted or answered now: the controls show it (iceFauna/activeCompany.ts). */
  inviting = false
  private leg?: HawkLeg
  private pending?: HawkLeg
  private epoch = -1
  private round?: FlightPath
  private now?: HawkLand
  private calm = 0
  private stopped = 0
  private apart = 0
  private next = 0
  private tries = 0
  private restUntil = 0
  private lastWho = -1
  private readonly here = newFlightPose()
  private readonly look = { yaw: 0, weight: 0 }
  private readonly before = { yaw: 0, weight: 0 }
  private readonly pos = { x: 0, z: 0 }

  /** On a leg, or about to set off on one. */
  get away() { return !!(this.leg || this.pending) }

  private at(t: number) {
    const leg = this.pending && t >= this.pending.event.start ? this.pending : this.leg
    return leg && t >= leg.event.start && t < leg.event.end ? leg : undefined
  }

  /** The travelling hawk at room time `t`, or false while it is on its round. */
  sample(t: number, out: FlightPose): boolean {
    const leg = this.at(t)
    if (!leg) return false
    flightPose(leg.path, t, out)
    return true
  }

  /** How it turns its head toward its guest, the same on every screen. */
  gaze(t: number, f: FlightPose): { readonly yaw: number; readonly weight: number } {
    const leg = this.at(t), look = this.look
    look.yaw = look.weight = 0
    if (!leg) return look
    gazeAt(leg, f, t, look)
    const mix = leg.prior ? ease((t - leg.event.start) / .8) : 1
    if (mix < 1) {
      const old = this.before
      gazeAt(leg.prior!, f, t, old)
      look.yaw = old.yaw + (look.yaw - old.yaw) * mix
      look.weight = old.weight + (look.weight - old.weight) * mix
    }
    return look
  }

  /**
   * `now` is the land as it is, where somebody has shaped it or built on it. `free` is false while the hawk is between
   * two circuits after a stroke: it takes nobody along then.
   */
  update(round: FlightPath, land: HawkLand, t: number, dt: number, rey?: WorldPerson, now?: HawkLand, free = true): void {
    this.now = now
    if (this.epoch !== creatureRoomEpoch || this.round !== round) {
      this.epoch = creatureRoomEpoch
      this.round = round
      this.leg = this.pending = undefined
      this.calm = this.stopped = this.apart = this.next = this.restUntil = this.tries = 0
      retellCreatureEvents(plan, 0, 0)
    }
    const room = creatureRoom()
    if (this.pending && t >= this.pending.event.start) { this.leg = this.pending; this.pending = undefined }
    if (room) for (let e; (e = takeCreatureEvent(plan, 0, 0, t));) {
      const leg = hawkLeg(round, land, e, e.after ? this.pending ?? this.leg : undefined)
      if (!leg) continue
      if (e.start > t) this.pending = leg
      else this.leg = leg
    }
    if (this.leg && t >= this.leg.event.end) {
      this.restUntil = this.leg.event.end + creatureCooldown(this.leg.event)
      this.lastWho = this.leg.event.who
      this.leg = undefined
    }
    this.inviting = false
    if (!free || !rey || !companyEnabled() || (room && !room.speaksFor(rey.id)) ||
      !Number.isFinite(rey.x + rey.y + rey.z + (rey.vx ?? 0) + (rey.vz ?? 0) + (rey.heading ?? 0) + t)) return
    const speed = Math.hypot(rey.vx ?? 0, rey.vz ?? 0)
    this.stopped = speed < .4 ? this.stopped + Math.min(dt, .25) : 0
    const leg = this.leg, claim = this.pending ?? leg
    if (claim && claim.event.who !== rey.id) return
    const f = this.here
    if (!this.sample(t, f)) flightPose(round, t, f)
    const pos = this.pos
    pos.x = nearestImage(rey.x, f.x, land.size)
    pos.z = nearestImage(rey.z, f.z, land.size)
    const d = gap(pos, f), under = f.y - rey.y
    this.apart = claim && d > C.lost ? this.apart + Math.min(dt, .25) : 0
    if (this.pending) return
    if (!leg) this.greet(round, land, t, dt, rey, speed, pos, d, under, f)
    else this.lead(round, land, t, rey, speed, pos, d, leg)
  }

  private greet(round: FlightPath, land: HawkLand, t: number, dt: number, rey: WorldPerson, speed: number, pos: Point, d: number, under: number, f: FlightPose) {
    const perched = f.perched === 1
    const hanging = !perched && round.knots[f.knot].still && round.knots[f.knot + 1].still
    const near = perched && d <= C.near && under <= C.below && under > -C.below
    const called = (perched || hanging) && d <= C.wave && under <= C.waveBelow && under > -C.below
    if (!rey.onFoot || speed > 3 || !called || (this.lastWho === rey.id && t < this.restUntil)) { this.calm = this.tries = 0; return }
    this.inviting = true
    this.calm = near ? this.calm + Math.min(dt, .25) : 0
    if (this.calm < C.patience && !rey.waving) return
    this.propose(round, land, t, rey, COMPANY.greet, rey.heading ?? 0, pos)
  }

  private lead(round: FlightPath, land: HawkLand, t: number, rey: WorldPerson, speed: number, pos: Point, d: number, leg: HawkLeg) {
    const { cue } = leg.event, start = t + CREATURE_EVENT_LEAD
    // Once it has started home it goes home.
    if (cue === COMPANY.goodbye || start >= leg.leave - .1) return
    const gone = !rey.onFoot || this.apart > C.lostFor, running = speed > C.runs, walking = speed > .6
    const heading = walking ? Math.atan2(-(rey.vx ?? 0), -(rey.vz ?? 0)) : rey.heading ?? 0
    if (start < leg.arrive + .1) {
      // On its way. For somebody who will be there as soon as it is, it flies on without a stop.
      if (running && !gone && gap(pos, leg.hang) - speed * (leg.arrive - t) < C.caught) this.propose(round, land, t, rey, COMPANY.follow, heading, pos, leg)
      return
    }
    if (gone) { this.propose(round, land, t, rey, COMPANY.goodbye, rey.heading ?? 0, pos, leg); return }
    this.inviting = speed < 3
    const tx = leg.hang.x - pos.x, tz = leg.hang.z - pos.z
    // Going away from it, whether they have passed below or turned off.
    const turned = walking && d > C.caught && -(tx * Math.sin(heading) + tz * Math.cos(heading)) / (d || 1) < .35
    const on = running ? COMPANY.follow : COMPANY.guide
    if (walking && (d < C.caught || turned)) this.propose(round, land, t, rey, on, heading, pos, leg)
    else if (!walking && this.stopped > 1.5 && ((cue !== COMPANY.rest && d > C.beside + 8) || rey.waving && d > C.beside + 4 || leg.leave - start < 2.5)) {
      // Stand before them, on the side it is already on.
      const side = d > 1 ? Math.atan2(-tx, -tz) : heading
      this.propose(round, land, t, rey, COMPANY.rest, side, pos, leg)
    } else if (walking && leg.leave - start < 2.5) this.propose(round, land, t, rey, on, heading, pos, leg)
  }

  /** Offer the best leg not tried yet. One is built a frame. */
  private propose(round: FlightPath, land: HawkLand, t: number, rey: WorldPerson, cue: number, heading: number, pos: Point, prior?: HawkLeg) {
    if (t < this.next || (prior && prior.count >= COMPANY_HOPS)) return
    const start = Math.max(t + CREATURE_EVENT_LEAD, prior ? prior.event.start + 1 : 0)
    const from = origin(round, prior, start)
    if (!from) return
    const a = from.knots[from.still ? 2 : 5], b = from.knots[3]
    // Its wings are already opening, or it has only just sat down.
    if (!prior && (start > b.t - .8 || start < a.t + .8)) return
    const ahead = Math.min(6, Math.hypot(rey.vx ?? 0, rey.vz ?? 0) * .7), leaving = cue === COMPANY.goodbye
    const far = cue === COMPANY.rest ? C.beside : cue === COMPANY.follow ? C.farAhead : C.ahead
    const ways = leaving ? [0] : WAYS.map(turn => {
      const h = heading + turn * Math.PI / 180, dx = -Math.sin(h), dz = -Math.cos(h)
      let cost = Math.abs(turn) / 30
      // Open air between the two of them: under trees the guest would lose sight of it.
      for (let s = far; s > 2; s -= 8) if (land.clear?.(pos.x + dx * (s + ahead), pos.z + dz * (s + ahead), C.open) === false) cost += s === far ? 5 : 1
      return { turn, cost }
    }).sort((p, q) => p.cost - q.cost || p.turn - q.turn).map(w => w.turn)
    const end = Math.min(start + MOST, prior ? prior.since + COMPANY_SECONDS : Infinity) - .01
    const tried = this.tries++
    const turn = ways[tried % ways.length], h = heading + turn * Math.PI / 180
    const e: CreatureEvent = {
      plan, group: 0, member: 0, kind: CREATURE_COMPANY, who: rey.id, start, end: start, cue,
      heading: (Math.round(h * 180 / Math.PI) % 360 + 360) % 360, after: prior?.event.start ?? 0,
      x: toQuarters(pos.x - Math.sin(h) * ahead), z: toQuarters(pos.z - Math.cos(h) * ahead),
    }
    const hang = leaving ? a : { x: e.x / 4 - Math.sin(h) * far, z: e.z / 4 - Math.cos(h) * far }
    const out = leaving ? 0 : gap(a, hang) / C.speed + (from.still ? 3 : a.t - start + 1.2) + (a.mode === MODE_PERCH ? C.look : 0)
    // Which knot of the round to come home to: as long a wait as the room's minute allows, or for a goodbye the first that can be met.
    const joins: { g: number; wait: number }[] = []
    for (let g = roundIndex(round, start) + 1; ; g++) {
      const done = roundKnot(round, g + TAIL).t
      if (done > end) break
      const k = roundKnot(round, g)
      if (k.mode === MODE_PERCH || roundKnot(round, g + 1).mode === MODE_PERCH) continue
      const wait = k.t - start - out - gap(hang, k) * 1.1 / C.speed - 1.2
      if (wait >= (leaving ? .8 : C.wait) && wait <= C.most + 4) joins.push({ g, wait })
    }
    joins.sort((p, q) => leaving ? p.wait - q.wait : q.wait - p.wait)
    const lap = Math.floor(tried / ways.length)
    const join = joins[leaving ? tried : lap]
    if (join) {
      e.end = roundKnot(round, join.g + TAIL).t
      const made = hawkLeg(round, land, e, prior)
      if (made && !(this.now && blockedNow(made, land, this.now)) && e.end - e.start >= CREATURE_TRIP_LIMITS[CREATURE_COMPANY].least) {
        const room = creatureRoom()
        if (room) room.send(e)
        else this.pending = made
        this.next = t + 1
        this.calm = this.tries = 0
        return
      }
    }
    // Nothing found in the whole fan: it stays where it is, and goes home by the way it already has.
    if (tried >= (leaving ? 12 : ways.length * 4)) { this.tries = 0; this.next = t + 1.5 }
  }
}
