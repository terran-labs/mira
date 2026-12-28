import { alpineValleyActive } from './alpineValley'
import type { TerrainData, TerrainPass } from './generate'
import type { LavaPool } from './lava'
import { smoothstep } from './noise'
import { distanceToPolyline } from './raster'
import { HeightSampler } from './sampler'

export const alpineTurnout = {
  x: 217,
  z: -274,
  rise: 6.8,
  springGuard: 54,
}

function waterClearance(data: TerrainData, x: number, z: number, margin: number): number {
  const { lake, pools, rivers } = data.lava
  let clearance = lake ? Math.hypot(x - lake.x, z - lake.z) - lake.radius : Infinity
  for (const pool of pools) clearance = Math.min(clearance, Math.hypot(x - pool.x, z - pool.z) - pool.radius)
  for (const river of rivers) {
    const { minX, minZ, maxX, maxZ } = river.bounds
    const buffer = margin + river.width
    if (x >= minX - buffer && x <= maxX + buffer && z >= minZ - buffer && z <= maxZ + buffer) {
      clearance = Math.min(clearance, distanceToPolyline(river.points, false, x, z) - river.width * 0.5)
    }
    for (const pool of [river.source, river.pool]) {
      if (pool) clearance = Math.min(clearance, Math.hypot(x - pool.x, z - pool.z) - pool.radius)
    }
  }
  return clearance
}

/** The spring this lookout stands over: the hill round its head stays as it is. */
export function springBeside(data: TerrainData): LavaPool | undefined {
  const { x, z } = alpineTurnout
  const away = (p: LavaPool): number => Math.hypot(p.x - x, p.z - z)
  return data.lava.rivers.flatMap(r => r.source && !r.overflow && away(r.source) < 130 ? [r.source] : []).sort((a, b) => away(a) - away(b))[0]
}

/** Raised bedrock lookout spur on the upper Alpine 373048 valley road (#572). Its long ramp follows
 * the road uphill; the outer face feathers back into the existing granite beyond the turning shoulder. */
export const alpineTurnoutPass: TerrainPass = {
  name: 'alpineTurnout',
  run(data) {
    if (!alpineValleyActive(data) || data.size !== 2048) return
    const { x, z, rise, springGuard } = alpineTurnout
    const spring = springBeside(data)
    if (!spring || data.roads.length === 0) return
    const { cell, heights, resolution, roadDist, size } = data
    const half = size * 0.5
    const centreHeight = new HeightSampler(data).heightAt(x, z)
    const margin = Math.SQRT2 * cell
    const roadHalfWidth = Math.max(...data.roads.map(road => road.width)) * 0.5
    const waterMargin = margin + 6

    const xMin = Math.max(0, Math.floor((x - 32 + half) / cell))
    const xMax = Math.min(resolution - 1, Math.ceil((x + 31 + half) / cell))
    const zMin = Math.max(0, Math.floor((z - 59 + half) / cell))
    const zMax = Math.min(resolution - 1, Math.ceil((z + 29 + half) / cell))
    for (let iz = zMin; iz <= zMax; iz++) {
      const wz = iz * cell - half
      const longitudinal = wz - z
      const shoulder = smoothstep(-55, -9, longitudinal) * smoothstep(27, 8, longitudinal)
      if (shoulder <= 0) continue
      const axis = x + Math.min(longitudinal, 0) * 0.38
      for (let ix = xMin; ix <= xMax; ix++) {
        const wx = ix * cell - half
        const index = iz * resolution + ix
        const lateral = wx - axis
        const crest = smoothstep(lateral > 0 ? 24 : 29, 11, Math.abs(lateral))
        const clearRoad = smoothstep(roadHalfWidth + margin, roadHalfWidth + margin + 7, roadDist[index])
        const springDistance = Math.hypot(wx - spring.x, wz - spring.z)
        const clearSpring = smoothstep(springGuard + margin, springGuard + margin + 8, springDistance)
        const footprint = shoulder * crest * clearRoad * clearSpring
        if (footprint <= 0) continue
        const clearWater = smoothstep(waterMargin, waterMargin + 6, waterClearance(data, wx, wz, waterMargin + 6))
        const crown = centreHeight + rise + longitudinal * 0.065 - Math.abs(lateral) * 0.035
        const lift = Math.max(0, Math.min(20, crown - heights[index]))
        heights[index] += lift * footprint * clearWater
      }
    }
  },
}
