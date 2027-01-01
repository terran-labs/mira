/**
 * Whale sharks (issue #717): the world as the planner sees it.
 *
 * Destinations are the world's real features: thermal vents, sunken structures, reef
 * clusters, kelp groves and sea cave mouths. Depth is liquid water ocean only: no lava seas,
 * frozen seas, dry worlds, or inland lakes, rivers and spring pools (#689). Anything standing
 * up from the bed (a wreck, a reef, a vent chimney, a sea cave's rock) counts as bed, so no
 * route runs through one and a family circles above it.
 *
 * Every input is a pure function of the generated world and the settled sea level, so every
 * client builds the same plan.
 */
import { tropicWhaleLength } from '../../../../shared/faunaParams'
import { RECIPE_IDS } from '../../../../shared/recipes'
import { findWhaleSiteSteps, WHALE_RADIUS } from '../../creatures/seaFauna/whaleSite'
import { wrapCoord } from '../../../../shared/wrap'
import { drain, type SliceStep } from '../../../core/sliced'
import {
  whaleSharkAdultLength, whaleSharkBreaches, whaleSharkCruise, whaleSharkCycle, whaleSharkFamilies,
  whaleSharkMinDepth, whaleSharksOn,
} from '../../../../shared/whaleSharkParams'
import { BENTHIC_STRIDE, worldReefLayoutSteps } from '../../terrain/benthic'
import type { TerrainData } from '../../terrain/generate'
import { changedGroundSteps, movedShore, sameValue } from '../../terrain/groundTiles'
import { unbuilt } from '../../terrain/madeGround'
import { HeightSampler } from '../../terrain/sampler'
import { hasMarsOceans } from '../../terrain/settings'
import { hasMarineEcosystem } from '../../terrain/worldTraits'
import { worldSeabedSitesSteps } from '../../terrain/SeabedLife'
import { isSeaCavern } from '../../terrain/caves/seaCaveLayout'
import { centreline, chamberCentreS, hasChamber, toWorld } from '../../terrain/caves/cavernShape'
import { lavaSurfaceAt } from '../../terrain/lava'
import { springCavePoolSurfaceAt } from '../../terrain/springCaveLayout'
import { buildSunkenLayout, SUNKEN_KIND_HEIGHT } from '../../terrain/sunkenStructures'
import { DEFAULT_PLAN_OPTIONS, emptyPlan, planWhaleSharkSteps, type WhaleSharkPlan, type WhaleSharkPlanOptions, type WhaleSite, type WhaleSharkWorld } from './plan'
import { vetPlanSteps } from './pose'
import { chartPassages } from '../seaPassages'
import { hasMildOcean, inlandBodyClaims, waterBodiesForData } from '../waterProperties'
import { isFeaturePermitted, resolveBiomeContext } from '../../biomeCanon'

/** Rough standing height of a reef formation per unit of its vertical scale, metres. Generous: it only keeps routes above. */
const REEF_TOP = 7
/** Side of the obstacle raster, metres. */
const OBSTACLE_CELL = 16

/**
 * True inside an inland lake, perched pool, river, oasis or spring cavern pool above the sea
 * (#689): the same test SeabedLife keeps its ocean life out of inland water with.
 */
export function isInlandWaterAt(data: TerrainData, x: number, z: number, sea: number): boolean {
  if (data.lava && lavaSurfaceAt(data.lava, x, z, sea) > sea) return true
  if (data.caves?.length && springCavePoolSurfaceAt(data.caves, x, z, sea) > sea) return true
  // #563: any recorded inland body standing above the sea (water/waterProperties.ts) also keeps sea life out.
  // An added exclusion only: it never lets marine life in where the tests above keep it out.
  return inlandBodyClaims(waterBodiesForData(data, sea), x, z, sea)
}

/** The sea a family can live in. */
export interface WhaleSharkSea {
  /** Settled sea level. */
  sea: number
  /** 1 water, 0 lava (world.seaKind). */
  seaKind: number
  frozen: boolean
}

/** Highest top of anything standing on the bed, in a coarse raster. */
class Obstacles {
  private readonly top = new Map<number, number>()
  constructor(private readonly size: number) {}
  private key(i: number, j: number): number {
    const n = Math.ceil(this.size / OBSTACLE_CELL)
    return (((j % n) + n) % n) * n + (((i % n) + n) % n)
  }
  /** Raise every raster cell within `radius` of (x, z) to at least `top`. */
  add(x: number, z: number, radius: number, top: number): void {
    const half = this.size / 2
    const i0 = Math.floor((wrapCoord(x, this.size) + half - radius) / OBSTACLE_CELL)
    const i1 = Math.floor((wrapCoord(x, this.size) + half + radius) / OBSTACLE_CELL)
    const j0 = Math.floor((wrapCoord(z, this.size) + half - radius) / OBSTACLE_CELL)
    const j1 = Math.floor((wrapCoord(z, this.size) + half + radius) / OBSTACLE_CELL)
    for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) {
      const k = this.key(i, j)
      const was = this.top.get(k)
      if (was === undefined || top > was) this.top.set(k, top)
    }
  }
  at(x: number, z: number): number {
    const half = this.size / 2
    const i = Math.floor((wrapCoord(x, this.size) + half) / OBSTACLE_CELL)
    const j = Math.floor((wrapCoord(z, this.size) + half) / OBSTACLE_CELL)
    return this.top.get(this.key(i, j)) ?? -Infinity
  }
}

/** Whale sharks and Tropic dwellers need open, temperate or warm salt water. */
export function whaleSharkWorldOf(data: TerrainData, s: WhaleSharkSea): WhaleSharkWorld {
  return drain(whaleSharkWorldSteps(data, s))
}

/** `whaleSharkWorldOf`, a few rows of the sea at a time. */
export function* whaleSharkWorldSteps(data: TerrainData, s: WhaleSharkSea): Generator<SliceStep, WhaleSharkWorld> {
  // A house on the reef takes corals away. The swimmers' rounds go by the reef that was laid, or whoever came later met others (#542).
  data = unbuilt(data)
  const size = data.size
  const sea = s.sea
  const canonAllowed = isFeaturePermitted(
    resolveBiomeContext({ settings: data.settings, layout: data.layout, sea, seaKind: s.seaKind, seaFrozen: s.frozen }),
    'fauna:whale-sharks',
  )
  const liquid = canonAllowed && data.settings.dry <= 0 && hasMarineEcosystem(data) && !hasMarsOceans(data.settings)
    && s.seaKind === 1 && !s.frozen && Number.isFinite(sea) && hasMildOcean(data, sea)
  if (!liquid) return { seed: data.seed, size, sea, oceanDepthAt: () => 0, sites: [] }
  const sampler = new HeightSampler(data)
  const obstacles = new Obstacles(size)
  const sites: WhaleSite[] = []

  const layout = yield* worldSeabedSitesSteps(data, sea)
  yield
  for (const v of layout.vents) {
    obstacles.add(v.x, v.z, 6, v.y + v.height)
    sites.push({ x: v.x, z: v.z, y: v.y + v.height, kind: 'vent' })
  }
  yield
  for (const w of buildSunkenLayout(data, sea)) {
    const top = w.y + (SUNKEN_KIND_HEIGHT[w.kind] ?? 20) * w.scale
    obstacles.add(w.x, w.z, w.radius, top)
    sites.push({ x: w.x, z: w.z, y: top, kind: 'sunken' })
  }
  // Reefs: raster every formation; a site at each dense cluster (128 m bins of eight or more).
  yield
  const reef = (yield* worldReefLayoutSteps(data, sea)).instances
  const bins = new Map<number, { x: number; z: number; top: number; n: number }>()
  const BIN = 128
  const nb = Math.ceil(size / BIN)
  for (let i = 0; i < reef.length; i += BENTHIC_STRIDE) {
    if (i % (256 * BENTHIC_STRIDE) === 0) yield
    const x = reef[i], y = reef[i + 1], z = reef[i + 2], sc = reef[i + 3], girth = reef[i + 6]
    const top = y + REEF_TOP * sc
    obstacles.add(x, z, 4 * Math.max(1, girth * sc), top)
    const bi = Math.floor((wrapCoord(x, size) + size / 2) / BIN), bj = Math.floor((wrapCoord(z, size) + size / 2) / BIN)
    const k = bj * nb + bi
    const b = bins.get(k) ?? { x: 0, z: 0, top: -Infinity, n: 0 }
    b.x += x; b.z += z; b.top = Math.max(b.top, top); b.n++
    bins.set(k, b)
  }
  for (const k of [...bins.keys()].sort((a, b) => a - b)) {
    const b = bins.get(k)!
    if (b.n >= 8) sites.push({ x: b.x / b.n, z: b.z / b.n, y: b.top, kind: 'reef' })
  }
  // Kelp groves: 128 m bins of twelve or more plants; a family circles above the canopy.
  const kbins = new Map<number, { x: number; z: number; top: number; n: number }>()
  let kelp = 0
  for (const p of layout.kelp) {
    if (kelp++ % 512 === 0) yield
    const bi = Math.floor((wrapCoord(p.x, size) + size / 2) / BIN), bj = Math.floor((wrapCoord(p.z, size) + size / 2) / BIN)
    const k = bj * nb + bi
    const b = kbins.get(k) ?? { x: 0, z: 0, top: -Infinity, n: 0 }
    b.x += p.x; b.z += p.z; b.top = Math.max(b.top, p.y + p.height); b.n++
    kbins.set(k, b)
  }
  for (const k of [...kbins.keys()].sort((a, b) => a - b)) {
    const b = kbins.get(k)!
    if (b.n >= 12) sites.push({ x: b.x / b.n, z: b.z / b.n, y: b.top, kind: 'kelp' })
  }
  // Sea caves and coastal grottos (#705, #805): excavated caverns. A family visits the water off the
  // mouth, never inside: stamp the actual bore, chamber, branches, loops, and extra chambers as
  // obstacles up to the surface without bulldozing open ocean channels with an oversized clearRadius.
  const cw = { x: 0, z: 0 }
  for (const cav of data.caverns ?? []) {
    yield
    const bore = Math.max(cav.tunnelHalf, cav.chamberWide * 0.5) + 6
    for (let s = 0; s <= cav.length; s += 8) {
      toWorld(cav, s, centreline(cav, s), cw)
      obstacles.add(cw.x, cw.z, bore, sea)
    }
    if (hasChamber(cav)) {
      const cs = chamberCentreS(cav)
      toWorld(cav, cs, centreline(cav, cs), cw)
      obstacles.add(cw.x, cw.z, Math.max(cav.chamberLong, cav.chamberWide) + 8, sea)
    }
    for (const b of [...(cav.branches ?? []), ...(cav.subBranches ?? [])]) {
      for (let u = 0; u <= b.length; u += 8) {
        toWorld(cav, b.startS + b.dirS * u, b.startT + b.dirT * u, cw)
        obstacles.add(cw.x, cw.z, b.halfWidth + 6, sea)
      }
      toWorld(cav, b.startS + b.dirS * b.length, b.startT + b.dirT * b.length, cw)
      obstacles.add(cw.x, cw.z, b.pocketRadius + 6, sea)
    }
    for (const lp of cav.loops ?? []) {
      for (let i = 0; i + 1 < lp.points.length; i++) {
        const a = lp.points[i], b = lp.points[i + 1]
        const steps = Math.max(1, Math.ceil(Math.hypot(b.s - a.s, b.t - a.t) / 8))
        for (let st = 0; st <= steps; st++) {
          toWorld(cav, a.s + (b.s - a.s) * (st / steps), a.t + (b.t - a.t) * (st / steps), cw)
          obstacles.add(cw.x, cw.z, lp.halfWidth + 6, sea)
        }
      }
    }
    for (const ch of cav.chambers ?? []) {
      toWorld(cav, ch.s, ch.t, cw)
      obstacles.add(cw.x, cw.z, Math.max(ch.radiusLong, ch.radiusWide) + 6, sea)
    }
    if (!isSeaCavern(cav)) continue
    const out = 24 + cav.tunnelHalf
    sites.push({ x: cav.x - cav.dirX * out, z: cav.z - cav.dirZ * out, y: cav.y + cav.tunnelHeight, kind: 'cave' })
  }

  const oceanDepthAt = (x: number, z: number): number => {
    // Dry ground first: it answers for most of a world, and costs far less than asking every lake and river.
    const d = sea - Math.max(sampler.heightAt(x, z), obstacles.at(x, z))
    return d > 0 && Number.isFinite(d) && !isInlandWaterAt(data, x, z, sea) ? d : 0
  }
  return { seed: data.seed, size, sea, oceanDepthAt, sites }
}

/** The planner's options from the registry. */
export function whaleSharkOptions(): WhaleSharkPlanOptions {
  return {
    families: whaleSharksOn.value ? whaleSharkFamilies.value : 0,
    cycle: whaleSharkCycle.value * 60,
    cruise: whaleSharkCruise.value,
    minDepth: whaleSharkMinDepth.value,
    adultLength: whaleSharkAdultLength.value,
    breaches: whaleSharkBreaches.value,
  }
}

/** Every family of a world, planned and checked against its water. */
export function planWorldWhaleSharks(data: TerrainData, s: WhaleSharkSea, o: WhaleSharkPlanOptions = DEFAULT_PLAN_OPTIONS): WhaleSharkPlan {
  return drain(planWorldWhaleSharkSteps(data, s, o))
}

/** Cached plans per TerrainData so mountWhaleSharks and Tropic sea meet links share one plan (#1259). */
const worldPlanCache = new WeakMap<TerrainData, Map<string, WhaleSharkPlan>>()
// A slow frame can leave the route unfinished when the reef asks for it. Both callers
// advance the same iterator and either can finish it, including a covered entry.
const planning = new WeakMap<TerrainData, { key: string; steps: Generator<SliceStep, WhaleSharkPlan> }>()
const planKey = (data: TerrainData, s: WhaleSharkSea, o: WhaleSharkPlanOptions) =>
  `${s.sea}|${tropicWhaleLength.value}|${o.families}|${o.cycle}|${o.cruise}|${o.minDepth}|${o.adultLength}|${o.breaches}|${data.settings.look}|${data.settings.dry}`
function keepPlan(data: TerrainData, key: string, plan: WhaleSharkPlan): void {
  let byKey = worldPlanCache.get(data)
  if (!byKey) worldPlanCache.set(data, byKey = new Map())
  byKey.set(key, plan)
}

/** The first question of the plan below: may whale sharks swim on this world at all? Cheap: its settings, not its sea bed. */
export const whaleSharksLive = (data: TerrainData, s: WhaleSharkSea): boolean => s.seaKind === 1 && !s.frozen && data.settings.dry <= 0 && hasMarineEcosystem(data)
  && isFeaturePermitted(resolveBiomeContext({ settings: data.settings, layout: data.layout, sea: s.sea, seaKind: s.seaKind, seaFrozen: s.frozen }), 'fauna:whale-sharks')

/** The local swimmers and the migrating families consult the same settled chart. */
export function* planWorldWhaleSharkSteps(data: TerrainData, s: WhaleSharkSea, o: WhaleSharkPlanOptions): Generator<SliceStep, WhaleSharkPlan> {
  data = unbuilt(data)
  if (!whaleSharksLive(data, s)) {
    const empty = emptyPlan({ seed: data.seed, size: data.size, sea: s.sea }, o)
    yield* chartPassages(data, empty)
    return empty
  }
  const cacheKey = planKey(data, s, o)
  let work = planning.get(data)
  for (;;) {
    const hit = worldPlanCache.get(data)?.get(cacheKey)
    if (hit) { yield* chartPassages(data, hit); return hit }
    if (!work || work.key !== cacheKey) {
      work = { key: cacheKey, steps: makePlan(data, s, o, tropicWhaleLength.value) }
      planning.set(data, work)
    }
    let step: IteratorResult<SliceStep, WhaleSharkPlan>
    try { step = work.steps.next() } catch (error) {
      if (planning.get(data) === work) planning.delete(data)
      throw error
    }
    if (step.done) {
      if (planning.get(data) === work) planning.delete(data)
      keepPlan(data, cacheKey, step.value)
      return step.value
    }
    yield step.value
  }
}

function* makePlan(data: TerrainData, s: WhaleSharkSea, o: WhaleSharkPlanOptions, length: number): Generator<SliceStep, WhaleSharkPlan> {
  const world = yield* whaleSharkWorldSteps(data, s)
  const site = Math.round(data.settings.look) === RECIPE_IDS.indexOf('archipelago')
    ? yield* findWhaleSiteSteps(data, world, length) : null
  const reserve = site ? { x: site.x, z: site.z, radius: WHALE_RADIUS * site.scale } : undefined
  const plan = yield* planWhaleSharkSteps(world, o, reserve)
  plan.watch = reserve
  yield* vetPlanSteps(plan)
  yield* chartPassages(data, plan)
  return plan
}

/**
 * The plan of a world somebody has shaped since `plan` was made on `from` (#542): `plan` itself while no
 * shore or sea bed moved, or while the families would swim the same routes.
 */
export function* replanWhaleSharksSteps(plan: WhaleSharkPlan, from: TerrainData, data: TerrainData, s: WhaleSharkSea, o: WhaleSharkPlanOptions): Generator<SliceStep, WhaleSharkPlan> {
  const moved = yield* changedGroundSteps(from, data)
  yield
  if (moved && !movedShore(moved, data, s.sea + 1)) {
    yield* chartPassages(data, plan)
    if (plan.families.length) keepPlan(unbuilt(data), planKey(data, s, o), plan)
    return plan
  }
  yield
  const next = yield* planWorldWhaleSharkSteps(data, s, o)
  return sameValue(plan, next) ? plan : next
}
