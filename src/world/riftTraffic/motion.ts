import { wrapDelta } from '../../../shared/wrap'
import type { WorldPerson } from '../people'
import type { TrafficPlan } from './plan'
import { distance, offset, type Point } from './tracks'

const cruise=10, brake=4, tau=Math.PI*2
const mod=(s:number,n:number)=>s-n*Math.floor(s/n)
type Ground=(x:number,z:number)=>number

export class Lane {
  readonly length:number
  readonly at:number[]=[0]
  constructor(readonly plan:TrafficPlan) {
    const path=plan.points
    for(let i=0;i<path.length;i++)this.at.push(this.at[i]+distance(path[i],path[(i+1)%path.length]))
    this.length=this.at[path.length]
  }
  sample(s:number):Point {
    s=mod(s,this.length)
    const path=this.plan.points
    let a=0,b=path.length
    while(b-a>1) {
      const m=(a+b)>>1
      if(this.at[m]<=s)a=m
      else b=m
    }
    const f=(s-this.at[a])/(this.at[b]-this.at[a]), p=path[a],q=path[b%path.length]
    return {x:p.x+(q.x-p.x)*f,z:p.z+(q.z-p.z)*f}
  }
  pose(s:number,ground:Ground,parked=false){
    const p=this.sample(s),a=this.sample(s-2),b=this.sample(s+2)
    const len=distance(a,b)||1,dx=(b.x-a.x)/len,dz=(b.z-a.z)/len
    // The inside of either end loop is a parking court.
    const {x,z}=parked?offset(p,dx,dz,0,-10):p
    const front=ground(x+dx*1.85,z+dz*1.85),rear=ground(x-dx*1.85,z-dz*1.85)
    const roll=Math.atan2(ground(x-dz,z+dx)-ground(x+dz,z-dx),2)
    return {x,z,y:(front+rear)/2,dx,dz,pitch:Math.atan2(front-rear,3.7),roll}
  }
}

export interface Truck {
  id:number
  parked:boolean
  phase:number
  s:number
  speed:number
  pose:ReturnType<Lane['pose']>
  held:number
  blink:boolean
}

function target(lane:Lane,now:number,phase:number){
  const length=lane.length
  const s=mod((now%(length/cruise))*cruise+phase,length)
  // A common speed curve keeps the order, including the close convoys.
  const wave=tau*s/length*3
  return {s:s+Math.sin(wave)*length*.18/(tau*3),speed:cruise*(1+.18*Math.cos(wave))}
}

export function envelope(v:WorldPerson) {
  return Math.max(v.radius??0,v.hull??0,Math.hypot(v.beam??0,v.long??0),1.5)
}

export function traffic(lane:Lane,size:number,ground:Ground,now:number) {
  const {length,at,plan}=lane
  const phases=[0,21,46,.21*length,.29*length,.29*length+26,.48*length,.66*length,.66*length+23,.84*length,
    at[plan.townStop],at[plan.portStop]]
  const trucks:Truck[]=phases.map((phase,id)=>{
    const parked=id>=10
    const {s,speed}=parked?{s:phase,speed:0}:target(lane,now,phase)
    return {id,phase,parked,s,speed,pose:lane.pose(s,ground,parked),held:0,blink:false}
  })
  function sync(time:number) {
    // Used only under the loading cover. Once visible we always integrate,
    // even if a tab resumes with a very different room clock.
    for(const t of trucks) {
      if(t.parked) continue
      const {s,speed}=target(lane,time,t.phase)
      t.s=s
      t.speed=speed
      t.pose=lane.pose(s,ground)
    }
  }
  // The two ends of a lane may be across the map seam. Compare in the
  // truck's image. The horizontal envelope also covers an overturned car.
  function free(t:Truck,vehicles:readonly WorldPerson[]){
    const p=t.pose
    let gap=Infinity
    for(const v of vehicles){
      const x=wrapDelta(p.x,v.x,size),z=wrapDelta(p.z,v.z,size)
      const radius=envelope(v)
      const reach=radius+40
      if(Math.abs(x)>reach||Math.abs(z)>reach)continue
      // Look along the lane, including the outside of the next bend.
      // Keep the current footprint as well as the predicted crossing.
      // A stopped car on our tail must be able to let us pull away.
      const vx=v.vx??0,vz=v.vz??0
      const behind=x*p.dx+z*p.dz<0
      const clearance=radius+3.7
      const horizon=Math.min(32,Math.ceil(t.speed*t.speed/(2*brake))+8)
      for(let d=0;d<=horizon;d+=2){
        const q=d?lane.sample(t.s+d):p
        const u=x+p.x-q.x,w=z+p.z-q.z
        const lead=Math.min(1.2,d/Math.max(t.speed,1))
        const h=v.y+(v.vy??0)*lead
        const road=d?ground(q.x,q.z):p.y
        if(Math.min(h,v.y)>road+radius+2.5||Math.max(h,v.y)<road-radius-1)continue
        const vv=vx*vx+vz*vz
        const ttc=vv?Math.min(lead,Math.max(0,-(u*vx+w*vz)/vv)):0
        const a=u+vx*ttc,b=w+vz*ttc
        if(a*a+b*b>clearance*clearance)continue
        if(behind && u*u+w*w>=x*x+z*z && Math.abs(x*p.dz-z*p.dx)<radius+1)continue
        gap=Math.min(gap,d-1)
        break
      }
    }
    for(const other of trucks){
      if(t===other)continue
      const ahead=mod(other.s-t.s,length)
      if(!other.parked&&ahead<45)gap=Math.min(gap,ahead-9+other.speed**2/(2*brake))
      const x=wrapDelta(p.x,other.pose.x,size),z=wrapDelta(p.z,other.pose.z,size)
      const along=x*p.dx+z*p.dz
      if(along<=0||along>25||Math.abs(x*p.dz-z*p.dx)>3.8)continue
      if(other.parked || (ahead>45&&ahead<length-45&&other.id<t.id))gap=Math.min(gap,along-8)
    }
    return gap
  }
  const speeds=new Float64Array(trucks.length)
  function tick(time:number,dt:number,vehicles:readonly WorldPerson[]){
    for(const t of trucks){
      if(t.parked)continue
      const scheduled=target(lane,time,t.phase)
      // No room event or pose correction. Pay back delay at up to 2 m/s.
      const error=wrapDelta(t.s,scheduled.s,length)
      const desired=scheduled.speed+Math.max(-2,Math.min(2,(error-scheduled.speed*dt)*2))
      const gap=free(t,vehicles)
      const safe=Math.sqrt(2*brake*Math.max(0,gap-.25))
      const speed=Math.min(safe,desired,t.speed+dt*2,Math.max(0,gap)/dt)
      speeds[t.id]=speed
      t.held=speed<.1?t.held+dt:0
      t.blink=t.held>.6 && t.held<.92
    }
    for(const t of trucks){
      if(t.parked)continue
      t.speed=speeds[t.id]
      t.s=mod(t.s+t.speed*dt,length)
      t.pose=lane.pose(t.s,ground)
    }
  }
  return {trucks,tick,sync}
}
