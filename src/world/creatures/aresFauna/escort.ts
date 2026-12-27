/** One driver for the flock. All screens, even a late arrival, fly the same
 * course on the room clock. A turn by the real car is handled by altitude. */
import { CREATURE_ASIDE, CREATURE_EVENT_LEAD, CREATURE_PLANS, ESCORT_SECONDS, creatureKey, toQuarters, type CreatureEvent } from '../../../../shared/creatureEvents'
import { isBotId } from '../../../../shared/protocol'
import { nearestImage, wrapCoord } from '../../../../shared/wrap'
import { creatureKept, creatureRoom, creatureRoomEpoch, currentCreatureEvent } from '../events'
import type { AresPlan } from './plan'
import { escortArc } from './pose'
import type { Driver, Escort } from './traffic'

const key = CREATURE_PLANS.aresFauna
const slot = creatureKey({ plan: key, group: 0, member: 0 })
interface Track extends Driver { speed: number; seen: number; steady: number }

export function flockEscort(plan: AresPlan, size: number) {
  let ride: Escort | undefined, retry = -Infinity, shared = false, epoch = -1
  let record: CreatureEvent | undefined

  function agreed(e: CreatureEvent) {
    if (e.kind !== CREATURE_ASIDE || !e.course || isBotId(e.who)) return
    return escortArc(plan, e.start, e.who, {
      x: nearestImage(e.x / 4, plan.site.x, size), z: nearestImage(e.z / 4, plan.site.z, size),
      vx: e.course[0] / 100, vz: e.course[1] / 100,
    })
  }

  // Search and the map need the current arc even before the models exist.
  // Read its record without taking it away from a later family rebuild.
  function current(now: number) {
    const room = creatureRoom()
    if (shared !== !!room || epoch !== creatureRoomEpoch) {
      ride = record = undefined; shared = !!room; epoch = creatureRoomEpoch; retry = -Infinity
    }
    const event = room && currentCreatureEvent(slot, now)
    if (event !== record) {
      record = event
      if (event) ride = agreed(event)
      else if (ride && now < ride.start + ESCORT_SECONDS) ride = undefined
    }
    if (ride && now >= ride.start + ESCORT_SECONDS) {
      retry = ride.start + ESCORT_SECONDS + 25
      ride = undefined
    }
    return ride && now >= ride.start ? ride : undefined
  }

  function update(now: number, seconds: number, drivers: Map<number, Track>, flock: readonly { state: DriverPosition }[], day: boolean) {
    const live = current(now)
    if (ride || !day || now < retry) return live
    const room = creatureRoom()
    let guest: Track | undefined, who = Infinity, best = 50 ** 2
    const start = room ? now + CREATURE_EVENT_LEAD : now
    for (const [id, v] of drivers) {
      if (v.seen !== seconds || isBotId(id) || !(v.speed > 1 && v.speed < 45)) continue
      if (room && v.speed > 10 && v.steady < .5) continue
      if (room && creatureKept(key, 0, 0, id, now, start) === undefined) continue
      for (const { state: s } of flock) {
        const d = (s.x - v.x) ** 2 + (s.z - v.z) ** 2
        if (d < best || (d === best && id < who)) { guest = v; who = id; best = d }
      }
    }
    if (!guest || (room && !room.speaksFor(who))) return
    const { x, z, vx, vz } = guest
    const proposal: CreatureEvent = {
      plan: key, group: 0, member: 0, who, kind: CREATURE_ASIDE, start, end: start + ESCORT_SECONDS,
      x: toQuarters(wrapCoord(x + (start - now) * vx, size)), z: toQuarters(wrapCoord(z + (start - now) * vz, size)),
      course: [Math.round(vx * 100), Math.round(vz * 100)],
    }
    const arc = room ? agreed(proposal) : escortArc(plan, start, who, { x, z, vx, vz })
    if (!arc) { retry = now + .25; return }
    if (!room) return ride = arc
    room.send(proposal)
    retry = start + 2
  }
  return { current, update }
}

interface DriverPosition { x: number; z: number }
