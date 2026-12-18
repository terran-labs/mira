import { graniteBench } from './alpineGranite'
import { alpineTurnout } from './alpineTurnout'
import { alpineValleyActive } from './alpineValley'
import type { TerrainData, TerrainPass } from './generate'
import { perlin, smoothstep, subSeed } from './noise'
import { PAD_SURFACE_RADIUS, ROAD_FLAT_HALF, ROAD_SHOULDER } from './roadConstants'
import { KIND_ALPINE } from './settings'

type Point = { x: number; z: number }
type Disc = Point & { radius: number }
type Channel = { a: Point; b: Point; radius: number }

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

function segmentDistance(x: number, z: number, a: Point, b: Point): number {
  const dx = b.x - a.x, dz = b.z - a.z, den = dx * dx + dz * dz
  const t = den > 0 ? Math.max(0, Math.min(1, ((x - a.x) * dx + (z - a.z) * dz) / den)) : 0
  return Math.hypot(x - a.x - t * dx, z - a.z - t * dz)
}

function reservedLand(data: TerrainData, launch: Point, reach: number) {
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
  reserve(launch, PAD_SURFACE_RADIUS + 6)
  for (const pad of data.layout.spawns) reserve(pad, PAD_SURFACE_RADIUS + 6)
  for (const pool of data.lava.pools) reserve(pool, pool.radius + 8)
  if (data.lava.lake) reserve(data.lava.lake, data.lava.lake.radius + 12)
  for (const river of data.lava.rivers) {
    reserve(river.pool, river.pool.radius + 8)
    if (river.source) reserve(river.source, river.source.radius + 8)
    const radius = river.width * .5 + 10
    for (let i = 1; i < river.points.length; i++) {
      const a = image(river.points[i - 1]), b = image(river.points[i], a)
      if (segmentDistance(launch.x, launch.z, a, b) < reach + radius + 32) channels.push({ a, b, radius })
    }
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
  return { discs, channels }
}

/** Opt-in generation on the same heightfield used by the collider, render mesh and forest. */
export const alpineLandformPass: TerrainPass = {
  name: 'alpineLandform',
  run(data) {
    if (data.settings.kind !== KIND_ALPINE || data.settings.alpineAscent !== 1) return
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
    for (let row = firstZ; row <= lastZ; row++) for (let col = firstX; col <= lastX; col++) {
      const i = row * n + col, y = heights[i], x = col * cell - half, z = row * cell - half
      const dx = x - launch.x, dz = z - launch.z, r = Math.hypot(dx, dz)
      if (r >= reach || roadDist[i] <= roadCore || y <= 5) continue
      const station = (dx * inlandX + dz * inlandZ) / scale
      const across = (dz * inlandX - dx * inlandZ) / scale
      const bounds = smoothstep(reach, reach * .72, r) * smoothstep(2 * cell, 42 + cell, half - Math.max(Math.abs(x), Math.abs(z)))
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
      const delta = Math.max(-28 * scale, Math.min(0, sheet - y - 9 * scale))
      const weight = bounds * protection * smoothstep(roadCore, roadCore + 31, roadDist[i]) * smoothstep(5, 17, y)
      heights[i] = Math.max(5, y + delta * weight)
    }
  },
}
