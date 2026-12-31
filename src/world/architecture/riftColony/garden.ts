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
const ivory=[159,166,155,glow],bronze=[183,100,57,trim]
const V=(x:number,y:number,z:number)=>new Vector3(x,y,z)
const raised=(p:Vector3,h:number)=>V(p.x,p.y+h,p.z)
const radius=76, sill=23

// One local frame for the shell, the green terraces and their collision
// surfaces. The streets continue beneath the glass ring to the central court.
export function* garden(town:TownSite,far:boolean,climb:Station[]) {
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
  // Fade only the colour of the reflected strip. Blending the material
  // roles as well would trigger seasonal lamps halfway down the stone.
  function fade(top:Paint,base:Paint,a:Vector3,b:Vector3,c:Vector3,d:Vector3){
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
      const inner=edge.map(p=>p.clone().lerp(centre,far?.032:.045))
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
    const top=feet[feet.length-1].y
    const side=ring[(i+32)%128]
    const spine=(t:number)=>point(i,81+2*t,t*(top+6)-6).addScaledVector(side,-10*(1-t)*(1-t))
    function rib(a:Vector3,b:Vector3,w:number,v:number){
      const corners=(p:Vector3,r:number)=>[
        p.clone().addScaledVector(side,r),p.clone().addScaledVector(ring[i],r*.58),
        p.clone().addScaledVector(side,-r),p.clone().addScaledVector(ring[i],-r*.58)]
      const u=corners(a,w),q=corners(b,v)
      for(let k=0;k<4;k++){
        const l=(k+1)%4
        face(k===0?ceramic:k===1?bronze:rust,u[k],u[l],q[l],q[k])
        barrier(u[k],u[l],q[l],q[k])
      }
      if(!far){
        const stripe=(p:Vector3,r:number,j:number)=>p.clone().addScaledVector(ring[i],r*.56).addScaledVector(side,j*r*.09)
        face(cream,stripe(a,w,-1),stripe(a,w,1),stripe(b,v,1),stripe(b,v,-1))
      }
    }
    const n=far?4:10
    for(let j=0;j<n;j++)rib(spine(j/n),spine((j+1)/n),3.5-2*j/n,3.5-2*(j+1)/n)
    for(const p of feet){
      const start=spine(Math.max(0,(p.y-7)/(top+6)))
      const mid=start.clone().lerp(p,.65).addScaledVector(ring[i],-1.4)
      rib(start,mid,1.5,1.2)
      rib(mid,p,1.2,1.7)
    }
  }
  yield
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
        wall(r,bottom,r,y-2,earth,true)
        wall(r,y-2,r+.4,y-1.2,amber,true)
        wall(r+.4,y-1.2,r+.4,y-.45,cream,true)
        wall(r+.4,y-.45,r,y,ceramic,true)
        wall(r,y,inner,y,moss,true)
        wall(inner,y,inner,y-1,amber,true)
        wall(inner,y-1,inner,bottom,earth,true)
        if(bottom>0)wall(inner,bottom,r,bottom,bronze,true)
        if(!far){
          wall(r-1,y+.06,r-2,y+.06,amber)
          fade([191,117,60,glow],bronze,point(i,r-2,y+.06),point(j,r-2,y+.06),
            point(j,r-6,y+.06),point(i,r-6,y+.06))
          wall(r-6,y+.06,r-6.5,y+.06,cream)
          for(let k=y-5;k>Math.max(bottom+1,11);k-=4){
            wall(r+.06,k,r+.06,k+.53,amber)
            if(inner!==17)wall(inner-.06,k,inner-.06,k+.52,amber)
          }
          if(inner===17){
            // The crescent behind the turning court steps outward with
            // each balcony, so its lower storeys see the garden overhead.
            for(const h of [18,26,34,42]){
              wall(16.8,h-1,15.45,h-.28,ceramic,true)
              wall(15.45,h-.28,15.45,h+.32,cream,true)
              wall(15.45,h+.32,17,h+.32,moss,true)
              fade([193,112,57,glow],earth,point(i,16.9,h-.8),point(j,16.9,h-.8),
                point(j,16.9,h-4.5),point(i,16.9,h-4.5))
              if(i%2===0)rosette(point(i,15.9,h+.32),i+h,1.08+(i+h)%3*.24)
            }
            if(i%4===0)lantern(point(i,17.55,44))
          }
          if((i-start)%2===0){
            lantern(point(i,r-1.5,y))
            rosette(point(i,r-7.6,y+.04),i,1.2+i%3*.25)
          }
          if(bottom<0 && r!==32){
            const a=point(i,r+.09,y-2),b=point(j,r+.09,y-2)
            fade([202,116,69,glow],earth,a,b,raised(b,-2.8),raised(a,-2.8))
          }
        }
      }
      for(const k of [start,end]){
        const cap=(r0:number,r1:number,y0:number,y1:number,color:Paint)=>{
          const a=point(k,r0,y0),b=point(k,r0,y1),c=point(k,r1,y1),d=point(k,r1,y0)
          face(color,a,b,c,d);barrier(a,b,c,d)
        }
        cap(inner,r,bottom,y-1,rust)
        cap(inner,r,y-1,y,cream)
        if(far||bottom>0)continue
        // Curved loggias at each street mouth. Keep the crown of the
        // arch free for a planter, with the light recessed behind its lip.
        const sign=k===start?-1:1,span=r-inner
        const front=(w:number,h:number,depth:number)=>point(k,inner+w,h)
          .addScaledVector(ring[(k+32)%128],sign*depth)
        for(let l=12;l+5<y;l+=9){
          const base=l+.35
          for(let q=0;q<8;q++){
            const a=q/8,b=(q+1)/8
            const curve=(u:number)=>u*(1-u)*4
            const at=(u:number,h:number,d:number)=>front(u*span,base+h,d*curve(u)+.06)
            const band=(lo:number,hi:number,d:number,e:number,tint:Paint)=>{
              const u=at(a,lo,d),v=at(b,lo,d),w=at(b,hi,e),x=at(a,hi,e)
              face(tint,u,v,w,x)
              if(d>.6||e>.6)barrier(u,v,w,x)
            }
            const tint=q===0||q===7?bronze:q===3||q===4?cream:amber
            if(q===2||q===6)rosette(at(a,5.98,.74),k+q+l,1.23)
            band(0,4.5,.25,.25,tint)
            band(4.5,5.2,.25,1.3,ceramic)
            band(5.2,5.7,1.3,1.4,cream)
            band(5.7,6.2,1.4,.03,moss)
            if(q%2===0)face(earth,at(a,0,.32),at(a+.018,0,.32),at(a+.043,4.5,.32),at(a+.025,4.5,.32))
          }
        }
        palm(front(span*.5,y,-1.8),6+(k%4),k)
      }
      const step=r>70?3:r>40?4:6
      for(let i=start+2;i<end-1;i+=step){
        const p=point(i,r-12+(i%3),y+.1)
        const h=(r>70?16:r>40?22:32)*(.81+.085*(i%5))
        if(far){
          post(p,h*.09,h*.58,h*.3,pine)
          post(raised(p,h*.58),h*.3,h*.36,.4,moss)
        }else{
          if((i-start-2)/step%4===0||r<40)trees.push({x:p.x,y:p.y,z:p.z,height:h})
          else palm(p,h,i)
          palm(point(i-1,r-9,y+.12),3+i%5,i+1)
        }
      }
      yield
    }
  }
  // Plant the centre as a grove with an open crown above the concourse.
  // The sight line from the entry remains open below the first branches.
  if(!far)for(const i of [84,93,102,111])palm(point(i,18,44),8+i%7,i)
  const glass=new BufferGeometry()
  glass.setAttribute('position',new Float32BufferAttribute(panes,3))
  glass.computeVertexNormals()
  return {shell:painted(positions,paint,index).geometry,glass,trees,
    solid:new Float32Array(solid),triangles:new Uint32Array(triangles)}
}
