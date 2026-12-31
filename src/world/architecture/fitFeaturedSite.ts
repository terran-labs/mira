import { fireRegionAt } from '../terrain/fireRegions'
import { buildArrivalCourtPlan, type CourtPart } from './arrivalCourt'
import { fitHarbourSite } from './harbourSite'
import { generateWorldSpaceBase } from './archetypes'
import { fitSpaceBaseDistrict, layDistrict } from './districtLayout'
import type { FeaturedDesign } from './featuredBase'
import type { SpaceBasePlan } from './grammar'
import { districtFootprintClear, givesLanding, inSquares, planDistrictSite, standingParts, type Opens } from './siteFootprint'
import { planShoreLanding } from './shoreLanding'
import { applySiteGrade, gradeAt, groundFeatures, planSiteGrade, type SiteGrade } from './siteGrading'
import { isRoadFord } from '../../bots/nav/fords'
import { opensOnCountry } from '../terrain/arrivalView'
import type { TerrainData } from '../terrain/generate'
import { lavaSurfaceAt } from '../terrain/lava'
import { PAD_DECK_RADIUS } from '../terrain/roadConstants'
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
/** How many of the most level shelves are scored for sight. The rest follow them, unscored. */
const SIGHT_SHELVES = 320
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

/**
 * The ground wheels can reach from the original pad and come back from, by the bots' route map's own lattice and
 * rules (src/bots/nav/grid.ts): cells two samples wide, climbing 0.45 at most, standing on 0.675 at most, 0.5 m over
 * liquid except at a marked ford. That pad always has a way to the mountain. A base picked for its shelf alone stood
 * on another isle or a high ledge in a third of worlds, and nobody could drive away from it (#1119).
 * With `only`, the search heads for that place and ends as soon as it is met: the answer holds for that place alone.
 */
export function groundFromPad(data: TerrainData, sea: number, only?: { x: number; z: number }) {
  const { size, cell, resolution: n, heights, lava, layout, roads } = data, sampler = new HeightSampler(data)
  const across = (v: number) => 2 * Math.floor((v + size / 2) / (2 * cell)) + 1
  const node = (x: number, z: number) => {
    const i = across(x), j = across(z)
    return i < 1 || j < 1 || i > n - 2 || j > n - 2 ? 0 : j * n + i
  }
  // Roads are only ever laid through shallow water, never lava.
  const ground = {
    heightAt: (x: number, z: number) => sampler.heightAt(x, z), liquidKindAt: () => 'water' as const,
    liquidHeightAt: (x: number, z: number) => lavaSurfaceAt(lava, x, z, sea), roadPaths: () => roads,
  }
  const climb = 0.45 * cell, steepest = (0.675 * 2 * cell) ** 2
  const footing = new Uint8Array(n * n)
  const stands = (k: number): boolean => {
    if (!footing[k]) {
      const x = (k % n) * cell - size / 2, z = Math.floor(k / n) * cell - size / 2
      footing[k] = (heights[k + 1] - heights[k - 1]) ** 2 + (heights[k + n] - heights[k - n]) ** 2 <= steepest
        && (heights[k] >= ground.liquidHeightAt(x, z) + 0.5 || isRoadFord(ground, x, z)) ? 1 : 2
    }
    return footing[k] === 1
  }
  const passes = (k: number, dx: number, dz: number) => {
    const to = k + dz * n + dx
    if (!stands(to)) return false
    if (!dx || !dz) return Math.abs(heights[to] - heights[k]) <= climb
    // A cell's two triangles meet on the diagonal between its other corners, or lie along this one.
    const middle = dx === dz ? (heights[k + dx] + heights[k + dz * n]) / 2 : (heights[k] + heights[to]) / 2
    return Math.max(Math.abs(middle - heights[k]), Math.abs(heights[to] - middle)) <= climb * Math.SQRT1_2
  }
  const met = new Uint8Array(n * n), start = node(layout.spawns[0].x, layout.spawns[0].z), next = [start]
  met[start] = 1
  const goal = only && node(only.x, only.z)
  for (let k = next.pop(); k !== undefined && (goal === undefined || !met[goal]); k = next.pop()) {
    const i = k % n, j = (k - i) / n
    // The neighbour put down last is taken up first, so the one toward the goal goes last. The order never changes what is met.
    const east = goal !== undefined && goal % n < i ? -1 : 1, south = goal !== undefined && goal < k ? -1 : 1
    for (let v = -1; v <= 1; v++) for (let u = -1; u <= 1; u++) {
      const dx = u * east, dz = v * south
      const to = k + 2 * (dz * n + dx)
      if (i + 2 * dx < 1 || i + 2 * dx > n - 2 || j + 2 * dz < 1 || j + 2 * dz > n - 2 || met[to]) continue
      if (!passes(k, dx, dz) || !passes(k + dz * n + dx, dx, dz)) continue
      met[to] = 1
      next.push(to)
    }
  }
  return (x: number, z: number) => met[node(x, z)] === 1
}

/**
 * A score to the millimetre. Browsers may differ in the last digit of a cosine, and two places that tie must
 * sort alike for everybody in a room, or they would see its base in different places.
 */
const toMillimetre = (score: number) => Math.round(score * 1000) / 1000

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
      // On Fire prefer a ridge facing a reachable crossing. A level
      // coastal table would otherwise beat almost every inland site.
      if (sampler.data.fireRegions) {
        const { ridge } = fireRegionAt(sampler.data, x, z)
        let nearest = size * size
        for (const river of sampler.data.lava.rivers) {
          for (let i = 0; i < river.points.length; i += 4) {
            const p = river.points[i]
            nearest = Math.min(nearest, (p.x - x) ** 2 + (p.z - z) ** 2)
          }
        }
        score += 115 * (1 - ridge) + .38 * Math.max(0, Math.sqrt(nearest) - 280)
      }
      sites.push({ x, z, score: toMillimetre(score) })
    }
  }
  sites.sort((a, b) => a.score - b.score)
  if (!line) return sites
  const level = sites.slice(0, SIGHT_SHELVES)
  for (const site of level) site.score += (12 - openBearings(sampler, site.x, site.z)) * SIGHT_PENALTY
  return [...level.sort((a, b) => a.score - b.score), ...sites.slice(SIGHT_SHELVES)]
}

/**
 * How many of the best poses for a whole district are then tried in full. Of 420 worlds, 60 of each planet but the
 * Moon, Mars and Tropic, 126 find one with an open landing when 2,500 are tried and 121 when 250 are, the last at the
 * 206th. Two of 60 Moons search at all, and take the 8th and the 36th (25 December 2026).
 */
const BROAD_POSES = 250
/** A district reaches some 300 m one way, so where it points matters more than for the base alone. */
const BROAD_YAWS = Array.from({ length: 24 }, (_, i) => i * Math.PI / 12)
/** How far (m) the ground may rise or fall along a lane off one of the base's ramps. */
const LANE_RISE = 10
/** How far (m) the ground may rise above the base under a road. Roads stand on tall columns, but cannot run through a hill. */
const ROAD_RISE = 20

type Turned = readonly [uCos: number, vSin: number, uSin: number, vCos: number]

/**
 * Poses that keep the ground under the whole district nearest the base's own level: its roads, its
 * stations, and the lanes that lead off the base's own ramps. Best first. Like the shelves it favours uplands: the
 * flat floor of a dry lunar basin, 60 m down, would beat every one of them.
 */
function broadPoses(
  sampler: HeightSampler, core: SpaceBasePlan, design: FeaturedDesign, shelves: readonly { x: number; z: number }[],
  clear: (x: number, z: number) => boolean, reach: (x: number, z: number) => boolean, working?: () => void,
) {
  const lanes = groundFeatures(core).ramps.flatMap(({ toe, dir }) => [4, 14, 24].map(d => [toe[0] + dir[0] * d, toe[1] + dir[1] * d]))
  const roads = layDistrict(core, design).district.flatMap(p =>
    p.kind === 'overpass' ? p.points.filter((_, i) => i % 6 === 0).map(q => [q[0], q[2]])
      : p.kind === 'ramp' ? [[p.points[0][0], p.points[0][2]]] : p.kind === 'deck' ? [[p.x, p.z]] : [])
  // Each point turned once for every heading, its two terms kept apart: added up before the shelf's own place is, they
  // would round differently, and a base could stand elsewhere.
  const turned = BROAD_YAWS.map(yaw => {
    const cos = Math.cos(yaw), sin = Math.sin(yaw), turn = (points: number[][]) => points.map(([u, v]) => [u * cos, v * sin, u * sin, v * cos] as const)
    return { yaw, lanes: turn(lanes), roads: turn(roads) }
  })
  const poses: { x: number; z: number; yaw: number; score: number }[] = []
  for (const [i, { x, z }] of shelves.entries()) {
    if (i % 64 === 0) working?.()
    if (!reach(x, z)) continue
    const y = sampler.heightAt(x, z), here: typeof poses = []
    heading: for (const { yaw, lanes, roads } of turned) {
      let over = 0, under = 0
      // Neither extreme can shrink. Leave a millimetre for rounding ties.
      const limit = here.length === 4 ? here[3].score + .001 - Math.max(0, -y) : Infinity
      // Test heights first. A pose outside the best four on this shelf
      // cannot win a tie, so it needs no road and liquid checks.
      for (const points of [lanes, roads]) for (const p of points) {
        const rise = sampler.heightAt(x + p[0] + p[1], z - p[2] + p[3]) - y
        if (points === lanes ? Math.abs(rise) > LANE_RISE : rise > ROAD_RISE) continue heading
        over = Math.max(over, rise)
        under = Math.max(under, -rise)
        if (over + under * .5 > limit) continue heading
      }
      const score = toMillimetre(over + under * 0.5 + Math.max(0, -y))
      if (here.length === 4 && score >= here[3].score) continue
      const free = (p: Turned) => clear(x + p[0] + p[1], z - p[2] + p[3])
      if (!lanes.every(free) || !roads.every(free)) continue
      here.push({ x, z, yaw, score })
      here.sort((a, b) => a.score - b.score)
      if (here.length > 4) here.pop()
    }
    // A few from each place, or a hundred turns of one good shelf would crowd out the next.
    if (sampler.data.fireRegions) {
      const { ridge } = fireRegionAt(sampler.data, x, z)
      for (const p of here) p.score = toMillimetre(p.score + 12 * (1 - ridge))
    }
    poses.push(...here)
  }
  return poses.sort((a, b) => a.score - b.score).slice(0, BROAD_POSES)
}

/** Shelves tried for the whole base before its core alone will do. */
const DISTRICT_SHELVES = 16
/** Shelves tried past the first that takes the base, for a landing with an open side. */
const OPEN_SHELVES = 24
/**
 * What the Arrival Court leaves out where all of it finds no room, fullest first (#542). Each shape holds one of the
 * last two, the eastern half with one way up, which found ground on every one of 16 Alpine worlds that had no base in reach.
 */
const COURT_SHAPES: readonly (readonly CourtPart[])[] = [[], ['north ramp'], ['south ramp'], ['west', 'north ramp'], ['west', 'south ramp']]
/** How many of the most level shelves are asked for a fuller court or an open landing once something stands. */
const FULLER_SHELVES = 100

/** Apply the first successful grade only. The Lab passes a copy, normal generation owns its heightfield. */
export function fitFeaturedSite(
  data: TerrainData, design: FeaturedDesign, sea: number, seed = data.seed,
  available?: (x: number, z: number) => boolean,
  /** Told at every shelf: this search is the longest quiet stretch of making a world, and the page gives up on a quiet worker (#840). */
  working?: () => void,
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
  const positions = function* (): Generator<{ x: number; z: number; grade: boolean; reachable?: (x: number, z: number) => boolean; joined?: boolean }> {
    if (available) {
      // Land beyond wheels' reach only when no joined shelf takes the base. Nobody arrives at a base there.
      const shelves = shelvesHere(), reach = reachHere()
      for (const p of shelves.filter(p => reach(p.x, p.z)).slice(0, 480)) yield { ...p, grade: arrival, reachable: reach, joined: true }
      if (best) return
      for (const p of shelves.filter(p => !reach(p.x, p.z)).slice(0, 160)) yield { ...p, grade: arrival, reachable: () => true }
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
  // Both searches below ask for these, of ground nothing has graded yet.
  let shelved: ReturnType<typeof worldShelves> | undefined, reached: ReturnType<typeof groundFromPad> | undefined
  const shelvesHere = () => shelved ??= worldShelves(sampler, clear, line)
  const reachHere = () => reached ??= groundFromPad(data, sea)
  const levelDistrict = regularCore && layDistrict(regularCore, design)
  const finish = new WeakMap<SpaceBasePlan, () => SpaceBasePlan>()
  const expand = (base: SpaceBasePlan, groundY: (x: number, z: number) => number) =>
    fitSpaceBaseDistrict(base, design, groundY, base === regularCore && levelDistrict || undefined, finish)
  // Asked of the ground as the base would leave it: its own banks can close the only way to its landing.
  const joins = ({ grade, at = grade.landing }: { grade: SiteGrade; at?: { x: number; z: number } }): boolean => {
    const graded = { ...data, heights: data.heights.slice() }
    applySiteGrade(graded, grade)
    return !!at && groundFromPad(graded, sea, at)(at.x, at.z)
  }
  const seat = (
    core: SpaceBasePlan, placed: NonNullable<ReturnType<typeof planDistrictSite>>, yaw: number, joined: boolean,
    /** Set for a district the wider search placed: where the base alone would have stood without it, if anywhere. */
    instead?: readonly { x: number; z: number; r: number }[],
  ) => {
    const { cx: x, cz: z, y } = placed.grade
    applySiteGrade(data, placed.grade)
    const plan: SpaceBasePlan = {
      ...(finish.get(placed.plan)?.() ?? placed.plan),
      avenueTerrainGrid: { baseX: x + data.size / 2, baseZ: z + data.size / 2, yaw, cell: data.cell },
    }
    return { data, sampler, core, plan, x, y, z, yaw, grade: placed.grade, spots: placed.spots, joined, instead, terrace: undefined as { x: number; z: number; r: number } | undefined }
  }
  /** The same base, with its landing on a terrace of its own that looks out to sea, where one is to be had (#1251). */
  const facingSea = (seated: ReturnType<typeof seat>): ReturnType<typeof seat> => {
    const { grade, plan, x, y, z, yaw } = seated, cos = Math.cos(yaw), sin = Math.sin(yaw)
    const standing = inSquares(standingParts(plan, (u, v) => [x + u * cos + v * sin, z - u * sin + v * cos], y))
    // Not the ground the base itself shaped, nor any under its roads or water. Allowing the outer
    // taper bank to blend down onto dry beach sand (height > sea) lets coastal bluffs meet the
    // beach naturally while the level terrace deck itself stays well above sea level (#1251).
    const lane = grade.landing
    const free = (u: number, v: number) => Math.abs(u) < half && Math.abs(v) < half
      && sampler.heightAt(u, v) > sea - 0.5 && (!available || available(u, v))
      && gradeAt(grade, u, v).w === 0 && !(lane && Math.hypot(u - lane.x, v - lane.z) < lane.radius + 10)
      && !standing.some(s => Math.abs(s.x - u) < 7 + s.r && Math.abs(s.z - v) < 7 + s.r && s.parts.some(p => Math.abs(p.x - u) < 7 && Math.abs(p.z - v) < 7))
    const landing = planShoreLanding(sampler, { x, z }, standing, sea, free, at => joins({ grade: at.grade, at }), working)
    if (!landing) return seated
    applySiteGrade(data, landing.grade)
    return {
      ...seated, spots: landing.spots, terrace: { x: landing.grade.cx, z: landing.grade.cz, r: landing.grade.radius },
      grade: { ...grade, landing: { x: landing.x, y: landing.y, z: landing.z, dx: landing.dx, dz: landing.dz, radius: PAD_DECK_RADIUS } },
    }
  }
  const opens: Opens = (height, at, standing) => opensOnCountry(height, (x, z) => lavaSurfaceAt(data.lava, x, z, sea) > height(x, z), at, standing, data.size)
  if (design === 'tropic-harbour') {
    const open = (x: number, z: number) => Math.abs(x) < half && Math.abs(z) < half && (!available || available(x, z))
    const found = available && fitHarbourSite(sampler, seed, sea, open, groundFromPad(data, sea), joins, opens, working)
    if (found) return facingSea(seat(found.core, found.placed, found.yaw, true))
    const isle = fitHarbourSite(sampler, seed, sea, open, undefined, undefined, undefined, working)
    return isle && seat(isle.core, isle.placed, isle.yaw, false)
  }
  /** The base as it would stand here. The Arrival Court takes the shape of its ground, every other design its own. */
  const coreAt = (x: number, z: number, y: number, yaw: number, grade: boolean, without: readonly CourtPart[] = []): { core: SpaceBasePlan; plinth: number } => {
    const cos = Math.cos(yaw), sin = Math.sin(yaw)
    const original = regularCore ?? buildArrivalCourtPlan(look, seed, (lx, lz) =>
      sampler.heightAt(x + lx * cos + lz * sin, z - lx * sin + lz * cos) - y, without)
    const core = grade ? gradedCourt(original) : original
    return { core, plinth: arrival ? 0 : Math.min(36, Math.max(24, core.footprintRadius * 0.56)) }
  }
  /** Whether the base itself, without its district, stands clear here of what the world already holds. */
  const clearOf = (core: SpaceBasePlan, x: number, z: number, yaw: number): boolean => {
    const cos = Math.cos(yaw), sin = Math.sin(yaw)
    return districtFootprintClear(core, 0, (u, v) => clear(x + u * cos + v * sin, z - u * sin + v * cos))
  }
  // The best seat so far: the whole base before its core alone, then an open landing, since every way off the others
  // faces the base or a cliff (#1119). A whole base with an open landing is taken at once.
  let best: { rank: number; args: Parameters<typeof seat> } | undefined, last = Infinity
  const offer = (open: boolean | undefined, whole: boolean, ...args: Parameters<typeof seat>) => {
    const rank = (whole ? 2 : 0) + (open ? 1 : 0)
    // Any base wheels can reach is better than every one they cannot.
    if (best && rank <= best.rank && (best.args[3] || !args[3])) return
    // Only a better seat moves the end of the search. A core with an open landing waits for a whole base no longer than any core does.
    last = Math.max(DISTRICT_SHELVES, open ? shelves : shelves + OPEN_SHELVES)
    best = { rank, args }
  }
  const standsAlone = !regularCore || givesLanding(regularCore)
  let shelves = 0
  search: for (const { x, z, grade, reachable, joined = false } of positions()) {
    if (shelves >= last) break
    shelves++
    working?.()
    if (Math.max(Math.abs(x), Math.abs(z)) + 65 >= half || !clear(x, z)) continue
    const y = sampler.heightAt(x, z)
    for (const yaw of line ? broadsideYaws(sampler, x, z, y) : YAWS) {
      const { core, plinth } = coreAt(x, z, y, yaw, grade)
      if (available && !planSiteGrade(sampler, core, x, z, y, yaw, plinth, clear)) continue
      // Asked last, of the few poses that pass all else: it samples every structure.
      let free: boolean | undefined
      const coreFree = () => free ??= !available || clearOf(core, x, z, yaw)
      const placed = planDistrictSite(sampler, core, expand, x, z, y, yaw, plinth, clear, reachable, opens)
      // With a whole base in hand only an open landing is better, and `joins` copies the ground to ask.
      if (placed && (placed.open || !best || best.rank < 2) && (!available || placed.grade.lanes.length) && coreFree() && (!joined || joins(placed))) {
        if (!available || (joined && placed.open)) return seat(core, placed, yaw, joined)
        offer(placed.open, true, core, placed, yaw, joined)
        // The first whole base out of reach will do as well as the next, should the searches below find none within it.
        if (!joined) break search
      }
      // A narrow island may fit the observatory and all of its entrances
      // without the outer district. Keep those roads on the same grade checks.
      if (available && standsAlone && (!best || best.rank < 1)) {
        const site = planDistrictSite(sampler, core, base => base, x, z, y, yaw, plinth, clear, reachable, opens)
        if (site?.grade.lanes.length && (!best || site.open) && coreFree() && (!joined || joins(site))) offer(site.open, false, core, site, yaw, joined)
      }
    }
  }
  // The shelves above are level under the base and say nothing of the ground its roads would cross. Before settling for
  // the base alone, or for none (#542), take the poses with the gentlest ground under the whole district. A line design
  // seeks a long view, not level ground.
  if ((!best || best.rank < 2 || !best.args[3]) && !line) {
    const reach = reachHere(), flat = regularCore ?? gradedCourt(buildArrivalCourtPlan(look, seed, () => 0))
    const alone = best?.args[1], instead = alone ? [{ x: alone.grade.cx, z: alone.grade.cz, r: Math.max(alone.grade.radius, alone.plan.footprintRadius) }] : []
    let past = -1
    for (const { x, z, yaw } of broadPoses(sampler, flat, design, shelvesHere(), clear, reach, working)) {
      if (past >= 0 && ++past > OPEN_SHELVES) break
      working?.()
      const y = sampler.heightAt(x, z), { core, plinth } = coreAt(x, z, y, yaw, arrival)
      if (!planSiteGrade(sampler, core, x, z, y, yaw, plinth, clear)) continue
      const placed = planDistrictSite(sampler, core, expand, x, z, y, yaw, plinth, clear, reach, opens)
      if (!placed?.grade.lanes.length || !clearOf(core, x, z, yaw) || !joins(placed)) continue
      if (placed.open) return seat(core, placed, yaw, true, instead)
      past = Math.max(past, 0)
      // A district is not worth an open landing the base alone already has, unless nobody can drive to that one.
      if (!best?.rank || !best.args[3]) offer(false, true, core, placed, yaw, true, instead)
    }
    // Nothing that wheels can reach. A steep planet's own roads and water fill its level valley floors, and three ways up
    // at once found no room there: of 55 Alpine worlds 9 had no base and 7 one that nobody could drive to (27 December
    // 2026). So ask every heading of every level shelf for the base alone, and a court for as much of it as will stand.
    if (standsAlone && !best?.args[3]) {
      const shapes = arrival ? COURT_SHAPES : [[]]
      let found: Parameters<typeof seat> | undefined, worth = 0, seen = 0
      for (const { x, z } of shelvesHere()) {
        if (!reach(x, z)) continue
        if (++seen > FULLER_SHELVES && found) break
        working?.()
        const y = sampler.heightAt(x, z)
        for (const yaw of BROAD_YAWS) {
          const stands = (without: readonly CourtPart[]) => {
            const at = coreAt(x, z, y, yaw, arrival, without)
            return planSiteGrade(sampler, at.core, x, z, y, yaw, at.plinth, clear) && at
          }
          if (!shapes.slice(-2).some(stands)) continue
          for (const [left, without] of shapes.entries()) {
            // An open landing first, then the fuller court.
            const full = shapes.length - left
            if (worth >= full + shapes.length) break
            const at = stands(without)
            const placed = at && planDistrictSite(sampler, at.core, base => base, x, z, y, yaw, at.plinth, clear, reach, opens)
            const gain = full + (placed?.open ? shapes.length : 0)
            if (!at || !placed?.grade.lanes.length || gain <= worth || !clearOf(at.core, x, z, yaw) || !joins(placed)) continue
            found = [at.core, placed, yaw, true]
            worth = gain
            if (placed.open && !without.includes('west')) return seat(...found)
          }
        }
      }
      if (found) return seat(...found)
    }
  }
  return best ? seat(...best.args) : null
}
