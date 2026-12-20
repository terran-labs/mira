/**
 * The heights the ground is drawn at, as distinct from the heights it collides at (#762).
 *
 * A cavern's carve lowers the grid to its floor over the whole footprint, so the heightfield
 * collider lets vehicles drive inside; its meshed volume (cavernVolume.ts) then draws the hill over
 * the cavity, but only up to the volume's top, a few metres over the crown. Where the hill stands
 * higher, the volume leaves the cell to the grid (cavernGroundPlan `covered`), which draws the
 * carved floor: under a sheer face that is a notch the height of the face. A lakeside shelter is cut
 * under 150 to 240 m of granite (sierraShelter.ts), so its covered cells are drawn at the hill's own
 * height instead, standing over the cavity's ceiling and meeting the volume's skin where it ends.
 * Collision keeps the carved grid. Other caverns are unchanged.
 */
import type { TerrainData } from '../generate'
import { cavernGroundPlan } from './cavernVolume'

const cache = new WeakMap<TerrainData, { caverns: unknown; heights: Float32Array }>()

/** `data.heights`, or a copy with each shelter's covered cells at their pre-carve height. */
export function drawnHeights(data: Pick<TerrainData, 'heights' | 'resolution' | 'cell' | 'size'> & Partial<TerrainData>): Float32Array {
  const shelters = (data.caverns ?? []).filter(c => c.shelter && c.ground && c.ground.nx > 0)
  if (!shelters.length) return data.heights
  const full = data as TerrainData
  const hit = cache.get(full)
  if (hit && hit.caverns === data.caverns) return hit.heights
  const out = data.heights.slice()
  const row = data.resolution
  for (const c of shelters) {
    const g = c.ground
    const plan = cavernGroundPlan(full, c)
    for (let iz = 0; iz < plan.cellsZ; iz++) {
      for (let ix = 0; ix < plan.cellsX; ix++) {
        if (!plan.covered[iz * plan.cellsX + ix]) continue
        for (const [dx, dz] of [[0, 0], [1, 0], [0, 1], [1, 1]]) {
          const px = ix + dx, pz = iz + dz
          const i = (g.iz0 + pz) * row + g.ix0 + px
          const before = g.heights[pz * g.nx + px]
          if (before > out[i]) out[i] = before
        }
      }
    }
  }
  cache.set(full, { caverns: data.caverns, heights: out })
  return out
}
