import { MathUtils, type Vector3 } from 'three/webgpu'
import {
  CREATURE_EVENT_LEAD, CREATURE_PLANS, CREATURE_REVISIT_COOLDOWN, CREATURE_VISIT,
  toQuarters, VISIT_FAR, VISIT_NEAR, type CreatureEvent,
} from '../../../../shared/creatureEvents'
import { isBotId } from '../../../../shared/protocol'
import { wrapCoord, wrapDistance } from '../../../../shared/wrap'
import type { WorldPerson } from '../../people'
import { creatureRoom, takeCreatureEvent } from '../events'

const plan = CREATURE_PLANS.mireWaft
const duration = 8

/** Only the driver who stopped can propose a welcome. The other players,
 * including anyone joining halfway through, replay the room's answer.
 * A visit never interrupts the gardeners' exchange of mushrooms. */
export function createWelcome(caps: Vector3[], phase: number, interval: number, linger: number) {
  let visit: CreatureEvent | undefined
  let parked: { id: number; x: number; z: number; since: number; greeted: boolean } | undefined
  let previous: CreatureEvent | undefined
  const stopAt = (t: number) => MathUtils.euclideanModulo(t + phase, 2 * interval)

  return (now: number, vehicles: readonly WorldPerson[], size: number) => {
    const room = creatureRoom()
    const agreed = room && takeCreatureEvent(plan, 0, 0, now)
    if (agreed && agreed.kind === CREATURE_VISIT && !isBotId(agreed.who)) {
      const clock = stopAt(agreed.start)
      const cap = caps[clock < interval ? 0 : 1]
      if (Math.abs(agreed.end - agreed.start - duration) < .001 && clock % interval + duration <= linger
        && wrapDistance(cap.x, cap.z, agreed.x / 4, agreed.z / 4, size) <= VISIT_FAR + .2) visit = agreed
    }
    if (visit && now < visit.end) return visit
    visit = undefined
    const start = now + CREATURE_EVENT_LEAD
    const clock = stopAt(start), elapsed = clock % interval
    const cap = caps[clock < interval ? 0 : 1]
    let guest: WorldPerson | undefined, best = VISIT_FAR
    for (const v of vehicles) {
      if (isBotId(v.id) || (room && !room.speaksFor(v.id)) || Math.abs(v.y - cap.y) > 5) continue
      if (Math.hypot(v.vx ?? 0, v.vy ?? 0, v.vz ?? 0) > .45) continue
      const d = wrapDistance(cap.x, cap.z, v.x, v.z, size)
      if (d < Math.max(VISIT_NEAR, (v.hull ?? 1.5) + 2)) continue
      if (d < best || (d === best && guest && v.id < guest.id)) { guest = v; best = d }
    }
    if (!guest) { parked = undefined; return }
    if (!parked || parked.id !== guest.id || now < parked.since ||
      wrapDistance(parked.x, parked.z, guest.x, guest.z, size) > .55) {
      parked = { id: guest.id, x: guest.x, z: guest.z, since: now, greeted: false }
      return
    }
    // Let the hands settle first and leave time for a final stroke.
    if (parked.greeted || now - parked.since < 2 || elapsed < 3 || elapsed + duration > linger - 3) return
    if (previous?.who === guest.id && now < previous.end + CREATURE_REVISIT_COOLDOWN) return
    const proposal: CreatureEvent = {
      plan, group: 0, member: 0, kind: CREATURE_VISIT, who: guest.id, start, end: start + duration,
      x: toQuarters(wrapCoord(guest.x, size)), z: toQuarters(wrapCoord(guest.z, size)),
    }
    previous = proposal
    parked.greeted = true
    if (room) room.send(proposal)
    else visit = proposal
    return visit
  }
}
