/**
/**
 * Mountain springs: where each river's water leaves the ground, and the bed it leaves by.
 *
 * Nothing is built over a spring (#819). The owner, 24 December 2026: "Why do you still have the
 * Eskimo hut shape for every single cave that water flows out of?" On `terrain.springRevision` 1 the
 * ground at the spring decides: a covered passage where the hill can hold a roof, otherwise open
 * water that follows the hill. Revision 0 is the ground older worlds were made with. Its cut is
 * unchanged, so saved worlds, links and rooms keep their hills; `archHeight`, `wallThick` and
 * `roofThick` still size that cut.
 *
 * Pure TypeScript with zero Three.js or Rapier imports so generation matches identically across
 * Web Workers, headless tests, and the server.
 */
import { defineParam } from '../../../shared/params'
import { wrapDelta } from '../../../shared/wrap'
import { type TerrainData, type TerrainPass, SPAWN_BLEND_RADIUS } from './generate'
import { hasSpringHeadwaterSupport } from './hydrology'
import { findDrops, RIVER_LAVA_DEPTH, type LavaRiver } from './lava'
import { perlin, rng, smoothstep, subSeed } from './noise'
import { distanceToPolyline, normalize2, visitNearPolyline } from './raster'
import { ROAD_FLAT_HALF, ROAD_SHOULDER } from './roadConstants'
import { HeightSampler } from './sampler'
import { KIND_VOLCANIC } from './settings'
import { planCarvedSpringOutlet, routeCarvedSpringOutlet, shelfNear, surveySpringOutlet } from './caves/alpineOutletPilot'
import { carveCavern } from './caves/cavernLayout'
import { springFloorRise } from './caves/springSection'
import { centreline, type CavernPlacement, floorAt, FLOOR_LIFT, isSpringOutlet, planDistance, toLocal, toWorld } from './caves/cavernShape'

/** Showed or hid the rock shell removed for #819. Kept, unread, so worlds and rooms that carry it still load. */
export const worldSpringCaves = defineParam({
  id: 'world.springCaves',
  label: 'Spring bank stones',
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

/** Minimum entrance clearance (m) so Omega Leviathan (~2.8 m wide, ~3.1 m tall, 6.3 m long) drives in easily. */
export const MIN_SPRING_CAVE_HALF_WIDTH = 5.4
export const MIN_SPRING_CAVE_ARCH_HEIGHT = 6.0
export const MIN_SPRING_CAVE_CHAMBER_RADIUS = 8.0
export const MIN_SPRING_CAVE_POOL_RADIUS = 5.2
/** Maximum vertical overhang (m) allowed between cave floor and carved cliff ground at mouth and front lip (#615). */
export const MAX_SPRING_CAVE_MOUTH_HANG = 25
export const MAX_SPRING_CAVE_FRONT_HANG = 32

export interface SpringCavePlacement {
  /** Mouth where the underground spring joins the original downhill channel, in canonical tile metres. */
  x: number
  /** Carved cave & spring pool floor elevation (`surfaceY - RIVER_LAVA_DEPTH`) in metres. */
  y: number
  z: number
  /** Liquid surface elevation across the source pool and its outlet at the cave mouth. */
  surfaceY: number
  /** Liquid surface elevation near the front overhang lip (`+depthFront`). */
  frontSurfaceY: number
  /** Downstream unit vector in XZ (`p0 -> p2`). */
  dirX: number
  dirZ: number
  /** Inner arch half-width at liquid height (m). */
  halfWidth: number
  /** Inner arch crown height above `y` (m). */
  archHeight: number
  /** Total cave interior depth behind `p0` to the rear chamber wall (m). */
  depthBack: number
  /** Overhanging brow length downstream over the emerging stream (m). */
  depthFront: number
  /** Distance behind `p0` to the center of the secret domed chamber & spring pool (m). */
  poolCenterBack: number
  /** Canonical world X of the interior spring pool center. */
  poolX: number
  /** Canonical world Z of the interior spring pool center. */
  poolZ: number
  /** Plan radius of the domed secret interior chamber (m). */
  chamberRadius: number
  /** Dome crown height of the secret interior chamber above `y` (m). */
  chamberHeight: number
  /** Radius of the legacy spring pool (m). */
  poolRadius: number
  /**
   * Optional narrow recessed outlet stream half-width inside vaulted Pillar 2 caverns (#569).
   * When present, the cavern has a two-tier floor with a central spring pool and dry drivable
   * perimeter terrace; when absent (legacy v1), the full chamber floor is submerged.
   */
  outletHalfWidth?: number
  /** Rock side buttress thickness (m). */
  wallThick: number
  /** Rock roof thickness at crown (m). */
  roofThick: number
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
 * Liquid surface height inside any hidden spring cave interior pool at canonical `(x, z)`,
 * returning `fallback` outside all interior pools.
 */
export function springCavePoolSurfaceAt(
  caves: readonly SpringCavePlacement[] | undefined,
  x: number,
  z: number,
  fallback: number,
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
      continue
    }
    if (c.outletHalfWidth !== undefined && c.outletHalfWidth > 0) {
      const mdx = x - c.x
      const mdz = z - c.z
      const lx = mdx * c.dirZ - mdz * c.dirX
      const lz = mdx * c.dirX + mdz * c.dirZ
      if (lz >= -c.poolCenterBack && lz <= c.depthFront + 1.0 && Math.abs(lx) <= c.outletHalfWidth + 1.5) {
        y = c.surfaceY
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

function connectSpring(data: TerrainData, river: LavaRiver, cave?: SpringCavePlacement): void {
  const mouth = river.points[0]
  const next = river.points[1]
  const [dx, dz] = normalize2(next.x - mouth.x, next.z - mouth.z)
  const radius = cave?.poolRadius ?? Math.max(river.width * 0.8, data.cell * 2)
  const backDist = Math.max(0, radius - 0.5)
  const source = {
    x: cave?.poolX ?? mouth.x - dx * backDist,
    z: cave?.poolZ ?? mouth.z - dz * backDist,
    radius,
    surface: mouth.y,
  }
  if (!cave && data.roads.some(r => distanceToPolyline(r.points, r.closed, source.x, source.z) < ROAD_SHOULDER_EDGE + radius)) {
    source.x = mouth.x
    source.z = mouth.z
  }
  river.source = source
  const head = { x: source.x, z: source.z, y: source.surface }
  const inside = { x: head.x + (mouth.x - head.x) * 0.25, z: head.z + (mouth.z - head.z) * 0.25, y: head.y }
  const hasConnector = head.x !== mouth.x || head.z !== mouth.z
  if (hasConnector) river.points.unshift(head, inside)
  const bounds = river.bounds
  bounds.minX = Math.min(bounds.minX, head.x)
  bounds.maxX = Math.max(bounds.maxX, head.x)
  bounds.minZ = Math.min(bounds.minZ, head.z)
  bounds.maxZ = Math.max(bounds.maxZ, head.z)
  river.drops = findDrops(river.points)

  const heights = data.heights
  const channelHalf = river.width * 0.5
  const bed = source.surface - RIVER_LAVA_DEPTH
  const [outX, outZ] = hasConnector ? normalize2(mouth.x - head.x, mouth.z - head.z) : [dx, dz]
  const roadEdge = ROAD_SHOULDER_EDGE + data.cell * 2
  const clearOfShoulder = (i: number) => smoothstep(roadEdge, roadEdge + data.cell, data.roadDist[i])
  if (!cave) {
    // Open-air headwater basin: shallow bank around the spring, leaving the downstream throat submerged.
    const shore = radius + data.cell * 2
    visitNearPolyline(data, [head, head], false, shore, (i, d) => {
      const basin = bed + (source.surface + 0.22 - bed) * (d / radius) ** 2
      const blend = (1 - smoothstep(radius, shore, d)) * clearOfShoulder(i)
      const x = wrapDelta(head.x, (i % data.resolution) * data.cell - data.size * 0.5, data.size)
      const z = wrapDelta(head.z, Math.floor(i / data.resolution) * data.cell - data.size * 0.5, data.size)
      const along = x * outX + z * outZ
      const across = Math.abs(x * outZ - z * outX)
      const outlet = along > 0 ? 1 - smoothstep(channelHalf, channelHalf + data.cell, across) : 0
      const bank = (1 - outlet) * smoothstep(radius * 0.52, radius, d)
      const old = heights[i]
      if (basin < old) heights[i] += (basin - old) * blend
      else heights[i] += Math.max(0, Math.min(basin, source.surface + 0.22) - old) * blend * bank
    })
  }
  if (!hasConnector) return
  // Carve the submerged outlet connector downward only so interpolation cannot leave a dry sill at the mouth
  // while leaving #629 cave chamber floors (and #569 Pillar 2 dry perimeter walkways) completely untouched.
  const outletHalf = cave?.outletHalfWidth ?? channelHalf
  const shoulder = cave?.outletHalfWidth !== undefined ? Math.max(1.5, outletHalf - 0.4) : outletHalf + data.cell
  const outerReach = cave?.outletHalfWidth !== undefined ? outletHalf + 1.4 : shoulder + data.cell
  const outletStart = { x: head.x + outX * radius * 0.45, z: head.z + outZ * radius * 0.45 }
  visitNearPolyline(data, [outletStart, mouth], false, outerReach, (i, d) => {
    const blend = (1 - smoothstep(shoulder, outerReach, d)) * clearOfShoulder(i)
    if (bed < heights[i]) heights[i] += (bed - heights[i]) * blend
  })
}

/** A restored roof is ground for the hillside, but never the bed of its stream. */
export function springBedHeight(data: TerrainData, x: number, z: number, height: number): number {
  if (data.settings.springRevision !== 1 || !data.caverns) return height
  for (const c of data.caverns) {
    if (!c.realHole || !isSpringOutlet(c) || Math.abs(x - c.centreX) > c.clearRadius || Math.abs(z - c.centreZ) > c.clearRadius) continue
    const local = toLocal(c, x, z, { s: 0, t: 0 })
    if (planDistance(c, local.s, local.t) <= 0) {
      const rise = c.springSurvey ? springFloorRise(c, local.s, local.t - centreline(c, local.s)) : 0
      return Math.min(height, floorAt(c, local.s) + FLOOR_LIFT + rise)
    }
  }
  return height
}

/** Update the existing water bed under covered springs only. Extend by one
 * texel so linear filtering cannot mix the river floor with a high roof.
 * The terrain height buffer and the ground above the cave stay untouched. */
export function visitSpringBed(data: TerrainData, write: (index: number, height: number) => void): void {
  if (data.settings.springRevision !== 1) return
  const n = data.resolution - 1, half = data.size / 2
  const p = { s: 0, t: 0 }
  for (const c of data.caverns ?? []) {
    if (!c.realHole || !isSpringOutlet(c)) continue
    const radius = c.clearRadius + data.cell
    const x0 = Math.max(0, Math.floor((c.centreX + half - radius) / data.cell))
    const x1 = Math.min(n - 1, Math.ceil((c.centreX + half + radius) / data.cell))
    const z0 = Math.max(0, Math.floor((c.centreZ + half - radius) / data.cell))
    const z1 = Math.min(n - 1, Math.ceil((c.centreZ + half + radius) / data.cell))
    for (let j = z0; j <= z1; j++) for (let i = x0; i <= x1; i++) {
      toLocal(c, i * data.cell - half, j * data.cell - half, p)
      if (planDistance(c, p.s, p.t) > data.cell) continue
      const floor = floorAt(c, p.s) + FLOOR_LIFT
      if (floor < data.heights[j * data.resolution + i]) write(j * n + i, floor)
    }
  }
}

// Preserve the sampler identity used by the river drape cache.
const beds = new WeakMap<HeightSampler, { heightAt(x: number, z: number): number }>()
export function springBed(sampler: HeightSampler) {
  if (sampler.data.settings.springRevision !== 1) return sampler
  let bed = beds.get(sampler)
  if (!bed) {
    bed = { heightAt: (x, z) => springBedHeight(sampler.data, x, z, sampler.heightAt(x, z)) }
    beds.set(sampler, bed)
  }
  return bed
}

export function isOpenSpring(data: TerrainData, river: LavaRiver): boolean {
  const p = river.source
  return !!p && !river.overflow && !data.caverns?.some(c =>
    isSpringOutlet(c) && Math.hypot(p.x - c.centreX, p.z - c.centreZ) < c.clearRadius)
}

/** A headwater with banks but no roof. Cut the same wandering line
 * into the heightfield used by tyres, liquid queries and bot navigation.
 * Leave the outside shoulder alone where the hill is already lower. */
function cutOpenChannel(data: TerrainData, river: LavaRiver, c: CavernPlacement, reach: number): void {
  const mouth = river.points[0]
  const path = []
  for (let s = reach; s >= 0; s--) {
    const p = toWorld(c, s, centreline(c, s), { x: 0, z: 0 })
    path.push({ ...p, y: floorAt(c, s) + RIVER_LAVA_DEPTH })
  }
  const head = path[0]
  const half = Math.max(river.width * 0.5, data.cell + 1)
  river.source = { x: head.x, z: head.z, radius: half, surface: head.y }
  for (const p of path) {
    river.bounds.minX = Math.min(river.bounds.minX, p.x)
    river.bounds.maxX = Math.max(river.bounds.maxX, p.x)
    river.bounds.minZ = Math.min(river.bounds.minZ, p.z)
    river.bounds.maxZ = Math.max(river.bounds.maxZ, p.z)
  }
  river.points.unshift(...path)
  river.drops = findDrops(river.points)
  const { resolution, cell, size, heights } = data
  const local = { s: 0, t: 0 }
  const end = toLocal(c, mouth.x, mouth.z, { s: 0, t: 0 })
  // One visit per lattice point, including the connector to the old
  // channel. Repeatedly blending each segment would flatten the banks.
  visitNearPolyline(data, [head, mouth], false, half + 4 * cell, i => {
    const x = (i % resolution) * cell - size / 2
    const z = Math.floor(i / resolution) * cell - size / 2
    toLocal(c, x, z, local)
    const s = Math.max(0, Math.min(reach, local.s))
    const connector = end.s < 0 ? Math.min(1, Math.max(0, local.s / end.s)) : 0
    const t = local.t - centreline(c, s) - connector * end.t
    const dist = Math.hypot(t, Math.max(0, local.s - reach, end.s - local.s))
    const rise = springFloorRise(c, s, t)
    const toe = half + cell * 0.4
    const shoulder = toe + cell * (1.8 + 0.58 * perlin(x / 7, z / 7, c.seed))
    const weight = smoothstep(shoulder, toe, dist) * smoothstep(ROAD_SHOULDER_EDGE, ROAD_SHOULDER_EDGE + cell, data.roadDist[i])
    const bed = floorAt(c, s) + rise * smoothstep(half, shoulder, dist)
    heights[i] -= Math.max(0, heights[i] - bed) * weight
  })
}

export const springCavesPass: TerrainPass = {
  name: 'springCaves',
  run(data: TerrainData): void {
    if (data.settings.dry > 0 || data.lava.rivers.length === 0) {
      data.caves = []
      return
    }
    if (data.settings.springRevision === 1) {
      const outlets: CavernPlacement[] = data.caverns?.slice() ?? []
      data.caves = []
      for (const [ri, river] of data.lava.rivers.entries()) {
        if (river.overflow || river.points.length < 2 || river.source) continue
        const head = river.points[0]
        if (shelfNear(data, head.x, head.z, Math.max(river.width, data.cell * 2) * 2 + data.cell * 2)) continue
        const cut = river.points.length >= 4
          ? surveySpringOutlet(data, river, outlets, subSeed(data.seed, 55 + ri * 7)) : undefined
        if (cut && 'channel' in cut) {
          cutOpenChannel(data, river, cut.channel, cut.reach)
        } else if (cut) {
          carveCavern(data, cut)
          routeCarvedSpringOutlet(river, cut, Math.min(cut.chamberWide - 1.5, Math.max(5.2, river.width * 0.8)))
          outlets.push(cut)
        } else connectSpring(data, river)
      }
      data.caverns = outlets
      return
    }
    // Revision zero is the original cut and pool layout. Its placements
    // remain terrain inputs for existing saves, never roofs to render.
    const s = new HeightSampler(data)
    const half = data.size / 2
    const lake = data.lava.lake
    const hot = data.settings.kind === KIND_VOLCANIC
    const v2 = Boolean(data.settings.waterwaysV2)
    const roadClear = ROAD_FLAT_HALF + ROAD_SHOULDER + 3
    const spawnClear = SPAWN_BLEND_RADIUS + 18
    const caves: SpringCavePlacement[] = []
    const cavesByRiver = new Map<LavaRiver, SpringCavePlacement>()
    const carvedOutlets: CavernPlacement[] = data.caverns ? data.caverns.slice() : []
    const LEGACY_OUTLET_LIMIT = 2
    let remainingEligible = 0
    for (let i = 0; i < data.lava.rivers.length; i++) {
      const r = data.lava.rivers[i]
      if (!r.overflow && r.points.length >= 4) remainingEligible++
    }

    for (let ri = 0; ri < data.lava.rivers.length && caves.length < MAX_SPRING_CAVES; ri++) {
      const r = data.lava.rivers[ri]
      if (r.overflow || r.points.length < 4) continue
      remainingEligible--
      const p0 = r.points[0]
      const p2 = r.points[2]
      const [dirX, dirZ] = normalize2(p2.x - p0.x, p2.z - p0.z)
      const caveSeed = subSeed(data.seed, 55 + ri * 7)
      const next = rng(caveSeed)

      // Generous arch & interior secret chamber sized comfortably for Omega Leviathan.
      // Under waterwaysV2 (#569 Pillar 2), open into a larger vaulted cavern with a smooth
      // central spring pool surrounded by a wide dry rocky perimeter walkway.
      const halfWidth = v2 ? 6.4 + next() * 1.4 : 5.6 + next() * 0.8
      // Grounded non-dome entrance mouth height (>= 6.0 m, > 2x Omega Leviathan) rising inward to the vaulted chamber (#705).
      const archHeight = v2 ? 6.4 + next() * 1.4 : 6.0 + next() * 1.0
      let poolCenterBack = v2 ? 20.0 + next() * 5.0 : 13.5 + next() * 3.5
      let chamberRadius = v2 ? 15.5 + next() * 4.0 : 9.5 + next() * 2.2
      let chamberHeight = v2
        ? Math.max(archHeight + 3.2, 13.5 + next() * 2.5)
        : Math.max(archHeight + 2.2, 8.8 + next() * 1.8)
      const depthFront = v2 ? 3.5 + next() * 1.5 : 3.0 + next() * 1.2
      const wallThick = v2 ? 4.8 + next() * 1.4 : 4.4 + next() * 1.2
      // Lean non-dome rock cover (#705) avoids bulbous exterior roof blisters while keeping solid structural thickness.
      const roofThick = v2 ? 2.6 + next() * 0.8 : 2.3 + next() * 0.7
      const outletHalfWidth = v2 ? 2.6 + next() * 0.6 : undefined

      const floorY = p0.y - RIVER_LAVA_DEPTH
      const mouthGround = s.heightAt(p0.x, p0.z)
      const frontLipGround = s.heightAt(p0.x + dirX * depthFront, p0.z + dirZ * depthFront)
      if (floorY - mouthGround > MAX_SPRING_CAVE_MOUTH_HANG || floorY - frontLipGround > MAX_SPRING_CAVE_FRONT_HANG) continue

      // Cliff-carved spring outlets (#572, #705): carve directly into steep host cliffs with zero dome hood.
      // Alpine 373048's surveyed pilot is always attempted first; generalized cliff outlets on other worlds
      // are capped so gentle-slope hillside springs still populate `data.caves`.
      const canCarveGeneral = carvedOutlets.length < LEGACY_OUTLET_LIMIT && (caves.length > 0 || remainingEligible > 0)
      if (carvedOutlets.length === 0 || canCarveGeneral) {
        const outletCandidate: SpringCavePlacement = {
          x: p0.x,
          y: floorY,
          z: p0.z,
          surfaceY: p0.y,
          frontSurfaceY: sampleSurfaceAlongRiver(r.points, depthFront),
          dirX,
          dirZ,
          halfWidth,
          archHeight,
          depthBack: poolCenterBack + chamberRadius,
          depthFront,
          poolCenterBack,
          poolX: p0.x - dirX * poolCenterBack,
          poolZ: p0.z - dirZ * poolCenterBack,
          chamberRadius,
          chamberHeight,
          poolRadius: Math.max(MIN_SPRING_CAVE_POOL_RADIUS, Math.min(chamberRadius * 0.52, 8.5)),
          outletHalfWidth,
          wallThick,
          roofThick,
          clearRadius: Math.max(chamberRadius + wallThick + 4, poolCenterBack + chamberRadius + 4),
          hot,
          seed: caveSeed,
        }
        const carved = planCarvedSpringOutlet(data, outletCandidate, carvedOutlets, caves)
        if (carved && (carved.outletPilot || canCarveGeneral)) {
          carveCavern(data, carved)
          routeCarvedSpringOutlet(r, carved, outletCandidate.poolRadius)
          if (carved.outletPilot) carvedOutlets.unshift(carved)
          else carvedOutlets.push(carved)
          data.caverns = carvedOutlets
          continue
        }
      }

      if (v2) {
        if (!hasSpringHeadwaterSupport(s, p0.x, p0.z, dirX, dirZ, p0.y, chamberRadius, chamberHeight, poolCenterBack, halfWidth)) {
          // On water worlds, step down cleanly to a Pillar 2 minimum vaulted cavern (chamberRadius >= 13.5)
          // and re-verify hillside support; narrow volcanic cones fall back to open-air lava springs.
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

      // If a hillside road runs near the back of a deep chamber, step down to a compact
      // (still Omega Leviathan-sized) chamber rather than dropping the spring cave.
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
          // Extend the interior pool into the solid chamber rock wall (+0.8 m inside >= 3 m wall
          // thickness) so every submerged chamber floor point has matching drawn water and liquid
          // query (#629), while staying behind the cave mouth and clear of the road carriageway.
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
        roofThick,
        clearRadius,
        hot,
        seed: caveSeed,
      }
      caves.push(spring)
      cavesByRiver.set(r, spring)
    }

    // Carve the continuous recessed tunnel floor and circular secret chamber floor into data.heights.
    const n = data.resolution
    const cell = data.cell
    const h = data.heights
    const guardLo = ROAD_FLAT_HALF + ROAD_SHOULDER + 2
    const guardHi = ROAD_FLAT_HALF + ROAD_SHOULDER + 10
    const roadDist = data.roadDist
    const volcanic = data.volcanic

    for (const c of caves) {
      const reach = Math.max(c.depthBack + 6, c.depthFront + 6, c.chamberRadius + c.wallThick + 8)
      const minIx = Math.max(0, Math.floor((c.x - reach + half) / cell))
      const maxIx = Math.min(n - 1, Math.ceil((c.x + reach + half) / cell))
      const minIz = Math.max(0, Math.floor((c.z - reach + half) / cell))
      const maxIz = Math.min(n - 1, Math.ceil((c.z + reach + half) / cell))
      const minLz = -(c.depthBack + 5.5)
      const maxLz = c.depthFront + 2.5
      const maxLx = Math.max(c.halfWidth, c.chamberRadius) + 5.5
      const latLo = c.halfWidth + 4.5
      const latHi = c.halfWidth * 0.78
      const tunnelRearLo = -(c.poolCenterBack + 3.5)
      const tunnelRearHi = -(c.poolCenterBack - 1.5)
      const frontLo = c.depthFront + 2.2
      const chamberOuter = c.chamberRadius + 4.5
      const chamberInner = c.chamberRadius * 0.86

      for (let iz = minIz; iz <= maxIz; iz++) {
        const z = -half + iz * cell
        const dz = z - c.z
        const row = iz * n
        for (let ix = minIx; ix <= maxIx; ix++) {
          const x = -half + ix * cell
          const dx = x - c.x
          const lx = dx * c.dirZ - dz * c.dirX
          const lz = dx * c.dirX + dz * c.dirZ
          const absLx = lx < 0 ? -lx : lx
          if (lz < minLz || lz > maxLz || absLx > maxLx) continue

          const i = row + ix
          const lat = smoothstep(latLo, latHi, absLx)
          const rear = smoothstep(tunnelRearLo, tunnelRearHi, lz)
          const front = smoothstep(frontLo, 0.8, lz)
          const tunnelMask = lat * rear * front

          const cdz = lz + c.poolCenterBack
          const chamberDist = Math.sqrt(lx * lx + cdz * cdz)
          const chamberMask = smoothstep(chamberOuter, chamberInner, chamberDist)

          const rawMask = tunnelMask > chamberMask ? tunnelMask : chamberMask
          if (rawMask <= 0) continue

          const roadGuard = smoothstep(guardLo, guardHi, roadDist[i])
          const mask = rawMask * roadGuard
          if (mask <= 0) continue

          if (c.outletHalfWidth !== undefined) {
            // Pillar 2 two-tier vaulted cavern floor (#569):
            // smooth central spring pool crossing `surfaceY` right at `poolRadius`, gentle ~14 deg
            // shore ramp up to a dry drivable granite perimeter terrace (`surfaceY + 0.75 m`), and
            // a narrow recessed outlet stream throat leading through the cave mouth.
            const dryLedgeY = c.surfaceY + 0.75 + 0.16 * caveReliefNoise(lx * 0.18, 0, lz * 0.18, c.seed + 13)
            let floorTarget = dryLedgeY
            if (chamberDist <= c.poolRadius) {
              const coreDepth = 2.6 - 1.0 * smoothstep(0, Math.max(1.5, c.poolRadius - 3.0), chamberDist)
              const shoreT = smoothstep(Math.max(0.5, c.poolRadius - 3.0), c.poolRadius, chamberDist)
              floorTarget = c.surfaceY - coreDepth * (1 - shoreT)
            } else if (chamberDist < c.poolRadius + 3.0) {
              const rampT = smoothstep(c.poolRadius, c.poolRadius + 3.0, chamberDist)
              floorTarget = c.surfaceY + (dryLedgeY - c.surfaceY) * rampT
            }
            // Narrow recessed outlet stream channel from the central pool lip out through the mouth.
            const throatX = 1 - smoothstep(c.outletHalfWidth * 0.8, c.outletHalfWidth + 1.5, absLx)
            const throatZ =
              smoothstep(-c.poolCenterBack, -c.poolCenterBack + c.poolRadius * 0.45, lz) *
              (1 - smoothstep(c.depthFront + 0.6, c.depthFront + 2.4, lz))
            const throat = throatX * throatZ
            if (throat > 0) {
              floorTarget += (c.y - floorTarget) * throat
            }
            const target = h[i] + (floorTarget - h[i]) * mask
            if (target < h[i]) {
              h[i] = target
            } else if (rawMask > 0.15 && throat < 0.05 && chamberDist > c.poolRadius + 0.6) {
              // Ensure both the interior perimeter ring and front entrance walkways stay cleanly above `surfaceY`.
              const floorMin = chamberDist <= c.chamberRadius + 1.0
                ? h[i] + (Math.max(target, c.surfaceY + 0.25) - h[i]) * roadGuard
                : target
              if (floorMin > h[i]) h[i] = floorMin
            }
          } else {
            // Only carve downward to `c.y` (`surfaceY - RIVER_LAVA_DEPTH`) so stream drape and vehicle safety never break.
            const target = h[i] + (c.y - h[i]) * mask
            if (target < h[i]) h[i] = target
          }

          const dark = 0.72 * mask
          if (dark > volcanic[i]) volcanic[i] = dark
        }
      }
    }

    for (const river of data.lava.rivers) {
      if (!river.source && !river.overflow && river.points.length > 1) connectSpring(data, river, cavesByRiver.get(river))
    }
    data.caves = caves
  },
}
