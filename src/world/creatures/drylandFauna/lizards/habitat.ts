import { plantStack } from '../../../terrain/plantSpace'
import { structuralOccupancy } from '../../../terrain/sceneryOccupancy'
import { saltPool, type Pool } from '../flamingos/pool'
import { slabPlan, SLAB_RIM, RAMP_FOOT } from './slabPlan'
import { hash2 } from '../../../terrain/noise'
import type { TerrainData } from '../../../terrain/generate'
import type { WorldFaunaContext } from '../../worldFauna'
import { DESERT, matchesDrylands } from '../plan'

export interface Shelf { u:number; v:number }
export interface Site {
  shelves?: Shelf[]
  x: number; z: number; y: number
  dx: number; dz: number
  shore: boolean; seed: number
  /** The family number survives changes of bank. Both courts now face water. */
  slot?: 0|1
  /** World height at the toe of the ramp. The bank is local metres along +u. */
  rampY?: number
  pond?: {x:number; z:number; water:number; bank:number}
  approach?: {x:number; y:number; z:number; side:number}
}
export function desert(data: Pick<TerrainData,'settings'>) {
  return data.settings.look === DESERT && matchesDrylands(data)
}

export function world(site: Site, u: number, v: number) {
  return { x: site.x + u*site.dx - v*site.dz, z: site.z + u*site.dz + v*site.dx }
}

// The original flat game and its four resting places.
export const shoulders = [-1,1].flatMap(side=>[-1,1].map(end=>({u:1.36*end,v:3*side})))
export const ledge={ width:1.12, depth:.53, height:.17, buried:.066 }

export function baskHeight(site:Site,u:number,v:number) {
  for (const rock of site.shelves ?? shoulders) {
    const x=(u-rock.u)/ledge.width, z=(v-rock.v)/ledge.depth
    const r=1-x*x-z*z
    if (r>0) return Math.max(0,ledge.height*Math.sqrt(r)-ledge.buried)
  }
  return 0
}

// A long hairpin with a slalom down both straights. The pack can turn
// out over water but must always stop on sand, even on an ocean shore.
export function circuit(angle: number) {
  const u = 11*(1-Math.cos(angle))
  return { u, v: (3.4+.95*Math.sin(u*.8))*Math.sin(angle) }
}

type Habitat = Pick<WorldFaunaContext,'data'|'sampler'|'clear'|'bare'|'stillWater'|'liquidHeightAt'|'desertPlants'>
type Pond = {x:number; z:number; surface:number; radius:number}
type Bank = {site:Site; pond:Pond; cost:number; gap:number}
// A level deck must clear a bumper on the high side of the bank and
// stay visible from the car on the low side. Allow 3 cm for chipped stone.
const minRim=.58,maxRim=1
const line=Array.from({length:97},(_,i)=>circuit(i*Math.PI/48))

// Between crossings with the ground mesh the height varies linearly.
// Include the horizontal, vertical and diagonal edges of each cell.
function bedHeight(site:Site,cell:number,size:number,height:(x:number,z:number)=>number,
    low:number,high:number,rims:Shelf[][],deck:number) {
  function sample(x:number,z:number) {
    const floor=height(x,z)
    low=Math.max(low,floor+minRim-deck)
    high=Math.min(high,floor+maxRim-deck)
  }
  function through(a:number,b:number,x:number,z:number,dx:number,dz:number) {
    for (let grid=(Math.floor(Math.min(a,b)/cell)+1)*cell;grid<Math.max(a,b);grid+=cell) {
      const t=(grid-a)/(b-a)
      sample(x+t*dx,z+t*dz)
    }
  }
  for (const rim of rims) {
    // The first edge spans the mouth of the ramp. Leave it open.
    let {x,z}=world(site,rim[0].u,rim[0].v)
    sample(x,z)
    for (let i=rim.length-1;i>0;i--) {
      const {u,v}=rim[i]
      const px=site.x+u*site.dx-v*site.dz,pz=site.z+u*site.dz+v*site.dx
      sample(px,pz)
      const dx=px-x,dz=pz-z
      through(x+size/2,px+size/2,x,z,dx,dz)
      through(z+size/2,pz+size/2,x,z,dx,dz)
      through(x+z+size,px+pz+size,x,z,dx,dz)
      if (low>high) return
      x=px
      z=pz
    }
  }
  return Math.min(high,Math.max(low,site.y))
}

/** Least distance between two courts, metres. */
export const COURTS_APART=48

const room={id:'sandstone',bands:[
  {y0:-.4,y1:2.35,hx:0,hz:0,hr:1,sx:0,sz:0,sr:0},
]}
// Reserve the bank even before a flock is mounted. A changed ground or water
// survey gets its own answer. A cancelled search stores nothing.
const banks=new WeakMap<TerrainData,{water:Habitat['liquidHeightAt'];clear:Habitat['clear'];flock?:Pool}>()
function* reserved(ctx:Habitat) {
  const water=ctx.stillWater??ctx.liquidHeightAt, old=banks.get(ctx.data)
  if (old && old.water===water && old.clear===ctx.clear) return old.flock
  const flock=yield* saltPool(ctx)
  banks.set(ctx.data,{water,clear:ctx.clear,flock})
  return flock
}

export function* territories(ctx:Habitat) { return (yield* courtBanks(ctx)).sites }

/** The two courts, and in their order the banks of the other ponds that would do for one, should a player shape its ground (#542). */
export function* courtBanks(ctx:Habitat) {
  const {data,sampler,desertPlants}=ctx
  const sites:Site[]=[], spare:Site[]=[]
  if (!desert(data) || !data.layout.spawns.length) return {sites,spare}
  const {seed,size,lava}=data,ponds:Pond[]=[...lava.pools,...(lava.lake?[lava.lake]:[])]
  const water=ctx.stillWater??ctx.liquidHeightAt
  const height=(x:number,z:number)=>sampler.heightAt(x,z)
  const dry=(x:number,z:number)=>height(x,z)>water(x,z)
  // The ranking determines which side of the pond each family gets.
  // Fit both broken edges before ranking so neither can lose its footing.
  const seeds=[hash2(1389,1,seed),hash2(1389,0,seed)]
  const plans=seeds.map(seed=>slabPlan({seed,y:0,dx:1,dz:0}))
  const rims=plans.flatMap(({outline})=>[outline,outline.map(({u,v})=>({u,v:-v}))])
  const flock=yield* reserved(ctx)
  const taken=structuralOccupancy(data)
  const clear=(x:number,z:number,r:number)=>ctx.clear?.(x,z,r)!==false && ctx.bare?.(x,z,r)!==false
  const free=(x:number,z:number,r:number,y:number)=>clear(x,z,r) &&
    !taken.overlaps(x,z,r) && (!flock || Math.hypot(flock.x-x,flock.z-z)>17+r) &&
    (!desertPlants?.count || desertPlants.mayStand(plantStack(room,'court',{x,y,z,yaw:0,girth:r,height:1})))
  const onPond=(p:Pond,x:number,z:number)=>Math.hypot(x-p.x,z-p.z)<p.radius &&
    height(x,z)<=p.surface && Math.abs(water(x,z)-p.surface)<.015

  // The first family should still be at the pond people remember. Repeat
  // the original shore search just until its first loop reaches a real pond.
  function* remembered() {
    for (const pond of ponds.slice(0,8)) {
      if (dry(pond.x,pond.z)) continue
      for (let i=0;i<80;i++) {
        yield
        const a=i*2.399963+seed%137, dx=-Math.cos(a),dz=-Math.sin(a)
        let lo=0,hi=pond.radius+35
        if (!dry(pond.x-dx*hi,pond.z-dz*hi)) continue
        while(hi-lo>.25) {
          const m=(hi+lo)*.5
          if (dry(pond.x-dx*m,pond.z-dz*m)) hi=m
          else lo=m
        }
        next: for (const back of [7,11,15]) {
          const x=pond.x-(hi+back)*dx,z=pond.z-(hi+back)*dz,y=height(x,z)
          if (Math.max(Math.abs(x),Math.abs(z))>size/2-28 || !clear(x,z,4) ||
              data.spaceBases?.some(b=>Math.hypot(b.x-x,b.z-z)<b.footprintRadius+25)) continue
          for (let u=-3;u<=3;u++) for (let v=-3;v<=3;v++) {
            const px=x+dx*u-dz*v,pz=z+dz*u+dx*v,h=height(px,pz)
            if (h<=water(px,pz)+.08 || Math.abs(h-y)>.12*Math.hypot(u,v)+.02) continue next
          }
          let wet=0,last=y
          for (const {u,v} of line) {
            const px=x+dx*u-dz*v,pz=z+dz*u+dx*v,h=height(px,pz),w=water(px,pz)
            if (Math.abs(last-Math.max(h,w))>.42 || !clear(px,pz,1.35)) continue next
            last=Math.max(h,w)
            if (w>=h) wet++
          }
          if (wet>=12) return {pond,x,z}
        }
      }
    }
  }
  const before=yield* remembered()

  // Drive up beside the ramp. A clear lane on the gentler shoulder gives
  // a three-quarter view past the slab to the water, clear of the wall.
  function approach(site:Site,pond:Pond) {
    let best=Infinity
    for (const side of [-1,1]) {
      let steep=0
      for (let i=0;i<=4;i++) {
        const q=world(site,-1-i*.8,side*(6.7+1.75*i)),y=height(q.x,q.z)
        if (!free(q.x,q.z,1.8,y)) { steep=Infinity; break }
        for (const [dx,dz] of [[1,0],[-1,0],[0,1],[0,-1]]) {
          const x=q.x+1.65*dx,z=q.z+1.65*dz,h=height(x,z)
          if (h<=water(x,z)+.1) { steep=Infinity; break }
          steep=Math.max(steep,Math.abs(h-y)/1.65)
        }
        if (steep>=best || steep>.35) { steep=Infinity; break }
      }
      if (steep>=best) continue
      const entry=world(site,-4.2,side*13.7),y=height(entry.x,entry.z)
      const view=world(site,site.pond!.bank+5,0)
      let visible=true
      for (let i=1;i<16;i++) {
        const t=i/16,px=entry.x+(view.x-entry.x)*t,pz=entry.z+(view.z-entry.z)*t
        if (height(px,pz)>(y+1.45)*(1-t)+pond.surface*t) { visible=false; break }
      }
      if (!visible) continue
      best=steep
      site.approach={...entry,y,side}
    }
    return best
  }

  // Fit the actual stone. Keep its centre on the ground when possible,
  // otherwise adjust the bed until the rim and the narrow ramp both fit.
  function bank(pond:Pond,x:number,z:number,dx:number,dz:number):Bank|undefined {
    if (Math.max(Math.abs(x),Math.abs(z))>size/2-28) return
    const y=height(x,z)
    if (y<=water(x,z)+.08 || !free(x,z,4,y)) return
    const site:Site={x,z,y,dx,dz,shore:true,seed:0}
    const foot=world(site,RAMP_FOOT,0)
    site.rampY=height(foot.x,foot.z)
    if (site.rampY<=water(foot.x,foot.z)+.08) return
    let low=Math.max(y-.30,site.rampY-.40),high=Math.min(y+.30,site.rampY+.40)
    for (const {u,v} of footprint) {
      const px=x+dx*u-dz*v,pz=z+dz*u+dx*v,h=height(px,pz)
      if (h<=water(px,pz)+.08) return
      low=Math.max(low,h-.30)
      high=Math.min(high,h+.30)
      if (low>high) return
    }
    const bed=bedHeight(site,data.cell,size,height,low,high,rims,plans[0].deck)
    if (bed===undefined) return
    site.y=bed
    let lo=RAMP_FOOT,hi=SLAB_RIM+4
    if (!onPond(pond,x+hi*dx,z+hi*dz)) return
    for (let k=0;k<12;k++) {
      const d=(lo+hi)*.5
      if (dry(x+d*dx,z+d*dz)) lo=d
      else hi=d
    }
    const gap=hi-SLAB_RIM
    if (gap<1.5 || !onPond(pond,x+hi*dx,z+hi*dz)) return
    // Look across the ramp. A dune in front of the pond spoils the view.
    const view=hi+4
    if (!onPond(pond,x+view*dx,z+view*dz)) return
    for (let i=.5;i<view;i+=.5) {
      if (height(x+i*dx,z+i*dz)>site.y+1.2+(pond.surface-site.y-1.2)*i/view) return
    }
    let wet=0,last=y
    for (const {u,v} of line) {
      const px=x+dx*u-dz*v,pz=z+dz*u+dx*v,h=height(px,pz),w=water(px,pz)
      const f=Math.max(h,w)
      if (!Number.isFinite(f) || Math.abs(f-last)>.42 || !free(px,pz,1.35,f)) return
      if (w>=h && onPond(pond,px,pz)) wet++
      last=f
    }
    if (wet<12) return
    site.pond={x:pond.x,z:pond.z,water:pond.surface,bank:hi}
    const slope=approach(site,pond)
    if (!Number.isFinite(slope)) return
    // Stay near the former court on its pond if two approaches are similar.
    const distance=before?.pond===pond ? Math.hypot(x-before.x,z-before.z) : 0
    return {site,pond,gap,cost:slope+.01*distance}
  }

  // First compare nearby banks around every pond. Search more closely if
  // two are hard to come by, or if the original pond still needs a home.
  const best=new Map<Pond,Bank>()
  const direct=[0],angled=[0,.24,-.24,.47,-.47,.65,-.65]
  const setbacks=[2.6,1.65,2.97,3.85],near=[2.99]
  for (let i=0;i<240;i++) {
    if (i>=32 && i%8===0) {
      const close=[...best.values()].filter(b=>b.gap<=3)
      if (close.length>=2 && (!before || close.some(b=>b.pond===before.pond))) break
    }
    for (const pond of ponds) {
      if (i>=32 && (best.get(pond)?.gap??Infinity)<=3) continue
      if (!onPond(pond,pond.x,pond.z)) continue
      const a=i*2.399963+seed%137,dx=-Math.cos(a),dz=-Math.sin(a)
      let lo=0,hi=pond.radius
      for (let j=0;j<12;j++) {
        const m=(lo+hi)*.5
        if (onPond(pond,pond.x-dx*m,pond.z-dz*m)) lo=m
        else hi=m
      }
      const edgeX=pond.x-lo*dx,edgeZ=pond.z-lo*dz
      // In a steep basin aim along the bank a little. Pivot about the wet
      // end of the path so its length stays the same as the slab turns.
      for (const turn of i<32 ? direct : angled) {
        const u=turn ? -Math.cos(a+turn) : dx,v=turn ? -Math.sin(a+turn) : dz
        for (const back of turn ? near : setbacks) {
          const old=best.get(pond)
          if (back>3 && old && old.gap<=3) continue
          yield
          const reach=SLAB_RIM+back
          const choice=bank(pond,edgeX-u*reach,edgeZ-v*reach,u,v)
          if (!choice) continue
          if (!old || (choice.gap<=3 && old.gap>3) || choice.cost<old.cost) best.set(pond,choice)
        }
        if (i>=32 && (best.get(pond)?.gap??Infinity)<=3) break
      }
    }
  }
  const choices=[...best.values()].sort((a,b)=>Number(a.gap>3)-Number(b.gap>3) ||
    Number(b.pond===before?.pond)-Number(a.pond===before?.pond) || a.cost-b.cost)
  for (const {site} of choices) {
    if ([...sites,...spare].some(s=>Math.hypot(s.x-site.x,s.z-site.z)<COURTS_APART)) continue
    if (sites.length===2) { spare.push(site); continue }
    const slot=sites.length===0 ? 0 : 1
    sites.push({...site,slot,seed:seeds[slot]})
  }
  return {sites,spare}
}

// Enclose both variations of the broken edge before assigning family slots.
const footprint:Shelf[]=slabPlan({seed:65535,y:0,dx:1,dz:0}).outline
for (let u=-3;u<=3;u++) for (let v=-3;v<=3;v++) if (u*u+v*v<=10) footprint.push({u,v})
