import { MAX_WORLD_VEHICLES } from '../../../shared/params'
import { ARRIVAL_SLOT_RADIUS, slotsWithin } from '../terrain/arrivalSlots'
import type { HeightSampler } from '../terrain/sampler'
import { PAD_DECK_RADIUS } from '../terrain/roadConstants'
import { isClearOfDrivables, MAX_DRIVABLE_RAMP_TAN, type ArchPrimitive, type AvenueSpec, type SpaceBasePlan } from './grammar'
import { gradeFitsFeatures, gradeSpares, groundFeatures, landingOn, planSiteGrade, sampleSiteGrade, withLanding, type SiteGrade } from './siteGrading'

import { ribbonEdges, skybridgeCenterline } from './roadRibbon'
import { resolveRoads, type ResolvedRoad } from './roadLanding'
import { anchorRampPointsToTerrain } from './rampGrounding'

export type ExpandSpaceBase = (core: SpaceBasePlan, ground: (x: number, z: number) => number) => SpaceBasePlan | null

type Point = readonly [number, number, number]

/** Sample the occupied surfaces, in plan coordinates, without reserving the empty land between them. */
export function districtFootprintClear(
  plan: SpaceBasePlan, first: number,
  clear: (x: number, z: number, deckY?: number, entry?: boolean) => boolean,
  roadsOnly = false,
): boolean {
  const disk = (x: number, z: number, radius: number, y?: number): boolean => {
    if (!clear(x, z, y)) return false
    for (let r = Math.min(4, radius); r <= radius && r > 0; r = Math.min(radius, r + 4)) {
      const steps = Math.max(8, Math.ceil(Math.PI * 2 * r / 4))
      for (let i = 0; i < steps; i++) {
        const angle = i * 2 * Math.PI / steps
        if (!clear(x + r * Math.cos(angle), z + r * Math.sin(angle), y)) return false
      }
      if (r === radius) break
    }
    return true
  }
  const roads = roadsOnly ? resolveRoads(plan.primitives, 1) : undefined
  const ribbon = (authored: readonly Point[], halfWidth: number, closed: boolean, entry = false, road?: ResolvedRoad): boolean => {
    const points = road?.points ?? authored
    const { left, right } = road?.edges ?? ribbonEdges(points, halfWidth + 0.3, closed)
    const lerp = (a: Point, b: Point, t: number): Point =>
      [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t]
    for (let i = 0; i < points.length - (closed ? 0 : 1); i++) {
      const j = (i + 1) % points.length
      const a = points[i], b = points[j]
      const length = Math.hypot(b[0] - a[0], b[2] - a[2])
      if (length < 1e-4) continue
      const steps = Math.ceil(length / 1.5)
      if (road) {
        for (const [p, q, r] of road.sections[i]) {
          for (let k = 0; k <= steps; k++) {
            const t = k / steps
            const l = lerp(p, r, t), rowEnd = lerp(q, r, t)
            for (const across of [0, 0.25, 0.5, 0.75, 1]) {
              const [x, y, z] = lerp(l, rowEnd, across)
              if (!clear(x, z, y, entry)) return false
            }
          }
        }
        continue
      }
      for (let k = 0; k <= steps; k++) {
        const t = k / steps
        // The diagonal is where the two rendered triangles meet. Include it because the ribbon
        // surface can bend there when the inside edge holds its previous point.
        const l = lerp(left[i], left[j], t), r = lerp(right[i], right[j], t)
        const diagonal = lerp(left[i], right[j], t)
        for (const p of [l, lerp(l, diagonal, 0.5), diagonal, lerp(diagonal, r, 0.5), r]) {
          if (!clear(p[0], p[2], p[1], entry)) return false
        }
      }
    }
    return true
  }
  const primitiveClear = (p: ArchPrimitive, index: number): boolean => {
    if (roadsOnly && p.kind !== 'ramp' && p.kind !== 'overpass' && p.kind !== 'skybridge') return true
    const road = roads?.get(first + index)
    switch (p.kind) {
      case 'ramp': return ribbon(p.points, p.halfWidth, false, p.groundEntry || p.terrainSeated || (!p.openTip && (p.points[0]?.[1] ?? Infinity) <= 1.5), road)
      case 'avenue': return ribbon(p.points, p.halfWidth, false)
      case 'overpass': return ribbon(p.points, p.halfWidth, p.closed ?? false, false, road)
      case 'skybridge': return ribbon(skybridgeCenterline(p.from, p.to, p.halfWidth), p.halfWidth, false, false, road)
      case 'deck': return disk(p.x, p.z, p.radius, p.y)
      case 'dome':
      case 'onion-dome':
      case 'girih-rosette':
      case 'oasis-pool': return disk(p.x, p.z, p.radius)
      case 'minaret': return disk(p.x, p.z, p.baseRadius * 1.5)
      case 'spire': return disk(p.x, p.z, p.orreryRadius ?? p.baseRadius * 1.5)
      case 'shard': return disk(p.x, p.z, p.width * 0.5)
      case 'plinth': return disk(p.x, p.z, p.topRadius)
      case 'sail': return disk(p.x, p.z, p.mastRadius * 2, p.y + p.foot)
      case 'room': return disk(p.x, p.z, Math.hypot(p.length * 0.5, p.halfWidth + p.wallThickness))
      case 'arch': return disk(p.x, p.z, p.halfSpan + p.thickness + Math.abs(p.sweep))
      case 'ogee-arch': return disk(p.x, p.z, p.halfSpan + p.frameWidth + p.depth * 0.5)
    }
  }
  // District plans append primitives to the core, whose ground has already been assessed.
  return plan.primitives.slice(first).every(primitiveClear)
}

/** Check the terrain beneath the paving at wheel tracks, including across each section. */
function avenueFitsTerrain(avenue: AvenueSpec, height: (x: number, z: number) => number): boolean {
  const { left, right } = ribbonEdges(avenue.points, avenue.halfWidth, false)
  let previous: Point[] = []
  for (let i = 0; i < avenue.points.length; i++) {
    const a = left[i], b = right[i]
    const row = [0, 0.25, 0.5, 0.75, 1].map((t): Point => {
      const x = a[0] + (b[0] - a[0]) * t, z = a[2] + (b[2] - a[2]) * t
      return [x, height(x, z), z]
    })
    const slopeFits = (p: Point, q: Point) =>
      Math.abs(p[1] - q[1]) <= MAX_DRIVABLE_RAMP_TAN * Math.hypot(p[0] - q[0], p[2] - q[2]) + 0.08
    for (let j = 0; j < row.length; j++) {
      if (j && !slopeFits(row[j - 1], row[j])) return false
      if (i && !slopeFits(previous[j], row[j])) return false
    }
    previous = row
  }
  return true
}

/** How far out from a ramp a landing may stand (m), nearest first. */
const LANDING_SETBACKS = [12, 18, 24, 30, 36]
/** Nothing of the base stands or hangs within this of a landing's middle (m): its disc and a truck beside it. */
const LANDING_ROOM = 10
/** Nearest anything over the driver's eye line stands in the view ahead (m). */
const LANDING_VIEW = 14, EYE_HEIGHT = 3
/** Half that view's width per metre ahead. */
export const VIEW_SPREAD = Math.tan(22 * Math.PI / 180)
/** Room round each place a landing keeps for a vehicle (m), and how many it has as near as a pad has them. */
const SPOT_ROOM = 5.5, SPOTS_NEAR = 8
/** Beside and behind the first arrival, never ahead of it, where the ramp starts. */
const LANDING_REACH = 34
const landingSlots = slotsWithin(LANDING_REACH).filter(slot => slot.z >= 0)
const nearSlots = landingSlots.filter(slot => Math.hypot(slot.x, slot.z) <= ARRIVAL_SLOT_RADIUS).length

type Landed = { grade: SiteGrade; spots: { x: number; z: number }[]; open: boolean }
/** Whether a landing has a side with open country to face, on the ground as its base would leave it (#1119). */
export type Opens = (height: (x: number, z: number) => number, at: { x: number; z: number }, standing: readonly Standing[]) => boolean
export type Standing = { x: number; z: number; top: number }
/** Solid parts that stand close together, all of them within `r` of the middle. */
export interface StandingSquare { readonly x: number; readonly z: number; readonly r: number; readonly parts: readonly Standing[] }

/** A harbour stands in thousands of parts. In squares, whatever passes a square by need not ask each part in it. */
export function inSquares(standing: readonly Standing[], side = 12): StandingSquare[] {
  const squares = new Map<string, Standing[]>()
  for (const p of standing) {
    const key = `${Math.floor(p.x / side)},${Math.floor(p.z / side)}`, square = squares.get(key)
    if (square) square.push(p); else squares.set(key, [p])
  }
  // The millimetre is for rounding: a square is only ever passed by when all of its parts are.
  return [...squares.values()].map(parts => {
    const x = (Math.floor(parts[0].x / side) + 0.5) * side, z = (Math.floor(parts[0].z / side) + 0.5) * side
    return { x, z, r: side * Math.SQRT1_2 + 0.001, parts }
  })
}

/** Every solid part of a plan, with its height above the pad where it has one to drive or stand under. */
export function standingParts(plan: SpaceBasePlan, place: (x: number, z: number) => readonly [number, number], ground: number): Standing[] {
  const parts: Standing[] = []
  districtFootprintClear({ ...plan, primitives: plan.primitives.filter(p => p.kind !== 'avenue') }, 0, (lx, lz, y) => {
    const [x, z] = place(lx, lz)
    parts.push({ x, z, top: y === undefined ? Infinity : ground + y })
    return true
  })
  return parts
}

/** Whether anything stands over, beside or in the face of a driver who lands here facing back along (dx, dz), with this much to spare (m). */
export const inTheWay = (standing: readonly Standing[], { x, y, z }: { x: number; y: number; z: number }, dx: number, dz: number, spare = 0): boolean =>
  standing.some(p => {
    const u = p.x - x, v = p.z - z
    if (Math.abs(u) > LANDING_VIEW + spare || Math.abs(v) > LANDING_VIEW + spare) return false
    const d = Math.hypot(u, v), ahead = -(u * dx + v * dz)
    return d < LANDING_ROOM + spare ? p.top > y + 0.5
      : d < LANDING_VIEW + spare && p.top > y + EYE_HEIGHT && ahead > 0 && Math.abs(u * dz - v * dx) < ahead * VIEW_SPREAD
  })

/**
 * Whether any ground at all could give this base a landing. The Star Pavilion's walls stand in the way of its one ramp,
 * so without its district it has none, and public Desert spent seconds asking 500 places one by one.
 */
export function givesLanding(plan: SpaceBasePlan): boolean {
  const standing = standingParts(plan, (x, z) => [x, z], 0)
  return groundFeatures(plan).ramps.some(({ toe, dir: [dx, dz] }) => LANDING_SETBACKS.some(setback =>
    // Higher than every deck, whatever the ground does: only walls and domes still count.
    !inTheWay(standing, { x: toe[0] + dx * setback, y: Number.MAX_VALUE, z: toe[1] + dz * setback }, dx, dz)))
}

/**
 * Choose where a driver arrives (#1104, #1119): on the lane of whichever ramp gives, nearest to it, open sky, a
 * clear view ahead and level places for a full room. The first ramp used to be taken unseen, which set the
 * Glacial arrival under its spiral's own ring road and the Desert one between a dome and a raised road. A landing
 * with open country on one side comes before a nearer one between the base and a cliff.
 */
function planLanding(
  sampler: HeightSampler, plan: SpaceBasePlan, site: SiteGrade, toWorld: (x: number, z: number) => [number, number],
  groundFree: (x: number, z: number) => boolean, reachable: (x: number, z: number) => boolean, opens: Opens,
): Landed | null {
  const standing = standingParts(plan, toWorld, site.y)
  // Flush pavement blocks no sightline, but a district can pave the very lane we
  // would otherwise choose. Check the whole disc against the road in world space.
  const avenues = plan.primitives.filter(p => p.kind === 'avenue').map(p => ({
    ...p, points: p.points.map(([u, h, v]): Point => {
      const [x, z] = toWorld(u, v)
      return [x, h, z]
    }),
  }))
  let shut: Landed | null = null
  for (const setback of LANDING_SETBACKS) for (const lane of site.lanes) {
    const { dx, dz, length } = lane
    if (!reachable(lane.x + dx * (length + 8), lane.z + dz * (length + 8))) continue
    // What stands in the way is far cheaper to ask than what the ground would need.
    const at = landingOn(site, lane, setback), { x, y, z } = at
    if (!isClearOfDrivables(x, z, PAD_DECK_RADIUS, avenues)) continue
    if (inTheWay(standing, at, dx, dz)) continue
    const grade = withLanding(sampler, site, lane, setback, groundFree)
    if (!grade) continue
    const height = sampleSiteGrade(sampler, grade)
    if (!laneDrives(height, at, dx, dz, setback)) continue
    const near = LANDING_REACH + SPOT_ROOM
    const beside = standing.filter(p => p.top > y + 0.5 && Math.abs(p.x - x) < near && Math.abs(p.z - z) < near)
    const spots: Landed['spots'] = []
    for (const [i, slot] of landingSlots.entries()) {
      // Nearest first: stop as soon as too few of the near ones are left.
      if (spots.length + Math.max(0, nearSlots - i) < SPOTS_NEAR) break
      const spot = { x: x + slot.x * dz + slot.z * dx, z: z - slot.x * dx + slot.z * dz }
      if (!spots.length || (!beside.some(p => (p.x - spot.x) ** 2 + (p.z - spot.z) ** 2 < SPOT_ROOM ** 2)
        && isClearOfDrivables(spot.x, spot.z, SPOT_ROOM, avenues)
        && groundFree(spot.x, spot.z) && standsLevel(height, spot, y))) spots.push(spot)
    }
    // One for every vehicle a world holds.
    if (spots.length < MAX_WORLD_VEHICLES) continue
    if (opens(height, at, standing)) return { grade, spots, open: true }
    shut ??= { grade, spots, open: false }
  }
  return shut
}

/** Whether both wheel tracks can climb this far from a landing, back along (dx, dz). Two Desert worlds set you down under a 10 m bank (#1119). */
export function laneDrives(height: (x: number, z: number) => number, { x, z }: { x: number; z: number }, dx: number, dz: number, setback: number): boolean {
  const step = 2
  return [-1.2, 1.2].every(side => {
    const on = (k: number) => height(x - dx * k + dz * side, z - dz * k - dx * side)
    let last = on(0)
    for (let k = step; k <= setback; k += step) {
      const next = on(k)
      if (Math.abs(next - last) > MAX_DRIVABLE_RAMP_TAN * step + 0.08) return false
      last = next
    }
    return true
  })
}

const wheelSamples = [[3, 0], [-3, 0], [0, 3], [0, -3], [2, 2], [2, -2], [-2, 2], [-2, -2]]
/** Whether a vehicle set down here rests as it was placed, on ground about as high as the landing. */
export function standsLevel(height: (x: number, z: number) => number, { x, z }: { x: number; z: number }, landing: number): boolean {
  const floor = height(x, z)
  if (Math.abs(floor - landing) > 1.5) return false
  // Level where it stands, and no bump or hollow under any wheel.
  if (Math.hypot(height(x + 1, z) - floor, height(x, z + 1) - floor) > 0.1) return false
  let low = floor, high = floor
  for (const [u, v] of wheelSamples) {
    const h = height(x + u, z + v)
    low = Math.min(low, h)
    high = Math.max(high, h)
    if (!(high - low < 0.4)) return false
  }
  return true
}

/** Fit one candidate on its actual terrain. The caller may try another pose without mutating the heightfield. */
export function planDistrictSite(
  sampler: HeightSampler, core: SpaceBasePlan, expand: ExpandSpaceBase,
  cx: number, cz: number, targetY: number, yaw: number, plinthRadius: number,
  groundFree: (x: number, z: number) => boolean = () => true,
  /** Fit an arrival too, on a lane that ends on ground this accepts. */
  reachable?: (x: number, z: number) => boolean, opens: Opens = () => true,
): { plan: SpaceBasePlan; grade: SiteGrade; spots?: Landed['spots']; open?: boolean } | null {
  const c = Math.cos(yaw), sn = Math.sin(yaw)
  const toWorld = (x: number, z: number): [number, number] => [cx + x * c + z * sn, cz - x * sn + z * c]
  const plan = expand(core, (x, z) => sampler.heightAt(...toWorld(x, z)) - targetY)
  if (!plan) return null
  if (!districtFootprintClear(plan, core.primitives.length, (x, z) => groundFree(...toWorld(x, z)))) return null
  const site = planSiteGrade(sampler, plan, cx, cz, targetY, yaw, plinthRadius, groundFree)
  if (!site || !gradeFitsFeatures(site, groundFree)) return null
  const landed: Landed | { grade: SiteGrade; spots?: undefined; open?: undefined } | null = reachable
    ? planLanding(sampler, plan, site, toWorld, groundFree, reachable, opens) : { grade: site }
  if (!landed || (reachable && !gradeSpares(sampler.data, site, groundFree))) return null
  const { grade, spots, open } = landed
  const gradeHeight = sampleSiteGrade(sampler, grade)
  const localGrade = (x: number, z: number): number => gradeHeight(...toWorld(x, z)) - targetY
  if (plan.primitives.some(p => p.kind === 'avenue' && !avenueFitsTerrain(p, localGrade))) return null
  const anchored = {
    ...plan,
    primitives: plan.primitives.map(p => {
      if (p.kind !== 'ramp' || p.terrainSeated) return p
      const groundEntry = p.groundEntry || (!p.openTip && (p.points[0]?.[1] ?? Infinity) <= 1.5)
      return { ...p, groundEntry, points: anchorRampPointsToTerrain(p.points, p.halfWidth, localGrade, groundEntry) }
    }),
  }
  const roadClear = districtFootprintClear(anchored, 0, (x, z, y, entry) => {
    if (y === undefined) return true
    // The anchored toe deliberately starts just inside the terrain. All grades above it still
    // have to clear the actual heightfield, including each inherited ramp.
    return localGrade(x, z) <= y + (entry ? 0.35 : 0.08)
  }, true)
  return roadClear ? { plan, grade, spots, open } : null
}
