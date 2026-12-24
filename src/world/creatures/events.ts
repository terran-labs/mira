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
 *
 * A goat's trip may break off the one it is on (`makeWay.ts`). Its record then names the one it
 * follows, and the room keeps the whole chain, since where a goat is now depends on all of it.
 */
import {
  CREATURE_ASIDE, CREATURE_EVENT_LEAD, CREATURE_VISIT, creatureKey, creatureTripFits, toQuarters, type CreatureEvent,
} from '../../../shared/creatureEvents'
import type { CreaturePlan } from './plan'
import { creatureStanding, type CreatureSeat } from './pose'
import { creatureOrigin, planAside, sidesteps, type Heed, type Passing, asideUntil } from './makeWay'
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
/** Records by animal, each following the one before it; `taken` once a fauna has tried to build it. */
const live = new Map<number, { e: CreatureEvent; taken: boolean }[]>()

export function setCreatureRoom(next: CreatureRoom | undefined): void { room = next }

/** The room, when one is listening for creature records; otherwise trips stay local. */
export function creatureRoom(): CreatureRoom | undefined { return room?.active() ? room : undefined }

/** A record the room relayed: the room checked it already, so it replaces any older one it does not follow. */
export function receiveCreatureEvent(e: CreatureEvent): void {
  const key = creatureKey(e), chain = live.get(key), next = { e, taken: false }
  if (e.after && chain?.[chain.length - 1].e.start === e.after) chain.push(next)
  else live.set(key, [next])
}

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
  const entry = nextCreatureEvent(plan, group, member, now)
  if (entry) entry.taken = true
  return entry?.e
}

function nextCreatureEvent(plan: number, group: number, member: number, now: number) {
  const key = creatureKey({ plan, group, member }), chain = live.get(key)
  if (!chain) return
  if (chain[chain.length - 1].e.end <= now) { live.delete(key); return }
  return chain.find(entry => !entry.taken)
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
 * time than the sender's (a different world, or ground that differs). `prior` is the trip a record
 * that names one breaks off.
 */
export function creatureTrip(plan: CreaturePlan, e: CreatureEvent, prior?: CreatureVisit): CreatureVisit | undefined {
  if ((e.after ?? 0) !== (prior?.start ?? 0)) return
  const trip = e.from ? buildAside(plan, e, prior) : buildTrip(plan, e)
  return trip && Math.abs(trip.end - e.end) <= END_TOLERANCE ? trip : undefined
}

/** A goat's step aside. It must set off from where the goat really is, whatever the record says. */
function buildAside(plan: CreaturePlan, e: CreatureEvent, prior: CreatureVisit | undefined): CreatureVisit | undefined {
  const herd = plan.groups[e.group]
  if (!herd?.members[e.member] || !e.from) return
  const origin = creatureOrigin(herd, e.member, prior, e.start)
  if (Math.abs(origin.seat.x - e.from[0] / 4) > .2 || Math.abs(origin.seat.z - e.from[1] / 4) > .2) return
  return planAside(herd, e.member, origin, e.start, e.x / 4, e.z / 4, { end: e.end })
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
 * reaches every client before it begins. Returns the trip it planned, which it sends to the room
 * when the trip is one the room accepts; nothing when it cannot plan one.
 */
export function proposeCreatureTrip(plan: CreaturePlan, planKey: number, group: number, member: number,
  kind: typeof CREATURE_VISIT | typeof CREATURE_ASIDE, now: number, x: number, z: number, who: number): CreatureVisit | undefined {
  if (!Number.isFinite(now + x + z)) return
  const target = room?.active() && room.speaksFor(who) ? room : undefined
  if (!target) return
  const herd = plan.groups[group]
  if (!herd || !herd.members[member]) return
  const start = Math.ceil(now * 2) / 2 + CREATURE_EVENT_LEAD
  if (creatureStanding(plan, group, member, start, seat) - STOP_MARGIN <= 0) return
  // A visit tries shorter approaches where the ground will not allow the whole one, as planVisit
  // does; the record carries the target that planned, so every client builds exactly that trip.
  for (const share of kind === CREATURE_VISIT ? VISIT_SHARES : [1]) {
    const point = kind === CREATURE_VISIT ? visitTarget(herd, member, seat, x, z, share) : asideTarget(herd, member, seat, x, z)
    if (!point) return
    const e = { plan: planKey, group, member, kind, start, x: toQuarters(point[0]), z: toQuarters(point[1]), who }
    const trip = buildTrip(plan, e)
    if (!trip) continue
    if (creatureTripFits({ kind, start, end: trip.end })) target.send({ ...e, end: trip.end })
    return trip
  }
}

/**
 * Have a goat make way for a vehicle from room time `start`, breaking off `prior` if it is on a trip:
 * the walk off its line, or a stand where it is when that is already clear. `send` proposes it to the
 * room. The record is made first and the trip built from it, exactly as every other client will.
 */
export function planMakeWay(plan: CreaturePlan, planKey: number, group: number, member: number, start: number,
  heed: Heed, passing: Passing, who: number, prior?: CreatureVisit, send?: (e: CreatureEvent) => void): CreatureVisit | undefined {
  const herd = plan.groups[group]
  if (!herd?.members[member] || !Number.isFinite(start)) return
  const origin = creatureOrigin(herd, member, prior, start), { seat } = origin, spots = sidesteps(seat, passing, origin.prior && !origin.prior.gaze ? origin.prior.far : undefined)
  // The first spot where it can stand until the vehicle is gone, or else the one where it can stand longest.
  let best: CreatureVisit | undefined, tried = 0
  for (const [x, z] of spots) {
    const trip = planAside(herd, member, origin, start, x, z, { until: heed.gone })
    if (!trip) continue
    if (!best || asideUntil(trip) > asideUntil(best)) best = trip
    // Spots a pace apart have the same way back, so a few that fall short speak for the rest.
    if (asideUntil(best) >= heed.gone - .1 || ++tried === 3) break
  }
  // It would set off back into the vehicle's way before that had passed. Any stand at all is better than a bound.
  const early = (trip?: CreatureVisit) => !trip || (!heed.bounding && asideUntil(trip) < Math.min(heed.passed, start + 8))
  // Nowhere to go: it stands where it is rather than bound off with the vehicle there.
  if (early(best)) best = planAside(herd, member, origin, start, toQuarters(seat.x) / 4, toQuarters(seat.z) / 4, { until: heed.gone })
  if (!best || early(best)) return
  // Not worth breaking off for: it is standing there already, for as long.
  if (prior && start >= prior.start && !prior.gaze && start < asideUntil(prior) + 1 && best.far.x === prior.far.x && best.far.z === prior.far.z
    && asideUntil(best) < asideUntil(prior) + 2) return
  // What goes over the network is what is played: the trip rebuilt from its own record.
  const x = toQuarters(best.far.x), z = toQuarters(best.far.z)
  const e: CreatureEvent = {
    plan: planKey, group, member, kind: CREATURE_ASIDE, start, end: best.end, x, z, who,
    from: [toQuarters(seat.x), toQuarters(seat.z)], after: origin.prior?.start ?? 0,
  }
  const built = buildAside(plan, e, origin.prior)
  if (built && send && creatureTripFits(e)) send(e)
  return built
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
  if (!Number.isFinite(now)) return
  for (let entry = nextCreatureEvent(planKey, group, member, now); entry; entry = nextCreatureEvent(planKey, group, member, now)) {
    const agreed = entry.e, { trip } = state
    // One this client has begun on its own already, before the room answered.
    if (trip && agreed.from && trip.start === agreed.start) { entry.taken = true; continue }
    if (agreed.after) {
      entry.taken = true
      const next = trip?.start === agreed.after ? creatureTrip(plan, agreed, trip) : undefined
      if (next) { state.trip = next; state.visitor = state.pending = undefined }
      continue
    }
    if (trip) break
    entry.taken = true
    if (agreed.start < (state.tripEnd ?? -Infinity)) continue
    state.trip = creatureTrip(plan, agreed)
    state.visitor = agreed.kind === CREATURE_VISIT ? agreed.who : undefined
    if (state.trip) state.pending = undefined
  }
  // What a trip broke off matters only until it begins.
  if (state.trip?.prior && now >= state.trip.start) state.trip.prior = undefined
  const pending = state.pending
  if (pending && now >= pending.start) {
    state.pending = undefined
    // It follows on from what the animal is doing now, or it is not the trip that was planned.
    if (now < pending.end && pending.prior === state.trip && (pending.prior || pending.start >= (state.tripEnd ?? -Infinity))) {
      state.trip = pending; state.visitor = undefined
    }
  }
}
