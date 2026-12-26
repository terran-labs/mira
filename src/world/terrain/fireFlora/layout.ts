import { wrapCoord } from '../../../../shared/wrap'
import { drain, type SliceStep } from '../../../core/sliced'
import { clearOfPlates, singerClearings } from '../../chime/sites'
import { nearCavern } from '../caves/cavernLayout'
import { bankAt, bankMarginNow, clearOfBanks, type BankSources } from '../lavaBanks'
import { rng, subSeed } from '../noise'
import { SceneryOccupancy, structuralOccupancy } from '../sceneryOccupancy'
import type { HeightSampler } from '../sampler'
import { materializationPointOf } from '../spawn'
import { fireFootprint } from './plantFootprints'
import type { GrottoSite } from '../Grottos'
import { kindProfile, landKinds, plantStack, PlantSpace, seatSteps, stemSpacing, type Slide } from '../plantSpace'
import { reserveMushrooms } from '../plantOrder'
import type { Species } from './plants'
import { spaceBaseDiscs } from '../../architecture/baseFootprint'
import { isFeaturePermitted, resolveBiomeContext } from '../../biomeCanon'

export interface FireSite {
  x: number
  y: number
  z: number
  kind: Species
  scale: number
  yaw: number
}

/** Metres between a plant and the lava. Every bank look keeps less, so only a player's own slider for it can ask for more. */
export const FIRE_BANK_MARGIN = 4

const tallPlant = (kind: Species) => kind === 'araucaria' || kind === 'fern'
export const fireRadius = (kind: Species, scale: number) => scale * (tallPlant(kind) ? 3 : kind === 'cycad' ? 1.65 : 1)

export function firePlantStack(p: FireSite) {
  const id = 'fire:' + p.kind
  return plantStack(kindProfile(id), id, {
    x: p.x, y: p.y - .08 * p.scale, z: p.z, yaw: p.yaw, girth: p.scale, height: p.scale,
  })
}

interface FireOptions { grottos?: readonly GrottoSite[]; unfiltered?: boolean }

/** Reservations are local to this layout. These plants never enter the physics forest. */
export function fireSites(sampler: HeightSampler, liquid: (x: number, z: number) => number, banks: BankSources,
  margin = bankMarginNow(), options: FireOptions = {}) {
  return drain(fireSiteSteps(sampler, liquid, banks, margin, options))
}

/** `fireSites`, a grove at a time (#866). */
export function* fireSiteSteps(sampler: HeightSampler, liquid: (x: number, z: number) => number, banks: BankSources,
  margin: number, options: FireOptions = {}): Generator<SliceStep, FireSite[]> {
  const { data } = sampler,
    sites: FireSite[] = []
  if (!isFeaturePermitted(resolveBiomeContext({ settings: data.settings }), 'flora:fire-flora')) return sites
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
    for (const d of spaceBaseDiscs(base)) reserve(d, d.r + 8)
    if (base.featured) reserve(base.featured, 38)
  }
  for (const cave of data.caves ?? []) reserve(cave, cave.clearRadius + 4)
  for (const cone of [layout.volcano, ...layout.cones]) reserve(cone, cone.calderaRadius + 12)
  // Include the planned river footprint as well as the active, draped strips.
  // A clipped ribbon can otherwise leave a tree in the channel at a lower sea level.
  for (const river of lava.rivers) if (river.source) reserve(river.source, river.source.radius + FIRE_BANK_MARGIN)
  for (const pool of lava.pools) reserve(pool, pool.radius + FIRE_BANK_MARGIN)
  if (lava.lake) reserve(lava.lake, lava.lake.radius + FIRE_BANK_MARGIN)
  const planned = {
    worldSize: size,
    discs: [],
    strips: lava.rivers.map((r) => ({ points: r.points, half: r.width * 0.5 })),
  }
  const normal = { x: 0, y: 1, z: 0 },
    hit = { distance: 0, dirX: 0, dirZ: 0, surface: 0 }
  function rooted(x: number, z: number, tall: boolean, radius: number) {
    const y = sampler.heightAt(x, z)
    if (!Number.isFinite(y) || y - liquid(x, z) < 1.3 || sampler.normalAt(x, z, normal).y < (tall ? 0.85 : 0.93))
      return null
    if (occupied.overlaps(x, z, radius, Math.max(3, data.cell * 0.75)) || nearCavern(data, x, z, 8 + radius))
      return null
    const reach = FIRE_BANK_MARGIN + radius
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
    const tall = tallPlant(kind)
    const scale = (tall ? 0.85 : 0.68) + random() * 0.52
    const radius = fireRadius(kind, scale)
    if (planted.overlaps(x, z, radius)) return
    const y = rooted(x, z, tall, radius)
    if (y === null) return
    sites.push({ x, y, z, kind, scale, yaw: random() * Math.PI * 2 })
    planted.register({ x, z, radius, category: kind, clearance: 0 })
  }
  // Trail-like bands across the flanks. Leave open country between groves.
  const reach = Math.min(size * 0.48, layout.islandRadius * 1.25)
  const groups = Math.min(110, Math.max(16, Math.round(reach / 11)))
  for (let i = 0; i < groups; i++) {
    yield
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
    yield
    const points = river.points
    for (let i = 0; i < points.length - 1; i += Math.max(1, Math.floor(points.length / 48))) {
      const p = points[i],
        q = points[i + 1]
      const theta = Math.atan2(q.z - p.z, q.x - p.x)
      for (const side of [-1, 1]) {
        const off = side * (river.width * 0.5 + FIRE_BANK_MARGIN + 3 + random() * 9)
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
    if (i % 32 === 0) yield
    const p = sites[i]
    if (p.kind !== 'araucaria' && p.kind !== 'fern') continue
    for (const kind of ['fern', 'cycad', 'rosette', 'rosette'] as const) {
      const angle = p.yaw + random() * Math.PI
      const r = kind === 'fern' ? 8 + random() * 6 : 4 + random() * 5
      plant(p.x + r * Math.cos(angle), p.z + r * Math.sin(angle), kind)
    }
  }
  // Last, and never inside plant(): a plant refused there would move every one after it (#1095).
  const clear = clearOfPlates(data, sites, p => fireFootprint(p).reach)
  const paths = singerClearings(data)
  function besidePaths(p: FireSite) {
    const { reach } = fireFootprint(p)
    return paths.every(c => (p.x-c.x)**2 + (p.z-c.z)**2 >= (c.radius+reach)**2)
  }
  const wild = paths.length ? clear.filter(besidePaths) : clear
  // A player's wider bank hides plants only after everyone has planned the same forest.
  const sees = (left: FireSite[]) => margin > FIRE_BANK_MARGIN ? clearOfBanks(left, p => fireRadius(p.kind, p.scale), margin, banks, planned) : left
  if (options.unfiltered) return sees(wild)

  const space = new PlantSpace(size)
  reserveMushrooms(space, options.grottos ?? [], data.seed)
  const stems = stemSpacing(wild, size, p => fireRadius(p.kind, p.scale), fireRadius('fern', .85 + .52))
  const slide: Slide<FireSite> = {
    accepted: stems.accepted,
    moved(site, x, z) {
      if (stems.overlaps(site, x, z)) return null
      const y = rooted(x, z, tallPlant(site.kind), fireRadius(site.kind, site.scale))
      if (y === null) return null
      const next = { ...site, x, y, z }
      if (!besidePaths(next) || !clearOfPlates(data, [next], p => fireFootprint(p).reach).length) return null
      return next
    },
  }
  return sees(yield* seatSteps(wild, landKinds.fire, p => p.kind, firePlantStack, space, slide))
}
