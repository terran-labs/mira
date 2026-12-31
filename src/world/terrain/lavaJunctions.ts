import type { BufferGeometry } from 'three/webgpu'
import { wrapDelta } from '../../../shared/wrap'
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
  if (!data.fireRegions || data.settings.look !== 0) return geometry
  const { size } = data
  const p = geometry.getAttribute('position'), c = geometry.getAttribute('confluence')
  // Bucket nearby segments once per ribbon, including their wrapped images.
  // The common case is a single empty bin lookup per vertex.
  const n = Math.max(1, Math.ceil(size / 32)), scale = n / size
  const key = (x: number, z: number) => ((x % n + n) % n) + n * ((z % n + n) % n)
  type Reach = { x: number; z: number; dx: number; dz: number; inv: number; radius: number }
  const bins = new Map<number, Reach[]>()
  for (const other of data.lava.rivers) {
    if (other === river) continue
    const radius = other.width * .5 + apron
    for (let i = 1; i < other.points.length; i++) {
      const { x, z } = other.points[i - 1], b = other.points[i]
      const dx = wrapDelta(x, b.x, size), dz = wrapDelta(z, b.z, size)
      const reach = { x, z, dx, dz, inv: 1 / (dx * dx + dz * dz || 1), radius }
      const pad = radius + run
      const x0 = Math.floor((x + Math.min(0, dx) - pad) * scale), x1 = Math.floor((x + Math.max(0, dx) + pad) * scale)
      const z0 = Math.floor((z + Math.min(0, dz) - pad) * scale), z1 = Math.floor((z + Math.max(0, dz) + pad) * scale)
      for (let j = z0; j <= z1; j++) for (let k = x0; k <= x1; k++) {
        const id = key(k, j), bin = bins.get(id)
        if (bin) bin.push(reach)
        else bins.set(id, [reach])
      }
    }
  }
  for (let i = 0; i < p.count; i++) {
    // These two components carry the flight time and feeder distance
    // instead of a blend on every fitted section.
    if (c.getX(i) < 0 || c.getY(i) <= 0 || c.getX(i) === 1) continue
    const x = p.getX(i), z = p.getZ(i)
    let t = (p.getY(i) - sea - .3) * .5
    const bin = bins.get(key(Math.floor(x * scale), Math.floor(z * scale)))
    if (bin) for (const r of bin) {
      const a = wrapDelta(r.x, x, size), b = wrapDelta(r.z, z, size)
      const u = Math.max(0, Math.min(1, (a * r.dx + b * r.dz) * r.inv))
      const dx = a - u * r.dx, dz = b - u * r.dz
      t = Math.min(t, (Math.sqrt(dx * dx + dz * dz) - r.radius) / run)
      if (t <= 0) break
    }
    if (t < 1) c.setX(i, t <= 0 ? 1 : Math.max(c.getX(i), 1 - t * t * (3 - 2 * t)))
  }
  return geometry
}
