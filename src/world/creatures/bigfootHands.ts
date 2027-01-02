import { Quaternion, Vector3 } from 'three/webgpu'
import { placeOf } from './chain'
import { PoseFade } from './fade'
import { padTurn } from './rig'
import { hold, palmPad } from './glacialFauna/yetiHands'
import type { YetiSkeleton } from './glacialFauna/yetiSkeleton'
import { smooth } from './worldFauna/sculpt'
import type { CreaturePose } from './pose'
import type { BigfootHomeSite } from './bigfootHomeSite'
import type { HomeDay } from './bigfootDay'
import { knocks } from './redwoodKnocks'

const slotX=[.29,.515,1.055], slotZ=[-.26,-.185,-.385]
const heights=[1.26,1.14,1.44,1.24]
const origin=[0,1,2,0]
const V=Vector3

/** The palm grips at the quill of the feather, at the centre of the
 * hubcap and just under the centre of either stone. */
function shelf(at:Vector3,h:NonNullable<BigfootHomeSite['hollow']>,item:number,slot:number) {
  // The second place is deeper for a stone or wheel than for the quill.
  const deep=slot===1 && item!==1
  const x=deep ? .62 : slotX[slot], z=deep ? -.52 : slotZ[slot]
  return at.set(h.x+h.dz*x+h.dx*z,h.y+heights[item],h.z-h.dx*x+h.dz*z)
}

export function homeHands(b:YetiSkeleton) {
  const fade=new PoseFade([b.lumbar,b.ribs,b.chest,b.neck,b.nape,b.skull,
    ...b.arms.flatMap(a=>[a.clavicle,a.upper,a.lower,a.foot,a.fingers])],[b.chest.position])
  const targets=[new V(),new V(),new V(),new V()]
  const pads=[new V(),new V()]
  const goal=new V(), local=new V(), elbow=new V(), fingers=new V(), palm=new V()
  const turn=new Quaternion(), wrist=new Quaternion()
  const toward=(pose:CreaturePose,point:Vector3)=>{
    const dx=point.x-pose.x, dz=point.z-pose.z
    return local.set(dx*pose.hx+dz*pose.hz,point.y-pose.y,dz*pose.hx-dx*pose.hz)
  }
  function begin(day:HomeDay,t:number) {
    fade.begin(t,day.atShelf>=0?'shelf':day.atLog>=0?'log':'walk')
  }
  function reach(day:HomeDay,pose:CreaturePose) {
    const {site:{hollow:h,log},places,handTime:t}=day
    const arriving=t<0
    const exchange=day.number-(arriving ? 0 : 1)
    const slot=(exchange%3+3)%3
    const side=exchange%2 ? 1 : -1
    const fresh=places[arriving ? 3 : slot], old=places[arriving ? slot : 3]
    if(h) for(let i=0;i<3;i++) shelf(targets[places[i]],h,places[i],i)
    let strike=0
    for (const hit of knocks[day.pattern]) {
      const age=day.knock-hit
      strike=Math.max(strike,smooth(age,-.18,0)*(1-smooth(age,.025,.25)))
    }
    for(const arm of b.arms) {
      const {s}=arm, incoming=s===side, item=incoming?fresh:old
      const picking=smooth(t,-2.9,-1.68)
      const putting=smooth(t,-1.39,0)
      const held=h && (incoming ? arriving : t>=-1.68)
      const near=h ? incoming ? putting*(1-smooth(t,.56,1.5)) : picking*(1-smooth(t,-1.68,-.49)) : 0
      const knock=!held ? smooth(day.atLog,.3,1.45)*(1-smooth(day.atLog,14.8,16.7)) : 0
      const weight=Math.max(held?1:0,near,knock)
      if(!weight) continue
      // The feet can reset their stride while planted. Only a walking step lifts the find.
      const pace=pose.gait ? smooth(pose.speed,0,pose.gait.speed) : 0
      goal.set(.79,1.56+.034*pace*Math.cos(pose.stride*Math.PI*2),s*.54)
      if(near && h) {
        const p=toward(pose,shelf(targets[item],h,item,slot))
        p.y-=.045
        goal.lerp(p,near)
        goal.y+=.14*Math.sin(near*Math.PI)
      }
      if(knock) {
        const p=toward(pose,local.set(log.x+.18*log.dz-.31*log.dx,log.y+.88,
          log.z-.18*log.dx-.31*log.dz))
        goal.copy(p)
        goal.y+=.49*(1-strike)
        goal.x-=.23*(1-strike)
      }
      padTurn(fingers.set(-.8,-.5,s*.13),palm.set(.45,knock?-1:.86,-s*.36),turn)
      hold(b,arm,goal,turn,elbow.set(-.26,-.72,s*.95),weight,-s*Math.PI/2)
      arm.fingers.rotation.z+=weight*((knock?.98:.71)-arm.fingers.rotation.z)
    }
    fade.carry()
    if(!h) return
    for(const arm of b.arms) {
      const incoming=arm.s===side, i=incoming?fresh:old
      if(incoming ? t>=.5 : t< -1.68) continue
      const pad=pads[incoming?0:1]
      placeOf(arm.foot,b.root,pad,wrist)
      pad.add(palmPad(b,local).applyQuaternion(wrist))
      const x=pose.x+pad.x*pose.hx-pad.z*pose.hz, z=pose.z+pad.z*pose.hx+pad.x*pose.hz
      const grip=targets[i].set(x,pose.y+pad.y+.045,z)
      const contact=incoming?smooth(t,-.24,0):1-smooth(t,-1.68,-1.43)
      if(contact>0) {
        const seat=shelf(local,h,i,slot)
        const nudge=incoming ? .032*(1-smooth(t,.08,.5)) : 0
        seat.x+=nudge*h.dz
        seat.z-=nudge*h.dx
        grip.lerp(seat,contact)
      }
    }
  }
  return { begin,reach,targets }
}

/** Keep the finds in the existing draw. Only the moving item's vertex
 * range changes. Always translate from the original so a paused redraw
 * and many thousands of exchanges cannot accumulate a drift. */
export function movableFinds(position:import('three/webgpu').BufferAttribute,ranges:number[],site:BigfootHomeSite) {
  const h=site.hollow
  if(!h || !ranges.length) return
  const rest=origin.map((slot,i)=>shelf(new V(),h,i,slot))
  const previous=rest.map(p=>p.clone())
  const start=ranges[0]*3, source=position.array.slice(start,ranges[4]*3)
  const resting=new V()
  return (points:Vector3[],places:number[],visible:boolean)=>{
    let changed=false
    for(let i=0;i<4;i++) {
      const slot=places.indexOf(i)
      // The grove outlasts his own draw range. A carried stone must
      // disappear with his hand, even when the tree remains in view.
      const target=visible ? points[i] : slot===3 ? resting.set(h.x,h.y-8,h.z) : shelf(resting,h,i,slot)
      if(previous[i].equals(target)) continue
      previous[i].copy(target)
      const dx=target.x-rest[i].x, dy=target.y-rest[i].y, dz=target.z-rest[i].z
      for(let j=3*ranges[i];j<3*ranges[i+1];j+=3) {
        position.array[j]=source[j-start]+dx
        position.array[j+1]=source[j+1-start]+dy
        position.array[j+2]=source[j+2-start]+dz
      }
      position.addUpdateRange(3*ranges[i],3*(ranges[i+1]-ranges[i]))
      changed=true
    }
    if(changed) position.needsUpdate=true
  }
}
