import { addAvenueGateway, addDistrictLandmark, type DistrictStyle } from './districtOrnament'
import { ribbonEdges } from './roadRibbon'
import {
  archRng, isClearOfDrivables, range,
  type ArchPrimitive, type DeckSpec, type OverpassSpec, type RailGap, type RampSpec, type SpaceBasePlan,
} from './grammar'

type Point = readonly [number, number, number]

interface DistrictShape {
  readonly form: 'fold' | 'oval' | 'crescent'
  readonly reach: number
  readonly spread: number
  readonly lift: number
  readonly satellites: readonly (-1 | 1)[]
}

/** The harbour's crescent is its whole road plan, so it takes no outer district. */
const SHAPES: Record<Exclude<DistrictStyle, 'tropic-harbour'>, DistrictShape> = {
  'arrival-court': { form: 'crescent', reach: 38, spread: 31, lift: 6, satellites: [1] },
  'mire-spire-atrium': { form: 'fold', reach: 48, spread: 29, lift: 6.0, satellites: [-1] },
  'geodesic-overpass': { form: 'oval', reach: 46, spread: 37, lift: 9, satellites: [-1, 1] },
  'spiral-skydeck': { form: 'fold', reach: 58, spread: 31, lift: 7.0, satellites: [1] },
  'pavilion-hangar': { form: 'crescent', reach: 42, spread: 35, lift: 6.3, satellites: [-1] },
  'celestial-onion-citadel': { form: 'oval', reach: 44, spread: 49, lift: 8, satellites: [1] },
  'oasis-colonnade-bridge': { form: 'crescent', reach: 57, spread: 24, lift: 5, satellites: [-1, 1] },
  'star-pavilion-biosphere': { form: 'fold', reach: 53, spread: 28, lift: 6.2, satellites: [1] },
  'ares-railhead': { form: 'crescent', reach: 44, spread: 33, lift: 6.4, satellites: [1] },
  'shard-crown': { form: 'crescent', reach: 44, spread: 33, lift: 6.4, satellites: [1] },
}

const HALF_WIDTH = 5.8
const SLAB = 1.10
const STATION_RADIUS = 12.5
const TAU = 2 * Math.PI
/** Space under a district road or station, for a vehicle and the columns (m). */
const GROUND_CLEARANCE = 6.0
/** Length kept level through a station, past its rim (m). */
const STATION_LEVEL = STATION_RADIUS + 2
/** Steepest a stepped road climbs. The entry ramps peak a little above this. */
const STEP_GRADE = 0.38
/** Share of a climb given to the vertical curve at each of its ends. */
const STEP_EASE = 0.25
/** Least height between the two roads where a fold crosses itself (m): clearance, slab and a margin. */
const CROSSING_GAP = GROUND_CLEARANCE + SLAB + 0.9
/** How far a satellite may stand above or below its junction (m), at the same grade over its short link. */
const SATELLITE_STEP = 3.5

/** A station's perimeter is its guard. A level ribbon inside it must leave the plaza open. */
function openStationRails(district: ArchPrimitive[], stations: readonly DeckSpec[]): void {
  const decks = stations.map(deck => ({
    deck,
    // Use the polygon's inscribed radius and leave room for the full rail thickness.
    inside: deck.radius * Math.cos(Math.PI / deck.sides) - 0.25,
  }))
  for (const [index, p] of district.entries()) {
    if ((p.kind !== 'ramp' && p.kind !== 'overpass') || !p.guardRails) continue
    const closed = p.kind === 'overpass' && !!p.closed
    const { rightVecs } = ribbonEdges(p.points, p.halfWidth, closed)
    const internal: RailGap[] = []
    const external: RailGap[] = []
    for (let i = 0; i < p.points.length - (closed ? 0 : 1); i++) {
      const j = (i + 1) % p.points.length
      for (const side of [-1, 1]) {
        // The emitter uses different midpoints for the curb and the inset handrail.
        for (const width of [p.halfWidth, p.halfWidth - 0.1]) {
          const edge = (k: number): Point => [
            p.points[k][0] + rightVecs[k][0] * side * width,
            p.points[k][1],
            p.points[k][2] + rightVecs[k][1] * side * width,
          ]
          const a = edge(i), b = edge(j)
          const covered = decks.some(({ deck, inside }) => [a, b].every(q =>
            Math.abs(q[1] - deck.y) <= 0.24 && Math.hypot(q[0] - deck.x, q[2] - deck.z) <= inside))
          const gap = { x: (a[0] + b[0]) / 2, z: (a[2] + b[2]) / 2, radius: 0.015 }
          const list = covered ? internal : external
          list.push(gap)
        }
      }
    }
    // Rail gaps are planar. A coincident exposed edge on a different level keeps its guard.
    const gaps = internal.filter(g =>
      external.every(q => Math.hypot(q.x - g.x, q.z - g.z) > g.radius))
    if (gaps.length) district[index] = { ...p, railGaps: [...(p.railGaps ?? []), ...gaps] }
  }
}

function solidFootprint(p: ArchPrimitive): { x: number; z: number; r: number } | undefined {
  switch (p.kind) {
    case 'deck':
    case 'dome':
    case 'oasis-pool':
      return { x: p.x, z: p.z, r: p.radius }
    case 'onion-dome':
      return { x: p.x, z: p.z, r: p.radius * (p.swell ?? 1.25) }
    case 'room':
      return { x: p.x, z: p.z, r: Math.hypot(p.halfWidth, p.length / 2) + p.wallThickness }
    case 'arch':
      return { x: p.x, z: p.z, r: Math.hypot(p.halfSpan, p.sweep) + p.thickness }
    case 'ogee-arch':
      return { x: p.x, z: p.z, r: Math.hypot(p.halfSpan + p.frameWidth, p.depth / 2) }
    case 'spire':
      return { x: p.x, z: p.z, r: p.baseRadius + Math.hypot(p.leanX ?? 0, p.leanZ ?? 0) + 1 }
    case 'minaret':
      return { x: p.x, z: p.z, r: p.baseRadius * 2.4 }
    case 'shard':
      return { x: p.x, z: p.z, r: p.width * 0.5 + 1 }
    default:
      return undefined
  }
}

function coreReach(plan: SpaceBasePlan): number {
  let reach = plan.footprintRadius
  for (const p of plan.primitives) {
    const solid = solidFootprint(p)
    if (solid) reach = Math.max(reach, Math.hypot(solid.x, solid.z) + solid.r)
    if (p.kind === 'plinth') reach = Math.max(reach, Math.hypot(p.x, p.z) + p.bottomRadius)
    if (p.kind === 'ramp' || p.kind === 'overpass' || p.kind === 'skybridge') {
      const points = p.kind === 'skybridge' ? [p.from, p.to] : p.points
      for (const q of points) reach = Math.max(reach, Math.hypot(q[0], q[2]) + p.halfWidth)
    }
  }
  return reach
}

interface Dock { readonly start: Point; readonly yaw: number; readonly endsAt: number }

/** Search outward from an existing raised rim, including the full link width, before spending a route on it. */
function findDock(plan: SpaceBasePlan, phase: number, reach: number, arrival: boolean): Dock | undefined {
  const decks = plan.primitives.filter((p): p is DeckSpec => p.kind === 'deck' && p.y > 2.8 && p.radius >= 9)
  for (const deck of decks.sort((a, b) => Math.hypot(b.x, b.z) - Math.hypot(a.x, a.z))) {
    if (arrival && deck.x > -30) continue
    const rest = plan.primitives.filter(p => p !== deck && !(p.kind === 'deck' && p.y < deck.y - 0.8))
    const solids = rest.flatMap(p => solidFootprint(p) ?? [])
    const outward = Math.atan2(deck.z, deck.x)
    const dist = deck.radius - 2.1
    for (let i = 0; i < 19; i++) {
      const yaw = outward + phase + (i % 2 ? 1 : -1) * Math.ceil(i / 2) * 0.13
      const dx = Math.cos(yaw), dz = Math.sin(yaw)
      const x = deck.x + dx * dist, z = deck.z + dz * dist
      const end = reach + 38 - (x * dx + z * dz)
      let clear = true
      for (let d = 0; d <= end && clear; d += 2) {
        const sx = x + dx * d, sz = z + dz * d
        clear = isClearOfDrivables(sx, sz, HALF_WIDTH + 0.5, rest, deck.y)
          && solids.every(s => Math.hypot(s.x - sx, s.z - sz) >= s.r + HALF_WIDTH + 0.5)
      }
      if (clear) return { start: [x, deck.y, z], yaw, endsAt: end }
    }
  }
  return undefined
}

interface GroundExit { readonly point: Point; readonly yaw: number; readonly lead: readonly Point[] }

/** Leave an existing ramp along its approach, then bend smoothly into a clear district bearing. */
function groundExit(plan: SpaceBasePlan, reach: number): GroundExit | undefined {
  for (const entry of plan.primitives) {
    if (entry.kind !== 'ramp' || entry.openTip || entry.points.length < 2 ||
      (!entry.groundEntry && !entry.terrainSeated && entry.points[0][1] > 1.5)) continue
    const [toe, uphill] = entry.points
    const heading = Math.atan2(toe[2] - uphill[2], toe[0] - uphill[0])
    const rest = plan.primitives.filter(p => p !== entry &&
      !(p.kind === 'ramp' && p.terrainSeated && !p.guardRails))
    const solids = rest.flatMap(p => p.kind === 'deck' && p.y < 0.65 ? [] : solidFootprint(p) ?? [])
    // Ground approaches may merge at grade. Test the raised ribbons, rather than their
    // extended approach reservations, and leave room for solid structures on both verges.
    const ribbons = rest.map(p => p.kind === 'ramp' ? { ...p, openTip: true } : p)
    const clear = ([x, , z]: Point) => isClearOfDrivables(x, z, HALF_WIDTH, ribbons)
      && solids.every(s => Math.hypot(s.x - x, s.z - z) > s.r + HALF_WIDTH)
    for (const turn of [0, 0.32, -0.32, 0.58, -0.58, 0.92, -0.92, 1.28, -1.28]) {
      const yaw = heading + turn
      const dx = Math.cos(yaw), dz = Math.sin(yaw)
      const lead = straight(toe, [toe[0] + 10 * Math.cos(heading), toe[1], toe[2] + 10 * Math.sin(heading)], 0, 0)
      const base = lead[lead.length - 1]
      if (turn) {
        const radius = Math.sign(turn) * 25
        const steps = Math.ceil(Math.abs(turn * radius) / 2)
        for (let i = 1; i <= steps; i++) {
          const a = heading + turn * i / steps
          lead.push([base[0] + radius * (Math.sin(a) - Math.sin(heading)), toe[1],
            base[2] + radius * (Math.cos(heading) - Math.cos(a))])
        }
      }
      if (!lead.slice(3).every(clear)) continue
      const point = lead[lead.length - 1]
      const exitLength = reach - (point[0] * dx + point[2] * dz) + 15
      let open = true
      for (let d = 2; d <= exitLength && open; d += 2) {
        open = clear([point[0] + dx * d, point[1], point[2] + dz * d])
      }
      if (open) return { point, yaw, lead }
    }
  }
  return undefined
}

function straight(from: Point, to: Point, flatStart: number, flatEnd: number): Point[] {
  const length = Math.hypot(to[0] - from[0], to[2] - from[2])
  const n = Math.ceil(length / 2)
  return Array.from({ length: n + 1 }, (_, i): Point => {
    const t = i / n
    const gradeT = Math.max(0, Math.min(1, (length * t - flatStart) / (length - flatStart - flatEnd)))
    const rise = gradeT * gradeT * (3 - 2 * gradeT)
    return [from[0] + (to[0] - from[0]) * t, from[1] + (to[1] - from[1]) * rise, from[2] + (to[2] - from[2]) * t]
  })
}

/** The part of a district that is the same on any ground, so a search over many poses works it out once. */
interface Frame {
  readonly style: DistrictStyle
  readonly reach: number
  readonly dock?: Dock
  readonly exit?: GroundExit
  readonly yaw: number
  readonly a: number
  readonly b: number
  readonly shear: number
  /** Random draws spent here. The landmarks go on from this point in the same sequence. */
  readonly draws: number
}
const frames = new WeakMap<SpaceBasePlan, Frame>()

function districtFrame(plan: SpaceBasePlan, style: Exclude<DistrictStyle, 'tropic-harbour'>): Frame {
  const known = frames.get(plan)
  if (known?.style === style) return known
  const shape = SHAPES[style]
  const random = archRng(plan.seed ^ 0x32bdf65)
  let draws = 0
  const next = () => { draws++; return random() }
  const reach = coreReach(plan)
  const dock = findDock(plan, range(next, -0.12, 0.12), reach, style === 'arrival-court')
  const exit = dock ? undefined : groundExit(plan, reach)
  const yaw = dock?.yaw ?? exit?.yaw ?? (style === 'arrival-court' ? Math.PI : range(next, -Math.PI, Math.PI))
  const a = shape.reach * range(next, 0.95, 1.08)
  const b = shape.spread * range(next, 0.94, 1.08)
  const shear = range(next, -0.19, 0.19) * b
  const frame = { style, reach, dock, exit, yaw, a, b, shear, draws }
  frames.set(plan, frame)
  return frame
}

/** A constant grade with a vertical curve at each end, so a climb uses the whole run it has. */
function easedClimb(t: number): number {
  if (t <= 0) return 0
  if (t >= 1) return 1
  const curve = 2 * STEP_EASE * (1 - STEP_EASE)
  if (t < STEP_EASE) return t * t / curve
  if (t > 1 - STEP_EASE) return 1 - (1 - t) ** 2 / curve
  return (t - STEP_EASE / 2) / (1 - STEP_EASE)
}

/** One level stretch of a stepped road: where it is along the road, how far it stays level each way, its least height. */
interface Terrace { readonly at: number; readonly level: number; readonly least: number }

/**
 * Heights for a road that steps with its ground (#542). Each terrace takes the least height that
 * clears the ground along the road beside it, then the lower of two neighbours rises until the climb
 * between them is drivable. Heights only ever go up, so clearing one thing cannot undo another.
 * `apart` holds terrace 1 that far above terrace 3, where a fold crosses itself.
 */
function steppedProfile(
  terraces: readonly Terrace[], length: number, closed: boolean,
  needs: readonly { readonly at: number; readonly y: number }[], lift: number, apart: number,
): ((at: number) => number) | undefined {
  const n = terraces.length
  const legs = Array.from({ length: closed ? n : n - 1 }, (_, i) => {
    const from = terraces[i], to = terraces[(i + 1) % n]
    const start = from.at + from.level
    const run = (i + 1 < n ? to.at : length) - to.level - start
    return { i, j: (i + 1) % n, start, run, most: STEP_GRADE * run * (1 - STEP_EASE) }
  })
  if (legs.some(leg => leg.run <= 0)) return undefined
  const y = terraces.map(t => t.least)
  const share = (at: number) => {
    const leg = legs.filter(l => at >= terraces[l.i].at).pop() ?? legs[0]
    return { leg, t: easedClimb((at - leg.start) / leg.run) }
  }
  const spots = needs.map(need => ({ ...share(need.at), y: need.y }))
  let settled = false
  for (let pass = 0; pass < 60 && !settled; pass++) {
    settled = true
    for (const { leg: { i, j }, t, y: need } of spots) {
      const short = need - (y[i] + (y[j] - y[i]) * t)
      if (short <= 1e-3) continue
      const weight = (1 - t) ** 2 + t ** 2
      y[i] += short * (1 - t) / weight
      y[j] += short * t / weight
      settled = false
    }
    if (apart && y[1] < y[3] + apart - 1e-3) { y[1] = y[3] + apart; settled = false }
    for (const { i, j, most } of legs) {
      const low = y[i] < y[j] ? i : j, high = low === i ? j : i
      if (y[high] - y[low] <= most + 1e-3) continue
      y[low] = y[high] - most
      settled = false
    }
  }
  if (!settled) return undefined
  // Keep the design's rise and fall where the grade still has room for it.
  for (const mid of apart ? [1] : [1, 3]) {
    const beside = legs.filter(l => l.i === mid || l.j === mid)
      .map(l => ({ y: y[l.i === mid ? l.j : l.i], most: l.most }))
    const wanted = apart ? y[3] + 2 * lift : (beside[0].y + beside[1].y) / 2 + lift
    y[mid] = Math.max(y[mid], Math.min(wanted, ...beside.map(b => b.y + b.most)))
  }
  return at => {
    const { leg, t } = share(at)
    return y[leg.i] + (y[leg.j] - y[leg.i]) * t
  }
}

export function withSpaceBaseDistrict(
  plan: SpaceBasePlan,
  style: DistrictStyle = plan.archetype,
  terrainY?: (x: number, z: number) => number,
): SpaceBasePlan {
  // Only a stepped district can fail to lay itself out.
  return layDistrict(plan, style, terrainY, false) ?? plan
}

/** Lay out a district at one level above its highest ground, or stepped with the ground under each part. */
function layDistrict(
  plan: SpaceBasePlan, style: DistrictStyle,
  terrainY: ((x: number, z: number) => number) | undefined, stepped: boolean,
): SpaceBasePlan | null {
  if (style === 'tropic-harbour') return plan
  const shape = SHAPES[style]
  const { reach, dock, exit, yaw, a, b, shear, draws } = districtFrame(plan, style)
  const next = archRng(plan.seed ^ 0x32bdf65)
  for (let i = 0; i < draws; i++) next()
  const axisX = Math.cos(yaw), axisZ = Math.sin(yaw)
  const origin: Point = dock?.start ?? exit?.point ?? [0, 0, 0]
  const open = shape.form === 'crescent'
  const folded = shape.form === 'fold'
  const startAngle = open ? 0.50 : 0
  const terrainApproach = Math.max(48, (shape.lift + 7.2) * 3.7 + STATION_RADIUS + 2)
  const protectedGround = reach + terrainApproach + 35 - (origin[0] * axisX + origin[2] * axisZ)
  const center = (dock?.endsAt ?? protectedGround) + a * Math.cos(startAngle)
  const cross = -Math.sin(startAngle) * b - shear * Math.sin(startAngle) ** 2
  const at = (u: number, y: number, v: number): Point => [
    origin[0] + u * axisX - v * axisZ,
    y,
    origin[2] + u * axisZ + v * axisX,
  ]
  const local = (angle: number) => ({
    u: center - a * Math.cos(angle),
    v: cross + b * Math.sin(folded ? 2 * angle : angle) + shear * Math.sin(angle) ** 2,
  })
  // The road is level through each station. Broad vertical curves begin outside its turning area.
  const crest = (angle: number) => {
    const t = open ? (angle - startAngle) * TAU / (TAU - 2 * startAngle) : angle
    const s = Math.sin(t)
    const t0 = Math.max(0, Math.min(1, (s * s - 0.13) / 0.72))
    const blended = t0 * t0 * (3 - 2 * t0)
    return shape.lift * blended * (folded ? Math.sign(s) : 1)
  }
  const angles = Array.from({ length: open ? 65 : 64 }, (_, i) =>
    startAngle + (TAU - 2 * startAngle) * i / 64)
  const satelliteSites = shape.satellites.map(side => {
    const quarter = side > 0 ? 0.25 : 0.75
    const angle = folded ? Math.PI : startAngle + (TAU - 2 * startAngle) * quarter
    const junction = local(angle)
    const radius = style === 'celestial-onion-citadel' ? 24 : 20.5
    return {
      junction, angle, radius,
      u: junction.u + (folded ? 62 : 0),
      v: junction.v + side * (radius + 31),
    }
  })
  let level = folded ? shape.lift + 7.2 : 9.5
  let roadY = (angle: number) => level + crest(angle)
  const satelliteY = new Map<number, number>()
  if (terrainY && stepped) {
    /** Highest ground under a disc, plus the clearance. */
    const over = (u: number, v: number, radius: number) => {
      let ground = -Infinity
      for (let i = -1; i < 8; i++) {
        const r = i < 0 ? 0 : radius, sample = i * TAU / 8
        const q = at(u + r * Math.cos(sample), 0, v + r * Math.sin(sample))
        ground = Math.max(ground, terrainY(q[0], q[2]))
      }
      return ground + GROUND_CLEARANCE
    }
    const span = TAU - 2 * startAngle, parts = 256
    const arc = [0]
    for (let i = 1; i <= parts; i++) {
      const p = local(startAngle + span * (i - 1) / parts), q = local(startAngle + span * i / parts)
      arc.push(arc[i - 1] + Math.hypot(q.u - p.u, q.v - p.v))
    }
    const along = (angle: number) => {
      let part = (angle - startAngle) / span * parts
      part = open ? Math.max(0, Math.min(parts, part)) : (part + parts) % parts
      const i = Math.min(parts - 1, Math.floor(part))
      return arc[i] + (arc[i + 1] - arc[i]) * (part - i)
    }
    const stationLeast = (angle: number, radius: number) => {
      const { u, v } = local(angle)
      return over(u, v, radius)
    }
    // Each satellite asks its junction for as much height as a short link cannot make up itself.
    const asked = satelliteSites.map(({ u, v, angle, radius, junction }) => {
      let least = over(u, v, radius), near = -Infinity
      for (let i = 1; i <= 10; i++) {
        const t = i / 10
        const clear = over(junction.u + t * (u - junction.u), junction.v + t * (v - junction.v), HALF_WIDTH)
        if (t < 0.5) near = Math.max(near, clear)
        else least = Math.max(least, clear)
      }
      return { angle, least, junction: Math.max(near, least - SATELLITE_STEP) }
    })
    const askedAt = (angle: number) =>
      Math.max(-Infinity, ...asked.filter(s => Math.abs(s.angle - angle) < 1e-6).map(s => s.junction))
    // The link from a raised rim of the base has a fixed run, so it limits the first terrace both ways.
    const dockReach = dock ? 0.4 * (dock.endsAt - 7 - STATION_LEVEL) / 1.5 : Infinity
    const quarters = [startAngle, startAngle + span * 0.25, Math.PI, startAngle + span * 0.75, ...(open ? [startAngle + span] : [])]
    const terraces = quarters.map((angle, i): Terrace => {
      const quarter = i === 1 || i === 3
      const junction = askedAt(angle)
      const station = !quarter || junction > -Infinity
      return {
        at: i === 0 ? 0 : i === 4 ? arc[parts] : along(angle),
        level: i === 4 ? 17 : station ? STATION_LEVEL : folded ? 10 : 4,
        least: Math.max(stationLeast(angle, station ? 15 : HALF_WIDTH), junction,
          i === 0 && dock ? dock.start[1] - dockReach : -Infinity),
      }
    })
    const needs = angles.map(angle => {
      const { u, v } = local(angle)
      return { at: along(angle), y: over(u, v, HALF_WIDTH) }
    })
    const profile = steppedProfile(terraces, arc[parts], !open, needs, shape.lift, folded ? CROSSING_GAP : 0)
    if (!profile || dock && profile(0) > dock.start[1] + dockReach) return null
    roadY = angle => profile(along(angle))
    for (const s of asked) satelliteY.set(s.angle, Math.max(s.least, roadY(s.angle) - SATELLITE_STEP))
  } else if (terrainY) {
    const raiseForGround = (u: number, v: number, rise: number, radius: number, clearance: number) => {
      const q = at(u, 0, v)
      level = Math.max(level, terrainY(q[0], q[2]) + clearance - rise)
      for (let i = 0; i < 8; i++) {
        const sample = i * TAU / 8
        const r = at(u + radius * Math.cos(sample), 0, v + radius * Math.sin(sample))
        level = Math.max(level, terrainY(r[0], r[2]) + clearance - rise)
      }
    }
    for (const angle of angles) {
      const { u, v } = local(angle)
      raiseForGround(u, v, crest(angle), HALF_WIDTH, GROUND_CLEARANCE)
    }
    for (const angle of [startAngle, Math.PI, ...(open ? [TAU - startAngle] : [])]) {
      const { u, v } = local(angle)
      raiseForGround(u, v, crest(angle), 15, GROUND_CLEARANCE)
    }
    for (const site of satelliteSites) {
      const { u, v, angle, radius, junction } = site
      const rise = crest(angle)
      raiseForGround(u, v, rise, radius, GROUND_CLEARANCE)
      for (let i = 1; i <= 10; i++) {
        const t = i / 10
        raiseForGround(junction.u + t * (u - junction.u), junction.v + t * (v - junction.v), rise, HALF_WIDTH, GROUND_CLEARANCE)
      }
    }
  }
  const routeAt = (angle: number): Point => {
    const { u, v } = local(angle)
    return at(u, roadY(angle), v)
  }
  const points = angles.map(routeAt)
  const district: ArchPrimitive[] = []
  const stations = new Map<Point, { index: number; radius: number }>()
  let boundary = reach
  const include = (q: Point, padding: number) => {
    boundary = Math.max(boundary, Math.hypot(q[0], q[2]) + padding)
  }
  const addStation = (q: Point, radius: number, columns: number, roadAngle?: number) => {
    stations.set(q, { index: district.length, radius })
    const railGaps: { x: number; z: number; radius: number }[] = []
    if (roadAngle !== undefined) {
      for (const sign of [-1, 1]) {
        for (let t = roadAngle + sign * 0.015; Math.abs(t - roadAngle) < 1; t += sign * 0.015) {
          if (open && (t < startAngle || t > TAU - startAngle)) break
          const r = routeAt(t)
          if (Math.hypot(r[0] - q[0], r[2] - q[2]) < radius) continue
          railGaps.push({ x: r[0], z: r[2], radius: HALF_WIDTH + 1.8 })
          break
        }
      }
    }
    district.push({
      kind: 'deck', x: q[0], y: q[1] - 0.018, z: q[2], radius, sides: 40,
      thickness: SLAB, columns, guardRails: true, glowRim: true, railGaps,
    })
    include(q, radius)
  }
  const addLink = (from: Point, to: Point, terrainEntry = false) => {
    const run = Math.hypot(to[0] - from[0], to[2] - from[2])
    const fromStation = stations.get(from), toStation = stations.get(to)
    const tx = (to[0] - from[0]) / run, tz = (to[2] - from[2]) / run
    for (const [q, station, direction] of [[from, fromStation, 1], [to, toStation, -1]] as const) {
      if (!station) continue
      const deck = district[station.index] as DeckSpec
      district[station.index] = {
        ...deck,
        railGaps: [...(deck.railGaps ?? []), {
          x: q[0] + direction * tx * station.radius,
          z: q[2] + direction * tz * station.radius,
          radius: HALF_WIDTH + 2.0,
        }],
      }
    }
    // Stop the connector inside a satellite rim, leaving its central landmark and turning lane clear.
    const inset = toStation && toStation.radius > STATION_RADIUS ? toStation.radius - 4.2 : 0
    const tip: Point = [to[0] - tx * inset, to[1], to[2] - tz * inset]
    const link: RampSpec & { groundEntry?: true } = {
      kind: 'ramp',
      points: straight(from, tip, fromStation ? fromStation.radius + 2 : (terrainEntry ? 0 : 7),
        toStation ? toStation.radius + 2 - inset : 0),
      halfWidth: HALF_WIDTH,
      ...(terrainEntry ? { groundEntry: true } : {}),
      thickness: SLAB, supportEvery: 5, guardRails: true, glowRails: true,
    }
    district.push(link)
    include(from, terrainEntry ? 30 + HALF_WIDTH : HALF_WIDTH)
    include(to, HALF_WIDTH)
  }
  let unreachable = false
  const addEntry = (u: number, v: number, destination: Point, direction: -1 | 1) => {
    const landing = STATION_LEVEL
    let run = Math.max(48, Math.abs(destination[1]) * 3.7 + landing)
    let toe = at(u + direction * run, 0.10, v)
    if (terrainY) {
      let settled = false
      for (let i = 0; i < (stepped ? 8 : 4); i++) {
        toe = at(u + direction * run, 0.10, v)
        const ground = Math.min(...[-HALF_WIDTH, 0, HALF_WIDTH].map(side =>
          terrainY(toe[0] - side * axisZ, toe[2] + side * axisX)))
        toe = [toe[0], ground - 0.12, toe[2]]
        settled = Math.abs(ground - destination[1]) <= (run - landing) * 0.27
        if (settled) break
        run = Math.max(run + 12, Math.abs(ground - destination[1]) * 3.7 + landing)
      }
      if (!settled) unreachable = true
    }
    addLink(toe, destination, true)
    return toe
  }
  const road: OverpassSpec = {
    kind: 'overpass', points, closed: !open, halfWidth: HALF_WIDTH, thickness: SLAB,
    underClearance: GROUND_CLEARANCE, pylons: 13, guardRails: true, glowRails: true,
  }
  district.push(road)
  points.forEach(q => include(q, HALF_WIDTH))

  const inner = points[0]
  const outer = routeAt(Math.PI)
  addStation(inner, STATION_RADIUS, 5, startAngle)
  addStation(outer, STATION_RADIUS, 5, Math.PI)
  if (dock) addLink(dock.start, inner)
  else {
    const innerLocal = local(startAngle)
    const toe = addEntry(innerLocal.u, innerLocal.v, inner, -1)
    // The visible road shares the exact entry toes and final ramp bearing. Its surface is terrain.
    if (exit && (toe[0] - exit.point[0]) * axisX + (toe[2] - exit.point[2]) * axisZ > 8) {
      const paved = [...exit.lead, ...straight(exit.point, toe, 0, 0).slice(1)].map(([x, , z]): Point =>
        [x, terrainY?.(x, z) ?? 0, z])
      district.push({ kind: 'avenue', points: paved, halfWidth: HALF_WIDTH })
      paved.forEach(q => include(q, HALF_WIDTH))
      addAvenueGateway(district, style, exit.point, toe, HALF_WIDTH, terrainY)
    }
  }
  const outerLocal = local(Math.PI)
  addEntry(outerLocal.u, outerLocal.v, outer, 1)

  for (const { u, v, angle, radius } of satelliteSites) {
    // Folded roads branch at the outer turnaround, clear of the crossing.
    const junction = folded ? outer : routeAt(angle)
    const satellite = at(u, satelliteY.get(angle) ?? junction[1], v)
    if (!folded) addStation(junction, STATION_RADIUS, 5, angle)
    addStation(satellite, radius, 8)
    addLink(junction, satellite)
    addDistrictLandmark(district, style, satellite, yaw, next, plan)
  }

  if (open) {
    const end = points[points.length - 1]
    addStation(end, 15, 6, TAU - startAngle)
    addDistrictLandmark(district, style, end, yaw, next, plan, true)
  }
  openStationRails(district, Array.from(stations.values(), ({ index }) => district[index] as DeckSpec))
  if (stepped && unreachable) return null
  return {
    ...plan,
    footprintRadius: Math.ceil(boundary),
    primitives: [...plan.primitives, ...district],
  }
}

/** The land a district takes on level ground, measured once per base. */
const nominals = new WeakMap<SpaceBasePlan, { readonly style: DistrictStyle; readonly plan: SpaceBasePlan }>()

/**
 * Reject slopes that would push the district beyond the land reserved for this design.
 * `stepped` lets the roads follow the slope in terraces, for ground too steep for one level.
 */
export function fitSpaceBaseDistrict(
  core: SpaceBasePlan,
  style: DistrictStyle,
  terrainY: (x: number, z: number) => number,
  stepped = false,
): SpaceBasePlan | null {
  if (style === 'tropic-harbour') return core
  const known = nominals.get(core)
  const nominal = known?.style === style ? known.plan : withSpaceBaseDistrict(core, style)
  if (nominal !== known?.plan) nominals.set(core, { style, plan: nominal })
  const fitted = layDistrict(core, style, terrainY, stepped)
  if (!fitted) return null
  const approach = fitted.primitives.slice(core.primitives.length).find(p => p.kind === 'ramp')
  if (!approach || approach.groundEntry && !fitted.primitives.some(p => p.kind === 'avenue')) return null
  if (fitted.footprintRadius > nominal.footprintRadius + 55) return null
  const groundRuns = (plan: SpaceBasePlan) => plan.primitives.slice(core.primitives.length).flatMap(p => {
    if (p.kind !== 'ramp' || !('groundEntry' in p) || !p.groundEntry) return []
    const from = p.points[0], to = p.points[p.points.length - 1]
    return Math.hypot(to[0] - from[0], to[2] - from[2])
  })
  const nominalRuns = groundRuns(nominal)
  return groundRuns(fitted).every((run, i) => run <= nominalRuns[i] * 1.6) ? fitted : null
}
