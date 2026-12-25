/**
 * Deterministic world placement and seamless terrain-plinth grading for procedural sci-fi
 * Space Bases (#542 Phase 2).
 *
 * Pure TypeScript with zero Three.js, DOM, or Rapier imports so generation matches identically
 * across Web Workers, headless tests, hosts, and guests.
 *
 * Active only when `data.settings.spaceBases >= 1` (`world.spaceBases`, default 2).
 * When 0, does nothing and leaves terrain untouched.
 */
import { recipeIdForLook, type RecipeId } from '../../../shared/recipes'
import { canonicalSeed } from '../../../shared/publicWorldIdentity'
import { featured, type FeaturedDesign } from './featuredBase'
import { fitFeaturedSite } from './fitFeaturedSite'
import { wrapCoord, wrapDelta } from '../../../shared/wrap'
import { SPAWN_BLEND_RADIUS, type TerrainData, type TerrainPass } from '../terrain/generate'
import { hash2, rng, smoothstep, subSeed } from '../terrain/noise'
import { normalize2, withinPolyline } from '../terrain/raster'
import { HeightSampler } from '../terrain/sampler'
import { keepGround, onKeptGround } from '../terrain/keptGround'
import { PAD_DECK_RADIUS } from '../terrain/roadConstants'
import { generateWorldSpaceBase, selectSpaceBaseArchetype } from './archetypes'
import type { SpaceBaseArchetypeId, SpaceBasePlan } from './grammar'
import { applySiteGrade, gradeFitsFeatures, maxGradeReach, planSiteGrade, type SiteGrade } from './siteGrading'

import { districtFootprintClear, planDistrictSite, type ExpandSpaceBase } from './siteFootprint'

export interface SpaceBasePlacement {
  readonly x: number
  readonly y: number
  readonly z: number
  readonly yaw: number
  readonly archetype: SpaceBaseArchetypeId
  readonly look: number
  readonly seed: number
  readonly footprintRadius: number
  readonly plinthRadius: number
  /** Fitted optional district, so rendering uses the same terrain-relative heights as placement. */
  readonly plan?: SpaceBasePlan
  /** The approach belongs to the same grade as the visible ramp, in world coordinates. */
  readonly featured?: {
    readonly biome: RecipeId
    readonly design: FeaturedDesign
    readonly x: number
    readonly z: number
    readonly heading: number
    /** Level places clear of the base for everyone who arrives, the approach itself first. */
    readonly spots: readonly { readonly x: number; readonly z: number }[]
    /** Whether wheels can drive from it to the old pad and the mountain. Where not, everyone arrives at the pad. */
    readonly joined: boolean
  }
  /** Farthest ground the site grading touched (m): later passes keep their things clear of it. */
  readonly gradeRadius?: number
}

const unit = (bits: number): number => (bits >>> 0) / 4294967296

const RING_COS = new Float64Array(12)
const RING_SIN = new Float64Array(12)
for (let k = 0; k < 12; k++) {
  const a = (k / 12) * Math.PI * 2
  RING_COS[k] = Math.cos(a)
  RING_SIN[k] = Math.sin(a)
}

function sampleRoadDist(data: TerrainData, x: number, z: number): number {
  const half = data.size * 0.5
  const wx = wrapCoord(x, data.size)
  const wz = wrapCoord(z, data.size)
  const ix = Math.max(0, Math.min(data.resolution - 1, Math.round((wx + half) / data.cell)))
  const iz = Math.max(0, Math.min(data.resolution - 1, Math.round((wz + half) / data.cell)))
  return data.roadDist[iz * data.resolution + ix]
}

function liquidClear(data: TerrainData, x: number, z: number, pad: number): boolean {
  const size = data.size
  const v = data.layout.volcano
  const lake = data.lava.lake
  if (lake) {
    const dx = wrapDelta(x, lake.x, size)
    const dz = wrapDelta(z, lake.z, size)
    const r = lake.radius + pad + 24
    if (dx * dx + dz * dz < r * r) return false
  }
  {
    const dx = wrapDelta(x, v.x, size)
    const dz = wrapDelta(z, v.z, size)
    const r = v.radius * 0.96 + pad * 0.5
    if (dx * dx + dz * dz < r * r) return false
  }
  const pools = data.lava.pools
  for (let i = 0; i < pools.length; i++) {
    const p = pools[i]
    const dx = wrapDelta(x, p.x, size)
    const dz = wrapDelta(z, p.z, size)
    const r = p.radius + pad + 10
    if (dx * dx + dz * dz < r * r) return false
  }
  const rivers = data.lava.rivers
  for (let i = 0; i < rivers.length; i++) {
    const r = rivers[i]
    const b = r.bounds
    if (x < b.minX - pad || x > b.maxX + pad || z < b.minZ - pad || z > b.maxZ + pad) continue
    if (withinPolyline(r.points, false, x, z, pad + r.width * 0.5 + 6)) return false
  }
  return true
}

interface OverlookMetrics {
  readonly minH: number
  readonly maxH: number
  readonly meanH: number
  readonly relief: number
  readonly outerRise: number
  readonly dryOk: boolean
  /** Highest terrain wall rising above `meanH` across 1.25x and 1.75x footprint rings (#552). */
  readonly cliffWallMax: number
  /** Count of 12 azimuth sectors (30 deg each) where terrain towers > 12 m above the base. */
  readonly cliffSectors: number
  /** Count of 12 azimuth sectors with open sightlines (terrain <= meanH + 3 m). */
  readonly openSectors: number
  /** Vertical drop from plateau/ridge overlook down to surrounding valley/water (m). */
  readonly vistaDrop: number
  /** True when the wide vista ring overlooks open ocean/lake water. */
  readonly hasWaterVista: boolean
  /** Azimuth angle (radians) pointing toward the widest, lowest panoramic vista. */
  readonly vistaAngle: number
}

function footprintMetrics(
  s: HeightSampler,
  x: number,
  z: number,
  radius: number,
  outerRadius: number,
  wet: boolean,
): OverlookMetrics {
  const centerH = s.heightAt(x, z)
  let minH = centerH
  let maxH = centerH
  let sumH = centerH
  let count = 1
  for (const frac of [0.55, 0.95]) {
    const rr = radius * frac
    for (let k = 0; k < 12; k++) {
      const h = s.heightAt(x + RING_COS[k] * rr, z + RING_SIN[k] * rr)
      if (h < minH) minH = h
      if (h > maxH) maxH = h
      sumH += h
      count++
    }
  }
  const meanH = sumH / count
  let outerMaxH = maxH
  if (outerRadius > radius) {
    const rr = outerRadius * 0.88
    for (let k = 0; k < 12; k++) {
      const h = s.heightAt(x + RING_COS[k] * rr, z + RING_SIN[k] * rr)
      if (h > outerMaxH) outerMaxH = h
    }
  }

  // Panoramic overlook & cliff-wall clearance check across 1.25x and 1.75x footprint rings (#552).
  const ring1 = Math.max(radius + 16, outerRadius * 1.25)
  const ring2 = Math.max(radius + 32, outerRadius * 1.75)
  let cliffWallMax = 0
  let cliffSectors = 0
  let openSectors = 0
  let minVistaH = meanH
  let hasWaterVista = false
  let vistaVecX = 0
  let vistaVecZ = 0

  for (let k = 0; k < 12; k++) {
    const h1 = s.heightAt(x + RING_COS[k] * ring1, z + RING_SIN[k] * ring1)
    const h2 = s.heightAt(x + RING_COS[k] * ring2, z + RING_SIN[k] * ring2)
    const sectorMax = Math.max(h1, h2)
    const sectorMin = Math.min(h1, h2)
    const rise = sectorMax - meanH
    if (rise > cliffWallMax) cliffWallMax = rise
    if (rise > 12) cliffSectors++
    if (rise <= 3.5) {
      openSectors++
      // Weight open sectors by how deeply the vista drops away below the overlook plateau.
      const dropW = 1 + Math.max(0, Math.min(24, meanH - sectorMin)) * 0.14
      vistaVecX += RING_COS[k] * dropW
      vistaVecZ += RING_SIN[k] * dropW
    }
    if (sectorMin < minVistaH) minVistaH = sectorMin
    if (wet && sectorMin <= 0.6) hasWaterVista = true
  }

  const vistaAngle = Math.hypot(vistaVecX, vistaVecZ) > 1e-4 ? Math.atan2(vistaVecZ, vistaVecX) : 0
  return {
    minH,
    maxH,
    meanH,
    relief: maxH - minH,
    outerRise: outerMaxH - meanH,
    dryOk: !wet || minH >= 0.8,
    cliffWallMax,
    cliffSectors,
    openSectors,
    vistaDrop: Math.max(0, meanH - minVistaH),
    hasWaterVista,
    vistaAngle,
  }
}

/** Ground a base may grade: 8 m from a road's middle, and clear of liquids and everything built. */
function baseGroundFree(data: TerrainData): (x: number, z: number) => boolean {
  const size = data.size
  return (x, z) => {
    if (sampleRoadDist(data, x, z) < 8) return false
    if (!liquidClear(data, x, z, 4)) return false
    const mon = data.monument
    if (mon && Math.hypot(wrapDelta(x, mon.x, size), wrapDelta(z, mon.z, size)) < mon.radius + 8) return false
    for (const a of data.architectures ?? []) if (Math.hypot(wrapDelta(x, a.x, size), wrapDelta(z, a.z, size)) < a.radius + 6) return false
    for (const a of data.arches ?? []) if (Math.hypot(wrapDelta(x, a.x, size), wrapDelta(z, a.z, size)) < a.halfSpan + 6) return false
    for (const c of data.caves ?? []) if (Math.hypot(wrapDelta(x, c.x, size), wrapDelta(z, c.z, size)) < c.halfWidth + 8) return false
    return true
  }
}

/** The one search for the base a planet's arrivals stand at. It grades `data`'s ground for the base it returns. */
function fitPlanetBase(data: TerrainData, options: Parameters<typeof fitFeaturedSite>[6], working?: () => void) {
  const look = Math.max(0, Math.min(9, Math.round(data.settings.look))), biome = recipeIdForLook(look)
  if (!biome) return null
  const design = featured[biome], size = data.size, groundFree = baseGroundFree(data)
  // The lobby planets use the seven designs from the tour. Rerolled
  // worlds keep the same family but give the architecture a new seed.
  const seed = data.seed === canonicalSeed(biome) ? 42 : data.seed
  const available = (x: number, z: number) => groundFree(x, z) && data.layout.spawns.every(p =>
    Math.hypot(wrapDelta(x, p.x, size), wrapDelta(z, p.z, size)) > SPAWN_BLEND_RADIUS)
  const site = fitFeaturedSite(data, design, data.settings.dry > 0 ? -Infinity : 0, seed, available, working, options)
  return site && { site, biome, design, seed, look }
}

/**
 * Find the planet's base a place before the outer roads are laid, so that they go round it (#1009): on Alpine they took
 * the last place a base could stand in one new world in five. `trial` is a copy of the world with only its trunk roads
 * laid, which this grades. Keeps the place and every point of ground the base needs, and says whether it did: not where
 * the world has no planet base or no place for one that wheels can leave. The base pass then asks for this same place
 * first (fitPlanetBase), so a world is searched once.
 */
export function keepBasePlace(data: TerrainData, trial: TerrainData, working?: () => void): boolean {
  if (trial.settings.spaceBases !== 2) return false
  const before = trial.heights.slice(), fitted = fitPlanetBase(trial, { joinedOnly: true }, working)
  if (!fitted) return false
  const { x, z, yaw, plan, grade, spots } = fitted.site
  const c = Math.cos(yaw), s = Math.sin(yaw), n = trial.resolution, half = trial.size / 2
  const ground: { x: number; z: number }[] = [...(spots ?? [])]
  const need = (px: number, pz: number) => { ground.push({ x: px, z: pz }); return true }
  // What it stands on and is driven on, the shoulders of its grading, and every sample the grading moves.
  districtFootprintClear(plan, 0, (u, v) => need(x + u * c + v * s, z - u * s + v * c))
  gradeFitsFeatures(grade, need)
  for (let i = 0; i < before.length; i++) {
    if (Math.abs(trial.heights[i] - before[i]) > 0.05) need((i % n) * trial.cell - half, Math.floor(i / n) * trial.cell - half)
  }
  data.keptBase = { x, z, yaw }
  keepGround(data, ground)
  return true
}

/**
 * A river goes where the mountain sends it, and in half of plain Alpine links it ran through the kept place. The base
 * then had the monument and the ramps to fit between, and 13 of those 48 worlds had no base a player could drive away
 * from. So where that happens the place is chosen once more, with the rivers there, before the monument picks its own.
 */
export function keepBasePlaceOffRivers(data: TerrainData, working?: () => void): void {
  if (!data.keptGround || !data.lava.rivers.some(river => river.points.some(p => onKeptGround(data, p.x, p.z)))) return
  keepBasePlace(data, { ...data, heights: data.heights.slice(), roadDist: data.roadDist.slice(), roads: [...data.roads] }, working)
}

export const spaceBasesPass = createSpaceBasesPass()

/** The optional expansion runs against each candidate terrain and leaves ordinary worlds unchanged. */
export function createSpaceBasesPass(expand?: ExpandSpaceBase): TerrainPass {
  return { name: 'spaceBases', run(data, working) {
    if (!(data.settings.spaceBases && data.settings.spaceBases >= 1)) {
      data.spaceBases = []
      return
    }

    const s = new HeightSampler(data)
    const L = data.layout
    const size = data.size
    const half = size * 0.5
    const dry = data.settings.dry > 0
    const look = Math.max(0, Math.min(9, Math.round(data.settings.look)))
    const groundFree = baseGroundFree(data)

    if (data.settings.spaceBases === 2) {
      data.spaceBases = []
      const fitted = fitPlanetBase(data, { kept: data.keptBase }, working)
      delete data.keptGround
      if (!fitted) return
      const { site, biome, design, seed } = fitted
      const { x, y, z, yaw, plan, grade, spots, joined } = site
      const landing = grade.landing
      if (!landing || !spots) return
      const dx = landing.x - x, dz = landing.z - z
      const c = Math.cos(yaw), s = Math.sin(yaw)
      const arrivalDisc = {
        x: dx * c - dz * s, y: landing.y - y, z: dx * s + dz * c, radius: PAD_DECK_RADIUS,
      }
      data.spaceBases.push({
        x, y, z, yaw, plan: { ...plan, arrivalDisc }, archetype: plan.archetype, look, seed,
        footprintRadius: plan.footprintRadius, plinthRadius: grade.plinthRadius, gradeRadius: grade.radius,
        featured: {
          biome, design, x: landing.x, z: landing.z,
          heading: Math.atan2(landing.dx, landing.dz), spots, joined,
        },
      })
      return
    }

    const baseSeed = subSeed(data.seed, 310)
    const next = rng(baseSeed)

    // 1 grand space base on compact 1 km worlds, 2 distinct-archetype stations on 2 km+ worlds.
    const targetCount = size <= 1024 ? 1 : 2
    const candidates: [number, number][] = []
    for (const isle of L.isles) {
      for (let k = 0; k < 14; k++) {
        const [dx, dz] = normalize2(next() * 2 - 1, next() * 2 - 1)
        const rr = isle.radius * (0.12 + next() * 0.58)
        candidates.push([wrapCoord(isle.x + dx * rr, size), wrapCoord(isle.z + dz * rr, size)])
      }
    }
    const grid = 34
    for (let gx = 0; gx < grid; gx++) {
      for (let gz = 0; gz < grid; gz++) {
        const cx = -half + ((gx + next()) / grid) * size
        const cz = -half + ((gz + next()) / grid) * size
        candidates.push([wrapCoord(cx, size), wrapCoord(cz, size)])
      }
    }

    const pad0 = L.spawns[0]
    const nrm = { x: 0, y: 1, z: 0 }
    const placed: SpaceBasePlacement[] = []
    const occupied = new Set<number>()
    const gridSize = Math.ceil(size / 8)
    const tile = (v: number) => Math.floor((wrapCoord(v, size) + half) / size * gridSize)
    const cellKey = (x: number, z: number) => tile(x) + gridSize * tile(z)
    const beatsOccupied = (x: number, z: number): boolean =>
      [-6, 0, 6].every(dx => [-6, 0, 6].every(dz => !occupied.has(cellKey(x + dx, z + dz))))
    const beyondSpawns = (x: number, z: number, margin: number): boolean =>
      L.spawns.every(sp => Math.hypot(wrapDelta(x, sp.x, size), wrapDelta(z, sp.z, size)) >= SPAWN_BLEND_RADIUS + margin)

    const tiers = [
      { minY: 3.5, minNy: 0.90, maxRelief: 14, maxOuterRise: 8, maxCliffWall: 10, maxCliffSectors: 1, minOpenSectors: 9, roadPad: 22, liqPad: 22, archPad: 22 },
      { minY: 2.2, minNy: 0.82, maxRelief: 22, maxOuterRise: 14, maxCliffWall: 18, maxCliffSectors: 2, minOpenSectors: 7, roadPad: 16, liqPad: 14, archPad: 14 },
      { minY: 1.5, minNy: 0.72, maxRelief: 34, maxOuterRise: 26, maxCliffWall: 36, maxCliffSectors: 4, minOpenSectors: 4, roadPad: 10, liqPad: 10, archPad: 10 },
      { minY: 1.5, minNy: 0.65, maxRelief: 48, maxOuterRise: 44, maxCliffWall: 80, maxCliffSectors: 7, minOpenSectors: 2, roadPad: 8, liqPad: 8, archPad: 8 },
    ] as const

    for (let slot = 0; slot < targetCount; slot++) {
      const stationSeed = (subSeed(data.seed, 317 + slot * 43) ^ ((look + 1) * 0x27d4eb2d)) >>> 0
      const archetype = selectSpaceBaseArchetype(look, slot, baseSeed, data.seed)
      const plan = generateWorldSpaceBase(archetype, look, stationSeed)
      const footprintRadius = plan.footprintRadius
      const plinthRadius = Math.min(36, Math.max(24, footprintRadius * 0.56))
      // Everything a driver needs is graded, out to the end of each ramp's approach lane (#542).
      // Each planned lane and terrace is checked against roads, liquids and earlier structures
      // point by point (groundFree), since grading there would disturb what they were placed on.
      const gradeReach = maxGradeReach(plan, plinthRadius)
      const spawnClear = SPAWN_BLEND_RADIUS + Math.max(footprintRadius, gradeReach) + 24
      let bestSite: { expanded?: SpaceBasePlan; x: number; y: number; z: number; score: number; ci: number; vistaAngle: number; yaw: number; grade: SiteGrade } | null = null

      for (const tier of tiers) {
        for (let ci = 0; ci < candidates.length; ci++) {
          const [cx, cz] = candidates[ci]
          const y = s.heightAt(cx, cz)
          if (!dry && y < tier.minY) continue
          if (s.normalAt(cx, cz, nrm).y < tier.minNy) continue

          // Clear of every spawn pad
          let spawnOk = true
          for (let pi = 0; pi < L.spawns.length; pi++) {
            const sp = L.spawns[pi]
            const d = Math.hypot(wrapDelta(cx, sp.x, size), wrapDelta(cz, sp.z, size))
            if (d < spawnClear) { spawnOk = false; break }
          }
          if (!spawnOk) continue

          // Clear of roads, lakes, volcano, pools, and rivers
          if (sampleRoadDist(data, cx, cz) < plinthRadius + tier.roadPad * 0.5) continue
          let roadHit = false
          for (const road of data.roads) {
            if (withinPolyline(road.points, road.closed, cx, cz, plinthRadius + tier.roadPad)) {
              roadHit = true; break
            }
          }
          if (roadHit) continue
          if (!liquidClear(data, cx, cz, plinthRadius + tier.liqPad)) continue

          // Clear of monument, natural arches, spring caves, secondary architectures, and sibling space bases
          const mon = data.monument
          if (mon) {
            const md = Math.hypot(wrapDelta(cx, mon.x, size), wrapDelta(cz, mon.z, size))
            if (md < mon.radius + footprintRadius + 24) continue
          }
          let structHit = false
          for (const a of data.architectures ?? []) {
            if (Math.hypot(wrapDelta(cx, a.x, size), wrapDelta(cz, a.z, size)) < a.radius + footprintRadius + tier.archPad) {
              structHit = true; break
            }
          }
          if (structHit) continue
          for (const arch of data.arches ?? []) {
            if (Math.hypot(wrapDelta(cx, arch.x, size), wrapDelta(cz, arch.z, size)) < arch.halfSpan + footprintRadius + 16) {
              structHit = true; break
            }
          }
          if (structHit) continue
          for (const cave of data.caves ?? []) {
            if (Math.hypot(wrapDelta(cx, cave.x, size), wrapDelta(cz, cave.z, size)) < cave.halfWidth + footprintRadius + 18) {
              structHit = true; break
            }
          }
          if (structHit) continue
          for (const prev of placed) {
            if (Math.hypot(wrapDelta(cx, prev.x, size), wrapDelta(cz, prev.z, size)) < Math.max(prev.footprintRadius, prev.gradeRadius ?? 0) + Math.max(footprintRadius, gradeReach) + 60) {
              structHit = true; break
            }
          }
          if (structHit) continue

          const fm = footprintMetrics(s, cx, cz, plinthRadius, footprintRadius, !dry)
          if (
            !fm.dryOk
            || fm.relief > tier.maxRelief
            || fm.outerRise > tier.maxOuterRise
            || fm.cliffWallMax > tier.maxCliffWall
            || fm.cliffSectors > tier.maxCliffSectors
            || fm.openSectors < tier.minOpenSectors
          ) continue

          // Reward panoramic scenic overlooks: open 270-360 deg sightlines, coastal/valley drops,
          // broad plateaus, and strong penalties against enclosing cliffs (#552).
          const d0 = pad0 ? Math.hypot(wrapDelta(cx, pad0.x, size), wrapDelta(cz, pad0.z, size)) : 400
          const distPref = slot === 0
            ? smoothstep(140, 320, d0) * smoothstep(820, 440, d0) * 2.0
            : smoothstep(320, 620, d0) * 1.4
          const flatScore = (1 - fm.relief / Math.max(1, tier.maxRelief)) * 2.2 + nrm.y * 1.1
          const elevScore = smoothstep(4, 28, fm.meanH) * (1 - 0.30 * smoothstep(110, 210, fm.meanH)) * 1.3
          const openRatio = fm.openSectors / 12
          const vistaDropScore = smoothstep(3, 22, fm.vistaDrop) * 2.6
          const waterVistaBonus = fm.hasWaterVista ? 1.4 : 0
          const cliffPenalty = Math.max(0, fm.cliffWallMax - 4) * 0.22 + fm.cliffSectors * 1.25
          const overlookScore = openRatio * 3.4 + vistaDropScore + waterVistaBonus - cliffPenalty
          const tie = unit(hash2(ci, stationSeed, 941)) * 0.35
          const score = flatScore + distPref + elevScore + overlookScore + tie

          if (!bestSite || score > bestSite.score) {
            const targetY = dry ? fm.meanH + 0.35 : Math.max(2.4, fm.meanH + 0.35)
            // Orient the station cleanly toward the open panoramic vista (with a subtle deterministic twist).
            const yawJitter = (unit(hash2(ci, stationSeed, 947)) - 0.5) * 0.45
            const vistaYaw = -fm.vistaAngle + Math.PI * 0.5 + yawJitter
            // Refuse a site that would need cliffs or deep cut and fill to reach its ramps (#542),
            // after turning the base in eighths from facing its vista: its ramps may find gentler
            // ground another way round.
            let grade: SiteGrade | null = null, yaw = vistaYaw
            let expanded: SpaceBasePlan | undefined
            for (const turn of [0, 1, -1, 2, -2, 3, -3, 4]) {
              yaw = vistaYaw + turn * Math.PI / 4
              if (!expand) {
                grade = planSiteGrade(s, plan, cx, cz, targetY, yaw, plinthRadius, groundFree)
                if (grade) break
                continue
              }
              const safe = (x: number, z: number): boolean =>
                beyondSpawns(x, z, 12) && beatsOccupied(x, z) && groundFree(wrapCoord(x, size), wrapCoord(z, size))
              const fitted = planDistrictSite(s, plan, expand, cx, cz, targetY, yaw, plinthRadius, safe)
              if (!fitted) continue
              grade = fitted.grade
              expanded = fitted.plan
              break
            }
            if (!grade) continue
            bestSite = { x: cx, y: targetY, z: cz, score, ci, vistaAngle: fm.vistaAngle, yaw, grade, expanded }
          }
        }
        if (bestSite) break
      }

      if (!bestSite) continue

      applySiteGrade(data, bestSite.grade)
      const yaw = bestSite.yaw
      const fitted = bestSite.expanded
      if (fitted) {
        const c = Math.cos(yaw), sn = Math.sin(yaw)
        const reserve = (x: number, z: number) => {
          occupied.add(cellKey(bestSite.x + x * c + z * sn, bestSite.z - x * sn + z * c))
          return true
        }
        districtFootprintClear(fitted, 0, reserve)
      }
      placed.push({
        x: bestSite.x,
        y: bestSite.y,
        z: bestSite.z,
        yaw,
        archetype,
        look,
        seed: stationSeed,
        footprintRadius,
        ...(fitted ? { plan: fitted } : {}),
        plinthRadius,
        gradeRadius: bestSite.grade.radius,
      })
    }

    data.spaceBases = placed
  } }
}
