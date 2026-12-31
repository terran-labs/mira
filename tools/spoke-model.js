// The geometry lives only in the art study. Nothing imports this in the game.
import * as T from 'three/webgpu'
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js'
import { attribute, normalView, positionViewDirection, texture, vec3 } from 'three/tsl'
import { orchard, gardenMaterial } from '../src/world/architecture/riftColony/alder.ts'
import { grow } from '../src/world/terrain/tropicFlora/tropicSpecies.ts'
import { createTropicAtlasTexture } from '../src/world/terrain/tropicFlora/tropicMaterial.ts'
import { buildFernGeometry } from '../src/world/terrain/cascadeFronds.ts'
import { drain } from '../src/core/sliced.ts'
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
    const tint = Array.isArray(color) ? color : null
    const flat = tint ? null : new T.Color(color)
    const n = normals || v().subVectors(b,a).cross(v().subVectors(c,a)).normalize()
    const points = [a,b,c,d]
    for (const i of d ? [0,1,2,0,2,3] : [0,1,2]) {
      const p = points[i], h = normals ? normals[i] : n
      this.p.push(p.x,p.y,p.z)
      this.n.push(h.x,h.y,h.z)
      const col = tint ? tint[i] : flat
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

const end = 2.397*turn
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
  // Round the crest gradually into the descent.
  const exit=max(0,a-end)
  station.y += exit*rise - (rise+6.5)*(exit>1?exit-.5:exit*exit*.5)
  if (a<0) {
    const t=max(0,station.z-78)
    station.x-=.0028*t*t
    station.y = 13 + .00025*t*t
    if(station.z>150)station.y-=(station.z-150)*.119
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
  const aqua = [0x46c3d4,0xffb84c,0x86eaff][design]
  const second = [0xf9ae4c,0x70ecff,0xff8875][design]
  const fineness = medium ? 0.56 : 1
  const slices = r => max(12,Math.ceil(min(92,18+r*2)*fineness))
  const movers = []
  const footprint=new T.Box3()
  function include(p,r=0) {
    footprint.expandByPoint(plus(p,-r,0,-r))
    footprint.expandByPoint(plus(p,r,0,r))
  }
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
  // Individual vestibules in the retaining wall, each with a high curved head.
  function portals(p,r,level) {
    const n=Math.floor(turn*r/8.5)
    for(let i=0;i<n;i++){
      const a=(i+.5)*turn/n, wide=i%4!==0
      const axis=polar(a,1,0), side=polar(a+PI/2,1,0)
      const base=polar(a,r+.02,level+(wide?.58:.13)).add(p)
      const pt=(x,h)=>base.clone().addScaledVector(side,x).addScaledVector(yAxis,h)
      const width=wide?1.64:.84, h=wide?.81:1.5
      const tint=i%5===3?0xa8401f:wide?0xffb55a:0xffe3ac
      const outline=(x,y,u,w)=>lit.face(tint,pt(x,y),pt(u,w),pt(u,0),pt(x,0))
      outline(-width,h,-width*.6,h+.44)
      outline(-width*.6,h+.44,width*.6,h+.44)
      outline(width*.6,h+.44,width,h)
    }
  }
  function pathLamp(p) {
    const at=y=>plus(p,0,y,0)
    beam(at(-.2),at(1.5),.16,.12,stone,solid,4)
    beam(at(1.5),at(2.18),.28,.15,0xffe1a6,lit,5)
    const yellow=new T.Color(0xff8522).multiplyScalar(1.3), dim=new T.Color(0)
    const q=a=>{
      const v=polar(a,3.3,0).add(p)
      v.y=ground(v.x,v.z)+.19
      return v
    }
    for(let i=0;i<9;i++)glow.face([yellow,dim,dim],at(.21),q(turn*i/9),q(turn*(i+1)/9))
  }
  // Low, six wheel survey rovers. All their fittings share the town batches.
  function rover(x,z,yaw) {
    const pos=v(x,ground(x,z),z), f=polar(yaw,1,0), w=polar(yaw+PI/2,1,0)
    const pt=(a,b,h)=>pos.clone().addScaledVector(f,a).addScaledVector(w,b).addScaledVector(yAxis,h)
    beam(pt(-2.4,0,1.17),pt(1.87,0,1.17),.98,.92,pearl,solid,8)
    beam(pt(-1.48,0,1.74),pt(1.67,0,1.74),.77,.64,0x263644,solid,8)
    beam(pt(-1.41,0,2.37),pt(1.31,0,2.24),.17,.17,second,lit,6)
    for(const d of [-1,1]){
      for(const k of [-1.74,0,1.68]){
        beam(pt(k,d*.77,.62),pt(k,d*1.3,.62),.65,.65,dark,solid,8)
        beam(pt(k,d*1.3,.62),pt(k,d*1.34,.62),.65,.02,dark,solid,8)
        beam(pt(k,d*1.34,.62),pt(k,d*1.41,.62),.33,.01,gold,solid,7)
      }
      beam(pt(1.78,.6*d,1.39),pt(2.12,.6*d,1.39),.24,.23,0xffefbf,lit,7)
      const a=new T.Color(0xffbc70),b=new T.Color(0)
      glow.face([a,a,b,b],pt(2,d*.6,.23),pt(2,d*1.07,.23),pt(10,d*3,.23),pt(10,d*.15,.23))
    }
  }

  function terraces(p,r,h,count,raised=false) {
    const n=medium?max(12,Math.floor(slices(r)*.72)):slices(r), low=raised ? -3.7 : min(-1,bottom(p,r+5)-p.y)
    const section=[[r*(raised?.52:1.10),low],[r*(raised?.95:1.08),-.45,0xa75735],[r,.2,stone]]
    for(let j=0;j<count;j++) {
      const b=j*h/count, k=(j+1)*h/count
      if(r>8&&(!medium||j===0))portals(p,r+.26,b)
      section.push([r-.82,b+.42,dark],[r+.48,k-1.69,0x824436],[r+.54,k-.72,0xee8030,lit],
        [r+.72,k-.47,0xe97130,lit],[r+.79,k-.2,pearl],[r+.54,k,0xd4784b])
    }
    if(raised){
      section[0].push(pearl)
      section.unshift([0,low-.46],[r*.42,low-.46,dark],[r*.42,low,second,lit])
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
      const inner=boundary.map(q=>place(q.clone().lerp(center,large?.052:.066)))
      const color = center.y>.87 ? 0xffd484 : 0xffac63
      // Warm reflected light on the panes just above the planting beds.
      const spill=boundary.map(q=>new T.Color(0xff901e).multiplyScalar(1.42*(1-q.y)**4))
      glow.face(spill,...inner)
      for(let k=0;k<inner.length;k++){
        const j=(k+1)%inner.length
        lit.face(large?0x98ada6:0xb7bda8,outer[k],outer[j],inner[j],inner[k])
      }
      glass.face(color,...inner)
    }
    g.dispose()
    lathe(p,[[r+.55,-1],[r+.55,-.45,dark],[r+.4,-.2,pearl],[r,0,pearl]])
    band(p,r+.57,-.88,.68,0xffc364)
  }

  const trees=[], ferns=[],glow=new Batch()
  const fern=buildFernGeometry(medium?'far':'middle')
  const nurs=Array.from({length:3},(_,i)=>grow(0,medium?2:1,821+i))
  for(const g of [fern,...nurs])g.computeBoundingBox()
  function plant(p,h,kind,i){
    if(kind===0)trees.push({x:p.x,y:p.y,z:p.z,height:h})
    else {
      const g=kind===1?nurs[i%3]:fern, k=h/g.boundingBox.max.y
      const b=g.clone().scale(k,k,k).rotateY(i*2.4).translate(p.x,p.y,p.z)
      if(kind===1)ferns.push(b)
      else {
        const pos=b.attributes.position, idx=b.index.array
        for(let j=0;j<idx.length;j+=3) {
          const a=v().fromBufferAttribute(pos,idx[j]), d=v().fromBufferAttribute(pos,idx[j+1]), c=v().fromBufferAttribute(pos,idx[j+2])
          lit.face([0x549e29,0x317533,0x8cac28][i%3],a,d,c)
        }
        b.dispose()
      }
    }
  }
  // Give every terrace a sheltered footpath and pools of warm light.
  function lanterns(p,r,n,h) {
    for(let i=0;i<n;i++){
      const foot=polar(turn*i/n,r,h).add(p)
      const bulb=plus(foot,0,1.75,0)
      beam(foot,bulb,.12,.08,gold,solid,4)
      beam(plus(bulb,0,-.35,0),bulb,.12,.43,0xffb256,lit,5)
      beam(bulb,plus(bulb,0,.65,0),.43,.07,0xffeead,lit,5)
    }
  }
  function garden(p,r,size=1) {
    const big=r>36
    const count=big?19:r>17?9:6
    for(let i=0;i<count;i++) {
      const a=turn*(i+.56)/count
      const foot=polar(a,r*(.40+.12*sin(i*5)),.15).add(p)
      const k=i%3===0||i%5===2?0:1
      const h=(k?.62:.76)*size*r*(.8+.18*cos(i*7))
      if(!medium||i===0||i===1)plant(foot,h,k,i)
      if(i===0&&!medium)plant(p,r*size*.85,0,i)
      if(!medium||i===1)plant(polar(a+.14,r*.71,.15).add(p),r*.123,2,i)
    }
    lanterns(p,r*.86,big?44:medium?4:11,0)
    lathe(p,[[r*.67,.07],[r*.78,.1,0x316c42,lit],[r*.81,.12,0xcb6a29,lit],
      [r*.88,.1,0xea8728,lit],[r*.9,.09,0xffdf88,lit],[r*.97,.08,0x465b27,lit]],slices(r))
  }
  // Light spill is a vertex gradient on the ground, lit for this still.
  function wash(p,r,length){
    const cols=[0xff9036,0xc06023,0x351706,0x000000].map(c=>new T.Color(c))
    const pt=(a,j)=>{
      const q=polar(a,r+length*j/3,0).add(p)
      q.y=ground(q.x,q.z)+.37
      return q
    }
    const n=slices(r)*2
    for(let i=0;i<n;i++){
      const a=turn*i/n, b=turn*(i+1)/n
      for(let j=0;j<3;j++)glow.face([cols[j],cols[j],cols[j+1],cols[j+1]],pt(a,j),pt(b,j),pt(b,j+1),pt(a,j+1))
    }
  }
  function house(x,z,r,base,count=2,tall=.9,raised=false) {
    const p=v(x,base,z), top=plus(p,0,count*3.5,0)
    include(p,r+1)
    terraces(p,r,count*3.5,count,raised)
    if(!raised){berm(p,r);wash(p,r+1,9)}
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
    // Split the tubes so every hoop follows planetary curvature.
    const n=Math.ceil(a.distanceTo(b)/9)
    for(let i=0;i<n;i++) {
      const p=a.clone().lerp(b,i/n),q=a.clone().lerp(b,(i+1)/n)
      beam(p,q,r,r,0xffb973,glass,medium?6:10)
      for(const d of [-1,1]) {
        const u=plus(p,0,d*r,0),w=plus(q,0,d*r,0)
        beam(u,w,.37,.37,pearl,solid,4)
        beam(plus(u,0,.26,0),plus(w,0,.26,0),.18,.18,aqua,lit,4)
      }
    }
    for(let i=1;i<n;i++)beam(a.clone().lerp(b,i/n),a.clone().lerp(b,(i+.055)/n),r+.12,r+.12,pearl,solid,10)
    for(let i=1;i<n;i+=2) {
      const q=a.clone().lerp(b,i/n)
      beam(plus(q,0,r,0),plus(q,0,r+.8,0),.36,.19,0xffe09a,lit,5)
    }
    movers.push([a,b])
  }

  // Sweep one profile along the road. All three studies have the same sight lines.
  const deck = [
    [-7,-1.4],[-7.9,-1.12,pearl],[-7.9,-.22,aqua,lit],[-7.55,0,pearl],
    [-7.55,.55,stone],[-7.55,1.25,aqua,lit],[-7.14,1.25,aqua,lit],[-7.14,.2,dark],
    [-6.6,0,pearl],[-6.33,0,second,lit],[-5.9,0,stone],[-5.74,0,pearl],
    [5.74,0,0x293549],[5.9,0,pearl],[6.33,0,stone],[6.6,0,second,lit],[7.14,.2,pearl],
    [7.14,1.25,dark],[7.55,1.25,aqua,lit],[7.55,.55,aqua,lit],[7.55,0,stone],
    [7.9,-.22,pearl],[7.9,-1.12,aqua,lit],[7,-1.4,pearl],[-7,-1.4,dark]
  ]
  const stations=[]
  for(let i=-12;i<0;i++)stations.push(i*.2)
  const count=medium?162:314
  for(let i=0;i<=count;i++)stations.push(end*i/count)
  for(let i=1;i<=51;i++)stations.push(end+run*i/51)
  let prev
  for(const [i,a] of stations.entries()) {
    const {station:p,across:u}=route(a)
    const pt=(w,h)=>p.clone().addScaledVector(u,w).addScaledVector(yAxis,h)
    if(prev) {
      for(let j=1;j<deck.length;j++){
        const [w,h,color,batch=solid]=deck[j], [l,b]=deck[j-1]
        batch.face(color,prev(l,b),prev(w,h),pt(w,h),pt(l,b))
      }
      // Soft spill from each strip across the road and down its outer fascia.
      const black=new T.Color(0)
      for(const d of [-1,1]) {
        const tint=new T.Color(aqua).multiplyScalar(.6)
        const side=(w,h,x,k)=>glow.face([tint,tint,black,black],prev(d*w,h),pt(d*w,h),pt(d*x,k),prev(d*x,k))
        side(6.59,.08,3,.08)
        side(7.94,-.3,8.1,-2.6)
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
    beam(foot,hip,3.1,1.42,stone)
    for(const d of [-1,1])beam(hip,plus(p,0,-1,0).addScaledVector(u,5.4*d),1.15,.86,pearl)
  }
  for(let i=-4;i<0;i++)support(i*.52)
  support(0)
  for(let i=1;i<=7;i++)support(end+i*run/7)

  // Each swept ceramic rib leans into the turn. The fingers split only
  // at deck height. Nothing crisscrosses the front of the greenhouse.
  function arch(path,width,from,to,color,segments=medium?7:14) {
    const n=medium?6:10
    let prev
    for(let i=0;i<=segments;i++){
      const t=i/segments, point=path(t)
      const d=path(min(1,t+.001)).sub(path(max(0,t-.001))).normalize()
      const z=v().crossVectors(d,width).normalize(), x=v().crossVectors(z,d).normalize()
      const row=[]
      for(let j=0;j<n;j++) {
        const a=j*turn/n,k=from+(to-from)*t
        const normal=x.clone().multiplyScalar(cos(a)).addScaledVector(z,sin(a))
        row.push({p:point.clone().addScaledVector(normal,k),normal})
      }
      if(prev)for(let j=0;j<n;j++){
        const h=(j+1)%n
        const a=prev[j],b=prev[h],c=row[h],e=row[j]
        const stripe=j===0||j===Math.floor(n/2)
        ;(stripe?lit:solid).face(stripe?0xffb053:color,a.p,b.p,c.p,e.p,[a.normal,b.normal,c.normal,e.normal])
      }
      prev=row
    }
  }
  for(let i=0;i<8;i++) {
    const angle=(i+.54)*turn/8+(i===7?.37:0)
    const top=angle+(i<3?2:1)*turn
    const foot=polar(angle-.26,112,0)
    const low=min(ground(foot.x,foot.z)-3,8), high=route(top).station.y+1
    const f=t=>polar(angle-.26*(1-t)**1.34,100+12*(1-t)**2+4.5*sin(PI*t),low+(high-low)*t)
    const w=polar(angle,1,0)
    arch(f,w,4.2,1.5,pearl)
    for(let a=angle;a<=top;a+=turn) {
      const h=route(a).station.y+1
      const t=max(.04,(h-18-low)/(high-low))
      const start=f(t), end=polar(a,98,h)
      const ctrl=start.clone().lerp(end,.65).addScaledVector(w,2.5)
      ctrl.y=h-3
      const curve=new T.QuadraticBezierCurve3(start,ctrl,end)
      arch(u=>curve.getPoint(u),polar(a+PI/2,1,0),2.5,1.58,pearl,medium?4:9)
    }
    include(foot,6)
    terraces(v(foot.x,low+2,foot.z),6,4,1)
  }

  // Separate round berths over the sea, more than 600 m beyond the homes.
  const port=route(end+run).station
  for(const [dx,dz,h] of [[-17,-7,119],[7,49,82]]) {
    const deck=plus(port,dx,0,dz)
    lathe(deck,[[12,bottom(deck,12)-deck.y],[21,-23,stone],[33,-5,pearl],[33,-4,dark],[33,-1,second,lit],[33,0,pearl],[0,0,stone]],32)
    const p=plus(deck,-5,0,0), s=h/88
    lathe(p,[[8*s,0],[6*s,h*.12,stone],[9*s,h*.23,pearl],[9*s,h*.67,pearl],[8*s,h*.78,pearl],
      [6*s,h*.86,second,lit],[5*s,h*.88,aqua,lit],[3*s,h*.95,pearl],[0,h,pearl]],16)
    for(let j=0;j<3;j++) {
      const a=j*turn/3
      beam(polar(a,s*14,0).add(p),polar(a,s*7,h*.39).add(p),s*2.8,s*.8,pearl)
    }
    lightTower(p.x-20,p.z+9,port.y,115,5.2)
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

  for(let i=0;i<8;i++) {
    const p=polar(i*turn/8,93,0)
    p.y=ground(p.x,p.z)
    pathLamp(p)
    wash(p,0,17)
  }
  for(const [x,z,yaw] of [[89,55,.1],[91,52,.2],[93,49,.3],[-8,91,3.1],[-6,95,3.3],[36,91,3.72]])rover(x,z,yaw)
  if(design===0) {
    // The gardens rise on three retaining rings. A sand skirt and a
    // promenade meet the graded plain instead of ending in a vertical cut.
    const center=v(0,0,0)
    terraces(center,78,6,2)
    berm(center,78)
    wash(center,79,13)
    // A sheltered crescent follows the outer habitats.
    for(const [x,z,a,b] of [[-90,100,-36,122],[-36,122,18,132],[18,132,59,111],[138,21,130,-42],[130,-42,144,-81]]) {
      link(v(x,7,z),v(a,7,b),2.8)
    }
    const park=v(0,6,0)
    dome(park,78,1.19,true)
    for(const [r,y,h,n] of [[78,6,21,37],[52,19,24,21],[30,32,32,11]]) {
      const p=v(0,y,0)
      if(y>6) terraces(v(0,y-13,0),r,13,3)
      lathe(p,[[0,.04],[r*.83,.04,0x264622,lit],[r*.87,.05,0xffc971,lit],
        [r*.93,.06,0x933b16,lit],[r*.95,.06,0xffc465,lit],[r,.06,0x4e5c31,lit]],slices(r))
      for(let i=0;i<n;i++) {
        const a=(i+.51)*turn/n
        if(y===32)continue
        const point=polar(a,r-13+2.7*sin(i*17),y+.2)
        if(!medium||i%2===0)plant(point,h*(.72+.24*cos(i*2)),i%3===0?0:1,i)
        if(!medium)plant(polar(a+.05,r*.8,y+.2),4.6,2,i)
      }
      lanterns(p,r*.94,Math.round(r*.72),0)
      // Pools under the path lamps fade over the foliage and ceramic.
      const warm=new T.Color(0xff9d1c).multiplyScalar(1.6), black=new T.Color(0)
      for(let j=0;j<72;j++){
        const floor=(k,y)=>polar(k*turn/72,r*.9,y).add(p)
        glow.face([warm,warm,black,black],floor(j,.14),floor(j+1,.14),floor(j+1,7),floor(j,7))
      }
    }
    // A luminous arbor above the third terrace.
    for(let i=0;i<5;i++) {
      const a=i*turn/5+.52
      plant(polar(a,14+i%2*5,32),[32,40,23,49,21][i],0,i)
    }
    for(const [x,z,r,h,n] of [[-90,100,24,.91,2],[-36,122,25,1.07,2],[18,132,21,.74,4],
      [59,111,16,1.4,2],[138,21,25,1.25,2],[130,-42,19,.93,3],[144,-81,14,1.03,1]]) {
      const p=house(x,z,r,max(1,ground(x,z)),n,h)
      const u=v(x,0,z).normalize()
      const a=u.clone().multiplyScalar(77)
      a.y=5
      const foot=u.clone().multiplyScalar(81)
      const door=plus(p,0,-2,0).addScaledVector(u,-r)
      const right=v(u.z,0,-u.x)
      for(let j=0;j<20;j++) {
        const edge=(t,w)=>{
          const q=foot.clone().lerp(door,t).addScaledVector(right,w+4*sin(PI*t))
          q.y=ground(q.x,q.z)+.11
          return q
        }
        if(j%4===1)pathLamp(edge(j/20,3.15))
        for(const [l,b,c,m] of [[-3,-2.6,second,lit],[-2.6,2.6,0xb36b42,solid],[2.6,3,second,lit]])
          m.face(c,edge(j/20,l),edge((j+1)/20,l),edge((j+1)/20,b),edge(j/20,b))
      }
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
      // Deep reveals, a continuous soffit and a stone overburden. Follow the
      // sampled wall as it steps back with altitude. The study adds the rock
      // lip around each vault without changing the seed's height field.
      const n=medium?54:108, bays=6
      for(let i=0;i<=n;i++) {
        const x=start+(finish-start)*i/n
        let u=front
        for(;u<back;u+=1) {
          const q=map(x,u)
          if(ground(q.x,q.z)>h+3)break
        }
        points.push(u)
      }
      for(let k=0;k<8;k++){
        const prev=points.slice()
        for(let i=1;i<n;i++)points[i]=(prev[i-1]+2*prev[i]+prev[i+1])*.25
      }
      const pt=(i,d,y)=>{
        const q=map(start+(finish-start)*i/n,points[i]-d)
        q.y=h+y
        return q
      }
      function section(i) {
        const t=i/n
        const arch=Math.sqrt(max(0,1-(2*((t*bays)%1)-1)**2))
        const H=4+9*arch, edge=11+1.8*cos(12*t)+.8*sin(t*turn*4)
        const rock=1.5*cos(i*1.41)+1.5*sin(i*.6)
        return [[-18,-9],[3+rock,-9,0x602619],[edge,-5,0x923a26],[edge+2,-3,stone],
          [edge+3,-2,pearl],[edge+3,-1,0xffb342,lit],[edge+2,.1,gold],[edge+1,.3,pearl],
          [2,.3,0xba4920,lit],[2,1.1,0xffc078,lit],[2,H-2.2,0x321a1a,lit],
          [3,H-1.5,0xff8f25,lit],[7,H-1,0xb34317,lit],[edge,H,0xffcc71,lit],
          [edge+.3,H+1.2,pearl],[edge+1,H+1.8,gold],[edge+rock,18,0x8b3c28],
          [2+rock,22+.4*rock,0x963e1f],[-24,22,0x632118]]
      }
      for(let i=0;i<n;i++) {
        const l=section(i), r=section(i+1)
        include(pt(i,10,0))
        if(i===0||i===n-1){
          const j=i===0?0:n, face=section(j)
          for(let k=1;k<face.length;k++)solid.face(stone,pt(j,-16,4),pt(j,...face[k-1]),pt(j,...face[k]))
          beam(pt(j,6,-9),pt(j,7,17),5.3,3.9,stone)
        }
        for(let j=1;j<l.length;j++){
          const [d,y,color,batch=solid]=l[j], [w,b]=l[j-1]
          batch.face(color,pt(i,w,b),pt(i+1,...r[j-1]),pt(i+1,...r[j]),pt(i,d,y))
        }
        if(i%(n/bays)===0||i===n-1) {
          const j=i===n-1?n:i
          const p=pt(j,9,0)
          beam(p,pt(j,9,8),2.3,3.6,stone,solid,7)
          beam(pt(j,10.7,0),pt(j,10.7,6),.74,.5,pearl)
        }
        if(i%3===1) {
          const a=pt(i,4,1), b=pt(i,4,4)
          beam(a,b,.86,.84,0xffb947,lit,5)
          if(!medium&&i%6===1&&map===northFace)plant(pt(i,6,.5),5.3,1,i)
        }
      }
      for(const [t,r] of bulges){
        const i=Math.round(n*t), q=pt(i,4,3)
        house(q.x,q.z,r,q.y,1,.89,true)
        beam(pt(i,-4,-13),q,2.9,r*.65,stone)
      }
      return pt
    }
    const northFace=(x,u)=>north(x,-u)
    wall(northFace,-159,128,114,164,14,[[.16,22],[.51,16],[.89,19]])
    const mid=wall(northFace,-155,129,115,172,39,[[.25,21],[.67,17],[.94,16]])
    wall(northFace,-119,112,122,175,65,[[.16,17],[.47,23],[.85,17]])
    const south=(x,u)=>v(x,0,u)
    wall(south,114,210,45,181,21,[[.29,14],[.82,12]])
    wall(south,120,212,45,185,54,[[.25,20],[.77,15]])
    const across=(z,u)=>v(u,0,z)
    wall(across,-128,55,178,257,21,[[.27,23],[.81,19]])
    // Walkways span the open canyon, offset from the tangents of the road.
    for(const [x,z,u,b,y] of [[121,-120,151,111,59],[126,-118,242,-81,30],[26,-125,165,105,78]]){
      const a=v(x,y,z),c=v(u,y,b)
      link(a,c,3)
      for(let j=0;j<20;j++) {
        const pt=t=>a.clone().lerp(c,t).addScaledVector(yAxis,22*sin(t*PI)+2)
        beam(pt(j/20),pt((j+1)/20),.54,.54,pearl,solid,4)
        if(j%2)beam(pt(j/20),a.clone().lerp(c,j/20),.2,.2,gold,solid,4)
      }
    }
    for(const t of [.15,.44,.71]){
      const p=mid(Math.floor((medium?54:108)*t),9,9)
      lightTower(p.x,p.z,p.y,61+27*t,2.2)
    }
    // The canyon returns around the inside of the bend. Build up the short
    // rock face in the study so the mouths can recede into its thickness.
    const bays=7, seg=medium?8:16, n=seg*bays
    const shelf=(i,d,h)=>{
      const a=1.84+2.74*i/n
      return polar(a,63+d+1.3*sin(a*5.1)+1.14*cos(a*8),h)
    }
    function lip(i){
      const t=i/n, a=t*turn, wave=2*((i%seg)/seg)-1
      const apex=6+10*Math.sqrt(max(0,1-wave*wave))
      const bluff=sin(3*a)+1.8*sin(9*a)+1.2*sin(21*a)
      const crown=60+18*sin(a*.5)+bluff
      const section=[[-10,-6],[-6,3,stone],[-3,6,0x9d4226]]
      for(const y of [8,31])section.push(
        [-8,y-1,stone],[-8,y,pearl],[-7,y+.65,aqua,lit],[-6,y+.8,gold],
        [9,y+.8,stone],[9,y+1.5,0xffac4a,lit],[9,y+apex-2,0x361a20,lit],
        [7,y+apex-1,0xff7c23,lit],[-3,y+apex,0x87351a,lit],
        [-5,y+apex+.5,0xffcd78,lit],[-5,y+apex+1.25,pearl],
        [-3+.32*bluff,y+19,0x73321e],[0,y+20,0xad4e28])
      section.push([bluff,crown-4,0x91391e],[5+bluff,crown,0xb34f2a],[13,crown-2,0x8c351c],[16,crown-11,stone],[17,47,0x732b19],[14,45,gold],
        [16,37,0x954023],[16,34,stone],[15,32,0x903219],[17,26,0x8a3c24],[16,16,stone],[18,-8,0x732b19])
      return section
    }
    for(let i=0;i<n;i++) {
      const a=lip(i),b=lip(i+1)
      for(let j=1;j<a.length;j++) {
        const [, ,c,m=solid]=a[j]
        m.face(c,shelf(i,...a[j-1]),shelf(i+1,...b[j-1]),shelf(i+1,...b[j]),shelf(i,...a[j]))
      }
      for(const y of [8,31]){
        if(i%seg===0)beam(shelf(i,-4,y),shelf(i,-3,y+9),1.8,3.4,pearl)
        if(i%(seg/4)===seg/8){
          beam(shelf(i,4,y),shelf(i,4,y+4.3),1.3,1.15,0xffb341,lit,6)
          beam(shelf(i,-5,y),shelf(i,-5,y+2.6),.17,.42,0xffdb7a,lit,5)
          if(!medium)plant(shelf(i,0,y+.8),4.6,1,i)
        }
      }
    }
    for(const i of [0,n]){
      const face=lip(i)
      for(let j=1;j<face.length;j++)solid.face(stone,shelf(i,14,26),shelf(i,...face[j-1]),shelf(i,...face[j]))
      const p=shelf(i,4,-2)
      terraces(p,11,51,11)
      house(p.x,p.z,13,49,1,.95,true)
    }
    for(const [k,y,r] of [[.5,29,13],[1.6,5,14],[2.46,28,16],[3.57,5,13],[4.5,28,14],[5.55,5,12],[6.45,29,16]]){
      const p=shelf(k*seg,-6,y)
      house(p.x,p.z,r,p.y,1,.88,true)
      beam(plus(p,0,-y,0),p,r*.45,r*.78,stone)
      wash(p,r-2,10)
    }
    for(const i of [2,4,6]){
      const p=shelf(i*seg,6,47)
      lightTower(p.x,p.z,p.y,34+i*4,2.3)
    }
    for(const [k,x,z,h] of [[2.5,17,1,32],[5.5,17,1,10],[.5,17,1,32]]){
      const p=shelf(k*seg,-6,h)
      link(p,v(x,h,z),2.5)
    }
    terraces(v(17,0,1),14,30,7)
    house(17,1,19,30,1,.82,true)
    wash(v(17,0,1),15,28)
    for(let i=0;i<2;i++)promenade(v(15,0,0),20+i*10,.7,5.23,.3+i*.4,3)

  }

  if(design===2) {
    // Each cradle branches from the underside of the banked ribbon.
    // The gardens taper over two turns and hang entirely from those ribs.
    const sites=[.18,.72,2.31,2.98,3.67,4.32,4.96,6.2,6.8,7.28,8.52,9.11,9.77,10.39,11.06,11.7,12.39,13.05,13.72,14.46]
    const total=sites.length
    for(let i=0;i<total;i++) {
      const a=sites[i], r=28-20.5*i/(total-1)
      const h=route(a).station.y
      const p=polar(a,r+105,h-6)
      house(p.x,p.z,r,p.y,2,.93,true)
      for(const side of [-1,1]) {
        const t=a+side*r*.0074
        const rib=polar(t,98,route(t).station.y+1.25)
        const bend=polar(t,106,h-7)
        const toe=polar(a+side*.05,105+r,h-6.6)
        const curve=new T.QuadraticBezierCurve3(rib,plus(bend,0,-5,0),toe)
        arch(u=>curve.getPoint(u),polar(a+PI/2,1,0),2.2,1.3,pearl,medium?5:10)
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
    wash(center,55,25)
    lightTower(0,0,22,153,5.1)
    for(let j=0;j<6;j++) {
      const point=t=>polar(t*2.6+j*turn/6,4+28*(1-t)**3,10+t*131)
      for(let i=0;i<16;i++)beam(point(i/16),point((i+1)/16),1.55-i*.073,1.48-i*.073,pearl,solid,5)
    }
  }
  // Moving couriers on the enclosed transit routes. Their vertex buffer is one draw.
  for(const [a,b] of movers)beam(a,plus(a,0,1,0),.78,.45,second,traffic,5)
  const alder=drain(orchard(trees))
  const leaves=gardenMaterial()
  leaves.emissiveNode=texture(leaves.map).rgb.mul(attribute('color','vec3')).mul(vec3(1.34,1.86,.34))
  const palm=mergeGeometries(ferns)
  for(const g of [...ferns,...nurs,fern])g.dispose()
  const atlas=createTropicAtlasTexture().texture
  const palms=new T.MeshStandardNodeMaterial({map:atlas,side:T.DoubleSide,alphaTest:.34,vertexColors:true})
  palms.emissiveNode=attribute('color','vec3').mul(texture(atlas).rgb).mul(vec3(1.6,2.5,.5))
  const skin=new T.MeshBasicNodeMaterial({transparent:true,depthWrite:false})
  const rim=normalView.dot(positionViewDirection).abs().oneMinus()
  skin.colorNode=attribute('color','vec3').mul(1.3)
  skin.opacityNode=rim.pow(2).mul(.35).add(.062)
  const spill=new T.MeshBasicNodeMaterial({vertexColors:true,side:T.DoubleSide,transparent:true,blending:T.AdditiveBlending,depthWrite:false,opacity:.53})
  spill.forceSinglePass=true
  const pieces=[
    solid.mesh(new T.MeshStandardNodeMaterial({vertexColors:true,roughness:.46,metalness:.19,side:T.DoubleSide})),
    lit.mesh(new T.MeshBasicNodeMaterial({vertexColors:true,color:new T.Color(3,3,3),side:T.DoubleSide})),
    glass.mesh(skin),
    traffic.mesh(new T.MeshBasicNodeMaterial({vertexColors:true,color:new T.Color(5,5,5)})),
    new T.Mesh(alder,leaves),new T.Mesh(palm,palms),glow.mesh(spill)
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
  const tri=pieces.map(m=>(m.geometry.index?.count??m.geometry.attributes.position.count)/3)
  return {root,animate,
    stats:{medium,gardens,span:footprint.getSize(v()).toArray(),tri,triangles:tri.reduce((a,b)=>a+b),draws:pieces.length,materials:new Set(pieces.map(m=>m.material)).size},
    mount(){
      root.add(...pieces)
      registerAcrossWater(pieces[2],'above')
      registerAcrossWater(pieces[6],'above')
      game.scene.add(root)
    },
    dispose(){
      root.removeFromParent()
      unregisterAcrossWater(pieces[2])
      unregisterAcrossWater(pieces[6])
      leaves.map?.dispose()
      atlas.dispose()
      for(const o of pieces){o.geometry.dispose();o.material.dispose()}
    }}
}

// The buggy is staged on the study mesh. Its real suspension and skin are retained.
// This is a camera rig, not a test of tyre grip or of the production road colliders.
export function pose(m,study,shot,seconds=0) {
  const {game,player,terrain}=m
  const toWorld=p=>study.root.localToWorld(p)
  const chase=shot==='climb'
  const a=chase?0.57+seconds*29/radius:-1.25
  const {station,across}=route(a)
  const ahead=route(a+.01).station.sub(station).normalize()
  const up=v().crossVectors(across,ahead).normalize()
  const right=v().crossVectors(ahead,up).normalize()
  const rotation=new T.Quaternion().setFromRotationMatrix(new T.Matrix4().makeBasis(right,up,ahead.clone().negate()))
  const contact=player.getWaterWheels()[0]
  const car=toWorld(station.clone().addScaledVector(up,player.drawnTyreRadius-contact.y-.035))
  const ground=localGround({...terrain.data.riftTraffic.town,...study.root.position},terrain.sampler)
  const hill=v(186,238,88)
  const [eye,target,fov,hour] = shot==='hill' ? [hill,v(0,-18,0),66,19.595] :
    chase ? [station.clone().addScaledVector(ahead,-9.4).addScaledVector(yAxis,4.1),
      station.clone().addScaledVector(ahead,9.2).addScaledVector(yAxis,2.0).addScaledVector(right,-1.9),66,15+40/60] :
    [v(78,21,145),v(69,35,0),66,15+40/60]
  return {eye:toWorld(eye),target:toWorld(target),hour,fov,car,
    apply() {
      player.object.position.copy(car)
      player.object.quaternion.multiplyQuaternions(study.root.quaternion,rotation)
      player.object.updateMatrixWorld(true)
      study.animate(seconds+1.9)
    }}
}
