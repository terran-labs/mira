/** One adult by the nearest safe word. Find its ground before drawing
 * any plants so every client leaves the same two walking paths clear. */
import type { TerrainData } from '../terrain/generate'
import { lavaSurfaceAt } from '../terrain/lava'
import { kalraithObsidianZone } from '../terrain/regionalGeology'
import { ROAD_WIDTH } from '../terrain/roadConstants'
import type { HeightSampler } from '../terrain/sampler'
import { structuralOccupancy } from '../terrain/sceneryOccupancy'
import { classifySurface, sampleGrid } from '../terrain/surface'
import type { ChimeSite } from './sites'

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

/** Test whole walking lanes once per candidate word, on the generated
 * ground. Plants will leave these paths clear after the choice. */
export function singerSearch(data: TerrainData, sampler: HeightSampler) {
  const occupied = chimeOccupancy(data)
  const normal = { x: 0, y: 1, z: 0 }
  function dry(x: number, z: number, floor: number) {
    const height = sampler.heightAndNormalAt(x,z,normal)
    const roadDist = sampleGrid(data, data.roadDist, x, z)
    const obsidianZone = kalraithObsidianZone(x,z,data.size)
    if (!Number.isFinite(height) || Math.abs(height-floor) > .55 || normal.y < .975 ||
        roadDist < ROAD_WIDTH/2 + CHIME_RADIUS || obsidianZone <= .55 || lavaSurfaceAt(data.lava,x,z,0) > height-1) return false
    if (occupied.overlaps(x,z,CHIME_RADIUS,1)) return false
    return classifySurface({ look: 0, slope: 1-normal.y, height, sea: 0, lavaSea: true, snowHeight: 1e6,
      volcanic: sampleGrid(data,data.volcanic,x,z), roadDist, madeRoad: false, obsidianZone }) === 'glass'
  }

  return ({ yaw, plates }: ChimeSite, site: number): SingerPlace | undefined => {
    const end = plates.at(-1)
    if (!end) return
    const c = Math.cos(yaw), s = Math.sin(yaw)
    for (const front of [0, 1.5, -1.5]) {
      const x = end.x + 2.65*c + front*s, z = end.z - 2.65*s + front*c
      const y = sampler.heightAt(x,z)
      let safe = true
      for (let i = -1; i <= 2*CHIME_STRIDES+1 && safe; i++) for (const side of [-.6, 0, .6]) {
        const d = CHIME_STEP*i
        if (!dry(x+d*c+side*s,z-d*s+side*c,y) || !dry(x+side*c+d*s,z-side*s+d*c,y)) {
          safe = false
          break
        }
      }
      if (safe) return { x,y,z,yaw,site }
    }
  }
}
