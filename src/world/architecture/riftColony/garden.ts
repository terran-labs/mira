import { BufferGeometry, Float32BufferAttribute, IcosahedronGeometry, Vector3 } from 'three/webgpu'
import { SPACE_BASE_PARTS, SPACE_BASE_FINISH } from '../meshBuilder'
import { homeSites, neighbourhood } from './district'
import { roomWalls } from './rooms'
import { painted } from './deck'
import type { Planting } from './alder'
import type { TownSite, Station } from './roads'

type Paint = readonly number[]
const finish=(f:number)=>SPACE_BASE_PARTS.findIndex(p=>p.finish===f)
const trim=finish(SPACE_BASE_FINISH.trim)
const glow=SPACE_BASE_PARTS.findIndex(p=>p.surface[2]>1.3)
const leaf=SPACE_BASE_PARTS.findIndex(p=>p.surface[2]===.14)
const earth=[134,73,49,leaf], ceramic=[255,225,186,trim]
const amber=[255,168,70,glow],cream=[255,231,172,glow]
const moss=[85,145,60,leaf],sage=[115,166,56,leaf],pine=[48,103,66,leaf]
const ivory=[184,196,191,glow],bronze=[183,100,57,trim]
const V=(x:number,y:number,z:number)=>new Vector3(x,y,z)
const raised=(p:Vector3,h:number)=>V(p.x,p.y+h,p.z)
const radius=76, sill=23

// One local frame for the shell, the green terraces and their collision
// surfaces. The streets continue beneath the glass ring to the central court.
function* structure(town:TownSite,far:boolean,climb:Station[],collisionOnly:boolean,ground?:{heightAt(x:number,z:number):number},paintedLeaves=true,landing=false) {
  const panes:number[]=[]
  const batch=()=>({positions:[] as number[],paint:[] as number[],index:[] as number[]})
  const core=batch(), close=landing?batch():core
  let {positions,paint,index}=core
  // Keep the architecture in one stationary mesh. Only the understory,
  // close palms and lamps need to draw during a handover.
  function use(b:typeof core){
    positions=b.positions
    paint=b.paint
    index=b.index
  }
  const solid:number[]=[],triangles:number[]=[]
  const trees:Planting[]=[]
  const facade=roomWalls()
  function barrier(a:Vector3,b:Vector3,c:Vector3,d?:Vector3) {
    if(!collisionOnly)return
    const i=solid.length/3
    for(const p of d?[a,b,c,d]:[a,b,c])solid.push(p.x,p.y,p.z)
    triangles.push(i,i+1,i+2)
    if(d)triangles.push(i,i+2,i+3)
  }
  const shade:{p:Vector3;d:number}[]=[]
  function face(color:Paint,a:Vector3,b:Vector3,c:Vector3,d?:Vector3) {
    if(collisionOnly)return
    const i=positions.length/3
    for(const p of d?[a,b,c,d]:[a,b,c]){
      positions.push(p.x,p.y,p.z)
      if(!far&&color===moss&&shade.length){
        let gain=.95+.07*((p.x+p.z)*.16-Math.floor((p.x+p.z)*.16))
        for(const tree of shade){
          if(Math.abs(tree.p.y-p.y)>2)continue
          const d=(tree.p.x-p.x)**2+(tree.p.z-p.z)**2
          gain=Math.min(gain,.43+.57*d/tree.d)
        }
        paint.push(Math.floor(87*gain),Math.floor(146*gain),Math.floor(63*gain),leaf)
      }else paint.push(...color)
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
  const light:number[]=[]
  const flanges:number[]=[]
  function* dome(origin:Vector3,width:number,height:number,detail:number){
    const sphere=new IcosahedronGeometry(1,detail)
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
          q.set(q.x*width,q.y*height,q.z*width).add(origin)
          centre.add(q)
        }
        centre.divideScalar(edge.length)
        barrier(edge[0],edge[1],edge[2],edge[3])
        if(collisionOnly)continue
        const inner=edge.map(p=>p.clone().lerp(centre,far?.032:.045))
        if(!far)for(let j=1;j<inner.length-1;j++){
          for(const q of [inner[0],inner[j],inner[j+1]]){
            panes.push(q.x,q.y,q.z)
            const h=1-(q.y-origin.y)/height
            const w=.055+.57*h*h*h*h
            light.push(w,w*.45,w*.103)
          }
        }
        for(let j=0;j<edge.length;j++){
          const k=(j+1)%edge.length
          // Each shared seam has two flanges with opposite windings.
          // Keep one in the skyline. Retract the other to the seam as
          // the camera leaves, without touching a pane or its collider.
          const a=edge[j],b=edge[k]
          const extra=landing && (a.x-b.x || a.z-b.z || a.y-b.y)>0
          if(extra){
            use(close)
            flanges.push(positions.length)
          }
          face(ivory,a,b,inner[k],inner[j])
          if(extra)use(core)
        }
      }
    }finally{sphere.dispose()}
  }
  yield* dome(V(0,sill,0),radius,88,far?3:7)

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
  function gallery(i:number,j:number,r:number,y:number,s:number,h:number){
    const corners=[point(i,r,y),point(j,r,y),point(j,s,h),point(i,s,h)] as const
    barrier(...corners)
    if(far)face(liner,...corners)
    else if(!collisionOnly)facade.wall(...corners,i*7+Math.floor(y*11))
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
    for(let j=0;j<n;j++)rib(spine(j/n),spine((j+1)/n),5.25-3.8*j/n,5.25-3.8*(j+1)/n)
    for(const p of feet){
      const base=Math.max(0,(p.y-12)/(top+6))
      const origin=spine(base)
      for(const sideSign of [-1,1]){
        const target=p.clone().addScaledVector(side,sideSign*6)
        target.y-=sideSign*.45
        for(let j=0;j<4;j++){
          const curve=(f:number)=>origin.clone().lerp(target,f).addScaledVector(side,sideSign*6*(f*f-f))
          rib(curve(j/4),curve((j+1)/4),1.86-j*.27,1.59-j*.27)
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
    use(close)
    post(p,.39,.26,.24,bronze)
    post(raised(p,.26),.21,.6,.22,cream)
    post(raised(p,.86),.41,.23,.035,bronze)
    post(raised(p,.82),.24,.04,.41,amber)
    use(core)
  }
  function palm(p:Vector3,h:number,seed:number,small=false){
    if(h<8||(small?seed%2!==0:seed%4!==1))use(close)
    post(p,h*.023,h,.14,bronze)
    const crown=raised(p,h)
    for(let k=0;k<(small?7:9);k++){
      const a=ring[(k*49+seed*13)%128],side=V(-a.z,0,a.x)
      const radius=h*(.34+.044*(k%5)),rise=h*(.22-k*.025)
      let l=crown,r=crown
      const segments=small?3:4
      for(let j=1;j<=segments;j++){
        const f=j/segments
        const q=raised(crown,f*rise+h*.68*f*(1-f)-h*.11*f*f).addScaledVector(a,radius*f)
        const w=j===segments?.016:radius*(.14-.021*j)
        const u=q.clone().addScaledVector(side,w),v=q.clone().addScaledVector(side,-w)
        const ink=[sage,pine,moss][(k+seed)%3]
        if(j===1)face(ink,l,v,u)
        else face(ink,l,r,v,u)
        l=u;r=v
      }
    }
    use(core)
  }

  function rosette(p:Vector3,i:number,size:number){
    // A curl of leaves over the edge of the planter, lit from the centre.
    if(collisionOnly)return
    use(close)
    for(let n=0;n<4;n++){
      const d=ring[(i*5+n*37)%128],side=V(-d.z,0,d.x)
      const h=size*(.47+.15*((i+n)%5))
      // Shared vertices across the arch let computeVertexNormals
      // follow a leaf from its dark root to its paler curled tip.
      const base=positions.length/3
      const vertex=(t:number,w:number,ink:Paint)=>{
        const q=raised(p,.025+h*t*(2.08-1.61*t)).addScaledVector(d,size*t*(.51+.45*t))
          .addScaledVector(side,size*(w+.11*t*t))
        positions.push(q.x,q.y,q.z)
        paint.push(...ink)
      }
      vertex(0,0,pine)
      for(const [t,width] of [[.25,.104],[.55,.16],[.81,.09]]){
        vertex(t,width,t>.5?sage:moss)
        vertex(t,-width,t>.5?moss:pine)
      }
      vertex(1,0,sage)
      for(const j of [0,1,2,1,3,2,2,3,4,3,5,4,4,5,6,5,7,6])index.push(base+j)
    }
    use(core)
  }
  // Complete rings above traffic. Even the lowest soffit clears the
  // spokes by eight metres. The hub stays open all the way to the sky.
  const ledges = [[76,23,53],[53,28,31],[31,40,20]] as const
  const litStone=[146,78,44,glow], liner=[84,47,34,glow]
  for(const [r,y,inner] of ledges){
    const step=r===76?5:r===53?7:9
    shade.length=0
    if(!far&&!collisionOnly)for(let k=0;k<127;k+=step){
      shade.push({p:point(k,r-(r===31?9:13)+k%3,y),d:r===31?16:46})
    }
    const low=r===76?19.95:r===53?23:28
    for(let i=0;i<128;i+=stride){
      if(i%32===0)yield
      const j=i+stride
      const band=(a:number,h:number,b:number,k:number,color:Paint,hard=false)=>course(i,j,a,h,b,k,color,hard)
      // Inset galleries sit between continuous bands of planted ceramic.
      // The upper terraces meet the lower ones, without a radial end wall.
      if(r===31){
        for(const h of [28,31.35,35.35])gallery(i,j,r-1,h,r-1,h===28?31.35:h===31.35?35.35:38.6)
      }else gallery(i,j,r-1,low,r-1,y-1.4)
      if(!far && r===31){
        for(const h of [y-9,y-5]){
          band(r-.98,h-.45,r+.28,h,litStone,true)
          band(r+.28,h,r+.28,h+.35,cream,true)
          band(r+.28,h+.35,r-1,h+.35,moss,true)
          if(i%4===0)rosette(point(i,r-.34,h+.35),i+h,1.25)
        }
      }
      band(r-1,y-1.4,r,y-.85,litStone,true)
      band(r,y-.85,r,y-.34,cream,true)
      band(r,y-.34,r-.25,y,ceramic,true)
      if(far||collisionOnly)band(r-.25,y,inner-1,y,moss,true)
      else {
        const root=r-(r===31?9:12)
        band(r-.25,y,root,y,moss)
        band(root,y,inner-1,y,moss)
        band(r-6.4,y,r-6.65,y+.24,pine)
      }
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
    shade.length=0
    if(collisionOnly)continue
    for(let i=0;i<127;i+=step){
      if(i%3===0)yield
      const p=point(i,r-(r===31?9:13)+(i%3),y+.08)
      const h=(r===76?15:r===53?22:31)*(.72+.094*((i+2)%5))
      if(far){
        post(p,h*.07,h*.58,h*.29,pine)
        post(raised(p,h*.58),h*.29,h*.36,.4,moss)
      }else{
        if(paintedLeaves&&(i/step)%(r===31?4:6)===0)trees.push({x:p.x,y:p.y,z:p.z,height:h})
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
      use(close)
      course(i,j,19,h-1.3,17.4,h-.38,litStone,true)
      course(i,j,17.4,h-.38,17.4,h+.18,cream,true)
      course(i,j,17.4,h+.18,19,h+.18,moss,true)
      if(!far){
        if(h>21)fade([217,129,54,glow],earth,point(i,18.88,h-1.3),point(j,18.88,h-1.3),
          point(j,18.88,h-4.5),point(i,18.88,h-4.5))
        if(i%4===0)rosette(point(i,18,h+.18),i+Math.floor(h),.85+(i%5)*.19)
      }
    }
    use(core)
    // Vaulted soffit above the incoming lanes.
    course(i,j,19,19.95,52,19.95,liner,true)
    if(!far)for(const r of [24,36,47,62,72])course(i,j,r,19.9,r+.55,19.9,amber)
  }
  yield
  // The plinth meets sand between the three streets and the low runout.
  // The openings follow the surveyed bend under the western gallery.
  const port=(i:number)=>i<4||i>=124||i>=28&&i<36||i>=40&&i<62
  // Keep the driving clearance. A gallery wraps each street mouth,
  // turning in towards the vault on a quarter round rather than a
  // square end wall. Hanging beds break up the overhang at eye height.
  const skirt=[[79,-6],[78,5],[77,5.6],[77,11],[76,11.7],[76,17.7],[75,18.4],[75,20]]
  for(let i=0;i<128;i+=2){
    if(port(i))continue
    const j=i+2
    for(let k=1;k<skirt.length;k++){
      const [r,y]=skirt[k-1],[s,h]=skirt[k]
      const rooms=k%2===1
      const edge=(l:number,w:number,v:number,turn:number)=>{
        const sign=l===i?1:-1
        if(!port(l===i?i-2:j))return point(l,w,v)
        const [inset,along]=[[0,2.6],[.35,1.3],[1.3,.35],[2.6,0],[w-65,0]][turn]
        return point(l,w-inset,v).addScaledVector(ring[(l+32)%128],sign*along)
      }
      const panel=(a:Vector3,b:Vector3,c:Vector3,d:Vector3)=>{
        barrier(a,b,c,d)
        if(collisionOnly)return
        if(!rooms||far||k===7){face(rooms?liner:litStone,a,b,c,d);return}
        const floors=1+Math.floor((h-y-.01)/3)
        for(let n=0;n<floors;n++){
          const t=n/floors,u=(n+1)/floors
          facade.wall(a.clone().lerp(d,t),b.clone().lerp(c,t),b.clone().lerp(c,u),a.clone().lerp(d,u),i*7+k*19+n)
        }
      }
      panel(edge(i,r,y,0),edge(j,r,y,0),edge(j,s,h,0),edge(i,s,h,0))
      for(const l of [i,j]){
        if(!port(l===i?i-2:j))continue
        for(let n=0;n<4;n++)panel(edge(l,r,y,n),edge(l,r,y,n+1),edge(l,s,h,n+1),edge(l,s,h,n))
      }
      if(!rooms&&!far&&!collisionOnly){
        const a=edge(i,r,y,0),b=edge(j,r,y,0)
        const v=ring[i+1]
        const lip=(p:Vector3,n:number)=>raised(p,n).addScaledVector(v,.63)
        face(amber,a,b,lip(b,.14),lip(a,.14))
        face(pine,lip(a,.14),lip(b,.14),lip(b,.47),lip(a,.47))
        if(k===4||i%4===0)rosette(lip(a.lerp(b,.51),.38),i+k,1.65)
      }
    }
  }

  if(!far&&!collisionOnly){
    for(let i=4;i<128;i+=12){
      const bench=(r:number,y:number,s:number,h:number,color:Paint)=>course(i,i+2,r,y,s,h,color)
      bench(37.6,28.52,38.4,28.52,ceramic)
      bench(38.4,28,38.4,29.12,litStone)
      bench(37.6,28,37.6,28.52,bronze)
      const jar=point(i+3,38,28)
      post(jar,.5,.7,.85,ceramic,8)
      rosette(raised(jar,.7),i,1.2)
    }
  }
  // Shallow flight from the lower walk to the middle gallery.
  for(const i of [18,82]){
    for(let k=0;k<25;k++){
      const r=61-k*.4,y=23+k*.2
      course(i,i+2,r,y,r,y+.2,k%5?litStone:amber,true)
      course(i,i+2,r,y+.2,r-.4,y+.2,ceramic,true)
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
  // Pass the actual foundations to both terrain levels. The light is
  // evaluated on the sand, so no offset overlay can cut the hillside.
  const lights=[{x:town.x,z:town.z,r:76}]
  if(ground){
    const homes=homeSites(town,ground,point)
    for(const {p,r} of homes)lights.push({x:town.x+p.x,z:town.z+p.z,r})
    yield* neighbourhood(homes,{
      point,face,barrier,wall:facade.wall,dome,palm,rosette,ivory,amber,cream,moss,liner,litStone,cyan:[76,244,255,glow],
      pane(a,b,c,d){
        for(const p of [a,b,c,a,c,d]){
          panes.push(p.x,p.y,p.z)
          light.push(.12,.085,.045)
        }
      },
    },far,collisionOnly)
  }
  yield
  return {...core,close,flanges,panes,light,lights,facade,trees,solid,triangles}
}

// Even a remote driver standing on the roof needs the full collision
// surface at entry. No private materials, foliage or panes in this pass.
export function* gardenHull(town:TownSite,climb:Station[],ground:{heightAt(x:number,z:number):number}){
  const {solid,triangles}=yield* structure(town,false,climb,true,ground)
  return {solid:new Float32Array(solid),triangles:new Uint32Array(triangles)}
}

export function* garden(town:TownSite,far:boolean,climb:Station[],ground?:{heightAt(x:number,z:number):number},paintedLeaves=true,landing=false){
  const {positions,paint,index,close,flanges,panes,light,lights,facade,trees}=yield* structure(town,far,climb,false,ground,paintedLeaves,landing)
  const glass=new BufferGeometry()
  glass.setAttribute('position',new Float32BufferAttribute(panes,3))
  glass.setAttribute('color',new Float32BufferAttribute(light,3))
  glass.computeVertexNormals()
  const planting=landing?painted(close.positions,close.paint,close.index).geometry:undefined
  if(planting){
    const folded=new Float32Array(close.positions)
    for(const i of flanges){
      folded.copyWithin(i+6,i+3,i+6)
      folded.copyWithin(i+9,i,i+3)
    }
    planting.setAttribute('folded',new Float32BufferAttribute(folded,3))
  }
  return {planting,lights,windows:facade.geometry(),shell:painted(positions,paint,index).geometry,glass,trees}
}
