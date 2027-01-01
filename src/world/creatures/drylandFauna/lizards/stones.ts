import * as T from 'three/webgpu'
import { rng, subSeed } from '../../../terrain/noise'
import { paletteFor } from '../../../terrain/palettes'
import { rack, type Stone } from './bowling'
import { ease } from './motion'
import { CAIRN_COUNTS, type SlabPlan } from './slabPlan'

type Find = 'stick' | 'leaf' | 'stone'
export type Cargo = {
  beds?: readonly number[]
  fetch?: readonly (Find | undefined)[]
  find?: {kind:Find;u:number;v:number;h:number}
  rebuild?: {target:number;progress:number;carrier:number}
  pickups?: readonly {u:number;v:number}[]
  sweep?: {progress:number;carrier:number}
}
export const pebbleCount=64

/** Target numbers start at one. By default return the top flake, so
 * the carrier walks to the very stone it will take in its mouth. */
export function cairnPiece(target:number,p:Pick<Stone,'u'|'v'|'yaw'|'fall'>,
  i=CAIRN_COUNTS[target-1]-1, out={u:0,v:0}) {
  const key=2*target+i
  const a=p.yaw+.73*Math.sin(2.7*key)
  const d=p.fall*(.045+i*.102)
  out.u=p.u+d*Math.cos(a)+.011*Math.sin(key*3)*(1-p.fall)
  out.v=p.v-d*Math.sin(a)+.007*Math.cos(key*2)*(1-p.fall)
  return out
}

/** Close each latitude on its first vertex so grazing light can run
 * right around the worn edge without a seam. Both levels sample the
 * same asymmetric shoulders and the same pale mineral streak. */
export function riverStone(fine:boolean,mobile:boolean,seed:number) {
  const around=fine ? mobile ? 18 : 24 : 8
  const rings=fine ? mobile ? 5 : 6 : 3
  const {sin,cos,PI}=Math
  const phase=rng(subSeed(seed,1462))()*2*PI
  const p:number[]=[], light:number[]=[], faces:number[]=[]
  function point(x:number,y:number,z:number) {
    const vein=cos(x*5+z*3-y*6+phase)
    const dent=Math.max(0,1-((x-.81)**2+(y-.5)**2+(z+.28)**2)/.28)**2
    const k=1+.055*sin(4*x+phase)*cos(2*z-y)+.028*vein+.058*x*z+.067*y*y-.21*dent
    // Two darker inclusions in the worn face of the river rock.
    const fleck=y>.42 ? Math.max(0,1-35*Math.min((x-.43)**2+z*z,(x+.39)**2+(z-.43)**2)) : 0
    const worn=.94+.12*y+.043*vein+.09*Math.max(0,vein)**6-.43*fleck
    const scour=T.MathUtils.smoothstep(y+.36*x+.13*vein,.14,.64)
    p.push(x*k,y*(1.23-.23*y*y-.16*dent)+.054*x*z,z*k)
    light.push(worn+.15*scour,worn+.42*scour,worn+.73*scour)
  }
  point(0,-1,0)
  for (let i=0;i<rings;i++) {
    const lat=PI*((i+1)/(rings+1)-.5)
    const start=1+i*around
    for (let j=0;j<around;j++) {
      const a=j*2*PI/around
      point(cos(a)*cos(lat),sin(lat),sin(a)*cos(lat))
      const k=start+j, next=start+(j+1)%around
      if (!i) faces.push(0,k,next)
      else faces.push(k-around,k,next-around,next-around,k,next)
      if (i===rings-1) faces.push(1+rings*around,next,k)
    }
  }
  point(0,1,0)
  const geo=new T.BufferGeometry()
  geo.setAttribute('position',new T.Float32BufferAttribute(p,3))
  geo.setAttribute('color',new T.Float32BufferAttribute(light,3))
  geo.setIndex(faces)
  geo.computeVertexNormals()
  return geo
}

export function stones(plan: SlabPlan, put:(x:number,y:number,z:number,a:number,b:number,c:number,
  color:number,tilt?:number,yaw?:number)=>void, surface:T.BufferAttribute|T.InterleavedBufferAttribute) {
  const {deck,lane}=plan
  const palette=paletteFor(1)
  // Pick each flake once. Removing a stack or rebuilding it must not
  // change any other stone or the position the carrier aims for.
  const pick=rng(subSeed(plan.seed,1463))
  const pale=new T.Color(palette.rockLight)
  const oxide=new T.Color(palette.rockDark)
  const roller=oxide.clone().lerp(pale,.72).getHex()
  const cairns=lane.counts.map(count=>Array.from({length:count},(_,i)=>{
    const size=.096-.008*i+.012*pick()
    return {size,width:size*(.62+.29*pick()),half:.018+.011*pick(),
      tilt:(pick()-.5)*.13,yaw:pick()*Math.PI*2,
      color:oxide.clone().lerp(pale,.26+.64*pick()).getHex()}
  }))
  const looseLeaf=pick()*Math.PI
  const {sin,cos,PI}=Math
  const mix=T.MathUtils.lerp
  const at={u:0,v:0}

  function find(kind:Find,x:number,y:number,z:number,angle:number) {
    if (kind==='stick') {
      put(x,y,z,.127,.014,.012,0x784529,.09,angle)
      put(x+cos(angle)*.063,y+.012,z-sin(angle)*.063,.047,.01,.01,0x96613a,.32,angle+.71)
    } else if (kind==='leaf') {
      put(x,y,z,.105,.009,.045,0x99aa4f,.13,angle)
      put(x,y+.009,z,.119,.006,.006,0xe1c070,.13,angle)
    } else put(x,y,z,.059,.031,.044,palette.rockLight,.07,angle)
  }
  const standing = [lane.ball,...lane.counts.map((_,i)=>rack(i+1))].map(
    ({u,v},i)=>({u,v,fall:0,yaw:0,removed:false,r:i ? .088 : .125}))

  function arrange(jaw:(i:number)=>T.Vector3|undefined, pins:readonly Stone[]|typeof standing=standing, cargo:Cargo={}) {
    const {rebuild}=cargo
    for (const [id,p] of pins.entries()) {
      if (p.removed) continue
      if (!id) {
        // An oval stone rocks as it rolls. Rest the low point of the
        // actual mesh on the deck through every turn of the roll.
        const angle=(lane.ball.u-p.u)/p.r
        const a=1.03*p.r,b=.73*p.r,dx=a*sin(angle),dy=b*cos(angle)
        let lift=0
        for (let i=0;i<surface.count;i++) lift=Math.max(lift,-dx*surface.getX(i)-dy*surface.getY(i))
        put(p.u,deck+lift,p.v,a,b,p.r*.9,roller,angle,.21)
        continue
      }
      const home=rack(id), count=lane.counts[id-1]
      const carry=rebuild?.target===id ? rebuild : undefined
      const grip=carry && jaw(carry.carrier)
      let top=deck
      for (let i=0;i<count;i++) {
        const key=2*id+i
        const {size,width,half,color,tilt,yaw}=cairns[id-1][i]
        // Wind the pieces back in bottom first. The last one travels
        // in the jaw so its arrival follows the lizard's head.
        const f=p.fall
        const piece=cairnPiece(id,p,i,at)
        const k=carry ? ease(carry.progress*count/.66-i) : 0
        const standingH=top+half
        top+=1.91*half
        const u=home.u+.011*sin(key*3), v=home.v+.007*cos(key*2)
        let x=mix(piece.u,u,k), z=mix(piece.v,v,k)
        let y=mix(mix(standingH,deck+half,f)+(.036+i*.029)*sin(PI*f),standingH,k)
        if (carry && grip && i===count-1) {
          // The two head dips centre on .35 and .65 of the return.
          const lift=ease((carry.progress-.30)*10), set=ease((carry.progress-.60)*10)
          x=mix(mix(piece.u,grip.x,lift),u,set)
          z=mix(mix(piece.v,grip.z,lift),v,set)
          y=mix(mix(deck+half,grip.y,lift),standingH,set)
        } else y+=.092*sin(k*PI)
        put(x,y,z,size,half,width,color,tilt+.31*sin(f*PI),yaw+p.yaw*f*(1-k))
      }
    }
    const loose=cargo.find
    if (loose && !cargo.fetch?.includes(loose.kind)) find(loose.kind,loose.u,loose.h,loose.v,1.43)
    if (loose?.kind!=='stick' && !cargo.fetch?.includes('stick')) find('stick',.88,deck+.018,1.42,.39)
    if (loose?.kind!=='stone' && !cargo.fetch?.includes('stone')) find('stone',.71,deck+.031,1.55,1.3)
    if (loose?.kind!=='leaf' && !cargo.fetch?.includes('leaf')) find('leaf',-.23,deck+.019,2.8,looseLeaf)
    cargo.fetch?.forEach((kind,i)=>{
      if (!kind) return
      const q=jaw(i)
      if (q) find(kind,q.x,q.y,q.z,1.43)
    })
  }
  return arrange
}
