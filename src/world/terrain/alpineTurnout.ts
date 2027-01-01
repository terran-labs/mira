import { alpineValleyActive } from './alpineValley'
import type { TerrainData, TerrainPass } from './generate'
import { smoothstep } from './noise'
import { distanceToPolyline } from './raster'
import { HeightSampler } from './sampler'

export const alpineTurnout = {
  x: 217,
  z: -274,
  rise: 6.8,
  /** The spring below it as surveyed, and how far off it may rise, metres. */
  spring: { x: 228.6, y: 221, z: -191.2, reach: 20 },
  /** The hill round that spring stays as it is. */
  springGuard: { x: 214.86, z: -197.39, radius: 54 },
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

/** Whether a spring rises where the one below the lookout was surveyed, height and all. */
export function isSurveyedSpring({ x, y, z }: { x: number; y: number; z: number }): boolean {
  const { spring } = alpineTurnout
  return Math.hypot(x - spring.x, y - spring.y, z - spring.z) < spring.reach
}

/**
 * Whether this is the hill the lookout was surveyed on. Under other settings the same seed is another hill, its spring
 * over a hundred metres lower: it has no lookout, and a car parked on it must not load inside one.
 */
export const onSurveyedHill = (data: TerrainData): boolean => data.lava.rivers.some(r => r.headwater && isSurveyedSpring(r.headwater.mouth))

/** Raised bedrock lookout spur on the upper Alpine 373048 valley road (#572). Its long ramp follows
 * the road uphill; the outer face feathers back into the existing granite beyond the turning shoulder. */
export const alpineTurnoutPass: TerrainPass = {
  name: 'alpineTurnout',
  run(data) {
    if (!alpineValleyActive(data) || data.size !== 2048 || data.roads.length === 0 || !onSurveyedHill(data)) return
    const { x, z, rise, springGuard } = alpineTurnout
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
        const springDistance = Math.hypot(wx - springGuard.x, wz - springGuard.z)
        const clearSpring = smoothstep(springGuard.radius + margin, springGuard.radius + margin + 8, springDistance)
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
