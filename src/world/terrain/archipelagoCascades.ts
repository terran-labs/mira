import type { TerrainData, TerrainPass } from './generate'
import { findDrops, RIVER_LAVA_DEPTH, type LavaPool, type LavaRiver } from './lava'
import { smoothstep, subSeed, rng } from './noise'
import { distanceToPolyline, visitNearPolyline } from './raster'
import { ROAD_FLAT_HALF, ROAD_SHOULDER } from './roadConstants'

export const ARCHIPELAGO_LOOK = 3
const SHELF_CLEARANCE = 6

interface Shelf {
  point: number
  pool: LavaPool
}

function pickShelves(data: TerrainData, river: LavaRiver): Shelf[] {
  const points = river.points
  const next = rng(subSeed(data.seed, 571))
  const shelves: Shelf[] = []
  for (let i = 7; i < points.length - 6 && shelves.length < 3; i++) {
    const a = points[i], b = points[i + 1]
    // A ledge needs enough fall on its upstream side and a wetted outlet below it.
    if (points[i - 2].y - b.y < 4 || b.y - points[i + 3].y < 2 || b.y < 6) continue
    const x = (a.x + b.x) * 0.5, z = (a.z + b.z) * 0.5
    const radius = 10 + next() * 3
    if (shelves.some(s => Math.hypot(x - s.pool.x, z - s.pool.z) < radius + s.pool.radius + SHELF_CLEARANCE)) continue
    if (data.roads.some(r => distanceToPolyline(r.points, r.closed, x, z) < radius + ROAD_FLAT_HALF + ROAD_SHOULDER + data.cell)) continue
    if (data.lava.lake && Math.hypot(x - data.lava.lake.x, z - data.lava.lake.z) < radius + data.lava.lake.radius + data.cell) continue
    if (data.lava.pools.some(p => Math.hypot(x - p.x, z - p.z) < radius + p.radius + data.cell)) continue
    shelves.push({ point: i, pool: { x, z, radius, surface: b.y, cascadeShelf: true } })
  }
  return shelves
}

/** Use the existing spring or lake to supply the upper channel and preserve its original sink. */
export const archipelagoCascadesPass: TerrainPass = {
  name: 'archipelagoCascades',
  run(data) {
    if (data.settings.look !== ARCHIPELAGO_LOOK || !data.settings.archipelagoCascades) return
    const courses = data.lava.rivers.map(river => ({ river, shelves: pickShelves(data, river) }))
    const best = courses.reduce<typeof courses[number] | undefined>((chosen, course) =>
      !chosen || course.shelves.length > chosen.shelves.length ? course : chosen, undefined)
    if (!best || best.shelves.length < 2) return
    const { river, shelves } = best
    river.cascade = true
    river.width *= 1.65
    const points = river.points
    const heights = data.heights
    const guard = ROAD_FLAT_HALF + ROAD_SHOULDER + data.cell
    const clear = (i: number) => smoothstep(guard, guard + data.cell, data.roadDist[i])
    const half = river.width * 0.5
    for (const { point, pool } of shelves) {
      points[point].y = pool.surface
      data.lava.pools.push(pool)
      const rim = pool.radius + data.cell * 0.75
      const reach = rim + data.cell * 1.5
      const notch = Math.min(half + data.cell * 0.5, pool.radius * 0.85)
      const local = points.slice(point - 2, point + 4)
      visitNearPolyline(data, [pool, pool], false, reach, (i, d) => {
        const x = (i % data.resolution) * data.cell - data.size / 2
        const z = Math.floor(i / data.resolution) * data.cell - data.size / 2
        const channel = distanceToPolyline(local, false, x, z)
        const radial = d / pool.radius
        const basin = pool.surface - 1.9 + 2.65 * radial * radial
        const onBank = smoothstep(notch, notch + data.cell * 0.5, channel)
        const old = heights[i]
        // Build the shelf under the whole basin, including the low side of a steep slope.
        // Leave a shallow notch at the inlet and outlet instead of a circular weir.
        const target = Math.min(basin, pool.surface - 0.3 + 1.05 * onBank)
        heights[i] += (target - old) * (1 - smoothstep(rim, reach, d)) * clear(i)
      })
    }
    // Widen the channel between shelves as well. Leaving the original narrow bed
    // here sends the wider fall mesh through the raised banks on steep sections.
    const channel = points.slice(Math.max(1, shelves[0].point - 4), shelves[shelves.length - 1].point + 5)
    visitNearPolyline(data, channel, false, half + 2 * data.cell, (i, d, segment, t) => {
      const a = channel[segment], b = channel[segment + 1]
      const surface = a.y + (b.y - a.y) * t
      const x = (i % data.resolution) * data.cell - data.size / 2
      const z = Math.floor(i / data.resolution) * data.cell - data.size / 2
      const shelf = shelves.find(({ pool }) => Math.hypot(x - pool.x, z - pool.z) < pool.radius + data.cell * 0.75)
      const notch = shelf ? Math.min(half + data.cell * 0.5, shelf.pool.radius * 0.85) : half + data.cell
      // The lowered outlet must pass through the raised shelf's skirt. Holding
      // its bed at the inner pool's height leaves a dry sill across the fall.
      const floor = surface - RIVER_LAVA_DEPTH
      const bank = (1 - smoothstep(notch, notch + data.cell, d)) * clear(i)
      if (floor < heights[i]) heights[i] += (floor - heights[i]) * bank
    })
    river.drops = findDrops(points)
  },
}
