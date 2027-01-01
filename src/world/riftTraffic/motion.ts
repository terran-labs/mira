import { wrapDelta } from '../../../shared/wrap'
import type { TrafficPlan } from './plan'
import { distance, offset } from './tracks'
import type { Course, Guide } from './tour'

const mod=(s:number,n:number)=>s-n*Math.floor(s/n)
type Ground=(x:number,z:number,referenceY?:number)=>number

export class Lane {
  readonly length:number
  readonly at:number[]=[0]
  private readonly path:Guide[]
  constructor(readonly plan:TrafficPlan,readonly course:Course=plan,readonly size=0) {
    const path:Guide[]=this.path=[]
    // A lap can wind once around the planet. Lift every segment into the
    // previous point's image, including the final return to the start.
    for(let i=0;i<=course.points.length;i++) {
      const p=course.points[i%course.points.length],a=path[i-1]
      const b=a&&size?{x:a.x+wrapDelta(a.x,p.x,size),z:a.z+wrapDelta(a.z,p.z,size),y:p.y}:p
      path.push(b)
      if(i)this.at.push(this.at[i-1]+distance(a,b))
    }
    this.length=this.at[path.length-1]
  }
  sample(s:number):Guide {
    s=mod(s,this.length)
    const path=this.path
    let a=0,b=path.length-1
    while(b-a>1) {
      const m=(a+b)>>1
      if(this.at[m]<=s)a=m
      else b=m
    }
    const f=(s-this.at[a])/(this.at[b]-this.at[a]), p=path[a],q=path[b]
    return {x:p.x+(q.x-p.x)*f,z:p.z+(q.z-p.z)*f,
      y:p.y===undefined||q.y===undefined?undefined:p.y+(q.y-p.y)*f}
  }
  pose(s:number,ground:Ground,parked=false){
    const p=this.sample(s),a=this.sample(s-2),b=this.sample(s+2)
    if(this.size){
      b.x=a.x+wrapDelta(a.x,b.x,this.size)
      b.z=a.z+wrapDelta(a.z,b.z,this.size)
    }
    const len=distance(a,b)||1,dx=(b.x-a.x)/len,dz=(b.z-a.z)/len
    // The inside of either end loop is a parking court.
    const bay=parked&&s===this.at[this.course.townStop]?this.course.bay:undefined
    const {x,z}=bay??(parked?offset(p,dx,dz,0,-8):p)
    const front=ground(x+dx*1.85,z+dz*1.85,p.y),rear=ground(x-dx*1.85,z-dz*1.85,p.y)
    const roll=Math.atan2(ground(x-dz,z+dx,p.y)-ground(x+dz,z-dx,p.y),2)
    return {x,z,y:(front+rear)/2,dx,dz,pitch:Math.atan2(front-rear,3.7),roll}
  }
}
