import type { Terrain, TerrainRoadPath } from '../../world/Terrain'
import { nearestImage } from '../../../shared/wrap'

// The driving policy stays independent of the generator's chosen ford depth. Importing
// generator internals here also enters its roads/generate/lava cycle before constants exist.
const MAX_FORD_DEPTH = 0.4

// Metadata comes from the generated world: disabled fords have no marked spans. Cache
// geometry by the public road array, which terrain replaces when it regenerates.
type Segment = {
  ax: number; az: number; dx: number; dz: number; invLen2: number; radius2: number
  minX: number; maxX: number; minZ: number; maxZ: number
}
const cache = new WeakMap<readonly TerrainRoadPath[], Segment[]>()
const EMPTY: readonly TerrainRoadPath[] = []

/** Only marked, shallow water crossings are safe for wheels. Lava never qualifies. */
export function isRoadFord(
  terrain: Pick<Terrain, 'roadPaths' | 'wrapSize' | 'heightAt' | 'liquidHeightAt' | 'liquidKindAt'>, x: number, z: number,
): boolean {
  const roads = terrain.roadPaths?.() ?? EMPTY
  let segments = cache.get(roads)
  if (!segments) {
    segments = []
    for (const road of roads) for (const ford of road.fords ?? []) {
      if (ford.depth > MAX_FORD_DEPTH || ford.depth <= 0 || ford.start < 0 || ford.end >= road.points.length) continue
      const radius = Math.max(0, road.width / 2 - 1), radius2 = radius * radius
      // Include the bank on each end. A shoreline still fails the usual dry clearance.
      for (let i = Math.max(0, ford.start - 1); i <= ford.end && i + 1 < road.points.length; i++) {
        const a = road.points[i], b = road.points[i + 1]
        const dx = b.x - a.x, dz = b.z - a.z, len2 = dx * dx + dz * dz
        segments.push({
          ax: a.x, az: a.z, dx, dz, invLen2: len2 > 0 ? 1 / len2 : 0, radius2,
          minX: Math.min(a.x, b.x) - radius, maxX: Math.max(a.x, b.x) + radius,
          minZ: Math.min(a.z, b.z) - radius, maxZ: Math.max(a.z, b.z) + radius,
        })
      }
    }
    cache.set(roads, segments)
  }
  if (segments.length === 0) return false
  const wrapSize = terrain.wrapSize
  let onSegment = false
  for (let i = 0; i < segments.length; i++) {
    const s = segments[i]
    const px = wrapSize ? nearestImage(x, s.ax, wrapSize) : x
    if (px < s.minX || px > s.maxX) continue
    const pz = wrapSize ? nearestImage(z, s.az, wrapSize) : z
    if (pz < s.minZ || pz > s.maxZ) continue
    const relX = px - s.ax, relZ = pz - s.az
    let t = s.invLen2 ? (relX * s.dx + relZ * s.dz) * s.invLen2 : 0
    if (t < 0) t = 0
    else if (t > 1) t = 1
    const rx = relX - t * s.dx, rz = relZ - t * s.dz
    if (rx * rx + rz * rz <= s.radius2) { onSegment = true; break }
  }
  if (!onSegment) return false
  const liquid = terrain.liquidHeightAt?.(x, z)
  const ground = terrain.heightAt(x, z)
  if (liquid == null || !Number.isFinite(liquid) || !Number.isFinite(ground) ||
      liquid - ground > MAX_FORD_DEPTH) return false
  const kind = terrain.liquidKindAt?.(x, z)
  if (kind === 'lava' || (liquid > ground && kind !== 'water')) return false
  return true
}
