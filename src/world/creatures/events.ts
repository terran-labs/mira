/**
 * Animal trips the room has agreed (shared/creatureEvents.ts), on this client.
 *
 * In a room, an animal's trip off its round is decided once, by the client of the person it
 * concerns, and played by everyone from the record the room relays. A world's fauna asks
 * `creatureRoom()` whether a room is listening: with one, it proposes a trip with
 * `proposeCreatureTrip` and adopts the record when it comes back (`takeCreatureEvent`,
 * `creatureTrip`); without one (offline, the lab, tests) it decides locally exactly as before.
 *
 * The sender does not play its own proposal until the room echoes it, so a refused record shows
 * nothing anywhere.
 */
import {
  CREATURE_ASIDE, CREATURE_EVENT_LEAD, CREATURE_VISIT, creatureKey, toQuarters, type CreatureEvent,
} from '../../../shared/creatureEvents'
import type { CreaturePlan } from './plan'
import { creatureStanding, type CreatureSeat } from './pose'
import { ASIDE_TRIP, VISIT_SHARES, VISIT_TRIP, asideTarget, planTrip, visitTarget, type CreatureVisit } from './visit'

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
  const key = creatureKey({ plan, group, member })
  const entry = live.get(key)
  if (!entry) return
  if (entry.e.end <= now) { live.delete(key); return }
  if (entry.taken) return
  entry.taken = true
  return entry.e
}

/** Seconds of its stop an animal keeps clear of a trip, so it is home before the group moves on. */
const STOP_MARGIN = 3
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
  if (!(spare > 0)) return
  return planTrip(herd, e.member, seat, e.start, e.x / 4, e.z / 4, kind.rest, kind.least, spare, kind.gaze)
}

/**
 * Propose a trip for one animal: a visit toward a person at (x, z), or a step aside from a vehicle
 * at (x, z). It starts on the next half second after `now` plus the lead, so the room's echo
 * reaches every client before it begins. Builds the trip first and sends nothing it cannot build.
 * True when a record was sent.
 */
export function proposeCreatureTrip(plan: CreaturePlan, planKey: number, group: number, member: number,
  kind: typeof CREATURE_VISIT | typeof CREATURE_ASIDE, now: number, x: number, z: number, who: number): boolean {
  const target = room?.active() && room.speaksFor(who) ? room : undefined
  if (!target) return false
  const herd = plan.groups[group]
  const start = Math.ceil(now * 2) / 2 + CREATURE_EVENT_LEAD
  if (creatureStanding(plan, group, member, start, seat) - STOP_MARGIN <= 0) return false
  // A visit tries shorter approaches where the ground will not allow the whole one, as planVisit
  // does; the record carries the target that planned, so every client builds exactly that trip.
  for (const share of kind === CREATURE_VISIT ? VISIT_SHARES : [1]) {
    const point = kind === CREATURE_VISIT ? visitTarget(herd, member, seat, x, z, share) : asideTarget(herd, member, seat, x, z)
    if (!point) return false
    const e = { plan: planKey, group, member, kind, start, x: toQuarters(point[0]), z: toQuarters(point[1]), who }
    const trip = buildTrip(plan, e)
    if (!trip) continue
    target.send({ ...e, end: trip.end })
    return true
  }
  return false
}
