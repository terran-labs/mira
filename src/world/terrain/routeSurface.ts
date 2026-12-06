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
  if (!roads.some(road => road.surface === 'causeway')) return
  const grid = { size, resolution, cell: size / (resolution - 1) }
  const reach = 24 + grid.cell
  const granite = new Float32Array(out.length).fill(reach)
  const stone = new Float32Array(out.length).fill(reach)
  for (const road of roads) {
    const distance = road.surface === 'causeway' ? stone : granite
    visitNearPolyline(grid, road.points, road.closed, reach, (i, d) => {
      distance[i] = Math.min(distance[i], d)
    })
  }
  for (let i = 0; i < out.length; i++) {
    if (stone[i] < reach) out[i] = Math.round(255 * smoothstep(-10, 10, granite[i] - stone[i]))
  }
}
