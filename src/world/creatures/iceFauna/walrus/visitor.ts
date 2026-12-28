import {
  CREATURE_EVENT_LEAD,
  CREATURE_PLANS,
  CREATURE_REVISIT_COOLDOWN,
  CREATURE_VISIT,
  creatureKey,
  toQuarters,
  VISIT_STILL_SPEED,
  type CreatureEvent,
} from '../../../../../shared/creatureEvents'
import { isBotId } from '../../../../../shared/protocol'
import { wrapCoord, wrapDelta, wrapDistance } from '../../../../../shared/wrap'
import type { WorldPerson } from '../../../people'
import { creatureKept, creatureRoom, creatureRoomEpoch, currentCreatureEvent } from '../../events'
import { ease } from './body'
import type { WalrusPlace } from './day'
import type { HaulOut } from './site'

export const NOTICE = 23

// All four turn towards the same sound. The spot is fixed at the
// invitation so a driver pulling away can't whip a neck round.
export function walrusVisitor() {
  const plan = CREATURE_PLANS.glacialWalruses,
    key = creatureKey({ plan, group: 0, member: 0 })
  let retry = -Infinity,
    epoch = creatureRoomEpoch,
    solo: CreatureEvent | undefined
  return (h: HaulOut, now: number, people: readonly WorldPerson[]) => {
    if (epoch !== creatureRoomEpoch) {
      epoch = creatureRoomEpoch
      retry = -Infinity
      solo = undefined
    }
    const room = creatureRoom()
    const current = room ? currentCreatureEvent(key, now) : solo
    if (current?.kind === CREATURE_VISIT && current.end > now) return current
    if (now < retry) return
    const start = now + CREATURE_EVENT_LEAD
    let guest: WorldPerson | undefined
    for (const v of people) {
      if (isBotId(v.id) || Math.abs(v.y - h.sea) > 3 || v.driving || Math.hypot(v.vx ?? 0, v.vz ?? 0) > VISIT_STILL_SPEED) continue
      if (wrapDistance(h.x, h.z, v.x, v.z, h.size) > NOTICE) continue
      if (!guest || v.id < guest.id) guest = v
    }
    if (!guest) return
    const who = guest.id
    const event: CreatureEvent = {
      plan,
      group: 0,
      member: 0,
      kind: CREATURE_VISIT,
      start,
      end: start + 19,
      who,
      x: toQuarters(wrapCoord(guest.x, h.size)),
      z: toQuarters(wrapCoord(guest.z, h.size)),
    }
    if (!room) {
      retry = event.end + CREATURE_REVISIT_COOLDOWN
      return (solo = event)
    }
    if (room.speaksFor(who) && creatureKept(plan, 0, 0, who, now, start) !== undefined) {
      room.send(event)
      retry = start + 2
    }
  }
}

export function glance(p: WalrusPlace, size: number, i: number, now: number, trip?: CreatureEvent) {
  if (!trip) return 0
  const dx = wrapDelta(p.x, trip.x / 4, size),
    dz = wrapDelta(p.z, trip.z / 4, size)
  const weight = ease(0, 2.8, now - trip.start - i * 0.48) * ease(0, 3.4, trip.end - now)
  // Signed lateral component rather than yaw. It passes continuously
  // through zero when the visitor crosses behind the swimmer.
  return ((dx * Math.sin(p.yaw) + dz * Math.cos(p.yaw)) / Math.max(1, Math.hypot(dx, dz))) * weight * (0.18 + 0.54 * p.rest)
}
