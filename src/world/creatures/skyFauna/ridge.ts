import { forestOccupancy } from '../../terrain/forest'
import type { TerrainData } from '../../terrain/generate'
import { ROAD_WIDTH } from '../../terrain/roadConstants'
import { structuralOccupancy } from '../../terrain/sceneryOccupancy'
import { sampleGrid } from '../../terrain/surface'
import { mateSeats, surveyAirSteps, type FlightHome, type FlightSpec, type FlightWorld, type Perch, type Top } from '../flight/plan'

/** Look up from a driver's seat thirty metres downhill. A clear view
 * needs both an open foreground and sky or bare stone beyond each bird. */
export function* alpineAirSteps(world: FlightWorld, home: FlightHome, data: TerrainData, specs: FlightSpec[]) {
  const trees = forestOccupancy(data), buildings = structuralOccupancy(data)
  const road = (x: number, z: number) => sampleGrid(data, data.roadDist, x, z) < ROAD_WIDTH / 2 + 2

  function open({ x, z }: Top) {
    // Allow for the whole crown and its noon shadow on either side of the equator.
    if (trees.overlaps(x, z, 16)) return false
    for (const shift of [-28, -14, 14, 28]) if (trees.overlaps(x, z + shift, 12)) return false
    return !road(x, z) && !buildings.overlaps(x, z, 6) && (!world.bare || world.bare(x, z, 6))
  }

  function visible(x: number, z: number, ex: number, ey: number, ez: number) {
    const dx = (x - ex) / 30, dz = (z - ez) / 30
    const feet = world.ground(x, z)
    // The height between two edges of a terrain triangle is linear. Check
    // the ray to the feet at every grid edge and diagonal, even on a thin crest.
    function clearAcross(start: number, step: number) {
      if (!step) return true
      const cell = data.cell
      const next = step > 0 ? Math.floor(start / cell) + 1 : Math.ceil(start / cell) - 1
      for (let r = (next * cell - start) / step; r < 30; r += cell / Math.abs(step)) {
        if (world.ground(x - dx * r, z - dz * r) > feet + (ey - feet) * r / 30 + 1e-7) return false
      }
      return true
    }
    const gx = x + data.size / 2, gz = z + data.size / 2
    if (!clearAcross(gx, -dx) || !clearAcross(gz, -dz) || !clearAcross(gx + gz, -dx - dz)) return false
    for (let r = .5; r < 30; r += .5) if (trees.overlaps(x - dx * r, z - dz * r, 5)) return false
    // Behind the bird the backdrop is judged at breast height.
    const y = feet + .35, rise = (y - ey) / 30
    for (let r = .5; r <= 600; r += r < 40 ? .5 : 2) {
      const xx = x + dx * r, zz = z + dz * r
      const above = y + r * rise - world.ground(xx, zz)
      if (above <= 0) return world.grassy?.(xx, zz) === false && !road(xx, zz) && !buildings.overlaps(xx, zz, 1)
      if (above < world.canopy && trees.overlaps(xx, zz, 6)) return false
    }
    return true
  }

  const chosen: Top[] = []
  const seated = new Set<FlightSpec['style']>()
  function* lookouts(candidates: readonly Top[], directions: readonly (readonly [number, number])[], spacing: number) {
    const free: Top[] = []
    for (const [i, p] of candidates.entries()) {
      if (i % 8 === 0) yield
      if (open(p)) free.push(p)
    }
    free.sort((a, b) => Number(b.over >= 3) - Number(a.over >= 3))
    // Offer one each before a second. A meadow is a last resort for the ravens only.
    for (const style of ['eagle', 'raven', 'eagle', 'raven'] as const) {
      if (seated.has(style)) continue
      const group = specs.filter(s => s.style === style && s.follows?.seat)
      const room = specs.find(s => s.style === style && s.follows?.wingRoom)?.follows?.wingRoom
      for (const p of free) {
        const { x, y, z } = p, ridge = p.over >= 3
        if (!ridge && style === 'eagle') continue
        if (chosen.some(q => (q.x - x) ** 2 + (q.z - z) ** 2 < spacing * spacing)) continue
        yield
        const mates = room ? mateSeats(world, p, room) : undefined
        let best: Perch['watch'], score = Infinity
        for (const [fx, fz] of directions) {
          const ex = x + fx * 30, ez = z + fz * 30, h = world.ground(ex, ez)
          if (h >= y || (world.water && world.water(ex, ez) > h) || (world.clear && !world.clear(ex, ez, 3))) continue
          const slope = Math.max(Math.abs(world.ground(ex + 1, ez) - h), Math.abs(world.ground(ex, ez + 1) - h))
          const cost = Math.abs((y - h) / 30 - .2) + slope
          if (cost >= score || slope > .45) continue
          // A clear sky behind the group can take a 600 m ray per bird.
          yield
          if (!visible(x, z, ex, h + 1.63, ez)) continue
          if (!group.every(s => {
            const { side, ahead } = s.follows!.seat!
            return visible(x - fz * side + fx * ahead, z + fx * side + fz * ahead, ex, h + 1.63, ez)
          })) continue
          // The car may face across the glide. Check the mate's own feet
          // on both sides before giving up an otherwise good lookout.
          const mate = mates?.find(q => (!world.water || world.water(q.x, q.z) < world.ground(q.x, q.z))
            && visible(q.x, q.z, ex, h + 1.63, ez))
          if (mates && !mate) continue
          best = { fx, fz, ridge, style, mate }
          score = cost
        }
        if (best) { chosen.push({ ...p, watch: best }); break }
      }
    }
    // The survey fills the remaining places with unreserved tops.
    return chosen.slice()
  }

  const air = yield* surveyAirSteps(world, home, lookouts)
  // On public Alpine the first clear view of the pair is on the next
  // ridge, 489 m from the lake. Keep the local thermals and any group
  // already seated. Only a homeless group gets a second search.
  for (const p of chosen) if (p.watch) seated.add(p.watch.style)
  if (!seated.has('eagle') || !seated.has('raven')) {
    const local = chosen.length
    const wider = yield* surveyAirSteps(world, { ...home, range: home.range + 110 }, lookouts)
    if (chosen.length > local) air.perches = wider.perches
  }
  return { ...air, reserved: {
    eagle: air.perches.filter(p => p.watch?.style === 'eagle'),
    raven: air.perches.filter(p => p.watch?.style === 'raven'),
  } }
}
