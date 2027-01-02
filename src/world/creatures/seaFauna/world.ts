/**
 * The Tropic sea (issues #863, #1065, #1089): where its animals live, planned on the swim core.
 *
 * The seas already hold whale sharks, jellies, mantas, generic mid-water shoals, vent life
 * and reef growth. This plan finds room on the bed for the animals that keep a home there: a
 * den on the approach to the lagoon, an offshore den and clear level sand.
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
import { whaleSharkWorldSteps, planWorldWhaleSharkSteps, whaleSharkOptions, type WhaleSharkSea } from '../../water/whaleSharks/world'
import { emptyPlan as emptyWhaleSharkPlan, type WhaleSharkPlan } from '../../water/whaleSharks/plan'
import { WAVE_MAX_AMPLITUDE } from '../../../../shared/water/waves'
import { structuralOccupancy } from '../../terrain/sceneryOccupancy'
import { reefCatalog } from '../../terrain/sceneryCatalog'
import { HeightSampler } from '../../terrain/sampler'
import { forestOccupancy } from '../../terrain/forest'
import { materializationPointOf } from '../../terrain/spawn'
import { worldSeabedSitesSteps } from '../../terrain/SeabedLife'
import { builtOn, unbuilt } from '../../terrain/madeGround'
import type { Way } from '../ways'
import { seaBedOf } from './bed'
import { builtHeight } from '../builtHeight'
import { dolphinBaySteps, type DolphinBay, type Open } from './dolphinBay'
import { DOLPHIN_COMPANY } from './dolphinCompany'
import { emptyPod, planPodSteps, planDwellersSteps, type PodOptions, type PodPlan, type DwellerOptions, type DwellerPlan, type SwimSea } from '../swim/plan'
import { isFeaturePermitted, resolveBiomeContext } from '../../biomeCanon'

/** terrain.look of the Tropic world (shared/recipes.ts calls it 'archipelago'). */
export const TROPIC_LOOK = RECIPE_IDS.indexOf('archipelago')

// This is the edge of the shallow reef. Changing the whale sharks' depth
// during a visit must not give a new arrival different homes.
const REEF_DEPTH = 14

/** Spinner dolphins: a quick, close pod. A breath every twenty-odd seconds, as small dolphins take under way. */
export const DOLPHIN_POD: PodOptions = {
  stream: 1, members: 7, minDepth: 6, cruise: 4.2, mill: 1.2, stops: 4,
  breathEvery: 24, breathFor: 2.4, cruiseDepth: 2.4, leaps: 1.5, spyHops: 0.5,
}

/** The one of the pod that lives by the beach and goes along with Rey (#2050). At sea the pod shows the other six. */
export const BAY_DOLPHIN = DOLPHIN_POD.members - 1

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

/**
 * Day octopuses: a den beside a reef or a wreck, and a slow round of the bed from it. A real
 * day octopus forages by day and keeps a den it returns to; the round is five minutes with
 * most of it at home, so a den is usually occupied when a player finds it.
 */
export const OCTOPUS_DENS: DwellerOptions = {
  stream: 20, count: 2, minDepth: 4, maxDepth: REEF_DEPTH, range: 9, speed: 0.3, cycle: 300, apart: 60, prefer: ['reef', 'sunken', 'cave'],
}
/** Garden eel colonies: open sand, where a current brings them their food. Only the place is used. */
export const EEL_FIELDS: DwellerOptions = {
  siteOnly: true, stream: 21, count: 3, minDepth: 4, maxDepth: 12, range: 5, speed: 0.3, cycle: 600, apart: 45, prefer: [],
}
/** On open sand, a little deeper than the eel colonies. Only the site is used. */
export const PUFFER_NESTS: DwellerOptions = {
  siteOnly: true, stream: 22, count: 2, minDepth: 5, maxDepth: REEF_DEPTH, range: 4, speed: 0.3, cycle: 600, apart: 70, prefer: [],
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
  /** Seven places. Where there is a bay the last of them stays empty: that one lives by the beach. */
  dolphins: PodPlan
  bay?: DolphinBay
  /** Water a travelling dolphin may use: deep enough, and clear of trunks and all that was built with the world. */
  swims?: Open
  turtles: PodPlan[]
  whaleSharks?: WhaleSharkPlan
  /** Every place a home or an outing on the bed asked for room among the player's pieces: one that stands on none of them changes nothing here. */
  asked?: readonly Way[]
}

/** True for a world whose sea these animals belong in. The sea itself is checked by the plan. */
export function isTropicSea(data: Pick<TerrainData, 'settings'>): boolean {
  return isFeaturePermitted(resolveBiomeContext({ settings: data.settings, seaKind: 1, seaFrozen: false }), 'fauna:tropic-sea')
}

// Face the first deepening water, even when the arrival points inland.
// Probe land with the height field alone. Only the lip needs a sea query.
function* firstWater(sampler: HeightSampler, sea: SwimSea, start: ReturnType<typeof materializationPointOf>) {
  // Worked out where it is read, so read it once.
  const { heading } = start
  let hx = -Math.sin(heading), hz = -Math.cos(heading), distance = 151
  for (let deg = -180; deg < 180; deg++) {
    if (deg % 12 === 0) yield
    const yaw = -heading + deg * Math.PI / 180
    const dx = Math.sin(yaw), dz = -Math.cos(yaw)
    for (let r = 1; r < distance; r++) {
      const x = start.x + dx*r, z = start.z + dz*r
      if (sampler.heightAt(x,z) > sea.sea - .2 || sea.oceanDepthAt(x,z) < .2) continue
      if (sea.oceanDepthAt(x + 5*dx,z + 5*dz) < .5 || sea.oceanDepthAt(x + 10*dx,z + 10*dz) < 2) continue
      distance = r
      hx = dx
      hz = dz
      break
    }
  }
  return { hx: Math.round(hx*1024)/1024, hz: Math.round(hz*1024)/1024, distance }
}

// A four metre bed triangle has a 1.17 m inradius. At its centre even the
// longest ridge (1.08 m) fits on one face. Read each band once for all three
// searches. Prefer the narrow view down the channel as a vehicle enters.
function* sandFromArrival(sampler: HeightSampler, sea: SwimSea) {
  const start = materializationPointOf(sampler)
  const { cell, size } = sampler.data, half = size / 2
  const { hx, hz, distance } = yield* firstWater(sampler, sea, start)
  const left = Math.floor((start.x + half) / cell) * cell - half
  const top = Math.floor((start.z + half) / cell) * cell - half
  const inset = cell * (1 - Math.SQRT1_2)
  const offsets = [inset, cell - inset]
  const normal = { x: 0, y: 0, z: 0 }
  const bands: { x: number; z: number; order: number; depth: number; grade: number }[][] = []
  const reach = 120
  function* band(inner: number) {
    const outer = inner + reach, n = Math.ceil(Math.min(outer, half) / cell)
    const sites: typeof bands[number] = []
    for (let j = -n; j <= n; j++) {
      if ((j + n) % 4 === 0) yield
      for (let i = -n; i <= n; i++) {
        if ((Math.abs(i) + 1) ** 2 + (Math.abs(j) + 1) ** 2 < (inner / cell) ** 2) continue
        for (const offset of offsets) {
          const x = left + i * cell + offset, z = top + j * cell + offset
          const dx = x - start.x, dz = z - start.z, d2 = dx * dx + dz * dz
          if (Math.abs(dx) > half || Math.abs(dz) > half || d2 < inner * inner || d2 >= outer * outer) continue
          const depth = sea.sea - sampler.heightAndNormalAt(x, z, normal)
          if (depth < OCTOPUS_DENS.minDepth || depth >= REEF_DEPTH) continue
          const grade = Math.sqrt(normal.x * normal.x + normal.z * normal.z) / normal.y
          if (grade > .3) continue
          const ahead = dx * hx + dz * hz, across = Math.abs(dx * hz - dz * hx)
          // A few metres into the water a portrait view spans about
          // a third of the remaining distance either side of the course.
          const sector = inner || across < .3*(ahead - distance - 4) ? 0 : ahead > across ? 1 : 2
          sites.push({ x: wrapCoord(x, size), z: wrapCoord(z, size), depth, grade, order: sector * reach * reach + d2 })
        }
      }
    }
    yield
    return sites.sort((a, b) => a.order - b.order)
  }
  return function* places(options: DwellerOptions, slope: number) {
    // Beyond three bands use the whole-world shelf probes. In a very
    // low sea avoid sorting every exposed bed triangle on a tide change.
    for (let i = 0; i < 3 && i * reach < size * Math.SQRT1_2; i++) {
      const sites = bands[i] ??= (yield* band(i * reach))
      // Keep a flat site when there is one. A tilted circle must still
      // follow the sand right out to the tips of the ridges.
      const flatFirst = options === PUFFER_NESTS && i === 0
      for (let pass = 0; pass <= (flatFirst ? 1 : 0); pass++) for (const p of sites) {
        if (p.depth < options.minDepth || p.depth > options.maxDepth || p.grade > slope) continue
        if (flatFirst && (pass === 0) !== (p.grade <= .1)) continue
        yield [p.x, p.z] as const
      }
    }
  }
}

const C = Math.sqrt((1 + Math.SQRT1_2) / 2), S = Math.sqrt((1 - Math.SQRT1_2) / 2), D = Math.SQRT1_2
const RIM = [[1, 0], [C, S], [D, D], [S, C], [0, 1], [-S, C], [-D, D], [-C, S],
  [-1, 0], [-C, -S], [-D, -D], [-S, -C], [0, -1], [S, -C], [D, -D], [C, -S]] as const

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
      dolphins: emptyPod(emptySea, DOLPHIN_POD), turtles: [],
      octopuses: emptyPlan(OCTOPUS_DENS), corals: [],
      eels: emptyPlan(EEL_FIELDS), puffers: emptyPlan(PUFFER_NESTS),
      whaleSharks: emptyWhaleSharkPlan({ seed: data.seed, size: data.size, sea: s.sea }), asked: [],
    }
  }
  // The corals, the plants and the sand as they were laid. A piece counts where a home asks for the ground it stands on.
  const { built } = data, asked: Way[] = []
  data = unbuilt(data)
  const roomFor = (x: number, z: number, radius: number) => {
    asked.push({ x, z, radius })
    return !built?.length || !builtOn({ built, size: data.size }, x, z, radius)
  }
  const sea = yield* whaleSharkWorldSteps(data, s)
  yield
  const floor = seaBedOf(data, sea)
  const sampler = new HeightSampler(data)
  const live = isTropicSea(data) && s.seaKind === 1 && !s.frozen && data.settings.dry <= 0 && Number.isFinite(s.sea)
  const planted = live ? yield* worldSeabedSitesSteps(data, s.sea) : undefined
  const patches = planted?.patches
  const reef = patches && worldReefLayout(data, s.sea).instances
  const structures = patches && structuralOccupancy(data)
  const search = patches && (yield* sandFromArrival(sampler, floor.bed))
  const reserved: { x: number; z: number; range: number }[] = []
  const overlaps = (x: number, z: number, cx: number, cz: number, r: number) => {
    const dx = wrapCoord(cx - x, sea.size), dz = wrapCoord(cz - z, sea.size)
    return dx * dx + dz * dz < r * r
  }
  function* homes(options: DwellerOptions, radius: number, slope: number) {
    const circle = options === PUFFER_NESTS
    const clear = (x: number, z: number, den: boolean) => {
      if (structures?.overlaps(x, z, radius)) return false
      if (!den) return floor.open(x, z) && roomFor(x, z, 1)
      if (!planted || !patches || !reef) return false
      const h = sampler.heightAt(x, z)
      if (s.sea - h >= REEF_DEPTH) return false
      // Use the same two metre span as the plane under the moving fish.
      const sx = (sampler.heightAt(x + 1, z) - sampler.heightAt(x - 1, z)) / 2
      const sz = (sampler.heightAt(x, z + 1) - sampler.heightAt(x, z - 1)) / 2
      if (circle ? sx * sx + sz * sz > slope * slope : floor.slope(x, z) > slope) return false
      for (const p of reserved) if (overlaps(x, z, p.x, p.z, p.range + options.range)) return false
      if (!floor.open(x, z)) return false
      for (const [ux, uz] of RIM) {
        const dx = radius * ux, dz = radius * uz, px = x + dx, pz = z + dz
        const y = sampler.heightAt(px, pz), depth = s.sea - y
        if (depth <= WAVE_MAX_AMPLITUDE || depth >= REEF_DEPTH || !floor.open(px, pz)) return false
        if (circle && Math.abs(h + sx * dx + sz * dz - y) > .006) return false
      }
      // Check only the few finalists against the actual footprints, leaving
      // room above each kelp root for the fronds to move in the current.
      for (const p of planted.kelp) if (overlaps(x, z, p.x, p.z, radius + p.girth + 1)) return false
      for (let i = 0; i < patches.length; i += 3) {
        if (overlaps(x, z, patches[i], patches[i + 1], radius + patches[i + 2])) return false
      }
      for (let i = 0; i < reef.length; i += BENTHIC_STRIDE) {
        const r = reefCatalog[reef[i + 5]].radius * reef[i + 6]
        if (overlaps(x, z, reef[i], reef[i + 2], radius + r)) return false
      }
      return roomFor(x, z, radius)
    }
    const plan = yield* planDwellersSteps(floor.bed, options, clear, search && {
      sites: search(options, slope),
      depth: (x, z) => s.sea - sampler.heightAt(x, z),
    })
    for (const { x, z } of plan.dwellers) reserved.push({ x, z, range: options.range })
    return plan
  }
  // Reserve the circle before the eel field, including on a resumed load.
  const octopuses = yield* homes(OCTOPUS_DENS, .6, .3)
  yield
  const corals = coralsByDen(data, octopuses)
  yield
  const puffers = yield* homes(PUFFER_NESTS, 1.1, .18)
  yield
  const eels = yield* homes(EEL_FIELDS, 3.6, .25)
  const dolphins = yield* planPodSteps(sea, DOLPHIN_POD)
  const turtles = yield* turtleRounds(sea, floor)
  let bay: DolphinBay | undefined, swims: Open | undefined
  if (live) {
    const builtAt = builtHeight(data, 4), woods = forestOccupancy(data)
    swims = (x, z) => sea.oceanDepthAt(x, z) >= DOLPHIN_COMPANY.least && builtAt(x, z) === -Infinity && !woods.overlaps(x, z, 1.5)
    bay = yield* dolphinBaySteps(sea, materializationPointOf(sampler), swims, dolphins.members[BAY_DOLPHIN], roomFor)
    if (!bay) console.warn('[cast] tropic-sea: no bay for the friendly dolphin in this sea, so all seven swim with the pod')
  }
  const whaleSharks = live ? yield* planWorldWhaleSharkSteps(data, s, whaleSharkOptions()) : emptyWhaleSharkPlan({ seed: data.seed, size: data.size, sea: s.sea })
  return { sea, bed: floor.bed, octopuses, corals, eels, puffers, dolphins, bay, swims, turtles, whaleSharks, asked }
}

/** A beach search can need the routes on the original bed, or on a
 * new bed while the mounted reef is still swimming its old rounds. */
export function* turtleRoundsForBeach(sampler: HeightSampler, s: WhaleSharkSea) {
  const { data } = sampler
  const sea = yield* whaleSharkWorldSteps(data, s)
  return yield* turtleRounds(sea, seaBedOf(data, sea, sampler))
}

function* turtleRounds(sea: SwimSea, floor: ReturnType<typeof seaBedOf>) {
  const turtles: PodPlan[] = []
  const rest = (x: number, z: number) => floor.open(x, z) && floor.bed.oceanDepthAt(x, z) <= REST_BED
  for (let i = 0; i < TURTLES; i++) {
    const options = { ...TURTLE_ROUND, stream: TURTLE_ROUND.stream + i }
    const round = yield* planPodSteps(sea, options, rest, turtles[0]?.grid)
    if (!round.members.length) break
    turtles.push(round)
  }
  return turtles
}
