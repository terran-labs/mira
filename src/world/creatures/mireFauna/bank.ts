import { Vector3 } from 'three/webgpu'
import { worldLavaAltitude } from '../../../../shared/params'
import { wrapCoord, wrapDelta } from '../../../../shared/wrap'
import { drain, type SliceStep } from '../../../core/sliced'
import { buildGrottoLayout, worldGrottoDensity, worldGrottoSeed, worldGrottos } from '../../terrain/Grottos'
import { lavaSurfaceAt } from '../../terrain/lava'
import { mirePlants } from '../../terrain/mireFlora/planting'
import type { Site } from '../../terrain/mireFlora/sites'
import { hash2 } from '../../terrain/noise'
import { structuralOccupancy } from '../../terrain/sceneryOccupancy'
import { materializationPointOf } from '../../terrain/spawn'
import type { Arrival } from '../arrival'
import type { HomeRecipe } from '../home'
import type { MireCup } from '../../terrain/mireFlora/MireFlora'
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
/** Level open ground in the first view of the start, where the mother and her calf graze (#863). */
export interface Lawn extends Site {
  /** Unit vector from the start to here. They walk and lie across it, side on to an arriving player. */
  dx: number
  dz: number
}
export interface MirePlan {
  bank: Bank
  /** Absent where no lawn lies in the first view, or nobody asks for one: the three are then all at the bank. */
  lawn?: Lawn
  /**
   * Where no lawn lies in the first view but a rise does: the wading heron's ground, in place of its stretch of the bank. Only the
   * direction uphill and `wades[1]` mean anything on it.
   */
  rise?: Bank
  water: number
  frogs: FrogPlant[]
  padOrder?: Site[]
  offset: number
}

export function bankPoint(bank: Bank, u: number, v: number, out: Site) {
  out.x = bank.x + bank.dx * u - bank.dz * v
  out.z = bank.z + bank.dz * u + bank.dx * v
}

/** Eight ways round a stem. */
const AROUND = [[1,0],[.707,.707],[0,1],[-.707,.707],[-1,0],[-.707,-.707],[0,-1],[.707,-.707]] as const

export const FROG_SCALE = 1.6

// The centre and height are in plant coordinates. Tilt is the outward normal.
// The contact test checks this circle for the toes, in metres regardless of plant scale.
function seat(x: number, height: number, z: number, nx: number, ny: number, nz: number) {
  return { centre: { x, z }, height, radius: .05*FROG_SCALE, tilt: new Vector3(nx,ny,nz) }
}

// The two ends of each hop are surface vertices shared by the near and middle leaves.
// Follow the lantern ribs six tenths down the bulb, below the curled
// calyx. The crown frogs cross the keel on leaves 0, 2 and 3.
export const frogSeats = {
  lantern: [
    [seat(2.321803,3.61776,.093585, .984245,.058293,.166927), seat(1.676415,3.61776,.551803, -.166927,.058293,.984245)],
    [seat(-1.090729,2.72776,.446414, .984245,.058293,.166927), seat(-1.736117,2.72776,.904633, -.166927,.058293,.984245)],
    [seat(.585071,1.75614,1.030375, .984245,.058293,.166927), seat(.082413,1.75614,1.387257, -.166927,.058293,.984245)],
  ],
  crown: [
    [seat(2.0112,1.4164,.3393, .427,.902,-.06), seat(2.4469,1.2315,.4755, .198,.974,-.112)],
    [seat(.4196,1.2613,-1.9135, -.017,.898,-.44), seat(.6082,1.047,-2.3727, -.071,.961,-.266)],
    [seat(1.0528,1.4668,1.7243, .28,.929,.241), seat(1.1993,1.3321,2.1253, .183,.983,.016)],
  ],
  // Centres of the clear triangles on the facing lips of blades 2 and 3.
  // Each is local to its own blade, before the spring bends the neck.
  ripple: [
    seat(2.806189,1.193394,-.975050, .031387,.962038,.271106),
    seat(2.982025,1.353022,1.056673, .054366,.912458,-.405543),
  ],
} as const

// The room chooses both landings at rest. Only the drawing and the local
// measurement of a dip depend on a vehicle bending a leaf.
export function rippleRest({ p, leaves }: MireCup, end: number, out: Vector3) {
  const leaf = leaves[2+end], { centre, height } = frogSeats.ripple[end]
  out.set(centre.x,height,centre.z).applyQuaternion(leaf.rest).multiplyScalar(leaf.scale)
  out.x += p.x+leaf.x
  out.y += p.y+leaf.y
  out.z += p.z+leaf.z
  return out
}

// Rank the original ripple plants once. Digging a new shore must not
// reorder the frogs on the other side of the world.
function padOrder({sampler, grove, data: {size}}: WorldFaunaContext, bank: Site, pads: readonly Site[]) {
  function shore(p: Site) {
    if (grove) for (const r of [8,16,32,64]) for (const [dx,dz] of AROUND) {
      const x = wrapCoord(p.x+r*dx,size), z = wrapCoord(p.z+r*dz,size)
      if (sampler.heightAt(x,z) < grove.waterAt(x,z,sampler.data)) return r
    }
    return Infinity
  }
  return pads.map(({x,z}) => ({x,z,water:shore({x,z}),distance:wrapDelta(bank.x,x,size)**2+wrapDelta(bank.z,z,size)**2}))
    .sort((a,b) => a.water===b.water ? a.distance-b.distance : a.water-b.water)
    .map(({x,z}) => ({x,z}))
}

export function frogPads(ctx: WorldFaunaContext, bank: Site, original?: readonly Site[]) {
  const choices = new WeakMap<readonly MireCup[], number[]>()
  const lip = new Vector3()
  function dry(cup: MireCup, end: number) {
    const { sampler, grove, data: { size } } = ctx
    const { x, y, z } = rippleRest(cup,end,lip)
    return grove && y > grove.waterAt(wrapCoord(x,size),wrapCoord(z,size),sampler.data)
  }
  return (cups: readonly MireCup[]) => {
    const known = choices.get(cups)
    if (known) return known
    const dryPads = cups.flatMap((cup,index) => cup.p.kind === 'ripple' && dry(cup,0) && dry(cup,1) &&
      ctx.clear?.(cup.p.x,cup.p.z,cup.p.radius) !== false ? [{ index, p:cup.p }] : [])
    if (!original?.length) original = padOrder(ctx,bank,dryPads.map(item => item.p))
    // Reserve each occupied seat first, even if an earlier one vanished.
    const slots = original.map(({x,z}) => dryPads.find(item => item.p.x === x && item.p.z === z)?.index)
    const spare = slots.slice(3).filter(i => i !== undefined)
    const order = slots.slice(0,3).map(i => i ?? spare.shift() ?? -1)
    choices.set(cups,order)
    return order
  }
}

export const lane = (i: number) => (i - 1) * 1.65
export const edge = (i: number) => i ? 4.6 : -3.9

/** The largest capybara from nose to rump, metres (models/capybara.ts). */
export const CAPYBARA_SIZE = 1.3
/** Half the way the two walk across their lawn, and how far the calf keeps on the near side of its mother and behind her, metres. */
export const LAWN_WALK = 2
export const CALF_ASIDE = 1.45
export const CALF_BEHIND = .55
/** How far from the lawn's middle any part of either gets, metres. */
const LAWN_ROOM = 4

/** A point `along` the walk and `beyond` the lawn's middle, seen from the start. */
export function lawnPoint(lawn: Lawn, along: number, beyond: number, out: Site) {
  out.x = lawn.x - lawn.dz * along + lawn.dx * beyond
  out.z = lawn.z + lawn.dx * along + lawn.dz * beyond
}

/**
 * The lawn in the first view (#863). No Mire start has water in sight: each stands on a plateau 14 m over the sea, and the nearest
 * bank is 80 m to 360 m off. Capybaras graze well away from the water, so the mother and her calf come up to where a player
 * arrives. The third stays at the bank with the herons.
 */
function firstLawn({ data, sampler, clear, arrival }: WorldFaunaContext, water: number): Lawn | undefined {
  const ground = (x: number, z: number) => sampler.heightAt(x,z), home = (v: number) => wrapCoord(v,data.size)
  const point = { x:0, z:0 }
  return arrival?.settle('capybaras', { size:CAPYBARA_SIZE, room:LAWN_ROOM, drawn:75, tries:30 }, ({ x, z, dx, dz }) => {
    const lawn: Lawn = { x, z, dx, dz }
    // All the ground they walk and lie on: dry, free, gentle, and too even for a paw to hang over a dip.
    for (let along=-3.5; along<=3.5; along+=.5) for (let beyond=-2.5; beyond<=1; beyond+=.5) {
      lawnPoint(lawn,along,beyond,point)
      const px = point.x, pz = point.z, h = ground(px,pz)
      if (h < water+1 || !(lavaSurfaceAt(data.lava,home(px),home(pz),-Infinity) < h)) return
      if (!arrival.open(px,pz,.6) || (clear && !clear(px,pz,.6))) return
      for (const [ax,az] of [[.5,0],[0,.5]]) {
        const a = ground(px-ax,pz-az), b = ground(px+ax,pz+az)
        if (Math.abs(b-a) > .14 || Math.abs(a+b-2*h) > .03) return
      }
    }
    return lawn
  })
}

/** A great blue heron as it stands, metres (models/heron.ts), and how far from the middle of its ground any part of it gets. */
const HERON_SIZE = 1.04
const RISE_ROOM = 2

/**
 * The rise in the first view, for a start with no lawn (#863): great blue herons hunt voles in open grass well away from water. Like
 * the shallows of the bank it is walked level, along the slope, so a hillside too steep for a capybara to lie on will do.
 */
function firstRise({ data, sampler, clear, arrival }: WorldFaunaContext, water: number): Bank | undefined {
  const ground = (x: number, z: number) => sampler.heightAt(x,z), home = (v: number) => wrapCoord(v,data.size)
  const point = { x:0, z:0 }
  return arrival?.settle('great blue heron', { size:HERON_SIZE, room:RISE_ROOM, drawn:75, tries:30 }, ({ x, z }) => {
    const dx = ground(x+1,z)-ground(x-1,z), dz = ground(x,z+1)-ground(x,z-1), norm = Math.sqrt(dx*dx+dz*dz)
    if (norm < .02) return
    const ux = dx/norm, uz = dz/norm
    // Its walk lies `edge(1)` along a bank from the bank's middle, so the middle is put that far off.
    const rise: Bank = { x:x+uz*edge(1), z:z-ux*edge(1), dx:ux, dz:uz, pools:[], wades:[0,0] }
    // Dry and free all along its walk. Across the slope no more than a foot can take up, along it no step.
    for (let v=-1.5; v<=1.5; v+=.5) for (let u=-.5; u<=.5; u+=.5) {
      bankPoint(rise,u,edge(1)+v,point)
      const px = point.x, pz = point.z, h = ground(px,pz)
      if (h < water+1 || !(lavaSurfaceAt(data.lava,home(px),home(pz),-Infinity) < h)) return
      if (!arrival.open(px,pz,.5) || (clear && !clear(px,pz,.5))) return
      if (Math.abs(ground(px+ux*.5,pz+uz*.5)-ground(px-ux*.5,pz-uz*.5)) > .26) return
      if (Math.abs(ground(px-uz*.25,pz+ux*.25)-ground(px+uz*.25,pz-ux*.25)) > .05) return
    }
    return rise
  })
}

// Use the terrain's planting pass once, before any view-dependent culling.
// The sites come from one stream of random numbers, so a single plant judged by
// another water level moves every plant after it: the game hands over the grove's
// own levels and grottos. Without them (tests, tools) the sea stands in for both,
// never an animated wave, which must not decide what a late joiner finds here.
export function vegetation({data, sampler, grove}: WorldFaunaContext, water: number) {
  if (grove) {
    // The game has them at hand. On their own they are planted afresh, by the same rule.
    const { plants, lobes } = grove.plants && grove.lobes ? { plants: grove.plants, lobes: grove.lobes } : mirePlants(sampler, grove.waterAt, grove.grottos)
    return { grottos: grove.grottos, plants, lobes }
  }
  const normal = new Vector3()
  const height = (x: number, z: number) => sampler.heightAt(x,z)
  const level = () => water
  const grottos: readonly Site[] = buildGrottoLayout(data, height, (x,z) => 1 - sampler.normalAt(x,z,normal).y,
    level, (x,z) => height(x,z) <= water, Math.round(worldGrottos.value), worldGrottoSeed.value, worldGrottoDensity.value)
  return { grottos, ...mirePlants(sampler, level, grottos) }
}

// Share the original bank and wild plant reservations for the lifetime of this cast.
interface MireHome {
  free(x: number, z: number, r: number): boolean
  pads: readonly (Site & { scale: number })[]
  plan?: MirePlan
}
// A stroke can keep the arrival while replacing the ground or grove. A tide alone
// leaves the mounted bank alone. Gardeners surveying a new shore have their own arrival.
const homes = new WeakMap<Arrival, { data: WorldFaunaContext['data']; grove: WorldFaunaContext['grove']; home: MireHome }>()
/** The home, a row of the ground at a time (#866). A survey closed early leaves nothing behind. */
export function* mireHomeSteps(ctx: WorldFaunaContext): Generator<SliceStep, MireHome> {
  const known = ctx.arrival && homes.get(ctx.arrival)
  const { data, grove } = ctx
  if (known && known.data === data && known.grove === grove) return known.home
  const home = yield* surveyMire(ctx)
  if (ctx.arrival && ctx.garden) homes.set(ctx.arrival, { data, grove, home })
  return home
}
export function mireHome(ctx: WorldFaunaContext): MireHome {
  return drain(mireHomeSteps(ctx))
}
export function planMire(ctx: WorldFaunaContext): MirePlan | undefined {
  return drain(planMireSteps(ctx))
}
export function* planMireSteps(ctx: WorldFaunaContext): Generator<SliceStep, MirePlan | undefined> {
  return (yield* mireHomeSteps(ctx)).plan
}

function* surveyMire(ctx: WorldFaunaContext): Generator<SliceStep, MireHome> {
  const { data, sampler, clear } = ctx
  const { seed, size } = data
  const water = worldLavaAltitude.value
  const ground = (x: number, z: number) => sampler.heightAt(x,z)
  const { grottos, plants, lobes } = vegetation(ctx, water)
  yield
  const reserved = structuralOccupancy(data)
  const start = materializationPointOf(sampler)
  for (const p of [start, ...data.layout.spawns]) reserved.register({ ...p, category:'pad', radius:42, clearance:0 })
  for (const p of grottos) reserved.register({ x:p.x, z:p.z, category:'grotto', radius:28, clearance:0 })
  for (const p of plants) reserved.register({ x:p.x, z:p.z, category:'flora', radius:(p.floating ? 1.6 : 2.7)*p.scale, clearance:0 })
  for (const p of lobes) reserved.register({ x:p.x, z:p.z, category:'flora', radius:p.radius, clearance:0 })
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
    yield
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
  // Any new shore nearer than the bank might be the better one: whoever notes what this plan read hears of all that ground (#542).
  sampler.note(start.x,start.z,best ? Math.sqrt(score) : size)
  const pads = plants.filter(p => p.floating)
  if (!best) return { free, pads }
  const bank = best
  const distance = (p: Site) => wrapDelta(bank.x,p.x,size)**2 + wrapDelta(bank.z,p.z,size)**2
  // The lowest leaf a frog hops to is a little over a plant's own scale up, and no more than 2.5 of it out from the stem (motion.ts).
  // On a slope the hill can come up through that leaf, and a frog on it would sit in the ground.
  // Under the water no less: the trees stand where they are when the level rises.
  const overGround = (p: typeof plants[number]) => {
    if (water > p.y+.85*p.scale) return false
    for (const r of [1.4,1.9,2.5]) for (let j=0; j<8; j++) {
      const [x,z] = AROUND[j]
      if (ground(p.x+x*r*p.scale,p.z+z*r*p.scale) > p.y+.85*p.scale) return false
    }
    return true
  }
  const choices = plants.filter(p => p.kind==='lantern' || p.kind==='crown')
  choices.sort((a,b) => distance(a)-distance(b) || a.x-b.x || a.z-b.z)
  const frogs: FrogPlant[] = []
  for (const kind of ['lantern','crown'] as const) {
    // Nearest first, so that only the ground out to the one chosen is part of the plan.
    const p = choices.find(site => site.kind === kind && overGround(site) &&
      (!clear || clear(site.x,site.z,1)) && lavaSurfaceAt(data.lava,site.x,site.z,-Infinity)<site.y)
    sampler.note(bank.x,bank.z,p ? Math.sqrt(distance(p)) : size)
    // On the bank's side of the world's seam: the family is moved to the viewer as one piece.
    if (p) frogs.push({ ...p, kind, x: bank.x+wrapDelta(bank.x,p.x,size), z: bank.z+wrapDelta(bank.z,p.z,size) })
  }
  yield
  const lawn = firstLawn(ctx,water)
  yield
  const rise = lawn ? undefined : firstRise(ctx,water)
  // On the bank's side of the seam, like the frogs.
  for (const p of [lawn,rise]) if (p) { p.x = bank.x+wrapDelta(bank.x,p.x,size); p.z = bank.z+wrapDelta(bank.z,p.z,size) }
  if (ctx.garden) for (const p of [bank,lawn,rise]) {
    if (p) reserved.register({ x:p.x, z:p.z, category:'wildlife', radius:9, clearance:0 })
  }
  const plan = { bank, ...(lawn ? { lawn } : {}), ...(rise ? { rise } : {}), water, frogs, offset: hash2(863,8,seed) % 120,
    padOrder: padOrder(ctx,bank,lobes.filter(p => p.kind === 'ripple')) }
  return { free, pads, plan }
}

/** Where they live, in a world somebody may have shaped (home.ts). */
export const MIRE_HOME: HomeRecipe<MirePlan> = {
  family: 'mire',
  plan: planMireSteps,
  stands({ bank, lawn, rise, frogs }, untouched, { data, grove }) {
    if (!untouched(bank.x,bank.z,9) || (lawn && !untouched(lawn.x,lawn.z,5.5)) || (rise && !untouched(rise.x,rise.z,7.5))) return false
    const grown = grove?.plants, off = (a: number, b: number) => Math.abs(wrapDelta(a,b,data.size)) < .01
    return frogs.every(f => untouched(f.x,f.z,3*f.scale) && (!grown || grown.some(p => p.kind===f.kind && p.y===f.y && off(p.x,f.x) && off(p.z,f.z))))
  },
}
