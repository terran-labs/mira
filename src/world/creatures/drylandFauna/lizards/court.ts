import * as T from 'three/webgpu'
import { attribute, positionGeometry, vec3 } from 'three/tsl'
import { faunaDetail, faunaRange } from '../../../../../shared/faunaParams'
import { drain } from '../../../../core/sliced'
import { stoneLook } from '../../../terrain/BenthicReef'
import { lodDitherKeep, lodFadeValue } from '../../../lod/lodFadeNode'
import { lodLevelMesh } from '../../../lod/lodInstances'
import { LodField, registerLodKind } from '../../../lod/lodTransitions'
import type { WorldFaunaContext } from '../../worldFauna'
import { joint, scenery, type Ground } from '../../worldFauna/sculpt'
import { contact, square } from './board'
import { restStart, type Match } from './games'
import type { Site } from './habitat'
import { hammockSteps } from './hammocks'
import { ease } from './motion'
import { sandstoneSteps } from './slab'
import { slabPlan } from './slabPlan'
import { basalt, pebbleCount, quartz, riverStone, stones, type Cargo } from './stones'
import type { Hull } from './traffic'

const sides=[-1,1]
const rimCount=24, ringCount=5
const levels=registerLodKind({
  id:'desert.lizardHome',levels:['near','far'],transition:'dither',shadow:'level',
  reaches:()=>[(faunaDetail.value ? 19 : 13)*Math.max(.1,faunaRange.value)],
})

export function courtMaterials(mobile:boolean) {
  const sand=scenery(new T.MeshStandardNodeMaterial({vertexColors:true,roughness:1,transparent:true,depthWrite:false}),mobile)
  const stone=scenery(new T.MeshStandardNodeMaterial({roughness:.92}),mobile)
  const bed=scenery(new T.MeshStandardNodeMaterial({vertexColors:true,roughness:1,side:T.DoubleSide}),mobile)
  const pebble=scenery(new T.MeshStandardNodeMaterial({vertexColors:true,roughness:.93}),mobile)
  // The Desert arches' sediment, pits and grain at hand scale. The
  // narrow laminations follow one plane through the face and the deck.
  const rock=scenery(new T.MeshStandardNodeMaterial({vertexColors:true,side:T.DoubleSide}),mobile)
  const p=positionGeometry
  const layer=stoneLook(p,{scale:3,bedAt:vec3(p.x.mul(.46),p.y.mul(2.25),p.z.mul(.39)),
    relief:.38,bedding:.68,silt:.42})
  rock.colorNode=layer.gain.add(layer.anchor)
  rock.roughnessNode=layer.roughness
  rock.normalNode=layer.normal()
  for (const m of [bed,rock,pebble]) m.maskNode=lodDitherKeep(attribute<'float'>('lodFade','float'))
  return {sand,stone,rock,bed,pebble,dispose(){ sand.dispose(); stone.dispose(); rock.dispose(); bed.dispose(); pebble.dispose() }}
}

function carving(shape:T.BufferGeometry,material:T.Material,count:number,name:string,mobile:boolean) {
  const {mesh,fade}=lodLevelMesh(shape,material,count,name,{tinted:true})
  mesh.receiveShadow=mesh.castShadow=!mobile
  mesh.count=count
  mesh.visible=true
  return {mesh,fade:fade!}
}

function scratches(shape:T.BufferGeometry,material:T.Material,mobile:boolean) {
  const mesh=new T.Mesh(shape,material)
  mesh.receiveShadow=!mobile
  mesh.userData.waterSortExempt='Scratched into dry sand on the sandstone deck'
  return mesh
}

// Precompile the exact layouts and instance capacities used by both sites.
export function courtStandIns(top:T.Group,mobile:boolean,materials:ReturnType<typeof courtMaterials>) {
  const strip=new T.PlaneGeometry()
  strip.setAttribute('color',new T.BufferAttribute(new Float32Array(16),4))
  const face=new T.PlaneGeometry()
  face.setAttribute('color',new T.BufferAttribute(new Float32Array(12),3))
  const grooves=scratches(strip,materials.sand,mobile)
  const stones=[ringCount,rimCount].map(count=>{
    const mesh=new T.InstancedMesh(new T.PlaneGeometry(),materials.stone,count)
    mesh.setColorAt(0,new T.Color())
    mesh.castShadow=mesh.receiveShadow=count!==rimCount && !mobile
    return mesh
  })
  const meshes=[grooves,...stones,carving(face,materials.bed,1,'Weave',mobile).mesh,
    carving(face.clone(),materials.rock,1,'Sandstone',mobile).mesh,
    carving(face.clone(),materials.pebble,pebbleCount,'Pebbles',mobile).mesh]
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

export function court(...args:Parameters<typeof courtSteps>) { return drain(courtSteps(...args)) }

export function* courtSteps(top:T.Group,site:Site,ground:Ground,mobile:boolean,materials:ReturnType<typeof courtMaterials>,
  _drawn?:WorldFaunaContext['drawnGround'],_ctx?:WorldFaunaContext) {
  const plan=slabPlan(site)
  // A cancelled late build leaves no partial home in the scene.
  const shapes=[]
  for (const fine of [true,false]) {
    const rock=yield* sandstoneSteps(site,plan,ground,fine,mobile)
    yield
    const bed=yield* hammockSteps(plan,fine,mobile)
    shapes.push({rock,bed,fine})
    yield
  }
  const group=joint(top,'Lizard Games')
  const field=joint(group,'Sand court',site.x,site.y,site.z)
  field.rotation.y=-Math.atan2(site.dz,site.dx)
  const {deck}=plan
  const detail=new LodField(levels,1)
  const forms=shapes.map(({rock,bed,fine})=>{
    const stone=carving(rock,materials.rock,1,'Wind-cut sandstone',mobile)
    const grass=carving(bed.geometry,materials.bed,1,'Plaited grass',mobile)
    const rocks=carving(riverStone(fine,mobile,plan.seed),materials.pebble,pebbleCount,'Court pebbles',mobile)
    const parts=[stone,grass,rocks]
    for (const {mesh} of parts) {
      field.add(mesh)
      mesh.visible=fine
    }
    return {parts,pebbles:rocks.mesh,settle:bed.settle}
  })
  let last=0
  function view(metric:number) {
    detail.begin()
    if (!group.visible) return
    const now=performance.now()/1000
    const level=detail.step(0,metric,Math.min(.1,now-last))
    last=now
    const mix=detail.mix[0]
    for (let i=0;i<forms.length;i++) {
      const value=lodFadeValue(mix,i!==level)
      for (const {mesh,fade} of forms[i].parts) {
        mesh.visible=i===level || (mix<1 && i===detail.from[0])
        if (!mesh.visible || fade.array[0]===value) continue
        fade.array.fill(value)
        fade.needsUpdate=true
      }
    }
  }
  const positions:number[]=[], colors:number[]=[], indices:number[]=[]
  const tint=new T.Color()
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
        const lip=Math.abs(j)===1
        const pile=.013+.003*Math.sin(9*u+21*v)+.002*j
        positions.push(u,deck+.001+(lip ? pile*taper : j===0 ? 0 : .003),v)
        tint.set(j===0 ? 0x663512 : 0xefbe6b)
        colors.push(tint.r,tint.g,tint.b,(j===0 ? .98 : lip ? .77 : 0)*taper)
        if (i && j>-2) indices.push(k-6,k,k-1,k-6,k-5,k)
      }
    }
  }
  for (const s of sides) {
    line(.2*s,-.64,.2*s,.64)
    for (const [a,b] of [[-.68,-.2],[-.2,.2],[.2,.68]]) line(a,.2*s,b,.2*s,.036,a<-.2 ? 'start' : b>.2 ? 'end' : 'none')
  }
  const geometry=new T.BufferGeometry()
  geometry.setAttribute('position',new T.Float32BufferAttribute(positions,3))
  geometry.setAttribute('color',new T.Float32BufferAttribute(colors,4))
  geometry.setIndex(indices)
  geometry.computeVertexNormals()
  const grooves=scratches(geometry,materials.sand,mobile)
  const stone=materials.stone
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
  const meshes=[grooves,rings,...forms.flatMap(f=>f.parts.map(p=>p.mesh))]
  rings.receiveShadow=rings.castShadow=!mobile
  rings.frustumCulled=false
  rings.visible=false
  field.add(rings,grooves)
  let count=0
  function put(x:number,y:number,z:number,a:number,b:number,c:number,color:number,tilt=0,yaw=0) {
    obj.position.set(x,y,z)
    obj.scale.set(a,b,c)
    obj.rotation.set(0,yaw,tilt,'YZX')
    obj.updateMatrix()
    tint.set(color)
    for (const {pebbles} of forms) {
      pebbles.setMatrixAt(count,obj.matrix)
      pebbles.setColorAt(count,tint)
    }
    count++
  }
  function finish() {
    for (const {pebbles} of forms) {
      pebbles.count=count
      pebbles.instanceMatrix.needsUpdate=true
      pebbles.instanceColor!.needsUpdate=true
    }
  }
  const arrange=stones(plan,put)
  arrange(()=>undefined)
  finish()
  function draw(m:Match & Cargo,animals:{root:T.Group;rig:{jaw:T.Group}}[],away:boolean,_hulls:readonly Hull[],_time:number) {
    if (!group.visible) return
    count=0
    for (const form of forms) form.settle(m.beds)
    arrange(i=>{
      const animal=animals[i]
      return animal?.root.visible ? field.worldToLocal(animal.rig.jaw.getWorldPosition(point)) : undefined
    },m.pins,m)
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
        const h=deck+.029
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
    finish()
  }
  function* warm() { yield* meshes; yield rims }
  function dispose() {
    for (const mesh of meshes) {
      mesh.geometry.dispose()
      if (mesh instanceof T.InstancedMesh) mesh.dispose()
    }
    rims.removeFromParent(); rims.geometry.dispose(); rims.dispose()
    group.removeFromParent()
  }
  return { group,draw,warm,dispose,strike,foam,view }
}
