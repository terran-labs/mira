/** One adult by the nearest safe word. Find its ground before drawing
 * any plants so every client leaves the same two walking paths clear. */
import type { TerrainData } from '../terrain/generate'
import { lavaSurfaceAt } from '../terrain/lava'
import { bearing, glassZone } from './survey'
import { ROAD_WIDTH } from '../terrain/roadConstants'
import type { HeightSampler } from '../terrain/sampler'
import { structuralOccupancy } from '../terrain/sceneryOccupancy'
import { classifySurface, sampleGrid } from '../terrain/surface'

/** Seconds between the first breath and its note, also the master's settling deadline. */
export const CHIME_INTAKE = 1.42
export const CHIME_STEP = .55
export const CHIME_STRIDES = 3
export const CHIME_RADIUS = 1.15
export interface SingerPlace { x: number; y: number; z: number; yaw: number; site: number }

/** Scenery can grow between a base's buildings. Keep the whole word
 * and both walks beyond its grounds, with the same six metres of room
 * the buildings themselves get. */
export function chimeOccupancy(data: TerrainData) {
  const occupied = structuralOccupancy(data)
  for (const base of data.spaceBases ?? []) {
    const radius = Math.max(base.gradeRadius ?? 0, base.footprintRadius, base.plinthRadius)
    occupied.register({ x: base.x, z: base.z, radius, category: 'Chime clearance', clearance: 6 })
  }
  return occupied
}

/** Whether the singer can walk both lanes from (x, z) along (c, -s) and across them. `free` says whether a place is built on. */
function walks(data: TerrainData, sampler: HeightSampler, x: number, z: number, c: number, s: number, free?: (x: number, z: number) => boolean) {
  const normal = { x: 0, y: 1, z: 0 }, floor = sampler.heightAt(x,z)
  function dry(x: number, z: number) {
    const height = sampler.heightAndNormalAt(x,z,normal)
    if (!Number.isFinite(height) || Math.abs(height-floor) > .55 || normal.y < .975) return false
    const roadDist = sampleGrid(data, data.roadDist, x, z)
    const obsidianZone = glassZone(x,z,data.size)
    if (roadDist < ROAD_WIDTH/2 + CHIME_RADIUS || obsidianZone <= .55 || lavaSurfaceAt(data.lava,x,z,0) > height-1) return false
    if (free && !free(x,z)) return false
    return classifySurface({ look: 0, slope: 1-normal.y, height, sea: 0, lavaSea: true, snowHeight: 1e6,
      volcanic: sampleGrid(data,data.volcanic,x,z), roadDist, madeRoad: false, obsidianZone }) === 'glass'
  }
  // Test the far tips first. A lane that runs off the shelf there
  // need not sample the glass and lava along every intervening step.
  for (let i = 2*CHIME_STRIDES+1; i >= -1; i--) for (const side of [-.6, 0, .6]) {
    const d = CHIME_STEP*i
    if (!dry(x+d*c+side*s,z-d*s+side*c) || !dry(x+side*c+d*s,z-side*s+d*c)) return false
  }
  return true
}

/** Test whole walking lanes once per candidate word, on the generated
 * ground. Plants will leave these paths clear after the choice. */
export function singerSearch(data: TerrainData, sampler: HeightSampler) {
  const occupied = chimeOccupancy(data)
  const free = (x: number, z: number) => !occupied.overlaps(x,z,CHIME_RADIUS,1)

  return (end: { x: number; z: number } | undefined, yaw: number, site: number): SingerPlace | undefined => {
    if (!end) return
    const { c, s } = bearing(yaw)
    for (const front of [0, 1.5, -1.5]) {
      const x = end.x + 2.65*c + front*s, z = end.z - 2.65*s + front*c
      if (walks(data,sampler,x,z,c,s,free)) return { x,y:sampler.heightAt(x,z),z,yaw,site }
    }
  }
}

/** The same place on ground somebody has shaped (#542), or undefined where it can no longer walk its lanes. */
export function singerOn(data: TerrainData, sampler: HeightSampler, place: SingerPlace): SingerPlace | undefined {
  const { x, z, yaw } = place, { c, s } = bearing(yaw)
  return walks(data,sampler,x,z,c,s) ? { ...place, y: sampler.heightAt(x,z) } : undefined
}
