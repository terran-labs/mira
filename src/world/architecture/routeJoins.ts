import type { RailGap } from './grammar'

/** Clip guards to the exterior of the drivable surfaces at their own elevation. */
type Point = [number, number, number]
type Triangle = readonly [Point, Point, Point]
type Interval = [number, number]

export interface GuardEdge {
  readonly from: Point
  readonly to: Point
  readonly owner: number
  readonly height: number
  readonly curb: number
  readonly glow: boolean
  /** Ribbon station and its immediate neighbors, which share this same shoulder. */
  readonly section?: readonly [number, number, number]
  /** Offset toward the drop, used only to classify coincident road boundaries. */
  readonly outward: readonly [number, number]
  /** Openings the plan marks for roads that join here. */
  readonly openings?: readonly RailGap[]
}

interface RoadFace {
  readonly owner: number
  readonly corners: Triangle
  readonly area: number
  readonly section?: number
}

const CELL = 16
const LEVEL_REACH = 0.55
/** A road still coming down onto its plaza may cross the rim this far off its level, but only
 * inside an opening the plan marks. Elsewhere a road that close is passing by and keeps the rail. */
const OPENING_REACH = 1.5
const EDGE_EPSILON = 0.0001

function cross(a: Point, b: Point, x: number, z: number): number {
  return (b[0] - a[0]) * (z - a[2]) - (b[2] - a[2]) * (x - a[0])
}

function cells(points: readonly Point[], visit: (key: string) => void): void {
  const xs = points.map(p => p[0]), zs = points.map(p => p[2])
  const minX = Math.floor((Math.min(...xs) - EDGE_EPSILON) / CELL)
  const maxX = Math.floor((Math.max(...xs) + EDGE_EPSILON) / CELL)
  const minZ = Math.floor((Math.min(...zs) - EDGE_EPSILON) / CELL)
  const maxZ = Math.floor((Math.max(...zs) + EDGE_EPSILON) / CELL)
  for (let x = minX; x <= maxX; x++) {
    for (let z = minZ; z <= maxZ; z++) visit(`${x},${z}`)
  }
}

/** Intersect the parameter interval with the half-space whose endpoint values are a and b. */
function clip(interval: Interval, a: number, b: number): boolean {
  if (a < 0 && b < 0) return false
  if (a < 0) interval[0] = Math.max(interval[0], a / (a - b))
  if (b < 0) interval[1] = Math.min(interval[1], a / (a - b))
  return interval[0] < interval[1]
}

/** The part of an edge inside a marked opening, in plan. */
function openInterval(edge: GuardEdge, gap: RailGap): Interval | undefined {
  const dx = edge.to[0] - edge.from[0], dz = edge.to[2] - edge.from[2]
  const ox = edge.from[0] - gap.x, oz = edge.from[2] - gap.z
  const a = dx * dx + dz * dz, b = ox * dx + oz * dz
  const under = b * b - a * (ox * ox + oz * oz - gap.radius * gap.radius)
  if (a === 0 || under <= 0) return undefined
  const root = Math.sqrt(under)
  const start = Math.max(0, (-b - root) / a), end = Math.min(1, (-b + root) / a)
  return start < end ? [start, end] : undefined
}

/** The parts of an edge that a road surface crosses, where the rail must give way. */
function coveredIntervals(edge: GuardEdge, face: RoadFace): Interval[] {
  const [a, b, c] = face.corners
  const sign = Math.sign(face.area)
  const [dx, dz] = edge.outward
  const value = (p: Point, u: Point, v: Point) => cross(u, v, p[0], p[2])
  const interval: Interval = [0, 1]
  for (const [u, v] of [[a, b], [b, c], [c, a]]) {
    const start = sign * value(edge.from, u, v), end = sign * value(edge.to, u, v)
    if (Math.abs(start) < EDGE_EPSILON && Math.abs(end) < EDGE_EPSILON) {
      // Contact with the same side of a coincident boundary leaves an exposed guard.
      const outside = sign * ((v[0] - u[0]) * dz - (v[2] - u[2]) * dx)
      if (outside < 0) return []
    } else if (!clip(interval, start, end)) return []
  }
  const rise = (p: Point) => a[1] + ((b[1] - a[1]) * value(p, c, a) + (c[1] - a[1]) * value(p, a, b)) / face.area - p[1]
  const start = rise(edge.from), end = rise(edge.to)
  const within = ([from, to]: Interval, reach: number): Interval[] => {
    const part: Interval = [from, to]
    return clip(part, reach - start, reach - end) && clip(part, reach + start, reach + end) ? [part] : []
  }
  const covered = within(interval, LEVEL_REACH)
  for (const gap of edge.openings ?? []) {
    const open = openInterval(edge, gap)
    if (!open) continue
    const part: Interval = [Math.max(interval[0], open[0]), Math.min(interval[1], open[1])]
    if (part[0] < part[1]) covered.push(...within(part, OPENING_REACH))
  }
  return covered
}

function at(from: Point, to: Point, t: number): Point {
  if (t === 0) return from
  if (t === 1) return to
  return [from[0] + (to[0] - from[0]) * t, from[1] + (to[1] - from[1]) * t, from[2] + (to[2] - from[2]) * t]
}

/** Uses the LOD's exact drivable footprints. At landings the donor retains its approach
 * footprint as a rail opening, even where the receiving surface supplies the floor. */
export class RouteGuards {
  readonly edges: GuardEdge[] = []
  private readonly road = new Map<string, RoadFace[]>()

  addSurface(owner: number, a: Point, b: Point, c: Point, section?: number): void {
    const area = cross(a, b, c[0], c[2])
    if (Math.abs(area) < EDGE_EPSILON) return
    const face: RoadFace = { owner, corners: [a, b, c], area, section }
    cells(face.corners, key => {
      const bucket = this.road.get(key)
      if (bucket) bucket.push(face)
      else this.road.set(key, [face])
    })
  }

  /** True if any registered drivable surface covers `(x, z)` within `tolY` vertically (#1696). */
  coversPoint(x: number, y: number, z: number, tolY = LEVEL_REACH): boolean {
    const key = `${Math.floor(x / CELL)},${Math.floor(z / CELL)}`
    const bucket = this.road.get(key)
    if (!bucket) return false
    for (const face of bucket) {
      const [a, b, c] = face.corners
      const sign = Math.sign(face.area)
      if (sign * cross(a, b, x, z) < -EDGE_EPSILON) continue
      if (sign * cross(b, c, x, z) < -EDGE_EPSILON) continue
      if (sign * cross(c, a, x, z) < -EDGE_EPSILON) continue
      const fy = a[1] + ((b[1] - a[1]) * cross(c, a, x, z) + (c[1] - a[1]) * cross(a, b, x, z)) / face.area
      if (Math.abs(fy - y) <= tolY) return true
    }
    return false
  }

  exposedEdges(): GuardEdge[] {
    const exposed: GuardEdge[] = []
    for (const edge of this.edges) {
      const neighbors = new Set<RoadFace>()
      cells([edge.from, edge.to], key => {
        for (const face of this.road.get(key) ?? []) {
          // A folded ribbon can meet itself at road level. Its own local sections only
          // define the shoulder and cannot open it; an independent span can.
          if (face.owner !== edge.owner || (face.section !== undefined && edge.section && !edge.section.includes(face.section))) {
            neighbors.add(face)
          }
        }
      })
      const covered: Interval[] = []
      for (const face of neighbors) covered.push(...coveredIntervals(edge, face))
      covered.sort((a, b) => a[0] - b[0])
      let cursor = 0
      const retain = (end: number) => {
        const from = at(edge.from, edge.to, cursor), to = at(edge.from, edge.to, end)
        if (Math.hypot(to[0] - from[0], to[2] - from[2]) > 2 * EDGE_EPSILON) exposed.push({ ...edge, from, to })
      }
      for (const [start, end] of covered) {
        if (start > cursor) retain(start)
        cursor = Math.max(cursor, end)
      }
      if (cursor < 1) retain(1)
    }
    return exposed
  }
}
