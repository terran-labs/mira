import { MathUtils } from 'three/webgpu'
import { wrapDelta, wrapDistance } from '../../../../shared/wrap'
import { isBotId } from '../../../../shared/protocol'
import type { WorldPerson } from '../../people'
import { legDistance } from '../plan'
import type { Crossing, Seat } from './site'
import { END, type Study } from './walk'

export const NOTICE = 17
export const SPAN = 1.91
const REST = 9
const { smoothstep, euclideanModulo } = MathUtils

// Both directions have a quiet interval before the next crossing. The clock
// still advances while all eight tips are down. A parked visitor brings out
// an answer on this beat, including for somebody arriving during the reply.
function bow(t:number, start:number) {
  const a = Math.max(0, Math.min(1,(t-start)/1.56))
  return Math.sin(a*Math.PI)**2
}
export function answer(t:number, i:number) {
  return i===2 ? bow(t,4.45)+bow(t,6.35) : bow(t,1+i*1.7)
}

// A room can open with a vehicle already straddling the entire crossing.
// Reuse the surveyed dry lookout in that case. Pick a free resting place
// before any skin is shown. A vehicle entering later meets the normal shield.
export function openingPlaces(bank:Crossing,height:number,size:number,vehicles:readonly WorldPerson[]) {
  const free=(x:number,z:number,r:number)=>vehicles.every(v=>{
    if(Math.abs(v.y-height)>3)return true
    const dx=wrapDelta(bank.x,v.x,size), dz=wrapDelta(bank.z,v.z,size)
    return Math.hypot(dx*bank.dx+dz*bank.dz-x,dz*bank.dx-dx*bank.dz-z)>r+(v.hull??v.radius??2.6)+.12
  })
  const taken:Seat[]=[]
  const parking={x:0,z:-wrapDistance(bank.x,bank.z,bank.parking.x,bank.parking.z,size),facing:Math.PI/2}
  const ends=[{x:-END,z:0,facing:0},{x:END,z:0,facing:Math.PI}]
  const blocked=bank.seats.slice(1).some(s=>!free(s.x,s.z,s.scale*SPAN))
  const cross=!blocked && ends.some(s=>free(s.x,s.z,SPAN))
  return bank.seats.map((s,i)=>{
    if(!i && cross)return {seat:s,walk:true}
    const options=i ? [s,parking,...ends] : [...ends,parking]
    for (const p of options) {
      if (!free(p.x,p.z,SPAN*s.scale)) continue
      if(taken.some(q=>Math.hypot(q.x-p.x,q.z-p.z)<SPAN*(s.scale+q.scale)))continue
      const seat={...p,scale:s.scale}
      taken.push(seat)
      return {seat,walk:false}
    }
    // Several saved vehicles can fill even the spare places. Leave this
    // one off the bank instead of drawing it through a hull.
    return {seat:s,walk:false,absent:true}
  })
}

export function crossingClock(home:Crossing, height:number, size:number, walk:Study) {
  const straight=walk.member.legs[0], half=walk.duration/2+REST, round=half*2
  const offset=home.tree.yaw*4
  const wrap=(seconds:number)=>euclideanModulo(seconds+offset,round)
  function when(t:number) {
    return Math.max(0,t%half-REST)+(t>=half?walk.duration/2:0)
  }
  function centre(t:number) {
    const out=legDistance(straight,t%half-REST-straight.pre)
    return (t>=half?-1:1)*(out-END)
  }
  function local(v:WorldPerson) {
    const u=wrapDelta(home.x,v.x,size), w=wrapDelta(home.z,v.z,size)
    return {x:u*home.dx+w*home.dz,z:w*home.dx-u*home.dz}
  }
  function gap(x:number,z:number,scale:number,cars:readonly WorldPerson[]) {
    let room=Infinity
    for(const v of cars) {
      if(Math.abs(v.y-height)>3)continue
      const p=local(v)
      room=Math.min(room,Math.hypot(p.x-x,p.z-z)-scale*SPAN-(v.hull??v.radius??2.6))
    }
    return room
  }
  let last=NaN, held=0, calm=0
  const state={time:0,x:0,dips:[0,0,0],beat:0,waiting:false}
  function tick(now:number, vehicles:readonly WorldPerson[], visitors:readonly WorldPerson[]) {
    if(now===last)return state
    const dt=now-last, fresh=!(dt>=0 && dt<1)
    last=now
    const clock=wrap(now), beat=clock%half
    let quiet=0
    for (const person of visitors) {
      if (isBotId(person.id) || Math.abs(person.y-height)>3) continue
      // The people list establishes presence. Only the matching vehicle
      // carries the driver's controls and velocity, even when coasting.
      const v = vehicles.find(vehicle=>vehicle.id===person.id) ?? person
      if (v.driving) continue
      const {x,z}=local(person)
      quiet=Math.max(quiet,(1-smoothstep(Math.hypot(x,z),NOTICE-2,NOTICE))*
        (1-smoothstep(Math.hypot(v.vx??0,v.vz??0),.12,.75)))
    }
    // No arrival-relative oscillator. Two settled observers sample the same
    // greeting. Blend only the end when a driver leaves in the middle of a bow.
    calm=fresh ? quiet : MathUtils.clamp(quiet,calm-dt*1.5,calm+dt*1.5)
    const open=(t:number)=>gap(centre(t),0,1,vehicles)
    if(fresh) {
      held=0
      // A saved vehicle may already occupy a print. Search backwards only
      // before the first picture, never teleport somebody in sight.
      if (open(clock)<.12) {
        for(let i=1;i<=Math.ceil(round*4);i++){
          const t=euclideanModulo(clock-i*.25,round)
          if(open(t)>=.12){held=i*.25;break}
        }
      }
    }
    const before=euclideanModulo(clock-held-(fresh?0:dt),round)
    const left=open(before), next=open(euclideanModulo(before+.12,round))
    const pace=next<left ? smoothstep(left,.09,.69) : 1
    if(!fresh) {
      held+=dt*(1-pace)
      // Recover only with idle time. A whole lost round is already in phase.
      held=held%round
      if(held>0 && pace===1 && before%half<REST && left>.12)
        held-=Math.min(held,dt*3,Math.max(0,REST-before%half-dt))
    }
    const t=euclideanModulo(clock-held,round)
    state.waiting=pace<1
    state.x=centre(t)
    state.time=when(t)
    state.beat=beat
    for(let i=0;i<3;i++)state.dips[i]=calm*answer(beat,i)
    return state
  }
  return { tick, gap, round, local, predict:(now:number)=>centre(wrap(now)) }
}
