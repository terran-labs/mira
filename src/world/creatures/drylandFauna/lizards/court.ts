import * as T from 'three/webgpu'
import { attribute, float, mix, normalView, positionGeometry, vec3 } from 'three/tsl'
import { faunaDetail, faunaRange } from '../../../../../shared/faunaParams'
import { retire } from '../../../../core/retire'
import { drain } from '../../../../core/sliced'
import { stoneLook } from '../../../terrain/BenthicReef'
import { lodDitherKeep, lodFadeValue } from '../../../lod/lodFadeNode'
import { addFade, lodLevelMesh } from '../../../lod/lodInstances'
import { LodField, registerLodKind } from '../../../lod/lodTransitions'
import type { WorldFaunaContext } from '../../worldFauna'
import { useHeadlightsOnly } from '../../worldFauna/coatLight'
import { joint, scenery, type Ground } from '../../worldFauna/sculpt'
import { contact, restingPieces, square } from './board'
import type { Match } from './games'
import type { Site } from './habitat'
import { hammockSteps } from './hammocks'
import { angleDiff, ease } from './motion'
import { sandSheet, sandstoneSteps } from './slab'
import { slabPlan } from './slabPlan'
import { pebbleCount, riverStone, stones, type Cargo } from './stones'
import type { Hull } from './traffic'

/** The Desert's palette: the lizards live nowhere else. */
const DESERT=1
const sides=[-1,1]
const rimCount=24, twigCount=10
const levels=registerLodKind({
  id:'desert.lizardHome',levels:['near','far'],transition:'dither',shadow:'level',
  reaches:()=>[(faunaDetail.value ? 19 : 13)*Math.max(.1,faunaRange.value)],
})

export function courtMaterials(mobile:boolean,look?:WorldFaunaContext['look']) {
  const sand=scenery(new T.MeshStandardNodeMaterial({vertexColors:true,roughness:1,transparent:true,depthWrite:false}),mobile)
  if (look) {
    // The drifts sample the same world fields as the pond bank.
    // The grid strokes (soil.z = 0) keep the deck's own grit.
    const soil=attribute<'vec3'>('aSoil','vec3')
    const earth=look.openGround(soil.x,soil.y,DESERT)
    sand.colorNode=mix(vec3(1),vec3(earth.col),soil.z)
    sand.roughnessNode=mix(float(1),earth.roughness,soil.z)
    sand.normalNode=mix(normalView,earth.normal(normalView),soil.z).normalize()
  }
  const pieces=scenery(new T.MeshStandardNodeMaterial({vertexColors:true}),mobile)
  pieces.roughnessNode=attribute<'float'>('courtRoughness','float')
  const bed=scenery(new T.MeshStandardNodeMaterial({vertexColors:true,roughness:1,side:T.DoubleSide}),mobile)
  // The Desert arches' sediment, pits and grain at hand scale. The
  // narrow laminations follow one plane through the face and the deck.
  const rock=scenery(new T.MeshStandardNodeMaterial({vertexColors:true,side:T.DoubleSide}),mobile)
  sand.name='Lizard court sand and scratches'
  pieces.name='Lizard court pieces'
  bed.name='Lizard hammock weave'
  rock.name='Lizard sandstone ledge'
  const p=positionGeometry
  const layer=stoneLook(p,{scale:3,bedAt:vec3(p.x.mul(.46),p.y.mul(2.25),p.z.mul(.39)),
    relief:.38,bedding:.68,silt:.42})
  rock.colorNode=layer.gain.add(layer.anchor)
  rock.roughnessNode=layer.roughness
  rock.normalNode=layer.normal()
  for (const m of [bed,rock,pieces]) {
    m.maskNode=lodDitherKeep(attribute<'float'>('lodFade','float'))
    useHeadlightsOnly(m)
  }
  return {sand,pieces,rock,bed,dispose(){ sand.dispose(); pieces.dispose(); rock.dispose(); bed.dispose() }}
}

// Give the small instanced pieces one shader layout. Stones get their fade
// from lodLevelMesh. Twigs, grains and foam keep only the arrival fade.
function withRoughness(shape:T.BufferGeometry,count:number,roughness:number) {
  shape.setAttribute('courtRoughness',new T.InstancedBufferAttribute(new Float32Array(count).fill(roughness),1))
  return shape
}

export function loosePiece(shape:T.BufferGeometry,count:number,roughness=.92) {
  shape.deleteAttribute('uv')
  if (!shape.hasAttribute('color'))
    shape.setAttribute('color',new T.BufferAttribute(new Float32Array(shape.getAttribute('position').count*3).fill(1),3))
  addFade(shape,count)
  return withRoughness(shape,count,roughness)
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
  mesh.userData.waterSortExempt='Dry sand on the deck and against the foot of the rock'
  return mesh
}

// A snapped twig with one worn fork. Local X runs along the bark,
// local Z gives the bow, so each instance can bend a little differently.
function twigShape() {
  const p:number[]=[], c:number[]=[], indices:number[]=[]
  const sides=7
  function limb(rows:number[][]) {
    const start=p.length/3
    for (const [i,[x,z,r]] of rows.entries()) {
      const first=p.length/3
      for (let j=0;j<sides;j++) {
        const a=j*2*Math.PI/sides
        const stripped=i===0 || i===rows.length-1
        const k=stripped ? 1.6 : .84+.21*Math.sin(9*j+3*i)
        p.push(x+(stripped ? .004*Math.sin(5*j) : 0),r*Math.cos(a),z+r*Math.sin(a))
        c.push(k,k*(stripped ? 1.39 : 1),k*(stripped ? 1.67 : .92))
        const a0=first+j,b0=first+(j+1)%sides
        if (i) indices.push(a0-sides,b0-sides,a0,b0-sides,b0,a0)
      }
    }
    const end=p.length/3-sides
    for (let j=1;j<sides-1;j++) indices.push(start,start+j+1,start+j,end,end+j,end+j+1)
  }
  limb([[-.15,.012,.012],[-.14,.011,.017],[-.084,-.004,.016],[0,0,.014],
    [.053,.011,.017],[.088,.009,.012],[.144,-.004,.011],[.15,-.005,.008]])
  limb([[.043,.009,.011],[.06,.034,.009],[.078,.048,.005]])
  const shape=new T.BufferGeometry()
  shape.setAttribute('position',new T.Float32BufferAttribute(p,3))
  shape.setAttribute('color',new T.Float32BufferAttribute(c,3))
  shape.setIndex(indices)
  shape.computeVertexNormals()
  return shape
}

// One mouthful. The sticks open like scissors at the jaw's last dip.
function twigPairs(mesh:T.InstancedMesh,seed:number) {
  const stick=new T.Object3D()
  const sizes=Array.from({length:twigCount},(_,i)=>{
    const t=(seed&511)+i*7.31
    return {length:(i%2 ? .88 : 1.03)+.056*Math.sin(t),bend:1+.28*Math.cos(t),
      skew:.095*Math.sin(3*t),bark:new T.Color(0x693517).lerp(new T.Color(0xc69250),.28+.27*Math.sin(t*5))}
  })
  mesh.count=0
  return (i:number,x:number,y:number,z:number,angle:number,opening:number)=>{
    for (let j=0;j<2;j++) {
      const {length,bend,skew,bark}=sizes[i+j]
      stick.position.set(x,y+(j-.5)*.028,z)
      stick.rotation.y=angle+(j ? -1 : 1)*opening+skew
      stick.scale.set(length,1,bend)
      stick.updateMatrix()
      mesh.setMatrixAt(mesh.count,stick.matrix)
      mesh.setColorAt(mesh.count++,bark)
    }
  }
}

const pieceHeight=(i:number)=>i%2 ? .022 : .028

// Precompile the exact layouts and instance capacities used by both sites.
export function courtStandIns(top:T.Group,mobile:boolean,materials:ReturnType<typeof courtMaterials>) {
  // The sculpted court and carvings use vertex colour and have no UV channel.
  const strip=new T.PlaneGeometry().deleteAttribute('uv')
  strip.setAttribute('color',new T.BufferAttribute(new Float32Array(16),4))
  strip.setAttribute('aSoil',new T.BufferAttribute(new Float32Array(12),3))
  const face=new T.PlaneGeometry().deleteAttribute('uv')
  face.setAttribute('color',new T.BufferAttribute(new Float32Array(12),3))
  const grooves=scratches(strip,materials.sand,mobile)
  const meshes=[grooves,carving(face,materials.bed,1,'Weave',mobile).mesh,
    carving(face.clone(),materials.rock,1,'Sandstone',mobile).mesh,
    carving(withRoughness(face.clone(),pebbleCount,.93),materials.pieces,pebbleCount,'Pebbles',mobile).mesh]
  // On desktop only, the unshadowed foam needs a second variant.
  if (!mobile) {
    const foam=new T.InstancedMesh(loosePiece(new T.PlaneGeometry(),rimCount),materials.pieces,rimCount)
    foam.setColorAt(0,new T.Color())
    meshes.push(foam)
  }
  for (const mesh of meshes) {
    mesh.visible=mesh.frustumCulled=false
    top.add(mesh)
  }
  return {meshes,dispose(){
    for (const mesh of meshes) {
      mesh.removeFromParent()
      mesh.geometry.dispose()
      retire(mesh)
    }
  }}
}

export function court(...args:Parameters<typeof courtSteps>) { return drain(courtSteps(...args)) }

export function* courtSteps(top:T.Group,site:Site,ground:Ground,mobile:boolean,materials:ReturnType<typeof courtMaterials>,
  _drawn?:WorldFaunaContext['drawnGround'],ctx?:WorldFaunaContext) {
  const plan=slabPlan(site)
  const twigs=new T.InstancedMesh(loosePiece(twigShape(),twigCount,1),materials.pieces,twigCount)
  twigs.name='Dry twigs'
  twigs.receiveShadow=twigs.castShadow=!mobile
  twigs.frustumCulled=twigs.visible=false
  const sticks=twigPairs(twigs,site.seed)
  for (let i=0;i<restingPieces.length;i+=2) {
    const {u,v,angle}=restingPieces[i]
    sticks(i,u,plan.deck+pieceHeight(i),v,angle,.18)
  }
  const sheet=sandSheet()
  // A cancelled late build leaves no partial home in the scene.
  const shapes=[]
  for (const fine of [true,false]) {
    const rock=yield* sandstoneSteps(site,plan,ground,fine,mobile,fine ? sheet : undefined,ctx?.look ? ctx.data : undefined)
    yield
    const bed=yield* hammockSteps(plan,fine,mobile,twigs)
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
    const stoneShape=withRoughness(riverStone(fine,mobile,plan.seed),pebbleCount,.93)
    const rocks=carving(stoneShape,materials.pieces,pebbleCount,'Court pebbles',mobile)
    const parts=[stone,grass,rocks]
    for (const {mesh} of parts) {
      field.add(mesh)
      mesh.visible=fine
    }
    return {parts,pebbles:rocks.mesh,settle:bed.settle,showHeap:bed.showHeap}
  })
  let last=0
  function view(metric:number,arrival=1) {
    detail.begin()
    if (!group.visible) return
    const now=performance.now()/1000
    const level=detail.step(0,metric,Math.min(.1,now-last))
    last=now
    const mix=detail.mix[0]
    for (let i=0;i<forms.length;i++) {
      const value=lodFadeValue(mix,i!==level,arrival)
      for (const {mesh,fade} of forms[i].parts) {
        mesh.visible=i===level || (mix<1 && i===detail.from[0])
        if (!mesh.visible || fade.array[0]===value) continue
        fade.array.fill(value)
        fade.needsUpdate=true
      }
    }
  }
  const {positions,colors,indices,soil}=sheet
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
        soil.push(1,0,0)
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
  geometry.setAttribute('aSoil',new T.Float32BufferAttribute(soil,3))
  geometry.setIndex(indices)
  geometry.computeVertexNormals()
  const grooves=scratches(geometry,materials.sand,mobile)
  const obj=new T.Object3D(), point=new T.Vector3()
  // The shared wave field carries the wake. These tiny, broken rims
  // of froth stay legible even where a whole foot is below one texel.
  const foamShape=new T.TorusGeometry(1,.042,4,7,.83).rotateX(-Math.PI/2)
  const rims=new T.InstancedMesh(loosePiece(foamShape,rimCount),materials.pieces,rimCount)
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
  const meshes=[grooves,twigs,...forms.flatMap(f=>f.parts.map(p=>p.mesh))]
  field.add(twigs,grooves)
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
  const arrange=stones(plan,put,forms[0].pebbles.geometry.getAttribute('position'))
  const {sin,cos,PI}=Math
  const lerp=T.MathUtils.lerp
  const turnTo=(from:number,to:number,t:number)=>from+angleDiff(to-from)*t
  function pebble(i:number,x:number,y:number,z:number,yaw:number) {
    put(x,y,z,.099+.006*sin(i),.024,.082+.007*cos(i),i%4===1 ? 0xb9a589 : 0xb39c83,0,yaw)
  }
  function restingStones() {
    for (let i=1;i<restingPieces.length;i+=2) {
      const {u,v,angle}=restingPieces[i]
      pebble(i,u,deck+pieceHeight(i),v,angle)
    }
  }
  arrange(()=>undefined)
  restingStones()
  finish()
  type Player={root:T.Group;rig:{jaw:T.Group}}
  function grid(m:Match & Cargo,animals:Player[]) {
    const {active,step,pickups,sweep}=m
    // Unplayed pieces stay on their own side even during the sweep.
    for (const [i,rest] of restingPieces.entries()) {
      const cell=m.book.turns[i]
      const start=pickups?.[i]
      let x=rest.u,y=deck+pieceHeight(i),z=rest.v,angle=rest.angle,opening=.18
      if (cell!==undefined && start) {
        const {u,v}=square(cell)
        const stick=i%2===0
        // Face the nearest end of the twig toward the final square.
        // The grip can pass through ±π as the lizard turns around.
        const approach=cell===4 ? square(m.book.turns[i+1]??0) : {u,v}
        const aligned=PI*Math.round(Math.atan2(approach.u,approach.v)/PI)+.11*sin(3*i+plan.seed)
        const laid=stick ? .79+.061*cos(2*i) : 0
        if (i<active || (i===active && step>=contact+.16)) {
          // The tail comes up the +u edge. The lowest row goes first,
          // and each piece slides to its own place beside the board.
          const t=sweep ? ease((sweep.progress-.24-.47*v-.06*u)/.5) : 0
          x=lerp(u,rest.u,t)
          z=lerp(v,rest.v,t)
          y+=.024*sin(Math.PI*t)
          angle=turnTo(aligned,rest.angle,t)
          opening=lerp(laid,.18,t)
        } else if (i===active && step>.14) {
          const jaw=animals[m.cast[i%2]]?.rig.jaw
          if (jaw) {
            field.worldToLocal(jaw.getWorldPosition(point))
            // The jaw's X axis points along the muzzle. Project its
            // transverse grip into the court so both sticks turn with it.
            const e=jaw.matrixWorld.elements
            const held=Math.atan2(-e[0]*site.dx-e[2]*site.dz,e[0]*site.dz-e[2]*site.dx)
            const lift=ease((step-.14)/.14), lower=ease((step-contact+.11)/.14)
            const nudge=ease((step-contact)/.16)
            x=lerp(lerp(start.u,point.x,lift),u+.014*(1-nudge),lower)
            z=lerp(lerp(start.v,point.z,lift),v-.01*(1-nudge),lower)
            y=lerp(y,Math.max(y,point.y),lift*(1-lower))
            angle=turnTo(turnTo(rest.angle,held,lift),aligned,ease((step-contact+.2)/.36))
            opening=lerp(.18,laid,ease((step-contact+.12)/.26))
          }
        }
      }
      if (i%2) pebble(i,x,y,z,angle)
      else sticks(i,x,y,z,angle,opening)
    }
  }
  function draw(m:Match & Cargo,animals:Player[],_away:boolean,_hulls:readonly Hull[],_time:number) {
    if (!group.visible) return
    count=0
    const playing=!!m.pickups
    for (const form of forms) {
      form.settle(m.beds)
      form.showHeap(!playing)
    }
    arrange(i=>{
      const animal=animals[i]
      return animal?.root.visible ? field.worldToLocal(animal.rig.jaw.getWorldPosition(point)) : undefined
    },m.pins,m)
    twigs.visible=playing
    twigs.count=0
    if (playing) {
      grid(m,animals)
      twigs.instanceMatrix.needsUpdate=true
      twigs.instanceColor!.needsUpdate=true
    } else restingStones()
    finish()
  }
  function* warm() { yield* meshes; yield rims }
  function dispose() {
    for (const mesh of meshes) {
      mesh.geometry.dispose()
      retire(mesh)
    }
    rims.removeFromParent(); rims.geometry.dispose(); retire(rims)
    group.removeFromParent()
  }
  return { group,draw,warm,dispose,strike,foam,view }
}
