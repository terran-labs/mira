/**
 * UFO visits a whole room sees (issue #1006). The owner, 24 December 2026: "Have them happen
 * randomly. Ensure they're world synchronized so they're visible by all players."
 *
 * Two parts, like the animals' trips (shared/creatureEvents.ts):
 *
 *  - WHEN a craft arrives unasked, and WHICH craft, is a pure function of the world's seed, the
 *    gap settings and the room clock (`scheduledVisit`). Nothing is sent: every client and the
 *    room compute the same answer, and a solo world computes it from the wall clock.
 *  - WHO it visits and WHERE it flies cannot come from a seed and a clock: a visit comes to a
 *    player and is planned round their position and view. So the client of the player concerned
 *    plans the flight and proposes it as a record; the room checks it, keeps the one live visit of
 *    the world and relays it to everyone, the sender included. Phone home is the same record with
 *    no schedule index. The record carries the flight itself as numbers, so nobody else needs
 *    terrain, a camera or the scene to place the craft: the pose is a function of the record and
 *    the room clock alone.
 *
 * One visit at a time per world. A second proposal while one is live is dropped without a word;
 * its sender is shown the live one instead.
 *
 * No browser or Node dependencies: the client, the Node server and the Worker share it.
 */
import { defineParam } from './params'

const W = { group: 'UFO visits', scope: 'world' as const }

/** Craft arrive unasked. Off leaves Phone home working. */
export const ufoVisits = defineParam<number>({
  ...W, id: 'ufo.visits', label: 'Craft visit at random', default: 1, min: 0, max: 1, step: 1,
})
/** The least time from one unasked arrival to the next, minutes. */
export const ufoVisitGapMin = defineParam<number>({
  ...W, id: 'ufo.visitGapMin', label: 'Shortest gap between visits (min)', default: 5, min: 1, max: 240, step: 1,
})
/** The most time from one unasked arrival to the next, minutes. */
export const ufoVisitGapMax = defineParam<number>({
  ...W, id: 'ufo.visitGapMax', label: 'Longest gap between visits (min)', default: 15, min: 1, max: 240, step: 1,
})

/** The craft a visit can bring, by wire index. src/world/ufo/motion/opalVisitSwitch.ts holds the same order (a test compares). */
export const UFO_VISIT_SHAPES = ['triangle', 'pyramid', 'boomerang'] as const
/** The finishes, by wire index. An unasked visit wears the finish at its shape's own index. */
export const UFO_VISIT_FINISHES = ['opal-pearl-shell', 'opal-facets', 'opal-satin-sweep'] as const

/** How far ahead of the room clock a flight starts, seconds, so the record reaches everyone first. */
export const UFO_VISIT_LEAD = 0.5
/** The room refuses a start further than this from its own clock, seconds. */
export const UFO_VISIT_WINDOW = 3
/** Seconds after a scheduled start in which a player may still be chosen for it. Past it, that visit is skipped. */
export const UFO_VISIT_CLAIM = 24
/** Each player waits its own share of this before proposing a scheduled visit, so one of them is picked at random. */
export const UFO_VISIT_CLAIM_SPREAD = 6
/** Seconds after a visit ends before the same player may call another (Phone home). */
export const UFO_VISIT_CALL_COOLDOWN = 8
/** A visit is replanned at most this many times (a missed intercept, one reframe, one recovery, and a spare). */
export const UFO_VISIT_MAX_REVISION = 4
/** The longest flight the room will hold, seconds. Today's is about 39. */
export const UFO_VISIT_MAX_SECONDS = 90
/** A plan's first point is within this of the player it concerns, metres, plus their speed over the approach. */
export const UFO_VISIT_REACH = 700
/** Height samples per leg. A leg sampled finer than this is refused. */
export const UFO_VISIT_MAX_HEIGHTS = 300

// ---------------------------------------------------------------------------------------
// The schedule: seed, gap settings and room clock in, the visit due out
// ---------------------------------------------------------------------------------------

/** A 32-bit hash of three integers (the same mix as src/world/ufo/motion/rng.ts). */
function hash3(a: number, b: number, c: number): number {
  let h = Math.imul((a | 0) ^ 0x9e3779b9, 0x85ebca6b)
  h = Math.imul(h ^ (h >>> 13) ^ (b | 0), 0xc2b2ae35)
  h = Math.imul(h ^ (h >>> 16) ^ Math.imul(c | 0, 0x27d4eb2f), 0x165667b1)
  h ^= h >>> 15
  return h >>> 0
}
const unit = (a: number, b: number, c: number) => hash3(a, b, c) / 4294967296

export interface VisitGaps { shortest: number; longest: number }

/** The gap settings in seconds, ordered, whatever order the two sliders were left in. */
export function visitGaps(minMinutes: number = ufoVisitGapMin.value, maxMinutes: number = ufoVisitGapMax.value): VisitGaps {
  const a = Number.isFinite(minMinutes) ? Math.max(1, minMinutes) : 5
  const b = Number.isFinite(maxMinutes) ? Math.max(1, maxMinutes) : 15
  return { shortest: Math.min(a, b) * 60, longest: Math.max(a, b) * 60 }
}

/**
 * Room seconds visit `k` is due. Visits sit one mean gap apart, each pushed later by its own
 * share of half the spread, so every start to start gap lies between the shortest and the
 * longest setting and no client has to remember the last one.
 */
export function visitStart(seed: number, k: number, gaps: VisitGaps): number {
  const period = (gaps.shortest + gaps.longest) / 2
  const spread = (gaps.longest - gaps.shortest) / 2
  return k * period + unit(seed, k, 0x0f0) * spread
}

const SHAPES = UFO_VISIT_SHAPES.length
const freeShape = (seed: number, k: number) => Math.floor(unit(seed, k, 0x5a9e) * SHAPES)

/**
 * The craft visit `k` brings. Never the same craft twice running: an even visit draws freely,
 * an odd one draws from the craft neither neighbour brought.
 */
export function visitShape(seed: number, k: number): number {
  if (k % 2 === 0) return freeShape(seed, k)
  const before = freeShape(seed, k - 1), after = freeShape(seed, k + 1)
  const open: number[] = []
  for (let s = 0; s < SHAPES; s++) if (s !== before && s !== after) open.push(s)
  return open[Math.floor(unit(seed, k, 0x5a9e) * open.length)]
}

export interface ScheduledVisit { k: number; start: number; shape: number; finish: number }

/** The newest scheduled visit whose start has come by room time `now`. Pure. */
export function scheduledVisit(seed: number, now: number, gaps: VisitGaps): ScheduledVisit | null {
  const period = (gaps.shortest + gaps.longest) / 2
  if (!Number.isFinite(now) || !Number.isFinite(seed) || !(period > 0)) return null
  let k = Math.floor(now / period)
  if (visitStart(seed, k, gaps) > now) k--
  if (k < 1 || k > 0x7fffffff) return null
  const shape = visitShape(seed, k)
  return { k, start: visitStart(seed, k, gaps), shape, finish: shape }
}

/** Seconds player `who` waits after a scheduled start before proposing: its lot in the draw for who is visited. */
export function visitClaimDelay(seed: number, k: number, who: number): number {
  return unit(seed ^ Math.imul(who | 0, 0x2545f491), k, 0xc1a1) * UFO_VISIT_CLAIM_SPREAD
}

// ---------------------------------------------------------------------------------------
// The record
// ---------------------------------------------------------------------------------------

export interface VisitPoint { x: number; z: number }

/** One leg of a flight, as src/world/ufo/motion/visitFlight.ts samples it. */
export interface VisitLeg {
  start: VisitPoint
  control: VisitPoint
  /** Present on a leg that continues an earlier flight: it then runs as a cubic at even pace. */
  exitControl?: VisitPoint
  /** The first height span's entry slope on a continued leg, metres per span. */
  entrySlope?: number
  end: VisitPoint
  /** How far the whole leg slides with the visited player over its duration, metres. */
  drift: VisitPoint
  duration: number
  heights: number[]
  reachFrom: number
  reachTo: number
}

export interface VisitFlight {
  inbound: VisitLeg
  greeting: VisitLeg
  outbound: VisitLeg
  hover: { x: number; y: number; z: number; yaw: number }
  approach: number
  pause: number
  depart: number
  /** The flight joins the one before it without a break (a reframe). */
  continued: boolean
}

export interface UfoVisit {
  /** The player visited: whose client planned this. 0 only off line. */
  who: number
  /** The schedule index this answers, or 0 for a Phone home call. */
  k: number
  shape: number
  finish: number
  /** 0 for a visit's first flight; each replan is one higher. */
  rev: number
  /** Room seconds at which the flight's own time is zero. */
  t0: number
  /** Where the visited player was taken to be at t0, and the velocity the plan leads them by, m/s. */
  anchor: { x: number; y: number; z: number }
  lead: VisitPoint
  flight: VisitFlight
  /**
   * What the craft comes to: 0 or absent, a player (it follows them and answers their driving);
   * 1, a place (issue #1087: it flies the plan as drawn, whatever `who` does). The room takes
   * only 0 until a rule for places exists; the field is here so the wire need not change then.
   */
  kind?: number
}

/** The kinds of visit, by wire value. */
export const UFO_VISIT_TO_PLAYER = 0
export const UFO_VISIT_TO_PLACE = 1

export const visitSeconds = (f: Pick<VisitFlight, 'approach' | 'pause' | 'depart'>) => f.approach + f.pause + f.depart
/** Room seconds the visit ends, unless replanned. */
export const visitEnd = (v: UfoVisit) => v.t0 + visitSeconds(v.flight)

type LegWire = [number, number, number, number, number, number, number, number, number, number, number, number | null, [number, number] | null, number[]]
export type UfoVisitWire = [
  number, number, number, number, number, number,
  [number, number, number], [number, number],
  [number, number, number, number], [number, number, number], 0 | 1,
  LegWire, LegWire, LegWire,
  /** The kind, sent only when it is not 0. */
  number?,
]

/** Metres and seconds go on the wire in hundredths; angles and slopes in ten-thousandths. */
const c = (v: number) => Math.round(v * 100) / 100
const fine = (v: number) => Math.round(v * 10000) / 10000

function encodeLeg(l: VisitLeg): LegWire {
  return [
    c(l.start.x), c(l.start.z), c(l.control.x), c(l.control.z), c(l.end.x), c(l.end.z), c(l.drift.x), c(l.drift.z),
    c(l.duration), c(l.reachFrom), c(l.reachTo), l.entrySlope === undefined ? null : fine(l.entrySlope),
    l.exitControl ? [c(l.exitControl.x), c(l.exitControl.z)] : null, l.heights.map(c),
  ]
}

export function encodeUfoVisit(v: UfoVisit): UfoVisitWire {
  const f = v.flight
  const wire: UfoVisitWire = [
    v.who, v.k, v.shape, v.finish, v.rev, Math.round(v.t0 * 1000) / 1000,
    [c(v.anchor.x), c(v.anchor.y), c(v.anchor.z)], [c(v.lead.x), c(v.lead.z)],
    [c(f.hover.x), c(f.hover.y), c(f.hover.z), fine(f.hover.yaw)], [c(f.approach), c(f.pause), c(f.depart)], f.continued ? 1 : 0,
    encodeLeg(f.inbound), encodeLeg(f.greeting), encodeLeg(f.outbound),
  ]
  if (v.kind) wire.push(v.kind)
  return wire
}

/** No coordinate, height or speed in a record is beyond this. Worlds are a few kilometres across. */
const BOUND = 1e5
const num = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && Math.abs(v) <= BOUND
const whole = (v: unknown, max: number): v is number => Number.isInteger(v) && (v as number) >= 0 && (v as number) <= max
const nums = (v: unknown, n: number): v is number[] => Array.isArray(v) && v.length === n && v.every(num)

function decodeLeg(raw: unknown): VisitLeg | null {
  if (!Array.isArray(raw) || raw.length !== 14) return null
  const head = raw.slice(0, 11)
  if (!head.every(num)) return null
  const [sx, sz, cx, cz, ex, ez, dx, dz, duration, reachFrom, reachTo] = head as number[]
  const slope = raw[11], exit = raw[12], heights = raw[13]
  if (!(duration > 0) || duration > UFO_VISIT_MAX_SECONDS || reachFrom < 0 || reachTo < 0) return null
  if (slope !== null && !num(slope)) return null
  if (exit !== null && !nums(exit, 2)) return null
  if (!Array.isArray(heights) || heights.length < 2 || heights.length > UFO_VISIT_MAX_HEIGHTS || !heights.every(num)) return null
  return {
    start: { x: sx, z: sz }, control: { x: cx, z: cz }, end: { x: ex, z: ez }, drift: { x: dx, z: dz },
    duration, reachFrom, reachTo, heights: heights as number[],
    ...(slope === null ? {} : { entrySlope: slope as number }),
    ...(exit === null ? {} : { exitControl: { x: (exit as number[])[0], z: (exit as number[])[1] } }),
  }
}

/** A record off the wire, checked for shape and range only, or null. */
export function decodeUfoVisit(raw: unknown): UfoVisit | null {
  if (!Array.isArray(raw) || (raw.length !== 14 && raw.length !== 15)) return null
  const kind = raw.length === 15 ? raw[14] : UFO_VISIT_TO_PLAYER
  if (!whole(kind, UFO_VISIT_TO_PLACE)) return null
  const [who, k, shape, finish, rev, t0, anchor, lead, hover, times, continued] = raw as unknown[]
  if (!whole(who, 0xffff) || !whole(k, 0x7fffffff)) return null
  if (!whole(shape, UFO_VISIT_SHAPES.length - 1) || !whole(finish, UFO_VISIT_FINISHES.length - 1)) return null
  if (!whole(rev, UFO_VISIT_MAX_REVISION)) return null
  if (typeof t0 !== 'number' || !Number.isFinite(t0)) return null
  if (!nums(anchor, 3) || !nums(lead, 2) || !nums(hover, 4) || !nums(times, 3)) return null
  if (continued !== 0 && continued !== 1) return null
  const [approach, pause, depart] = times
  if (!(approach > 0) || !(pause > 0) || !(depart > 0) || approach + pause + depart > UFO_VISIT_MAX_SECONDS) return null
  const inbound = decodeLeg(raw[11]), greeting = decodeLeg(raw[12]), outbound = decodeLeg(raw[13])
  if (!inbound || !greeting || !outbound) return null
  // A leg lasts what its phase lasts: the sampler divides one by the other.
  if (inbound.duration !== approach || greeting.duration !== pause || outbound.duration !== depart) return null
  return {
    who, k, shape, finish, rev, t0,
    anchor: { x: anchor[0], y: anchor[1], z: anchor[2] }, lead: { x: lead[0], z: lead[1] },
    flight: {
      inbound, greeting, outbound, approach, pause, depart, continued: continued === 1,
      hover: { x: hover[0], y: hover[1], z: hover[2], yaw: hover[3] },
    },
    ...(kind ? { kind } : {}),
  }
}

/**
 * Whether the room, or a solo client standing in for one, takes `next` given the visit it holds.
 * Shared so on line and off line follow one rule:
 *  - nothing live: a first flight (rev 0) only;
 *  - something live: only its own player's next revision of the same visit.
 */
export function visitFollows(live: UfoVisit | null, next: UfoVisit, now: number): boolean {
  if (Math.abs(next.t0 - now) > UFO_VISIT_WINDOW) return false
  if (!live || visitEnd(live) <= now) return next.rev === 0
  return next.who === live.who && next.k === live.k && next.shape === live.shape && next.finish === live.finish
    && (next.kind ?? 0) === (live.kind ?? 0) && next.rev === live.rev + 1 && next.t0 >= live.t0
}

/** Whether a scheduled record names the visit the schedule holds now, still inside its claim window. */
export function visitIsDue(v: Pick<UfoVisit, 'k' | 'shape' | 'finish'>, seed: number, now: number, gaps: VisitGaps): boolean {
  const due = scheduledVisit(seed, now, gaps)
  return !!due && due.k === v.k && due.shape === v.shape && due.finish === v.finish && now - due.start <= UFO_VISIT_CLAIM + UFO_VISIT_WINDOW
}
