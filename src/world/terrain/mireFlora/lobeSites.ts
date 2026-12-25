import { Vector3 } from 'three/webgpu'
import { wrapCoord, wrapDistance } from '../../../../shared/wrap'
import { nearEnclosurePlan } from '../caves/enclosurePlan'
import { forestOccupancy } from '../forest'
import { rng } from '../noise'
import type { HeightSampler } from '../sampler'
import { structuralOccupancy } from '../sceneryOccupancy'
import { materializationPointOf } from '../spawn'
import { bloomSites } from '../starBloom/StarBlooms'
import type { Site, Water } from './grove'
import type { LobeKind } from './lobes'

export interface LobeSite {
  kind: LobeKind
  variant?: number
  x: number; y: number; z: number
  scale: number; yaw: number; radius: number
  /** The ground where the foot runs into it, as a plane: its height at the plant, and its climb a metre along x and z. */
  bed?: { y: number; dx: number; dz: number }
}

const tau = 2 * Math.PI

/** Reserve the existing flora first. A sparse clearing stays sparse if its
 * neighbours have already taken the space. Count mushrooms, not grottos. */
export function lobeSites(sampler: HeightSampler, level: Water, grottos: readonly Site[],
  flora: readonly (Site & { scale: number })[]) {
  const sites: LobeSite[] = []
  const mushrooms = grottos.reduce((n, g) => n + (g.plants?.length ?? 0), 0)
  // At most 19 pads and 12 trees. Even a world with every stand in view
  // then costs at most 12,080 triangles at the far budgets.
  const target = Math.min(31, Math.floor(mushrooms / 2))
  if (!target) return sites
  const { data } = sampler, { size } = data
  const random = rng(data.seed ^ 0x568)
  const occupied = structuralOccupancy(data), forest = forestOccupancy(data)
  const reserve = ({ x, z }: Site, radius: number) =>
    occupied.register({ x, z, radius, category: 'Mire crowns', clearance: 0 })
  reserve(materializationPointOf(sampler), 42)
  for (const pad of data.layout.spawns) reserve(pad, 42)
  for (const g of grottos) reserve(g, 40)
  for (const p of flora) reserve(p, 5.2 * p.scale)
  for (const p of bloomSites(sampler, level, grottos)) reserve(p, 4 * p.scale)
  const normal = new Vector3()
  let spreading = (data.seed >>> 0) % 3
  function plant(x: number, z: number) {
    const tree = Math.round((sites.length + 1) * .4) !== Math.round(sites.length * .4)
    const scale = .82 + random() * .24, radius = (tree ? 10 : 5.3) * scale
    const y = sampler.heightAt(x, z), height = y - level(x, z)
    if (!(height > 2 && height < 24) || sampler.normalAt(x, z, normal).y < .992
      || occupied.overlaps(x, z, radius, 2) || forest.overlaps(x, z, radius, 2)
      || nearEnclosurePlan(data, x, z, radius + 4, y)) return false
    for (let j = 0; j < 12; j++) {
      const a = j * tau / 12, dx = Math.cos(a), dz = Math.sin(a)
      const px = x + dx * radius, pz = z + dz * radius
      const reach = (tree ? 3.6 : 2.3) * scale
      if (!(sampler.heightAt(px, pz) > level(px, pz) + .4)
        || Math.abs(sampler.heightAt(x + dx * reach, z + dz * reach) - y) > .28 * scale) return false
    }
    const site: LobeSite = { kind: tree ? 'catcher' : 'ripple', x, z, y: y - .04, scale, radius, yaw: random() * tau }
    // Read round the line where the skirt meets the earth, so the plane is right there and not only at the middle.
    const r = (tree ? 2.4 : 1.1) * scale
    const e = sampler.heightAt(x + r, z), w = sampler.heightAt(x - r, z), s = sampler.heightAt(x, z + r), n = sampler.heightAt(x, z - r)
    site.bed = { y: (e + w + s + n) / 4, dx: (e - w) / (2 * r), dz: (s - n) / (2 * r) }
    if (tree) site.variant = spreading++ % 3
    sites.push(site)
    reserve(site, radius)
    return true
  }

  const centres: Site[] = []
  for (let i = 0; i < 3000 && sites.length < target; i++) {
    const x = size * (random() - .5), z = size * (random() - .5)
    if (centres.some(p => wrapDistance(x, z, p.x, p.z, size) < 90) || !plant(x, z)) continue
    centres.push({ x, z })
    const end = Math.min(target, sites.length + 3 + Math.floor(3 * random()))
    for (let j = 0; j < 60 && sites.length < end; j++) {
      const a = random() * tau, r = 14 + 21 * random()
      plant(wrapCoord(x + r * Math.cos(a), size), wrapCoord(z + r * Math.sin(a), size))
    }
  }
  return sites
}
