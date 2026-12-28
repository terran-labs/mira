import * as T from 'three/webgpu'
import { retire } from '../../../../core/retire'
import { uploadChanged } from '../../../../fx/updateRanges'
import { nearestImage, wrapDistance } from '../../../../../shared/wrap'
import { lodViewFactor } from '../../../lod/lodTransitions'
import { prevailingWindHeading, prevailingWindStrength } from '../../../weather/wind'
import { PLANT_SHADOW_LAYER } from '../../../terrain/plantShadows'
import { DESERT_SHADOWS } from '../../../terrain/biomeFlora/biomeFloraMaterial'
import { chainShape } from '../../../terrain/plantChain'
import type { SpringPlantSite } from '../../../terrain/astraFloraPhysics'
import { desertPlantReach } from '../../../terrain/biomeFlora/biomeFloraForest'
import { keepsake } from '../../keepsakes'
import type { Ground } from '../../worldFauna/sculpt'
import { paddleSkin, sheathGrid } from './paddleSkin'
import type { Fan } from './grove'
import { angleDiff, ease } from './motion'

const sideWidth=(t:number,blade:number)=>
  (.102-.068*ease(t/.14))*(1-blade)+blade*.205*Math.sqrt(Math.max(.001,1-((t-.57)/.43)**2))

function cup(t:number,z:number,blade:number,nose:number) {
  const rim=Math.abs(z)
  return .105*nose+.025*(1-blade)+(.048*blade*(1-nose)+.104*(1-blade))*rim**2+.009*(1-rim)**8
    +rim**3*.007*Math.sin(18*t+z)*blade
}

// Build the contact points once from the same cross sections as the
// close blade. The two hollows alongside the rib sit below the rib.
function runningSurface() {
  const samples:T.Vector3[]=[]
  const ends=[-.25,.25], sides=[-1,-.5,-.25,0,.25,.5,1]
  for (let i=0;i<=20;i++) {
    const t=.5-.5*Math.cos(Math.PI*i/20)
    const blade=ease((t-.11)/.24), nose=ease((t-.71)/.29)
    const half=sideWidth(t,blade)
    const curled=t<.11 || t>.83
    if (curled && i%2) continue
    for (const side of curled ? ends : sides) {
      samples.push(new T.Vector3(t-.5-.018*nose*side*side,cup(t,side,blade,nose),
        half*side+.023*Math.sin(t*3.8)))
    }
  }
  return samples
}
const belly=runningSurface()
const point=new T.Vector3(), rotation=new T.Quaternion(), angles=new T.Euler()

/** Lift the rigid blade as a whole, including the bank into the next
 * turn. The physics surface determines speed, the drawn one contact. */
export function seatBlade(p:Blade,length:number,h:Ground) {
  rotation.setFromEuler(angles.set(p.roll,-p.bearing,p.pitch,'YZX'))
  let floor=-Infinity
  for (const sample of belly) {
    point.copy(sample).multiplyScalar(length).applyQuaternion(rotation)
    floor=Math.max(floor,h(p.x+point.x,p.z+point.z)-point.y)
  }
  p.y=floor+.013
}

/** Coordinates in the dry blade's own plane. Hands and feet stay on
 * the broad part, before the turned up nose. Units follow length. */
export function bladeSurface(x:number,z:number,length:number) {
  const t=x/length+.5, blade=ease((t-.11)/.24)
  const side=(z/length-.023*Math.sin(t*3.8))/sideWidth(t,blade)
  return length*cup(t,Math.max(-1,Math.min(1,side)),blade,ease((t-.71)/.29))
}

/** Metres at unit length, local X along the keel. The first fifth is a
 * clasping sheath and stalk. The blade cups across the midrib, flattening
 * near its heel. Scaling the camber as it dries lifts just the nose. */
export function paddleGeometry(level:number) {
  const [rings,across]=[[20,8],[12,6],[6,4]][level]
  const positions:number[]=[], colors:number[]=[], indices:number[]=[]
  for (let i=0;i<=rings;i++) {
    const t=.5-.5*Math.cos(Math.PI*i/rings)
    const blade=ease((t-.11)/.24), nose=ease((t-.71)/.29)
    const half=sideWidth(t,blade)
    for (let j=0;j<=across;j++) {
      const z=j*2/across-1, rim=Math.abs(z)
      const x=t-.5-.018*nose*z*z
      const y=cup(t,z,blade,nose)
      positions.push(x,y,half*z+.023*Math.sin(t*3.8))
      const vein=.16*(1-rim)**8+.1*rim**6+.035*Math.sin(t*44-5*rim)
      colors.push(.48+.36*t+vein,.64+.23*t+vein,.47+.25*t+vein*.52)
      if (i && j) {
        const k=i*(across+1)+j, a=k-across-1
        indices.push(a-1,a,k-1,k-1,a,k)
      }
    }
  }
  const g=new T.BufferGeometry()
  g.setAttribute('position',new T.Float32BufferAttribute(positions,3))
  g.setAttribute('bladeTone',new T.Float32BufferAttribute(colors,3))
  sheathGrid(g,rings,across)
  g.setIndex(indices)
  g.computeVertexNormals()
  return g
}

export type Blade={ x:number; y:number; z:number; bearing:number; pitch:number; roll:number }
export type Harvest={ elapsed:number; period:number; board?:Blade; hidden?:boolean }
const fresh=new T.Color(0x949c76), young=new T.Color(0x737f69), stock=new T.Color(0x996035)
const ripe=new T.Color(0xe6bc56), straw=new T.Color(0xcf8635)
const turning=new T.Color(0xabbb70), cured=new T.Color(0xbb6c34)

export function grounded(x:number,z:number,a:number,length:number,h:Ground):Blade {
  const c=Math.cos(a),s=Math.sin(a), d=.39*length
  const head=h(x+d*c,z+d*s), tail=h(x-d*c,z-d*s)
  const left=h(x-.14*s,z+.14*c), right=h(x+.14*s,z-.14*c)
  return {x,z,y:Math.max(h(x,z),.5*(head+tail))+.006,bearing:a,
    pitch:Math.atan2(head-tail,2*d),roll:Math.atan2(right-left,.28)}
}

// Every age uses the same six leaves, with the lower pair facing out.
export function attached(f:Fan,i:number,h:Ground,ground=h(f.x,f.z)) {
  const level=i>>1
  const length=i===0 ? f.length : .9+.49*f.age+.09*Math.sin(i*8+f.seed)*f.age
  const bearing=f.direction+Math.PI*(i%2)+.17*Math.sin(f.seed+i*3.7)+level*.24
  const pitch=.46+.4*level+.13*(1-f.age)+.078*Math.sin(f.seed*.7+i*3)
  const roll=.23*Math.sin(f.seed+i*4)
  const x=f.x+.016*Math.cos(bearing),z=f.z+.016*Math.sin(bearing)
  return {x,y:ground-.045,z,bearing,pitch,roll,length}
}

function extend(p:Blade,reach:number):Blade {
  const flat=reach*Math.cos(p.pitch)
  return {x:p.x+flat*Math.cos(p.bearing),y:p.y+reach*Math.sin(p.pitch),z:p.z+flat*Math.sin(p.bearing),
    pitch:p.pitch,roll:p.roll,bearing:p.bearing}
}

export function blendBlade(a:Blade,b:Blade,t:number):Blade {
  return {x:a.x+(b.x-a.x)*t,y:a.y+(b.y-a.y)*t,z:a.z+(b.z-a.z)*t,
    bearing:a.bearing+angleDiff(b.bearing-a.bearing)*t,pitch:a.pitch+(b.pitch-a.pitch)*t,roll:a.roll+(b.roll-a.roll)*t}
}

/** elapsed is zero at contact with the sand. Rewind and late arrival
 * need no remembered leaf, not even while one hangs in the air. */
export function shedding(f:Fan,h:Ground,{elapsed:t,period,board}:Harvest) {
  const grow=ease((t-32)/90), fall=ease((t+4)/4)
  const dry=ease((t+8)/11)
  const point=grounded(f.landing.x,f.landing.z,f.direction,f.length,h)
  const loose=board??point
  const p=fall<1 ? blendBlade(extend(attached(f,0,h),.5*f.length),point,fall) : loose
  if (fall<1) {
    const wave=Math.sin(Math.PI*fall)
    p.y+=wave*(.25+.07*Math.cos(11*fall))
    p.roll+=wave*.64*Math.sin(t*3.6)
    p.pitch+=wave*.24*Math.sin(t*3)
  }
  // The planted or fallen leaf weathers into the sand before the next fall.
  const sink=ease((t-period+60)/43)
  return {p,grow,dry,sink,fall}
}

/** Fit one soft chain to the five permanent blades, two sides at each
 * of two heights. A harvested leaf never leaves a sensor behind. */
function fanShape(g:T.BufferGeometry) {
  const model:Fan={x:0,z:0,age:1,seed:0,length:1.39,direction:Math.PI/2,landing:{x:0,z:0}}
  const source=g.getAttribute('position'), points:number[]=[]
  const v=new T.Vector3(), q=new T.Quaternion(), angles=new T.Euler()
  let top=0
  for (let i=1;i<6;i++) {
    const leaf=attached(model,i,()=>0)
    q.setFromEuler(angles.set(leaf.roll,-leaf.bearing,leaf.pitch,'YZX'))
    for (let j=0;j<source.count;j++) {
      v.fromBufferAttribute(source,j)
      v.x+=.5
      v.y*=.36
      v.multiplyScalar(leaf.length).applyQuaternion(q)
      points.push(v.x+leaf.x,v.y+leaf.y,v.z+leaf.z)
      top=Math.max(top,v.y+leaf.y)
    }
  }
  return chainShape(points,top,2,2)
}

/** `fans` may lose plants, and get them back, while the bed stands (settled.ts): `most` is how many it ever holds. */
export function paddleBed(top:T.Group,fans:readonly Fan[],size:number,h:Ground,mobile:boolean,most=fans.length) {
  const skins=[true,false].map(near=>keepsake('paddle '+near,()=>paddleSkin(near,mobile)))
  const capacity=Math.max(1,most*8) // six blades, one loose and one stock
  const dummy=new T.Object3D(), tint=new T.Color()
  function batch(level:number,shadow=false) {
    const g=paddleGeometry(level)
    const state=new T.InstancedBufferAttribute(new Float32Array(capacity*4),4)
    g.setAttribute('paddle',state.setUsage(T.StreamDrawUsage))
    const m=new T.InstancedMesh(g,skins[level===0 ? 0 : 1],capacity)
    m.instanceMatrix.setUsage(T.StreamDrawUsage)
    m.name=shadow ? 'Paddle fan shadows' : 'Desert paddle fan '+level
    m.setColorAt(0,fresh)
    m.instanceColor!.setUsage(T.StreamDrawUsage)
    m.visible=m.frustumCulled=false
    m.castShadow=shadow
    m.receiveShadow=!shadow
    if (shadow) m.layers.set(PLANT_SHADOW_LAYER)
    m.count=0
    top.add(m)
    return m
  }
  const meshes=[batch(0),batch(1),batch(2)]
  // One fixed shape for the sun, including a falling leaf. All instances
  // follow their drawn poses even when the camera is looking past them.
  const caster=batch(1,true), batches=[...meshes,caster]
  const harvest=new Map<Fan,Harvest>()
  const tilts=new Map<Fan,T.Quaternion>()
  function springSites(ground:Ground):SpringPlantSite[] {
    const shape=fanShape(meshes[2].geometry)
    return fans.map(f=>{
      const tilt=new T.Quaternion(), scale=(.9+.49*f.age)/1.39
      tilts.set(f,tilt)
      return {x:f.x,y:ground(f.x,f.z),z:f.z,yaw:Math.PI/2-f.direction,
        girth:scale,scale,radius:1.55*scale,shape,tilt,soft:true,softBend:.72,wake:18}
    })
  }
  let held=NaN, heading=0, strength=0
  const axis=new T.Vector3(), offset=new T.Vector3(), bend=new T.Quaternion()
  const part=new T.Quaternion(), side=new T.Vector3()
  function draw(t:number,camera:T.PerspectiveCamera,range=desertPlantReach(Infinity,mobile)) {
    if (held!==t) {
      held=t
      heading=prevailingWindHeading()
      strength=prevailingWindStrength()
      axis.set(Math.sin(heading),0,-Math.cos(heading))
    }
    const eye=camera.position, zoom=lodViewFactor(camera.fov)
    for (const m of batches) m.count=0
    const shadowReach=DESERT_SHADOWS.value
    const reach=Math.max(range,shadowReach)
    function place(d:number,color:T.Color,rooted:number,age:number,dx=0,dz=0) {
      const mesh=meshes[d*zoom<9 ? 0 : d*zoom<27 ? 1 : 2]
      if (d<=range) write(mesh,color,rooted,age,dx,dz)
      if (d<=shadowReach) write(caster,color,rooted,age,dx,dz)
    }
    function write(m:typeof caster,color:T.Color,rooted:number,age:number,dx:number,dz:number) {
      m.geometry.getAttribute('paddle').setXYZW(m.count,rooted,age,dx,dz)
      m.setMatrixAt(m.count,dummy.matrix)
      m.setColorAt(m.count++,color)
    }
    function put(f:Fan,ground:number,p:Blade,length:number,dry:number,color:T.Color,rooted:number,index:number) {
      if (length<.003) return
      const x=nearestImage(p.x,eye.x,size),z=nearestImage(p.z,eye.z,size)
      const d=Math.hypot(x-eye.x,p.y-eye.y,z-eye.z)
      if (d>reach) return
      dummy.position.set(x,p.y,z)
      dummy.rotation.set(p.roll,-p.bearing,p.pitch,'YZX')
      if (rooted>0) {
        // Turn about the heel. A blade loses the movement of its parent
        // gradually as it falls and always lands at the shared spot.
        const phase=(f.seed%221)+.34*index
        const wind=strength*(.058+.033*Math.sin(1.67*t+phase)+.011*Math.sin(3.1*t+phase))
        bend.setFromAxisAngle(axis,rooted*wind)
        const tilt=tilts.get(f)
        if (tilt && tilt.w<1) {
          // The taller inner pair goes furthest. Let each leaf open out
          // to its own side as well as leaning away from the bumper.
          const give=rooted*(index<2 ? .29 : index<4 ? .63 : .93)
          const spread=Math.hypot(tilt.x,tilt.z)*give*.85
          side.set(Math.sin(p.bearing),0,-Math.cos(p.bearing))
          bend.premultiply(part.setFromAxisAngle(side,spread))
          bend.premultiply(part.identity().slerp(tilt,give))
        }
        offset.set(p.x-f.x,p.y-ground,p.z-f.z)
        dummy.position.sub(offset).add(offset.applyQuaternion(bend))
        dummy.quaternion.premultiply(bend)
      }
      dummy.scale.set(length,length*(.36+dry*.64),length)
      dummy.updateMatrix()
      const wear=index===0 ? 1 : index===1 ? .86 : index===2 ? .4 : 0
      place(d,color,rooted,wear*(1-dry),f.seed%17+index*2.4)
    }
    for (const f of fans) {
      const x=nearestImage(f.x,eye.x,size),z=nearestImage(f.z,eye.z,size)
      const d=Math.hypot(x-eye.x,z-eye.z)
      const trip=harvest.get(f)
      if (d>reach+2 && !trip) continue
      const ground=h(f.x,f.z)
      const period=265+f.seed%82
      const age=trip??{elapsed:((t+f.seed%period+4)%period+period)%period-4,period}
      const {p,grow,dry,sink,fall}=shedding(f,h,age)
      if (d<=reach+2) {
        for (let i=0;i<6;i++) {
          const base=attached(f,i,h,ground)
          const length=base.length*(i ? 1 : grow)
          const old=i===0 ? ease((age.elapsed-age.period+8)/11) : 0
          const live=tint.copy(young).lerp(fresh,.25+.65*f.age-.085*i).lerp(ripe,old)
          put(f,ground,extend(base,.5*length),length,old,live,1,i)
        }
      }
      if (sink<1 && !trip?.hidden) {
        const loose=sink ? {...p,y:p.y-sink*1.75} : p
        // The youngest tips retain sage. Old blades cure to copper.
        // The colour travels with the same leaf through pickup and return.
        const weather=ease((f.age-.5)/.32)
        tint.copy(young).lerp(fresh,.25+.65*f.age).lerp(ripe,dry)
        tint.lerp(turning,dry*(1-weather)).lerp(cured,dry*ease((f.age-.82)/.16)).lerp(straw,sink)
        put(f,ground,loose,f.length,dry,tint,1-fall,0)
      }
      const rangeToFoot=Math.hypot(d,ground-eye.y)
      if (rangeToFoot<=reach) {
        // Follow the rendered sand on both axes. The buried lip hides
        // local changes of curvature at the outside of the drift.
        const scale=.86+.14*f.age
        const dx=(h(f.x+.29,f.z)-h(f.x-.29,f.z))/.58
        const dz=(h(f.x,f.z+.29)-h(f.x,f.z-.29))/.58
        dummy.matrix.makeScale(scale,scale,scale).setPosition(x,ground,z)
        place(rangeToFoot,stock,-1,scale,dx,dz)
      }
    }
    for (const m of batches) {
      m.visible=m.count>0
      if (m.visible) {
        uploadChanged(m.instanceMatrix,m.count)
        uploadChanged(m.instanceColor!,m.count)
        uploadChanged(m.geometry.getAttribute('paddle') as T.InstancedBufferAttribute,m.count)
      }
    }
  }
  function dispose() {
    for (const m of batches) { m.removeFromParent(); m.geometry.dispose(); retire(m) }
    for (const skin of skins) skin.dispose()
    tilts.clear()
    harvest.clear()
  }
  function* warm(camera:T.Camera) {
    for (const m of batches) {
      if (!m.count) {
        const at=camera.getWorldDirection(offset).multiplyScalar(4).add(camera.position)
        m.setMatrixAt(0,dummy.matrix.makeScale(.001,.001,.001).setPosition(at))
        uploadChanged(m.instanceMatrix,1)
        m.count=1
      }
      yield m
    }
  }
  // A fan can draw hundreds of metres away. Only a nearby fan warrants
  // starting the whole family's shaders in the first second of driving.
  function untilClose(eye:{x:number;z:number}) {
    let nearest=Infinity
    for (const f of fans) nearest=Math.min(nearest,wrapDistance(eye.x,eye.z,f.x,f.z,size))
    return nearest-60
  }
  return {meshes,caster,harvest,draw,warm,untilClose,springSites,dispose}
}
