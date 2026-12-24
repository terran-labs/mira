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
 * Not held here yet: the 'rim' spur off the summit landing, a walled end on every Alpine, Ice and
 * Badlands world, which the summit arrival of #1017 replaces. Take this exemption out with it.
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
          .filter(end => end.kind !== 'rim')
        const at = (end: (typeof ends)[number]) => `${planet.id} seed ${seed} road ${end.road} ${end.which} at x ${Math.round(end.x)} z ${Math.round(end.z)}`
        expect(ends.filter(end => end.walled).map(at)).toEqual([])
        expect(ends.filter(end => end.arrives && !end.joins && !end.destination).map(at)).toEqual([])
      }
    })
  }
})
