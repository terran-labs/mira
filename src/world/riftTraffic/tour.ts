import { wrapDistance } from '../../../shared/wrap'
import type { townRoutes } from '../architecture/riftColony/roads'
import type { TrafficPlan } from './plan'
import { distance, offset, type Point } from './tracks'

export type Streets = ReturnType<typeof townRoutes>
export type Guide = Point & { y?: number }
export interface Course {
  points: Guide[]
  townStop: number
  portStop: number
  bay?: Point
}

const lane = 3.6

/** Use the same deck paths as the town collider. Height distinguishes
 * consecutive laps of the spiral, even where their X and Z coincide. */
function sideOf(line: Guide[], side: number): Guide[] {
  return line.map((p,i) => {
    const a=line[Math.max(0,i-1)], b=line[Math.min(line.length-1,i+1)]
    const d=distance(a,b)
    return {...offset(p,(b.x-a.x)/d,(b.z-a.z)/d,0,side),y:p.y}
  })
}

export function lookout(streets: Streets): Course {
  const centre=streets.climb.slice(1)
  const points=sideOf(centre,lane)
  // Use the launch loop above and turn on the takeoff square below.
  function turn(end:typeof centre[number], from:Point, reach:number) {
    const len=distance(end,from), dx=(end.x-from.x)/len, dz=(end.z-from.z)/len
    for(let i=1;i<24;i++){
      const t=i*Math.PI/24, s=Math.sin(t)
      points.push({...offset(end,dx,dz,reach*s,Math.cos(t)*(lane+5*s*s)),y:end.y})
    }
  }
  const end=centre[centre.length-1]
  const before=centre[centre.length-2]
  const d=distance(end,before)
  const x=(end.x-before.x)/d,z=(end.z-before.z)/d
  for(const sign of [1,-1]){
    if(sign<0)points.push(...streets.loop.slice().reverse())
    for(let i=1;i<29;i++){
      const along=sign>0?i*4:116-i*4
      const t=Math.max(0,(along-76)/40)
      points.push({...offset(end,x,z,along,sign*(lane+(30-lane)*t*t*(3-2*t))),y:end.y})
    }
  }
  points.push(...sideOf(centre,-lane).reverse())
  turn(centre[0],centre[1],6)
  return {points,townStop:0,portStop:0}
}

/** Return through the canyon after the port and solar field loop. */
export function townCircuit(plan: TrafficPlan, streets: Streets, size: number): Course {
  const {points:road,town}=plan
  const c=Math.cos(town.yaw),s=Math.sin(town.yaw)
  const local=(x:number,z:number)=>({x:town.x+x*c+z*s,z:town.z+z*c-x*s,y:town.y+12})
  const at=(p:Point)=>wrapDistance(p.x,p.z,town.x,town.z,size)
  const entry=sideOf(streets.entry,-lane).slice(1)
  // The canyon is the only road out. Visit the right spoke before
  // returning to the canyon, leaving the rear of the hub to the lookout.
  const end=road.findIndex(p=>at(p)>at(entry[entry.length-1])+1)
  const through=road.slice(end,plan.townStop-19-end)
  const points:Guide[]=[...sideOf(streets.entry,lane).slice(1),...through,...entry.reverse()]
  const townStop=points.length
  // Concentric quarter circles join the two avenues without crossing.
  const corner=(radius:number,i:number)=>{
    const angle=i*Math.PI/32
    return local(16-radius*Math.cos(angle),16-radius*Math.sin(angle))
  }
  for(let i=1;i<16;i++)points.push(corner(16-lane,i))
  // Open the lanes slowly for a semicircle inside the guard rails.
  const right=streets.right.slice(1).filter(p=>at(p)<78)
  const reach=at(right[right.length-1]), turn=5
  const row=(side:number)=>right.map(p=>{
    const x=at(p), gap=lane+(turn-lane)*Math.max(0,(x-40)/(reach-40))
    return {...local(x,side*gap),y:p.y}
  })
  points.push(...row(1))
  for(let i=1;i<24;i++){
    const t=i*Math.PI/24
    points.push({...local(reach+turn*Math.sin(t),turn*Math.cos(t)),y:right[right.length-1].y})
  }
  points.push(...row(-1).reverse())
  for(let i=15;i>0;i--)points.push(corner(16+lane,i))
  return {points,townStop,portStop:entry.length+plan.portStop-end,bay:local(-12,-5)}
}
