/** Where star-blooms stand along the Mire's shore, by one water level. */
import { Vector3 } from 'three/webgpu'
import { wrapCoord } from '../../../../shared/wrap'
import { spaceBaseDiscs } from '../../architecture/baseFootprint'
import { isFeaturePermitted, resolveBiomeContext } from '../../biomeCanon'
import { forestOccupancy } from '../forest'
import { rng } from '../noise'
import type { HeightSampler } from '../sampler'
import { structuralOccupancy } from '../sceneryOccupancy'
import { materializationPointOf } from '../spawn'

export type Site = { x: number; z: number }
export type WaterLevel = (x: number, z: number) => number

/** Placement stays independent of camera distance and the state of the flower. `clear` keeps a bloom out of what stands there already. */
export function bloomSites(sampler: HeightSampler, water: WaterLevel, grottos: readonly Site[], clear?: (x: number, z: number) => boolean) {
  const { data } = sampler
  const sites: (Site & { y: number; yaw: number; scale: number; phase: number; response: number })[] = []
  if (!isFeaturePermitted(resolveBiomeContext({ settings: data.settings }), 'flora:mire-star-blooms')) return sites
  const occupied = structuralOccupancy(data), forest = forestOccupancy(data)
  function reserve(p: Site, radius: number) {
    occupied.register({ x: p.x, z: p.z, radius, category: 'star-bloom clearance', clearance: 0 })
  }
  reserve(materializationPointOf(sampler), 42)
  for (const base of data.spaceBases ?? []) {
    for (const d of spaceBaseDiscs(base)) reserve(d, d.r + 10)
    if (base.featured) reserve(base.featured, 36)
  }
  for (const g of grottos) reserve(g, 32)

  const random = rng(data.seed ^ 0x802), size = data.size
  const normal = new Vector3()
  function plant(x: number, z: number, margin: number) {
    const y = sampler.heightAt(x, z)
    const depth = water(x, z) - y
    if (!(depth >= -margin && depth <= .7) || sampler.normalAt(x, z, normal).y < .98) return false
    if (occupied.overlaps(x, z, 3, 3) || forest.overlaps(x, z, 3) || clear?.(x, z) === false) return false
    const site = { x, y: y - .075, z, yaw: random() * Math.PI * 2, scale: .86 + random() * .16,
      phase: random() * Math.PI * 2, response: 0 }
    sites.push(site)
    reserve(site, 1)
    return true
  }
  // Scatter the first root along a shoreline, then follow its bank into the clearing.
  const want = Math.min(36, Math.max(6, Math.round(size / 75)))
  for (let i = 0, clusters = 0; i < 6000 && clusters < want; i++) {
    const x = size * (random() - .5), z = size * (random() - .5)
    if (!plant(x, z, i < 4500 ? .45 : 1.6)) continue
    clusters++
    for (let j = 0, count = 1; j < 12 && count < 4; j++) {
      const a = random() * Math.PI * 2, r = 7 + random() * 12
      if (plant(wrapCoord(x + r * Math.cos(a), size), wrapCoord(z + r * Math.sin(a), size), 1.8)) count++
    }
  }
  return sites
}
