import type { Grips } from './climb'
import type { Ground } from '../../worldFauna/sculpt'
import type { SlabPlan } from './slabPlan'
import { circuit, world, type Site } from './habitat'

export const TAU = 2*Math.PI
export const clamp = (x: number) => Math.min(1,Math.max(0,x))
export function ease(x: number) { const t=clamp(x); return t*t*(3-2*t) }
export const angleDiff = (x: number) => Math.atan2(Math.sin(x),Math.cos(x))

// Parameterise the course in metres so the outside bend and both
// straights can share one cadence, including a turn over open water.
const lengths = [0]
for (let i=1;i<=192;i++) {
  const a=circuit((i-1)*TAU/192), b=circuit(i*TAU/192)
  lengths.push(lengths[i-1]+Math.hypot(b.u-a.u,b.v-a.v))
}
export const lap = lengths[192]
export function track(metres: number) {
  const s = ((metres%lap)+lap)%lap
  let low=0, high=192
  while (high>low+1) {
    const mid=(low+high)>>1
    if (s<lengths[mid]) high=mid
    else low=mid
  }
  return circuit((low+(s-lengths[low])/(lengths[high]-lengths[low]))*TAU/192)
}

export function newPose() {
  return { x:0,y:0,z:0, yaw:0,slopeX:0,slopeZ:0, wet:false,palmGround:undefined as Ground|undefined,phase:0,restPhase:0,run:0,
    rise:0,lean:0,pitch:0,bob:0,blink:1,tilt:0,glance:0,joy:0,speed:0,beat:-1, onStone:false,rest:0,stretch:0,scan:0,press:0,curl:0,flick:0,peek:0,climb:0,bed:0,inBed:false,grips:undefined as Grips|undefined }
}
export type Pose = ReturnType<typeof newPose>
export interface Move {
  u:number; v:number; heading:number; speed:number; hop:number
  lean?:number; joy:number; tilt:number; nod:number; look:number
  /** The speed its legs show, where that may not change as suddenly as its own. */
  pace?:number
  h?:number; bed?:number; welcome?:number; grips?:Grips
  stage?:'sleep'|'climb'|'lie'|'stretch'|'look'|'push'|'walk'|'run'|'shake'|'cool'|'play'|'fetch'
  rest?:number; stretch?:number; scan?:number; press?:number; curl?:number; flick?:number; peek?:number; climb?:number
  /** Seconds its stride is behind the clock, for the ground its legs showed and it did not cover. */
  lag?:number
}
export type Strike = (x:number,y:number,z:number,side:number,yaw:number,speed:number)=>void

// The body spans two surfaces at either end of the ramp. Fit its
// stance to the heels and palms, then check the lip below the chest.
// The spine stays on the same route even when the front feet arrive first.
function acrossRamp(p:Pose,site:Site,m:Move,rock:SlabPlan,ground:Ground,size:number) {
  const {head,foot,width}=rock.ramp
  if (m.u<head.u-.44 || m.u>foot.u+.52 || Math.abs(m.v)>width || m.h!==undefined || p.rise===1) return
  const blend=(1-p.rise)*ease((width-Math.abs(m.v))/(width*.5))*ease((foot.u+.52-m.u)/.16)
  const c=Math.cos(m.heading),s=Math.sin(m.heading)
  const grade=(foot.h-head.h)/(foot.u-head.u)
  function surface(x:number,z:number) {
    const u=m.u+c*x-s*z, v=m.v+s*x+c*z
    const ramp=site.y+head.h+Math.max(0,u-head.u)*grade
    if (u<foot.u-.4) return ramp
    const at=world(site,u,v), sand=ground(at.x,at.z)
    // At the sides the sand and ramp need not meet at the same height.
    return sand+Math.max(0,ramp-sand)*ease((foot.u+.16-u)/.16)
  }
  p.palmGround=surface
  const back=-.10*size, front=.23*size, side=.09*size
  const a=surface(back,-side), b=surface(back,side)
  const l=surface(front,-side), r=surface(front,side)
  const x=(l+r-a-b)/(2*(front-back)), z=(b-a+r-l)/(4*side)
  const base=Math.max(a+side*z-back*x,b-side*z-back*x,l+side*z-front*x,r-side*z-front*x)
  // At a convex lip the ramp itself can be higher than the line
  // between the feet. At the toe, leave room for the projecting jaw.
  const lip=Math.abs(c)>.01 ? Math.min(front,Math.max(back,(head.u-m.u)/c)) : 0
  const y=Math.max(base,surface(lip,0)-lip*x,surface(.35*size,0)-(.35*x+.053)*size)
  p.y+=blend*(y+m.hop-p.y)
  p.slopeX+=blend*(x-p.slopeX)
  p.slopeZ+=blend*(z-p.slopeZ)
}

export function stand(p:Pose, site:Site, move:Move, t:number, ground:Ground, water:Ground, slap?:Strike,rock?:SlabPlan,size=1) {
  const {x,z} = world(site,move.u,move.v)
  const heading = Math.atan2(site.dz,site.dx)+move.heading
  const dx=Math.cos(heading), dz=Math.sin(heading)
  const h=ground(x,z), w=water(x,z), pace=move.pace??move.speed
  const floor=move.h??rock?.topAt(move.u,move.v)
  p.onStone=floor!==undefined
  p.x=x; p.z=z; p.y=(floor===undefined ? Math.max(h,w) : site.y+floor)+move.hop
  p.rest=move.rest??0
  p.stretch=move.stretch??0
  p.scan=move.scan??0
  p.press=move.press??0
  p.curl=move.curl??0
  p.bed=move.bed??0
  p.inBed=move.stage==='sleep'
  p.flick=move.flick??0
  p.peek=move.peek??0
  p.climb=move.climb??0
  p.grips=move.grips
  p.yaw=-heading
  p.speed=move.speed
  p.wet=!p.onStone && h<=w && move.speed>0
  if (p.onStone && rock) {
    const {head,foot,width}=rock.ramp
    const grade=(foot.h-head.h)/(foot.u-head.u)
    const k=Math.abs(move.v)<=width/2 ? ease((move.u-head.u)/.19)*ease((foot.u-move.u)/.19) : 0
    p.slopeX=k*grade*Math.cos(move.heading)
    p.slopeZ=-k*grade*Math.sin(move.heading)
  }
  p.run=move.grips ? 0 : clamp(pace/4)
  p.joy=move.joy
  const beat=(t-(move.lag??0))*12
  p.phase=beat*Math.PI
  p.restPhase=t*1.6
  p.lean=move.lean??0
  // Sample both sides of the current stride so a late join sees the
  // same rise as a continuous run. A foot only splashes on actual water.
  let rise=p.wet ? 1 : 0
  if (!p.onStone && !p.wet && pace>0) for (const direction of [-1,1]) {
    const reach=direction*Math.min(3,.24*pace)
    const wetAt=(f:number)=>water(x+dx*f*reach,z+dz*f*reach)>=ground(x+dx*f*reach,z+dz*f*reach)
    if (!wetAt(1)) continue
    let lo=0,hi=1
    for (let i=0;i<6;i++) {
      const mid=(lo+hi)*.5
      if (wetAt(mid)) hi=mid
      else lo=mid
    }
    rise=Math.max(rise,ease(1-lo))
  }
  // Follow the bank only while the feet still bear weight there. The
  // ramp ends level, so pick up the sand's grade over the next footfall.
  if (!p.onStone || !rock) {
    let weight=1-rise
    if (rock) {
      const {foot,width}=rock.ramp
      const side=Math.max(0,Math.abs(move.v)-width/2)
      weight*=ease(Math.hypot(move.u-foot.u,side)/.44)
    }
    p.slopeX=weight && weight*(ground(x+.22*dx,z+.22*dz)-ground(x-.22*dx,z-.22*dz))/.44
    p.slopeZ=weight && weight*(ground(x-.14*dz,z+.14*dx)-ground(x+.14*dz,z-.14*dx))/.28
  }
  p.rise=rise
  // The rig asks for the support below each palm in body axes, in metres.
  p.palmGround=rise<1 && !p.onStone ? (u,v)=>ground(x+dx*u-dz*v,z+dz*u+dx*v) : undefined
  if (rock) acrossRamp(p,site,move,rock,ground,size)
  const flat=.035+.082*move.nod+.06*p.run+.13*p.press-.294*p.stretch+.31*p.scan-.045*p.rest
  p.pitch=flat+(1.04-flat)*rise
  p.bob=move.nod*1.55+.26*Math.sin(t*4)*(1-p.rest)+p.joy*Math.sin(24*t)
    +p.rest*(.25*Math.sin(t*1.62)-1.26)+1.86*p.press+4.3*p.stretch
  p.blink=t%3.4-1.7
  p.glance=move.look
  p.tilt=move.tilt
  // Even half cycles plant the right foot. Interpolate back to the
  // actual contact, so frames that span two slaps leave two rings.
  const now = Math.floor(beat)
  if (p.wet && slap && p.beat>=0 && now-p.beat<=3) for (let n=p.beat+1;n<=now;n++) {
    const side=n%2===0 ? 1 : -1, behind=(beat-n)*p.speed/12
    const fx=x-behind*dx-side*.09*dz, fz=z-behind*dz+side*.09*dx
    const fy=water(fx,fz)
    if (fy>=ground(fx,fz)) slap(fx,fy,fz,side,p.yaw,p.speed)
  }
  p.beat=p.wet ? now : -1
}


/** An easy turn towards the path before the first stride, then towards
 * the next companion before settling on the prints. */
export function sit(u:number,v:number,heading:number):Move {
  return { u,v,heading,speed:0,hop:0,joy:0,tilt:0,nod:0,look:0 }
}

export function walk(a:Move,b:Move,time:number,seconds:number,via?:{u:number;v:number}):Move {
  if (time<=0) return a
  if (time>=seconds) return b
  const du=b.u-a.u,dv=b.v-a.v
  const clock=time/seconds
  const f=clamp((clock-.1)/.8), k=ease(f)
  // Use the tangent of the same quadratic for facing and foot speed.
  const x=via ? 2*via.u-a.u-b.u : 0,z=via ? 2*via.v-a.v-b.v : 0
  const dx=du+(1-2*k)*x,dz=dv+(1-2*k)*z,length=Math.hypot(dx,dz)
  const trail=length<.01 ? a.heading : Math.atan2(dz,dx)
  const heading=a.heading+angleDiff(trail-a.heading)*ease(clock*4)+angleDiff(b.heading-trail)*ease(clock*4-3)
  const m=sit(a.u+du*k+x*k*(1-k),a.v+dv*k+z*k*(1-k),heading)
  m.speed=length*6*f*(1-f)/(.8*seconds)
  m.tilt=a.tilt+(b.tilt-a.tilt)*k
  m.look=a.look+(b.look-a.look)*k
  m.nod=a.nod+(b.nod-a.nod)*k
  m.stage='walk'
  return m
}
