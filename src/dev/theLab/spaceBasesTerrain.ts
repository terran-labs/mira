import { type RecipeId } from '../../../shared/recipes'
import { planetById, PLANETS } from '../../world/planetRecipes'
import { buildArrivalCourtPlan } from '../../world/architecture/arrivalCourt'
import { generateWorldSpaceBase } from '../../world/architecture/archetypes'
import { applySiteGrade, maxGradeReach, planSiteGrade } from '../../world/architecture/siteGrading'
import { generateTerrain, shapePass, type TerrainData } from '../../world/terrain/generate'
import { smoothstep } from '../../world/terrain/noise'
import { HeightSampler } from '../../world/terrain/sampler'
import { settingsForRecipe } from '../../world/planetMap'
import type { SpaceBaseDesignId } from './spaceBasesState'

export function spaceBaseBiome(id: RecipeId, seed: number) {
  const recipe = planetById(id) ?? PLANETS[0]
  const values = recipe.values
  const data = generateTerrain(seed, settingsForRecipe(recipe), { passes: [shapePass] })
  return {
    data,
    recipe,
    sea: Number(values['world.lavaAltitude'] ?? 0),
    lava: values['world.seaKind'] === 0,
    ice: values['world.seaFrozen'] === true,
  }
}

export function spaceBaseSite(source: TerrainData, design: SpaceBaseDesignId, sea: number) {
  const data = { ...source, heights: source.heights.slice() }
  const sampler = new HeightSampler(data)
  const pad = data.layout.spawns[0]
  const look = data.settings.look
  if (design === 'arrival-court') {
    const { x, z } = pad
    const y = sampler.heightAt(x, z)
    const plan = buildArrivalCourtPlan(look, data.seed, (lx, lz) => sampler.heightAt(x + lx, z + lz) - y)
    return { data, sampler, plan, x, y, z, prepared: false }
  }

  const plan = generateWorldSpaceBase(design, look, data.seed)
  const plinth = Math.min(36, Math.max(24, plan.footprintRadius * 0.56))
  const reach = maxGradeReach(plan, plinth)
  const dry = (x: number, z: number) => sampler.heightAt(x, z) > sea + 1
  const candidates = [pad]
  for (const radius of [100, 200, 330, 475, 625]) {
    for (let i = 0; i < 16; i++) {
      const angle = (i / 16) * Math.PI * 2
      candidates.push({ ...pad, x: pad.x + radius * Math.cos(angle), z: pad.z + radius * Math.sin(angle) })
    }
  }
  for (const { x, z } of candidates) {
    if (Math.max(Math.abs(x), Math.abs(z)) + reach >= data.size / 2 || !dry(x, z)) continue
    const y = sampler.heightAt(x, z)
    const grade = planSiteGrade(sampler, plan, x, z, y, 0, plinth, dry)
    if (!grade) continue
    applySiteGrade(data, grade)
    return { data, sampler, plan, x, y, z, prepared: false }
  }

  // Keep every design reviewable on difficult seeds. Prepare a local test pad and
  // blend its edges back into the selected biome's terrain.
  const limit = Math.max(0, data.size / 2 - reach - 2 * data.cell)
  const x = Math.max(-limit, Math.min(limit, pad.x))
  const z = Math.max(-limit, Math.min(limit, pad.z))
  const y = Math.max(sea + 3, sampler.heightAt(x, z))
  for (let iz = 0; iz < data.resolution; iz++) {
    for (let ix = 0; ix < data.resolution; ix++) {
      const distance = Math.hypot(ix * data.cell - data.size / 2 - x, iz * data.cell - data.size / 2 - z)
      const blend = 1 - smoothstep(reach + data.cell, reach + 60, distance)
      const i = iz * data.resolution + ix
      data.heights[i] += (y - data.heights[i]) * blend
    }
  }
  const grade = planSiteGrade(sampler, plan, x, z, y, 0, plinth)
  if (grade) applySiteGrade(data, grade)
  return { data, sampler, plan, x, y, z, prepared: true }
}
