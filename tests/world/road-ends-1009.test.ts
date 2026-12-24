/**
 * No road ends at a wall (#1009). The owner, 24 December 2026: "roads that lead into dead-end box
 * canyons on several worlds". The bug this catches: a planner that picks a road's end before it
 * reads the ground there, which cut the seven outer roads into trenches that stopped dead.
 *
 * Held on every planet kind, with the roads that arrive (terrain.roadArrivals 1):
 *  - no planner road ends in a pocket walled by ground no wheeled vehicle climbs, and
 *  - every outer road's far end joins a road or stands at a place.
 * The classifier and its definitions are in src/world/terrain/roadEnds.ts.
 *
 * That covers the run-in and landing strips of jump ramps and overlooks too: a ramp is not placed
 * where its strip's open end would be shut in (architectureLayout.ts).
 *
 * The summit road is held harder. Its end is a turnout (roadArrivals.ts, summitTurnout), and a
 * turnout is a named place, so it would pass the two rules above by existing. Here it must have
 * been laid, not refused, and the ground at it must not be shut in: the same reach, at the same
 * 30 degrees, that calls any other end walled.
 */
import { describe, expect, it } from 'vitest'
import { params } from '../../shared/params'
import { applyPlanet, PLANETS } from '../../src/world/planets'
import { generateTerrain } from '../../src/world/terrain/generate'
import { roadEnds } from '../../src/world/terrain/roadEnds'
import { currentTerrainSettings } from '../../src/world/terrain/settings'

// One seed a kind (the world the owner reported) keeps the file under ten seconds; the census
// tool covers twelve.
const SEEDS = [349433]

describe('road ends (#1009)', () => {
  for (const planet of PLANETS) {
    it(`${planet.id}: no road ends at a wall`, () => {
      for (const seed of SEEDS) {
        applyPlanet(planet.id, seed, { nameSeed: 0, fresh: true })
        const data = generateTerrain(seed, { ...currentTerrainSettings(), roadArrivals: 1 })
        const level = params.get('world.lavaAltitude')?.value
        const ends = roadEnds(data, typeof level === 'number' ? level : null)
        const at = (end: (typeof ends)[number]) => `${planet.id} seed ${seed} road ${end.road} ${end.which} at x ${Math.round(end.x)} z ${Math.round(end.z)}`
        expect(ends.filter(end => end.walled).map(at)).toEqual([])
        expect(ends.filter(end => end.arrives && !end.joins && !end.destination).map(at)).toEqual([])
        if (!data.layout.massif) continue
        expect(data.roadSummit?.refused ?? (data.roadSummit ? null : 'no summit turnout'), `${planet.id} seed ${seed} summit turnout`).toBeNull()
        const spur = data.roads.findIndex(road => road.kind === 'rim')
        expect(ends.filter(end => end.road === spur && end.which === 'end' && end.shut).map(at)).toEqual([])
      }
    })
  }
})
