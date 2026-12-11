import { skyFloorHeight } from '../sky/planetaryAtmo'

// Start the handoff before the reference limb reaches an edge of the square tile.
export const ORBITAL_EDGE_START = 0.8

function ramp(t: number): number {
  t = Math.min(1, Math.max(0, t))
  return t * t * (3 - 2 * t)
}

export function orbitalRimBlend(altitude: number, radius: number, reach: number): number {
  if (!(altitude > 0) || !(radius > 0) || !(reach > 0)) return 0
  const edgeAngle = reach / radius
  const limb = Math.acos(radius / (radius + altitude))
  // A nearly flat setting sees past the tile at low altitude. Leave that
  // ground view alone until the camera sees a substantial arc of the globe.
  const orbitalView = ramp((limb - Math.PI / 6) / (Math.PI / 6))
  return orbitalView * ramp((limb / edgeAngle - ORBITAL_EDGE_START) / (1 - ORBITAL_EDGE_START))
}

/** Put the truncated terrain edge inside the globe, including over a depressed sea. */
export function orbitalRimFloor(dry: boolean, lowest: number, sea: number,
  altitude: number, radius: number, reach: number, cell: number): number {
  return skyFloorHeight(dry, lowest, sea, altitude, radius, reach) - cell
}

/** Keep the CPU query on the same vertices as the terrain material. */
export function orbitalRimHeight(y: number, edgeDistance: number, reach: number, blend: number, floor: number): number {
  if (blend === 0 || y <= floor) return y
  const weight = ramp((edgeDistance / reach - ORBITAL_EDGE_START) / (1 - ORBITAL_EDGE_START))
  return y + (floor - y) * weight * blend
}
