/**
 * Tropic lagoon cast (issue #863): who lives in the lagoon, planned on the swim core.
 *
 * The seas already hold whale sharks, jellies, mantas, generic mid-water shoals, vent life
 * and reef growth. This cast adds residents with a character of their own:
 * - a pod of spinner dolphins that travels between the lagoon's reefs, wrecks, kelp groves
 *   and cave mouths, surfaces in partner groups, leaps and spins, stands up to look round,
 *   and hands a strand of seaweed from one to the next while it idles;
 * - green sea turtles, each on a slow round of its own, coming up for a bout of breaths;
 * - three schools that can be told apart at a glance by shape, colour and habit, all kept
 *   close over the bed, below the band the existing mid-water shoals use.
 *
 * Every plan is a pure function of the generated world and its settled sea, so every client
 * agrees. The sea view is the one the whale sharks plan over (`whaleSharkWorldOf`): liquid
 * salt water only, never lava, ice, a dry world, a barren sea or an inland lake.
 */
import { wrapCoord } from '../../../../shared/wrap'
import { BENTHIC_STRIDE, worldReefLayout } from '../../terrain/benthic'
import { reefKindFamily } from '../../terrain/reefShapes'
import type { TerrainData } from '../../terrain/generate'
import { RECIPE_IDS } from '../../../../shared/recipes'
import { whaleSharkWorldOf, type WhaleSharkSea } from '../../water/whaleSharks/world'
import { clearSand, seaBedOf } from './bed'
import {
  planDwellers, planPod, planSchools,
  type DwellerOptions, type DwellerPlan, type PodOptions, type PodPlan, type SchoolOptions, type SchoolPlan, type SwimSea,
} from '../swim/plan'

/** terrain.look of the Tropic world (shared/recipes.ts calls it 'archipelago'). */
export const TROPIC_LOOK = RECIPE_IDS.indexOf('archipelago')

/** Spinner dolphins: a quick, close pod. A breath every twenty-odd seconds, as small dolphins take under way. */
export const DOLPHIN_POD: PodOptions = {
  stream: 1, members: 7, minDepth: 6, cruise: 4.2, mill: 1.2, stops: 4,
  breathEvery: 24, breathFor: 2.4, cruiseDepth: 2.4, leaps: 1.5, spyHops: 0.5,
}

/** How many turtles a lagoon holds. Each is a pod of one on its own round. */
export const TURTLES = 4
/**
 * Green sea turtles: slow glides and long dives. A real active dive runs about three minutes
 * and ends in a bout of several breaths; the dive is kept to two and a half minutes so a
 * player who waits sees one come up, and the bout is long enough for three lifts of the head.
 * At each stop it rests for a while and takes no breath until it moves off: on a clear shallow
 * shelf where the stop has one, and asleep afloat at the surface where the lagoon gives it
 * none, as green turtles do over deep water.
 */
/** Deepest bed a turtle settles on, metres under the surface: it rests on a shelf, not in the deep. */
export const REST_BED = 18

export const TURTLE_ROUND: PodOptions = {
  stream: 10, members: 1, minDepth: 5, cruise: 0.9, mill: 0.32, stops: 3,
  breathEvery: 150, breathFor: 10, cruiseDepth: 4.5, leaps: 0, spyHops: 0, restFor: 110, stopDepth: REST_BED,
}

/** The three reef schools, in the modeller's species order (models/reefFish.ts). */
export const REEF_SCHOOLS: readonly SchoolOptions[] = [
  // Yellow disc fish: a broad, unhurried school that grazes along the reef.
  { stream: 0, schools: 3, fish: 36, minDepth: 5, maxDepth: 15, above: 1.3, radius: 12, speed: 0.7, long: 2.4, wide: 1.8, tall: 0.9, prefer: ['reef', 'kelp'] },
  // Small blue-green fish: a dense cloud that hangs over one coral head and hardly leaves it.
  { stream: 1, schools: 4, fish: 56, minDepth: 4, maxDepth: 13, above: 0.8, radius: 6, speed: 0.45, long: 1.4, wide: 1.2, tall: 0.8, prefer: ['reef', 'sunken'] },
  // Tall white and yellow fish: a handful together, ranging further, as butterflyfish keep to pairs and small parties.
  { stream: 2, schools: 5, fish: 8, minDepth: 5, maxDepth: 16, above: 1.0, radius: 16, speed: 0.6, long: 1.2, wide: 0.7, tall: 0.5, prefer: ['sunken', 'cave', 'reef'] },
]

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
/** Pufferfish circles: open sand a little deeper. Only the place is used. */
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
  dolphins: PodPlan
  turtles: PodPlan[]
  schools: SchoolPlan[]
  octopuses: DwellerPlan
  corals: DenCoral[][]
  eels: DwellerPlan
  puffers: DwellerPlan
}

/** True for a world whose sea this cast belongs in. The sea itself is checked by the plan. */
export function isTropicSea(data: Pick<TerrainData, 'settings'>): boolean {
  return Math.round(data.settings.look) === TROPIC_LOOK
}

/** Everything in the lagoon, planned. Every list is empty when the sea is not liquid salt water. */
export function planTropicSea(data: TerrainData, s: WhaleSharkSea): TropicSeaPlan {
  const sea = whaleSharkWorldOf(data, s)
  const floor = seaBedOf(data, sea)
  const turtles: PodPlan[] = []
  for (let i = 0; i < TURTLES; i++) {
    const plan = planPod(sea, { ...TURTLE_ROUND, stream: TURTLE_ROUND.stream + i }, (x, z) => floor.open(x, z) && floor.bed.oceanDepthAt(x, z) <= REST_BED)
    if (plan.members.length) turtles.push(plan)
  }
  const octopuses = planDwellers(floor.bed, OCTOPUS_DENS, clearSand(floor, 0.3))
  return {
    sea,
    bed: floor.bed,
    dolphins: planPod(sea, DOLPHIN_POD),
    turtles,
    schools: REEF_SCHOOLS.map(o => planSchools(sea, o)),
    octopuses,
    corals: coralsByDen(data, octopuses),
    eels: planDwellers(floor.bed, EEL_FIELDS, clearSand(floor, 0.25)),
    puffers: planDwellers(floor.bed, PUFFER_NESTS, clearSand(floor, 0.1)),
  }
}
