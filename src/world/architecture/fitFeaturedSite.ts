import { buildArrivalCourtPlan } from './arrivalCourt'
import { fitHarbourSiteSteps } from './harbourSite'
import { generateWorldSpaceBase } from './archetypes'
import { fitSpaceBaseDistrict, layDistrict } from './districtLayout'
import type { FeaturedDesign } from './featuredBase'
import type { SpaceBasePlan } from './grammar'
import { districtFootprintClear, givesLanding, type planDistrictSite, planDistrictSiteSteps, standingParts, type Opens } from './siteFootprint'
import { planShoreLandingSteps } from './shoreLanding'
import { applySiteGradeSteps, gradeAt, planSiteGrade, type SiteGrade } from './siteGrading'
import { type SliceStep, drain } from '../../core/sliced'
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

type Reach = (x: number, z: number) => boolean
/** Cells of the flood below looked at in one piece. */
const FLOOD_CELLS = 2048
/**
 * The ground wheels can reach from the original pad and come back from, by the bots' route map's own lattice and
 * rules (src/bots/nav/grid.ts): cells two samples wide, climbing 0.45 at most, standing on 0.675 at most, 0.5 m over
 * liquid except at a marked ford. That pad always has a way to the mountain. A base picked for its shelf alone stood
 * on another isle or a high ledge in a third of worlds, and nobody could drive away from it (#1119).
 */
function* groundFromPad(data: TerrainData, sea: number): Generator<SliceStep, Reach> {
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
  let looked = 0
  for (let k = next.pop(); k !== undefined; k = next.pop()) {
    if (++looked % FLOOD_CELLS === 0) yield
    const i = k % n, j = (k - i) / n
    for (let dz = -1; dz <= 1; dz++) for (let dx = -1; dx <= 1; dx++) {
      const to = k + 2 * (dz * n + dx)
      if (i + 2 * dx < 1 || i + 2 * dx > n - 2 || j + 2 * dz < 1 || j + 2 * dz > n - 2 || met[to]) continue
      if (!passes(k, dx, dz) || !passes(k + dz * n + dx, dx, dz)) continue
      met[to] = 1
      next.push(to)
    }
  }
  return (x: number, z: number) => met[node(x, z)] === 1
}

interface Shelf { x: number; z: number; score: number }
// Roads converge at the original pad. Search between them, preferring broad
// shelves where the core needs little earthwork and the district has room.
function* worldShelves(sampler: HeightSampler, clear: (x: number, z: number) => boolean, line = false): Generator<SliceStep, Shelf[]> {
  const { size, cell } = sampler.data
  const limit = size / 2 - 80
  const sites: Shelf[] = []
  const ring = Array.from({ length: 12 }, (_, i) => [Math.cos(i * Math.PI / 6), Math.sin(i * Math.PI / 6)])
  const step = Math.max(24, cell * 6)
  for (let z = -limit; z <= limit; z += step) {
    yield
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
  sites.sort((a, b) => a.score - b.score)
  if (!line) return sites
  const level = sites.slice(0, SIGHT_SHELVES)
  for (const site of level) {
    yield
    site.score += (12 - openBearings(sampler, site.x, site.z)) * SIGHT_PENALTY
  }
  return [...level.sort((a, b) => a.score - b.score), ...sites.slice(SIGHT_SHELVES)]
}

/** Shelves tried for the whole base before its core alone will do. */
const DISTRICT_SHELVES = 16
/** Shelves tried past the first that takes the base, for a landing with an open side. */
const OPEN_SHELVES = 24

/** Apply the first successful grade only. The Lab passes a copy, normal generation owns its heightfield. */
export function fitFeaturedSite(...asked: Parameters<typeof fitFeaturedSiteSteps>) { return drain(fitFeaturedSiteSteps(...asked)) }

/** The same a shelf at a time, for a page that makes its own ground (TerrainPass.steps). */
export function* fitFeaturedSiteSteps(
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
  /** The shelves of the world and the ground wheels reach, both surveyed before the search among them. */
  let country: { shelves: Shelf[]; reach: Reach } | undefined
  // A terrain-seated apron can straddle a heightfield edge. Refine the coarse search
  // by one cell around each Arrival Court candidate while retaining the same clearance checks.
  const positions = function* (): Generator<{ x: number; z: number; grade: boolean; reachable?: (x: number, z: number) => boolean; joined?: boolean }> {
    if (available) {
      // Land beyond wheels' reach only when no joined shelf takes the base. Nobody arrives at a base there.
      const { shelves, reach } = country!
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
  const levelDistrict = regularCore && layDistrict(regularCore, design)
  const expand = (base: SpaceBasePlan, groundY: (x: number, z: number) => number) =>
    fitSpaceBaseDistrict(base, design, groundY, base === regularCore && levelDistrict || undefined)
  // Asked of the ground as the base would leave it: its own banks can close the only way to its landing.
  const joins = function* ({ grade, at = grade.landing }: { grade: SiteGrade; at?: { x: number; z: number } }): Generator<SliceStep, boolean> {
    const graded = { ...data, heights: data.heights.slice() }
    yield* applySiteGradeSteps(graded, grade)
    return !!at && (yield* groundFromPad(graded, sea))(at.x, at.z)
  }
  const seat = function* (core: SpaceBasePlan, placed: NonNullable<ReturnType<typeof planDistrictSite>>, yaw: number, joined: boolean) {
    const { cx: x, cz: z, y } = placed.grade
    yield* applySiteGradeSteps(data, placed.grade)
    const plan: SpaceBasePlan = {
      ...placed.plan,
      avenueTerrainGrid: { baseX: x + data.size / 2, baseZ: z + data.size / 2, yaw, cell: data.cell },
    }
    return { data, sampler, core, plan, x, y, z, yaw, grade: placed.grade, spots: placed.spots, joined, terrace: undefined as { x: number; z: number; r: number } | undefined }
  }
  /** The same base, with its landing on a terrace of its own that looks out to sea, where one is to be had (#1251). */
  type Seated = ReturnType<typeof seat> extends Generator<unknown, infer S> ? S : never
  const facingSea = function* (seated: Seated): Generator<SliceStep, Seated> {
    const { grade, plan, x, y, z, yaw } = seated, cos = Math.cos(yaw), sin = Math.sin(yaw)
    const standing = standingParts(plan, (u, v) => [x + u * cos + v * sin, z - u * sin + v * cos], y)
    // Not the ground the base itself shaped, nor any under its roads or water. Allowing the outer
    // taper bank to blend down onto dry beach sand (height > sea) lets coastal bluffs meet the
    // beach naturally while the level terrace deck itself stays well above sea level (#1251).
    const lane = grade.landing
    const free = (u: number, v: number) => Math.abs(u) < half && Math.abs(v) < half
      && sampler.heightAt(u, v) > sea - 0.5 && (!available || available(u, v))
      && gradeAt(grade, u, v).w === 0 && !(lane && Math.hypot(u - lane.x, v - lane.z) < lane.radius + 10)
      && !standing.some(p => Math.abs(p.x - u) < 7 && Math.abs(p.z - v) < 7)
    const landing = yield* planShoreLandingSteps(sampler, { x, z }, standing, sea, free, at => joins({ grade: at.grade, at }), working)
    if (!landing) return seated
    yield* applySiteGradeSteps(data, landing.grade)
    return {
      ...seated, spots: landing.spots, terrace: { x: landing.grade.cx, z: landing.grade.cz, r: landing.grade.radius },
      grade: { ...grade, landing: { x: landing.x, y: landing.y, z: landing.z, dx: landing.dx, dz: landing.dz, radius: PAD_DECK_RADIUS } },
    }
  }
  const opens: Opens = (height, at, standing) => opensOnCountry(height, (x, z) => lavaSurfaceAt(data.lava, x, z, sea) > height(x, z), at, standing, data.size)
  if (design === 'tropic-harbour') {
    const open = (x: number, z: number) => Math.abs(x) < half && Math.abs(z) < half && (!available || available(x, z))
    const found = available && (yield* fitHarbourSiteSteps(sampler, seed, sea, open, yield* groundFromPad(data, sea), joins, opens, working))
    if (found) return yield* facingSea(yield* seat(found.core, found.placed, found.yaw, true))
    const isle = yield* fitHarbourSiteSteps(sampler, seed, sea, open, undefined, undefined, undefined, working)
    return isle && (yield* seat(isle.core, isle.placed, isle.yaw, false))
  }
  // The best seat so far: the whole base before its core alone, then an open landing, since every way off the others
  // faces the base or a cliff (#1119). A whole base with an open landing is taken at once.
  let best: { rank: number; args: Parameters<typeof seat> } | undefined, last = Infinity
  const offer = (open: boolean | undefined, whole: boolean, ...args: Parameters<typeof seat>) => {
    const rank = (whole ? 2 : 0) + (open ? 1 : 0)
    if (best && rank <= best.rank) return
    // Only a better seat moves the end of the search. A core with an open landing waits for a whole base no longer than any core does.
    last = Math.max(DISTRICT_SHELVES, open ? shelves : shelves + OPEN_SHELVES)
    best = { rank, args }
  }
  const standsAlone = !regularCore || givesLanding(regularCore)
  let shelves = 0
  if (available) {
    yield
    const ranked = yield* worldShelves(sampler, clear, line)
    yield
    country = { shelves: ranked, reach: yield* groundFromPad(data, sea) }
  }
  for (const { x, z, grade, reachable, joined = false } of positions()) {
    if (shelves >= last) break
    shelves++
    working?.()
    if (Math.max(Math.abs(x), Math.abs(z)) + 65 >= half || !clear(x, z)) continue
    const y = sampler.heightAt(x, z)
    for (const yaw of line ? broadsideYaws(sampler, x, z, y) : YAWS) {
      yield
      const cos = Math.cos(yaw), sin = Math.sin(yaw)
      const localGroundY = (lx: number, lz: number) =>
        sampler.heightAt(x + lx * cos + lz * sin, z - lx * sin + lz * cos) - y
      const original = regularCore ?? buildArrivalCourtPlan(look, seed, localGroundY)
      const core = grade ? gradedCourt(original) : original
      const plinth = arrival ? 0 : Math.min(36, Math.max(24, core.footprintRadius * 0.56))
      if (available && !planSiteGrade(sampler, core, x, z, y, yaw, plinth, clear)) continue
      // Asked last, of the few poses that pass all else: it samples every structure.
      let free: boolean | undefined
      const coreFree = () => free ??= !available || districtFootprintClear(core, 0, (u, v) =>
        clear(x + u * cos + v * sin, z - u * sin + v * cos))
      const placed = yield* planDistrictSiteSteps(sampler, core, expand, x, z, y, yaw, plinth, clear, reachable, opens)
      // With a whole base in hand only an open landing is better, and `joins` copies the ground to ask.
      if (placed && (placed.open || !best || best.rank < 2) && (!available || placed.grade.lanes.length) && coreFree() && (!joined || (yield* joins(placed)))) {
        if (!available || !joined || placed.open) return yield* seat(core, placed, yaw, joined)
        offer(false, true, core, placed, yaw, joined)
      }
      // A narrow island may fit the observatory and all of its entrances
      // without the outer district. Keep those roads on the same grade checks.
      if (available && standsAlone && (!best || best.rank < 1)) {
        const site = yield* planDistrictSiteSteps(sampler, core, base => base, x, z, y, yaw, plinth, clear, reachable, opens)
        if (site?.grade.lanes.length && (!best || site.open) && coreFree() && (!joined || (yield* joins(site)))) offer(site.open, false, core, site, yaw, joined)
      }
    }
  }
  return best ? yield* seat(...best.args) : null
}
