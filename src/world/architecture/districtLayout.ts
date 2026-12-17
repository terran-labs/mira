import { addDistrictLandmark, type DistrictStyle } from './districtOrnament'
import {
  archRng, isClearOfDrivables, range,
  type ArchPrimitive, type DeckSpec, type OverpassSpec, type RampSpec, type SpaceBasePlan,
} from './grammar'

type Point = readonly [number, number, number]

interface DistrictShape {
  readonly form: 'fold' | 'oval' | 'crescent'
  readonly reach: number
  readonly spread: number
  readonly lift: number
  readonly satellites: readonly (-1 | 1)[]
}

const SHAPES: Record<DistrictStyle, DistrictShape> = {
  'arrival-court': { form: 'crescent', reach: 38, spread: 31, lift: 6, satellites: [1] },
  'mire-spire-atrium': { form: 'fold', reach: 48, spread: 29, lift: 7.5, satellites: [-1] },
  'geodesic-overpass': { form: 'oval', reach: 46, spread: 37, lift: 9, satellites: [-1, 1] },
  'spiral-skydeck': { form: 'fold', reach: 55, spread: 38, lift: 10, satellites: [] },
  'pavilion-hangar': { form: 'crescent', reach: 42, spread: 35, lift: 7, satellites: [-1] },
  'celestial-onion-citadel': { form: 'oval', reach: 44, spread: 49, lift: 8, satellites: [1] },
  'oasis-colonnade-bridge': { form: 'crescent', reach: 57, spread: 24, lift: 5, satellites: [-1, 1] },
  'star-pavilion-biosphere': { form: 'fold', reach: 49, spread: 35, lift: 7, satellites: [1] },
}

const HALF_WIDTH = 5.8
const SLAB = 1.10
const STATION_RADIUS = 12.5
const TAU = 2 * Math.PI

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

function straight(from: Point, to: Point): Point[] {
  const n = Math.ceil(Math.hypot(to[0] - from[0], to[2] - from[2]) / 3.5)
  return Array.from({ length: n + 1 }, (_, i): Point => {
    const t = i / n
    const rise = t * t * (3 - 2 * t)
    return [from[0] + (to[0] - from[0]) * t, from[1] + (to[1] - from[1]) * rise, from[2] + (to[2] - from[2]) * t]
  })
}

export function withSpaceBaseDistrict(
  plan: SpaceBasePlan,
  style: DistrictStyle = plan.archetype,
  terrainY?: (x: number, z: number) => number,
): SpaceBasePlan {
  const shape = SHAPES[style]
  const next = archRng(plan.seed ^ 0x32bdf65)
  const reach = coreReach(plan)
  const dock = findDock(plan, range(next, -0.12, 0.12), reach, style === 'arrival-court')
  const yaw = dock?.yaw ?? (style === 'arrival-court' ? Math.PI : range(next, -Math.PI, Math.PI))
  const axisX = Math.cos(yaw), axisZ = Math.sin(yaw)
  const origin: Point = dock?.start ?? [0, 0, 0]
  const a = shape.reach * range(next, 0.95, 1.08)
  const b = shape.spread * range(next, 0.94, 1.08)
  const shear = range(next, -0.19, 0.19) * b
  const open = shape.form === 'crescent'
  const folded = shape.form === 'fold'
  const startAngle = open ? 0.50 : 0
  const center = (dock?.endsAt ?? reach + 82) + a * Math.cos(startAngle)
  const cross = -Math.sin(startAngle) * b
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
    const s = Math.sin(angle)
    const rise = Math.max(0, (Math.abs(s) - (open ? 0.68 : 0.40)) / (open ? 0.32 : 0.60))
    return (folded ? Math.sign(s) : 1) * shape.lift * rise ** 2 * (3 - 2 * rise)
  }
  const angles = Array.from({ length: open ? 65 : 64 }, (_, i) =>
    startAngle + (TAU - 2 * startAngle) * i / 64)
  let level = folded ? shape.lift + 7.2 : 9.5
  if (terrainY) {
    for (const angle of angles) {
      const { u, v } = local(angle)
      const q = at(u, 0, v)
      level = Math.max(level, terrainY(q[0], q[2]) + 6.0 - crest(angle))
    }
  }
  const routeAt = (angle: number): Point => {
    const { u, v } = local(angle)
    return at(u, level + crest(angle), v)
  }
  const points = angles.map(routeAt)
  const district: ArchPrimitive[] = []
  let boundary = reach
  const include = (q: Point, padding: number) => {
    boundary = Math.max(boundary, Math.hypot(q[0], q[2]) + padding)
  }
  const addStation = (q: Point, radius: number, columns: number) => {
    district.push({
      kind: 'deck', x: q[0], y: q[1] - 0.018, z: q[2], radius, sides: 40,
      thickness: SLAB, columns, guardRails: true, glowRim: true,
    })
    include(q, radius)
  }
  const addLink = (from: Point, to: Point, terrainEntry = false) => {
    const link: RampSpec = {
      kind: 'ramp', points: straight(from, to), halfWidth: HALF_WIDTH,
      thickness: SLAB, supportEvery: 5, guardRails: true, glowRails: true,
    }
    district.push(link)
    include(from, terrainEntry ? 30 + HALF_WIDTH : HALF_WIDTH)
    include(to, HALF_WIDTH)
  }
  const addEntry = (u: number, v: number, destination: Point, direction: -1 | 1) => {
    let run = 48
    let toe = at(u + direction * run, 0.10, v)
    if (terrainY) {
      for (let i = 0; i < 4; i++) {
        toe = at(u + direction * run, 0.10, v)
        const ground = Math.min(...[-HALF_WIDTH, 0, HALF_WIDTH].map(side =>
          terrainY(toe[0] - side * axisZ, toe[2] + side * axisX)))
        toe = [toe[0], ground - 0.12, toe[2]]
        if (Math.abs(ground - destination[1]) <= run * 0.27) break
        run = Math.max(run + 12, Math.abs(ground - destination[1]) / 0.26)
      }
    }
    addLink(toe, destination, true)
  }
  const road: OverpassSpec = {
    kind: 'overpass', points, closed: !open, halfWidth: HALF_WIDTH, thickness: SLAB,
    underClearance: 6.0, pylons: 13, guardRails: true, glowRails: true,
  }
  district.push(road)
  points.forEach(q => include(q, HALF_WIDTH))

  const inner = points[0]
  const outer = routeAt(Math.PI)
  addStation(inner, STATION_RADIUS, 5)
  addStation(outer, STATION_RADIUS, 5)
  if (dock) addLink(dock.start, inner)
  else {
    const innerLocal = local(startAngle)
    // Keep the toe and its full terrain approach outside the inherited core.
    addEntry(innerLocal.u, innerLocal.v, inner, -1)
  }
  const outerLocal = local(Math.PI)
  addEntry(outerLocal.u, outerLocal.v, outer, 1)

  for (const side of shape.satellites) {
    const angle = side > 0 ? Math.PI / 2 : 3 * Math.PI / 2
    // Folded roads cross at these bearings. Take the spur near the outer turnaround instead.
    const junction = folded ? outer : routeAt(angle)
    const j = local(folded ? Math.PI : angle)
    const radius = style === 'celestial-onion-citadel' ? 24 : 20.5
    const offset = folded ? side * (b + radius + 30) : side * (radius + 31)
    const satellite = at(j.u + (folded ? 29 : 0), junction[1], j.v + offset)
    if (!folded) addStation(junction, STATION_RADIUS, 5)
    addStation(satellite, radius, 8)
    addLink(junction, satellite)
    addDistrictLandmark(district, style, satellite, yaw, next, plan)
  }

  if (open) {
    const end = points[points.length - 1]
    addStation(end, 17, 6)
    addDistrictLandmark(district, style, end, yaw, next, plan, true)
  }
  return {
    ...plan,
    footprintRadius: Math.ceil(boundary),
    primitives: [...plan.primitives, ...district],
  }
}
