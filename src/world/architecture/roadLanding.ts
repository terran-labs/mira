import { LEVIATHAN_MIN_HALF_WIDTH, MAX_DRIVABLE_RAMP_TAN, type ArchPrimitive, type DeckSpec, type RoomSpec } from './grammar'
import type { SpaceBaseLod } from './meshBuilder'
import {
  computeJunctionFlares,
  computeRoadBanking,
  ribbonEdges,
  ribbonTriangles,
  roadTriangleArea,
  skybridgeCenterline,
  type FlatBankZone,
  type RoadFlareJunction,
  type RoadObstacle,
  type RoadPoint,
  type RoadVertex,
} from './roadRibbon'
import { anchorRampPointsToTerrain } from './rampGrounding'

const EPSILON = 1e-7
const END_HEIGHT_TOLERANCE = 0.15
const MAX_LANDING_CORRECTION = 1.1
const PROFILE_OVERLAP = 0.10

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
  ring = false,
): RoadVertex | undefined {
  const heading = Math.atan2(tip[2] - next[2], tip[0] - next[0])
  // Try the authored heading first. A curved approach can finish tangentially just outside
  // a polygon corner, so also allow a shallow inward correction along the existing approach.
  const turns = [0, -0.18, 0.18, -0.36, 0.36, -0.54, 0.54]
  if (ring) turns.push(-0.75, 0.75, -1, 1, -1.25, 1.25, -Math.PI / 2, Math.PI / 2)
  const directions = turns.map(turn =>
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
        if (hasStoredArea(a, b, c)) output.push([a, b, c])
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
      const covered = (left: RoadVertex, right: RoadVertex) =>
        inside(left, outer) && inside(right, outer) && (!inner.length || !chordCoverage(left, right, [inner]).length)
      const seated = seatChord(tip, next, halfWidth, (left, right, center) => {
        if (!covered(left, right)) return false
        // Tight bends can hold the inside edge at the previous station. Verify the emitted
        // chord as well as the unclamped road width before removing the overlapping surface.
        const candidate = points.slice()
        candidate[end] = center
        const edges = ribbonEdges(candidate, halfWidth, false)
        return covered(edges.left[end], edges.right[end])
      }, inner.length > 0)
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
  readonly seat: RoadVertex
  readonly faces: readonly RoadFace[]
}

/** Shared context for organic junction flares and curve banking across a base plan (#1696). */
interface RoadContext {
  readonly flatZones: readonly FlatBankZone[]
  readonly flareJunctions: readonly RoadFlareJunction[]
  readonly obstacles: readonly RoadObstacle[]
  readonly ground?: (x: number, z: number) => number
}

/** Extract solid architectural obstacles that organic flares and railing fillets must keep clear of. */
export function roadObstacles(primitives: readonly ArchPrimitive[]): RoadObstacle[] {
  const obstacles: RoadObstacle[] = []
  for (const p of primitives) {
    switch (p.kind) {
      case 'dome':
      case 'oasis-pool':
        obstacles.push({ x: p.x, z: p.z, r: p.radius })
        break
      case 'onion-dome':
        obstacles.push({ x: p.x, z: p.z, r: p.radius * (p.swell ?? 1.25) })
        break
      case 'room':
        obstacles.push({ x: p.x, z: p.z, r: Math.hypot(p.halfWidth + p.wallThickness, p.length * 0.5) })
        break
      case 'arch':
        obstacles.push({ x: p.x, z: p.z, r: Math.hypot(p.halfSpan, p.sweep) + p.thickness })
        break
      case 'ogee-arch':
        obstacles.push({ x: p.x, z: p.z, r: Math.hypot(p.halfSpan + p.frameWidth, p.depth * 0.5) })
        break
      case 'spire':
        obstacles.push({ x: p.x, z: p.z, r: p.baseRadius + Math.hypot(p.leanX ?? 0, p.leanZ ?? 0) + 0.8 })
        break
      case 'minaret':
        obstacles.push({ x: p.x, z: p.z, r: p.baseRadius * 2.2 })
        break
      case 'shard':
        obstacles.push({ x: p.x, z: p.z, r: p.width * 0.5 + 0.8 })
        break
      case 'sail':
        obstacles.push({ x: p.x, z: p.z, r: p.mastRadius * 2 + 0.6 })
        break
    }
  }
  return obstacles
}

function buildRoadContext(primitives: readonly ArchPrimitive[], ground?: (x: number, z: number) => number): RoadContext {
  const flatZones: FlatBankZone[] = []
  const flareJunctions: RoadFlareJunction[] = []
  for (const p of primitives) {
    if (p.kind === 'deck' && p.y > 0.65) {
      flatZones.push({ x: p.x, y: p.y, z: p.z, radius: p.radius })
      // Only solid circular decks (and outer rims of large ring decks) invite wide bell-mouth flares.
      flareJunctions.push({ x: p.x, y: p.y, z: p.z, radius: p.radius, isDeck: true })
    } else if (p.kind === 'room') {
      flatZones.push({ x: p.x, y: p.y + p.ceilingHeight + 1.0, z: p.z, radius: Math.hypot(p.halfWidth, p.length * 0.5) })
    }
  }
  return { flatZones, flareJunctions, obstacles: roadObstacles(primitives), ground }
}

/** A positive area in doubles can collapse once the collider and render buffers use float32. */
function hasStoredArea(a: RoadVertex, b: RoadVertex, c: RoadVertex): boolean {
  if (roadTriangleArea(a, b, c) <= EPSILON) return false
  const ax = Math.fround(a[0]), az = Math.fround(a[2])
  const bx = Math.fround(b[0]), bz = Math.fround(b[2])
  const cx = Math.fround(c[0]), cz = Math.fround(c[2])
  return (bz - az) * (cx - ax) - (bx - ax) * (cz - az) > EPSILON * 2
}

export interface ResolvedRoad {
  readonly points: readonly RoadPoint[]
  readonly edges: ReturnType<typeof ribbonEdges>
  /** Inward bank angle (radians) at each station, matching `edges.bankAngles`. */
  readonly bankAngles: readonly number[]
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

function faceHeight(p: RoadPoint, [a, b, c]: RoadFace): number {
  const area = side(a, b, c)
  return a[1] + ((b[1] - a[1]) * side(c, a, p) + (c[1] - a[1]) * side(a, b, p)) / area
}

function profileHeight(p: RoadPoint, faces: readonly RoadFace[]): number | undefined {
  for (const face of faces) {
    if (inside(p, face)) return faceHeight(p, face)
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
    const seat = seatChord(tip, previous, halfWidth, (left, right, center) => {
      if (!coversChord(left, right, faces)) return false
      const segmentX = center[0] - previous[0], segmentZ = center[2] - previous[2]
      const segmentLength = Math.hypot(segmentX, segmentZ)
      if (segmentLength <= PROFILE_OVERLAP) return false
      // Positive overlap lets subtraction split the donor at every crease in the receiver.
      // A chord that only touches the boundary interpolates past the receiver's center crest.
      const behind = (p: RoadVertex): RoadVertex => [
        p[0] - segmentX * PROFILE_OVERLAP / segmentLength, p[1], p[2] - segmentZ * PROFILE_OVERLAP / segmentLength,
      ]
      return coversChord(behind(left), behind(right), faces)
    })
    if (!seat) continue
    const travel = Math.hypot(seat[0] - tip[0], seat[2] - tip[2])
    if (travel >= nearest) continue
    seat[1] = profileHeight(seat, faces) ?? tip[1]
    best = { end, seat, faces }
    nearest = travel
  }
  return best
}

function fittedProfilePoint(p: RoadVertex, profile: ProfileLanding, blendRun: number): RoadVertex {
  const onDeck = profileHeight(p, profile.faces)
  if (onDeck !== undefined) return Math.abs(onDeck - p[1]) <= MAX_LANDING_CORRECTION ? [p[0], onDeck, p[2]] : p
  let nearest2 = blendRun * blendRun
  let height = p[1]
  for (const face of profile.faces) {
    for (let i = 0; i < face.length; i++) {
      const a = face[i], b = face[(i + 1) % face.length]
      const dx = b[0] - a[0], dz = b[2] - a[2], length2 = dx * dx + dz * dz
      if (length2 < EPSILON) continue
      const t = Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[2] - a[2]) * dz) / length2))
      const distance2 = (p[0] - a[0] - t * dx) ** 2 + (p[2] - a[2] - t * dz) ** 2
      if (distance2 >= nearest2) continue
      nearest2 = distance2
      height = a[1] + (b[1] - a[1]) * t
    }
  }
  const t = Math.sqrt(nearest2) / blendRun
  const weight = 1 - t * t * (3 - 2 * t)
  return weight > EPSILON && Math.abs(height - p[1]) <= MAX_LANDING_CORRECTION
    ? [p[0], p[1] + (height - p[1]) * weight, p[2]] : p
}

function subtractProfile(
  faces: readonly RoadFace[], profile: ProfileLanding, fittedCorners: ReadonlyMap<RoadVertex, RoadVertex>,
  flatEdge?: readonly [RoadVertex, RoadVertex],
): RoadFace[] {
  const output: RoadFace[] = []
  for (const face of faces) {
    let exposed: RoadFace[] = [face]
    for (const receiver of profile.faces) {
      exposed = exposed.flatMap(polygon => {
        const outside: RoadFace[] = []
        const shared = clip(polygon, receiver, outside)
        const sameLevel = shared.every(p => {
          const height = profileHeight(p, [receiver])
          return height !== undefined && Math.abs(height - p[1]) <= MAX_LANDING_CORRECTION
        })
        return sameLevel && coversArea(shared) ? outside : [polygon]
      })
    }
    const fittedFace = face.map(p => fittedCorners.get(p) ?? p)
    for (const piece of exposed) {
      const fitted = piece.map(p => {
        if (flatEdge && Math.abs(side(flatEdge[0], flatEdge[1], p)) < EPSILON) return p
        const corner = face.indexOf(p)
        if (corner >= 0) return fittedFace[corner]
        const height = profileHeight(p, profile.faces)
        // Cuts on the receiver follow its surface. Extensions of its clipping lines can
        // also cut neighboring donor edges. Keep those points on the fitted donor plane.
        const y = height !== undefined && Math.abs(height - p[1]) <= MAX_LANDING_CORRECTION
          ? height : faceHeight(p, fittedFace)
        return [p[0], y, p[2]] as RoadVertex
      })
      for (let i = 1; i + 1 < fitted.length; i++) {
        const a = fitted[0], b = fitted[i], c = fitted[i + 1]
        if (hasStoredArea(a, b, c)) output.push([a, b, c])
      }
    }
  }
  return output
}

function isOrganicRoadEligible(spec: RouteSpec): boolean {
  // Keep Rift Spoketown (`terrainSeated: true`) and tiny synthetic test ramps untouched.
  if (spec.kind === 'ramp' && spec.terrainSeated) return false
  return spec.halfWidth >= LEVIATHAN_MIN_HALF_WIDTH
}

/** Keep a flared landing end chord strictly covered by its receiving deck or road surface. */
function clampFlaredLandings(
  points: readonly RoadPoint[],
  halfWidth: number,
  leftHalfWidths: number[],
  rightHalfWidths: number[],
  landings: readonly DeckLanding[],
  profiles: readonly ProfileLanding[],
): void {
  const n = points.length
  const baseEdges = ribbonEdges(points, halfWidth, false)
  const clampMonotonic = (end: number, step: -1 | 1, maxL: number, maxR: number) => {
    // Enforce monotonically non-increasing width moving away from a clamped landing end so a
    // road never bulges wider just outside the deck rim and pinches back into a V-notch (#1696).
    let capL = maxL, capR = maxR
    let walked = 0
    for (let k = end; k >= 0 && k < n && walked < 18; k += step) {
      if (k !== end) walked += Math.hypot(points[k][0] - points[k - step][0], points[k][2] - points[k - step][2])
      if (leftHalfWidths[k] > capL) leftHalfWidths[k] = capL
      else capL = leftHalfWidths[k]
      if (rightHalfWidths[k] > capR) rightHalfWidths[k] = capR
      else capR = rightHalfWidths[k]
    }
  }
  const clampStationToDeck = (station: number, landing: DeckLanding) => {
    const p = points[station], [rx, rz] = baseEdges.rightVecs[station]
    const valid = (lw: number, rw: number) => {
      const l: RoadVertex = [p[0] - rx * lw, p[1], p[2] - rz * lw]
      const r: RoadVertex = [p[0] + rx * rw, p[1], p[2] + rz * rw]
      return inside(l, landing.outer) && inside(r, landing.outer) &&
        (!landing.inner.length || !chordCoverage(l, r, [landing.inner]).length)
    }
    if (valid(leftHalfWidths[station], rightHalfWidths[station])) return
    let lo = 0, hi = 1
    const dl = leftHalfWidths[station] - halfWidth, dr = rightHalfWidths[station] - halfWidth
    for (let it = 0; it < 8; it++) {
      const mid = (lo + hi) * 0.5
      if (valid(halfWidth + dl * mid, halfWidth + dr * mid)) lo = mid
      else hi = mid
    }
    const maxL = halfWidth + dl * lo, maxR = halfWidth + dr * lo
    clampMonotonic(station, station === 0 ? 1 : -1, maxL, maxR)
  }
  for (const landing of landings) {
    const end = landing.firstSegment === 0 ? 0 : n - 1
    clampStationToDeck(end, landing)
  }
  for (const profile of profiles) {
    const station = profile.end
    const p = points[station], [rx, rz] = baseEdges.rightVecs[station]
    const valid = (lw: number, rw: number) => {
      const l: RoadVertex = [p[0] - rx * lw, p[1], p[2] - rz * lw]
      const r: RoadVertex = [p[0] + rx * rw, p[1], p[2] + rz * rw]
      return coversChord(l, r, profile.faces)
    }
    if (valid(leftHalfWidths[station], rightHalfWidths[station])) continue
    let lo = 0, hi = 1
    const dl = leftHalfWidths[station] - halfWidth, dr = rightHalfWidths[station] - halfWidth
    for (let it = 0; it < 8; it++) {
      const mid = (lo + hi) * 0.5
      if (valid(halfWidth + dl * mid, halfWidth + dr * mid)) lo = mid
      else hi = mid
    }
    const maxL = halfWidth + dl * lo, maxR = halfWidth + dr * lo
    clampMonotonic(station, station === 0 ? 1 : -1, maxL, maxR)
  }
}

function buildRoad(road: RoadPlan, context: RoadContext, profiles: readonly ProfileLanding[] = []): ResolvedRoad {
  const points = road.points.slice()
  for (const profile of profiles) points[profile.end] = profile.seat

  const eligible = isOrganicRoadEligible(road.spec)
  const flarePref = road.spec.flare
  const wantFlare = eligible && flarePref !== false && flarePref !== 0
  const flareScale = typeof flarePref === 'number' ? flarePref : 1

  let leftHalfWidths: number[] | undefined
  let rightHalfWidths: number[] | undefined
  if (wantFlare) {
    // For profile landings (road-to-road joins like Geodesic ramps onto the 360-deg ring), keep
    // road width clean at the join so RouteGuards welds both rails seamlessly; let the concave-corner
    // fillet sweep the junction guardrails organically wide.
    const junctions: RoadFlareJunction[] = [...context.flareJunctions]
    const flared = computeJunctionFlares(
      points, road.spec.halfWidth, road.closed, junctions, context.obstacles, context.ground, flareScale,
    )
    if (!road.closed && (road.landings.length || profiles.length)) {
      clampFlaredLandings(points, road.spec.halfWidth, flared.leftHalfWidths, flared.rightHalfWidths, road.landings, profiles)
    }
    leftHalfWidths = flared.leftHalfWidths
    rightHalfWidths = flared.rightHalfWidths
  }

  const bankPref = road.spec.kind !== 'skybridge' ? road.spec.bank : false
  const wantBank = eligible && road.spec.kind !== 'skybridge' && bankPref !== false && bankPref !== 0
  let bankAngles: number[] | undefined
  if (wantBank) {
    const extraFlatZones: FlatBankZone[] = [...context.flatZones]
    for (const profile of profiles) {
      extraFlatZones.push({ x: profile.seat[0], y: profile.seat[1], z: profile.seat[2], radius: road.spec.halfWidth * 1.4 })
    }
    bankAngles = computeRoadBanking(points, road.spec.halfWidth, road.closed, {
      maxBankRad: typeof bankPref === 'number' ? bankPref : undefined,
      flatZones: extraFlatZones,
      railGaps: road.spec.railGaps,
      ground: context.ground,
    })
  }

  const edges = ribbonEdges(points, road.spec.halfWidth, road.closed, {
    leftHalfWidths,
    rightHalfWidths,
    bankAngles,
  })
  const sourceLeft = edges.left.slice(), sourceRight = edges.right.slice()
  const count = points.length - (road.closed ? 0 : 1)
  const sectionProfiles = new Map<number, ProfileLanding>()
  const blendRun = Math.max(3, road.spec.halfWidth * 2)
  const isFlat = (station: number) => road.landings.some(landing => station >= landing.firstSegment && station <= landing.lastSegment + 1)
  for (const profile of profiles) {
    const end = profile.end, step = end === 0 ? 1 : -1
    const fittedCorners = new Map<RoadVertex, RoadVertex>()
    for (let k = end; k >= 0 && k < points.length; k += step) {
      if (isFlat(k)) break
      let shifted = false
      for (const edge of [edges.left, edges.right]) {
        const p = edge[k]
        const fitted = fittedCorners.get(p) ?? fittedProfilePoint(p, profile, blendRun)
        fittedCorners.set(p, fitted)
        edge[k] = fitted
        shifted ||= fitted !== p
      }
      if (!shifted || !points[k + step]) break
      const segment = Math.min(k, k + step)
      sectionProfiles.set(segment, profile)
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
    if (!profile) return faces
    const j = i + 1
    const fittedCorners = new Map([
      [sourceLeft[i], edges.left[i]], [sourceRight[i], edges.right[i]],
      [sourceRight[j], edges.right[j]], [sourceLeft[j], edges.left[j]],
    ])
    const flatStation = isFlat(i) ? i : isFlat(j) ? j : -1
    const flatEdge = flatStation < 0 ? undefined : [sourceLeft[flatStation], sourceRight[flatStation]] as const
    return subtractProfile(ribbonTriangles(sourceLeft[i], sourceRight[i], sourceRight[j], sourceLeft[j]), profile, fittedCorners, flatEdge)
  })
  return { points, edges, bankAngles: edges.bankAngles, approach, sections }
}

export function resolveRoads(
  primitives: readonly ArchPrimitive[], lod: SpaceBaseLod, ground?: (x: number, z: number) => number,
): Map<number, ResolvedRoad> {
  const flats = landingSurfaces(primitives, lod)
  const context = buildRoadContext(primitives, ground)
  const plans = new Map<number, RoadPlan>()
  for (const [index, spec] of primitives.entries()) {
    if (spec.kind === 'overpass') {
      plans.set(index, { spec, points: spec.points, landings: [], closed: Boolean(spec.closed) })
    } else if (spec.kind === 'ramp' || spec.kind === 'skybridge') {
      const points = spec.kind === 'skybridge' ? skybridgeCenterline(spec.from, spec.to, spec.halfWidth)
        // By height alone, a ramp up from the lowest pad was led on under it, down to the soil, and its rails came up through the paving.
        : spec.terrainSeated || spec.terrainFooting === false ? spec.points : anchorRampPointsToTerrain(spec.points, spec.halfWidth, ground, spec.groundEntry)
      plans.set(index, { spec, ...resolveFlatLandings(points, spec.halfWidth, flats), closed: false })
    }
  }
  // Interior receiver faces are stable even when one of its own endpoints seats against a deck.
  const flatRoads = new Map<number, ResolvedRoad>()
  const candidates: { spec: RouteSpec; faces: readonly RoadFace[] }[] = []
  for (const [index, plan] of plans) {
    const prepared = buildRoad(plan, context)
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
    roads.set(index, profiles.length ? buildRoad(road, context, profiles) : flatRoads.get(index)!)
  }
  return roads
}
