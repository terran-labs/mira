/** One crossing on a dry, rooted bank. Local X runs along the bank,
 * local Z points into the spire, towards the crest under the inner feet. */
import { Matrix4, Vector3 } from 'three/webgpu'
import { wrapDistance } from '../../../../shared/wrap'
import { worldLavaAltitude } from '../../../../shared/params'
import type { SliceStep } from '../../../core/sliced'
import { nearEnclosurePlan } from '../../terrain/caves/enclosurePlan'
import { spireRoots } from '../../terrain/mireFlora/flora'
import { circleSteps } from '../../terrain/mireFlora/geckoSites'
import { mireBlooms, mireWater } from '../../terrain/mireFlora/planting'
import { stem, type Plant, type Site } from '../../terrain/mireFlora/sites'
import { rng } from '../../terrain/noise'
import { structuralOccupancy } from '../../terrain/sceneryOccupancy'
import { materializationPointOf } from '../../terrain/spawn'
import { mireHomeSteps, vegetation } from '../mireFauna/bank'
import type { Bed } from '../waft/plant'
import type { WorldFaunaContext } from '../worldFauna'

export interface OtherHomes { garden?: Bed; pool?: Site; lilies?: readonly (Site | undefined)[] }
export interface Crossing extends Site {
  dx: number; dz: number
  tree: Plant
  crest: number
  parking: Site
  distance: number
  clearance: number
  seats: readonly Seat[]
}
export interface Seat { x: number; z: number; scale: number; facing: number }
export const INSIDE = 1.05
export function along(p: Site & {dx:number; dz:number}, x: number, z: number) {
  return { x:p.x + x*p.dx - z*p.dz, z:p.z + x*p.dz + z*p.dx }
}

// At most one shared sample of the reference plant. No mesh or material.
let sample: ReturnType<typeof spireRoots> | undefined
export function rootsOf(p: Plant) {
  const transform = new Matrix4().makeRotationY(p.yaw).scale(new Vector3().setScalar(p.scale)).setPosition(p.x,p.y,p.z)
  return (sample ??= spireRoots()).map(grid => grid.map(row => row.map(q => q.clone().applyMatrix4(transform))))
}

interface Disc extends Site { r:number }
export function* crossingSteps(ctx: WorldFaunaContext, others: OtherHomes = {}): Generator<SliceStep, Crossing | undefined> {
  const { data, sampler } = ctx, { size } = data, water = mireWater(sampler)
  const { plan } = yield* mireHomeSteps(ctx)
  const { plants, lobes, grottos } = vegetation(ctx, worldLavaAltitude.value)
  const blooms = mireBlooms(sampler,ctx.grove?.waterAt ?? water,grottos)
  const solid = structuralOccupancy(data), normal = new Vector3()
  const start = materializationPointOf(sampler)
  const ground = (q: Site) => sampler.heightAt(q.x,q.z)
  const dry = (q: Site, up=.964) => ground(q)>water(q.x,q.z) && sampler.normalAt(q.x,q.z,normal).y >= up
  const dist = (a: Site,b: Site) => wrapDistance(a.x,a.z,b.x,b.z,size)
  const taken: Disc[] = []
  function reserve(p: Site | undefined, r:number) {
    if (p) taken.push({x:p.x,z:p.z,r})
  }
  reserve(plan?.bank,16)
  reserve(plan?.rise,10)
  reserve(plan?.lawn,4)
  for (const p of plan?.frogs ?? []) reserve(p,4)
  reserve(others.garden?.site,18)
  for (const p of others.garden?.caps ?? []) reserve(p,10)
  reserve(others.pool,12)
  for (const p of others.lilies ?? []) reserve(p,6)
  for (const p of yield* circleSteps(sampler,water)) reserve(p,5.6)
  // Match createGeckos' draw order, including paths that later prove wet.
  // Only the spires and crowns have perches. Reserve the entire stem.
  const hosts = new Set<number>(), random = rng(data.seed ^ 1388)
  for (const p of ctx.asMade?.grove?.plants ?? plants) {
    if ((p.kind==='spire' || p.kind==='crown') && random()<=.42) {
      random()
      random()
      hosts.add(p.x)
    }
  }
  yield
  const scenery = [
    ...plants.map(p => ({ p,r:stem(p.kind,p.scale) })),
    ...lobes.map(p => ({ p,r:p.radius })),
    ...blooms.map(p => ({ p,r:1.4 })),
    ...grottos.map(p => ({ p,r:22 })),
  ]
  const pads = plants.filter(p=>p.floating)
  const trees = plants.filter(p=>p.kind==='spire' && !hosts.has(p.x)).sort((a,b)=>dist(start,a)-dist(start,b))
  let best: Crossing | undefined, commands = 0
  for (const tree of trees) {
    if (best && dist(start,tree)>best.distance+5) break
    if (++commands%8===0) yield
    if (!pads.some(p=>dist(tree,p)<=34) || nearEnclosurePlan(data,tree.x,tree.z,21,undefined,23)) continue
    const local = scenery.filter(s=>s.p!==tree && dist(tree,s.p)<s.r+23)
    const people = taken.filter(p=>dist(tree,p)<p.r+23)
    function room(q: Site,r:number) {
      return !local.some(s=>dist(q,s.p)<r+s.r) && !people.some(p=>dist(q,p)<r+p.r) &&
        !solid.overlaps(q.x,q.z,r,0) && ctx.clear?.(q.x,q.z,r)!==false
    }
    function disc(q:Site, r:number, up=.964) {
      if (!room(q,r) || !dry(q,up)) return false
      for (let i=0;i<12;i++) {
        const t=i*Math.PI/6
        if (!dry({x:q.x+r*Math.cos(t),z:q.z+r*Math.sin(t)},up)) return false
      }
      return true
    }
    yield
    const ribs = rootsOf(tree).map(rows=>rows.map(row=>row[row.length>>1]))
    const peaks = ribs.flat().filter(p=>p.y-ground(p)>.06)
    for (const rib of ribs) for (let n=40;n>=16;n--) {
      const k=n>>2, top=rib[k].clone().lerp(rib[Math.min(k+1,10)],(n%4)*.25)
      const crest=top.y-ground(top), radius=dist(tree,top)
      if (crest<.20 || crest>.25 || radius<1.32*tree.scale) continue
      const dx=(tree.z-top.z)/radius, dz=(top.x-tree.x)/radius
      const route = { ...along({x:top.x,z:top.z,dx,dz},0,-INSIDE), dx,dz }
      const distance = dist(start,route)
      if (best && distance>=best.distance) continue
      if (++commands%3===0) yield
      const at=(x:number,z=0)=>along(route,x,z)
      let clear=true
      for (let i=-15;i<=15 && clear;i++) {
        const x=.2*i, centre=at(x)
        clear=room(centre,1.95) && dry(centre)
        if (Math.abs(i)>=3 && peaks.some(p=>dist(at(x,INSIDE),p)<.27)) clear=false
        for (const z of [INSIDE, -1.25, i===-15||i===15 ? -1.95 : -1.5]) {
          if (!dry(at(x,z))) clear=false
        }
      }
      if (!clear) continue
      // A separate footprint for each companion, outside both turning circles.
      const seats: Seat[]=[{x:0,z:0,scale:1,facing:0},{x:-2.6,z:-3.65,scale:.76,facing:.60},{x:2.45,z:-3.34,scale:.58,facing:2.48}]
      if (!seats.slice(1).every(s=>disc(at(s.x,s.z),s.scale*2))) continue
      yield
      for (const away of [10,12,8,14,15]) {
        const parking=at(0,-away)
        if (!disc(parking,2.5,.98)) continue
        const eye=ground(parking)+2.34
        // The tree, including the buttresses, is on the far side of the
        // entire sight fan. Check all five rays down to toe height.
        const visible=[-3,-1.5,0,1.5,3].every(x=>{
          const end=ground(at(x))+.09
          for(let i=1;i<48;i++) {
            const f=i/48, pt=at(x*f,-away*(1-f))
            if (!room(pt,.17) || ground(pt)+.04>eye+(end-eye)*f) return false
          }
          return true
        })
        if (!visible) continue
        let clearance=Infinity
        for(const p of taken) for(let i=-15;i<=15;i++) clearance=Math.min(clearance,dist(at(.2*i),p)-p.r-1.95)
        best={...route,tree,distance,parking,crest,seats,clearance}
        break
      }
    }
  }
  return best
}
