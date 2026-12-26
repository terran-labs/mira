import type { Vector3 } from 'three/webgpu'
import {
  CREATURE_EVENT_LEAD, CREATURE_PLANS, CREATURE_TRIP_LIMITS, CREATURE_VISIT, VISIT_STILL_SPEED, toQuarters, type CreatureEvent,
} from '../../../../shared/creatureEvents'
import { isBotId } from '../../../../shared/protocol'
import { wrapCoord, wrapDistance } from '../../../../shared/wrap'
import type { WorldPerson } from '../../people'
import { creatureRoom, takeCreatureEvent } from '../events'
import { WATCH_END, WATCH_START, WHALE_NOTICE } from './whaleWatch'

/** Each adult keeps one visitor. The room settles simultaneous arrivals
 * and sends the same choice to newcomers. Store ids, never vehicle objects,
 * because the world reuses those objects when a visitor leaves. */
export class WhaleVisitor {
  private chosen?: number
  private agreed?: CreatureEvent
  private retry = -Infinity

  constructor(private readonly member: number) {}

  pick(vehicles: readonly WorldPerson[], position: Vector3, size: number, sea: number,
    now: number, clock: number, night: boolean): WorldPerson | undefined {
    if (this.member >= 2) return
    const room = creatureRoom(), plan = CREATURE_PLANS.tropicWhales
    if (room) {
      const event = takeCreatureEvent(plan, 0, this.member, now)
      if (event?.kind === CREATURE_VISIT) this.agreed = event
    } else this.agreed = undefined
    if (night && (clock < WATCH_START || clock >= WATCH_END)) {
      this.chosen = undefined
      return
    }
    const live = this.agreed && now < this.agreed.end ? this.agreed : undefined
    if (live && now < live.start) return
    const holder = room ? live?.who : this.chosen
    let pick: WorldPerson | undefined
    for (const v of vehicles) {
      if (isBotId(v.id)) continue
      const d = Math.hypot(wrapDistance(position.x, position.z, v.x, v.z, size), v.y - sea)
      if (d >= WHALE_NOTICE) continue
      if (v.id === holder) return v
      if (Math.hypot(v.vx ?? 0, v.vz ?? 0) > VISIT_STILL_SPEED) continue
      if (!pick || v.id < pick.id) pick = v
    }
    if (!room) {
      this.chosen = pick?.id
      return pick
    }
    // Do not play a proposal until the room echoes it, even on the sender.
    if (!pick || live || now < this.retry || !room.speaksFor(pick.id)) return
    const start = now + CREATURE_EVENT_LEAD
    const limits = CREATURE_TRIP_LIMITS[CREATURE_VISIT]
    const end = night ? now + WATCH_END - clock : start + limits.most
    if (end - start < limits.least) return
    room.send({ plan, group: 0, member: this.member, kind: CREATURE_VISIT, start, end,
      x: toQuarters(wrapCoord(pick.x, size)), z: toQuarters(wrapCoord(pick.z, size)), who: pick.id })
    this.retry = start + 2
    return
  }
}
