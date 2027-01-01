import type { BufferAttribute } from 'three/webgpu'
import type { BigfootHomeSite } from './bigfootHomeSite'
import { smooth } from './worldFauna/sculpt'
import { knocks } from './redwoodKnocks'
import type { HomeDay } from './bigfootDay'

type Height = (x:number,z:number)=>number
export const grains=324
const samples = 45, spacing = .64, steps = 23, stride = .135
// Clear the whole possible patch once. Moving the reservation when the
// survey finishes would make a floating branch disappear in sight.
export const POLLEN_REACH = spacing*Math.sqrt(samples-1) + stride*steps

/** Measure a wet patch beside the selected bank. A stream can be much
 * narrower than a lake. Find a centre in open water, then clip each ray
 * to the first crossing of the bank or change of water level. */
type Bed={x:number;y:number;z:number;radii:Float32Array}
export function* pollenBed(site:BigfootHomeSite,ground:Height,water?:Height) {
  const p=site.shore
  if(!p || !water) return
  const wet=(x:number,z:number)=>Math.abs(water(x,z)-p.y)<.032 && ground(x,z)<p.y-.035
  let score=0, cx=p.x, cz=p.z
  for(let k=0;k<samples;k++) {
    if(k%3===0) yield
    const a=k*2.39996, r=spacing*Math.sqrt(k)
    const x=p.x+r*Math.sin(a), z=p.z+r*Math.cos(a)
    if(!wet(x,z)) continue
    let free=0
    for(let i=0;i<12;i++) for(let j=1;j<=5;j++) {
      const b=i*Math.PI/6
      if(!wet(x+j*.54*Math.cos(b),z+j*.54*Math.sin(b))) break
      free++
    }
    if(free>score) {score=free;cx=x;cz=z}
    if(free===60) break
  }
  if(!score) return
  const radii=new Float32Array(grains)
  for(let i=0;i<grains;i++) {
    if(i%12===0) yield
    const a=i*Math.PI*2/grains
    for(let j=1;j<=steps;j++) {
      if(!wet(cx+stride*j*Math.cos(a),cz+stride*j*Math.sin(a))) break
      radii[i]=stride*j
    }
  }
  return {x:cx-site.log.x,y:p.y-site.log.y+.017,z:cz-site.log.z,radii}
}

/** Small opaque flecks in the existing woodwork draw. Depth sorts them
 * against the surface from either side. No second sheet over the river. */
export function driftPollen(position:BufferAttribute,from:number,bed:Bed) {
  const directions=Array.from(bed.radii,(r,i)=>{
    const a=i*Math.PI*2/grains, x=Math.cos(a), z=Math.sin(a)
    const spread=.08+.9*Math.sqrt(((i*149)%grains)/grains)
    // Paired rings under a stone, two curving vanes on a shaft,
    // then the six spokes and rim of a wheel cover.
    const stone=(i%2?.8:.49)*(1+.087*Math.sin(3*a))
    const feather=i%4 ? .81/(1+1.95*Math.abs(x)) : .09/(.1+Math.abs(x))
    const wheel=i%2 ? .84 : .18+.6*Math.abs(Math.cos(3*a))**8
    return {x,z,r,spread,figure:[stone,feather,wheel],size:.031+.019*Math.cos(7*i)}
  })
  let last=-Infinity, pattern=-1
  return (day:HomeDay)=>{
    const t=day.knock, which=day.pattern
    if((t===last && which===pattern) || (last>=10 && t>=10)) return
    if(t<0 && last<0) return
    last=t;pattern=which
    const times=knocks[which], age=t-times[2]
    const fullness=smooth(t,0,.46)*(1-smooth(age,6.3,7.9))
    const gather=smooth(age,.32,2.1)*(1-smooth(age,4.7,7.4))
    for(let i=0;i<grains;i++) {
      const q=directions[i]
      let f=q.spread+(q.figure[which]-q.spread)*gather
      if(fullness) for(const hit of times) {
        const d=t-hit-q.r*q.spread*.16
        if(d>0 && d<1.35) f+=.076*Math.sin(12*d)*Math.exp(-2.8*d)
      }
      const r=q.r*Math.min(.965,f), x=bed.x+r*q.x, z=bed.z+r*q.z
      const w=Math.min(q.r*.08,q.size*fullness)
      const k=from+i*3
      position.setXYZ(k,x-q.x*w,bed.y,z-q.z*w)
      position.setXYZ(k+1,x-q.z*w,bed.y,z+q.x*w)
      position.setXYZ(k+2,x+q.x*w,bed.y,z+q.z*w)
    }
    position.addUpdateRange(from*3,grains*9)
    position.needsUpdate=true
  }
}
