import { MAX_DRIVABLE_RAMP_TAN, type SpaceBasePlan } from './grammar'
import { districtFootprintClear, planDistrictSite, type Opens } from './siteFootprint'
import { gradeRefusals, sampleSiteGrade } from './siteGrading'
import { buildTropicHarbour, HARBOUR_PAD_RADIUS } from './tropicHarbour'
import type { HeightSampler } from '../terrain/sampler'
import { drain } from '../../core/sliced'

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

/** A spot beside the crescent that a vehicle could not leave. */
export interface HarbourTrap {
  readonly x: number
  readonly z: number
  readonly why: 'too deep' | 'no way back'
  /** Metres of water over the bed; negative on land. */
  readonly depth: number
  /** Steepest rise over run to the next spot, once a floating hull is allowed for. */
  readonly slope: number
  /** Metres outside the nearest raised edge; 0 beneath it. */
  readonly fromEdge: number
}

/**
 * The spots from which a vehicle that comes off the crescent, inside or out, could not drive or
 * float back to the court. Walks outward from the court over the graded ground, asking of each step
 * whether it can be climbed the other way. `blocked` marks spots a column or wall stands on.
 * Stops at the first trap unless `all` is set.
 */
export function harbourTraps(
  plan: SpaceBasePlan, ground: Ground, seaY: number,
  blocked: (x: number, z: number) => boolean = () => false, all = false,
): HarbourTrap[] {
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
  const around = [[1, 0], [-1, 0], [0, 1], [0, -1]]
  const queue: [number, number][] = [[0, 0]]
  reached[key(0, 0)] = 1
  for (let q = 0; q < queue.length; q++) {
    const [i, j] = queue[q]
    for (const [di, dj] of around) {
      const u = i + di, v = j + dj
      if (Math.abs(u) > n || Math.abs(v) > n || reached[key(u, v)]) continue
      if (height(i, j) - height(u, v) > STEP * MAX_DRIVABLE_RAMP_TAN || blocked(u * STEP, v * STEP)) continue
      reached[key(u, v)] = 1
      queue.push([u, v])
    }
  }
  // Every spot beneath or beside a raised piece has to be on the way back, and shallow enough to leave.
  const traps = new Map<number, HarbourTrap>()
  const discs = plan.primitives.flatMap((p): [number, number, number][] => {
    if (p.kind === 'ramp') return p.points.filter(q => q[1] >= OVER_WATER_Y).map(q => [q[0], q[2], p.halfWidth])
    if (p.kind === 'deck') return p.y < OVER_WATER_Y ? [] : [[p.x, p.z, p.radius]]
    if (p.kind !== 'skybridge') return []
    return [0, 0.25, 0.5, 0.75, 1].map(t => [
      p.from[0] + (p.to[0] - p.from[0]) * t, p.from[2] + (p.to[2] - p.from[2]) * t, p.halfWidth])
  })
  for (const [x, z, radius] of discs) {
    const r = Math.ceil((radius + FALL) / STEP)
    const ci = Math.round(x / STEP), cj = Math.round(z / STEP)
    for (let i = ci - r; i <= ci + r; i++) {
      for (let j = cj - r; j <= cj + r; j++) {
        const away = Math.hypot(i * STEP - x, j * STEP - z)
        if (away > radius + FALL) continue
        const depth = seaY - ground(i * STEP, j * STEP)
        const deep = depth > HARBOUR_MAX_DEPTH
        if (!deep && (reached[key(i, j)] || blocked(i * STEP, j * STEP))) continue
        const fromEdge = Math.max(0, away - radius)
        const known = traps.get(key(i, j))
        if (known && known.fromEdge <= fromEdge) continue
        const slope = Math.max(...around.map(([di, dj]) =>
          Math.abs(i + di) > n || Math.abs(j + dj) > n ? 0 : Math.abs(height(i + di, j + dj) - height(i, j)) / STEP))
        traps.set(key(i, j), { x: i * STEP, z: j * STEP, why: deep ? 'too deep' : 'no way back', depth, slope, fromEdge })
        if (!all) return [...traps.values()]
      }
    }
  }
  return [...traps.values()]
}

/** True when nothing beside the crescent can trap a vehicle. */
export function harbourReachesCourt(
  plan: SpaceBasePlan, ground: Ground, seaY: number, blocked?: (x: number, z: number) => boolean,
): boolean {
  return harbourTraps(plan, ground, seaY, blocked).length === 0
}

/** Diagnosis only: set `harbourAudit.current` and the next lagoon search checks every candidate. */
export interface HarbourAudit {
  /** Poses refused, by size and then by reason; `fits` counts the ones that pass everything. */
  readonly counts: Record<string, Record<string, number>>
  /** For each size, the pose with the fewest traps that passed every other check. */
  readonly closest: Record<string, { x: number; z: number; yaw: number; traps: HarbourTrap[] }>
}
export const harbourAudit: { current: HarbourAudit | null } = { current: null }

/** Best-scored poses checked in full at each size. */
const FULL_CHECKS = 240
const STRIDE = 61

/**
 * Find a beach: dry sand for the court, both ramp toes and their lanes, with shallow water under
 * the crescent. A world without one still gets its harbour, on the best open ground: the second
 * pass drops the demand for water and keeps every other rule. `free` is ground no road, liquid, arrival pad or structure
 * has claimed, wet or dry. Only sites that `reachable` accepts, and whose landing still `joins` the rest of the world
 * once the ground is graded, are taken.
 */
export function fitHarbourSite(...asked: Parameters<typeof fitHarbourSiteSteps>) { return drain(fitHarbourSiteSteps(...asked)) }

/** The same a row of beach or a pose at a time (TerrainPass.steps). */
export function* fitHarbourSiteSteps(
  sampler: HeightSampler, seed: number, sea: number, free: (x: number, z: number) => boolean,
  reachable: (x: number, z: number) => boolean = () => true,
  joins: (placed: NonNullable<ReturnType<typeof planDistrictSite>>) => boolean = () => true,
  opens?: Opens,
  /** Told at every row of beach and every pose checked in full, for the same reason as in `fitFeaturedSite` (#1119). */
  working?: () => void,
) {
  const { size } = sampler.data
  const limit = size / 2 - 60
  const dry = (x: number, z: number) => free(x, z) && sampler.heightAt(x, z) > sea + 1
  // Every size over water comes before any on dry ground.
  const passes = [0.6, 0].flatMap(minWet => HARBOUR_SCALES.map(scale => ({ minWet, scale })))
  const audit = harbourAudit.current
  let chosen: { core: SpaceBasePlan; placed: NonNullable<ReturnType<typeof planDistrictSite>>; yaw: number } | null = null
  for (const { minWet, scale } of passes) {
    if (chosen && !minWet) break
    const refuse = (why: string) => {
      if (!audit || !minWet) return
      const counts = audit.counts[scale] ??= {}
      counts[why] = (counts[why] ?? 0) + 1
    }
    const core = buildTropicHarbour(seed, scale)
    const roads = core.primitives.filter(p => p.kind === 'ramp')
    const toes = roads.map(p => p.points[0])
    const raised = roads.flatMap(p => p.points.filter(q => q[1] > 7))
    // Domes stand inside their decks, and the court is held dry below.
    const over: SpaceBasePlan = { ...core, primitives: core.primitives.filter(p =>
      p.kind !== 'dome' && p.kind !== 'plinth') }
    // What the crescent stands over is the same at every pose. Asked a stride apart, a bad pose fails in a few points.
    const footprint: [number, number, number][] = []
    districtFootprintClear(over, 0, (u, v, deckY = 0) => { footprint.push([u, v, deckY]); return true })
    const asked = Array.from({ length: STRIDE }, (_, i) => footprint.filter((_, j) => j % STRIDE === i)).flat()
    const sites: { x: number; z: number; yaw: number; score: number }[] = []
    for (let x = -limit; x <= limit; x += 16) {
      yield
      working?.()
      for (let z = -limit; z <= limit; z += 16) {
        const h = sampler.heightAt(x, z) - sea
        if (h < 1.2 || h > (minWet ? 9 : 60) || !free(x, z) || !reachable(x, z)) continue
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
          if (score > 100) { refuse('ramp toes wet or on uneven sand'); continue }
          let wet = 0
          for (const [u, , v] of raised) {
            const bed = height(u, v)
            if (bed < -0.5) wet++
            if (bed < -HARBOUR_MAX_DEPTH || bed > h + 4) score += 100
          }
          // On a real beach most of the crescent stands in water.
          if (score > 100) { refuse('bed under the road too deep or too high'); continue }
          if (wet < raised.length * minWet) { refuse('too little water under the road'); continue }
          sites.push({ x, z, yaw, score: score - 20 * wet / raised.length })
        }
      }
    }
    sites.sort((a, b) => a.score - b.score)
    for (const { x, z, yaw } of audit ? sites : sites.slice(0, FULL_CHECKS)) {
      yield
      working?.()
      const c = Math.cos(yaw), s = Math.sin(yaw)
      const world = (u: number, v: number): [number, number] => [x + u * c + v * s, z - u * s + v * c]
      // Level the court just proud of the beach, whatever small dune the sample stood on.
      const y = Math.max(sea + 2.2, Math.min(minWet ? sea + 6 : Infinity, sampler.heightAt(x, z)))
      const standing = asked.every(([u, v, deckY]) => {
        const [px, pz] = world(u, v)
        // The bed first: what has claimed the ground costs far more to ask.
        const bed = sampler.heightAt(px, pz) - sea
        return (bed > 1 || deckY > OVER_WATER_Y && bed > -HARBOUR_MAX_DEPTH) && free(px, pz)
      })
      if (!standing) { refuse('a deck, bridge or lane over deep, low or claimed ground'); continue }
      const before = audit && { ...gradeRefusals }
      const placed = planDistrictSite(sampler, core, base => base, x, z, y, yaw, HARBOUR_PAD_RADIUS, dry, reachable, opens)
      if (!placed?.grade.lanes.length) {
        const why = before && Object.keys(gradeRefusals).find(k => gradeRefusals[k] !== before[k])
        refuse(`grading: ${why ?? 'shoulder, landing or road meets the ground'}`)
        continue
      }
      const graded = sampleSiteGrade(sampler, placed.grade)
      const traps = harbourTraps(core, (u, v) => graded(...world(u, v)), sea, undefined, !!audit)
      if (audit && minWet) {
        const best = audit.closest[scale]
        if (!best || traps.length < best.traps.length) audit.closest[scale] = { x, z, yaw, traps }
      }
      if (traps.length) {
        refuse(traps.some(t => t.why === 'too deep') ? 'way back: too deep beside the road' : 'way back: a slope too steep to climb')
        continue
      }
      // Asked last: it copies the whole ground and floods it, where every check above looks only near the crescent.
      if (!joins(placed)) { refuse('its own banks close the only way to it'); continue }
      refuse('fits')
      chosen ??= { core, placed, yaw }
      if (!audit) return chosen
    }
  }
  return chosen
}
