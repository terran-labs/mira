import { ROAD_WIDTH } from '../terrain/roadConstants'
import type { Road, RoadPoint } from '../terrain/roads'

// Split only the drawing and grading at the seam. Each end continues
// outside the tile for the road shoulder. Never join across the map.
export function roadPieces(points: RoadPoint[], size: number) {
  const roads: Road[] = []
  const xs=new Set<number>(), zs=new Set<number>()
  for(const p of points){
    for (const d of [-32,32]){
      xs.add(-size*Math.floor((p.x+d)/size+.5))
      zs.add(-size*Math.floor((p.z+d)/size+.5))
    }
  }
  for (const u of xs) for (const v of zs) {
    let road: Road | undefined
    const reach = size/2 + 32
    for (let i=0; i<points.length; i++) {
      const {x,y,z}=points[i]
      if (Math.abs(x+u)>reach || Math.abs(z+v)>reach) { road=undefined; continue }
      if (!road) {
        road={kind:'plain',closed:false,width:ROAD_WIDTH,roundedRuts:true,points:[],fords:[]}
        roads.push(road)
      }
      road.points.push({x:x+u,y,z:z+v})
    }
  }
  return roads.filter(r=>r.points.length>1)
}
