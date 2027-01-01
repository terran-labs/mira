import type { SliceStep } from '../../../../core/sliced'
import { roadCame } from '../../../terrain/madeGround'
import { wrapDistance } from '../../../../../shared/wrap'
import { allOf, type Grounds, type HomeRecipe } from '../../home'
import type { WorldFaunaContext } from '../../worldFauna'

export const COUNT=12, GAP=1.74
export const station=(i:number)=>(i-(COUNT-1)/2)*GAP
export interface Pool {
  x:number; z:number; water:number
  /** Face the dry bank. The row runs to the bird's right. */
  hx:number; hz:number
  curve:number[]
  size:number
}

const span=11
export function shore(pool:Pool,u:number) {
  const f=Math.max(0,Math.min(4*span,u*2+2*span))
  const i=Math.min(Math.floor(f),pool.curve.length-2)
  return pool.curve[i]+(f-i)*(pool.curve[i+1]-pool.curve[i])
}

export function place({x,z,hx,hz}:Pool,u:number,v:number) {
  return {x:x-hz*u+hx*v,z:z+hx*u+hz*v}
}

type Habitat=Pick<WorldFaunaContext,'sampler'|'data'|'clear'|'stillWater'|'liquidHeightAt'>

/** Survey a hand of water, not just the centre of a pool. A step must
 * land on the same shelf, and a visitor needs a dry approach to it. */
export function* saltPool(ctx:Habitat,ranked?:Pool[]):Generator<SliceStep,Pool|undefined> {
  const {sampler,data:{size,lava,seed}}=ctx
  const waterAt=ctx.stillWater ?? ctx.liquidHeightAt
  const depth=(x:number,z:number)=>waterAt(x,z)-sampler.heightAt(x,z)
  function* line(x:number,z:number):Generator<SliceStep,Pool|undefined> {
    if(Math.max(Math.abs(x),Math.abs(z))>size/2-25) return
    const dx=depth(x-.5,z)-depth(x+.5,z),dz=depth(x,z-.5)-depth(x,z+.5)
    const slope=Math.hypot(dx,dz)
    if(!Number.isFinite(slope) || slope<.025) return
    const hx=dx/slope,hz=dz/slope,water=waterAt(x,z)
    if(!Number.isFinite(water) || depth(x+hx*12,z+hz*12)>0) return
    const curve:number[]=[],pool={x,z,hx,hz,water,curve,size}
    for(let j=0;j<=4*span;j++) {
      if(j%6===0) yield
      const u=j*.5-span
      const at=(v:number)=>depth(x-hz*u+hx*v,z+hx*u+hz*v)
      let lo=-3,hi=3
      if(!(at(lo)>.12 && at(hi)<.12)) return
      for(let k=0;k<10;k++) {
        const mid=(lo+hi)/2
        if(at(mid)>.12) lo=mid
        else hi=mid
      }
      const v=(lo+hi)/2
      if(at(v+.16)<.014 || at(v-.16)>.225 || (j && Math.abs(curve[j-1]-v)>.42)) return
      const p=place(pool,u,v)
      if(Math.abs(waterAt(p.x,p.z)-water)>.025 || ctx.clear?.(p.x,p.z,1)===false || (ctx.data.made && roadCame(sampler,p.x,p.z,5))) return
      curve.push(v)
    }
    return pool
  }
  // The long westward view across the public salt pool. Re-survey the
  // shelf even here, since a player can change this seed's ground.
  if(seed===558900) {
    const home=yield* line(58.639136,-318.650425)
    if(home) {
      if(!ranked) return home
      ranked.push(home)
    }
  }
  const pools=lava.lake ? [lava.lake,...lava.pools] : lava.pools
  for(const pond of pools) {
    if(depth(pond.x,pond.z)<.12) continue
    for(let i=0;i<36;i++) {
      if(i%4===0) yield
      const dx=Math.cos(2.399963*i),dz=Math.sin(2.399963*i)
      let lo=0,hi=pond.radius+32
      for(let k=0;k<14;k++) {
        const mid=(lo+hi)/2
        if(depth(pond.x+mid*dx,pond.z+mid*dz)>.12) lo=mid
        else hi=mid
      }
      const home=yield* line(pond.x+lo*dx,pond.z+lo*dz)
      if(!home) continue
      if(!ranked) return home
      if(!ranked.length || wrapDistance(home.x,home.z,ranked[0].x,ranked[0].z,size)>32) ranked.push(home)
      if(ranked.length===2) return ranked[0]
    }
  }
  return ranked?.[0]
}

// The full line, a bow around a car and the short walk onto the bank.
export function poolGrounds(pool:Pool):Grounds {
  return [-8,0,8].map(u=>{
    const {x,z}=place(pool,u,1.5)
    return [x,z,7]
  })
}

export const FLAMINGO_HOME:HomeRecipe<Pool[]>={
  family:'desert-flamingos',
  *plan(ctx) {
    const ranked:Pool[]=[]
    yield* saltPool(ctx,ranked)
    return ranked
  },
  stands:(pools,untouched)=>pools.every(pool=>allOf(poolGrounds(pool),untouched)),
}
