import * as T from 'three/webgpu'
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
}
export const pebbleCount=64
export const quartz=0xffedae, basalt=0x362b32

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

/** The same tumbled shape serves the rolling stone, thin shale flakes,
 * and the little pieces of quartz the players leave on the sand. */
export function riverStone(fine:boolean,mobile:boolean) {
  const geo=new T.SphereGeometry(1,fine ? mobile ? 10 : 12 : 7,fine ? mobile ? 6 : 8 : 4)
  const p=geo.attributes.position
  const light=[]
  for (let i=0;i<p.count;i++) {
    const x=p.getX(i),y=p.getY(i),z=p.getZ(i)
    const grain=Math.cos(x*7-z*6+2*y)
    const edge=.087*Math.sin(x*4+z*2)*Math.cos(3*y-z)+.026*grain
    const k=1+edge+.055*x*y+.115*y*y
    p.setXYZ(i,x*k,y*(1.25-.25*y*y)+.06*x*z,z*k)
    const worn=.94+.13*y+.079*grain+edge
    light.push(worn,worn+.061*y,worn+.077*y)
  }
  geo.setAttribute('color',new T.Float32BufferAttribute(light,3))
  geo.computeVertexNormals()
  return geo
}

export function stones(plan: SlabPlan, put:(x:number,y:number,z:number,a:number,b:number,c:number,
  color:number,tilt?:number,yaw?:number)=>void) {
  const {deck,lane}=plan
  const palette=paletteFor(1)
  const stone=[palette.rockDark,palette.darkRockB,palette.rockLight,palette.groundDark,palette.darkRockA]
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
    } else put(x,y,z,.059,.031,.044,palette.groundLight,.07,angle)
  }
  const standing = [lane.ball,...lane.counts.map((_,i)=>rack(i+1))].map(
    ({u,v},i)=>({u,v,fall:0,yaw:0,removed:false,r:i ? .088 : .125}))

  function arrange(jaw:(i:number)=>T.Vector3|undefined, pins:readonly Stone[]|typeof standing=standing, cargo:Cargo={}) {
    const {rebuild}=cargo
    for (const [id,p] of pins.entries()) {
      if (p.removed) continue
      if (!id) {
        put(p.u,deck+p.r,p.v,p.r*1.02,p.r,p.r*.95,palette.darkRockA,(lane.ball.u-p.u)/p.r,.21)
        continue
      }
      const home=rack(id), count=lane.counts[id-1]
      const carry=rebuild?.target===id ? rebuild : undefined
      const grip=carry && jaw(carry.carrier)
      let top=deck
      for (let i=0;i<count;i++) {
        const key=2*id+i, size=.106-.009*i+.008*sin(key)
        const half=.023+.005*cos(3*key)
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
        put(x,y,z,size,half,size*(.77+.115*cos(4*key+id)),stone[(id+2*i)%stone.length],
          .064*sin(key)+.31*sin(f*PI),key*.86+p.yaw*f*(1-k))
      }
    }
    const loose=cargo.find
    if (loose && !cargo.fetch?.includes(loose.kind)) find(loose.kind,loose.u,loose.h,loose.v,1.43)
    if (loose?.kind!=='stick' && !cargo.fetch?.includes('stick')) find('stick',.88,deck+.018,1.42,.39)
    if (loose?.kind!=='stone' && !cargo.fetch?.includes('stone')) find('stone',.71,deck+.031,1.55,1.3)
    if (loose?.kind!=='leaf' && !cargo.fetch?.includes('leaf')) find('leaf',-.23,deck+.019,2.8,-.5)
    cargo.fetch?.forEach((kind,i)=>{
      if (!kind) return
      const q=jaw(i)
      if (q) find(kind,q.x,q.y,q.z,1.43)
    })
  }
  return arrange
}
