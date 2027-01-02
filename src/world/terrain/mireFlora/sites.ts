/** Where the Mire's trees, pads and lotuses may stand by one water level. `planting.ts` says which level is asked. */
import { Vector3 } from 'three/webgpu'
import { wrapCoord } from '../../../../shared/wrap'
import { spaceBaseDiscs } from '../../architecture/baseFootprint'
import { isFeaturePermitted, resolveBiomeContext } from '../../biomeCanon'
import { nearEnclosurePlan } from '../caves/enclosurePlan'
import { forestOccupancy } from '../forest'
import { rng } from '../noise'
import { PlantSpace, kindProfile, landKinds, plantStack, seatInOrder, stemSpacing } from '../plantSpace'
import type { HeightSampler } from '../sampler'
import { reserveMireRampLanes, SceneryOccupancy, structuralOccupancy } from '../sceneryOccupancy'
import { materializationPointOf } from '../spawn'
import type { Kind } from './flora'

export type Water = (x: number, z: number) => number
export type Site = { x: number; z: number; plants?: readonly unknown[] }
export type Plant = Site & { y: number; kind: Kind; scale: number; yaw: number; floating: boolean }
const tau = 2 * Math.PI
const nearby = [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [-1, -1], [1, -1], [-1, 1]] as const
const floats = (kind: Kind) => kind === 'lotus' || kind === 'pad'
/** The room a plant keeps to itself, metres. */
export const stem = (kind: Kind, scale: number) => (floats(kind) ? 1.73 : kind === 'lantern' ? 2.5 : 4.3) * scale

// The widest lobe reaches 1.57 * 1.042 metres. Check both the rim and an
// inner ring so a narrow spit of land cannot hide between centre and rim.
export function poolFits(sampler: HeightSampler, level: Water, x: number, z: number, y: number, scale: number) {
  const depth = y - sampler.heightAt(x, z)
  if (!(depth >= .35 && depth <= 4)) return false
  for (const r of [.87, 1.73]) for (let j = 0; j < 12; j++) {
    const px = x + r * scale * Math.cos(j * tau / 12)
    const pz = z + r * scale * Math.sin(j * tau / 12)
    const water = level(px, pz)
    if (!(Math.abs(water - y) < .08 && water - sampler.heightAt(px, pz) >= .35)) return false
  }
  return true
}

export function mirePlantStack(p: Plant) {
  const id = 'mire:' + p.kind
  return plantStack(kindProfile(id), id, { ...p, girth: p.scale, height: p.scale })
}

export function mireSites(sampler: HeightSampler, level: Water, grottos: readonly Site[], unfiltered = false) {
  const { data } = sampler, { size } = data
  const sites: Plant[] = []
  if (!isFeaturePermitted(resolveBiomeContext({ settings: data.settings }), 'flora:mire-flora')) return sites
  const occupied = structuralOccupancy(data, [], undefined, 'defer'), forest = forestOccupancy(data)
  const reserve = (p: Site, radius: number) =>
    occupied.register({ x: p.x, z: p.z, radius, category: 'Mire flora', clearance: 0 })
  reserve(materializationPointOf(sampler), 42)
  for (const pad of data.layout.spawns) reserve(pad, 42)
  for (const base of data.spaceBases ?? []) {
    for (const d of spaceBaseDiscs(base)) reserve(d, d.r + 12)
    if (base.featured) reserve(base.featured, 36)
  }
  for (const g of grottos) reserve(g, 28)
  const planted = new SceneryOccupancy(size)
  const random = rng(data.seed ^ 0x802a)
  const normal = new Vector3()
  function dry(x: number, z: number, ground: number, water: number) {
    return ground - water >= 1.9 && ground - water <= 20 && sampler.normalAt(x, z, normal).y >= .964
  }
  function space(x: number, z: number, radius: number, ground: number, gap: number) {
    return !occupied.overlaps(x, z, radius, gap) && !forest.overlaps(x, z, radius)
      && !nearEnclosurePlan(data, x, z, radius + 4, ground)
  }
  function place(x: number, z: number, kind: Kind) {
    const floating = floats(kind)
    const ground = sampler.heightAt(x, z), water = level(x, z)
    // Leave the immediate shoreline for the star-blooms.
    if (!Number.isFinite(water) || (floating ? water - ground < .75 || water - ground > 4
      : !dry(x, z, ground, water))) return false
    const scale = kind === 'lantern' ? .72 + random() * .5 : kind === 'pad' ? .46 + random() * .53 : .72 + random() * .28
    const radius = stem(kind, scale), gap = floating ? .45 : 2
    if (!space(x, z, radius, ground, gap) || planted.overlaps(x, z, radius, gap)) return false
    if (floating && !poolFits(sampler, level, x, z, water, scale)) return false
    const plant = { x, y: floating ? water : ground - .04, z, kind, scale, yaw: random() * tau, floating }
    sites.push(plant)
    planted.register({ x, z, radius, category: 'Mire flora', clearance: 0 })
    return true
  }

  // Find shallow pools first and follow their banks uphill. The second pass
  // plants independent swaths so drier clearings also carry the tall canopy.
  const target = Math.min(70, Math.max(8, Math.round(size / 39)))
  for (const pools of [true, false]) {
    for (let i = 0, groups = 0; i < 6500 && groups < target; i++) {
      const x = size * (random() - .5), z = size * (random() - .5)
      if (!place(x, z, pools ? 'lotus' : 'spire')) continue
      groups++
      for (let j = 0, n = 0; j < 60 && n < 10; j++) {
        const pad = pools && j < 12
        const r = pad ? 3 + 6 * random() : 8 + 26 * random(), a = tau * random()
        const kind = pad ? (j % 3 ? 'pad' : 'lotus') : (['lantern', 'crown', 'spire'] as const)[j % 3]
        if (place(wrapCoord(x + r * Math.cos(a), size), wrapCoord(z + r * Math.sin(a), size), kind)) n++
      }
    }
  }
  // Draw the same grove before clearing the ramps. A rejected seed must not
  // move the next grove or change the pads that share its random stream.
  reserveMireRampLanes(data, occupied)
  const radius = (p: Plant) => stem(p.kind, p.scale)
  function besideLane(p: Plant): Plant | null {
    const r = radius(p)
    if (p.floating || !occupied.overlaps(p.x, p.z, r, 2)) return p
    // Try nearby ground on both sides. Keep every unblocked stem in place.
    for (let d = 4; d <= 36; d += 4) {
      for (const [dx, dz] of nearby) {
        const x = wrapCoord(p.x + dx * d, size), z = wrapCoord(p.z + dz * d, size)
        const ground = sampler.heightAt(x, z)
        if (!dry(x, z, ground, level(x, z)) || !space(x, z, r, ground, 2) || planted.overlaps(x, z, r, 2)) continue
        planted.register({ x, z, radius: r, category: 'Mire flora', clearance: 0 })
        return { ...p, x, y: ground - .04, z }
      }
    }
    return null
  }
  const clear = sites.map(besideLane).filter((p): p is Plant => p !== null)
  if (unfiltered) return clear
  const stems = stemSpacing(clear, size, radius, 4.3 + 2)
  return seatInOrder(clear, landKinds.mire, p => p.kind, mirePlantStack, new PlantSpace(size), {
    accepted: stems.accepted,
    moved(p, x, z) {
      if (stems.overlaps(p, x, z, radius(p) + 2)) return null
      const ground = sampler.heightAt(x, z)
      if (!dry(x, z, ground, level(x, z)) || !space(x, z, radius(p), ground, 2)) return null
      return { ...p, x, y: ground - .04, z }
    },
  })
}
