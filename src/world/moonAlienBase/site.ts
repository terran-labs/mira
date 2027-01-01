import { wrapCoord, wrapDistance } from '../../../shared/wrap'
import { drain, type SliceStep } from '../../core/sliced'
import type { HeightSampler, Vec3Like } from '../terrain/sampler'
import { designedArrival } from '../terrain/spawn'
import { orbitsAlpine } from '../terrain/worldTraits'
import type { TerrainLandmark } from '../Terrain'

export const deck = 13, lip = 22
/** How far from its middle the base asks the ground for anything, m. */
export const GROUND_ASKED = 43
export function alienMark({ x, z }: Vec3Like): TerrainLandmark {
  return { x, z, kind: 'base', baseKind: 'alien', color: '#73f5e6' }
}

/** Start at the opposite corner of the wrapped tile. Favour level regolith
 * within a short drive of that point over grading a second human terrace. */
export function alienSite(ground: HeightSampler, stone?: Vec3Like | null): Vec3Like | null {
  return drain(alienSiteSteps(ground, stone))
}

/** `alienSite`, a few rows of the world at a time: a brush stroke looks for it while the game goes on (#1557). */
export function* alienSiteSteps(ground: HeightSampler, stone?: Vec3Like | null): Generator<SliceStep, Vec3Like | null> {
  const data = ground.data
  if (!orbitsAlpine(data)) return null
  const { size, cell, resolution, roadDist, heights } = data
  const home = designedArrival(ground)
  const bases = data.spaceBases ?? []
  const avoid = [
    ...data.layout.spawns.map(p => ({ ...p, radius: 70 })),
    ...bases.map(b => ({ ...b, radius: Math.max(b.footprintRadius, b.gradeRadius ?? 0) })),
    ...(data.caverns ?? []).map(c => ({ x: c.centreX, z: c.centreZ, radius: c.clearRadius })),
    ...(data.caves ?? []).map(c => ({ ...c, radius: c.clearRadius })),
    ...(data.arches ?? []).map(a => ({ ...a, radius: a.halfSpan })),
    ...(data.architectures ?? []).map(a => ({ ...a, radius: a.radius * a.scale })),
    ...(data.monument ? [data.monument] : []),
    ...(stone ? [{ ...stone, radius: 160 }] : []),
  ]
  const half = size / 2, target = Math.min(1850, size * .685)
  const index = (x: number, z: number) => {
    const col = Math.round((wrapCoord(x, size) + half) / cell)
    const row = Math.round((wrapCoord(z, size) + half) / cell)
    return row * resolution + col
  }
  let best: Vec3Like | null = null, least = Infinity
  const step = Math.max(2, Math.round(size / (160 * cell)))
  for (let row = 0; row < resolution - 1; row += step) {
    if (row % (8 * step) === 0) yield
    const z = row * cell - half
    for (let col = 0; col < resolution - 1; col += step) {
      const x = col * cell - half, at = row * resolution + col
      if (roadDist[at] < 56) continue
      const distance = (p: { x: number; z: number }) => wrapDistance(x, z, p.x, p.z, size)
      const far = Math.min(distance(home), bases.length ? distance(bases[0]) : Infinity)
      const travelCost = Math.abs(far - target) / 65
      if (far < target * .79 || travelCost >= least || avoid.some(p => distance(p) < p.radius + 58)) continue
      // Inspect the actual grid vertices, including one cell past the rim.
      // This bounds the ground between samples too, since Rapier uses triangles.
      let high = heights[at], low = high, outerHigh = high, outerLow = high
      const reach = Math.ceil(GROUND_ASKED / cell)
      for (let i = -reach; i <= reach; i++) for (let j = -reach; j <= reach; j++) {
        const r2 = (i * i + j * j) * cell * cell
        if (r2 > GROUND_ASKED ** 2) continue
        const h = heights[index(x + i * cell, z + j * cell)]
        if (r2 <= (deck + 1.42 * cell) ** 2) {
          high = Math.max(high, h)
          low = Math.min(low, h)
        }
        outerLow = Math.min(outerLow, h)
        outerHigh = Math.max(outerHigh, h)
      }
      const cost = travelCost + 4 * (high - low) + .8 * (outerHigh - outerLow)
      if (cost >= least) continue
      least = cost
      best = { x, y: high + .18, z }
    }
  }
  return best
}
