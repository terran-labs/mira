import { nearestImage, wrapDelta } from '../../../../shared/wrap'
import type { ResidentHome } from '../../creatures/glacialFauna/habitat'
import type { YetiGathering, YetiSeat } from '../../creatures/glacialFauna/yetiLife'
import { YETI_HOME_RADIUS } from '../../creatures/glacialFauna/yetiSpecies'
import type { CreatureWorld } from '../../creatures/plan'
import type { TerrainData } from '../../terrain/generate'
import { hash2 } from '../../terrain/noise'
import { distanceToPolylineCapped } from '../../terrain/raster'

const FOOTPRINT = 9.5 // shelter and sleds outside the seated family
const BUFFER = 5
const RISE = .1227845609029046 // tan(7 degrees)
const RING = 3.8

type Waters = Pick<TerrainData, 'size' | 'lava'>

/** The summit tarn, spring pools and rivers are separate from the resident survey's lakes. */
function dry(data: Waters, x: number, z: number, radius: number): boolean {
  const { size, lava } = data
  const overlaps = (p: { x: number; z: number; radius: number }) =>
    wrapDelta(x, p.x, size) ** 2 + wrapDelta(z, p.z, size) ** 2 <= (radius + p.radius) ** 2
  if ((lava.lake && overlaps(lava.lake)) || lava.pools.some(overlaps)) return false
  for (const river of lava.rivers) {
    if ((river.source && overlaps(river.source)) || overlaps(river.pool)) return false
    const r = radius + river.width / 2, b = river.bounds
    const px = nearestImage(x, (b.minX + b.maxX) / 2, size), pz = nearestImage(z, (b.minZ + b.maxZ) / 2, size)
    if (distanceToPolylineCapped(river.points, false, px, pz, r) < r) return false
  }
  return true
}

/** Sample both axes together. A diagonal hillside can pass each axis separately. */
function gentle(world: CreatureWorld, x: number, z: number): boolean {
  const h = world.ground(x, z)
  if (!Number.isFinite(h) || h <= world.water) return false
  const dx = 2 * Math.max(Math.abs(world.ground(x + .5, z) - h), Math.abs(world.ground(x - .5, z) - h))
  const dz = 2 * Math.max(Math.abs(world.ground(x, z + .5) - h), Math.abs(world.ground(x, z - .5) - h))
  return dx * dx + dz * dz < RISE * RISE
}

function apron(world: CreatureWorld, x: number, z: number): boolean {
  // The resident survey includes every pad, road, cave and lake, plus the cast's rock query.
  if (!gentle(world, x, z) || !world.clear?.(x, z, FOOTPRINT + BUFFER)) return false
  for (let i = -9; i <= 9; i++) for (let j = -9; j <= 9; j++) {
    if (i * i + j * j <= FOOTPRINT * FOOTPRINT && !gentle(world, x + i, z + j)) return false
  }
  return true
}

/** The driver can stop 8 to 12 m out and look back from another 10 m behind the vehicle.
 * Overlap discs along that whole line, keeping the full buffer between consecutive samples. */
function openApproach(world: CreatureWorld, x: number, z: number, ax: number, az: number): boolean {
  const radius = Math.sqrt(BUFFER * BUFFER + 1)
  for (let d = 8; d <= 22; d += 2) {
    const px = x + d * ax, pz = z + d * az
    if (!world.clear?.(px, pz, radius)) return false
    for (let side = -2; side <= 2; side++) {
      const sx = px + side * az, sz = pz - side * ax
      if (!gentle(world, sx, sz) || !gentle(world, sx - ax, sz - az)) return false
    }
  }
  return true
}

/** Keep the fire and the outer band of camp objects off the original daytime paths.
 * A path may enter from the front between the sleds and pass through the empty ring. */
function offRound(home: ResidentHome, x: number, z: number, ax: number, az: number): boolean {
  for (const member of home.group.members) for (const { path } of member.legs) {
    const margin = member.spec.species.radius * member.spec.scale + path.ds
    for (let i = 0; i < path.n; i++) {
      const dx = path.x[i] - x, dz = path.z[i] - z
      const d2 = dx * dx + dz * dz
      if (d2 < (1.6 + margin) ** 2) return false
      if (d2 > (FOOTPRINT + margin) ** 2 || d2 < (5.6 - margin) ** 2) continue
      if (dx * ax + dz * az < 0 || Math.abs(dx * az - dz * ax) > 4 - margin) return false
    }
  }
  return true
}

// The teacher sits across the fire from the opening. The first child can see the
// teacher's right hand. Unit offsets in the camp frame keep planning free of trig.
const PLACES = [
  [.259, -.966], [.707, -.707], [-.707, -.707], [-.259, -.966],
  [.966, -.259], [-.966, -.259], [.966, .259], [-.966, .259], [.707, .707], [-.707, .707],
]

function circle(home: ResidentHome, world: CreatureWorld, x: number, z: number, ax: number, az: number): YetiSeat[] | undefined {
  const seats: YetiSeat[] = []
  for (let i = 0; i < home.group.members.length; i++) {
    const [side, forward] = PLACES[i], length = Math.sqrt(side * side + forward * forward)
    const hx = -(side * az + forward * ax) / length, hz = (side * ax - forward * az) / length
    const sx = x - RING * hx, sz = z - RING * hz
    if (!gentle(world, sx, sz)) return
    seats.push({ x: sx, y: world.ground(sx, sz), z: sz, hx, hz })
  }
  return seats
}

/** Plan once on the same unwrapped coordinates as the round. Try the shortest walks
 * first, facing an existing stop. Never relocate the home to force a camp to fit. */
export function gatheringAt(seed: number, home: ResidentHome | undefined, survey: CreatureWorld, data: Waters): YetiGathering | undefined {
  const clear = survey.clear
  if (!home || !clear || !home.group.members.length || home.group.members.length > PLACES.length) return
  const world: CreatureWorld = { ...survey, clear: (x, z, r) => clear(x, z, r) && dry(data, x, z, r) }
  const { stops } = home.group
  const limit = Math.min(YETI_HOME_RADIUS, home.spec.home.radius) - FOOTPRINT
  if (limit <= 0) return
  const phase = 60 * hash2(1087, 1, seed) / 4294967296
  // A square perimeter gives 32 different bearings with identical results on all clients.
  const first = hash2(1087, 2, seed) % 32
  for (let d = 10; d <= 48; d += 2) for (let stop = 0; stop < stops.length; stop++) {
    for (let k = 0; k < 32; k++) {
      const i = (first + 13 * k) % 32, edge = i % 8 - 4
      const u = i < 8 ? edge : i < 16 ? 4 : i < 24 ? -edge : -4
      const v = i < 8 ? 4 : i < 16 ? -edge : i < 24 ? -4 : edge
      const length = Math.sqrt(u * u + v * v), ax = u / length, az = v / length
      const x = stops[stop].x - d * ax, z = stops[stop].z - d * az
      if ((x - home.x) ** 2 + (z - home.z) ** 2 > limit * limit) continue
      if (stops.some(s => (s.x - x) ** 2 + (s.z - z) ** 2 < d * d - .001)) continue
      if (!apron(world, x, z) || !openApproach(world, x, z, ax, az)) continue
      if (!offRound(home, x, z, ax, az)) continue
      const seats = circle(home, world, x, z, ax, az)
      if (seats) return { seed, phase, stop, hearth: { x, y: world.ground(x, z), z }, approach: { x: ax, z: az }, seats }
    }
  }
}
