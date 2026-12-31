// The geometry lives only in the art study. Nothing imports this in the game.
import * as T from 'three/webgpu'
import { registerAcrossWater, unregisterAcrossWater } from '../src/world/water/acrossSurface.ts'
import { localGround } from '../src/world/architecture/riftColony/roads.ts'

const {sin,cos,PI,max,min} = Math
const turn = 2*PI
const v = (x,y,z) => new T.Vector3(x,y,z)
const yAxis = v(0,1,0)
const polar = (a,r,h) => v(cos(a)*r,h,-sin(a)*r)
const plus = (p,x,y,z) => p.clone().add(v(x,y,z))
const stone = 0x733e32, pearl = 0xeeeeee, dark = 0x231c2c, gold = 0xc47846

class Batch {
  p = []
  c = []
  n = []
  face(color,a,b,c,d,normals) {
    const col = new T.Color(color)
    const n = normals || v().subVectors(b,a).cross(v().subVectors(c,a)).normalize()
    const points = [a,b,c,d]
    for (const i of d ? [0,1,2,0,2,3] : [0,1,2]) {
      const p = points[i], h = normals ? normals[i] : n
      this.p.push(p.x,p.y,p.z)
      this.n.push(h.x,h.y,h.z)
      this.c.push(col.r,col.g,col.b)
    }
  }
  mesh(material) {
    const g = new T.BufferGeometry()
    for (const [k,arr] of [['position',this.p],['color',this.c],['normal',this.n]])
      g.setAttribute(k,new T.Float32BufferAttribute(arr,3))
    return new T.Mesh(g,material)
  }
}

const end = 2.25*turn
const radius = 94
const run = 745/radius
const rise = 7.3
// A single tangent entry, progressive cant and a straight departure over open water.
function route(a) {
  const bank = 0.615*min(1,max(0,a/0.75),max(0,(end-a)/0.8))
  const dir = min(end,max(0,a))
  const station = polar(dir,radius,13+dir*rise)
  const tangent = polar(dir+PI/2,1,0)
  station.addScaledVector(tangent,(a-dir)*radius)
  station.y -= max(0,a-end)*6.2
  if (a<0) {
    const t=max(0,station.z-78)
    station.x-=.0028*t*t
    station.y = 13 + .00025*t*t
    if(station.z>150)station.y-=(station.z-150)*.158
  }
  return {station,across:polar(dir,cos(bank),sin(bank)),tangent}
}

export function createStudy({terrain,game},design,medium) {
  const site = terrain.data.riftTraffic.town
  const town={...site,x:site.x-18*cos(site.yaw),z:site.z+18*sin(site.yaw)}
  const ground = localGround(town,terrain.sampler)
  const root = new T.Group()
  root.position.set(town.x,town.y,town.z)
  root.rotation.y = town.yaw
  root.updateMatrixWorld()
  const solid = new Batch(), glass = new Batch(), lit = new Batch(), traffic = new Batch()
  const aqua = [0x50faff,0xffb84c,0x86eaff][design]
  const second = [0xf9ae4c,0x70ecff,0xff7591][design]
  let seed = 1409
  const rand = () => (seed = (1664525*seed + 1013904223)>>>0)/4294967296
  const fineness = medium ? 0.56 : 1
  const slices = r => max(12,Math.ceil(min(92,18+r*2)*fineness))
  const movers = []
  let gardens = 0
  function beam(a,b,r,s,color,batch=solid,steps=medium?5:8) {
    const axis = b.clone().sub(a).normalize()
    const x = v().crossVectors(axis,Math.abs(axis.y)>.96 ? v(1,0,0) : yAxis).normalize()
    const z = v().crossVectors(axis,x)
    const side = i => x.clone().multiplyScalar(cos(turn*i/steps)).addScaledVector(z,sin(turn*i/steps))
    for (let i=0;i<steps;i++) {
      const l = side(i), h = side(i+1)
      batch.face(color,a.clone().addScaledVector(l,r),a.clone().addScaledVector(h,r),
        b.clone().addScaledVector(h,s),b.clone().addScaledVector(l,s),[l,h,h,l])
    }
  }
  // Turn a cross section about a vertical axis, keeping the bevels and split normals.
  function lathe(p,profile,n=slices(profile[0][0])) {
    for (let j=1;j<profile.length;j++) {
      const [r,h] = profile[j-1], [s,k,color,batch=solid] = profile[j]
      const norm = a => polar(a,k-h,r-s).normalize()
      for(let i=0;i<n;i++){
        const a = turn*i/n, b = turn*(i+1)/n
        const x = norm(a), y = norm(b)
        batch.face(color,polar(a,r,h).add(p),polar(b,r,h).add(p),polar(b,s,k).add(p),polar(a,s,k).add(p),[x,y,y,x])
      }
    }
  }
  function band(p,r,h,t,color,batch=lit,n=slices(r)) {
    lathe(p,[[r,h],[r,h+t,color,batch]],n)
  }
  function bottom(p,r) {
    let h = ground(p.x,p.z)
    for(let i=0;i<24;i++) {
      const a = polar(i*turn/24,r,0).add(p)
      h = min(h,ground(a.x,a.z))
    }
    return h-2
  }
  // The lower courses step out into the sand. Each course has a rolled
  // ceramic lip and a sheltered amber reveal below it.
  function terraces(p,r,h,count,raised=false) {
    const n=slices(r), low=raised ? -2.8 : min(-1,bottom(p,r+5)-p.y)
    const section=[[r*(raised?.52:1.17),low],[r*(raised?.95:1.08),-.45,0xa75735],[r,.2,stone]]
    for(let j=0;j<count;j++) {
      const b=j*h/count, k=(j+1)*h/count
      section.push([r-.82,b+.42,dark],[r-.86,k-1.08,0x824436],[r-.72,k-.59,0xff9d40,lit],
        [r+.42,k-.47,stone],[r+.7,k-.2,pearl],[r+.54,k,0xd4784b])
    }
    section.push([0,h,0x563a34])
    lathe(p,section,n)
  }
  function berm(p,r) {
    // Undulating edge of compacted soil, buried into the sampled surface.
    const path = (a,f) => {
      const t=sin(a*3+r)+.55*sin(a*9)
      const q=polar(a,r+f*(4+1.7*t),0).add(p)
      q.y=f?ground(q.x,q.z)-.44:max(ground(q.x,q.z)+.32,p.y+.15+t*.6)
      return q
    }
    for(let i=0;i<48;i++) {
      const a=turn*i/48,b=turn*(i+1)/48
      solid.face(0xa75735,path(a,0),path(b,0),path(b,1),path(a,1))
    }
  }
  // Subdivide an icosahedron, cut every crossing face at the equator and
  // inset each pane. The triangular members share their outside edges.
  function dome(p,r,tall=1,large=false) {
    gardens++
    const g = new T.IcosahedronGeometry(1,large?(medium?6:10):r>13?(medium?2:4):(medium?1:2))
    const pos=g.attributes.position
    for(let i=0;i<pos.count;i+=3) {
      const tri=[0,1,2].map(k=>v().fromBufferAttribute(pos,i+k))
      const boundary=[]
      for(let j=0;j<3;j++) {
        const a=tri[j],b=tri[(j+1)%3]
        if(a.y>=0)boundary.push(a)
        if(a.y*b.y<0)boundary.push(a.clone().lerp(b,a.y/(a.y-b.y)))
      }
      if(boundary.length<3)continue
      const center=v()
      for(const q of boundary)center.add(q)
      center.divideScalar(boundary.length)
      const place=q=>v(q.x*r,q.y*r*tall,q.z*r).add(p)
      const outer=boundary.map(place)
      const inner=boundary.map(q=>place(q.clone().lerp(center,large?.055:.071)))
      const color = rand()>.8 ? 0xffdc9c : rand()>.4 ? 0xdf844b : 0x985538
      for(let k=0;k<inner.length;k++){
        const j=(k+1)%inner.length
        const seam=(i+k*7)%31===0
        ;(seam?lit:solid).face(seam?0xffde88:pearl,outer[k],outer[j],inner[j],inner[k])
      }
      glass.face(color,...inner)
    }
    g.dispose()
    lathe(p,[[r+.55,-1],[r+.55,-.45,dark],[r+.4,-.2,pearl],[r,0,pearl]])
    band(p,r+.57,-.65,.27,aqua)
  }

  function garden(p,r,size=1) {
    const count = Math.round(r*(medium?.8:1.1))
    for(let i=0;i<count;i++) {
      const foot=polar(turn*i/count,r*(.52+rand()*.27),0).add(p)
      const h=(.19+rand()*.26)*r*size
      const stem=plus(foot,0,h*.66,0)
      beam(foot,stem,h*.056,h*.027,0x683d25,solid,4)
      const col=[0x56b24c,0x9cc64a,0x20aa83,0xaed64e][i%4]
      for(let j=0;j<(medium?5:9);j++) {
        const a=j*2.4+i, s=h*(.26+.24*rand())
        const mid=polar(a,s*.59,s*.64).add(stem)
        const tip=polar(a,s,s*(rand()-.42)).add(stem)
        const w=polar(a+PI/2,s*.34,0)
        const left=mid.clone().add(w),right=mid.clone().sub(w)
        solid.face(col,stem,right,tip,left,[yAxis,w.clone().negate().normalize(),yAxis,w.clone().normalize()])
        lit.face(i%2?0x1a6d26:0x568627,stem,mid,tip)
      }
    }
  }
  function house(x,z,r,base,count=2,tall=.9,raised=false) {
    const p=v(x,base,z), top=plus(p,0,count*3.5,0)
    terraces(p,r,count*3.5,count,raised)
    if(!raised)berm(p,r)
    garden(top,r,min(tall,1.18))
    dome(top,r,tall)
    return top
  }
  function lightTower(x,z,base,height,r=2.4) {
    const p=v(x,base,z), h=height
    lathe(p,[[r*1.6,0],[r*.88,h*.2,pearl],[r*.41,h*.72,stone],[r*.94,h*.8,pearl],
      [r*.78,h*.87,aqua,lit],[r*.34,h*.92,pearl],[.12,h,pearl]],medium?8:14)
    for(let i=0;i<3;i++) {
      const a=turn*i/3
      beam(polar(a,r*1.2,h*.11).add(p),polar(a,r*.42,h*.72).add(p),r*.11,r*.09,aqua,lit,4)
    }
    band(p,r*1.12,h*.8,.44,second,lit,14)
    beam(plus(p,0,h-.8,0),plus(p,0,h+.4,0),.46,.08,second,lit,6)
  }
  function link(a,b,r=2.25) {
    beam(a,b,r,r,0xffb973,glass,10)
    for (const d of [-1,1]) {
      const p=plus(a,0,d*r*.8,0),q=plus(b,0,d*r*.8,0)
      beam(p,q,.46,.46,pearl,solid,5)
      beam(plus(p,0,.27,0),plus(q,0,.27,0),.25,.25,aqua,lit,4)
    }
    const n=Math.ceil(a.distanceTo(b)/8)
    for(let i=1;i<n;i++)beam(a.clone().lerp(b,i/n),a.clone().lerp(b,(i+.055)/n),r+.12,r+.12,pearl,solid,10)
    movers.push([a,b])
  }

  // Sweep one profile along the road. All three studies have the same sight lines.
  const deck = [
    [-7,-1.4],[-7.9,-.65,pearl],[-7.9,-.22,aqua,lit],[-7.55,0,pearl],
    [-7.55,1.04,stone],[-7.55,1.25,aqua,lit],[-7.14,1.25,pearl],[-7.14,.2,dark],
    [-6.6,0,pearl],[-6.33,0,second,lit],[-5.9,0,stone],[-5.74,0,pearl],
    [5.74,0,0x293549],[5.9,0,pearl],[6.33,0,stone],[6.6,0,second,lit],[7.14,.2,pearl],
    [7.14,1.25,dark],[7.55,1.25,pearl],[7.55,1.04,aqua,lit],[7.55,0,stone],
    [7.9,-.22,pearl],[7.9,-.65,aqua,lit],[7,-1.4,pearl],[-7,-1.4,dark]
  ]
  const stations=[]
  for(let i=-12;i<0;i++)stations.push(i*.2)
  const count=medium?162:314
  for(let i=0;i<=count;i++)stations.push(end*i/count)
  for(let i=1;i<=23;i++)stations.push(end+run*i/23)
  let prev
  for(const [i,a] of stations.entries()) {
    const {station:p,across:u}=route(a)
    const pt=(w,h)=>p.clone().addScaledVector(u,w).addScaledVector(yAxis,h)
    if(prev) {
      for(let j=1;j<deck.length;j++){
        const [w,h,color,batch=solid]=deck[j], [l,b]=deck[j-1]
        batch.face(color,prev(l,b),prev(w,h),pt(w,h),pt(l,b))
      }
      if(i%3===0) {
        for (const d of [-1,1]) lit.face(0xfff9cb,prev(d*7.16,1.29),prev(d*7.5,1.29),pt(d*7.5,1.29),pt(d*7.16,1.29))
        solid.face(0xfdf6d9,prev(-.09,.046),prev(.09,.046),pt(.09,.046),pt(-.09,.046))
      }
    }
    prev=pt
  }
  function support(a) {
    const {station:p,across:u}=route(a)
    const foot=v(p.x,ground(p.x,p.z)-2,p.z)
    const hip=plus(p,0,-min(11,(p.y-foot.y)*.7),0)
    beam(foot,hip,2.1,1.18,stone)
    for(const d of [-1,1])beam(hip,plus(p,0,-1,0).addScaledVector(u,5.4*d),1.15,.86,pearl)
  }
  for(let i=-4;i<0;i++)support(i*.52)
  for(let i=0;i<16;i++)support(i*turn/16)
  for(let i=1;i<=11;i++)support(end+i*run/11)

  // Tie the laps together along the high shoulder. The street remains
  // clear below each arch, including the headroom on the banked side.
  for(let i=0;i<20;i++) {
    const a=i*turn/16, y=route(a).station.y
    const foot=polar(a,100,y+2.7), knee=polar(a+.035,108,y+9)
    const top=polar(a+.065,100,y+turn*rise+2.7)
    beam(foot,knee,1.45,1.04,stone)
    beam(knee,top,1.04,.74,pearl)
    beam(knee,polar(a-.29,100,y+turn*rise+.1),1.15,.55,pearl)
    beam(knee,polar(a+.065,101,y+turn*rise+1.4),.32,.21,aqua,lit,4)
  }

  // Separate round berths over the sea, more than 600 m beyond the homes.
  const port=route(end+run).station
  for(const [dx,dz,h] of [[-12,-7,83],[4,47,54]]) {
    const deck=plus(port,dx,0,dz)
    lathe(deck,[[12,bottom(deck,12)-deck.y],[14,-14,stone],[33,-5,pearl],[33,-2,dark],[33,-1,second,lit],[33,0,pearl],[0,0,stone]],32)
    const p=plus(deck,-5,0,0), s=h/88
    lathe(p,[[8*s,0],[6*s,h*.12,stone],[9*s,h*.23,pearl],[9*s,h*.67,pearl],[8*s,h*.78,pearl],
      [6*s,h*.86,dark],[5*s,h*.88,aqua,lit],[3*s,h*.95,pearl],[0,h,pearl]],16)
    for(let j=0;j<3;j++) {
      const a=j*turn/3
      beam(polar(a,s*14,0).add(p),polar(a,s*7,h*.39).add(p),s*2.8,s*.8,pearl)
    }
    lightTower(p.x-20,p.z+9,port.y,67)
  }

  function promenade(p,r,a,b,y,w=4) {
    const steps=medium?25:42
    const at=(i,d,h)=>polar(a+(b-a)*i/steps,r+d,y+h).add(p)
    for(let i=0;i<steps;i++) {
      const quad=(d,h,e,k,color,batch=solid)=>batch.face(color,at(i,d,h),at(i+1,d,h),at(i+1,e,k),at(i,e,k))
      quad(0,-2,w,-1,stone)
      quad(w,-1,w,.35,pearl)
      quad(w,.35,w,1.1,second,lit)
      quad(w,1.1,-w,1.1,stone)
    }
  }

  if(design===0) {
    // A planted amphitheatre lit from its terraces, under one 156 m roof.
    const center=v(0,0,0)
    terraces(center,78,6,2)
    berm(center,78)
    const park=v(0,6,0)
    dome(park,78,1.16,true)
    garden(park,78,1.06)
    for(let i=0;i<5;i++){
      const p=v(-5-i*2,6+9*i,-6)
      terraces(p,38-i*5,9,2,true)
      garden(plus(p,0,9,0),37-i*5,.64)
    }
    for(let i=0;i<4;i++)promenade(center,67-i*6,-.47+i*.28,4.7-i*.26,16+i*11,3)
    for(const [x,z,r,h,n] of [[-90,100,24,.91,3],[-36,122,25,1.07,2],[18,132,21,.74,4],
      [59,111,16,1.4,2],[138,21,25,1.25,2],[130,-42,19,.93,3],[155,58,12,1.03,1]]) {
      const p=house(x,z,r,max(1,ground(x,z)),n,h)
      const u=v(x,0,z).normalize()
      const a=u.clone().multiplyScalar(76)
      a.y=5
      // The approach passes above the western tubes and below the eastern ones.
      link(a,plus(p,0,-2,0),2)
    }
    for(const [x,z,h] of [[-28,-13,138],[-16,-31,112],[65,-12,87],[10,129,61],[-95,102,71],[147,20,84]])lightTower(x,z,0,h,2.2)
  }

  if(design===1) {
    // Sit each curving ledge astride the actual height contour. The rear
    // part disappears into the wall and only the balcony projects out.
    const north=(x,z)=>v(x,0,z)
    function wall(map,start,finish,front,back,h,bulges) {
      const points=[]
      const n=medium?40:84
      for(let i=0;i<=n;i++) {
        const x=start+(finish-start)*i/n
        let u=front
        for(;u<back;u+=1) {
          const q=map(x,u)
          if(ground(q.x,q.z)>h)break
        }
        points.push(u)
      }
      for(let k=0;k<9;k++){
        const prev=points.slice()
        for(let i=1;i<n;i++)points[i]=(prev[i-1]+2*prev[i]+prev[i+1])*.25
      }
      const pt=(i,d,y)=>{
        const q=map(start+(finish-start)*i/n,points[i]-d)
        q.y=h+y
        return q
      }
      for(let i=0;i<n;i++){
        const profile=[[-13,-8],[2,-7,stone],[9,-3,gold],[11,-2,pearl],[11,-1,aqua,lit],
          [10,0,stone],[8,0,pearl],[8,3,dark],[8,4,0xffb047,lit],[10,5,pearl],[10,6,gold],[-17,6,stone]]
        for(let j=1;j<profile.length;j++){
          const [d,y,color,batch=solid]=profile[j], [l,b]=profile[j-1]
          batch.face(color,pt(i,l,b),pt(i+1,l,b),pt(i+1,d,y),pt(i,d,y))
        }
        if(i%4===0)beam(pt(i,10,-1),pt(i,9,5),.67,.31,pearl,solid,5)
      }
      for(const [t,r] of bulges){
        const i=Math.round(n*t), q=pt(i,10,4)
        house(q.x,q.z,r,q.y,1,.96,true)
        beam(pt(i,-1,-12),q,1.4,3,stone)
      }
      return pt
    }
    const northFace=(x,u)=>north(x,-u)
    const lower=wall(northFace,-162,128,91,152,22,[[.12,15],[.62,9],[.93,13]])
    const mid=wall(northFace,-147,125,91,164,46,[[.26,18],[.52,15],[.81,14]])
    wall(northFace,-102,112,100,175,68,[[.22,10],[.8,17]])
    const south=(x,u)=>v(x,0,u)
    wall(south,92,215,45,181,25,[[.29,14],[.82,12]])
    wall(south,105,215,45,185,55,[[.25,20],[.77,15]])
    const across=(z,u)=>v(u,0,z)
    wall(across,-163,-60,183,280,33,[[.39,21]])
    // Walkways span the open canyon, offset from the tangents of the road.
    for(const [x,z,u,b,y] of [[100,-107,131,100,53],[126,-114,190,-100,37],[28,-119,149,89,81]]){
      const a=v(x,y,z),c=v(u,y,b)
      link(a,c,3)
      const top=a.clone().lerp(c,.5)
      top.y+=23
      for(let j=0;j<20;j++) {
        const pt=t=>a.clone().lerp(c,t).addScaledVector(yAxis,22*sin(t*PI)+2)
        beam(pt(j/20),pt((j+1)/20),.54,.54,pearl,solid,4)
        if(j%2)beam(pt(j/20),a.clone().lerp(c,j/20),.2,.2,gold,solid,4)
      }
    }
    for(const t of [.15,.44,.71]){
      const p=mid(Math.floor((medium?40:84)*t),9,5)
      lightTower(p.x,p.z,p.y,61+27*t,2.2)
    }
    for(let i=0;i<3;i++)promenade(v(-24,0,0),42+i*12,.7,5.23,1+i*2,5)
    for(const [x,z,r] of [[-27,-6,24],[13,42,14],[-59,38,18]])house(x,z,r,0,2,.82)
  }

  if(design===2) {
    // Each cradle branches from the underside of the banked ribbon.
    // The gardens taper over two turns and hang entirely from those ribs.
    const total=22
    for(let i=0;i<total;i++) {
      const a=.36+i*turn/10.45, r=24-17*i/(total-1)
      if(i===2 || i===9 || i===10 || i===13)continue
      const h=route(a).station.y
      const p=polar(a,r+105,h-5)
      house(p.x,p.z,r,p.y,2,.93,true)
      for(const side of [-1,1]) {
        const t=a+side*r*.0074
        const rib=polar(t,98,route(t).station.y+1.25)
        const bend=polar(t,106,h-7)
        const toe=polar(a+side*.05,105+r,h-6.6)
        beam(rib,bend,1.7,1.25,pearl)
        beam(bend,toe,1.25,2.1,pearl)
        beam(bend,polar(a,105+r*.28,h-3),.63,.62,second,lit)
      }
      link(polar(a,101,h+4),plus(p,0,5.5,0),1.7)
    }
    const center=v(0,0,0)
    for(let i=0;i<4;i++) {
      terraces(v(0,6*i,0),53-11*i,6,2,i>0)
      promenade(center,51-i*11,.65*i,4.12+.65*i,6*i+5)
    }
    garden(v(0,24,0),21)
    lightTower(0,0,22,163,5.1)
    for(let j=0;j<6;j++) {
      const point=t=>polar(t*2.6+j*turn/6,4+28*(1-t)**3,23+t*118)
      for(let i=0;i<16;i++)beam(point(i/16),point((i+1)/16),1.55-i*.073,1.48-i*.073,pearl,solid,5)
    }
  }
  // Moving couriers on the enclosed transit routes. Their vertex buffer is one draw.
  for(const [a,b] of movers)beam(a,plus(a,0,1,0),.78,.45,second,traffic,5)
  const pieces=[
    solid.mesh(new T.MeshStandardNodeMaterial({vertexColors:true,roughness:.46,metalness:.19,side:T.DoubleSide})),
    lit.mesh(new T.MeshBasicNodeMaterial({vertexColors:true,color:new T.Color(3,3,3),side:T.DoubleSide})),
    glass.mesh(new T.MeshStandardNodeMaterial({vertexColors:true,transparent:true,opacity:.33,roughness:.18,metalness:.23,depthWrite:false})),
    traffic.mesh(new T.MeshBasicNodeMaterial({vertexColors:true,color:new T.Color(5,5,5)}))
  ]
  pieces[0].castShadow=pieces[0].receiveShadow=true
  const offsets=pieces[3].geometry.attributes.position
  pieces[3].frustumCulled=false
  const initial=offsets.array.slice()
  function animate(t){
    movers.forEach(([a,b],i)=>{
      const d=b.clone().sub(a).multiplyScalar((i*.27+t*.12)%1)
      for(let k=i*30;k<(i+1)*30;k++)offsets.setXYZ(k,initial[k*3]+d.x,initial[k*3+1]+d.y,initial[k*3+2]+d.z)
    })
    offsets.needsUpdate=true
  }
  const tri=pieces.map(m=>m.geometry.attributes.position.count/3)
  return {root,animate,
    stats:{medium,gardens,tri,triangles:tri.reduce((a,b)=>a+b),draws:pieces.length,materials:new Set(pieces.map(m=>m.material)).size},
    mount(){
      root.add(...pieces)
      registerAcrossWater(pieces[2],'above')
      game.scene.add(root)
    },
    dispose(){
      root.removeFromParent()
      unregisterAcrossWater(pieces[2])
      for(const o of pieces){o.geometry.dispose();o.material.dispose()}
    }}
}

// The buggy is staged on the study mesh. Its real suspension and skin are retained.
// This is a camera rig, not a test of tyre grip or of the production road colliders.
export function pose(m,study,shot,seconds=0) {
  const {game,player,terrain}=m
  const toWorld=p=>study.root.localToWorld(p)
  const chase=shot==='climb'
  const a=chase?0.88+seconds*29/radius:-1.22
  const {station,across}=route(a)
  const ahead=route(a+.01).station.sub(station).normalize()
  const up=v().crossVectors(across,ahead).normalize()
  const right=v().crossVectors(ahead,up).normalize()
  const rotation=new T.Quaternion().setFromRotationMatrix(new T.Matrix4().makeBasis(right,up,ahead.clone().negate()))
  const car=toWorld(station.clone().addScaledVector(up,.86))
  const ground=localGround({...terrain.data.riftTraffic.town,...study.root.position},terrain.sampler)
  const hill=v(188,ground(188,123)+21,123)
  const [eye,target,fov,hour] = shot==='hill' ? [hill,v(-10,32,-5),57,19.42] :
    chase ? [station.clone().addScaledVector(ahead,-9.4).addScaledVector(up,4.6),
      station.clone().addScaledVector(ahead,9.2).addScaledVector(up,2.3).addScaledVector(right,-2.9),61,15+40/60] :
    [v(85,20.5,147),v(36,46,0),56,15+40/60]
  return {eye:toWorld(eye),target:toWorld(target),hour,fov,car,
    apply() {
      player.object.position.copy(car)
      player.object.quaternion.multiplyQuaternions(study.root.quaternion,rotation)
      player.object.updateMatrixWorld(true)
      study.animate(seconds+1.9)
    }}
}
