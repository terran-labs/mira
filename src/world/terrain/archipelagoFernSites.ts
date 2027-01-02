/** Pure deterministic Archipelago cascade fern stand placement extracted from ArchipelagoFerns.ts. */
import { isFeaturePermitted, resolveBiomeContext } from '../biomeCanon'
import { nearEnclosurePlan } from './caves/enclosurePlan'
import { lavaSurfaceAt } from './lava'
import { laidOnce, madeGround, standing } from './madeGround'
import { rng, subSeed } from './noise'
import { distanceToPolyline } from './raster'
import type { HeightSampler } from './sampler'
import { sampleGrid } from './surface'

export const FERNS_PER_STAND = 14

export interface FernSite { x: number; y: number; z: number; scale: number; yaw: number }

/**
 * Compute deterministic giant fern grove stands flanking Archipelago cascade shelf banks.
 * Keeps every fern dry above shelf/river water, clear of roads and drivable corridors, and
 * outside the open waterfall channel so sightlines stay unobstructed.
 */
export function fernSites(now: HeightSampler, plan = laidOnce(now, 'ferns', () => layFerns(madeGround(now)))): FernSite[][] {
  return plan.map((sites, i) => standing(now, `ferns ${i}`, (x, z, world) => lavaSurfaceAt(world.lava, x, z, 0), sites, () => ({ radius: 1.5, up: 0, dry: 0.22, road: 18 })))
    .filter(sites => sites.length > 0)
}

export function layFerns(ground: HeightSampler): FernSite[][] {
  const data = ground.data
  if (!isFeaturePermitted(resolveBiomeContext({ settings: data.settings }), 'flora:archipelago-ferns') || !data.settings.archipelagoCascades) return []
  const river = data.lava.rivers.find(r => r.cascade)
  if (!river) return []
  const next = rng(subSeed(data.seed, 572))
  const channelClear = river.width * 0.5 + 2.2
  return data.lava.pools.filter(p => p.cascadeShelf).map(pool => {
    const near = [...river.points].sort((a, b) => Math.hypot(a.x - pool.x, a.z - pool.z) - Math.hypot(b.x - pool.x, b.z - pool.z))[0]
    const i = river.points.indexOf(near)
    const a = river.points[Math.max(0, i - 1)], b = river.points[Math.min(river.points.length - 1, i + 1)]
    const angle = Math.atan2(b.z - a.z, b.x - a.x)
    const sites: FernSite[] = []
    for (let n = 0; n < 56 && sites.length < FERNS_PER_STAND; n++) {
      const side = n % 2 ? -1 : 1
      const az = angle + side * (Math.PI / 2 + (next() - 0.5) * 1.35)
      const radius = pool.radius * (0.96 + next() * 0.58)
      const x = pool.x + Math.cos(az) * radius, z = pool.z + Math.sin(az) * radius
      const y = ground.heightAt(x, z), scale = 1.35 + next() * 1.02
      const water = lavaSurfaceAt(data.lava, x, z, 0)
      if (y < Math.max(pool.surface + 0.22, water + 0.22) || y > pool.surface + 6.5) continue
      if (distanceToPolyline(river.points, false, x, z) < channelClear) continue
      if (sampleGrid(data, data.roadDist, x, z) < 18 || sites.some(q => Math.hypot(q.x - x, q.z - z) < 3.4)) continue
      // Never in a cave's mouth or lane (#705), nor under a spring hood's vault (#724).
      if (nearEnclosurePlan(data, x, z, 6, y)) continue
      sites.push({ x, y, z, scale, yaw: next() * Math.PI * 2 })
    }
    return sites
  }).filter(sites => sites.length > 0)
}
