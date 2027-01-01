import { length2D } from '../noise'
import type { TerrainStaticObstacle } from '../../Terrain'
import type { LavaRiver, LavaRiverPoint } from '../lava'
import type { BladeCluster, Shelf } from './layout'

export function sillBounds(p: LavaRiverPoint, q: LavaRiverPoint, width: number) {
  const run = length2D(q.x - p.x, q.z - p.z)
  return { x: p.x, z: p.z, radius: length2D(width * .5 + 3.1, Math.max(5, run + 1.6)), topY: p.y + 3 }
}

/** Reserve the whole step even if an edit later buries the fall. */
export function* sillSites(rivers: readonly LavaRiver[] = []) {
  for (const r of rivers) for (const i of r.glassLips ?? []) {
    const p = r.points[i], q = r.points[i + 1]
    if (p && q) yield sillBounds(p, q, r.width)
  }
}

/** Available before meshes exist, including when choosing a landing view.
 * Ground drivers can take a shelf. Flyers must clear its raised edge. */
export function obsidianObstacles(clusters: readonly BladeCluster[], shelves: readonly Shelf[], rivers?: readonly LavaRiver[]): TerrainStaticObstacle[] {
  const out: TerrainStaticObstacle[] = []
  for (const c of clusters) {
    if (!c.blades.length) continue
    out.push({ x: c.x, z: c.z, radius: c.radius, topY: c.ground + Math.max(...c.blades.map(b => b.height)) })
  }
  for (const s of shelves) {
    const d = s.length * 0.5
    out.push({ x: s.x - d * s.dirX, z: s.z - d * s.dirZ,
      radius: length2D(s.width * 0.5 + 4, d), topY: s.ground + s.rise, airOnly: true })
  }
  if (rivers?.length) out.push(...sillSites(rivers))
  return out
}
