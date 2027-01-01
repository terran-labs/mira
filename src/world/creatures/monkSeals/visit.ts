import { CREATURE_EVENT_LEAD, CREATURE_PLANS, CREATURE_REVISIT_COOLDOWN, CREATURE_VISIT, creatureKey, toQuarters } from '../../../../shared/creatureEvents'
import { isBotId } from '../../../../shared/protocol'
import type { WorldPerson } from '../../people'
import { sunWhere } from '../../sky/sunWhere'
import { creatureKept, creatureRoom, creatureRoomEpoch, currentCreatureEvent } from '../events'
import { local, point, type Beach } from './beach'

export interface Visit { start: number; u: number; v: number; turn: number; carU: number; carV: number }
export const elder = { u:-4, v:1 }
const plan = CREATURE_PLANS.monkSeals
const key = creatureKey({ plan, group:0, member:0 })
const duration = 42

/** The message names the stationary car, not a moving chase target.
 * Try the shady side first, but never go through the hull to get there. */
export function restingPlace(b: Beach, x: number, z: number, start: number, ground: (x:number,z:number)=>number) {
  const car = local(b,x,z)
  const u = car.u-elder.u, v = car.v-elder.v, d = Math.hypot(u,v)
  if (d < 5 || d > 14) return
  const sun = sunWhere(x,z,b.size,start)
  const lightU = sun ? sun.x*b.ux + sun.z*b.uz : 0, lightV = sun ? sun.z*b.ux - sun.x*b.uz : 0
  let best: Visit | undefined, score = -Infinity
  for (const angle of [0,.39,-.39,.77,-.77,1.08,-1.08]) {
    if (d*Math.cos(angle) < 4.1) continue
    const turn = Math.atan2(v,u)+angle
    const du = Math.cos(turn), dv = Math.sin(turn)
    const end = {u: car.u-4.1*du,v: car.v-4.1*dv,turn,start,carU:car.u,carV:car.v}
    const value = lightU*du + lightV*dv - .17*Math.abs(angle)
    if (value<=score || end.v<0 || end.u>1.9 || (end.u> -3 && end.v<5)) continue
    let safe = true
    for (let j=1;j<=14;j++) {
      const along = elder.u+(end.u-elder.u)*j/14, inland = elder.v+(end.v-elder.v)*j/14
      const p = point(b,along,inland)
      if ((along> -3 && inland<4) || ground(p.x,p.z)<b.sea+.25 || !b.clear(p.x,p.z,1.58)) {
        safe = false
        break
      }
    }
    if (safe) { best = end; score = value }
  }
  return best
}

/** A coasting vehicle has let go of the throttle but hasn't parked yet. */
export function parked(car: WorldPerson) {
  return !car.driving && Math.hypot(car.vx??0,car.vz??0)<=.3
}

export function greeter(b: Beach, ground:(x:number,z:number)=>number) {
  let trip: Visit | undefined, retry = -Infinity, epoch = creatureRoomEpoch
  return (now: number, cars: readonly WorldPerson[]) => {
    if (epoch !== creatureRoomEpoch) {
      trip = undefined
      retry = -Infinity
      epoch = creatureRoomEpoch
    }
    const room = creatureRoom()
    const e = room && currentCreatureEvent(key,now)
    if (e?.kind === CREATURE_VISIT) {
      if (trip?.start !== e.start) trip = restingPlace(b,e.x/4,e.z/4,e.start,ground)
      return trip
    }
    if (trip && now < trip.start+duration) return trip
    trip = undefined
    if (now<retry || !cars.length) return
    retry = now + .5
    let who = Infinity, x = 0, z = 0
    const start = now+CREATURE_EVENT_LEAD
    for (const car of cars) {
      if (car.id >= who || isBotId(car.id) || !parked(car) ||
        Math.abs(car.y-ground(car.x,car.z))>2.7 || (car.hull ?? 2)>3) continue
      const p = local(b,car.x,car.z)
      const q = point(b,p.u,p.v)
      const tx = toQuarters(q.x), tz = toQuarters(q.z)
      const stop = restingPlace(b,tx/4,tz/4,start,ground)
      if (!stop) continue
      who = car.id
      x = tx
      z = tz
      if (!room) trip = stop
    }
    if (!Number.isFinite(who)) return
    if (!room) {
      retry = start+duration+CREATURE_REVISIT_COOLDOWN
      return trip
    }
    if (room.speaksFor(who) && creatureKept(plan,0,0,who,now,start)!==undefined) {
      room.send({plan,group:0,member:0,kind:CREATURE_VISIT,start,end:start+duration,x,z,who})
      retry = start+2
    }
  }
}
