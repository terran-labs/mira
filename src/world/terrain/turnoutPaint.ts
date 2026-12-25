/**
 * The painted shape of a turnout: the level disc a road ends at, joined to that road (#1009).
 *
 * Everything that draws, sounds or drives a road reads one number, the distance to the nearest
 * centreline. A turnout has no centreline, so it says what that number should be over its ground:
 * under the paint's edge (ROAD_WIDTH / 2) out to TURNOUT_VERGE from the disc's rim, rising past
 * the edge as it would across a road's own shoulder. The far map (paintTurnouts, roadArrivals.ts)
 * and the texture drawn round the camera (RoadField, material.ts) both read it here, so the disc
 * keeps one outline from the air to the driving seat.
 */
import { distanceToPolylineCapped } from './raster'
import { ROAD_FLAT_HALF, ROAD_WIDTH } from './roadConstants'
import type { RoadTurnout } from './roadArrivals'
import type { Road, RoadPoint } from './roads'

const EDGE = ROAD_WIDTH / 2
/** Bare level ground left between the paint and the disc's rim, metres. */
const TURNOUT_VERGE = 1
/**
 * What the middle of a disc reads. Outside the wheel ruts and the guide channels, which follow a
 * centreline and would draw rings here, and inside the 2.4 m that sounds and grips as a worn
 * track (surface.ts), so the disc drives as the road into it does.
 */
const TURNOUT_FLOOR = 2.3
/** The paint widens from the road to the disc over the road's last stretch, metres. */
const JOIN_RUN = 12

/**
 * A taper from the road's painted width at (x, z) to the disc: the hull of the two circles, kept
 * to the level strip of the road it joins. Past a small disc or a bend the hull cuts the corner,
 * and what lies there is the bank.
 */
interface Taper { x: number; z: number; ux: number; uz: number; length: number; a: number; b: number; road: RoadPoint[] }

export interface TurnoutShape {
  x: number
  z: number
  /** Radius of the paint: the disc's, less the verge. */
  radius: number
  tapers: Taper[]
  /** The box round the painted shape. */
  minX: number
  maxX: number
  minZ: number
  maxZ: number
}

export function turnoutShapes(turnouts: readonly RoadTurnout[], roads: readonly Road[]): TurnoutShape[] {
  return turnouts.map((t) => {
    const radius = t.radius - TURNOUT_VERGE
    const shape: TurnoutShape = { x: t.x, z: t.z, radius, tapers: [], minX: t.x - radius, maxX: t.x + radius, minZ: t.z - radius, maxZ: t.z + radius }
    const taper = (p: RoadPoint, road: RoadPoint[]) => {
      const dx = t.x - p.x, dz = t.z - p.z, length = Math.sqrt(dx * dx + dz * dz)
      // The road's width there already lies inside the disc.
      if (length <= radius - EDGE) return
      const b = (EDGE - radius) / length
      shape.tapers.push({ x: p.x, z: p.z, ux: dx / length, uz: dz / length, length, a: Math.sqrt(1 - b * b), b, road })
      shape.minX = Math.min(shape.minX, p.x - EDGE)
      shape.maxX = Math.max(shape.maxX, p.x + EDGE)
      shape.minZ = Math.min(shape.minZ, p.z - EDGE)
      shape.maxZ = Math.max(shape.maxZ, p.z + EDGE)
    }
    for (const road of roads) {
      const pts = road.points, last = pts.length - 1
      if (road.closed || last < 1) continue
      for (const atStart of [true, false]) {
        const at = (k: number) => pts[atStart ? k : last - k]
        const end = at(0)
        if ((end.x - t.x) ** 2 + (end.z - t.z) ** 2 >= t.radius * t.radius) continue
        // From where the road ends, and from a little way back: a disc beside the road then takes
        // in the corner between them, and one straight ahead opens out evenly.
        let k = 0
        const strip = [end]
        for (let i = 0, run = 0; i < last && run < JOIN_RUN + ROAD_FLAT_HALF; i++) {
          if (run < JOIN_RUN) k = i + 1
          run += Math.sqrt((at(i + 1).x - at(i).x) ** 2 + (at(i + 1).z - at(i).z) ** 2)
          strip.push(at(i + 1))
        }
        taper(end, strip)
        taper(at(k), strip)
      }
    }
    return shape
  })
}

/** How much of the summit road wears its turnout's flagstone, metres. */
const PAVED_RUN = 60

/** The point a summit road's flagstone begins at, where it ends at one of these turnouts; else -1. */
export function pavedFrom(road: Road, turnouts: readonly RoadTurnout[]): number {
  const pts = road.points
  let i = pts.length - 1
  if (road.kind !== 'volcano' || road.closed || i < 1) return -1
  if (!turnouts.some(t => (pts[i].x - t.x) ** 2 + (pts[i].z - t.z) ** 2 < t.radius * t.radius)) return -1
  for (let run = 0; i > 0 && run < PAVED_RUN; i--) run += Math.sqrt((pts[i].x - pts[i - 1].x) ** 2 + (pts[i].z - pts[i - 1].z) ** 2)
  return i
}

/** The distance to a centreline that (x, z) should read as part of this turnout, metres. */
export function turnoutRoadDist(shape: TurnoutShape, x: number, z: number): number {
  let out = Math.sqrt((x - shape.x) ** 2 + (z - shape.z) ** 2) - shape.radius
  for (const t of shape.tapers) {
    const px = x - t.x, pz = z - t.z
    const along = px * t.ux + pz * t.uz, across = Math.abs(px * t.uz - pz * t.ux)
    const k = along * t.a - across * t.b
    // Level with the hull's straight side. Beyond it the disc's own circle is nearest; before it, the road's.
    if (k > t.a * t.length) continue
    const d = k < 0 ? Math.sqrt(px * px + pz * pz) - EDGE : across * t.a + along * t.b - EDGE
    if (d < out) out = Math.min(out, Math.max(d, distanceToPolylineCapped(t.road, false, x, z, out + ROAD_FLAT_HALF) - ROAD_FLAT_HALF))
  }
  return Math.max(TURNOUT_FLOOR, EDGE + out)
}
