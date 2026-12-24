import { wrapDelta } from '../../../../shared/wrap'
import { SPAWN_FLAT_RADIUS, type TerrainData } from '../../terrain/generate'
import { lavaSurfaceAt } from '../../terrain/lava'
import { hash2 } from '../../terrain/noise'
import { ROAD_FLAT_HALF } from '../../terrain/roadConstants'
import type { WorldFaunaContext } from '../worldFauna'
import { isMarsGround, isMarsWorld } from '../regions'
import { RECIPE_IDS } from '../../../../shared/recipes'

const DESERT = RECIPE_IDS.indexOf('desert')
export const PERCH = 2.55
export const MOUND_HEIGHT = .16
// All four paths, including the tips of wings and tails, stay inside this disc.
const CLEARING = 4.5

export interface Point { x: number; z: number }
export interface DrylandPlan extends Point {
  seed: number
  town: boolean
  /** Unit vector from the pad towards the site. The animals line up across it. */
  dx: number
  dz: number
  phase: number
  floor: number
  /**
   * No plants grow here (Mars, by the owner's decision): the town's pair keep their heads up and
   * look about, where elsewhere they put their noses down to the grass between visits.
   */
  barren: boolean
}

/** Something the town keeps well away from: the middle of another family's ground and its reach. */
export interface Neighbour extends Point { radius: number }
/** Metres the town keeps from the edge of a neighbour's ground on Mars: the Ares animals' playground. */
export const NEIGHBOUR_KEEP = 200

/**
 * The Desert's fox and jerboa, and the prairie dog town with its owl. The town belongs to the
 * Badlands, a region of Mars (#1093): it lives on Mars wherever open, dry, firm ground lies well
 * away from the Ares animals, and on worlds saved or linked with the old Badlands look as before.
 */
export function matchesDrylands(data: Pick<TerrainData, 'settings'>) {
  return Math.round(data.settings.look) === DESERT || isMarsWorld(data.settings.look)
}

export function locate(site: DrylandPlan, u: number, v: number, out: Point) {
  out.x = site.x + u*site.dz + v*site.dx
  out.z = site.z - u*site.dx + v*site.dz
}

export const mounds = [[-PERCH, 1.25], [PERCH, 1.25], [0, -1.1]] as const

/** Distances from the pad the site is looked for at, metres. */
const RINGS = [37, 46, 58, 73, 93, 118, 150, 190]
/** On Mars the town keeps well away from the Ares animals near the pad, so it may have to go further. */
const MARS_RINGS = [...RINGS, 240, 300, 380, 480, 600]

/**
 * Use generated ground and still water. A passing wave must never choose the town. On the Mars
 * world's own ground the town plans after the Ares animals, keeps NEIGHBOUR_KEEP metres from the
 * edge of each of `neighbours`, and looks further from the pad for its flat; a world with none
 * has no town.
 */
export function planDrylands(ctx: Pick<WorldFaunaContext, 'data' | 'sampler' | 'clear'>, sea: number,
  neighbours: readonly Neighbour[] = []) {
  const { data, sampler } = ctx
  const { seed, size, cell, resolution, layout } = data
  const pad = layout.spawns[0]
  if (!pad || !matchesDrylands(data)) return
  const town = isMarsWorld(data.settings.look), barren = isMarsGround(data.settings.look)
  const half = size * .5
  function overlaps(x: number, z: number, other: Point, gap: number) {
    const dx = wrapDelta(x, other.x, size), dz = wrapDelta(z, other.z, size)
    return dx*dx + dz*dz < gap*gap
  }

  function safe(x: number, z: number) {
    if (x < -half+CLEARING || z < -half+CLEARING || x > half-CLEARING || z > half-CLEARING) return false
    for (const spawn of layout.spawns) if (overlaps(x,z,spawn,SPAWN_FLAT_RADIUS+CLEARING)) return false
    for (const base of data.spaceBases ?? []) {
      const grade = Math.max(base.gradeRadius ?? 0, base.footprintRadius, base.plinthRadius)
      if (overlaps(x,z,base,grade+CLEARING) || (base.featured && overlaps(x,z,base.featured,38+CLEARING))) return false
    }
    if (data.monument && overlaps(x,z,data.monument,data.monument.radius+CLEARING)) return false
    for (const other of neighbours) if (overlaps(x,z,other,other.radius+NEIGHBOUR_KEEP+CLEARING)) return false
    const ix = ((x+half)/cell+.5) | 0, iz = ((z+half)/cell+.5) | 0
    // Distance to the closest road is sampled on the grid. Reserve a full cell for rounding.
    return data.roadDist[iz*resolution+ix] > ROAD_FLAT_HALF+CLEARING+cell
  }

  // Search concentric rings in a seed-specific order. Prefer level ground near the
  // arrival road so small animals can be found on foot or from a slow vehicle.
  let best: DrylandPlan | undefined
  let score = Infinity
  for (const radius of barren ? MARS_RINGS : RINGS) {
    for (let i=0; i<24; i++) {
      const a = hash2(radius,i,seed)/2147483648-1, b = hash2(i,radius,seed)/2147483648-1
      const norm = Math.sqrt(a*a+b*b)
      if (norm < .1) continue
      const dx = a/norm, dz = b/norm
      const x = pad.x+radius*dx, z = pad.z+radius*dz
      if (!safe(x,z)) continue
      const y = sampler.heightAt(x,z)
      if (!Number.isFinite(y) || y <= sea+2) continue
      let grade = 0, floor = y
      // Check the whole footprint, including the sand between landings.
      scan: for (let j=-4; j<=4; j++) for (let k=-4; k<=4; k++) {
        const px = x+j, pz = z+k
        const h = sampler.heightAt(px,pz)
        if (!(h > lavaSurfaceAt(data.lava,px,pz,sea)+1)) { grade = Infinity; break scan }
        if (h < floor) floor = h
        const rise = (h-y)*(h-y)/(1+j*j+k*k)
        if (rise > grade) grade = rise
        if (grade > .0144) break scan
      }
      const cost = grade + radius*.000008
      if (grade > .0144 || cost >= score || (ctx.clear && !ctx.clear(x,z,CLEARING))) continue
      best = { seed, town, x, z, dx, dz, floor, phase: hash2(863,i,seed)/4294967296, barren }
      score = cost
    }
    if (best && score < .002) break
  }
  return best
}
