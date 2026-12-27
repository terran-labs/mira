import {
  CREATURE_ASIDE, CREATURE_EVENT_LEAD, CREATURE_PLANS, DUNE_SECONDS,
  creatureKey, toQuarters, type CreatureEvent,
} from '../../../shared/creatureEvents'
import { wrapDelta } from '../../../shared/wrap'
import { creatureRoom, creatureRoomEpoch, currentCreatureEvent } from '../creatures/events'
import type { WorldPerson } from '../people'
import type { Face } from './face'
import { singingDunes, slipSpeed } from './params'
import { songAt, type Song } from './mode'

const plan=CREATURE_PLANS.singingDunes
const key=creatureKey({plan,group:0,member:0})
type Print={x:number;z:number;t:number;wheel:number}

/** Compare actual prints on the sand. A lookup or a camera sweep cannot
 * start a note. Never play an unconfirmed proposal in a connected room. */
export function duneTrack(face:Face,size:number,ground:(x:number,z:number)=>number) {
  const prints=new Map<number,Print>()
  let epoch=-1, last=-Infinity, retry=-Infinity
  let record:CreatureEvent|undefined, song:Song|undefined
  function update(t:number,vehicles:readonly WorldPerson[]) {
    const room=creatureRoom()
    if (epoch!==creatureRoomEpoch || t<last) {
      epoch=creatureRoomEpoch
      record=song=undefined
      prints.clear()
      retry=-Infinity
    }
    last=t
    if (!singingDunes.value) { prints.clear(); record=song=undefined; return }
    const live=room ? currentCreatureEvent(key,t) : record && t<record.end ? record : undefined
    if (record!==live) {
      record=live
      song=live && songAt(face,live,size)
      prints.clear()
    }
    if (record) return t>=record.start ? song : undefined
    if (t<retry) return
    for (const [id,p] of prints) if (t-p.t>.35) prints.delete(id)
    for (const v of vehicles) {
      if (room && !room.speaksFor(v.id)) continue
      if (!(Math.abs(wrapDelta(face.x,v.x,size))<16 && Math.abs(wrapDelta(face.z,v.z,size))<16 && Number.isFinite(v.x+v.z+v.y))) {
        prints.delete(v.id)
        continue
      }
      const was=prints.get(v.id)
      // Follow the same tyre. Changing from left to right over a bump must
      // never turn a stationary chassis into a fast track across the crest.
      const wheels=v.wheelEffects, count=wheels?.length ?? 0
      const preferred=was && was.wheel>=0 && was.wheel<count ? was.wheel : 0
      let wheel=-1,x=0,z=0
      for (let i=0;i<(count || 1);i++) {
        const index=count ? (preferred+i)%count : 0
        const tyre=wheels?.[index]
        if (tyre && !tyre.grounded) continue
        const p=tyre ? tyre.point : v
        x=wrapDelta(face.x,p.x,size); z=wrapDelta(face.z,p.z,size)
        if (Math.abs(x*face.dx+z*face.dz)>6.5 || Math.abs(z*face.dx-x*face.dz)>4.5) continue
        const gap=p.y-ground(p.x,p.z)
        if (!Number.isFinite(p.x+p.z+gap)) continue
        if (tyre ? Math.abs(gap)>.24 : gap<-.12 || gap>Math.max(1.15,Math.min(3,(v.beam || v.radius || 1)*.86))) continue
        wheel=index
        break
      }
      if (wheel<0) { prints.delete(v.id); continue }
      if (!was) { prints.set(v.id,{x,z,t,wheel}); continue }
      if (was.wheel!==wheel) { was.x=x; was.z=z; was.t=t; was.wheel=wheel; continue }
      const dt=t-was.t
      if (dt<.085) continue
      const dx=x-was.x,dz=z-was.z,d=Math.hypot(dx,dz)
      was.x=x; was.z=z; was.t=t
      const speed=d/dt
      if (!(d>=.41 && d<=7.99 && speed>=slipSpeed.value && speed<82)) continue
      const along=(dx*face.dx+dz*face.dz)/d
      if (along<-.15) continue
      const wx=face.x+x,wz=face.z+z
      const grade=(ground(wx-dx,wz-dz)-ground(wx,wz))/d
      if (grade<-.12) continue
      const power=Math.min(1,.32+(speed-slipSpeed.value)/17+.22*Math.max(0,grade))
      const mode=power<.54 ? 0 : power<.94 ? 1 : 2
      const start=Math.ceil((t+(room ? CREATURE_EVENT_LEAD : 0))*60)/60
      const e:CreatureEvent={
        plan,group:0,member:0,kind:CREATURE_ASIDE,who:v.id,start,end:start+DUNE_SECONDS,
        x:toQuarters(wx),z:toQuarters(wz),
        dune:[Math.round(dx*100),Math.round(dz*100),mode,Math.round(power*255)],
      }
      prints.clear()
      if (room) { retry=start+1; room.send(e) }
      else { record=e; song=songAt(face,e,size) }
      return
    }
  }
  return update
}
