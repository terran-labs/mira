import { MAX_DRIVABLE_RAMP_TAN, type SpaceBasePlan } from './grammar'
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
const YAWS = 16

type Ground = (x: number, z: number) => number

/** Grid step (m) of the walk back to the court. */
const STEP = 3
/** How far (m) past a raised edge a vehicle may land. */
const FALL = 8
/** Depth (m) at which a floating hull carries a vehicle over whatever the bed does. */
const FLOAT = 1

/**
 * True when a vehicle that comes off the crescent anywhere, inside or out, can drive or float back
 * to the court. Walks outward from the court over the graded ground, asking of each step whether
 * it can be climbed the other way. `blocked` marks spots a column or wall stands on.
 */
export function harbourReachesCourt(
  plan: SpaceBasePlan, ground: Ground, seaY: number, blocked: (x: number, z: number) => boolean = () => false,
): boolean {
  const reach = plan.footprintRadius + 20
  const n = Math.ceil(reach / STEP), width = 2 * n + 1
  const key = (i: number, j: number) => (j + n) * width + i + n
  const reached = new Uint8Array(width * width)
  const heights = new Float64Array(width * width).fill(NaN)
  const height = (i: number, j: number) => {
    const k = key(i, j)
    if (Number.isNaN(heights[k])) heights[k] = Math.max(ground(i * STEP, j * STEP), seaY - FLOAT)
    return heights[k]
  }
  const queue: [number, number][] = [[0, 0]]
  reached[key(0, 0)] = 1
  for (let q = 0; q < queue.length; q++) {
    const [i, j] = queue[q]
    for (const [di, dj] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      const u = i + di, v = j + dj
      if (Math.abs(u) > n || Math.abs(v) > n || reached[key(u, v)]) continue
      if (height(i, j) - height(u, v) > STEP * MAX_DRIVABLE_RAMP_TAN || blocked(u * STEP, v * STEP)) continue
      reached[key(u, v)] = 1
      queue.push([u, v])
    }
  }
  // Every spot beneath or beside a raised piece has to be on the way back, and shallow enough to leave.
  const landsWell = (x: number, z: number, radius: number) => {
    const r = Math.ceil((radius + FALL) / STEP)
    const ci = Math.round(x / STEP), cj = Math.round(z / STEP)
    for (let i = ci - r; i <= ci + r; i++) {
      for (let j = cj - r; j <= cj + r; j++) {
        if (Math.hypot(i * STEP - x, j * STEP - z) > radius + FALL) continue
        if (Math.abs(i) > n || Math.abs(j) > n) return false
        if (ground(i * STEP, j * STEP) < seaY - HARBOUR_MAX_DEPTH) return false
        if (!reached[key(i, j)] && !blocked(i * STEP, j * STEP)) return false
      }
    }
    return true
  }
  return plan.primitives.every(p => {
    if (p.kind === 'ramp') return p.points.every(q => q[1] < OVER_WATER_Y || landsWell(q[0], q[2], p.halfWidth))
    if (p.kind === 'deck') return p.y < OVER_WATER_Y || landsWell(p.x, p.z, p.radius)
    if (p.kind !== 'skybridge') return true
    return [0, 0.25, 0.5, 0.75, 1].every(t => landsWell(
      p.from[0] + (p.to[0] - p.from[0]) * t, p.from[2] + (p.to[2] - p.from[2]) * t, p.halfWidth))
  })
}

/**
 * Find a beach: dry sand for the court, both ramp toes and their lanes, with shallow water under
 * the crescent. A world without one still gets its harbour, on the best open ground: the second
 * pass drops the demand for water and keeps every other rule. `free` is ground no road, liquid, arrival pad or structure has claimed, wet or dry.
 */
export function fitHarbourSite(
  sampler: HeightSampler, seed: number, sea: number, free: (x: number, z: number) => boolean,
) {
  const { size } = sampler.data
  const limit = size / 2 - 60
  const dry = (x: number, z: number) => free(x, z) && sampler.heightAt(x, z) > sea + 1
  // Every size over water comes before any on dry ground.
  const passes = [0.6, 0].flatMap(minWet => HARBOUR_SCALES.map(scale => ({ minWet, scale })))
  for (const { minWet, scale } of passes) {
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
        if (h < 1.2 || h > (minWet ? 9 : 60) || !free(x, z)) continue
        for (let k = 0; k < YAWS; k++) {
          const yaw = k * 2 * Math.PI / YAWS
          const c = Math.cos(yaw), s = Math.sin(yaw)
          const height = (u: number, v: number) => sampler.heightAt(x + u * c + v * s, z - u * s + v * c) - sea
          let score = minWet ? h : 0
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
          // On a real beach most of the crescent stands in water.
          if (score > 100 || wet < raised.length * minWet) continue
          sites.push({ x, z, yaw, score: score - 20 * wet / raised.length })
        }
      }
    }
    sites.sort((a, b) => a.score - b.score)
    for (const { x, z, yaw } of sites.slice(0, 240)) {
      const c = Math.cos(yaw), s = Math.sin(yaw)
      const world = (u: number, v: number): [number, number] => [x + u * c + v * s, z - u * s + v * c]
      // Level the court just proud of the beach, whatever small dune the sample stood on.
      const y = Math.max(sea + 2.2, Math.min(minWet ? sea + 6 : Infinity, sampler.heightAt(x, z)))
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
      if (!harbourReachesCourt(core, (u, v) => graded(...world(u, v)), sea)) continue
      return { core, placed, yaw }
    }
  }
  return null
}
