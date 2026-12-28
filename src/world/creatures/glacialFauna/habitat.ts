/**
 * Where Glacial's residents live (#1012): the Yeti family's home and the polar bears' two ranges,
 * chosen from the generated ground.
 *
 * Two promises are kept here, both the coordinator's reading of the owner's brief: nobody is placed
 * on a slope they could not stand on, and nobody is placed where no player can get to.
 *
 * - Standing: a home is only kept when the shared planner (`creatures/plan.ts`) finds a whole round
 *   for the group on ground under its slope limit. Every stop and every step of every path is then
 *   on walkable ground by construction.
 * - Reaching: one coarse flood over the height grid from the arrival pad, across ground a vehicle
 *   can climb and across the frozen sea, marks what can be driven to. A home off that is not a home.
 *
 * The Yeti like shelter: the mouth of a cavern cut into a hillside first (the ice cave), then a
 * snow bowl, a hollow lower than the ground round it. The bears live where gentle shore meets the
 * sea ice, so their range is half beach and half ice.
 *
 * A home is chosen on the world as it was made (#542, `madeGround.ts`) and its round is planned on the
 * ground as it stands. Chosen on the ground as it stands, a road drawn past an empty cave made that cave
 * the better home, and the whole camp moved a kilometre to it. Now only a stroke that spoils a home
 * moves anybody.
 *
 * Like the plan itself this uses integer hashing and + - * / sqrt only, on the seed and the
 * generated ground. Nothing a player's graphics settings change is read.
 */
import { wrapCoord, wrapDelta } from '../../../../shared/wrap'
import { planCreatureSteps, type CreatureGroup, type CreatureWorld, type GroupSpec } from '../plan'
import { plantClearance, type WorldPlant } from '../plantClearance'
import { offRound } from '../../yetiCamp/life/site'
import { nearOneCavern } from '../../terrain/caves/cavernLayout'
import { planReachBoxes } from '../../terrain/caves/cavernShape'
import { drain, type SliceStep } from '../../../core/sliced'
import { riverEdgeDistance } from '../../terrain/forest'
import { SEA_LEVEL, type TerrainData } from '../../terrain/generate'
import { NotingSampler, type GroundTiles } from '../../terrain/groundTiles'
import { laidOnceSteps, madeWorld } from '../../terrain/madeGround'
import { glacialFieldPhases, sampleGlacialField } from '../../terrain/glacialFields'
import { hash2, subSeed } from '../../terrain/noise'
import { ROAD_FLAT_HALF } from '../../terrain/roadConstants'
import type { HeightSampler } from '../../terrain/sampler'
import { leadsNear, nearestLead, RAGGED_AMP, type LeadPlan, type LeadPoint } from '../../terrain/seaLeads'
import { BEAR_HOME_RADIUS } from './bearFamily'

import { drivableReachSteps, iceOrLand, reachable, type Reach } from './yetiVista'
export { DRIVE_SLOPE, drivableReach, iceOrLand, reachable, type Reach } from './yetiVista'

/** Homes keep this far from the arrival pad, metres: nobody materialises into a family. */
export const RESIDENT_PAD_CLEAR = 150
/** The bears keep this far from the Yeti, and from each other, metres. */
export const BEAR_FROM_YETI = 250, BEAR_APART = 300
/** How many homes are tried, best first, before a group goes without. Each try is one planning. */
const TRIES = 5
/** The bears keep this much solid ice between them and an open lead's edge, besides a cell of the terrain's grid, metres. */
const LEAD_ROOM = 1
/** A lead further than this from a home, metres, cannot change a bear's round: past the range it is planned in and the ragged edge's reach. */
const LEAD_MATTERS = BEAR_HOME_RADIUS + 20

type Clear = (x: number, z: number, radius: number) => boolean
export interface ResidentHome { x: number; z: number; kind: 'cave' | 'bowl' | 'open' | 'shore'; group: CreatureGroup; spec: GroupSpec }

/** Eight ways round a point. */
const ROUND = [[1, 0], [.7, .7], [0, 1], [-.7, .7], [-1, 0], [-.7, -.7], [0, -1], [.7, -.7]] as const

const nearest: LeadPoint = { x: 0, z: 0, hx: 1, hz: 0, edge: 0, open: 0 }

interface Site { x: number; z: number; score: number; order: number; kind: ResidentHome['kind'] }

/** Everything built, hollow or poured, as discs nobody lives on or walks through. */
function builtDiscs(data: TerrainData): { x: number; z: number; r: number }[] {
  return [
    ...(data.caves ?? []).map(c => ({ x: c.x, z: c.z, r: c.clearRadius + 4 })),
    ...(data.arches ?? []).map(a => ({ x: a.x, z: a.z, r: a.halfSpan + 2 * a.pierRadius })),
    ...(data.architectures ?? []).map(a => ({ x: a.x, z: a.z, r: a.radius * a.scale + 10 })),
    ...(data.spaceBases ?? []).map(b => ({ x: b.x, z: b.z, r: Math.max(b.footprintRadius, b.gradeRadius ?? 0) + 8 })),
    ...(data.inlandLakes ?? []).map(l => ({ x: l.x, z: l.z, r: l.radius + 4 })),
    // A pond somebody poured (#542).
    ...data.lava.pools.filter(p => p.player).map(p => ({ x: p.x, z: p.z, r: p.radius + 4 })),
    ...(data.monument ? [{ x: data.monument.x, z: data.monument.z, r: data.monument.radius + 6 }] : []),
  ]
}

/** A round as it was found: the group before a camp or a clock changed anything of it, the ground it asked about, and the leads of that time. */
interface FoundRound { group: CreatureGroup; asked: GroundTiles; leads: LeadPlan | null | undefined }
export type FoundRounds = ReadonlyMap<string, FoundRound>
/** What an earlier plan found, and whether ground it asked about is as it was then, with all that stands on it. */
export interface EarlierRounds { rounds: FoundRounds; untouched(asked: GroundTiles): boolean }

export interface ResidentSurvey {
  reach: Reach
  /** Every round this plan tried, for the next one (`EarlierRounds`). */
  rounds: FoundRounds
  /** What `find` comes to for this group at this home, or came to before, where nothing it hangs on has changed. */
  round(who: string, home: { x: number; z: number }, ice: boolean, find: () => Generator<SliceStep, CreatureGroup>): Generator<SliceStep, CreatureGroup>
  /** Every shore a bear group was planned at, taken or not: the places where a lead could change the answer. */
  shores: { x: number; z: number }[]
  trunks?: ReturnType<typeof plantClearance>
  /** The world a group plans on at a home: `ice` lets it walk out onto the frozen sea, round the open leads near `home`. */
  worldAt(ice: boolean, home?: { x: number; z: number }): CreatureWorld
  /** Whether a disc is clear of roads, the pad and everything built. */
  free(x: number, z: number, r: number): boolean
  /** Metres to the nearest road the world was made with. */
  road(x: number, z: number): number
  apart(ax: number, az: number, bx: number, bz: number): number
}

/**
 * `leads` are the open cracks and pools of the frozen sea (#892). Only the bears go out on the ice, so only they ask: the camp,
 * the Yeti and the plants live on land, and a lead keeps 40 m from that (terrain/seaLeads.ts).
 */
export function surveyResidents(...args: Parameters<typeof surveyResidentSteps>): ResidentSurvey {
  return drain(surveyResidentSteps(...args))
}

export function* surveyResidentSteps(data: TerrainData, sampler: HeightSampler, clear?: Clear, plants?: readonly WorldPlant[],
  leads?: LeadPlan | null, earlier?: EarlierRounds): Generator<SliceStep, ResidentSurvey> {
  const { size } = data, half = size / 2
  const made = data.made ?? data
  const reach = yield* laidOnceSteps(sampler, 'glacial-reach', () => drivableReachSteps(made, madeWorld(sampler)))
  yield
  const built = builtDiscs(data)
  // The Yetis live beside the largest cave, inside the circle round all of it, so every cell of their ground asked how far each branch is.
  const hollows = (data.caverns ?? []).map(c => ({ c, boxes: [] as number[][] }))
  const pads = data.layout.spawns
  const drawn = data.lava.rivers.filter(r => r.player), rivers = { ...data, lava: { ...data.lava, rivers: drawn } }
  const roadIn = (world: TerrainData, x: number, z: number) => {
    const i = Math.min(data.resolution - 1, Math.max(0, Math.round((wrapCoord(x, size) + half) / data.cell)))
    const j = Math.min(data.resolution - 1, Math.max(0, Math.round((wrapCoord(z, size) + half) / data.cell)))
    return world.roadDist[j * data.resolution + i]
  }
  const road = (x: number, z: number) => roadIn(made, x, z)
  const apart = (ax: number, az: number, bx: number, bz: number) => {
    const dx = wrapDelta(ax, bx, size), dz = wrapDelta(az, bz, size)
    return Math.sqrt(dx * dx + dz * dz)
  }
  const free = (x: number, z: number, r: number) => {
    sampler.note(x, z) // a road or a pond on it answers before its height is asked
    if (roadIn(data, x, z) < ROAD_FLAT_HALF + 2 + r) return false
    for (const p of pads) if (apart(x, z, p.x, p.z) < 40 + r) return false
    for (const b of built) if (apart(x, z, b.x, b.z) < b.r + r) return false
    if (drawn.length && riverEdgeDistance(rivers, wrapCoord(x, size), wrapCoord(z, size), 2 + r) < 2 + r) return false
    // A cavern's floor is walkable ground with a roof over it: the family lives at its mouth, not in it.
    const metres = Math.ceil(2 + r)
    for (const { c, boxes } of hollows) if (nearOneCavern(data, c, x, z, 2 + r, undefined, boxes[metres] ??= planReachBoxes(c, metres))) return false
    return clear?.(x, z, r) ?? true
  }
  const land = (x: number, z: number) => sampler.heightAt(x, z)
  const worldAt = (ice: boolean, home?: { x: number; z: number }): CreatureWorld => {
    const near = ice && home ? leadsNear(leads, home.x, home.z, LEAD_MATTERS) : null
    const room = near ? data.cell + LEAD_ROOM + RAGGED_AMP * near.ragged : 0
    return {
      seed: data.seed,
      ground: ice ? (x, z) => iceOrLand(land(x, z)) : land,
      // On land the frozen shore is where the walk ends. On the ice there is no water to keep off but an open lead's.
      water: ice ? Number.NEGATIVE_INFINITY : SEA_LEVEL + .4,
      clear: near ? (x, z, r) => !nearestLead(near, x, z, r + room, nearest) && free(x, z, r) : free,
    }
  }
  const trunks = plants && plantClearance(size, plants.filter(p => p.trunkRadius > 0), 'trunkRadius')
  // Finding the rounds is four fifths of planning these families, and a stroke seldom reaches the ground of more than one of them.
  const rounds = new Map<string, FoundRound>(), notes = sampler instanceof NotingSampler ? sampler : undefined
  const round: ResidentSurvey['round'] = function* (who, { x, z }, ice, find) {
    const key = `${who} ${x} ${z}`, old = earlier?.rounds.get(key)
    if (old && earlier?.untouched(old.asked) && !(ice && leadsMoveBears([{ x, z }], old.leads, leads))) {
      notes?.recall(old.asked)
      rounds.set(key, { ...old, leads })
      const group = ownCopy(old.group)
      if (group.grid?.clearPath && trunks) group.grid.clearPath = pastTrunks(trunks)
      return group
    }
    if (!notes) return yield* find()
    const { made: group, asked } = yield* notes.during(find)
    if (asked) rounds.set(key, { group: ownCopy(group), asked, leads })
    return group
  }
  return { reach, shores: [], worldAt, free, road, apart, trunks, rounds, round }
}

/** The same round for somebody to change: a camp gives its walkers other legs, seats, stops and hours. A path itself is never written to. */
const ownCopy = (group: CreatureGroup): CreatureGroup => ({
  ...group, stops: [...group.stops], members: group.members.map(m => ({ ...m, legs: [...m.legs] })), grid: group.grid && { ...group.grid },
})

/** Whether a path keeps off every trunk. */
const pastTrunks = (trees: NonNullable<ResidentSurvey['trunks']>): NonNullable<CreatureWorld['clearPath']> => (path, body) => {
  for (let i = 1; i < path.n; i++) {
    if (!trees.leg(path.x[i-1], path.z[i-1], path.x[i], path.z[i], body)) return false
  }
  return true
}

/**
 * Whether bears planned with the leads `was` would be planned otherwise with the leads as they are `now`. Somebody who joins
 * plans with the leads of that moment, so the bears here have to be planned again whenever this says so, and need not be else.
 */
export function leadsMoveBears(shores: ResidentSurvey['shores'], was: LeadPlan | null | undefined, now: LeadPlan | null | undefined): boolean {
  return shores.some(({ x, z }) => {
    const a = leadsNear(was, x, z, LEAD_MATTERS), b = leadsNear(now, x, z, LEAD_MATTERS)
    return a && b ? a.count !== b.count || a.ragged !== b.ragged || a.caps.some((v, i) => v !== b.caps[i]) : a !== b
  })
}

/** A tree near a stop must not change a walk that already misses it.
 * Keep the segment test on the grid for the way to camp and later visits. */
function* roundAt(survey: ResidentSurvey, ice: boolean, spec: GroupSpec): Generator<SliceStep, CreatureGroup> {
  const world = survey.worldAt(ice, spec.home), trees = survey.trunks
  const [group] = (yield* planCreatureSteps(world, [spec])).groups
  if (!trees || !group.grid) return group
  const widest = Math.max(...spec.members.map(m => m.species.radius * m.scale))
  const { x, z, radius } = spec.home
  if (trees.circle(x, z, radius + widest + spec.cell)) return group
  const clearPath = pastTrunks(trees)
  for (const member of group.members) {
    const body = member.spec.species.radius * member.spec.scale
    for (const { path } of member.legs) {
      yield
      if (clearPath(path, body)) continue
      // Replan with trunks only if the original walk hits one.
      return (yield* planCreatureSteps({ ...world, clearPath,
        clear: (x, z, r) => survey.free(x, z, r) && trees.circle(x, z, r),
      }, [spec])).groups[0]
    }
  }
  group.grid.clearPath = clearPath
  return group
}

/** Best first, each planned in turn, until one holds a whole round for every member. */
function* settle(survey: ResidentSurvey, who: string, sites: Site[], ice: boolean, specAt: (x: number, z: number) => GroupSpec,
  ok: (site: Site) => boolean, fits?: (home: ResidentHome) => boolean): Generator<SliceStep, ResidentHome | undefined> {
  sites.sort((a, b) => b.score - a.score || a.order - b.order)
  let tries = 0, fallback: ResidentHome | undefined
  for (const site of sites) {
    if (tries >= TRIES) break
    if (!ok(site)) continue
    tries++
    if (ice) survey.shores.push({ x: site.x, z: site.z })
    const spec = specAt(site.x, site.z)
    const group = yield* survey.round(who, spec.home, ice, () => roundAt(survey, ice, spec))
    // A group that found no round stands where it is for ever: that is not a home.
    if (group.stops.length < 3 || group.members.length !== spec.members.length || !group.members[0].legs.length) continue
    const home = { x: site.x, z: site.z, kind: site.kind, group, spec }
    if (!fits || fits(home)) return home
    fallback ??= home
  }
  return fallback
}

/**
 * The Yeti family's home. A cavern mouth with a gentle apron beats a snow bowl, which beats open
 * ground; among equals, snow underfoot, room to stand, and a road near enough to be seen from.
 */
export function yetiHome(data: TerrainData, sampler: HeightSampler, survey: ResidentSurvey, specAt: (x: number, z: number) => GroupSpec): ResidentHome | undefined {
  return drain(yetiHomeSteps(data, sampler, survey, specAt))
}

/** `yetiHome`, one walk of one animal at a time (#866). */
export function* yetiHomeSteps(data: TerrainData, sampler: HeightSampler, survey: ResidentSurvey, specAt: (x: number, z: number) => GroupSpec): Generator<SliceStep, ResidentHome | undefined> {
  const { size } = data, half = size / 2, seed = subSeed(data.seed, 0x1012), made = madeWorld(sampler)
  const land = (x: number, z: number) => made.heightAt(x, z)
  const phases = glacialFieldPhases(data.seed)
  const pad = data.layout.spawns[0] ?? { x: 0, z: 0 }
  const luck = (k: number, stream: number) => hash2(k, stream, seed) / 4294967296
  const sites: Site[] = []
  /** How much of the ground round a point the family could stand on, 0 to 1, and how far below its surroundings it lies. */
  const lie = (x: number, z: number) => {
    const h = land(x, z)
    if (!(h > SEA_LEVEL + 3)) return { h, room: 0, hollow: 0 }
    let level = 0, ring = 0
    for (const [dx, dz] of ROUND) {
      for (const r of [8, 18, 30]) if (Math.abs(land(x + r * dx, z + r * dz) - h) < .28 * r) level++
      ring += land(x + 34 * dx, z + 34 * dz)
    }
    return { h, room: level / (3 * ROUND.length), hollow: ring / ROUND.length - h }
  }
  const add = (x: number, z: number, kind: Site['kind'], bonus: number, lay = lie(x, z)) => {
    const { h, room, hollow } = lay
    if (!(h > SEA_LEVEL + 3) || room < .55) return
    const snow = sampleGlacialField(x, z, size, phases)
    // Near enough to a road to be noticed from it, and a walk from the pad, not a journey.
    const seen = 1 - Math.min(1, Math.max(0, (survey.road(x, z) - 30) / 34))
    const walk = survey.apart(x, z, pad.x, pad.z)
    const near = 1 - Math.min(1, Math.abs(walk - 320) / 500)
    sites.push({ x, z, kind, order: sites.length, score: bonus + 1.2 * room + .6 * snow + .8 * seen + near + Math.min(1, Math.max(0, hollow / 8)) })
  }
  const caverns = data.caverns ?? []
  for (let k = 0; k < caverns.length; k++) {
    const c = caverns[k]
    if (c.yetiSanctuary) {
      // Anchor the Glacial Yeti civilization to the largest cave opening's welcome terrace (#1272).
      // Offer open snowfield centres 24..40 m off the terrace so the 10-Yeti family gets a roomy,
      // gentle daytime walking round while keeping the welcome terrace well inside YETI_HOME_RADIUS.
      const { terraceX, terraceZ, outX, outZ } = c.yetiSanctuary
      // The last six are for a yard whose middle is taken: the walls of its cut, or a road.
      for (const [i, [d, lateral]] of [[28, 0], [38, 0], [34, 10], [34, -10], [44, 0], [28, 10], [28, -10], [28, 24], [28, -24], [12, 20], [12, -20]].entries()) {
        add(wrapCoord(terraceX + d * outX + lateral * outZ, size),
          wrapCoord(terraceZ + d * outZ - lateral * outX, size), 'cave', 100 - 5 * i)
      }
    }
    // Out in front of the mouth, clear of its cut.
    const out = c.apron + 20
    add(wrapCoord(c.x - c.dirX * out, size), wrapCoord(c.z - c.dirZ * out, size), 'cave', 3 + .3 * luck(k, 1))
  }
  // Snow bowls and open benches off the height grid, one candidate per patch, so a big world costs no more.
  const patch = 48, cells = Math.floor(size / patch)
  for (let j = 0; j < cells; j++) for (let i = 0; i < cells; i++) {
    if ((j * cells + i) % 128 === 0) yield
    const x = -half + (i + .2 + .6 * luck(j * cells + i, 2)) * patch, z = -half + (j + .2 + .6 * luck(j * cells + i, 3)) * patch
    const lay = lie(x, z), { h, room, hollow } = lay
    if (!(h > SEA_LEVEL + 3) || room < .7) continue
    add(x, z, hollow > 2.5 ? 'bowl' : 'open', hollow > 2.5 ? 1.6 : 0, lay)
  }
  const a = caverns.find(c => c.yetiSanctuary)?.yetiSanctuary
  // Try another walk before moving the family fire out of its protected clearing.
  yield
  return yield* settle(survey, 'yeti', sites, false, specAt, site =>
    reachable(survey.reach, size, site.x, site.z) && survey.apart(site.x, site.z, pad.x, pad.z) > RESIDENT_PAD_CLEAR && survey.free(site.x, site.z, 6),
    a ? home => survey.apart(home.x, home.z, a.terraceX, a.terraceZ) <= home.spec.home.radius - 10 &&
      offRound(home, a.terraceX, a.terraceZ, a.outX, a.outZ) : undefined)
}

/**
 * The bears' ranges, in the order of `specs`: gentle shore where the land meets the sea ice, away
 * from the Yeti and from one another. A world with no such shore has no bears.
 */
export function* bearHomeSteps(data: TerrainData, sampler: HeightSampler, survey: ResidentSurvey, yeti: { x: number; z: number } | undefined,
  specs: readonly ((x: number, z: number) => GroupSpec)[]): Generator<SliceStep, (ResidentHome | undefined)[]> {
  const { size } = data, half = size / 2, seed = subSeed(data.seed, 0x1013), made = madeWorld(sampler)
  const land = (x: number, z: number) => made.heightAt(x, z)
  const pad = data.layout.spawns[0] ?? { x: 0, z: 0 }
  const luck = (k: number, stream: number) => hash2(k, stream, seed) / 4294967296
  const sites: Site[] = []
  const patch = 40, cells = Math.floor(size / patch)
  for (let j = 0; j < cells; j++) for (let i = 0; i < cells; i++) {
    if ((j * cells + i) % 256 === 0) yield
    const x = -half + (i + .2 + .6 * luck(j * cells + i, 2)) * patch, z = -half + (j + .2 + .6 * luck(j * cells + i, 3)) * patch
    const h = land(x, z)
    // On the beach, a step above the ice.
    if (!(h > SEA_LEVEL + .2 && h < SEA_LEVEL + 5)) continue
    let ice = 0, beach = 0
    for (const [dx, dz] of ROUND) for (const r of [14, 28]) {
      const y = land(x + r * dx, z + r * dz)
      if (y < SEA_LEVEL - .4) ice++
      else if (Math.abs(y - h) < .25 * r) beach++
    }
    // Some of each: ice to fish from, land to come home to.
    if (ice < 4 || beach < 4) continue
    const seen = 1 - Math.min(1, Math.max(0, (survey.road(x, z) - 30) / 34))
    sites.push({ x, z, kind: 'shore', order: sites.length, score: Math.min(ice, beach) / 8 + .6 * seen + .4 * luck(j * cells + i, 4) })
  }
  const homes: (ResidentHome | undefined)[] = []
  for (const specAt of specs) {
    yield
    homes.push(yield* settle(survey, `bears ${homes.length}`, sites.slice(), true, specAt, site =>
      reachable(survey.reach, size, site.x, site.z)
      && survey.apart(site.x, site.z, pad.x, pad.z) > RESIDENT_PAD_CLEAR
      && (!yeti || survey.apart(site.x, site.z, yeti.x, yeti.z) > BEAR_FROM_YETI)
      && homes.every(other => !other || survey.apart(site.x, site.z, other.x, other.z) > BEAR_APART)
      && survey.free(site.x, site.z, 4)))
  }
  return homes
}

/**
 * Where a bear group fishes: the place on its round furthest out on the sea ice, and a hole a body
 * length ahead of where the leader stands there. Nothing when its round never leaves the land.
 */
export function fishingHole(sampler: HeightSampler, group: CreatureGroup): { stop: number; x: number; z: number } | undefined {
  let best = -1, deepest = -.6
  for (let s = 0; s < group.stops.length; s++) {
    const depth = sampler.heightAt(group.stops[s].x, group.stops[s].z) - SEA_LEVEL
    if (depth < deepest) { deepest = depth; best = s }
  }
  if (best < 0) return
  // The leader arrives at stop `best` on the leg before it, facing the way it walked.
  const legs = group.members[0].legs, leg = legs[(best + legs.length - 1) % legs.length], e = leg.path.n - 1
  return { stop: best, x: leg.path.x[e] + 1.5 * leg.path.hx[e], z: leg.path.z[e] + 1.5 * leg.path.hz[e] }
}
