import { BufferGeometry, Float32BufferAttribute, IcosahedronGeometry, Vector3 } from 'three/webgpu'
import { SPACE_BASE_PARTS, SPACE_BASE_FINISH } from '../meshBuilder'
import { painted } from './deck'
import type { Planting } from './alder'
import type { TownSite, Station } from './roads'

type Paint = readonly number[]
const finish=(f:number)=>SPACE_BASE_PARTS.findIndex(p=>p.finish===f)
const stone=finish(SPACE_BASE_FINISH.shell),trim=finish(SPACE_BASE_FINISH.trim)
const glow=SPACE_BASE_PARTS.findIndex(p=>p.surface[2]>1.3)
const leaf=SPACE_BASE_PARTS.findIndex(p=>p.surface[2]===.14)
const rust=[183,93,62,stone], earth=[134,73,49,leaf], ceramic=[255,225,186,trim]
const amber=[255,168,70,glow],cream=[255,231,172,glow]
const moss=[85,145,60,leaf],sage=[115,166,56,leaf],pine=[48,103,66,leaf]
const ivory=[184,196,191,glow],bronze=[183,100,57,trim]
const V=(x:number,y:number,z:number)=>new Vector3(x,y,z)
const raised=(p:Vector3,h:number)=>V(p.x,p.y+h,p.z)
const radius=76, sill=23

// One local frame for the shell, the green terraces and their collision
// surfaces. The streets continue beneath the glass ring to the central court.
function* structure(town:TownSite,far:boolean,climb:Station[],collisionOnly:boolean,ground?:{heightAt(x:number,z:number):number},paintedLeaves=true) {
  const positions:number[]=[],paint:number[]=[],index:number[]=[],panes:number[]=[]
  const solid:number[]=[],triangles:number[]=[]
  const trees:Planting[]=[]
  function barrier(a:Vector3,b:Vector3,c:Vector3,d?:Vector3) {
    if(!collisionOnly)return
    const i=solid.length/3
    for(const p of d?[a,b,c,d]:[a,b,c])solid.push(p.x,p.y,p.z)
    triangles.push(i,i+1,i+2)
    if(d)triangles.push(i,i+2,i+3)
  }
  function face(color:Paint,a:Vector3,b:Vector3,c:Vector3,d?:Vector3) {
    if(collisionOnly)return
    const i=positions.length/3
    for(const p of d?[a,b,c,d]:[a,b,c]){
      positions.push(p.x,p.y,p.z)
      paint.push(...color)
    }
    index.push(i,i+1,i+2)
    if(d)index.push(i,i+2,i+3)
  }
  // Fade only the colour of the reflected strip. Blending the material
  // roles as well would trigger seasonal lamps halfway down the stone.
  function fade(top:Paint,base:Paint,a:Vector3,b:Vector3,c:Vector3,d:Vector3){
    if(collisionOnly)return
    face(top,a,b,c,d)
    const shade=[Math.floor(base[0]*.49),Math.floor(base[1]*.49),Math.floor(base[2]*.49),glow]
    paint.splice(paint.length-8,8,...shade,...shade)
  }
  // Clip each geodesic face against the equator before insetting the
  // pane. The ribs follow the actual pane edges even at the cut.
  const sphere=new IcosahedronGeometry(1,far?3:7)
  try{
    const pos=sphere.getAttribute('position')
    for(let i=0;i<pos.count;i+=3){
      if(i%600===0)yield
      const tri=[0,1,2].map(k=>new Vector3().fromBufferAttribute(pos,i+k))
      const edge:Vector3[]=[]
      for(let j=0;j<3;j++){
        const a=tri[j],b=tri[(j+1)%3]
        if(a.y>=0)edge.push(a)
        if(a.y*b.y<0)edge.push(a.clone().lerp(b,a.y/(a.y-b.y)))
      }
      if(edge.length<3)continue
      const centre=V(0,0,0)
      for(const q of edge){
        q.set(q.x*radius,sill+q.y*88,q.z*radius)
        centre.add(q)
      }
      centre.divideScalar(edge.length)
      barrier(edge[0],edge[1],edge[2],edge[3])
      if(collisionOnly)continue
      const inner=edge.map(p=>p.clone().lerp(centre,far?.032:.045))
      if(!far)for(let j=1;j<inner.length-1;j++){
        for(const q of [inner[0],inner[j],inner[j+1]])panes.push(q.x,q.y,q.z)
      }
      for(let j=0;j<edge.length;j++){
        const k=(j+1)%edge.length
        face(ivory,edge[j],edge[k],inner[k],inner[j])
      }
    }
  }finally{sphere.dispose()}

  const axis=town.axis??{x:1,z:0}
  const ring=[V(axis.z,0,-axis.x)]
  for(let i=1;i<128;i++){
    const {x,z}=ring[i-1]
    ring.push(V(.9987954562051724*x-.049067674327418015*z,0,.049067674327418015*x+.9987954562051724*z))
  }
  const point=(i:number,r:number,y:number)=>{
    const a=ring[(i+128)%128]
    return V(a.x*r,y,a.z*r)
  }
  function course(i:number,j:number,r:number,y:number,s:number,h:number,color:Paint,hard=false){
    const a=point(i,r,y),b=point(j,r,y),c=point(j,s,h),d=point(i,s,h)
    face(color,a,b,c,d)
    if(hard)barrier(a,b,c,d)
  }
  // A tapered rib grows just inside the bank. The branches end at the
  // actual inner lip of each passing deck. Skip the approach streets.
  for(const i of [9,20,40,74,85,96,107,118]){
    const feet:Vector3[]=[]
    for(const s of climb){
      const a=ring[i]
      const x=s.x-town.x,z=s.z-town.z
      if((x-94*a.x)**2+(z-94*a.z)**2>.001)continue
      feet.push(V(x-9*s.out.x,s.y-town.y-9*s.slope-1,z-9*s.out.z))
    }
    if(!feet.length)continue
    yield
    const top=feet[feet.length-1].y
    const side=ring[(i+32)%128]
    const spine=(t:number)=>point(i,80.6+2*t*t,t*(top+6)-6).addScaledVector(side,-16*(1-t)*(1-t))
    function rib(a:Vector3,b:Vector3,w:number,v:number){
      const corners=(p:Vector3,r:number)=>[
        p.clone().addScaledVector(side,r),p.clone().addScaledVector(ring[i],r*.58),
        p.clone().addScaledVector(side,-r),p.clone().addScaledVector(ring[i],-r*.58)]
      const u=corners(a,w),q=corners(b,v)
      for(let k=0;k<4;k++){
        const l=(k+1)%4
        face(k===0||k===3?[235,223,202,leaf]:[206,188,156,leaf],u[k],u[l],q[l],q[k])
        barrier(u[k],u[l],q[l],q[k])
      }
      if(!far){
        const stripe=(p:Vector3,r:number,j:number)=>p.clone().addScaledVector(ring[i],r*.56).addScaledVector(side,j*r*.09)
        face(cream,stripe(a,w,-1),stripe(a,w,1),stripe(b,v,1),stripe(b,v,-1))
      }
    }
    const n=far?4:10
    for(let j=0;j<n;j++)rib(spine(j/n),spine((j+1)/n),3.8-2.75*j/n,3.8-2.75*(j+1)/n)
    for(const p of feet){
      const base=Math.max(0,(p.y-12)/(top+6))
      const origin=spine(base)
      for(const sideSign of [-1,1]){
        const target=p.clone().addScaledVector(side,sideSign*6)
        target.y-=sideSign*.45
        for(let j=0;j<4;j++){
          const curve=(f:number)=>origin.clone().lerp(target,f).addScaledVector(side,sideSign*6*(f*f-f))
          rib(curve(j/4),curve((j+1)/4),1.4-j*.2,1.2-j*.2)
        }
      }
    }
  }
  yield
  const stride=far?4:2
  function post(p:Vector3,r:number,h:number,t:number,color:Paint,n=5){
    if(collisionOnly)return
    for(let k=0;k<n;k++){
      const u=ring[Math.floor(k*128/n)],v=ring[Math.floor((k+1)%n*128/n)]
      face(color,p.clone().addScaledVector(u,r),p.clone().addScaledVector(v,r),
        raised(p,h).addScaledVector(v,t),raised(p,h).addScaledVector(u,t))
    }
  }
  function lantern(p:Vector3) {
    post(p,.48,.25,.37,ceramic)
    post(raised(p,.25),.37,.48,.27,cream)
    post(raised(p,.73),.27,.29,.012,amber)
  }
  function palm(p:Vector3,h:number,seed:number){
    post(p,h*.023,h,.14,bronze)
    const crown=raised(p,h)
    for(let k=0;k<10;k++){
      const a=ring[(k*49+seed*13)%128],side=V(-a.z,0,a.x)
      const radius=h*(.34+.044*(k%5)),rise=h*(.22-k*.025)
      let l=crown,r=crown
      for(let j=1;j<=4;j++){
        const f=j/4
        const q=raised(crown,f*rise+h*.68*f*(1-f)-h*.11*f*f).addScaledVector(a,radius*f)
        const w=j===4?.016:radius*(.14-.021*j)
        const u=q.clone().addScaledVector(side,w),v=q.clone().addScaledVector(side,-w)
        face([sage,pine,moss][(k+seed)%3],l,r,v,u)
        l=u;r=v
      }
    }
  }

  function rosette(p:Vector3,i:number,size:number){
    // A curl of leaves over the edge of the planter, lit from the centre.
    if(collisionOnly)return
    const root=raised(p,.02)
    for(let n=0;n<7;n++){
      const d=ring[(i*5+n*49)%128],w=V(-d.z,0,d.x)
      const h=size*(.44+.15*((i+n)%5))
      const bend=raised(p,h*.63).addScaledVector(d,size*.43)
      const a=bend.clone().addScaledVector(w,size*.22)
      const b=bend.clone().addScaledVector(w,-size*.22)
      const tip=raised(p,h*.48).addScaledVector(d,size*.93)
      face(n%2?sage:moss,root,a,tip,b)
    }
    const bud=raised(root,size*.72)
    face(amber,raised(bud,-size*.27),bud.clone().addScaledVector(ring[i%128],size*.14),
      raised(bud,size*.24),bud.clone().addScaledVector(ring[i%128],-size*.14))
  }
  // Complete rings above traffic. Even the lowest soffit clears the
  // spokes by eight metres. The hub stays open all the way to the sky.
  const ledges = [[76,23,53],[53,28,31],[31,40,20]] as const
  const litStone=[146,78,44,glow], liner=[84,47,34,glow]
  for(const [r,y,inner] of ledges){
    const low=r===76?19.95:r===53?23:28
    for(let i=0;i<128;i+=stride){
      if(i%32===0)yield
      const j=i+stride
      const band=(a:number,h:number,b:number,k:number,color:Paint,hard=false)=>course(i,j,a,h,b,k,color,hard)
      // Inset galleries sit between continuous bands of planted ceramic.
      // The upper terraces meet the lower ones, without a radial end wall.
      band(r-1,low,r-1,y-1.4,liner,true)
      if(!far && r===31){
        for(const h of [y-9,y-5]){
          band(r-.98,h-.45,r+.28,h,litStone,true)
          band(r+.28,h,r+.28,h+.35,cream,true)
          band(r+.28,h+.35,r-1,h+.35,moss,true)
          if(i%4===0)rosette(point(i,r-.34,h+.35),i+h,1.25)
          fade(amber,earth,point(i,r-.94,h-.48),point(j,r-.94,h-.48),point(j,r-.94,h-2.35),point(i,r-.94,h-2.35))
        }
      }
      band(r-1,y-1.4,r,y-.85,litStone,true)
      band(r,y-.85,r,y-.34,cream,true)
      band(r,y-.34,r-.25,y,ceramic,true)
      band(r-.25,y,inner-1,y,moss,true)
      if(r===76)band(inner-1,low,r-1,low,litStone,true)
      if(!far&&!collisionOnly){
        // A walk around the inner gallery with a lit edge on each side.
        if(r===53){
          band(31.6,y+.05,32,y+.05,cream)
          fade([198,119,61,glow],earth,point(i,32,y+.05),point(j,32,y+.05),
            point(j,36.8,y+.05),point(i,36.8,y+.05))
          band(36.8,y+.05,37.1,y+.05,amber)
          if(i%8===0)lantern(point(i,37.55,y))
          rosette(point(i,38.8,y),i,1.05+(i%5)*.24)
        }
        band(r-2,y+.06,r-2.5,y+.06,amber)
        fade([205,137,72,glow],earth,point(i,r-2.5,y+.06),point(j,r-2.5,y+.06),
          point(j,r-6,y+.06),point(i,r-6,y+.06))
        band(r-6,y+.06,r-6.35,y+.06,cream)
        if(i%6===0)lantern(point(i,r-1.55,y))
        if(i%4===0)rosette(point(i,r-7.4,y+.04),i,1.3+i%3*.27)
      }
    }
    if(collisionOnly)continue
    const step=r===76?5:r===53?7:9
    for(let i=0;i<127;i+=step){
      if(i%3===0)yield
      const p=point(i,r-(r===31?9:13)+(i%3),y+.08)
      const h=(r===76?15:r===53?22:31)*(.72+.094*((i+2)%5))
      if(far){
        post(p,h*.07,h*.58,h*.29,pine)
        post(raised(p,h*.58),h*.29,h*.36,.4,moss)
      }else{
        if(paintedLeaves&&(i/step)%4===0)trees.push({x:p.x,y:p.y,z:p.z,height:h})
        else palm(p,h,i)
        if(i%2===0)palm(point(i+1,r-10.5,y+.08),3+i%6,i+1)
      }
    }
    yield
  }

  // A light well at the centre. Draw the reflected amber into the wall,
  // with the same rounded profile all the way around the court.
  for(let i=0;i<128;i+=stride){
    const j=i+stride
    course(i,j,19,19.2,19,40,liner,true)
    for(const h of [20.5,25.25,30,34.75,39.5]){
      course(i,j,19,h-1.3,17.4,h-.38,litStone,true)
      course(i,j,17.4,h-.38,17.4,h+.18,cream,true)
      course(i,j,17.4,h+.18,19,h+.18,moss,true)
      if(!far){
        if(h>21)fade([217,129,54,glow],earth,point(i,18.88,h-1.3),point(j,18.88,h-1.3),
          point(j,18.88,h-4.5),point(i,18.88,h-4.5))
        rosette(point(i,18,h+.18),i+Math.floor(h),.85+(i%5)*.19)
      }
    }
    // Vaulted soffit above the incoming lanes.
    course(i,j,19,19.95,52,19.95,liner,true)
    if(!far)for(const r of [24,36,47,62,72])course(i,j,r,19.9,r+.55,19.9,amber)
  }
  yield
  // Round foundations between the roads, swept out under the first terrace.
  for(const i of [15,46,76,89,102,115]){
    const p=point(i,55,0)
    const pad=(j:number,r:number,y:number)=>point(j,r,y).add(p)
    const profile=[[6,-6],[5,9],[5.4,13],[6,15],[7,17],[10,19.95]]
    for(let j=0;j<128;j+=8){
      for(let k=1;k<profile.length;k++){
        const [r,h]=profile[k-1],[s,t]=profile[k]
        const a=pad(j,r,h),b=pad(j+8,r,h),c=pad(j+8,s,t),d=pad(j,s,t)
        face(k===3?cream:k===5?litStone:rust,a,b,c,d)
        barrier(a,b,c,d)
      }
    }
  }

  // Slender ceramic needles carry blue lanterns through the crown.
  for(const [i,h] of [[90,148],[109,123]]){
    const foot=point(i,25,0)
    const profile=[[1.9,40],[1.32,54],[.78,h-25],[2,h-23],[1.45,h-14],[.76,h-13],[.06,h]]
    for(let k=1;k<profile.length;k++){
      const [r,a]=profile[k-1],[s,b]=profile[k]
      const at=(j:number,r:number,y:number)=>point(j,r,y).add(foot)
      for(let j=0;j<128;j+=16){
        const u=at(j,r,a),v=at(j+16,r,a),w=at(j+16,s,b),x=at(j,s,b)
        face(k===4?[75,243,255,glow]:k===3||k===5?amber:ivory,u,v,w,x)
        barrier(u,v,w,x)
      }
    }
  }
  // One additive layer for the warmth held in the panes and the pool of
  // light on the actual sand. Depth testing masks it behind the road.
  const light:number[]=[]
  for(let i=1;i<panes.length;i+=3){
    const h=1-(panes[i]-sill)/88
    const w=.055+.57*h*h*h*h
    light.push(w,w*.45,w*.103)
  }
  if(!far&&ground){
    const spill=(i:number,r:number,w:number)=>{
      const p=point(i,r,0)
      panes.push(p.x,ground.heightAt(town.x+p.x,town.z+p.z)-town.y+.32,p.z)
      light.push(w,w*.35,w*.085)
    }
    for(let i=0;i<128;i++)for(const [r,s,a,b] of [[52,72,.02,.24],[72,78,.24,.42],[78,85,.42,.13],[85,96,.13,0]]){
      if(i%16===0&&r===52)yield
      spill(i,r,a);spill(i+1,r,a);spill(i+1,s,b)
      spill(i,r,a);spill(i+1,s,b);spill(i,s,b)
    }
  }
  yield
  return {positions,paint,index,panes,light,trees,solid,triangles}
}

// Even a remote driver standing on the roof needs the full collision
// surface at entry. No private materials, foliage or panes in this pass.
export function* gardenHull(town:TownSite,climb:Station[]){
  const {solid,triangles}=yield* structure(town,false,climb,true)
  return {solid:new Float32Array(solid),triangles:new Uint32Array(triangles)}
}

export function* garden(town:TownSite,far:boolean,climb:Station[],ground?:{heightAt(x:number,z:number):number},paintedLeaves=true){
  const {positions,paint,index,panes,light,trees}=yield* structure(town,far,climb,false,ground,paintedLeaves)
  const glass=new BufferGeometry()
  glass.setAttribute('position',new Float32BufferAttribute(panes,3))
  glass.setAttribute('color',new Float32BufferAttribute(light,3))
  return {shell:painted(positions,paint,index).geometry,glass,trees}
}
