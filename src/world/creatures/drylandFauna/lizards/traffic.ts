import { wrapDelta } from '../../../../../shared/wrap'
import type { WorldPerson } from '../../../people'
import { within, type Match, type schedule } from './games'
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

// The Buggy stops 14.33 m from the slab on the surveyed approach.
// Notice it from the centre too, before its bumper reaches the ramp.
export const attention=15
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

/** A visit stays on the top of the rock. Never walk through the back
 * wall, or step off a cliff to get closer to a driver below it. */
export function inspect(plan:Plan,match:Match,h:Guest,i:number,dry:(u:number,v:number)=>boolean,
    pickup?:{pick:number;plant:Move}) {
  const m=match.moves[i], rank=match.curious.indexOf(i)
  const glance=angleDiff(Math.atan2(h.v-m.v,h.u-m.u)-m.heading)
  const interest=h.visit*(m.welcome??1)
  if (rank<0 || m.stage==='climb' || m.stage==='run' || m.stage==='play' || m.stage==='fetch') return false
  if (m.stage==='sleep') {
    if (!rank) m.peek=.8*interest*within(match.t%12,2,5,1)
    return false
  }
  const beat=match.t%60-rank*1.15
  const answer=interest*within(beat,0,23,2.6)
  if (!answer) return false
  // When the car passes directly behind, let the gaze return through
  // centre instead of switching from one shoulder to the other.
  const turn=Math.max(-.85,Math.min(.85,glance))*ease(Math.PI-Math.abs(glance))
  m.look+=answer*(turn-m.look)
  m.tilt+=.21*answer
  if (!warm(match) || pickup || m.stage!=='lie') {
    m.nod+=.46*answer
    return false
  }
  const side=rank===0 ? 0 : rank===1 ? 1 : -1
  // Follow the bumper round the shoulder of the ledge. A hard
  // choice of the nearest edge jumps across the rock at a corner.
  const corner=ease((Math.abs(h.v)-Math.abs(h.u)+1.5)/3)
  const along=Math.max(-1.52,Math.min(1.52,h.u*.44+side*.87))
  const across=Math.max(-1.07,Math.min(1.08,h.v*.42))+.68*side
  const u=(h.u<0 ? -1.84 : 1.87)*(1-corner)+along*corner
  const v=across*(1-corner)+Math.sign(h.v)*2.43*corner
  if (plan.rock.topAt(u,v)===undefined && !dry(u,v)) return false
  const w=within(beat,0,23,6)*interest
  const heading=Math.atan2(h.v-v,h.u-u)
  const approach=walk(m,sit(u,v,heading),beat,6)
  const home=walk(sit(u,v,heading),m,beat-17,6)
  const path=beat<6 ? approach : home
  const place=clampTravel(beat)*interest
  m.u+=(path.u-m.u)*interest
  m.v+=(path.v-m.v)*interest
  m.heading+=angleDiff(path.heading-m.heading)*place
  m.rest=(m.rest??0)*(1-w)
  m.scan=(m.scan??0)*(1-w)
  m.speed+=interest*(path.speed-m.speed)
  m.press=answer*within(beat,6.2,13,.7)*(.5-.5*Math.cos(3.11*(beat-6.2)))
  m.nod+=.43*m.press
  return w>0
}
const clampTravel=(beat:number)=>within(beat,0,23,1)
export const warm=(match:Match)=>match.light.up>32 && match.light.left>22 && match.light.y>.065

/** An id retains at most the last 1.5 seconds of speed minima. Steering
 * can count as intent too, so require an uninterrupted push at the rock.
 * A missing sample or a pause must never manufacture a pull away. */
export function revs() {
  type Track={last:number;held:number;latched:boolean;samples:{at:number;speed:number}[]}
  const near=new Map<number,Track>()
  let next=-Infinity, last=-Infinity
  return (seconds:number,hulls:readonly Hull[],cars:readonly WorldPerson[],people:readonly WorldPerson[])=>{
    if (seconds===last) return false
    if (seconds<last || seconds-last>.5) {
      near.clear()
      if (seconds<last) next=-Infinity
    }
    last=seconds
    let fired=false
    for (const h of hulls) {
      if (h.u*h.u+h.v*h.v>625 || !people.some(p=>p.id===h.id)) continue
      const driving=cars.find(c=>c.id===h.id)?.driving
      const speed=Math.hypot(h.du,h.dv)
      let p=near.get(h.id)
      if (!p) {
        p={last:seconds,held:seconds,latched:false,samples:[]}
        near.set(h.id,p)
      }
      p.last=seconds
      if (!driving || speed>=1) { p.held=Infinity; p.latched=false }
      else if (p.held===Infinity) p.held=seconds
      const a=p.samples
      while (a.length && seconds-a[0].at>1.5) a.shift()
      const hard=a.length && speed-a[0].speed>4
      while (a.length && a[a.length-1].speed>=speed) a.pop()
      a.push({at:seconds,speed})
      if ((!p.latched && seconds-p.held>=.8) || hard) {
        p.latched=true
        a.length=0
        if (seconds>=next) { next=seconds+40; fired=true }
      }
    }
    for (const [id,p] of near) if (p.last!==seconds) near.delete(id)
    return fired
  }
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
  // Allow the shield to act immediately when a vehicle enters the
  // body. Expanding room for the leaf before pickup is still a walk.
  if (step>limit*.8 && !hulls.some(h=>clearance(h,previous.u,previous.v)<Math.min(margin,bodyMargin)-.01)) {
    // Crossing a terrain triangle can change the grade part way
    // through a stride. Check the actual height at the shorter step.
    const y=height(previous)
    for (let i=0;i<3;i++) {
      const distance=Math.hypot(m.u-previous.u,m.v-previous.v,height(m)-y)
      if (distance<=limit) break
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
