/**
 * Pure deterministic layout for live Tropic (`archipelago`) vegetation (#802):
 *  - Land groves (`giant-tree-fern` & `cretaceous-palm`): lush prehistoric groves across Tropic's
 *    islands with large swaths of non-collider drivable forested corridors and open meadow/beach
 *    driving lanes clear of spawn pads, roads, space bases (#542), beach crab colonies (#707),
 *    monuments, arches, caverns/sea-caves, and cascade channels.
 *  - Floating lagoon gardens (`tropic-lilypad` 1.5-3.2 m, `tropic-lotus-natural`, `tropic-lotus-fantasy`
 *    1.9 m): clustered organically in sheltered turquoise lagoons, shallow island coves, and calm bays,
 *    strictly over open shallow water so no lily pad clips dry beach, and clear of spawn pads,
 *    roads, sea-cave mouths, space bases, and active surf breaks.
 */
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

export type TropicCanopyKind = 'giant-tree-fern' | 'cretaceous-palm'
export type TropicLagoonKind = 'tropic-lilypad' | 'tropic-lotus-natural' | 'tropic-lotus-fantasy'

/** Variant indices for TropicCanopyForest (4 variants: 2 tree ferns, 2 coastal palms). */
export const TROPIC_CANOPY_VARIANTS = [
  { kind: 'giant-tree-fern' as TropicCanopyKind, seed: 101, height: 7.4 },
  { kind: 'giant-tree-fern' as TropicCanopyKind, seed: 202, height: 6.0 },
  { kind: 'cretaceous-palm' as TropicCanopyKind, seed: 303, height: 8.6 },
  { kind: 'cretaceous-palm' as TropicCanopyKind, seed: 404, height: 7.3 },
] as const

/** Variant indices for TropicLagoonFlora (5 variants covering all 3 floating species). */
export const TROPIC_LAGOON_VARIANTS = [
  { kind: 'tropic-lilypad' as TropicLagoonKind, seed: 701, diameter: 2.0 },
  { kind: 'tropic-lilypad' as TropicLagoonKind, seed: 702, diameter: 3.0 },
  { kind: 'tropic-lotus-natural' as TropicLagoonKind, seed: 711, diameter: 0.65 },
  { kind: 'tropic-lotus-natural' as TropicLagoonKind, seed: 712, diameter: 0.65 },
  { kind: 'tropic-lotus-fantasy' as TropicLagoonKind, seed: 721, diameter: 1.9 },
] as const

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

/** Minimum clearance kept open around every spawn pad, road, space base, and crab colony. */
export const TROPIC_SPAWN_CLEAR = Math.max(SPAWN_BLEND_RADIUS + 8, 26)
export const TROPIC_ROAD_CLEAR = ROAD_FLAT_HALF + 7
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
      occ.register({ x: route.xs[k], z: route.zs[k], radius: 3, clearance: TROPIC_CRAB_CLEAR, category: 'crabRoute' })
    }
  }

  // Reserve inland cascade pools & river channels
  const pools = data.lava.pools.map(p => ({ x: p.x, z: p.z, r2: (p.radius + 4.5) * (p.radius + 4.5) }))
  const rivers = data.lava.rivers
  const spawns = data.layout.spawns
  const spawnClear2 = TROPIC_SPAWN_CLEAR * TROPIC_SPAWN_CLEAR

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
  // 1. LAND CANOPY GROVES: Giant Tree Ferns & Cretaceous Coastal Palms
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

  // Prioritize home island first so the player's arrival vista always gets rich groves, then outer isles
  const home = spawns[0] ?? { x: 0, z: 0 }
  const candidates: { cx: number; cz: number; d2: number; h: number }[] = []

  for (let cz = 0; cz < cells; cz++) {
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
  candidates.sort((a, b) => a.d2 - b.d2 || a.h - b.h)

  for (let idx = 0; idx < candidates.length && canopy.length < MAX_TROPIC_CANOPY; idx++) {
    const c = candidates[idx]
    const h = c.h
    const h2 = hash2(c.cx, c.cz, gridSeed + 13)
    const h3 = hash2(c.cx, c.cz, gridSeed + 29)
    const x = -half + (c.cx + 0.16 + 0.68 * frac16(h)) * cell
    const z = -half + (c.cz + 0.16 + 0.68 * frac16(h >>> 16)) * cell
    const y = sampler.heightAt(x, z)

    if (sampler.normalAt(x, z, normal).y < 0.80) continue
    if (nearSpawn(x, z)) continue
    if (sampleGrid(data, data.roadDist, x, z) < TROPIC_ROAD_CLEAR) continue
    if (occ.overlaps(x, z, 2.4, 4.0)) continue
    if (nearCavern(data, x, z, 18) || nearEnclosurePlan(data, x, z, 10, y)) continue
    if (nearInlandWater(x, z)) continue

    eligibleLandCells++

    // Broad organic drivable meadow corridors carved by smooth low-frequency fbm (~42% open driving swaths!)
    const groveNoise = fbm(x * 0.0085, z * 0.0085, maskSeed, 2)
    const coastalBelt = y < sea + 8.5
    // Coastal palms form graceful loose clusters along beaches while preserving wide beach corridors;
    // Giant Tree Ferns form lush glades inland with broad open green driving avenues between groves.
    const inGrove = groveNoise > -0.02 || (coastalBelt && groveNoise > -0.18 && frac16(h3) < 0.48)
    if (!inGrove) continue

    const roll = frac16(h2)
    const chance = coastalBelt ? 0.56 : 0.64
    if (roll > chance) continue

    // Generous intra-grove trunk spacing (8.5 m min) so vehicles weave freely through every grove
    const spacingR = coastalBelt ? 4.5 : 4.2
    if (treeOcc.overlaps(x, z, spacingR, 0)) continue

    // Natural ecological zonation:
    // - Lower coastal belt (sea + 0.95..8.5 m): ~78% Cretaceous Coastal Palms, 22% Giant Tree Ferns
    // - Transition slope (sea + 8.5..15 m): ~45% Coastal Palms, 55% Giant Tree Ferns
    // - Inland emerald glades & mesas (sea + 15..44 m): ~88% Giant Tree Ferns, 12% Coastal Palms
    const pick = frac16(h2 >>> 16)
    const isPalm =
      y < sea + 8.5 ? pick < 0.78 : y < sea + 15.0 ? pick < 0.45 : pick < 0.12
    const subPick = (h3 >>> 16) & 1
    const variant = isPalm ? 2 + subPick : subPick
    const kind: TropicCanopyKind = isPalm ? 'cretaceous-palm' : 'giant-tree-fern'
    const scale = 0.84 + 0.36 * frac16(h3 >>> 8)
    const yaw = frac16(h3 >>> 16) * Math.PI * 2
    const tint = 0.88 + 0.22 * frac16(h2 >>> 8)

    canopy.push({ x, y: y - 0.12, z, yaw, scale, tint, variant, kind })
    treeOcc.register({ x, z, radius: spacingR, clearance: 0, category: 'tropicTree' })
    plantedLandCells++
  }

  // ---------------------------------------------------------------------------
  // 2. FLOATING LAGOON FLORA: Victoria Lily Pads + Natural & Oversized Fantasy Lotus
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
    const centerDepth = sea - sampler.heightAt(x, z)
    if (centerDepth < 0.32 || centerDepth > 4.2) return false
    const checkR = padR + 0.45
    if (sea - sampler.heightAt(x + checkR, z) < 0.16) return false
    if (sea - sampler.heightAt(x - checkR, z) < 0.16) return false
    if (sea - sampler.heightAt(x, z + checkR) < 0.16) return false
    if (sea - sampler.heightAt(x, z - checkR) < 0.16) return false
    return true
  }

  /** Verify the water site is sheltered near an island shore (dry land 12-30 m away) so gardens hug coves. */
  const isShelteredCove = (x: number, z: number): boolean => {
    let landHits = 0
    for (let a = 0; a < 8; a++) {
      const ang = (a / 8) * Math.PI * 2
      const cosA = Math.cos(ang)
      const sinA = Math.sin(ang)
      if (sampler.heightAt(x + cosA * 18, z + sinA * 18) > sea + 0.35 || sampler.heightAt(x + cosA * 28, z + sinA * 28) > sea + 0.45) {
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
  for (let i = 0; i < coveCandidates.length && coveCount < MAX_TROPIC_COVES && lagoon.length < MAX_TROPIC_LAGOON; i++) {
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

    // 1. Anchor with 1-2 oversized 1.9 m Fantasy Lotus crowns
    const fantasyCount = next() < 0.58 ? 2 : 1
    for (let f = 0; f < fantasyCount; f++) {
      const ang = next() * Math.PI * 2
      const dist = f === 0 ? next() * 1.4 : 2.8 + next() * 3.2
      const px = x + Math.cos(ang) * dist
      const pz = z + Math.sin(ang) * dist
      const scale = 0.88 + next() * 0.22
      const radius = 0.98 * scale
      if (!floatsCleanly(px, pz, radius)) continue
      if (lagoonOcc.overlaps(px, pz, radius, 0.35)) continue
      if (nearSpawn(px, pz, 8) || nearEnclosurePlan(data, px, pz, 12, sea)) continue
      clusterItems.push({
        x: px,
        z: pz,
        yaw: next() * Math.PI * 2,
        scale,
        tint: 0.94 + next() * 0.12,
        variant: 4,
        kind: 'tropic-lotus-fantasy',
        radius,
        coveIndex: coveCount,
      })
      lagoonOcc.register({ x: px, z: pz, radius, clearance: 0.35, category: 'lotus' })
    }

    // 2. Cluster 4-7 Victoria Floating Lily Pads (1.5-3.2 m diameter) around the cove
    const padCount = 4 + Math.floor(next() * 4)
    for (let p = 0; p < padCount && lagoon.length + clusterItems.length < MAX_TROPIC_LAGOON; p++) {
      for (let attempt = 0; attempt < 6; attempt++) {
        const ang = next() * Math.PI * 2
        const dist = 1.6 + Math.sqrt(next()) * 7.8
        const px = x + Math.cos(ang) * dist
        const pz = z + Math.sin(ang) * dist
        const big = next() < 0.42
        const variant = big ? 1 : 0
        const scale = big ? 0.86 + next() * 0.2 : 0.78 + next() * 0.32
        const radius = (big ? 1.5 : 1.0) * scale
        if (!floatsCleanly(px, pz, radius)) continue
        if (lagoonOcc.overlaps(px, pz, radius, 0.22)) continue
        if (nearSpawn(px, pz, 8) || nearEnclosurePlan(data, px, pz, 12, sea)) continue
        clusterItems.push({
          x: px,
          z: pz,
          yaw: next() * Math.PI * 2,
          scale,
          tint: 0.9 + next() * 0.18,
          variant,
          kind: 'tropic-lilypad',
          radius,
          coveIndex: coveCount,
        })
        lagoonOcc.register({ x: px, z: pz, radius, clearance: 0.22, category: 'lilypad' })
        break
      }
    }

    // 3. Nestle 2-4 photorealistic Natural Lotus blossoms among the Victoria pads
    const natCount = 2 + Math.floor(next() * 3)
    for (let n = 0; n < natCount && lagoon.length + clusterItems.length < MAX_TROPIC_LAGOON; n++) {
      for (let attempt = 0; attempt < 6; attempt++) {
        const ang = next() * Math.PI * 2
        const dist = 1.2 + Math.sqrt(next()) * 7.2
        const px = x + Math.cos(ang) * dist
        const pz = z + Math.sin(ang) * dist
        const scale = 0.92 + next() * 0.34
        const radius = 0.42 * scale
        if (!floatsCleanly(px, pz, radius)) continue
        if (lagoonOcc.overlaps(px, pz, radius, 0.18)) continue
        if (nearSpawn(px, pz, 8) || nearEnclosurePlan(data, px, pz, 12, sea)) continue
        clusterItems.push({
          x: px,
          z: pz,
          yaw: next() * Math.PI * 2,
          scale,
          tint: 0.94 + next() * 0.14,
          variant: next() < 0.5 ? 2 : 3,
          kind: 'tropic-lotus-natural',
          radius,
          coveIndex: coveCount,
        })
        lagoonOcc.register({ x: px, z: pz, radius, clearance: 0.18, category: 'lotus' })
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
