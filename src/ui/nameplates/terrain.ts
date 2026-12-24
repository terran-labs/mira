import { RAPIER, GROUP_PROJECTILE, GROUP_TERRAIN, groups } from '../../core/physics'
import type { Point } from './occlusion'
/** Reuse the existing physics terrain, not a mesh traversal or a new network query. */
export function terrainOcclusion(world: RAPIER.World): (from: Point, to: Point) => boolean {
  const ray = new RAPIER.Ray({ x: 0, y: 0, z: 0 }, { x: 0, y: 0, z: 1 })
  const filterFlags = RAPIER.QueryFilterFlags.EXCLUDE_SENSORS
  const filterGroups = groups(GROUP_PROJECTILE, GROUP_TERRAIN)
  return (from, to) => {
    const dx = to.x - from.x, dy = to.y - from.y, dz = to.z - from.z
    const lenSq = dx * dx + dy * dy + dz * dz
    if (!Number.isFinite(lenSq)) return true
    if (lenSq < 0.01) return false
    const length = Math.sqrt(lenSq)
    const invLen = 1 / length
    ray.origin.x = from.x; ray.origin.y = from.y; ray.origin.z = from.z
    ray.dir.x = dx * invLen; ray.dir.y = dy * invLen; ray.dir.z = dz * invLen
    return world.castRay(ray, length, true, filterFlags, filterGroups) !== null
  }
}
