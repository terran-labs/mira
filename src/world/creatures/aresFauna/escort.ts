/** One driver for the flock. All screens, even a late arrival, fly the same
 * course on the room clock. A turn by the real car is handled by altitude. */
import { CREATURE_ASIDE, CREATURE_EVENT_LEAD, CREATURE_PLANS, ESCORT_SECONDS, toQuarters, type CreatureEvent } from '../../../../shared/creatureEvents'
import { isBotId } from '../../../../shared/protocol'
import { nearestImage, wrapCoord } from '../../../../shared/wrap'
import { creatureKept, creatureRoom, takeCreatureEvent } from '../events'
import type { AresPlan } from './plan'
import { escortArc } from './pose'
import type { Driver, Escort } from './traffic'

const key = CREATURE_PLANS.aresFauna
interface Track extends Driver { speed: number; seen: number; steady: number }

export function flockEscort(plan: AresPlan, size: number) {
  let ride: Escort | undefined, retry = -Infinity, shared = false

  function agreed(e: CreatureEvent) {
    if (e.kind !== CREATURE_ASIDE || !e.course || isBotId(e.who)) return
    return escortArc(plan, e.start, e.who, {
      x: nearestImage(e.x / 4, plan.site.x, size), z: nearestImage(e.z / 4, plan.site.z, size),
      vx: e.course[0] / 100, vz: e.course[1] / 100,
    })
  }

  return function update(now: number, seconds: number, drivers: Map<number, Track>, flock: readonly { state: DriverPosition }[], day: boolean) {
    const room = creatureRoom()
    if (shared !== !!room) { ride = undefined; shared = !!room; retry = -Infinity }
    const event = room && takeCreatureEvent(key, 0, 0, now)
    if (event) ride = agreed(event)
    if (ride) {
      if (now < ride.start) return
      if (now < ride.start + ESCORT_SECONDS) return ride
      retry = ride.start + ESCORT_SECONDS + 25
      ride = undefined
    }
    if (!day || now < retry) return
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
}

interface DriverPosition { x: number; z: number }
