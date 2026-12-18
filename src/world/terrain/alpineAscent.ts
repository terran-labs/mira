import { graniteBench } from './alpineGranite'
import { alpineLakesideApproach } from './alpineLakeside'
import { defaultAlpineLakeSightlines } from './alpineSightline'
import { alpineTurnout } from './alpineTurnout'
import { ALPINE_VALLEY_START, alpineAscentActive, alpineValleyApproach } from './alpineValley'
import type { TerrainData, TerrainPass } from './generate'
import { alpineIceLine, terrainSnowHeight } from './alpineIce'
import { lavaSurfaceAt, type LavaPool } from './lava'
import { smoothstep } from './noise'
import { MAX_GRADE, ROAD_FLAT_HALF, ROAD_SHOULDER, ROAD_WIDTH } from './roadConstants'
import type { Road, RoadPoint } from './roads'
import { HeightSampler } from './sampler'

export interface AlpineAscentRegion {
  crest: RoadPoint & { turnRadius: number }
  lookout: RoadPoint & { heading: number }
  lake: LavaPool | null
  frozenShore?: LavaPool | null
  road: Road
  route: RoadPoint[]
  stations: number[]
  length: number
  branches: AlpineRidgeBranch[]
  /** Metres from arrival where the final lookout line leaves the upper road. */
  lookoutStation: number
  /** Qualification on the shaped crest, before either ridge is built. */
  revealScreen?: { selectedQualified: boolean; qualifyingFinalists: number; bestQualifiedLookout: Lookout | null }
}

export interface AlpineRidgeBranch {
  id: 'shoulder' | 'spine'
  junctionStation: number
  points: RoadPoint[]
  turnaround: RoadPoint & { turnRadius: number }
  length: number
}

type Point = Pick<RoadPoint, 'x' | 'z'>
const crestRadius = 17
const shoreClearance = ROAD_FLAT_HALF + ROAD_SHOULDER + 4
const valleyStart = ALPINE_VALLEY_START
export const ALPINE_LOOKOUT_RUNOUT = 5
const distance = (a: Point, b: Point) => Math.hypot(a.x - b.x, a.z - b.z)
type Lookout = AlpineAscentRegion['lookout']
type Crest = AlpineAscentRegion['crest']
type SaveCell = (index: number) => void
type RoadJoin = {
  parent: readonly RoadPoint[]
  origin: Point
  sharedRoads?: readonly { road: Road; points: readonly RoadPoint[] }[]
  wheelCells?: ReadonlySet<number>
}

/** Final approach from the upper-road junction, in driving order. */
export function alpineLookoutLine(region: AlpineAscentRegion): readonly RoadPoint[] {
  const index = region.stations.indexOf(region.lookoutStation)
  return index < 0 ? [] : region.route.slice(index)
}

function lookoutPoint(crest: AlpineAscentRegion['crest'], destination: Point) {
  const length = Math.max(.001, distance(crest, destination))
  const dx = (destination.x - crest.x) / length, dz = (destination.z - crest.z) / length
  const reach = crest.turnRadius - 3
  return { x: crest.x + dx * reach, y: crest.y - .60, z: crest.z + dz * reach, heading: Math.atan2(-dx, -dz) }
}

export function alpineLakeSightlines(data: TerrainData, origin: RoadPoint, lake: LavaPool, heading: number) {
  const sampler = new HeightSampler(data)
  const relief = data.heights.reduce((top, height) => Math.max(top, height), 0)
  return defaultAlpineLakeSightlines({ size: data.size, cell: data.cell, relief,
    heightAt: (x, z) => sampler.heightAt(x, z) }, origin, lake, heading)
}

// Keep the authored road choice identical until a curved survey identifies a
// safe replacement. This is a legacy layout score, not the reveal check.
function scoreFlatLakeSightlines(data: TerrainData, origin: RoadPoint, lake: LavaPool, heading: number) {
  const sampler = new HeightSampler(data)
  const positions = [
    { camera: 'bumper' as const, x: origin.x, y: origin.y + 1.05, z: origin.z },
    { camera: 'driver' as const, x: origin.x, y: origin.y + 1.75, z: origin.z },
    { camera: 'chase' as const, x: origin.x + Math.sin(heading) * 7, y: origin.y + 3.4, z: origin.z + Math.cos(heading) * 7 },
  ]
  const inset = lake.radius * .40
  const targets = [[0, 0], [inset, 0], [-inset, 0], [0, inset], [0, -inset]]
  return positions.map(from => {
    let visible = 0
    for (const [ox, oz] of targets) {
      const x = lake.x + ox, z = lake.z + oz
      if (sampler.heightAt(x, z) >= lake.surface) continue
      const count = Math.max(2, Math.ceil(Math.hypot(x - from.x, z - from.z) / (data.cell * .5)))
      let unobstructed = true
      for (let i = 0; i < count; i++) {
        const t = i / count
        if (sampler.heightAt(from.x + (x - from.x) * t, from.z + (z - from.z) * t) >= from.y + (lake.surface - from.y) * t) {
          unobstructed = false
          break
        }
      }
      if (unobstructed) visible++
    }
    return { camera: from.camera, visible, total: targets.length }
  })
}

function nearest(points: readonly RoadPoint[], point: Point): number {
  let best = 0
  for (let i = 1; i < points.length; i++) {
    if (distance(points[i], point) < distance(points[best], point)) best = i
  }
  return best
}

function roadDistance(data: TerrainData, x: number, z: number): number {
  const col = Math.round((x + data.size / 2) / data.cell)
  const row = Math.round((z + data.size / 2) / data.cell)
  return data.roadDist[row * data.resolution + col] ?? Infinity
}

/** Visit only the local raster footprint. All edits remain on the game's existing collider grid. */
function editDisc(data: TerrainData, centre: Point, radius: number, edit: (x: number, z: number, i: number, r: number) => void) {
  const { size, resolution, cell } = data
  const firstX = Math.max(0, Math.ceil((centre.x - radius + size / 2) / cell))
  const lastX = Math.min(resolution - 1, Math.floor((centre.x + radius + size / 2) / cell))
  const firstZ = Math.max(0, Math.ceil((centre.z - radius + size / 2) / cell))
  const lastZ = Math.min(resolution - 1, Math.floor((centre.z + radius + size / 2) / cell))
  for (let row = firstZ; row <= lastZ; row++) for (let col = firstX; col <= lastX; col++) {
    const x = col * cell - size / 2, z = row * cell - size / 2
    const r = Math.hypot(x - centre.x, z - centre.z)
    if (r <= radius) edit(x, z, row * resolution + col, r)
  }
}

function protectedSite(data: TerrainData, x: number, z: number, clearance: number) {
  const near = (p: Point, radius: number) => Math.hypot(x - p.x, z - p.z) < radius + clearance
  return near(alpineTurnout, 68)
    || data.layout.spawns.some(p => near(p, 22))
    || (data.monument != null && near(data.monument, data.monument.radius + 10))
    || data.caves?.some(c => near({ x: c.poolX, z: c.poolZ }, c.chamberRadius + c.depthBack + 10))
    || data.caverns?.some(c => near({ x: c.centreX, z: c.centreZ }, c.clearRadius + 5))
}

function wet(data: TerrainData, x: number, z: number): boolean {
  return Number.isFinite(lavaSurfaceAt(data.lava, x, z, -Infinity))
}

function faceLake(data: TerrainData, point: Point): boolean {
  const lake = data.lava.lake
  return lake != null && distance(point, lake) < lake.radius + 20
}

function rimLegs(rim: Road, join: number): RoadPoint[][] {
  if (!rim.closed) return [rim.points.slice(join), rim.points.slice(0, join + 1).reverse()]
  return [1, -1].map(direction => Array.from({ length: Math.ceil(rim.points.length * .60) },
    (_, i) => rim.points[(join + direction * i + rim.points.length) % rim.points.length]))
}

type Reveal = { road: Road; crest: Crest; lookout: Lookout; lake: LavaPool; score: number }

/** Join the upper stock road tangentially and arrive already facing the valley.
 * The turning circle sits behind the stopping point, leaving a short lake-facing lip. */
function revealSpur(anchor: RoadPoint, prior: RoadPoint, lake: LavaPool, run: number, offset: number) {
  const span = distance(anchor, prior), reach = distance(anchor, lake)
  if (span < 1 || reach < run * 2) return
  const dx = (lake.x - anchor.x) / reach, dz = (lake.z - anchor.z) / reach
  const end = { x: anchor.x + dx * run - dz * offset, z: anchor.z + dz * run + dx * offset }
  const sight = distance(end, lake)
  const outX = (lake.x - end.x) / sight, outZ = (lake.z - end.z) / sight
  const entry = { x: anchor.x + (anchor.x - prior.x) / span * run * .27,
    z: anchor.z + (anchor.z - prior.z) / span * run * .27 }
  const exit = { x: end.x - outX * run * .34, z: end.z - outZ * run * .34 }
  const points: RoadPoint[] = []
  const count = Math.ceil((distance(anchor, entry) + distance(entry, exit) + distance(exit, end)) / 3)
  const lift = Math.min(8, run * .10)
  for (let i = 0; i <= count; i++) {
    const t = i / count, q = 1 - t
    const a = q ** 3, b = 3 * q * q * t, c = 3 * q * t * t, d = t ** 3
    const x = anchor.x * a + entry.x * b + exit.x * c + end.x * d
    const z = anchor.z * a + entry.z * b + exit.z * c + end.z * d
    const y = anchor.y + lift * smoothstep(0, .78, t) - .65 * smoothstep(.79, 1, t)
    const previous = points[points.length - 1]
    if (previous) {
      const chord = distance(previous, { x, z })
      if (chord < .25 || Math.abs(y - previous.y) > .18 * chord) return
    }
    points.push({ x, y, z })
  }
  const lookout = { ...points[points.length - 1], heading: Math.atan2(-outX, -outZ) }
  const crest = points.find(p => distance(p, lookout) < crestRadius - 3) ?? points[points.length - 2]
  return { points, lookout, crest: { ...crest, turnRadius: crestRadius } }
}

function planReveal(data: TerrainData, sampler: HeightSampler, approach: RoadPoint[], lakes: readonly LavaPool[]) {
  const rim = data.roads.find(road => road.kind === 'rim')
  if (!rim || !lakes.length || !approach.length) return
  const join = nearest(rim.points, approach[approach.length - 1])
  const leg = rimLegs(rim, join).sort((a, b) => b.length - a.length)[0]
  const stock = [...approach, ...leg.slice(1)]
  const candidates: (Reveal & { departure: number })[] = []
  for (const lake of lakes) {
    const perLake: typeof candidates = []
    for (let i = Math.max(3, stock.length - 100); i < stock.length; i += 4) {
      const anchor = { ...stock[i], y: sampler.heightAt(stock[i].x, stock[i].z) }
      if (anchor.y < data.layout.summitHeight - 25) continue
      for (const run of [48, 64, 82, 104]) for (const offset of [-38, -18, 0, 18, 38]) {
        const spur = revealSpur(anchor, stock[i - 3], lake, run, offset)
        if (!spur) continue
        const { points, crest, lookout } = spur
        let earthwork = 0
        const clear = points.every((p, j) => {
          const nearJoin = distance(anchor, p) < 32 && j < points.length * .55
          const width = distance(p, crest) < crest.turnRadius ? crestRadius : ROAD_FLAT_HALF
          if (Math.max(Math.abs(p.x), Math.abs(p.z)) + width + 16 >= data.size / 2
              || protectedSite(data, p.x, p.z, width) || (!nearJoin && faceLake(data, p)) || wet(data, p.x, p.z)
              || distance(p, lake) < lake.radius + width + 14
              || (!nearJoin && roadDistance(data, p.x, p.z) < width + ROAD_FLAT_HALF + data.cell)) return false
          const fill = p.y - sampler.heightAt(p.x, p.z)
          earthwork += Math.abs(fill) * (fill < 0 ? 3 : 1)
          return nearJoin || (fill >= -6 && fill <= 38)
        })
        if (!clear) continue
        // The cheap flat prefilter ranks earthwork and distant obstruction. It
        // cannot qualify the view. Only the curved test after shaping can do that.
        const rayLength = distance(lookout, lake)
        let blocker = 0
        for (let d = 34; d < rayLength - lake.radius; d += 8) {
          const t = d / rayLength
          blocker = Math.max(blocker, sampler.heightAt(
            lookout.x + (lake.x - lookout.x) * t, lookout.z + (lake.z - lookout.z) * t,
          ) - (lookout.y + 1.75 + (lake.surface - lookout.y - 1.75) * t))
        }
        perLake.push({ departure: i, crest, lookout, lake,
          road: { kind: 'rim', surface: 'granite', closed: false, width: ROAD_WIDTH, points, fords: [] },
          score: blocker * 7 + earthwork / points.length + (stock.length - i) * .04 })
      }
    }
    candidates.push(...perLake.sort((a, b) => a.score - b.score).slice(0, 3))
  }
  let best: { trial: typeof candidates[number]; score: number; qualified: boolean } | undefined
  let bestQualified: { lookout: Lookout; score: number } | undefined
  let qualifyingFinalists = 0
  if (!candidates.length) return
  const baseRelief = data.heights.reduce((top, y) => Math.max(top, y), 0)
  for (const trial of candidates.sort((a, b) => a.score - b.score).slice(0, 10)) {
    const saved = new Map<number, [number, number]>()
    const remember: SaveCell = i => {
      if (!saved.has(i)) saved.set(i, [data.heights[i], data.roadDist[i]])
    }
    const poolCount = data.lava.pools.length
    try {
      cutLake(data, trial.lake, remember)
      cutCrest(data, trial.road, trial.crest, trial.lookout, 'crest', undefined, remember,
        stockJoin(stock, trial.departure))
      const path = trial.road.points
      const headingAt = (i: number) => Math.atan2(path[i - 1].x - path[i].x, path[i - 1].z - path[i].z)
      const lip = { ...trial.lookout, y: sampler.heightAt(trial.lookout.x, trial.lookout.z), heading: headingAt(path.length - 1) }
      const visible = scoreFlatLakeSightlines(data, lip, trial.lake, lip.heading)
      const driver = visible.find(view => view.camera === 'driver')!.visible
      const chase = visible.find(view => view.camera === 'chase')!.visible
      let beforeIndex = path.length - 1, setback = 0
      while (beforeIndex > 1 && setback < 32) {
        setback += distance(path[beforeIndex], path[beforeIndex - 1])
        beforeIndex--
      }
      const sheltered = path[beforeIndex]
      const before = scoreFlatLakeSightlines(data, { ...sheltered, y: sampler.heightAt(sheltered.x, sheltered.z) },
        trial.lake, headingAt(beforeIndex))
      const flatRevealed = driver >= 2 && chase >= 2 && before.every(view => view.visible === 0)
      const joinGrade = sampledGrade(sampler, [...stock.slice(Math.max(0, trial.departure - 2), trial.departure), ...path.slice(0, 9)])
      const score = (flatRevealed ? 100 : 0) + 8 * Math.min(driver, chase) + driver + chase
        - before.reduce((sum, view) => sum + view.visible, 0) * 2 - trial.score * .05 - 28 * joinGrade
      // Only cells touched by this trial can exceed the native relief bound.
      let relief = baseRelief
      for (const index of saved.keys()) relief = Math.max(relief, data.heights[index])
      const terrain = { size: data.size, cell: data.cell, relief, heightAt: (x: number, z: number) => sampler.heightAt(x, z) }
      const curved = defaultAlpineLakeSightlines(terrain, lip, trial.lake, lip.heading)
      const curvedDriver = curved.find(view => view.camera === 'driver')!.visible
      const curvedChase = curved.find(view => view.camera === 'chase')!.visible
      let qualified = false
      if (curvedDriver >= 2 && curvedChase >= 2 && joinGrade <= MAX_GRADE * 1.5 && setback >= 32) {
        const next = path[beforeIndex + 1], span = distance(sheltered, next)
        const t = (setback - 32) / span
        const x = sheltered.x + (next.x - sheltered.x) * t, z = sheltered.z + (next.z - sheltered.z) * t
        const hidden = defaultAlpineLakeSightlines(terrain, { x, z, y: sampler.heightAt(x, z) }, trial.lake,
          headingAt(beforeIndex + 1)).every(view => view.visible === 0)
        qualified = hidden && sampledGrade(sampler, path) <= MAX_GRADE * 1.5
          && path.every(p => !wet(data, p.x, p.z)) && hasDryStop(data, sampler, trial.crest, lip)
      }
      if (qualified) {
        qualifyingFinalists++
        const curvedScore = 8 * Math.min(curvedDriver, curvedChase) + curvedDriver + curvedChase - 28 * joinGrade
        if (!bestQualified || curvedScore > bestQualified.score) bestQualified = { lookout: lip, score: curvedScore }
      }
      // The trial has only stamped the crest. Promoting a different crest here
      // could invalidate either ridge or the frozen shore. Keep the established
      // layout ordering and expose curved qualification separately.
      if (!best || score > best.score) best = { trial, score, qualified }
    } finally {
      data.lava.pools.length = poolCount
      for (const [i, [height, road]] of saved) {
        data.heights[i] = height
        data.roadDist[i] = road
      }
    }
  }
  return best && { ...best.trial, prefix: stock.slice(0, best.trial.departure + 1), join: stockJoin(stock, best.trial.departure),
    revealScreen: { selectedQualified: best.qualified, qualifyingFinalists, bestQualifiedLookout: bestQualified?.lookout ?? null } }
}

function hasDryStop(data: TerrainData, sampler: HeightSampler, crest: Crest, lookout: Lookout): boolean {
  const y = sampler.heightAt(crest.x, crest.z), radius = crest.turnRadius - data.cell
  if (radius <= 0 || wet(data, crest.x, crest.z)) return false
  for (let i = 0; i < 12; i++) {
    const heading = i * Math.PI / 6
    const x = crest.x + radius * Math.cos(heading), z = crest.z + radius * Math.sin(heading)
    if (wet(data, x, z) || Math.abs(sampler.heightAt(x, z) - y) > MAX_GRADE * radius) return false
  }
  const fx = -Math.sin(lookout.heading), fz = -Math.cos(lookout.heading)
  return [-2, 0, 2].every(side => {
    const x = lookout.x + fz * side, z = lookout.z - fx * side
    const lane = Array.from({ length: ALPINE_LOOKOUT_RUNOUT + 1 }, (_, d) => ({ x: x + fx * d, z: z + fz * d }))
    return lane.every(p => !wet(data, p.x, p.z)) && sampledGrade(sampler, lane) <= MAX_GRADE
  })
}

function planCrest(data: TerrainData, sampler: HeightSampler, approach: RoadPoint[], lake: LavaPool | null) {
  const rim = data.roads.find(road => road.kind === 'rim')
  if (!rim || rim.points.length < 2) return null
  const arrive = approach[approach.length - 1]
  const join = nearest(rim.points, arrive)
  if (distance(rim.points[join], arrive) > rim.width) return null
  let best: { rim: RoadPoint[]; road: Road; crest: AlpineAscentRegion['crest']; addedRoad: boolean; score: number } | undefined
  const snow = terrainSnowHeight(data)
  for (const leg of rimLegs(rim, join)) {
    // On an open rim start at its end. Nearby earlier departures are alternatives if
    // continuing the rim would cross the summit tarn or put the crest over a deep chute.
    for (const back of [1, 5, 10, 16]) {
      const index = leg.length - back
      if (index < 2) continue
      const anchor = leg[index], from = leg[Math.max(0, index - 3)]
      const span = distance(anchor, from)
      if (span < 1) continue
      const dx = (anchor.x - from.x) / span, dz = (anchor.z - from.z) / span
      const y0 = sampler.heightAt(anchor.x, anchor.z)
      for (const run of [78, 96, 108]) for (const bend of [-1.12, -.78, -.43, .43, .78, 1.12]) {
        const climbingRun = run - 14
        const rise = Math.min(climbingRun * .107, Math.max(6, snow + 4 - y0))
        const points: RoadPoint[] = []
        let score = back * .2
        let clear = true
        const radius = run / bend
        for (let i = 0; i <= run; i += 3) {
          const angle = i / radius
          const along = radius * Math.sin(angle), across = radius * (1 - Math.cos(angle))
          const x = anchor.x + along * dx - across * dz
          const z = anchor.z + along * dz + across * dx
          const y = y0 + rise * smoothstep(0, climbingRun, i)
          const point = { x, y, z }
          const clearance = i >= climbingRun ? crestRadius + data.cell : ROAD_FLAT_HALF
          if (Math.abs(x) + clearance + 16 > data.size / 2 || Math.abs(z) + clearance + 16 > data.size / 2
              || protectedSite(data, x, z, clearance) || faceLake(data, point) || wet(data, x, z)) {
            clear = false
            break
          }
          // Allow blending beside the departure. Beyond it keep clear of all stock roads.
          const oldRoad = roadDistance(data, x, z)
          if (i >= 36 && oldRoad < clearance + ROAD_FLAT_HALF + data.cell) {
            clear = false
            break
          }
          const lift = y - sampler.heightAt(x, z)
          // Prefer existing shelves with room to gain elevation. Penalize cliff cuts
          // more than a modest outer-bank fill, and reject deep chutes entirely.
          if (i > 9 && (lift < -9 || lift > 54)) {
            clear = false
            break
          }
          score += Math.abs(lift) * (lift < 0 ? 2.4 : 1)
          points.push(point)
        }
        if (!clear) continue
        const endpoint = points[points.length - 1]
        const crest = { ...endpoint, turnRadius: crestRadius }
        if (lake) {
          const lookout = lookoutPoint(crest, lake)
          for (const view of scoreFlatLakeSightlines(data, lookout, lake, lookout.heading)) score -= view.visible * 20
          const sheltered = points[Math.max(0, points.length - 12)]
          for (const view of scoreFlatLakeSightlines(data, sheltered, lake, lookout.heading)) score += view.visible * 4
        }
        if (!best || score < best.score) {
          best = { rim: leg.slice(0, index + 1), road: { kind: 'rim', surface: 'granite', closed: false,
            width: ROAD_WIDTH, points, fords: [] }, crest, score, addedRoad: true }
        }
      }
    }
  }
  if (best) return best
  // Some equivalent generators (for example the classic massif setting) have a
  // narrower rim. Use its snowy road end if there is room for the same turnaround.
  for (const leg of rimLegs(rim, join)) {
    if (leg.length < 3) continue
    const end = leg[leg.length - 1]
    const crest = { ...end, y: sampler.heightAt(end.x, end.z), turnRadius: crestRadius }
    if (crest.y <= snow || protectedSite(data, crest.x, crest.z, crestRadius)
        || faceLake(data, crest) || wet(data, crest.x, crest.z)) continue
    return { rim: leg, road: { ...rim, closed: false, points: leg.slice(-2) }, crest, addedRoad: false, score: Infinity }
  }
  return null
}

function roadSample(points: readonly RoadPoint[], x: number, z: number) {
  let nearestDistance = Infinity, height = 0
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1], b = points[i]
    const dx = b.x - a.x, dz = b.z - a.z
    const lengthSq = dx * dx + dz * dz
    if (lengthSq < 1e-6) continue
    const t = Math.max(0, Math.min(1, ((x - a.x) * dx + (z - a.z) * dz) / lengthSq))
    const d = Math.hypot(x - a.x - dx * t, z - a.z - dz * t)
    if (d >= nearestDistance) continue
    nearestDistance = d
    height = a.y + (b.y - a.y) * t
  }
  return { distance: nearestDistance, height }
}

function stockJoin(points: readonly RoadPoint[], index: number): RoadJoin {
  return { origin: points[index], parent: points.slice(Math.max(0, index - 7), index + 8) }
}

function sampledGrade(sampler: HeightSampler, points: readonly Point[]): number {
  let peak = 0
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1], b = points[i], span = distance(a, b)
    if (span < .01) continue
    const count = Math.ceil(span)
    let previous = sampler.heightAt(a.x, a.z)
    for (let j = 1; j <= count; j++) {
      const t = j / count
      const y = sampler.heightAt(a.x + (b.x - a.x) * t, a.z + (b.z - a.z) * t)
      peak = Math.max(peak, Math.abs(y - previous) * count / span)
      previous = y
    }
  }
  return peak
}

/** Keep every native triangle that supports an existing centre or tyre line.
 * A full-width mask would also lock the steep verge the new lane must cross. */
function preserveWheelCells(data: TerrainData, paths: readonly (readonly RoadPoint[])[]): Set<number> {
  const cells = new Set<number>()
  const half = data.size / 2, n = data.resolution
  const mark = (x: number, z: number) => {
    const col = Math.floor(x), row = Math.floor(z)
    if (col < 0 || row < 0 || col >= n - 1 || row >= n - 1) return
    const i = row * n + col
    cells.add(i + 1)
    cells.add(i + n)
    cells.add(i + (x - col + z - row <= 1 ? 0 : n + 1))
  }
  for (const path of paths) for (let i = 1; i < path.length; i++) {
    const a = path[i - 1], b = path[i], span = distance(a, b)
    if (span < .01) continue
    for (const side of [-1.1, 0, 1.1]) {
      const x = (a.x + (b.z - a.z) * side / span + half) / data.cell
      const z = (a.z - (b.x - a.x) * side / span + half) / data.cell
      const dx = (b.x - a.x) / data.cell, dz = (b.z - a.z) / data.cell
      const cuts = [0, 1]
      for (const [start, delta] of [[x, dx], [z, dz], [x + z, dx + dz]]) {
        if (Math.abs(delta) < 1e-8) continue
        const end = start + delta
        for (let edge = Math.ceil(Math.min(start, end)); edge <= Math.max(start, end); edge++) {
          const t = (edge - start) / delta
          if (t > 0 && t < 1) cuts.push(t)
        }
      }
      cuts.sort((a, b) => a - b)
      for (let j = 1; j < cuts.length; j++) {
        const t = (cuts[j] + cuts[j - 1]) / 2
        mark(x + dx * t, z + dz * t)
      }
      mark(x, z)
      mark(x + dx, z + dz)
    }
  }
  return cells
}

function conflictsWithRoad(data: TerrainData, p: Point, clearance: number, join?: RoadJoin): boolean {
  // The raster stores the closest shoulder of *any* graded road. Test the actual
  // segments and exempt only the parent segment within the junction footprint.
  if (roadDistance(data, p.x, p.z) > clearance + data.cell) return false
  for (const road of data.roads) {
    for (let i = road.closed ? 0 : 1; i < road.points.length; i++) {
      const a = road.points[(i + road.points.length - 1) % road.points.length], b = road.points[i]
      if (Math.min(a.x, b.x) - clearance > p.x || Math.max(a.x, b.x) + clearance < p.x
          || Math.min(a.z, b.z) - clearance > p.z || Math.max(a.z, b.z) + clearance < p.z) continue
      const sample = roadSample([a, b], p.x, p.z)
      if (sample.distance >= clearance) continue
      const shared = join && distance(p, join.origin) < 33 && (
        (join.parent.some(q => distance(q, a) < .6) && join.parent.some(q => distance(q, b) < .6))
        || join.sharedRoads?.some(s => s.road === road && s.points.includes(a) && s.points.includes(b))
      )
      if (!shared) return true
    }
  }
  return false
}

function cutCrest(
  data: TerrainData,
  road: Road,
  crest: AlpineAscentRegion['crest'],
  lookout: AlpineAscentRegion['lookout'] | null,
  form: 'crest' | AlpineRidgeBranch['id'] = 'crest',
  preserve?: (point: Point) => boolean,
  remember?: SaveCell,
  join?: RoadJoin,
): void {
  const first = road.points[0]
  const centre = { x: (first.x + crest.x) / 2, z: (first.z + crest.z) / 2 }
  const bankReach = form === 'spine' ? 34 : 49
  const bankGrade = form === 'shoulder' ? .60 : form === 'spine' ? 1.06 : .81
  const bounds = Math.max(...road.points.map(p => distance(p, centre))) + bankReach + crest.turnRadius
  const last = road.points[road.points.length - 1], prev = road.points[road.points.length - 2]
  const span = distance(last, prev)
  const fx = span ? (last.x - prev.x) / span : 0, fz = span ? (last.z - prev.z) / span : 0
  const brakesHere = lookout != null && distance(last, lookout) < .5
  editDisc(data, centre, bounds, (x, z, i) => {
    const p = { x, z }
    const ramp = roadSample(road.points, x, z)
    const end = distance(crest, p)
    const turning = end - (crest.turnRadius - ROAD_FLAT_HALF)
    const flat = Math.min(ramp.distance, Math.max(0, turning))
    const crossesJoin = distance(p, join?.origin ?? first) < 33 && ramp.distance < ROAD_FLAT_HALF + ROAD_SHOULDER
    const parentDistance = crossesJoin && join ? roadSample(join.parent, x, z).distance : Infinity
    const sharedDistance = crossesJoin && join?.sharedRoads
      ? join.sharedRoads.reduce((d, s) => Math.min(d, roadSample(s.points, x, z).distance), Infinity) : Infinity
    const junction = Math.min(parentDistance, sharedDistance)
    const joinsParent = junction < ROAD_FLAT_HALF + data.cell && join && !conflictsWithRoad(data, p, ROAD_FLAT_HALF, join)
    if (flat >= bankReach || join?.wheelCells?.has(i) || (data.roadDist[i] <= ROAD_FLAT_HALF && !joinsParent) || preserve?.(p)
        || protectedSite(data, x, z, 6) || wet(data, x, z)) return
    const lakeward = lookout ? -(x - crest.x) * Math.sin(lookout.heading) - (z - crest.z) * Math.cos(lookout.heading) : 0
    const roll = .60 * smoothstep(4, crest.turnRadius - 3, lakeward)
    const fixedTurn = form === 'shoulder' && join?.sharedRoads
    const turnWeight = fixedTurn
      ? smoothstep(crest.turnRadius + 2 * data.cell, crest.turnRadius, end)
      : smoothstep(crest.turnRadius + data.cell, crest.turnRadius - data.cell, end)
    const y = ramp.height + (crest.y - roll - ramp.height) * turnWeight
    const shoulder = Math.max(0, flat - ROAD_FLAT_HALF)
    const blend = smoothstep(bankReach, ROAD_FLAT_HALF + ROAD_SHOULDER, flat)
    const bench = graniteBench(0.59 + shoulder / bankReach * .16, 0, 1, x, y, z, data.size) * 45
    const cliff = y - shoulder * bankGrade + (bench - 28) * smoothstep(0, 16, shoulder)
    // A raised granite shoulder supports the outside of the new road. Beyond its
    // graded verge, retain higher existing rock and taper the fill into the slope.
    const target = flat <= ROAD_FLAT_HALF ? y : flat <= ROAD_FLAT_HALF + ROAD_SHOULDER
      ? data.heights[i] + (cliff - data.heights[i]) * smoothstep(ROAD_FLAT_HALF + ROAD_SHOULDER, ROAD_FLAT_HALF, flat)
      : data.heights[i]
    const bank = Math.max(0, cliff - data.heights[i]) * blend * smoothstep(ROAD_FLAT_HALF, ROAD_FLAT_HALF + ROAD_SHOULDER, flat)
    let height = target + bank
    if (joinsParent) {
      // Keep the parent centre undisturbed and blend across the shared lane over
      // several cells. An on/off road mask here left a steep step at the fork.
      const weight = join?.wheelCells
        ? smoothstep(ROAD_FLAT_HALF + data.cell, 7, ramp.distance)
        : smoothstep(2, ROAD_FLAT_HALF + data.cell, junction)
      height = data.heights[i] + (height - data.heights[i]) * weight
    }
    if (brakesHere) {
      const dx = x - last.x, dz = z - last.z
      const forward = dx * fx + dz * fz, lateral = Math.abs(dx * fz - dz * fx)
      if (forward > -data.cell && forward < 23 && lateral < 15) {
        const grade = last.y - .09 * forward
        const weight = smoothstep(15, ROAD_FLAT_HALF, lateral) * smoothstep(23, ALPINE_LOOKOUT_RUNOUT + 2 * data.cell, forward)
          * smoothstep(-data.cell, 0, forward)
        height += (grade - height) * weight
      }
    }
    remember?.(i)
    data.heights[i] = height
    const runout = brakesHere ? forwardRunoutDistance(x, z, last, fx, fz) : Infinity
    data.roadDist[i] = Math.min(data.roadDist[i], flat, runout)
  })
}

function forwardRunoutDistance(x: number, z: number, end: Point, fx: number, fz: number) {
  const t = Math.max(0, Math.min(ALPINE_LOOKOUT_RUNOUT, (x - end.x) * fx + (z - end.z) * fz))
  return Math.hypot(x - end.x - t * fx, z - end.z - t * fz)
}

/** The surveyed spine leaves the east side of the upper road. Give the other
 * ridge its own earlier departure and wrap it west around the spine's turn. */
function addSurveyedShoulder(data: TerrainData, sampler: HeightSampler, region: AlpineAscentRegion, preserve: (p: Point) => boolean) {
  const spine = region.branches.find(branch => branch.id === 'spine')
  const rim = data.roads.find(road => road.kind === 'rim')
  if (!spine || !rim || rim === region.road) return
  // The main route leaves the stock rim here. Start the west arm at the same
  // splice, where the stock rim and lookout spur already share the roadbed.
  const rimIndex = nearest(rim.points, region.road.points[0])
  const index = nearest(region.route, rim.points[rimIndex])
  const junction = region.route[index]
  if (index < 2 || distance(junction, rim.points[rimIndex]) > .6
      || distance(junction, region.road.points[0]) > .6 || region.stations[index] >= spine.junctionStation) return

  const nearbyRim = rim.points.slice(Math.max(0, rimIndex - 8), rimIndex + 10)
  const nearbySpur = region.road.points.slice(0, 15)
  const rimProfile = nearbyRim.map(p => ({ ...p, y: sampler.heightAt(p.x, p.z) }))
  const join: RoadJoin = {
    ...stockJoin(region.route, index),
    sharedRoads: [
      { road: rim, points: nearbyRim },
      { road: region.road, points: nearbySpur },
    ],
    wheelCells: preserveWheelCells(data, [nearbyRim, nearbySpur]),
  }
  const controlA = { x: 60, z: -427 }
  const controlB = { x: 6, z: -454 }
  const shoreBend = { x: 18, z: -470 }
  const end = { x: 33, z: -467, y: junction.y - 3, turnRadius: 16 }
  const points: RoadPoint[] = []
  const count = Math.ceil((distance(junction, controlA) + distance(controlA, controlB) + distance(controlB, shoreBend)) / 2.8)
  for (let i = 0; i <= count; i++) {
    const t = i / count, u = 1 - t
    const a = u ** 3, b = 3 * u * u * t, c = 3 * u * t * t, d = t ** 3
    const x = junction.x * a + controlA.x * b + controlB.x * c + shoreBend.x * d
    const z = junction.z * a + controlA.z * b + controlB.z * c + shoreBend.z * d
    const shelf = junction.y + (end.y - junction.y) * smoothstep(.12, .9, t)
    const native = roadSample(rimProfile, x, z).height
    const departure = smoothstep(5, 31, distance(junction, { x, z }))
    const y = i === 0 ? junction.y : native + (shelf - native) * departure
    points.push({ x, y, z })
  }
  // Continue east along the uphill bank, then curve away onto the turning pad.
  // The first handle keeps the tangent from the longer descent into the bend.
  const bankA = { x: 23, z: -476.667 }
  const bankB = { x: 31, z: -475 }
  const bankCount = Math.ceil((distance(shoreBend, bankA) + distance(bankA, bankB) + distance(bankB, end)) / 2.8)
  for (let i = 1; i <= bankCount; i++) {
    const t = i / bankCount, u = 1 - t
    points.push({
      x: u ** 3 * shoreBend.x + 3 * u * u * t * bankA.x + 3 * u * t * t * bankB.x + t ** 3 * end.x,
      z: u ** 3 * shoreBend.z + 3 * u * u * t * bankA.z + 3 * u * t * t * bankB.z + t ** 3 * end.z,
      y: end.y,
    })
  }
  const clearance = (p: Point, width: number, shared?: RoadJoin) => Math.max(Math.abs(p.x), Math.abs(p.z)) + width + 16 < data.size / 2
    && !wet(data, p.x, p.z) && !protectedSite(data, p.x, p.z, width) && !preserve(p)
    && !conflictsWithRoad(data, p, width + ROAD_FLAT_HALF, shared)
  if (end.y <= terrainSnowHeight(data)) return
  // Permit overlap only while leaving the joined roadbeds. A later return to
  // either road must clear its full width like any other nearby road.
  let leavingSplice = true
  for (const p of points.slice(1)) {
    if (!conflictsWithRoad(data, p, 2 * ROAD_FLAT_HALF)) leavingSplice = false
    if (!clearance(p, ROAD_FLAT_HALF, leavingSplice ? join : undefined)) return
  }
  const ring = Array.from({ length: 16 }, (_, i) => {
    const angle = i * Math.PI / 8
    return { x: end.x + Math.cos(angle) * (end.turnRadius - data.cell), z: end.z + Math.sin(angle) * (end.turnRadius - data.cell) }
  })
  if (!clearance(end, end.turnRadius) || ring.some(p => !clearance(p, data.cell))) return

  const road: Road = { kind: 'hill', surface: 'granite', closed: false, width: ROAD_WIDTH, points, fords: [] }
  const rimTyres: RoadPoint[] = []
  for (const path of [nearbyRim, nearbySpur]) for (let i = 1; i < path.length; i++) {
    const a = path[i - 1], b = path[i], span = distance(a, b)
    if (span < .01) continue
    const steps = Math.ceil(span / data.cell)
    for (let j = 0; j <= steps; j++) for (const side of [-1.1, 1.1]) {
      const x = a.x + (b.x - a.x) * j / steps + (b.z - a.z) * side / span
      const z = a.z + (b.z - a.z) * j / steps - (b.x - a.x) * side / span
      rimTyres.push({ x, z, y: sampler.heightAt(x, z) })
    }
  }
  const saved = new Map<number, [number, number]>()
  cutCrest(data, road, end, null, 'shoulder', preserve, i => {
    saved.set(i, [data.heights[i], data.roadDist[i]])
  }, join)
  const turnHeight = sampler.heightAt(end.x, end.z)
  // Check the final collider including both sides of the driving line. A failed
  // site leaves the existing spine and all height and road data intact.
  const wheels = [-1.1, 1.1].map(side => points.map((p, i) => {
    const a = points[Math.max(0, i - 1)], b = points[Math.min(points.length - 1, i + 1)]
    const span = distance(a, b)
    const x = p.x + (b.z - a.z) * side / span, z = p.z - (b.x - a.x) * side / span
    return { x, z, y: sampler.heightAt(x, z) }
  }))
  const wheelGrade = [...wheels, points].map(line => sampledGrade(sampler, line))
  const excessCrossfall = wheels[0].some((left, i) => Math.abs(left.y - wheels[1][i].y) > .15 * 2.2)
  const turnGrade = ring.some(p => Math.abs(sampler.heightAt(p.x, p.z) - turnHeight) > .20 * (end.turnRadius - data.cell))
  const changedRim = rimTyres.some(p => Math.abs(sampler.heightAt(p.x, p.z) - p.y) > .001)
  if (Math.max(...wheelGrade) > .30 || excessCrossfall || turnGrade || changedRim) {
    for (const [i, [height, roadDist]] of saved) {
      data.heights[i] = height
      data.roadDist[i] = roadDist
    }
    return
  }

  const sampled = points.map(point => ({ ...point, y: sampler.heightAt(point.x, point.z) }))
  const length = points.reduce((sum, p, i) => i === 0 ? sum : sum + distance(p, points[i - 1]), 0)
  data.roads.push(road)
  region.branches.unshift({ id: 'shoulder', points: sampled, length,
    junctionStation: region.stations[index], turnaround: { ...end, y: turnHeight } })
}

function addRidges(data: TerrainData, sampler: HeightSampler, region: AlpineAscentRegion): void {
  const towardLake = Math.atan2(-Math.sin(region.lookout.heading), -Math.cos(region.lookout.heading))
  const lookX = Math.sin(towardLake), lookZ = Math.cos(towardLake)
  const protectsReveal = (p: Point) => {
    const dx = p.x - region.lookout.x, dz = p.z - region.lookout.z
    const forward = dx * lookX + dz * lookZ
    const lateral = Math.abs(dx * lookZ - dz * lookX)
    return forward > -10 && lateral < 12 + forward * .12
  }
  const departures = [18, 34, 49, 63, 79, 96, 114].map(back => {
    const station = region.length - back
    const found = region.stations.findIndex(s => s >= station)
    return Math.max(0, found)
  }).filter((index, i, indices) => indices.indexOf(index) === i)

  function turnFits(point: Point, radius: number) {
    for (let i = 0; i < 12; i++) {
      const angle = i * Math.PI / 6
      const x = point.x + Math.cos(angle) * (radius + data.cell)
      const z = point.z + Math.sin(angle) * (radius + data.cell)
      if (Math.max(Math.abs(x), Math.abs(z)) > data.size / 2 - 16 || protectsReveal({ x, z })
          || wet(data, x, z) || protectedSite(data, x, z, data.cell) || roadDistance(data, x, z) < ROAD_FLAT_HALF) return false
    }
    return true
  }

  type RidgePlan = { id: AlpineRidgeBranch['id']; road: Road; end: AlpineRidgeBranch['turnaround']; index: number; join: RoadJoin; score: number }
  const choices: Record<AlpineRidgeBranch['id'], RidgePlan[]> = { shoulder: [], spine: [] }
  for (const id of ['shoulder', 'spine'] as const) {
    const side = id === 'shoulder' ? -1 : 1
    const turnRadius = id === 'shoulder' ? 16 : 13
    for (const index of departures) for (const angle of [1.16, 1.62, 2.04, 2.54, 2.88, -1.46, -2.35]) for (const run of [54, 72, 96, 120]) {
      const junction = region.route[index]
      const join = stockJoin(region.route, index)
      const heading = towardLake + side * angle
      const dx = Math.sin(heading), dz = Math.cos(heading)
      const bendAt = (u: number) => id === 'shoulder'
        ? side * 13 * smoothstep(.15, 1, u)
        : side * 23 * Math.sin(u * Math.PI * 1.28) * smoothstep(0, .34, u)
      const endBend = bendAt(1)
      const endGround = sampler.heightAt(junction.x + dx * run - dz * endBend, junction.z + dz * run + dx * endBend)
      const rise = Math.max(-Math.min(8, (run - 21) * .085),
        Math.min(endGround + 12 - junction.y, (run - 21) * .105, id === 'shoulder' ? 4.5 : 8))
      const points: RoadPoint[] = []
      let clear = true, score = 0
      for (let i = 0; i <= run; i += 3) {
        const u = i / run
        const bend = bendAt(u)
        const x = junction.x + dx * i - dz * bend
        const z = junction.z + dz * i + dx * bend
        const climb = smoothstep(10, run - 11, i) * rise
        const roll = id === 'shoulder' ? Math.sin(u * Math.PI * 2) * smoothstep(.17, .30, u)
          * smoothstep(.83, .69, u) * .72 : 0
        const point = { x, y: junction.y + climb + roll, z }
        const clearance = i > run - 18 ? turnRadius : ROAD_FLAT_HALF
        if (Math.abs(x) + clearance + 16 >= data.size / 2 || Math.abs(z) + clearance + 16 >= data.size / 2
            || (i > 9 && protectsReveal(point)) || faceLake(data, point) || wet(data, x, z) || protectedSite(data, x, z, clearance)
            || (i > 3 && conflictsWithRoad(data, point, clearance + ROAD_FLAT_HALF, join))) {
          clear = false
          break
        }
        const lift = point.y - sampler.heightAt(x, z)
        if (i > 24 && (lift < -7 || lift > (id === 'shoulder' ? 55 : 72))) {
          clear = false
          break
        }
        score += Math.abs(lift) * (lift < 0 ? 2.6 : 1)
        points.push(point)
      }
      if (!clear || !turnFits(points[points.length - 1], turnRadius)) continue
      score = score / points.length + (region.length - region.stations[index]) * .025 + (angle < 0 ? 8 : 0)
      choices[id].push({ id, road: { kind: 'hill', surface: 'granite', closed: false, width: ROAD_WIDTH, points, fords: [] },
        end: { ...points[points.length - 1], turnRadius }, index, join, score })
    }
    choices[id].sort((a, b) => a.score - b.score)
  }

  function separated(a: RidgePlan, b: RidgePlan) {
    if (a.index === b.index || distance(a.end, b.end) < a.end.turnRadius + b.end.turnRadius + data.cell) return false
    for (const [first, other] of [[a, b], [b, a]]) {
      if (roadSample(other.road.points, first.end.x, first.end.z).distance < first.end.turnRadius + ROAD_FLAT_HALF) return false
      for (const point of first.road.points) {
        if (roadSample(other.road.points, point.x, point.z).distance < ROAD_FLAT_HALF * 2) return false
      }
    }
    return true
  }
  let pair: [RidgePlan, RidgePlan] | undefined
  for (const shoulder of choices.shoulder.slice(0, 12)) for (const spine of choices.spine.slice(0, 12)) {
    if (pair && shoulder.score + spine.score >= pair[0].score + pair[1].score) continue
    if (separated(shoulder, spine)) pair = [shoulder, spine]
  }
  const selected = pair ?? [choices.shoulder[0] ?? choices.spine[0]].filter(Boolean)
  for (const best of selected) {
    cutCrest(data, best.road, best.end, null, best.id, protectsReveal, undefined, best.join)
    data.roads.push(best.road)
    const points = best.road.points.map(p => ({ ...p, y: sampler.heightAt(p.x, p.z) }))
    let length = 0
    for (let i = 1; i < points.length; i++) length += distance(points[i], points[i - 1])
    region.branches.push({
      id: best.id, junctionStation: region.stations[best.index], points, length,
      turnaround: { ...best.end, y: sampler.heightAt(best.end.x, best.end.z) },
    })
  }
  if (!region.branches.some(branch => branch.id === 'shoulder')) addSurveyedShoulder(data, sampler, region, protectsReveal)
}

function planLakes(data: TerrainData, sampler: HeightSampler, approach: readonly RoadPoint[]): LavaPool[] {
  if (data.settings.dry > 0) return []
  const ground = sampler.heightAt(valleyStart.x, valleyStart.z)
  const eye = ground + 2.4
  const firstRoadPoint = approach.find(point => distance(point, valleyStart) > 5) ?? approach[1]
  const towardX = firstRoadPoint.x - valleyStart.x, towardZ = firstRoadPoint.z - valleyStart.z
  const towardLength = Math.hypot(towardX, towardZ)
  const directions: { pool: LavaPool; score: number }[] = []
  for (const reach of [66, 76, 96, 116, 140, 160]) for (let direction = 0; direction < 28; direction++) {
    const angle = direction * Math.PI / 14
    const dx = Math.cos(angle), dz = Math.sin(angle)
    const x = valleyStart.x + dx * reach, z = valleyStart.z + dz * reach
    for (const radius of [36, 28, 22, 18]) {
      const influence = radius + 14
      if (Math.abs(x) + influence > data.size / 2 || Math.abs(z) + influence > data.size / 2) continue
      if (protectedSite(data, x, z, influence) || reach - radius < 26) continue
      const floor = sampler.heightAt(x, z)
      const surface = Math.min(ground - 1.2, floor + 2.2)
      if (surface < 2 || floor - surface > 8) continue
      let clear = true, rimCost = 0
      for (let j = 0; j < 16; j++) {
        const a = j * Math.PI / 8
        for (const r of [radius * .5, radius, influence]) {
          const px = x + r * Math.cos(a), pz = z + r * Math.sin(a)
          if (roadDistance(data, px, pz) < shoreClearance || wet(data, px, pz)) clear = false
          if (r === radius) rimCost += Math.abs(sampler.heightAt(px, pz) - surface)
        }
      }
      if (!clear || roadDistance(data, x, z) < shoreClearance || wet(data, x, z)) continue
      // View from the arrival toward the near half of the proposed water.
      const viewRun = reach - radius * .45
      let occluded = 0
      for (let d = 12; d < reach - radius - 4; d += 6) {
        const y = eye + (surface - eye) * d / viewRun
        occluded = Math.max(occluded, sampler.heightAt(valleyStart.x + dx * d, valleyStart.z + dz * d) - y)
      }
      const angleScore = towardLength > 0 ? 1 - (towardX * dx + towardZ * dz) / towardLength : 1
      const score = rimCost / 16 + occluded * 22 + angleScore * 4 + reach * .024 - radius * .15
      const sector = Math.floor(direction / 4)
      if (!directions[sector] || score < directions[sector].score) directions[sector] = { pool: { x, z, radius, surface }, score }
    }
  }
  return directions.filter(Boolean).sort((a, b) => a.score - b.score).slice(0, 5).map(candidate => candidate.pool)
}

function cutLake(data: TerrainData, lake: LavaPool, remember?: SaveCell): void {
  const influence = lake.radius + 14
  editDisc(data, lake, influence, (x, z, i, r) => {
    if (data.roadDist[i] < shoreClearance || wet(data, x, z)) return
    const phase = Math.atan2(z - lake.z, x - lake.x)
    const shore = lake.radius - data.cell - 1.5 * (1 + Math.sin(phase * 3 + .9) * Math.cos(phase * 2))
    const y = lake.surface + Math.max(-3.6, (r - shore) * .27)
    const amount = smoothstep(influence, lake.radius, r)
    remember?.(i)
    data.heights[i] += (y - data.heights[i]) * amount
  })
  data.lava.pools.push(lake)
}

/** Pocket below the west lane, beyond the stock rim and the dry turning pad. */
function placeFrozenShore(data: TerrainData, sampler: HeightSampler, region: AlpineAscentRegion): LavaPool | null {
  const shoulder = region.branches.find(branch => branch.id === 'shoulder')
  const line = alpineIceLine(data)
  if (!shoulder || data.settings.dry || !Number.isFinite(line)) return null
  const x = 16, z = -501, radius = 12
  const floor = sampler.heightAt(x, z)
  const surface = Math.min(floor - 1.5, shoulder.turnaround.y - 3)
  const pool: LavaPool = { x, z, radius, surface }
  const bankRadius = radius + 2 * data.cell
  const turn = shoulder.turnaround
  const distanceToLane = roadSample(shoulder.points, x, z).distance
  if (surface <= line + data.cell || distanceToLane < radius + ROAD_FLAT_HALF + data.cell
      || distance(pool, turn) < radius + turn.turnRadius + data.cell
      || protectedSite(data, x, z, bankRadius) || wet(data, x, z)
      || !followsShore(shoulder.points, pool)) return null

  // Prepare a single local edit. Never lower a cell that carries the existing
  // road, the turn, or its tyre interpolation footprint on the 4 m grid.
  const edits: [index: number, height: number][] = []
  let blockedBed = false
  editDisc(data, pool, bankRadius, (px, pz, i, r) => {
    const guarded = data.roadDist[i] <= ROAD_FLAT_HALF + data.cell || distance({ x: px, z: pz }, turn) <= turn.turnRadius + data.cell
      || protectedSite(data, px, pz, data.cell) || wet(data, px, pz)
    if (guarded) {
      if (r < radius) blockedBed = true
      return
    }
    const phase = Math.atan2(pz - z, px - x)
    const shore = radius - 1.8 + .6 * Math.cos(3 * phase + .7)
    const target = surface + Math.max(-2.6, (r - shore) * .48)
    const weight = smoothstep(bankRadius, radius, r)
    const original = data.heights[i]
    const value = original + (target - original) * weight
    edits.push([i, value])
  })
  if (blockedBed || edits.length === 0) return null
  for (const [i, height] of edits) data.heights[i] = height
  data.lava.pools.push(pool)
  return pool
}

function followsShore(points: readonly RoadPoint[], pool: LavaPool): boolean {
  const reach = pool.radius + ROAD_FLAT_HALF + ROAD_SHOULDER
  let continuous = 0
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1], b = points[i], span = distance(a, b)
    const steps = Math.ceil(span)
    for (let j = 0; j < steps; j++) {
      const t = (j + .5) / steps
      const point = { x: a.x + (b.x - a.x) * t, z: a.z + (b.z - a.z) * t }
      continuous = distance(point, pool) <= reach ? continuous + span / steps : 0
      if (continuous >= ROAD_WIDTH) return true
    }
  }
  return false
}

export const alpineAscentPass: TerrainPass = {
  name: 'alpineAscent',
  run(data) {
    if (!alpineAscentActive(data)) return
    const approach = alpineValleyApproach(data)
    if (approach.length < 2) return
    const sampler = new HeightSampler(data)
    const lakes = planLakes(data, sampler, approach).slice(0, 1)
    const reveal = planReveal(data, sampler, approach, lakes)
    const lake = reveal?.lake ?? lakes[0] ?? null
    const fallback = reveal ? undefined : planCrest(data, sampler, approach, lake)
    const plan = reveal ?? fallback
    if (!plan) return
    const { road, crest } = plan
    const lookout = reveal?.lookout ?? lookoutPoint(crest, lake ?? valleyStart)
    if (lake) cutLake(data, lake)
    cutCrest(data, road, crest, lookout, 'crest', undefined, undefined, reveal?.join)
    if (reveal || fallback?.addedRoad) data.roads.push(road)
    const arrivalHeight = sampler.heightAt(valleyStart.x, valleyStart.z)
    editDisc(data, valleyStart, 22, (_x, _z, i, r) => {
      const apron = smoothstep(22, 13, r)
      data.heights[i] += (arrivalHeight - data.heights[i]) * apron
    })
    // Grade the start against the finished lake and pad before measuring any fork stations.
    const stock = reveal?.prefix ?? [...approach, ...(fallback?.rim ?? [])]
    const prefix = alpineLakesideApproach(data, stock, lake) ?? stock
    const route = [...prefix, ...(reveal || fallback?.addedRoad ? road.points : [])].filter((p, i, points) => i === 0 || distance(p, points[i - 1]) > .5)
      .map(p => ({ ...p, y: sampler.heightAt(p.x, p.z) }))
    const stations = [0]
    for (let i = 1; i < route.length; i++) stations.push(stations[i - 1] + distance(route[i - 1], route[i]))
    lookout.y = sampler.heightAt(lookout.x, lookout.z)
    const lookoutStation = stations[nearest(route, road.points[0])]
    data.alpineAscent = { crest, lookout, lake, frozenShore: null, road, route, stations, length: stations[stations.length - 1],
      branches: [], lookoutStation, revealScreen: reveal?.revealScreen }
    addRidges(data, sampler, data.alpineAscent)
    data.alpineAscent.frozenShore = placeFrozenShore(data, sampler, data.alpineAscent)
  },
}
