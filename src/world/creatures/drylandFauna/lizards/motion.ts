import { wrapDelta } from '../../../../../shared/wrap'
import type { WorldPerson } from '../../../people'
import type { Ground } from '../../worldFauna/sculpt'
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
  return { x:0,y:0,z:0, yaw:0,slopeX:0,slopeZ:0, wet:false,phase:0,run:0,
    rise:0,lean:0,pitch:0,bob:0,blink:1,tilt:0,glance:0,joy:0,speed:0,beat:-1 }
}
export type Pose = ReturnType<typeof newPose>
export interface Move {
  u:number; v:number; heading:number; speed:number; hop:number
  lean?:number; joy:number; tilt:number; nod:number; look:number
}
export type Strike = (x:number,y:number,z:number,side:number,yaw:number)=>void

export function stand(p:Pose, site:Site, move:Move, t:number, ground:Ground, water:Ground, slap?:Strike) {
  const {x,z} = world(site,move.u,move.v)
  const heading = Math.atan2(site.dz,site.dx)+move.heading
  const dx=Math.cos(heading), dz=Math.sin(heading)
  const h=ground(x,z), w=water(x,z)
  p.x=x; p.z=z; p.y=Math.max(h,w)+move.hop
  p.yaw=-heading
  p.speed=move.speed
  p.wet=h<=w && move.speed>0
  p.slopeX=p.wet ? 0 : (ground(x+.22*dx,z+.22*dz)-ground(x-.22*dx,z-.22*dz))/.44
  p.slopeZ=p.wet ? 0 : (ground(x-.14*dz,z+.14*dx)-ground(x+.14*dz,z-.14*dx))/.28
  p.run=clamp(move.speed/4)
  p.joy=move.joy
  const beat=t*18
  p.phase=p.run ? beat*Math.PI : t*(1.6+9*p.joy)
  p.lean=move.lean??0
  // Sample both sides of the current stride so a late join sees the
  // same rise as a continuous run. A foot only splashes on actual water.
  let rise=p.wet ? 1 : 0
  if (!p.wet && move.speed>4) for (const direction of [-1,1]) {
    const reach=direction*.15*move.speed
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
  p.rise=rise
  const flat=.035+.082*move.nod+.06*p.run
  p.pitch=flat+(1.04-flat)*rise
  p.bob=move.nod*1.55+.26*Math.sin(t*4)+p.joy*Math.sin(24*t)
  p.blink=t%3.4-1.7
  p.glance=move.look
  p.tilt=move.tilt
  // Even half cycles plant the right foot. Interpolate back to the
  // actual contact, so frames that span two slaps leave two rings.
  const now = Math.floor(beat)
  if (p.wet && slap && p.beat>=0 && now-p.beat<=3) for (let n=p.beat+1;n<=now;n++) {
    const side=n%2===0 ? 1 : -1, behind=(beat-n)*p.speed/18
    const fx=x-behind*dx-side*.09*dz, fz=z-behind*dz+side*.09*dx
    const fy=water(fx,fz)
    if (fy>=ground(fx,fz)) slap(fx,fy,fz,side,p.yaw)
  }
  p.beat=p.wet ? now : -1
}

export const attention = 14
export function visit(site:Site, people:readonly WorldPerson[], size:number) {
  let nearest=Infinity, u=0,v=0, rush=false, parked=false
  for (const p of people) {
    const x=wrapDelta(site.x,p.x,size), z=wrapDelta(site.z,p.z,size)
    const speed=Math.hypot(p.vx??0,p.vz??0)
    const d=Math.hypot(x,z,p.y-site.y)-(p.hull??p.radius??1)
    if (Math.abs(p.y-site.y)>7 || d>attention) continue
    const fast=(d<1.65 && speed>.6) || (d<10 && speed>5) || (d<6 && !!p.driving && speed>2)
    if ((!fast && rush) || (fast===rush && d>=nearest)) continue
    nearest=d; rush=!!fast
    u=x*site.dx+z*site.dz; v=z*site.dx-x*site.dz
    parked=speed<.14 && !p.driving
  }
  return { u,v,near:nearest<Infinity,rush,parked }
}

export function watch(m:Move, visitor:ReturnType<typeof visit>, age:number, t:number) {
  if (!visitor.near || age>2.2) return
  const dx=visitor.u-m.u, dz=visitor.v-m.v
  const distance=Math.hypot(dx,dz)
  const lean=ease(age*5)*ease((2.2-age)*4)
  m.look=Math.max(-1.04,Math.min(1.04,-angleDiff(Math.atan2(dz,dx)-m.heading)))*lean
  m.tilt=.32*lean*Math.tanh(Math.sin(age*7)*3)
  m.nod=lean*(.55+.45*Math.sin(14*t))
  if (visitor.parked && distance>3.5) {
    const by=.55*(ease((age-.54)*5)-ease((age-1.65)*4))
    m.u+=by*dx/distance; m.v+=by*dz/distance
    m.speed=age>.54 && age<.74 || age>1.65 && age<1.9 ? 3 : 0
  }
}
