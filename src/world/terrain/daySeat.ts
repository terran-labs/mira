/**
 * A seat in daylight for a player joining a public world while its arrival pad is in night
 * (#1004). The owner, 24 December 2026, asked where such a player starts: "Daylight in public
 * worlds, with friends when invited". The sun belongs to the room and stays put, and every world
 * has one pad, so the newcomer starts on a road on the day side instead: of the road points where
 * it is morning, the one nearest the pad, facing along the road toward it. An archipelago's few
 * roads can all be in night at once, so level open ground in daylight is the second choice.
 *
 * Daylight means the sun on the vehicle, not only a morning hour: the first frames sat a newcomer
 * at 10:23 on a canyon floor in deep shade. Ground in the shade of a hill is the last resort.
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
/** Metres between the places tried on open ground. */
const GROUND_STEP = 32
/** Metres between the heights compared along a ray to the sun, and the climb after which no hill can meet it. */
const SUN_STEP = 8, SUN_CLIMB = 600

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
  /** True where the ground off the roads is level, dry and free of trees, rocks and buildings. */
  open: (x: number, z: number) => boolean
  /** True where the sun reaches the ground, with no hill in the way (sunReaches). */
  sunny: (x: number, z: number) => boolean
}

/** True where the sun reaches a vehicle on the ground at (x, z): no hill, canyon wall or crater rim stands between. */
export function sunReaches(heightAt: (x: number, z: number) => number, x: number, z: number, sun: readonly [number, number, number], size: number): boolean {
  if (!(sun[1] > 0)) return false
  const flat = Math.hypot(sun[0], sun[2]), from = heightAt(x, z) + 1
  if (flat < 1e-6) return true
  const dx = sun[0] / flat, dz = sun[2] / flat, climb = sun[1] / flat
  for (let d = SUN_STEP; d < size / 2 && d * climb < SUN_CLIMB; d += SUN_STEP) {
    if (heightAt(x + dx * d, z + dz * d) > from + climb * d) return false
  }
  return true
}

/** The nearest sunlit seat to the pad where it is morning, or failing that anywhere in daylight, on a road if any will do; null when there is none. */
export function daySideSeat(options: DaySeatOptions): DaySeat | null {
  const { roads, pad, planetHour, size, wrap, clear, open, sunny } = options
  // Morning is the span a first arrival's own hour may be tuned over, so half the day is ahead.
  const from = sunArrivalHour.def.min!, to = sunArrivalHour.def.max!
  interface Place { x: number; z: number; morning: boolean; d2: number }
  const seats: (Place & { road: TerrainRoadPath; i: number })[] = []
  /** The way to the pad from a place, the short way round. */
  const dx = (x: number) => wrap > 0 ? wrapDelta(x, pad.x, wrap) : pad.x - x
  const dz = (z: number) => wrap > 0 ? wrapDelta(z, pad.z, wrap) : pad.z - z
  /** A place in daylight, or null at night. */
  const place = (x: number, z: number): Place | null => {
    const hour = localHourAt(planetHour, x, size)
    if (!isDaylight(hour)) return null
    const ax = dx(x), az = dz(z)
    return { x, z, morning: hour >= from && hour <= to, d2: ax * ax + az * az }
  }
  const order = (a: Place, b: Place) => Number(b.morning) - Number(a.morning) || a.d2 - b.d2
  for (const road of roads) {
    if (!OPEN_ROADS.has(road.kind)) continue
    for (let i = 1; i < road.points.length - 1; i += POINT_STEP) {
      const at = place(road.points[i].x, road.points[i].z)
      if (at) seats.push({ ...at, road, i })
    }
  }
  seats.sort(order)
  const onRoad = (lit: boolean): DaySeat | null => {
    for (const { road, i } of seats) {
      const p = road.points[i]
      if ((lit && !sunny(p.x, p.z)) || !clear(p.x, p.y, p.z)) continue
      const a = road.points[i - 1], b = road.points[i + 1]
      let tx = wrap > 0 ? wrapDelta(a.x, b.x, wrap) : b.x - a.x, tz = wrap > 0 ? wrapDelta(a.z, b.z, wrap) : b.z - a.z
      if (tx * dx(p.x) + tz * dz(p.z) < 0) { tx = -tx; tz = -tz }
      // Heading 0 faces -Z; heading h faces (-sin h, -cos h).
      return { x: p.x, z: p.z, heading: Math.atan2(-tx, -tz) }
    }
    return null
  }
  const sunlitRoad = onRoad(true)
  if (sunlitRoad) return sunlitRoad
  const ground: Place[] = [], half = size / 2
  for (let x = -half + GROUND_STEP / 2; x < half; x += GROUND_STEP) {
    for (let z = -half + GROUND_STEP / 2; z < half; z += GROUND_STEP) {
      const at = place(x, z)
      if (at) ground.push(at)
    }
  }
  ground.sort(order)
  const onGround = (lit: boolean): DaySeat | null => {
    const found = ground.find(p => (!lit || sunny(p.x, p.z)) && open(p.x, p.z))
    return found ? { x: found.x, z: found.z, heading: Math.atan2(-dx(found.x), -dz(found.z)) } : null
  }
  return onGround(true) ?? onRoad(false) ?? onGround(false)
}
