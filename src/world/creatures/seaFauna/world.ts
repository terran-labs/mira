/**
 * The Tropic sea (issues #863, #1065, #1089): where its animals live, planned on the swim core.
 *
 * The seas already hold whale sharks, jellies, mantas, generic mid-water shoals, vent life
 * and reef growth. This plan finds room on the bed for the animals that keep a home there: a
 * den beside a reef or a wreck, and clear level sand.
 *
 * Every plan is a pure function of the generated world and its settled sea, so every client
 * agrees. The sea view is the one the whale sharks plan over (`whaleSharkWorldOf`): liquid
 * salt water only, never lava, ice, a dry world, a barren sea or an inland lake.
 */
import { wrapCoord } from '../../../../shared/wrap'
import { drain, type SliceStep } from '../../../core/sliced'
import { BENTHIC_STRIDE, worldReefLayout } from '../../terrain/benthic'
import { reefKindFamily } from '../../terrain/reefShapes'
import type { TerrainData } from '../../terrain/generate'
import { RECIPE_IDS } from '../../../../shared/recipes'
import { whaleSharkWorldSteps, type WhaleSharkSea } from '../../water/whaleSharks/world'
import { clearSand, seaBedOf } from './bed'
import { planDwellers, type DwellerOptions, type DwellerPlan, type SwimSea } from '../swim/plan'
import { isFeaturePermitted, resolveBiomeContext } from '../../biomeCanon'

/** terrain.look of the Tropic world (shared/recipes.ts calls it 'archipelago'). */
export const TROPIC_LOOK = RECIPE_IDS.indexOf('archipelago')

/**
 * Day octopuses: a den beside a reef or a wreck, and a slow round of the bed from it. A real
 * day octopus forages by day and keeps a den it returns to; the round is five minutes with
 * most of it at home, so a den is usually occupied when a player finds it.
 */
export const OCTOPUS_DENS: DwellerOptions = {
  stream: 20, count: 2, minDepth: 4, maxDepth: 14, range: 9, speed: 0.3, cycle: 300, apart: 60, prefer: ['reef', 'sunken', 'cave'],
}
/** Garden eel colonies: open sand, where a current brings them their food. Only the place is used. */
export const EEL_FIELDS: DwellerOptions = {
  stream: 21, count: 3, minDepth: 4, maxDepth: 12, range: 5, speed: 0.3, cycle: 600, apart: 45, prefer: [],
}
/** On open sand, a little deeper than the eel colonies. Only the site is used. */
export const PUFFER_NESTS: DwellerOptions = {
  stream: 22, count: 2, minDepth: 5, maxDepth: 16, range: 4, speed: 0.3, cycle: 600, apart: 70, prefer: [],
}

// Only keep corals within reach of a den's outing. The swim planner's
// obstacle cells are too large to tell pale sand from a coral shelf.
export interface DenCoral { x: number; z: number; radius: number }

function coralsByDen(data: TerrainData, plan: DwellerPlan) {
  if (!plan.dwellers.length) return []
  const reef = worldReefLayout(data, plan.sea).instances
  return plan.dwellers.map(den => {
    const nearby: DenCoral[] = []
    for (let i = 0; i < reef.length; i += BENTHIC_STRIDE) {
      const dx = wrapCoord(reef[i] - den.x, plan.size), dz = wrapCoord(reef[i+2] - den.z, plan.size)
      const radius = 4 * Math.max(1, reef[i+3] * reef[i+6])
      if (dx*dx + dz*dz > (radius + 3*plan.options.range) ** 2 || reefKindFamily(reef[i+5]) !== 'polyp') continue
      nearby.push({ x: den.x + dx, z: den.z + dz, radius })
    }
    return nearby
  })
}

export interface TropicSeaPlan {
  sea: SwimSea
  /** The same sea measured to the ground itself, for the animals that live on it. */
  bed: SwimSea
  octopuses: DwellerPlan
  corals: DenCoral[][]
  eels: DwellerPlan
  puffers: DwellerPlan
}

/** True for a world whose sea these animals belong in. The sea itself is checked by the plan. */
export function isTropicSea(data: Pick<TerrainData, 'settings'>): boolean {
  return isFeaturePermitted(resolveBiomeContext({ settings: data.settings, seaKind: 1, seaFrozen: false }), 'fauna:tropic-sea')
}

/** The homes on the bed. Every list is empty when the sea is not liquid salt water. */
export function planTropicSea(data: TerrainData, s: WhaleSharkSea): TropicSeaPlan {
  return drain(planTropicSeaSteps(data, s))
}

/** `planTropicSea`, a group of animals at a time (#866). */
export function* planTropicSeaSteps(data: TerrainData, s: WhaleSharkSea): Generator<SliceStep, TropicSeaPlan> {
  if (!isFeaturePermitted(resolveBiomeContext({ settings: data.settings, layout: data.layout, sea: s.sea, seaKind: s.seaKind, seaFrozen: s.frozen }), 'fauna:tropic-sea')) {
    const emptySea: SwimSea = { seed: data.seed, size: data.size, sea: s.sea, oceanDepthAt: () => 0, sites: [] }
    const emptyPlan = (options: DwellerOptions): DwellerPlan => ({ seed: data.seed, size: data.size, sea: s.sea, options, dwellers: [] })
    return {
      sea: emptySea, bed: emptySea,
      octopuses: emptyPlan(OCTOPUS_DENS), corals: [],
      eels: emptyPlan(EEL_FIELDS), puffers: emptyPlan(PUFFER_NESTS),
    }
  }
  const sea = yield* whaleSharkWorldSteps(data, s)
  yield
  const floor = seaBedOf(data, sea)
  const octopuses = planDwellers(floor.bed, OCTOPUS_DENS, clearSand(floor, 0.3))
  yield
  const corals = coralsByDen(data, octopuses)
  yield
  const eels = planDwellers(floor.bed, EEL_FIELDS, clearSand(floor, 0.25))
  yield
  const puffers = planDwellers(floor.bed, PUFFER_NESTS, clearSand(floor, 0.1))
  return { sea, bed: floor.bed, octopuses, corals, eels, puffers }
}
