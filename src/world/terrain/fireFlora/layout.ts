import { isLandlocked } from '../settings'
import { wrapCoord } from '../../../../shared/wrap'
import { drain, type SliceStep } from '../../../core/sliced'
import { adoptChimePlan, chimePlan, plateClearings, singerClearings } from '../../chime/sites'
import { surveyDistance } from '../../chime/survey'
import { clipRiverAboveLevel, waterRiverLines } from '../../water/falls'
import { nearCavern } from '../caves/cavernLayout'
import { cavernPoolAt, type CavernHit } from '../caves/cavernShape'
import { SEA_LEVEL, type TerrainData } from '../generate'
import { lavaSurfaceAt } from '../lava'
import { bankAt, bankMarginNow, clearOfBanks, type BankSources } from '../lavaBanks'
import { keepPlants, laidOnceSteps, madeGround, roundStands, standing } from '../madeGround'
import { hash2, length2D, rng, smoothstep, subSeed } from '../noise'
import { ROAD_FLAT_HALF } from '../roadConstants'
import { SceneryOccupancy, structuralOccupancy, type Footprint } from '../sceneryOccupancy'
import { HeightSampler } from '../sampler'
import { permitsRoot, sampleGrid } from '../surface'
import { materializationPointOf } from '../spawn'
import { springCavePoolSurfaceAt } from '../springCaveLayout'
import { fireFootprint } from './plantFootprints'
import { touchesLaunch } from '../launchCorridor'
import type { GrottoSite } from '../Grottos'
import { kindProfile, landKinds, plantStack, PlantSpace, seatSteps, stemSpacing, type Slide } from '../plantSpace'
import { reserveMushrooms } from '../plantOrder'
import type { Species } from './plants'
import { spaceBaseDiscs } from '../../architecture/baseFootprint'
import { isFeaturePermitted, resolveBiomeContext } from '../../biomeCanon'
import { fireRegionGroveDensity, fireRegionWeightsAt } from './fireRegionWeights'
import { litterSites } from '../fireLitter'

export interface FireSite {
  x: number
  y: number
  z: number
  kind: Species
  scale: number
  yaw: number
}

/** Every lava river's planned channel, as something to keep off. */
const channels = (data: TerrainData): BankSources =>
  ({ worldSize: data.size, discs: [], strips: data.lava.rivers.map((r) => ({ points: r.points, half: r.width * 0.5 })) })

/** Only roots near a bank need to walk both sets of river segments. Each
 * bounding disc covers a whole segment and its end caps, also across a seam. */
const ROOT_REACH = 12
function bankBounds(size: number, indexed: boolean, ...sources: BankSources[]) {
  const bounds = new SceneryOccupancy<Footprint & { bank?: BankSources }>(size)
  function cover(x: number, z: number, radius: number, bank?: BankSources) {
    bounds.register({ x, z, radius, clearance: indexed ? ROOT_REACH : .01, category: 'bank', bank })
  }
  for (const { discs, strips } of sources) {
    for (const d of discs) cover(d.x, d.z, d.radius, indexed ? { worldSize: size, discs: [d], strips: [] } : undefined)
    for (const { points, half } of strips) for (let i = 1; i < points.length; i++) {
      const a = points[i - 1], b = points[i]
      const dx = b.x - a.x, dz = b.z - a.z
      cover(a.x + dx / 2, a.z + dz / 2, half + Math.sqrt(dx * dx + dz * dz) / 2,
        indexed ? { worldSize: size, discs: [], strips: [{ points: [a, b], half }] } : undefined)
    }
  }
  return bounds
}

/** Metres between a plant and the lava. Every bank look keeps less, so only a player's own slider for it can ask for more. */
export const FIRE_BANK_MARGIN = 4

/** Minimum metres above the live sea/lava surface for a Fire plant to stay visible and physical (#1247). */
export const FIRE_SEA_CLEARANCE = 1.3

/** Shared visibility and physics predicate for a Fire plant against the live sea/lava level (#1247). */
export function firePlantAboveSea(y: number, sea: number): boolean {
  return !(y < sea + FIRE_SEA_CLEARANCE)
}

interface FireBaseGround {
  molten: (x: number, z: number) => number
  liquid: (x: number, z: number) => number
  banks: BankSources
}

/** By the world and not by the sampler: the game keeps one sampler and hands it the new world's ground (`ProceduralTerrain`). */
const baseGroundCache = new WeakMap<TerrainData, FireBaseGround>()

/**
 * Fire's own base-sea liquid surface and lava banks (at `SEA_LEVEL = 0`), matching
 * `ProceduralTerrain.liquidLevelAt` and `Volcanics.banks.current` at Fire's default sea level (#1247).
 *
 * Planning against this fixed baseline guarantees every client — early host or late joiner —
 * builds the exact same Fire forest regardless of live `world.lavaAltitude`.
 */
export function fireBaseGround({ data }: Pick<HeightSampler, 'data'>, sea = SEA_LEVEL): FireBaseGround {
  if (sea === SEA_LEVEL) {
    const cached = baseGroundCache.get(data)
    if (cached) return cached
  }
  // A sampler of its own: the caller's may be reading another world by the time `liquid` is asked.
  const sampler = new HeightSampler(data), { lava, settings, size } = data, hot = settings.dry || isLandlocked(settings) ? -Infinity : sea
  const lines = waterRiverLines(data, sampler, hot)
  const seated = Boolean(settings.riverSeating) && !settings.waterwaysV2
  const strips = lava.rivers.flatMap((r, i) => {
    if (r.liquid === 'water') return []
    const points = r.points.length < 2 ? [] : lines?.[i] ?? clipRiverAboveLevel(r.points, hot)
    return points.length < 2 ? [] : [{ points, half: (r.width + 1.5) * 0.5 }]
  })
  const sources = lava.rivers.flatMap(({ source: p }) =>
    p && p.liquid !== 'water' && (settings.dry > 0 || p.surface > hot + 0.02) && !data.caves?.some(c => c.poolRadius > 0 && c.poolX === p.x && c.poolZ === p.z) ? [p] : [])
  const banks: BankSources = { worldSize: size, strips, discs: [...lava.pools, ...(lava.lake ? [lava.lake] : []), ...sources].filter(p => p.liquid !== 'water') }
  const hit: CavernHit = { surface: hot }
  const liquid = (px: number, pz: number) => {
    const x = wrapCoord(px, size), z = wrapCoord(pz, size)
    const level = springCavePoolSurfaceAt(data.caves, x, z,
      lavaSurfaceAt(lava, x, z, hot, lines, seated ? sampler.heightAt(x, z) : undefined, undefined, hit), hit)
    return data.caverns?.length && cavernPoolAt(data.caverns, x, z, level, hit) ? hit.surface : level
  }
  const molten = (x: number, z: number) => {
    const level = liquid(x, z)
    return hit.liquid === 'water' ? -Infinity : level
  }
  const ground = { liquid, molten, banks }
  if (sea === SEA_LEVEL) baseGroundCache.set(data, ground)
  return ground
}

const tallPlant = (kind: Species) => kind === 'araucaria' || kind === 'fern'
export const fireRadius = (kind: Species, scale: number) => scale * (tallPlant(kind) ? 3 : kind === 'cycad' ? 1.65 : 1)

export function firePlantStack(p: FireSite) {
  const id = 'fire:' + p.kind
  return plantStack(kindProfile(id), id, {
    x: p.x, y: p.y - .08 * p.scale, z: p.z, yaw: p.yaw, girth: p.scale, height: p.scale,
  })
}

const growsFire = ({ settings }: TerrainData): boolean => isFeaturePermitted(resolveBiomeContext({ settings }), 'flora:fire-flora')

/** `grottos`: the mushrooms the world was made with (Grottos.laid), so one a stroke has removed shifts nothing here. */
interface FireOptions { grottos?: readonly GrottoSite[]; unfiltered?: boolean }

const wide = (p: FireSite) => fireRadius(p.kind, p.scale)

/** The plants a Fire world was made with: nothing a player pours or digs takes one from this list. */
export const fireLaid = (now: HeightSampler, options: FireOptions = {}): FireSite[] => drain(fireLaidSteps(now, options))

// On untouched Fire the animals need the same forest the renderer asks for
// under cover. Keep only a finished plan, with its exact mushroom reservations.
// A stroke replaces the data. The live lava and bank checks stay in fireSiteSteps.
const freshForest = new WeakMap<TerrainData, { grottos: readonly GrottoSite[]; sites: FireSite[]; footprints?: ReturnType<typeof fireFootprint>[] }>()

/** The floor can use a completed canopy, but never starts another forest search. */
export const fireParents = (data: TerrainData) => freshForest.get(data)?.sites

// The worker has cut the cave openings. A world arch or hand edits can still
// change the ground on the page, so leave their planting to the usual search.
function plainFire(data: TerrainData): boolean {
  return data.settings.look === 0 && !!data.fireRegions && !data.made && !data.shaped &&
    !data.worldArch && !data.built?.length && !data.trees.length && !data.treePlan
}

export function planFireArrival(data: TerrainData) {
  if (!plainFire(data)) return
  const court = chimePlan(data)
  if (!court) return
  const sites = fireLaid(new HeightSampler(data), { grottos: [] })
  return { court, sites, footprints: sites.map(fireFootprint) }
}

export type FireArrival = NonNullable<ReturnType<typeof planFireArrival>>

/** Only the two placement searches travel with the ground. No meshes, bodies or live sea. */
export function adoptFireArrival(data: TerrainData, plan: FireArrival): boolean {
  if (!plainFire(data)) return false
  adoptChimePlan(data, plan.court)
  freshForest.set(data, { grottos: [], sites: plan.sites, footprints: plan.footprints })
  litterSites.set(data, plan.sites)
  return true
}

/** A new forest after an edit or a change of reservations needs its own footprints. */
export function fireFootprints(data: TerrainData, sites: FireSite[]) {
  const plan = freshForest.get(data)
  return plan?.sites === sites && plan.footprints ? plan.footprints : sites.map(fireFootprint)
}

/** `fireLaid`, a grove at a time (#866). */
export function* fireLaidSteps(now: HeightSampler, options: FireOptions = {}): Generator<SliceStep, FireSite[]> {
  const { data } = now, { grottos } = options
  if (data.fireRegions && !data.made && !data.shaped && grottos && !options.unfiltered) {
    const known = freshForest.get(data)
    if (known && (known.grottos === grottos || (!known.grottos.length && !grottos.length))) return known.sites
    const sites = yield* layFire(now, options)
    if (now.data === data) {
      freshForest.set(data, { grottos, sites })
      litterSites.set(data, sites)
    }
    return sites
  }
  return yield* laidOnceSteps(now, `fire ${!!options.unfiltered} ${roundStands(grottos)}`, () => layFire(madeGround(now), options))
}

/** By the world: the plants no lava poured since has taken, and the list they were asked of. */
const dry = new WeakMap<TerrainData, { laid: readonly FireSite[]; left: FireSite[] }>()

/** `clearOfBanks` for the plants the world was made with, a few at a time, and once for its forest and the animals that live in it (#542). */
function* clearOfLava(data: TerrainData, laid: readonly FireSite[], ...lava: BankSources[]): Generator<SliceStep, FireSite[]> {
  const known = dry.get(data)
  if (known?.laid === laid) return known.left
  const left: FireSite[] = []
  for (let i = 0; i < laid.length; i += 32) {
    if (i) yield
    left.push(...clearOfBanks(laid.slice(i, i + 32), wide, FIRE_BANK_MARGIN, ...lava))
  }
  dry.set(data, { laid, left })
  return left
}

/** The plants of a Fire world, on its ground as it now is (madeGround.ts). Lava poured since takes what stands in its way. */
export function fireSites(sampler: HeightSampler, liquid: (x: number, z: number) => number, banks: BankSources,
  margin = bankMarginNow(), options: FireOptions = {}) {
  return drain(fireSiteSteps(sampler, liquid, banks, margin, options))
}

/** `fireSites`, a grove at a time (#866). */
export function* fireSiteSteps(now: HeightSampler, _liquid: (x: number, z: number) => number, banks: BankSources,
  margin: number, options: FireOptions = {}): Generator<SliceStep, FireSite[]> {
  if (!growsFire(now.data)) return []
  const laid = yield* fireLaidSteps(now, options), made = madeGround(now), planned = channels(now.data)
  // A player's wider bank hides plants only after everyone has planned the same forest.
  const sees = (left: FireSite[]) => margin > FIRE_BANK_MARGIN ? clearOfBanks(left, wide, margin, banks, planned) : left
  keepPlants(now.data, 'fire', laid, p => FIRE_BANK_MARGIN + wide(p))
  if (made === now) return sees(laid)
  const here = fireBaseGround(now), before = fireBaseGround(made)
  const left = yield* clearOfLava(now.data, laid, here.banks, planned)
  return sees(standing(now, 'fire', (x, z, world) => (world === now.data ? here : before).liquid(x, z), left, p => ({
    radius: FIRE_BANK_MARGIN + wide(p), up: tallPlant(p.kind) ? 0.85 : 0.86, dry: FIRE_SEA_CLEARANCE, road: ROAD_FLAT_HALF + wide(p) + Math.max(3, now.data.cell * 0.75),
  })))
}

/** Reservations are local to this layout. These plants never enter the physics forest. */
function* layFire(sampler: HeightSampler, options: FireOptions): Generator<SliceStep, FireSite[]> {
  // Consume the original seeded sequence before clearing the new portals.
  const actual = sampler.data
  const data = actual.firePlantingSites ? { ...actual, caverns: actual.firePlantingSites } : actual
  const sites: FireSite[] = []
  if (!growsFire(data)) return sites
  const { size, layout, lava } = data
  // Plan every player's Fire forest against Fire's own base sea level (SEA_LEVEL = 0) so early
  // and late joiners always get the same plants in the same places (#1247). Submerged trees are
  // then hidden visually and physically together against the live sea level.
  const base = fireBaseGround(sampler)
  const baseLiquid = base.liquid
  const baseBanks = base.banks
  const random = rng(subSeed(data.seed, 802))
  const occupied = structuralOccupancy(data)
  // The setback for roads and structures would leave the understory bare
  // if it were also applied between neighbouring plants.
  // Layer three distinct height tiers (#1700 Round 5): umbrella conifers (10-16 m) above,
  // tree ferns and palms (5-8 m) in the middle, and cycads/rosettes below within 4 m of trunks.
  const araucariaCanopy = new SceneryOccupancy(size)
  const fernCanopy = new SceneryOccupancy(size)
  const tallTrunks = new SceneryOccupancy(size)
  const underPlanted = new SceneryOccupancy(size)
  const trunkRadiusOf = (kind: Species, scale: number) =>
    kind === 'araucaria' ? 0.85 * scale : kind === 'fern' ? 0.80 * scale : kind === 'cycad' ? 0.90 * scale : 0.60 * scale
  function reserve(p: { x: number; z: number }, radius: number) {
    occupied.register({ x: p.x, z: p.z, radius, category: 'Fire clearance', clearance: 0 })
  }
  const arrival = materializationPointOf(sampler)
  reserve(arrival, 38)
  for (const cap of data.fireCountry?.caps ?? []) reserve(cap, cap.radius)
  for (const base of data.spaceBases ?? []) {
    for (const d of spaceBaseDiscs(base)) reserve(d, d.r + 8)
    if (base.featured) reserve(base.featured, 38)
  }
  // Keep launch hills' landing slopes free ahead of the lip (deck and run-up are reserved by structuralOccupancy).
  for (const s of data.fireShelves ?? []) {
    const dx = s.dirX, dz = s.dirZ, step = s.length / 2
    const r = Math.hypot(s.width / 2 + 6, step / 2)
    for (let i = 0; i < 3; i++) {
      const d = (i + 0.5) * step
      reserve({ x: s.x + d * dx, z: s.z + d * dz }, r)
    }
  }
  for (const cave of data.caves ?? []) reserve(cave, cave.clearRadius + 4)
  for (const cone of [layout.volcano, ...layout.cones]) reserve(cone, cone.calderaRadius + 12)
  // Include the planned river footprint as well as the active, draped strips.
  // A clipped ribbon can otherwise leave a tree in the channel at a lower sea level.
  for (const river of lava.rivers) if (river.source) reserve(river.source, river.source.radius + FIRE_BANK_MARGIN)
  // Freshwater discs can cover dry islands. Test the actual root and shore below.
  for (const pool of lava.pools) if (pool.liquid !== 'water') reserve(pool, pool.radius + FIRE_BANK_MARGIN)
  if (lava.lake && lava.lake.liquid !== 'water') reserve(lava.lake, lava.lake.radius + FIRE_BANK_MARGIN)
  const planned = channels(data)
  const banks = bankBounds(size, !!data.fireCountry, baseBanks, planned)
  const normal = { x: 0, y: 1, z: 0 },
    hit = { distance: 0, dirX: 0, dirZ: 0, surface: 0 }
  // An oceanless world has no global liquid level. If a whole root ball
  // misses the conservative bounds of every liquid, none of the nine
  // individual height and bank queries can reject the plant.
  const water = data.fireCountry && isLandlocked(data.settings)
    ? bankBounds(size, false, baseBanks, planned) : undefined
  if (water) {
    const add = (p: {x:number; z:number; radius:number}) =>
      water.register({x:p.x,z:p.z,radius:p.radius/.64,category:'liquid',clearance:0})
    // Standing surface queries stop at the supplied radius. Only caves
    // need the expanded bound for irregular underground pools.
    const still = (p: { x: number; z: number; radius: number }) =>
      water.register({ x: p.x, z: p.z, radius: p.radius, category: 'liquid', clearance: 0 })
    for (const pool of lava.pools) still(pool)
    if (lava.lake) still(lava.lake)
    for (const river of lava.rivers) if (river.source) still(river.source)
    for(const cave of actual.caves??[]){
      add({x:cave.poolX,z:cave.poolZ,radius:cave.poolRadius+2})
      if(cave.outletHalfWidth)add({x:cave.x,z:cave.z,radius:Math.max(cave.poolCenterBack,cave.depthFront)+cave.outletHalfWidth+3})
    }
    for(const cave of actual.caverns??[]){
      if(cave.magmaPool)add(cave.magmaPool)
      if(cave.mineralPool)add(cave.mineralPool)
      for(const pool of cave.pools??[])add(pool)
    }
  }
  function rooted(x: number, z: number, tall: boolean, radius: number) {
    const y = sampler.heightAt(x, z)
    if (!Number.isFinite(y) || sampler.normalAt(x, z, normal).y < (tall ? 0.85 : 0.86)) return null
    if (occupied.overlaps(x, z, radius, Math.max(3, data.cell * 0.75)) || nearCavern(data, x, z, 8 + radius))
      return null
    if (!permitsRoot(sampler, x, z, y)) return null
    // Verify the actual trunk/cycad stem foot stays on drawn Fire soil so no root straddles an obsidian plate edge (#1396, #1700).
    const footR = tall ? 0.35 : 0.24
    if (
      !permitsRoot(sampler, x + footR, z) ||
      !permitsRoot(sampler, x - footR, z) ||
      !permitsRoot(sampler, x, z + footR) ||
      !permitsRoot(sampler, x, z - footR)
    ) return null
    const reach = FIRE_BANK_MARGIN + radius
    if (water && !water.overlaps(x,z,reach+5))return y
    // A root only needs a yes or no. Test the same bank segments as the
    // full scan, skipping those beyond its cell even across a world seam.
    if (data.fireCountry && reach <= ROOT_REACH) {
      for (const p of banks.candidates(x, z)) if (p.bank && bankAt(p.bank, x, z, reach, hit)) return null
    } else if (banks.overlaps(x, z, reach) && (bankAt(baseBanks, x, z, reach, hit) || bankAt(planned, x, z, reach, hit))) return null
    if (y - baseLiquid(x, z) < FIRE_SEA_CLEARANCE) return null
    // Check the entire root neighbourhood against the base sea and inland surface.
    for (let i = 0; i < 8; i++) {
      const ax = x + reach * Math.cos((i * Math.PI) / 4),
        az = z + reach * Math.sin((i * Math.PI) / 4)
      if (sampler.heightAt(ax, az) - baseLiquid(ax, az) < 0.45) return null
    }
    return y
  }
  function plant(rawX: number, rawZ: number, kind: Species, tightUnderstory = false, young = false): boolean {
    const x = wrapCoord(rawX, size),
      z = wrapCoord(rawZ, size)
    const tall = tallPlant(kind)
    // Keep both tall species >= 5 m: araucaria (10.5..16 m upper canopy) and fern/palm (5.1..7 m mid canopy).
    const scale = kind === 'araucaria'
      ? 0.90 + random() * (young ? 0.16 : 0.48)
      : kind === 'fern'
        ? 0.96 + random() * (young ? 0.12 : 0.34)
        : (tightUnderstory ? 0.66 : 0.68) + random() * (tightUnderstory ? 0.34 : 0.48)
    const radius = fireRadius(kind, scale)
    const trunkR = trunkRadiusOf(kind, scale)
    if (kind === 'araucaria') {
      if (araucariaCanopy.overlaps(x, z, radius * 0.42)) return false
      if (tallTrunks.overlaps(x, z, trunkR + 0.65)) return false
      if (underPlanted.overlaps(x, z, trunkR)) return false
    } else if (kind === 'fern') {
      if (fernCanopy.overlaps(x, z, radius * 0.38)) return false
      if (tallTrunks.overlaps(x, z, trunkR + 0.6)) return false
      if (underPlanted.overlaps(x, z, trunkR)) return false
    } else {
      if (underPlanted.overlaps(x, z, trunkR)) return false
      // Allow understory cycads/rosettes right beneath umbrella and palm canopies without touching tall stems.
      if (tallTrunks.overlaps(x, z, trunkR + 0.25)) return false
    }
    const y = rooted(x, z, tall, radius)
    if (y === null) return false
    sites.push({ x, y, z, kind, scale, yaw: random() * Math.PI * 2 })
    if (kind === 'araucaria') {
      araucariaCanopy.register({ x, z, radius: radius * 0.42, category: kind, clearance: 0 })
      tallTrunks.register({ x, z, radius: trunkR, category: kind, clearance: 0 })
    } else if (kind === 'fern') {
      fernCanopy.register({ x, z, radius: radius * 0.38, category: kind, clearance: 0 })
      tallTrunks.register({ x, z, radius: trunkR, category: kind, clearance: 0 })
    } else {
      underPlanted.register({ x, z, radius: trunkR, category: kind, clearance: 0 })
    }
    return true
  }
  // Cretaceous grove belts along earthy ridge hollows and canyon levels (#1700 Round 5):
  // groves of 8 to 20 tall trees (araucaria umbrellas above, tree-ferns/palms in the middle)
  // joined along moss hollows into 60 to 150 m belts with a 15 to 25 m driving gap between groves,
  // while glass plains stay sparse (lone trees and occasional cycad groups).
  const sentinelIndices = new Set<number>()
  const groveSpace = new SceneryOccupancy(size)
  // The old coast is still used to plan the road loops. It no longer
  // limits where groves can grow on the new land, even at tile corners.
  const country = data.fireCountry
  const reach = country ? size / 2 : Math.min(size * 0.48, layout.islandRadius * 1.25)
  const gridStep = 10
  const beltAnchors: { x: number; z: number }[] = []
  const plainsAnchors: { x: number; z: number }[] = []
  const maxR2 = reach * reach
  // Thin whole pockets first on the far sides of the new districts.
  // A grove a driver passes keeps the original spacing between trunks.
  function nearDrive(x: number, z: number) {
    let distance = sampleGrid(data, data.roadDist, x, z)
    for (const s of country!.sinks) {
      const u = wrapCoord(x - s.x, size),
        v = wrapCoord(z - s.z, size)
      if (s.radius === 146) {
        // Trees follow the sides of the collapsed tube, whose radius
        // is half its length. A round band would miss both banks.
        const along = u * s.mouth.dx + v * s.mouth.dz
        const cross = Math.abs(v * s.mouth.dx - u * s.mouth.dz)
        const end = Math.max(0, Math.abs(along) - s.radius)
        distance = Math.min(distance, length2D(end, cross - 30))
      } else distance = Math.min(distance, Math.abs(length2D(u, v) - s.radius))
    }
    return 1 - smoothstep(20, 42, distance)
  }
  for (let gz = -reach; gz <= reach; gz += gridStep) {
    yield
    for (let gx = -reach; gx <= reach; gx += gridStep) {
      if (country ? gx >= reach || gz >= reach : gx * gx + gz * gz > maxR2) continue
      const x = wrapCoord(gx + (random() - 0.5) * 5, size)
      const z = wrapCoord(gz + (random() - 0.5) * 5, size)
      if (country) {
        const keep = .028 + .972 * nearDrive(x, z)
        if (hash2(gx, gz, data.seed) >= keep * 4294967296) continue
      }
      if (!permitsRoot(sampler, x, z)) continue
      const y = sampler.heightAt(x, z)
      if (!Number.isFinite(y) || y - baseLiquid(x, z) < FIRE_SEA_CLEARANCE) continue
      if (sampler.normalAt(x, z, normal).y < 0.85) continue
      const wCell = fireRegionWeightsAt(data, x, z)
      if (wCell.plains < 0.35) beltAnchors.push({ x, z })
      else plainsAnchors.push({ x, z })
    }
  }
  // Deterministic Fisher-Yates shuffle.
  const shuffle = (arr: { x: number; z: number }[]) => {
    for (let i = arr.length - 1; i > 0; i--) {
      const j = Math.floor(random() * (i + 1))
      const tmp = arr[i]; arr[i] = arr[j]; arr[j] = tmp
    }
  }
  shuffle(beltAnchors)
  shuffle(plainsAnchors)

  const plantGrovePocket = (cx: number, cz: number, targetTall: number, pocketR: number): number => {
    let tallPlaced = 0
    const tries = Math.max(24, targetTall * 5)
    for (let j = 0; j < tries && tallPlaced < targetTall; j++) {
      const th = random() * Math.PI * 2
      const rad = (j === 0 ? 0.12 : Math.sqrt(random())) * pocketR
      const px = cx + Math.cos(th) * rad
      const pz = cz + Math.sin(th) * rad
      const roll = random()
      // Three height tiers: ~44% tall umbrella conifers above, ~56% mid-tier tree ferns/palms.
      const kind: Species = roll < 0.44 ? 'araucaria' : 'fern'
      if (plant(px, pz, kind)) tallPlaced++
    }
    return tallPlaced
  }

  // A deep has a designated patch of thin rock over its chamber of
  // roots. The ordinary footprint, soil and occupancy tests still apply.
  for (const { root, a } of country?.deeps ?? []) {
    for (const [x, z] of [[0, 0], [-6, 3], [4, 6], [-5, -6], [7, -3], [1, -10], [-9, -1], [9, 5]]) {
      plant(root.x + z * a.dx + x * a.dz, root.z + z * a.dz - x * a.dx, 'araucaria')
    }
    groveSpace.register({ x: root.x, z: root.z, radius: 10.5, category: 'belt', clearance: 0 })
  }

  // Pass 1: Joined 60 to 150 m grove belts along ridge hollows and canyon moss, with 15 to 25 m driving gaps.
  for (let i = 0; i < beltAnchors.length; i++) {
    if (i % 16 === 0) yield
    const start = beltAnchors[i]
    if (groveSpace.overlaps(start.x, start.z, 10.5)) continue
    let gx = start.x, gz = start.z
    let heading = random() * Math.PI * 2
    const segments = 3 + Math.floor(random() * 3) // 3 to 5 chained groves (~75..150 m belt span)
    for (let seg = 0; seg < segments; seg++) {
      const targetTall = 14 + Math.floor(random() * 7) // 14 to 20 tall trees per grove
      const pocketR = 11.0 + random() * 3.0
      const placed = plantGrovePocket(gx, gz, targetTall, pocketR)
      if (placed === 0) break
      groveSpace.register({ x: gx, z: gz, radius: 10.5, category: 'belt', clearance: 0 })
      if (seg + 1 >= segments) break
      // Step 30..38 m along the moss hollow, leaving a 15..22 m driving gap between grove pockets.
      let nextX = NaN, nextZ = NaN, nextH = heading
      const stepDist = 30 + random() * 8
      for (let dir = 0; dir < 8; dir++) {
        const offsetAngle = (dir === 0 ? 0 : (dir % 2 === 1 ? 1 : -1) * Math.ceil(dir / 2) * 0.42)
        const candH = heading + offsetAngle
        const nx = wrapCoord(gx + Math.cos(candH) * stepDist, size)
        const nz = wrapCoord(gz + Math.sin(candH) * stepDist, size)
        if (country ? nearDrive(nx, nz) < .3 : nx * nx + nz * nz > maxR2) continue
        if (fireRegionWeightsAt(data, nx, nz).plains >= 0.35) continue
        if (groveSpace.overlaps(nx, nz, 10.5)) continue
        if (permitsRoot(sampler, nx, nz)) {
          nextX = nx; nextZ = nz; nextH = candH
          break
        }
      }
      if (!Number.isFinite(nextX)) break
      gx = nextX; gz = nextZ; heading = nextH
    }
  }

  // Pass 2: Secondary soil pockets in remaining ridge/canyon earthy hollows and narrow canyon shelves
  // so at least 9 of 10 earth-containing views hold >= 4 tall trees while keeping driving gaps open.
  const rw = { ridge: 1, canyon: 0, plains: 0 }
  for (let i = 0; i < beltAnchors.length; i++) {
    if (i % 32 === 0) yield
    const a = beltAnchors[i]
    fireRegionWeightsAt(data, a.x, a.z, rw)
    const gapR = rw.canyon >= 0.4 ? 6.5 : 8.0
    if (groveSpace.overlaps(a.x, a.z, gapR)) continue
    const placed = plantGrovePocket(a.x, a.z, 8 + Math.floor(random() * 7), rw.canyon >= 0.4 ? 8.2 : 9.0)
    if (placed > 0) groveSpace.register({ x: a.x, z: a.z, radius: gapR, category: 'pocket', clearance: 0 })
  }

  // Pass 3: Sparse glass plains (lone tall trees and occasional small pairs, median 1 to 4 ahead in 120 m).
  const plainsSpace = new SceneryOccupancy(size)
  for (let i = 0; i < plainsAnchors.length; i++) {
    if (i % 24 === 0) yield
    const a = plainsAnchors[i]
    if (plainsSpace.overlaps(a.x, a.z, 16) || groveSpace.overlaps(a.x, a.z, 22)) continue
    const sr = random()
    const kind: Species = sr < 0.52 ? 'araucaria' : 'fern'
    if (plant(a.x, a.z, kind)) {
      const idx = sites.length - 1
      if (random() < 0.5) sentinelIndices.add(idx)
      plainsSpace.register({ x: a.x, z: a.z, radius: 16, category: 'plains', clearance: 0 })
      // Occasional companion palm beside a lone plains conifer.
      if (random() < 0.35) {
        const ang = random() * Math.PI * 2
        plant(a.x + Math.cos(ang) * 5.2, a.z + Math.sin(ang) * 5.2, 'fern')
      }
    }
  }
  // Follow both lava banks out of the caldera, gathering palms, ferns, and bioluminescent rosettes in bank pockets.
  for (const river of lava.rivers) {
    yield
    const points = river.points
    for (let i = 0; i < points.length - 1; i += Math.max(1, Math.floor(points.length / 120))) {
      const p = points[i],
        q = points[i + 1]
      const regionGain = fireRegionGroveDensity(data, p.x, p.z)
      if (random() > Math.max(0.35, regionGain)) continue
      const theta = Math.atan2(q.z - p.z, q.x - p.x)
      for (const side of [-1, 1]) {
        for (const extra of [1.8, 3.2, 5.0]) {
          const off = side * (river.width * 0.5 + FIRE_BANK_MARGIN + extra + random() * 0.9)
          const x = p.x - off * Math.sin(theta),
            z = p.z + off * Math.cos(theta)
          const nearKind: Species = extra >= 4.5 ? 'fern' : random() < 0.6 ? 'rosette' : 'cycad'
          plant(x, z, nearKind, true)
          plant(x + 3.4 * Math.cos(theta), z + 3.4 * Math.sin(theta), extra >= 4.5 ? 'fern' : random() < 0.6 ? 'cycad' : 'fern', true)
        }
      }
    }
  }
  // Also check soil pockets right along lava pool and lake rims so lava-fed hollows host palms and rosettes.
  for (const pool of [...lava.pools, ...(lava.lake ? [lava.lake] : [])]) {
    yield
    const regionGain = fireRegionGroveDensity(data, pool.x, pool.z)
    if (random() > Math.max(0.35, regionGain)) continue
    for (let k = 0; k < 36; k++) {
      const a = (k / 36) * Math.PI * 2 + random() * 0.18
      const band = k % 3
      const r = pool.radius + FIRE_BANK_MARGIN + (band === 0 ? 1.2 : band === 1 ? 2.8 : 4.8) + random() * 1.0
      const kind: Species = band === 2 ? 'fern' : band === 0 ? 'rosette' : 'cycad'
      plant(pool.x + Math.cos(a) * r, pool.z + Math.sin(a) * r, kind, true)
    }
  }
  // Layered understory hugged within 4 m of tall umbrella and palm trunks (#1700 Round 3 & 5):
  // pack overlapping cycads and glowing rosettes beneath dense grove trunks while staying lean for Phone Medium.
  for (let i = 0, n = sites.length; i < n; i++) {
    if (i % 32 === 0) yield
    const p = sites[i]
    if (p.kind !== 'araucaria' && p.kind !== 'fern') continue
    if (sentinelIndices.has(i)) continue
    const rg = fireRegionGroveDensity(data, p.x, p.z)
    const wantCycads = rg < 0.55 ? (random() < 0.65 ? 1 : 0) : 1 + (random() < 0.22 ? 1 : 0)
    const baseYaw = p.yaw + random() * Math.PI * 2
    for (let k = 0; k < wantCycads; k++) {
      const sector = baseYaw + (k * Math.PI * 2) / Math.max(1, wantCycads) + (random() - 0.5) * 0.5
      for (let retry = 0; retry < 3; retry++) {
        const r = 1.65 + random() * 2.15 // strictly 1.65..3.80 m (< 4 m from trunk)
        const ang = sector + retry * 0.34
        if (plant(p.x + r * Math.cos(ang), p.z + r * Math.sin(ang), 'cycad', true)) break
      }
    }
    // Bioluminescent rosettes tucked beside trunks for dusk/night turquoise accents.
    const wantRosettes = rg < 0.55 ? 0 : (random() < 0.20 ? 1 : 0)
    for (let k = 0; k < wantRosettes; k++) {
      const a = baseYaw + (k + 0.5) * Math.PI + (random() - 0.5) * 0.7
      for (let retry = 0; retry < 2; retry++) {
        const r = 1.55 + random() * 2.25 // strictly 1.55..3.80 m (< 4 m from trunk)
        if (plant(p.x + r * Math.cos(a + retry * 0.4), p.z + r * Math.sin(a + retry * 0.4), 'rosette', true)) break
      }
    }
  }
  // Look above the hollow belts for a shoulder. A plane has zero
  // prominence against the four surrounding heights, even on a steep
  // hillside. Place a short group along the contour, leaving the
  // downslope open. Sample last so this cannot reshuffle a mature grove.
  if (country) {
    const draw = rng(subSeed(data.seed, 803))
    const count = Math.round(size / 40), step = size / count
    for (let j = 0; j < count; j++) {
      yield
      for (let i = 0; i < count; i++) {
        const x = (i + draw()) * step - size / 2, z = (j + draw()) * step - size / 2
        if (!permitsRoot(sampler, x, z) || groveSpace.overlaps(x, z, 16)) continue
        const west = sampler.heightAt(x - 24, z), east = sampler.heightAt(x + 24, z)
        const north = sampler.heightAt(x, z - 24), south = sampler.heightAt(x, z + 24)
        if (sampler.heightAt(x, z) - (west + east + north + south) * 0.25 < 2) continue
        const dx = south - north, dz = west - east, length = length2D(dx, dz)
        const u = length > 0 ? dx / length : 1, v = length > 0 ? dz / length : 0
        let placed = 0
        const wanted = 4 + Math.floor(draw() * 4)
        for (let k = 0; k < 18 && placed < wanted; k++) {
          const along = (draw() - 0.5) * 23, across = (draw() - 0.5) * 12
          const kind = draw() < 0.32 ? 'araucaria' : 'fern'
          if (plant(x + u * along - v * across, z + v * along + u * across, kind, false, true)) placed++
        }
        if (placed) groveSpace.register({ x, z, radius: 16, category: 'shoulder', clearance: 0 })
      }
    }
  }
  // Last, and never inside plant(): a plant refused there would move every one after it (#1095).
  // The same court protects every candidate, including shifted stems.
  const plates = plateClearings(data)
  const paths = singerClearings(data)
  function besidePaths(p: FireSite) {
    const { reach } = fireFootprint(p)
    for (const at of plates) if (surveyDistance(p.x, p.z, at.x, at.z, size) < at.radius + reach) return false
    // A shifted stem can clear the run while the crown still reaches it.
    if (country) for (const c of country.corridors) {
      if (touchesLaunch(c, p.x, p.z, reach, size)) return false
    }
    return paths.every(c => (p.x-c.x)**2 + (p.z-c.z)**2 >= (c.radius+reach)**2)
  }
  const wild = sites.filter(p => !nearCavern(actual, p.x, p.z, 8 + fireRadius(p.kind, p.scale)) && besidePaths(p))
  if (options.unfiltered) return wild

  const space = new PlantSpace(size)
  reserveMushrooms(space, options.grottos ?? [], data.seed)
  const stems = stemSpacing(wild, size, p => trunkRadiusOf(p.kind, p.scale), trunkRadiusOf('cycad', .68 + .52))
  const slide: Slide<FireSite> = {
    accepted: stems.accepted,
    moved(site, x, z) {
      if (stems.overlaps(site, x, z)) return null
      const y = rooted(x, z, tallPlant(site.kind), fireRadius(site.kind, site.scale))
      if (y === null || nearCavern(actual, x, z, 8 + fireRadius(site.kind, site.scale))) return null
      const next = { ...site, x, y, z }
      return besidePaths(next) ? next : null
    },
  }
  if (!country) return yield* seatSteps(wild, landKinds.fire, p => p.kind, firePlantStack, space, slide)
  // The seating pass tests the original stack twice for a plant that
  // needs to slide. A moved copy has a new identity and its own stack.
  const rooms = new WeakMap<FireSite, ReturnType<typeof firePlantStack>>()
  function room(p: FireSite) {
    let r = rooms.get(p)
    if (!r) {
      r = firePlantStack(p)
      rooms.set(p, r)
    }
    return r
  }
  return yield * seatSteps(wild, landKinds.fire, (p) => p.kind, room, space, slide)
}
