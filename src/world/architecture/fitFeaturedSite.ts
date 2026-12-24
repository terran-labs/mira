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

// Roads converge at the original pad. Search between them, preferring broad
// shelves where the core needs little earthwork and the district has room.
function worldShelves(sampler: HeightSampler, clear: (x: number, z: number) => boolean) {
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
  return sites.sort((a, b) => a.score - b.score)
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
      for (const p of worldShelves(sampler, clear).slice(0, 160)) yield { ...p, grade: arrival }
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
  let shelves = 0
  for (const { x, z, grade } of positions()) {
    if (compact && shelves >= 16) break
    shelves++
    if (Math.max(Math.abs(x), Math.abs(z)) + 65 >= half || !clear(x, z)) continue
    const y = sampler.heightAt(x, z)
    for (const yaw of [0, Math.PI / 2, -Math.PI / 2, Math.PI, Math.PI / 4, -Math.PI / 4, 3 * Math.PI / 4, -3 * Math.PI / 4]) {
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
      if (available && !compact) {
        const site = planDistrictSite(sampler, core, base => base, x, z, y, yaw, plinth, clear, true)
        if (site?.grade.lanes.length) compact = [core, site, yaw]
      }
    }
  }
  return compact ? seat(...compact) : null
}
