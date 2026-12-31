import { Vector3 } from 'three/webgpu'
import type { TownSite } from './roads'

export type Bed = {heightAt(x:number,z:number):number}
type Home = {p:Vector3;i:number;r:number;base:number;spire:boolean}
type Point = (i:number,r:number,y:number)=>Vector3
type Paint = readonly number[]
type Quad = (a:Vector3,b:Vector3,c:Vector3,d:Vector3)=>void
type Kit = {
  point:Point
  face:(color:Paint,...corners:Parameters<Quad>)=>void
  barrier:Quad
  pane:Quad
  dome:(p:Vector3,r:number,h:number,detail:number)=>Generator<void>
  palm:(p:Vector3,h:number,seed:number)=>void
  rosette:(p:Vector3,i:number,size:number)=>void
  ivory:Paint;amber:Paint;cream:Paint;moss:Paint;liner:Paint;litStone:Paint;cyan:Paint
}

// Seat neighbours on a shoulder rather than cutting into the butte.
// Exclude the takeoff square, return bend and both radial streets. Leave
// a full roadway outside the spiral, including at the widest foundation.
export function homeSites(town:TownSite,ground:Bed,point:Point){
  const homes:Home[]=[]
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
        if(bias>=best)continue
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
    if(site)homes.push(site)
  }
  return homes
}

export function* neighbourhood(homes:Home[],kit:Kit,far:boolean,solid:boolean){
  const {point,face,barrier,pane,dome,palm,rosette,ivory,amber,cream,liner,litStone,moss,cyan}=kit
  const up=new Vector3(0,1,0)
  const step=far?16:8
  for(const [n,{p,r,base,spire}] of homes.entries()){
    const at=(i:number,w:number,h:number)=>point(i,w,h).add(p)
    const level=(a:number,y:number,b:number,h:number,color:Paint,hard=true)=>{
      for(let i=0;i<128;i+=step){
        const q=[at(i,a,y),at(i+step,a,y),at(i+step,b,h),at(i,b,h)] as const
        face(color,...q)
        if(hard)barrier(...q)
      }
    }
    yield
    level(r+4,base-p.y,r+3,-13,liner)
    level(r+3,-13,r+2,-12,amber)
    level(r+2,-12,r+1,-10,litStone)
    for(const h of [-10,-5]){
      level(r+1,h,r-.8,h+1,ivory)
      level(r-.8,h+1,r-.8,h+4.2,liner)
      level(r-.8,h+4.2,r+1,h+5,amber)
      if(!far&&!solid)for(let i=0;i<128;i+=8){
        const warm=(i*5+n*7+h*3+64)%11
        const j=i+(warm<6?4:6)
        const low=h+1.68,high=h+3.5
        const tone=warm<3?litStone:warm<7?cream:amber
        const a=at(i,r-.72,low),b=at(j,r-.72,low)
        const c=at(j,r-.72,high),d=at(i,r-.72,high)
        face(tone,a,b,c,d)
        face(tone,a,at(i-1,r-.72,low+.48),at(i-1,r-.72,high-.48),d)
        face(tone,b,at(j+1,r-.72,low+.48),at(j+1,r-.72,high-.48),c)
      }
    }
    level(r+1,0,0,0,moss)
    if(!far&&!solid){
      level(r-1,.07,r-1.7,.07,cream,false)
      for(let i=0;i<128;i+=16)rosette(at(i,r-3,.1),n+i,2.2)
      for(let j=0;j<5;j++)palm(at((j*49+n*5)%128,r*(.18+j*.09),0),r*(.33+j*.086),j+n)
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
