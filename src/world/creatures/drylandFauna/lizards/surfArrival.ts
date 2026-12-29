import { lizardOffset, params } from '../../../../../shared/params'
import { hostControls } from '../../../../ui/worldPermissions'
import { worldPeople } from '../../../people'
import { dayNow } from '../../../sky/dayCycle'
import { creatureRoom } from '../../events'
import { period } from './games'
import type { Slide } from './grove'
import { world, type Site } from './habitat'
import type { surfCrew } from './surfCrew'

function occupied() {
  const room=typeof window==='undefined' ? undefined : hostControls()
  return worldPeople().length>1 || (room?.connected && (!room.isHost || !room.canEditWorld))
}

/** A link can be asked for several times, seconds apart, under the
 * cover. Hold the same set-down until the first visible update. Only
 * then publish its phase on the ordinary world settings channel. */
export function surfArrival() {
  let start:number|undefined, asked=false
  return {
    offset:lizardOffset.value,
    starting:false,
    get waiting(){return start!==undefined},
    get byPlant(){return asked && start===undefined && this.guide===undefined},
    guide:undefined as number|undefined,
    ask(crew:ReturnType<typeof surfCrew>) {
      if (asked) return
      asked=true
      if (occupied()) return
      const round=Math.round(dayNow()/period)
      // The first question comes before the link sets local daylight.
      const first=crew.at(round,true).find(r=>r.run.id>=2)
      if (!first) return
      this.guide=first.run.id
      // In a connected room leave a full three seconds for clearance.
      // On the longer set-down this is just after the carrier stops.
      start=round*period+first.run.launch-(creatureRoom() ? 3.35 : 2.35)
    },
    time(t:number,visible=false) {
      this.starting=false
      if (start!==undefined) {
        if (occupied()) {
          start=this.guide=undefined
        } else if (visible) {
          params.set(lizardOffset.def.id,start-t)
          this.starting=true
          start=undefined
        }
      }
      this.offset=start===undefined ? lizardOffset.value : start-dayNow()
      return t+this.offset
    },
  }
}

// Another driver's room keeps playing. Watch the walk from the paddle
// stand towards the crest instead of looking for a rider back at home.
export function plantView(site:Site,slide:Slide,ground:(x:number,z:number)=>number) {
  if (!site.approach) return
  const a=slide.harvest[0],b=slide.harvest[1]
  const mid=world(site,(a.u+b.u)/2,(a.v+b.v)/2)
  const foot=world(site,slide.foot.u,slide.foot.v)
  const d=Math.hypot(foot.x-mid.x,foot.z-mid.z)
  const dx=(foot.x-mid.x)/d,dz=(foot.z-mid.z)/d
  const x=mid.x-2*dx,z=mid.z-2*dz
  const aim={...foot,y:ground(foot.x,foot.z)+.7}
  return {entry:site.approach,eye:{x,z,y:ground(x,z)+2.45},aim,subjects:[aim]}
}
