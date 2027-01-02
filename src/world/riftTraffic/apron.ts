import { wrapCoord, wrapDistance } from '../../../shared/wrap'
import { MAX_CUT_FILL, SIDE_GRADE } from '../architecture/siteGrading'
import type { TerrainData } from '../terrain/generate'
import { MAX_GRADE } from '../terrain/roadConstants'
import type { HeightSampler } from '../terrain/sampler'
import { townAxis, type Point } from './tracks'

export type Pad = Point & { y: number }
type Blocked = (x:number,z:number,r:number)=>boolean

// The surface, including the rim, is made of grid triangles. Cover their
// outer vertices too so no part of a pad tilts between two samples.
export function surface(data:TerrainData, p:Point, radius:number) {
  const n=data.resolution, cell=data.cell, half=data.size/2
  const vertices:number[]=[]
  const margin=radius+cell*Math.SQRT2
  let lo=Infinity,hi=-Infinity
  for(let j=Math.ceil((p.z-margin+half)/cell);j<=(p.z+margin+half)/cell;j++){
    for(let i=Math.ceil((p.x-margin+half)/cell);i<=(p.x+margin+half)/cell;i++){
      const dx=Math.max(0,Math.abs(i*cell-half-p.x)-cell)
      const dz=Math.max(0,Math.abs(j*cell-half-p.z)-cell)
      if(dx*dx+dz*dz>radius*radius)continue
      const k=((j+n-1)%(n-1))*n+(i+n-1)%(n-1)
      vertices.push(k)
      lo=Math.min(lo,data.heights[k])
      hi=Math.max(hi,data.heights[k])
    }
  }
  return {centre:{...p,y:Math.fround((lo+hi)/2)},vertices,relief:hi-lo,radius}
}

export function townLanding(ground:HeightSampler, town:Point, road:Point[], blocked:Blocked) {
  const {size}=ground.data
  // Face the incoming traffic. Leave room for the lamps, rails and ramp.
  const entry=road.find(p=>wrapDistance(p.x,p.z,town.x,town.z,size)>=124)
  if(!entry)return
  const axis=townAxis(town)
  const yaw=axis??Math.atan2(wrapCoord(entry.x-town.x,size),wrapCoord(entry.z-town.z,size))
  // Include the lane shoulder and the outer vertices of every pad cell.
  const margin=10+8+ground.data.cell*Math.SQRT2+1
  // The surveyed town reserves this one cylinder through its roofline.
  const sides=axis===undefined?[26,-26,36,-36,48,-48,60,-60]:[30]
  for(const reach of axis===undefined?[148,136,125]:[125])for(const side of sides){
    const x=wrapCoord(town.x+reach*Math.sin(yaw)+side*Math.cos(yaw),size)
    const z=wrapCoord(town.z+reach*Math.cos(yaw)-side*Math.sin(yaw),size)
    if(blocked(x,z,16)||road.some(p=>wrapDistance(p.x,p.z,x,z,size)<margin))continue
    const pad=surface(ground.data,{x,z},10)
    // The pad's grading skirt also has to fit outside the last houses.
    if(axis===undefined && Math.hypot(reach,side)<130 &&
      Math.abs(pad.centre.y-ground.heightAt(town.x,town.z))>6)continue
    if(pad.relief<=MAX_CUT_FILL)return pad
  }
}

// Clamp the road on approach. The two bounds rise at the grade limit
// on either axis, so taking the nearer one cannot introduce a step.
export function apron(data:TerrainData, heights:Float32Array, road:Float32Array,
  pad:ReturnType<typeof surface>, protectedAt:Blocked) {
  const {centre:p,radius}=pad
  const rise=MAX_GRADE/Math.SQRT2
  const half=data.size/2,n=data.resolution
  // Outside the apron strip only through lanes need testing. The
  // shuttle has its own ramp and never reshapes a through lane.
  for(let row=0;row<n;row++){
    const z=row*data.cell-half
    const far=Math.abs(wrapCoord(z-p.z,data.size))>radius+32
    if(far&&radius===10)continue
    for(let col=0;col<n;col++){
      const i=row*n+col
      const inLane=road[i]<=8
      if(inLane ? radius===10 : far)continue
      const x=col*data.cell-half
      const d=wrapDistance(p.x,p.z,x,z,data.size)-radius-data.cell*Math.SQRT2
      const limit=Math.max(0,d)*(inLane?rise:SIDE_GRADE)
      const delta=heights[i]-p.y
      if(Math.abs(delta)<=limit || (!inLane&&d>24) || protectedAt(x,z,1))continue
      heights[i]=p.y+Math.sign(delta)*limit
      // Carry the edge into the existing road shoulder. Distances also
      // keep the scattered stones off the two level surfaces.
      road[i]=Math.min(road[i],Math.max(0,d))
    }
  }
  for(const i of pad.vertices)if(heights[i]!==p.y)return false
  return true
}
