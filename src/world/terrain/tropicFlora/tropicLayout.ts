import { ARCHIPELAGO_LOOK, placeSurfBreaks } from '../../../../shared/water/surfBreaks'
import { wrapDelta } from '../../../../shared/wrap'
import { nearCavern } from '../caves/cavernLayout'
import { nearEnclosurePlan } from '../caves/enclosurePlan'
import { SPAWN_BLEND_RADIUS, type TerrainData } from '../generate'
import { fbm, hash2, rng, subSeed } from '../noise'
import { distanceToPolyline } from '../raster'
import { ROAD_FLAT_HALF } from '../roadConstants'
import { HeightSampler } from '../sampler'
import { SceneryOccupancy, structuralOccupancy } from '../sceneryOccupancy'
import { buildSpaceCrabColonies } from '../SpaceCrabs'
import { sampleGrid } from '../surface'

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
}

/** Extract a uniform [0, 1) float from the low 16 bits of a hash (safe after right-shifting). */
const frac16 = (bits: number): number => (bits & 0xffff) / 65536

const CELL = 11.5
const POOL_MARGIN = 4.5
const canopySeed = (data: TerrainData) => subSeed(data.seed, 8021)
const canopyAxis = (half: number, cell: number, bits: number) => -half + (cell + .16 + .68 * frac16(bits)) * CELL

/** The ferns are planted before the canopy. Reserve the possible trunks beside a
 * crown without growing the whole forest again or depending on the current tide. */
export function nearCanopyTrunk(data: TerrainData, pool: { x: number; z: number; radius: number },
  x: number, z: number, radius: number): boolean {
  const half = data.size / 2, n = Math.max(8, Math.floor(data.size / CELL))
  const seed = canopySeed(data)
  // Even the largest fig has a trunk radius of .85 times its scale (at most 1.2).
  const keep = radius + 1.02
  const ix = Math.floor((x + half) / CELL), iz = Math.floor((z + half) / CELL)
  for (let j = iz - 1; j <= iz + 1; j++) for (let i = ix - 1; i <= ix + 1; i++) {
    const cx = (i + n) % n, cz = (j + n) % n, h = hash2(cx, cz, seed)
    const tx = canopyAxis(half, cx, h), tz = canopyAxis(half, cz, h >>> 16)
    if (Math.hypot(wrapDelta(tx, x, data.size), wrapDelta(tz, z, data.size)) >= keep) continue
    if (Math.hypot(wrapDelta(tx, pool.x, data.size), wrapDelta(tz, pool.z, data.size)) >= pool.radius + POOL_MARGIN) return true
  }
  return false
}

/** Minimum clearance kept open around every spawn pad, road, space base, and crab colony. */
export const TROPIC_SPAWN_CLEAR = Math.max(SPAWN_BLEND_RADIUS + 8, 26)
export const TROPIC_ROAD_CLEAR = Math.max(14, ROAD_FLAT_HALF + 7)
export const TROPIC_CRAB_CLEAR = 11
export const TROPIC_SPACEBASE_MARGIN = 10
export const MAX_TROPIC_CANOPY = 1100
export const MAX_TROPIC_COVES = 44
export const MAX_TROPIC_LAGOON = 420

/**
 * Compute deterministic Tropic land groves and sheltered lagoon lotus/lily pad gardens.
 * Returns empty immediately on non-Tropic or dry worlds.
 */
export function buildTropicFloraLayout(
  data: TerrainData,
  sea = 0,
  seaKind = 1,
  seaFrozen = false,
): TropicFloraLayout {
  const empty: TropicFloraLayout = { canopy: [], lagoon: [], coveCount: 0, openCorridorShare: 1 }
  if (
    Math.round(data.settings.look) !== ARCHIPELAGO_LOOK ||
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
    const r = Math.max(sb.footprintRadius, sb.gradeRadius ?? 0)
    occ.register({ x: sb.x, z: sb.z, radius: r, clearance: TROPIC_SPACEBASE_MARGIN, category: 'spaceBase' })
  }

  // Reserve beach space-crab colonies and their routes (#707)
  const crabs = buildSpaceCrabColonies(data, sea, seaKind)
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
  const pools = data.lava.pools.map((p) => ({ x: p.x, z: p.z, r2: (p.radius + POOL_MARGIN) * (p.radius + POOL_MARGIN) }))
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
  const gridSeed = canopySeed(data)
  const maskSeed = subSeed(data.seed, 8022)
  const cells = Math.max(8, Math.floor(worldSize / CELL))
  const normal = { x: 0, y: 1, z: 0 }

  let eligibleLandCells = 0
  let plantedLandCells = 0

  // Prioritize home island first so the player's arrival vista always gets rich groves, then outer isles
  const home = spawns[0] ?? { x: 0, z: 0 }
  const candidates: { cx: number; cz: number; d2: number; h: number }[] = []

  for (let cz = 0; cz < cells; cz++) {
    for (let cx = 0; cx < cells; cx++) {
      const h = hash2(cx, cz, gridSeed)
      const x = canopyAxis(half, cx, h)
      const z = canopyAxis(half, cz, h >>> 16)
      const y = sampler.heightAt(x, z)
      if (y < sea + 0.95 || y > sea + 44) continue
      const dx = wrapDelta(x, home.x, worldSize)
      const dz = wrapDelta(z, home.z, worldSize)
      candidates.push({ cx, cz, d2: dx * dx + dz * dz, h })
    }
  }

  // Deterministic radial priority: nearest islands first, tie-broken by hash
  candidates.sort((a, b) => a.d2 - b.d2 || a.h - b.h)

  for (let idx = 0; idx < candidates.length && canopy.length < MAX_TROPIC_CANOPY; idx++) {
    const c = candidates[idx]
    const h = c.h
    const h2 = hash2(c.cx, c.cz, gridSeed + 13)
    const h3 = hash2(c.cx, c.cz, gridSeed + 29)
    const x = canopyAxis(half, c.cx, h)
    const z = canopyAxis(half, c.cz, h >>> 16)
    const y = sampler.heightAt(x, z)

    if (sampler.normalAt(x, z, normal).y < 0.8) continue
    if (nearSpawn(x, z)) continue
    if (sampleGrid(data, data.roadDist, x, z) < TROPIC_ROAD_CLEAR) continue
    if (occ.overlaps(x, z, 2.4, 4.0)) continue
    if (nearCavern(data, x, z, 18) || nearEnclosurePlan(data, x, z, 10, y)) continue
    if (nearInlandWater(x, z)) continue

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

  // ---------------------------------------------------------------------------
  // 2. FLOATING LAGOON FLORA: Tidewheel and Moonfire
  //    Sheltered shallow turquoise coves, clear of surf breaks, spawn pads, and sea caves
  // ---------------------------------------------------------------------------
  const lagoon: TropicLagoonSite[] = []
  const surfBreaks = placeSurfBreaks(data, sea)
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

  const openCorridorShare = eligibleLandCells > 0 ? 1 - plantedLandCells / eligibleLandCells : 1
  return { canopy, lagoon, coveCount, openCorridorShare }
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
