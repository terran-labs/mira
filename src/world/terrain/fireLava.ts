import { length2D } from './noise'
import { fireRegionAt } from './fireRegions'
import type { TerrainData } from './generate'
import type { LavaPool, LavaRiver, LavaRiverPoint } from './lava'
import { distanceToPolylineCapped } from './raster'

/** A tributary ends inside a moving ribbon. The plan's six metre
 * receiving disc is imaginary. Stopping at its near edge can leave
 * open ground between the two rolled margins. */
export function meetFireRiver(points: LavaRiverPoint[], pool: LavaPool, rivers: LavaRiver[]) {
  const end = points[points.length - 1]
  let nearest = Infinity
  for (const river of rivers) {
    const line = river.points
    for (let i = 1; i < line.length; i++) {
      const a = line[i - 1], b = line[i]
      const dx = b.x - a.x, dz = b.z - a.z
      const len = dx * dx + dz * dz
      if (!len) continue
      const t = Math.min(1, Math.max(0, ((end.x - a.x) * dx + (end.z - a.z) * dz) / len))
      const x = a.x + dx * t, z = a.z + dz * t
      const d = (end.x - x) ** 2 + (end.z - z) ** 2
      if (d >= nearest || d > river.width ** 2) continue
      nearest = d
      pool.x = x
      pool.z = z
      pool.surface = Math.min(end.y, a.y + (b.y - a.y) * t)
    }
  }
  if (!Number.isFinite(nearest)) return
  pool.radius = .25
  // An oblique mouth already in the receiving channel must not turn
  // across the current. Continue along the last tangent in that case.
  const prev = points[points.length - 2]
  const dx = end.x - prev.x, dz = end.z - prev.z
  const run = length2D(dx, dz)
  const along = run ? ((pool.x - end.x) * dx + (pool.z - end.z) * dz) / run : 0
  pool.x = end.x
  pool.z = end.z
  if (along > .5) {
    pool.x += dx * along / run
    pool.z += dz * along / run
    points.push({ x: pool.x, z: pool.z, y: pool.surface })
  } else end.y = pool.surface
}

/** Gather the fall of an existing straight chute into one grid cell.
 * Only lower the bed. Leave the feeding and receiving reaches intact. */
export function cutFireLips(data: TerrainData, rivers: LavaRiver[]) {
  const cuts: { river: LavaRiver; index: number; score: number }[] = []
  const { cell, size, resolution, roadDist } = data
  for (const river of rivers) {
    const a = river.points
    for (let i = 3; i < a.length - 4; i++) {
      const u = a[i - 1], p = a[i], q = a[i + 1], v = a[i + 2]
      const drop = p.y - v.y
      if (v.y < 1 || drop < 6.1 || drop > 15 || p.y > data.layout.summitHeight * .43) continue
      const dx = q.x - p.x, dz = q.z - p.z, len = length2D(dx, dz)
      if (len < cell || (v.x - u.x) * dx + (v.z - u.z) * dz < .96 * len * length2D(v.x - u.x, v.z - u.z)) continue
      if ([u, p, q, v].some(b => roadDist[Math.round((b.z + size / 2) / cell) * resolution
        + Math.round((b.x + size / 2) / cell)] < river.width * .5 + 16)) continue
      if (rivers.some(other => other !== river && distanceToPolylineCapped(other.points, false, p.x, p.z, 32) < 28)) continue
      const { canyon } = fireRegionAt(data, p.x, p.z)
      cuts.push({ river, index: i, score: 5 * canyon + p.y - q.y - Math.abs(drop - 10) * .5 })
    }
  }
  const chosen = new Set<LavaRiver>()
  function cut(river: LavaRiver, i: number) {
    const a = river.points
    const u = a[i - 1], p = a[i], q = a[i + 1], v = a[i + 2]
    const fraction = cell / length2D(q.x - p.x, q.z - p.z)
    q.x = p.x + fraction * (q.x - p.x)
    q.z = p.z + fraction * (q.z - p.z)
    q.y = Math.min(q.y, v.y + .05)
    p.y = Math.min(p.y, q.y + 12)
    u.y = Math.min(u.y, p.y + .05)
  }
  for (const { river, index: i } of cuts.sort((a, b) => b.score - a.score)) {
    if (chosen.has(river)) continue
    cut(river, i)
    // On a steep feeder the shelf below the first plunge can be the
    // only way out. Leave its shoulders bare and seat the glass lower.
    const line = river.points
    const lower = river.tributary && line[i - 2].y - line[i].y > 6
      ? cuts.find(c => c.river === river && c.index >= i + 4) : undefined
    if (lower) cut(river, lower.index)
    river.glassLips = [lower?.index ?? i]
    chosen.add(river)
    if (chosen.size === 4) break
  }
  return chosen
}
