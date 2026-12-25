/**
 * The world as the joint slots see it (#820): the ground, where the shelf floors are, and where no
 * slot may be drawn. Built once per world, so a chunk's slots cost lookups, not searches: the first
 * version walked every shelf floor point for each of a chunk's ~800 samples (independent review,
 * 23 December 2026).
 *
 * Pure: no renderer imports, so the drawing and the tests build the same world.
 */
import { wrapCoord } from '../../../../shared/wrap'
import { freshwaterLakesOf } from '../forestLayout'
import type { TerrainData } from '../generate'
import { ROAD_FLAT_HALF } from '../roadConstants'
import { trailLedges } from './lines'
import type { SlotWorld } from './slotLayout'

/** Below this the ground is sea or shore on a sea world. */
const SEA_GROUND = 1.5
/** A lake's surface is drawn this far past its radius where the ground lies below it. */
const LAKE_REACH = 6
/** Ground this close under a lake's surface counts as wet shore. */
const SHORE = 0.3

export function slotWorldOf(data: TerrainData, ground: (x: number, z: number) => number): SlotWorld {
  const size = data.size, half = size / 2, res = data.resolution, cell = data.cell
  const index = (x: number, z: number) => {
    const i = Math.min(res - 1, Math.max(0, Math.round((wrapCoord(x, size) + half) / cell)))
    const j = Math.min(res - 1, Math.max(0, Math.round((wrapCoord(z, size) + half) / cell)))
    return j * res + i
  }
  // Shelf floors as a mask on the terrain grid: every cell whose centre lies within a floor's width.
  const ledges = trailLedges(data)
  let floors: Uint8Array | undefined
  if (ledges.length) {
    floors = new Uint8Array(res * res)
    for (const { path, approachStart } of ledges) for (let k = 0; k < approachStart; k++) {
      const px = path[4 * k], pz = path[4 * k + 1], r = path[4 * k + 3], reach = Math.ceil(r / cell)
      for (let dj = -reach; dj <= reach; dj++) for (let di = -reach; di <= reach; di++) {
        if ((di * cell) ** 2 + (dj * cell) ** 2 > r * r) continue
        floors[index(px + di * cell, pz + dj * cell)] = 1
      }
    }
  }
  const lakes = freshwaterLakesOf(data)
  return {
    seed: data.seed,
    ground,
    shelfFloor: floors ? (x, z) => floors![index(x, z)] === 1 : undefined,
    blocked: (x, z) => {
      if (data.roadDist[index(x, z)] < ROAD_FLAT_HALF + 2) return true
      const h = ground(x, z)
      if (h < SEA_GROUND) return true
      // Tarns sit at many levels: no slot where a lake's surface lies over the ground.
      for (const l of lakes) {
        const dx = x - l.x, dz = z - l.z, r = l.radius + LAKE_REACH
        if (dx * dx + dz * dz < r * r && h < l.elevation + SHORE) return true
      }
      return false
    },
  }
}
