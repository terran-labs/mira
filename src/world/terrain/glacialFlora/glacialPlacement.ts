import { glacialGroves } from '../../../../shared/previewParams'
import { wrapCoord, wrapDelta } from '../../../../shared/wrap'
import { drain, type SliceStep } from '../../../core/sliced'
import { glacialFissure } from '../../flora/glacialFissure'
import { nearCavern } from '../caves/cavernLayout'
import { SEA_LEVEL, SPAWN_BLEND_RADIUS, type TerrainData } from '../generate'
import { archPierPositions } from '../archLayout'
import { glacialFieldPhases, LOOK_GLACIAL, sampleGlacialField } from '../glacialFields'
import { isFeaturePermitted, resolveBiomeContext } from '../../biomeCanon'
import { glacialPlantingSurvey, lavaSurfaceAt } from '../lava'
import { carried, keepPlants, laidOnceSteps, madeGround, roundStands, type Footing, type WaterIn } from '../madeGround'
import { fbm, hash2, rng, lerp, smoothstep, subSeed } from '../noise'
import { distanceToPolylineCapped } from '../raster'
import { PAD_VEGETATION_CLEAR, ROAD_FLAT_HALF } from '../roadConstants'
import { baselineTerrainOf, type Road } from '../roads'
import { GroveSpacing, grovePoints, groveQuotas, groundHabitat, planGroves, planLoners, type GrovePoint, type Habitat } from '../groves'
import { HeightSampler } from '../sampler'
import type { GrottoSite } from '../Grottos'
import { reserveMushrooms } from '../plantOrder'
import { kindProfile, landKinds, plantStack, PlantSpace, seatSteps, stemSpacing, type Slide } from '../plantSpace'
import { campPlantings, glacialFootprint } from './plantFootprints'
import type { GlacialSpeciesKind } from './glacialSpecies'
import { spaceBaseDiscs } from '../../architecture/baseFootprint'

export interface PlacedGlacialPlant {
  x: number
  y: number
  z: number
  yaw: number
  girth: number
  height: number
  tint: number
  kind: GlacialSpeciesKind
}

interface PlanOptions { grottos?: readonly GrottoSite[]; unfiltered?: boolean; changed?: () => void }

export function glacialPlantStack(p: PlacedGlacialPlant) {
  const id = 'glacial:' + p.kind
  return plantStack(kindProfile(id), id, p)
}

export const GLACIAL_MAX_PLANTS = 2600
/** Minimum dry height above the frozen sea datum so drift-ice flats stay 100% open. */
export const GLACIAL_SEA_CLEAR_HEIGHT = 2.6
/** Horizontal clearance from every road centerline (metres). */
export const GLACIAL_ROAD_CLEAR = ROAD_FLAT_HALF + 6.0
/** Horizontal clearance around every spawn pad centre (metres). */
export const GLACIAL_PAD_CLEAR = Math.max(38, SPAWN_BLEND_RADIUS * 0.65, PAD_VEGETATION_CLEAR + 10)
/** Extra clearance beyond each space base's footprint / graded approach ramp (#542). */
export const GLACIAL_SPACE_BASE_MARGIN = 12
/** Bank clearance beyond each glacial river's half-width so flora never grows through river ice. */
export const GLACIAL_RIVER_MARGIN = 3.5

const unit = (h: number) => (h >>> 0) / 4294967296

/**
 * The grove plan's numbers (#1056, `flora.glacialGroves`). A grove's heart is chosen from the
 * ground (groves.ts); these say how many groves a world holds and how they share the plants.
 * How many plants there are is not here: it is today's grid plan's own total for the same world.
 */
export const GLACIAL_GROVE = {
  /** One grove at most in each cell of this side, metres. */
  spacing: 49,
  /** The share of cells that may hold a grove. The rest are open ice. */
  share: 0.78,
  minRadius: 8,
  maxRadius: 15,
  /** Leave open snow around even the most sheltered patch. */
  maxPlants: 6,
  /** Places a cell tries for its heart. */
  tries: 3,
  /** The least ground a grove settles for (see `suit` below). */
  floor: 0.12,
  /** The share of today's total the groves take, and the share left for plants that stand alone. */
  fill: 0.86,
  lonerFill: 0.04,
  /** Isolated sunroses below this height can seed a small group on a snow shelf. */
  shelfHeight: 7,
  shelfGap: 15,
  shelfRadius: 7,
  /** The most places one grove tries, however large its share. */
  mostTries: 900,
  /** Old trees stand inside this share of the radius; flowers begin beyond `feet`. */
  heart: 0.26,
  feet: 0.3,
  /** One lone plant at most in each cell of this side, in this share of the cells. */
  lonerSpacing: 72,
  lonerShare: 0.1,
  /** How far from a river's or a lake's edge its bank still draws a grove, metres. */
  bank: 26,
  /** How far a grove's heart looks for the glacier's edge, metres. */
  margin: 20,
} as const

/** How far out an ice tree's roots lie on the ground, for each metre of its girth. */
const ROOT_SPREAD = 1.7
/** With groves, no ice tree stands where the ground its roots lie on is this steep: 35 degrees, as metres down for each metre out. */
const TREE_STEEP = 0.7002
/** Sixteen ways round a circle, written out: every player must get the same trees, and sines may differ in their last digit between machines. */
const [A, B, D] = [0.92388, 0.382683, 0.707107]
const ROUND = [
  [1, 0], [A, B], [D, D], [B, A], [0, 1], [-B, A], [-D, D], [-A, B], [-1, 0], [-A, -B], [-D, -D], [-B, -A], [0, -1], [B, -A], [D, -D], [A, -B],
] as const

/**
 * How steep the ground is that a tree's roots lie on, as metres down for each metre out: the tilt of all of it, or
 * the fall to one side where the tree stands on a lip. The normal at the trunk alone is one triangle's, and says nothing of a drop a step away.
 */
function rootSlope(sampler: HeightSampler, x: number, z: number, reach: number): number {
  const y = sampler.heightAt(x, z)
  let gx = 0, gz = 0, fall = 0
  for (const [dx, dz] of ROUND) {
    const h = sampler.heightAt(x + dx * reach, z + dz * reach)
    gx += dx * h
    gz += dz * h
    fall = Math.max(fall, y - h)
  }
  return Math.max((Math.sqrt(gx * gx + gz * gz) * 2) / ROUND.length, fall) / reach
}

export function isGlacialWorld(data: Pick<TerrainData, 'settings'>): boolean {
  return data.settings.look === LOOK_GLACIAL
}

/**
 * Plan all Glacial flora placements deterministically from the world terrain and seed.
 * Returns an empty list immediately on any non-Glacial world.
 */
export function planGlacialFlora(now: HeightSampler, options: PlanOptions = {}): PlacedGlacialPlant[] {
  return drain(glacialFloraPlanSteps(now, options))
}

/** `planGlacialFlora`, a few rows at a time (#866). */
export function* glacialFloraPlanSteps(now: HeightSampler, options: PlanOptions = {}): Generator<SliceStep, PlacedGlacialPlant[]> {
  if (!isFeaturePermitted(resolveBiomeContext({ settings: now.data.settings }), 'flora:glacial-flora')) return []
  // Read once: a room's setting may arrive between two pieces, and half a plan of each is neither.
  const groves = glacialGroves.value >= 0.5, made = madeGround(now)
  if (options.unfiltered) return yield* layGlacialFlora(made, options, groves)
  const own = made === now
  const laid = own ? yield* layGlacialFlora(made, options, groves)
    : yield* laidOnceSteps(now, `ice ${groves} ${roundStands(options.grottos)}`, () => layGlacialFlora(made, { grottos: options.grottos }, groves))
  keepPlants(now.data, 'ice', laid, () => GLACIAL_RIVER_MARGIN)
  if (own) return laid
  // Always copies: the family clears its camp's view by moving these, and the next stroke starts from the same list.
  const plants: PlacedGlacialPlant[] = [], places: number[] = []
  for (let i = 0; i < laid.length; i++) {
    const p = carriedPlant(now, laid[i])
    if (p) { plants.push(p); places.push(i) }
  }
  const move = campPlantings.get(laid[0])?.move
  if (move && plants.length) campPlantings.set(plants[0], {
    plants, changed: options.changed,
    move: (i, x, z) => { const p = move(places[i], x, z); return p && carriedPlant(now, p) },
  })
  return plants
}

const plantWater: WaterIn = (x, z, world) => lavaSurfaceAt(world.lava, x, z, SEA_LEVEL)
const footing = (p: PlacedGlacialPlant): Footing =>
  ({ radius: GLACIAL_RIVER_MARGIN, up: p.kind === 'bristlecone' ? 0.72 : p.kind === 'chimes' ? 0.82 : 0.78, dry: 0.6, road: GLACIAL_ROAD_CLEAR })
/** A plant laid on the world as it was made, as shaped ground now carries it (madeGround.ts). */
function carriedPlant(now: HeightSampler, laid: PlacedGlacialPlant): PlacedGlacialPlant | null {
  const rise = carried(now, plantWater, laid.x, laid.z, footing(laid))
  return rise === null ? null : { ...laid, y: laid.y + rise }
}

function* layGlacialFlora(ground: HeightSampler, options: PlanOptions, groves: boolean): Generator<SliceStep, PlacedGlacialPlant[]> {
  const base = baselineTerrainOf(ground.data)
  const baseGround = base?.heights && base.roadDist
    ? new HeightSampler({ ...ground.data, heights: base.heights, roadDist: base.roadDist })
    : ground
  const survey = glacialPlantingSurvey(baseGround)
  yield
  const plants = yield* standSteps(survey, options, groves, ground)
  // Layout follows the original survey, but every root sits on today's ground.
  // Filtered plans re-seat onto ground before seatSteps so PlantSpace checks final heights.
  if (survey !== ground && options.unfiltered) {
    for (const p of plants) p.y += ground.heightAt(p.x, p.z) - survey.heightAt(p.x, p.z)
  }
  return plants
}

function* standSteps(sampler: HeightSampler, options: PlanOptions, groves: boolean, ground: HeightSampler): Generator<SliceStep, PlacedGlacialPlant[]> {
  const data = sampler.data

  const size = data.size
  const half = size * 0.5
  const seed = subSeed(data.seed, 0x676c6638) // 'glf8'
  const phases = glacialFieldPhases(data.seed)
  const seaDatum = SEA_LEVEL
  const summit = Math.max(seaDatum + 80, data.layout.summitHeight)
  const bristleCeiling = seaDatum + (summit - seaDatum) * 0.84
  const flowerCeiling = seaDatum + (summit - seaDatum) * 0.9

  // Build compact exclusion discs (monument, caves, space bases + ramps, arch piers, pools)
  type Disc = { x: number; z: number; r2: number }
  const excl: Disc[] = []
  // What a base stands on, and the whole lot round it, which was kept bare until #542.
  const built: Disc[] = [], yards: Disc[] = []
  const within = (discs: readonly Disc[], x: number, z: number): boolean => {
    for (let i = 0; i < discs.length; i++) {
      const dx = wrapDelta(x, discs[i].x, size), dz = wrapDelta(z, discs[i].z, size)
      if (dx * dx + dz * dz < discs[i].r2) return true
    }
    return false
  }
  if (data.monument) {
    const r = data.monument.radius + 6
    excl.push({ x: data.monument.x, z: data.monument.z, r2: r * r })
  }
  for (const c of data.caves ?? []) {
    const r = c.clearRadius + 5
    excl.push({ x: c.x, z: c.z, r2: r * r })
  }
  for (const sb of data.spaceBases ?? []) {
    for (const d of spaceBaseDiscs(sb)) built.push({ x: d.x, z: d.z, r2: (d.r + GLACIAL_SPACE_BASE_MARGIN) ** 2 })
    yards.push({ x: sb.x, z: sb.z, r2: (Math.max(sb.footprintRadius, sb.gradeRadius ?? 0) + GLACIAL_SPACE_BASE_MARGIN) ** 2 })
    if (sb.featured) excl.push({ x: sb.featured.x, z: sb.featured.z, r2: 38 * 38 })
  }
  for (const a of data.arches ?? []) {
    const r = a.pierRadius + 5
    const r2 = r * r
    for (const pier of archPierPositions(a)) excl.push({ x: pier.x, z: pier.z, r2 })
  }
  if (data.lava.lake) {
    const r = data.lava.lake.radius + 5
    excl.push({ x: data.lava.lake.x, z: data.lava.lake.z, r2: r * r })
  }
  for (const p of data.lava.pools) {
    const r = p.radius + 5
    excl.push({ x: p.x, z: p.z, r2: r * r })
  }
  for (const lake of data.inlandLakes ?? []) {
    const r = lake.radius + 5
    excl.push({ x: lake.x, z: lake.z, r2: r * r })
  }
  const padR2 = GLACIAL_PAD_CLEAR * GLACIAL_PAD_CLEAR
  const spawns = data.layout.spawns
  // Keep Pass 1 / Pass 2 / grove RNG bit-identical against pre-finalization roads, then
  // filter finished plants against final ground.data.roads below so zero plants shift or sit
  // on newly connected roads (#1325). Key lookup on ground.data because glacialPlantingSurvey
  // shallow-clones data into a new object.
  const roads = baselineTerrainOf(ground.data)?.roads ?? ground.data.roads
  const finalRoads = ground.data.roads
  const rivers = data.lava.rivers
  const roadCap = GLACIAL_ROAD_CLEAR + 4

  const onRoad = (list: readonly Road[], x: number, z: number): boolean => {
    for (let i = 0; i < list.length; i++) {
      if (distanceToPolylineCapped(list[i].points, list[i].closed, x, z, roadCap) < GLACIAL_ROAD_CLEAR)
        return true
    }
    return false
  }

  const isExcluded = (x: number, z: number, y: number): boolean => {
    for (let i = 0; i < spawns.length; i++) {
      const dx = wrapDelta(x, spawns[i].x, size)
      const dz = wrapDelta(z, spawns[i].z, size)
      if (dx * dx + dz * dz < padR2) return true
    }
    if (within(excl, x, z)) return true
    if (nearCavern(data, x, z, 10)) return true
    if (roads.length > 0 && onRoad(roads, x, z)) return true
    if (rivers.length > 0) {
      for (let i = 0; i < rivers.length; i++) {
        const clear = rivers[i].width * 0.5 + GLACIAL_RIVER_MARGIN
        if (distanceToPolylineCapped(rivers[i].points, false, x, z, clear) < clear) return true
      }
    }
    const surface = lavaSurfaceAt(data.lava, x, z, seaDatum)
    if (Number.isFinite(surface) && y < surface + 0.6) return true
    return false
  }

  const out: PlacedGlacialPlant[] = []
  const n = { x: 0, y: 1, z: 0 }
  // Every cell rolls its own dice (#1383). They once came off a single run for the whole planet, and a plant more or
  // less in one place moved all that came after it: the Yeti family plans its walk round these plants. What grows in
  // a yard is added last.
  const yard: PlacedGlacialPlant[] = []
  // Its cell's number: who stays where a world has too many, and who seeds a shelf first. No plant's turn hangs on another's.
  const turns = new Map<PlacedGlacialPlant, number>()
  const byTurn = (a: PlacedGlacialPlant, b: PlacedGlacialPlant): number => turns.get(a)! - turns.get(b)!
  const keep = (p: PlacedGlacialPlant, turn: number, inYard: boolean): void => { turns.set(p, turn); (inYard ? yard : out).push(p) }
  // Grow a bell on the sheltered side of a clump. Recheck its own footprint
  // so a permitted parent can never reach across a pad or graded approach.
  function chimes(x: number, z: number, angle: number, distance: number, dice: () => number, turn: number, inYard: boolean) {
    x = wrapCoord(x + Math.cos(angle) * distance, size)
    z = wrapCoord(z + Math.sin(angle) * distance, size)
    const y = sampler.heightAt(x, z)
    if (y < seaDatum + GLACIAL_SEA_CLEAR_HEIGHT || y > flowerCeiling || isExcluded(x, z, y)) return
    // A bell of a clump outside never came up in a yard.
    if (!inYard && within(yards, x, z)) return
    sampler.normalAt(x, z, n)
    if (n.y < 0.82) return
    const height = 0.73 + 0.47 * dice()
    const bell: PlacedGlacialPlant = {
      kind: 'chimes',
      x,
      y: y - 0.13 * height,
      z,
      yaw: dice() * 2 * Math.PI,
      girth: height,
      height,
      tint: 0.91 + 0.17 * dice(),
    }
    if (!within(built, x, z)) keep(bell, turn, inYard)
  }
  const reachSq = (data.layout.islandRadius * 1.28) ** 2

  // Pass 1: Sweeping non-collider drivable Frost Bristlecone stands (12 m jittered grid)
  const treeSpacing = 12
  const treeCells = Math.floor(size / treeSpacing)
  for (let cz = 0; cz < treeCells; cz++) {
    if ((cz & 15) === 15) yield
    for (let cx = 0; cx < treeCells; cx++) {
      const h = hash2(cx, cz, seed)
      const x = -half + (cx + 0.16 + 0.68 * unit(h)) * treeSpacing
      const z = -half + (cz + 0.16 + 0.68 * unit(hash2(cx, cz, seed + 5))) * treeSpacing
      if (x * x + z * z > reachSq) continue

      // Sweeping organic stand bands across rocky lunar-frost ridges & valley flanks
      const grove = fbm(x * 0.0052 + 11.3, z * 0.0052 - 7.1, seed ^ 0x1357, 3)
      const roll = unit(hash2(cx, cz, seed + 17))
      const standMask = smoothstep(-0.08, 0.34, grove)
      if (standMask < 0.18 || roll > standMask * 0.82) continue

      const y = sampler.heightAt(x, z)
      if (y < seaDatum + GLACIAL_SEA_CLEAR_HEIGHT + 0.6 || y > bristleCeiling) continue

      // Prefer rocky lunar-frost benches and ridge margins (glacialMask < 0.54)
      const glacialMask = sampleGlacialField(x, z, size, phases)
      if (glacialMask > 0.56) continue
      const rockPreference = 1 - smoothstep(0.28, 0.56, glacialMask) * 0.65
      if (roll > standMask * 0.82 * rockPreference) continue

      sampler.normalAt(x, z, n)
      if (n.y < 0.72) continue
      if (isExcluded(x, z, y)) continue

      const h2 = hash2(cx, cz, seed + 31)
      const scale = lerp(0.74, 1.32, unit(h2))
      if (within(built, x, z)) continue
      const turn = hash2(cx, cz, seed ^ 0x7961), dice = rng(turn), inYard = within(yards, x, z)
      const girth = scale * lerp(0.88, 1.14, dice())
      const yaw = dice() * Math.PI * 2
      const tint = lerp(0.9, 1.08, unit(hash2(cx, cz, seed + 53)))

      keep({
        x,
        y: y - 0.35 * scale,
        z,
        yaw,
        girth,
        height: scale,
        tint,
        kind: 'bristlecone',
      }, turn, inYard)
      if (dice() < 0.3) chimes(x, z, yaw + 2.4, 4.6, dice, turn, inYard)
    }
  }

  // Pass 2: Cryo-Sunrose colonies along glacial shelves, ice margins & sheltered ledges (11 m grid)
  const flowerSpacing = 11
  const flowerCells = Math.floor(size / flowerSpacing)
  for (let cz = 0; cz < flowerCells; cz++) {
    if ((cz & 15) === 15) yield
    for (let cx = 0; cx < flowerCells; cx++) {
      // 279 here and 0x72ff below start the flowers' dice. Any numbers would do for one meadow or another; these two leave
      // the flowers round the Yetis' fires as they were, on eight worlds, when each cell got its own dice (#1383).
      const h = hash2(cx, cz, seed ^ 0x4c4f5455) // 'LOTU'
      const x = -half + (cx + 0.15 + 0.7 * unit(h)) * flowerSpacing
      const z = -half + (cz + 0.15 + 0.7 * unit(hash2(cx, cz, seed + 279))) * flowerSpacing
      if (x * x + z * z > reachSq) continue

      const colony = fbm(x * 0.0068 - 5.7, z * 0.0068 + 13.4, seed ^ 0x2468, 3)
      const roll = unit(hash2(cx, cz, seed + 71))
      const colonyMask = smoothstep(-0.04, 0.36, colony)
      if (colonyMask < 0.16 || roll > colonyMask * 0.78) continue

      const y = sampler.heightAt(x, z)
      if (y < seaDatum + GLACIAL_SEA_CLEAR_HEIGHT || y > flowerCeiling) continue

      // Flourishes on opaline glacial shelves, ice margins, and frosty benches (glacialMask >= 0.20)
      const glacialMask = sampleGlacialField(x, z, size, phases)
      if (glacialMask < 0.18) continue
      // Peak blooms along glacier shelf edges (0.28..0.88) and frozen highland basins
      const shelfAffinity = 0.55 + 0.45 * smoothstep(0.18, 0.55, glacialMask)
      if (roll > colonyMask * 0.78 * shelfAffinity) continue

      sampler.normalAt(x, z, n)
      if (n.y < 0.78) continue
      if (isExcluded(x, z, y)) continue

      const h2 = hash2(cx, cz, seed + 89)
      const scale = lerp(0.8, 1.38, unit(h2))
      if (within(built, x, z)) continue
      const turn = hash2(cx, cz, seed ^ 0x72ff), dice = rng(turn), inYard = within(yards, x, z)
      const girth = scale * lerp(0.92, 1.12, dice())
      const yaw = dice() * Math.PI * 2
      const tint = lerp(0.92, 1.08, unit(hash2(cx, cz, seed + 107)))

      keep({
        x,
        y: y - 0.1 * scale,
        z,
        yaw,
        girth,
        height: scale,
        tint,
        kind: 'sunrose',
      }, turn, inYard)
      if (dice() < 0.72) chimes(x, z, yaw, 3.1 * scale, dice, turn, inYard)
    }
  }

  // Thin large worlds across the whole map instead of cutting off the last rows.
  if (out.length > GLACIAL_MAX_PLANTS) {
    // In the order of their turns, so the yards' share can come off the end without baring any one place.
    out.sort(byTurn)
    out.length = Math.max(0, GLACIAL_MAX_PLANTS - yard.length)
  }
  // Groves (#1056). The grid plan above is today's, and its total is the budget: the same plants,
  // gathered. Nothing below can plant more than `budget`, whatever GLACIAL_GROVE is tuned to.
  if (groves) {
    yield
    const G = GLACIAL_GROVE
    const budget = out.length
    // The original sunrose colonies locate low snow shelves. Keep isolated
    // flowers there as possible hearts, leaving dense stands to the main pass.
    const shelves = out.filter(p => p.kind === 'sunrose' && p.y < seaDatum + G.shelfHeight &&
      sampleGlacialField(p.x, p.z, size, phases) > .9 && sampler.normalAt(p.x, p.z, n).y > .99).sort(byTurn)
    out.length = 0
    const groveSeed = subSeed(seed, 0x67726f76) // 'grov'
    const heightAt = (x: number, z: number) => sampler.heightAt(x, z)
    // A grove keeps off a base's whole lot. What grows in the yard is the grid's (#542), added last.
    const barred = (x: number, z: number, y: number): boolean => within(yards, x, z) || isExcluded(x, z, y)
    const windX = data.layout.windX,
      windZ = data.layout.windZ
    const habitat: Habitat = { slope: 0, hollow: 0, lee: 0, bench: 0 }
    const lakes: { x: number; z: number; r: number }[] = []
    if (data.lava.lake) lakes.push({ x: data.lava.lake.x, z: data.lava.lake.z, r: data.lava.lake.radius + 5 })
    for (const p of data.lava.pools) lakes.push({ x: p.x, z: p.z, r: p.radius + 5 })
    for (const lake of data.inlandLakes ?? []) lakes.push({ x: lake.x, z: lake.z, r: lake.radius + 5 })
    // 0 to 1: how close a place is to a river's or a lake's edge, outside its keep-out.
    const bankAt = (x: number, z: number): number => {
      let best = 0
      for (let i = 0; i < rivers.length; i++) {
        const clear = rivers[i].width * 0.5 + GLACIAL_RIVER_MARGIN
        const d = distanceToPolylineCapped(rivers[i].points, false, x, z, clear + G.bank) - clear
        if (d >= 0 && d < G.bank && 1 - d / G.bank > best) best = 1 - d / G.bank
      }
      for (let i = 0; i < lakes.length; i++) {
        const dx = wrapDelta(x, lakes[i].x, size)
        const dz = wrapDelta(z, lakes[i].z, size)
        const d = Math.sqrt(dx * dx + dz * dz) - lakes[i].r
        if (d >= 0 && d < G.bank && 1 - d / G.bank > best) best = 1 - d / G.bank
      }
      return best
    }
    // 0 to 1: the glacier's edge within reach, where ice meets rock and the ice cracks.
    const marginAt = (x: number, z: number): number => {
      let lo = sampleGlacialField(x, z, size, phases)
      let hi = lo
      for (let i = 0; i < 4; i++) {
        const v = sampleGlacialField(x + (i === 0 ? G.margin : i === 1 ? -G.margin : 0), z + (i === 2 ? G.margin : i === 3 ? -G.margin : 0), size, phases)
        if (v < lo) lo = v
        if (v > hi) hi = v
      }
      return hi - lo
    }
    // How much the ground invites a grove's heart: a lee side, a hollow, a bench under a ridge,
    // a bank, the glacier's edge. Level open ice with none of them scores under the floor.
    // Dry shelves beyond the central island can hold camps and foraging grounds too.
    const suit = (x: number, z: number): number => {
      const y = sampler.heightAt(x, z)
      if (y < seaDatum + GLACIAL_SEA_CLEAR_HEIGHT + 0.6 || y > flowerCeiling) return 0
      groundHabitat(heightAt, x, z, 14, windX, windZ, habitat)
      if (habitat.slope > 0.45 || barred(x, z, y)) return 0
      const hollow = habitat.hollow <= 0 ? 0 : habitat.hollow >= 2.5 ? 1 : habitat.hollow / 2.5
      const lee = habitat.lee > 0 ? habitat.lee : 0
      const worth = 0.12 + 0.3 * lee + 0.3 * hollow + 0.3 * habitat.bench + 0.4 * bankAt(x, z) + 0.22 * marginAt(x, z)
      return worth * (1 - habitat.slope / 0.45)
    }
    const spacing = new GroveSpacing(size)
    const tree = (x: number, z: number, scale: number, roll: number): boolean => {
      const y = sampler.heightAt(x, z)
      if (y < seaDatum + GLACIAL_SEA_CLEAR_HEIGHT + 0.6 || y > bristleCeiling) return false
      // Room first: it is the cheapest test and, in a grove's heart, the commonest refusal.
      const girth = scale * lerp(0.88, 1.14, unit(hash2(roll, 12, groveSeed)))
      if (!spacing.fits(x, z, 2.4 * girth)) return false
      // Bristlecones belong to the rock. On the glacier itself fewer take.
      if (unit(hash2(roll, 11, groveSeed)) > 0.75 && sampleGlacialField(x, z, size, phases) > 0.56) return false
      if (sampler.normalAt(x, z, n).y < 0.72 || barred(x, z, y)) return false
      spacing.add(x, z, 2.4 * girth)
      const yaw = unit(hash2(roll, 13, groveSeed)) * Math.PI * 2
      out.push({ x, y: y - 0.35 * scale, z, yaw, girth, height: scale, tint: lerp(0.9, 1.08, unit(hash2(roll, 14, groveSeed))), kind: 'bristlecone' })
      return true
    }
    const flower = (x: number, z: number, roll: number): boolean => {
      const y = sampler.heightAt(x, z)
      if (y < seaDatum + GLACIAL_SEA_CLEAR_HEIGHT || y > flowerCeiling) return false
      const bell = unit(hash2(roll, 21, groveSeed)) < 0.42
      const grown = unit(hash2(roll, 23, groveSeed))
      const scale = bell ? 0.73 + 0.47 * grown : lerp(0.8, 1.38, grown)
      const girth = bell ? scale : scale * lerp(0.92, 1.12, unit(hash2(roll, 24, groveSeed)))
      const room = bell ? 1.1 * scale : 1.7 * girth
      if (!spacing.fits(x, z, room)) return false
      // Sunroses belong to the ice. On bare rock fewer open.
      if (!bell && unit(hash2(roll, 22, groveSeed)) > 0.75 && sampleGlacialField(x, z, size, phases) < 0.18) return false
      if (sampler.normalAt(x, z, n).y < (bell ? 0.82 : 0.78) || barred(x, z, y)) return false
      spacing.add(x, z, room)
      const yaw = unit(hash2(roll, 25, groveSeed)) * Math.PI * 2
      const tint = bell ? 0.91 + 0.17 * unit(hash2(roll, 26, groveSeed)) : lerp(0.92, 1.08, unit(hash2(roll, 26, groveSeed)))
      out.push({ x, y: y - (bell ? 0.13 : 0.1) * scale, z, yaw, girth, height: scale, tint, kind: bell ? 'chimes' : 'sunrose' })
      return true
    }
    const plant = (p: GrovePoint): boolean => {
      const pick = unit(hash2(p.roll, 31, groveSeed))
      // A gentle snow shelf gets a low flowering patch, keeping the horizon open.
      if (sampleGlacialField(p.x, p.z, size, phases) > .9 && sampler.normalAt(p.x, p.z, n).y > .99) return flower(p.x, p.z, p.roll)
      // The heart: the grove's old trees, the largest nearest the middle.
      if (p.rim < G.heart) return tree(p.x, p.z, lerp(1.34, 1.02, p.rim / G.heart) * lerp(0.94, 1.04, unit(hash2(p.roll, 32, groveSeed))), p.roll)
      // Most of a grove stands inside six tenths of its radius: the rim is reached by then.
      const out01 = Math.min(1, (p.rim - G.heart) / (0.62 - G.heart))
      // Flowers and chimes gather at the grove's feet and along its sunny edge. North is -z.
      const sunny = 0.5 + (0.5 * p.oz) / p.rim
      const flowers = p.rim < G.feet ? 0 : (0.35 + 0.65 * sunny) * (0.4 + 0.6 * out01)
      if (pick < flowers) return flower(p.x, p.z, p.roll)
      // Younger and smaller trees toward the rim, and fewer of them.
      if (pick > 1 - lerp(0.6, 0.1, out01)) return tree(p.x, p.z, lerp(1.0, 0.62, out01) * lerp(0.92, 1.08, unit(hash2(p.roll, 32, groveSeed))), p.roll)
      return false
    }
    const sites = planGroves({ size, seed: groveSeed, spacing: G.spacing, minRadius: G.minRadius, maxRadius: G.maxRadius, share: G.share, tries: G.tries, suit, floor: G.floor })
    // Each grove's share of the budget follows its ground and its area. The shares never sum past it.
    const quotas = groveQuotas(sites, Math.floor(budget * G.fill))
    for (let g = 0; g < sites.length; g++) {
      if ((g & 7) === 0) yield
      const quota = Math.min(G.maxPlants, quotas[g])
      if (quota <= 0) continue
      // Most places end as nothing: they fall outside a lobe, lose to the thinning rim, find bad
      // ground or, in the crowded heart, stand too close to a plant already there.
      const points = grovePoints(sites[g], { size, seed: groveSeed, tries: Math.min(G.mostTries, quota * 14), core: 0.6 })
      let planted = 0
      // Old trees take their room first, then the young, then the flowers at their feet.
      for (let i = 0; i < points.length && planted < quota; i++) if (points[i].rim < G.heart && plant(points[i])) planted++
      for (let i = 0; i < points.length && planted < quota; i++) if (points[i].rim >= G.heart && plant(points[i])) planted++
    }
    // Spend the loner allowance on small families on low ground first.
    // Use the same spacing, grove scatter and all the ordinary exclusions.
    const allowance = Math.min(budget - out.length, Math.floor(budget * G.lonerFill))
    const limit = out.length + allowance
    for (let i = 0; i < shelves.length && out.length < limit; i++) {
      if ((i & 7) === 0) yield
      const { x, z } = shelves[i]
      if (!spacing.fits(x, z, G.shelfGap) || shelves.some(p => p !== shelves[i] &&
        wrapDelta(x, p.x, size) ** 2 + wrapDelta(z, p.z, size) ** 2 < 12 ** 2)) continue
      const roll = hash2(turns.get(shelves[i])!, 43, groveSeed)
      if (!flower(x, z, roll)) continue
      const end = Math.min(limit, out.length + 1 + (roll & 1))
      const site = { id: roll, x, z, radius: G.shelfRadius, vigor: 1 }
      for (const p of grovePoints(site, { size, seed: groveSeed, tries: 28, core: .6 })) {
        if (out.length === end) break
        flower(p.x, p.z, p.roll)
      }
    }
    // A few stand alone on the open ice: a small tree, or a flower.
    for (const p of planLoners({ size, seed: groveSeed + 1, spacing: G.lonerSpacing, share: G.lonerShare })) {
      if (out.length >= limit) break
      if (unit(hash2(p.roll, 41, groveSeed)) < 0.6) tree(p.x, p.z, lerp(0.66, 1.05, unit(hash2(p.roll, 42, groveSeed))), p.roll)
      else flower(p.x, p.z, p.roll)
    }
  }
  const plants = out.concat(yard.slice(0, GLACIAL_MAX_PLANTS - out.length))
  // Where a root shows its underside no ice tree stands (#1056). Taken out of the finished layout, so nothing else moves.
  // Nor does a plant open over a crack in the ice. Asked again wherever the spacing below moves a plant to.
  const holds = (p: PlacedGlacialPlant, x: number, z: number): boolean => {
    const tree = p.kind === 'bristlecone'
    if (tree && rootSlope(sampler, x, z, ROOT_SPREAD * p.girth) >= TREE_STEEP) return false
    if (sampleGlacialField(x, z, size, phases) < .01) return true
    if (glacialFissure(x, z, size, phases)) return false
    const radius = (tree ? ROOT_SPREAD : .8) * p.girth
    // Sunrose petals lie flat on the snow, beyond the reach of the roots.
    const petals = p.kind === 'sunrose' ? glacialFootprint(p).reach : 0
    for (let i = 0; i < ROUND.length; i += 2) {
      const [dx, dz] = ROUND[i]
      if (glacialFissure(x + dx * radius, z + dz * radius, size, phases)) return false
      if (petals && glacialFissure(x + dx * petals, z + dz * petals, size, phases)) return false
    }
    return true
  }
  const clearOfFinalRoads = (p: PlacedGlacialPlant): boolean =>
    finalRoads === roads || !onRoad(finalRoads, p.x, p.z)
  const planted = (groves ? plants.filter(p => holds(p, p.x, p.z)) : plants).filter(clearOfFinalRoads)
  if (options.unfiltered) return planted
  if (sampler !== ground) {
    for (const p of planted) p.y += ground.heightAt(p.x, p.z) - sampler.heightAt(p.x, p.z)
  }

  // Keep the original rolls and the slope test above. The ground, groves and animal
  // planners all use this final list, whether the plan was drained or made in pieces.
  const space = new PlantSpace(size)
  reserveMushrooms(space, options.grottos ?? [], data.seed)
  const radius = (p: PlacedGlacialPlant) => p.kind === 'bristlecone' ? 2.4 * p.girth
    : p.kind === 'chimes' ? 1.1 * p.height : 1.7 * p.girth
  let widest = 0
  for (const p of planted) widest = Math.max(widest, radius(p))
  const stems = stemSpacing<PlacedGlacialPlant>([], size, radius, widest)
  for (let i = 0; i < planted.length; i++) {
    if (i % 64 === 0) yield
    stems.accepted(planted[i])
  }
  const slide: Slide<PlacedGlacialPlant> = {
    accepted: stems.accepted,
    // The chime's own seeded rotation chooses the starting spoke. No shared dice.
    fallbackHeading: p => p.kind === 'chimes' ? p.yaw : undefined,
    moved(p, x, z) {
      const tree = p.kind === 'bristlecone', bell = p.kind === 'chimes'
      // Groves stand on dry shelves beyond the central island too.
      if (!groves && !bell && x * x + z * z > reachSq) return null
      if (within(built, x, z) || within(yards, x, z) !== within(yards, p.x, p.z)) return null
      if (stems.overlaps(p, x, z)) return null
      const y = sampler.heightAt(x, z)
      if (y < seaDatum + GLACIAL_SEA_CLEAR_HEIGHT + (tree ? .6 : 0) || y > (tree ? bristleCeiling : flowerCeiling)) return null
      if (sampler.normalAt(x, z, n).y < (tree ? .72 : bell ? .82 : .78) || isExcluded(x, z, y) || (finalRoads !== roads && onRoad(finalRoads, x, z))) return null
      if (groves && !holds(p, x, z)) return null
      const gy = sampler === ground ? y : ground.heightAt(x, z)
      return { ...p, x, z, y: gy - (tree ? .35 : bell ? .13 : .1) * p.height }
    },
  }
  const final = yield* seatSteps(planted, landKinds.glacial, p => p.kind, glacialPlantStack, space, slide)
  if (groves && final.length) campPlantings.set(final[0], {
    plants: final, changed: options.changed,
    move(i, x, z) {
      const p = slide.moved(final[i], x, z)
      if (!p || !space.mayStand(glacialPlantStack(p))) return null
      return p
    },
  })
  return final
}
