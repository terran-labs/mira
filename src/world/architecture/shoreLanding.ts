/**
 * A place to land with the sea in front (#1251).
 *
 * The Tropic is a world of islands, and you landed on it with no sea in sight. Turning the car round did not help: the
 * landing stands on a base's own lane, a little back from the beach, and the crest of the sand hides the water. Nor did
 * a wide flat terrace high on a ridge: from the real chase camera (CHASE_STAND: 9.25 m behind the car, 2.29 m up), a
 * wide flat porch in front of the car covers the curved ocean horizon completely.
 *
 * So this seats a compact, organic coastal landing beside the harbour on a gentle beach/headland slope: narrow
 * front-to-back at the arrival pad (just wide enough to hold the flat arrival disc flush to within 2 cm) with gently
 * tapered flanking wing(s) tucked behind the view cone for the rest of a full room's vehicles. Candidates near sheer
 * cliffs or requiring deep cuts (> 5.5 m) or steep graded banks (> 39 deg) are refused, and the full wide desktop
 * horizontal FOV (+-45 deg) is checked alongside the central sea view from the exact chase camera pinhole.
 *
 * Pure: every player's machine plans the same one, and the worker that does it loads nothing that draws.
 */
import type { HeightSampler } from '../terrain/sampler'
import { CHASE_STAND } from '../../core/chaseStand'
import { wrapCoord } from '../../../shared/wrap'
import { curveParam } from '../curveParam'
import { PAD_DECK_RADIUS } from '../terrain/roadConstants'
import { MAX_WORLD_VEHICLES } from '../../../shared/params'
import { laneDrives, standsLevel, type StandingSquare } from './siteFootprint'
import { gradeSpares, sampleSiteGrade, type SiteGrade } from './siteGrading'

export interface ShoreLanding {
  /** The coastal landing: graded after the base, whose own ground it leaves alone. */
  readonly grade: SiteGrade
  readonly x: number; readonly y: number; readonly z: number
  /** Away from the sea, as a landing's direction points away from the ramp it faces. */
  readonly dx: number; readonly dz: number
  readonly spots: { x: number; z: number }[]
  /** Degrees of sea in the chase camera's view ahead, for tools and tests. */
  readonly sea: number
}

/** Tight pad disc (at a grid node, flush under PAD_DECK_RADIUS = 6.8 m) and coastal bank taper (m). */
const PAD_LEVEL = 9, PAD_TAPER = 6
/** Gentle taper for the flanking parking wings so they blend smoothly into the coast (m). */
const WING_TAPER = 7

interface WingLayout {
  readonly flanks: readonly (readonly [number, number, number, number])[]
  readonly radius: number
  readonly spots: readonly (readonly [number, number])[]
}

function hexRing(wx: number, wy: number, r: number, count: number, phase = 0): [number, number][] {
  return Array.from({ length: count }, (_, k): [number, number] => [
    wx + r * Math.cos(phase + k * 2 * Math.PI / count),
    wy + r * Math.sin(phase + k * 2 * Math.PI / count),
  ])
}

const TWO_WING: WingLayout = (() => {
  const lat = 17.5, fwd = -7.5, r = 11.5
  const left: [number, number][] = [[-lat, fwd], ...hexRing(-lat, fwd, 6.8, 6)]
  const right: [number, number][] = [[lat, fwd], ...hexRing(lat, fwd, 6.8, 6)]
  const spots: [number, number][] = [[0, 0]]
  for (let i = 0; i < left.length; i++) spots.push(left[i], right[i])
  return {
    flanks: [[-lat, fwd, r, WING_TAPER], [lat, fwd, r, WING_TAPER]],
    radius: Math.hypot(lat, fwd) + r + WING_TAPER,
    spots,
  }
})()

function oneWing(sign: -1 | 1): WingLayout {
  const lat = sign * 18.5, fwd = -12.5, r = 16.5
  const spots: [number, number][] = [
    [0, 0],
    [lat, fwd],
    ...hexRing(lat, fwd, 6.4, 6),
    ...hexRing(lat, fwd, 11.1, 6, Math.PI / 6),
  ]
  return {
    flanks: [[lat, fwd, r, WING_TAPER]],
    radius: Math.hypot(lat, fwd) + r + WING_TAPER,
    spots,
  }
}

function compactWing(sign: -1 | 1): WingLayout {
  const lat = sign * 15.5, fwd = -15, r = 16.5
  const spots: [number, number][] = [
    [0, 0],
    [lat, fwd],
    ...hexRing(lat, fwd, 6.4, 6),
    ...hexRing(lat, fwd, 11.1, 6, Math.PI / 6),
  ]
  return {
    flanks: [[lat, fwd, r, WING_TAPER]],
    radius: Math.hypot(lat, fwd) + r + WING_TAPER,
    spots,
  }
}

const WING_LAYOUTS: readonly WingLayout[] = [TWO_WING, oneWing(-1), oneWing(1), compactWing(-1), compactWing(1)]

/** How far from the middle of the court (m): clear of its roads, and near enough to turn round and see it. */
const NEAREST = 48, FARTHEST = 260, FALLBACK_FARTHEST = 460
/** Height of the landing over the sea (m), max centre cut, max cut/fill anywhere on the grade (m), and max graded bank slope (~37 deg). */
const LOWEST = 1.4, HIGHEST = 14, MOST_CUT = 3.0, MAX_GRADE_CUT = 5.5, MAX_BANK_SLOPE = 0.76
/** Surrounding natural rise limits at 16 m and 28 m so landings never jam into sheer coastal cliff pockets (m). */
const MAX_RISE_16 = 7.5, MAX_RISE_28 = 13.5
/** How far below or at the natural beach/slope to seat the landing (m). */
const CUTS = [0, -1, -2] as const
/** Bearings looked along: the arrival view's own ring (arrivalView.ts), 7.5 degrees apart. */
const RING = 48, CONE = 3, WIDE_CONE = 6
const DEG = 180 / Math.PI
/** ChaseCamera.ts defaults for obstacle lift and terrain clearance (m). */
const CAM_CLEARANCE = 1.2, CAM_MAX_LIFT = 2.2
/** Minimum dry beach ahead to the water's edge (m, >= 8 m past pad rim), wall limits (deg), reach (m), and base side clearance (m). */
const WATER_FROM = 15, WALL = 10, WIDE_WALL = 11, WALL_REACH = 220, ASIDE = 27
/** Minimum degrees of sea seen from the real chase camera across the view cone. */
const LEAST_SEA = 2.2, FALLBACK_SEA = 1.7
/** Maximum candidate spots checked with full grading, and how many passing candidates are tested for road connectivity. */
const CLOSE_LOOKS = 180, FLOODS = 6

type Ground = (x: number, z: number) => number
/** What a look out to sea has to give: land for so many metres ahead of the car, nothing this many degrees high, and so many degrees of sea. */
interface Needs { readonly shore: number; readonly wall: number; readonly sea: number }
/** A look that failed one of its needs. Which one does not matter: it was given up there. */
const REFUSED = { shown: 0, shore: 0, wall: 90 }

/**
 * Exact chase camera eye height at arrival over `ground`, mirroring ChaseCamera.ts's smartArmLift and
 * terrain clearance ring. Returns null when terrain behind the car would force constrainCamera to
 * shorten the camera arm (a cliff directly behind the arrival).
 */
export function arrivalChaseCamY(ground: Ground, x: number, z: number, y: number, dx: number, dz: number): number | null {
  const baseCamY = y + CHASE_STAND.up
  let rawNeed = 0
  for (let i = 2; i <= 10; i++) {
    const t = i / 10
    const g = ground(x - dx * CHASE_STAND.behind * t, z - dz * CHASE_STAND.behind * t)
    const need = g + CAM_CLEARANCE - baseCamY
    if (need > rawNeed * t) rawNeed = need / t
  }
  const camX = x - dx * CHASE_STAND.behind, camZ = z - dz * CHASE_STAND.behind
  let ringTop = ground(camX, camZ)
  for (let a = 0; a < 6; a++) {
    const ang = a * Math.PI / 3
    ringTop = Math.max(ringTop, ground(camX + Math.cos(ang) * 1.2, camZ + Math.sin(ang) * 1.2))
  }
  if (rawNeed > CAM_MAX_LIFT * 0.92 || ringTop + CAM_CLEARANCE > baseCamY + CAM_MAX_LIFT) return null
  let lift = 0
  if (rawNeed > 0) {
    const knee = CAM_MAX_LIFT * 0.65
    lift = rawNeed <= knee ? rawNeed : knee + (CAM_MAX_LIFT - knee) * (1 - Math.exp(-(rawNeed - knee) / (CAM_MAX_LIFT * 0.6)))
  }
  return Math.max(baseCamY + lift, ringTop + CAM_CLEARANCE)
}

/**
 * What a driver sees of the sea along a heading from eye position `(x, eye, z)`: how many degrees of it
 * show, how near it comes, and the highest the ground stands. The ground bends away as it is drawn, so
 * a sea past the horizon does not count. With `needs`, a look that cannot meet them any more is given up at once.
 */
export function seaAlong(height: Ground, x: number, z: number, eye: number, dx: number, dz: number, sea: number, bend: number, coarse = false, from = 6, needs?: Needs):
  { shown: number; shore: number; wall: number } {
  let sky = -90, shown = 0, shore = Infinity, wall = -90
  for (let d = from; d <= 330; d += coarse ? 6 : Math.max(2, d * 0.03)) {
    const ground = height(x + dx * d, z + dz * d)
    if (ground < sea && shore === Infinity) {
      shore = d
      if (needs && d - CHASE_STAND.behind < needs.shore) return REFUSED
    }
    const wet = ground < sea - 0.2
    const angle = Math.atan2((wet ? sea : ground) - d * d * bend - eye, d) * DEG
    if (needs && angle >= needs.wall && d <= WALL_REACH + CHASE_STAND.behind) return REFUSED
    if (d <= WALL_REACH + CHASE_STAND.behind && angle > wall) wall = angle
    if (angle > sky) {
      if (wet) {
        // No sea shows higher than its own horizon, so what the ground before it hides is lost for good.
        if (needs && shown === 0 && Math.atan(-2 * Math.sqrt(Math.max(0, eye - sea) * bend)) * DEG - Math.max(sky, -40) < needs.sea - 1e-6) return REFUSED
        shown += angle - Math.max(sky, -40)
      }
      sky = angle
    }
  }
  return { shown, shore, wall }
}

/**
 * What the real chase camera sees of the sea from an arrival at `(x, y, z)` whose car faces `(carDx, carDz)`,
 * looking along `(rayDx, rayDz)` from the single fixed camera pinhole behind the car.
 */
export function seaFromChaseCamera(
  height: Ground, x: number, z: number, y: number, carDx: number, carDz: number, sea: number, bend: number,
  coarse = false, camY?: number, rayDx = carDx, rayDz = carDz, needs?: Needs,
): { shown: number; shore: number; wall: number; camY: number } | null {
  const eye = camY ?? arrivalChaseCamY(height, x, z, y, carDx, carDz)
  if (eye === null) return null
  const camX = x - carDx * CHASE_STAND.behind, camZ = z - carDz * CHASE_STAND.behind
  // Start marching just past the vehicle's nose (11 m from the chase camera = 1.75 m ahead of car centre).
  const res = seaAlong(height, camX, camZ, eye, rayDx, rayDz, sea, bend, coarse, 11, needs)
  return { shown: res.shown, shore: res.shore - CHASE_STAND.behind, wall: res.wall, camY: eye }
}

/**
 * Steepest terrain slope (rise / run) over `ground` within `radius` m of `(cx, cz)` on the heightfield grid.
 * Used to reject cliff-foot pockets and artificial steep cut notches around the landing (#1251).
 */
export function maxLocalBankSlope(ground: Ground, cx: number, cz: number, radius: number, cell = 4): number {
  let worst = 0
  const r2 = radius * radius
  for (let dz = -radius; dz <= radius; dz += cell) {
    for (let dx = -radius; dx <= radius; dx += cell) {
      if (dx * dx + dz * dz > r2) continue
      const h = ground(cx + dx, cz + dz)
      const sx = (ground(cx + dx + cell, cz + dz) - h) / cell
      const sz = (ground(cx + dx, cz + dz + cell) - h) / cell
      const s = Math.hypot(sx, sz)
      if (s > worst) worst = s
    }
  }
  return worst
}

/**
 * Measure the worst cut/fill (m) and worst graded-cell bank slope across all vertices touched by `grade`.
 * Only cells where the grade actually changed the terrain (|graded - natural| > 0.05 m) are checked so
 * unrelated natural cliffs outside the balcony footprint do not trigger false refusals.
 */
function gradeEarthworkStats(natural: Ground, graded: Ground, cx: number, cz: number, radius: number, cell: number): { maxCut: number; maxSlope: number } {
  let maxCut = 0, maxSlope = 0
  const r = Math.ceil(radius / cell) * cell
  const r2 = (radius + cell) ** 2
  for (let dz = -r; dz <= r; dz += cell) {
    for (let dx = -r; dx <= r; dx += cell) {
      if (dx * dx + dz * dz > r2) continue
      const px = cx + dx, pz = cz + dz
      const h = graded(px, pz), cut = Math.abs(h - natural(px, pz))
      if (cut > maxCut) maxCut = cut
      if (cut > 0.05) {
        const sx = (graded(px + cell, pz) - h) / cell
        const sz = (graded(px, pz + cell) - h) / cell
        const s = Math.hypot(sx, sz)
        if (s > maxSlope) maxSlope = s
      }
    }
  }
  return { maxCut, maxSlope }
}

/**
 * Build a coastal landing grade at grid node `(cx, cz)`.
 * On a 4 m heightfield triangulated along `fx + fz = 1`, the `r = 6.8 m` arrival disc touches two
 * off-diagonal grid corners `(cx + 2*cell, cz - 2*cell)` and `(cx - 2*cell, cz + 2*cell)` at
 * `11.31 m > PAD_LEVEL = 9 m`. Pinning those two single vertices level with `y` keeps the entire
 * arrival disc flush (< 1 cm relief) on every heading without pushing the seaward lip forward.
 */
function balconyGrade(cx: number, cz: number, y: number, dx: number, dz: number, layout: WingLayout, cell: number): SiteGrade {
  const diag = 2 * cell
  const terraces = [
    { x: cx + diag, z: cz - diag, r: 0.5, taper: 0.5 },
    { x: cx - diag, z: cz + diag, r: 0.5, taper: 0.5 },
    ...layout.flanks.map(([lat, fwd, r, taper]) => ({
      x: cx - dz * lat + dx * fwd,
      z: cz + dx * lat + dz * fwd,
      r, taper,
    })),
  ]
  return {
    cx, cz, y,
    plinthRadius: PAD_LEVEL,
    plinthTaper: PAD_TAPER,
    lanes: [],
    terraces,
    cuts: [],
    radius: layout.radius,
  }
}

function smooth(edge0: number, edge1: number, x: number): number {
  const t = Math.min(1, Math.max(0, (x - edge0) / (edge1 - edge0)))
  return t * t * (3 - 2 * t)
}

/**
 * Exact heightfield-triangle sampler over the central arrival pad (`plinthRadius = PAD_LEVEL` plus
 * the two off-diagonal disc corners). Matches the full landing on every forward ray and along the
 * chase camera arm. The pad's own nodes are graded once per seat, everything past them is read as it lies.
 */
function fastPad(world: HeightSampler, cx: number, cz: number, y: number): Ground {
  const { size, cell, resolution, heights } = world.data
  const half = size * 0.5, period = resolution - 1, diag = 2 * cell
  const padReach = PAD_LEVEL + PAD_TAPER, reach = Math.ceil(padReach / cell), side = 2 * reach + 1
  const x0 = Math.round((wrapCoord(cx, size) + half) / cell) - reach, z0 = Math.round((wrapCoord(cz, size) + half) / cell) - reach
  const pad = new Float64Array(side * side)
  for (let b = 0; b < side; b++) {
    for (let a = 0; a < side; a++) {
      const h = heights[((z0 + b + period) % period) * resolution + (x0 + a + period) % period]
      const ddx = (a - reach) * cell, ddz = (b - reach) * cell, d = Math.hypot(ddx, ddz)
      const pinned = (ddx === diag && ddz === -diag) || (ddx === -diag && ddz === diag)
      const w = d > padReach ? 0 : d <= PAD_LEVEL ? 1 : 1 - smooth(PAD_LEVEL, padReach, d)
      pad[b * side + a] = pinned ? Math.fround(y) : w > 0 ? Math.fround(h + (y - h) * w) : h
    }
  }
  const node = (ix: number, iz: number): number => {
    let a = ix - x0, b = iz - z0
    if (a < 0) a += period; else if (a >= period) a -= period
    if (b < 0) b += period; else if (b >= period) b -= period
    return a < side && b < side ? pad[b * side + a] : heights[(iz === period ? 0 : iz) * resolution + (ix === period ? 0 : ix)]
  }
  return (x, z) => {
    const gx = (wrapCoord(x, size) + half) / cell, gz = (wrapCoord(z, size) + half) / cell
    const ix = Math.min(period - 1, Math.floor(gx)), iz = Math.min(period - 1, Math.floor(gz))
    const fx = gx - ix, fz = gz - iz
    const h10 = node(ix + 1, iz), h01 = node(ix, iz + 1)
    if (fx + fz <= 1) {
      const h00 = node(ix, iz)
      return h00 + (h10 - h00) * fx + (h01 - h00) * fz
    }
    const h11 = node(ix + 1, iz + 1)
    return h11 + (h01 - h11) * (1 - fx) + (h10 - h11) * (1 - fz)
  }
}

function padDiscFlat(ground: Ground, x: number, z: number): boolean {
  const floor = ground(x, z)
  for (let r = PAD_DECK_RADIUS; r > 0; r -= 1.0) {
    for (let i = 0; i < 24; i++) {
      const a = i * Math.PI / 12
      if (Math.abs(ground(x + r * Math.cos(a), z + r * Math.sin(a)) - floor) >= 0.015) return false
    }
  }
  return true
}

function spotNormalOk(ground: Ground, x: number, z: number): boolean {
  const gx = (ground(x + 2, z) - ground(x - 2, z)) * 0.25
  const gz = (ground(x, z + 2) - ground(x, z - 2)) * 0.25
  return 1 / Math.sqrt(1 + gx * gx + gz * gz) > 0.992
}

/**
 * `world` is the ground with its base already graded; `standing` is every solid part of it. `free` refuses roads, liquids,
 * structures and the old pad, `joins` asks whether wheels can get from here to the rest of the world. Null when no
 * place shows enough sea: the landing on the base's own lane stays.
 */
export function planShoreLanding(
  world: HeightSampler, court: { x: number; z: number }, standing: readonly StandingSquare[], sea: number,
  free: (x: number, z: number) => boolean, joins: (landing: ShoreLanding) => boolean, working?: () => void,
): ShoreLanding | null {
  const bend = curveParam.def.default * Math.sqrt(Math.PI) / world.data.size
  const cell = world.data.cell
  const snap = (v: number) => Math.round(v / cell) * cell
  const natural = (x: number, z: number) => world.heightAt(x, z)
  const ways = Array.from({ length: RING }, (_, i) => ({ dx: -Math.sin(i * 2 * Math.PI / RING), dz: -Math.cos(i * 2 * Math.PI / RING) }))
  const spread = Math.tan(27 / DEG)
  const baseBlocked = (x: number, z: number, dx: number, dz: number) => standing.some(({ x: sx, z: sz, r, parts }) => {
    const far = (sx - x) * dx + (sz - z) * dz + r
    if (far < 0 || far - 2 * r > WALL_REACH || Math.abs((sx - x) * dz - (sz - z) * dx) - r > Math.max(ASIDE, far * spread)) return false
    return parts.some(s => {
      const u = s.x - x, v = s.z - z, ahead = u * dx + v * dz
      return ahead > 0 && ahead < WALL_REACH && Math.abs(u * dz - v * dx) < Math.max(ASIDE, ahead * spread)
    })
  })
  // The grade's own nodes, asked again for every wing and every place beside this one.
  const asked = new Map<number, boolean>(), nodeKey = (x: number, z: number) => Math.round(x / cell) * 65536 + Math.round(z / cell)
  const freeNode = (x: number, z: number): boolean => {
    const key = nodeKey(x, z)
    let is = asked.get(key)
    if (is === undefined) asked.set(key, is = free(x, z))
    return is
  }
  const wingsFitRoughly = (cx: number, cz: number, y: number, dx: number, dz: number, layout: WingLayout): boolean => {
    for (const [lat, fwd, r] of layout.flanks) {
      const wx = cx - dz * lat + dx * fwd, wz = cz + dx * lat + dz * fwd
      if (!free(wx, wz) || Math.abs(natural(wx, wz) - y) > MAX_GRADE_CUT) return false
      for (const [ox, oz] of [[r, 0], [-r, 0], [0, r], [0, -r]] as const) {
        const px = wx + ox, pz = wz + oz
        if (!free(px, pz) || Math.abs(natural(px, pz) - y) > MAX_GRADE_CUT + 2.0) return false
      }
    }
    return true
  }

  // Search near the harbour first; widen out along the coast only when roads or the harbour's own
  // graded bank claim the inner shore (#1251).
  const passes = [
    { from: NEAREST, to: FARTHEST, step: 8, arcStep: 8, minSea: LEAST_SEA },
    { from: NEAREST, to: FALLBACK_FARTHEST, step: 10, arcStep: 10, minSea: FALLBACK_SEA },
  ]
  for (const pass of passes) {
    const seen = new Set<number>()
    const ahead: Needs = { shore: WATER_FROM, wall: WALL, sea: pass.minSea }, beside: Needs = { shore: WATER_FROM * 0.75, wall: WALL, sea: 0 }
    const places: { cx: number; cz: number; y: number; way: number; sea: number; slope: number; cut: number }[] = []
    for (let out = pass.from; out <= pass.to; out += pass.step) {
      working?.()
      const around = Math.round(2 * Math.PI * out / pass.arcStep)
      for (let k = 0; k < around; k++) {
        const a = k * 2 * Math.PI / around
        const cx = snap(court.x + out * Math.cos(a)), cz = snap(court.z + out * Math.sin(a))
        const key = nodeKey(cx, cz)
        if (seen.has(key)) continue
        seen.add(key)
        const h = natural(cx, cz)
        if (h < sea + LOWEST || h > sea + HIGHEST || !freeNode(cx, cz)) continue
        if (standing.some(s => (s.x - cx) ** 2 + (s.z - cz) ** 2 < (PAD_LEVEL + 10 + s.r) ** 2
          && s.parts.some(p => (p.x - cx) ** 2 + (p.z - cz) ** 2 < (PAD_LEVEL + 10) ** 2))) continue

        // Refuse cliff-foot pockets immediately: gentle coastal slopes only (#1251).
        let rise16 = 0, rise28 = 0
        for (let i = 0; i < 12; i++) {
          const ang = i * Math.PI / 6
          const cA = Math.cos(ang), sA = Math.sin(ang)
          rise16 = Math.max(rise16, natural(cx + 16 * cA, cz + 16 * sA) - h)
          rise28 = Math.max(rise28, natural(cx + 28 * cA, cz + 28 * sA) - h)
        }
        if (rise16 > MAX_RISE_16 || rise28 > MAX_RISE_28) continue

        // Pre-filter bearings that actually look toward sea water before building fastPad.
        const seaWays: number[] = []
        for (let way = 0; way < RING; way += 2) {
          const { dx, dz } = ways[way]
          // The sea first: four heights, where the base takes a walk round all of it.
          if ((
            natural(cx + dx * 32, cz + dz * 32) < sea
            || natural(cx + dx * 56, cz + dz * 56) < sea
            || natural(cx + dx * 88, cz + dz * 88) < sea
            || natural(cx + dx * 124, cz + dz * 124) < sea
          ) && !baseBlocked(cx, cz, dx, dz)) seaWays.push(way)
        }
        if (!seaWays.length) continue

        for (const cut of CUTS) {
          const y = h + cut
          if (y < sea + LOWEST || Math.abs(h - y) > MOST_CUT) continue
          const ground = fastPad(world, cx, cz, y)
          const padStats = gradeEarthworkStats(natural, ground, cx, cz, PAD_LEVEL + PAD_TAPER, cell)
          if (padStats.maxCut > MAX_GRADE_CUT || padStats.maxSlope > MAX_BANK_SLOPE) continue
          const tryWay = (way: number): number => {
            const { dx, dz } = ways[way]
            const camY = arrivalChaseCamY(ground, cx, cz, y, dx, dz)
            if (camY === null) return -1
            const c = seaFromChaseCamera(ground, cx, cz, y, dx, dz, sea, bend, true, camY, dx, dz, ahead)
            if (!c || c.shown < pass.minSea || c.shore < WATER_FROM || c.wall >= WALL) return -1
            const left = ways[(way - CONE + RING) % RING], right = ways[(way + CONE) % RING]
            const l = seaFromChaseCamera(ground, cx, cz, y, dx, dz, sea, bend, true, camY, left.dx, left.dz, beside)
            if (!l || l.wall >= WALL || l.shore < WATER_FROM * 0.75) return -1
            const r = seaFromChaseCamera(ground, cx, cz, y, dx, dz, sea, bend, true, camY, right.dx, right.dz, beside)
            if (!r || r.wall >= WALL || r.shore < WATER_FROM * 0.75) return -1
            // Check wide desktop horizontal FOV (+-45 deg) so no cliff wall enters the frame edge.
            const wLeft = ways[(way - WIDE_CONE + RING) % RING], wRight = ways[(way + WIDE_CONE) % RING]
            const wl = seaFromChaseCamera(ground, cx, cz, y, dx, dz, sea, bend, true, camY, wLeft.dx, wLeft.dz)
            const wr = seaFromChaseCamera(ground, cx, cz, y, dx, dz, sea, bend, true, camY, wRight.dx, wRight.dz)
            if (!wl || !wr || wl.wall >= WIDE_WALL || wr.wall >= WIDE_WALL) return -1
            const avg = (c.shown + l.shown + r.shown) / 3
            if (avg < pass.minSea) return -1
            return laneDrives(ground, { x: cx, z: cz }, -dx, -dz, 40) ? avg : -1
          }
          let bestWay = -1, bestShown = 0
          for (const way of seaWays) {
            const avg = tryWay(way)
            if (avg > bestShown) { bestWay = way; bestShown = avg }
          }
          if (bestWay >= 0) {
            for (const delta of [-1, 1]) {
              const neighbor = (bestWay + delta + RING) % RING
              if (baseBlocked(cx, cz, ways[neighbor].dx, ways[neighbor].dz)) continue
              const avg = tryWay(neighbor)
              if (avg > bestShown) { bestWay = neighbor; bestShown = avg }
            }
            places.push({ cx, cz, y, way: bestWay, sea: bestShown, slope: padStats.maxSlope, cut: padStats.maxCut })
          }
        }
      }
    }
    // Prefer open turquoise sea, gentle natural coastal banks, minimal earthwork, and proximity to the harbour.
    // Rounded to the thousandth so every player's machine picks the exact same landing.
    const worth = (p: typeof places[number], shown: number) =>
      Math.round((Math.min(shown, 4.5) - 1.4 * p.slope - 0.25 * p.cut - 0.008 * Math.hypot(p.cx - court.x, p.cz - court.z)) * 1000)
    places.sort((a, b) => worth(b, b.sea) - worth(a, a.sea))
    let checked = 0, floods = 0
    for (const p of places) {
      if (checked >= CLOSE_LOOKS || floods >= FLOODS) break
      working?.()
      const { cx, cz, y, way } = p, { dx, dz } = ways[way]
      for (const layout of WING_LAYOUTS) {
        if (!wingsFitRoughly(cx, cz, y, dx, dz, layout)) continue
        const grade = balconyGrade(cx, cz, y, dx, dz, layout, cell)
        if (!gradeSpares(world.data, grade, freeNode)) continue
        checked++
        // Verify on the exact heightfield triangles the grade will leave.
        const ground = sampleSiteGrade(world, grade)
        if (!padDiscFlat(ground, cx, cz)) continue
        const stats = gradeEarthworkStats(natural, ground, cx, cz, layout.radius, cell)
        if (stats.maxCut > MAX_GRADE_CUT || stats.maxSlope > MAX_BANK_SLOPE) continue
        const camY = arrivalChaseCamY(ground, cx, cz, y, dx, dz)
        if (camY === null) continue
        let shown = 0, centerShown = 0, open = true
        for (let k = -WIDE_CONE; k <= WIDE_CONE && open; k++) {
          const w = ways[(way + k + RING) % RING]
          const view = seaFromChaseCamera(ground, cx, cz, y, dx, dz, sea, bend, false, camY, w.dx, w.dz)
          if (!view) { open = false; break }
          const inCenter = Math.abs(k) <= CONE
          if (inCenter) {
            const minShore = k === 0 ? WATER_FROM : WATER_FROM * 0.75
            open = view.wall < WALL && view.shore >= minShore
            if (k === 0) centerShown = view.shown
            shown += view.shown / (2 * CONE + 1)
          } else {
            open = view.wall < WIDE_WALL
          }
        }
        if (!open || shown < pass.minSea || centerShown < pass.minSea) continue
        if (!laneDrives(ground, { x: cx, z: cz }, -dx, -dz, 40)) continue
        const spots = layout.spots
          .map(([lat, fwd]) => ({ x: cx - dz * lat + dx * fwd, z: cz + dx * lat + dz * fwd }))
          .filter(spot => free(spot.x, spot.z) && natural(spot.x, spot.z) > sea + 0.1 && standsLevel(ground, spot, y) && spotNormalOk(ground, spot.x, spot.z))
        if (spots.length < MAX_WORLD_VEHICLES || spots[0].x !== cx || spots[0].z !== cz) continue
        const landing: ShoreLanding = { grade, x: cx, y, z: cz, dx: -dx, dz: -dz, spots, sea: shown }
        floods++
        if (joins(landing)) return landing
        break
      }
    }
  }
  return null
}
