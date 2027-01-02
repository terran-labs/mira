import { wrapDelta } from '../../../shared/wrap'
import { ARCH_RING_CENTRE_Y, ARCH_RING_OUTER_RADIUS } from '../arch/contract'
import { spaceBaseDiscs, spaceBaseOverhangs } from '../architecture/baseFootprint'
import type { TerrainData } from '../terrain/generate'
import { SceneryOccupancy, type Footprint } from '../terrain/sceneryOccupancy'

type Built = Pick<TerrainData, 'size' | 'spaceBases' | 'arches' | 'architectures' | 'monument' | 'worldArch'>

/**
 * How high the world's own bases, arches, ramps and monument reach at a place, and -Infinity where nothing stands within
 * `berth` metres (#2050). Each counts from the ground to its top, so an animal that travels goes over or around and never
 * in under a deck. From the world's plan, the same for everybody, with the heights the flying bots have.
 */
export function builtHeight(data: Built, berth: number): (x: number, z: number) => number {
  const { size } = data, built = new SceneryOccupancy<Footprint & { top: number }>(size)
  const add = (x: number, z: number, radius: number, top: number) => built.register({ x, z, radius, top, clearance: berth, category: 'built' })
  for (const base of data.spaceBases ?? []) for (const discs of [spaceBaseDiscs(base), spaceBaseOverhangs(base)]) for (const d of discs) add(d.x, d.z, d.r, d.top)
  for (const a of data.arches ?? []) add(a.x, a.z, a.halfSpan + 2 * a.pierRadius, a.y + a.archHeight + a.crownThick)
  for (const a of data.architectures ?? []) add(a.x, a.z, a.radius * a.scale, a.y + 22)
  if (data.monument) add(data.monument.x, data.monument.z, data.monument.radius, data.monument.y + 45)
  if (data.worldArch) {
    const [x, y, z] = data.worldArch.pose.p
    add(x, z, ARCH_RING_OUTER_RADIUS, y + ARCH_RING_CENTRE_Y + ARCH_RING_OUTER_RADIUS)
  }
  // A way asks twice at each place: how high the surface is, and what stands there.
  let atX = NaN, atZ = NaN, top = -Infinity
  return (x, z) => {
    if (x === atX && z === atZ) return top
    atX = x; atZ = z; top = -Infinity
    for (const f of built.candidates(x, z)) {
      if (f.top > top && wrapDelta(x, f.x, size) ** 2 + wrapDelta(z, f.z, size) ** 2 < (f.radius + berth) ** 2) top = f.top
    }
    return top
  }
}
