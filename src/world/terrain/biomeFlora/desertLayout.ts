/** Keep a curved driving lane through each grove. All vegetation is visual only. */
import { wrapCoord, wrapDelta } from '../../../../shared/wrap'
import { archPierPositions } from '../archLayout'
import { nearCavern } from '../caves/cavernLayout'
import { SPAWN_BLEND_RADIUS, type TerrainData } from '../generate'
import { laidOnceSteps, madeGround, standing, type WaterIn } from '../madeGround'
import { hash2, smoothstep, subSeed } from '../noise'
import { distanceToPolylineCapped } from '../raster'
import { PAD_VEGETATION_CLEAR, ROAD_FLAT_HALF } from '../roadConstants'
import type { HeightSampler } from '../sampler'
import { structuralOccupancy } from '../sceneryOccupancy'
import { designedArrival } from '../spawn'
import { drain, type SliceStep } from '../../../core/sliced'
import { PlantSpace, kindProfile, landKinds, plantStack, seatSteps, type Slide } from '../plantSpace'
import type { Species } from './desertSpecies'
import { spaceBaseDiscs } from '../../architecture/baseFootprint'
import { isFeaturePermitted, resolveBiomeContext } from '../../biomeCanon'

/** Desert biome look index (`terrain.look === 1`, `palettes.ts`). */
export const LOOK_DESERT = 1

export interface DesertFloraSite {
  readonly x: number
  readonly y: number
  readonly z: number
  readonly yaw: number
  readonly girth: number
  readonly height: number
  readonly tint: number
  readonly species: Species
  readonly groveId: number
}

export interface DesertGroveCenter {
  readonly x: number
  readonly z: number
  readonly radius: number
  readonly corridorAngle: number
  readonly kind: 'arrival' | 'oasis' | 'bench'
}

const targetGroves = 18, shoreGroves = 9
const plantsPerGrove = { arrival: 28, oasis: 24, bench: 20 }

// One arrival grove at most. Oases fill the remaining shore slots, then benches fill the gaps.
const shore = Math.max(plantsPerGrove.oasis, plantsPerGrove.bench)
export const MAX_DESERT_PLANTS = Math.max(plantsPerGrove.arrival, shore)
  + (shoreGroves - 1) * shore + (targetGroves - shoreGroves) * plantsPerGrove.bench

export interface DesertFloraLayout {
  readonly sites: readonly DesertFloraSite[]
  readonly groves: readonly DesertGroveCenter[]
}

export function desertPlantStack(site: DesertFloraSite) {
  const id = 'desert:' + site.species
  return plantStack(kindProfile(id), id, site)
}

function sinkOf(species: Species): number {
  return species === 'Sunvault' ? .34 : species === 'Ember Harp' ? .18 : .075
}

function fromCorridor(lx: number, lz: number, cosine: number, sine: number) {
  const along = lx * cosine + lz * sine
  return Math.abs(-lx * sine + lz * cosine - Math.sin(along * 0.065) * 4.5)
}

const EMPTY_LAYOUT: DesertFloraLayout = { sites: [], groves: [] }

const ROAD_CLEAR = ROAD_FLAT_HALF + 8.5
const PAD_CLEAR = Math.max(38, SPAWN_BLEND_RADIUS * 0.65, PAD_VEGETATION_CLEAR + 10)
const GROVE_MIN_SEP = 130
const CORRIDOR_HALF_WIDTH = 7.5 // >= 15 m wide open drivable swath through every grove!
const spacing = { Sunvault: 7.5, 'Ember Harp': 4.2, Dawnwheel: 3.6, Windbells: 2.1 }
const MIN_DRY_Y = 2.2

const unit = (h: number, shift = 0): number => ((h >>> shift) & 1023) / 1023

function riverEdgeDistance(data: TerrainData, x: number, z: number, within: number): number {
  let best = Infinity
  const rivers = data.lava.rivers
  for (let i = 0; i < rivers.length; i++) {
    const r = rivers[i]
    const b = r.bounds
    if (x < b.minX - within || x > b.maxX + within || z < b.minZ - within || z > b.maxZ + within) continue
    const halfW = r.width * 0.5
    const cap = (best < within ? best : within) + halfW
    const d = distanceToPolylineCapped(r.points, false, x, z, cap) - halfW
    if (d < best) best = d
  }
  return best
}

/** `unfiltered` keeps the plants that cut through one another. `space` is the plants already standing; these are seated into it. */
interface DesertOptions { unfiltered?: boolean; space?: PlantSpace }
type WetIn = (x: number, z: number, world: TerrainData) => boolean

/** What was laid on the world as it was made, as the ground now carries it. */
function carriedDesert(now: HeightSampler, laid: DesertFloraLayout, water?: WaterIn): DesertFloraLayout {
  const sites = standing(now, 'desert', water ?? (() => 0), laid.sites as DesertFloraSite[], () => ({ radius: 2.2, up: 0.78, dry: 1.1, road: ROAD_CLEAR }))
  return sites === laid.sites ? laid : { ...laid, sites }
}

function layOnMade(now: HeightSampler, water?: WaterIn, wet?: WetIn, options?: DesertOptions) {
  const ground = madeGround(now), made = ground.data
  return layDesertFlora(made, ground, water && ((x, z) => water(x, z, made)), wet && ((x, z) => wet(x, z, made)), options)
}

/** The plants and the room they took as the world was made, which the mushrooms are laid round (madeGround.ts). */
export function* settleDesertFlora(now: HeightSampler, water?: WaterIn, wet?: WetIn): Generator<SliceStep, { space: PlantSpace; layout: DesertFloraLayout }> {
  const laid = yield* laidOnceSteps(now, 'desert', function* () {
    const space = new PlantSpace(now.data.size)
    return { space, layout: yield* layOnMade(now, water, wet, { space }) }
  })
  return { space: laid.space, layout: carriedDesert(now, laid.layout, water) }
}

/** A Desert world's plants, on its ground as it now is (madeGround.ts). */
export function buildDesertFloraLayout(_data: TerrainData, now: HeightSampler, water?: WaterIn, wet?: WetIn, options?: DesertOptions): DesertFloraLayout {
  return options ? carriedDesert(now, drain(layOnMade(now, water, wet, options)), water) : drain(settleDesertFlora(now, water, wet)).layout
}

/**
 * Compute deterministic Desert vegetation groves and drivable-corridor plant sites.
 * Returns an empty layout immediately for any non-Desert biome (`look !== LOOK_DESERT`).
 */
function* layDesertFlora(
  data: TerrainData,
  sampler: HeightSampler,
  liquidTop?: (x: number, z: number) => number,
  wet?: (x: number, z: number) => boolean,
  options: DesertOptions = {},
): Generator<SliceStep, DesertFloraLayout> {
  if (!isFeaturePermitted(resolveBiomeContext({ settings: data.settings }), 'flora:desert-flora')) return EMPTY_LAYOUT

  const size = data.size
  const half = size * 0.5
  const invCell = 1 / data.cell
  const seed = subSeed(data.seed, 802)
  const occupancy = structuralOccupancy(data)
  const islandReach = data.layout.islandRadius * 1.05
  const islandReachSq = islandReach * islandReach

  const spawns: { x: number; z: number }[] = [...data.layout.spawns]
  // The world's own bearing, not the way this player faces: that follows live settings, and every player's grove has the same solid trunks.
  yield
  const arrival = designedArrival(sampler)
  yield
  spawns.push({ x: arrival.x, z: arrival.z })

  const exclusions: { x: number; z: number; r2: number }[] = []
  for (const sb of data.spaceBases ?? []) {
    if (sb.featured) exclusions.push({ x: sb.featured.x, z: sb.featured.z, r2: 38 ** 2 })
    for (const d of spaceBaseDiscs(sb)) exclusions.push({ x: d.x, z: d.z, r2: (d.r + 10) ** 2 })
  }
  for (const c of data.caves ?? []) {
    const r = c.clearRadius + 6
    exclusions.push({ x: c.x, z: c.z, r2: r * r })
  }
  if (data.monument) {
    const r = data.monument.radius + 10
    exclusions.push({ x: data.monument.x, z: data.monument.z, r2: r * r })
  }
  for (const a of data.arches ?? []) {
    const pr = a.pierRadius + 6
    for (const pier of archPierPositions(a)) exclusions.push({ x: pier.x, z: pier.z, r2: pr * pr })
  }

  const lake = data.lava.lake
  const pools = data.lava.pools
  const nBuf = { x: 0, y: 0, z: 0 }

  const roadDistAt = (x: number, z: number): number => {
    const row = Math.min(data.resolution - 1, Math.max(0, Math.round((z + half) * invCell)))
    const col = Math.min(data.resolution - 1, Math.max(0, Math.round((x + half) * invCell)))
    return data.roadDist[row * data.resolution + col] ?? 999
  }

  const rockMaskAt = (x: number, z: number): number => {
    const row = Math.min(data.resolution - 1, Math.max(0, Math.round((z + half) * invCell)))
    const col = Math.min(data.resolution - 1, Math.max(0, Math.round((x + half) * invCell)))
    return data.volcanic[row * data.resolution + col] ?? 0
  }

  const isDryClearSite = (x: number, z: number, extraPad = 0): { ok: boolean; y: number } => {
    if (x * x + z * z > islandReachSq) return { ok: false, y: 0 }
    const y = sampler.heightAt(x, z)
    if (!Number.isFinite(y) || y < MIN_DRY_Y) return { ok: false, y }
    if (wet?.(x, z)) return { ok: false, y }
    const liq = liquidTop ? liquidTop(x, z) : 0
    if (y < liq + 1.1) return { ok: false, y }
    if (sampler.normalAt(x, z, nBuf).y < 0.78) return { ok: false, y }
    if (roadDistAt(x, z) < ROAD_CLEAR + extraPad) return { ok: false, y }

    for (let i = 0; i < spawns.length; i++) {
      const dx = wrapDelta(x, spawns[i].x, size)
      const dz = wrapDelta(z, spawns[i].z, size)
      const r = PAD_CLEAR + extraPad
      if (dx * dx + dz * dz < r * r) return { ok: false, y }
    }
    for (let i = 0; i < exclusions.length; i++) {
      const e = exclusions[i]
      const dx = wrapDelta(x, e.x, size)
      const dz = wrapDelta(z, e.z, size)
      if (dx * dx + dz * dz < e.r2) return { ok: false, y }
    }
    if (nearCavern(data, x, z, 18)) return { ok: false, y }
    if (lake) {
      const dx = wrapDelta(x, lake.x, size)
      const dz = wrapDelta(z, lake.z, size)
      if (y < lake.surface + 1.2 && dx * dx + dz * dz < (lake.radius + 8) ** 2) return { ok: false, y }
    }
    for (let i = 0; i < pools.length; i++) {
      const p = pools[i]
      const dx = wrapDelta(x, p.x, size)
      const dz = wrapDelta(z, p.z, size)
      if (dx * dx + dz * dz < (p.radius + 5) ** 2) return { ok: false, y }
    }
    if (riverEdgeDistance(data, x, z, 6) < 5) return { ok: false, y }
    if (occupancy.overlaps(x, z, 2.2 + extraPad, 1.5)) return { ok: false, y }
    return { ok: true, y }
  }

  const groves: DesertGroveCenter[] = []
  const groveClearOfOthers = (x: number, z: number, minSep: number): boolean => {
    for (let i = 0; i < groves.length; i++) {
      const dx = wrapDelta(x, groves[i].x, size)
      const dz = wrapDelta(z, groves[i].z, size)
      if (dx * dx + dz * dz < minSep * minSep) return false
    }
    return true
  }

  // 1. Scenic Arrival Sightline Grove (~58 to 96 m from arrival pad, clear of pad & roads)
  for (let attempt = 0; attempt < 48; attempt++) {
    if (attempt % 16 === 0) yield
    const h = hash2(attempt, 11, seed)
    const ang = arrival.heading + (attempt % 2 === 0 ? 1 : -1) * (0.28 + unit(h) * 1.45)
    const dist = 58 + unit(h, 10) * 38
    const gx = wrapCoord(arrival.x + Math.sin(ang) * dist, size)
    const gz = wrapCoord(arrival.z + Math.cos(ang) * dist, size)
    const check = isDryClearSite(gx, gz, 2)
    if (!check.ok) continue
    groves.push({
      x: gx,
      z: gz,
      radius: 34,
      corridorAngle: Math.atan2(gz - arrival.z, gx - arrival.x),
      kind: 'arrival',
    })
    break
  }

  // Follow the dry shore of each oasis.
  if (lake) {
    for (let k = 0; k < 4; k++) {
      const h = hash2(k, 23, seed)
      const ang = (k / 4) * Math.PI * 2 + unit(h) * 0.9
      const dist = lake.radius + 16 + unit(h, 10) * 18
      const gx = wrapCoord(lake.x + Math.cos(ang) * dist, size)
      const gz = wrapCoord(lake.z + Math.sin(ang) * dist, size)
      if (!groveClearOfOthers(gx, gz, 65)) continue
      if (!isDryClearSite(gx, gz).ok) continue
      groves.push({
        x: gx,
        z: gz,
        radius: 32,
        corridorAngle: ang + Math.PI * 0.5,
        kind: 'oasis',
      })
    }
  }
  for (let pi = 0; pi < pools.length && groves.length < shoreGroves; pi++) {
    const pool = pools[pi]
    for (let k = 0; k < 10; k++) {
      const h = hash2(pi, 37 + k, seed)
      const ang = unit(h) * Math.PI * 2
      const dist = pool.radius + 16 + unit(h, 10) * 16
      const gx = wrapCoord(pool.x + Math.cos(ang) * dist, size)
      const gz = wrapCoord(pool.z + Math.sin(ang) * dist, size)
      if (!groveClearOfOthers(gx, gz, 90)) continue
      if (!isDryClearSite(gx, gz).ok) continue
      groves.push({
        x: gx,
        z: gz,
        radius: 30,
        corridorAngle: ang + Math.PI * 0.5,
        kind: 'oasis',
      })
      break
    }
  }

  // 3. Sandstone-Bench / Rock-Margin & Dune-Valley Groves (respecting #763 open dune spaces)
  const candidates: { x: number; z: number; score: number; angle: number }[] = []
  const ringSteps = 180
  for (let i = 0; i < ringSteps; i++) {
    if (i % 24 === 0) yield
    const h = hash2(i, 71, seed)
    const h2 = hash2(i, 73, seed)
    const ang = unit(h) * Math.PI * 2
    const r = Math.sqrt(0.06 + unit(h, 10) * 0.88) * data.layout.islandRadius * 0.96
    const gx = wrapCoord(Math.cos(ang) * r, size)
    const gz = wrapCoord(Math.sin(ang) * r, size)
    const check = isDryClearSite(gx, gz)
    if (!check.ok) continue
    // Prefer stone-meets-sand margins and dune valleys (keeping vast flat open dunes breathable per #763)
    const rock = rockMaskAt(gx, gz)
    const benchScore = smoothstep(0.12, 0.42, rock) * (1 - 0.65 * smoothstep(0.65, 0.92, rock))
    const roadProximity = roadDistAt(gx, gz) < 95 ? 0.45 : 0.1
    const score = benchScore * 1.4 + roadProximity + unit(h2) * 0.45
    candidates.push({ x: gx, z: gz, score, angle: unit(h2, 10) * Math.PI * 2 })
  }
  candidates.sort((a, b) => b.score - a.score)

  for (let i = 0; i < candidates.length && groves.length < targetGroves; i++) {
    const c = candidates[i]
    if (!groveClearOfOthers(c.x, c.z, GROVE_MIN_SEP)) continue
    groves.push({
      x: c.x,
      z: c.z,
      radius: 28 + (i % 3) * 5,
      corridorAngle: c.angle,
      kind: 'bench',
    })
  }

  const sites: DesertFloraSite[] = []
  for (let gIdx = 0; gIdx < groves.length; gIdx++) {
    yield
    const g = groves[gIdx]
    const cosC = Math.cos(g.corridorAngle)
    const sinC = Math.sin(g.corridorAngle)
    const targetPlants = plantsPerGrove[g.kind]
    const placedInGrove: { x: number; z: number; minR: number }[] = []

    for (let attempt = 0; attempt < targetPlants * 6 && placedInGrove.length < targetPlants; attempt++) {
      const h = hash2(gIdx * 257 + attempt, 101, seed)
      const h2 = hash2(gIdx * 257 + attempt, 109, seed)
      const a = unit(h) * Math.PI * 2
      const dist = Math.sqrt(0.05 + unit(h, 10) * 0.95) * g.radius
      const lx = Math.cos(a) * dist
      const lz = Math.sin(a) * dist

      // Project onto the grove's curved drive-through corridor: keep a wide >= 15 m drivable swath!
      const across = fromCorridor(lx, lz, cosC, sinC)
      if (across < CORRIDOR_HALF_WIDTH) continue

      const x = wrapCoord(g.x + lx, size)
      const z = wrapCoord(g.z + lz, size)
      const check = isDryClearSite(x, z)
      if (!check.ok) continue

      // Low flowers line the driving lane. Give the taller crowns room behind them.
      const role = unit(h2)
      const species: Species = role < .24 ? 'Windbells' : role < .52 ? 'Dawnwheel'
        : role < .77 ? 'Ember Harp' : 'Sunvault'
      const scale = .82 + unit(h2, 20) * .36
      const minSpacing = spacing[species] * scale
      if (across < CORRIDOR_HALF_WIDTH + minSpacing * .5) continue

      // Avoid crowding within the grove so every architectural silhouette breathes
      let tooClose = false
      for (let k = 0; k < placedInGrove.length; k++) {
        const other = placedInGrove[k]
        const dx = wrapDelta(x, other.x, size)
        const dz = wrapDelta(z, other.z, size)
        const sep = Math.max(minSpacing, other.minR)
        if (dx * dx + dz * dz < sep * sep) {
          tooClose = true
          break
        }
      }
      if (tooClose) continue

      const yaw = unit(h, 20) * Math.PI * 2
      const girth = scale * (0.9 + 0.2 * unit(hash2(gIdx, attempt + 503, seed)))
      const tint = unit(hash2(gIdx, attempt + 701, seed))
      const sink = sinkOf(species)

      sites.push({
        x,
        y: check.y - sink * scale,
        z,
        yaw,
        girth,
        height: scale,
        tint,
        species,
        groveId: gIdx,
      })
      placedInGrove.push({ x, z, minR: minSpacing })
    }
  }

  if (options.unfiltered) return { sites, groves }
  const reserve = sites.slice()
  const slide: Slide<DesertFloraSite> = {
    accepted: site => { reserve.push(site) },
    moved(site, x, z) {
      const g = groves[site.groveId]
      const lx = wrapDelta(g.x, x, size), lz = wrapDelta(g.z, z, size)
      if (lx * lx + lz * lz > g.radius * g.radius) return null
      const r = spacing[site.species] * site.height
      const across = fromCorridor(lx, lz, Math.cos(g.corridorAngle), Math.sin(g.corridorAngle))
      if (across < CORRIDOR_HALF_WIDTH + r * .5) return null
      for (const other of reserve) {
        if (other === site || other.groveId !== site.groveId) continue
        const dx = wrapDelta(x, other.x, size), dz = wrapDelta(z, other.z, size)
        const sep = Math.max(r, spacing[other.species] * other.height)
        if (dx * dx + dz * dz < sep * sep) return null
      }
      const ground = isDryClearSite(x, z)
      if (!ground.ok) return null
      return { ...site, x, z, y: ground.y - sinkOf(site.species) * site.height }
    },
  }
  const space = options.space ?? new PlantSpace(size)
  const planted = yield* seatSteps(sites, landKinds.desert, s => s.species, desertPlantStack, space, slide)
  return { sites: planted, groves }
}
