/**
 * Animal trips the room has agreed (shared/creatureEvents.ts), on this client.
 *
 * In a room, an animal's trip off its round is decided once, by the client of the person it
 * concerns, and played by everyone from the record the room relays. A world's fauna asks
 * `creatureRoom()` whether a room is listening: with one, it proposes a trip with
 * `proposeCreatureTrip` and adopts the record when it comes back (`takeCreatureEvent`,
 * `creatureTrip`); without one (offline, the lab, tests) it decides locally exactly as before.
 *
 * A refused visit shows nothing anywhere. A step aside starts locally if the room has not
 * answered by its start. A refusal cancels it before it starts, or lets the animal finish
 * walking out and come straight home without skipping any of its walk.
 * Bigfoot always waits for an agreed record, including when a new step interrupts an earlier one.
 *
 * A new trip can interrupt an earlier one (`makeWay.ts`). Its record names the previous trip.
 * The room keeps the whole chain so a late visitor can reconstruct the same walk.
 */
import {
  CREATURE_ASIDE, CREATURE_CHAIN_SECONDS, CREATURE_EVENT_LEAD, CREATURE_LIVE_PER_PERSON, CREATURE_VISIT, creatureCooldown, creatureFollows, creatureKey,
  creatureTripFits, toQuarters, type CreatureEvent,
} from '../../../shared/creatureEvents'
import type { CreaturePlan } from './plan'
import { creatureStanding, type CreatureSeat } from './pose'
import { asideUntil, creatureOrigin, planAside } from './makeWay'
import { ASIDE_TRIP, VISIT_SHARES, VISIT_TRIP, asideTarget, planStepAside, planTrip, planVisit, visitTarget, type CreatureVisit, type VisitParked } from './visit'

/** What networking tells the animals about the room. Set from src/main.ts. */
export interface CreatureRoom {
  /** A room that accepts creature records is connected now. */
  companions?(): boolean
  active(): boolean
  /** This client speaks for person or bot `id`: it is us, or a bot we drive. */
  speaksFor(id: number): boolean
  send(e: CreatureEvent): void
}

let room: CreatureRoom | undefined
/** Records by animal, each following the one before it; `taken` once a fauna has tried to build it. */
const live = new Map<number, { e: CreatureEvent; taken: boolean }[]>()
/** Until when the room does not give an animal to the person it was last given to, by animal. */
const rests = new Map<number, { who: number; until: number }>()
/** One outstanding step per animal. Only its proposer may act on a refusal. */
const proposed = new Map<number, { e: CreatureEvent; trip: CreatureVisit; refused: boolean }>()

export function refuseCreatureEvent(e: CreatureEvent): void {
  const step = proposed.get(creatureKey(e))
  if (step && e.kind === CREATURE_ASIDE && e.who === step.e.who && e.start === step.e.start &&
    e.end === step.e.end && e.x === step.e.x && e.z === step.e.z) step.refused = true
}

/** A welcome can replace the world even if the network adapter itself stays the same. */
export let creatureRoomEpoch = 0

export function setCreatureRoom(next: CreatureRoom | undefined): void {
  room = next
  creatureRoomEpoch++
}

/** The room, when one is listening for creature records; otherwise trips stay local. */
export function creatureRoom(): CreatureRoom | undefined { return room?.active() ? room : undefined }

/** A connected older room cannot agree hops. Keep the normal round there. */
export const companyEnabled = () => room?.companions?.() ?? !creatureRoom()

/** A record the room relayed: the room checked it already, so it replaces any older one it does not follow. */
export function receiveCreatureEvent(e: CreatureEvent): void {
  const key = creatureKey(e), chain = live.get(key), next = { e, taken: false }
  if (e.after && chain?.[chain.length - 1].e.start === e.after) chain.push(next)
  else live.set(key, [next])
  rests.set(key, { who: e.who, until: e.end + creatureCooldown(e) })
}

/** A fresh welcome or a new world: the room's list is the whole truth. */
export function resetCreatureEvents(list: readonly CreatureEvent[] = []): void {
  creatureRoomEpoch++
  live.clear()
  proposed.clear()
  rests.clear()
  for (const e of list) receiveCreatureEvent(e)
}

/** For a simple, unchained gesture sampled from the clock. Rebuilding the family
 * or another reader taking the record must not end the gesture early. */
export function currentCreatureEvent(key: number, now: number): CreatureEvent | undefined {
  const chain = live.get(key)
  const event = chain?.[chain.length-1].e
  return event && now < event.end ? event : undefined
}

/**
 * Whether the room would let `who` keep this animal from `start` on, by the rules it answers with, as far as this client
 * can know. If so, since when the animal has been kept by one trip after another, `start` when it is on none. It need not
 * be asked for what it would refuse.
 */
export function creatureKept(plan: number, group: number, member: number, who: number, now: number, start: number): number | undefined {
  const key = creatureKey({ plan, group, member }), chain = (live.get(key) ?? []).map(({ e }) => e), last = chain[chain.length - 1]
  let others = 0
  for (const [other, entries] of live) { const { e } = entries[entries.length - 1]; if (other !== key && e.who === who && e.end > now) others++ }
  if (others >= CREATURE_LIVE_PER_PERSON) return
  if (last && last.end > start) return creatureFollows(chain, { start, end: start, after: last.start }) ? chain[0].start : undefined
  const rest = rests.get(key)
  return rest && rest.who === who && rest.until > now ? undefined : start
}

/** Whoever draws this animal has forgotten what it was doing: its records are told again, as to somebody who has just come. */
export function retellCreatureEvents(plan: number, group: number, member: number): void {
  for (const entry of live.get(creatureKey({ plan, group, member })) ?? []) entry.taken = false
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
  // Asked in every frame, so nothing is made here.
  for (const entry of chain) if (!entry.taken) return entry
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
 * when the trip is one the room accepts; nothing when it cannot plan one. `parked` is the vehicle
 * a visit is paid to: the animal then stops wide of its nose (visit.ts), and the record carries
 * that stop like any other target, so every client plays the same walk.
 */
export function proposeCreatureTrip(plan: CreaturePlan, planKey: number, group: number, member: number,
  kind: typeof CREATURE_VISIT | typeof CREATURE_ASIDE, now: number, x: number, z: number, who: number, parked?: VisitParked): CreatureVisit | undefined {
  if (!Number.isFinite(now + x + z)) return
  const target = room?.active() && room.speaksFor(who) ? room : undefined
  if (!target) return
  const herd = plan.groups[group]
  if (!herd || !herd.members[member]) return
  const start = Math.ceil(now * 2) / 2 + CREATURE_EVENT_LEAD
  const spare = creatureStanding(plan, group, member, start, seat) - STOP_MARGIN
  if (spare <= 0) return
  if (herd.tripNeighbours) {
    // Send the actual stop, including one around the side of the car.
    // Anyone joining later only has to plan the walk to that point.
    const trip = kind === CREATURE_VISIT
      ? planVisit(herd, member, seat, start, x, z, spare, undefined, parked)
      : planStepAside(herd, member, seat, start, x, z, spare)
    return trip && sendChosenTrip(target, planKey, group, kind, who, trip)
  }
  // A visit tries shorter approaches where the ground will not allow the whole one, as planVisit
  // does; the record carries the target that planned, so every client builds exactly that trip.
  for (const share of kind === CREATURE_VISIT ? VISIT_SHARES : [1]) {
    const point = kind === CREATURE_VISIT ? visitTarget(herd, member, seat, x, z, share) : asideTarget(herd, member, seat, x, z)
    if (!point) return
    // Beside the nose first; straight at the person, as before, where the ground there will not have it.
    const beside = kind === CREATURE_VISIT && parked ? visitTarget(herd, member, seat, x, z, share, undefined, parked) : undefined
    for (const to of beside && (beside[0] !== point[0] || beside[1] !== point[1]) ? [beside, point] : [point]) {
      const e = { plan: planKey, group, member, kind, start, x: toQuarters(to[0]), z: toQuarters(to[1]), who }
      const trip = buildTrip(plan, e)
      if (!trip) continue
      if (sendTrip(target, { ...e, end: trip.end }, trip)) return trip
    }
  }
}

/** Publish the stop already chosen. A long search must not run again
 * on the proposing frame or use a different clock on a slower phone. */
export function sendChosenTrip(target: CreatureRoom, plan: number, group: number, kind: number, who: number, trip: CreatureVisit) {
  const { member, start, end, far } = trip
  return sendTrip(target, { plan, group, member, kind, start, x: toQuarters(far.x), z: toQuarters(far.z), who, end }, trip)
}

// A refusal echoes the exact stop we sent, including one chosen to clear a neighbour.
function sendTrip(target: CreatureRoom, e: CreatureEvent, trip: CreatureVisit): CreatureVisit | undefined {
  if (!creatureTripFits(e)) return
  if (e.kind === CREATURE_ASIDE) proposed.set(creatureKey(e), { e, trip, refused: false })
  target.send(e)
  return trip
}

/**
 * Have a goat stand where it is from room time `start` until `gone`, breaking off `prior` if it is on a
 * trip: it pulls up from whatever it was doing first. `send` proposes it to the room. The record is made
 * first and the trip built from it, exactly as every other client will. `since` is when it began to be
 * kept by trips that followed one another: the room keeps none for longer than `CREATURE_CHAIN_SECONDS`.
 */
export function planHold(plan: CreaturePlan, planKey: number, group: number, member: number, start: number,
  gone: number, who: number, prior?: CreatureVisit, send?: (e: CreatureEvent) => void, since = start): CreatureVisit | undefined {
  const herd = plan.groups[group]
  if (!herd?.members[member] || !Number.isFinite(start + gone)) return
  const origin = creatureOrigin(herd, member, prior, start), { seat } = origin
  const best = planAside(herd, member, origin, start, toQuarters(seat.x) / 4, toQuarters(seat.z) / 4, { until: gone, by: since + CREATURE_CHAIN_SECONDS })
  if (!best) return
  // Not worth breaking off for: it is standing there already, for as long.
  if (prior && start >= prior.start && !prior.gaze && start < asideUntil(prior) + 1 && best.far.x === prior.far.x && best.far.z === prior.far.z
    && asideUntil(best) < asideUntil(prior) + 2) return
  // What goes over the network is what is played: the trip rebuilt from its own record.
  const e: CreatureEvent = {
    plan: planKey, group, member, kind: CREATURE_ASIDE, start, end: best.end, x: toQuarters(best.far.x), z: toQuarters(best.far.z), who,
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
 * Prefer the agreed trip. Only an unanswered step may start locally. If the answer comes
 * late, cut just the unplayed part of the pause at the far end, never a stride.
 */
export function followCreatureTrip(plan: CreaturePlan, planKey: number, group: number, member: number, now: number,
  state: CreatureTripState): void {
  if (!Number.isFinite(now)) return
  for (let entry = nextCreatureEvent(planKey, group, member, now); entry; entry = nextCreatureEvent(planKey, group, member, now)) {
    const agreed = entry.e, { trip } = state
    // One it is on or past already: begun here before the room answered, or told again to somebody who has just
    // reconnected. Left standing it would hold up those that follow it.
    if (trip && agreed.start <= trip.start) { entry.taken = true; continue }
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
  const key = creatureKey({ plan: planKey, group, member })
  const step = proposed.get(key)
  if (step?.refused) {
    if (state.pending === step.trip) state.pending = undefined
    if (state.trip === step.trip) {
      const { trip } = step
      // A deer may turn in place before walking out. Keep that turn and both walks.
      const skip = Math.min(trip.hold, Math.max(0, asideUntil(trip) - now))
      trip.hold -= skip
      trip.end -= skip
    }
    proposed.delete(key)
  } else if (step && (now >= step.e.end || (state.trip && state.trip !== step.trip))) proposed.delete(key)
  const pending = state.pending
  if (pending && now >= pending.start) {
    state.pending = undefined
    // It follows on from what the animal is doing now, or it is not the trip that was planned.
    if (now < pending.end && pending.prior === state.trip && (pending.prior || pending.start >= (state.tripEnd ?? -Infinity))) {
      state.trip = pending; state.visitor = undefined
    }
  }
}
