import { CREATURE_EVENT_LEAD, CREATURE_PLANS, CREATURE_VISIT, toQuarters, type CreatureEvent } from '../../../../shared/creatureEvents'
import { isBotId } from '../../../../shared/protocol'
import { wrapCoord, wrapDelta, wrapDistance } from '../../../../shared/wrap'
import type { WorldPerson } from '../../people'
import { creatureRoom, takeCreatureEvent } from '../events'
import { comes, flight, hoverHeight, lingers, lookFrom, type Look } from './flight'
import { crownsAround, openAround, type Shore } from './shore'

const plan = CREATURE_PLANS.tropicTerns
/** A visitor has stood this long, seconds, and the terns have not looked at anybody for so long. */
export const waits = 3, rests = 240
/** From further off than this the terns do not come, metres. */
const notice = 85
/** No tern climbs or sinks faster than this on its way, metres a second. Steeper, it would come down on its nose. */
export const steep = 6

/** White terns come and hover before a person's face to look at them. The driver who stopped asks for it, the room
 * agrees it, and every client plays the same flight. */
export function createLooks(size: number, heightAt: (x: number, z: number) => number) {
  let look: Look | undefined, of: Shore | undefined
  let parked: { id: number; x: number; z: number; since: number; tried: number } | undefined
  // When this client last knew the terns to look at somebody, and when it last asked.
  let last = -Infinity, asked = -Infinity
  const probe = flight()

  /** The highest ground within a wingspan or two of the place, or the sea. */
  function ground(shore: Shore, x: number, z: number) {
    let top = Math.max(shore.sea, heightAt(x, z))
    for (let i = 0; i < 8; i++) top = Math.max(top, heightAt(x + 3 * Math.cos(i * Math.PI / 4), z + 3 * Math.sin(i * Math.PI / 4)))
    return top
  }
  function build(shore: Shore, e: CreatureEvent, guest: WorldPerson) {
    const x = e.x / 4, z = e.z / 4
    return lookFrom(shore, { ...e, x, z }, guest, ground(shore, x, z), size, crownsAround(shore))
  }
  /** Room for the wings all the way down and home: clear of trees and slopes, not across the car, at a tern's speed. */
  function free(shore: Shore, trip: Look, guest: WorldPerson) {
    const open = openAround(shore)
    for (const bird of trip.birds) for (let t = trip.start; t < trip.end; t += .4) {
      const p = trip.at(bird, t, probe), x = shore.sky.x + p.x, z = shore.sky.z + p.z, y = shore.sky.y + p.y
      const speed = Math.hypot(p.vx, p.vz), under = Math.max(shore.sea, heightAt(x, z))
      if (speed > 14 || Math.abs(p.vy) > steep || (speed < .8 && t < trip.start + (trip.end - trip.start - lingers) / 2 - .2)) return false
      if (y < under + 2.6 || (open && !open(x, z, 1, y))) return false
      if (Math.hypot(wrapDelta(x, guest.x, size), y - guest.y, wrapDelta(z, guest.z, size)) < 2.8) return false
    }
    return true
  }

  function ask(now: number, shore: Shore, people: readonly WorldPerson[], day: boolean, room: ReturnType<typeof creatureRoom>) {
    const guest = people.find(p => !isBotId(p.id) && (!room || room.speaksFor(p.id)) && Number.isFinite(p.heading)
      && Math.hypot(p.vx ?? 0, p.vy ?? 0, p.vz ?? 0) < 1
      && wrapDistance(shore.sky.x, shore.sky.z, p.x, p.z, size) < notice
      && Math.abs(p.y - Math.max(shore.sea, heightAt(p.x, p.z))) < 4)
    if (!guest || !day) { parked = undefined; return }
    if (!parked || parked.id !== guest.id || now < parked.since || wrapDistance(parked.x, parked.z, guest.x, guest.z, size) > 2) {
      parked = { id: guest.id, x: guest.x, z: guest.z, since: now, tried: 0 }
      return
    }
    if (now - parked.since < waits || now < last + rests || now < asked + 30 || parked.tried >= 6) return
    // One try a frame: either side of the car, first the flock's, and each time in less of a hurry. A little ahead
    // of the car and well to the side, the bird shows its face to the driver and leaves the way ahead open.
    const n = parked.tried++, h = guest.heading!, fx = -Math.sin(h), fz = -Math.cos(h)
    const dx = wrapDelta(guest.x, shore.sky.x, size), dz = wrapDelta(guest.z, shore.sky.z, size)
    const side = (dz * fx - dx * fz < 0 ? -1 : 1) * (n % 2 ? -1 : 1)
    const aside = side * Math.min(5, Math.max(2.5, (guest.hull ?? 2.1) + .4))
    const x = toQuarters(wrapCoord(guest.x + 1.5 * fx - aside * fz, size)), z = toQuarters(wrapCoord(guest.z + 1.5 * fz + aside * fx, size))
    const far = wrapDistance(shore.sky.x, shore.sky.z, x / 4, z / 4, size)
    const travel = Math.min(comes[1], Math.max(comes[0], Math.round(2 * far / 6) / 2) * [1, 1.3, 1.6][n >> 1])
    const start = Math.ceil(now * 2) / 2 + CREATURE_EVENT_LEAD
    const e: CreatureEvent = { plan, group: 0, member: 0, kind: CREATURE_VISIT, start, end: start + 2 * travel + lingers, x, z, who: guest.id }
    const trip = build(shore, e, guest)
    if (!trip || !free(shore, trip, guest)) return
    asked = now
    parked.tried = 0
    if (room) room.send(e)
    else { look = trip; last = start }
  }

  /** The look going on at room time `now`, if any. `unseen`: nobody is watching, so one may be joined halfway. */
  return (now: number, shore: Shore, people: readonly WorldPerson[], day: boolean, unseen: boolean): Look | undefined => {
    if (of !== shore) { of = shore; look = parked = undefined }
    const room = creatureRoom(), e = room && takeCreatureEvent(plan, 0, 0, now)
    if (e && e.kind === CREATURE_VISIT && !isBotId(e.who)) {
      last = Math.max(last, e.start)
      const guest = people.find(p => p.id === e.who), busy = look && now < look.end
      if (guest && (unseen || (!busy && now - e.start < 1))) look = build(shore, e, guest)
    }
    if (look && now >= look.end) look = undefined
    if (!look && !unseen) ask(now, shore, people, day, room)
    return look && now >= look.start ? look : undefined
  }
}
