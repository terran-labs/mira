import * as T from 'three/webgpu'
import type { WorldFaunaContext } from '../../worldFauna'
import { joint, scenery, type Ground } from '../../worldFauna/sculpt'
import { clearance, type Hull } from './traffic'
import { ease } from './motion'
import { world, shoulders, ledge, type Site } from './habitat'
import { rack } from './bowling'
import { courtStart, gridStart, restStart, toss, type Match } from './games'
import { contact, square } from './board'

const jade=0x12c1a1, coral=0xf76026, quartz=0xffedae, basalt=0x2a2234
const sides=[-1,1]

export function courtMaterials(mobile:boolean) {
  const sand=scenery(new T.MeshStandardNodeMaterial({vertexColors:true,roughness:1,transparent:true,depthWrite:false}),mobile)
  const stone=scenery(new T.MeshStandardNodeMaterial({roughness:.92}),mobile)
  return {sand,stone,dispose(){ sand.dispose(); stone.dispose() }}
}

// Match the instance buffer lengths, colour attributes and shadows of the
// real draws without carving a distant court during world entry.
const boardCount=2, pebbleCount=64, rimCount=24, ringCount=5
export function courtStandIns(top:T.Group,mobile:boolean,materials:ReturnType<typeof courtMaterials>) {
  const strip=new T.PlaneGeometry()
  strip.setAttribute('color',new T.BufferAttribute(new Float32Array(16),4))
  const grooves=new T.Mesh(strip,materials.sand)
  grooves.receiveShadow=!mobile
  const stones=[boardCount,pebbleCount,ringCount,rimCount].map(count=>{
    const mesh=new T.InstancedMesh(new T.PlaneGeometry(),materials.stone,count)
    mesh.setColorAt(0,new T.Color())
    mesh.castShadow=mesh.receiveShadow=count!==rimCount && !mobile
    return mesh
  })
  const meshes=[grooves,...stones]
  for (const mesh of meshes) {
    mesh.visible=mesh.frustumCulled=false
    top.add(mesh)
  }
  return {meshes,dispose(){
    for (const mesh of meshes) {
      mesh.removeFromParent()
      mesh.geometry.dispose()
      if (mesh instanceof T.InstancedMesh) mesh.dispose()
    }
  }}
}

/** The courts share stone and sand materials. A low ridge on each side of a
 * darker trench makes a scratch legible even in overhead sun. */
export function court(top:T.Group,site:Site,ground:Ground,mobile:boolean,materials:ReturnType<typeof courtMaterials>,drawn?:WorldFaunaContext['drawnGround']) {
  const group=joint(top,'Lizard Games')
  const field=joint(group,'Sand court',site.x,0,site.z)
  field.rotation.y=-Math.atan2(site.dz,site.dx)
  const sand=(u:number,v:number)=>{
    const {x,z}=world(site,u,v)
    return ground(x,z)
  }
  const positions:number[]=[], colors:number[]=[], indices:number[]=[]
  const tint=new T.Color(), relief:number[]=[]
  // The transparent shoulders borrow the terrain colour. Split the
  // cross strokes at each intersection so the trench has one bottom.
  function line(x:number,z:number,b:number,d:number,width=.036,cap:'both'|'start'|'end'|'none'='both') {
    const len=Math.hypot(x-b,z-d), n=Math.max(3,Math.ceil(len/.047))
    for (let i=0;i<=n;i++) {
      const f=i/n, dist=Math.min(cap==='end' ? 1 : f,cap==='start' ? 1 : 1-f)
      const taper=cap==='none' ? 1 : .025+.975*ease(dist*len/.093)
      for (let j=-2;j<=2;j++) {
        const w=width*(j*.5+.046*Math.sin(i*2.2))*taper
        const u=x+f*(b-x)+w*(z-d)/len, v=z+f*(d-z)+w*(b-x)/len
        const k=positions.length/3
        positions.push(u,0,v)
        const lip=Math.abs(j)===1
        relief.push(.004+(lip ? .005*taper : 0))
        tint.set(j===0 ? 0x351907 : 0xe5a85c)
        colors.push(tint.r,tint.g,tint.b,(j===0 ? .94 : lip ? .32 : 0)*taper)
        if (i && j>-2) indices.push(k-6,k,k-1,k-6,k-5,k)
      }
    }
  }
  for (const s of sides) {
    line(.2*s,-.64,.2*s,.64)
    for (const [a,b] of [[-.68,-.2],[-.2,.2],[.2,.68]]) line(a,.2*s,b,.2*s,.036,a<-.2 ? 'start' : b>.2 ? 'end' : 'none')
    line(-1.76,-2+s*.49,1.84,-2+s*.49,.046)
    for (let i=0;i<36;i++) {
      const a=i*Math.PI/18, b=(i+1)*Math.PI/18
      line(s*1.48+.56*Math.cos(a),2+.56*Math.sin(a),s*1.48+.56*Math.cos(b),2+.56*Math.sin(b),.031,'none')
    }
    for (let i=0;i<4;i++) line(2.24+i*.087,s*.48,2.21+i*.087,s*.72,.019)
    line(2.15,s*.51,2.61,s*.68,.018)
  }
  line(-1.59,-2.45,-1.59,-1.55)
  const geometry=new T.BufferGeometry()
  const patch={spacing:0,relief:0,morph:0}
  geometry.setAttribute('position',new T.Float32BufferAttribute(positions,3))
  geometry.setAttribute('color',new T.Float32BufferAttribute(colors,4))
  geometry.setIndex(indices)
  geometry.computeVertexNormals()
  const grooves=new T.Mesh(geometry,materials.sand)
  const stone=materials.stone
  const pebble=new T.SphereGeometry(1,mobile ? 20 : 28,mobile ? 12 : 18)
  const points=pebble.attributes.position
  for (let i=0;i<points.count;i++) {
    const x=points.getX(i),y=points.getY(i),z=points.getZ(i)
    const k=1+.071*Math.sin(x*4+z*2)*Math.cos(3*y-z)+.04*x*y
    points.setXYZ(i,x*k,y*k,z*k)
  }
  pebble.computeVertexNormals()
  const pebbles=new T.InstancedMesh(pebble,stone,pebbleCount)
  pebbles.name='Court pebbles'
  // Pierced, rounded sandstone slabs. The high ends face outwards.
  const slab=new T.Shape()
  slab.moveTo(-.34,-.265); slab.lineTo(.34,-.265)
  slab.quadraticCurveTo(.4,-.265,.4,-.2); slab.lineTo(.4,.2)
  slab.quadraticCurveTo(.4,.265,.34,.265); slab.lineTo(-.34,.265)
  slab.quadraticCurveTo(-.4,.265,-.4,.2); slab.lineTo(-.4,-.2)
  slab.quadraticCurveTo(-.4,-.265,-.34,-.265)
  const hole=new T.Path()
  hole.absarc(0,0,.128,0,Math.PI*2,true)
  slab.holes.push(hole)
  const boards=new T.InstancedMesh(new T.ExtrudeGeometry(slab,{depth:.057,bevelThickness:.013,bevelSize:.013,bevelSegments:2,curveSegments:10}).rotateX(-Math.PI/2),stone,boardCount)
  const obj=new T.Object3D(), point=new T.Vector3()
  // The shared wave field carries the wake. These tiny, broken rims
  // of froth stay legible even where a whole foot is below one texel.
  const rims=new T.InstancedMesh(new T.TorusGeometry(1,.042,4,7,.83).rotateX(-Math.PI/2),stone,rimCount)
  const impacts=Array.from({length:12},()=>({x:0,y:0,z:0,time:-Infinity}))
  let cursor=0
  rims.setColorAt(0,tint.set(0x90bcc2))
  rims.frustumCulled=false
  rims.visible=false
  top.add(rims)
  function strike(x:number,y:number,z:number,time:number) {
    const hit=impacts[cursor++%impacts.length]
    hit.x=x; hit.y=y; hit.z=z; hit.time=time
  }
  function foam(time:number) {
    let n=0
    for (const hit of impacts) {
      const age=time-hit.time
      if (age<0 || age>.21) continue
      for (let i=0;i<2;i++) {
        const r=.048+age*.57+i*.011
        obj.position.set(hit.x,hit.y+.007,hit.z)
        obj.scale.set(r,.034*(1-age/.21),r*.86)
        obj.rotation.set(0,hit.time*19%6+i*2.43,0)
        obj.updateMatrix()
        rims.setMatrixAt(n,obj.matrix)
        rims.setColorAt(n++,tint.set(0x90bcc2))
      }
    }
    rims.count=n
    rims.visible=n>0
    if (n) {
      rims.instanceMatrix.needsUpdate=true
      rims.instanceColor!.needsUpdate=true
    }
  }
  // A ring is real open stonework. One instanced draw, only during a game.
  const rings=new T.InstancedMesh(new T.TorusGeometry(.106,.029,8,24).rotateX(-Math.PI/2),stone,ringCount)
  rings.name='Ivory noughts'
  rings.setColorAt(0,tint.set(quartz))
  const meshes=[grooves,boards,pebbles,rings]
  for (const mesh of meshes) {
    mesh.receiveShadow=!mobile
    mesh.castShadow=mesh!==grooves && !mobile
    mesh.frustumCulled=false
    field.add(mesh)
  }
  let count=0
  function put(x:number,y:number,z:number,a:number,b:number,c:number,color:number,tilt=0,yaw=0) {
    obj.position.set(x,y,z)
    obj.scale.set(a,b,c)
    obj.rotation.set(0,yaw,tilt,'YZX')
    obj.updateMatrix()
    pebbles.setMatrixAt(count,obj.matrix)
    pebbles.setColorAt(count++,tint.set(color))
  }
  function rock(x:number,z:number,h:number,r:number,color:number) {
    put(x,sand(x,z)+h,z,r,r,r,color)
  }
  // The terrain mesh changes as the camera approaches. Re-seat the
  // scratches and the fixed stones together when its local patch changes.
  function settle() {
    const p=geometry.attributes.position
    for (let i=0;i<p.count;i++) {
      p.setY(i,sand(p.getX(i),p.getZ(i))+relief[i]+.017*patch.morph)
    }
    p.needsUpdate=true
    geometry.computeVertexNormals()
    geometry.computeBoundingSphere()
    count=0
    for (let i=0;i<2;i++) {
      const s=sides[i]
      obj.position.set(s*1.48,sand(s*1.48,2)+.105,2)
      obj.rotation.set(0,0,s*.225)
      obj.scale.setScalar(1)
      obj.updateMatrix()
      boards.setMatrixAt(i,obj.matrix)
      boards.setColorAt(i,tint.set(0xc46b33))
    }
    for (const s of sides) {
      const u=s*1.78
      const top=sand(s*1.48,2)+.172, ground=sand(u,2)
      put(u,(top+ground)/2,2,.114,(top-ground)*.56,.21,0x85492a)
    }
    for (const [i,{u,v}] of (site.shelves ?? shoulders).entries())
      put(u,sand(u,v)-ledge.buried,v,ledge.width,ledge.height,ledge.depth,
        [0x9c6040,0xbb7446,0x99563a,0xc88755][i])
    boards.instanceMatrix.needsUpdate=true
  }
  settle()
  const fixed=count
  // The stones are scenery. A tyre can scatter them but can never
  // apply an impulse to a chassis. Rebuild only on a fresh round.
  const strikes=new Float64Array(9).fill(-Infinity)
  let previous='',groundChanged=false
  function topple(id:number,x:number,z:number,r:number,hulls:readonly Hull[],time:number) {
    if (strikes[id]===-Infinity && hulls.some(h=>clearance(h,x,z)<r)) strikes[id]=time
    return Number.isFinite(strikes[id]) ? ease((time-strikes[id])*3.4) : 0
  }
  function draw(m:Match,animals:{root:T.Group;rig:{jaw:T.Group}}[],away:boolean,hulls:readonly Hull[],time:number) {
    const runner=animals[m.runner]
    const carry=!away && m.game==='chase' && m.cast.length>1 && runner.root.visible && runner.root.userData.visiting===undefined
    group.visible ||= carry
    if (!group.visible) return
    if (drawn?.patchAt(site.x,site.z,4,patch) || groundChanged) {
      settle()
      groundChanged=false
    }
    count=fixed
    const round=m.cycle+'/'+m.game+(m.game==='bowling' && m.t>=courtStart+5 ? '/second' : '')
    if (round!==previous) { strikes.fill(-Infinity); previous=round }
    for (const s of sides) {
      const x=2.42*s, h=sand(x,0)
      const f=topple(s>0 ? 7 : 8,x,0,.24,hulls,time)
      for (let i=0;i<4;i++) {
        const r=.237-.039*i, u=x+.021*Math.sin(i)+s*i*.211*f, v=.31*Math.sin(i*4)*f
        const y=h+.089+i*(.21-.018*i)
        put(u,y+(sand(u,v)+r*.5-y)*f+.18*Math.sin(Math.PI*f),v,r,r*.51,r*.79,
          [0x74442e,0xc58554,0x9c6645,0x5d9481][i],.042*i+f*3.12,.91*i)
      }
    }
    const bowling=m.game==='bowling', reset=bowling ? ease((m.bowl-3.64)*1.84) : 1
    for (const [i,p] of m.pins.entries()) {
      if (!i) {
        const u=p.u+(-1.55-p.u)*reset,v=p.v+(-2.025-p.v)*reset
        rock(u,v,.124+.15*Math.sin(reset*Math.PI),p.r,jade)
        continue
      }
      if (p.removed) continue
      const start=rack(i)
      const hit=topple(i,p.u,p.v,.11,hulls,time)
      const u=p.u+(start.u-p.u)*reset+hit*.36
      const v=p.v+(start.v-p.v)*reset+hit*(p.v+2)*1.6
      const fall=Math.max(hit,p.fall*(1-reset)), tilt=-fall*1.57, yaw=hit ? 0 : p.yaw
      const h=sand(u,v)+.148-.063*fall+.096*Math.sin(Math.PI*fall)
      const dx=Math.cos(yaw)*Math.sin(-tilt),dz=-Math.sin(yaw)*Math.sin(-tilt)
      put(u-.026*dx,h,v-.026*dz,.086,.142,.086,quartz,tilt,yaw)
      put(u+.105*dx,h+.147*Math.cos(tilt),v+.105*dz,.052,.061,.052,coral,tilt,yaw)
    }
    if (m.game==='toss') {
      const a=toss(m.flight-.75,m.side,m.miss)
      const from=sand(1.99*m.side,2), to=sand(-1.48*m.side,2)
      const level=m.miss && m.flight>2.2 ? sand(a.u,a.v) : from+(to-from)*a.f
      put(a.u,level+a.height,2,.076,.076,.076,m.side>0 ? jade : coral)
    }
    rings.count=0
    if (m.game==='grid' && !away) {
      const turn=m.active
      if (m.placed===turn && turn<m.book.turns.length) {
        const player=animals[m.cast[turn%2]]
        field.worldToLocal(player.rig.jaw.getWorldPosition(point))
        const size=.052*ease(m.step*4)
        put(point.x,point.y,point.z,size,size*.64,size,turn%2 ? quartz : basalt)
      }
      // The pebble opens into the mark at contact. Leave the last
      // position on the sand long enough to read even a nine-turn draw.
      const fade=ease((restStart-m.t)/.9)
      for (let i=0;i<m.placed;i++) {
        const {u,v}=square(m.book.turns[i])
        const k=fade*(i===turn ? .3+.7*ease((m.step-contact)/.23) : 1)
        const h=sand(u,v)+.029
        if (i%2) {
          obj.position.set(u,h,v)
          obj.rotation.set(0,0,0)
          obj.scale.setScalar(k)
          obj.updateMatrix()
          rings.setColorAt(rings.count,tint.set(quartz))
          rings.setMatrixAt(rings.count++,obj.matrix)
        } else for (const side of sides) put(u,h,v,.158*k,.026*k,.031*k,basalt,0,side*.785)
      }
      if (rings.count) {
        rings.instanceMatrix.needsUpdate=true
        rings.instanceColor!.needsUpdate=true
      }
    }
    rings.visible=rings.count>0
    if (carry) {
      field.worldToLocal(runner.rig.jaw.getWorldPosition(point))
      put(point.x,point.y,point.z,.03,.024,.028,coral,.2)
    }
    pebbles.count=count
    pebbles.instanceMatrix.needsUpdate=true
    pebbles.instanceColor!.needsUpdate=true
  }
  function* warm() { yield* meshes; yield rims }
  function dispose() {
    for (const mesh of meshes) mesh.geometry.dispose()
    rims.removeFromParent(); rims.geometry.dispose(); rims.dispose()
    boards.dispose(); pebbles.dispose(); rings.dispose()
    group.removeFromParent()
  }
  // The grooves and the props keep their geometry. Only their frame and
  // contact with the drawn sand change when the court moves.
  function reseat(next:Site) {
    groundChanged=true
    if (site===next) return
    site=next
    field.position.set(site.x,0,site.z)
    field.rotation.y=-Math.atan2(site.dz,site.dx)
    patch.morph=patch.spacing=patch.relief=0
    previous=''
    for (const hit of impacts) hit.time=-Infinity
    rims.visible=false
  }
  return { group,draw,warm,dispose,strike,foam,reseat }
}
