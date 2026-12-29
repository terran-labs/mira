import { drain, type SliceStep } from '../../../core/sliced'
import { placeSurfBreaks } from '../../../../shared/water/surfBreaks'
import { wrapDelta } from '../../../../shared/wrap'
import { nearCavern } from '../caves/cavernLayout'
import { nearEnclosurePlan } from '../caves/enclosurePlan'
import { SPAWN_BLEND_RADIUS, type TerrainData } from '../generate'
import { lavaSurfaceAt } from '../lava'
import { builtOn, keepPlants, standing } from '../madeGround'
import { fbm, hash2, rng, subSeed } from '../noise'
import { distanceToPolyline } from '../raster'
import { ROAD_FLAT_HALF } from '../roadConstants'
import { HeightSampler } from '../sampler'
import { SceneryOccupancy, structuralOccupancy } from '../sceneryOccupancy'
import { arrivalGroundOf } from '../spawn'
import { buildSpaceCrabColonies } from '../SpaceCrabs'
import { isFeaturePermitted, resolveBiomeContext } from '../../biomeCanon'
import { sampleGrid } from '../surface'
import { spaceBaseDiscs } from '../../architecture/baseFootprint'
import { PlantSpace, kindProfile, landKinds, plantStack, seatSteps, stemSpacing, type PlantStack, type Slide } from '../plantSpace'

export type TropicCanopyKind = 'sunscroll' | 'cathedral-fig'
export type TropicLagoonKind = 'tidewheel' | 'moonfire'

export interface TropicCanopySite {
  x: number
  y: number
  z: number
  yaw: number
  scale: number
  tint: number
  variant: number
  kind: TropicCanopyKind
}

export interface TropicLagoonSite {
  x: number
  z: number
  yaw: number
  scale: number
  tint: number
  variant: number
  kind: TropicLagoonKind
  radius: number
  coveIndex: number
}

export interface TropicFloraLayout {
  canopy: TropicCanopySite[]
  lagoon: TropicLagoonSite[]
  coveCount: number
  /** Fraction of eligible island dry-land cells left open as drivable clearings/corridors. */
  openCorridorShare: number
  /** Canopy trees the layout planted before any was removed for cutting through another kind (issue 1016). */
  canopyPlanned?: number
}

export function tropicCanopyProfile(kind: TropicCanopyKind) {
  return kindProfile(kind === 'cathedral-fig' ? 'tropic:Cathedral Fig' : 'tropic:Sunscroll Tree Fern')
}

/** A canopy tree's room (plantSpace.ts): its trunk, roots and crown by height, as it is drawn. */
export function tropicCanopyStack(site: TropicCanopySite): PlantStack {
  const fig = site.kind === 'cathedral-fig'
  return plantStack(
    tropicCanopyProfile(site.kind),
    fig ? 'tropic:fig' : 'tropic:sunscroll',
    { x: site.x, y: site.y, z: site.z, yaw: site.yaw, girth: site.scale, height: site.scale },
  )
}

/** Extract a uniform [0, 1) float from the low 16 bits of a hash (safe after right-shifting). */
const frac16 = (bits: number): number => (bits & 0xffff) / 65536

/** Minimum clearance kept open around every spawn pad, road, space base, and crab colony. */
export const TROPIC_SPAWN_CLEAR = Math.max(SPAWN_BLEND_RADIUS + 8, 26)
export const TROPIC_ROAD_CLEAR = Math.max(14, ROAD_FLAT_HALF + 7)
export const TROPIC_CRAB_CLEAR = 11
export const TROPIC_SPACEBASE_MARGIN = 10
export const MAX_TROPIC_CANOPY = 1100
export const MAX_TROPIC_COVES = 44
export const MAX_TROPIC_LAGOON = 420

/** The ground a tall plant's foot takes, m. */
const CANOPY_ROOM = 2.4

interface SettledTropicFlora { sea: number; space: PlantSpace; layout: Readonly<TropicFloraLayout> }
const settled = new WeakMap<TerrainData, SettledTropicFlora>()

/** Shore birds may read the planted sites without starting a layout scan. */
export function plantedTropicFlora(data: TerrainData, sea: number): Readonly<TropicFloraLayout> | undefined {
  const known = settled.get(data)
  return known?.sea === sea ? known.layout : undefined
}

/**
 * The plants, the mushrooms and the shore birds share one plan. Only the latest waterline of each terrain is kept.
 * On ground somebody has shaped, `space` is the room the plants took as the world was made: the mushrooms are laid there too (madeGround.ts).
 */
export function* settleTropicFlora(data: TerrainData, sea: number): Generator<SliceStep, SettledTropicFlora> {
  const known = settled.get(data)
  if (known?.sea === sea) return known
  let plan: SettledTropicFlora
  if (data.made) {
    const laid = yield* settleTropicFlora(data.made, sea)
    plan = { sea, space: laid.space, layout: carriedTropic(data, laid.layout, sea) }
  } else {
    const space = new PlantSpace(data.size)
    const layout = yield* layTropicFlora(data, sea, 1, false, { space })
    announce(data, layout)
    plan = { sea, space, layout }
  }
  settled.set(data, plan)
  return plan
}

export function tropicFloraAt(data: TerrainData, sea: number): Readonly<TropicFloraLayout> {
  return drain(settleTropicFlora(data, sea)).layout
}

/** Lets build mode ask whether one of them stands where a piece goes. */
function announce(made: TerrainData, laid: Readonly<TropicFloraLayout>): void {
  keepPlants(made, 'tropic canopy', laid.canopy, () => CANOPY_ROOM)
  keepPlants(made, 'tropic lagoon', laid.lagoon, p => p.radius)
}

/** What was laid on the world as it was made, as the ground now carries it. */
function carriedTropic(data: TerrainData, laid: Readonly<TropicFloraLayout>, sea: number): TropicFloraLayout {
  if (!data.made) return laid
  const now = new HeightSampler(data)
  return {
    ...laid,
    canopy: standing(now, 'tropic canopy', (x, z, world) => lavaSurfaceAt(world.lava, x, z, sea), laid.canopy, () => ({ radius: CANOPY_ROOM, up: 0.8, dry: 0.95, road: TROPIC_ROAD_CLEAR })),
    lagoon: laid.lagoon.filter(p => !builtOn(data, p.x, p.z, p.radius) && hasLagoonDepth(now, sea, p.x, p.z, p.radius) && !(lavaSurfaceAt(data.lava, p.x, p.z, sea) > sea) && sampleGrid(data, data.roadDist, p.x, p.z) >= TROPIC_ROAD_CLEAR + p.radius),
  }
}

/**
 * `unfiltered` returns every tree the layout planted, clashes included (the census's "before").
 * `canopyOnly` skips the lagoon gardens, for a caller that wants the trees alone.
 * `space` is the plants already standing; the surviving canopy is seated into it.
 */
interface TropicOptions { unfiltered?: boolean; canopyOnly?: boolean; space?: PlantSpace }

/** A Tropic world's groves and lagoon gardens, on its ground as it now is (madeGround.ts). */
export function buildTropicFloraLayout(...args: Parameters<typeof tropicLayoutSteps>): TropicFloraLayout {
  return drain(tropicLayoutSteps(...args))
}

export function* tropicLayoutSteps(
  data: TerrainData,
  sea = 0,
  seaKind = 1,
  seaFrozen = false,
  options: TropicOptions = {},
): Generator<SliceStep, TropicFloraLayout> {
  const plain = seaKind === 1 && !seaFrozen && !options.unfiltered && !options.canopyOnly && !options.space
  const laid = data.made && plain ? (yield* settleTropicFlora(data.made, sea)).layout
    : yield* layTropicFlora(data.made ?? data, sea, seaKind, seaFrozen, options)
  if (!data.made && plain) announce(data, laid)
  return carriedTropic(data, laid, sea)
}

/**
 * Compute deterministic Tropic land groves and sheltered lagoon lotus/lily pad gardens.
 * Returns empty immediately on non-Tropic or dry worlds.
 */
function* layTropicFlora(
  data: TerrainData,
  sea: number,
  seaKind: number,
  seaFrozen: boolean,
  options: TropicOptions,
): Generator<SliceStep, TropicFloraLayout> {
  const empty: TropicFloraLayout = { canopy: [], lagoon: [], coveCount: 0, openCorridorShare: 1, canopyPlanned: 0 }
  if (
    !isFeaturePermitted(resolveBiomeContext({ settings: data.settings, sea, seaKind, seaFrozen }), 'flora:tropic-flora') ||
    data.settings.dry > 0 ||
    seaKind !== 1 ||
    seaFrozen ||
    !Number.isFinite(sea)
  ) {
    return empty
  }

  const sampler = new HeightSampler(data)
  const worldSize = data.size
  const half = worldSize * 0.5
  const occ = structuralOccupancy(data)
  const treeOcc = new SceneryOccupancy(worldSize)

  // Reserve space bases and graded approach ramps (#542)
  for (const sb of data.spaceBases ?? []) {
    for (const d of spaceBaseDiscs(sb)) {
      occ.register({ x: d.x, z: d.z, radius: d.r, clearance: TROPIC_SPACEBASE_MARGIN, category: 'spaceBase' })
    }
  }

  // Reserve beach space-crab colonies and their routes (#707)
  yield
  const crabs = buildSpaceCrabColonies(data, sea, seaKind)
  yield
  for (const seed of crabs.seeds) {
    occ.register({ x: seed.homeX, z: seed.homeZ, radius: 4, clearance: TROPIC_CRAB_CLEAR, category: 'crab' })
  }
  for (const route of crabs.routes) {
    const len = route.xs.length
    for (let k = 0; k < len; k += 3) {
      occ.register({
        x: route.xs[k],
        z: route.zs[k],
        radius: 3,
        clearance: TROPIC_CRAB_CLEAR,
        category: 'crabRoute',
      })
    }
  }

  // Reserve inland cascade pools & river channels
  const pools = data.lava.pools.map((p) => ({ x: p.x, z: p.z, r2: (p.radius + 4.5) * (p.radius + 4.5) }))
  const rivers = data.lava.rivers
  const spawns = data.layout.spawns

  const nearSpawn = (x: number, z: number, extra = 0): boolean => {
    const r2 = (TROPIC_SPAWN_CLEAR + extra) * (TROPIC_SPAWN_CLEAR + extra)
    for (let i = 0; i < spawns.length; i++) {
      const dx = wrapDelta(x, spawns[i].x, worldSize)
      const dz = wrapDelta(z, spawns[i].z, worldSize)
      if (dx * dx + dz * dz < r2) return true
    }
    return false
  }

  const nearInlandWater = (x: number, z: number): boolean => {
    for (let i = 0; i < pools.length; i++) {
      const dx = wrapDelta(x, pools[i].x, worldSize)
      const dz = wrapDelta(z, pools[i].z, worldSize)
      if (dx * dx + dz * dz < pools[i].r2) return true
    }
    for (let i = 0; i < rivers.length; i++) {
      if (distanceToPolyline(rivers[i].points, false, x, z) < rivers[i].width * 0.5 + 4.5) return true
    }
    return false
  }

  // ---------------------------------------------------------------------------
  // 1. LAND CANOPY GROVES: Sunscroll and Cathedral Fig
  //    Generous non-collider drive-through corridors + lush memorable island groves
  // ---------------------------------------------------------------------------
  const canopy: TropicCanopySite[] = []
  const gridSeed = subSeed(data.seed, 8021)
  const maskSeed = subSeed(data.seed, 8022)
  const cell = 11.5
  const cells = Math.max(8, Math.floor(worldSize / cell))
  const normal = { x: 0, y: 1, z: 0 }

  let eligibleLandCells = 0
  let plantedLandCells = 0

  /** Ground a canopy tree may root in: the layout's own tests, in its order, for a planted tree and for one that slides (issue 1016). */
  const canopyGround = (x: number, z: number, y: number): boolean => {
    if (sampler.normalAt(x, z, normal).y < 0.8) return false
    if (nearSpawn(x, z)) return false
    if (sampleGrid(data, data.roadDist, x, z) < TROPIC_ROAD_CLEAR) return false
    if (occ.overlaps(x, z, 2.4, 4.0)) return false
    if (nearCavern(data, x, z, 18) || nearEnclosurePlan(data, x, z, 10, y)) return false
    if (nearInlandWater(x, z)) return false
    return true
  }
  /** The trunk spacing a tree was planted with: wider in the coastal belt. A site's `y` is sunk 0.12 m. */
  const spacingOf = (site: TropicCanopySite): number => (site.y + 0.12 < sea + 8.5 ? 4.5 : 4.2)

  // Prioritize home island first so the player's arrival vista always gets rich groves, then outer isles
  const home = arrivalGroundOf(sampler)
  const candidates: { cx: number; cz: number; d2: number; h: number }[] = []

  for (let cz = 0; cz < cells; cz++) {
    if (cz % 4 === 0) yield
    for (let cx = 0; cx < cells; cx++) {
      const h = hash2(cx, cz, gridSeed)
      const x = -half + (cx + 0.16 + 0.68 * frac16(h)) * cell
      const z = -half + (cz + 0.16 + 0.68 * frac16(h >>> 16)) * cell
      const y = sampler.heightAt(x, z)
      if (y < sea + 0.95 || y > sea + 44) continue
      const dx = wrapDelta(x, home.x, worldSize)
      const dz = wrapDelta(z, home.z, worldSize)
      candidates.push({ cx, cz, d2: dx * dx + dz * dz, h })
    }
  }

  // Deterministic radial priority: nearest islands first, tie-broken by hash
  yield
  candidates.sort((a, b) => a.d2 - b.d2 || a.h - b.h)

  for (let idx = 0; idx < candidates.length && canopy.length < MAX_TROPIC_CANOPY; idx++) {
    if (idx % 48 === 0) yield
    const c = candidates[idx]
    const h = c.h
    const h2 = hash2(c.cx, c.cz, gridSeed + 13)
    const h3 = hash2(c.cx, c.cz, gridSeed + 29)
    const x = -half + (c.cx + 0.16 + 0.68 * frac16(h)) * cell
    const z = -half + (c.cz + 0.16 + 0.68 * frac16(h >>> 16)) * cell
    const y = sampler.heightAt(x, z)

    if (!canopyGround(x, z, y)) continue

    eligibleLandCells++

    // Broad organic drivable meadow corridors carved by smooth low-frequency fbm (~42% open driving swaths!)
    const groveNoise = fbm(x * 0.0085, z * 0.0085, maskSeed, 2)
    const coastalBelt = y < sea + 8.5
    // Figs form graceful loose clusters along beaches while preserving wide beach corridors;
    // Sunscrolls form lush glades inland with broad open green driving avenues between groves.
    const inGrove = groveNoise > -0.02 || (coastalBelt && groveNoise > -0.18 && frac16(h3) < 0.48)
    if (!inGrove) continue

    const roll = frac16(h2)
    const chance = coastalBelt ? 0.56 : 0.64
    if (roll > chance) continue

    // Generous intra-grove trunk spacing (8.5 m min) so vehicles weave freely through every grove
    const spacingR = coastalBelt ? 4.5 : 4.2
    if (treeOcc.overlaps(x, z, spacingR, 0)) continue

    // Prop roots gather at the coast, with taller fern stands farther inland.
    const variant = frac16(h2 >>> 16) < (coastalBelt ? 0.56 : 0.31) ? 1 : 0
    const kind: TropicCanopyKind = variant ? 'cathedral-fig' : 'sunscroll'
    const scale = 0.84 + 0.36 * frac16(h3 >>> 8)
    const yaw = frac16(h3 >>> 16) * Math.PI * 2
    const tint = 0.88 + 0.22 * frac16(h2 >>> 8)

    canopy.push({ x, y: y - 0.12, z, yaw, scale, tint, variant, kind })
    treeOcc.register({ x, z, radius: spacingR, clearance: 0, category: 'tropicTree' })
    plantedLandCells++
  }

  // Resolve conflicts after planting so the original rolls and the lagoon stay unchanged.
  const canopyPlanned = canopy.length
  // A tree that cuts another kind may slide clear, onto ground the layout would have planted and
  // no closer to any other canopy tree than the layout's own spacing.
  let seated = canopy
  if (!options.unfiltered) {
    const stems = stemSpacing<TropicCanopySite>([], worldSize, spacingOf, 4.5)
    for (let i = 0; i < canopy.length; i++) {
      if (i % 64 === 0) yield
      stems.accepted(canopy[i])
    }
    const slide: Slide<TropicCanopySite> = {
      accepted: stems.accepted,
      moved(site, x, z) {
        const y = sampler.heightAt(x, z)
        const mine = Math.max(spacingOf(site), y < sea + 8.5 ? 4.5 : 4.2)
        if (stems.overlaps(site, x, z, mine)) return null
        if (y < sea + 0.95 || y > sea + 44 || !canopyGround(x, z, y)) return null
        return { ...site, x, y: y - 0.12, z }
      },
    }
    seated = yield* seatSteps(canopy, landKinds.tropic, site => site.kind, tropicCanopyStack,
      options.space ?? new PlantSpace(worldSize), slide)
  }
  const openShare = eligibleLandCells > 0 ? 1 - plantedLandCells / eligibleLandCells : 1
  if (options.canopyOnly) return { canopy: seated, lagoon: [], coveCount: 0, openCorridorShare: openShare, canopyPlanned }

  // ---------------------------------------------------------------------------
  // 2. FLOATING LAGOON FLORA: Tidewheel and Moonfire
  //    Sheltered shallow turquoise coves, clear of surf breaks, spawn pads, and sea caves
  // ---------------------------------------------------------------------------
  const lagoon: TropicLagoonSite[] = []
  yield
  const surfBreaks = placeSurfBreaks(data, sea)
  yield
  const coveOcc = new SceneryOccupancy(worldSize)
  const lagoonOcc = new SceneryOccupancy(worldSize)
  const coveSeed = subSeed(data.seed, 8041)
  const coveCell = 24
  const coveCells = Math.max(8, Math.floor(worldSize / coveCell))

  const nearSurfBreak = (x: number, z: number): boolean => {
    for (let i = 0; i < surfBreaks.length; i++) {
      const sb = surfBreaks[i]
      const dx = wrapDelta(x, sb.cx, worldSize)
      const dz = wrapDelta(z, sb.cz, worldSize)
      const r = Math.max(sb.rx, sb.rz) + 16
      if (dx * dx + dz * dz < r * r) return true
    }
    return false
  }

  /** Check that a circular floating pad of radius `padR` sits strictly over water with zero beach clipping. */
  const floatsCleanly = (x: number, z: number, padR: number): boolean => {
    // A sheltered cluster centre alone cannot protect the outer plants.
    if (nearSpawn(x, z, 8) || nearSurfBreak(x, z) || nearInlandWater(x, z)) return false
    if (sampleGrid(data, data.roadDist, x, z) < TROPIC_ROAD_CLEAR + padR) return false
    if (
      occ.overlaps(x, z, padR, 4) ||
      nearCavern(data, x, z, 18 + padR) ||
      nearEnclosurePlan(data, x, z, 12 + padR, sea)
    )
      return false
    return hasLagoonDepth(sampler, sea, x, z, padR)
  }

  /** Verify the water site is sheltered near an island shore (dry land 12-30 m away) so gardens hug coves. */
  const isShelteredCove = (x: number, z: number): boolean => {
    let landHits = 0
    for (let a = 0; a < 8; a++) {
      const ang = (a / 8) * Math.PI * 2
      const cosA = Math.cos(ang)
      const sinA = Math.sin(ang)
      if (
        sampler.heightAt(x + cosA * 18, z + sinA * 18) > sea + 0.35 ||
        sampler.heightAt(x + cosA * 28, z + sinA * 28) > sea + 0.45
      ) {
        landHits++
      }
    }
    return landHits >= 2
  }

  const coveCandidates: { x: number; z: number; d2: number; h: number }[] = []
  for (let cz = 0; cz < coveCells; cz++) {
    if (cz % 8 === 0) yield
    for (let cx = 0; cx < coveCells; cx++) {
      const h = hash2(cx, cz, coveSeed)
      const x = -half + (cx + 0.2 + 0.6 * frac16(h)) * coveCell
      const z = -half + (cz + 0.2 + 0.6 * frac16(h >>> 16)) * coveCell
      const depth = sea - sampler.heightAt(x, z)
      if (depth < 0.55 || depth > 3.5) continue
      const dx = wrapDelta(x, home.x, worldSize)
      const dz = wrapDelta(z, home.z, worldSize)
      coveCandidates.push({ x, z, d2: dx * dx + dz * dz, h })
    }
  }

  // Prioritize sheltered coves around home island first so arriving players spot turquoise lotus bays immediately!
  coveCandidates.sort((a, b) => a.d2 - b.d2 || a.h - b.h)

  let coveCount = 0
  for (
    let i = 0;
    i < coveCandidates.length && coveCount < MAX_TROPIC_COVES && lagoon.length < MAX_TROPIC_LAGOON;
    i++
  ) {
    if (i % 4 === 0) yield
    const c = coveCandidates[i]
    const { x, z, h } = c
    if (coveOcc.overlaps(x, z, 22, 0)) continue
    if (nearSpawn(x, z, 10)) continue
    if (sampleGrid(data, data.roadDist, x, z) < 18) continue
    if (occ.overlaps(x, z, 6.5, 6.0)) continue
    if (nearCavern(data, x, z, 22) || nearEnclosurePlan(data, x, z, 14, sea)) continue
    if (nearSurfBreak(x, z)) continue
    if (!isShelteredCove(x, z)) continue
    if (!floatsCleanly(x, z, 1.6)) continue

    const next = rng(h ^ 0x51a7f3)
    const clusterItems: TropicLagoonSite[] = []

    // Reserve the large crown first, then stagger pads and younger blooms around it.
    const count = Math.min(MAX_TROPIC_LAGOON - lagoon.length, 8 + Math.floor(next() * 4))
    for (let j = 0; j < count; j++) {
      const pad = j % 3 !== 0
      const scale = j === 0 ? 0.96 + next() * 0.16 : pad ? 0.55 + next() * 0.46 : 0.51 + next() * 0.39
      // Include the fluted margin, petal curl and lateral drift.
      const radius = (pad ? 1.73 : 1.5) * scale + 0.02
      for (let attempt = 0; attempt < 9; attempt++) {
        const angle = next() * Math.PI * 2
        const dist = j === 0 ? 0 : 2 + Math.sqrt(next()) * 7.6
        const px = x + Math.cos(angle) * dist,
          pz = z + Math.sin(angle) * dist
        if (lagoonOcc.overlaps(px, pz, radius, 0.24) || !floatsCleanly(px, pz, radius)) continue
        clusterItems.push({
          x: px,
          z: pz,
          yaw: next() * Math.PI * 2,
          scale,
          tint: 0.92 + next() * 0.17,
          variant: pad ? 2 : 3,
          kind: pad ? 'tidewheel' : 'moonfire',
          radius,
          coveIndex: coveCount,
        })
        lagoonOcc.register({ x: px, z: pz, radius, clearance: 0.24, category: 'lagoon' })
        break
      }
    }

    if (clusterItems.length >= 3) {
      for (const item of clusterItems) lagoon.push(item)
      coveOcc.register({ x, z, radius: 22, clearance: 0, category: 'cove' })
      coveCount++
    }
  }

  return { canopy: seated, lagoon, coveCount, openCorridorShare: openShare, canopyPlanned }
}

/** Use the same clearance while the tide is moving as when planting the settled shoreline. */
export function hasLagoonDepth(sampler: HeightSampler, sea: number, x: number, z: number, radius: number) {
  const depth = sea - sampler.heightAt(x, z)
  const r = radius + 0.45
  return (
    depth >= 0.32 && depth <= 4.2 &&
    sea - sampler.heightAt(x + r, z) >= 0.16 &&
    sea - sampler.heightAt(x - r, z) >= 0.16 &&
    sea - sampler.heightAt(x, z + r) >= 0.16 &&
    sea - sampler.heightAt(x, z - r) >= 0.16
  )
}
