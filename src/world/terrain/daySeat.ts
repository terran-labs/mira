/**
 * A seat in daylight for a player joining a public world while its arrival pad is in night
 * (#1004). The owner, 24 December 2026, asked where such a player starts: "Daylight in public
 * worlds, with friends when invited". The sun belongs to the room and stays put, and every world
 * has one pad, so the newcomer starts on a road on the day side instead: of the road points where
 * it is morning, the one nearest the pad, facing along the road toward it.
 *
 * Pure: the caller (src/net/index.ts) says what ground its vehicle can stand on.
 */
import { wrapDelta } from '../../../shared/wrap'
import { sunArrivalHour } from '../sky/dayParams'
import { isDaylight, localHourAt } from '../sky/arrival'
import type { TerrainRoadPath } from '../Terrain'

/** Roads across open ground. The volcano's climb, its rim and ramps are no place to be set down. */
const OPEN_ROADS = new Set(['plain', 'hill'])
/** Road points are about 4 m apart; one in four is choice enough. */
const POINT_STEP = 4

export interface DaySeat { x: number; z: number; heading: number }

export interface DaySeatOptions {
  roads: readonly TerrainRoadPath[]
  pad: { x: number; z: number }
  /** The planet's hour now (dayCycle.ts, currentHour). */
  planetHour: number
  /** The tile's side in metres. */
  size: number
  /** The wrap length, or 0 where the world does not wrap. */
  wrap: number
  /** False where this vehicle cannot be set down: lava, water, a roof overhead, a bridge, a steep bank. */
  clear: (x: number, y: number, z: number) => boolean
}

/** The nearest road seat to the pad where it is morning, or failing that anywhere in daylight; null when there is none. */
export function daySideSeat(options: DaySeatOptions): DaySeat | null {
  const { roads, pad, planetHour, size, wrap, clear } = options
  // Morning is the span a first arrival's own hour may be tuned over, so half the day is ahead.
  const from = sunArrivalHour.def.min!, to = sunArrivalHour.def.max!
  const seats: { road: TerrainRoadPath; i: number; morning: boolean; d2: number }[] = []
  const dx = (x: number) => wrap > 0 ? wrapDelta(pad.x, x, wrap) : pad.x - x
  const dz = (z: number) => wrap > 0 ? wrapDelta(pad.z, z, wrap) : pad.z - z
  for (const road of roads) {
    if (!OPEN_ROADS.has(road.kind)) continue
    for (let i = 1; i < road.points.length - 1; i += POINT_STEP) {
      const p = road.points[i], hour = localHourAt(planetHour, p.x, size)
      if (!isDaylight(hour)) continue
      const x = dx(p.x), z = dz(p.z)
      seats.push({ road, i, morning: hour >= from && hour <= to, d2: x * x + z * z })
    }
  }
  seats.sort((a, b) => Number(b.morning) - Number(a.morning) || a.d2 - b.d2)
  for (const { road, i } of seats) {
    const p = road.points[i]
    if (!clear(p.x, p.y, p.z)) continue
    const a = road.points[i - 1], b = road.points[i + 1]
    let tx = wrap > 0 ? wrapDelta(b.x, a.x, wrap) : b.x - a.x, tz = wrap > 0 ? wrapDelta(b.z, a.z, wrap) : b.z - a.z
    if (tx * dx(p.x) + tz * dz(p.z) < 0) { tx = -tx; tz = -tz }
    // Heading 0 faces -Z; heading h faces (-sin h, -cos h).
    return { x: p.x, z: p.z, heading: Math.atan2(-tx, -tz) }
  }
  return null
}
