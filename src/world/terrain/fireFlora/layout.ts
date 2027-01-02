import { wrapCoord, wrapDelta } from '../../../../shared/wrap'
import { drain, type SliceStep } from '../../../core/sliced'
import { adoptChimePlan, chimePlan, clearOfPlates, singerClearings } from '../../chime/sites'
import { clipRiverAboveLevel, waterRiverLines } from '../../water/falls'
import { cavityRadiiFor } from '../cavity'
import { GroundTiles } from '../groundTiles'
import { nearCavern } from '../caves/cavernLayout'
import { cavernMagmaPoolSurfaceAt } from '../caves/cavernShape'
import { SEA_LEVEL, type TerrainData } from '../generate'
import { lavaSurfaceAt } from '../lava'
import { bankAt, bankMarginNow, clearOfBanks, type BankSources } from '../lavaBanks'
import { keepPlants, laidOnceSteps, madeGround, roundStands, standing } from '../madeGround'
import { length2D, rng, subSeed } from '../noise'
import { ROAD_FLAT_HALF } from '../roadConstants'
import { launchHalfWidth, touchesLaunch, type LaunchCorridor } from '../launchCorridor'
import { glassWave } from '../obsidianBlades/direction'
import { SceneryOccupancy, structuralOccupancy, type Footprint } from '../sceneryOccupancy'
import { HeightSampler } from '../sampler'
import { permitsRoot } from '../surface'
import { materializationPointOf } from '../spawn'
import { springCavePoolSurfaceAt } from '../springCaveLayout'
import { fireFootprint } from './plantFootprints'
import type { GrottoSite } from '../Grottos'
import { kindProfile, landKinds, plantStack, PlantSpace, seatSteps, stemSpacing, type Slide } from '../plantSpace'
import { reserveMushrooms } from '../plantOrder'
import type { Species } from './plants'
import { spaceBaseDiscs } from '../../architecture/baseFootprint'
import { isFeaturePermitted, resolveBiomeContext } from '../../biomeCanon'
import { fireRegionGroveDensity, fireRegionWeightsAt } from './fireRegionWeights'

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
function bankBounds(size: number, ...sources: BankSources[]) {
  const bounds = new SceneryOccupancy(size)
  function cover(x: number, z: number, radius: number) {
    bounds.register({ x, z, radius, clearance: .01, category: 'bank' })
  }
  for (const { discs, strips } of sources) {
    for (const d of discs) cover(d.x, d.z, d.radius)
    for (const { points, half } of strips) for (let i = 1; i < points.length; i++) {
      const a = points[i - 1], b = points[i]
      const dx = b.x - a.x, dz = b.z - a.z
      cover(a.x + dx / 2, a.z + dz / 2, half + Math.sqrt(dx * dx + dz * dz) / 2)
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
  const sampler = new HeightSampler(data), { lava, settings, size } = data, hot = settings.dry ? -Infinity : sea
  const lines = waterRiverLines(data, sampler, sea)
  const seated = Boolean(settings.riverSeating) && !settings.waterwaysV2
  const strips = lava.rivers.flatMap((r, i) => {
    const points = r.points.length < 2 ? [] : lines?.[i] ?? clipRiverAboveLevel(r.points, hot)
    return points.length < 2 ? [] : [{ points, half: (r.width + 1.5) * 0.5 }]
  })
  const sources = lava.rivers.flatMap(({ source: p }) =>
    p && (settings.dry > 0 || p.surface > hot + 0.02) && !data.caves?.some(c => c.poolRadius > 0 && c.poolX === p.x && c.poolZ === p.z) ? [p] : [])
  const banks: BankSources = { worldSize: size, strips, discs: [...lava.pools, ...(lava.lake ? [lava.lake] : []), ...sources] }
  const liquid = (px: number, pz: number) => {
    const x = wrapCoord(px, size), z = wrapCoord(pz, size)
    return cavernMagmaPoolSurfaceAt(data.caverns ?? [], x, z,
      springCavePoolSurfaceAt(data.caves, x, z, lavaSurfaceAt(lava, x, z, sea, lines, seated ? sampler.heightAt(x, z) : undefined)))
  }
  const ground = { liquid, banks }
  if (sea === SEA_LEVEL) baseGroundCache.set(data, ground)
  return ground
}

const TALL_FOOT = .35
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
    if (now.data === data) freshForest.set(data, { grottos, sites })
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

/** A tree can reach beyond either end and either side of a lane. Bucket
 * that padded rectangle first, leaving the exact taper to touchesLaunch. */
function laneIndex(data: TerrainData, plants: readonly FireSite[]) {
  const lanes = new SceneryOccupancy<Footprint & { lane: LaunchCorridor }>(data.size)
  let spread = 0
  for (const p of plants) spread = Math.max(spread, fireFootprint(p).reach)
  for (const { corridor: lane } of data.fireShelves ?? []) {
    if (!lane) continue
    const { dirX, dirZ, run, end } = lane
    const mid = (end - run) * .5
    const radius = length2D((end + run) * .5 + spread, launchHalfWidth(lane, -run) + spread)
    lanes.register({
      x: lane.x + mid * dirX, z: lane.z + mid * dirZ,
      radius, clearance: .01, category: 'launch', lane,
    })
  }
  return (p: FireSite, x: number, z: number) => {
    const near = lanes.candidates(x, z)
    if (!near.length) return
    const reach = fireFootprint(p).reach
    for (const { lane } of near) if (touchesLaunch(lane, x, z, reach, data.size)) return lane
  }
}

/** Reservations are local to this layout. These plants never enter the physics forest. */
function* layFire(sampler: HeightSampler, options: FireOptions): Generator<SliceStep, FireSite[]> {
  // Consume the original seeded sequence before clearing the new portals.
  const live = sampler, actual = live.data, bed = actual.firePlantingBed
  // Read the grove pattern on undisturbed ledges, including the ones
  // that became landings. Never change the live collider or its sampler.
  const graded = new GroundTiles(actual.size)
  if (bed?.cells.length) {
    const heights = actual.heights.slice()
    const { resolution, cell, size } = actual
    for (let i = 0; i < bed.cells.length; i += 2) {
      const k = bed.cells[i]
      heights[k] = bed.cells[i + 1]
      graded.mark((k % resolution) * cell - size / 2, Math.floor(k / resolution) * cell - size / 2)
    }
    sampler = new HeightSampler({ ...actual, heights })
  }
  const data = actual.firePlantingSites ? { ...actual, caverns: actual.firePlantingSites } : actual
  const sites: FireSite[] = []
  if (!growsFire(data)) return sites
  const { size, layout, lava } = data
  // Plan every player's Fire forest against Fire's own base sea level (SEA_LEVEL = 0) so early
  // and late joiners always get the same plants in the same places (#1247). Submerged trees are
  // then hidden visually and physically together against the live sea level.
  const base = fireBaseGround(live)
  const baseLiquid = base.liquid
  const baseBanks = base.banks
  const random = rng(subSeed(data.seed, 802))
  // Reserve the run after the seeded layout. Rejecting a tree in plant()
  // would change the random stream for every subsequent grove.
  const occupied = structuralOccupancy({ ...data, fireShelves: undefined })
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
  for (const base of data.spaceBases ?? []) {
    for (const d of spaceBaseDiscs(base)) reserve(d, d.r + 8)
    if (base.featured) reserve(base.featured, 38)
  }
  // Keep the original short setback on each side of the lip for this first pass.
  for (const s of bed?.ledges ?? data.fireShelves ?? []) {
    const dx = s.dirX, dz = s.dirZ, step = s.length / 2
    const r = length2D(s.width / 2 + 6, step / 2)
    for (let i = 0; i < 3; i++) {
      const d = (i + 0.5) * step
      reserve({ x: s.x - d * dx, z: s.z - d * dz }, r)
      reserve({ x: s.x + d * dx, z: s.z + d * dz }, r)
    }
  }
  for (const cave of data.caves ?? []) reserve(cave, cave.clearRadius + 4)
  for (const cone of [layout.volcano, ...layout.cones]) reserve(cone, cone.calderaRadius + 12)
  // Include the planned river footprint as well as the active, draped strips.
  // A clipped ribbon can otherwise leave a tree in the channel at a lower sea level.
  for (const river of lava.rivers) if (river.source) reserve(river.source, river.source.radius + FIRE_BANK_MARGIN)
  for (const pool of lava.pools) reserve(pool, pool.radius + FIRE_BANK_MARGIN)
  if (lava.lake) reserve(lava.lake, lava.lake.radius + FIRE_BANK_MARGIN)
  const planned = channels(data)
  const banks = bankBounds(size, baseBanks, planned)
  const normal = { x: 0, y: 1, z: 0 },
    hit = { distance: 0, dirX: 0, dirZ: 0, surface: 0 }
  function rooted(x: number, z: number, tall: boolean, radius: number) {
    const y = sampler.heightAndNormalAt(x, z, normal)
    if (!Number.isFinite(y) || normal.y < (tall ? 0.85 : 0.86)) return null
    if (occupied.overlaps(x, z, radius, Math.max(3, data.cell * 0.75)) || nearCavern(data, x, z, 8 + radius))
      return null
    if (!permitsRoot(sampler, x, z, y)) return null
    // Verify the actual trunk/cycad stem foot stays on drawn Fire soil so no root straddles an obsidian plate edge (#1396, #1700).
    const footR = tall ? TALL_FOOT : 0.24
    if (
      !permitsRoot(sampler, x + footR, z) ||
      !permitsRoot(sampler, x - footR, z) ||
      !permitsRoot(sampler, x, z + footR) ||
      !permitsRoot(sampler, x, z - footR)
    ) return null
    if (y - baseLiquid(x, z) < FIRE_SEA_CLEARANCE) return null
    const reach = FIRE_BANK_MARGIN + radius
    if (banks.overlaps(x, z, reach) && (bankAt(baseBanks, x, z, reach, hit) || bankAt(planned, x, z, reach, hit))) return null
    // Check the entire root neighbourhood against the base sea and inland surface.
    for (let i = 0; i < 8; i++) {
      const ax = x + reach * Math.cos((i * Math.PI) / 4),
        az = z + reach * Math.sin((i * Math.PI) / 4)
      if (sampler.heightAt(ax, az) - baseLiquid(ax, az) < 0.45) return null
    }
    return y
  }
  function plant(rawX: number, rawZ: number, kind: Species, tightUnderstory = false): boolean {
    const x = wrapCoord(rawX, size),
      z = wrapCoord(rawZ, size)
    const tall = tallPlant(kind)
    // Keep both tall species >= 5 m: araucaria (10.5..16 m upper canopy) and fern/palm (5.1..7 m mid canopy).
    const scale = kind === 'araucaria'
      ? 0.90 + random() * 0.48
      : kind === 'fern'
        ? 0.96 + random() * 0.34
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
  const reach = Math.min(size * 0.48, layout.islandRadius * 1.25)
  const gridStep = 10
  const beltAnchors: { x: number; z: number }[] = []
  const plainsAnchors: { x: number; z: number }[] = []
  const maxR2 = reach * reach
  for (let gz = -reach; gz <= reach; gz += gridStep) {
    yield
    for (let gx = -reach; gx <= reach; gx += gridStep) {
      if (gx * gx + gz * gz > maxR2) continue
      const x = wrapCoord(gx + (random() - 0.5) * 5, size)
      const z = wrapCoord(gz + (random() - 0.5) * 5, size)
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
        if (nx * nx + nz * nz > maxR2) continue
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
  // Last, and never inside plant(): a plant refused there would move every one after it (#1095).
  const clear = clearOfPlates(data, sites, p => fireFootprint(p).reach)
    .filter(p => !nearCavern(actual, p.x, p.z, 8 + fireRadius(p.kind, p.scale)))
  const paths = singerClearings(data)
  function besidePaths(p: FireSite) {
    const { reach } = fireFootprint(p)
    return paths.every(c => (p.x-c.x)**2 + (p.z-c.z)**2 >= (c.radius+reach)**2)
  }
  const wild = paths.length ? clear.filter(besidePaths) : clear
  sampler = live
  const launchAt = laneIndex(data, wild)
  // The two finer box means set the signed cavity. Normals read one
  // neighbour. Add a cell for interpolation and the widest trunk foot.
  const radii = cavityRadiiFor(data.cell)
  const soilReach = (1 + Math.max(1, radii[0][0], radii[1][0])) * data.cell + TALL_FOOT
  const displaced: FireSite[] = []
  // The tree fern and cycad have rigid timber cores. Rosettes bend
  // without a trunk and can stay on the landing.
  const blocks = (p: FireSite, x: number, z: number) =>
    p.kind !== 'rosette' && launchAt(p, x, z)
  const outside = bed || data.fireShelves?.length ? wild.filter(p => {
    if (!blocks(p, p.x, p.z)) {
      // This tree already passed rooted on the old heights. Preserve the
      // live sampler's record of which ground a later stroke can affect.
      const reach = Math.max(soilReach, FIRE_BANK_MARGIN + wide(p) + data.cell)
      if (!graded.touches(p.x, p.z, reach)) {
        live.note(p.x, p.z, reach)
        return true
      }
      const y = rooted(p.x, p.z, tallPlant(p.kind), wide(p))
      if (y !== null) {
        p.y = y
        return true
      }
    }
    displaced.push(p)
    return false
  }) : wild
  if (options.unfiltered) return outside

  const space = new PlantSpace(size)
  reserveMushrooms(space, options.grottos ?? [], data.seed)
  const stems = stemSpacing(outside, size, p => trunkRadiusOf(p.kind, p.scale), trunkRadiusOf('cycad', .68 + .52))
  const slide: Slide<FireSite> = {
    accepted: stems.accepted,
    moved(site, x, z) {
      if (stems.overlaps(site, x, z) || blocks(site, x, z)) return null
      const y = rooted(x, z, tallPlant(site.kind), fireRadius(site.kind, site.scale))
      if (y === null || nearCavern(actual, x, z, 8 + fireRadius(site.kind, site.scale))) return null
      const next = { ...site, x, y, z }
      if (!besidePaths(next) || !clearOfPlates(data, [next], p => fireFootprint(p).reach).length) return null
      return next
    },
  }
  const seated = yield* seatSteps(outside, landKinds.fire, p => p.kind, firePlantStack, space, slide)
  // Try the two verges first, then spiral out to nearby soil. Keep each
  // tree's size and heading and give undisturbed plants first choice.
  for (const site of displaced) {
    yield
    const radius = fireFootprint(site).reach
    const c = launchAt(site, site.x, site.z)
    const settle = (x: number, z: number) => {
      const next = slide.moved(site, wrapCoord(x, size), wrapCoord(z, size))
      if (!next) return false
      const stack = firePlantStack(next)
      if (!space.mayStand(stack)) return false
      space.stand(stack)
      stems.accepted(next)
      seated.push(next)
      return true
    }
    let placed = false
    if (c) {
      const u = wrapDelta(c.x, site.x, size), v = wrapDelta(c.z, site.z, size)
      const along = u * c.dirX + v * c.dirZ, side = u * c.dirZ - v * c.dirX < 0 ? -1 : 1
      for (let i = 0; i < 24 && !placed; i++) {
        const d = along + (i % 4 < 2 ? 1 : -1) * Math.floor((i + 2) / 4) * 4
        const w = side * (i % 2 ? -1 : 1) * (launchHalfWidth(c, d - radius) + radius + 1 + i % 3 * 3)
        placed = settle(c.x + d * c.dirX + w * c.dirZ, c.z + d * c.dirZ - w * c.dirX)
      }
    }
    for (let i = 1; i <= 160 && !placed; i++) {
      if (i % 40 === 0) yield
      const angle = site.yaw + i * 2.39996323, reach = 16 * Math.sqrt(i)
      placed = settle(site.x + glassWave(angle + Math.PI / 2) * reach, site.z + glassWave(angle) * reach)
    }
  }
  return seated
}
