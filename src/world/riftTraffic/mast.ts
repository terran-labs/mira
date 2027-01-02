import { wrapCoord } from '../../../shared/wrap'

/** Where the town's relay stands in the world. Its plan is kept in the town's own axes. */
export function mastAt(town: { x: number; z: number; yaw: number }, beacon: { x: number; z: number }, size: number) {
  const c = Math.cos(town.yaw), s = Math.sin(town.yaw)
  return { x: wrapCoord(town.x + c * beacon.x + s * beacon.z, size), z: wrapCoord(town.z + c * beacon.z - s * beacon.x, size) }
}
