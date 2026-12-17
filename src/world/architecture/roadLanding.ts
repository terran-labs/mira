import { MAX_DRIVABLE_RAMP_TAN, type ArchPrimitive, type DeckSpec, type RoomSpec } from './grammar'
import type { SpaceBaseLod } from './meshBuilder'
import { ribbonEdges, ribbonTriangles, roadTriangleArea, skybridgeCenterline, type RoadPoint, type RoadVertex } from './roadRibbon'
import { anchorRampPointsToTerrain } from './rampGrounding'

const EPSILON = 1e-7
const END_HEIGHT_TOLERANCE = 0.15
const MAX_LANDING_CORRECTION = 1.1

interface FlatLandingSurface {
  readonly y: number
  readonly outer: readonly RoadVertex[]
  readonly inner: readonly RoadVertex[]
}

export interface DeckLanding extends FlatLandingSurface {
  readonly firstSegment: number
  readonly lastSegment: number
}

export function deckSideCount(deck: DeckSpec, lod: SpaceBaseLod): number {
  return lod <= 1 ? deck.sides : lod === 2 ? Math.max(10, Math.round(deck.sides * 0.6)) : Math.max(8, Math.round(deck.sides * 0.45))
}

function rim(deck: DeckSpec, sides: number, radius: number): RoadVertex[] {
  return Array.from({ length: sides }, (_, i) => {
    const angle = (deck.yaw ?? 0) + (i / sides) * Math.PI * 2
    return [deck.x + Math.cos(angle) * radius, deck.y, deck.z + Math.sin(angle) * radius]
  })
}

function deckLandingSurface(deck: DeckSpec, lod: SpaceBaseLod): FlatLandingSurface {
  const sides = deckSideCount(deck, lod)
  const innerRadius = deck.innerRadius ?? 0
  return { y: deck.y, outer: rim(deck, sides, deck.radius), inner: innerRadius > 0.2 ? rim(deck, sides, innerRadius) : [] }
}

export function roomRoofFlank(room: RoomSpec, side: number) {
  return {
    center: side * (room.halfWidth * 0.62),
    halfWidth: room.halfWidth * 0.36,
    halfLength: room.length * 0.5 * 0.94,
    height: room.ceilingHeight + 1.0,
  }
}

function roomLandingSurfaces(room: RoomSpec): FlatLandingSurface[] {
  const cos = Math.cos(room.yaw), sin = Math.sin(room.yaw)
  return [-1, 1].map(direction => {
    const { center, halfWidth, halfLength, height } = roomRoofFlank(room, direction)
    const y = room.y + height
    const at = (x: number, z: number): RoadVertex => [room.x + x * cos + z * sin, y, room.z + z * cos - x * sin]
    return {
      y,
      outer: [
        at(center - halfWidth, -halfLength), at(center + halfWidth, -halfLength),
        at(center + halfWidth, halfLength), at(center - halfWidth, halfLength),
      ],
      inner: [],
    }
  })
}

export function landingSurfaces(primitives: readonly ArchPrimitive[], lod: SpaceBaseLod): FlatLandingSurface[] {
  const surfaces: FlatLandingSurface[] = []
  for (const primitive of primitives) {
    if (primitive.kind === 'deck' && primitive.y > 0.65) surfaces.push(deckLandingSurface(primitive, lod))
    if (primitive.kind === 'room') surfaces.push(...roomLandingSurfaces(primitive))
  }
  return surfaces
}

function side(a: RoadPoint, b: RoadPoint, point: RoadPoint): number {
  return (b[0] - a[0]) * (point[2] - a[2]) - (b[2] - a[2]) * (point[0] - a[0])
}

function inside(point: RoadPoint, boundary: readonly RoadPoint[]): boolean {
  return boundary.every((a, i) => side(a, boundary[(i + 1) % boundary.length], point) >= -EPSILON)
}

function seatChord(
  tip: RoadPoint, next: RoadPoint, halfWidth: number,
  fits: (left: RoadVertex, right: RoadVertex, center: RoadVertex) => boolean,
): RoadVertex | undefined {
  const heading = Math.atan2(tip[2] - next[2], tip[0] - next[0])
  // Try the authored heading first. A curved approach can finish tangentially just outside
  // a polygon corner, so also allow a shallow inward correction along the existing approach.
  const directions = [0, -0.18, 0.18, -0.36, 0.36, -0.54, 0.54].map(turn =>
    [Math.cos(heading + turn), Math.sin(heading + turn)])
  for (let run = 0; run <= halfWidth * 2.5; run += 0.25) {
    for (const [dx, dz] of directions) {
      const p: RoadVertex = [tip[0] + dx * run, tip[1], tip[2] + dz * run]
      const sx = p[0] - next[0], sz = p[2] - next[2], span = Math.hypot(sx, sz)
      if (span < EPSILON) continue
      const rx = -sz * halfWidth / span, rz = sx * halfWidth / span
      if (fits([p[0] - rx, p[1], p[2] - rz], [p[0] + rx, p[1], p[2] + rz], p)) return p
    }
  }
}

function split(
  polygon: readonly RoadVertex[], a: RoadVertex, b: RoadVertex,
): { interior: RoadVertex[]; exterior: RoadVertex[] } {
  const interior: RoadVertex[] = [], exterior: RoadVertex[] = []
  for (let i = 0; i < polygon.length; i++) {
    const p = polygon[i], q = polygon[(i + 1) % polygon.length]
    const dp = side(a, b, p), dq = side(a, b, q)
    if (dp >= 0) interior.push(p)
    else exterior.push(p)
    if ((dp >= 0) === (dq >= 0)) continue
    const t = dp / (dp - dq)
    const cross: RoadVertex = [p[0] + (q[0] - p[0]) * t, p[1] + (q[1] - p[1]) * t, p[2] + (q[2] - p[2]) * t]
    interior.push(cross)
    exterior.push(cross)
  }
  return { interior, exterior }
}

function clip(
  polygon: readonly RoadVertex[], rim: readonly RoadVertex[], keepOutside?: RoadVertex[][],
): readonly RoadVertex[] {
  let remaining = polygon
  for (let i = 0; i < rim.length && remaining.length >= 3; i++) {
    const { interior, exterior } = split(remaining, rim[i], rim[(i + 1) % rim.length])
    if (exterior.length >= 3) keepOutside?.push(exterior)
    remaining = interior
  }
  return remaining
}

function coversArea(polygon: readonly RoadVertex[]): boolean {
  for (let i = 1; i + 1 < polygon.length; i++) {
    if (Math.abs(roadTriangleArea(polygon[0], polygon[i], polygon[i + 1])) > EPSILON) return true
  }
  return false
}

/** Partition a level landing by the actual deck rims. The deck already supplies the removed floor. */
export function outsideDeck(polygon: readonly RoadVertex[], landing: DeckLanding): readonly RoadVertex[][] {
  const covered = clip(polygon, landing.outer)
  if (covered.length < 3) return [Array.from(polygon)]
  const exposed: RoadVertex[][] = []
  clip(polygon, landing.outer, exposed)
  if (landing.inner.length) {
    const hole = clip(covered, landing.inner)
    if (hole.length >= 3) exposed.push(Array.from(hole))
  }
  return exposed
}

export function landedRoadFaces(faces: readonly RoadVertex[][], landing: DeckLanding): RoadVertex[][] {
  const output: RoadVertex[][] = []
  for (const face of faces) {
    for (const polygon of outsideDeck(face, landing)) {
      for (let i = 1; i + 1 < polygon.length; i++) {
        const a = polygon[0], b = polygon[i], c = polygon[i + 1]
        if (roadTriangleArea(a, b, c) > EPSILON) output.push([a, b, c])
      }
    }
  }
  return output
}

/**
 * Resolve flat receiving decks at either end of an open ribbon. Keep authored stations so
 * supports and rail gaps can still be located along the same road.
 */
export function resolveDeckLandings(
  authored: readonly RoadPoint[], halfWidth: number, decks: readonly DeckSpec[], lod: SpaceBaseLod,
): { points: readonly RoadPoint[]; landings: DeckLanding[] } {
  return resolveFlatLandings(authored, halfWidth, landingSurfaces(decks, lod))
}

export function resolveFlatLandings(
  authored: readonly RoadPoint[], halfWidth: number, surfaces: readonly FlatLandingSurface[],
): { points: readonly RoadPoint[]; landings: DeckLanding[] } {
  const landings: DeckLanding[] = []
  if (authored.length < 2) return { points: authored, landings }
  const points = authored.slice()
  for (const step of [1, -1]) {
    const end = step > 0 ? 0 : points.length - 1
    const tip = points[end], next = points[end + step]
    const length = Math.hypot(tip[0] - next[0], tip[2] - next[2])
    if (length < EPSILON) continue
    const candidates = surfaces.filter(deck => {
      if (Math.abs(tip[1] - deck.y) > END_HEIGHT_TOLERANCE) return false
      return deck.outer.every((a, i) => {
        const b = deck.outer[(i + 1) % deck.outer.length]
        return side(a, b, tip) >= -Math.max(0.5, halfWidth * 0.5) * Math.hypot(b[0] - a[0], b[2] - a[2])
      })
    }).sort((a, b) => Math.abs(tip[1] - a.y) - Math.abs(tip[1] - b.y))
    for (const deck of candidates) {
      const { outer, inner } = deck
      const seated = seatChord(tip, next, halfWidth, (left, right) =>
        inside(left, outer) && inside(right, outer) && (!inner.length || !chordCoverage(left, right, [inner]).length))
      if (!seated) continue
      seated[1] = deck.y
      points[end] = seated
      const { left, right } = ribbonEdges(points, halfWidth, false)
      let flatStation = end
      for (let k = end + step; k >= 0 && k < points.length; k += step) {
        const j = k - step
        const reach = [left[k], right[k], right[j], left[j]]
        if (!coversArea(clip(reach, outer))) break
        if (landings.some(landing => k >= landing.firstSegment && k <= landing.lastSegment + 1)) break
        // Do not flatten a road that passes underneath the same deck before reaching it.
        if (Math.abs(points[k][1] - deck.y) > MAX_LANDING_CORRECTION) break
        flatStation = k
      }
      const approach = points[flatStation + step]
      const first = points[flatStation]
      const approachRun = approach ? Math.hypot(approach[0] - first[0], approach[2] - first[2]) : 0
      const tooSteep = approach && Math.abs(deck.y - approach[1]) >
        Math.max(Math.abs(first[1] - approach[1]), approachRun * MAX_DRIVABLE_RAMP_TAN) + EPSILON
      if (flatStation === end || tooSteep) {
        points[end] = tip
        continue
      }
      for (let k = end; k !== flatStation + step; k += step) {
        const p = points[k]
        points[k] = [p[0], deck.y, p[2]]
      }
      landings.push({
        y: deck.y, outer, inner,
        firstSegment: Math.min(end, flatStation),
        lastSegment: Math.max(end, flatStation) - 1,
      })
      break
    }
  }
  return { points, landings }
}

type RoadFace = RoadVertex[]
type RouteSpec = Extract<ArchPrimitive, { kind: 'ramp' | 'skybridge' | 'overpass' }>

interface RoadPlan {
  readonly spec: RouteSpec
  readonly points: readonly RoadPoint[]
  readonly landings: readonly DeckLanding[]
  readonly closed: boolean
}

interface ProfileLanding {
  readonly end: number
  readonly previous: RoadPoint
  readonly seat: RoadVertex
  readonly faces: readonly RoadFace[]
}

export interface ResolvedRoad {
  readonly points: readonly RoadPoint[]
  readonly edges: ReturnType<typeof ribbonEdges>
  /** Full lane envelopes, including the parts supplied by the receiver after subtraction. */
  readonly approach: readonly RoadFace[][]
  readonly sections: readonly RoadFace[][]
}

function chordCoverage(left: RoadPoint, right: RoadPoint, polygons: readonly (readonly RoadVertex[])[]): [number, number][] {
  const coverage: [number, number][] = []
  for (const polygon of polygons) {
    let lo = 0, hi = 1
    for (let i = 0; i < polygon.length && lo <= hi; i++) {
      const a = polygon[i], b = polygon[(i + 1) % polygon.length]
      const lp = side(a, b, left), rp = side(a, b, right)
      if (lp < -EPSILON && rp < -EPSILON) {
        lo = 1; hi = 0
      } else if (lp < -EPSILON) {
        lo = Math.max(lo, lp / (lp - rp))
      } else if (rp < -EPSILON) {
        hi = Math.min(hi, lp / (lp - rp))
      }
    }
    if (lo <= hi) coverage.push([lo, hi])
  }
  return coverage.sort((a, b) => a[0] - b[0])
}

function coversChord(left: RoadPoint, right: RoadPoint, faces: readonly RoadFace[]): boolean {
  let far = 0
  for (const [lo, hi] of chordCoverage(left, right, faces)) {
    if (lo > far + EPSILON) return false
    far = Math.max(far, hi)
  }
  return far > 1 - EPSILON
}

function profileHeight(p: RoadPoint, faces: readonly RoadFace[]): number | undefined {
  for (const face of faces) {
    if (!inside(p, face)) continue
    const [a, b, c] = face
    const area = side(a, b, c)
    return a[1] + ((b[1] - a[1]) * side(c, a, p) + (c[1] - a[1]) * side(a, b, p)) / area
  }
}

function nearTerminal(face: RoadFace, tip: RoadPoint, reach: number): boolean {
  for (const axis of [0, 2]) {
    if (face.every(p => p[axis] < tip[axis] - reach) || face.every(p => p[axis] > tip[axis] + reach)) return false
  }
  return Math.min(...face.map(p => p[1])) <= tip[1] + 0.6 && Math.max(...face.map(p => p[1])) >= tip[1] - 0.6
}

function chooseProfile(
  road: RoadPlan, end: number,
  candidates: readonly { spec: RouteSpec; faces: readonly RoadFace[] }[],
): ProfileLanding | undefined {
  const tip = road.points[end], previous = road.points[end === 0 ? 1 : end - 1]
  if (!previous || tip[1] <= 0.65) return
  const halfWidth = road.spec.halfWidth
  const dx = tip[0] - previous[0], dz = tip[2] - previous[2], length = Math.hypot(dx, dz)
  if (length < EPSILON) return
  const ahead = (d: number): RoadVertex => [tip[0] + dx * d / length, tip[1], tip[2] + dz * d / length]
  let best: ProfileLanding | undefined
  let nearest = Infinity
  for (const candidate of candidates) {
    if (candidate.spec === road.spec || (candidate.spec.kind === 'ramp' && road.spec.kind !== 'skybridge')) continue
    const faces = candidate.faces.filter(face => nearTerminal(face, tip, 3 * halfWidth))
    // Require a same-level receiver at the authored mouth before attempting a full-width fit.
    if (![-0.5, 0, 0.5, 1, 1.5].some(d => {
      const height = profileHeight(ahead(d), faces)
      return height !== undefined && Math.abs(height - tip[1]) <= 0.55
    })) continue
    const seat = seatChord(tip, previous, halfWidth, (left, right) => coversChord(left, right, faces))
    if (!seat) continue
    const travel = Math.hypot(seat[0] - tip[0], seat[2] - tip[2])
    if (travel >= nearest) continue
    seat[1] = profileHeight(seat, faces) ?? tip[1]
    best = { end, previous: tip, seat, faces }
    nearest = travel
  }
  return best
}

function subtractProfile(faces: readonly RoadFace[], profile: ProfileLanding): RoadFace[] {
  const output: RoadFace[] = []
  for (const face of faces) {
    let exposed: RoadFace[] = [face]
    for (const receiver of profile.faces) {
      exposed = exposed.flatMap(polygon => {
        const outside: RoadFace[] = []
        const shared = clip(polygon, receiver, outside)
        return coversArea(shared) ? outside : [polygon]
      })
    }
    for (const piece of exposed) {
      const fitted = piece.map((p): RoadVertex => {
        const y = profileHeight(p, profile.faces)
        return y === undefined || Math.abs(y - p[1]) < EPSILON ? p : [p[0], y, p[2]]
      })
      for (let i = 1; i + 1 < fitted.length; i++) {
        const a = fitted[0], b = fitted[i], c = fitted[i + 1]
        if (roadTriangleArea(a, b, c) > EPSILON) output.push([a, b, c])
      }
    }
  }
  return output
}

function buildRoad(road: RoadPlan, profiles: readonly ProfileLanding[] = []): ResolvedRoad {
  const points = road.points.slice()
  for (const profile of profiles) points[profile.end] = profile.seat
  const edges = ribbonEdges(points, road.spec.halfWidth, road.closed)
  const count = points.length - (road.closed ? 0 : 1)
  const sectionProfiles = new Map<number, ProfileLanding>()
  for (const profile of profiles) {
    const end = profile.end, step = end === 0 ? 1 : -1
    const blendRun = Math.max(3, road.spec.halfWidth * 2)
    const fittedCorners = new Map<RoadVertex, RoadVertex>()
    let distance = 0
    for (let k = end; k >= 0 && k < points.length && distance < blendRun; k += step) {
      if (road.landings.some(landing => k >= landing.firstSegment && k <= landing.lastSegment + 1)) break
      const t = Math.min(1, distance / blendRun)
      const weight = 1 - t * t * (3 - 2 * t)
      for (const edge of [edges.left, edges.right]) {
        const p = edge[k], seam = edge[end]
        const fitted = fittedCorners.get(p)
        if (fitted) {
          edge[k] = fitted
          continue
        }
        const rise = (profileHeight(seam, profile.faces) ?? profile.seat[1]) - profile.previous[1]
        const y = profileHeight(p, profile.faces)
        edge[k] = [p[0], y ?? (k === end ? profile.seat[1] : p[1] + rise * weight), p[2]]
        fittedCorners.set(p, edge[k])
      }
      const next = points[k + step]
      if (!next) break
      const segment = Math.min(k, k + step)
      sectionProfiles.set(segment, profile)
      distance += Math.hypot(next[0] - points[k][0], next[2] - points[k][2])
    }
  }
  const approach = Array.from({ length: count }, (_, i) => {
    const j = (i + 1) % points.length
    return ribbonTriangles(edges.left[i], edges.right[i], edges.right[j], edges.left[j])
  })
  const sections = approach.map((faces, i) => {
    const flat = road.landings.find(landing => i >= landing.firstSegment && i <= landing.lastSegment)
    if (flat) return landedRoadFaces(faces, flat)
    const profile = sectionProfiles.get(i)
    return profile ? subtractProfile(faces, profile) : faces
  })
  return { points, edges, approach, sections }
}

export function resolveRoads(
  primitives: readonly ArchPrimitive[], lod: SpaceBaseLod, ground?: (x: number, z: number) => number,
): Map<number, ResolvedRoad> {
  const flats = landingSurfaces(primitives, lod)
  const plans = new Map<number, RoadPlan>()
  for (const [index, spec] of primitives.entries()) {
    if (spec.kind === 'overpass') {
      plans.set(index, { spec, points: spec.points, landings: [], closed: Boolean(spec.closed) })
    } else if (spec.kind === 'ramp' || spec.kind === 'skybridge') {
      const points = spec.kind === 'skybridge' ? skybridgeCenterline(spec.from, spec.to)
        : spec.terrainSeated ? spec.points : anchorRampPointsToTerrain(spec.points, spec.halfWidth, ground, spec.groundEntry)
      plans.set(index, { spec, ...resolveFlatLandings(points, spec.halfWidth, flats), closed: false })
    }
  }
  // Interior receiver faces are stable even when one of its own endpoints seats against a deck.
  const flatRoads = new Map<number, ResolvedRoad>()
  const candidates: { spec: RouteSpec; faces: readonly RoadFace[] }[] = []
  for (const [index, plan] of plans) {
    const prepared = buildRoad(plan)
    flatRoads.set(index, prepared)
    if (plan.spec.kind === 'ramp' && plan.spec.openTip) continue
    candidates.push({
      spec: plan.spec,
      faces: prepared.sections.flatMap((faces, i, sections) =>
        plan.closed || (i > 0 && i < sections.length - 1) ? faces.map(([a, b, c]) => [c, b, a]) : []),
    })
  }
  const roads = new Map<number, ResolvedRoad>()
  for (const [index, road] of plans) {
    const profiles: ProfileLanding[] = []
    if (road.spec.kind !== 'overpass') {
      const last = road.points.length - 1
      for (const end of [0, last]) {
        if (road.spec.kind === 'ramp' && road.spec.openTip && end === last) continue
        if (road.landings.some(landing => end === 0 ? landing.firstSegment === 0 : landing.lastSegment === last - 1)) continue
        const profile = chooseProfile(road, end, candidates)
        if (profile) profiles.push(profile)
      }
    }
    roads.set(index, profiles.length ? buildRoad(road, profiles) : flatRoads.get(index)!)
  }
  return roads
}
