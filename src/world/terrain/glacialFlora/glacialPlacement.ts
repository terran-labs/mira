import { wrapCoord, wrapDelta } from '../../../../shared/wrap'
import { nearCavern } from '../caves/cavernLayout'
import { SEA_LEVEL, SPAWN_BLEND_RADIUS, type TerrainData } from '../generate'
import { archPierPositions } from '../archLayout'
import { glacialFieldPhases, LOOK_GLACIAL, sampleGlacialField } from '../glacialFields'
import { lavaSurfaceAt } from '../lava'
import { fbm, hash2, rng, lerp, smoothstep, subSeed } from '../noise'
import { distanceToPolylineCapped } from '../raster'
import { PAD_VEGETATION_CLEAR, ROAD_FLAT_HALF } from '../roadConstants'
import type { HeightSampler } from '../sampler'
import { PlantSpace, kindProfile, plantStack, seatInOrder, type PlantStack, type Slide } from '../plantSpace'
import { grow, species, type GlacialSpeciesKind } from './glacialSpecies'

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
 * How each kind roots: how far it is sunk, as a share of its height, and the flattest ground
 * (the normal's upward part) it stands on. One table for the plan's passes and for a plant that
 * slides clear of another kind (issue 1016).
 */
const GLACIAL_ROOT: Record<GlacialSpeciesKind, { sink: number; minUp: number }> = {
  bristlecone: { sink: 0.35, minUp: 0.72 },
  sunrose: { sink: 0.1, minUp: 0.78 },
  chimes: { sink: 0.13, minUp: 0.82 },
}

export function isGlacialWorld(data: Pick<TerrainData, 'settings'>): boolean {
  return data.settings.look === LOOK_GLACIAL
}

/**
 * Plan all Glacial flora placements deterministically from the world terrain and seed.
 * Returns an empty list immediately on any non-Glacial world.
 */
/** A Glacial plant's room (plantSpace.ts), as GlacialFlora stands it: `girth` sideways, `height` upward. */
export function glacialPlantStack(p: PlacedGlacialPlant): PlantStack {
  const id = 'glacial:' + p.kind
  return plantStack(kindProfile(id, () => grow(p.kind, 0, 802)), id, { x: p.x, y: p.y, z: p.z, yaw: p.yaw, girth: p.girth, height: p.height })
}

/** `unfiltered` returns every plant the plan planted, clashes included (the census's "before"). */
export function planGlacialFlora(sampler: HeightSampler, options: { unfiltered?: boolean; space?: PlantSpace } = {}): PlacedGlacialPlant[] {
  const data = sampler.data
  if (!isGlacialWorld(data)) return []

  const size = data.size
  const half = size * 0.5
  const seed = subSeed(data.seed, 0x676c6638) // 'glf8'
  const phases = glacialFieldPhases(data.seed)
  const seaDatum = SEA_LEVEL
  const summit = Math.max(seaDatum + 80, data.layout.summitHeight)
  const bristleCeiling = seaDatum + (summit - seaDatum) * 0.84
  const flowerCeiling = seaDatum + (summit - seaDatum) * 0.9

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
  const roads = data.roads
  const rivers = data.lava.rivers
  const roadCap = GLACIAL_ROAD_CLEAR + 4

  const isExcluded = (x: number, z: number, y: number): boolean => {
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
        if (distanceToPolylineCapped(roads[i].points, roads[i].closed, x, z, roadCap) < GLACIAL_ROAD_CLEAR)
          return true
      }
    }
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
  const random = rng(seed)
  // Grow a bell on the sheltered side of a clump. Recheck its own footprint
  // so a permitted parent can never reach across a pad or graded approach.
  function chimes(x: number, z: number, angle: number, distance: number) {
    x = wrapCoord(x + Math.cos(angle) * distance, size)
    z = wrapCoord(z + Math.sin(angle) * distance, size)
    const y = sampler.heightAt(x, z)
    if (y < seaDatum + GLACIAL_SEA_CLEAR_HEIGHT || y > flowerCeiling || isExcluded(x, z, y)) return
    sampler.normalAt(x, z, n)
    if (n.y < GLACIAL_ROOT.chimes.minUp) return
    const height = 0.73 + 0.47 * random()
    out.push({
      kind: 'chimes',
      x,
      y: y - GLACIAL_ROOT.chimes.sink * height,
      z,
      yaw: random() * 2 * Math.PI,
      girth: height,
      height,
      tint: 0.91 + 0.17 * random(),
    })
  }
  const reachSq = (data.layout.islandRadius * 1.28) ** 2

  // Pass 1: Sweeping non-collider drivable Frost Bristlecone stands (12 m jittered grid)
  const treeSpacing = 12
  const treeCells = Math.floor(size / treeSpacing)
  for (let cz = 0; cz < treeCells; cz++) {
    for (let cx = 0; cx < treeCells; cx++) {
      const h = hash2(cx, cz, seed)
      const x = -half + (cx + 0.16 + 0.68 * unit(h)) * treeSpacing
      const z = -half + (cz + 0.16 + 0.68 * random()) * treeSpacing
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
      if (n.y < GLACIAL_ROOT.bristlecone.minUp) continue
      if (isExcluded(x, z, y)) continue

      const h2 = hash2(cx, cz, seed + 31)
      const scale = lerp(0.74, 1.32, unit(h2))
      const girth = scale * lerp(0.88, 1.14, random())
      const yaw = random() * Math.PI * 2
      const tint = lerp(0.9, 1.08, unit(hash2(cx, cz, seed + 53)))

      out.push({
        x,
        y: y - GLACIAL_ROOT.bristlecone.sink * scale,
        z,
        yaw,
        girth,
        height: scale,
        tint,
        kind: 'bristlecone',
      })
      if (random() < 0.3) chimes(x, z, yaw + 2.4, 4.6)
    }
  }

  // Pass 2: Cryo-Sunrose colonies along glacial shelves, ice margins & sheltered ledges (11 m grid)
  const flowerSpacing = 11
  const flowerCells = Math.floor(size / flowerSpacing)
  for (let cz = 0; cz < flowerCells; cz++) {
    for (let cx = 0; cx < flowerCells; cx++) {
      const h = hash2(cx, cz, seed ^ 0x4c4f5455) // 'LOTU'
      const x = -half + (cx + 0.15 + 0.7 * unit(h)) * flowerSpacing
      const z = -half + (cz + 0.15 + 0.7 * random()) * flowerSpacing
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
      if (n.y < GLACIAL_ROOT.sunrose.minUp) continue
      if (isExcluded(x, z, y)) continue

      const h2 = hash2(cx, cz, seed + 89)
      const scale = lerp(0.8, 1.38, unit(h2))
      const girth = scale * lerp(0.92, 1.12, random())
      const yaw = random() * Math.PI * 2
      const tint = lerp(0.92, 1.08, unit(hash2(cx, cz, seed + 107)))

      out.push({
        x,
        y: y - GLACIAL_ROOT.sunrose.sink * scale,
        z,
        yaw,
        girth,
        height: scale,
        tint,
        kind: 'sunrose',
      })
      if (random() < 0.72) chimes(x, z, yaw, 3.1 * scale)
    }
  }

  // Thin large worlds across the whole map instead of cutting off the last rows.
  if (out.length > GLACIAL_MAX_PLANTS) {
    for (let i = 0; i < GLACIAL_MAX_PLANTS; i++) {
      const j = i + Math.floor(random() * (out.length - i))
      const swap = out[i]
      out[i] = out[j]
      out[j] = swap
    }
    out.length = GLACIAL_MAX_PLANTS
  }
  if (options.unfiltered) return out
  // Issue 1016: the plan above is exactly what it always was, its random stream and its thinning
  // untouched. Only now is a plant that cuts through another kind dropped, the Bristlecones seated
  // first (the species list's own order). One that clashes slides clear onto ground its own pass
  // would have taken (height band, exclusions, slope) and is dropped only if it cannot.
  const slide: Slide<PlacedGlacialPlant> = {
    moved(p, x, z) {
      const tree = p.kind === 'bristlecone'
      // The two grid passes stop at the island's reach; a bell follows its parent and has no such limit.
      if (p.kind !== 'chimes' && x * x + z * z > reachSq) return null
      const y = sampler.heightAt(x, z)
      const floor = seaDatum + GLACIAL_SEA_CLEAR_HEIGHT + (tree ? 0.6 : 0)
      if (y < floor || y > (tree ? bristleCeiling : flowerCeiling) || isExcluded(x, z, y)) return null
      if (sampler.normalAt(x, z, n).y < GLACIAL_ROOT[p.kind].minUp) return null
      return { ...p, x, y: y - GLACIAL_ROOT[p.kind].sink * p.height, z }
    },
  }
  return seatInOrder(out, species, p => p.kind, glacialPlantStack, options.space ?? new PlantSpace(size), slide)
}
