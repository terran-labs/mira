import { CREATURE_ASIDE, CREATURE_EVENT_LEAD, CREATURE_PLANS, creatureKey, toQuarters } from '../../../../../shared/creatureEvents'
import { isBotId } from '../../../../../shared/protocol'
import type { WorldPerson } from '../../../people'
import { creatureRoom, creatureRoomEpoch, currentCreatureEvent } from '../../events'
import { period } from './games'
import type { Point } from './grove'
import { world, type Site } from './habitat'
import { angleDiff, clamp, ease, type Move } from './motion'
import type { leafOuting } from './surf'
import { clearance, footprints, keepClear, stride, type Hull } from './traffic'

type Run=NonNullable<ReturnType<typeof leafOuting>>
type Trip=NonNullable<ReturnType<Run['sample']>>
const plan=CREATURE_PLANS.lizardSurf

/** Test the blade and tail along the carve, including the place the
 * board goes down and its last centimetre at the foot. For a crossing
 * car compare arrival times, allowing for the room echo and the stop. */
function across(run:Run,car:WorldPerson,h:Hull,t:number) {
  const radius=Math.hypot(h.beam,h.length)
  const speed=Math.hypot(h.du,h.dv)
  const range=28+radius+speed*2.3+Math.hypot(run.lip.u-run.foot.u,run.lip.v-run.foot.v)
  if ((h.u-run.foot.u)**2+(h.v-run.foot.v)**2>range*range) return false
  const pad=1.27+Math.min(.9,.08*speed)
  for (const p of run.sweep) {
    const until=run.launch+p.time-t
    if (until<-.15 || (speed>.14 && t>=run.launch && until>2.3)) continue
    const lead=Math.min(2.3,Math.max(0,until))
    const dy=car.y+(car.vy??0)*lead-p.y
    if (Math.abs(dy)>7) continue
    const u=p.u-h.du*lead,v=p.v-h.dv*lead
    if ((u-h.u)**2+(v-h.v)**2>(28+radius)**2) continue
    // Include a step off the side, half a sample interval and the
    // distance a moving bumper covers between two samples.
    if (clearance(h,u,v)<pad || (t<=run.launch && clearance(h,p.u,p.v)<pad)) return true
  }
  return false
}

/** The two records serve different purposes. Every driver whose game sees
 * a clear lane proposes the start once, and the room keeps the first. To
 * leave it to one of them would end all rides while that one's tab is
 * hidden (#2131). A vehicle blocking the lane can veto it independently,
 * even after launch. Only its driver (the host for a bot) speaks for it.
 * A missed start always leaves the leaf up. */
export function rideTraffic(site:Site,run:Run,size:number,height:(m:Move)=>number,together:readonly Run[]=[run]) {
  const firstDown=together.reduce((a,b)=>a.lay<=b.lay ? a : b)
  // Keep the existing decisions until their last marks have faded.
  // Even a second descent shares the first clearance's forty seconds.
  const until=Math.min(firstDown.lay+39.95,Math.max(...together.map(r=>r.stop+r.repeat+20)))
  const startKey=creatureKey({plan,group:0,member:firstDown.id})
  const stopKey=creatureKey({plan,group:1,member:run.id})
  const {lay,launch,stop,repeat,home}=run
  let epoch=-1, outing=-Infinity, last=-Infinity
  let permission=false, reported=false, brake=Infinity
  function signal(t:number,cycle:number,cars:readonly WorldPerson[],paused=false,offset=0,starting=false) {
    if (epoch!==creatureRoomEpoch || cycle!==outing || t<last) {
      epoch=creatureRoomEpoch
      outing=cycle
      permission=reported=false
      brake=Infinity
      last=-Infinity
    }
    if (t>=home && last<run.release+2 && !paused) {
      const at=run.plant
      const beside=footprints(site,cars,size,{u:at.u,v:at.v,y:height(at)})
      const landing={...at}
      // Stand the leaf at the same end of the bumper that the carrier
      // walked around. The closest free edge can be on the far side.
      const room=run.fan.length*.5+.43
      for (const car of beside) {
        const gap=clearance(car,at.u,at.v)
        if (gap<room+.5) walkRound(run,landing,car,room,ease((room+.5-gap)/.5))
      }
      keepClear(landing,beside,room)
      run.putBeside(landing)
    }
    const first=last<lay-1.6
    const active=!paused && t!==last
    last=t
    if (t<lay-1.6 || t>=until) return Infinity
    // Decisions on the wire always use room seconds, even when the
    // first visitor chose a different phase for this family's day.
    const room=creatureRoom(), base=cycle*period-offset, now=base+t
    const clear=room && currentCreatureEvent(startKey,now)?.start===base+firstDown.lay
    const halt=room && currentCreatureEvent(stopKey,now)
    if (halt && halt.start>=base+lay && halt.start<base+stop+repeat) {
      return !clear || halt.start===base+lay ? lay : halt.start-base
    }
    const shift=repeat && t>=stop ? repeat : 0
    const local=t-shift
    // A visit opening a new room can join the longer set-down less
    // than a second after it starts. It must still win the usual vote
    // before launch. Never restart a ride in an occupied room.
    const opening=starting && first && t<lay+1 && t<=launch-3
    if (t<home && active && !reported && local>=lay-1.6 && local<stop && (!room || clear || t<lay || opening)) {
      const lane=footprints(site,cars,size,'sweep')
      let blocked=false
      for (const h of lane) {
        const car=cars.find(c=>c.id===h.id)!
        if (!across(run,car,h,local)) continue
        blocked=true
        if (!room) {
          brake=first || local<=lay ? lay+shift : t
          reported=true
          break
        }
        if (room.speaksFor(car.id) && local+CREATURE_EVENT_LEAD<stop) {
          reported=true
          room.send({plan,group:1,member:run.id,kind:CREATURE_ASIDE,who:car.id,
            start:base+Math.max(lay+shift,t+CREATURE_EVENT_LEAD),end:base+until,
            x:toQuarters(car.x),z:toQuarters(car.z)})
          break
        }
      }
      if (room && run===firstDown && !blocked && !permission && !clear && (t<=lay-CREATURE_EVENT_LEAD || opening)) {
        const driver=cars.find(c=>c.id>0 && !isBotId(c.id) && room.speaksFor(c.id))
        if (driver) {
          for (const other of together) {
            if (other!==run && lane.some(h=>across(other,cars.find(c=>c.id===h.id)!,h,t))) return lay
          }
          permission=true
          room.send({plan,group:0,member:run.id,kind:CREATURE_ASIDE,who:driver.id,
            start:base+lay,end:base+until,x:toQuarters(driver.x),z:toQuarters(driver.z)})
        }
      }
    }
    if (!room) return brake
    return clear ? Infinity : lay
  }
  function walk(trip:Trip,cars:readonly WorldPerson[],previous:Move|undefined,dt:number,interrupt:number,t:number) {
    const m=trip.move
    const hulls=footprints(site,cars,size,{u:m.u,v:m.v,y:height(m)})
    // Make room for the leaf before the paws close on it. At the
    // lift it is beside the body, only later centred over the crest.
    const reach=run.fan.length*.5+.25+.18*(1-trip.handling.hold)*(1-trip.handling.ride)
    const margin=.68+(reach-.68)*ease((t-run.pick+1.5)/1.5)*ease((run.release+3.5-t)/1.5)
    if (trip.handling.hold>0) {
      for (const car of hulls) {
        walkRound(run,m,car,margin,ease(trip.handling.hold))
        if ((interrupt<=lay && t>=lay && t<launch+1.4) ||
            (repeat>0 && interrupt===lay+repeat && t>=lay+repeat && t<launch+repeat+1.4)) {
          m.look=Math.max(-.7,Math.min(.7,angleDiff(Math.atan2(car.v-m.v,car.u-m.u)-m.heading)))
        }
      }
    }
    keepClear(m,hulls,margin)
    if (previous && dt>=0 && dt<.2) stride(m,previous,dt,hulls,height,margin)
    return hulls
  }
  return {signal,walk,until}
}

/** Bend both walks around the same end of a parked vehicle. Choose
 * the side from its position relative to the route, never from which
 * direction the rider happens to be walking this frame. */
function walkRound(run:Run,m:Move,h:Hull,margin:number,amount:number) {
  const radius=Math.hypot(h.beam,h.length)+margin+.16
  if (Math.hypot(m.u-h.u,m.v-h.v)>radius*2.5) return
  function projection(a:Point,b:Point) {
    const x=b.u-a.u,z=b.v-a.v
    const f=clamp(((h.u-a.u)*x+(h.v-a.v)*z)/(x*x+z*z))
    const u=a.u+f*x-h.u,v=a.v+f*z-h.v
    return {u,v,d:Math.hypot(u,v),x,z}
  }
  const low=projection(run.plant,run.base),high=projection(run.base,run.lip)
  const edge=low.d<high.d ? low : high
  const bend=high.d<radius && low.d<radius
  let x=edge.u,z=edge.v
  if (bend) {
    // At the foot both legs of the walk must clear the same corner.
    const a=Math.hypot(low.x,low.z),b=Math.hypot(high.x,high.z)
    x=low.x/a-high.x/b
    z=low.z/a-high.z/b
    if ((run.base.u-h.u)*x+(run.base.v-h.v)*z<0) {x=-x;z=-z}
  }
  if (Math.hypot(x,z)<.01) { x=-edge.z;z=edge.x }
  const len=Math.hypot(x,z)
  x/=len;z/=len
  const du=m.u-h.u,dv=m.v-h.v
  const side=du*x+dv*z,along=Math.abs(du*z-dv*x)
  const push=Math.max(0,radius-side)*ease((radius*2-along)/radius)*ease((side+radius*1.8)/radius)
  m.u+=push*x*amount
  m.v+=push*z*amount
}
