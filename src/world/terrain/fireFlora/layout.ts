import { wrapCoord } from '../../../../shared/wrap'
import { drain, type SliceStep } from '../../../core/sliced'
import { clearOfPlates, singerClearings } from '../../chime/sites'
import { nearCavern } from '../caves/cavernLayout'
import { bankAt, bankMarginNow, type BankSources } from '../lavaBanks'
import type { TerrainData } from '../generate'
import { laidOnceSteps, madeGround, standing, type WaterIn } from '../madeGround'
import { rng, subSeed } from '../noise'
import { ROAD_FLAT_HALF } from '../roadConstants'
import { SceneryOccupancy, structuralOccupancy } from '../sceneryOccupancy'
import type { HeightSampler } from '../sampler'
import { materializationPointOf } from '../spawn'
import { fireFootprint } from './plantFootprints'
import type { Species } from './plants'
import { spaceBaseDiscs } from '../../architecture/baseFootprint'

export interface FireSite {
  x: number
  y: number
  z: number
  kind: Species
  scale: number
  yaw: number
}

const isTall = (kind: Species) => kind === 'araucaria' || kind === 'fern'
const rootRadius = (kind: Species, scale: number) => scale * (isTall(kind) ? 3 : kind === 'cycad' ? 1.65 : 1)
/** Every lava river's planned channel, as something to keep off. */
const channels = (data: TerrainData): BankSources =>
  ({ worldSize: data.size, discs: [], strips: data.lava.rivers.map((r) => ({ points: r.points, half: r.width * 0.5 })) })

/** The least metres between a plant and the lava. Every bank look keeps less, so only the slider for it can ask for more. */
export const FIRE_BANK_MARGIN = 4

const hit = { distance: 0, dirX: 0, dirZ: 0, surface: 0 }
const offBank = (banks: BankSources, margin: number) => (p: FireSite) => !bankAt(banks, p.x, p.z, margin + rootRadius(p.kind, p.scale), hit)

const laidIn = (now: HeightSampler, water: WaterIn, margin: number) => {
  const made = madeGround(now)
  return laidOnceSteps(now, `fire ${margin}`, () => layFire(made, (x, z) => water(x, z, made.data), margin))
}

/** The plants a Fire world was made with, off its own rivers of lava: nothing a player pours or digs takes one from this list. */
export const fireLaid = (now: HeightSampler, water: WaterIn, margin: number): FireSite[] => drain(fireLaidSteps(now, water, margin))

/** `fireLaid`, a grove at a time (#866). */
export const fireLaidSteps = (now: HeightSampler, water: WaterIn, margin: number): Generator<SliceStep, FireSite[]> =>
  laidOnceSteps(now, `fire off the lava ${margin}`, function* () { return (yield* laidIn(now, water, margin)).filter(offBank(channels(madeGround(now).data), margin)) })

/** The plants of a Fire world, on its ground as it now is (madeGround.ts). The lava as drawn (`banks`) takes what stands in its way. */
export function fireSites(now: HeightSampler, water: WaterIn, banks: BankSources, margin = Math.max(FIRE_BANK_MARGIN, bankMarginNow())): FireSite[] {
  return drain(fireSiteSteps(now, water, banks, margin))
}

/** `fireSites`, a grove at a time (#866). */
export function* fireSiteSteps(now: HeightSampler, water: WaterIn, banks: BankSources, margin: number): Generator<SliceStep, FireSite[]> {
  const laid = (yield* laidIn(now, water, margin)).filter(offBank(banks, margin)), clear = now.data.made ? laid.filter(offBank(channels(now.data), margin)) : laid
  return standing(now, water, clear, (p) => {
    const radius = rootRadius(p.kind, p.scale)
    return { radius: margin + radius, up: isTall(p.kind) ? 0.85 : 0.93, dry: 1.3, road: ROAD_FLAT_HALF + radius + Math.max(3, now.data.cell * 0.75) }
  })
}

/** Reservations are local to this layout. These plants never enter the physics forest. */
function* layFire(sampler: HeightSampler, liquid: (x: number, z: number) => number, margin: number): Generator<SliceStep, FireSite[]> {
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
    for (const d of spaceBaseDiscs(base)) reserve(d, d.r + 8)
    if (base.featured) reserve(base.featured, 38)
  }
  for (const cave of data.caves ?? []) reserve(cave, cave.clearRadius + 4)
  for (const cone of [layout.volcano, ...layout.cones]) reserve(cone, cone.calderaRadius + 12)
  // Include the planned river footprint as well as the active, draped strips.
  // A clipped ribbon can otherwise leave a tree in the channel at a lower sea level.
  for (const river of lava.rivers) if (river.source) reserve(river.source, river.source.radius + margin)
  for (const pool of lava.pools) reserve(pool, pool.radius + margin)
  if (lava.lake) reserve(lava.lake, lava.lake.radius + margin)
  const planned = channels(data)
  const normal = { x: 0, y: 1, z: 0 },
    hit = { distance: 0, dirX: 0, dirZ: 0, surface: 0 }
  function plant(rawX: number, rawZ: number, kind: Species) {
    const x = wrapCoord(rawX, size),
      z = wrapCoord(rawZ, size)
    const tall = isTall(kind)
    const scale = (tall ? 0.85 : 0.68) + random() * 0.52
    const radius = rootRadius(kind, scale)
    if (planted.overlaps(x, z, radius)) return
    const y = sampler.heightAt(x, z)
    if (!Number.isFinite(y) || y - liquid(x, z) < 1.3 || sampler.normalAt(x, z, normal).y < (tall ? 0.85 : 0.93))
      return
    if (occupied.overlaps(x, z, radius, Math.max(3, data.cell * 0.75)) || nearCavern(data, x, z, 8 + radius))
      return
    const reach = margin + radius
    if (bankAt(planned, x, z, reach, hit)) return
    // Check the entire root neighbourhood against the actual sea and inland surface.
    for (let i = 0; i < 8; i++) {
      const ax = x + reach * Math.cos((i * Math.PI) / 4),
        az = z + reach * Math.sin((i * Math.PI) / 4)
      if (sampler.heightAt(ax, az) - liquid(ax, az) < 0.45) return
    }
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
  if (!paths.length) return clear
  // The plates and both walking paths are well inside the world seam.
  return clear.filter(p => {
    const { reach } = fireFootprint(p)
    return paths.every(c => (p.x-c.x)**2 + (p.z-c.z)**2 >= (c.radius+reach)**2)
  })
}
