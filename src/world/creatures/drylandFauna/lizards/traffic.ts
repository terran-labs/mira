import { wrapDelta } from '../../../../../shared/wrap'
import type { WorldPerson } from '../../../people'
import { gridStart, outings, tagRound, type Match, type schedule } from './games'
import type { Site } from './habitat'
import { angleDiff, ease, sit, walk, type Move } from './motion'

/** Vehicle footprint in court coordinates. The axes point across the car
 * and towards its rear. Include tyres, track pods and an open Zorb. */
export function footprints(site:Site, cars:readonly WorldPerson[], size:number,
    observer?:{u:number;v:number;y:number}|'sweep') {
  const hulls:Hull[]=[]
  for (const p of cars) {
    const x=wrapDelta(site.x,p.x,size), z=wrapDelta(site.z,p.z,size)
    const r=p.radius || p.hull || 1
    const u=x*site.dx+z*site.dz, v=z*site.dx-x*site.dz
    // A preflight sweep checks these limits at each sample of the lane.
    if (observer!=='sweep') {
      const a=u-(observer?.u??0), b=v-(observer?.v??0)
      if (Math.abs(p.y-(observer?.y??site.y))>7 || a*a+b*b>(28+r)**2) continue
    }
    const angle=(p.heading??0)+Math.atan2(site.dz,site.dx)
    const c=Math.cos(angle),s=Math.sin(angle)
    const beam=p.beam || r, nose=p.nose || p.long || r, tail=p.tail || p.long || r
    const length=(nose+tail)/2, shift=(tail-nose)/2
    const du=(p.vx??0)*site.dx+(p.vz??0)*site.dz
    const dv=(p.vz??0)*site.dx-(p.vx??0)*site.dz
    hulls.push({id:p.id,du,dv,u:u+s*shift,v:v+c*shift,c,s,beam,length,
      halfU:Math.abs(c)*beam+Math.abs(s)*length,halfV:Math.abs(s)*beam+Math.abs(c)*length,
      parked:Math.hypot(p.vx??0,p.vz??0)<.14 && !p.driving})
  }
  return hulls.sort((a,b)=>a.id-b.id)
}
export type Hull={id:number;du:number;dv:number;u:number;v:number;c:number;s:number;beam:number;length:number;halfU:number;halfV:number;parked:boolean}

export function clearance(h:Hull,u:number,v:number) {
  const x=u-h.u,z=v-h.v
  return Math.max(Math.abs(x*h.c-z*h.s)-h.beam,Math.abs(x*h.s+z*h.c)-h.length)
}

export const attention=14
export const topSpeed=6.5 // m/s, including the outside foot on the water turn
const bodyMargin=.68 // Includes the largest whip tail.

export function visitor(hulls:readonly Hull[],people:readonly WorldPerson[]) {
  let best=0, second=0, interest=0, guest:Hull|undefined
  for (const h of hulls) {
    if (!people.some(p=>p.id===h.id)) continue
    const d=Math.hypot(h.u,h.v)-Math.hypot(h.beam,h.length)
    if (d>=attention) continue
    // A passing car enters and leaves the contest gradually as it slows
    // and picks up speed. Use only the footprints both observers know.
    const pull=ease((5-Math.hypot(h.du,h.dv))/1.8)*ease((attention-clearance(h,0,0))/4)
    const score=(attention-d)*pull
    // Sorted by stable peer id, so a tied pair sees the same invitation.
    if (score>best) { second=best; best=score; interest=pull; guest=h }
    else second=Math.max(second,score)
  }
  if (!guest) return
  // At a tie neither destination pulls on the scout. Both sides of
  // the handoff meet on the same walk between her sunning spots.
  const shared=ease(second/best)
  return {...guest, visit:interest*(1-shared), settle:shared*ease(second/4)}
}

type Plan=ReturnType<typeof schedule>
type Guest=NonNullable<ReturnType<typeof visitor>>

/** A curious scout advances first. Friends trail her by a few strides,
 * fan out to inspect the driver, then lose interest at different times.
 * No "first seen" timestamp: a reconnect can sample the same visit. */
export function inspect(plan:Plan,match:Match,h:Guest,i:number,dry:(u:number,v:number)=>boolean,
    pickup?:{pick:number;plant:Move}) {
  const m=match.moves[i], self=plan.pack[i]
  const grid=match.game==='grid', free=match.t<outings*tagRound
  const turn=grid ? match.t-gridStart-8 : match.leg
  const invited=grid ? match.curious.filter(j=>!match.cast.includes(j)) : match.curious
  const rank=invited.indexOf(i)
  const delay=(pickup ? .42 : .92)*rank
  const clock=turn-delay
  const end=pickup ? pickup.pick-delay : tagRound-1.45*rank
  if (rank<0 || !(grid || (free && match.slot%7%2===0)) || clock<=0 || clock>=end) return false
  const running=Math.hypot(h.du,h.dv)
  const follow=ease(running/1.5)
  const side=rank===0 ? 0 : rank===1 ? 1 : -1
  const room=1.62-.55*self.boldness
  // Take the near quarter of the car. Moving friends fall in behind,
  // far enough apart for the full length of each animal.
  const radius=Math.hypot(h.length,h.beam)+room
  const away=Math.atan2(-h.v,-h.u)
  const back=Math.atan2(-h.dv,-h.du)
  const angle=away+angleDiff(back-away)*follow+side*.56
  const u=h.u+radius*Math.cos(angle), v=h.v+radius*Math.sin(angle)
  const visit=dry(u,v) ? h.visit*(pickup ? ease(clock/.65) : 1) : 0
  if (!visit && !h.settle) return false
  const seat=sit(u,v,angle+Math.PI)
  seat.tilt=.27*Math.sin(3*clock+i)
  seat.nod=.43*Math.cos(5*clock+i)
  seat.look=.18*Math.sin(2*clock+i)
  seat.speed=running
  const first=plan.choice(match.slot+Number(grid)).seats[i]
  // An invited rider can still come and look before the leaf is ready.
  // Finish the visit at the fallen leaf so both hands are free to lift it.
  const last=pickup?.plant??plan.choice(match.slot+1).seats[i]
  const turnAt=pickup ? Math.min(3.5,end*.45) : end/2
  const approach=clock<turnAt ? walk(first,seat,clock,pickup ? turnAt : 5.6)
    : pickup ? walk(seat,last,clock-turnAt,end-turnAt) : walk(seat,last,clock-end+5.6,5.6)
  // The ordinary outing can be on the far side of the pool. Stay near
  // the rocks while deciding, even if this lizard was due to race.
  const rest=h.settle ? walk(first,last,clock,end) : m
  // The way it holds itself takes a moment to change as the visit begins and ends.
  const held=ease(Math.min(clock,end-clock)/.6)
  for (const key of ['u','v','speed','tilt','nod','look'] as const) {
    const share=key==='u' || key==='v' || key==='speed' ? 1 : held
    m[key]+=((approach[key]-m[key])*visit+(rest[key]-m[key])*h.settle)*share
  }
  m.heading+=angleDiff(approach.heading-m.heading)*visit+angleDiff(rest.heading-m.heading)*h.settle
  m.joy*=(1-visit)*(1-h.settle)
  return visit>0
}

export function makeRoom(m:Move,hulls:readonly Hull[]) {
  const margin=bodyMargin
  if (!hulls.length) return
  // Bend the two straights out on opposite sides. Shorten the hairpin
  // instead if a vehicle blocks the end where those lanes meet.
  for (const h of hulls) {
    if (m.speed<=2.5 || Math.abs(m.v-h.v)>h.halfV+2.5) continue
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
export function keepClear(m:Move,hulls:readonly Hull[],margin=bodyMargin) {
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
  if (!Number.isFinite(best)) offer(Math.max(...hulls.map(h=>h.u+h.halfU))+Math.max(1,margin+.01),m.v)
  m.u=u; m.v=v
}

// Keep the approach continuous if a guest arrives or starts to move
// part way through a visit. Walk along a blocked edge to the free corner.
export function stride(m:Move,previous:Move,dt:number,hulls:readonly Hull[],height:(m:Move)=>number,margin=bodyMargin) {
  if (dt<=0) { Object.assign(m,previous); return }
  const limit=topSpeed*dt
  const du=m.u-previous.u,dv=m.v-previous.v
  const gap=Math.hypot(du,dv,m.hop-previous.hop)
  if (gap>limit) {
    const travel=Math.min(limit,dt*(previous.speed+12*dt))
    const k=travel/gap
    m.u=previous.u+du*k
    m.v=previous.v+dv*k
    m.hop=previous.hop+(m.hop-previous.hop)*k
  }
  for (const h of hulls) {
    if (clearance(h,m.u,m.v)>=margin) continue
    const x=(previous.u-h.u)*h.c-(previous.v-h.v)*h.s
    const z=(previous.u-h.u)*h.s+(previous.v-h.v)*h.c
    const along=du*h.c-dv*h.s, across=du*h.s+dv*h.c
    const slide=(at:number,want:number,r:number)=>{
      const target=Math.abs(at+want)>r ? at+want : (at+want>=0 ? 1 : -1)*(r+.05)
      return at+Math.min(limit,Math.max(-limit,target-at))
    }
    const side=Math.abs(x)-h.beam>=Math.abs(z)-h.length
    const a=side ? (x>=0 ? 1 : -1)*(h.beam+margin+.001) : slide(x,along,h.beam+margin)
    const b=side ? slide(z,across,h.length+margin) : (z>=0 ? 1 : -1)*(h.length+margin+.001)
    m.u=h.u+h.c*a+h.s*b
    m.v=h.v-h.s*a+h.c*b
  }
  keepClear(m,hulls,margin)
  const step=Math.hypot(m.u-previous.u,m.v-previous.v)
  if (step>limit*.8 && !hulls.some(h=>clearance(h,previous.u,previous.v)<margin-.01)) {
    const distance=Math.hypot(step,height(m)-height(previous))
    if (distance>limit) {
      const k=limit/distance
      m.u=previous.u+(m.u-previous.u)*k
      m.v=previous.v+(m.v-previous.v)*k
      m.hop=previous.hop+(m.hop-previous.hop)*k
    }
  }
  const moving=Math.hypot(m.u-previous.u,m.v-previous.v)
  m.speed=Math.min(topSpeed,moving/dt)
  // A car can shove it off in one frame, and it arrives in one after a sprint. The legs take a few strides to follow.
  const pace=previous.pace ?? previous.speed
  // Over 4 m/s the stride is at its full length already, so that part is given up sooner.
  m.pace=Math.min(pace+16*dt,Math.max(pace-(pace>4 ? 40 : 16)*dt,m.speed))
  // They step no faster than it gets on: where it has stopped they come down into the stand, and do not run on the spot.
  m.lag=m.pace>0 ? (previous.lag??0)+dt*Math.max(0,1-m.speed/m.pace) : 0
  const direction=gap>limit ? Math.atan2(m.v-previous.v,m.u-previous.u) : m.heading
  m.heading=previous.heading+Math.max(-5*dt,Math.min(5*dt,angleDiff(direction-previous.heading)))
}
