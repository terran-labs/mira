/**
 * Deterministic placement of live Glacial (Ice) biome flora (#802):
 *  - Frost-Crowned Bristlecones (`glacial-bristlecone`): sweeping non-collider drivable stands
 *    along lunar-frost ridges, valley flanks, and highland benches.
 *  - Crystalline Ice-Lotus (`glacial-ice-lotus`): luminous sapphire-and-alabaster crystalline
 *    rosette meadows along glacial shelves, opaline ice margins, and sheltered valley ledges.
 *
 * Strictly clears open frozen sea drift flats, spawn pads, roads, space bases and graded ramps
 * (#542), caves, caverns, arches, monument, and lava/water pools.
 */
import { wrapDelta } from '../../../../shared/wrap'
import { nearCavern } from '../caves/cavernLayout'
import { SEA_LEVEL, SPAWN_BLEND_RADIUS, type TerrainData } from '../generate'
import { archPierPositions } from '../archLayout'
import { glacialFieldPhases, LOOK_GLACIAL, sampleGlacialField } from '../glacialFields'
import { fbm, hash2, lerp, smoothstep, subSeed } from '../noise'
import { distanceToPolylineCapped } from '../raster'
import { PAD_VEGETATION_CLEAR, ROAD_FLAT_HALF } from '../roadConstants'
import type { HeightSampler } from '../sampler'
import type { GlacialSpeciesKind } from './glacialSpecies'

export interface PlacedGlacialPlant {
  x: number
  y: number
  z: number
  yaw: number
  girth: number
  height: number
  tint: number
  variant: number
  kind: GlacialSpeciesKind
}

export const GLACIAL_MAX_PLANTS = 2600
/** Minimum dry height above the frozen sea datum so drift-ice flats stay 100% open. */
export const GLACIAL_SEA_CLEAR_HEIGHT = 2.6
/** Horizontal clearance from every road centerline (metres). */
export const GLACIAL_ROAD_CLEAR = ROAD_FLAT_HALF + 6.0
/** Horizontal clearance around every spawn pad centre (metres). */
export const GLACIAL_PAD_CLEAR = Math.max(SPAWN_BLEND_RADIUS * 0.65, PAD_VEGETATION_CLEAR + 10)
/** Extra clearance beyond each space base's footprint / graded approach ramp (#542). */
export const GLACIAL_SPACE_BASE_MARGIN = 12

const unit = (h: number) => (h >>> 0) / 4294967296

export function isGlacialWorld(data: Pick<TerrainData, 'settings'>): boolean {
  return data.settings.look === LOOK_GLACIAL
}

/**
 * Plan all Glacial flora placements deterministically from the world terrain and seed.
 * Returns an empty list immediately on any non-Glacial world.
 */
export function planGlacialFlora(sampler: HeightSampler): PlacedGlacialPlant[] {
  const data = sampler.data
  if (!isGlacialWorld(data)) return []

  const size = data.size
  const half = size * 0.5
  const seed = subSeed(data.seed, 0x676c6638) // 'glf8'
  const phases = glacialFieldPhases(data.seed)
  const seaDatum = SEA_LEVEL
  const summit = Math.max(seaDatum + 80, data.layout.summitHeight)
  const bristleCeiling = seaDatum + (summit - seaDatum) * 0.84
  const lotusCeiling = seaDatum + (summit - seaDatum) * 0.90

  // Build compact exclusion discs (monument, caves, space bases + ramps, arch piers, pools)
  const excl: { x: number; z: number; r2: number }[] = []
  if (data.monument) {
    const r = data.monument.radius + 6
    excl.push({ x: data.monument.x, z: data.monument.z, r2: r * r })
  }
  for (const c of data.caves ?? []) {
    const r = c.clearRadius + 5
    excl.push({ x: c.x, z: c.z, r2: r * r })
  }
  for (const sb of data.spaceBases ?? []) {
    const r = Math.max(sb.footprintRadius, sb.gradeRadius ?? 0) + GLACIAL_SPACE_BASE_MARGIN
    excl.push({ x: sb.x, z: sb.z, r2: r * r })
  }
  for (const a of data.arches ?? []) {
    const r = a.pierRadius + 5
    const r2 = r * r
    for (const pier of archPierPositions(a)) excl.push({ x: pier.x, z: pier.z, r2 })
  }
  for (const p of data.lava.pools) {
    const r = p.radius + 5
    excl.push({ x: p.x, z: p.z, r2: r * r })
  }
  const padR2 = GLACIAL_PAD_CLEAR * GLACIAL_PAD_CLEAR
  const spawns = data.layout.spawns
  const roads = data.roads
  const roadCap = GLACIAL_ROAD_CLEAR + 4

  const isExcluded = (x: number, z: number): boolean => {
    for (let i = 0; i < spawns.length; i++) {
      const dx = wrapDelta(x, spawns[i].x, size)
      const dz = wrapDelta(z, spawns[i].z, size)
      if (dx * dx + dz * dz < padR2) return true
    }
    for (let i = 0; i < excl.length; i++) {
      const dx = wrapDelta(x, excl[i].x, size)
      const dz = wrapDelta(z, excl[i].z, size)
      if (dx * dx + dz * dz < excl[i].r2) return true
    }
    if (nearCavern(data, x, z, 10)) return true
    if (roads.length > 0) {
      for (let i = 0; i < roads.length; i++) {
        if (distanceToPolylineCapped(roads[i].points, roads[i].closed, x, z, roadCap) < GLACIAL_ROAD_CLEAR) return true
      }
    }
    return false
  }

  const out: PlacedGlacialPlant[] = []
  const n = { x: 0, y: 1, z: 0 }
  const reachSq = (data.layout.islandRadius * 1.28) ** 2

  // Pass 1: Sweeping non-collider drivable Frost-Crowned Bristlecone stands (12 m jittered grid)
  const treeSpacing = 12
  const treeCells = Math.floor(size / treeSpacing)
  const maxBristle = Math.floor(GLACIAL_MAX_PLANTS * 0.56)
  for (let cz = 0; cz < treeCells && out.length < maxBristle; cz++) {
    for (let cx = 0; cx < treeCells && out.length < maxBristle; cx++) {
      const h = hash2(cx, cz, seed)
      const x = -half + (cx + 0.16 + 0.68 * unit(h)) * treeSpacing
      const z = -half + (cz + 0.16 + 0.68 * unit(h >>> 10)) * treeSpacing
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
      if (isExcluded(x, z)) continue

      const h2 = hash2(cx, cz, seed + 31)
      const scale = lerp(0.74, 1.32, unit(h2))
      const girth = scale * lerp(0.88, 1.14, unit(h2 >>> 10))
      const yaw = unit(h2 >>> 20) * Math.PI * 2
      const tint = lerp(0.90, 1.08, unit(hash2(cx, cz, seed + 53)))
      const variant = (h2 >>> 24) % 3 // variants 0..2: glacial-bristlecone

      out.push({
        x,
        y: y - 0.35 * scale,
        z,
        yaw,
        girth,
        height: scale,
        tint,
        variant,
        kind: 'glacial-bristlecone',
      })
    }
  }

  // Pass 2: Crystalline Ice-Lotus colonies along glacial shelves, ice margins & sheltered ledges (11 m grid)
  const lotusSpacing = 11
  const lotusCells = Math.floor(size / lotusSpacing)
  for (let cz = 0; cz < lotusCells && out.length < GLACIAL_MAX_PLANTS; cz++) {
    for (let cx = 0; cx < lotusCells && out.length < GLACIAL_MAX_PLANTS; cx++) {
      const h = hash2(cx, cz, seed ^ 0x4c4f5455) // 'LOTU'
      const x = -half + (cx + 0.15 + 0.70 * unit(h)) * lotusSpacing
      const z = -half + (cz + 0.15 + 0.70 * unit(h >>> 10)) * lotusSpacing
      if (x * x + z * z > reachSq) continue

      const colony = fbm(x * 0.0068 - 5.7, z * 0.0068 + 13.4, seed ^ 0x2468, 3)
      const roll = unit(hash2(cx, cz, seed + 71))
      const colonyMask = smoothstep(-0.04, 0.36, colony)
      if (colonyMask < 0.16 || roll > colonyMask * 0.78) continue

      const y = sampler.heightAt(x, z)
      if (y < seaDatum + GLACIAL_SEA_CLEAR_HEIGHT || y > lotusCeiling) continue

      // Flourishes on opaline glacial shelves, ice margins, and frosty benches (glacialMask >= 0.20)
      const glacialMask = sampleGlacialField(x, z, size, phases)
      if (glacialMask < 0.18) continue
      // Peak blooms along glacier shelf edges (0.28..0.88) and frozen highland basins
      const shelfAffinity = 0.55 + 0.45 * smoothstep(0.18, 0.55, glacialMask)
      if (roll > colonyMask * 0.78 * shelfAffinity) continue

      sampler.normalAt(x, z, n)
      if (n.y < 0.78) continue
      if (isExcluded(x, z)) continue

      const h2 = hash2(cx, cz, seed + 89)
      const scale = lerp(0.80, 1.38, unit(h2))
      const girth = scale * lerp(0.92, 1.12, unit(h2 >>> 10))
      const yaw = unit(h2 >>> 20) * Math.PI * 2
      const tint = lerp(0.92, 1.08, unit(hash2(cx, cz, seed + 107)))
      const variant = 3 + ((h2 >>> 24) % 3) // variants 3..5: glacial-ice-lotus

      out.push({
        x,
        y: y - 0.10 * scale,
        z,
        yaw,
        girth,
        height: scale,
        tint,
        variant,
        kind: 'glacial-ice-lotus',
      })
    }
  }

  return out
}
