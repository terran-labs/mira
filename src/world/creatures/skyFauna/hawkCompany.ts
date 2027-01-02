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
 *  - `end` is when it is on its round again. It names where that is, a knot on the wing or the seat or hover the round
 *    has it at then, and so how long it can hang first. With no further record it simply flies that way home.
 *
 * Only the guest's own client searches, and offers only a leg whose air is clear all the way home. Searching and
 * building go in small pieces, a few each frame: the hawk goes on with what it does meanwhile.
 */
import {
  COMPANY, COMPANY_HOPS, COMPANY_SECONDS, CREATURE_COMPANY, CREATURE_EVENT_LEAD, CREATURE_PLANS, CREATURE_TRIP_LIMITS,
  creatureCooldown, decodeCreatureEvent, encodeCreatureEvent, toQuarters, type CreatureEvent,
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
  high: 7, low: 4.5, spare: .5,
  /** How far to the side of a base, an arch or a ramp it keeps. Nearer than this it flies over the top. */
  berth: 5,
  /** Open means no trunk or rock within this. Elsewhere it keeps over the trees, as on its round. */
  open: 8,
  speed: 12, push: 10,
  /** For somebody who walks briskly, and further yet for one who runs, it flies faster and further ahead, or they would be past it before it hangs. */
  brisk: 5, runs: 10, hurry: 15.5, race: 21.5, onward: 68, farAhead: 120,
  /** As fast as it ever flies with somebody: a hurried glide. */
  fastest: 22.6,
  /** Its way out has a knot this often, metres: in flight it can take another way from any of them. */
  stride: 3.5,
  /** On its way home, as fast as it glides on its round: its round does not wait for it. After a goodbye it has time. */
  homeward: 15, idle: 9,
  /** Where it would be late so, it glides home as fast as this. */
  glide: 21.5,
  /** Where its round is high above, it soars up in circles this wide first, as steeply as its round climbs. */
  circle: 20, soar: 5.8,
  /** The steepest it climbs or sinks, metres a second. */
  climb: 9, sink: 9,
  /** Where a wood or a hill makes that too steep it flies slower, step by step, and no slower than this share. */
  ease: .7, slowest: .45,
  /** A climb takes up to so many times longer, and from one step to the next no more than `gently` times. */
  steepest: 2.5, gently: 1.2,
  /** Out of a clearing it rises where it hangs before it sets off, and no further than this. */
  rise: 45,
  /** The tightest it turns on the wing, radians a second. */
  bank: 2,
  /** Where it hangs it turns to its way this fast, radians a second. */
  whirl: 2.4,
  /** In a tight turn it flies no faster than this. */
  wheel: 15,
  /** A guest this near has caught up. It sets off so many seconds sooner for one who comes quickly: it has to gather way. */
  caught: 15, sooner: 2.2,
  /** In flight it takes a new way once its guest, going on as they do, would be less far short of its place than this. */
  before: 8, rethink: 1.2,
  /** Sooner where its guest has turned off by more than this, radians. Ahead of somebody who runs by this much it only keeps their pace. */
  veer: .6, veerAfter: .4, lead: 22,
  /**
   * Further off than this and further with every moment for so many seconds, the guest has gone their own way. However fast
   * they go, speed alone never ends it. To somebody who has stopped it comes back.
   */
  lost: 60, lostFor: 3,
  /** The least it hangs in one place before it must start home, and as long as it likes to. */
  wait: 3.5, most: 26,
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
/** It has sat or hung this long by the end of a leg that brings it home to a seat or a hover: its wings have folded, its bank is gone. */
const SAT = 1.5

type Point = { x: number; z: number }
type Way = Point & { y: number; dx: number; dz: number }

export interface HawkLand {
  /** Side of a wrapping world, or 0. */
  size: number
  /** Ground or water, whichever is higher, as the world was made. */
  surface(x: number, z: number): number
  clear?(x: number, z: number, radius: number): boolean
  /** How high what the game has built there reaches, -Infinity where nothing stands. `surface` counts it too. */
  built?(x: number, z: number): number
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

/** Whether the round sits or hangs in one place from knot `g` to the next. */
const stays = (round: FlightPath, g: number) => {
  const a = roundKnot(round, g), b = roundKnot(round, g + 1)
  return a.still && b.still && a.x === b.x && a.z === b.z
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
    const a = all[i], still = a.still && all[i + 1].still && a.y === all[i + 1].y
    if (!still && (t < prior.depart || all[i + 4].t - phase > prior.arrive + .001)) return
    knots = all.slice(i - 2, still ? i + 2 : i + 4).map(k => ({ ...k, t: k.t - phase }))
  } else {
    const g = roundIndex(round, t)
    knots = [g - 2, g - 1, g, g + 1].map(j => roundKnot(round, j))
  }
  const a = knots[2], b = knots[3], still = a.still && b.still && a.x === b.x && a.z === b.z && a.y === b.y
  return a.t <= t && t < b.t && (still || prior) ? { knots, still } : undefined
}

/** Lay knots along one smooth bend from `a` to `b`, at speed `from` in the one and `to` in the other, and return its seconds. */
function bend(a: Way, b: Way, from: number, to: number, cruise: number, mode: FlightMode, out: Knot[], stride = 14): number {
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
  // It gathers way and loses it again at one steady push.
  const push = 2 * C.push, top = Math.min(cruise, Math.sqrt((push * length + from * from + to * to) / 2))
  const up = Math.abs(top * top - from * from) / push, down = Math.abs(top * top - to * to) / push
  const gather = (v: number, s: number) => (Math.sqrt(Math.max(0, v * v + Math.sign(top - v) * push * s)) - v) / (Math.sign(top - v) * C.push || 1)
  const begin = up && gather(from, up), seconds = begin + Math.max(0, length - up - down) / top + (down && gather(to, down))
  const when = (s: number) => s < up ? gather(from, s) : length - s < down ? seconds - gather(to, length - s) : begin + (s - up) / top
  const n = Math.max(2, Math.ceil(length / stride))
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

/** Work that can be left and taken up again. Between two pieces lie about so many looks at a path. */
type Work<T> = Generator<void, T>
const PIECE = 60
/** So many pieces are done in one frame, by search and building together. The first frames do less: the code is new to the browser then. */
const PIECES = 14
function finish<T>(work: Work<T>): T {
  for (;;) { const step = work.next(); if (step.done) return step.value }
}

/** How far it turns from one knot to the next on the wing at speed `v`, radians. */
const bendBy = (v: number) => Math.min(.5, C.bank * .8 * C.stride / v)

/** The hawk does not play on the ground: for it that cue is the way of somebody who runs. */
const RUN = COMPANY.play
/** How far from its guest it hangs on each of its ways. */
const reach = (cue: number) => cue === COMPANY.rest ? C.beside : cue === RUN ? C.farAhead : cue === COMPANY.follow ? C.onward : C.ahead

/** The clear air the hawk needs under it: a little over open ground and over what is built, its round's own clearance over trees. */
function need(land: HawkLand, round: FlightPath, x: number, z: number): number {
  if (land.clear?.(x, z, C.open) === false) return requiredClearance(land.canopy, round.perches, x, z)
  if (land.built && land.built(x, z) > -Infinity) return C.low
  let near = Infinity
  for (const p of round.perches) near = Math.min(near, gap(p, { x, z }))
  return C.low * ease(near / 25)
}

/**
 * Raise the leg's own knots, `free` up to `home`, until the whole way from `first` to `last` is clear. Gives CLEAR, SHUT
 * where that cannot be had, or the knot from which the way is too steep.
 */
const CLEAR = -1, SHUT = -2
function* clearWay(land: HawkLand, round: FlightPath, knots: Knot[], first: number, free: number, home: number, last: number, lift: boolean): Work<number> {
  let looks = 0
  // Raising a knot moves nothing sideways, so what each look needs is asked of the land once.
  const floors: Float64Array[] = []
  for (let i = first; i < last; i++) {
    const a = knots[i], b = knots[i + 1]
    const n = a.still && b.still ? 1 : Math.max(4, Math.ceil(gap(a, b))), floor = new Float64Array(n + 1)
    for (let j = 0; j <= n; j++) {
      const p = sampleSegment(knots, i, a.t + (b.t - a.t) * j / n, look)
      floor[j] = land.surface(p.x, p.z) + need(land, round, p.x, p.z)
      if (!Number.isFinite(floor[j])) return SHUT
    }
    floors.push(floor)
    if ((looks += n) > PIECE) { looks = 0; yield }
  }
  const own = (i: number) => i >= free && i < home
  // A stretch bends by the knots beside it too. Only one of whose four knots has moved is looked at again.
  const was = new Float64Array(knots.length).fill(NaN), moved = new Uint8Array(knots.length + 3)
  for (let pass = 0; ; pass++) {
    let short = 0
    const raise = new Float64Array(knots.length)
    for (let i = 0; i < knots.length; i++) { moved[i + 1] = Number(knots[i].y !== was[i]); was[i] = knots[i].y }
    for (let i = first; i < last; i++) {
      if (!(moved[i] || moved[i + 1] || moved[i + 2] || moved[i + 3])) continue
      const a = knots[i], b = knots[i + 1], floor = floors[i - first], n = floor.length - 1
      if ((looks += n) > PIECE) { looks = 0; yield }
      // Its own way has a little to spare: a later bend out of it dips, where nothing can be raised any more.
      const spare = own(i) && own(i + 1) ? C.spare : 0
      for (let j = 0; j <= n; j++) {
        const lack = floor[j] + spare - sampleSegment(knots, i, a.t + (b.t - a.t) * j / n, look).y
        if (lack <= 1e-6) continue
        const k = (j < n / 2 && own(i)) || !own(i + 1) ? i : i + 1
        if (!own(k)) { if (lack > .05) return SHUT; continue }
        raise[k] = Math.max(raise[k], lack + .3)
        short = Math.max(short, lack)
      }
    }
    if (!short) break
    if (pass === 12) return SHUT
    for (let i = first; i <= last; i++) knots[i].y += raise[i]
    // It climbs toward trees from well before them, and comes down well after: the lower knot rises, as on its round.
    const ease = (i: number) => {
      // The middle of a stretch is steeper than the whole: by half from rest to rest, by a quarter over a crest.
      const a = knots[i], b = knots[i + 1], h = (b.t - a.t) * (a.still || b.still ? .62 : .76)
      // It hangs higher for a steep climb home only when `lift` says so: first it tries to take that more slowly.
      if (own(i) && (lift || !a.still || b.still)) a.y = Math.max(a.y, b.y - C.climb * h)
      if (own(i + 1)) b.y = Math.max(b.y, a.y - C.sink * h)
    }
    for (let n = 0; n < 2; n++) {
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
  }
  // Its round may climb faster than this. Where the way runs into it, and on the round's own knots, that is no fault of the way.
  for (let i = first; i < last && i < home; i++) {
    const a = knots[i], h = knots[i + 1].t - a.t
    if ((looks += 4) > PIECE) { looks = 0; yield }
    for (let j = 0; j <= (i === home - 1 ? 2 : 4); j++) {
      const { vx, vy, vz } = sampleSegment(knots, i, a.t + h * j / 4, look)
      if (vy > C.climb || vy < -C.sink || (i < home - 1 && vx * vx + vz * vz > C.fastest ** 2)) return i
    }
  }
  return CLEAR
}

/** False where the way bends tighter than it turns on the wing: met from the wrong side, its round would spin it about. */
function gentle(knots: readonly Knot[], first: number, last: number): boolean {
  for (let i = first; i <= last; i++) {
    const a = knots[i - 1], k = knots[i], b = knots[i + 1]
    if (k.still) continue
    const turn = wrapAngle(Math.atan2(b.z - k.z, b.x - k.x) - Math.atan2(k.z - a.z, k.x - a.x))
    if (Math.abs(turn) > C.bank * Math.min(k.t - a.t, b.t - k.t)) return false
  }
  return true
}

/** The leg a record describes, or nothing where this world or this hawk has no such leg. */
function* hawkLeg(round: FlightPath, land: HawkLand, e: CreatureEvent, prior?: HawkLeg): Work<HawkLeg | undefined> {
  for (const flown: Flown = { out: 1, home: 1, rise: 0, climb: 1, top: 0, lift: false }; ;) {
    const made = yield* layLeg(round, land, e, prior, flown)
    if (typeof made !== 'string') return made
    if (!slower(flown, made)) return
    yield
  }
}

/** How a leg is flown: shares of its speed out and home, how far it rises on the wind before it sets off, how many times longer it takes over a climb up to its own knot `top`, and whether it may hang higher for the climb home. */
interface Flown { out: number; home: number; rise: number; climb: number; top: number; lift: boolean }
type Steep = 'out' | 'climb' | 'home' | 'hill' | 'rise' | 'late'

/** The next way to fly a leg that was too steep `where`, always in this order, or false when there is none. */
function slower(flown: Flown, where: Steep): boolean {
  if (where === 'late') { if (flown.home === 1) { flown.home = C.glide / C.homeward; return true } }
  else if (where === 'climb') { if (flown.climb < C.steepest) return true }
  else if (where === 'rise') { if (flown.rise <= C.rise) return true }
  // Hurrying home and too steep for that: slower it would be late again.
  else if (where !== 'hill' && (where === 'out' || flown.home <= 1) && (flown[where] *= C.ease) >= C.slowest) return true
  if (flown.lift) return false
  flown.out = flown.home = 1
  flown.rise = flown.top = 0
  flown.climb = 1
  return flown.lift = true
}

/** That leg at a share of its speed on the way out and on the way home, or which of the two is too steep so. */
function* layLeg(round: FlightPath, land: HawkLand, e: CreatureEvent, prior: HawkLeg | undefined, flown: Flown): Work<HawkLeg | Steep | undefined> {
  if ((e.after ?? 0) !== (prior?.event.start ?? 0) || e.heading === undefined || round.period < MOST + 4 * MARGIN) return
  const from = origin(round, prior, e.start)
  if (!from) return
  const there = roundIndex(round, e.end + .01), stay = stays(round, there)
  const join = stay ? there : there - TAIL, home = roundKnot(round, join), seat = stay && home.mode === MODE_PERCH
  if (stay ? e.end - home.t < SAT || roundKnot(round, there + 1).t - e.end < .8
    : Math.abs(roundKnot(round, there).t - e.end) > .01 || home.mode === MODE_PERCH || roundKnot(round, join + 1).mode === MODE_PERCH) return
  const leaving = e.cue === COMPANY.goodbye, aside = e.cue === COMPANY.rest, pace = (e.cue === RUN ? C.race : e.cue === COMPANY.follow ? C.hurry : C.speed) * flown.out
  const a = from.knots[2], perched = a.mode === MODE_PERCH
  // Where and when it turns onto its own way, and how it faces there.
  const off: Way = { x: a.x, y: a.y, z: a.z, dx: 1, dz: 0 }
  let depart = e.start + (leaving ? 0 : perched ? C.look : .1)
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
  const far = reach(e.cue ?? COMPANY.greet)
  const hang: Way = { x: guest.x + dx * far, z: guest.z + dz * far, y: 0, dx, dz }
  let arrive = e.start, free = knots.length
  if (leaving || gap(off, hang) < 6) {
    // A seat or a way through the air is nowhere to hang.
    if (perched || !from.still) return
    Object.assign(hang, off)
  } else {
    hang.y = land.surface(hang.x, hang.z) + Math.max(C.high, need(land, round, hang.x, hang.z))
    // From high over a valley it comes down by stages: as far as it can on the way there, and the rest on the next leg.
    hang.y = Math.max(hang.y, off.y - C.sink * .5 * gap(off, hang) / pace)
    // A little to one side and back, never a ruled line. Alternate legs bend the other way.
    const side = (prior?.count ?? 0) % 2 ? -.35 : .35, s = Math.hypot(1, side)
    if (from.still && !perched && e.cue !== RUN) {
      // It faces its way before it leaves the wind. After somebody who runs it turns as it goes.
      const l = gap(off, hang), ux = (hang.x - off.x) / l, uz = (hang.z - off.z) / l, fx = (ux - uz * side) / s, fz = (uz + ux * side) / s
      depart += Math.abs(wrapAngle(Math.atan2(fz, fx) - Math.atan2(off.dz, off.dx))) / C.whirl
      off.dx = fx; off.dz = fz
    }
    if (from.still) knots.push({ ...a, t: depart, fx: off.dx, fz: off.dz, mode: perched ? MODE_PERCH : MODE_KITE })
    let risen = depart
    if (flown.rise) {
      // From beside a wood it rises on the wind first, where it hangs.
      off.y += flown.rise; risen += flown.rise / C.climb * 1.6
      knots.push({ ...a, y: off.y, t: risen, fx: off.dx, fz: off.dz, mode: MODE_KITE })
    }
    free = knots.length
    // Where its guest has turned off it flies round on the wing first, until what is ahead is before it.
    const out: Knot[] = [], begin = { ...off }
    let speed = 0, spent = 0
    if (!from.still) {
      const a = knots[knots.length - 2], b = knots[knots.length - 1]
      speed = gap(a, b) / (b.t - a.t)
      const slow = Math.max(6, Math.min(speed, pace, C.wheel))
      for (let i = 0, side = 0; i < 9; i++) {
        const turn = wrapAngle(Math.atan2(hang.z - begin.z, hang.x - begin.x) - Math.atan2(begin.dz, begin.dx))
        if (Math.abs(turn) < .8) break
        side ||= Math.sign(turn)
        // It brakes into the turn, and turns the tighter the slower it is.
        const v = Math.max(slow, Math.sqrt(Math.max(0, speed * speed - 4 * C.push * C.stride))), turns = bendBy((speed + v) / 2)
        const half = Math.atan2(begin.dz, begin.dx) + side * turns / 2
        begin.x += Math.cos(half) * C.stride; begin.z += Math.sin(half) * C.stride
        begin.dx = Math.cos(half + side * turns / 2); begin.dz = Math.sin(half + side * turns / 2)
        spent += C.stride / ((speed + v) / 2)
        speed = v
        out.push({ x: begin.x, y: begin.y, z: begin.z, t: spent, mode: MODE_FLAP, still: false, fx: begin.dx, fz: begin.dz })
      }
    }
    const d = gap(begin, hang), cx = (hang.x - begin.x) / d, cz = (hang.z - begin.z) / d
    // Coming back to somebody it arrives across them, not through a turn on the spot.
    if (dx * cx + dz * cz < .2) { hang.dx = cx; hang.dz = cz }
    if (from.still) { begin.dx = (cx - cz * side) / s; begin.dz = (cz + cx * side) / s }
    const own = out.length
    arrive = risen + spent + bend(begin, hang, speed, 0, pace, MODE_FLAP, out, C.stride)
    for (let i = own; i < out.length; i++) out[i].t += spent
    if (flown.top && out.length) {
      // Only the climb itself is flown slower, and it eases in and out of that: between steps of very different
      // length the curve would run ahead of both.
      let before = 0, more = 0, times = from.still ? flown.climb : 1
      for (let i = 0; i < out.length; i++) {
        const k = out[i], step = k.t - before
        before = k.t
        times = i < flown.top ? Math.min(flown.climb, times * C.gently) : Math.max(1, times / C.gently)
        k.t += more += step * (times - 1)
      }
      arrive += more
    }
    for (const k of out) knots.push({ ...k, t: k.t + risen })
    knots.push({ x: hang.x, y: hang.y, z: hang.z, t: arrive, mode: MODE_KITE, still: true, fx: hang.dx, fz: hang.dz })
  }
  // The way home is laid first from where it hangs: its length says when it has to leave.
  const back: Knot[] = [], d = gap(hang, home) || 1, hx = (home.x - hang.x) / d, hz = (home.z - hang.z) / d
  const gx = guest.x - hang.x, gz = guest.z - hang.z, gl = Math.hypot(gx, gz) || 1
  const start = { ...hang, dx: hx, dz: hz }
  const cruise = C.homeward * flown.home
  // Up to where its round is, by circles first where the way there is too short for the climb, and then along it.
  const goHome = (to: Way, end: number, fast: number): number => {
    const climb = to.y - hang.y, way = gap(hang, to) * 1.05
    const turns = climb > 20 ? Math.ceil(Math.max(0, climb / C.soar - way / fast) * C.wheel / (2 * Math.PI * C.circle) - .1) : 0
    start.dx = to.x - hang.x; start.dz = to.z - hang.z
    const l = Math.hypot(start.dx, start.dz) || 1
    start.dx /= l; start.dz /= l
    let spent = 0, speed = 0
    if (turns) {
      // Over its guest's side of the air.
      const side = gx * -start.dz + gz * start.dx < 0 ? -1 : 1, run = C.wheel * C.wheel / (2 * C.push), steps = Math.round(turns * 2 * Math.PI / .4)
      const cx = hang.x - start.dz * side * C.circle, cz = hang.z + start.dx * side * C.circle, from = Math.atan2(hang.z - cz, hang.x - cx)
      const when = (s: number) => s < run ? Math.sqrt(2 * s / C.push) : (s + run) / C.wheel
      for (let i = 1; i <= steps; i++) {
        const angle = turns * 2 * Math.PI * i / steps, at = from + side * angle
        spent = when(angle * C.circle)
        back.push({ x: cx + Math.cos(at) * C.circle, y: hang.y, z: cz + Math.sin(at) * C.circle, t: spent, mode: MODE_GLIDE, still: false, fx: -Math.sin(at) * side, fz: Math.cos(at) * side })
      }
      speed = C.wheel
    }
    const own = back.length, seconds = spent + bend(start, to, speed, end, fast, MODE_GLIDE, back)
    for (let i = own; i < back.length; i++) back[i].t += spent
    // At one rate, once it has gathered way.
    const risen = (t: number) => t < 3 ? t * t / 6 : t - 1.5
    if (climb > 20) for (const k of back) k.y = hang.y + climb * risen(k.t) / risen(seconds)
    return seconds
  }
  let seconds: number
  if (seat) {
    // Straight in and down, as the round lands: slower before the rock, then the last beat onto it.
    const out = Math.min(26, d * .5), slow = Math.min(cruise, C.homeward) * .8
    if (d < 20) return
    seconds = goHome({ x: home.x - hx * out, y: home.y + 2 + out * .3, z: home.z - hz * out, dx: hx, dz: hz }, slow, cruise > C.homeward ? cruise : slow)
    const near = (away: number, up: number, mode: FlightMode) =>
      back.push({ x: home.x - hx * away, y: home.y + up, z: home.z - hz * away, t: seconds, mode, still: false, fx: hx, fz: hz })
    near(out, 2 + out * .3, MODE_GLIDE)
    seconds += (out - 5) / (C.speed * .55)
    near(5, 1.6, MODE_FLAP)
    seconds += 1.4
  } else if (stay) {
    seconds = goHome({ x: home.x, y: home.y, z: home.z, dx: hx, dz: hz }, 0, cruise)
  } else {
    const next = roundKnot(round, join + 1), before = roundKnot(round, join - 1)
    const ex = next.x - before.x, ez = next.z - before.z, el = Math.hypot(ex, ez)
    // Where its round comes the other way, it flies round onto it: laid backward from there, until what it comes from is behind it.
    const entry: Way = { x: home.x, y: home.y, z: home.z, dx: el > 1 ? ex / el : hx, dz: el > 1 ? ez / el : hz }, onto: Way[] = []
    const v = Math.max(6, Math.min(cruise, C.wheel)), turns = bendBy(v)
    for (let i = 0, side = 0; !home.still && i < 9; i++) {
      const facing = Math.atan2(entry.dz, entry.dx), turn = wrapAngle(Math.atan2(entry.z - hang.z, entry.x - hang.x) - facing)
      if (Math.abs(turn) < .8) break
      side ||= Math.sign(turn)
      onto.push({ ...entry })
      const half = facing + side * turns / 2
      entry.x -= Math.cos(half) * C.stride; entry.z -= Math.sin(half) * C.stride
      entry.dx = Math.cos(half + side * turns / 2); entry.dz = Math.sin(half + side * turns / 2)
    }
    seconds = goHome(entry, home.still ? 0 : onto.length ? v : Math.min(cruise, C.homeward), cruise)
    // The last of them is the round's own knot.
    for (let w = entry; onto.length; w = onto.pop()!) {
      back.push({ x: w.x, y: w.y, z: w.z, t: seconds, mode: MODE_GLIDE, still: false, fx: w.dx, fz: w.dz })
      seconds += C.stride / v
    }
  }
  let leave = (stay ? e.end - SAT : home.t) - seconds
  if (stay && !leaving) leave = Math.min(leave, arrive + C.most)
  if (leaving && leave > arrive + 1.5) {
    // Better to fly home slowly than to hang over somebody who has gone.
    const slow = Math.min(Math.max(1, cruise / C.idle), 1 + (leave - arrive - 1.5) / seconds)
    for (const k of back) k.t *= slow
    leave -= seconds * (slow - 1)
    seconds *= slow
  }
  const least = leaving ? .8 : C.wait
  if (leave < arrive + least) return 'late'
  const still = (t: number, x: number, z: number) => knots.push({ x: hang.x, y: hang.y, z: hang.z, t, mode: MODE_KITE, still: true, fx: x, fz: z })
  let yx = hang.dx, yz = hang.dz
  if (!leaving && leave - arrive > C.turnAfter + C.turn + 1) {
    const t = aside ? .2 : C.turnAfter
    still(arrive + t, yx, yz)
    yx = gx / gl; yz = gz / gl
    still(arrive + t + C.turn, yx, yz)
  }
  still(leave, yx, yz)
  for (const k of back) knots.push({ ...k, t: k.t + leave, mode: k.y > hang.y + 2 && k.t < seconds * .7 ? MODE_FLAP : k.mode })
  const joined = knots.length
  for (let i = 0; i <= TAIL + 2; i++) knots.push(roundKnot(round, join + i))
  if (stay) knots[joined].t = leave + seconds
  yield
  if (!gentle(knots, from.still ? free : free - 1, joined + (stay ? 0 : 1))) return
  const way = yield* clearWay(land, round, knots, first, free, joined, stay ? joined : joined + 1, flown.lift)
  if (way === SHUT) return
  if (way === free - 1 && from.still && !perched) {
    const a = knots[way], b = knots[free]
    flown.rise += Math.max(3, b.y - a.y - C.climb * .5 * (b.t - a.t))
    return 'rise'
  }
  if (way !== CLEAR) {
    if (way >= joined - back.length - 1) {
      // Right from where it hangs, and too steep at its slowest too: then only hanging higher helps.
      const a = knots[way], b = knots[way + 1], least = (b.y - a.y) / (b.t - a.t) * C.slowest / flown.home
      return a.still && least > C.climb * .76 ? 'hill' : 'home'
    }
    let top = way + 1
    while (top < joined - back.length - 1 && knots[top + 1].y - knots[top].y > C.climb * .6 * (knots[top + 1].t - knots[top].t)) top++
    const a = knots[free - 1], b = knots[top], longer = (b.y - a.y) / (C.climb * .66 * (b.t - a.t))
    if (top < free || longer < 1) return 'out'
    // A hillside right before it, which no slower climb takes: the next way.
    if (way < free && longer > C.steepest) return
    flown.top = Math.max(flown.top, top - free + 1)
    flown.climb *= Math.max(1.12, longer)
    return 'climb'
  }
  hang.y = knots[joined - back.length - 1].y
  // Put the leg on the round's own clock, a whole number of the nose's steps along: `pitchAt` then reads the same moments in both.
  const step = round.period / pitchSteps(round.period)
  const base = Math.floor((e.start + round.phase - MARGIN) / step) * step - round.phase
  for (const k of knots) k.t -= base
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
function* blockedNow(leg: HawkLeg, land: HawkLand, now: HawkLand): Work<boolean> {
  let looks = 0
  const { knots, phase } = leg.path
  for (let i = 0; i < knots.length - 1; i++) {
    const a = knots[i], b = knots[i + 1]
    if (b.t - phase <= leg.depart || a.t - phase >= leg.event.end) continue
    const n = Math.max(1, Math.ceil(gap(a, b) / 3))
    if ((looks += n * 2) > PIECE) { looks = 0; yield }
    for (let j = 0; j <= n; j++) {
      const p = sampleSegment(knots, i, a.t + (b.t - a.t) * j / n, look), over = p.y - now.surface(p.x, p.z)
      // Near a seat it is lower than that on any land.
      if (over < C.low * .7 && p.y - land.surface(p.x, p.z) >= C.low * .7) return true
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
  // On the seat it leaves, and where it hangs. Home on a seat it looks at nobody: that leg is about to end.
  const hanging = leg.event.cue === COMPANY.goodbye ? 1 - ease((t - leg.leave + .6) / .6)
    : Math.max(t < leg.arrive ? f.perched * ease((t - leg.event.start) / .7) : 0, ease((t - leg.arrive) / .8) * (1 - ease((t - leg.leave + .8) / .8)))
  // It loses interest behind the shoulder, before the bearing wraps.
  const facing = Math.max(0, Math.min(1, Math.cos(angle) + .5))
  out.yaw = Math.max(-C.gaze, Math.min(C.gaze, angle))
  out.weight = hanging * facing * near
}

/** A deck this far over the guest's feet hides the hawk above it, metres. */
const OVERHEAD = 3
/** The ways it tries, degrees from the guest's own. Off to the side is no help to somebody who walks on. */
const WAYS = [0, 20, -20, 40, -40, 65, -65, 100, -100] as const, ONWARD = WAYS.slice(0, 7)

/** A way the guest's client is looking into: its leg when that is clear, and nothing where it is not. */
interface Trial { e: CreatureEvent; prior?: HawkLeg; work: Work<HawkLeg | undefined> }
function* tryWay(round: FlightPath, land: HawkLand, now: HawkLand | undefined, e: CreatureEvent, prior?: HawkLeg): Work<HawkLeg | undefined> {
  const made = yield* hawkLeg(round, land, e, prior)
  return made && !(now && (yield* blockedNow(made, land, now))) ? made : undefined
}
/** Whether the room's record is the one this leg was built from: then nothing is built again. */
const same = (leg: HawkLeg | undefined, e: CreatureEvent, prior?: HawkLeg) => !!leg && leg.prior === prior &&
  String(encodeCreatureEvent(leg.event)) === String(encodeCreatureEvent(e))
// eslint-disable-next-line require-yield
function* whole(leg: HawkLeg): Work<HawkLeg> { return leg }
/** A search begins with so many seconds to spare before its leg must be offered. On a slow device that grows, this far at most. */
const SPARE = .1, SPARE_MOST = .6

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
  private gap = 0
  private next = 0
  private tries = 0
  private trial?: Trial
  private spare = SPARE
  /** Pieces of work left in this frame. */
  private left = 0
  private warm = 0
  /** The leg it offered last, and the record it is building. */
  private offered?: HawkLeg
  private building?: Trial
  private restUntil = 0
  private lastWho = -1
  /** A place with no clear way out of it for company, under trees say. It invites nobody until it sits or hangs elsewhere. */
  private shut?: Point
  private readonly here = newFlightPose()
  private readonly look = { yaw: 0, weight: 0 }
  private readonly before = { yaw: 0, weight: 0 }
  private readonly pos = { x: 0, z: 0 }

  /** On a leg, or about to set off on one. */
  get away() { return !!(this.leg || this.pending) }

  /** On its way back to its round. */
  homeward(t: number) { const leg = this.at(t); return !!leg && t >= leg.leave }

  /** The leg before is kept while the head turns from it, the ones before that are over. */
  private fly(leg: HawkLeg) {
    this.leg = leg
    if (leg.prior) leg.prior.prior = undefined
  }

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

  /** What is left of a look it gave a camera before it set off, 1 to 0: it turns from that to its guest. */
  glance(t: number) {
    const leg = this.at(t)
    return leg && !leg.prior ? 1 - ease((t - leg.event.start) / .7) : 0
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
      // Each counts by how much it turns the head: a bearing nobody looks along may point anywhere.
      const a = old.weight * (1 - mix), b = look.weight * mix
      look.weight = a + b
      look.yaw = a + b > 1e-6 ? (old.yaw * a + look.yaw * b) / (a + b) : 0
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
      this.leg = this.pending = this.trial = this.building = this.offered = undefined
      this.calm = this.stopped = this.apart = this.next = this.restUntil = this.tries = 0
      retellCreatureEvents(plan, 0, 0)
    }
    const room = creatureRoom()
    if (this.pending && t >= this.pending.event.start) { this.fly(this.pending); this.pending = undefined }
    if (this.trial || this.building) this.warm++
    this.left = Math.min(PIECES, 1 + (this.warm >> 1))
    if (room) for (;;) {
      if (!this.building) {
        const e = takeCreatureEvent(plan, 0, 0, t)
        if (!e) break
        const prior = e.after ? this.pending ?? this.leg : undefined
        this.building = { e, prior, work: same(this.offered, e, prior) ? whole(this.offered!) : hawkLeg(round, land, e, prior) }
      }
      const { e, work } = this.building
      // Its time has come, or somebody new has the whole chain to build: then at once.
      const leg = e.start <= t ? { value: finish(work) } : this.advance(work)
      if (!leg) break
      this.building = undefined
      if (!leg.value) continue
      if (e.start > t) this.pending = leg.value
      else this.fly(leg.value)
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
    this.apart = claim && speed > .6 && d > C.lost && d > this.gap ? this.apart + Math.min(dt, .25) : 0
    this.gap = d
    if (this.pending || this.building) return
    if (!leg) this.greet(round, land, t, dt, rey, speed, pos, d, under, f)
    else this.lead(round, land, t, rey, speed, pos, d, leg, f)
  }

  private greet(round: FlightPath, land: HawkLand, t: number, dt: number, rey: WorldPerson, speed: number, pos: Point, d: number, under: number, f: FlightPose) {
    const perched = f.perched === 1
    const hanging = !perched && round.knots[f.knot].still && round.knots[f.knot + 1].still
    const near = perched && d <= C.near && under <= C.below && under > -C.below
    const called = (perched || hanging) && d <= C.wave && under <= C.waveBelow && under > -C.below
    if (!rey.onFoot || speed > 3 || !called || (this.lastWho === rey.id && t < this.restUntil)) { this.calm = this.tries = 0; return }
    if (this.shut && gap(this.shut, f) < 2) return
    this.shut = undefined
    this.inviting = true
    this.calm = near ? this.calm + Math.min(dt, .25) : 0
    if (this.calm < C.patience && !rey.waving) return
    this.propose(round, land, t, rey, COMPANY.greet, rey.heading ?? 0, pos)
  }

  private lead(round: FlightPath, land: HawkLand, t: number, rey: WorldPerson, speed: number, pos: Point, d: number, leg: HawkLeg, at: FlightPose) {
    const { cue } = leg.event, start = t + CREATURE_EVENT_LEAD
    // Once it has started home it goes home.
    if (cue === COMPANY.goodbye || start >= leg.leave - .1) return
    const gone = !rey.onFoot || this.apart > C.lostFor, walking = speed > .6
    const heading = walking ? Math.atan2(-(rey.vx ?? 0), -(rey.vz ?? 0)) : rey.heading ?? 0
    const ahead = (at.x - pos.x) * -Math.sin(heading) - (at.z - pos.z) * Math.cos(heading), on = speed > C.runs && ahead < C.lead ? RUN : speed > C.brisk ? COMPANY.follow : COMPANY.guide
    if (start < leg.arrive + .1) {
      // On its way. Where its guest turns off, or will be there as soon as it is, it bends its way in the air.
      const veered = walking && Math.abs(wrapAngle(heading - leg.event.heading! * Math.PI / 180)) > C.veer
      // Never before it has set off: it would look round anew and stay on its seat.
      if (gone || start < leg.depart + .2 || t < leg.event.start + (veered ? C.veerAfter : C.rethink)) return
      if (!walking) {
        const dx = leg.hang.x - pos.x, dz = leg.hang.z - pos.z
        if (this.stopped > 1 && Math.hypot(dx, dz) > C.ahead) this.propose(round, land, t, rey, COMPANY.rest, Math.atan2(-dx, -dz), pos, leg)
        return
      }
      const then = leg.arrive - t, tx = leg.hang.x - pos.x - (rey.vx ?? 0) * then, tz = leg.hang.z - pos.z - (rey.vz ?? 0) * then
      if (-(tx * Math.sin(heading) + tz * Math.cos(heading)) < C.before || cue === RUN && on !== RUN) this.propose(round, land, t, rey, on, heading, pos, leg)
      return
    }
    if (gone) { this.propose(round, land, t, rey, COMPANY.goodbye, rey.heading ?? 0, pos, leg); return }
    this.inviting = speed < 3
    const tx = leg.hang.x - pos.x, tz = leg.hang.z - pos.z, near = C.caught + Math.max(0, speed - 3) * C.sooner
    // Going away from it, whether they have passed below or turned off.
    const turned = walking && d > near && -(tx * Math.sin(heading) + tz * Math.cos(heading)) / (d || 1) < .35
    if (walking && (d < near || turned)) this.propose(round, land, t, rey, on, heading, pos, leg)
    else if (!walking && this.stopped > 1.5 && ((cue !== COMPANY.rest && d > C.beside + 8) || rey.waving && d > C.beside + 4 || leg.leave - start < 2.5)) {
      // Stand before them, on the side it is already on.
      const side = d > 1 ? Math.atan2(-tx, -tz) : heading
      this.propose(round, land, t, rey, COMPANY.rest, side, pos, leg)
    } else if (walking && leg.leave - start < 2.5) this.propose(round, land, t, rey, on, heading, pos, leg)
  }

  /** Go on with some work for as many pieces as this frame has left. Gives its result once it is done. */
  private advance<T>(work: Work<T>): { value: T } | undefined {
    while (this.left-- > 0) { const step = work.next(); if (step.done) return step }
    return undefined
  }

  /** Offer the best leg not tried yet, a few pieces of the search a frame. */
  private propose(round: FlightPath, land: HawkLand, t: number, rey: WorldPerson, cue: number, heading: number, pos: Point, prior?: HawkLeg) {
    if (prior && prior.count >= COMPANY_HOPS) return
    // One that was left lying, or was for something else, is not taken up again.
    if (this.trial && (this.trial.prior !== prior || this.trial.e.cue !== cue)) this.trial = undefined
    if (this.trial && this.trial.e.start < t + CREATURE_EVENT_LEAD) {
      // Not done in time: the same way again, with more time for it.
      this.trial = undefined
      this.tries = Math.max(0, this.tries - 1)
      this.spare = Math.min(SPARE_MOST, this.spare * 1.6)
    }
    while (this.left > 0) {
      if (!this.trial) {
        if (t < this.next) return
        const e = this.pick(round, land, t, rey, cue, heading, pos, prior)
        this.left--
        if (!e) return
        this.trial = { e, prior, work: tryWay(round, land, this.now, e, prior) }
      }
      const { e, work } = this.trial, done = this.advance(work)
      if (!done) return
      this.trial = undefined
      const made = done.value
      if (!made || e.end - e.start < CREATURE_TRIP_LIMITS[CREATURE_COMPANY].least) continue
      // Flown so slowly that somebody who goes on as they do would be far past it by then, it would lead nobody.
      const then = cue !== COMPANY.goodbye ? made.arrive - t : 0
      if (then && Math.hypot(pos.x + (rey.vx ?? 0) * then - made.hang.x, pos.z + (rey.vz ?? 0) * then - made.hang.z) > C.lost * 1.75) continue
      const room = creatureRoom()
      this.offered = made
      if (room) room.send(e)
      else this.pending = made
      this.spare = Math.max(SPARE, this.spare * .9)
      this.next = t + 1
      this.calm = this.tries = 0
      return
    }
  }

  /** The next record to look into: a way, and a place on the round to come home to. */
  private pick(round: FlightPath, land: HawkLand, t: number, rey: WorldPerson, cue: number, heading: number, pos: Point, prior?: HawkLeg): CreatureEvent | undefined {
    const start = Math.max(t + CREATURE_EVENT_LEAD + this.spare, prior ? prior.event.start + 1 : 0)
    const from = origin(round, prior, start)
    if (!from) return
    const a = from.knots[from.still ? 2 : 5], b = from.knots[3]
    // Its wings are already opening, or it has only just sat down.
    if (!prior && (start > b.t - .8 || start < a.t + .8)) return
    const ahead = Math.min(6, Math.hypot(rey.vx ?? 0, rey.vz ?? 0) * .7), leaving = cue === COMPANY.goodbye
    const far = reach(cue)
    const ways = leaving ? [0] : (cue === COMPANY.follow || cue === COMPANY.guide || cue === RUN ? ONWARD : WAYS).map(turn => {
      const h = heading + turn * Math.PI / 180, dx = -Math.sin(h), dz = -Math.cos(h)
      let cost = Math.abs(turn) / 30
      // Open air between the two of them: under trees or a deck the guest would lose sight of it.
      for (let s = far; s > 2; s -= 8) {
        const x = pos.x + dx * (s + ahead), z = pos.z + dz * (s + ahead)
        if (land.clear?.(x, z, C.open) === false || (land.built && land.built(x, z) > rey.y + OVERHEAD)) cost += s === far ? 5 : 1
      }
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
    const high = leaving ? a.y : land.surface(hang.x, hang.z) + C.high
    const out = leaving ? 0 : gap(a, hang) / (cue === RUN ? C.race : cue === COMPANY.follow ? C.hurry : C.speed) + (from.still ? 3 : a.t - start + 1.2) + (a.mode === MODE_PERCH ? C.look : 0)
    // Which knot of the round to come home to: as long a wait as the room's minute allows, or for a goodbye the first that can be met.
    const joins: { end: number; wait: number }[] = []
    // From the one before the start: that can be the very seat it left, where its round still has it.
    for (let g = roundIndex(round, start); ; g++) {
      const k = roundKnot(round, g), home = Math.max(gap(hang, k) * 1.1 / C.glide, (k.y - high) / C.soar) + 1.6
      if (k.t > end) break
      let done: number, wait: number
      if (stays(round, g)) {
        // Home to its seat or its hover, as late as the round still has it there; for a goodbye, as soon as it can be.
        const down = k.mode === MODE_PERCH ? 4 : 1.5, soonest = Math.max(k.t, start + out + 2 + home + down) + SAT + .1
        done = Math.min(roundKnot(round, g + 1).t - 1, end, leaving ? soonest : Infinity)
        wait = done - SAT - down - home - start - out
        if (done < k.t + SAT + .1) continue
        wait = Math.min(wait, C.most)
      } else {
        if (k.mode === MODE_PERCH || roundKnot(round, g + 1).mode === MODE_PERCH || stays(round, g + TAIL)) continue
        done = roundKnot(round, g + TAIL).t
        wait = k.t - start - out - home
      }
      if (done <= end && wait >= (leaving ? .8 : C.wait)) joins.push({ end: done, wait })
    }
    // It hangs as long as it likes to, or a little less. A longer wait comes last: a goodbye cuts any of them short.
    const keen = (wait: number) => leaving ? wait : wait > C.most ? wait : C.most - wait
    joins.sort((p, q) => keen(p.wait) - keen(q.wait))
    const lap = Math.floor(tried / ways.length)
    const join = joins[leaving ? tried : lap]
    // Nothing found in the whole fan: it stays where it is, and goes home by the way it already has.
    if (tried >= (leaving ? 12 : ways.length * 4)) { if (!prior) this.shut = { x: a.x, z: a.z }; this.tries = 0; this.next = t + (Math.hypot(rey.vx ?? 0, rey.vz ?? 0) > C.brisk ? .3 : 1.5) }
    if (!join) return
    e.end = join.end
    // As every client will read it, so the leg found is the leg flown.
    return decodeCreatureEvent(encodeCreatureEvent(e)) ?? undefined
  }
}
