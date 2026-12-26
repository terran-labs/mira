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
 * Like the plan itself this uses integer hashing and + - * / sqrt only, on the seed and the
 * generated ground. Nothing a player's graphics settings change is read.
 */
import { wrapCoord, wrapDelta } from '../../../../shared/wrap'
import { planCreatureSteps, type CreatureGroup, type CreatureWorld, type GroupSpec } from '../plan'
import { plantClearance, type WorldPlant } from '../plantClearance'
import { drain, type SliceStep } from '../../../core/sliced'
import { nearCavern } from '../../terrain/caves/cavernLayout'
import { SEA_LEVEL, type TerrainData } from '../../terrain/generate'
import { glacialFieldPhases, sampleGlacialField } from '../../terrain/glacialFields'
import { hash2, subSeed } from '../../terrain/noise'
import { ROAD_FLAT_HALF } from '../../terrain/roadConstants'
import type { HeightSampler } from '../../terrain/sampler'
import { leadsNear, nearestLead, RAGGED_AMP, type LeadPlan, type LeadPoint } from '../../terrain/seaLeads'
import { BEAR_HOME_RADIUS } from './bearFamily'
import { yetiMeadowSteps } from './yetiVista'

/** Metres between the flood's nodes: wide enough to be quick, narrow enough to find a pass. */
const FLOOD_STEP = 8
/** The steepest a vehicle is asked to climb to reach a home, rise over run. */
export const DRIVE_SLOPE = .5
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

/** What can be driven to from the pad: a node per FLOOD_STEP metres, 1 where a vehicle can get. */
export interface Reach { n: number; step: number; half: number; open: Uint8Array }

/** The ground a vehicle or a bear meets: the land, or the top of the frozen sea, whichever is higher. */
export const iceOrLand = (h: number) => h > SEA_LEVEL ? h : SEA_LEVEL

export function drivableReach(data: TerrainData, sampler: HeightSampler): Reach {
  return drain(drivableReachSteps(data, sampler))
}

function* drivableReachSteps(data: TerrainData, sampler: HeightSampler): Generator<SliceStep, Reach> {
  const half = data.size / 2, n = Math.max(8, Math.floor(data.size / FLOOD_STEP)), step = data.size / n
  const height = new Float32Array(n * n)
  for (let j = 0; j < n; j++) {
    if (j && j % 16 === 0) yield
    for (let i = 0; i < n; i++) height[j * n + i] = iceOrLand(sampler.heightAt(-half + (i + .5) * step, -half + (j + .5) * step))
  }
  const open = new Uint8Array(n * n)
  const start = data.layout.spawns[0] ?? { x: 0, z: 0 }
  const at = (x: number, z: number) => {
    const i = Math.min(n - 1, Math.max(0, Math.floor((wrapCoord(x, data.size) + half) / step)))
    const j = Math.min(n - 1, Math.max(0, Math.floor((wrapCoord(z, data.size) + half) / step)))
    return j * n + i
  }
  const queue = new Int32Array(n * n)
  let head = 0, tail = 0
  queue[tail++] = at(start.x, start.z)
  open[queue[0]] = 1
  const most = DRIVE_SLOPE * step
  while (head < tail) {
    if (head % 4096 === 0) yield
    const k = queue[head++], i = k % n, j = (k - i) / n
    // The world wraps, so a node on one edge neighbours the one on the other.
    for (let d = 0; d < 4; d++) {
      const ni = (i + (d === 0 ? 1 : d === 1 ? n - 1 : 0)) % n, nj = (j + (d === 2 ? 1 : d === 3 ? n - 1 : 0)) % n
      const m = nj * n + ni
      if (open[m] || Math.abs(height[m] - height[k]) > most) continue
      open[m] = 1
      queue[tail++] = m
    }
  }
  return { n, step, half, open }
}

export function reachable(reach: Reach, size: number, x: number, z: number): boolean {
  const i = Math.min(reach.n - 1, Math.max(0, Math.floor((wrapCoord(x, size) + reach.half) / reach.step)))
  const j = Math.min(reach.n - 1, Math.max(0, Math.floor((wrapCoord(z, size) + reach.half) / reach.step)))
  return reach.open[j * reach.n + i] === 1
}

/** Eight ways round a point. */
const ROUND = [[1, 0], [.7, .7], [0, 1], [-.7, .7], [-1, 0], [-.7, -.7], [0, -1], [.7, -.7]] as const

const nearest: LeadPoint = { x: 0, z: 0, hx: 1, hz: 0, edge: 0, open: 0 }

interface Site { x: number; z: number; score: number; order: number; kind: ResidentHome['kind'] }

/** Everything built or hollow, as discs nobody lives on or walks through. */
function builtDiscs(data: TerrainData): { x: number; z: number; r: number }[] {
  return [
    ...(data.caves ?? []).map(c => ({ x: c.x, z: c.z, r: c.clearRadius + 4 })),
    ...(data.arches ?? []).map(a => ({ x: a.x, z: a.z, r: a.halfSpan + 2 * a.pierRadius })),
    ...(data.architectures ?? []).map(a => ({ x: a.x, z: a.z, r: a.radius * a.scale + 10 })),
    ...(data.spaceBases ?? []).map(b => ({ x: b.x, z: b.z, r: Math.max(b.footprintRadius, b.gradeRadius ?? 0) + 8 })),
    ...(data.inlandLakes ?? []).map(l => ({ x: l.x, z: l.z, r: l.radius + 4 })),
    ...(data.monument ? [{ x: data.monument.x, z: data.monument.z, r: data.monument.radius + 6 }] : []),
  ]
}

export interface ResidentSurvey {
  reach: Reach
  /** Every shore a bear group was planned at, taken or not: the places where a lead could change the answer. */
  shores: { x: number; z: number }[]
  trunks?: ReturnType<typeof plantClearance>
  flora?: ReturnType<typeof plantClearance>
  /** The world a group plans on at a home: `ice` lets it walk out onto the frozen sea, round the open leads near `home`. */
  worldAt(ice: boolean, home?: { x: number; z: number }): CreatureWorld
  /** Whether a disc is clear of roads, the pad and everything built. */
  free(x: number, z: number, r: number): boolean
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
  leads?: LeadPlan | null): Generator<SliceStep, ResidentSurvey> {
  const { size } = data, half = size / 2
  const reach = yield* drivableReachSteps(data, sampler)
  yield
  const built = builtDiscs(data)
  const pads = data.layout.spawns
  const road = (x: number, z: number) => {
    const i = Math.min(data.resolution - 1, Math.max(0, Math.round((wrapCoord(x, size) + half) / data.cell)))
    const j = Math.min(data.resolution - 1, Math.max(0, Math.round((wrapCoord(z, size) + half) / data.cell)))
    return data.roadDist[j * data.resolution + i]
  }
  const apart = (ax: number, az: number, bx: number, bz: number) => {
    const dx = wrapDelta(ax, bx, size), dz = wrapDelta(az, bz, size)
    return Math.sqrt(dx * dx + dz * dz)
  }
  const free = (x: number, z: number, r: number) => {
    if (road(x, z) < ROAD_FLAT_HALF + 2 + r) return false
    for (const p of pads) if (apart(x, z, p.x, p.z) < 40 + r) return false
    for (const b of built) if (apart(x, z, b.x, b.z) < b.r + r) return false
    // A cavern's floor is walkable ground with a roof over it: the family lives at its mouth, not in it.
    if (nearCavern(data, x, z, 2 + r)) return false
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
  const flora = plants && plantClearance(size, plants, 'reach')
  return { reach, shores: [], worldAt, free, road, apart, trunks, flora }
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
  const clearPath: NonNullable<CreatureWorld['clearPath']> = (path, body) => {
    for (let i = 1; i < path.n; i++) {
      if (!trees.leg(path.x[i-1], path.z[i-1], path.x[i], path.z[i], body)) return false
    }
    return true
  }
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
function* settle(survey: ResidentSurvey, sites: Site[], ice: boolean, specAt: (x: number, z: number) => GroupSpec,
  ok: (site: Site) => boolean): Generator<SliceStep, ResidentHome | undefined> {
  sites.sort((a, b) => b.score - a.score || a.order - b.order)
  let tries = 0
  for (const site of sites) {
    if (tries >= TRIES) break
    if (!ok(site)) continue
    tries++
    if (ice) survey.shores.push({ x: site.x, z: site.z })
    const spec = specAt(site.x, site.z)
    const group = yield* roundAt(survey, ice, spec)
    // A group that found no round stands where it is for ever: that is not a home.
    if (group.stops.length < 3 || group.members.length !== spec.members.length || !group.members[0].legs.length) continue
    return { x: site.x, z: site.z, kind: site.kind, group, spec }
  }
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
  const { size } = data, half = size / 2, seed = subSeed(data.seed, 0x1012)
  const land = (x: number, z: number) => sampler.heightAt(x, z)
  const phases = glacialFieldPhases(data.seed)
  const pad = data.layout.spawns[0] ?? { x: 0, z: 0 }
  const luck = (k: number, stream: number) => hash2(k, stream, seed) / 4294967296
  const sites: Site[] = []
  const meadow = yield* yetiMeadowSteps(data, land, survey.road, pad, seed, survey.flora ?? survey.trunks, survey.free)
  for (const m of meadow) sites.push({ x: m.x, z: m.z, kind: m.kind, order: sites.length, score: 20 + m.score })
  if (!meadow.length) {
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
  }
  yield
  return yield* settle(survey, sites, false, specAt, site =>
    reachable(survey.reach, size, site.x, site.z) && survey.apart(site.x, site.z, pad.x, pad.z) > RESIDENT_PAD_CLEAR && survey.free(site.x, site.z, 6))
}

/**
 * The bears' ranges, in the order of `specs`: gentle shore where the land meets the sea ice, away
 * from the Yeti and from one another. A world with no such shore has no bears.
 */
export function* bearHomeSteps(data: TerrainData, sampler: HeightSampler, survey: ResidentSurvey, yeti: { x: number; z: number } | undefined,
  specs: readonly ((x: number, z: number) => GroupSpec)[]): Generator<SliceStep, (ResidentHome | undefined)[]> {
  const { size } = data, half = size / 2, seed = subSeed(data.seed, 0x1013)
  const land = (x: number, z: number) => sampler.heightAt(x, z)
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
    homes.push(yield* settle(survey, sites.slice(), true, specAt, site =>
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
