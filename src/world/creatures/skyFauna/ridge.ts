import { forestOccupancy } from '../../terrain/forest'
import type { TerrainData } from '../../terrain/generate'
import { ROAD_WIDTH } from '../../terrain/roadConstants'
import { structuralOccupancy } from '../../terrain/sceneryOccupancy'
import { sampleGrid } from '../../terrain/surface'
import { surveyAir, type FlightHome, type FlightWorld, type Perch } from '../flight/plan'

/** Look up from a driver's seat thirty metres downhill. A clear view
 * needs both an open foreground and sky or bare stone beyond the bird. */
export function alpineAir(world: FlightWorld, home: FlightHome, data: TerrainData) {
  const trees = forestOccupancy(data), buildings = structuralOccupancy(data)
  const road = (x: number, z: number) => sampleGrid(data, data.roadDist, x, z) < ROAD_WIDTH / 2 + 2
  const air = surveyAir(world, home, (p, over, directions) => {
    const { x, y, z } = p
    // Keep the whole crown out, including its noon shadow in either season.
    if (trees.overlaps(x, z, 14) || trees.overlaps(x, z - 13, 10) || trees.overlaps(x, z + 13, 10)) return
    if (road(x, z) || buildings.overlaps(x, z, 6) || (world.bare && !world.bare(x, z, 6))) return
    const ridge = over >= 3
    let best: Perch['watch'], score = Infinity
    for (const [fx, fz] of directions) {
      const ex = x + fx * 30, ez = z + fz * 30, h = world.ground(ex, ez)
      if (h > y - 1 || (world.water && world.water(ex, ez) > h) || (world.clear && !world.clear(ex, ez, 3))) continue
      const slope = Math.max(Math.abs(world.ground(ex + 1, ez) - h), Math.abs(world.ground(ex, ez + 1) - h))
      if (slope > .45) continue
      const rise = (y + .35 - h - 1.63) / 30
      const cost = Math.abs(rise - .16) + slope
      if (cost >= score) continue
      let clear = true
      for (let r = 1; r < 30; r++) {
        const xx = x + fx * r, zz = z + fz * r
        if (world.ground(xx, zz) > y + .18 - r * rise || trees.overlaps(xx, zz, 5)) { clear = false; break }
      }
      if (!clear) continue
      for (let r = 1; r <= 600; r += r < 40 ? 1 : 5) {
        const xx = x - fx * r, zz = z - fz * r
        const above = y + .35 + r * rise - world.ground(xx, zz)
        if (above <= 0) {
          clear = world.grassy?.(xx, zz) === false && !road(xx, zz) && !buildings.overlaps(xx, zz, 1)
          break
        }
        if (above < world.canopy && trees.overlaps(xx, zz, 6)) { clear = false; break }
      }
      if (clear) { best = { fx, fz, ridge }; score = cost }
    }
    return best
  })

  // Reserve one ridge for the eagles and the next lookout for the ravens
  // before offering a second perch to either. Only ravens may use a meadow.
  const eagle: Perch[] = [], raven: Perch[] = []
  for (const p of air.perches) {
    if (p.watch?.ridge && eagle.length <= raven.length && eagle.length < 2) eagle.push(p)
    else if (p.watch && raven.length < 2) raven.push(p)
  }
  return { ...air, reserved: { eagle, raven } }
}
