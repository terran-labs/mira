import { wrapCoord, wrapDelta } from '../../../../shared/wrap'
import { drain, type SliceStep } from '../../../core/sliced'
import { nearCavern } from '../caves/cavernLayout'
import { SEA_LEVEL, SPAWN_BLEND_RADIUS, type TerrainData } from '../generate'
import { archPierPositions } from '../archLayout'
import { glacialFieldPhases, LOOK_GLACIAL, sampleGlacialField } from '../glacialFields'
import { lavaSurfaceAt } from '../lava'
import { laidOnceSteps, madeGround, standing } from '../madeGround'
import { fbm, hash2, rng, lerp, smoothstep, subSeed } from '../noise'
import { distanceToPolylineCapped } from '../raster'
import { PAD_VEGETATION_CLEAR, ROAD_FLAT_HALF } from '../roadConstants'
import type { HeightSampler } from '../sampler'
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

export function isGlacialWorld(data: Pick<TerrainData, 'settings'>): boolean {
  return data.settings.look === LOOK_GLACIAL
}

/**
 * Plan all Glacial flora placements deterministically from the world terrain and seed.
 * Returns an empty list immediately on any non-Glacial world.
 */
export function planGlacialFlora(now: HeightSampler): PlacedGlacialPlant[] {
  return drain(glacialFloraPlanSteps(now))
}

/** `planGlacialFlora`, a few rows at a time (#866). */
export function* glacialFloraPlanSteps(now: HeightSampler): Generator<SliceStep, PlacedGlacialPlant[]> {
  const laid = yield* laidOnceSteps(now, 'ice', () => layGlacialFlora(madeGround(now)))
  return standing(now, (x, z, world) => lavaSurfaceAt(world.lava, x, z, SEA_LEVEL), laid,
    p => ({ radius: GLACIAL_RIVER_MARGIN, up: p.kind === 'bristlecone' ? 0.72 : p.kind === 'chimes' ? 0.82 : 0.78, dry: 0.6, road: GLACIAL_ROAD_CLEAR }))
}

function* layGlacialFlora(sampler: HeightSampler): Generator<SliceStep, PlacedGlacialPlant[]> {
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
  const roads = data.roads
  const rivers = data.lava.rivers
  const roadCap = GLACIAL_ROAD_CLEAR + 4

  const isExcluded = (x: number, z: number, y: number): boolean => {
    for (let i = 0; i < spawns.length; i++) {
      const dx = wrapDelta(x, spawns[i].x, size)
      const dz = wrapDelta(z, spawns[i].z, size)
      if (dx * dx + dz * dz < padR2) return true
    }
    if (within(excl, x, z)) return true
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
  // Every plant's place comes off one run of dice, so one plant more would move all that come after it. What
  // grows in a yard therefore rolls its own and is added last, and the rest of the planet stays as it was: the
  // Yeti family plans its walk round these trunks.
  const yard: PlacedGlacialPlant[] = []
  const yardDice = (x: number, z: number, cx: number, cz: number, salt: number) => within(yards, x, z) ? rng(hash2(cx, cz, seed ^ salt)) : null
  // Grow a bell on the sheltered side of a clump. Recheck its own footprint
  // so a permitted parent can never reach across a pad or graded approach.
  function chimes(x: number, z: number, angle: number, distance: number, own: (() => number) | null) {
    x = wrapCoord(x + Math.cos(angle) * distance, size)
    z = wrapCoord(z + Math.sin(angle) * distance, size)
    const y = sampler.heightAt(x, z)
    if (y < seaDatum + GLACIAL_SEA_CLEAR_HEIGHT || y > flowerCeiling || isExcluded(x, z, y)) return
    // A bell of a clump outside never came up in a yard.
    if (!own && within(yards, x, z)) return
    sampler.normalAt(x, z, n)
    if (n.y < 0.82) return
    const dice = own ?? random, height = 0.73 + 0.47 * dice()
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
    if (!within(built, x, z)) (own ? yard : out).push(bell)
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
      if (n.y < 0.72) continue
      if (isExcluded(x, z, y)) continue

      const h2 = hash2(cx, cz, seed + 31)
      const scale = lerp(0.74, 1.32, unit(h2))
      const own = yardDice(x, z, cx, cz, 0x7961), dice = own ?? random, clear = !within(built, x, z)
      if (own && !clear) continue
      const girth = scale * lerp(0.88, 1.14, dice())
      const yaw = dice() * Math.PI * 2
      const tint = lerp(0.9, 1.08, unit(hash2(cx, cz, seed + 53)))

      if (clear) (own ? yard : out).push({
        x,
        y: y - 0.35 * scale,
        z,
        yaw,
        girth,
        height: scale,
        tint,
        kind: 'bristlecone',
      })
      if (dice() < 0.3) chimes(x, z, yaw + 2.4, 4.6, own)
    }
  }

  // Pass 2: Cryo-Sunrose colonies along glacial shelves, ice margins & sheltered ledges (11 m grid)
  const flowerSpacing = 11
  const flowerCells = Math.floor(size / flowerSpacing)
  for (let cz = 0; cz < flowerCells; cz++) {
    if ((cz & 15) === 15) yield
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
      if (n.y < 0.78) continue
      if (isExcluded(x, z, y)) continue

      const h2 = hash2(cx, cz, seed + 89)
      const scale = lerp(0.8, 1.38, unit(h2))
      const own = yardDice(x, z, cx, cz, 0x7262), dice = own ?? random, clear = !within(built, x, z)
      if (own && !clear) continue
      const girth = scale * lerp(0.92, 1.12, dice())
      const yaw = dice() * Math.PI * 2
      const tint = lerp(0.92, 1.08, unit(hash2(cx, cz, seed + 107)))

      if (clear) (own ? yard : out).push({
        x,
        y: y - 0.1 * scale,
        z,
        yaw,
        girth,
        height: scale,
        tint,
        kind: 'sunrose',
      })
      if (dice() < 0.72) chimes(x, z, yaw, 3.1 * scale, own)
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
    // Shuffled, so the yards' share can come off the end without baring any one place.
    out.length = Math.max(0, GLACIAL_MAX_PLANTS - yard.length)
  }
  return out.concat(yard.slice(0, GLACIAL_MAX_PLANTS - out.length))
}
