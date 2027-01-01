/**
 * River sources (#1386, #1383). Every spring is open: a cleft or a mountain pool cut into the same
 * heightfield that drives terrain, water and collisions. None gets a cave of its own.
 * Keep the historical pass and placement names for callers that use spring clearances.
 */
import type { LiquidSample } from './inlandLiquid'
import { defineParam } from '../../../shared/params'
import { wrapDelta } from '../../../shared/wrap'
import { type TerrainData, type TerrainPass, SPAWN_BLEND_RADIUS } from './generate'
import { hasSpringHeadwaterSupport } from './hydrology'
import { findDrops, RIVER_DRAPE_DEPTH, RIVER_LAVA_DEPTH, type LavaRiver, type LavaRiverPoint } from './lava'
import { perlin, rng, smoothstep, subSeed } from './noise'
import { distanceToPolyline, normalize2, visitNearPolyline } from './raster'
import { ROAD_FLAT_HALF, ROAD_SHOULDER } from './roadConstants'
import { HeightSampler } from './sampler'
import { KIND_VOLCANIC } from './settings'
import { alpineTurnout, isSurveyedSpring } from './alpineTurnout'
import { CAVERN_LOOKS } from './caves/cavernLayout'
import type { CaveRoom } from './caves/cavernShape'

/** Showed or hid the rock shell removed for #819. Kept, unread, so worlds and rooms that carry it still load. */
export const worldSpringCaves = defineParam({
  id: 'world.springCaves',
  label: 'Mountain spring caves',
  group: 'World',
  scope: 'world',
  default: true as boolean,
  hidden: true,
})

export const worldSpringCaveGlow = defineParam({
  id: 'world.springCaveGlow',
  label: 'Lava cave glow',
  group: 'World',
  scope: 'world',
  default: 1,
  min: 0,
  max: 2,
  step: 0.1,
})

export const MIN_SPRING_CAVE_POOL_RADIUS = 5.2
/** Maximum vertical overhang (m) allowed between cave floor and carved cliff ground at mouth and front lip (#615). */
export const MAX_SPRING_CAVE_MOUTH_HANG = 25
export const MAX_SPRING_CAVE_FRONT_HANG = 32

export interface SpringCavePlacement extends LiquidSample {
  /** Mouth where the spring joins the original downhill channel, in canonical tile metres. */
  x: number
  /** Outlet bed elevation (`surfaceY - RIVER_LAVA_DEPTH`) in metres. */
  y: number
  z: number
  /** Liquid surface elevation across the source pool and its outlet at the cave mouth. */
  surfaceY: number
  /** Liquid surface elevation near the downstream lip (`+depthFront`). */
  frontSurfaceY: number
  /** Downstream unit vector in XZ (`p0 -> p2`). */
  dirX: number
  dirZ: number
  /** Outlet survey half-width at liquid height (m). */
  halfWidth: number
  /** Required portal clearance above `y` (m). */
  archHeight: number
  /** Upstream reservation behind `p0` (m). */
  depthBack: number
  /** Survey distance downstream (m). */
  depthFront: number
  /** Distance behind `p0` to the center of the spring pool (m). */
  poolCenterBack: number
  /** Canonical world X of the spring pool center. */
  poolX: number
  /** Canonical world Z of the spring pool center. */
  poolZ: number
  /** Plan radius of the reserved spring footprint (m). */
  chamberRadius: number
  /** Surveyed cavern clearance of the secret interior chamber above `y` (m). */
  chamberHeight: number
  /** Radius of the source pool (m). */
  poolRadius: number
  /** Width from the centreline to the recessed outlet bank on newer waterways. */
  outletHalfWidth?: number
  /** Side clearance for scatter (m). */
  wallThick: number
  /** Clearing radius for trees and groundcover (m). */
  clearRadius: number
  /** True when the world's inland rivers are lava (`KIND_VOLCANIC`). */
  hot: boolean
  /** Deterministic sub-seed for craggy rock displacement. */
  seed: number
}

const MAX_SPRING_CAVES = 6
const ROAD_SHOULDER_EDGE = ROAD_FLAT_HALF + ROAD_SHOULDER

/** Seeded 3D Perlin noise used for faceted cave rock displacement. */
export function caveReliefNoise(x: number, y: number, z: number, seed: number): number {
  return perlin(x + y * 0.43, z - y * 0.37, seed)
}

/**
 * Liquid surface height inside any spring pool at canonical `(x, z)`,
 * returning `fallback` outside all interior pools.
 */
export function springCavePoolSurfaceAt(
  caves: readonly SpringCavePlacement[] | undefined,
  x: number,
  z: number,
  fallback: number,
  hit?: LiquidSample,
): number {
  if (!caves || caves.length === 0) return fallback
  let y = fallback
  for (let i = 0; i < caves.length; i++) {
    const c = caves[i]
    if (!(c.poolRadius > 0) || c.surfaceY <= y) continue
    const dx = x - c.poolX
    const dz = z - c.poolZ
    // Match volcanics.ts Pillar 2 drawn disc tuck (+1.25 m into the rising interior shore ramp)
    // and carved outlet throat width (+1.5 m) so bilinear submerged cells agree with drawn water (#569, #629).
    const r = c.outletHalfWidth !== undefined ? c.poolRadius + 1.25 : c.poolRadius
    if (dx * dx + dz * dz < r * r) {
      y = c.surfaceY
      if (hit) hit.liquid = c.liquid ?? (c.hot ? 'lava' : 'water')
      continue
    }
    if (c.outletHalfWidth !== undefined && c.outletHalfWidth > 0) {
      const mdx = x - c.x
      const mdz = z - c.z
      const lx = mdx * c.dirZ - mdz * c.dirX
      const lz = mdx * c.dirX + mdz * c.dirZ
      if (lz >= -c.poolCenterBack && lz <= c.depthFront + 1.0 && Math.abs(lx) <= c.outletHalfWidth + 1.5) {
        y = c.surfaceY
        if (hit) hit.liquid = c.liquid ?? (c.hot ? 'lava' : 'water')
      }
    }
  }
  return y
}

/** Sample liquid surface height at downstream travel distance `dist` along `pts`. */
function sampleSurfaceAlongRiver(pts: readonly { x: number; y: number; z: number }[], dist: number): number {
  let acc = 0
  for (let i = 0; i + 1 < pts.length; i++) {
    const a = pts[i]
    const b = pts[i + 1]
    const dx = b.x - a.x, dz = b.z - a.z
    const segLen = Math.sqrt(dx * dx + dz * dz)
    if (segLen < 1e-6) continue
    if (acc + segLen >= dist) {
      const t = Math.max(0, Math.min(1, (dist - acc) / segLen))
      return Math.min(pts[0].y, a.y + (b.y - a.y) * t)
    }
    acc += segLen
  }
  return Math.min(pts[0].y, pts[pts.length - 1].y)
}

/** Farthest a pool may lie behind the start of its stream, metres, as far as the surveyed hollows go. */
const SEAT_REACH = 27
/** Turns off the stream's own bearing to try for a pool, radians. */
const SEAT_TURNS = [0, 0.5, -0.5, 1, -1, 1.5, -1.5]

/**
 * Where a spring with no surveyed hollow holds its pool. The whole pool and a cell of level water lie behind the point
 * where the stream starts to fall, so its rim meets the stream at one level on every side. With the fall starting
 * inside the rim the pool stood up to 19 m out over its own stream (#1383). Of the places clear of roads and other
 * water it takes the one that needs the least new rock round the rim, then the nearest and the straightest.
 */
function seatPool(data: TerrainData, ground: HeightSampler, river: LavaRiver, radius: number, level: number): { x: number; z: number } | undefined {
  const { cell, lava } = data
  const [mouth, next] = river.points
  const [dx, dz] = normalize2(next.x - mouth.x, next.z - mouth.z)
  const still = [...lava.pools, ...lava.rivers.flatMap(r => r.source ? [r.source, r.pool] : [r.pool]), ...(lava.lake ? [lava.lake] : [])]
  const rest = river.points.slice(1)
  const clear = (x: number, z: number): boolean => data.size / 2 - Math.max(Math.abs(x), Math.abs(z)) > radius + cell * 2
    && !data.roads.some(r => distanceToPolyline(r.points, r.closed, x, z) < ROAD_SHOULDER_EDGE + radius)
    && !data.layout.spawns.some(s => Math.hypot(x - s.x, z - s.z) < SPAWN_BLEND_RADIUS + radius)
    && !still.some(p => Math.hypot(x - p.x, z - p.z) < p.radius + radius + cell)
    && !lava.rivers.some(r => r !== river && r.points.length > 1 && distanceToPolyline(r.points, false, x, z) < r.width / 2 + radius + cell)
    && (rest.length < 2 || distanceToPolyline(rest, false, x, z) >= radius + cell)
  let seat: { x: number; z: number } | undefined, least = Infinity
  for (const turn of SEAT_TURNS) {
    // A wide molten ribbon folds over itself on a sharp turn out of its source.
    if (data.settings.kind === KIND_VOLCANIC && data.settings.look === 0 && data.layout.massif === 1 && Math.abs(turn) > .5) continue
    const c = Math.cos(turn), s = Math.sin(turn), outX = dx * c - dz * s, outZ = dx * s + dz * c
    for (let back = radius + cell; back <= SEAT_REACH; back += 3) {
      const x = mouth.x - outX * back, z = mouth.z - outZ * back
      if (!clear(x, z)) continue
      let low = 0
      for (let k = 0; k < 16; k++) {
        const rx = Math.cos(k * Math.PI / 8), rz = Math.sin(k * Math.PI / 8)
        // The way out is meant to be low.
        if (rx * outX + rz * outZ > 0.8) continue
        low += Math.max(0, level + 0.4 - ground.heightAt(x + rx * (radius + 1.5), z + rz * (radius + 1.5))) / 16
      }
      const deep = Math.max(0, ground.heightAt(x, z) - level - 8)
      const cost = low + deep * 0.08 + (back - radius) * 0.05 + Math.abs(turn) * 0.4
      if (cost < least) { least = cost; seat = { x, z } }
    }
  }
  return seat
}

function connectSpring(data: TerrainData, ground: HeightSampler, river: LavaRiver, cave?: SpringCavePlacement): void {
  const { cell, heights, resolution, size } = data
  const originalCount = river.points.length
  const radius = cave?.poolRadius ?? Math.max(river.width * 0.8, cell * 2)
  let seat: { x: number; z: number } | undefined = cave && { x: cave.poolX, z: cave.poolZ }
  if (!cave) {
    // A stream is drawn no more than RIVER_DRAPE_DEPTH over its ground. The pool takes that level, or it stands over it.
    const levelAt = (p: LavaRiverPoint) => Math.max(river.pool.surface + 0.05, Math.min(p.y, ground.heightAt(p.x, p.z) + RIVER_DRAPE_DEPTH))
    seat = seatPool(data, ground, river, radius, levelAt(river.points[0]))
    // No room behind the start, beside a road: the stream starts a little farther down.
    for (let k = 0; k < 3 && !seat && river.points.length > 5; k++) {
      river.points.shift()
      seat = seatPool(data, ground, river, radius, levelAt(river.points[0]))
    }
    // Still none: the pool lies on the start itself, at the level the stream has a cell past the rim.
    const level = seat ? levelAt(river.points[0]) : Math.min(levelAt(river.points[0]), sampleSurfaceAlongRiver(river.points, radius + cell))
    for (const p of river.points) { if (p.y <= level) break; p.y = level }
  }
  const mouth = river.points[0]
  const next = river.points[1]
  const [dx, dz] = normalize2(next.x - mouth.x, next.z - mouth.z)
  const source = { x: seat?.x ?? mouth.x, z: seat?.z ?? mouth.z, radius, surface: mouth.y }
  river.source = source
  const head = { x: source.x, z: source.z, y: source.surface }
  const inside = { x: head.x + (mouth.x - head.x) * 0.25, z: head.z + (mouth.z - head.z) * 0.25, y: head.y }
  if (seat) river.points.unshift(head, inside)
  // Only the head of the line changed. Keep each glass lip on its step.
  if (river.glassLips) {
    const shift = river.points.length - originalCount
    river.glassLips = river.glassLips.map(i => i + shift)
      .filter(i => i > 0 && river.points[i].y - river.points[i + 1].y >= 6)
  }
  const bounds = river.bounds
  bounds.minX = Math.min(bounds.minX, head.x)
  bounds.maxX = Math.max(bounds.maxX, head.x)
  bounds.minZ = Math.min(bounds.minZ, head.z)
  bounds.maxZ = Math.max(bounds.maxZ, head.z)
  river.drops = findDrops(river.points)

  const [outX, outZ] = seat ? normalize2(mouth.x - head.x, mouth.z - head.z) : [dx, dz]
  const length = seat ? Math.hypot(head.x - mouth.x, head.z - mouth.z) : radius + cell
  const rise = ground.heightAt(head.x - radius * outX, head.z - radius * outZ) - head.y
  const cleft = data.settings.kind === KIND_VOLCANIC || rise > 0.5 * (radius + length)
  river.headwater = { kind: cleft ? 'cleft' : 'tarn', mouth, dirX: outX, dirZ: outZ }

  // Cut only the wet core and a bank transition. The uphill rock and both shoulders keep
  // their own relief and material. A steep bank narrows toward the bed, a bench spreads
  // out into a tarn. Keep the water disc's edge buried even on the low side of a slope.
  const half = Math.max(cell, cave?.outletHalfWidth ?? river.width / 2)
  const seed = cave?.seed ?? data.seed
  const lipAt = { x: head.x + outX * length, z: head.z + outZ * length }
  visitNearPolyline(data, [head, lipAt], false, radius + cell * 2, (i, distance) => {
    const road = smoothstep(ROAD_SHOULDER_EDGE, ROAD_SHOULDER_EDGE + cell, data.roadDist[i])
    if (road === 0) return
    const x = wrapDelta(head.x, (i % resolution) * cell - size / 2, size)
    const z = wrapDelta(head.z, Math.floor(i / resolution) * cell - size / 2, size)
    const along = x * outX + z * outZ
    const across = x * outZ - z * outX
    const fracture = perlin(x * 0.12, z * 0.12, seed)
    const side = Math.abs(across) * (cleft ? 1.25 : 1)
    const pool = Math.hypot(side, along) / radius
    const throat = distance / half
    let edge = Math.min(pool, throat)
    if (!cave) {
      // The bank runs from the pool into its stream in one bend, with no corner where the two meet.
      const h = Math.min(1, Math.max(0, 0.5 + (throat - pool) / 0.8))
      edge = throat + (pool - throat) * h - 0.4 * h * (1 - h)
    }
    const bank = Math.max(0, edge - 0.6)
    const cut = 1 - smoothstep(1.05, (cleft ? 1.75 : 2.1) + fracture * 0.35, edge)
    const depth = RIVER_LAVA_DEPTH + (cave?.outletHalfWidth ? 1 - smoothstep(0, 0.85, pool) : 0)
    const bed = head.y - depth + bank * (cleft ? 4.6 : 4.0)
    const old = heights[i]
    if (bed < old) {
      heights[i] += (bed - old) * cut * road
    } else if (along < length && (!cave || (distance > half && pool > 0.65))) {
      // Seal a low saddle without damming the downhill channel or lifting a road. A pool with no surveyed hollow
      // also gets its bed and the lip its stream leaves by.
      const rim = head.y + 0.65 + 0.25 * fracture
      const weight = 1 - smoothstep(radius + cell, radius + cell * 2, distance)
      heights[i] += Math.max(0, Math.min(bed, rim) - old) * weight * road
    }
  })
}

/** Springs of one world that keep a room, at most. */
const MOST_ROOMS = 2

/**
 * The room a spring keeps in the rock face behind it, if it has one that a tunnel of 18 to 24 m would fit. A cave was
 * stamped there once (#705). Nothing is built in it any more (#1383), but the large caves are placed in turn, each clear
 * of the last. Were this room open to them, one would move in, and take a hill along that saved worlds know.
 */
function springRoom(
  data: TerrainData, ground: HeightSampler, rooms: readonly CaveRoom[], hollows: readonly SpringCavePlacement[],
  spring: Pick<SpringCavePlacement, 'x' | 'y' | 'z' | 'dirX' | 'dirZ' | 'archHeight' | 'chamberHeight' | 'seed'>,
): CaveRoom | undefined {
  const { size, roads, layout, lava: { lake } } = data, floor = spring.y + 0.16, seed = subSeed(spring.seed, 705), sign = seed & 1 ? 1 : -1
  const bend = sign * (1.8 + ((seed >>> 9) & 31) * 0.03), tunnel = Math.min(spring.archHeight, 6.6), chamber = Math.min(spring.chamberHeight, 9.6)
  const offRoads = (x: number, z: number): boolean => roads.every(r => distanceToPolyline(r.points, r.closed, x, z) >= ROAD_FLAT_HALF + ROAD_SHOULDER + 16)
  const clear = (x: number, z: number, radius: number): boolean => {
    const off = (px: number, pz: number, reach: number): boolean => wrapDelta(x, px, size) ** 2 + wrapDelta(z, pz, size) ** 2 >= (reach + radius) ** 2
    return size / 2 - Math.max(Math.abs(x), Math.abs(z)) >= 72 && (!lake || off(lake.x, lake.z, lake.radius + 24))
      && layout.spawns.every(p => off(p.x, p.z, SPAWN_BLEND_RADIUS + 24))
      && rooms.every(r => off(r.centreX, r.centreZ, r.clearRadius + 30)) && hollows.every(c => off(c.x, c.z, c.clearRadius + 24))
  }
  let best: CaveRoom | undefined, least = Infinity
  for (let offset = 2; offset <= 18; offset++) {
    const x = spring.x - spring.dirX * offset, z = spring.z - spring.dirZ * offset, face = ground.heightAt(x, z)
    if (face < floor - 2.5 || face > floor + 3) continue
    for (const turn of [0, sign * 0.22, -sign * 0.22, sign * 0.42, -sign * 0.42]) {
      const cos = Math.cos(turn), sin = Math.sin(turn), dirX = -spring.dirX * cos + spring.dirZ * sin, dirZ = -spring.dirX * sin - spring.dirZ * cos
      // Open ground before the mouth, a steep face right behind it.
      if (ground.heightAt(x - dirX * 7, z - dirZ * 7) > floor - 1.5 || ground.heightAt(x + dirX * 14, z + dirZ * 14) - face < 7.5) continue
      for (const length of [24, 21, 18]) {
        const score = Math.abs(face - floor) * 2 + Math.abs(turn) * 8 + offset * 0.2 + length * 0.1
        if (score >= least) continue
        const at = (s: number, t: number): [number, number] => [x + s * dirX - t * dirZ, z + s * dirZ + t * dirX]
        const [centreX, centreZ] = at(length / 2, bend / 2), clearRadius = length / 2 + 19
        if (!clear(centreX, centreZ, clearRadius) || !offRoads(x, z)) continue
        // Rock enough over it, all along: the floor climbs a little from the mouth to the end.
        const rise = (d: number): number => d <= -8 ? 0 : d >= 8 ? d : (d + 8) ** 2 / 32
        const roofed = [8, 13, length, length + 5].every(s => [-4.5, 0, 4.5].every(side => {
          const [px, pz] = at(s, bend * smoothstep(length * 0.2, length * 0.9, s) + side)
          const need = (s >= length ? chamber : tunnel) + (s <= 10 ? 2.2 : 3.2)
          return ground.heightAt(px, pz) - (floor + 0.025 * (rise(s) - rise(s - length))) >= need && offRoads(px, pz)
        }))
        if (roofed) { best = { centreX, centreZ, clearRadius }; least = score }
      }
    }
  }
  return best
}

export const springCavesPass: TerrainPass = {
  name: 'springCaves',
  run(data: TerrainData): void {
    if (data.settings.dry > 0 || data.lava.rivers.length === 0) {
      data.caves = []
      return
    }
    const s = new HeightSampler(data)
    const half = data.size / 2
    const lake = data.lava.lake
    const hot = data.settings.kind === KIND_VOLCANIC
    const v2 = Boolean(data.settings.waterwaysV2)
    const roadClear = ROAD_FLAT_HALF + ROAD_SHOULDER + 3
    const spawnClear = SPAWN_BLEND_RADIUS + 18
    const caves: SpringCavePlacement[] = []
    const cavesByRiver = new Map<LavaRiver, SpringCavePlacement>()
    // A spring with a room of its own counts for no other spring's.
    const rooms: CaveRoom[] = [], hollows: SpringCavePlacement[] = [], roomy = !hot && data.settings.caves && CAVERN_LOOKS.includes(data.settings.look)
    const eligible = (r: LavaRiver): boolean => !r.overflow && r.points.length >= 4
    for (let ri = 0; ri < data.lava.rivers.length && caves.length < MAX_SPRING_CAVES; ri++) {
      const r = data.lava.rivers[ri]
      if (r.overflow || r.points.length < 4) continue
      const p0 = r.points[0]
      const p2 = r.points[2]
      const [dirX, dirZ] = normalize2(p2.x - p0.x, p2.z - p0.z)
      const caveSeed = subSeed(data.seed, 55 + ri * 7)
      const next = rng(caveSeed)

      // Survey the footprint of an open spring.
      const halfWidth = v2 ? 6.4 + next() * 1.4 : 5.6 + next() * 0.8
      const archHeight = v2 ? 6.4 + next() * 1.4 : 6.0 + next() * 1.0
      let poolCenterBack = v2 ? 20.0 + next() * 5.0 : 13.5 + next() * 3.5
      let chamberRadius = v2 ? 15.5 + next() * 4.0 : 9.5 + next() * 2.2
      let chamberHeight = v2
        ? Math.max(archHeight + 3.2, 13.5 + next() * 2.5)
        : Math.max(archHeight + 2.2, 8.8 + next() * 1.8)
      const depthFront = v2 ? 3.5 + next() * 1.5 : 3.0 + next() * 1.2
      const wallThick = v2 ? 4.8 + next() * 1.4 : 4.4 + next() * 1.2
      next() // Preserve the seeded outlet width of existing rivers.
      const outletHalfWidth = v2 ? 2.6 + next() * 0.6 : undefined

      const floorY = p0.y - RIVER_LAVA_DEPTH
      const mouthGround = s.heightAt(p0.x, p0.z)
      const frontLipGround = s.heightAt(p0.x + dirX * depthFront, p0.z + dirZ * depthFront)
      if (floorY - mouthGround > MAX_SPRING_CAVE_MOUTH_HANG || floorY - frontLipGround > MAX_SPRING_CAVE_FRONT_HANG) continue

      let room: CaveRoom | undefined
      if (roomy && isSurveyedSpring(p0)) {
        const { x, z } = alpineTurnout.springGuard
        rooms.unshift(room = { centreX: x, centreZ: z, clearRadius: 28 })
      } else if (roomy && rooms.length < MOST_ROOMS && (hollows.length > 0 || data.lava.rivers.slice(ri + 1).some(eligible))) {
        room = springRoom(data, s, rooms, hollows, { x: p0.x, y: floorY, z: p0.z, dirX, dirZ, archHeight, chamberHeight, seed: caveSeed })
        if (room) rooms.push(room)
      }

      if (v2) {
        if (!hasSpringHeadwaterSupport(s, p0.x, p0.z, dirX, dirZ, p0.y, chamberRadius, chamberHeight, poolCenterBack, halfWidth)) {
          // Try a smaller hillside footprint. Narrow volcanic cones use a short vent instead.
          if (hot) continue
          const compactRadius = 13.5
          const compactBack = 16.5
          const compactHeight = Math.max(archHeight + 2.6, 12.2)
          if (!hasSpringHeadwaterSupport(s, p0.x, p0.z, dirX, dirZ, p0.y, compactRadius, compactHeight, compactBack, halfWidth)) {
            continue
          }
          chamberRadius = compactRadius
          poolCenterBack = compactBack
          chamberHeight = compactHeight
        }
      } else {
        const backGround = s.heightAt(p0.x - dirX * 14, p0.z - dirZ * 14)
        const frontGround = s.heightAt(p0.x + dirX * 12, p0.z + dirZ * 12)
        if (backGround - floorY < 2.0 || backGround - frontGround < 2.5) continue
      }

      if (half - Math.max(Math.abs(p0.x), Math.abs(p0.z)) < (v2 ? 72 : 56)) continue
      if (lake) {
        const ldx = p0.x - lake.x, ldz = p0.z - lake.z, lr = lake.radius + 22
        if (ldx * ldx + ldz * ldz < lr * lr) continue
      }
      const spawnClearSq = spawnClear * spawnClear
      let nearSpawn = false
      const spawns = data.layout.spawns
      for (let si = 0; si < spawns.length; si++) {
        const sdx = p0.x - spawns[si].x, sdz = p0.z - spawns[si].z
        if (sdx * sdx + sdz * sdz < spawnClearSq) { nearSpawn = true; break }
      }
      if (nearSpawn) continue

      const sideX = dirZ * (halfWidth + wallThick * 0.5)
      const sideZ = -dirX * (halfWidth + wallThick * 0.5)
      const s1x = p0.x + sideX, s1z = p0.z + sideZ
      const s2x = p0.x - sideX, s2z = p0.z - sideZ
      const roads = data.roads
      const minRoadDist = (qx: number, qz: number): number => {
        let best = Infinity
        for (let rdi = 0; rdi < roads.length; rdi++) {
          const road = roads[rdi]
          const d = distanceToPolyline(road.points, road.closed, qx, qz)
          if (d < best) best = d
        }
        return best
      }
      const pointClearOfRoads = (qx: number, qz: number, pad: number): boolean => minRoadDist(qx, qz) >= pad
      const mouthBackX = p0.x - dirX * 11
      const mouthBackZ = p0.z - dirZ * 11
      if (
        !pointClearOfRoads(p0.x, p0.z, roadClear) ||
        !pointClearOfRoads(mouthBackX, mouthBackZ, roadClear) ||
        !pointClearOfRoads(s1x, s1z, roadClear) ||
        !pointClearOfRoads(s2x, s2z, roadClear)
      ) {
        continue
      }

      // Shorten the cut near a hillside road.
      let poolX = p0.x - dirX * poolCenterBack
      let poolZ = p0.z - dirZ * poolCenterBack
      if (!pointClearOfRoads(poolX, poolZ, roadClear + chamberRadius * 0.45)) {
        poolCenterBack = v2 ? 16.5 : 11.2
        chamberRadius = v2 ? 13.5 : 8.4
        poolX = p0.x - dirX * poolCenterBack
        poolZ = p0.z - dirZ * poolCenterBack
      }
      const depthBack = v2 ? poolCenterBack + chamberRadius + 3.0 : poolCenterBack + chamberRadius
      const roadPoolMargin = ROAD_FLAT_HALF + 2.0
      const poolRadius = v2
        ? Math.max(
          MIN_SPRING_CAVE_POOL_RADIUS,
          Math.min(chamberRadius * 0.52, 10.2, poolCenterBack - 2.0, minRoadDist(poolX, poolZ) - roadPoolMargin),
        )
        : Math.max(
          MIN_SPRING_CAVE_POOL_RADIUS,
          // Keep older pool footprints clear of roads and behind the outlet.
          Math.min(chamberRadius + 0.8, poolCenterBack - 0.5, minRoadDist(poolX, poolZ) - roadPoolMargin),
        )

      let nearCave = false
      for (let ci = 0; ci < caves.length; ci++) {
        const cdx = p0.x - caves[ci].x, cdz = p0.z - caves[ci].z
        if (cdx * cdx + cdz * cdz < (v2 ? 1600 : 900)) { nearCave = true; break }
      }
      if (nearCave) continue

      const frontSurfaceY = sampleSurfaceAlongRiver(r.points, depthFront)
      // Fit the hollow to the hill it is cut from, measured before the pass lowers it (#705).
      const preBackHill = s.heightAt(poolX, poolZ) - floorY
      const minChamberH = v2 ? Math.max(11.0, archHeight + 1.2) : archHeight + 1.2
      chamberHeight = Math.max(minChamberH, Math.min(chamberHeight, preBackHill - 0.8))
      const clearRadius = Math.max(chamberRadius + wallThick + 4, Math.max(depthBack, depthFront) + 4)
      const spring: SpringCavePlacement = {
        x: p0.x,
        y: floorY,
        z: p0.z,
        surfaceY: p0.y,
        frontSurfaceY,
        dirX,
        dirZ,
        halfWidth,
        archHeight,
        depthBack,
        depthFront,
        poolCenterBack,
        poolX,
        poolZ,
        chamberRadius,
        chamberHeight,
        poolRadius,
        outletHalfWidth,
        wallThick,
        clearRadius,
        liquid: r.liquid ?? (hot ? 'lava' : 'water'),
        hot: r.liquid ? r.liquid === 'lava' : hot,
        seed: caveSeed,
      }
      caves.push(spring)
      if (!room) hollows.push(spring)
      cavesByRiver.set(r, spring)
    }

    for (const river of data.lava.rivers) {
      if (!river.source && !river.overflow && river.points.length > 1) connectSpring(data, s, river, cavesByRiver.get(river))
    }
    data.caves = caves
    data.springRooms = rooms
  },
}
