/**
 * A start in daylight for a player joining a public world whose landing is in night (#1004).
 *
 * The owner, asked where such a player starts: "Daylight in public worlds, with friends when invited". The sun belongs to
 * the room and stays put, so the newcomer starts on the day side instead: near the hour a new world of that planet opens at,
 * which is also the one the dive from space shows, on the road point nearest the landing, facing along the road toward it.
 * Where no road is there, level open ground is. The nearest morning was tried first: at half past seven Fire still looked
 * like dusk. Daylight means the sun on the vehicle too: the hour alone once put a newcomer on a canyon floor in deep shade.
 */
import { Vector3 } from 'three/webgpu'
import { wrapDelta } from '../../../shared/wrap'
import { currentDeclination, dayNow } from '../sky/dayCycle'
import { daylightWhere, hourWhere } from '../sky/hourWhere'
import { solarCoordinates, sunDirection, type Vec3 } from '../sky/skyMath'
import { sunAzimuth, sunSpatialScale, sunTilt } from '../sky/skyParams'
import type { Terrain } from '../Terrain'

/** Roads across open ground. The volcano's climb and its rim are no place to be set down. */
const OPEN_ROADS = new Set(['plain', 'hill'])
/** Hours by the local sun that still count as the planet's own best light. */
const GOOD_LIGHT = 1
/** A landing this near to sunrise or sunset, in hours, is as dark as night, or will be before its visitor has driven off. */
export const LOW_SUN = 1
/** Road points are about 4 m apart; one in four is choice enough. On open ground, metres between the places tried. */
const POINT_STEP = 4, GROUND_STEP = 32
/** Metres between the heights compared along a ray to the sun, and the climb after which no hill can meet it. */
const SUN_STEP = 8, SUN_CLIMB = 600
/** Places beside the start for those who come at the same moment, and how far apart they stand. */
const BESIDE = 8, APART = 9

export type DayGround = Pick<Terrain, 'heightAt' | 'normalAt' | 'size' | 'wrapSize' | 'liquidHeightAt' | 'liquidKindAt' | 'isInsideCavernAt' | 'meetClear' | 'roadPaths'>
export interface DaySeat { position: Vector3; heading: number; beside: readonly { x: number; z: number }[] }
interface Place { x: number; z: number; good: boolean; off: number; d2: number; heading(): number }

const tileOf = (terrain: DayGround) => terrain.wrapSize || terrain.size

/** Whether the sun is up at a place, by the hour and the latitude there, and at least `margin` hours from rising or setting. */
export function sunIsUp(x: number, z: number, size: number, margin = 0): boolean {
  const hour = hourWhere(x, size), { sunrise, sunset } = daylightWhere(z, size)
  return hour > sunrise + margin && hour < sunset - margin
}

const _solar = { longitude: 0, latitude: 0 }, _sun: Vec3 = [0, 0, 0]
/** Whether the sun reaches a vehicle on the ground at (x, z): no hill, canyon wall or crater rim stands between. */
export function sunReaches(terrain: DayGround, x: number, z: number): boolean {
  const size = tileOf(terrain)
  solarCoordinates(x, z, size, sunSpatialScale.value, sunTilt.value, _solar)
  sunDirection(hourWhere(x, size), _solar.latitude * 180 / Math.PI, sunAzimuth.value, _sun, currentDeclination(dayNow()))
  if (!(_sun[1] > 0)) return false
  const flat = Math.hypot(_sun[0], _sun[2])
  if (flat < 1e-6) return true
  const dx = _sun[0] / flat, dz = _sun[2] / flat, climb = _sun[1] / flat, from = terrain.heightAt(x, z) + 1
  for (let d = SUN_STEP; d < size / 2 && d * climb < SUN_CLIMB; d += SUN_STEP) {
    if (terrain.heightAt(x + dx * d, z + dz * d) > from + climb * d) return false
  }
  return true
}

/**
 * The nearest start to `landing` in sun near the local hour `best`, or failing that in any daylight; undefined when there is
 * none. `others`: where people already stand.
 */
export function daySeat(terrain: DayGround, landing: { x: number; z: number }, best: number, others: readonly { x: number; z: number }[] = []): DaySeat | undefined {
  const size = tileOf(terrain), wrap = terrain.wrapSize ?? 0
  const gap = (from: number, to: number) => wrap > 0 ? wrapDelta(from, to, wrap) : to - from
  // Heading 0 faces -Z; heading h faces (-sin h, -cos h).
  const facing = (x: number, z: number) => Math.atan2(-x, -z)
  const normal = new Vector3()

  const place = (x: number, z: number, heading: () => number): Place | undefined => {
    if (!sunIsUp(x, z, size)) return
    const off = Math.abs((hourWhere(x, size) - best + 36) % 24 - 12)
    return { x, z, heading, good: off <= GOOD_LIGHT, off, d2: gap(x, landing.x) ** 2 + gap(z, landing.z) ** 2 }
  }
  // In good light the nearest comes first, and out of it the best lit.
  const order = (a: Place, b: Place) => Number(b.good) - Number(a.good) || (a.good ? a.d2 - b.d2 : a.off - b.off)

  /** Dry, level ground under open sky, with nothing solid and nobody on it. */
  const stands = (x: number, z: number, reach: number) => {
    const y = terrain.heightAt(x, z)
    return Number.isFinite(y) && terrain.liquidKindAt?.(x, z) == null && !((terrain.liquidHeightAt?.(x, z) ?? -Infinity) > y)
      && terrain.normalAt(x, z, normal).y > 0.9 && terrain.isInsideCavernAt?.(x, y + 1, z) !== true
      && terrain.meetClear?.(x, z, reach) !== false
      && !others.some(o => Math.hypot(gap(x, o.x), gap(z, o.z)) < APART)
  }
  const level = (x: number, z: number) => {
    const y = terrain.heightAt(x, z)
    return stands(x, z, 8) && [[6, 0], [-6, 0], [0, 6], [0, -6]].every(([ox, oz]) => Math.abs(terrain.heightAt(x + ox, z + oz) - y) < 1 && stands(x + ox, z + oz, 2))
  }

  const roads: Place[] = []
  for (const { kind, points } of terrain.roadPaths?.() ?? []) {
    if (!OPEN_ROADS.has(kind)) continue
    for (let i = 1; i < points.length - 1; i += POINT_STEP) {
      const p = points[i], a = points[i - 1], b = points[i + 1]
      // A road well off its ground is a bridge or a tunnel.
      if (Math.abs(p.y - terrain.heightAt(p.x, p.z)) > 1.5) continue
      const at = place(p.x, p.z, () => {
        const x = gap(a.x, b.x), z = gap(a.z, b.z), away = x * gap(p.x, landing.x) + z * gap(p.z, landing.z) < 0
        return away ? facing(-x, -z) : facing(x, z)
      })
      if (at) roads.push(at)
    }
  }
  roads.sort(order)
  let open: Place[] | undefined
  const ground = () => {
    if (open) return open
    open = []
    for (let x = (GROUND_STEP - size) / 2; x < size / 2; x += GROUND_STEP) {
      for (let z = (GROUND_STEP - size) / 2; z < size / 2; z += GROUND_STEP) {
        const at = place(x, z, () => facing(gap(x, landing.x), gap(z, landing.z)))
        if (at) open.push(at)
      }
    }
    return open.sort(order)
  }

  const onRoad = (p: Place) => stands(p.x, p.z, 3), onGround = (p: Place) => level(p.x, p.z), sunny = (p: Place) => sunReaches(terrain, p.x, p.z)
  const found = roads.find(p => p.good && onRoad(p) && sunny(p)) ?? ground().find(p => p.good && onGround(p) && sunny(p))
    ?? roads.find(p => onRoad(p) && sunny(p)) ?? ground().find(p => onGround(p) && sunny(p))
    ?? roads.find(onRoad) ?? ground().find(onGround)
  if (!found) return
  // Everybody who comes at the same moment counts the same places, before they have heard of each other.
  const near = (a: { x: number; z: number }, b: { x: number; z: number }) => Math.hypot(gap(a.x, b.x), gap(a.z, b.z))
  const beside: { x: number; z: number }[] = []
  for (let ring = 1; ring <= 4 && beside.length < BESIDE; ring++) {
    for (let k = 0; k < 8 && beside.length < BESIDE; k++) {
      const turn = found.heading() + k * Math.PI / 4, at = { x: found.x - Math.sin(turn) * APART * ring, z: found.z - Math.cos(turn) * APART * ring }
      if (stands(at.x, at.z, 3) && beside.every(b => near(at, b) >= APART - 2)) beside.push(at)
    }
  }
  return { position: new Vector3(found.x, terrain.heightAt(found.x, found.z), found.z), heading: found.heading(), beside }
}
