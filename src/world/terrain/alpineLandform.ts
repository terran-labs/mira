import { nearestImage } from '../../../shared/wrap'
import { graniteBench } from './alpineGranite'
import { limitAlpineCutDifferences } from './alpineErosion'
import { alpineTurnout } from './alpineTurnout'
import { alpineLandscapeEnabled, alpineValleyActive } from './alpineValley'
import { ROAD_DIST_CAP, SPAWN_FLAT_RADIUS, type TerrainData, type TerrainPass } from './generate'
import { perlin, smoothstep, subSeed } from './noise'
import { visitNearPolyline } from './raster'
import { MAX_GRADE, ROAD_FLAT_HALF, ROAD_SHOULDER } from './roadConstants'

type Point = { x: number; z: number }
type Disc = Point & { radius: number }
type Channel = { a: Point; b: Point; radius: number }
type Bounds = { firstX: number; lastX: number; firstZ: number; lastZ: number }

const ROAD_EROSION_TAPER = 31
// Half-diagonal allowance for tyres at the edge of the outer arrival ring, in any heading.
const ARRIVAL_TYRE_SUPPORT = 4

/** The offset folds, ribs and aprons share one valley rather than repeating around the massif. */
function launchRelief(station: number, across: number, rise: number, seed: number, gully: number, detail: number) {
  const drift = perlin(station / 122, across / 153, seed)
  const axial = across - 23 * perlin(station / 142, .7, gully) + .09 * station
  const innerSlope = smoothstep(4, 52, rise)

  // Unequal granite shoulders converge high on the parent massif. The east
  // flank carries a longer stepped spur; the opposite flank loses width downhill.
  const longRib = smoothstep(88, 9, Math.abs(axial - 109 - station * .14 - 15 * drift))
    * smoothstep(-122, 34, station) * smoothstep(398, 224, station)
  const shortRib = smoothstep(71, 8, Math.abs(axial + 94 + station * .08 + 11 * drift))
    * smoothstep(-44, 86, station) * smoothstep(336, 211, station)
  const ribs = (28 * longRib + 19 * shortRib) * innerSlope

  // The trunk fold runs down the fall line. An oblique tributary joins it from
  // one shoulder, with coarse talus spreading outward below the exposed rock.
  const trunk = smoothstep(59, 10, Math.abs(axial)) * smoothstep(-132, -30, station)
    * smoothstep(335, 174, station)
  const sideGully = axial - (.56 * (station - 47) + 14 * drift)
  const tributary = smoothstep(30, 5, Math.abs(sideGully)) * smoothstep(6, 59, station)
    * smoothstep(254, 156, station)
  const talus = smoothstep(104, 30, Math.abs(axial - 43 - station * .12))
    * smoothstep(156, 21, Math.abs(station - 34)) * smoothstep(77, 15, rise)
  const moraine = smoothstep(75, 13, Math.abs(axial + .31 * station + 39))
    * smoothstep(-234, -144, station) * smoothstep(-18, -95, station) * smoothstep(60, 12, rise)
  const brokenStone = perlin((station + .43 * across) / 26, across / 34, detail)
  const soil = perlin(station / 45, across / 59, gully)
  const delta = ribs - (23 * trunk + 11 * tributary) * innerSlope
    + talus * (5 + 5 * brokenStone) + moraine * (5 + soil * 3) + soil * (2 + 4 * innerSlope)
  return { delta, rock: Math.max(longRib, shortRib) * innerSlope, drift }
}

/** Broad glacial trough entering two offset breaks in the original arrival fan. */
function basinCuts(station: number, across: number, rise: number, warp: number) {
  const valley = across + 0.16 * station - 33 * warp
  const drainage = 13 * smoothstep(93, 25, Math.abs(valley))
    * smoothstep(-205, -61, station) * smoothstep(358, 194, station)
  // Break the long wall at an oblique notch and leave its other end high.
  const highNotch = 21 * smoothstep(70, 18, Math.abs(valley - 33 - .51 * (station - 124)))
    * smoothstep(46, 119, station) * smoothstep(375, 258, station)
  // An offset lower cut leaves the opposite spur tapering into the outwash.
  const lowNotch = 16 * smoothstep(65, 14, Math.abs(valley + 88 + .28 * (station - 69)))
    * smoothstep(-112, 13, station) * smoothstep(232, 127, station)
  return drainage + (highNotch + lowNotch) * smoothstep(5, 45, rise)
}

function segmentDistance(x: number, z: number, a: Point, b: Point): number {
  const dx = b.x - a.x, dz = b.z - a.z, den = dx * dx + dz * dz
  const t = den > 0 ? Math.max(0, Math.min(1, ((x - a.x) * dx + (z - a.z) * dz) / den)) : 0
  return Math.hypot(x - a.x - t * dx, z - a.z - t * dz)
}

/**
 * Ground the Alpine carves leave alone: pads, lakes and pools, rivers and their banks, structures,
 * caves and caverns, and the Ascent's crest and turnarounds. One list shared by the landform below and
 * the granite shelves (alpineGeo/pass.ts, #820), so neither cuts where the other would not.
 */
export function alpineReservedSites(data: TerrainData): { discs: Disc[]; rivers: { points: readonly Point[]; radius: number }[] } {
  const discs: Disc[] = [], rivers: { points: readonly Point[]; radius: number }[] = []
  const reserve = (p: Point, radius: number) => discs.push({ x: p.x, z: p.z, radius })
  const padProtection = SPAWN_FLAT_RADIUS + ARRIVAL_TYRE_SUPPORT
  for (const pad of data.layout.spawns) reserve(pad, padProtection)
  for (const pool of data.lava.pools) reserve(pool, pool.radius + 8)
  if (data.lava.lake) reserve(data.lava.lake, data.lava.lake.radius + 12)
  for (const river of data.lava.rivers) {
    reserve(river.pool, river.pool.radius + 8)
    if (river.source) reserve(river.source, river.source.radius + 8)
    rivers.push({ points: river.points, radius: river.width * .5 + 10 })
  }
  if (data.monument) reserve(data.monument, data.monument.radius * data.monument.scale + 14)
  for (const p of data.architectures ?? []) reserve(p, p.radius * p.scale + 18)
  for (const p of data.arches ?? []) reserve(p, p.halfSpan + 2 * p.pierRadius + 10)
  for (const p of data.spaceBases ?? []) reserve(p, Math.max(p.gradeRadius ?? 0, p.plinthRadius, p.footprintRadius) + 12)
  for (const p of data.caves ?? []) reserve(p, p.depthBack + p.clearRadius + 14)
  for (const p of data.caverns ?? []) reserve({ x: p.centreX, z: p.centreZ }, p.clearRadius + p.length + 14)
  if (alpineValleyActive(data)) reserve(alpineTurnout, 82)
  const ascent = data.alpineAscent
  if (ascent) {
    reserve(ascent.crest, ascent.crest.turnRadius + 12)
    for (const branch of ascent.branches) reserve(branch.turnaround, branch.turnaround.turnRadius + 12)
  }
  return { discs, rivers }
}

export function reservedLand(data: TerrainData, launch: Point, reach: number) {
  const discs: Disc[] = [], channels: Channel[] = []
  // Use the nearest image of each site, even if the edit footprint is clipped
  // at the edge to preserve the seam's original samples.
  const image = (p: Point, centre: Point = launch) => ({
    x: p.x - data.size * Math.round((p.x - centre.x) / data.size),
    z: p.z - data.size * Math.round((p.z - centre.z) / data.size),
  })
  const reserve = (p: Point, radius: number) => {
    const centre = image(p)
    if (Math.hypot(centre.x - launch.x, centre.z - launch.z) < reach + radius + 32) discs.push({ ...centre, radius })
  }
  reserve(launch, SPAWN_FLAT_RADIUS + ARRIVAL_TYRE_SUPPORT)
  const sites = alpineReservedSites(data)
  for (const d of sites.discs) reserve(d, d.radius)
  for (const river of sites.rivers) {
    for (let i = 1; i < river.points.length; i++) {
      const a = image(river.points[i - 1]), b = image(river.points[i], a)
      if (segmentDistance(launch.x, launch.z, a, b) < reach + river.radius + 32) channels.push({ a, b, radius: river.radius })
    }
  }
  return { discs, channels }
}

/** This field reaches past the paint grid's sentinel to cover the entire erosion taper. */
export function alpineRoadClearance(
  data: Pick<TerrainData, 'size' | 'resolution' | 'cell' | 'roads'>, bounds: Bounds, cap: number,
): Float32Array {
  const { size, resolution: n, cell } = data
  const half = size / 2
  const distances = new Float32Array(n * n).fill(cap)
  for (const road of data.roads) {
    const { points, closed } = road
    for (let i = closed ? 0 : 1; i < points.length; i++) {
      const a = points[(i + points.length - 1) % points.length], end = points[i]
      const b = { x: nearestImage(end.x, a.x, size), z: nearestImage(end.z, a.z, size) }
      const minX = Math.ceil((bounds.firstX * cell - half - Math.max(a.x, b.x) - cap) / size)
      const maxX = Math.floor((bounds.lastX * cell - half - Math.min(a.x, b.x) + cap) / size)
      const minZ = Math.ceil((bounds.firstZ * cell - half - Math.max(a.z, b.z) - cap) / size)
      const maxZ = Math.floor((bounds.lastZ * cell - half - Math.min(a.z, b.z) + cap) / size)
      for (let iz = minZ; iz <= maxZ; iz++) for (let ix = minX; ix <= maxX; ix++) {
        const x = ix * size, z = iz * size
        visitNearPolyline(data, [{ x: a.x + x, z: a.z + z }, { x: b.x + x, z: b.z + z }], false, cap, (index, distance) => {
          if (distance < distances[index]) distances[index] = distance
        })
      }
    }
  }
  return distances
}

function gradeErosion(data: Pick<TerrainData, 'cell' | 'resolution' | 'heights'>, cuts: Float32Array, bounds: Bounds) {
  const { cell, resolution: n, heights } = data
  const { firstX, lastX, firstZ, lastZ } = bounds
  const diagonal = Math.SQRT2
  const limitGentleTriangle = (corner: number, legX: number, legZ: number) => {
    const grade = Math.hypot(heights[legX] - heights[corner], heights[legZ] - heights[corner]) / cell
    if (grade > MAX_GRADE) return
    // Two orthogonal height differences make the triangle's gradient. The same cut limit on
    // all three vertices bounds the extra gradient without raising any of them.
    const limit = (MAX_GRADE - grade) * cell / diagonal
    cuts[corner] = Math.min(cuts[corner], limit)
    cuts[legX] = Math.min(cuts[legX], limit)
    cuts[legZ] = Math.min(cuts[legZ], limit)
  }
  for (let z = firstZ - 1; z <= lastZ; z++) for (let x = firstX - 1; x <= lastX; x++) {
    const i = z * n + x
    // The collider and sampler both split a quad along this anti-diagonal.
    limitGentleTriangle(i, i + 1, i + n)
    limitGentleTriangle(i + n + 1, i + n, i + 1)
  }

  // A symmetric distance sweep spreads the cut limit into the adjacent banks. It prevents
  // a sharp new lip where a preserved bench meets a deeply eroded rib or gully.
  const featherStep = .55 * cell
  for (const direction of [1, -1]) {
    const startZ = direction === 1 ? firstZ : lastZ, stopZ = direction === 1 ? lastZ : firstZ
    const startX = direction === 1 ? firstX : lastX, stopX = direction === 1 ? lastX : firstX
    for (let z = startZ; z !== stopZ + direction; z += direction) {
      for (let x = startX; x !== stopX + direction; x += direction) {
        const i = z * n + x, previousRow = i - direction * n
        cuts[i] = Math.min(cuts[i], cuts[i - direction] + featherStep, cuts[previousRow] + featherStep,
          cuts[previousRow - 1] + featherStep * diagonal, cuts[previousRow + 1] + featherStep * diagonal)
      }
    }
  }
}

/** Opt-in generation on the same heightfield used by the collider, render mesh and forest. */
export const alpineLandformPass: TerrainPass = {
  name: 'alpineLandform',
  run(data) {
    const version = data.settings.alpineRelief
    if (!alpineLandscapeEnabled(data) || (version !== 1 && version !== 2)) return
    const launch = data.alpineAscent?.route[0] ?? data.layout.spawns[0]
    if (!launch) return
    const { size, cell, resolution: n, heights, roadDist } = data
    const half = size / 2, reach = Math.min(430, size * .235), scale = reach / 430
    const { volcano } = data.layout
    const vx = volcano.x - launch.x, vz = volcano.z - launch.z
    const span = Math.hypot(vx, vz)
    const inlandX = span > 1 ? vx / span : -volcano.gentleX
    const inlandZ = span > 1 ? vz / span : -volcano.gentleZ
    const launchCol = Math.round((launch.x + half) / cell), launchRow = Math.round((launch.z + half) / cell)
    const floor = heights[launchRow * n + launchCol]
    const seed = subSeed(data.seed, 7621), gully = subSeed(data.seed, 7622), detail = subSeed(data.seed, 7623)
    const { discs, channels } = reservedLand(data, launch, reach)
    const roadCore = ROAD_FLAT_HALF + ROAD_SHOULDER + cell * Math.SQRT2
    const firstX = Math.max(1, Math.ceil((launch.x + half - reach) / cell))
    const lastX = Math.min(n - 2, Math.floor((launch.x + half + reach) / cell))
    const firstZ = Math.max(1, Math.ceil((launch.z + half - reach) / cell))
    const lastZ = Math.min(n - 2, Math.floor((launch.z + half + reach) / cell))
    if (firstX > lastX || firstZ > lastZ) return
    const bounds = { firstX, lastX, firstZ, lastZ }
    const roadFeather = roadCore + ROAD_EROSION_TAPER
    const geometricDistance = alpineRoadClearance(data, bounds, roadFeather)
    const cuts = new Float32Array(heights.length)
    for (let row = firstZ; row <= lastZ; row++) for (let col = firstX; col <= lastX; col++) {
      const i = row * n + col, y = heights[i], x = col * cell - half, z = row * cell - half
      const dx = x - launch.x, dz = z - launch.z, r = Math.hypot(dx, dz)
      // Honour narrower authored runout distances as well as the real road geometry.
      const roadDistance = roadDist[i] < ROAD_DIST_CAP ? Math.min(roadDist[i], geometricDistance[i]) : geometricDistance[i]
      if (r >= reach || roadDistance <= roadCore || y <= 5) continue
      const station = (dx * inlandX + dz * inlandZ) / scale
      const across = (dz * inlandX - dx * inlandZ) / scale
      const edge = smoothstep(reach, reach * .72, r) * smoothstep(2 * cell, 42 + cell, half - Math.max(Math.abs(x), Math.abs(z)))
      let clearance = 30
      for (const d of discs) clearance = Math.min(clearance, Math.hypot(x - d.x, z - d.z) - d.radius)
      for (const { a, b, radius } of channels) {
        const margin = radius + clearance
        if (margin <= 0 || x < Math.min(a.x, b.x) - margin || x > Math.max(a.x, b.x) + margin
          || z < Math.min(a.z, b.z) - margin || z > Math.max(a.z, b.z) + margin) continue
        clearance = Math.min(clearance, segmentDistance(x, z, a, b) - radius)
      }
      const protection = smoothstep(cell * Math.SQRT2, 30, clearance)
      if (!(protection > 0)) continue
      const shape = launchRelief(station, across, y - floor, seed, gully, detail)
      const relief = y + shape.delta * scale
      const sheet = graniteBench(relief / 110, shape.drift, shape.rock * .68, x, relief, z, size) * 110
      // Expose the granite shoulders and talus by eroding around them. Raising
      // the old floor could bury a saved vehicle and make its pose unloadable.
      const basin = version === 2 ? basinCuts(station, across, y - floor, shape.drift) * scale : 0
      const depth = Math.max(0, Math.min(28 * scale, y - sheet + basin))
      const weight = edge * protection * smoothstep(roadCore, roadFeather, roadDistance) * smoothstep(5, 17, y)
      cuts[i] = Math.min(y - 5, depth * weight)
    }
    if (version === 1) gradeErosion(data, cuts, bounds)
    else if (!limitAlpineCutDifferences(data, cuts, bounds)) return
    for (let row = firstZ; row <= lastZ; row++) for (let col = firstX; col <= lastX; col++) {
      const i = row * n + col
      heights[i] -= cuts[i]
    }
  },
}
