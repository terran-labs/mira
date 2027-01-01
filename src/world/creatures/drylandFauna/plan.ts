import { worldLavaAltitude } from '../../../../shared/params'
import { recipeIdForLook, worldIdForLook } from '../../../../shared/recipes'
import { wrapDelta } from '../../../../shared/wrap'
import { SPAWN_FLAT_RADIUS, type TerrainData } from '../../terrain/generate'
import { lavaSurfaceAt } from '../../terrain/lava'
import { hash2 } from '../../terrain/noise'
import { ROAD_FLAT_HALF } from '../../terrain/roadConstants'
import type { HomeRecipe } from '../home'
import type { WorldFaunaContext } from '../worldFauna'
import { isFeaturePermitted, resolveBiomeContext } from '../../biomeCanon'

/** `terrain.look` of the Desert. */
export const DESERT = 1
export const PERCH = 2.55
export const MOUND_HEIGHT = .16
// All four paths, including the tips of wings and tails, stay inside this disc.
export const CLEARING = 4.5
/** The steepest ground a site may have: rise over run. */
const GENTLE = .12
/**
 * Mars shows its town to whoever drives there. It lies further from the start than it is drawn at the highest quality
 * level (126 m, with the chase camera 10 m behind), and than it is begun to be made from (60 m more, residentBuild.ts),
 * so that nothing of it is made during a landing. Metres.
 */
const OUT_OF_SIGHT = 205
const MARS_RINGS = [215, 240, 270, 305, 345, 390, 440, 500, 570]
/** Mars lies open. A town within this of a road is one that people come by, metres. */
const BY_A_ROAD = 60
/** A fennec from its nose to the end of its brush, metres: the longest of them. */
export const DRYLAND_SIZE = .9

export interface Point { x: number; z: number }
export interface DrylandPlan extends Point {
  seed: number
  town: boolean
  /** Unit vector from the pad towards the site. The animals line up across it. */
  dx: number
  dz: number
  phase: number
  floor: number
  /** Nothing grows here, on Mars's own ground: the pair keep their heads up where others nibble grass. */
  barren?: boolean
}

/**
 * The prairie dog town and its owl belong to the Badlands, which are a region of Mars (#1093): they live on Mars, and on a
 * world saved or linked as the old Badlands. The Desert has the fox and the jerboa.
 */
const townWorld = (look: number) => worldIdForLook(look) === 'ares'
export function matchesDrylands(data: Pick<TerrainData, 'settings'>) {
  return isFeaturePermitted(resolveBiomeContext({ settings: data.settings }), 'fauna:drylands-cast')
}

export function locate(site: DrylandPlan, u: number, v: number, out: Point) {
  out.x = site.x + u*site.dz + v*site.dx
  out.z = site.z - u*site.dx + v*site.dz
}

export const mounds = [[-PERCH, 1.25], [PERCH, 1.25], [0, -1.1]] as const

/** Use generated ground and still water. A passing wave must never choose the town. */
export function planDrylands(ctx: Pick<WorldFaunaContext, 'data' | 'sampler' | 'clear' | 'bare' | 'arrival'>, sea: number): DrylandPlan | undefined {
  const { data, sampler } = ctx
  const { seed, size, cell, resolution, layout } = data
  const pad = layout.spawns[0]
  if (!pad || !matchesDrylands(data)) return
  const town = townWorld(data.settings.look), barren = recipeIdForLook(data.settings.look) === 'ares'
  const half = size * .5
  function overlaps(x: number, z: number, other: Point, gap: number) {
    const dx = wrapDelta(x, other.x, size), dz = wrapDelta(z, other.z, size)
    return dx*dx + dz*dz < gap*gap
  }

  /** `inView` is for a home in a base's own yard. Anywhere, `Arrival` keeps it off all that is built and the way a vehicle first drives. */
  function safe(x: number, z: number, inView: boolean) {
    if (x < -half+CLEARING || z < -half+CLEARING || x > half-CLEARING || z > half-CLEARING) return false
    for (const spawn of layout.spawns) if (overlaps(x,z,spawn,SPAWN_FLAT_RADIUS+CLEARING)) return false
    if (ctx.arrival && !ctx.arrival.open(x, z, CLEARING)) return false
    if (!inView) for (const base of data.spaceBases ?? []) {
      const grade = Math.max(base.gradeRadius ?? 0, base.footprintRadius, base.plinthRadius)
      if (overlaps(x,z,base,grade+CLEARING) || (base.featured && overlaps(x,z,base.featured,38+CLEARING))) return false
    }
    if (data.monument && overlaps(x,z,data.monument,data.monument.radius+CLEARING)) return false
    const ix = ((x+half)/cell+.5) | 0, iz = ((z+half)/cell+.5) | 0
    // Distance to the closest road is sampled on the grid. Reserve a full cell for rounding.
    return data.roadDist[iz*resolution+ix] > ROAD_FLAT_HALF+CLEARING+cell
  }

  /** How uneven a site is, or nothing where the four could not live or it rises more than `steep`. */
  function lie(x: number, z: number, steep = GENTLE, inView = false): { grade: number; floor: number } | undefined {
    sampler.note(x,z)
    if (!safe(x,z,inView)) return
    const y = sampler.heightAt(x,z)
    if (!Number.isFinite(y) || y <= sea+2) return
    let grade = 0, floor = y
    // Check the whole footprint, including the sand between landings.
    for (let j=-4; j<=4; j++) for (let k=-4; k<=4; k++) {
      const px = x+j, pz = z+k
      const h = sampler.heightAt(px,pz)
      if (!(h > lavaSurfaceAt(data.lava,px,pz,sea)+1)) return
      if (h < floor) floor = h
      const rise = (h-y)*(h-y)/(1+j*j+k*k)
      if (rise > grade) grade = rise
      if (grade > steep*steep) return
    }
    return { grade, floor }
  }

  if (barren) {
    let found: DrylandPlan | undefined, least = Infinity
    const start = ctx.arrival ?? pad
    for (const radius of MARS_RINGS) {
      for (let i=0; i<24; i++) {
        const a = hash2(radius,i,seed)/2147483648-1, b = hash2(i,radius,seed)/2147483648-1
        const norm = Math.sqrt(a*a+b*b)
        if (norm < .1) continue
        const dx = a/norm, dz = b/norm
        const x = start.x+radius*dx, z = start.z+radius*dz
        if (overlaps(x,z,pad,OUT_OF_SIGHT)) continue
        const ground = lie(x,z)
        if (!ground) continue
        const road = data.roadDist[(((z+half)/cell+.5) | 0)*resolution+(((x+half)/cell+.5) | 0)]
        const cost = ground.grade + radius*.00001 + (road > BY_A_ROAD ? .003 : 0)
        if (cost >= least || (ctx.clear && !ctx.clear(x,z,CLEARING)) || (ctx.bare && !ctx.bare(x,z,CLEARING))) continue
        found = { seed, town, barren, x, z, dx, dz, floor: ground.floor, phase: hash2(863,i,seed)/4294967296 }
        least = cost
      }
      // No ring further out can be better than this by more than nobody would see.
      if (least < radius*.00001+.0015) break
    }
    return found
  }

  // In the first view when it can be (#863): they are small, so as near as the pad's own ground allows.
  // The Desert's fox and jerboa set every paw on a slope of 17 in 100 within a millimetre or two of where it stands on the flat,
  // so they may live on one there. A town of mounds keeps to gentle ground. Where the first dunes are too steep they look on
  // along the view (#1119 turned every start to open country): of 40 Desert starts 22 have a home near by, and 3 more further on.
  const steep = town ? GENTLE : .17
  const first = ctx.arrival?.settle('drylands', { size: DRYLAND_SIZE, room: CLEARING, drawn: 60, onward: 60, tries: 400 }, ({ x, z, dx, dz }) => {
    const ground = lie(x,z,steep,true)
    if (!ground || (ctx.clear && !ctx.clear(x,z,CLEARING))) return
    return { seed, town, barren, x, z, dx, dz, floor: ground.floor, phase: hash2(863,24,seed)/4294967296 }
  })
  if (first) return first

  // Search concentric rings in a seed-specific order. Prefer level ground near where a visit
  // starts, so small animals can be found on foot or from a slow vehicle, and then near the first pad.
  let best: DrylandPlan | undefined
  let score = Infinity
  for (const from of ctx.arrival ? [ctx.arrival, pad] : [pad]) for (const radius of [37, 46, 58, 73, 93, 118, 150, 190]) {
    for (let i=0; i<24; i++) {
      const a = hash2(radius,i,seed)/2147483648-1, b = hash2(i,radius,seed)/2147483648-1
      const norm = Math.sqrt(a*a+b*b)
      if (norm < .1) continue
      const dx = a/norm, dz = b/norm
      const x = from.x+radius*dx, z = from.z+radius*dz
      const ground = lie(x,z,GENTLE,from === ctx.arrival)
      if (!ground) continue
      const cost = ground.grade + radius*.000008
      if (cost >= score || (ctx.clear && !ctx.clear(x,z,CLEARING))) continue
      best = { seed, town, barren, x, z, dx, dz, floor: ground.floor, phase: hash2(863,i,seed)/4294967296 }
      score = cost
    }
    if (best && (score < .002 || (radius === 190 && from === ctx.arrival))) return best
  }
  return best
}

/** Where they live, in a world somebody may have shaped (home.ts). */
export const DRYLAND_HOME: HomeRecipe<DrylandPlan> = {
  family: 'drylands',
  plan: ctx => planDrylands(ctx, worldLavaAltitude.value),
  stands: ({ x, z }, untouched) => untouched(x, z, CLEARING + 2),
}
