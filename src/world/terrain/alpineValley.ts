import type { TerrainData } from './generate'
import { smoothstep } from './noise'
import type { Road, RoadPoint } from './roads'
import { HeightSampler } from './sampler'
import { KIND_ALPINE } from './settings'

export const ALPINE_VALLEY_SEED = 373048
export const ALPINE_VALLEY_START = { x: 186, z: 92.8 }

/** Any opted-in Alpine landscape can use the rock, snow and forest treatment. */
export function alpineLandscapeEnabled(data: Pick<TerrainData, 'settings'>): boolean {
  return data.settings.kind === KIND_ALPINE && data.settings.alpineAscent === 1
}

/** Pre-Sierra saved Alpine worlds (relief < 3, revision < 2) must regenerate bit-identical ground
 * so parked vehicles in legacy saved rooms never reload buried in rock (alpine-saved-versions.test.ts). */
export function isLegacyAlpineSave(data: Pick<TerrainData, 'settings'>): boolean {
  return alpineLandscapeEnabled(data)
    && (data.settings.alpineRelief ?? 0) < 3
    && (data.settings.alpineRevision ?? 0) < 2
}

/** Only the surveyed valley has the matching roads and arrival coordinates. */
export function alpineAscentActive(data: Pick<TerrainData, 'seed' | 'settings'>): boolean {
  return (data.settings.alpineRelief ?? 0) < 3 && data.seed === ALPINE_VALLEY_SEED && alpineLandscapeEnabled(data)
}

export function alpineValleyActive(data: Pick<TerrainData, 'seed' | 'settings'>): boolean {
  if ((data.settings.alpineRelief ?? 0) >= 3) return false
  return alpineAscentActive(data)
    || (data.seed === ALPINE_VALLEY_SEED && data.settings.kind === KIND_ALPINE && data.settings.alpineValleyPilot === 1)
}

/** Mostly open turf on the floor, breaking into shorter uphill mats and exposed scree. */
export function alpineValleyCover(x: number, y: number, z: number, flowers: boolean): number {
  const basin = smoothstep(220, 90, Math.hypot(x - 177, z - 58))
  const meadow = basin * smoothstep(76, 35, y)
  const scree = smoothstep(72, 168, y)
  return flowers ? (0.52 + meadow * 0.48) * (1 - 0.72 * scree) : 1 - 0.55 * scree
}

function nearest(points: readonly RoadPoint[], x: number, z: number): number {
  let result = 0, best = Infinity
  for (let i = 0; i < points.length; i++) {
    const p = points[i], d = (p.x - x) ** 2 + (p.z - z) ** 2
    if (d < best) { result = i; best = d }
  }
  return result
}

function distance(a: Pick<RoadPoint, 'x' | 'z'>, b: Pick<RoadPoint, 'x' | 'z'>): number {
  return Math.hypot(a.x - b.x, a.z - b.z)
}

function segment(road: Road, from: number, to: number): RoadPoint[] {
  return from <= to ? road.points.slice(from, to + 1) : road.points.slice(to, from + 1).reverse()
}

/**
 * The pilot follows the existing graded valley approach, foot road and granite switchbacks.
 * Keep the road meshes, heightfield and the nearby spring outlet exactly where they meet today.
 */
export function alpineValleyApproach(data: TerrainData): RoadPoint[] {
  if (!alpineValleyActive(data)) return []
  const { x, z } = ALPINE_VALLEY_START
  const plains = data.roads.filter(road => road.kind === 'plain')
  const foot = plains.reduce<Road | undefined>((best, road) => !best || road.points.length > best.points.length ? road : best, undefined)
  const climb = data.roads.find(road => road.kind === 'volcano')
  const rim = data.roads.find(road => road.kind === 'rim')
  if (!foot || !climb || !rim) return []
  const start = { x, y: new HeightSampler(data).heightAt(x, z), z }
  const approach = plains.filter(road => road !== foot && road.surface !== 'causeway')
    .map(road => ({ road, first: nearest(road.points, x, z) }))
    .sort((a, b) => distance(a.road.points[a.first], start) - distance(b.road.points[b.first], start))[0]
  if (!approach || distance(approach.road.points[approach.first], start) > approach.road.width / 2) return []

  const a = approach.road
  const joins = [0, a.points.length - 1].map(end => {
    const p = a.points[end]
    const i = nearest(foot.points, p.x, p.z)
    return { end, i, gap: distance(p, foot.points[i]) }
  }).sort((one, two) => one.gap - two.gap)
  const join = joins[0]
  let climbJoin = 0, footJoin = 0, climbGap = Infinity
  // Join the lower stretch of the ascent before it starts to stack over the foot road.
  for (let i = 0; i < climb.points.length && climb.points[i].y < start.y + 20; i++) {
    const p = climb.points[i]
    const j = nearest(foot.points, p.x, p.z)
    const f = foot.points[j]
    const gap = distance(p, f)
    if (gap < climbGap && Math.abs(f.y - p.y) < 2) { climbGap = gap; climbJoin = i; footJoin = j }
  }
  if (join.gap > a.width || climbGap > climb.width) return []
  return [
    start,
    ...segment(a, approach.first, join.end),
    ...segment(foot, join.i, footJoin),
    ...climb.points.slice(climbJoin + 1),
  ]
}

export function alpineValleyRoute(data: TerrainData): RoadPoint[] {
  const approach = alpineValleyApproach(data)
  if (!approach.length) return []
  const rim = data.roads.find(road => road.kind === 'rim')
  return [...approach, ...(rim?.points.slice(1) ?? [])]
    .filter((p, i, points) => i === 0 || distance(p, points[i - 1]) > 0.5)
}

export function alpineAscentRoute(data: TerrainData, descending = false): readonly RoadPoint[] {
  const route = data.alpineAscent?.route
  if (!alpineAscentActive(data) || !route) return []
  return descending ? [...route].reverse() : route
}

export function alpineAscentBranchRoute(data: TerrainData, id: 'shoulder' | 'spine', descending = false): readonly RoadPoint[] {
  if (!alpineAscentActive(data)) return []
  const branch = data.alpineAscent?.branches.find(candidate => candidate.id === id)
  if (!branch) return []
  return descending ? [...branch.points].reverse() : branch.points
}

/** Metres along the driven route, starting at the crown for descent. Heading 0 faces -Z. */
export function sampleAlpineAscentRoute(data: TerrainData, metres: number, descending = false) {
  const ascent = data.alpineAscent
  if (!alpineAscentActive(data) || !ascent || !Number.isFinite(metres)) return null
  const { route, stations, length } = ascent
  const travelled = Math.max(0, Math.min(metres, length))
  const station = descending ? length - travelled : travelled
  let low = 0, high = stations.length - 1
  while (high - low > 1) {
    const mid = (low + high) >>> 1
    if (stations[mid] <= station) low = mid
    else high = mid
  }
  const a = route[low], b = route[high]
  const t = (station - stations[low]) / (stations[high] - stations[low])
  const dx = b.x - a.x, dz = b.z - a.z
  const x = a.x + dx * t, z = a.z + dz * t
  const sign = descending ? 1 : -1
  return {
    x, z, y: new HeightSampler(data).heightAt(x, z),
    heading: Math.atan2(sign * dx, sign * dz),
    distance: travelled, length,
  }
}
