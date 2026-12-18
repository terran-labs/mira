import { alpineAscentActive, ALPINE_VALLEY_START } from './alpineValley'
import { nearCavern } from './caves/cavernLayout'
import type { TerrainData } from './generate'
import { lavaSurfaceAt, type LavaPool } from './lava'
import { smoothstep } from './noise'
import { distanceToPolylineCapped } from './raster'
import { MAX_GRADE, PAD_SURFACE_RADIUS, ROAD_FLAT_HALF, ROAD_SHOULDER, ROAD_WIDTH } from './roadConstants'
import type { Road, RoadPoint } from './roads'
import { HeightSampler } from './sampler'

type Point = Pick<RoadPoint, 'x' | 'z'>
type Edit = { index: number; before: number; height: number; distance: number; adjustable: boolean }
type VertexWeight = { index: number; weight: number }
type Profile = { entryEase: number; exitEase: number; joinTangent: number }

const PROFILES: readonly Profile[] = [
  { entryEase: 4, exitEase: 22, joinTangent: 0.50 },
  { entryEase: 4, exitEase: 4, joinTangent: 0.32 },
  { entryEase: 8, exitEase: 8, joinTangent: 0.32 },
]

const VERGE = ROAD_FLAT_HALF + ROAD_SHOULDER
const LAKE_APRON = 14
const MAX_EARTHWORK = 8
const MAX_GRID_CORRECTION = 0.75
const GRID_SWEEPS = 16
const distance = (a: Point, b: Point) => Math.hypot(a.x - b.x, a.z - b.z)

function connector(start: RoadPoint, end: RoadPoint, next: RoadPoint, direction: number, profile: Profile): RoadPoint[] {
  const run = distance(start, end)
  const tangent = distance(end, next)
  const a = { x: start.x + Math.sin(direction) * run * 0.36, z: start.z - Math.cos(direction) * run * 0.36 }
  const joinRun = run * profile.joinTangent
  const b = { x: end.x - (next.x - end.x) / tangent * joinRun, z: end.z - (next.z - end.z) / tangent * joinRun }
  const n = Math.ceil(run / 1.5)
  const points: RoadPoint[] = [start]
  const stations = [0]
  for (let i = 1; i <= n; i++) {
    const t = i / n, s = 1 - t
    const p = {
      x: start.x * s ** 3 + 3 * a.x * t * s * s + 3 * b.x * t * t * s + end.x * t ** 3,
      z: start.z * s ** 3 + 3 * a.z * t * s * s + 3 * b.z * t * t * s + end.z * t ** 3,
      y: start.y,
    }
    stations.push(stations[i - 1] + distance(points[i - 1], p))
    points.push(p)
  }

  const padExit = points.findIndex(point => distance(start, point) >= PAD_SURFACE_RADIUS)
  if (padExit < 0) return []
  const inside = distance(start, points[padExit - 1])
  const outside = distance(start, points[padExit])
  const padStation = stations[padExit - 1] + (stations[padExit] - stations[padExit - 1])
    * (PAD_SURFACE_RADIUS - inside) / (outside - inside)
  const length = stations[n] - padStation
  const rise = end.y - start.y
  const entryEase = profile.entryEase
  // Use as much of the long runout as fits below the design grade. A longer
  // runout puts more of the descent above the low bench and reduces fill there.
  const exitEase = Math.min(profile.exitEase, 2 * (length - Math.abs(rise) / MAX_GRADE) - entryEase)
  if (exitEase < profile.entryEase || length <= entryEase + exitEase) return []
  const activeRun = length - (entryEase + exitEase) * 0.5
  const slope = rise / activeRun
  for (let i = padExit; i <= n; i++) {
    const d = stations[i] - padStation
    const fall = d < entryEase ? d * d / (2 * entryEase)
      : d > length - exitEase ? activeRun - (length - d) ** 2 / (2 * exitEase)
        : d - entryEase * 0.5
    points[i].y = start.y + fall * slope
  }
  return points
}

function dry(data: TerrainData, x: number, z: number, y: number): boolean {
  return y > 1 && !Number.isFinite(lavaSurfaceAt(data.lava, x, z, -Infinity))
}

function protectedGround(data: TerrainData, x: number, z: number): boolean {
  const near = (p: Point, radius: number) => Math.hypot(p.x - x, p.z - z) < radius
  return nearCavern(data, x, z, 5)
    || !!data.caves?.some(c => near(c, c.clearRadius + 5))
    || data.layout.spawns.some(p => near(p, 22))
    || !!data.monument && near(data.monument, data.monument.radius + 6)
    || !!data.arches?.some(a => near(a, a.halfSpan + 2 * a.pierRadius))
    || !!data.architectures?.some(a => near(a, a.radius * a.scale))
    || !!data.spaceBases?.some(p => near(p, Math.max(p.footprintRadius, p.gradeRadius ?? 0)))
}

/** The standard flat strip and feathered road shoulder, sampled only around this late road.
 * The early flattenRoads pass assumes an empty distance raster and would regrade existing roads. */
function grade(data: TerrainData, points: RoadPoint[], lake: LavaPool): Edit[] | undefined {
  const { size, cell, resolution, roadDist, heights } = data
  const half = size * 0.5
  const col = (x: number) => (x + half) / cell
  const minX = Math.floor(col(Math.min(...points.map(p => p.x)) - VERGE))
  const maxX = Math.ceil(col(Math.max(...points.map(p => p.x)) + VERGE))
  const minZ = Math.floor(col(Math.min(...points.map(p => p.z)) - VERGE))
  const maxZ = Math.ceil(col(Math.max(...points.map(p => p.z)) + VERGE))
  if (minX < 0 || minZ < 0 || maxX >= resolution || maxZ >= resolution) return undefined
  const edits: Edit[] = []
  for (let row = minZ; row <= maxZ; row++) for (let column = minX; column <= maxX; column++) {
    const x = column * cell - half, z = row * cell - half
    const index = row * resolution + column
    const before = heights[index]
    let best = VERGE * VERGE, target = before
    for (let i = 1; i < points.length; i++) {
      const a = points[i - 1], b = points[i]
      const dx = b.x - a.x, dz = b.z - a.z
      const t = Math.max(0, Math.min(1, ((x - a.x) * dx + (z - a.z) * dz) / (dx * dx + dz * dz)))
      const distance2 = (x - a.x - dx * t) ** 2 + (z - a.z - dz * t) ** 2
      if (distance2 >= best) continue
      best = distance2
      target = a.y + (b.y - a.y) * t
    }
    if (best >= VERGE * VERGE) continue
    const d = Math.sqrt(best)
    if (Math.hypot(x - lake.x, z - lake.z) < lake.radius + LAKE_APRON || !dry(data, x, z, before) || protectedGround(data, x, z)) {
      if (d < ROAD_FLAT_HALF) return undefined
      continue
    }
    // Keep every stock tyre-bed sample fixed. Inside the new flat strip, let the
    // connector take over across one collider-cell diagonal. Blending the full
    // old shoulder here would carry its crossfall through the new driving line.
    const stripWeight = smoothstep(VERGE, ROAD_FLAT_HALF, d)
    const shoulderBlend = Math.min(ROAD_SHOULDER, Math.SQRT2 * cell)
    const oldBlendEnd = VERGE - (ROAD_SHOULDER - shoulderBlend) * stripWeight
    const oldWeight = smoothstep(ROAD_FLAT_HALF, oldBlendEnd, roadDist[index])
    const onPad = Math.hypot(x - points[0].x, z - points[0].z) <= PAD_SURFACE_RADIUS
    const weight = onPad ? 0 : stripWeight * oldWeight
    const height = before + weight * (target - before)
    if (Math.abs(height - before) > MAX_EARTHWORK) return undefined
    const adjustable = !onPad && oldWeight > 0 && d <= ROAD_FLAT_HALF
    edits.push({ index, before, height, distance: Math.min(d, roadDist[index]), adjustable })
  }
  return edits
}

function sightScore(sampler: HeightSampler, points: readonly RoadPoint[], lake: LavaPool): number {
  let best = 0, travelled = 0, openRun = 0
  for (let i = 0; i < points.length - 1 && travelled <= 42; i++) {
    const p = points[i], next = points[i + 1]
    const span = distance(p, next)
    const fx = (next.x - p.x) / span, fz = (next.z - p.z) / span
    travelled += span
    // Use the stock Buggy chase envelope from the arrival capture. Never re-aim the camera.
    const eye = { x: p.x - fx * 9, z: p.z - fz * 9, y: sampler.heightAt(p.x, p.z) + 2.2 }
    let visible = 0
    for (const offset of [0, -0.4, 0.4]) {
      const x = lake.x + fz * lake.radius * offset, z = lake.z - fx * lake.radius * offset
      if (sampler.heightAt(x, z) >= lake.surface) continue
      const dx = x - eye.x, dz = z - eye.z, run = Math.hypot(dx, dz)
      if (fx * dx + fz * dz < run * 0.88) continue
      const count = Math.ceil(run / (sampler.data.cell * 0.5))
      let open = true
      for (let k = 0; k < count; k++) {
        const t = k / count
        if (sampler.heightAt(eye.x + dx * t, eye.z + dz * t) + 0.15 < eye.y + (lake.surface - eye.y) * t) continue
        open = false
        break
      }
      if (open) visible++
    }
    openRun = visible >= 2 ? openRun + span : 0
    if (openRun >= 6) best = Math.max(best, visible)
  }
  return best
}

/** Same triangle diagonal and interpolation weights as HeightSampler.heightAt. */
function gridWeights(data: TerrainData, x: number, z: number): VertexWeight[] {
  const gx = (x + data.size * 0.5) / data.cell, gz = (z + data.size * 0.5) / data.cell
  const col = Math.min(data.resolution - 2, Math.floor(gx))
  const row = Math.min(data.resolution - 2, Math.floor(gz))
  const fx = gx - col, fz = gz - row
  const a = row * data.resolution + col, b = a + 1
  const c = a + data.resolution, d = c + 1
  return fx + fz <= 1
    ? [{ index: a, weight: 1 - fx - fz }, { index: b, weight: fx }, { index: c, weight: fz }]
    : [{ index: d, weight: fx + fz - 1 }, { index: c, weight: 1 - fx }, { index: b, weight: 1 - fz }]
}

/** Project the same sampled slopes the collider gate sees onto the free native-grid
 * vertices. Shared vertices contribute only their difference between the two samples.
 * Work in both directions so correcting a steep patch accounts for its neighbours. */
function correctColliderGrades(sampler: HeightSampler, points: readonly RoadPoint[], edits: readonly Edit[]): void {
  const { data } = sampler
  const base = new Map(edits.filter(edit => edit.adjustable).map(edit => [edit.index, edit]))
  const constraints: { from: Point; to: Point; limit: number; terms: VertexWeight[]; norm: number }[] = []
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1], b = points[i], run = distance(a, b)
    const steps = Math.ceil(run)
    let from: Point = a
    let previous = gridWeights(data, a.x, a.z)
    for (let step = 1; step <= steps; step++) {
      const t = step / steps
      const to = { x: a.x + (b.x - a.x) * t, z: a.z + (b.z - a.z) * t }
      const current = gridWeights(data, to.x, to.z)
      const weights = new Map<number, number>()
      for (const v of previous) if (base.has(v.index)) weights.set(v.index, -v.weight)
      for (const v of current) if (base.has(v.index)) weights.set(v.index, (weights.get(v.index) ?? 0) + v.weight)
      const terms = Array.from(weights, ([index, weight]) => ({ index, weight }))
      const norm = terms.reduce((sum, v) => sum + v.weight ** 2, 0)
      if (norm > 1e-8) constraints.push({ from, to, limit: (MAX_GRADE - 0.005) * run / steps, terms, norm })
      from = to
      previous = current
    }
  }

  for (let sweep = 0; sweep < GRID_SWEEPS; sweep++) {
    let changed = false
    for (let i = 0; i < constraints.length; i++) {
      const { from, to, limit, terms, norm } = constraints[sweep % 2 ? constraints.length - 1 - i : i]
      const rise = sampler.heightAt(to.x, to.z) - sampler.heightAt(from.x, from.z)
      const excess = rise - Math.max(-limit, Math.min(limit, rise))
      if (Math.abs(excess) < 1e-5) continue
      for (const { index, weight } of terms) {
        const edit = base.get(index)!
        const low = Math.max(1.01, edit.before - MAX_EARTHWORK, edit.height - MAX_GRID_CORRECTION)
        const high = Math.min(edit.before + MAX_EARTHWORK, edit.height + MAX_GRID_CORRECTION)
        const previous = data.heights[index]
        data.heights[index] = Math.max(low, Math.min(high, previous - excess * weight / norm))
        changed ||= data.heights[index] !== previous
      }
    }
    if (!changed) break
  }
}

function colliderGrade(sampler: HeightSampler, points: readonly RoadPoint[]): boolean {
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1], b = points[i]
    const run = distance(a, b)
    const steps = Math.ceil(run)
    let y = sampler.heightAt(a.x, a.z)
    for (let step = 1; step <= steps; step++) {
      const t = step / steps
      const x = a.x + (b.x - a.x) * t, z = a.z + (b.z - a.z) * t
      const next = sampler.heightAt(x, z)
      if (Math.abs(next - y) > (MAX_GRADE + 0.001) * run / steps || !dry(sampler.data, x, z, next)) return false
      y = next
    }
  }
  return true
}

/** Keep the physical lake and stock roads. Commit a valid lake-facing prefix only
 * after grading the real collider and checking a view from the stock chase envelope. */
export function alpineLakesideApproach(data: TerrainData, stock: readonly RoadPoint[], lake: LavaPool | null): RoadPoint[] | undefined {
  if (!alpineAscentActive(data) || data.settings.dry > 0 || !lake || stock.length < 3 || distance(stock[0], ALPINE_VALLEY_START) > 0.01) return undefined
  const sampler = new HeightSampler(data)
  const start = { ...ALPINE_VALLEY_START, y: sampler.heightAt(ALPINE_VALLEY_START.x, ALPINE_VALLEY_START.z) }
  const heading = Math.atan2(lake.x - start.x, start.z - lake.z)
  let station = 0
  let best: { points: RoadPoint[]; edits: Edit[]; index: number; score: number } | undefined
  for (let index = 1; index < stock.length - 1; index++) {
    station += distance(stock[index - 1], stock[index])
    if (station > 185) break
    if (station < 100 || distance(stock[index], stock[index + 1]) < 1) continue
    const end = { ...stock[index], y: sampler.heightAt(stock[index].x, stock[index].z) }
    for (const offset of [-0.30, -0.44, -0.16, 0]) for (const profile of PROFILES) {
      const points = connector(start, end, stock[index + 1], heading + offset, profile)
      if (!points.length || distanceToPolylineCapped(points, false, lake.x, lake.z, lake.radius + LAKE_APRON + VERGE) < Infinity) continue
      const edits = grade(data, points, lake)
      if (!edits) continue
      let visible = 0
      try {
        for (const edit of edits) data.heights[edit.index] = edit.height
        const track = [...points, stock[index + 1]]
        let valid = colliderGrade(sampler, track)
        if (!valid) {
          correctColliderGrades(sampler, track, edits)
          valid = colliderGrade(sampler, track)
        }
        if (valid) {
          visible = sightScore(sampler, points, lake)
          if (visible >= 2) for (const edit of edits) edit.height = data.heights[edit.index]
        }
      } finally {
        for (const edit of edits) data.heights[edit.index] = edit.before
      }
      if (visible < 2) continue
      const earthwork = edits.reduce((sum, edit) => sum + Math.abs(edit.height - edit.before), 0)
      const score = visible * 10 - earthwork * 0.005 - distance(start, end) * 0.03
      if (!best || score > best.score) best = { points, edits, index, score }
    }
  }
  if (!best) return undefined
  for (const edit of best.edits) {
    data.heights[edit.index] = edit.height
    data.roadDist[edit.index] = edit.distance
  }
  const points = best.points.map(p => ({ ...p, y: sampler.heightAt(p.x, p.z) }))
  const road: Road = { kind: 'plain', closed: false, width: ROAD_WIDTH, points, fords: [] }
  data.roads.push(road)
  return [...points, ...stock.slice(best.index + 1)]
}
