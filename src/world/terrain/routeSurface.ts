import type { Road } from './roads'
import { visitNearPolyline } from './raster'
import { LOOK_ALPINE } from './settings'
import { smoothstep } from './noise'

type Surface = NonNullable<Road['surface']>
export interface PlanetRoadSurfaces {
  network: Surface
  routes?: Partial<Record<Road['kind'], Surface>>
  monument?: Surface
}

export const PLANET_ROAD_SURFACES: Partial<Record<number, PlanetRoadSurfaces>> = {
  [LOOK_ALPINE]: { network: 'granite', monument: 'causeway' },
}

/** One filtered weight per map sample. Equal distance means equal shares at
 * a junction. Taking minima makes the result independent of road order. */
export function rasterCauseway(roads: readonly Road[], size: number, resolution: number, out: Uint8Array): void {
  out.fill(0)
  let hasCauseway = false
  for (let i = 0; i < roads.length; i++) {
    if (roads[i].surface === 'causeway') { hasCauseway = true; break }
  }
  if (!hasCauseway) return
  const grid = { size, resolution, cell: size / (resolution - 1) }
  const reach = 24 + grid.cell
  const len = out.length
  const granite = new Float32Array(len).fill(reach)
  const stone = new Float32Array(len).fill(reach)
  const visitStone = (i: number, d: number) => { if (d < stone[i]) stone[i] = d }
  const visitGranite = (i: number, d: number) => { if (d < granite[i]) granite[i] = d }
  for (let r = 0; r < roads.length; r++) {
    const road = roads[r]
    visitNearPolyline(grid, road.points, road.closed, reach, road.surface === 'causeway' ? visitStone : visitGranite)
  }
  for (let i = 0; i < len; i++) {
    const s = stone[i]
    if (s < reach) {
      const diff = granite[i] - s
      if (diff >= 10) out[i] = 255
      else if (diff > -10) out[i] = Math.round(255 * smoothstep(-10, 10, diff))
    }
  }
}
