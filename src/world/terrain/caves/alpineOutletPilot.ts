import { wrapDelta } from '../../../../shared/wrap'
import { SPAWN_BLEND_RADIUS, type TerrainData } from '../generate'
import { findDrops, RIVER_LAVA_DEPTH, type LavaRiver } from '../lava'
import { subSeed } from '../noise'
import { distanceToPolyline } from '../raster'
import { ROAD_FLAT_HALF, ROAD_SHOULDER } from '../roadConstants'
import { HeightSampler } from '../sampler'
import { KIND_ALPINE, LOOK_ALPINE } from '../settings'
import type { SpringCavePlacement } from '../springCaveLayout'
import { CAVERN_LOOKS } from './cavernLayout'
import { centreline, deriveOpeningParams, floorAt, toWorld, type CavernPlacement } from './cavernShape'

const REPORTED = { x: 205.5, z: -203.6 }
const PILOT_SEED = 373048
const EMPTY_F32 = new Float32Array(0)

function isClearForOutlet(
  data: TerrainData,
  existing: readonly CavernPlacement[],
  existingCaves: readonly SpringCavePlacement[],
  x: number,
  z: number,
  clearRadius: number,
): boolean {
  const half = data.size * 0.5
  if (half - Math.max(Math.abs(x), Math.abs(z)) < 72) return false
  const lake = data.lava.lake
  if (lake) {
    const dx = wrapDelta(x, lake.x, data.size), dz = wrapDelta(z, lake.z, data.size)
    const minR = lake.radius + clearRadius + 24
    if (dx * dx + dz * dz < minR * minR) return false
  }
  const spawnClear = SPAWN_BLEND_RADIUS + clearRadius + 24
  for (let i = 0; i < data.layout.spawns.length; i++) {
    const sp = data.layout.spawns[i]
    const dx = wrapDelta(x, sp.x, data.size), dz = wrapDelta(z, sp.z, data.size)
    if (dx * dx + dz * dz < spawnClear * spawnClear) return false
  }
  for (let i = 0; i < existing.length; i++) {
    const ex = existing[i]
    const minD = ex.clearRadius + clearRadius + 30
    const dx = wrapDelta(x, ex.centreX, data.size), dz = wrapDelta(z, ex.centreZ, data.size)
    if (dx * dx + dz * dz < minD * minD) return false
  }
  for (let i = 0; i < existingCaves.length; i++) {
    const ec = existingCaves[i]
    const minD = ec.clearRadius + clearRadius + 24
    const dx = wrapDelta(x, ec.x, data.size), dz = wrapDelta(z, ec.z, data.size)
    if (dx * dx + dz * dz < minD * minD) return false
  }
  return true
}

function pointClearOfRoads(data: TerrainData, x: number, z: number, pad: number): boolean {
  for (let i = 0; i < data.roads.length; i++) {
    const r = data.roads[i]
    if (distanceToPolyline(r.points, r.closed, x, z) < pad) return false
  }
  return true
}

/** One surveyed Alpine spring (#572). The selected rock face is upstream of its old freestanding arch. */
export function planAlpineOutlet(data: TerrainData, spring: SpringCavePlacement): CavernPlacement | undefined {
  if (data.seed !== PILOT_SEED || data.settings.kind !== KIND_ALPINE || data.settings.look !== LOOK_ALPINE || !data.settings.caves) return undefined
  if (Math.hypot(spring.x - REPORTED.x, spring.z - REPORTED.z) > 45) return undefined
  const terrain = new HeightSampler(data)
  const seed = subSeed(spring.seed, 291)
  const sign = seed & 1 ? 1 : -1
  const w = { x: 0, z: 0 }
  const ground = { ix0: 0, iz0: 0, nx: 0, nz: 0, heights: EMPTY_F32, volcanic: EMPTY_F32 }
  const opening = deriveOpeningParams(seed, 'spring-outlet', data.settings.look)
  let best: CavernPlacement | undefined
  let bestScore = Infinity
  // Cap carved outlet aperture to the surveyed Alpine cliff dimensions so waterwaysV2 vaulted sizing
  // does not push the roof above the cliff overburden on seed 373048.
  const tunnelHalf = Math.min(spring.halfWidth, 6.2)
  const tunnelHeight = Math.min(spring.archHeight, 6.6)
  const chamberHeight = Math.min(spring.chamberHeight, 9.6)
  for (let offset = 4; offset <= 22; offset += 0.5) {
    const x = spring.x - spring.dirX * offset, z = spring.z - spring.dirZ * offset
    for (const turn of [0, sign * 0.24, -sign * 0.24, sign * 0.45, -sign * 0.45]) {
      const cos = Math.cos(turn), sin = Math.sin(turn)
      const dirX = -spring.dirX * cos + spring.dirZ * sin
      const dirZ = -spring.dirX * sin - spring.dirZ * cos
      const floor = spring.y + 0.16
      const face = terrain.heightAt(x, z)
      if (face < floor - 3 || face > floor + 3) continue
      if (terrain.heightAt(x - dirX * 7, z - dirZ * 7) > floor - 4) continue
      for (const length of [24, 21, 18]) {
        const bend = sign * (1.9 + ((seed >>> 9) & 31) * 0.025)
        const c: CavernPlacement = {
          x, z, y: floor, dirX, dirZ, length, bend, portal: 3, apron: 5,
          tunnelHalf, tunnelHeight,
          chamberLong: 8.5, chamberWide: 9.5, chamberHeight,
          centreX: 0, centreZ: 0, clearRadius: length / 2 + 19, seed, ground,
          outletPilot: true, kind: 'spring-outlet', ...opening,
        }
        let covered = true
        for (const s of [9, 14, length, length + 5]) {
          const crown = s >= length ? c.chamberHeight : c.tunnelHeight
          const margin = s === 9 ? 1.5 : 2.5
          for (const side of [-4.5, 0, 4.5]) {
            toWorld(c, s, centreline(c, s) + side, w)
            if (terrain.heightAt(w.x, w.z) - floorAt(c, s) < crown + margin) covered = false
          }
        }
        if (!covered) continue
        // Prefer the original fall's direction, then the shorter covered route.
        const score = Math.abs(face - floor) * 2 + Math.abs(turn) * 8 + length * 0.1
        if (score >= bestScore) continue
        toWorld(c, length / 2, bend * 0.5, w)
        c.centreX = w.x
        c.centreZ = w.z
        best = c
        bestScore = score
      }
    }
  }
  return best
}

/**
 * Generalized planet-wide carved cliff spring outlet planner (#705).
 * Returns the surveyed #572 pilot on Alpine 373048, and for steep-cliff springs on any cavern-enabled
 * biome finds a fully covered host rock face to carve directly via `carveCavern()` with zero dome hood.
 * Leaves `outletPilot` unset on generalized outlets so #572-specific turnout/shader hooks stay scoped.
 */
export function planCarvedSpringOutlet(
  data: TerrainData,
  spring: SpringCavePlacement,
  existing: readonly CavernPlacement[] = [],
  existingCaves: readonly SpringCavePlacement[] = [],
): CavernPlacement | undefined {
  const pilot = planAlpineOutlet(data, spring)
  if (pilot) return pilot
  if (spring.hot || !data.settings.caves || !CAVERN_LOOKS.includes(data.settings.look)) return undefined
  const terrain = new HeightSampler(data)
  const seed = subSeed(spring.seed, 705)
  const sign = seed & 1 ? 1 : -1
  const w = { x: 0, z: 0 }
  const ground = { ix0: 0, iz0: 0, nx: 0, nz: 0, heights: EMPTY_F32, volcanic: EMPTY_F32 }
  const opening = deriveOpeningParams(seed, 'spring-outlet', data.settings.look)
  const roadPad = ROAD_FLAT_HALF + ROAD_SHOULDER + 16
  const tunnelHalf = Math.min(spring.halfWidth, 6.2)
  const tunnelHeight = Math.min(spring.archHeight, 6.6)
  const chamberHeight = Math.min(spring.chamberHeight, 9.6)
  let best: CavernPlacement | undefined
  let bestScore = Infinity

  for (let offset = 2; offset <= 18; offset += 1) {
    const x = spring.x - spring.dirX * offset
    const z = spring.z - spring.dirZ * offset
    const floor = spring.y + 0.16
    const face = terrain.heightAt(x, z)
    if (face < floor - 2.5 || face > floor + 3.0) continue
    for (const turn of [0, sign * 0.22, -sign * 0.22, sign * 0.42, -sign * 0.42]) {
      const cos = Math.cos(turn), sin = Math.sin(turn)
      const dirX = -spring.dirX * cos + spring.dirZ * sin
      const dirZ = -spring.dirX * sin - spring.dirZ * cos
      // Require an open downhill apron and a genuine steep cliff rising immediately behind the mouth.
      if (terrain.heightAt(x - dirX * 7, z - dirZ * 7) > floor - 1.5) continue
      if (terrain.heightAt(x + dirX * 14, z + dirZ * 14) - face < 7.5) continue
      for (const length of [24, 21, 18]) {
        const bend = sign * (1.8 + ((seed >>> 9) & 31) * 0.03)
        const clearRadius = length * 0.5 + 19
        const c: CavernPlacement = {
          x, z, y: floor, dirX, dirZ, length, bend, portal: 3, apron: 5,
          tunnelHalf, tunnelHeight,
          chamberLong: 8.5, chamberWide: 9.5, chamberHeight,
          centreX: 0, centreZ: 0, clearRadius, seed, ground,
          kind: 'spring-outlet', ...opening,
        }
        toWorld(c, length * 0.5, bend * 0.5, w)
        c.centreX = w.x
        c.centreZ = w.z
        if (!isClearForOutlet(data, existing, existingCaves, c.centreX, c.centreZ, clearRadius)) continue

        let covered = true
        for (const s of [8, 13, length, length + 5]) {
          const crown = s >= length ? c.chamberHeight : c.tunnelHeight
          const margin = s <= 10 ? 2.2 : 3.2
          for (const side of [-4.5, 0, 4.5]) {
            toWorld(c, s, centreline(c, s) + side, w)
            if (terrain.heightAt(w.x, w.z) - floorAt(c, s) < crown + margin) { covered = false; break }
            if (!pointClearOfRoads(data, w.x, w.z, roadPad)) { covered = false; break }
          }
          if (!covered) break
        }
        if (!covered) continue
        if (!pointClearOfRoads(data, x, z, roadPad)) continue

        const score = Math.abs(face - floor) * 2 + Math.abs(turn) * 8 + offset * 0.2 + length * 0.1
        if (score >= bestScore) continue
        best = c
        bestScore = score
      }
    }
  }
  return best
}

/** Give the same curved tunnel and source to the liquid mesh and the gameplay query. */
export function routeAlpineOutlet(river: LavaRiver, cave: CavernPlacement, radius: number): void {
  const tunnel = []
  const sections = Math.ceil(cave.length / 2)
  for (let i = 0; i <= sections; i++) {
    const s = cave.length * (1 - i / sections)
    tunnel.push({ ...toWorld(cave, s, centreline(cave, s), { x: 0, z: 0 }), y: floorAt(cave, s) + RIVER_LAVA_DEPTH })
  }
  const head = tunnel[0]
  river.source = { x: head.x, z: head.z, radius, surface: head.y }
  river.points.unshift(...tunnel)
  for (const p of tunnel) {
    river.bounds.minX = Math.min(river.bounds.minX, p.x)
    river.bounds.maxX = Math.max(river.bounds.maxX, p.x)
    river.bounds.minZ = Math.min(river.bounds.minZ, p.z)
    river.bounds.maxZ = Math.max(river.bounds.maxZ, p.z)
  }
  river.drops = findDrops(river.points)
}

export const routeCarvedSpringOutlet = routeAlpineOutlet
