/**
 * A creature event (issue #762): one animal stepping off its planned round for a short trip
 * (src/world/creatures/visit.ts), agreed by the room so every client starts it at the same
 * instant toward the same point.
 *
 * Animals follow routes planned once per world and sampled on the room clock, so they need no
 * network. A trip is the one thing a client decides from what it sees (a person waiting quietly,
 * a vehicle passing close and fast), and two clients can see that a moment apart. So the client
 * of the person concerned proposes the trip as this record; the room checks who sent it and that
 * the animal is free, then relays it to everyone, the sender included. Every client then builds
 * the same trip from the same numbers. The room never needs terrain or paths.
 *
 * Not specific to one world: `plan` names whose plan the animal belongs to (CREATURE_PLANS), and
 * a client that does not hold that plan, or cannot build the trip, ignores the record.
 *
 * On the wire it is a JSON tuple, like every rare message (shared/protocol.ts):
 *   [plan, group, member, kind, start, end, x, z, who]
 * and for a goat's step aside three more, [..., fromX, fromZ, after]: where it sets off from in quarter
 * metres, and the start of the trip it breaks off, or 0.
 * A skimmer sends two more numbers instead, the dust trail's velocity in cm/s.
 * plan, group and member name an animal in CREATURE_PLAN_SHAPES; kind is CREATURE_VISIT or
 * CREATURE_ASIDE, and a room refuses any kind it has no CREATURE_TRIP_LIMITS for, so a newer
 * kind needs a newer room; start and end are room seconds; x and z are the trip's target in
 * whole quarter metres; who is the person or bot it concerns.
 *
 * No browser or Node dependencies: the client, the Node server and the Worker share it.
 */

import { cleanKind, type WireVehicleKind } from './protocol'

/** A patient person earned a visit: the animal walks over, looks and comes back. */
export const CREATURE_VISIT = 1
/** A vehicle is passing: the animal walks a few paces aside and back. Never fear. */
export const CREATURE_ASIDE = 2
/** Twelve numbers: the usual nine plus [cue, heading in degrees, previous start].
 * Room.acceptCreature checks Rey, creatureWithin checks approach speed (up to 3 m/s).
 * The client checks boots on the ground. Each family resolves height at the agreed x,z. */
export const CREATURE_COMPANY = 4
export const COMPANY = { greet: 0, follow: 1, play: 2, rest: 3, guide: 4, goodbye: 5 } as const
export const COMPANY_HOPS = 120, COMPANY_SECONDS = 300

/** Plan keys. A world's fauna names its plan here so other worlds can share the record. */
export const CREATURE_PLANS = {
  glacialFoxes: 28,
  sierraDeer: 1, alpineGoats: 2, glacialYeti: 3, glacialBears: 4,
  alpineBigfoot: 5,
  mireWaft: 6,
  tropicWhales: 7,
  fireChime: 8,
  alpineElk: 12,
  alpineBears: 13,
  fireGlassBirds: 14,
  aresFauna: 15, aresTumblers: 16,
  seaAngels: 17,
  mireManatees: 18,
  mirePadFrogs: 19,
  glacialWalruses: 21,
  lizardSurf: 23,
  mireWater: 24,
  flamingos: 25,
  monkSeals: 26,
  goldenTrout: 27, // Room clock only. No visit record to transmit.
} as const
/** Plans accepting the same companion tuple. A pair travels on one reservation. */
export const COMPANY_PLANS: readonly number[] = [CREATURE_PLANS.glacialFoxes]
/** Glacial's residents (#1012): the Yeti who walk in the family's file, and the bears of each group. */
export const YETI_WALKERS = 10
export const BEAR_GROUPS: readonly number[] = [3, 1]
export const GOAT_BANDS_MAX = 8, GOATS_PER_BAND = 4
/**
 * Each plan's animals: members per group, by plan key. A record for any other plan, group or
 * member is refused when it is read, by the room and by clients alike, so everything the room
 * keeps is bounded by the animals that really exist. A plan whose groups change updates this in
 * the same change (tests/world/creatures-room-trip.test.ts compares it with the planned family).
 */
export const CREATURE_PLAN_SHAPES: Readonly<Record<number, readonly number[]>> = {
  [CREATURE_PLANS.glacialFoxes]: [1], // Both foxes share a claim.
  // The Sierra's mule deer: one family, a doe, her fawn and a buck.
  [CREATURE_PLANS.sierraDeer]: [3],
  [CREATURE_PLANS.alpineGoats]: Array.from({ length: GOAT_BANDS_MAX }, () => GOATS_PER_BAND),
  // Glacial's Yeti family (#1012): ten walk in file; the smallest rides and has no round of its own.
  [CREATURE_PLANS.glacialYeti]: [YETI_WALKERS],
  // Glacial's polar bears (#1012): a mother with two cubs, and a lone bear.
  [CREATURE_PLANS.glacialBears]: BEAR_GROUPS,
  [CREATURE_PLANS.alpineBigfoot]: [1],
  [CREATURE_PLANS.alpineElk]: [4],
  [CREATURE_PLANS.alpineBears]: [3],
  // One singer at one of Fire's ash words.
  [CREATURE_PLANS.fireChime]: [1],
  // One agreed lift for the flock. The birds follow the leader a fraction of a beat apart.
  [CREATURE_PLANS.fireGlassBirds]: [1],
  // Only the first gardener leaves its mushroom to welcome a visitor.
  [CREATURE_PLANS.mireWaft]: [1],
  // Only the two adults stand watch. The calf stays below.
  [CREATURE_PLANS.tropicWhales]: [2],
  // The adult without a calf swims over to inspect a quiet vehicle.
  [CREATURE_PLANS.mireManatees]: [1],
  // Only the three pads can bring a hop forward. Bank frogs keep their round.
  [CREATURE_PLANS.mirePadFrogs]: [3],
  // The elder alone comes over to rest in the vehicle's shade.
  [CREATURE_PLANS.monkSeals]: [1],
  // The heap shares one look towards a stopped visitor.
  [CREATURE_PLANS.glacialWalruses]: [1],
  // One visitor draws a pair out of the line together.
  [CREATURE_PLANS.flamingos]: [1],
  // Each lily pool has one ripple for the shrimp and one invitation for the fish.
  [CREATURE_PLANS.mireWater]: [2, 2, 2],
  // A single reservation for all three skimmers. They choose a wing from the agreed track.
  [CREATURE_PLANS.aresFauna]: [1],
  [CREATURE_PLANS.aresTumblers]: [5],
  // One invitation moves a whole group towards a parked vehicle's lamps.
  [CREATURE_PLANS.seaAngels]: [1, 1],
  // The first rider in each departure holds its clearance. Each rider
  // keeps an independent stop until the walk back from the slope.
  [CREATURE_PLANS.lizardSurf]: [4, 4],
}

/** How far ahead of the room clock a sender starts a trip, seconds, so it reaches everyone first. */
export const CREATURE_EVENT_LEAD = 0.5
/** Seconds the Mars flock may accompany a driver on one pass. */
export const ESCORT_SECONDS = 9
/** The room refuses a start further than this from its own clock, seconds. */
export const CREATURE_EVENT_WINDOW = 2
/**
 * The longest trip the room will hold an animal for, seconds. A fawn's visit at its slow walk,
 * routed round trees, with seven seconds looking, has measured 35 seconds; this leaves room.
 */
export const CREATURE_TRIP_MAX = 60
/**
 * And a goat. It walks both ways, never bounds, and its band has often moved on to the next ledge by the
 * time the vehicle has gone, forty metres off and more.
 */
export const GOAT_TRIP_MAX = 90
/** Bigfoot can have the whole meadow still to cross after giving way. */
export const BIGFOOT_ASIDE_SECONDS = 150
/**
 * A goat stands aside until the vehicle has gone, however long that takes, and may be asked again by
 * another: this many trips may follow one another, for this many seconds in all.
 */
export const CREATURE_CHAIN_MOST = 6, CREATURE_CHAIN_SECONDS = 180
/** Only the latest trip in a bounded chain can be interrupted, by a record naming its start. */
type ChainLink = Pick<CreatureEvent, 'start' | 'end'> & Partial<Pick<CreatureEvent, 'kind' | 'who' | 'cue' | 'after'>>
export const creatureFollows = (chain: readonly ChainLink[], e: ChainLink): boolean => {
  const last = chain[chain.length - 1]
  if (last?.kind === CREATURE_COMPANY || e.kind === CREATURE_COMPANY) {
    return last?.kind === CREATURE_COMPANY && e.kind === last.kind && e.who === last.who &&
      last.cue !== COMPANY.goodbye && e.after === last.start && e.start >= last.start + 1 &&
      e.start < last.end && chain.length < COMPANY_HOPS && e.end - chain[0].start <= COMPANY_SECONDS
  }
  return last !== undefined && e.after === last.start && e.start < last.end && chain.length < CREATURE_CHAIN_MOST && e.end - chain[0].start <= CREATURE_CHAIN_SECONDS
}
/**
 * Live trips one person or bot may hold at once. More than one because a vehicle passing a
 * family close and fast makes each of them step aside (three deer in the Sierra, and up to six of
 * Glacial's ten walking Yeti stand within ASIDE_NEAR of one line through their file, #1012; the
 * four goats of a band on a shelf fit within that); a visitor is standing still, so cannot also
 * be the fast vehicle. The room declines any beyond this.
 */
export const CREATURE_LIVE_PER_PERSON = 6
/** A driver may hold one animal aside for at most a minute in any two minutes (#1250). */
export const ASIDE_WINDOW = 120, ASIDE_BUDGET = 60
// What starts a trip, shared by the fauna that decides one (world/creatures/visit.ts,
// creatures/worldFauna) and the room that checks the person concerned is really there.
/** A visitor stands VISIT_NEAR to VISIT_FAR metres from the animal, which stops VISIT_KEEPS short. */
export const VISIT_KEEPS = 3.2
export const VISIT_NEAR = 4.5, VISIT_FAR = 14
/** A visitor is waiting quietly: the room refuses a visit for a vehicle faster than this, m/s. */
export const VISIT_STILL_SPEED = 3
/** A vehicle within ASIDE_NEAR metres of a standing animal, at ASIDE_SPEED m/s or more, is made room for. */
export const ASIDE_NEAR = 7, ASIDE_SPEED = 5
/**
 * A goat stands still for a vehicle that will be near it within a few seconds, so its trip may begin with
 * the vehicle further off the faster it comes: up to GOAT_ASIDE_MAX metres plus GOAT_AHEAD_MAX seconds of
 * its travel, and never beyond GOAT_ASIDE_FAR. The spot it stands on is within GOAT_ASIDE_WALK of where it
 * pulled up. The planner, the room and every client that builds the trip all hold to it.
 */
export const GOAT_ASIDE_MAX = 10, GOAT_AHEAD_MAX = 9, GOAT_ASIDE_FAR = 60, GOAT_ASIDE_WALK = 11
/** A step aside walks ASIDE_WALK + ASIDE_WALK_PER_SCALE x the animal's scale metres. */
export const ASIDE_WALK = 1.4, ASIDE_WALK_PER_SCALE = 1.8
/** No animal with trips is larger than this (the Sierra buck is 1.01; tests hold it). */
export const CREATURE_SCALE_MAX = 1.2
/**
 * Metres allowed for the room's copy of a position trailing the sender's own (states arrive 20
 * times a second and the room accepts one up to 1.5 s old) and for an animal's body standing a
 * little off its seat. Generous, since its only job is to refuse claims from across the map.
 */
const REACH_SLACK = 3

/**
 * What each kind of trip may be, shared by the client that plans it and the room that checks it:
 *  - `least`: the fewest seconds it stands at the far end, so the shortest trip there can be;
 *  - `most`: the longest trip the room holds an animal for;
 *  - `cooldown`: wait before another claim involving a visit, in seconds;
 *  - `reach`: the farthest its target can be from the person or vehicle concerned, metres, plus
 *    `reachSeconds` times that vehicle's speed.
 * A visit's cool-down lets another player have the fawn. Steps aside can repeat as soon
 * as the animal returns, within the driver's rolling budget.
 */
export const CREATURE_TRIP_LIMITS: Readonly<Record<number, { least: number; most: number; cooldown: number; reach: number; reachSeconds: number }>> = {
  [CREATURE_COMPANY]: { least: 4, most: 60, cooldown: 45, reach: 12, reachSeconds: 0 },
  // A visitor stands at most VISIT_FAR from the animal, which walks toward them and stops short:
  // the target is within VISIT_FAR of where they stand.
  [CREATURE_VISIT]: { least: 2.5, most: CREATURE_TRIP_MAX, cooldown: 45, reach: VISIT_FAR + REACH_SLACK, reachSeconds: 0 },
  // Honest steps aside measured 24.5 to 32.5 s (fawn, Sierra seed 373048, 160 of them: about
  // 12.5 s each way at its walk, a 5 s stand and a turn), so 40 s leaves room and no more. The
  // vehicle is within ASIDE_NEAR of the animal, which walks its paces away from it; the vehicle
  // may have gone on at its speed for the lead and the room's window.
  [CREATURE_ASIDE]: {
    least: 1, most: 40, cooldown: 30,
    reach: ASIDE_NEAR + ASIDE_WALK + ASIDE_WALK_PER_SCALE * CREATURE_SCALE_MAX + REACH_SLACK,
    reachSeconds: CREATURE_EVENT_LEAD + CREATURE_EVENT_WINDOW,
  },
}

/**
 * How far a trip's target may be from the person or vehicle it concerns when that is doing `speed`
 * m/s: the kind's reach, or for a goat stepping aside the distance it may notice a vehicle from.
 */
export function creatureTripReach(e: Pick<CreatureEvent, 'plan' | 'kind' | 'cue'>, speed: number): number {
  const { reach, reachSeconds } = CREATURE_TRIP_LIMITS[e.kind]
  // Only a bonded pair can aim a stride beyond the start of its next hop.
  // Keep greetings and other plans at their normal reach.
  if (e.plan === CREATURE_PLANS.glacialFoxes && e.kind === CREATURE_COMPANY && e.cue === COMPANY.follow)
    return Math.min(30, reach + speed * (CREATURE_EVENT_LEAD + 1))
  if (!saysFrom(e.plan, e.kind)) return reach + speed * reachSeconds
  return Math.min(GOAT_ASIDE_FAR, GOAT_ASIDE_MAX + speed * GOAT_AHEAD_MAX) + GOAT_ASIDE_WALK + REACH_SLACK + speed * reachSeconds
}
/**
 * Seconds after an animal's last trip before the same person may claim it afresh. Goats have their own rule.
 */
export const creatureCooldown = (e: Pick<CreatureEvent, 'plan' | 'kind'>) => saysFrom(e.plan, e.kind) ? 5 : CREATURE_TRIP_LIMITS[e.kind].cooldown
export const CREATURE_REVISIT_COOLDOWN = CREATURE_TRIP_LIMITS[CREATURE_VISIT].cooldown

/**
 * A trip of a kind this build knows, of a length that kind can be and, given the room time `now`,
 * with at least that much of it still to come: a trip already over, or nearly, is refused.
 */
export function creatureTripFits(e: Pick<CreatureEvent, 'kind' | 'start' | 'end'> & Partial<Pick<CreatureEvent, 'plan'>>, now = e.start): boolean {
  if (!Object.prototype.hasOwnProperty.call(CREATURE_TRIP_LIMITS, e.kind)) return false
  if (!Number.isFinite(e.start) || !Number.isFinite(e.end) || !Number.isFinite(now)) return false
  const limits = CREATURE_TRIP_LIMITS[e.kind]
  const length = e.end - e.start
  const most = tripLimit(e.plan, e.kind, limits.most)
  return length >= limits.least && length <= most && e.end - now >= limits.least
}


/** Target coordinates beyond this many quarter metres (2 km) are refused. */
const QUARTER_LIMIT = 8000

export interface CreatureEvent {
  plan: number
  group: number
  member: number
  kind: number
  /** Room seconds the trip starts and, as the sender computed it, ends. */
  start: number
  end: number
  /** The trip's target in whole quarter metres. */
  x: number
  z: number
  /** The person, or bot, the trip concerns: whose client sent it. */
  who: number
  /** For a Chime, the vehicle the room saw at acceptance. Never part of a proposal. */
  chimeVehicle?: WireVehicleKind
  /** Companion cue and heading in whole degrees. */
  cue?: number
  heading?: number
  /** Course of a Mars vehicle at the start of a pass, in centimetres per second. */
  course?: readonly [number, number]
  /** Where a moving animal sets off from in whole quarter metres and the start of the trip it breaks off, or 0. */
  from?: readonly [number, number]
  after?: number
}

export type CreatureEventWire = [number, number, number, number, number, number, number, number, number, number?, number?, number?]

/** Bigfoot uses the same moving departure and return as the goats. */
const saysFrom = (plan: number, kind: number) => kind === CREATURE_ASIDE &&
  (plan === CREATURE_PLANS.alpineGoats || plan === CREATURE_PLANS.alpineBigfoot || plan === CREATURE_PLANS.alpineElk)

function tripLimit(plan: number | undefined, kind: number, ordinary: number): number {
  if (plan === CREATURE_PLANS.alpineGoats) return GOAT_TRIP_MAX
  if (plan === CREATURE_PLANS.alpineBigfoot && kind === CREATURE_ASIDE) return BIGFOOT_ASIDE_SECONDS
  return ordinary
}

/** One animal, across plans: what the room holds at most one live record for. */
export const creatureKey = (e: Pick<CreatureEvent, 'plan' | 'group' | 'member'>) => e.plan * 65536 + e.group * 256 + e.member

/** A coordinate in metres to whole quarter metres, as a target goes on the wire. */
export const toQuarters = (metres: number) => Math.round(metres * 4)

export function encodeCreatureEvent(e: CreatureEvent): CreatureEventWire {
  const wire: CreatureEventWire = [e.plan, e.group, e.member, e.kind, e.start, e.end, e.x, e.z, e.who]
  if (e.kind === CREATURE_COMPANY) wire.push(e.cue, e.heading, e.after ?? 0)
  else if (e.course) wire.push(e.course[0], e.course[1])
  else if (e.from) wire.push(e.from[0], e.from[1], e.after ?? 0)
  return wire
}

const byte = (v: unknown): v is number => Number.isInteger(v) && (v as number) >= 0 && (v as number) <= 255

/** A record off the wire, checked for shape and range only, or null. */
export function decodeCreatureEvent(raw: unknown): CreatureEvent | null {
  if (!Array.isArray(raw) || raw.length < 9) return null
  const [plan, group, member, kind, start, end, x, z, who, fromX, fromZ, after] = raw as unknown[]
  if (!byte(plan) || !byte(group) || !byte(member) || !byte(kind) || kind === 0) return null
  // Only an animal that exists.
  const shape = CREATURE_PLAN_SHAPES[plan]
  if (!shape || group >= shape.length || member >= shape[group]) return null
  if (typeof start !== 'number' || typeof end !== 'number' || !Number.isFinite(start) || !Number.isFinite(end)) return null
  if (!(end > start) || end - start > tripLimit(plan, kind, CREATURE_TRIP_MAX)) return null
  if (!Number.isInteger(x) || !Number.isInteger(z) || Math.abs(x as number) > QUARTER_LIMIT || Math.abs(z as number) > QUARTER_LIMIT) return null
  if (!Number.isInteger(who) || (who as number) <= 0 || (who as number) > 0xffff) return null
  const e: CreatureEvent = { plan, group, member, kind, start, end, x: x as number, z: z as number, who: who as number }
  if (kind === CREATURE_COMPANY) {
    if (!COMPANY_PLANS.includes(plan) || raw.length !== 12 || !byte(fromX) || fromX > COMPANY.goodbye ||
      typeof fromZ !== 'number' || !Number.isInteger(fromZ) || fromZ < 0 || fromZ >= 360 ||
      typeof after !== 'number' || !(after >= 0 && after < start) || (after === 0) !== (fromX === COMPANY.greet)) return null
    return { ...e, cue: fromX, heading: fromZ, after }
  }
  if (plan === CREATURE_PLANS.glacialFoxes) return null
  if (plan === CREATURE_PLANS.aresFauna) {
    if (kind !== CREATURE_ASIDE || raw.length !== 11 || Math.abs(end - start - ESCORT_SECONDS) > .001
      || !Number.isInteger(fromX) || !Number.isInteger(fromZ)) return null
    const speed = Math.hypot(fromX as number, fromZ as number)
    if (speed < 100 || speed > 4500) return null
    return { ...e, course: [fromX as number, fromZ as number] }
  }
  if ((plan === CREATURE_PLANS.aresTumblers || plan === CREATURE_PLANS.mirePadFrogs || plan === CREATURE_PLANS.lizardSurf) && kind !== CREATURE_ASIDE) return null
  if (!saysFrom(plan, kind)) return raw.length === 9 ? e : null
  // It walks no further than a goat in somebody's way ever needs to, and breaks off only what came before it.
  if (raw.length !== 12 || !Number.isInteger(fromX) || !Number.isInteger(fromZ)) return null
  if (Math.hypot(e.x - (fromX as number), e.z - (fromZ as number)) > 4 * GOAT_ASIDE_WALK) return null
  if (typeof after !== 'number' || !(after >= 0) || !(after < start)) return null
  return { ...e, from: [fromX as number, fromZ as number], after }
}

/** Only the room supplies a name. An older room still gives a valid trip. */
export function agreedCreatureEvent(raw: unknown, vehicle: unknown): CreatureEvent | null {
  const e = decodeCreatureEvent(raw)
  if (e?.plan === CREATURE_PLANS.fireChime && e.kind === CREATURE_VISIT) {
    const kind = cleanKind(vehicle)
    if (kind) e.chimeVehicle = kind
  }
  return e
}
