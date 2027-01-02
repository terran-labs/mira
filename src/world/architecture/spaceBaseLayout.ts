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
import { poolLayoutDiscs } from '../terrain/lava'
import { length2D, hash2, rng, smoothstep, subSeed } from '../terrain/noise'
import { normalize2, withinPolyline } from '../terrain/raster'
import { HeightSampler } from '../terrain/sampler'
import { PAD_DECK_RADIUS } from '../terrain/roadConstants'
import { rememberFireRamp } from '../terrain/fireApron'
import { generateWorldSpaceBase, selectSpaceBaseArchetype } from './archetypes'
import type { SpaceBaseArchetypeId, SpaceBasePlan } from './grammar'
import { applySiteGrade, gradedGround, maxGradeReach, planSiteGrade, type SiteGrade } from './siteGrading'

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
    /** The ground levelled for a landing that stands apart from the base, with its bank (#1251). It faces its heading for the sea there. */
    readonly terrace?: { readonly x: number; readonly z: number; readonly r: number }
    /** Whether wheels can drive from it to the old pad and the mountain. Where not, everyone arrives at the pad. */
    readonly joined: boolean
  }
  /** Farthest ground the site grading touched (m): later passes keep their things clear of it. */
  readonly gradeRadius?: number
  /**
   * Where caves keep off, besides its parts, for a district the wider search placed (fitFeaturedSite.ts): the ground it
   * graded, and where the base alone would have stood without it. Caves keep off the whole circle of any other base.
   */
  readonly caveGround?: readonly { readonly x: number; readonly z: number; readonly r: number }[]
  /**
   * Some of its glass sits wholly under the sea (a seabed dome, #542): its glass is sorted against
   * the water from whichever side the camera is on, not drawn as if always above it.
   */
  readonly underSea?: boolean
  /** Built by a player and worth finding again: the map and the world search know it (#542). */
  readonly landmark?: boolean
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

/** Whether no height sample within `spare` of here, on this tile of the world, is nearer to a road than this. */
function roadsClear(data: TerrainData, x: number, z: number, spare: number, least: number): boolean {
  const { size, cell, resolution: n, roadDist } = data
  const at = (v: number) => Math.max(0, Math.min(n - 1, Math.round((v + size * 0.5) / cell)))
  for (let j = at(z - spare); j <= at(z + spare); j++) for (let i = at(x - spare); i <= at(x + spare); i++) if (roadDist[j * n + i] < least) return false
  return true
}

/** Squares a side of the world is cut into by `askedBySquare`: 8 m each on a world of 2 km. */
const SQUARES = 256
/**
 * The same answers as `free(x, z, 0)`, for far less where a search asks a hundred thousand times (#1477): a square that is
 * free all over, by one question of its middle with the way to its corners to spare, answers for every point in it.
 */
export function askedBySquare(size: number, free: (x: number, z: number, spare: number) => boolean): (x: number, z: number) => boolean {
  const side = size / SQUARES, half = size / 2, spare = side * Math.SQRT1_2 + 0.01, known = new Uint8Array(SQUARES * SQUARES)
  return (x, z) => {
    const i = Math.floor((x + half) / side), j = Math.floor((z + half) / side)
    if (!(i >= 0 && j >= 0 && i < SQUARES && j < SQUARES)) return free(x, z, 0)
    const k = j * SQUARES + i
    if (!known[k]) known[k] = free((i + 0.5) * side - half, (j + 0.5) * side - half, spare) ? 1 : 2
    return known[k] === 1 || free(x, z, 0)
  }
}

function liquidClear(data: TerrainData, pools: ReturnType<typeof poolLayoutDiscs>, x: number, z: number, pad: number): boolean {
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
    const pools = poolLayoutDiscs(data)
    const featuredSite = data.settings.spaceBases === 2
    // With `spare`, whether every point this near (m) is free: never true of a place where one is not.
    const groundFree = askedBySquare(size, (x, z, spare) => {
      if (spare ? !roadsClear(data, x, z, spare, 8) : sampleRoadDist(data, x, z) < 8) return false
      // Twice the spare: the volcano's rim takes only half of it.
      if (!liquidClear(data, pools, x, z, 4 + 2 * spare)) return false
      const mon = data.monument
      if (mon && Math.hypot(wrapDelta(x, mon.x, size), wrapDelta(z, mon.z, size)) < mon.radius + 8 + spare) return false
      for (const a of data.architectures ?? []) if (Math.hypot(wrapDelta(x, a.x, size), wrapDelta(z, a.z, size)) < a.radius + 6 + spare) return false
      for (const a of data.arches ?? []) if (Math.hypot(wrapDelta(x, a.x, size), wrapDelta(z, a.z, size)) < a.halfSpan + 6 + spare) return false
      for (const c of data.caves ?? []) if (Math.hypot(wrapDelta(x, c.x, size), wrapDelta(z, c.z, size)) < c.halfWidth + 8 + spare) return false
      // Like the other reservations, a whole square can clear every pad once.
      if (featuredSite) for (const p of L.spawns) {
        if (length2D(wrapDelta(x, p.x, size), wrapDelta(z, p.z, size)) <= SPAWN_BLEND_RADIUS + spare) return false
      }
      return true
    })

    if (featuredSite) {
      const biome = recipeIdForLook(look)
      data.spaceBases = []
      if (!biome) return
      const design = featured[biome]
      // The lobby planets use the seven designs from the tour. Rerolled
      // worlds keep the same family but give the architecture a new seed.
      const seed = data.seed === canonicalSeed(biome) ? 42 : data.seed
      const site = fitFeaturedSite(data, design, dry ? -Infinity : 0, seed, groundFree, working)
      if (!site) return
      const { x, y, z, yaw, plan, grade, spots, joined, terrace, instead } = site
      const landing = grade.landing
      if (!landing || !spots) return
      const floor = data.fireRegions && joined && !terrace ? rememberFireRamp(data, grade) : landing.y
      const dx = landing.x - x, dz = landing.z - z
      const c = Math.cos(yaw), s = Math.sin(yaw)
      const arrivalDisc = {
        x: dx * c - dz * s, y: floor - y, z: dx * s + dz * c, radius: PAD_DECK_RADIUS,
      }
      data.spaceBases.push({
        x, y, z, yaw, plan: { ...plan, arrivalDisc }, archetype: plan.archetype, look, seed,
        footprintRadius: plan.footprintRadius, plinthRadius: grade.plinthRadius, gradeRadius: grade.radius,
        ...instead && { caveGround: [...gradedGround(grade), ...instead] },
        featured: {
          biome, design, x: landing.x, z: landing.z,
          heading: Math.atan2(landing.dx, landing.dz), spots, joined, ...terrace && { terrace },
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
          if (!liquidClear(data, pools, cx, cz, plinthRadius + tier.liqPad)) continue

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
