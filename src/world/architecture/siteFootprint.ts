import type { HeightSampler } from '../terrain/sampler'
import { MAX_DRIVABLE_RAMP_TAN, type ArchPrimitive, type AvenueSpec, type SpaceBasePlan } from './grammar'
import { gradeFitsFeatures, planSiteGrade, sampleSiteGrade, withLanding, type SiteGrade } from './siteGrading'

import { ribbonEdges, skybridgeCenterline } from './roadRibbon'
import { resolveRoads, type ResolvedRoad } from './roadLanding'
import { anchorRampPointsToTerrain } from './rampGrounding'

export type ExpandSpaceBase = (core: SpaceBasePlan, ground: (x: number, z: number) => number) => SpaceBasePlan | null

type Point = readonly [number, number, number]

/** Sample the occupied surfaces, in plan coordinates, without reserving the empty land between them. */
export function districtFootprintClear(
  plan: SpaceBasePlan, first: number,
  clear: (x: number, z: number, deckY?: number, entry?: boolean) => boolean,
  roadsOnly = false,
): boolean {
  const disk = (x: number, z: number, radius: number, y?: number): boolean => {
    if (!clear(x, z, y)) return false
    for (let r = Math.min(4, radius); r <= radius && r > 0; r = Math.min(radius, r + 4)) {
      const steps = Math.max(8, Math.ceil(Math.PI * 2 * r / 4))
      for (let i = 0; i < steps; i++) {
        const angle = i * 2 * Math.PI / steps
        if (!clear(x + r * Math.cos(angle), z + r * Math.sin(angle), y)) return false
      }
      if (r === radius) break
    }
    return true
  }
  const roads = roadsOnly ? resolveRoads(plan.primitives, 1) : undefined
  const ribbon = (authored: readonly Point[], halfWidth: number, closed: boolean, entry = false, road?: ResolvedRoad): boolean => {
    const points = road?.points ?? authored
    const { left, right } = road?.edges ?? ribbonEdges(points, halfWidth + 0.3, closed)
    const lerp = (a: Point, b: Point, t: number): Point =>
      [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t]
    for (let i = 0; i < points.length - (closed ? 0 : 1); i++) {
      const j = (i + 1) % points.length
      const a = points[i], b = points[j]
      const length = Math.hypot(b[0] - a[0], b[2] - a[2])
      if (length < 1e-4) continue
      const steps = Math.ceil(length / 1.5)
      if (road) {
        for (const [p, q, r] of road.sections[i]) {
          for (let k = 0; k <= steps; k++) {
            const t = k / steps
            const l = lerp(p, r, t), rowEnd = lerp(q, r, t)
            for (const across of [0, 0.25, 0.5, 0.75, 1]) {
              const [x, y, z] = lerp(l, rowEnd, across)
              if (!clear(x, z, y, entry)) return false
            }
          }
        }
        continue
      }
      for (let k = 0; k <= steps; k++) {
        const t = k / steps
        // The diagonal is where the two rendered triangles meet. Include it because the ribbon
        // surface can bend there when the inside edge holds its previous point.
        const l = lerp(left[i], left[j], t), r = lerp(right[i], right[j], t)
        const diagonal = lerp(left[i], right[j], t)
        for (const p of [l, lerp(l, diagonal, 0.5), diagonal, lerp(diagonal, r, 0.5), r]) {
          if (!clear(p[0], p[2], p[1], entry)) return false
        }
      }
    }
    return true
  }
  const primitiveClear = (p: ArchPrimitive, index: number): boolean => {
    if (roadsOnly && p.kind !== 'ramp' && p.kind !== 'overpass' && p.kind !== 'skybridge') return true
    const road = roads?.get(first + index)
    switch (p.kind) {
      case 'ramp': return ribbon(p.points, p.halfWidth, false, p.groundEntry || p.terrainSeated || (!p.openTip && (p.points[0]?.[1] ?? Infinity) <= 1.5), road)
      case 'avenue': return ribbon(p.points, p.halfWidth, false)
      case 'overpass': return ribbon(p.points, p.halfWidth, p.closed ?? false, false, road)
      case 'skybridge': return ribbon(skybridgeCenterline(p.from, p.to, p.halfWidth), p.halfWidth, false, false, road)
      case 'deck': return disk(p.x, p.z, p.radius, p.y)
      case 'dome':
      case 'onion-dome':
      case 'girih-rosette':
      case 'oasis-pool': return disk(p.x, p.z, p.radius)
      case 'minaret':
      case 'spire': return disk(p.x, p.z, p.baseRadius * 1.5)
      case 'shard': return disk(p.x, p.z, p.width * 0.5)
      case 'plinth': return disk(p.x, p.z, p.topRadius)
      case 'sail': return disk(p.x, p.z, p.mastRadius * 2, p.y + p.foot)
      case 'room': return disk(p.x, p.z, Math.hypot(p.length * 0.5, p.halfWidth + p.wallThickness))
      case 'arch': return disk(p.x, p.z, p.halfSpan + p.thickness + Math.abs(p.sweep))
      case 'ogee-arch': return disk(p.x, p.z, p.halfSpan + p.frameWidth + p.depth * 0.5)
    }
  }
  // District plans append primitives to the core, whose ground has already been assessed.
  return plan.primitives.slice(first).every(primitiveClear)
}

/** Check the terrain beneath the paving at wheel tracks, including across each section. */
function avenueFitsTerrain(avenue: AvenueSpec, height: (x: number, z: number) => number): boolean {
  const { left, right } = ribbonEdges(avenue.points, avenue.halfWidth, false)
  let previous: Point[] = []
  for (let i = 0; i < avenue.points.length; i++) {
    const a = left[i], b = right[i]
    const row = [0, 0.25, 0.5, 0.75, 1].map((t): Point => {
      const x = a[0] + (b[0] - a[0]) * t, z = a[2] + (b[2] - a[2]) * t
      return [x, height(x, z), z]
    })
    const slopeFits = (p: Point, q: Point) =>
      Math.abs(p[1] - q[1]) <= MAX_DRIVABLE_RAMP_TAN * Math.hypot(p[0] - q[0], p[2] - q[2]) + 0.08
    for (let j = 0; j < row.length; j++) {
      if (j && !slopeFits(row[j - 1], row[j])) return false
      if (i && !slopeFits(previous[j], row[j])) return false
    }
    previous = row
  }
  return true
}

/** Fit one candidate on its actual terrain. The caller may try another pose without mutating the heightfield. */
export function planDistrictSite(
  sampler: HeightSampler, core: SpaceBasePlan, expand: ExpandSpaceBase,
  cx: number, cz: number, targetY: number, yaw: number, plinthRadius: number,
  groundFree: (x: number, z: number) => boolean = () => true,
  fitLanding = false,
): { plan: SpaceBasePlan; grade: SiteGrade } | null {
  const c = Math.cos(yaw), sn = Math.sin(yaw)
  const toWorld = (x: number, z: number): [number, number] => [cx + x * c + z * sn, cz - x * sn + z * c]
  const plan = expand(core, (x, z) => sampler.heightAt(...toWorld(x, z)) - targetY)
  if (!plan) return null
  if (!districtFootprintClear(plan, core.primitives.length, (x, z) => groundFree(...toWorld(x, z)))) return null
  const site = planSiteGrade(sampler, plan, cx, cz, targetY, yaw, plinthRadius, groundFree)
  if (!site || !gradeFitsFeatures(site, groundFree)) return null
  const grade = fitLanding ? withLanding(sampler, site, groundFree) : site
  if (!grade) return null
  const gradeHeight = sampleSiteGrade(sampler, grade)
  const localGrade = (x: number, z: number): number => gradeHeight(...toWorld(x, z)) - targetY
  if (plan.primitives.some(p => p.kind === 'avenue' && !avenueFitsTerrain(p, localGrade))) return null
  const anchored = {
    ...plan,
    primitives: plan.primitives.map(p => {
      if (p.kind !== 'ramp' || p.terrainSeated) return p
      const groundEntry = p.groundEntry || (!p.openTip && (p.points[0]?.[1] ?? Infinity) <= 1.5)
      return { ...p, groundEntry, points: anchorRampPointsToTerrain(p.points, p.halfWidth, localGrade, groundEntry) }
    }),
  }
  const roadClear = districtFootprintClear(anchored, 0, (x, z, y, entry) => {
    if (y === undefined) return true
    // The anchored toe deliberately starts just inside the terrain. All grades above it still
    // have to clear the actual heightfield, including each inherited ramp.
    return localGrade(x, z) <= y + (entry ? 0.35 : 0.08)
  }, true)
  return roadClear ? { plan, grade } : null
}
