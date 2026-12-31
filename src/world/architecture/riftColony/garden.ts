import { BufferGeometry, Float32BufferAttribute, IcosahedronGeometry, Vector3 } from 'three/webgpu'
import { SPACE_BASE_PARTS, SPACE_BASE_FINISH } from '../meshBuilder'
import { painted } from './deck'
import type { Planting } from './alder'
import type { TownSite } from './roads'

type Paint = readonly number[]
const finish=(f:number)=>SPACE_BASE_PARTS.findIndex(p=>p.finish===f)
const stone=finish(SPACE_BASE_FINISH.shell),trim=finish(SPACE_BASE_FINISH.trim)
const glow=SPACE_BASE_PARTS.findIndex(p=>p.surface[2]>1)
const leaf=SPACE_BASE_PARTS.findIndex(p=>p.surface[2]===.14)
const rust=[168,77,52,stone], earth=[90,48,41,stone], ceramic=[255,225,186,trim]
const amber=[255,168,70,glow],cream=[255,226,157,glow],blue=[109,224,230,glow]
const moss=[85,127,53,leaf],sage=[131,173,63,leaf],pine=[48,103,66,leaf]
const ivory=[167,173,157,glow],bronze=[183,100,57,trim]
const V=(x:number,y:number,z:number)=>new Vector3(x,y,z)
const raised=(p:Vector3,h:number)=>V(p.x,p.y+h,p.z)
const radius=76, sill=23

// One local frame for the shell, the green terraces and their collision
// surfaces. The streets continue beneath the glass ring to the central court.
export function* garden(town:TownSite,far:boolean) {
  const positions:number[]=[],paint:number[]=[],index:number[]=[],panes:number[]=[]
  const solid:number[]=[],triangles:number[]=[]
  const trees:Planting[]=[]
  function barrier(a:Vector3,b:Vector3,c:Vector3,d?:Vector3) {
    if(far)return
    const i=solid.length/3
    for(const p of d?[a,b,c,d]:[a,b,c])solid.push(p.x,p.y,p.z)
    triangles.push(i,i+1,i+2)
    if(d)triangles.push(i,i+2,i+3)
  }
  function face(color:Paint,a:Vector3,b:Vector3,c:Vector3,d?:Vector3) {
    const i=positions.length/3
    for(const p of d?[a,b,c,d]:[a,b,c]){
      positions.push(p.x,p.y,p.z)
      paint.push(...color)
    }
    index.push(i,i+1,i+2)
    if(d)index.push(i,i+2,i+3)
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
      const inner=edge.map(p=>p.clone().lerp(centre,far?.042:.061))
      barrier(edge[0],edge[1],edge[2],edge[3])
      for(let j=1;j<inner.length-1;j++){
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
  const stride=far?4:1
  for(let i=0;i<128;i+=stride){
    const j=i+stride
    course(i,j,75,20,77,20,amber,true)
    course(i,j,77,20,77,22,rust,true)
    course(i,j,77,22,76,23,cream,true)
    course(i,j,76,23,75,23,ceramic,true)
    course(i,j,75,23,75,20,amber,true)
  }
  yield
  function post(p:Vector3,r:number,h:number,t:number,color:Paint,n=5){
    for(let k=0;k<n;k++){
      const u=ring[Math.floor(k*128/n)],v=ring[Math.floor((k+1)%n*128/n)]
      face(color,p.clone().addScaledVector(u,r),p.clone().addScaledVector(v,r),
        raised(p,h).addScaledVector(v,t),raised(p,h).addScaledVector(u,t))
    }
  }
  function lantern(p:Vector3) {
    post(p,.14,1.35,.09,bronze,4)
    post(raised(p,1.35),.1,.42,.42,amber,4)
    post(raised(p,1.77),.42,.57,.06,cream,4)
  }
  function palm(p:Vector3,h:number,seed:number){
    post(p,h*.032,h,.19,bronze)
    const crown=raised(p,h)
    for(let k=0;k<10;k++){
      const a=ring[(k*49+seed*13)%128],side=V(-a.z,0,a.x)
      const radius=h*(.32+.038*(k%5)),rise=h*(.22-k*.025)
      let l=crown,r=crown
      for(let j=1;j<=4;j++){
        const f=j/4
        const q=raised(crown,f*rise+h*.68*f*(1-f)-h*.11*f*f).addScaledVector(a,radius*f)
        const w=j===4?.02:radius*(.19-.025*j)
        const u=q.clone().addScaledVector(side,w),v=q.clone().addScaledVector(side,-w)
        face([sage,pine,moss][(k+seed)%3],l,r,v,u)
        l=u;r=v
      }
    }
  }

  // Leave the entry and the roads across the hub open. The short
  // western balcony bridges the return lane on its way down to sand.
  for(const [r,y,inner,arcs] of [
    [76,22,54,[[70,122],[6,26],[39,54]]],
    [54,33,32,[[72,120],[8,24],[40,52]]],
    [32,44,17,[[76,116]]],
  ] as const){
    for(const [start,end] of arcs){
      const bottom=start===39?19:-4
      for(let i=start;i<end;i+=stride){
        const j=Math.min(end,i+stride)
        const wall=(a:number,h:number,b:number,k:number,color:Paint,hard=false)=>course(i,j,a,h,b,k,color,hard)
        wall(r,bottom,r,y-2,rust,true)
        wall(r,y-2,r+.4,y-1.2,amber,true)
        wall(r+.4,y-1.2,r+.4,y-.45,cream,true)
        wall(r+.4,y-.45,r,y,ceramic,true)
        wall(r,y,inner,y,moss,true)
        wall(inner,y,inner,y-1,cream,true)
        wall(inner,y-1,inner,bottom,earth,true)
        if(bottom>0)wall(inner,bottom,r,bottom,bronze,true)
        if(!far){
          wall(r-1,y+.06,r-2,y+.06,amber)
          wall(r-2,y+.06,r-6,y+.06,bronze)
          wall(r-6,y+.06,r-6.5,y+.06,cream)
          for(let k=y-5;k>Math.max(bottom+1,11);k-=4){
            wall(r+.06,k,r+.06,k+.53,amber)
            wall(inner-.06,k,inner-.06,k+.52,amber)
          }
          if((i-start)%2===0)lantern(point(i,r-3,y))
        }
      }
      for(const k of [start,end]){
        const cap=(r0:number,r1:number,y0:number,y1:number,color:Paint)=>{
          const a=point(k,r0,y0),b=point(k,r0,y1),c=point(k,r1,y1),d=point(k,r1,y0)
          face(color,a,b,c,d);barrier(a,b,c,d)
        }
        cap(inner,r,bottom,y-1,rust)
        cap(inner,r,y-1,y,cream)
        // Vertical ribs frame tall, luminous doors at the terrace ends.
        const sign=k===start?-1:1
        const front=(w:number,h:number)=>point(k,inner+w,h).addScaledVector(ring[(k+32)%128],sign*.12)
        const span=r-inner
        if(!far&&bottom<0)for(let l=12;l<y-5;l+=6){
          for(let q=2;q<span-4;q+=5){
            const p=front(q,l),s=front(q+3,l)
            face(amber,p,s,raised(s,3.3),raised(p,3.3))
            face(cream,raised(p,3.3),raised(s,3.3),front(q+2.35,l+4.1),front(q+.65,l+4.1))
          }
        }
      }
      const step=r>70?3:r>40?4:6
      for(let i=start+2;i<end-1;i+=step){
        const p=point(i,r-12+(i%3),y+.1)
        const h=(r>70?16:r>40?22:32)*(.72+.08*(i%5))
        if(far){
          post(p,h*.09,h*.58,h*.3,pine)
          post(raised(p,h*.58),h*.3,h*.36,.4,moss)
        }else{
          if((i-start-2)/step%3===0||r<40)trees.push({x:p.x,y:p.y,z:p.z,height:h})
          else palm(p,h,i)
          palm(point(i-1,r-9,y+.12),3+i%5,i+1)
        }
      }
      yield
    }
  }
  const glass=new BufferGeometry()
  glass.setAttribute('position',new Float32BufferAttribute(panes,3))
  glass.computeVertexNormals()
  return {shell:painted(positions,paint,index).geometry,glass,trees,
    solid:new Float32Array(solid),triangles:new Uint32Array(triangles)}
}
