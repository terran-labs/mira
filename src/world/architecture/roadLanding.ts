import { MAX_DRIVABLE_RAMP_TAN, type ArchPrimitive, type DeckSpec, type RoomSpec } from './grammar'
import type { SpaceBaseLod } from './meshBuilder'
import { ribbonEdges, roadTriangleArea, type RoadPoint, type RoadVertex } from './roadRibbon'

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
    const tx = (tip[0] - next[0]) / length, tz = (tip[2] - next[2]) / length
    const candidates = surfaces.filter(deck => {
      if (Math.abs(tip[1] - deck.y) > END_HEIGHT_TOLERANCE) return false
      return deck.outer.every((a, i) => {
        const b = deck.outer[(i + 1) % deck.outer.length]
        return side(a, b, tip) >= -Math.max(0.5, halfWidth * 0.5) * Math.hypot(b[0] - a[0], b[2] - a[2])
      })
    }).sort((a, b) => Math.abs(tip[1] - a.y) - Math.abs(tip[1] - b.y))
    for (const deck of candidates) {
      const { outer, inner } = deck
      // Move farther onto the deck only along the incoming heading, preserving the lane width.
      // An edge-only contact can leave half the vehicle outside; require the complete chord.
      let seated: RoadVertex | undefined
      for (let run = 0; run <= halfWidth * 2.5; run += 0.25) {
        const p: RoadVertex = [tip[0] + tx * run, deck.y, tip[2] + tz * run]
        const left: RoadVertex = [p[0] - tz * halfWidth, deck.y, p[2] + tx * halfWidth]
        const right: RoadVertex = [p[0] + tz * halfWidth, deck.y, p[2] - tx * halfWidth]
        if (!inside(left, outer) || !inside(right, outer)) continue
        if (inner.length && !inner.some((a, i) => {
          const b = inner[(i + 1) % inner.length]
          return side(a, b, left) < 0 && side(a, b, right) < 0
        })) continue
        seated = p
        break
      }
      if (!seated) continue
      points[end] = seated
      const { left, right } = ribbonEdges(points, halfWidth, false)
      let flatStation = end
      for (let k = end + step; k >= 0 && k < points.length; k += step) {
        const j = k - step
        const reach = [left[k], right[k], right[j], left[j]]
        if (clip(reach, outer).length < 3) break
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
