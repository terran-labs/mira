/** One adult by the nearest safe word. Find its ground before drawing
 * any plants so every client leaves the same two walking paths clear. */
import { wrapDistance } from '../../../shared/wrap'
import type { TerrainData } from '../terrain/generate'
import { lavaSurfaceAt } from '../terrain/lava'
import { kalraithObsidianZone } from '../terrain/regionalGeology'
import { ROAD_WIDTH } from '../terrain/roadConstants'
import { HeightSampler } from '../terrain/sampler'
import { structuralOccupancy } from '../terrain/sceneryOccupancy'
import { materializationPointOf } from '../terrain/spawn'
import { classifySurface, sampleGrid } from '../terrain/surface'
import { chimeSites } from './sites'

export const CHIME_STEP = .55
export const CHIME_STRIDES = 3
export const CHIME_RADIUS = 1.15
export interface SingerPlace { x: number; y: number; z: number; yaw: number; site: number }
const homes = new WeakMap<TerrainData, SingerPlace | undefined>()

export function singerPlace(data: TerrainData): SingerPlace | undefined {
  if (data.settings.look !== 0) return
  if (!homes.has(data)) homes.set(data, findPlace(data))
  return homes.get(data)
}

function findPlace(data: TerrainData) {
  const sites = chimeSites(data)
  if (!sites.length) return
  const sampler = new HeightSampler(data)
  const occupied = structuralOccupancy(data)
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
  // Each word offers its first clear stance, with room to step in both
  // directions. Keep its original index for the notes and the ash.
  const arrival = materializationPointOf(sampler)
  let nearest = Infinity
  let place: SingerPlace | undefined
  for (const [site, { yaw, plates }] of sites.entries()) {
    const end = plates.at(-1)
    if (!end) continue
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
      if (!safe) continue
      const d = wrapDistance(arrival.x,arrival.z,x,z,data.size)
      if (d < nearest) {
        nearest = d
        place = { x,y,z,yaw,site }
      }
      break
    }
  }
  return place
}

/** One disc encloses each path, from home to the last planted foot. */
export function singerClearings(data: TerrainData) {
  const place = singerPlace(data)
  if (!place) return []
  const { x, z, yaw } = place
  const half = CHIME_STEP * CHIME_STRIDES
  const dx = half * Math.cos(yaw), dz = half * Math.sin(yaw)
  const radius = half + CHIME_RADIUS
  return [{ x: x+dx, z: z-dz, radius }, { x: x+dz, z: z+dx, radius }]
}
