import { wrapDelta, wrapDistance } from '../../../../shared/wrap'
import { fernSites } from '../../terrain/archipelagoFernSites'
import { structuralOccupancy } from '../../terrain/sceneryOccupancy'
import { buildSpaceCrabColonies } from '../../terrain/SpaceCrabs'
import { settleTropicFlora } from '../../terrain/tropicFlora/tropicLayout'
import { plantClearance } from '../plantClearance'
import type { TropicSeaPlan } from '../seaFauna/world'
import type { WorldFaunaContext } from '../worldFauna'

export interface Beach {
  x: number; z: number
  /** Along the strand. The perpendicular to the right points inland. */
  ux: number; uz: number
  sea: number; size: number
  offshore: number
  clear(x: number, z: number, radius: number): boolean
}

export function point(b: Beach, u: number, v: number) {
  return { x: b.x + b.ux*u - b.uz*v, z: b.z + b.uz*u + b.ux*v }
}

export function local(b: Beach, x: number, z: number) {
  const dx = wrapDelta(b.x,x,b.size), dz = wrapDelta(b.z,z,b.size)
  return { u: b.ux*dx + b.uz*dz, v: b.ux*dz - b.uz*dx }
}

export const inlets = [4.25, 12] as const

/** Sample the shore in a seeded order independent of camera, clock and quality.
 * The two dry beds share one swim across the bay. Reserve the entire crossing. */
export function* beachSteps(ctx: WorldFaunaContext, sea: number, turtles: TropicSeaPlan['turtles'], ranked?: Beach[]) {
  const { sampler, data } = ctx
  const { size } = data
  const { layout } = yield* settleTropicFlora(data, sea)
  const taken = structuralOccupancy(data)
  function reserve(x: number, z: number, radius: number) {
    taken.register({ x, z, radius, category:'plant', clearance:0 })
  }
  for (const p of layout.canopy) reserve(p.x,p.z,7.7*p.scale)
  for (const p of layout.lagoon) reserve(p.x,p.z,p.radius)
  for (const grove of fernSites(sampler)) for (const f of grove) reserve(f.x,f.z,2.7*f.scale)
  yield
  for (const r of buildSpaceCrabColonies(data,sea,1,undefined,false,sampler).routes) {
    for (let j=0; j<r.xs.length; j++) reserve(r.xs[j],r.zs[j],4)
  }
  yield
  const plants = plantClearance(size,ctx.plants ?? [],'trunkRadius')
  const h = (x: number,z: number) => sampler.heightAt(x,z)-sea
  const clear = (x: number,z: number,r: number) => !taken.overlaps(x,z,r) &&
    plants.circle(x,z,r) && (ctx.clear?.(x,z,r) ?? true) && (ctx.bare?.(x,z,r) ?? true)
  const normal = { x:0,y:1,z:0 }
  function tryBeach(b: Beach) {
    const at = (u: number,v: number) => h(b.x+b.ux*u-b.uz*v,b.z+b.uz*u+b.ux*v)
    if (at(0,10) < .65 || at(0,-22) > -.7) return false
    for (const u of inlets) {
      if (at(u,0) < .22 || at(u,0)>3 || at(u,-16) > 0) return false
    }
    const easy = (u: number,v: number,r: number) => {
      const {x,z} = point(b,u,v)
      return h(x,z) > .28 && sampler.normalAt(x,z,normal).y>.96 && clear(x,z,r)
    }
    if (!easy(-2,11,4) || !easy(0,6,2) || !easy(-4,1,2) || !easy(0,0,2.6)) return false
    for (let u=-5;u<=2;u++) for (let v=0;v<=2;v++) {
      if (!easy(u,v,1.35) || Math.abs(at(u,v)-at(u+1,v))>.24) return false
    }
    for (let v=3;v<=9;v++) if (!easy(-4,v,1.6) || !easy(0,v,1.6)) return false
    for (const u of inlets) for (let v=0;v>=-b.offshore;v--) {
      const {x,z} = point(b,u,v)
      if (!clear(x,z,1.65) || (at(u,v)>-.7 && Math.abs(at(u,v)-at(u,v-1))>.48)) return false
      if (v < -16 && at(u,v) > -.5) return false
    }
    for (let u=4;u<=12;u++) {
      const {x,z} = point(b,u,-b.offshore)
      if (h(x,z)>-3.25 || !clear(x,z,2)) return false
    }
    return clearOfTurtles(b,turtles)
  }

  // Odd stride over a power-of-two lattice visits every cell once.
  const n = 256
  let k = data.seed & 65535
  for (let i=0;i<n*n;i++,k=(k+40503)&65535) {
    if (!(i%256)) yield
    const x = ((k%n+.5)/n-.5)*size, z = ((Math.floor(k/n)+.5)/n-.5)*size
    if (Math.max(Math.abs(x),Math.abs(z))>size/2-46) continue
    const y = h(x,z)
    if (y<.6 || y>2.25) continue
    const dx = h(x+9,z)-h(x-9,z), dz = h(x,z+9)-h(x,z-9)
    const len = Math.hypot(dx,dz)
    if (len<.6) continue
    const b = { x,z,ux:dz/len,uz:-dx/len,sea,size,offshore:26,clear }
    if (ranked?.length && wrapDistance(x,z,ranked[0].x,ranked[0].z,size)<52) continue
    if (!tryBeach(b)) continue
    if (!ranked) return b
    ranked.push(b)
    if (ranked.length===2) return ranked[0]
  }
  return ranked?.[0]
}

/** A new bed can change the turtles' rounds even while the sand holds. */
export function clearOfTurtles(b: Beach, turtles: TropicSeaPlan['turtles']) {
  for (const {path} of turtles) for (let i=0;i<path.xz.length;i+=2) {
    const {u,v} = local(b,path.xz[i],path.xz[i+1])
    if (u>0 && u<16 && v > -b.offshore-5 && v < 4) return false
  }
  return true
}

/** The birds survey later, including in worlds where they must go
 * beyond the first strand to find enough dry room for their dance. */
export function offBeach(b: Beach, x: number, z: number, r: number) {
  return wrapDistance(b.x,b.z,x,z,b.size)>r+18
}
