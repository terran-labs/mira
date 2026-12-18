import { type RecipeId } from '../../../shared/recipes'
import { planetById, PLANETS } from '../../world/planetRecipes'
import { buildArrivalCourtPlan } from '../../world/architecture/arrivalCourt'
import { generateWorldSpaceBase } from '../../world/architecture/archetypes'
import type { SpaceBasePlan } from '../../world/architecture/grammar'
import { fitSpaceBaseDistrict } from '../../world/architecture/districtLayout'
import { applySiteGrade } from '../../world/architecture/siteGrading'
import { planDistrictSite } from '../../world/architecture/siteFootprint'
import { generateTerrain, shapePass, type TerrainData } from '../../world/terrain/generate'
import { HeightSampler } from '../../world/terrain/sampler'
import { settingsForRecipe } from '../../world/planetMap'
import type { SpaceBaseDesignId } from './spaceBasesState'

export function spaceBaseRecipe(id: RecipeId) {
  const recipe = planetById(id) ?? PLANETS[0]
  const values = recipe.values
  return {
    recipe,
    sea: Number(values['world.lavaAltitude'] ?? 0),
    lava: values['world.seaKind'] === 0,
    ice: values['world.seaFrozen'] === true,
  }
}

export function spaceBaseBiome(id: RecipeId, seed: number) {
  const environment = spaceBaseRecipe(id)
  const data = generateTerrain(seed, settingsForRecipe(environment.recipe), { passes: [shapePass] })
  return { ...environment, data }
}

export type SpaceBaseSite = NonNullable<ReturnType<typeof spaceBaseSite>>
export interface SpaceBaseSiteRequest {
  readonly id: number
  readonly biome: RecipeId
  readonly seed: number
  readonly design: SpaceBaseDesignId
}
export type SpaceBaseSiteResponse =
  | { readonly id: number; readonly site: Omit<SpaceBaseSite, 'sampler'> | null }
  | { readonly id: number; readonly error: string }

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

export function spaceBaseSite(source: TerrainData, design: SpaceBaseDesignId, sea: number) {
  const data = { ...source, heights: source.heights.slice() }
  const sampler = new HeightSampler(data)
  const pad = data.layout.spawns[0]
  const look = data.settings.look
  const arrival = design === 'arrival-court'
  const regularCore = arrival ? null : generateWorldSpaceBase(design, look, data.seed)
  const dry = (x: number, z: number) => sampler.heightAt(x, z) > sea + 1
  const half = data.size / 2 - 2 * data.cell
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
  for (const { x, z, grade } of positions()) {
    const interior = (wx: number, wz: number) => Math.abs(wx) < half && Math.abs(wz) < half
    if (Math.max(Math.abs(x), Math.abs(z)) + 65 >= half || !dry(x, z)) continue
    const y = sampler.heightAt(x, z)
    for (const yaw of [0, Math.PI / 2, -Math.PI / 2, Math.PI, Math.PI / 4, -Math.PI / 4, 3 * Math.PI / 4, -3 * Math.PI / 4]) {
      const cos = Math.cos(yaw), sin = Math.sin(yaw)
      const localGroundY = (lx: number, lz: number) =>
        sampler.heightAt(x + lx * cos + lz * sin, z - lx * sin + lz * cos) - y
      const original = regularCore ?? buildArrivalCourtPlan(look, data.seed, localGroundY)
      const core = grade ? gradedCourt(original) : original
      const plinth = arrival ? 0 : Math.min(36, Math.max(24, core.footprintRadius * 0.56))
      const placed = planDistrictSite(
        sampler, core, expand, x, z, y, yaw, plinth, (wx, wz) => interior(wx, wz) && dry(wx, wz),
      )
      if (!placed) continue
      applySiteGrade(data, placed.grade)
      const plan: SpaceBasePlan = {
        ...placed.plan,
        avenueTerrainGrid: { baseX: x + data.size / 2, baseZ: z + data.size / 2, yaw, cell: data.cell },
      }
      return { data, sampler, core, plan, x, y, z, yaw }
    }
  }
  return null
}
