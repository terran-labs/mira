import { Vector3 } from 'three/webgpu'
import { worldLavaAltitude } from '../../../../shared/params'
import { wrapDelta } from '../../../../shared/wrap'
import { buildGrottoLayout, worldGrottoDensity, worldGrottoSeed, worldGrottos } from '../../terrain/Grottos'
import { lavaSurfaceAt } from '../../terrain/lava'
import { mireSites, type Site } from '../../terrain/mireFlora/grove'
import { hash2 } from '../../terrain/noise'
import { structuralOccupancy } from '../../terrain/sceneryOccupancy'
import { materializationPointOf } from '../../terrain/spawn'
import type { WorldFaunaContext } from '../worldFauna'

export interface Bank extends Site {
  // Inland unit vector. The perpendicular runs along the bank.
  dx: number
  dz: number
  pools: number[]
  wades: number[]
}
export interface FrogPlant extends Site {
  kind: 'lantern' | 'crown'
  scale: number
  yaw: number
  y: number
}
export interface MirePlan {
  bank: Bank
  water: number
  frogs: FrogPlant[]
  offset: number
}

export function bankPoint(bank: Bank, u: number, v: number, out: Site) {
  out.x = bank.x + bank.dx * u - bank.dz * v
  out.z = bank.z + bank.dz * u + bank.dx * v
}

/** Eight ways round a stem. */
const AROUND = [[1,0],[.707,.707],[0,1],[-.707,.707],[-1,0],[-.707,-.707],[0,-1],[.707,-.707]] as const
export const lane = (i: number) => (i - 1) * 1.65
export const edge = (i: number) => i ? 4.6 : -3.9

// Use the terrain's planting pass once, before any view-dependent culling.
// The sites come from one stream of random numbers, so a single plant judged by
// another water level moves every plant after it: the game hands over the grove's
// own levels and grottos. Without them (tests, tools) the sea stands in for both,
// never an animated wave, which must not decide what a late joiner finds here.
function vegetation({data, sampler, grove}: WorldFaunaContext, water: number) {
  if (grove) return { grottos: grove.grottos, plants: mireSites(sampler, grove.waterAt, grove.grottos) }
  const normal = new Vector3()
  const height = (x: number, z: number) => sampler.heightAt(x,z)
  const level = () => water
  const grottos: readonly Site[] = buildGrottoLayout(data, height, (x,z) => 1 - sampler.normalAt(x,z,normal).y,
    level, (x,z) => height(x,z) <= water, Math.round(worldGrottos.value), worldGrottoSeed.value, worldGrottoDensity.value)
  return { grottos, plants: mireSites(sampler, level, grottos) }
}

export function planMire(ctx: WorldFaunaContext): MirePlan | undefined {
  const { data, sampler, clear } = ctx
  const { seed, size } = data
  const water = worldLavaAltitude.value
  const ground = (x: number, z: number) => sampler.heightAt(x,z)
  const { grottos, plants } = vegetation(ctx, water)
  const reserved = structuralOccupancy(data)
  const start = materializationPointOf(sampler)
  for (const p of [start, ...data.layout.spawns]) reserved.register({ ...p, category:'pad', radius:42, clearance:0 })
  for (const p of grottos) reserved.register({ x:p.x, z:p.z, category:'grotto', radius:28, clearance:0 })
  for (const p of plants) reserved.register({ x:p.x, z:p.z, category:'flora', radius:(p.floating ? 1.6 : 2.7)*p.scale, clearance:0 })
  const free = (x: number, z: number, r: number) =>
    !reserved.overlaps(x,z,r) && (!clear || clear(x,z,r)) && lavaSurfaceAt(data.lava,x,z,-Infinity) < ground(x,z)

  const point = { x:0, z:0 }
  function elevation(b: Bank, u: number, v: number) {
    bankPoint(b,u,v,point)
    return ground(point.x,point.z) - water
  }
  // Locate the desired contour in each lane independently. Even the calf
  // needs room to turn in the shallows without going over a submerged lip.
  function contour(b: Bank, v: number, depth: number) {
    let lo = -6, hi = 2
    if (elevation(b,lo,v) > -depth || elevation(b,hi,v) < -depth) return NaN
    for (let n=0; n<10; n++) {
      const u = (lo+hi)*.5
      if (elevation(b,u,v) < -depth) lo = u
      else hi = u
    }
    return hi
  }
  function fits(b: Bank) {
    for (let i=0; i<3; i++) {
      const u = contour(b,lane(i),i === 2 ? .32 : .48)
      if (!Number.isFinite(u)) return false
      b.pools.push(u)
    }
    for (let i=0; i<2; i++) {
      const u = contour(b,edge(i),.17)
      if (!Number.isFinite(u)) return false
      b.wades.push(u)
    }
    // Cover the entire movement area, including the bird's short crossing,
    // with overlapping clearance discs. Close the bank to steep steps.
    for (let j=0; j<=22; j++) {
      const v = -5 + j*.5
      if (elevation(b,3,v) < .09) return false
      const min = Math.min(...b.pools,...b.wades)
      for (let u=min; u<=4.51; u+=.5) {
        const h = elevation(b,u,v)
        if (!free(point.x,point.z,1) || Math.abs(elevation(b,u+.5,v)-h) > .21 ||
            Math.abs(elevation(b,u,v+.5)-h) > .21) return false
      }
    }
    for (let i=0;i<2;i++) for (let j=-4;j<=4;j++) {
      const h = elevation(b,b.wades[i],edge(i)+j*.18)
      if (h < -.31 || h > -.015) return false
    }
    for (let i=0;i<3;i++) {
      for (let u=b.pools[i];u<3;u+=.18) {
        if (elevation(b,u,lane(i)) < (i===2 ? -.43 : -.61)) return false
      }
    }
    return true
  }

  let best: Bank | undefined, score = Infinity
  // Look along grid edges that cross the sea. Start on a different row
  // per seed, then prefer an accessible patch near the arrival pad.
  const {resolution:n, heights, cell} = data
  const stride = Math.max(1,Math.floor(4/cell))
  const first = hash2(1,2,seed) % (n-1)
  for (let j=0; j<n-1; j+=stride) {
    const iz = (first+j) % (n-1)
    for (let ix=1; ix<n-stride; ix+=stride) {
      const k = iz*n+ix
      const h = heights[k]-water
      const alongX = h*(heights[k+stride]-water) <= 0
      if (!alongX && (iz+stride>=n || h*(heights[k+stride*n]-water)>0)) continue
      const delta = heights[k+(alongX ? stride : stride*n)]-heights[k]
      if (!delta) continue
      const x = ix*cell-size*.5 - (alongX ? h*cell*stride/delta : 0)
      const z = iz*cell-size*.5 - (alongX ? 0 : h*cell*stride/delta)
      const distance = wrapDelta(start.x,x,size)**2 + wrapDelta(start.z,z,size)**2
      if (distance >= score || !free(x,z,3)) continue
      const dx = ground(x+2,z)-ground(x-2,z), dz = ground(x,z+2)-ground(x,z-2)
      const norm = Math.sqrt(dx*dx+dz*dz)
      if (norm < .18 || norm > 1.44) continue
      const bank: Bank = { x,z,dx:dx/norm,dz:dz/norm,pools:[],wades:[] }
      if (fits(bank)) { best=bank; score=distance }
    }
  }
  if (!best) return
  const bank = best
  const distance = (p: Site) => wrapDelta(bank.x,p.x,size)**2 + wrapDelta(bank.z,p.z,size)**2
  // The lowest leaf a frog hops to is a little over a plant's own scale up, and no more than 2.5 of it out from the stem (motion.ts).
  // On a slope the hill can come up through that leaf, and a frog on it would sit in the ground.
  const overGround = (p: typeof plants[number]) => {
    for (const r of [1.4,1.9,2.5]) for (let j=0; j<8; j++) {
      const [x,z] = AROUND[j]
      if (ground(p.x+x*r*p.scale,p.z+z*r*p.scale) > p.y+.85*p.scale) return false
    }
    return true
  }
  const choices = plants.filter(p => (p.kind==='lantern' || p.kind==='crown') && overGround(p) &&
    (!clear || clear(p.x,p.z,1)) && lavaSurfaceAt(data.lava,p.x,p.z,-Infinity)<p.y)
  choices.sort((a,b) => distance(a)-distance(b) || a.x-b.x || a.z-b.z)
  const frogs: FrogPlant[] = []
  for (const kind of ['lantern','crown'] as const) {
    const p = choices.find(site => site.kind === kind)
    // On the bank's side of the world's seam: the family is moved to the viewer as one piece.
    if (p) frogs.push({ ...p, kind, x: bank.x+wrapDelta(bank.x,p.x,size), z: bank.z+wrapDelta(bank.z,p.z,size) })
  }
  return { bank, water, frogs, offset: hash2(863,8,seed) % 120 }
}
