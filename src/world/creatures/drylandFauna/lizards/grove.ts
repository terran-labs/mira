import { isFeaturePermitted, resolveBiomeContext } from '../../../biomeCanon'
import { roadCame } from '../../../terrain/madeGround'
import { hash2 } from '../../../terrain/noise'
import { plantStack, PlantSpace } from '../../../terrain/plantSpace'
import { structuralOccupancy } from '../../../terrain/sceneryOccupancy'
import type { WorldFaunaContext } from '../../worldFauna'
import { world, type Site } from './habitat'
import { TAU } from './motion'

type Land = Pick<WorldFaunaContext,'data'|'sampler'|'liquidHeightAt'|'stillWater'|'desertPlants'|'bare'|'clear'|'grove'>
export type Point = { u:number; v:number }
export type Fan = {
  x:number; z:number; direction:number; seed:number; age:number
  length:number; landing:{x:number;z:number}
}
export interface Slide {
  foot:Point; uphill:number; length:number; reverse:boolean
  plants:Fan[]; harvest:Point[]
}

export function along(p:Point, a:number, distance:number, side=0):Point {
  return { u:p.u+distance*Math.cos(a)-side*Math.sin(a), v:p.v+distance*Math.sin(a)+side*Math.cos(a) }
}

export const fanTarget=21
const centre={u:0,v:0}
const random=(seed:number,i:number)=>hash2(i,1389,seed)/4294967296
// The outer pair ripens first. Each animal takes the leaf that fits its body.
const lengths=[.94,1.12,1.48,1.29]
const crown={id:'paddle fan',bands:[
  {y0:-.1,y1:1.9,hx:0,hz:0,hr:1.62,sx:0,sz:0,sr:0},
]}
const corridor={id:'path',bands:[
  {y0:-.16,y1:1.1,hx:0,hz:0,hr:1,sx:0,sz:0,sr:0},
]}

/** Two pairs by each home, then scattered stands on the open sand. Read the
 * original canopy without adding to it when this world is replanted. */
export function* paddleStands(ctx:Land, homes:Site[], previous?:{sites:Site[];fans:Fan[];slides:Map<Site,Slide>}) {
  const {data,sampler,desertPlants}=ctx
  const fans:Fan[]=[], slides=new Map<Site,Slide>()
  if (!isFeaturePermitted(resolveBiomeContext({settings:data.settings}),'flora:desert-flora')) return {fans,slides}
  const water=ctx.stillWater??ctx.liquidHeightAt
  const taken=structuralOccupancy(data), planted=new PlantSpace(data.size)
  const ground=(x:number,z:number)=>sampler.heightAt(x,z)
  function free(x:number,z:number,r:number,root=false) {
    if (Math.max(Math.abs(x),Math.abs(z))+r>=data.size/2 || taken.overlaps(x,z,r) ||
        ctx.clear?.(x,z,r)===false || ctx.bare?.(x,z,r)===false || (data.made && roadCame(sampler,x,z,4+r))) return false
    const y=ground(x,z)
    if (!Number.isFinite(y) || !(y>water(x,z)+.09)) return false
    if (ctx.grove?.grottos.some(g=>(g.x-x)**2+(g.z-z)**2<(r+12)**2)) return false
    if (!desertPlants?.count && !planted.count) return true
    const room=plantStack(root?crown:corridor,'path',{x,y,z,yaw:0,girth:root?1:r,height:1})
    return (!desertPlants || desertPlants.mayStand(room)) && planted.mayStand(room)
  }
  function fan(x:number,z:number,direction:number,seed:number,age:number,length:number) {
    if (!free(x,z,1.65,true)) return
    const landing={x:x+1.83*Math.cos(direction),z:z+1.83*Math.sin(direction)}
    if (!free(landing.x,landing.z,.85) || Math.abs(ground(landing.x,landing.z)-ground(x,z))>.42) return
    return {x,z,direction,seed,age,length,landing}
  }
  function plant(all:Fan[]) {
    for (const f of all) {
      fans.push(f)
      planted.stand(plantStack(crown,'fans',{...f,y:ground(f.x,f.z),yaw:0,girth:1,height:1}))
    }
  }
  function* atHome(site:Site) {
    const yaw=Math.atan2(site.dz,site.dx)
    const point=(p:Point)=>world(site,p.u,p.v)
    const high=(p:Point)=>{const {x,z}=point(p); return ground(x,z)}
    const open=(p:Point,r:number)=>{const {x,z}=point(p); return free(x,z,r)}
    function path(a:Point,b:Point) {
      const n=Math.ceil(Math.hypot(b.u-a.u,b.v-a.v))
      let last=high(a)
      for (let k=1;k<=n;k++) {
        const p={u:a.u+(b.u-a.u)*k/n,v:a.v+(b.v-a.v)*k/n}
        const y=high(p)
        if (Math.abs(last-y)>.72 || !open(p,.74)) return false
        last=y
      }
      return true
    }
    function stand(a:number) {
      const plants:Fan[]=[], harvest:Point[]=[]
      for (let id=0;id<4;id++) {
        const side=id%2 ? 1 : -1, far=id>=2
        const p=along(centre,a,far?12.6:8.7,side*(far?4.9:3.3))
        if (p.u>-2 && p.u<25 && Math.abs(p.v)<6.4) return
        const {x,z}=point(p)
        const f=fan(x,z,yaw+a-side*Math.PI/2,hash2(id,10,site.seed),.5+id*.16,lengths[id])
        const pick=along(p,a,0,-side*1.83)
        if (!f || !path(centre,pick)) return
        plants.push(f); harvest.push(pick)
      }
      return {plants,harvest}
    }
    // Shortlist by grade and length before testing the full width, approach
    // and landings. More than one candidate may use the same way out.
    const exits=new Map<number,ReturnType<typeof stand>>()
    function exit(i:number) {
      if (!exits.has(i)) exits.set(i,stand(i*TAU/32))
      return exits.get(i)
    }
    if (data.settings.duneHeight>0) {
      const candidates:{foot:Point; uphill:number; length:number; score:number}[]=[]
      for (let i=0;i<320;i++) {
        if (i%24===0) yield
        const mid=along(centre,i*2.399963,18+30*random(site.seed,i))
        const du=high(along(mid,0,2))-high(along(mid,0,-2))
        const dv=high(along(mid,0,0,2))-high(along(mid,0,0,-2))
        if (!(Math.hypot(du,dv)>.63)) continue
        const uphill=Math.atan2(dv,du)
        for (const length of [25,22,19,16,13,10]) {
          const foot=along(mid,uphill,-length/2)
          const radius=Math.hypot(foot.u,foot.v)
          if (radius<17 || radius>42) continue
          const rise=high(along(foot,uphill,length))-high(foot)
          if (rise<length*.17 || rise>length*.64) continue
          candidates.push({foot,uphill,length,score:length+.1*rise-.02*radius})
        }
      }
      candidates.sort((a,b)=>b.score-a.score)
      // The same strip still gets first refusal, subject to every grade,
      // landing and clearance check below. Only a different site loses it.
      const original=previous?.sites.find(s=>s.shore===site.shore && s.x===site.x && s.z===site.z &&
        s.dx===site.dx && s.dz===site.dz)
      const old=original && previous?.slides.get(original)
      if (old) candidates.unshift({...old,score:Infinity})
      for (const [i,c] of candidates.entries()) {
        if (i%4===0) yield
        const {foot,uphill,length}=c
        const direction=Math.round(Math.atan2(foot.v,foot.u)*32/TAU)
        const grove=exit(direction)
        if (!grove) continue
        let ok=true
        // Test both flanks and the middle. A dip in a long face should
        // select a shorter slope, never send a rider uphill on a board.
        for (const side of [0,-3.5,3.5,-1.75,1.75]) {
          let last=high(along(foot,uphill,0,side)), start=last
          const steps=Math.ceil(length/1.45)
          for (let k=0;k<=steps;k++) {
            const p=along(foot,uphill,length*k/steps,side)
            const h=high(p)
            if ((k && (h<last-.035 || h>last+1.12)) || !open(p,1.23) ||
                Math.hypot(p.u,p.v)<8 || (p.u>-2 && p.u<25 && Math.abs(p.v)<5.6) ||
                grove.plants.some(f=>{const q=point(p);return Math.hypot(f.x-q.x,f.z-q.z)<2.7})) { ok=false; break }
            last=h
          }
          if (!ok || last-start<.13*length) { ok=false; break }
        }
        if (!ok) continue
        const reverse=Math.cos(uphill-direction*TAU/32)<0
        for (const [id,p] of grove.harvest.entries()) {
          const dest=along(foot,uphill,0,lane(id,reverse))
          if (!path(p,dest) || !path(dest,centre)) { ok=false; break }
        }
        if (!ok) continue
        const slide=old && foot===old.foot ? old : {foot,uphill,length,reverse,...grove}
        plant(slide.plants)
        slides.set(site,slide)
        return
      }
    }
    for (let i=0;i<32;i++) {
      const grove=exit((i+16)%32)
      if (grove) { plant(grove.plants); break }
    }
  }
  if (previous) {
    // Reserve the original distant stands before looking for another run.
    for (const f of previous.fans) {
      if (previous.sites.some(h=>Math.hypot(h.x-f.x,h.z-f.z)<16)) continue
      if (homes.some(h=>Math.hypot(h.x-f.x,h.z-f.z)<16)) continue
      if (fan(f.x,f.z,f.direction,f.seed,f.age,f.length)) plant([f])
      yield
    }
  }
  const distant=fans.length
  for (const home of homes) yield* atHome(home)
  if (previous) {
    // Keep the original court-first order of the instance and spring slots.
    if (distant>0) fans.push(...fans.splice(0,distant))
    return {fans,slides}
  }
  const span=Math.min(data.size*.44,data.layout.islandRadius*.86)
  for (let i=0;i<168 && fans.length<fanTarget;i++) {
    if (i%6===0) yield
    const seed=hash2(i,4103,data.seed)
    const phi=TAU*random(seed,11),r=span*Math.sqrt(.01+.99*random(seed,12))
    const x=r*Math.cos(phi),z=r*Math.sin(phi)
    if (homes.some(h=>Math.hypot(h.x-x,h.z-z)<85) || fans.some(f=>Math.hypot(f.x-x,f.z-z)<20)) continue
    const angle=random(seed,13)*TAU, group:Fan[]=[]
    for (let j=0;j<2+i%2;j++) {
      const a=angle+j*TAU/3, age=.1+.9*random(seed,j)
      const f=fan(x+2.35*Math.cos(a),z+2.35*Math.sin(a),a,hash2(j,142,seed),age,.9+age*.59)
      if (f) group.push(f)
    }
    if (group.length>=2) plant(group)
  }
  return {fans,slides}
}

// Neighbours travel in the same order as their leaves on the way out.
export function lane(id:number,reverse:boolean) {
  return (id%2 ? 1 : -1)*(id<2 ? .86 : 2.59)*(reverse ? -1 : 1)
}
