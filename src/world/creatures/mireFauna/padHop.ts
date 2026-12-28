import {
  CREATURE_ASIDE, CREATURE_EVENT_LEAD, CREATURE_PLANS, creatureKey, toQuarters, type CreatureEvent,
} from '../../../../shared/creatureEvents'
import { wrapCoord, wrapDistance } from '../../../../shared/wrap'
import { worldVehicles } from '../../people'
import { creatureRoom, creatureRoomEpoch, currentCreatureEvent } from '../events'

const plan = CREATURE_PLANS.mirePadFrogs
const TURN = 1.25

/** A driver can press one lip down locally. Only the room can bring the next
 * hop forward. The usual round catches up while the frog rests across the gap. */
export function padHop(member: number) {
  const key = creatureKey({ plan, group: 0, member })
  let local: CreatureEvent | undefined, retry = -Infinity, epoch = creatureRoomEpoch

  function clock(now: number, t: number) {
    if (epoch !== creatureRoomEpoch) {
      epoch = creatureRoomEpoch
      local = undefined
      retry = -Infinity
    }
    const step = creatureRoom() ? currentCreatureEvent(key,now) : local
    if (!step || step.kind !== CREATURE_ASIDE || now < step.start || now >= step.end) return t

    // The normal launches are at 3 and 13 seconds. Turn in place first,
    // then play the original crouch, push and landing at their usual speed.
    const age = now-step.start
    const startPhase = (t-age+20)%20
    const back = startPhase>=3 && startPhase<13
    const turn = back ? 9 : 18
    const face = t<3 ? t+20 : t
    if (age<TURN) return Math.max(face,turn+2*age/TURN)%20
    return ((back ? 12.5 : 22.5)+Math.min(1.5,age-TURN))%20
  }

  function dip(now: number, t: number, x: number, z: number, size: number) {
    // Already moving or about to go anyway. Leave room to settle at
    // both ends, including the half second for the room to answer.
    const since = (t-3+10)%10
    if (since<1 || 10-since<=CREATURE_EVENT_LEAD+TURN+.5 || now<retry) return
    const room = creatureRoom()
    if (room ? currentCreatureEvent(key,now) : local && now<local.end) return
    for (const car of worldVehicles()) {
      if (room && !room.speaksFor(car.id)) continue
      if (wrapDistance(x,z,car.x,car.z,size) > 5+(car.radius ?? 0)) continue
      const start = now+CREATURE_EVENT_LEAD
      const step: CreatureEvent = {
        plan, group:0, member, kind:CREATURE_ASIDE, start, end:now+11-since,
        who:car.id, x:toQuarters(wrapCoord(x,size)), z:toQuarters(wrapCoord(z,size)),
      }
      retry = start+1
      if (room) room.send(step)
      else local = step
      return
    }
  }
  return {clock,dip}
}
