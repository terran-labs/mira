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
const stone = 0x395060, pearl = 0xf5efdc, dark = 0x172c3e, gold = 0xcb7437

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
const radius = 45
// A single tangent entry, progressive cant and a straight departure over open water.
function route(a) {
  const bank = 0.55*min(1,max(0,a/0.75),max(0,(end-a)/0.8))
  const dir = min(end,max(0,a))
  const station = polar(dir,radius,10+dir*5.3)
  const tangent = polar(dir+PI/2,1,0)
  station.addScaledVector(tangent,(a-dir)*radius)
  station.y -= max(0,a-end)*5.3
  if (a<0) station.y = max(4,10+a*2.7)
  return {station,across:polar(dir,cos(bank),sin(bank)),tangent}
}

export function createStudy({terrain,game},design,medium) {
  const {town} = terrain.data.riftTraffic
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
  let windows = 0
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
  function cabins(p,r,h,count,step=3.15,base=true) {
    const n = max(11,Math.round(turn*r/2.65))
    const low = base ? bottom(p,r)-p.y : h-1.6
    lathe(p,[[r*.73,low],[r*.82,h-2,stone],[r,h-.5,pearl],[r,h,dark],
      [r,h+step*count,dark],[r+.55,h+step*count+.34,pearl],[r+.3,h+step*count+.7,pearl],[0,h+step*count+.7,stone]],n)
    for(let j=0;j<count;j++) {
      const y=h+step*j, trim=(j%3===0)
      band(p,r+.04,y,trim?.62:.32,trim?pearl:stone,solid,n)
      for(let i=0;i<n;i++) {
        if((i+2*j)%9===0)continue
        const point=(u,b)=>polar((i+u)*turn/n,r+.075,y+b*step).add(p)
        const light=rand(),shade=light<.12?0x254862:light<.31?0x658c99:light<.5?0xff9a41:light<.76?0xffd16c:0xffecc1
        const off=rand()>.76?.41:.26
        lit.face(shade,point(.095,off),point(.91,off),point(.91,.8),point(.095,.8))
        windows++
      }
    }
    band(p,r+.6,h+step*count+.18,.18,aqua,lit,n)
  }

  // Subdivide an icosahedron, cut every crossing face at the equator and
  // inset each pane. The triangular members share their outside edges.
  function dome(p,r,tall=1,large=false) {
    const g = new T.IcosahedronGeometry(1,large?(medium?4:7):r>13?(medium?2:4):(medium?1:2))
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
      const inner=boundary.map(q=>place(q.clone().lerp(center,large?.046:.062)))
      const color = rand()>.8 ? 0x98eeff : rand()>.4 ? 0x2395b0 : 0x4685b0
      for(let k=0;k<inner.length;k++){
        const j=(k+1)%inner.length
        solid.face(pearl,outer[k],outer[j],inner[j],inner[k])
      }
      glass.face(color,...inner)
    }
    g.dispose()
    lathe(p,[[r+.55,-1],[r+.55,-.45,dark],[r+.4,-.2,pearl],[r,0,pearl]])
    band(p,r+.57,-.65,.27,aqua)
  }

  function garden(p,r,size=1) {
    const count = Math.round(r*(medium?.78:1.32))
    for(let i=0;i<count;i++) {
      const foot=polar(turn*i/count,r*(.48+rand()*.31),0).add(p)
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
        lit.face(i%2?0x3b862a:0x699820,stem,mid,tip)
      }
    }
  }
  function house(x,z,r,base,count=2,tall=.9,raised=false) {
    const p=v(x,base,z), top=plus(p,0,count*3.15+.7,0)
    cabins(p,r,0,count,3.15,!raised)
    garden(top,r)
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
    beam(a,b,r,r,0x459fbd,glass,10)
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
    [5.74,0,0x43556a],[5.9,0,pearl],[6.33,0,stone],[6.6,0,second,lit],[7.14,.2,pearl],
    [7.14,1.25,dark],[7.55,1.25,pearl],[7.55,1.04,aqua,lit],[7.55,0,stone],
    [7.9,-.22,pearl],[7.9,-.65,aqua,lit],[7,-1.4,pearl],[-7,-1.4,dark]
  ]
  const stations=[]
  for(let i=-14;i<0;i++)stations.push(i*.2)
  const count=medium?128:220
  for(let i=0;i<=count;i++)stations.push(end*i/count)
  for(let i=1;i<=23;i++)stations.push(end+6*i/23)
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
  for(let i=0;i<12;i++)support(i*turn/12)
  for(let i=1;i<=6;i++)support(end+i*.95)
  // Braced outward from one lap to the next, clear of both carriageways.
  for(let i=0;i<15;i++) {
    const a=i*turn/12
    const post=polar(a,55,route(a).station.y)
    const b=plus(post,0,turn*5.3-2,0)
    beam(post,b,.73,.36,pearl)
    beam(post,plus(route(a).station,0,2,0).add(polar(a,7,0)),.81,.45,stone)
    beam(b,plus(route(a+turn).station,0,-1.3,0).add(polar(a,6,0)),.75,.56,pearl)
    beam(post,plus(b,0,-7,0),.31,.14,aqua,lit,5)
  }

  // An offshore terminal. Open docking collar faces the road.
  const port=route(end+6.45).station
  lathe(port,[[11,bottom(port,12)-port.y],[13,-14,stone],[38,-4,pearl],[38,-2,dark],[38,-1,second,lit],[38,0,pearl],[0,0,stone]],44)
  for(const [dx,dz,h] of [[-6,-5,88],[5,20,50]]) {
    const p=plus(port,dx,0,dz), s=h/88
    lathe(p,[[8*s,0],[6*s,h*.12,stone],[9*s,h*.23,pearl],[9*s,h*.67,pearl],[8*s,h*.78,pearl],
      [6*s,h*.86,dark],[5*s,h*.88,aqua,lit],[3*s,h*.95,pearl],[0,h,pearl]],18)
    for(let j=0;j<3;j++) {
      const a=j*turn/3
      beam(polar(a,s*14,0).add(p),polar(a,s*7,h*.39).add(p),s*2.8,s*.8,pearl)
    }
  }
  lightTower(port.x-20,port.z+9,port.y,76)

  if(design===0) {
    // An entire park under glass. Balconies step up around its central tree.
    const center=v(0,0,0)
    cabins(center,32,1.8,3)
    const park=v(0,12,0)
    dome(park,32,1.54,true)
    garden(park,32,1.45)
    for(let k=0;k<4;k++)cabins(center,14-2*k,12+6.9*k,2,3.1,false)
    garden(v(0,39,0),9)
    lightTower(0,0,38,66,3.1)
    for(const [a,r,f] of [[.5,15,2],[1.08,21,3],[1.81,19,4],[2.52,16,2],[3.03,12,3],
      [3.64,19,2],[4.26,14,4],[4.79,19,2],[5.91,12,3]]) {
      const p=polar(a,65+r,2)
      house(p.x,p.z,r,p.y,f,1.07)
      if(a<5)link(polar(a,29,16),plus(p,0,f*3-1,0))
      if(f>=3)lightTower(p.x+6,p.z,1,46+f*8,r*.105)
    }
    for(const [x,z,r,n] of [[-94,43,11,2],[-40,92,12,3],[15,99,10,2],[94,-22,12,3],[90,34,10,2]])house(x,z,r,5,n)
  }
  if(design===1) {
    // Twin scalloped escarpments. Floor heights follow the bedrock at the back.
    for (const side of [-1,1]) {
      const chain=[]
      for(let i=0;i<6;i++) {
        const z=79-32*i+(side===1?6:0)
        const x=side*(72+9*cos(i*1.32))
        const h=[4,9,15,12,8,13][side===1?i:5-i]
        const y=max(2,ground(x,z)+1)
        const p=house(x,z,17.8,y,h,.83)
        chain.push(p)
        const lip=house(x+side*18,z+11,12.6,y,h+4,1.2)
        if(i%2===0) lightTower(lip.x,lip.z,lip.y-2,31+i*6,2.35)
        if(i)link(plus(chain[i-1],0,-4,0),plus(p,0,-4,0))
        for(let j=1;j<h/3;j++) {
          const shelf=plus(p,0,-j*9.45,0)
          lathe(shelf,[[17,-1.2],[20.2,-.22,pearl],[20.2,.12,second,lit],[17.3,.3,pearl]],medium?18:38)
        }
      }
    }
    for(const z of [-62,64]) {
      const a=v(-75,37,z), b=v(73,37,z)
      link(a,b,2.55)
      for(const d of [-1,1]){
        const p=v(d*57,39,z)
        beam(v(d*60,ground(d*60,z)-2,z),p,1.5,1.1,pearl)
        lightTower(p.x,z,37,31)
        beam(plus(p,0,22,0),v(d*13,36,z),.26,.26,pearl)
      }
    }
    house(0,-89,17,4,9)
    house(-30,-91,14,5,6)
    for(let i=0;i<3;i++) {
      const p=polar(i*turn/3,11,0)
      lightTower(p.x,p.z,0,68+i*11)
    }
  }
  if(design===2) {
    // Gardens sit in the crooks of branching supports on the outside of each lap.
    for(let i=0;i<25;i++) {
      const a=.28+i*turn/12
      const r=[10.1,13,9.2,12.4,14][i%5]
      const point=polar(a,59+r,route(a).station.y-6)
      const levels=i%3===1?3:2
      const h=house(point.x,point.z,r,point.y,levels,.94,true)
      const neck=polar(a,55,point.y+6)
      link(neck,plus(point,0,4,0),1.55)
      const core=polar(a,62,point.y-8)
      beam(core,point,1.1,3.3,pearl)
      beam(core,neck,1,.6,pearl)
      if(i<12)beam(v(core.x,ground(core.x,core.z)-3,core.z),core,2.5,1.2,stone)
      else beam(plus(core,0,-24,0),core,1.3,.96,stone)
      if(i>=12 && i%3===0)lightTower(point.x,point.z,h.y-1,32+i*.9,1.25)
    }
    for(let i=0;i<5;i++) {
      const p=polar(i*turn/5,18,0)
      const h=house(p.x,p.z,10,0,10+i*3,1.27)
      lightTower(p.x,p.z,h.y,47,1.8)
    }
    lightTower(0,0,0,142,4)
  }
  // Moving couriers on the enclosed transit routes. Their vertex buffer is one draw.
  for(const [a,b] of movers)beam(a,plus(a,0,1,0),.78,.45,second,traffic,5)
  const pieces=[
    solid.mesh(new T.MeshStandardNodeMaterial({vertexColors:true,roughness:.46,metalness:.19,side:T.DoubleSide})),
    lit.mesh(new T.MeshBasicNodeMaterial({vertexColors:true,color:new T.Color(2.25,2.25,2.25),side:T.DoubleSide})),
    glass.mesh(new T.MeshStandardNodeMaterial({vertexColors:true,transparent:true,opacity:.36,roughness:.18,metalness:.23,depthWrite:false})),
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
    stats:{medium,windows,tri,triangles:tri.reduce((a,b)=>a+b),draws:pieces.length,materials:new Set(pieces.map(m=>m.material)).size},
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
  const a=chase?4.56+seconds*29/radius:-2.07
  const {station,across}=route(a)
  const ahead=route(a+.01).station.sub(station).normalize()
  const up=v().crossVectors(across,ahead).normalize()
  const right=v().crossVectors(ahead,up).normalize()
  const rotation=new T.Quaternion().setFromRotationMatrix(new T.Matrix4().makeBasis(right,up,ahead.clone().negate()))
  const car=toWorld(station.clone().addScaledVector(up,.86))
  const ground=localGround(terrain.data.riftTraffic.town,terrain.sampler)
  const hill=v(174,ground(174,123)+5,123)
  const [eye,target,fov,hour] = shot==='hill' ? [hill,v(-13,31,0),47,18.78] :
    chase ? [station.clone().addScaledVector(ahead,-9.4).addScaledVector(up,3.5),
      station.clone().addScaledVector(ahead,9.2).addScaledVector(up,1.65).addScaledVector(right,-1.55),60,15.6] :
    [v(47,12.5,120),v(11,30,0),53,10.25]
  return {eye:toWorld(eye),target:toWorld(target),hour,fov,car,
    apply() {
      player.object.position.copy(car)
      player.object.quaternion.multiplyQuaternions(study.root.quaternion,rotation)
      player.object.updateMatrixWorld(true)
      study.animate(seconds+1.9)
    }}
}
