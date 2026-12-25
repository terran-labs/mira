/**
 * No road ends at a wall (#1009). The owner, 24 December 2026: "roads that lead into dead-end box
 * canyons on several worlds". The bug this catches: a planner that picks a road's end before it
 * reads the ground there, which cut the seven outer roads into trenches that stopped dead.
 *
 * Held on every planet kind:
 *  - no planner road ends in a pocket walled by ground no wheeled vehicle climbs, and
 *  - every outer road's far end joins a road or stands at a place.
 * The classifier and its definitions are in src/world/terrain/roadEnds.ts.
 *
 * That covers the run-in and landing strips of jump ramps and overlooks too: a ramp is not placed
 * where its strip's open end would be shut in (architectureLayout.ts).
 *
 * The summit road is held to what makes a summit a place (the spur off the landing used to run
 * 120 m along a ledge and stop at a wall). A mountain top is a terminal bench, so the reach that
 * judges other ends does not apply; what does is that the place was laid and not refused, is
 * level, has room for the longest wheeled vehicle to turn, and has the ground falling away over
 * an unbroken quarter of the horizon. Read from the finished world, so a later pass that buries
 * or tilts it fails here too. A summit place is a named place to the classifier and would pass
 * the two rules above by existing, which is why it has its own.
 *
 * Those limits are held against places the planner built. On a cone too steep for any of them
 * within 120 m of road below the landing (Volcanic and Obsidian: 36 to 57 degrees) the planner
 * keeps the classic top and says so: the climb ends at the crater rim as it always has, and the
 * spur is laid. That is a destination, not a box canyon (the lead's ruling, 24 December 2026,
 * from the census's CLASSIC TOP reading of seed 349433: the horizon open over 67% and 46% of the
 * circumference from the road's end). A classic top is held to two things. No end of the summit
 * road is walled by the classifier's rule; that alone would pass a top in a pit, because a summit
 * is a named place and the classifier forgives one. So the horizon is held as well, to the same
 * loose floor as a built place: from the end of the climb, read on the finished world as the
 * census reads it, the ground falls away over an unbroken quarter of the circumference. Its
 * arrival grade and how level the flat is are reported by tools/road-dead-end-census.ts and are
 * not limits here.
 */
import { describe, expect, it } from 'vitest'
import { params } from '../../shared/params'
import { applyPlanet, PLANETS } from '../../src/world/planets'
import { generateTerrain, shapeHeight } from '../../src/world/terrain/generate'
import { BENCH_FACE, BENCH_FILL, crossedTurnout, readDisc, SUMMIT_RADIUS_LEAST, SUMMIT_VIEW, summitHeld } from '../../src/world/terrain/roadArrivals'
import { ROAD_FLAT_HALF, ROAD_WIDTH } from '../../src/world/terrain/roadConstants'
import { roadEnds } from '../../src/world/terrain/roadEnds'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { currentTerrainSettings } from '../../src/world/terrain/settings'

// One seed a kind (the world the owner reported) keeps the file under ten seconds; the census
// tool covers twelve.
const SEEDS = [349433]

describe('road ends (#1009)', () => {
  for (const planet of PLANETS) {
    it(`${planet.id}: no road ends at a wall`, () => {
      for (const seed of SEEDS) {
        applyPlanet(planet.id, seed, { nameSeed: 0, fresh: true })
        const data = generateTerrain(seed, currentTerrainSettings())
        const level = params.get('world.lavaAltitude')?.value
        const ends = roadEnds(data, typeof level === 'number' ? level : null)
        const at = (end: (typeof ends)[number]) => `${planet.id} seed ${seed} road ${end.road} ${end.which} at x ${Math.round(end.x)} z ${Math.round(end.z)}`
        expect(ends.filter(end => end.walled).map(at)).toEqual([])
        expect(ends.filter(end => end.arrives && !end.joins && !end.destination).map(at)).toEqual([])
        // Nor does an outer road run across another's turnaround at another height: the disc is
        // levelled after the roads, and cut a 2 m step along the road that did (Ares, this seed).
        const through = data.roads.filter(road => road.arrives && crossedTurnout(road.points, data.roadTurnouts ?? []))
        expect(through.map(road => `${planet.id} seed ${seed} ${road.arrives} road from x ${Math.round(road.points[0].x)} z ${Math.round(road.points[0].z)}`)).toEqual([])
        // The turnaround a road ends at is road out to near its rim, not a patch of open ground
        // with the paint stopping short: read on the finished world, 2 m in from the rim.
        const half = data.size / 2
        for (const t of data.roadTurnouts ?? []) {
          const bare: string[] = []
          const reach = Math.ceil(t.radius / data.cell), ci = Math.round((t.x + half) / data.cell), cj = Math.round((t.z + half) / data.cell)
          for (let j = cj - reach; j <= cj + reach; j++) for (let i = ci - reach; i <= ci + reach; i++) {
            const d = Math.hypot(i * data.cell - half - t.x, j * data.cell - half - t.z)
            if (d <= t.radius - 2 && !(data.roadDist[j * data.resolution + i] < ROAD_WIDTH / 2)) bare.push(`${d.toFixed(1)} m out`)
          }
          expect(bare, `${planet.id} seed ${seed} turnout at x ${Math.round(t.x)} z ${Math.round(t.z)}: ground not marked as road`).toEqual([])
        }
        if (!data.layout.massif) continue
        const where = `${planet.id} seed ${seed} summit`
        const summit = data.roadSummit
        expect(summit, `${where}: a built place or a classic top`).toBeTruthy()
        const sampler = new HeightSampler(data)
        if (summit!.where === 'classic') {
          // The classic top: the climb and its spur as the classic roads lay them. Not walled,
          // and not in a pit: a quarter of the horizon open from the end of the climb.
          expect(ends.filter(end => (end.kind === 'volcano' || end.kind === 'rim') && end.walled).map(at), `${where}: classic top`).toEqual([])
          const climb = data.roads.find(road => road.kind === 'volcano')
          expect(climb, `${where}: a classic top has its climb`).toBeTruthy()
          const top = climb!.points[climb!.points.length - 1]
          const open = readDisc((x, z) => sampler.heightAt(x, z), top.x, top.z, ROAD_FLAT_HALF, 0.85, top.y).view
          expect(open, `${where}: classic top, open horizon from the end of the climb`).toBeGreaterThanOrEqual(SUMMIT_VIEW)
          continue
        }
        // A place the planner built: laid within its own limits, level, with room and a view.
        expect(summit!.refused ?? null, where).toBeNull()
        expect(summit!.fill ?? 0, `${where}: fill under the place`).toBeLessThanOrEqual(BENCH_FILL)
        expect(summit!.face ?? 0, `${where}: cut face behind the place`).toBeLessThanOrEqual(BENCH_FACE)
        const held = summitHeld(data, (x, z) => sampler.heightAt(x, z))!
        expect(held.relief, `${where}: level`).toBeLessThanOrEqual(1)
        expect(held.radius, `${where}: room to turn`).toBeGreaterThanOrEqual(SUMMIT_RADIUS_LEAST)
        expect(held.view, `${where}: view`).toBeGreaterThanOrEqual(SUMMIT_VIEW)
      }
    })
  }

  it('the washes for the outer roads leave no wall where a world wraps', () => {
    // A wash was cut on one side of the line where the world wraps and not on the other, a cliff of
    // up to 328 m. The shape measures z from the volcano, so on that axis the line it can break at
    // lies inside the world, where a reading of the tile's edges does not look.
    for (const planet of PLANETS) for (const seed of [1, 7, 417]) {
      applyPlanet(planet.id, seed, { nameSeed: 0, fresh: true })
      const s = currentTerrainSettings(), { layout } = generateTerrain(seed, s, { passes: [] })
      const half = layout.half, line = layout.volcano.z + half
      let edge = 0, inside = 0
      for (let t = -half; t <= half; t += 8) {
        edge = Math.max(edge, Math.abs(shapeHeight(layout, s, -half, t) - shapeHeight(layout, s, half, t)))
        inside = Math.max(inside, Math.abs(shapeHeight(layout, s, t, line - 0.001) - shapeHeight(layout, s, t, line + 0.001)))
      }
      expect(edge, `${planet.id} seed ${seed}: step between the east and west edges`).toBeLessThan(0.5)
      expect(inside, `${planet.id} seed ${seed}: step along z ${Math.round(line)}`).toBeLessThan(0.5)
    }
  })

  it('archipelago: the summit turnaround is level once the crater lake is banked', () => {
    // Where the lake's bank was raised against the disc and tilted its outer cells (seed 17).
    applyPlanet('archipelago', 17, { nameSeed: 0, fresh: true })
    const data = generateTerrain(17, currentTerrainSettings())
    const sampler = new HeightSampler(data), bench = data.roadTurnouts?.find(t => t.bench)
    expect(bench, 'a built summit place').toBeTruthy()
    // Over a Buggy's wheelbase, both ends on the disc: no steeper than a road may be.
    const wheelbase = 2.6, { x, z, radius } = bench!
    let steepest = 0
    for (let i = -radius; i <= radius; i++) for (let j = -radius; j <= radius; j++) {
      if (Math.hypot(i, j) > radius) continue
      for (const [u, v] of [[i + wheelbase, j], [i, j + wheelbase]]) {
        if (Math.hypot(u, v) > radius) continue
        steepest = Math.max(steepest, Math.abs(sampler.heightAt(x + u, z + v) - sampler.heightAt(x + i, z + j)) / wheelbase)
      }
    }
    expect(Math.atan(steepest) * 180 / Math.PI, 'steepest slope on the disc, degrees').toBeLessThan(15)
  })
})
