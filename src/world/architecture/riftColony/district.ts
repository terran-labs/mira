import { Vector3 } from 'three/webgpu'
import { wrapCoord, wrapDelta } from '../../../../shared/wrap'
import { ROAD_FLAT_HALF, ROAD_WIDTH } from '../../terrain/roadConstants'
import type { Road } from '../../terrain/roads'
import type { TownSite } from './roads'

export type Bed = {
  heightAt(x:number,z:number):number
  data?: {
    size:number
    resolution?: number
    cell?: number
    roads?: readonly Road[]
    roadDist?: Float32Array
    riftTraffic?: {points:readonly {x:number;z:number}[]}
  }
}
export type Home = {p:Vector3;i:number;r:number;base:number;spire:boolean}
type Point = (i:number,r:number,y:number)=>Vector3
type Paint = readonly number[]
type Quad = (a:Vector3,b:Vector3,c:Vector3,d:Vector3)=>void
type Kit = {
  point:Point
  face:(color:Paint,...corners:Parameters<Quad>)=>void
  wall:(a:Vector3,b:Vector3,c:Vector3,d:Vector3,seed:number)=>void
  barrier:Quad
  pane:Quad
  dome:(p:Vector3,r:number,h:number,detail:number)=>Generator<void>
  palm:(p:Vector3,h:number,seed:number,small?:boolean)=>void
  rosette:(p:Vector3,i:number,size:number)=>void
  ivory:Paint;amber:Paint;cream:Paint;moss:Paint;liner:Paint;litStone:Paint;cyan:Paint
}

// Guard ALL Rift roadways: truck/shuttle tracks (`riftTraffic`), EVERY planet road
// polyline (`data.roads`), AND the terrain `data.roadDist` grid so no structure ever
// sits on a planet road or its graded shoulder (#2086).
function roadClearance(town:TownSite,data:Bed['data']){
  const lanes:{x:number;z:number;dx:number;dz:number;lengthSq:number;pad:number}[]=[]
  const size=data?.size??2048
  const half=size*0.5
  const addSegment=(ax:number,az:number,bx:number,bz:number,pad:number)=>{
    const x=wrapDelta(town.x,ax,size),z=wrapDelta(town.z,az,size)
    const dx=wrapDelta(ax,bx,size),dz=wrapDelta(az,bz,size)
    const lengthSq=dx*dx+dz*dz
    if(!(lengthSq>1e-6))return
    // The furthest house is 188 m out with at most 36 m + road half-width clearance.
    if(Math.abs(x)>248+Math.abs(dx)||Math.abs(z)>248+Math.abs(dz))return
    lanes.push({x,z,dx,dz,lengthSq,pad})
  }
  if(data?.riftTraffic){
    const {points}=data.riftTraffic
    for(let i=1;i<points.length;i++){
      addSegment(points[i-1].x,points[i-1].z,points[i].x,points[i].z,9)
    }
    if(points.length>=3){
      const first=points[0],last=points[points.length-1]
      const cdx=wrapDelta(last.x,first.x,size),cdz=wrapDelta(last.z,first.z,size)
      if(cdx*cdx+cdz*cdz<=140*140)addSegment(last.x,last.z,first.x,first.z,9)
    }
  }
  if(data?.roads){
    for(const road of data.roads){
      const pts=road.points
      if(!pts||pts.length<2)continue
      // Four metres stepped footing + flat road half-width + two metres shoulder safety margin.
      const pad=Math.max((road.width||ROAD_WIDTH)*0.5,ROAD_FLAT_HALF)+6
      for(let i=1;i<pts.length;i++){
        addSegment(pts[i-1].x,pts[i-1].z,pts[i].x,pts[i].z,pad)
      }
      if(road.closed&&pts.length>=3){
        addSegment(pts[pts.length-1].x,pts[pts.length-1].z,pts[0].x,pts[0].z,pad)
      }
    }
  }
  const roadDist=data?.roadDist
  const res=data?.resolution??0
  const cell=data?.cell??(res>1?size/(res-1):4)
  const invCell=cell>0?1/cell:0
  const hasRoadDist=Boolean(roadDist&&res>=2&&roadDist.length>=res*res&&invCell>0)
  const minGridDist=(wxRaw:number,wzRaw:number)=>{
    if(!hasRoadDist||!roadDist)return 64
    const wx=wrapCoord(wxRaw,size),wz=wrapCoord(wzRaw,size)
    const gx=(wx+half)*invCell,gz=(wz+half)*invCell
    const maxIdx=res-2
    const ix=gx<=0?0:gx>maxIdx?maxIdx:gx|0
    const iz=gz<=0?0:gz>maxIdx?maxIdx:gz|0
    const base=iz*res+ix
    return Math.min(roadDist[base],roadDist[base+1],roadDist[base+res],roadDist[base+res+1])
  }
  return (p:Vector3,r:number)=>{
    for(const lane of lanes){
      const width=r+lane.pad
      const u=p.x-lane.x,v=p.z-lane.z
      const t=Math.max(0,Math.min(1,(u*lane.dx+v*lane.dz)/lane.lengthSq))
      const x=u-t*lane.dx,z=v-t*lane.dz
      if(x*x+z*z<width*width)return false
    }
    if(hasRoadDist){
      const cx=town.x+p.x,cz=town.z+p.z
      const footing=r+4
      const threshold=ROAD_FLAT_HALF+1.5
      if(minGridDist(cx,cz)<threshold)return false
      const rings=Math.max(1,Math.ceil(footing/7))
      for(let ri=1;ri<=rings;ri++){
        const rad=footing*ri/rings
        const samples=Math.max(8,Math.ceil(2*Math.PI*rad/6))
        for(let k=0;k<samples;k++){
          const a=k*2*Math.PI/samples
          if(minGridDist(cx+Math.cos(a)*rad,cz+Math.sin(a)*rad)<threshold)return false
        }
      }
    }
    return true
  }
}

// Seat neighbours on a shoulder rather than cutting into the butte.
// Exclude the takeoff square, return bend and both radial streets. Leave
// a full roadway outside the spiral, including at the widest foundation.
export function homeSites(town:TownSite,ground:Bed,point:Point){
  const homes:Home[]=[]
  const clear=roadClearance(town,ground.data)
  for(const [wish,r,d] of [[14,27,149],[43,23,142],[99,24,137],[24,17,131],[81,20,146],[112,15,134],[52,13,158]]){
    let best=Infinity,site:Home|undefined
    for(let i=6;i<=122;i+=2){
      if(i>=53&&i<=72)continue
      for(const dist of [d,126+r,166,188]){
        if(dist<116+r)continue
        const p=point(i,dist,0)
        if(point(32,1,0).dot(p)**2<(r+20)**2 || (i<64&&point(0,1,0).dot(p)**2<(r+20)**2))continue
        if(i>34&&i<64 && point(32,1,0).dot(p)<74+r)continue
        if(homes.some(q=>(q.p.x-p.x)**2+(q.p.z-p.z)**2<(q.r+r+15)**2))continue
        const off=Math.abs(wish-i)
        const bias=Math.min(off,128-off)*.64+Math.abs(dist-d)*.14
        if(bias>=best||!clear(p,r))continue
        const bed=ground.heightAt(town.x+p.x,town.z+p.z)-town.y
        let low=bed,high=bed
        for(let k=0;k<128;k+=16){
          const edge=point(k,r,0).add(p)
          const y=ground.heightAt(town.x+edge.x,town.z+edge.z)-town.y
          low=Math.min(low,y)
          high=Math.max(high,y)
        }
        const cost=bias+(high-low)*.68+Math.abs(high)*.48
        if(cost>=best)continue
        best=cost
        p.y=Math.max(19,high+10)+r*.21
        site={i,p,r,base:low-5,spire:r>=23}
      }
    }
    if(site){
      // Check the actual outer footing after choosing the house. A
      // cliff can drop away between two of the eight survey samples.
      for(let k=0;k<128;k+=2){
        const q=point(k,r+4,0).add(site.p)
        site.base=Math.min(site.base,ground.heightAt(town.x+q.x,town.z+q.z)-town.y-3)
      }
      homes.push(site)
    }
  }
  return homes
}

export function* neighbourhood(homes:Home[],kit:Kit,far:boolean,solid:boolean){
  const {point,face,wall,barrier,pane,dome,palm,rosette,ivory,amber,cream,liner,litStone,moss,cyan}=kit
  const up=new Vector3(0,1,0)
  const step=far?16:8
  for(const [n,{p,r,base,spire}] of homes.entries()){
    const at=(i:number,w:number,h:number)=>point(i,w,h).add(p)
    const level=(a:number,y:number,b:number,h:number,color:Paint,hard=true)=>{
      for(let i=0;i<128;i+=step){
        const q=[at(i,a,y),at(i+step,a,y),at(i+step,b,h),at(i,b,h)] as const
        if(!far&&!solid&&color===liner&&Math.abs(h-y)<=3.21)wall(...q,Math.abs(i+101+n*7+Math.floor(y*3)))
        else face(color,...q)
        if(hard)barrier(...q)
      }
    }
    yield
    // Terraces continue into the sand on the uphill side. Subdivide
    // the descent itself so even a home perched on a bluff has no drum.
    const depth=p.y-base-10
    const steps=1+Math.floor(depth/3)
    for(let j=0;j<steps;j++){
      const h=-10-j*depth/steps,w=r+1+3*j/steps
      level(w,h,w+3/steps,h-.32,j%3?litStone:amber)
      level(w+3/steps,h-depth/steps,w+3/steps,h-.32,liner)
    }
    for(const h of [-10,-5]){
      level(r+1,h,r-.8,h+1.15,ivory)
      level(r-.8,h+1.15,r-.8,h+4.1,liner)
      level(r-.8,h+4.1,r+1,h+5,amber)
    }
    level(r+1,0,r*.73,0,moss)
    level(r*.73,0,r*.58,1.35,litStone)
    level(r*.58,1.35,r*.57,1.64,amber)
    level(r*.57,1.64,0,1.64,moss)
    if(!far&&!solid){
      level(r*.92,.045,r*.9,.045,cream,false)
      level(r*.90,.045,r*.76,.045,litStone,false)
      level(r*.76,.045,r*.73,.045,amber,false)
      for(let j=0;j<10;j++){
        const i=(j*49+n*5)%128
        const outer=j>=6
        const p=at(i,r*(outer?.96:.22+.061*j),outer?.06:1.64)
        if(outer)rosette(p,n+i,r*.11)
        else palm(p,r*(.4+.052*((3*j+n)%6)),j+n,true)
      }
    }else if(far){
      level(r*.71,0,r*.4,r*.52,moss,false)
      level(r*.4,r*.52,0,r*.64,moss,false)
    }
    yield* dome(p,r,r*.93,far?0:2)
    if(spire){
      const h=r*1.94
      level(1.5,0,.54,h,ivory)
      level(.54,h,1.5,h+1.4,amber)
      level(1.5,h+1.4,.68,h+7,cyan)
      level(.68,h+7,.04,h+15,ivory)
    }
  }

  // Each short street joins an earlier home or passes through a gap
  // between turns. Rise above the low turn, stay under the high one.
  function tube(a:Vector3,b:Vector3){
    const side=new Vector3(b.z-a.z,0,a.x-b.x).normalize()
    const at=(t:number,u:number,y:number)=>a.clone().lerp(b,t).addScaledVector(side,u).addScaledVector(up,y)
    const arc=[[-2.5,0],[-2.5,2],[-1.6,3.6],[0,4.1],[1.6,3.6],[2.5,2],[2.5,0],[-2.5,0]]
    const strips=far?1:Math.floor(a.distanceTo(b)/10)+1
    for(let j=1;j<arc.length;j++){
      const [u,y]=arc[j-1],[w,h]=arc[j]
      const band=(t:number,v:number)=>[at(t,u,y),at(v,u,y),at(v,w,h),at(t,w,h)] as const
      barrier(...band(0,1))
      if(j===7)face(litStone,...band(0,1))
      else{
        if(!far&&!solid)pane(...band(0,1))
        for(let k=0;k<strips;k++)face(ivory,...band(k/strips,(k+.044)/strips))
      }
    }
    for(const s of [-1,1])face(cream,at(0,s*2.5,0),at(1,s*2.5,0),at(1,s*2.5,.57),at(0,s*2.5,.57))
  }
  const connected:Home[]=[]
  for(const home of homes){
    const {p,i,r}=home
    let dest:Home|undefined,best=Infinity
    for(const q of connected){
      const delta=Math.abs(i-q.i)
      const dist=p.distanceTo(q.p)
      if(Math.min(delta,128-delta)<=18 && dist<best){dest=q;best=dist}
    }
    if(dest){
      const dir=dest.p.clone().sub(p).setY(0).normalize()
      tube(p.clone().addScaledVector(dir,r-2),dest.p.clone().addScaledVector(dir,2-dest.r))
    }else{
      const y=i>70?38:i<22?21:24
      const knee=point(i,111,y)
      tube(point(i,73,y),knee)
      tube(knee,point(i,Math.sqrt(p.x*p.x+p.z*p.z)-r+2,p.y))
    }
    connected.push(home)
    yield
  }
}
