import { CREATURE_EVENT_LEAD, CREATURE_PLANS, CREATURE_REVISIT_COOLDOWN, CREATURE_VISIT,
  creatureKey, toQuarters, type CreatureEvent } from '../../../../../shared/creatureEvents'
import { wrapDelta } from '../../../../../shared/wrap'
import type { WorldPerson } from '../../../people'
import { creatureKept, creatureRoom, creatureRoomEpoch, currentCreatureEvent } from '../../events'
import { COUNT, GAP, shore, station, type Pool } from './pool'

const plan=CREATURE_PLANS.flamingos
const pair=creatureKey({plan,group:0,member:0})
export const VISIT=18, NOTICE=16
export const roundTime=(now:number)=>((now%240)+240)%240

/** The echoed parking place, not the nearest car on this client, picks
 * both neighbours. A visit fits wholly between two displays. */
export function invitations(pool:Pool) {
  let local:CreatureEvent|undefined, ask=-Infinity, epoch=creatureRoomEpoch
  let session=creatureRoom()
  return (now:number,people:readonly WorldPerson[])=>{
    const room=creatureRoom()
    if(session!==room || epoch!==creatureRoomEpoch) {
      local=undefined
      ask=-Infinity
      session=room
      epoch=creatureRoomEpoch
    }
    const e=room ? currentCreatureEvent(pair,now) : local
    if(e && now<e.end && e.kind===CREATURE_VISIT && Math.abs(e.end-e.start-VISIT)<.001) return e
    const when=roundTime(now)
    if(now<ask || when<31 || when>240-VISIT-2) return
    for(let i=0;i<people.length;i++) {
      const p=people[i]
      if((room && !room.speaksFor(p.id)) || Math.abs(p.y-pool.water)>4 ||
          (p.vx??0)**2+(p.vz??0)**2>.09) continue
      const x=wrapDelta(pool.x,p.x,pool.size),z=wrapDelta(pool.z,p.z,pool.size)
      const v=x*pool.hx+z*pool.hz,u=z*pool.hx-x*pool.hz
      if(v<1 || v>NOTICE || Math.abs(u)>station(COUNT-1)+3) continue
      const start=now+(room?CREATURE_EVENT_LEAD:0)
      if(room && creatureKept(plan,0,0,p.id,now,start)===undefined) continue
      const invite={plan,group:0,member:0,kind:CREATURE_VISIT,who:p.id,x:toQuarters(p.x),z:toQuarters(p.z),
        start,end:start+VISIT}
      if(room) {
        ask=now+2
        room.send(invite)
      } else {
        local=invite
        ask=invite.end+CREATURE_REVISIT_COOLDOWN
        return local
      }
      break
    }
  }
}

export function visitor(pool:Pool,event:CreatureEvent) {
  const x=wrapDelta(pool.x,event.x/4,pool.size),z=wrapDelta(pool.z,event.z/4,pool.size)
  const u=z*pool.hx-x*pool.hz,v=x*pool.hx+z*pool.hz
  const left=Math.max(0,Math.min(COUNT-2,Math.floor(u/GAP+(COUNT-1)/2)))
  const reach=Math.max(0,Math.min(2.75,v-shore(pool,u)-3.2))
  return {u,v,left,reach,start:event.start}
}
