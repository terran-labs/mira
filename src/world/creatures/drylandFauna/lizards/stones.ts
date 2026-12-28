import * as T from 'three/webgpu'
import { paletteFor } from '../../../terrain/palettes'
import { rack, type Stone } from './bowling'
import { ease } from './motion'
import type { SlabPlan } from './slabPlan'

type Find = 'stick' | 'leaf' | 'stone'
export type Cargo = {
  beds?: readonly number[]
  fetch?: readonly (Find | undefined)[]
  rebuild?: {target:number;progress:number;carrier:number}
}
export const pebbleCount=64
export const quartz=0xffedae, basalt=0x362b32

/** The same tumbled shape serves the rolling stone, thin shale flakes,
 * and the little pieces of quartz the players leave on the sand. */
export function riverStone(fine:boolean,mobile:boolean) {
  const geo=new T.SphereGeometry(1,fine ? mobile ? 10 : 13 : 7,fine ? mobile ? 6 : 8 : 4)
  const p=geo.attributes.position
  for (let i=0;i<p.count;i++) {
    const x=p.getX(i),y=p.getY(i),z=p.getZ(i)
    const k=1+.044*Math.sin(x*4+z*2)*Math.cos(3*y-z)+.032*x*y
    p.setXYZ(i,x*k,y*(1.13-.13*y*y),z*k)
  }
  geo.computeVertexNormals()
  return geo
}

export function stones(plan: SlabPlan, put:(x:number,y:number,z:number,a:number,b:number,c:number,
  color:number,tilt?:number,yaw?:number)=>void) {
  const {deck,lane}=plan
  const palette=paletteFor(1)
  const stone=[palette.darkRockA,palette.groundDark,palette.darkRockB,palette.groundLight,palette.rockLight]
  const {sin,cos,PI}=Math
  const mix=T.MathUtils.lerp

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
        put(p.u,deck+p.r,p.v,p.r,p.r,p.r,basalt,0,(p.u-lane.ball.u)/p.r)
        continue
      }
      const home=rack(id), count=lane.counts[id-1]
      const carry=rebuild?.target===id ? rebuild : undefined
      const grip=carry && jaw(carry.carrier)
      let top=deck
      for (let i=0;i<count;i++) {
        const key=2*id+i, size=.101-.012*i+.004*sin(key)
        const half=.032+.004*cos(3*key)
        // Wind the pieces back in bottom first. The last one travels
        // in the jaw so its arrival follows the lizard's head.
        const f=p.fall
        const a=p.yaw+.73*sin(2.7*key)
        const d=f*(.045+i*.102)
        const k=carry ? ease(carry.progress*count-i) : 0
        const standingH=top+half
        top+=1.96*half
        const u=home.u+.011*sin(key*3), v=home.v+.007*cos(key*2)
        let x=mix(p.u+d*cos(a),u,k), z=mix(p.v-d*sin(a),v,k)
        let y=mix(mix(standingH,deck+half,f)+(.036+i*.029)*sin(PI*f),standingH,k)
        x+=.011*sin(key*3)*(1-f)*(1-k)
        z+=.007*cos(key*2)*(1-f)*(1-k)
        if (carry && grip && i===count-1) {
          const lift=ease(carry.progress*5), set=ease((carry.progress-.8)*5)
          x=mix(mix(p.u+d*cos(a),grip.x,lift),u,set)
          z=mix(mix(p.v-d*sin(a),grip.z,lift),v,set)
          y=mix(mix(deck+half,grip.y,lift),standingH,set)
        } else y+=.092*sin(k*PI)
        put(x,y,z,size,half,size*.78,stone[(id+2*i)%stone.length],
          .042*sin(key)+.31*sin(f*PI),key*.86+p.yaw*f*(1-k))
      }
    }
    if (!cargo.fetch?.includes('stick')) find('stick',.88,deck+.018,1.42,.39)
    if (!cargo.fetch?.includes('stone')) find('stone',.71,deck+.031,1.55,1.3)
    if (!cargo.fetch?.includes('leaf')) find('leaf',-.23,deck+.019,2.8,-.5)
    cargo.fetch?.forEach((kind,i)=>{
      if (!kind) return
      const q=jaw(i)
      if (q) find(kind,q.x,q.y,q.z,1.43)
    })
  }
  return arrange
}
