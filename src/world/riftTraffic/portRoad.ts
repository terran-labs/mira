import { wrapDelta, wrapDistance } from '../../../shared/wrap'
import type { HeightSampler } from '../terrain/sampler'
import { distance, offset, pathfinder, separated, smooth, type Point } from './tracks'
import { portLane } from './tour'
import type { Pad } from './apron'

export interface PortRoad {
  side: number
  points: Point[]
  join: number
}

/** Find a saddle from the side avenue to the existing port approach.
 * The two end points are fixed. The middle stays in one unwrapped image. */
export function portRoad(ground:HeightSampler, town:Point, yaw:number, port:Point, pad:Pad,
  canyon:Point[], portStop:number, clear:(x:number,z:number,r:number)=>boolean):PortRoad|undefined {
  const {size}=ground.data
  const d=(a:Point,b:Point)=>wrapDistance(a.x,a.z,b.x,b.z,size)
  const u=Math.cos(yaw),v=-Math.sin(yaw)
  let join=portStop-20
  while(join>0 && d(canyon[join],port)<124)join--
  if(join<4)return
  const junction=canyon[join]
  // Approach the gate from the outside of the inbound lane. A shortest
  // path to the centre of the road can cross the returning convoy.
  const after=canyon[join+1],lengthToNext=distance(junction,after)
  const dx=(after.x-junction.x)/lengthToNext,dz=(after.z-junction.z)/lengthToNext
  const approach=offset(junction,dx,dz,0,24)
  const n=Math.round(size/8),avoid=new Set<number>()
  for(let i=portStop;i<canyon.length-39;i++){
    const x=Math.round(canyon[i].x/8)+n/2,z=Math.round(canyon[i].z/8)+n/2
    for(let j=-1;j<=1;j++)for(let k=-1;k<=1;k++)
      avoid.add(((z+j+n)%n)*n+(x+k+n)%n)
  }
  const preferred=wrapDelta(town.x,port.x,size)*u+wrapDelta(town.z,port.z,size)*v<0?-1:1
  const pass=(x:number,z:number,r:number)=>{
    if(!clear(x,z,r)||d(town,{x,z})<101||d(pad,{x,z})<25||d(port,{x,z})<95)return false
    // Reject a steep cross slope here instead of carving a wall beside a truck.
    const h=ground.heightAt(x,z)
    return Math.abs(h-ground.heightAt(x+8,z))<6 && Math.abs(h-ground.heightAt(x-8,z))<6 &&
      Math.abs(h-ground.heightAt(x,z+8))<6 && Math.abs(h-ground.heightAt(x,z-8))<6
  }
  const search=pathfinder(ground,pass)
  for(const side of [preferred,-preferred]){
    const spoke=(r:number)=>({x:town.x+side*r*u,z:town.z+side*r*v})
    const start=spoke(112)
    if(!pass(start.x,start.z,9))continue
    const line=search(start,approach,8,9,new Set(avoid),.36)
    if(!line || line.length<6)continue
    line[0]=start
    line[line.length-1]=approach
    line.push(offset(junction,dx,dz,0,16),offset(junction,dx,dz,0,8),junction)
    for(let i=1;i<line.length;i++){
      const p=line[i-1], q=line[i]
      line[i]={x:p.x+wrapDelta(p.x,q.x,size),z:p.z+wrapDelta(p.z,q.z,size)}
    }
    const points=smooth([spoke(80),spoke(88),spoke(96),spoke(104),...line],3)
    let length=0,valid=true
    for(let i=1;i<points.length;i++){
      const p=points[i],q=points[i-1]
      length+=distance(p,q)
      if(!clear(p.x,p.z,6) || (i>5 && d(p,town)<105)) { valid=false;break }
    }
    if(!valid || length>=d(town,port)*1.8)continue
    const link={side,points,join}
    const lane=portLane(link,canyon,size)
    if(lane.some(p=>!clear(p.x,p.z,3)))continue
    // Continue from the gate along the canyon road towards town. The
    // hub closes the loop on a deck, not on this strip of ground.
    const end=lane[lane.length-1],gate=canyon[join+3]
    for(let i=join+4;i<canyon.length-39;i++){
      lane.push({x:end.x+(canyon[i].x-gate.x),z:end.z+(canyon[i].z-gate.z)})
    }
    if(separated(lane,size,false))return link
  }
}
