/**
 * Animal trips the room has agreed (shared/creatureEvents.ts), on this client.
 *
 * In a room, an animal's trip off its round is decided once, by the client of the person it
 * concerns, and played by everyone from the record the room relays. A world's fauna asks
 * `creatureRoom()` whether a room is listening: with one, it proposes a trip with
 * `proposeCreatureTrip` and adopts the record when it comes back (`takeCreatureEvent`,
 * `creatureTrip`); without one (offline, the lab, tests) it decides locally exactly as before.
 *
 * The sender does not play its own proposal until the room echoes it, so a refused visit shows
 * nothing anywhere. A refused step aside, or one the room has not answered by its start, still
 * plays on the sender's own screen (`followCreatureTrip`), as it would with no room at all: the
 * animal never stands in the path of the vehicle that is passing it.
 */
import {
  CREATURE_ASIDE, CREATURE_EVENT_LEAD, CREATURE_VISIT, creatureKey, creatureTripFits, toQuarters, type CreatureEvent,
} from '../../../shared/creatureEvents'
import type { CreaturePlan } from './plan'
import { creatureStanding, type CreatureSeat } from './pose'
import { ASIDE_TRIP, STOP_MARGIN, VISIT_SHARES, VISIT_TRIP, asideTarget, planTrip, sidesteps, visitTarget, type CreatureVisit, type Passing } from './visit'

/** What networking tells the animals about the room. Set from src/main.ts. */
export interface CreatureRoom {
  /** A room that accepts creature records is connected now. */
  active(): boolean
  /** This client speaks for person or bot `id`: it is us, or a bot we drive. */
  speaksFor(id: number): boolean
  send(e: CreatureEvent): void
}

let room: CreatureRoom | undefined
/** Records by animal, newest kept; `taken` once a fauna has tried to build it. */
const live = new Map<number, { e: CreatureEvent; taken: boolean }>()

export function setCreatureRoom(next: CreatureRoom | undefined): void { room = next }

/** The room, when one is listening for creature records; otherwise trips stay local. */
export function creatureRoom(): CreatureRoom | undefined { return room?.active() ? room : undefined }

/** A record the room relayed: the room checked it already, so it replaces any older one. */
export function receiveCreatureEvent(e: CreatureEvent): void { live.set(creatureKey(e), { e, taken: false }) }

/** A fresh welcome or a new world: the room's list is the whole truth. */
export function resetCreatureEvents(list: readonly CreatureEvent[] = []): void {
  live.clear()
  for (const e of list) receiveCreatureEvent(e)
}

/**
 * The record for this animal not yet taken and not yet over at room time `now`, marked taken:
 * building a trip searches the ground, so each record is tried once.
 */
export function takeCreatureEvent(plan: number, group: number, member: number, now: number): CreatureEvent | undefined {
  if (!Number.isFinite(now)) return
  const key = creatureKey({ plan, group, member })
  const entry = live.get(key)
  if (!entry) return
  if (entry.e.end <= now) { live.delete(key); return }
  if (entry.taken) return
  entry.taken = true
  return entry.e
}

/** A rebuilt trip may end this far from the sender's end and still be the same trip, seconds. */
const END_TOLERANCE = .25
const seat: CreatureSeat = { x: 0, z: 0, hx: 1, hz: 0 }

/**
 * Build the trip a record describes, from the shared plan alone: where the animal stands at the
 * record's start, and the time it has there. Every client given the same record and world builds
 * the same trip. Nothing when this client cannot build it, or builds one that ends elsewhere in
 * time than the sender's (a different world, or ground that differs).
 */
export function creatureTrip(plan: CreaturePlan, e: CreatureEvent): CreatureVisit | undefined {
  const trip = buildTrip(plan, e)
  return trip && Math.abs(trip.end - e.end) <= END_TOLERANCE ? trip : undefined
}

function buildTrip(plan: CreaturePlan, e: Omit<CreatureEvent, 'end'>): CreatureVisit | undefined {
  const herd = plan.groups[e.group]
  if (!herd || !herd.members[e.member]) return
  const kind = e.kind === CREATURE_VISIT ? VISIT_TRIP : e.kind === CREATURE_ASIDE ? ASIDE_TRIP : undefined
  if (!kind) return
  const spare = creatureStanding(plan, e.group, e.member, e.start, seat) - STOP_MARGIN
  // One that can rejoin its group further on needs only to be standing when it sets off.
  if (!(spare > (herd.aside && kind === ASIDE_TRIP ? -STOP_MARGIN : 0))) return
  return planTrip(herd, e.member, seat, e.start, e.x / 4, e.z / 4, kind.rest, kind.least, spare, kind.gaze)
}

/**
 * Propose a trip for one animal: a visit toward a person at (x, z), or a step aside from a vehicle
 * at (x, z). It starts on the next half second after `now` plus the lead, so the room's echo
 * reaches every client before it begins. Returns the trip it planned, which it sends to the room
 * when the trip is one the room accepts; nothing when it cannot plan one. A step aside given the
 * vehicle's `passing` walks off its line instead of straight away from it.
 */
export function proposeCreatureTrip(plan: CreaturePlan, planKey: number, group: number, member: number,
  kind: typeof CREATURE_VISIT | typeof CREATURE_ASIDE, now: number, x: number, z: number, who: number, passing?: Passing): CreatureVisit | undefined {
  if (!Number.isFinite(now + x + z)) return
  const target = room?.active() && room.speaksFor(who) ? room : undefined
  if (!target) return
  const herd = plan.groups[group]
  if (!herd || !herd.members[member]) return
  const start = Math.ceil(now * 2) / 2 + CREATURE_EVENT_LEAD
  if (creatureStanding(plan, group, member, start, seat) < 0) return
  // A visit tries shorter approaches where the ground will not allow the whole one, as planVisit
  // does; the record carries the target that planned, so every client builds exactly that trip.
  const points = passing ? sidesteps(seat, passing)
    : kind === CREATURE_VISIT ? VISIT_SHARES.map(share => visitTarget(herd, member, seat, x, z, share)) : [asideTarget(herd, member, seat, x, z)]
  for (const point of points) {
    if (!point) return
    const e = { plan: planKey, group, member, kind, start, x: toQuarters(point[0]), z: toQuarters(point[1]), who }
    const trip = buildTrip(plan, e)
    if (!trip) continue
    if (creatureTripFits({ plan: planKey, kind, start, end: trip.end })) target.send({ ...e, end: trip.end })
    return trip
  }
}

/** The walk off a vehicle's line that `proposeCreatureTrip` would plan, for a client with no room to ask. */
export function planMakeWay(plan: CreaturePlan, group: number, member: number, start: number, passing: Passing): CreatureVisit | undefined {
  if (creatureStanding(plan, group, member, start, seat) < 0) return
  for (const [x, z] of sidesteps(seat, passing)) {
    const trip = buildTrip(plan, { plan: 0, group, member, kind: CREATURE_ASIDE, start, x: toQuarters(x), z: toQuarters(z), who: 0 })
    if (trip) return trip
  }
}

/** One animal's trips on this client, kept by the fauna that draws it. */
export interface CreatureTripState {
  /** The trip it is on, from the room or decided here. */
  trip?: CreatureVisit
  /** Whom it is visiting, to look at. */
  visitor?: number
  /** When its last trip ended: a record that began before then is not started midway. */
  tripEnd?: number
  /** A step aside this client proposed, played here if the room has not agreed one by its start. */
  pending?: CreatureVisit
}

/**
 * Each frame, for an animal on no trip: start the room's record for it if one has come, or else,
 * once its start arrives, the step aside this client proposed and the room refused or has not
 * answered. That fallback is unsynced, exactly as a client in a room without records decides,
 * and is seen only by the player whose vehicle is passing.
 */
export function followCreatureTrip(plan: CreaturePlan, planKey: number, group: number, member: number, now: number,
  state: CreatureTripState): void {
  if (!Number.isFinite(now) || state.trip) return
  const agreed = takeCreatureEvent(planKey, group, member, now)
  if (agreed && agreed.start >= (state.tripEnd ?? -Infinity)) {
    state.trip = creatureTrip(plan, agreed)
    state.visitor = agreed.kind === CREATURE_VISIT ? agreed.who : undefined
    if (state.trip) { state.pending = undefined; return }
  }
  const pending = state.pending
  if (pending && now >= pending.start) {
    state.pending = undefined
    if (now < pending.end && pending.start >= (state.tripEnd ?? -Infinity)) { state.trip = pending; state.visitor = undefined }
  }
}
