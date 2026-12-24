import { buildArrivalCourtPlan } from './arrivalCourt'
import { fitHarbourSite } from './harbourSite'
import { generateWorldSpaceBase } from './archetypes'
import { fitSpaceBaseDistrict } from './districtLayout'
import type { FeaturedDesign } from './featuredBase'
import type { SpaceBasePlan } from './grammar'
import { districtFootprintClear, planDistrictSite } from './siteFootprint'
import { applySiteGrade, planSiteGrade } from './siteGrading'
import type { TerrainData } from '../terrain/generate'
import { HeightSampler } from '../terrain/sampler'

// Where a rigid apron cannot follow a hillside across its entire width, let the
// district grader form the approach lanes and the ramp builder seat their toes.
function gradedCourt(core: SpaceBasePlan): SpaceBasePlan {
  const primitives = core.primitives.filter(p => p.kind !== 'ramp' || !p.terrainSeated || p.guardRails)
  return {
    ...core,
    primitives: primitives.map(p => p.kind === 'ramp' && p.terrainSeated
      ? { ...p, terrainSeated: false, groundEntry: true }
      : p),
  }
}

/**
 * Designs that are one long line, meant to be read from far away (#542). Their sites are also
 * scored for open surroundings and turned broadside to open ground: the first Ares Railhead was
 * seated level and hard against a cliff, which hid it from three of its ten review frames
 * (24 December 2026). Every other design takes exactly the path it took before.
 */
const LINE_DESIGNS: ReadonlySet<FeaturedDesign> = new Set<FeaturedDesign>(['ares-railhead'])
/** Distances (m) at which a bearing is tested, and the eye height (m) above the pad: mid causeway. */
const SIGHT_RANGES = [150, 300, 450]
const SIGHT_HEIGHT = 11
/** Added to a shelf's score for each closed bearing of twelve. A score, never a refusal. */
const SIGHT_PENALTY = 6
/** How many of the most level shelves are scored for sight. */
export const SIGHT_SHELVES = 320
const YAWS = [0, Math.PI / 2, -Math.PI / 2, Math.PI, Math.PI / 4, -Math.PI / 4, 3 * Math.PI / 4, -3 * Math.PI / 4]

/** True when ground along a bearing stands above the sightline from a base at (x, z), height y. */
function bearingClosed(s: HeightSampler, x: number, z: number, y: number, dx: number, dz: number): boolean {
  return SIGHT_RANGES.some(r => s.heightAt(x + dx * r, z + dz * r) > y + SIGHT_HEIGHT)
}

/** How many of twelve bearings round a site are open to the horizon, for a line design. */
export function openBearings(s: HeightSampler, x: number, z: number): number {
  const y = s.heightAt(x, z)
  let open = 0
  for (let i = 0; i < 12; i++) {
    if (!bearingClosed(s, x, z, y, Math.cos(i * Math.PI / 6), Math.sin(i * Math.PI / 6))) open++
  }
  return open
}

/** The eight yaws, those whose two broadside bearings are open first. The plan's line runs along its +z. */
function broadsideYaws(s: HeightSampler, x: number, z: number, y: number): number[] {
  const closed = (yaw: number) => [-1, 1].filter(side =>
    bearingClosed(s, x, z, y, side * Math.cos(yaw), -side * Math.sin(yaw))).length
  return YAWS.map(yaw => ({ yaw, closed: closed(yaw) })).sort((a, b) => a.closed - b.closed).map(v => v.yaw)
}

// Roads converge at the original pad. Search between them, preferring broad
// shelves where the core needs little earthwork and the district has room.
function worldShelves(sampler: HeightSampler, clear: (x: number, z: number) => boolean, line = false) {
  const { size, cell } = sampler.data
  const limit = size / 2 - 80
  const sites: { x: number; z: number; score: number }[] = []
  const ring = Array.from({ length: 12 }, (_, i) => [Math.cos(i * Math.PI / 6), Math.sin(i * Math.PI / 6)])
  const step = Math.max(24, cell * 6)
  for (let z = -limit; z <= limit; z += step) {
    for (let x = -limit; x <= limit; x += step) {
      if (!clear(x, z)) continue
      const y = sampler.heightAt(x, z)
      // Favour uplands over the perfectly flat floor of dry lunar basins.
      let score = Math.max(0, -y)
      for (const [dx, dz] of ring) {
        const u = x + dx * 68, v = z + dz * 68
        if (!clear(u, v)) score += 16
        score += Math.min(15, Math.abs(sampler.heightAt(u, v) - y))
      }
      sites.push({ x, z, score })
    }
  }
  sites.sort((a, b) => a.score - b.score)
  if (!line) return sites
  const level = sites.slice(0, SIGHT_SHELVES)
  for (const site of level) site.score += (12 - openBearings(sampler, site.x, site.z)) * SIGHT_PENALTY
  return level.sort((a, b) => a.score - b.score)
}

/** Apply the first successful grade only. The Lab passes a copy, normal generation owns its heightfield. */
export function fitFeaturedSite(
  data: TerrainData, design: FeaturedDesign, sea: number, seed = data.seed,
  available?: (x: number, z: number) => boolean,
) {
  const sampler = new HeightSampler(data)
  const pad = data.layout.spawns[0]
  const look = data.settings.look
  const arrival = design === 'arrival-court'
  const line = LINE_DESIGNS.has(design)
  const regularCore = arrival ? null : generateWorldSpaceBase(design, look, seed)
  const dry = (x: number, z: number) => sampler.heightAt(x, z) > sea + 1
  const half = data.size / 2 - 2 * data.cell
  const clear = (x: number, z: number) =>
    Math.abs(x) < half && Math.abs(z) < half && dry(x, z) && (!available || available(x, z))
  const candidates: { x: number; z: number }[] = [pad]
  for (const radius of [85, 170, 260, 375, 510, 655, 810, 980, 1150, 1320]) {
    for (let i = 0; i < 24; i++) {
      const angle = (i / 24) * Math.PI * 2
      candidates.push({ x: pad.x + radius * Math.cos(angle), z: pad.z + radius * Math.sin(angle) })
    }
  }
  // A terrain-seated apron can straddle a heightfield edge. Refine the coarse search
  // by one cell around each Arrival Court candidate while retaining the same clearance checks.
  const positions = function* () {
    if (available) {
      for (const p of worldShelves(sampler, clear, line).slice(0, 160)) yield { ...p, grade: arrival }
      return
    }
    for (const p of candidates) yield { ...p, grade: false }
    if (!arrival) return
    const cell = data.cell
    for (const [dx, dz] of [[cell, 0], [-cell, 0], [0, cell], [0, -cell]]) {
      for (const { x, z } of candidates) yield { x: x + dx, z: z + dz, grade: false }
    }
    for (const p of candidates) yield { ...p, grade: true }
  }
  const expand = (base: SpaceBasePlan, groundY: (x: number, z: number) => number) =>
    fitSpaceBaseDistrict(base, design, groundY)
  const expandStepped = (base: SpaceBasePlan, groundY: (x: number, z: number) => number) =>
    fitSpaceBaseDistrict(base, design, groundY, true)
  const seat = (core: SpaceBasePlan, placed: NonNullable<ReturnType<typeof planDistrictSite>>, yaw: number) => {
    const { cx: x, cz: z, y } = placed.grade
    applySiteGrade(data, placed.grade)
    const plan: SpaceBasePlan = {
      ...placed.plan,
      avenueTerrainGrid: { baseX: x + data.size / 2, baseZ: z + data.size / 2, yaw, cell: data.cell },
    }
    return { data, sampler, core, plan, x, y, z, yaw, grade: placed.grade }
  }
  if (design === 'tropic-harbour') {
    const found = fitHarbourSite(sampler, seed, sea, (x, z) =>
      Math.abs(x) < half && Math.abs(z) < half && (!available || available(x, z)))
    return found && seat(found.core, found.placed, found.yaw)
  }
  let compact: Parameters<typeof seat> | undefined
  /** Poses that take the base but no level district. */
  const slopes: { core: SpaceBasePlan; x: number; z: number; y: number; yaw: number; plinth: number }[] = []
  let shelves = 0
  for (const { x, z, grade } of positions()) {
    if (compact && shelves >= 16) break
    shelves++
    if (Math.max(Math.abs(x), Math.abs(z)) + 65 >= half || !clear(x, z)) continue
    const y = sampler.heightAt(x, z)
    for (const yaw of line ? broadsideYaws(sampler, x, z, y) : YAWS) {
      const cos = Math.cos(yaw), sin = Math.sin(yaw)
      const localGroundY = (lx: number, lz: number) =>
        sampler.heightAt(x + lx * cos + lz * sin, z - lx * sin + lz * cos) - y
      const original = regularCore ?? buildArrivalCourtPlan(look, seed, localGroundY)
      const core = grade ? gradedCourt(original) : original
      const plinth = arrival ? 0 : Math.min(36, Math.max(24, core.footprintRadius * 0.56))
      if (available && !planSiteGrade(sampler, core, x, z, y, yaw, plinth, clear)) continue
      if (available && !districtFootprintClear(core, 0, (u, v) =>
        clear(x + u * cos + v * sin, z - u * sin + v * cos))) continue
      const placed = planDistrictSite(sampler, core, expand, x, z, y, yaw, plinth, clear, !!available)
      if (placed && (!available || placed.grade.lanes.length)) return seat(core, placed, yaw)
      // A narrow island may fit the observatory and all of its entrances
      // without the outer district. Keep those roads on the same grade checks.
      if (available) slopes.push({ core, x, z, y, yaw, plinth })
      if (available && !compact) {
        const site = planDistrictSite(sampler, core, base => base, x, z, y, yaw, plinth, clear, true)
        if (site?.grade.lanes.length) compact = [core, site, yaw]
      }
    }
  }
  if (!compact) return null
  // Hilly planets have no shelf wide enough for a district at one level (#542). Before settling for
  // the base alone, try the same poses with roads that step down the slope.
  for (const { core, x, z, y, yaw, plinth } of slopes) {
    const placed = planDistrictSite(sampler, core, expandStepped, x, z, y, yaw, plinth, clear, true)
    if (placed?.grade.lanes.length) return seat(core, placed, yaw)
  }
  return seat(...compact)
}
