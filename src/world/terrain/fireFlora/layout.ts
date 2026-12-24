import { wrapCoord, wrapDelta } from '../../../../shared/wrap'
import { nearCavern } from '../caves/cavernLayout'
import { bankAt, bankMarginNow, type BankSources } from '../lavaBanks'
import { rng, subSeed } from '../noise'
import { SceneryOccupancy, structuralOccupancy } from '../sceneryOccupancy'
import type { HeightSampler } from '../sampler'
import { materializationPointOf } from '../spawn'
import { PlantSpace, kindProfile, plantStack, seatInOrder, standingMushrooms, type PlantStack, type Slide } from '../plantSpace'
import { grow, species, type Species } from './plants'

export interface FireSite {
  x: number
  y: number
  z: number
  kind: Species
  scale: number
  yaw: number
}

/** A Volcanic plant's room (plantSpace.ts), as FireFlora stands it: sunk 0.08 of its scale, one scale both ways. */
export function firePlantStack(site: FireSite): PlantStack {
  const id = 'fire:' + site.kind
  return plantStack(kindProfile(id, () => grow(site.kind, 0, 802)), id, {
    x: site.x, y: site.y - 0.08 * site.scale, z: site.z, yaw: site.yaw, girth: site.scale, height: site.scale,
  })
}

/**
 * Reservations are local to this layout. These plants never enter the physics forest.
 * `unfiltered` returns every plant the layout planted, clashes included (the census's "before").
 */
export function fireSites(
  sampler: HeightSampler, liquid: (x: number, z: number) => number, banks: BankSources,
  options: { unfiltered?: boolean; space?: PlantSpace } = {},
) {
  const { data } = sampler,
    sites: FireSite[] = []
  if (data.settings.look !== 0) return sites
  const { size, layout, lava } = data
  const random = rng(subSeed(data.seed, 802))
  const occupied = structuralOccupancy(data)
  // The setback for roads and structures would leave the understory bare
  // if it were also applied between neighbouring plants.
  const planted = new SceneryOccupancy(size)
  function reserve(p: { x: number; z: number }, radius: number) {
    occupied.register({ x: p.x, z: p.z, radius, category: 'Fire clearance', clearance: 0 })
  }
  const arrival = materializationPointOf(sampler)
  reserve(arrival, 38)
  for (const base of data.spaceBases ?? []) {
    reserve(base, Math.max(base.footprintRadius, base.gradeRadius ?? 0, base.plinthRadius) + 8)
    if (base.featured) reserve(base.featured, 38)
  }
  for (const cave of data.caves ?? []) reserve(cave, cave.clearRadius + 4)
  for (const cone of [layout.volcano, ...layout.cones]) reserve(cone, cone.calderaRadius + 12)
  const margin = Math.max(4, bankMarginNow())
  // Include the planned river footprint as well as the active, draped strips.
  // A clipped ribbon can otherwise leave a tree in the channel at a lower sea level.
  for (const river of lava.rivers) if (river.source) reserve(river.source, river.source.radius + margin)
  for (const pool of lava.pools) reserve(pool, pool.radius + margin)
  if (lava.lake) reserve(lava.lake, lava.lake.radius + margin)
  const planned = {
    worldSize: size,
    discs: [],
    strips: lava.rivers.map((r) => ({ points: r.points, half: r.width * 0.5 })),
  }
  const normal = { x: 0, y: 1, z: 0 },
    hit = { distance: 0, dirX: 0, dirZ: 0, surface: 0 }
  const isTall = (kind: Species) => kind === 'araucaria' || kind === 'fern'
  /** The disc a plant keeps from its own layout's neighbours. */
  const radiusOf = (kind: Species, scale: number) => scale * (isTall(kind) ? 3 : kind === 'cycad' ? 1.65 : 1)
  /** The ground's height where a plant of this size may root, or null: dry, flat enough, clear of structures, caverns and lava. */
  function rooted(x: number, z: number, tall: boolean, radius: number): number | null {
    const y = sampler.heightAt(x, z)
    if (!Number.isFinite(y) || y - liquid(x, z) < 1.3 || sampler.normalAt(x, z, normal).y < (tall ? 0.85 : 0.93))
      return null
    if (occupied.overlaps(x, z, radius, Math.max(3, data.cell * 0.75)) || nearCavern(data, x, z, 8 + radius))
      return null
    const reach = margin + radius
    if (bankAt(banks, x, z, reach, hit) || bankAt(planned, x, z, reach, hit)) return null
    // Check the entire root neighbourhood against the actual sea and inland surface.
    for (let i = 0; i < 8; i++) {
      const ax = x + reach * Math.cos((i * Math.PI) / 4),
        az = z + reach * Math.sin((i * Math.PI) / 4)
      if (sampler.heightAt(ax, az) - liquid(ax, az) < 0.45) return null
    }
    return y
  }
  function plant(rawX: number, rawZ: number, kind: Species) {
    const x = wrapCoord(rawX, size),
      z = wrapCoord(rawZ, size)
    const scale = (isTall(kind) ? 0.85 : 0.68) + random() * 0.52
    const radius = radiusOf(kind, scale)
    if (planted.overlaps(x, z, radius)) return
    const y = rooted(x, z, isTall(kind), radius)
    if (y === null) return
    sites.push({ x, y, z, kind, scale, yaw: random() * Math.PI * 2 })
    planted.register({ x, z, radius, category: kind, clearance: 0 })
  }
  // Trail-like bands across the flanks. Leave open country between groves.
  const reach = Math.min(size * 0.48, layout.islandRadius * 1.25)
  const groups = Math.min(110, Math.max(16, Math.round(reach / 11)))
  for (let i = 0; i < groups; i++) {
    const a = random() * Math.PI * 2,
      r = reach * Math.sqrt(random())
    const x = i === 0 ? arrival.x : Math.cos(a) * r,
      z = i === 0 ? arrival.z : Math.sin(a) * r
    const angle = random() * Math.PI * 2,
      c = Math.cos(angle),
      s = Math.sin(angle)
    for (let j = 0; j < 52; j++) {
      const along = (random() - 0.5) * 176
      const across = (j % 2 ? 1 : -1) * (5 + random() * 20) + Math.sin(along * 0.041) * 11
      const roll = random()
      plant(
        x + c * along - s * across,
        z + s * along + c * across,
        roll < 0.36 ? 'araucaria' : roll < 0.66 ? 'fern' : roll < 0.85 ? 'cycad' : 'rosette',
      )
    }
  }
  // Follow both banks out of the caldera, including the pool at the mouth.
  for (const river of lava.rivers) {
    const points = river.points
    for (let i = 0; i < points.length - 1; i += Math.max(1, Math.floor(points.length / 48))) {
      const p = points[i],
        q = points[i + 1]
      const theta = Math.atan2(q.z - p.z, q.x - p.x)
      for (const side of [-1, 1]) {
        const off = side * (river.width * 0.5 + margin + 3 + random() * 9)
        const x = p.x - off * Math.sin(theta),
          z = p.z + off * Math.cos(theta)
        plant(x, z, 'rosette')
        plant(x + 6 * Math.cos(theta), z + 6 * Math.sin(theta), random() < 0.55 ? 'cycad' : 'fern')
      }
    }
  }
  // Short, irregular fans of new growth in the shelter of the taller crowns.
  // Visit only the first generation so growth cannot recurse across the map.
  for (let i = 0, n = sites.length; i < n; i++) {
    const p = sites[i]
    if (p.kind !== 'araucaria' && p.kind !== 'fern') continue
    for (const kind of ['fern', 'cycad', 'rosette', 'rosette'] as const) {
      const angle = p.yaw + random() * Math.PI
      const r = kind === 'fern' ? 8 + random() * 6 : 4 + random() * 5
      plant(p.x + r * Math.cos(angle), p.z + r * Math.sin(angle), kind)
    }
  }
  if (options.unfiltered) return sites
  // Issue 1016: the layout above is exactly what it always was, its one random stream untouched.
  // Only now are the plants seated, the larger kinds first (the species list's own order:
  // araucaria, tree fern, cycad, rosette). One that cuts through another kind slides clear onto
  // ground `plant` would have taken, no closer to its neighbours than `plant` allows, and is
  // dropped only if it cannot.
  //
  // On this world the mushrooms stand first (the lead, 24 December 2026): this code loads on demand
  // after the grottos are built, so these plants yield to them and not the other way round.
  const space = options.space ?? new PlantSpace(size)
  for (const mushroom of standingMushrooms.get(data) ?? []) space.stand(mushroom)
  const slide: Slide<FireSite> = {
    moved(site, x, z) {
      const radius = radiusOf(site.kind, site.scale)
      const y = rooted(x, z, isTall(site.kind), radius)
      if (y === null) return null
      for (const other of sites) {
        if (other === site) continue
        const reach = radius + radiusOf(other.kind, other.scale)
        const dx = wrapDelta(x, other.x, size), dz = wrapDelta(z, other.z, size)
        if (dx * dx + dz * dz < reach * reach) return null
      }
      return { ...site, x, y, z }
    },
  }
  return seatInOrder(sites, species, site => site.kind, firePlantStack, space, slide)
}
