import type { TerrainStaticObstacle } from '../../Terrain'
import type { BladeCluster, Shelf } from './layout'

/** Available before meshes exist, including when choosing a landing view.
 * Ground drivers can take a shelf. Flyers must clear its raised edge. */
export function obsidianObstacles(clusters: readonly BladeCluster[], shelves: readonly Shelf[]): TerrainStaticObstacle[] {
  const out: TerrainStaticObstacle[] = []
  for (const c of clusters) {
    if (!c.blades.length) continue
    out.push({ x: c.x, z: c.z, radius: c.radius, topY: c.ground + Math.max(...c.blades.map(b => b.height)) })
  }
  for (const s of shelves) {
    const d = s.length * 0.5
    out.push({ x: s.x - d * Math.sin(s.heading), z: s.z - d * Math.cos(s.heading),
      radius: Math.hypot(s.width * 0.5 + 4, d), topY: s.ground + s.rise, airOnly: true })
  }
  return out
}
