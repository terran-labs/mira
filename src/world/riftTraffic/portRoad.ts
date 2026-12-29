import { wrapDelta, wrapDistance } from '../../../shared/wrap'
import type { HeightSampler } from '../terrain/sampler'
import { distance, pathfinder, smooth, type Point } from './tracks'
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
    const line=search(start,junction,8,9,new Set(),.36)
    if(!line || line.length<6)continue
    line[0]=start
    line[line.length-1]=junction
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
    if(valid && length<d(town,port)*1.8)return {side,points,join}
  }
}
