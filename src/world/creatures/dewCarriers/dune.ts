import { wrapCoord, wrapDelta, wrapDistance } from '../../../../shared/wrap'
import type { SliceStep } from '../../../core/sliced'
import { plantStack } from '../../terrain/plantSpace'
import { ROAD_FLAT_HALF } from '../../terrain/roadConstants'
import { structuralOccupancy } from '../../terrain/sceneryOccupancy'
import { sampleGrid } from '../../terrain/surface'
import { allOf, type Grounds, type HomeRecipe } from '../home'
import type { WorldFaunaContext } from '../worldFauna'
import { randomStream } from '../worldFauna/sculpt'

export const COUNT = 7, FOOT = 14
/** The middle of the crest and the downhill direction on the oasis side. */
export interface Dune { x: number; z: number; dx: number; dz: number; hand?: number }

export function across({ x,z,dx,dz }: Dune, along: number, down: number) {
  return { x:x+dx*down-dz*along, z:z+dz*down+dx*along }
}

export function duneGrounds(site: Dune): Grounds {
  const hand = site.hand ?? 1
  return [[0,0,7],[3*hand,6,6],[0,FOOT,6],[-6*hand,FOOT,4]].map(([u,v,r]) => {
    const p = across(site,u,v)
    return [p.x,p.z,r]
  })
}

type Land = Pick<WorldFaunaContext,'sampler'|'data'|'clear'|'stillWater'|'liquidHeightAt'|'desertPlants'|'bare'>

// Clear the whole silhouette, including the overhang of a cactus
// whose stem is outside the path. Check against the seeded plant plan.
const passage = { id:'dew-carriers', bands:[
  {y0:-1.4,y1:3,hx:0,hz:0,hr:1,sx:0,sz:0,sr:0},
] }

/** Find a real convex ridge in the height field. Sample across the wind,
 * then check the skyline from below and the grade all the way to the foot.
 * Roads, the parking space and the return walk all count as occupied ground. */
export function* dunes({ data,sampler,clear,stillWater,liquidHeightAt,desertPlants,bare }: Land): Generator<SliceStep,Dune[]> {
  const { size,cell,seed,layout,lava } = data
  const water = stillWater ?? liquidHeightAt
  const oasis = lava.lake ?? lava.pools[0] ?? layout.spawns[0]
  if (!oasis) return []
  const rand = randomStream(seed^0xd3cc)
  const built = structuralOccupancy(data)
  const height = (x: number,z: number) => sampler.heightAt(x,z)
  const open = (x: number,z: number,r: number) => !desertPlants?.count ||
    desertPlants.mayStand(plantStack(passage,'passage',{ x,z,y:height(x,z),yaw:0,girth:r,height:1 }))
  const wind = Math.abs(layout.windX)>Math.abs(layout.windZ) ? 0 : Math.PI/2
  const choices: { site:Dune; score:number }[] = []
  const snap = (x: number) => Math.round((wrapCoord(x,size)+size/2)/cell)*cell-size/2
  for (let i=0; i<2600; i++) {
    if (i%32===0) yield
    const a = i*2.399963, r = (lava.lake?.radius ?? 0) + 45 + rand()*Math.min(size*.42,520)
    const x = snap(oasis.x+r*Math.cos(a)), z = snap(oasis.z+r*Math.sin(a))
    if (Math.max(Math.abs(x),Math.abs(z))>size/2-24) continue
    const ax = wrapDelta(x,oasis.x,size), az = wrapDelta(z,oasis.z,size)
    const direction = i%2 ? wind : wind+(rand()-.5)*.64
    const side = ax*Math.cos(direction)+az*Math.sin(direction)>0 ? 1 : -1
    const dx = side*Math.cos(direction), dz = side*Math.sin(direction)
    if (ax*dx+az*dz < .31*Math.hypot(ax,az)) continue
    const site: Dune = { x,z,dx,dz }
    const h = (u: number,v: number) => height(x+dx*v-dz*u,z+dz*v+dx*u)
    const y = h(0,0), fall = y-h(0,FOOT)
    if (fall<.45 || fall>5 || y<h(0,-6)+.15 || y<h(0,4)) continue
    if (sampleGrid(data,data.roadDist,x,z)<ROAD_FLAT_HALF+10) continue
    // The turn rounds the end of the line at 5.15 m. Look past
    // the last pair of feet so the file never turns over a cliff.
    const canTurn = (side: number) => {
      for (let d=0; d<=10; d++) {
        let last=h(3*side,d)
        for (let u=4; u<=6; u++) {
          const here=h(u*side,d)
          if (Math.abs(here-last)>.43 || Math.abs(here-h(u*side,d+1))>.43) return false
          last=here
        }
      }
      return true
    }
    if (!canTurn(1)) {
      if (!canTurn(-1)) continue
      site.hand = -1
    }
    const discs = duneGrounds(site)
    if (!discs.every(([a,b,r]) => sampleGrid(data,data.roadDist,a,b)>ROAD_FLAT_HALF+r+cell &&
        !built.overlaps(a,b,r) && clear?.(a,b,r)!==false && bare?.(a,b,r)!==false &&
        height(a,b)>water(a,b)+1 && open(a,b,r))) continue
    yield
    let grade = 0, uneven = 0, skyline = 0, floor = 0, lip = 0
    const eye = h(0,18)+1.5, closer = h(0,13)+1.25
    for (const u of [-4,-2,0,2,4]) {
      const crown = h(u,0)
      uneven = Math.max(uneven,Math.abs(crown-y),h(u,-3)-crown,h(u,3)-crown)
      // Continue a driver's ray past each place, including the two
      // outermost. A bare centre can conceal half a line behind sand.
      const rise = (crown-eye)/18
      for (const d of [5,10,18,30,48,72,100,140,190,260,340]) {
        skyline = Math.max(skyline,(h(u*(1+d/18),-d)-crown)/d-rise)
      }
      for (let d=1; d<18; d++) {
        lip = Math.max(lip,h(u*(1-d/18),d)-(crown-d*rise))
        if (d<13) lip = Math.max(lip,h(u*(1-d/13),d)-crown+(crown-closer)*d/13)
      }
      let last = crown
      for (let v=2; v<=FOOT+2; v+=2) {
        const p = across(site,u,v), now = h(u,v)
        grade = Math.max(grade,Math.abs(last-now)/2,now<=water(p.x,p.z)+.4 ? Infinity : 0)
        if (v>=FOOT) floor = Math.max(floor,Math.abs(last-now)/2)
        last = now
      }
    }
    if (grade>.43 || uneven>.65 || floor>.32) continue
    const back = across(site,0,-10)
    const clearSky = open(back.x,back.z,8) ? 0 : 1
    const score = Math.min(fall,3.4) - uneven*2 - 35*skyline - 18*lip - floor*4 - grade - r*.0005 - clearSky
    choices.push({site,score})
  }
  const ranked: Dune[] = []
  for (const {site} of choices.sort((a,b)=>b.score-a.score)) {
    if (ranked.every(p=>wrapDistance(site.x,site.z,p.x,p.z,size)>38)) ranked.push(site)
    if (ranked.length===3) break
  }
  return ranked
}

export const DUNE_HOME: HomeRecipe<Dune[]> = {
  family:'dew-carriers', plan:dunes,
  stands:(sites,untouched)=>sites.every(site=>allOf(duneGrounds(site),untouched)),
}
