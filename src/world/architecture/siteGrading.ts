/**
 * Grade a space base's site for everything a driver needs, not only its plinth (#542).
 *
 * Measured on 60 bases across the ten planets (15 December 2026): worlds flattened only the
 * plinth disc (mean radius 36 m, 26 m taper) while ramp toes stand about 45 m out, so 91 of 119
 * ground-entry ramps had terrain over the lane, 22 by more than 2 m, and companion terraces were
 * buried up to 11.5 m or perched on 36 m pedestals. The bases could not be entered from the world.
 *
 * The rule, the cave approach rule applied to bases (caves/mouthApproach.ts):
 *  - every ground-entry ramp gets an approach lane from its toe out over open ground, level with
 *    the pad at the toe and blending to the natural ground at its far end, never steeper than
 *    MAX_APPROACH_GRADE, out to APPROACH_REACH metres or up to MAX_LANE when the ground needs it;
 *  - terrain under the low end of every ground ramp is cut below the ramp, never above it;
 *  - companion terraces (ground-level decks, plinths and domes away from the centre) sit on ground
 *    graded level with the pad;
 *  - cut and fill anywhere are held to MAX_CUT_FILL, and every graded edge falls to natural ground
 *    no steeper than SIDE_GRADE; a site that would need more is refused.
 *
 * Pure: no Three.js, DOM or Rapier, so it runs identically in workers, tests, hosts and guests.
 */
import { wrapCoord, wrapDelta } from '../../../shared/wrap'
import type { TerrainData } from '../terrain/generate'
import { length2D, smoothstep } from '../terrain/noise'
import type { HeightSampler } from '../terrain/sampler'
import { PAD_DECK_RADIUS } from '../terrain/roadConstants'
import { APPROACH_REACH, MAX_APPROACH_GRADE } from '../terrain/caves/mouthApproach'
import type { SpaceBasePlan } from './grammar'

/** Longest approach lane (m) a base may grade before its site is refused. */
export const MAX_LANE = 40
/** Most ground (m) grading may raise or remove at any point of a pad, lane or terrace. */
export const MAX_CUT_FILL = 10 // grammar.ts TERRACE_SKIRT is built from this and SIDE_GRADE
/** Steepest grade at which a graded edge falls back to natural ground: about 35 degrees. */
export const SIDE_GRADE = 0.7
/** Why sites were refused, counted for diagnosis (as caves/mouthApproach.ts counts its refusals). */
export const gradeRefusals: Record<string, number> = {}
const refuse = (why: string): null => { gradeRefusals[why] = (gradeRefusals[why] ?? 0) + 1; return null }

/** Extra width (m) each side of a ramp's own half width that its approach lane is graded. */
const LANE_SHOULDER = 2.5
const PLINTH_TAPER = 26

interface Lane {
  /** Toe of the ramp, world x/z, and the outward unit direction away from the base. */
  readonly x: number; readonly z: number; readonly dx: number; readonly dz: number
  readonly halfWidth: number
  /** Graded length (m) and the height change (m) from the pad to natural ground at its end. */
  readonly length: number; readonly rise: number
  readonly toeY?: number
  readonly sideTaper: number
}
interface Terrace { readonly x: number; readonly z: number; readonly r: number; readonly taper: number }
interface RampCut { readonly pts: readonly (readonly [number, number, number])[]; readonly halfWidth: number }

export interface SiteGrade {
  /** Where a driver arrives: a level disc on a lane, (dx, dz) pointing away from the ramp it faces. */
  readonly landing?: { x: number; z: number; y: number; radius: number; dx: number; dz: number }
  readonly cx: number; readonly cz: number; readonly y: number
  readonly plinthRadius: number; readonly plinthTaper: number
  readonly lanes: readonly Lane[]
  readonly terraces: readonly Terrace[]
  readonly cuts: readonly RampCut[]
  /** Farthest graded ground from the centre (m): what later passes must keep clear of. */
  readonly radius: number
}

type Local = (lx: number, lz: number) => [number, number]

/** The plan's ground features in its own frame: ramp toes with outward directions, and terraces. */
export function groundFeatures(plan: SpaceBasePlan): {
  ramps: { toe: [number, number]; dir: [number, number]; halfWidth: number; toeHeight?: number; pts: readonly (readonly [number, number, number])[] }[]
  terraces: { x: number; z: number; r: number }[]
} {
  const ramps: ReturnType<typeof groundFeatures>['ramps'] = []
  const terraces: ReturnType<typeof groundFeatures>['terraces'] = []
  for (const p of plan.primitives) {
    if (p.kind === 'ramp' && !p.terrainSeated && p.points.length >= 2 && (p.groundEntry || p.points[0][1] <= 1.5) && !p.openTip) {
      const a = p.points[0], b = p.points[1]
      const l = Math.hypot(a[0] - b[0], a[2] - b[2]) || 1
      ramps.push({ toe: [a[0], a[2]], dir: [(a[0] - b[0]) / l, (a[2] - b[2]) / l], halfWidth: p.halfWidth, toeHeight: p.groundEntry ? a[1] : undefined, pts: p.points })
    } else if (p.kind === 'spire' && p.y === 0 && plan.palette.id === 'moon') {
      // The freestanding lunar masts are outside the central plinth. Grade the full
      // fin footprint and refuse a shelf that would leave either on a cliff edge.
      terraces.push({ x: p.x, z: p.z, r: p.baseRadius * 1.5 })
    } else if ((p.kind === 'deck' || p.kind === 'plinth' || p.kind === 'dome') && p.y < 1.5 && Math.hypot(p.x, p.z) > 1) {
      const r = p.kind === 'plinth' ? p.topRadius : p.radius
      terraces.push({ x: p.x, z: p.z, r })
    }
  }
  return { ramps, terraces }
}

/** Farthest a base's grading can reach from its centre (m), whatever its yaw. */
export function maxGradeReach(plan: SpaceBasePlan, plinthRadius: number): number {
  const f = groundFeatures(plan)
  let r = plinthRadius > 0 ? plinthRadius + PLINTH_TAPER : 0
  for (const ramp of f.ramps) r = Math.max(r, Math.hypot(ramp.toe[0], ramp.toe[1]) + MAX_LANE + ramp.halfWidth + LANE_SHOULDER + MAX_CUT_FILL / SIDE_GRADE)
  for (const t of f.terraces) r = Math.max(r, Math.hypot(t.x, t.z) + t.r + 3 + MAX_CUT_FILL / SIDE_GRADE)
  return r
}

/**
 * The grading a base needs at (cx, cz), pad height y, turned by yaw, or null when the site would
 * need more than the limits allow (cliffs, or cut and fill beyond MAX_CUT_FILL).
 */
export function planSiteGrade(
  s: HeightSampler, plan: SpaceBasePlan, cx: number, cz: number, y: number, yaw: number, plinthRadius: number,
  /** False where grading would disturb something placed earlier: a road, a liquid, a structure. */
  groundFree: (x: number, z: number) => boolean = () => true,
): SiteGrade | null {
  const c = Math.cos(yaw), sn = Math.sin(yaw)
  // Local to world, as SpaceBaseSystem places the base (root.rotation.y = yaw).
  const toW: Local = (lx, lz) => [cx + lx * c + lz * sn, cz - lx * sn + lz * c]
  const dirW = (dx: number, dz: number): [number, number] => [dx * c + dz * sn, -dx * sn + dz * c]
  const f = groundFeatures(plan)
  const lanes: Lane[] = []
  const plinthTaper = plinthRadius > 0 ? PLINTH_TAPER : 0
  let radius = plinthRadius + plinthTaper
  for (const ramp of f.ramps) {
    const [x, z] = toW(ramp.toe[0], ramp.toe[1])
    const [dx, dz] = dirW(ramp.dir[0], ramp.dir[1])
    // Shortest lane whose blend from the pad to natural ground keeps within the grade limit. The
    // blend is a smoothstep, steepest at 1.5 times its mean slope.
    const toeY = ramp.toeHeight === undefined ? y : y + ramp.toeHeight
    let chosen: Lane | null = null, why = 'lane too steep'
    for (let length = APPROACH_REACH; length <= MAX_LANE && !chosen; length += 4) {
      const rise = s.heightAt(x + dx * length, z + dz * length) - toeY
      if (Math.abs(rise) * 1.5 / length > MAX_APPROACH_GRADE) continue
      // Cut and fill along the lane and across it, against the profile.
      let worst = 0
      for (let u = 0; u <= length && worst <= MAX_CUT_FILL; u += 2) {
        const t = u / length, h = toeY + rise * t * t * (3 - 2 * t)
        for (const side of [-1, 0, 1]) {
          const w = side * (ramp.halfWidth + LANE_SHOULDER)
          const px = x + dx * u - dz * w, pz = z + dz * u + dx * w
          worst = Math.max(worst, Math.abs(s.heightAt(px, pz) - h))
          if (u % 4 === 0 && !groundFree(px, pz)) return refuse('lane over a road, liquid or structure')
        }
      }
      if (worst > MAX_CUT_FILL) { why = 'lane cut or fill'; continue }
      chosen = { x, z, dx, dz, halfWidth: ramp.halfWidth, length, rise, toeY, sideTaper: Math.max(6, worst / SIDE_GRADE) }
    }
    if (!chosen) return refuse(why)
    lanes.push(chosen)
    radius = Math.max(radius, Math.hypot(x - cx, z - cz) + chosen.length + 8 + chosen.halfWidth + LANE_SHOULDER + chosen.sideTaper)
  }
  const terraces: Terrace[] = []
  for (const t of f.terraces) {
    const [x, z] = toW(t.x, t.z)
    let worst = 0
    for (let k = 0; k <= 12; k++) {
      const rr = k === 12 ? 0 : t.r + 3
      const a = (k / 12) * Math.PI * 2
      worst = Math.max(worst, Math.abs(s.heightAt(x + Math.cos(a) * rr, z + Math.sin(a) * rr) - y))
    }
    if (worst > MAX_CUT_FILL) return refuse('terrace cut or fill')
    if (!groundFree(x, z)) return refuse('terrace over a road, liquid or structure')
    const taper = Math.max(8, worst / SIDE_GRADE)
    terraces.push({ x, z, r: t.r + 3, taper })
    radius = Math.max(radius, Math.hypot(x - cx, z - cz) + t.r + 3 + taper)
  }
  const cuts: RampCut[] = f.ramps.map(r => ({
    pts: r.pts.map(p => { const [x, z] = toW(p[0], p[2]); return [x, y + p[1], z] as const }),
    halfWidth: r.halfWidth,
  }))
  return { cx, cz, y, plinthRadius, plinthTaper, lanes, terraces, cuts, radius }
}

/**
 * Confirm the graded shoulders themselves miss protected features. Narrow road checks alone
 * permit the outer blend of an offset approach to cut into another road.
 */
export function gradeFitsFeatures(g: SiteGrade, groundFree: (x: number, z: number) => boolean): boolean {
  for (const lane of g.lanes) {
    const across = lane.halfWidth + LANE_SHOULDER + lane.sideTaper
    for (let u = -8; u < lane.length + 8; u += 4) {
      for (const side of [-1, -0.5, 0, 0.5, 1]) {
        const offset = side * across
        const x = lane.x + lane.dx * u - lane.dz * offset
        const z = lane.z + lane.dz * u + lane.dx * offset
        if (!groundFree(x, z)) return false
      }
    }
  }
  for (const t of g.terraces) {
    for (const r of [t.r, t.r + t.taper]) {
      const steps = Math.max(12, Math.ceil(2 * Math.PI * r / 4))
      for (let k = 0; k < steps; k++) {
        const a = k * 2 * Math.PI / steps
        if (!groundFree(t.x + Math.cos(a) * r, t.z + Math.sin(a) * r)) return false
      }
    }
  }
  return true
}

// The flat disc sits on triangles, not on a single sample at its centre.
// Include every vertex of each triangle under the disc, then blend into the
// planned approach. Check the whole blend before writing any heights.
const LANDING_BLEND = 10
/** Nearest a landing stands to its ramp (m). Level with the ramp's foot there, and with its lane further out. */
const LANDING_SETBACK = 12
/** Most (m) the ground may fall away at the foot of the ramp a landing faces. */
const MAX_LEDGE = 0.1
export function withLanding(s: HeightSampler, grade: SiteGrade, lane: Lane, setback: number, free: (x: number, z: number) => boolean): SiteGrade | null {
  const { x, y, z } = landingOn(grade, lane, setback)
  const { cell, size } = s.data
  const radius = PAD_DECK_RADIUS + cell * Math.SQRT2
  const reach = radius + LANDING_BLEND
  const result = { ...grade, landing: { x, z, y, radius, dx: lane.dx, dz: lane.dz },
    radius: Math.max(grade.radius, Math.hypot(x - grade.cx, z - grade.cz) + reach) }
  const first = (p: number) => Math.ceil((p - reach + size / 2) / cell) * cell - size / 2
  for (let u = first(x); u <= x + reach; u += cell) {
    for (let v = first(z); v <= z + reach; v += cell) {
      const d = Math.hypot(u - x, v - z)
      if (d > reach) continue
      if (!free(u, v)) return null
      const h = s.heightAt(u, v)
      const target = gradeHeight(result, u, v, Math.hypot(u - grade.cx, v - grade.cz), h, cell)
      if (Math.abs(h - target) > MAX_CUT_FILL) return null
    }
  }
  // A landing lower than its ramp took the ground from under the ramp's foot, and left a ledge to climb (#1119).
  const ground = sampleSiteGrade(s, result), foot = laneHeight(lane, grade.y, 0)
  if ([-1, 0, 1].some(side => foot - ground(lane.x - side * lane.halfWidth * lane.dz, lane.z + side * lane.halfWidth * lane.dx) > MAX_LEDGE)) return null
  return result
}

/** Where a landing `setback` metres out along a lane stands. */
export function landingOn(grade: SiteGrade, lane: Lane, setback: number): { x: number; y: number; z: number } {
  return { x: lane.x + lane.dx * setback, y: laneHeight(lane, grade.y, setback > LANDING_SETBACK ? setback : 0), z: lane.z + lane.dz * setback }
}

/** Height of a lane's profile `u` metres out from its ramp. */
function laneHeight(l: Lane, base: number, u: number): number {
  const t = Math.max(0, Math.min(1, u / l.length))
  return (l.toeY ?? base) + l.rise * t * t * (3 - 2 * t)
}

/** The strongest claim on the ground at (px, pz), d from the centre: the pad, a terrace or a lane. */
export function gradeAt(g: SiteGrade, px: number, pz: number, d = Math.hypot(px - g.cx, pz - g.cz)): { w: number; target: number; laneCore: boolean } {
  // A terrain-seated court can grade its approaches without flattening a central pad.
  let w = 0
  if (g.plinthRadius > 0) {
    w = d <= g.plinthRadius ? 1 : 1 - smoothstep(g.plinthRadius, g.plinthRadius + g.plinthTaper, d)
  }
  let target = g.y, laneCore = false
  for (const t of g.terraces) {
    if (Math.abs(px - t.x) > t.r + t.taper || Math.abs(pz - t.z) > t.r + t.taper) continue
    const e = Math.hypot(px - t.x, pz - t.z)
    const tw = e <= t.r ? 1 : 1 - smoothstep(t.r, t.r + t.taper, e)
    if (tw > w) { w = tw; target = g.y }
  }
  for (const l of g.lanes) {
    const u = (px - l.x) * l.dx + (pz - l.z) * l.dz
    if (u < -8 || u > l.length + 8) continue
    const lat = Math.abs(-(px - l.x) * l.dz + (pz - l.z) * l.dx)
    const core = l.halfWidth + LANE_SHOULDER
    let lw = lat <= core ? 1 : 1 - smoothstep(core, core + l.sideTaper, lat)
    if (u > l.length) lw *= 1 - smoothstep(l.length, l.length + 8, u)
    // A lane's own core always wins: where a terrace's graded disc overlapped it, the flat disc
    // left a 1.5 m step across the rising lane (#542).
    if (lw > w || lw === 1) {
      w = lw; target = laneHeight(l, g.y, u)
      laneCore = lw === 1
    }
  }
  return { w, target, laneCore }
}

function gradeHeight(g: SiteGrade, px: number, pz: number, d: number, h: number, cell: number): number {
  if (d > g.radius) return h
  // The landing overwrites every other grade inside the disc.
  const distance = g.landing ? length2D(px - g.landing.x, pz - g.landing.z) : Infinity
  if (g.landing && distance <= g.landing.radius) return g.landing.y
  const { w, target, laneCore } = gradeAt(g, px, pz, d)
  if (w > 0) h += (target - h) * w
  // Ground never stands above the low end of a ramp: cut it under the ramp's surface, by up to
  // a metre where the ramp is high and only a few centimetres at the toe, so the toe stays flush.
  // A lane's own core keeps its profile: cut beside a ramp running near it, the lane dipped
  // 1.5 m (an Alpine Spiral Skydeck approach).
  if (!laneCore) for (const r of g.cuts) {
    const reach = r.halfWidth + 1.5 + cell
    for (let k = 0; k + 1 < r.pts.length; k++) {
      const a = r.pts[k], b = r.pts[k + 1]
      if (a[1] - g.y > 4 && b[1] - g.y > 4) continue
      if (px < Math.min(a[0], b[0]) - reach || px > Math.max(a[0], b[0]) + reach
        || pz < Math.min(a[2], b[2]) - reach || pz > Math.max(a[2], b[2]) + reach) continue
      const sx = b[0] - a[0], sz = b[2] - a[2], len2 = sx * sx + sz * sz || 1
      const t = Math.max(0, Math.min(1, ((px - a[0]) * sx + (pz - a[2]) * sz) / len2))
      // A grid cell beyond the edge as well, so no uncut node lifts the ground at the ramp's edge.
      if (length2D(px - a[0] - t * sx, pz - a[2] - t * sz) > reach) continue
      const ry = a[1] + (b[1] - a[1]) * t
      h = Math.min(h, ry - Math.min(1, Math.max(0.05, (ry - g.y) * 0.5)))
    }
  }
  if (g.landing) {
    const { y, radius } = g.landing
    if (distance < radius + LANDING_BLEND) h = y + (h - y) * smoothstep(radius, radius + LANDING_BLEND, distance)
  }
  return h
}

/** Read the same heightfield triangles that will exist after the grade is written. */
export function sampleSiteGrade(s: HeightSampler, g: SiteGrade): (x: number, z: number) => number {
  const { size, cell, resolution, heights } = s.data
  const half = size * 0.5, period = resolution - 1
  const cache = new Map<number, number>()
  const node = (ix: number, iz: number): number => {
    const x = ix === period ? 0 : ix, z = iz === period ? 0 : iz
    const i = z * resolution + x
    const cached = cache.get(i)
    if (cached !== undefined) return cached
    const dx = wrapDelta(g.cx, x * cell - half, size), dz = wrapDelta(g.cz, z * cell - half, size)
    const value = Math.fround(gradeHeight(g, g.cx + dx, g.cz + dz, Math.hypot(dx, dz), heights[i], cell))
    cache.set(i, value)
    return value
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

/** All the ground a grade moves, as discs: its pad, its terraces, its landing, and each lane out to the end of its banks. */
export function gradedGround(g: SiteGrade): { x: number; z: number; r: number }[] {
  const discs = g.terraces.map(t => ({ x: t.x, z: t.z, r: t.r + t.taper }))
  if (g.plinthRadius > 0) discs.push({ x: g.cx, z: g.cz, r: g.plinthRadius + g.plinthTaper })
  if (g.landing) discs.push({ x: g.landing.x, z: g.landing.z, r: g.landing.radius + LANDING_BLEND })
  for (const l of g.lanes) {
    const across = l.halfWidth + LANE_SHOULDER + l.sideTaper, from = -8, to = l.length + 8, n = Math.ceil((to - from) / across)
    // Wide enough to hold the whole edge of the lane between one disc and the next.
    const step = (to - from) / n, r = Math.hypot(across, step / 2)
    for (let i = 0; i <= n; i++) discs.push({ x: l.x + l.dx * (from + step * i), z: l.z + l.dz * (from + step * i), r })
  }
  return discs
}

/** Writes a planned grading into the heightfield: pad, terraces and lanes, then the ramp cuts. */
export function applySiteGrade(data: TerrainData, g: SiteGrade): void {
  const n = data.resolution, period = n - 1, heights = data.heights
  visitGrade(data, g, (i, _x, _z, height) => { heights[i] = height })
  for (let i = 0; i < n; i++) {
    heights[i * n + period] = heights[i * n]
    heights[period * n + i] = heights[i]
  }
}

/**
 * Whether the grade moves no ground that this refuses, out to the end of its tapers. The level ground round a base
 * reached past everything that was checked, and tilted a road that ran beside it.
 */
export function gradeSpares(data: TerrainData, g: SiteGrade, free: (x: number, z: number) => boolean): boolean {
  return visitGrade(data, g, (i, x, z, height) => !(Math.abs(height - data.heights[i]) > 0.05 && !free(x, z)))
}

/** A part of a grade with a disc round all the ground it can move, a millimetre wider for rounding. */
interface GradePart { readonly x: number; readonly z: number; readonly r: number; readonly terrace?: Terrace; readonly lane?: Lane; readonly cut?: RampCut }

/** What moves ground in a grade, part by part: outside every disc gradeHeight gives back the height it was handed. */
function gradeParts(g: SiteGrade, cell: number): GradePart[] {
  const spare = 0.001, parts: GradePart[] = []
  if (g.plinthRadius > 0) parts.push({ x: g.cx, z: g.cz, r: g.plinthRadius + g.plinthTaper + spare })
  if (g.landing) parts.push({ x: g.landing.x, z: g.landing.z, r: g.landing.radius + LANDING_BLEND + spare })
  for (const terrace of g.terraces) parts.push({ x: terrace.x, z: terrace.z, r: terrace.r + terrace.taper + spare, terrace })
  for (const lane of g.lanes) {
    const middle = lane.length / 2
    parts.push({ x: lane.x + lane.dx * middle, z: lane.z + lane.dz * middle, r: Math.hypot(middle + 8, lane.halfWidth + LANE_SHOULDER + lane.sideTaper) + spare, lane })
  }
  for (const { pts, halfWidth } of g.cuts) for (let k = 0; k + 1 < pts.length; k++) {
    const a = pts[k], b = pts[k + 1]
    if (a[1] - g.y > 4 && b[1] - g.y > 4) continue // As gradeHeight leaves it out.
    parts.push({ x: (a[0] + b[0]) / 2, z: (a[2] + b[2]) / 2, r: Math.hypot(b[0] - a[0], b[2] - a[2]) / 2 + halfWidth + 1.5 + cell + spare, cut: { pts: [a, b], halfWidth } })
  }
  return parts
}

/**
 * Every height sample a grade can move, with the height it gives. Stops, and says so, where `visit` answers false. Most of
 * the circle round a district is ground between its roads that nothing moves, so each row asks only the parts that cross it.
 */
function visitGrade(data: TerrainData, g: SiteGrade, visit: (i: number, x: number, z: number, height: number) => boolean | void): boolean {
  const n = data.resolution, size = data.size, half = size * 0.5, cell = data.cell
  const heights = data.heights, period = n - 1
  const steps = Math.ceil(g.radius / cell) + 1
  const ix0 = Math.round((wrapCoord(g.cx, size) + half) / cell)
  const iz0 = Math.round((wrapCoord(g.cz, size) + half) / cell)
  const parts = gradeParts(g, cell)
  for (let dzi = -steps; dzi <= steps; dzi++) {
    const iz = ((iz0 + dzi) % period + period) % period
    const wz = -half + iz * cell
    const ddz = wrapDelta(g.cz, wz, size) // wz - cz
    const across = parts.filter(p => Math.abs(g.cz + ddz - p.z) <= p.r)
    if (!across.length) continue
    let west = Infinity, east = -Infinity
    for (const p of across) { west = Math.min(west, p.x - p.r); east = Math.max(east, p.x + p.r) }
    // The middle sample is up to half a cell from the grade's own centre.
    const from = Math.max(-steps, Math.floor((west - g.cx) / cell) - 1), to = Math.min(steps, Math.ceil((east - g.cx) / cell) + 1)
    const row: SiteGrade = {
      ...g, terraces: across.flatMap(p => p.terrace ?? []), lanes: across.flatMap(p => p.lane ?? []), cuts: across.flatMap(p => p.cut ?? []),
    }
    for (let dxi = from; dxi <= to; dxi++) {
      const ix = ((ix0 + dxi) % period + period) % period
      const wx = -half + ix * cell
      const ddx = wrapDelta(g.cx, wx, size) // wx - cx
      const d = Math.hypot(ddx, ddz)
      if (d > g.radius) continue
      const px = g.cx + ddx, pz = g.cz + ddz
      const i = iz * n + ix
      if (visit(i, px, pz, gradeHeight(row, px, pz, d, heights[i], cell)) === false) return false
    }
  }
  return true
}
