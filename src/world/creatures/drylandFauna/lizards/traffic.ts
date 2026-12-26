import { wrapDelta } from '../../../../../shared/wrap'
import type { WorldPerson } from '../../../people'
import type { Site } from './habitat'
import { ease, type Move } from './motion'

/** Vehicle footprint in court coordinates. The axes point across the car
 * and towards its rear. Include tyres, track pods and an open Zorb. */
export function footprints(site:Site, cars:readonly WorldPerson[], size:number) {
  const hulls:Hull[]=[]
  for (const p of cars) {
    const x=wrapDelta(site.x,p.x,size), z=wrapDelta(site.z,p.z,size)
    const r=p.radius || p.hull || 1
    if (Math.abs(p.y-site.y)>7 || x*x+z*z>(28+r)**2) continue
    const u=x*site.dx+z*site.dz, v=z*site.dx-x*site.dz
    const angle=(p.heading??0)+Math.atan2(site.dz,site.dx)
    const c=Math.cos(angle),s=Math.sin(angle)
    const beam=p.beam || r, nose=p.nose || p.long || r, tail=p.tail || p.long || r
    const length=(nose+tail)/2, shift=(tail-nose)/2
    hulls.push({u:u+s*shift,v:v+c*shift,c,s,beam,length,
      halfU:Math.abs(c)*beam+Math.abs(s)*length,halfV:Math.abs(s)*beam+Math.abs(c)*length,
      parked:Math.hypot(p.vx??0,p.vz??0)<.14 && !p.driving})
  }
  return hulls
}
export type Hull={u:number;v:number;c:number;s:number;beam:number;length:number;halfU:number;halfV:number;parked:boolean}

export function clearance(h:Hull,u:number,v:number) {
  const x=u-h.u,z=v-h.v
  return Math.max(Math.abs(x*h.c-z*h.s)-h.beam,Math.abs(x*h.s+z*h.c)-h.length)
}

export function gather(m:Move,h:Hull,i:number,t:number) {
  const a=i*Math.PI/2+.39, x=(h.beam+.94)*Math.sign(Math.cos(a)), z=(h.length+.94)*Math.sign(Math.sin(a))
  m.u=h.u+h.c*x+h.s*z
  m.v=h.v-h.s*x+h.c*z
  m.heading=Math.atan2(h.v-m.v,h.u-m.u)
  m.nod=.52+.4*Math.sin(5*t+i)
  m.tilt=.3*Math.tanh(Math.sin(t*4+i)*3)
  m.look=.14*Math.sin(t*3+i)
  m.speed=m.hop=m.joy=0
}

const margin=.65 // A whole whip tail, even when turning across a corner.
export function makeRoom(m:Move,hulls:readonly Hull[]) {
  if (!hulls.length) return
  // Bend the two straights out on opposite sides. Shorten the hairpin
  // instead if a vehicle blocks the end where those lanes meet.
  for (const h of hulls) {
    if (m.speed<=4 || Math.abs(m.v-h.v)>h.halfV+2.5) continue
    const room=h.u-h.halfU-margin
    if (room>5 && h.u+h.halfU>19 && Math.abs(h.v)<h.halfV+2) {
      m.u-=Math.max(0,m.u-4)*Math.max(0,22.5-room)/18.5
    } else {
      const side=h.v>3.6 ? -1 : h.v< -3.6 ? 1 : m.v>=0 ? 1 : -1
      const fade=ease((h.halfU+margin+3-Math.abs(m.u-h.u))/3)
      const push=Math.max(0,h.halfV+margin-side*(m.v-h.v))
      m.v+=side*fade*push
    }
  }
  keepClear(m,hulls)
}
function keepClear(m:Move,hulls:readonly Hull[]) {
  // A moving bumper, or several parked side by side, can still cover
  // the destination. Pick the closest clear edge in the car's own axes.
  if (!hulls.some(h=>clearance(h,m.u,m.v)<margin)) return
  let best=Infinity, u=m.u, v=m.v
  function offer(x:number,z:number) {
    const d=(x-m.u)**2+(z-m.v)**2
    if (d<best && hulls.every(h=>clearance(h,x,z)>=margin)) { best=d; u=x; v=z }
  }
  for (const h of hulls) {
    const x=(m.u-h.u)*h.c-(m.v-h.v)*h.s, z=(m.u-h.u)*h.s+(m.v-h.v)*h.c
    for (const sign of [-1,1]) {
      const dx=sign*(h.beam+margin+.01)-x, dz=sign*(h.length+margin+.01)-z
      offer(m.u+h.c*dx,m.v-h.s*dx)
      offer(m.u+h.s*dz,m.v+h.c*dz)
    }
  }
  if (!Number.isFinite(best)) offer(Math.max(...hulls.map(h=>h.u+h.halfU))+1,m.v)
  m.u=u; m.v=v
}

// A handoff target can be moving at full sprint. Limit the distance
// covered, including the catch-up after the blend ends. Keep a little
// of the 30 m/s budget for the rise over the sand and the landing.
export function stride(m:Move,previous:Move,dt:number,hulls:readonly Hull[],height:(m:Move)=>number) {
  if (!dt) { Object.assign(m,previous); keepClear(m,hulls); return }
  const limit=28*dt
  const gap=Math.hypot(m.u-previous.u,m.v-previous.v,m.hop-previous.hop)
  if (gap>limit) {
    const k=limit/gap
    m.u=previous.u+(m.u-previous.u)*k
    m.v=previous.v+(m.v-previous.v)*k
    m.hop=previous.hop+(m.hop-previous.hop)*k
    m.speed=28
  }
  // The straight line between two clear positions may cut through the
  // guest. Slide along the side we came from, never across the hull.
  for (const h of hulls) {
    if (clearance(h,m.u,m.v)>=margin) continue
    const x=(previous.u-h.u)*h.c-(previous.v-h.v)*h.s
    const z=(previous.u-h.u)*h.s+(previous.v-h.v)*h.c
    const a=(m.u-h.u)*h.c-(m.v-h.v)*h.s
    const b=(m.u-h.u)*h.s+(m.v-h.v)*h.c
    if (Math.abs(x)-h.beam>=Math.abs(z)-h.length) {
      const shift=Math.sign(x)*(h.beam+margin+.001)-a
      m.u+=h.c*shift; m.v-=h.s*shift
    } else {
      const shift=Math.sign(z)*(h.length+margin+.001)-b
      m.u+=h.s*shift; m.v+=h.c*shift
    }
  }
  keepClear(m,hulls)
  // The margin can move under a paw when a car arrives. Recover it
  // over several steps unless a real hull is already over the animal.
  const step=Math.hypot(m.u-previous.u,m.v-previous.v)
  if (step<dt*12 || hulls.some(h=>clearance(h,previous.u,previous.v)<0)) return
  const y=height(previous)
  for (let i=0;i<4;i++) {
    const distance=Math.hypot(m.u-previous.u,m.v-previous.v,height(m)-y)
    if (distance<=30*dt) break
    const k=limit/distance
    m.u=previous.u+(m.u-previous.u)*k
    m.v=previous.v+(m.v-previous.v)*k
    m.hop=previous.hop+(m.hop-previous.hop)*k
    m.speed=28
  }
}
