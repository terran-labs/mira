/**
 * Seed-driven mountain spring cave layout and recessed heightfield alcove pass.
 *
 * Places rocky cavern mouths over selected non-overflow mountain spring origins (`data.lava.rivers`)
 * and carves a U-shaped recessed floor alcove into `data.heights` down to the stream bed so
 * `HeightSampler.heightAt`, Rapier HeightField physics, `Vehicle.localSafety()`, and `ChaseCamera`
 * clearance all work natively inside the entrance.
 *
 * Pure TypeScript with zero Three.js or Rapier imports so generation matches identically across
 * Web Workers, headless tests, and the server.
 */
import { defineParam } from '../../../shared/params'
import { type TerrainData, type TerrainPass, SPAWN_BLEND_RADIUS } from './generate'
import { RIVER_LAVA_DEPTH } from './lava'
import { perlin, rng, smoothstep, subSeed } from './noise'
import { distanceToPolyline, normalize2 } from './raster'
import { ROAD_FLAT_HALF, ROAD_SHOULDER } from './roadConstants'
import { HeightSampler } from './sampler'
import { KIND_VOLCANIC } from './settings'

export const worldSpringCaves = defineParam({
  id: 'world.springCaves',
  label: 'Mountain spring caves',
  group: 'World',
  scope: 'world',
  default: true as boolean,
})

export const worldSpringCaveGlow = defineParam({
  id: 'world.springCaveGlow',
  label: 'Lava cave inner glow',
  group: 'World',
  scope: 'world',
  default: 1,
  min: 0,
  max: 2,
  step: 0.1,
})

export interface SpringCavePlacement {
  /** Spring origin (matches river.points[0] xz) in canonical tile metres. */
  x: number
  /** Carved cave floor elevation (`surfaceY - RIVER_LAVA_DEPTH`) in metres. */
  y: number
  z: number
  /** Liquid surface elevation at `river.points[0]`. */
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
  /** Alcove depth behind `p0` into the mountainside (m). */
  depthBack: number
  /** Overhanging brow length downstream over the emerging stream (m). */
  depthFront: number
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

/** Seeded 3D Perlin noise used for faceted cave rock displacement. */
export function caveReliefNoise(x: number, y: number, z: number, seed: number): number {
  return perlin(x + y * 0.43, z - y * 0.37, seed)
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
    const roadClear = ROAD_FLAT_HALF + ROAD_SHOULDER + 3
    const spawnClear = SPAWN_BLEND_RADIUS + 18
    const caves: SpringCavePlacement[] = []

    for (let ri = 0; ri < data.lava.rivers.length && caves.length < MAX_SPRING_CAVES; ri++) {
      const r = data.lava.rivers[ri]
      if (r.overflow || r.points.length < 4) continue
      const p0 = r.points[0]
      const p2 = r.points[2]
      const [dirX, dirZ] = normalize2(p2.x - p0.x, p2.z - p0.z)
      const caveSeed = subSeed(data.seed, 55 + ri * 7)
      const next = rng(caveSeed)

      const halfWidth = 5.3 + next() * 0.7
      const archHeight = 5.8 + next() * 1.1
      const depthBack = 6.8 + next() * 1.6
      const depthFront = 2.6 + next() * 1.2
      const wallThick = 4.2 + next() * 1.2
      const roofThick = 2.4 + next() * 1.0

      const floorY = p0.y - RIVER_LAVA_DEPTH
      const backGround = s.heightAt(p0.x - dirX * 14, p0.z - dirZ * 14)
      const frontGround = s.heightAt(p0.x + dirX * 12, p0.z + dirZ * 12)
      if (backGround - floorY < 2.0 || backGround - frontGround < 2.5) continue

      if (half - Math.max(Math.abs(p0.x), Math.abs(p0.z)) < 48) continue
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

      const backX = p0.x - dirX * (depthBack + 4)
      const backZ = p0.z - dirZ * (depthBack + 4)
      const sideX = dirZ * (halfWidth + wallThick * 0.5)
      const sideZ = -dirX * (halfWidth + wallThick * 0.5)
      const s1x = p0.x + sideX, s1z = p0.z + sideZ
      const s2x = p0.x - sideX, s2z = p0.z - sideZ
      let roadOk = true
      const roads = data.roads
      for (let rdi = 0; rdi < roads.length; rdi++) {
        const road = roads[rdi]
        if (
          distanceToPolyline(road.points, road.closed, p0.x, p0.z) < roadClear ||
          distanceToPolyline(road.points, road.closed, backX, backZ) < roadClear ||
          distanceToPolyline(road.points, road.closed, s1x, s1z) < roadClear ||
          distanceToPolyline(road.points, road.closed, s2x, s2z) < roadClear
        ) {
          roadOk = false
          break
        }
      }
      if (!roadOk) continue

      let nearCave = false
      for (let ci = 0; ci < caves.length; ci++) {
        const cdx = p0.x - caves[ci].x, cdz = p0.z - caves[ci].z
        if (cdx * cdx + cdz * cdz < 900) { nearCave = true; break }
      }
      if (nearCave) continue

      const frontSurfaceY = sampleSurfaceAlongRiver(r.points, depthFront)
      const clearRadius = Math.max(halfWidth + wallThick + 3, Math.max(depthBack, depthFront) + 4)
      caves.push({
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
        wallThick,
        roofThick,
        clearRadius,
        hot,
        seed: caveSeed,
      })
    }

    // Carve a recessed U-shaped floor alcove into data.heights for each accepted cave.
    const n = data.resolution
    const cell = data.cell
    const h = data.heights
    const guardLo = ROAD_FLAT_HALF + ROAD_SHOULDER + 2
    const guardHi = ROAD_FLAT_HALF + ROAD_SHOULDER + 10
    for (const c of caves) {
      const reach = Math.max(c.depthBack, c.depthFront) + c.halfWidth + c.wallThick + 8
      const minIx = Math.max(0, Math.floor((c.x - reach + half) / cell))
      const maxIx = Math.min(n - 1, Math.ceil((c.x + reach + half) / cell))
      const minIz = Math.max(0, Math.floor((c.z - reach + half) / cell))
      const maxIz = Math.min(n - 1, Math.ceil((c.z + reach + half) / cell))
      const minLz = -(c.depthBack + 4.5)
      const maxLz = c.depthFront + 2.5
      const maxLx = c.halfWidth + 5.5
      const latLo = c.halfWidth + 4.5
      const latHi = c.halfWidth * 0.72
      const rearLo = -(c.depthBack + 4.0)
      const rearHi = -(c.depthBack - 1.2)
      const frontLo = c.depthFront + 2.2
      const roadDist = data.roadDist
      const volcanic = data.volcanic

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
          const rear = smoothstep(rearLo, rearHi, lz)
          const front = smoothstep(frontLo, 0.8, lz)
          const roadGuard = smoothstep(guardLo, guardHi, roadDist[i])
          const mask = lat * rear * front * roadGuard
          if (mask <= 0) continue

          // Only carve downward to `c.y` (`surfaceY - RIVER_LAVA_DEPTH`) so stream drape and vehicle safety never break.
          const target = h[i] + (c.y - h[i]) * mask
          if (target < h[i]) h[i] = target

          const dark = 0.65 * mask
          if (dark > volcanic[i]) volcanic[i] = dark
        }
      }
    }

    data.caves = caves
  },
}
