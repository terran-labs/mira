import { wrapCoord } from '../../../shared/wrap'
import type { TerrainData } from '../terrain/generate'
import type { Road, RoadPoint } from '../terrain/roads'
import { HeightSampler } from '../terrain/sampler'
import type { RaceCrater } from './raceCrater'
import { roadPieces } from './roadPieces'

const RUN_X = 63,
  RUN_Z = 122
export const LAUNCH_LENGTH = Math.sqrt(RUN_X * RUN_X + RUN_Z * RUN_Z)
export const LAUNCH_FADE = 10

// Release at the tangent taken by the buggy. Both the tyre marks and the
// guide lights follow that straight until the roll over the lip.
export function launchPoint(c: RaceCrater, t: number, side = 0) {
  const u = 80 + RUN_X * t - (RUN_Z / LAUNCH_LENGTH) * side,
    v = -49 + RUN_Z * t + (RUN_X / LAUNCH_LENGTH) * side
  return { x: c.x + c.dx * u - c.hand * c.dz * v, z: c.z + c.dz * u + c.hand * c.dx * v }
}

function lines(c: RaceCrater, ground: HeightSampler) {
  const point = (x: number, z: number) => ({ x, y: ground.heightAt(x, z), z })
  const ring: RoadPoint[] = [],
    exit: RoadPoint[] = [],
    approach: RoadPoint[] = []
  const radius = c.radius - 25
  // Drawing only. The worker has already shaped and sealed the collider.
  for (let i = 0; i <= 144; i++) {
    const a = (2 * Math.PI * i) / 144
    ring.push(point(c.x + radius * Math.cos(a), c.z + radius * Math.sin(a)))
  }
  for (let i = 0; i <= 34; i++) {
    const p = launchPoint(c, i / 34)
    exit.push(point(p.x, p.z))
  }
  const spur = c.spur
  if (spur) {
    const n = 1 + Math.floor(spur.length / 4)
    for (let i = n; i >= 0; i--) {
      const d = (spur.length * i) / n
      approach.push(point(spur.x + spur.dx * d, spur.z + spur.dz * d))
    }
    // Merge the higher tangent into the rolling line over the next bend.
    const x = spur.x - c.x,
      z = spur.z - c.z,
      r = Math.sqrt(x * x + z * z)
    for (let i = 1; i <= 14; i++) {
      const t = i / 14,
        a = t * 0.55,
        h = r + (radius - r) * t * t * (3 - 2 * t)
      approach.push(
        point(
          c.x + h * ((x / r) * Math.cos(a) - spur.dx * Math.sin(a)),
          c.z + h * ((z / r) * Math.cos(a) - spur.dz * Math.sin(a)),
        ),
      )
    }
  }
  return { ring, exit, approach }
}

// The distant road field lives on the terrain grid. Stamp only segments'
// neighbourhoods, using the same continuous coordinates across tile seams.
function stamp(data: TerrainData, dist: Float32Array, points: RoadPoint[], fade = false) {
  const { size, cell, resolution: n } = data,
    m = n - 1
  const end = points[points.length - 1]
  for (let k = 1; k < points.length; k++) {
    const a = points[k - 1],
      b = points[k],
      dx = b.x - a.x,
      dz = b.z - a.z
    const x = (wrapCoord(a.x, size) + size / 2) / cell,
      z = (wrapCoord(a.z, size) + size / 2) / cell
    const den = dx * dx + dz * dz
    if (!den) continue
    const segment = Math.sqrt(den)
    const span = (22 + segment) / cell
    const toLip = fade ? ((end.x - a.x) * dx + (end.z - a.z) * dz) / segment : Infinity
    for (let j = Math.floor(z - span); j <= z + span; j++)
      for (let i = Math.floor(x - span); i <= x + span; i++) {
        const u = (i - x) * cell,
          v = (j - z) * cell
        const t = Math.min(1, Math.max(0, (u * dx + v * dz) / den))
        let d = (u - dx * t) ** 2 + (v - dz * t) ** 2
        // Let the track mask feather back to sand over the final ten
        // metres. Use projected distance so the two verges fade together.
        if (fade) {
          const remaining = toLip - (u * dx + v * dz) / segment
          const fadeDistance = Math.max(0, LAUNCH_FADE - remaining) * 0.65
          d += fadeDistance * fadeDistance
        }
        const idx = ((j + m) % m) * n + ((i + m) % m)
        if (d < dist[idx] * dist[idx]) dist[idx] = Math.sqrt(d)
      }
  }
}

const painted = new WeakMap<TerrainData, { roads: Road[]; roadDist: Float32Array }>()

/** Use the existing Rift track surface without grading the loop flat or
 * extending the town's navigation routes through the launch. */
export function raceTracks(data: TerrainData) {
  if (!data.raceCrater) return data
  let result = painted.get(data)
  if (!result) {
    const roads = data.roads.slice(),
      roadDist = data.roadDist.slice()
    const ground = new HeightSampler(data)
    const { ring, exit, approach } = lines(data.raceCrater, ground)
    for (const path of [ring, exit, approach]) {
      if (!path.length) continue
      const launch = path === exit
      stamp(data, roadDist, path, launch)
      // The close field already feathers the surface around a path end.
      // Put its last tyre imprint halfway through the distant fade.
      if (launch) {
        const t = 1 - (LAUNCH_FADE * 0.5) / LAUNCH_LENGTH
        const p = launchPoint(data.raceCrater, t)
        path.splice(Math.floor(t * (path.length - 1)) + 1, path.length, { ...p, y: ground.heightAt(p.x, p.z) })
      }
      roads.push(...roadPieces(path, data.size))
    }
    const n = data.resolution
    for (let i = 0; i < n; i++) roadDist[i * n + n - 1] = roadDist[i * n]
    roadDist.set(roadDist.subarray(0, n), n * (n - 1))
    result = { roads, roadDist }
    painted.set(data, result)
  }
  return result
}
