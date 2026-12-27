import {
  CREATURE_EVENT_LEAD, CREATURE_PLANS, CREATURE_REVISIT_COOLDOWN, CREATURE_VISIT, toQuarters, VISIT_STILL_SPEED,
} from '../../../../shared/creatureEvents'
import { isBotId } from '../../../../shared/protocol'
import { wrapCoord, wrapDistance } from '../../../../shared/wrap'
import type { WorldPerson } from '../../people'
import { creatureKept, creatureRoom, takeCreatureEvent } from '../events'
import { CIRCUIT, NOTICE, type Visit } from './manateeRound'
import type { ManateePool } from './manateeSite'

/** The solitary adult visits. Its destination is a place agreed at the
 * beginning of the visit, so it won't chase someone who drives away. */
export function manateeVisitor() {
  const plan = CREATURE_PLANS.mireManatees
  let trip: Visit | undefined, retry = -Infinity
  return (home: ManateePool, x: number, z: number, now: number, vehicles: readonly WorldPerson[]) => {
    const room = creatureRoom()
    const event = room && takeCreatureEvent(plan, 0, 0, now)
    if (event?.kind === CREATURE_VISIT) {
      trip = { x: event.x / 4, z: event.z / 4, start: event.start, end: event.end, who: event.who }
    }
    if (trip && now < trip.end) return trip
    trip = undefined
    if (!vehicles.length || now < retry) return
    const start = now + CREATURE_EVENT_LEAD
    const t = (start + home.phase + 32) % CIRCUIT
    // Let the adult finish rolling. Leave it time for the next breath.
    if (t < 26 || t > 70) return
    let guest: WorldPerson | undefined
    for (const v of vehicles) {
      if (isBotId(v.id) || v.driving || Math.abs(v.y - home.water) > 2) continue
      if (Math.hypot(v.vx ?? 0, v.vz ?? 0) > Math.min(.45, VISIT_STILL_SPEED)) continue
      if (wrapDistance(x, z, v.x, v.z, home.size) > NOTICE ||
          wrapDistance(home.x, home.z, v.x, v.z, home.size) > 13) continue
      if (!guest || v.id < guest.id) guest = v
    }
    if (!guest) return
    const who = guest.id, end = start + 30
    const qx = toQuarters(wrapCoord(guest.x, home.size)), qz = toQuarters(wrapCoord(guest.z, home.size))
    if (!room) {
      retry = end + CREATURE_REVISIT_COOLDOWN
      return trip = { x: qx / 4, z: qz / 4, start, end, who }
    }
    if (room.speaksFor(who) && creatureKept(plan, 0, 0, who, now, start) !== undefined) {
      room.send({ plan, group: 0, member: 0, kind: CREATURE_VISIT, start, end, x: qx, z: qz, who })
      retry = start + 2
    }
    // Even the sender waits for the room.
  }
}
