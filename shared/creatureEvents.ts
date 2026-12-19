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
 * plan, group and member are 0 to 255; kind is CREATURE_VISIT or CREATURE_ASIDE (1 to 255
 * accepted, so a newer kind passes an older room); start and end are room seconds; x and z are
 * the trip's target in whole quarter metres; who is the person or bot it concerns.
 *
 * No browser or Node dependencies: the client, the Node server and the Worker share it.
 */

/** A patient person earned a visit: the animal walks over, looks and comes back. */
export const CREATURE_VISIT = 1
/** A vehicle passed close and fast: the animal walks a few paces aside and back. Never fear. */
export const CREATURE_ASIDE = 2

/** Plan keys. A world's fauna names its plan here so other worlds can share the record. */
export const CREATURE_PLANS = { sierraDeer: 1 } as const

/** How far ahead of the room clock a sender starts a trip, seconds, so it reaches everyone first. */
export const CREATURE_EVENT_LEAD = 0.5
/** The room refuses a start further than this from its own clock, seconds. */
export const CREATURE_EVENT_WINDOW = 2
/**
 * The longest trip the room will hold an animal for, seconds. A fawn's visit at its slow walk,
 * routed round trees, with seven seconds looking, has measured 35 seconds; this leaves room.
 */
export const CREATURE_TRIP_MAX = 60
/**
 * Live trips one person or bot may hold at once. More than one because a vehicle passing a
 * family close and fast makes each of them step aside (three deer in the Sierra); a visitor is
 * standing still, so cannot also be the fast vehicle.
 */
export const CREATURE_LIVE_PER_PERSON = 3
/** Live trips a room holds at once, whoever they concern: what bounds a newcomer's welcome. */
export const CREATURE_ROOM_LIVE_MAX = 64
/**
 * What each kind of trip may be, shared by the client that plans it and the room that checks it:
 *  - `least`: the fewest seconds it stands at the far end, so the shortest trip there can be;
 *  - `most`: the longest trip the room holds an animal for;
 *  - `cooldown`: seconds after it ends before the same person may claim that animal again.
 * A visit's cool-down lets another player have the fawn; an aside's stops a client chaining
 * them to keep an animal, since the room cannot see the vehicle that passed. A refused step
 * aside still happens on the near player's own screen (world/creatures/events.ts), so the
 * animal never stands in a vehicle's path.
 */
export const CREATURE_TRIP_LIMITS: Readonly<Record<number, { least: number; most: number; cooldown: number }>> = {
  [CREATURE_VISIT]: { least: 2.5, most: CREATURE_TRIP_MAX, cooldown: 45 },
  // Honest steps aside measured 24.5 to 32.5 s (fawn, Sierra seed 373048, 160 of them: about
  // 12.5 s each way at its walk, a 5 s stand and a turn), so 40 s leaves room and no more.
  [CREATURE_ASIDE]: { least: 1, most: 40, cooldown: 30 },
}
export const CREATURE_REVISIT_COOLDOWN = CREATURE_TRIP_LIMITS[CREATURE_VISIT].cooldown
/** Cool-downs the room keeps at once; while full it refuses new claims. */
export const CREATURE_COOLDOWNS_MAX = 256

/** A trip of a kind this build knows, and of a length that kind can be. */
export function creatureTripFits(e: Pick<CreatureEvent, 'kind' | 'start' | 'end'>): boolean {
  const limits = CREATURE_TRIP_LIMITS[e.kind]
  const length = e.end - e.start
  return Boolean(limits) && length >= limits.least && length <= limits.most
}

/** Plan keys the room accepts. */
export const isCreaturePlan = (plan: number) => (Object.values(CREATURE_PLANS) as number[]).includes(plan)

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
}

export type CreatureEventWire = [number, number, number, number, number, number, number, number, number]

/** One animal, across plans: what the room holds at most one live record for. */
export const creatureKey = (e: Pick<CreatureEvent, 'plan' | 'group' | 'member'>) => e.plan * 65536 + e.group * 256 + e.member

/** A coordinate in metres to whole quarter metres, as a target goes on the wire. */
export const toQuarters = (metres: number) => Math.round(metres * 4)

export function encodeCreatureEvent(e: CreatureEvent): CreatureEventWire {
  return [e.plan, e.group, e.member, e.kind, e.start, e.end, e.x, e.z, e.who]
}

const byte = (v: unknown): v is number => Number.isInteger(v) && (v as number) >= 0 && (v as number) <= 255

/** A record off the wire, checked for shape and range only, or null. */
export function decodeCreatureEvent(raw: unknown): CreatureEvent | null {
  if (!Array.isArray(raw) || raw.length !== 9) return null
  const [plan, group, member, kind, start, end, x, z, who] = raw as unknown[]
  if (!byte(plan) || !byte(group) || !byte(member) || !byte(kind) || kind === 0) return null
  if (typeof start !== 'number' || typeof end !== 'number' || !Number.isFinite(start) || !Number.isFinite(end)) return null
  if (!(end > start) || end - start > CREATURE_TRIP_MAX) return null
  if (!Number.isInteger(x) || !Number.isInteger(z) || Math.abs(x as number) > QUARTER_LIMIT || Math.abs(z as number) > QUARTER_LIMIT) return null
  if (!Number.isInteger(who) || (who as number) <= 0 || (who as number) > 0xffff) return null
  return { plan, group, member, kind, start, end, x: x as number, z: z as number, who: who as number }
}
