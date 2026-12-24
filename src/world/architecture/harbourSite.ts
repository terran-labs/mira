import type { SpaceBasePlan } from './grammar'
import { districtFootprintClear, planDistrictSite } from './siteFootprint'
import { sampleSiteGrade } from './siteGrading'
import { buildTropicHarbour, HARBOUR_PAD_RADIUS } from './tropicHarbour'
import type { HeightSampler } from '../terrain/sampler'

/** Largest crescent first: a beach that cannot take the full sweep gets a tighter one. */
export const HARBOUR_SCALES = [1, 0.85, 0.72] as const
/** Deepest bed (m) a raised deck may stand over: the no-reset tests drive every vehicle out of this. */
export const HARBOUR_MAX_DEPTH = 12
/** Height (m) above the court at which a road may leave the dry sand. */
const OVER_WATER_Y = 2
/** Steepest shore (rise over run) counted as a way out of the lagoon. */
const SHORE_GRADE = 0.36
const YAWS = 16

type Ground = (x: number, z: number) => number

/** True when the bed under the crescent rises to the court without a wall, on a lane a vehicle can use. */
export function lagoonHasShore(ground: Ground, seaY: number, reach: number): boolean {
  return [0, -14, 14].some(z => {
    let wet = false
    for (let x = reach; x > 0; x -= 2) {
      const h = ground(x, z)
      wet ||= h < seaY
      if (Math.abs(ground(x - 2, z) - h) > 2 * SHORE_GRADE) return false
    }
    return wet
  })
}

/**
 * Find a beach: dry sand for the court, both ramp toes and their lanes, with shallow water under
 * the crescent. `free` is ground no road, liquid, arrival pad or structure has claimed, wet or dry.
 */
export function fitHarbourSite(
  sampler: HeightSampler, seed: number, sea: number, free: (x: number, z: number) => boolean,
) {
  const { size } = sampler.data
  const limit = size / 2 - 60
  const dry = (x: number, z: number) => free(x, z) && sampler.heightAt(x, z) > sea + 1
  for (const scale of HARBOUR_SCALES) {
    const core = buildTropicHarbour(seed, scale)
    const roads = core.primitives.filter(p => p.kind === 'ramp')
    const toes = roads.map(p => p.points[0])
    const raised = roads.flatMap(p => p.points.filter(q => q[1] > 7))
    // Domes stand inside their decks, and the court is held dry below.
    const over: SpaceBasePlan = { ...core, primitives: core.primitives.filter(p =>
      p.kind !== 'dome' && p.kind !== 'plinth') }
    const sites: { x: number; z: number; yaw: number; score: number }[] = []
    for (let x = -limit; x <= limit; x += 16) {
      for (let z = -limit; z <= limit; z += 16) {
        const h = sampler.heightAt(x, z) - sea
        if (h < 1.2 || h > 9 || !free(x, z)) continue
        for (let k = 0; k < YAWS; k++) {
          const yaw = k * 2 * Math.PI / YAWS
          const c = Math.cos(yaw), s = Math.sin(yaw)
          const height = (u: number, v: number) => sampler.heightAt(x + u * c + v * s, z - u * s + v * c) - sea
          let score = h
          for (const [u, , v] of toes) {
            for (const back of [0, 14, 28]) {
              const toe = height(u - back, v)
              score += toe < 1 ? 100 : Math.abs(toe - h)
            }
          }
          if (score > 100) continue
          let wet = 0
          for (const [u, , v] of raised) {
            const bed = height(u, v)
            if (bed < -0.5) wet++
            if (bed < -HARBOUR_MAX_DEPTH || bed > h + 4) score += 100
          }
          // Most of the crescent has to stand in water, or it is a road over a field.
          if (score > 100 || wet < raised.length * 0.6) continue
          sites.push({ x, z, yaw, score: score - 20 * wet / raised.length })
        }
      }
    }
    sites.sort((a, b) => a.score - b.score)
    for (const { x, z, yaw } of sites.slice(0, 240)) {
      const c = Math.cos(yaw), s = Math.sin(yaw)
      const world = (u: number, v: number): [number, number] => [x + u * c + v * s, z - u * s + v * c]
      // Level the court just proud of the beach, whatever small dune the sample stood on.
      const y = Math.max(sea + 2.2, Math.min(sea + 6, sampler.heightAt(x, z)))
      const standing = districtFootprintClear(over, 0, (u, v, deckY = 0) => {
        const [px, pz] = world(u, v)
        if (!free(px, pz)) return false
        const bed = sampler.heightAt(px, pz) - sea
        return bed > 1 || deckY > OVER_WATER_Y && bed > -HARBOUR_MAX_DEPTH
      })
      if (!standing) continue
      const placed = planDistrictSite(sampler, core, base => base, x, z, y, yaw, HARBOUR_PAD_RADIUS, dry, true)
      if (!placed?.grade.lanes.length) continue
      const graded = sampleSiteGrade(sampler, placed.grade)
      if (!lagoonHasShore((u, v) => graded(...world(u, v)), sea, core.footprintRadius / 2)) continue
      return { core, placed, yaw, scale }
    }
  }
  return null
}
