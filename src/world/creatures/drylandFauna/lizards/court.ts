import * as T from 'three/webgpu'
import type { WorldFaunaContext } from '../../worldFauna'
import { joint, scenery, type Ground } from '../../worldFauna/sculpt'
import { ease } from './motion'
import { world, type Site } from './habitat'
import { square, toss, type Match } from './games'

const jade=0x12c1a1, coral=0xf76026, quartz=0xffedae, basalt=0x2a2234
const sides=[-1,1]

export function courtMaterials(mobile:boolean) {
  const sand=scenery(new T.MeshStandardNodeMaterial({vertexColors:true,roughness:1}),mobile)
  const stone=scenery(new T.MeshStandardNodeMaterial({roughness:.92}),mobile)
  return {sand,stone,dispose(){ sand.dispose(); stone.dispose() }}
}

/** The courts share three draws. A low ridge on each side of a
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
  const tint=new T.Color()
  function line(x:number,z:number,b:number,d:number,width=.046) {
    const len=Math.hypot(x-b,z-d), n=Math.ceil(len/.1)
    for (let i=0;i<=n;i++) {
      const f=i/n
      for (let j=-2;j<=2;j++) {
        const w=width*(j*.56+.08*Math.sin(i*4))
        const u=x+f*(b-x)+w*(z-d)/len, v=z+f*(d-z)+w*(b-x)/len
        const k=positions.length/3
        positions.push(u,sand(u,v)+(Math.abs(j)===1 ? .025 : .008),v)
        tint.set(j===0 ? 0x35180f : Math.abs(j)===1 ? 0xd89548 : 0xf2ba6e)
        colors.push(tint.r,tint.g,tint.b)
        if (i && j>-2) indices.push(k-6,k,k-1,k-6,k-5,k)
      }
    }
  }
  for (const s of sides) {
    line(.2*s,-.64,.2*s,.64)
    line(-.64,.2*s,.64,.2*s)
    line(-1.76,-2+s*.49,1.84,-2+s*.49,.046)
    for (let i=0;i<36;i++) {
      const a=i*Math.PI/18, b=(i+1)*Math.PI/18
      line(s*1.48+.56*Math.cos(a),2+.56*Math.sin(a),s*1.48+.56*Math.cos(b),2+.56*Math.sin(b))
    }
    for (let i=0;i<4;i++) line(2.24+i*.087,s*.48,2.21+i*.087,s*.72,.019)
    line(2.15,s*.51,2.61,s*.68,.018)
  }
  line(-1.59,-2.45,-1.59,-1.55)
  const geometry=new T.BufferGeometry()
  const patch={spacing:0,relief:0,morph:0}
  geometry.setAttribute('position',new T.Float32BufferAttribute(positions,3))
  geometry.setAttribute('color',new T.Float32BufferAttribute(colors,3))
  geometry.setIndex(indices)
  geometry.computeVertexNormals()
  const grooves=new T.Mesh(geometry,materials.sand)
  const stone=materials.stone
  const pebbles=new T.InstancedMesh(new T.SphereGeometry(1,16,10),stone,64)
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
  const boards=new T.InstancedMesh(new T.ExtrudeGeometry(slab,{depth:.057,bevelThickness:.013,bevelSize:.013,bevelSegments:2,curveSegments:10}).rotateX(-Math.PI/2),stone,2)
  const obj=new T.Object3D(), point=new T.Vector3()
  // The shared wave field carries the wake. These tiny, broken rims
  // of froth stay legible even where a whole foot is below one texel.
  const rims=new T.InstancedMesh(new T.TorusGeometry(1,.055,5,26,5.48).rotateX(-Math.PI/2),stone,24)
  const impacts=Array.from({length:12},()=>({x:0,y:0,z:0,time:-Infinity}))
  let cursor=0
  rims.setColorAt(0,tint.set(0xbaf6ff))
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
      if (age<0 || age>.34) continue
      for (let i=0;i<2;i++) {
        const r=.054+age*.64+i*.038
        obj.position.set(hit.x,hit.y+.007,hit.z)
        obj.scale.set(r,.062*(1-age/.34),r*.86)
        obj.rotation.set(0,hit.time%6+i*3,0)
        obj.updateMatrix()
        rims.setMatrixAt(n,obj.matrix)
        rims.setColorAt(n++,tint.set(0xbaf6ff))
      }
    }
    rims.count=n
    rims.visible=n>0
    if (n) {
      rims.instanceMatrix.needsUpdate=true
      rims.instanceColor!.needsUpdate=true
    }
  }
  const meshes=[grooves,boards,pebbles]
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
      const lip=i%5===1 || i%5===3
      p.setY(i,sand(p.getX(i),p.getZ(i))+(lip ? .026 : .009)+.025*patch.morph)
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
      const x=2.42*s, h=sand(x,0)
      for (let i=0;i<4;i++) {
        const r=.24-.041*i
        put(x+.032*Math.sin(i),h+.075+i*(.207-.019*i),0,r,r*.52,r*.82,i===3 ? jade : i%2 ? quartz : 0x89412a,.06*i,i)
      }
      for (let i=-1;i<=1;i++) {
        const v=s*2.79
        put(.47*i,sand(.47*i,v)+.055,v,.23,.091,.15,0x924b2c,0,.1*i)
      }
    }
    boards.instanceMatrix.needsUpdate=true
  }
  settle()
  const fixed=count
  function draw(m:Match,animals:{root:T.Group;rig:{jaw:T.Group}}[],away:boolean) {
    const runner=animals[m.runner]
    const picked=m.game==='huddle' && m.leg>.72 && m.leg<1
    const carry=!away && (m.game==='chase' || picked) && runner.root.visible
    group.visible ||= carry
    if (!group.visible) return
    if (drawn?.patchAt(site.x,site.z,4,patch)) settle()
    count=fixed
    const bowling=m.game==='bowling', reset=bowling ? ease((m.bowl-3.64)*1.84) : 1
    for (const [i,p] of m.pins.entries()) {
      if (!i) {
        const u=p.u+(-1.55-p.u)*reset,v=p.v+(-2.025-p.v)*reset
        rock(u,v,.124+.15*Math.sin(reset*Math.PI),p.r,jade)
        continue
      }
      const row=Math.floor((Math.sqrt(8*(i-1)+1)-1)/2)
      const u=p.u+(.91+row*.19-p.u)*reset
      const v=p.v+(-2+.219*(i-1-row*(row+1)/2-row*.5)-p.v)*reset
      const t=p.hit<0 ? 0 : Math.max(0,m.bowl-1.22-p.hit)
      const fall=ease(t*4)*(1-reset), tilt=-fall*1.53, yaw=-Math.atan2(p.dv,p.du)
      const h=sand(u,v)+.136-.056*fall+.18*Math.sin(Math.PI*fall)
      put(u,h,v,.086,.155,.086,quartz,tilt,yaw)
      const shift=-.154*Math.sin(tilt)
      put(u+shift*Math.cos(yaw),h+.154*Math.cos(tilt),v-shift*Math.sin(yaw),.052,.067,.052,coral,tilt,yaw)
    }
    if (m.game==='toss') {
      const a=toss(m.flight-.75,m.side)
      const from=sand(1.99*m.side,2), to=sand(-1.48*m.side,2)
      const level=from+(to-from)*a.f
      put(a.u,level+a.height,2,.076,.076,.076,m.side>0 ? jade : coral)
    }
    if (m.game==='grid') {
      const turn=Math.floor((m.t-40)/1.62)
      if (!away && m.placed===turn && turn<m.book.turns.length) {
        const player=animals[turn%2]
        player.rig.jaw.getWorldPosition(point)
        field.worldToLocal(point)
        put(point.x,point.y,point.z,.064,.041,.061,turn%2 ? quartz : basalt)
      }
      const sweep=ease((m.t-56.7)/.87)
      for (let i=0;sweep<1 && i<m.placed;i++) {
        const {u,v}=square(m.book.turns[i])
        const x=u+(i%2 ? 1 : -1)*sweep
        put(x,sand(x,v)+.054,v,.137*(1-sweep),.071,.129*(1-sweep),i%2 ? quartz : basalt,.07,i)
      }
    }
    if (carry) {
      field.worldToLocal(runner.rig.jaw.getWorldPosition(point))
      put(point.x,point.y,point.z,.03,.024,.028,coral,.2)
    } else if (m.game==='huddle') rock(0,0,.035,.038,coral)
    pebbles.count=count
    pebbles.instanceMatrix.needsUpdate=true
    pebbles.instanceColor!.needsUpdate=true
  }
  function* warm() { yield* meshes; yield rims }
  function dispose() {
    for (const mesh of meshes) mesh.geometry.dispose()
    rims.removeFromParent(); rims.geometry.dispose(); rims.dispose()
    boards.dispose(); pebbles.dispose()
    group.removeFromParent()
  }
  return { group,draw,warm,dispose,strike,foam }
}
