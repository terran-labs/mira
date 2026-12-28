import { roadCame } from '../../../terrain/madeGround'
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
}
export function desert(data: Pick<TerrainData,'settings'>) {
  return data.settings.look === DESERT && matchesDrylands(data)
}

export function world(site: Site, u: number, v: number) {
  return { x: site.x + u*site.dx - v*site.dz, z: site.z + u*site.dz + v*site.dx }
}

// On a narrow bank use the dry shoulder already checked by siteAt.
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

type Habitat = Pick<WorldFaunaContext,'data'|'sampler'|'clear'|'bare'|'stillWater'|'liquidHeightAt'>

export function* territories(ctx: Habitat, previous?:Site[]) {
  const { data, sampler } = ctx
  const sites:Site[]=[]
  if (!desert(data)) return sites
  const pad = data.layout.spawns[0]
  if (!pad) return sites
  const { seed, size, lava } = data
  const water = ctx.stillWater ?? ctx.liquidHeightAt
  const clear = (x:number,z:number,r:number) => ctx.clear?.(x,z,r)!==false &&
    ctx.bare?.(x,z,r)!==false && (!data.made || !roadCame(sampler,x,z,4+r))
  const height = (x: number,z: number) => sampler.heightAt(x,z)
  const dry = (x: number,z: number) => height(x,z) > water(x,z)
  function* siteAt(x: number,z: number,dx: number,dz: number,shore: boolean) {
    if (Math.max(Math.abs(x),Math.abs(z)) > size/2-28 || !dry(x,z)) return
    if (data.spaceBases?.some(b => Math.hypot(b.x-x,b.z-z)<b.footprintRadius+25)) return
    const y = height(x,z)
    if (!Number.isFinite(y) || !clear(x,z,4)) return
    const site = { x,z,y,dx,dz,shore,seed:hash2(1389,Number(shore),seed) }
    // Leave a clear rim for spectators, curious steps and a quick getaway.
    for (let i=-3;i<=3;i++) for (let j=-3;j<=3;j++) {
      const p = world(site,i,j), h = height(p.x,p.z)
      if (h <= water(p.x,p.z)+.08 || Math.abs(h-y)>.12*Math.hypot(i,j)+.02) return
    }
    let wet = 0, last = y
    for (let i=0;i<=96;i++) {
      if (i%16===0) yield
      const {u,v} = circuit(i*Math.PI/48), p = world(site,u,v)
      const floor = height(p.x,p.z), w = water(p.x,p.z)
      const h = Math.max(floor,w)
      if (!Number.isFinite(h) || Math.abs(last-h)>.42 || !clear(p.x,p.z,1.35)) return
      last = h
      if (w >= floor) wet++
    }
    if (shore ? wet>=12 : wet===0) return site
  }

  // Search inland pools first. On a planet with only a sea, follow
  // radial transects from the landing area to the first wet sample.
  const pools = [...lava.pools, ...(lava.lake ? [lava.lake] : [])]
  for (const shore of [true,false]) {
    // The two courts wear different coats. Keep the old centre and
    // orientation first, even if another spot now passes the search earlier.
    if (previous) {
      const old=previous.find(site=>site.shore===shore)
      if (!old) continue
      const here=yield* siteAt(old.x,old.z,old.dx,old.dz,shore)
      if (here && (old.shelves??shoulders).every(({u,v})=>{
        const p=world(here,u,v),h=height(p.x,p.z)
        return clear(p.x,p.z,1.3) && Math.abs(h-here.y)<=.46 &&
          [-1,0,1].every(i=>[-.5,0,.5].every(j=>{
            const q=world(here,u+i,v+j)
            return dry(q.x,q.z) && Math.abs(height(q.x,q.z)-h)<=.095
          }))
      })) {
        sites.push(here.y===old.y ? old : {...old,y:here.y})
        continue
      }
    }
    const from = shore ? [...pools.slice(0,8),pad] : [pad]
    search: for (const center of from) {
      const inland = 'radius' in center
      for (let i=0;i<80;i++) {
        yield
        const a = i*2.399963 + (seed%137)
        let dx = Math.cos(a), dz = Math.sin(a)
        let x = center.x, z = center.z
        if (shore) {
          let lo = 0, hi = 0
          if (inland) {
            hi = center.radius+35
            if (dry(x,z) || !dry(x+dx*hi,z+dz*hi)) continue
          } else {
            for (hi=24;hi<size*.6;hi+=24) {
              if (hi%384===0) yield
              if (!dry(x+dx*hi,z+dz*hi)) break
              lo = hi
            }
            if (hi>=size*.6) continue
          }
          while (hi-lo>.25) {
            const m = (hi+lo)/2
            if (dry(x+dx*m,z+dz*m)===inland) hi=m
            else lo=m
          }
          x+=dx*hi; z+=dz*hi
          if (inland) { dx=-dx; dz=-dz }
        }
        for (const d of shore ? [-7,-11,-15] : [36,58,83,118]) {
          yield
          const site = yield* siteAt(x+d*dx,z+d*dz,dx,dz,shore)
          if (site) {
            const shelves:Shelf[]=[]
            for (const shoulder of shoulders) {
              let best=shoulder
              // Follow the dry shoulder out to a quiet flat place.
              for (const reach of [1.2,1.45,1.7]) {
                yield
                const u=shoulder.u*reach,v=shoulder.v*reach
                const p=world(site,u,v), h=height(p.x,p.z)
                if (Math.abs(h-site.y)>.46 || !clear(p.x,p.z,1.3)) break
                if ([-1,0,1].some(i=>[-.5,0,.5].some(j=>{
                  const q=world(site,u+i,v+j)
                  return !dry(q.x,q.z) || Math.abs(height(q.x,q.z)-h)>.095
                }))) break
                best={u,v}
              }
              shelves.push(best)
            }
            sites.push({...site,shelves})
            break search
          }
        }
      }
    }
  }
  return sites
}
