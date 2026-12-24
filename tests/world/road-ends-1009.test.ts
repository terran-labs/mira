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
 * The summit road is held to what makes a summit a place (the spur off the landing used to run
 * 120 m along a ledge and stop at a wall). A mountain top is a terminal bench, so the reach that
 * judges other ends does not apply; what does is that the place was laid and not refused, is
 * level, has room for the longest wheeled vehicle to turn, and has the ground falling away over
 * an unbroken quarter of the horizon. Read from the finished world, so a later pass that buries
 * or tilts it fails here too. A summit place is a named place to the classifier and would pass
 * the two rules above by existing, which is why it has its own.
 */
import { describe, expect, it } from 'vitest'
import { params } from '../../shared/params'
import { applyPlanet, PLANETS } from '../../src/world/planets'
import { generateTerrain } from '../../src/world/terrain/generate'
import { SUMMIT_RADIUS_LEAST, SUMMIT_VIEW, summitHeld } from '../../src/world/terrain/roadArrivals'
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
        const data = generateTerrain(seed, { ...currentTerrainSettings(), roadArrivals: 1 })
        const level = params.get('world.lavaAltitude')?.value
        const ends = roadEnds(data, typeof level === 'number' ? level : null)
        const at = (end: (typeof ends)[number]) => `${planet.id} seed ${seed} road ${end.road} ${end.which} at x ${Math.round(end.x)} z ${Math.round(end.z)}`
        expect(ends.filter(end => end.walled).map(at)).toEqual([])
        expect(ends.filter(end => end.arrives && !end.joins && !end.destination).map(at)).toEqual([])
        if (!data.layout.massif) continue
        const where = `${planet.id} seed ${seed} summit`
        expect(data.roadSummit?.refused ?? (data.roadSummit ? null : 'no summit place'), where).toBeNull()
        const sampler = new HeightSampler(data)
        const held = summitHeld(data, (x, z) => sampler.heightAt(x, z))!
        expect(held.relief, `${where}: level`).toBeLessThanOrEqual(1)
        expect(held.radius, `${where}: room to turn`).toBeGreaterThanOrEqual(SUMMIT_RADIUS_LEAST)
        expect(held.view, `${where}: view`).toBeGreaterThanOrEqual(SUMMIT_VIEW)
      }
    })
  }
})
