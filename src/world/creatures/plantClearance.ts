import { wrapDelta } from '../../../shared/wrap'
import { SceneryOccupancy } from '../terrain/sceneryOccupancy'

/** Metres after scaling. Soft plants have no solid trunk. */
export interface WorldPlant {
  readonly x: number
  readonly z: number
  readonly trunkRadius: number
  readonly reach: number
}

/** Index the seeded plants once per survey. A camp needs the full spread.
 * A walker can brush foliage, but its body must miss every trunk. */
export function plantClearance(size: number, plants: readonly WorldPlant[], part: 'reach' | 'trunkRadius') {
  const discs = new SceneryOccupancy(size)
  for (const p of plants) {
    if (p[part] > 0) discs.register({ x: p.x, z: p.z, radius: p[part], clearance: 0, category: 'plant' })
  }
  const circle = (x: number, z: number, radius: number) => !discs.overlaps(x, z, radius)
  function leg(ax: number, az: number, bx: number, bz: number, radius: number): boolean {
    const dx = wrapDelta(ax, bx, size), dz = wrapDelta(az, bz, size)
    const length2 = dx * dx + dz * dz
    if (!length2) return circle(ax, az, radius)
    const mx = ax + dx / 2, mz = az + dz / 2
    if (circle(mx, mz, radius + Math.sqrt(length2) / 2)) return true
    // Only an occupied bounding circle needs a distance to the segment.
    // Use the copy nearest its midpoint, even if the leg crosses the seam.
    for (const p of plants) {
      if (p[part] <= 0) continue
      const x = wrapDelta(mx, p.x, size), z = wrapDelta(mz, p.z, size)
      const t = Math.max(-.5, Math.min(.5, (x * dx + z * dz) / length2))
      if ((x - t * dx) ** 2 + (z - t * dz) ** 2 < (radius + p[part]) ** 2) return false
    }
    return true
  }
  return { circle, leg }
}
