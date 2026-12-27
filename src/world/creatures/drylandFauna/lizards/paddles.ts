import * as T from 'three/webgpu'
import { nearestImage } from '../../../../../shared/wrap'
import { lodViewFactor } from '../../../lod/lodTransitions'
import { prevailingWindHeading, prevailingWindStrength } from '../../../weather/wind'
import { desertPlantReach } from '../../../terrain/biomeFlora/biomeFloraForest'
import { scenery, type Ground } from '../../worldFauna/sculpt'
import type { Fan } from './grove'
import { angleDiff, ease } from './motion'

/** Metres at unit length, local X along the keel. The first fifth is a
 * clasping sheath and stalk. The blade cups across the midrib, flattening
 * near its heel. Scaling the camber as it dries lifts just the nose. */
export function paddleGeometry(level:number) {
  const [rings,across]=[[20,8],[12,6],[6,4]][level]
  const positions:number[]=[], colors:number[]=[], indices:number[]=[]
  for (let i=0;i<=rings;i++) {
    const t=.5-.5*Math.cos(Math.PI*i/rings)
    const blade=ease((t-.11)/.24), nose=ease((t-.71)/.29)
    const half=(.102-.068*ease(t/.14))*(1-blade)+blade*.205*Math.sqrt(Math.max(.001,1-((t-.57)/.43)**2))
    for (let j=0;j<=across;j++) {
      const z=j*2/across-1, rim=Math.abs(z)
      const x=t-.5-.018*nose*z*z
      const y=.105*nose+.025*(1-blade)+(.048*blade*(1-nose)+.104*(1-blade))*rim**2+.009*(1-rim)**8
        +rim**3*.007*Math.sin(18*t+z)*blade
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
  g.setAttribute('color',new T.Float32BufferAttribute(colors,3))
  g.setIndex(indices)
  g.computeVertexNormals()
  return g
}

export type Blade={ x:number; y:number; z:number; bearing:number; pitch:number; roll:number }
export type Harvest={ elapsed:number; period:number; board?:Blade }
const fresh=new T.Color(0x93c494), young=new T.Color(0x57a89f)
const ripe=new T.Color(0xe6bc56), straw=new T.Color(0xcf8635)

export function grounded(x:number,z:number,a:number,length:number,h:Ground):Blade {
  const c=Math.cos(a),s=Math.sin(a), d=.39*length
  const head=h(x+d*c,z+d*s), tail=h(x-d*c,z-d*s)
  const left=h(x-.14*s,z+.14*c), right=h(x+.14*s,z-.14*c)
  return {x,z,y:Math.max(h(x,z),.5*(head+tail))+.006,bearing:a,
    pitch:Math.atan2(head-tail,2*d),roll:Math.atan2(right-left,.28)}
}

// Every age uses the same six leaves, with the lower pair facing out.
export function attached(f:Fan,i:number,h:Ground) {
  const level=i>>1
  const length=i===0 ? f.length : .9+.49*f.age+.09*Math.sin(i*8+f.seed)*f.age
  const bearing=f.direction+Math.PI*(i%2)+.17*Math.sin(f.seed+i*3.7)+level*.24
  const pitch=.46+.4*level+.13*(1-f.age)+.078*Math.sin(f.seed*.7+i*3)
  const roll=.23*Math.sin(f.seed+i*4)
  const x=f.x+.016*Math.cos(bearing),z=f.z+.016*Math.sin(bearing)
  return {x,y:h(f.x,f.z)-.045,z,bearing,pitch,roll,length}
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

export function paddleBed(top:T.Group,fans:Fan[],size:number,h:Ground,mobile:boolean) {
  const mat=scenery(new T.MeshStandardNodeMaterial({vertexColors:true,side:T.DoubleSide,roughness:.61}),mobile)
  const dummy=new T.Object3D(), tint=new T.Color()
  const meshes=[0,1,2].map(level=>{
    const m=new T.InstancedMesh(paddleGeometry(level),mat,Math.max(1,fans.length*7))
    m.name='Desert paddle fan '+level
    m.setColorAt(0,fresh)
    m.visible=m.frustumCulled=false
    m.receiveShadow=true
    m.count=0
    top.add(m)
    return m
  })
  const harvest=new Map<Fan,Harvest>()
  let held=NaN, heading=0, strength=0
  const axis=new T.Vector3(), offset=new T.Vector3(), bend=new T.Quaternion()
  function draw(t:number,camera:T.PerspectiveCamera,range=desertPlantReach(Infinity,mobile)) {
    if (held!==t) {
      held=t
      heading=prevailingWindHeading()
      strength=prevailingWindStrength()
      axis.set(Math.sin(heading),0,-Math.cos(heading))
    }
    const eye=camera.position, zoom=lodViewFactor(camera.fov)
    for (const m of meshes) m.count=0
    function put(f:Fan,p:Blade,length:number,dry:number,color:T.Color,rooted:number,index:number) {
      if (length<.003) return
      const x=nearestImage(p.x,eye.x,size),z=nearestImage(p.z,eye.z,size)
      const d=Math.hypot(x-eye.x,p.y-eye.y,z-eye.z)
      if (d>range) return
      const m=meshes[d*zoom<9 ? 0 : d*zoom<27 ? 1 : 2]
      dummy.position.set(x,p.y,z)
      dummy.rotation.set(p.roll,-p.bearing,p.pitch,'YZX')
      if (rooted>0) {
        // Turn about the heel. A blade loses the movement of its parent
        // gradually as it falls and always lands at the shared spot.
        const phase=(f.seed%221)+.34*index
        const wind=strength*(.058+.033*Math.sin(1.67*t+phase)+.011*Math.sin(3.1*t+phase))
        bend.setFromAxisAngle(axis,rooted*wind)
        offset.set(p.x-f.x,p.y-h(f.x,f.z),p.z-f.z)
        dummy.position.sub(offset).add(offset.applyQuaternion(bend))
        dummy.quaternion.premultiply(bend)
      }
      dummy.scale.set(length,length*(.36+dry*.64),length)
      dummy.updateMatrix()
      m.setMatrixAt(m.count,dummy.matrix)
      m.setColorAt(m.count++,color)
    }
    for (const f of fans) {
      const d=Math.hypot(nearestImage(f.x,eye.x,size)-eye.x,nearestImage(f.z,eye.z,size)-eye.z)
      const trip=harvest.get(f)
      if (d>range+2 && !trip) continue
      const period=265+f.seed%82
      const age=trip??{elapsed:((t+f.seed%period+4)%period+period)%period-4,period}
      const {p,grow,dry,sink,fall}=shedding(f,h,age)
      if (d<=range+2) {
        for (let i=0;i<6;i++) {
          const base=attached(f,i,h)
          const length=base.length*(i ? 1 : grow)
          const old=i===0 ? ease((age.elapsed-age.period+8)/11) : 0
          const live=tint.copy(young).lerp(fresh,.25+.65*f.age-.085*i).lerp(ripe,old)
          put(f,extend(base,.5*length),length,old,live,1,i)
        }
      }
      if (sink<1) {
        const loose=sink ? {...p,y:p.y-sink*1.75} : p
        put(f,loose,f.length,dry,tint.copy(young).lerp(fresh,.25+.65*f.age).lerp(ripe,dry).lerp(straw,sink),1-fall,0)
      }
    }
    for (const m of meshes) {
      m.visible=m.count>0
      if (m.visible) {m.instanceMatrix.needsUpdate=true;m.instanceColor!.needsUpdate=true}
    }
  }
  function dispose() {
    for (const m of meshes) { m.removeFromParent(); m.geometry.dispose(); m.dispose() }
    mat.dispose()
    harvest.clear()
  }
  return {meshes,harvest,draw,dispose}
}
