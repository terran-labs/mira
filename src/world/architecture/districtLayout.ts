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

/** A station's perimeter is its guard. A level ribbon inside it must leave the plaza open. */
function openStationRails(district: ArchPrimitive[], stations: readonly DeckSpec[]): void {
  const decks = stations.map(deck => ({
    deck,
    // Use the polygon's inscribed radius and leave room for the full rail thickness.
    inside: deck.radius * Math.cos(Math.PI / deck.sides) - 0.25,
  }))
  for (const [index, p] of district.entries()) {
    if ((p.kind !== 'ramp' && p.kind !== 'overpass') || !p.guardRails) continue
    // An edge is half a road from its middle, so most roads can be told at once to pass no station.
    const near = decks.filter(({ deck, inside }) => p.points.some(q =>
      Math.abs(q[1] - deck.y) <= 0.24 && Math.hypot(q[0] - deck.x, q[2] - deck.z) <= inside + p.halfWidth))
    if (!near.length) continue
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
          const covered = near.some(({ deck, inside }) => [a, b].every(q =>
            Math.abs(q[1] - deck.y) <= 0.24 && Math.hypot(q[0] - deck.x, q[2] - deck.z) <= inside))
          const gap = { x: (a[0] + b[0]) / 2, z: (a[2] + b[2]) / 2, radius: 0.015 }
          const list = covered ? internal : external
          list.push(gap)
        }
      }
    }
    // Rail gaps are planar. A coincident exposed edge on a different level keeps its guard.
    const gaps = internal.filter(g =>
      external.every(q => Math.abs(q.x - g.x) > g.radius || Math.hypot(q.x - g.x, q.z - g.z) > g.radius))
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

interface WayOut { readonly arrival: boolean; readonly reach: number; readonly dock?: Dock; readonly exit?: GroundExit }
const waysOut = new WeakMap<SpaceBasePlan, WayOut>()
/** Where a district leaves a base. No ground is asked, so one answer serves every place a base is tried (#1477). */
function wayOut(plan: SpaceBasePlan, phase: number, arrival: boolean): WayOut {
  let way = waysOut.get(plan)
  if (way?.arrival !== arrival) {
    const reach = coreReach(plan), dock = findDock(plan, phase, reach, arrival)
    waysOut.set(plan, way = { arrival, reach, dock, exit: dock ? undefined : groundExit(plan, reach) })
  }
  return way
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

export function withSpaceBaseDistrict(
  plan: SpaceBasePlan,
  style: DistrictStyle = plan.archetype,
  terrainY?: (x: number, z: number) => number,
): SpaceBasePlan {
  return joinDistrict(plan, layDistrict(plan, style, terrainY))
}

/** A district before its railings are opened at the stations, which only the place that is chosen needs. */
interface LaidDistrict { readonly district: ArchPrimitive[]; readonly stations: readonly DeckSpec[]; readonly footprintRadius: number }

function joinDistrict(plan: SpaceBasePlan, { district, stations, footprintRadius }: LaidDistrict): SpaceBasePlan {
  openStationRails(district, stations)
  return { ...plan, footprintRadius, primitives: [...plan.primitives, ...district] }
}

export function layDistrict(plan: SpaceBasePlan, style: DistrictStyle, terrainY?: (x: number, z: number) => number): LaidDistrict {
  if (style === 'tropic-harbour') return { district: [], stations: [], footprintRadius: plan.footprintRadius }
  const shape = SHAPES[style]
  const next = archRng(plan.seed ^ 0x32bdf65)
  const { reach, dock, exit } = wayOut(plan, range(next, -0.12, 0.12), style === 'arrival-court')
  const yaw = dock?.yaw ?? exit?.yaw ?? (style === 'arrival-court' ? Math.PI : range(next, -Math.PI, Math.PI))
  const axisX = Math.cos(yaw), axisZ = Math.sin(yaw)
  const origin: Point = dock?.start ?? exit?.point ?? [0, 0, 0]
  const a = shape.reach * range(next, 0.95, 1.08)
  const b = shape.spread * range(next, 0.94, 1.08)
  const shear = range(next, -0.19, 0.19) * b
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
  if (terrainY) {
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
      raiseForGround(u, v, crest(angle), HALF_WIDTH, 6.0)
    }
    for (const angle of [startAngle, Math.PI, ...(open ? [TAU - startAngle] : [])]) {
      const { u, v } = local(angle)
      raiseForGround(u, v, crest(angle), 15, 6.0)
    }
    for (const site of satelliteSites) {
      const { u, v, angle, radius, junction } = site
      const rise = crest(angle)
      raiseForGround(u, v, rise, radius, 6.0)
      for (let i = 1; i <= 10; i++) {
        const t = i / 10
        raiseForGround(junction.u + t * (u - junction.u), junction.v + t * (v - junction.v), rise, HALF_WIDTH, 6.0)
      }
    }
  }
  const routeAt = (angle: number): Point => {
    const { u, v } = local(angle)
    return at(u, level + crest(angle), v)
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
  const addEntry = (u: number, v: number, destination: Point, direction: -1 | 1) => {
    const landing = STATION_RADIUS + 2
    let run = Math.max(48, Math.abs(destination[1]) * 3.7 + landing)
    let toe = at(u + direction * run, 0.10, v)
    if (terrainY) {
      for (let i = 0; i < 4; i++) {
        toe = at(u + direction * run, 0.10, v)
        const ground = Math.min(...[-HALF_WIDTH, 0, HALF_WIDTH].map(side =>
          terrainY(toe[0] - side * axisZ, toe[2] + side * axisX)))
        toe = [toe[0], ground - 0.12, toe[2]]
        if (Math.abs(ground - destination[1]) <= (run - landing) * 0.27) break
        run = Math.max(run + 12, Math.abs(ground - destination[1]) * 3.7 + landing)
      }
    }
    addLink(toe, destination, true)
    return toe
  }
  const road: OverpassSpec = {
    kind: 'overpass', points, closed: !open, halfWidth: HALF_WIDTH, thickness: SLAB,
    underClearance: 6.0, pylons: 13, guardRails: true, glowRails: true,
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
    const satellite = at(u, junction[1], v)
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
  return {
    district, stations: Array.from(stations.values(), ({ index }) => district[index] as DeckSpec),
    footprintRadius: Math.ceil(boundary),
  }
}

/** Reject slopes that would push the district beyond the land reserved for this design. */
export function fitSpaceBaseDistrict(
  core: SpaceBasePlan,
  style: DistrictStyle,
  terrainY: (x: number, z: number) => number,
  /** The same district on level ground: one for every place a core is tried. */
  nominal = layDistrict(core, style),
  /** A site search only needs the rail gaps for the district it keeps. */
  finish?: WeakMap<SpaceBasePlan, () => SpaceBasePlan>,
): SpaceBasePlan | null {
  if (style === 'tropic-harbour') return core
  const fitted = layDistrict(core, style, terrainY)
  const approach = fitted.district.find(p => p.kind === 'ramp')
  if (!approach || approach.groundEntry && ![...core.primitives, ...fitted.district].some(p => p.kind === 'avenue')) return null
  if (fitted.footprintRadius > nominal.footprintRadius + 55) return null
  const groundRuns = ({ district }: LaidDistrict) => district.flatMap(p => {
    if (p.kind !== 'ramp' || !('groundEntry' in p) || !p.groundEntry) return []
    const from = p.points[0], to = p.points[p.points.length - 1]
    return Math.hypot(to[0] - from[0], to[2] - from[2])
  })
  const nominalRuns = groundRuns(nominal)
  if (!groundRuns(fitted).every((run, i) => run <= nominalRuns[i] * 1.6)) return null
  if (!finish) return joinDistrict(core, fitted)
  const trial = { ...core, footprintRadius: fitted.footprintRadius, primitives: [...core.primitives, ...fitted.district] }
  finish.set(trial, () => joinDistrict(core, fitted))
  return trial
}
