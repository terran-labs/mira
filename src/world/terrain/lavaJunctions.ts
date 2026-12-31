import type { BufferGeometry } from 'three/webgpu'
import { distanceToPolylineCapped } from './raster'
import type { TerrainData } from './generate'
import type { LavaRiver } from './lava'

// A skirt can cross the *side* of another ribbon well before the centre
// reaches its mouth. Put both sides of every overlap in the common sea
// pattern, then ease back into downstream motion over the next ten metres.
// Include the tucked skirt and one coarse row beyond the nominal channel.
const apron = 6
const run = 10

/** Bake only surface weights. Never move a vertex or modify the drape. */
export function joinLava(geometry: BufferGeometry, data: TerrainData, river: LavaRiver, sea: number) {
  if (!data.fireRegions || data.settings.look !== 0 || !(data.size > 0)) return geometry
  const { size } = data
  const p = geometry.getAttribute('position'), c = geometry.getAttribute('confluence')
  for (let i = 0; i < p.count; i++) {
    // Leave the signed flight time and feeder distance intact.
    if (c.getX(i) < 0 || c.getY(i) <= 0 || c.getX(i) === 1) continue
    const x = p.getX(i), z = p.getZ(i)
    // The skirt can reach sea level before the centre of the row.
    let t = (p.getY(i) - sea - .3) * .5
    for (const other of data.lava.rivers) {
      if (t <= 0) break
      if (river === other) continue
      const radius = other.width * .5 + apron, cap = radius + run
      const b = other.bounds
      // Rivers are continuous in their own tile. Query just the images
      // inside the expanded bounds, using the carver's segment index.
      const x0 = x + size * Math.ceil((b.minX - cap - x) / size)
      if (x0 > b.maxX + cap) continue
      const z0 = z + size * Math.ceil((b.minZ - cap - z) / size)
      for (let v = z0; v <= b.maxZ + cap; v += size) for (let u = x0; u <= b.maxX + cap; u += size) {
        const d = distanceToPolylineCapped(other.points, false, u, v, cap)
        t = Math.min(t, (d - radius) / run)
      }
    }
    if (t < 1) c.setX(i, t <= 0 ? 1 : Math.max(c.getX(i), 1 - t * t * (3 - 2 * t)))
  }
  return geometry
}
