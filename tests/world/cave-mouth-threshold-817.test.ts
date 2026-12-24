/**
 * The cave mouth's shared field (#817): the signed distance to the threshold that the terrain's
 * ground and the cave's rock both blend by (caves/mouthBlend.ts).
 *
 * The bugs this would catch, each one a thing the owner saw at a Tropic mouth on 24 December 2026:
 *  - the field stepping across the threshold, which draws the change of material as a line;
 *  - the cave's floor reading as outside, which paints the meadow's colour over it;
 *  - the new negative distances leaking into sky access, which would darken open ground.
 */
import { afterEach, describe, expect, it } from 'vitest'
import { params } from '../../shared/params'
import { terrainCaves } from '../../shared/previewParams'
import '../../src/world/terrain/settings'
import '../../src/core/quality'
import { applyPlanet } from '../../src/world/planets'
import { currentTerrainSettings } from '../../src/world/terrain/settings'
import { generateTerrain } from '../../src/world/terrain/generate'
import { sealSeam } from '../../src/world/terrain/sampler'
import { centreline, floorAt, toWorld } from '../../src/world/terrain/caves/cavernShape'
import { buildAccessGrids } from '../../src/world/terrain/caves/skyAccess'
import { solvedRockAt } from '../../src/world/terrain/caves/springSolve'
import { THRESHOLD_OUTSIDE, gridDistanceAt, gridThresholdAt } from '../../src/world/terrain/caves/skyAccessParams'

afterEach(() => { applyPlanet('volcanic', 1, { nameSeed: 0 }); params.set(terrainCaves.def.id, terrainCaves.def.default) })

function world(planet: string, seed: number) {
  applyPlanet(planet, seed, { nameSeed: 1 })
  params.set(terrainCaves.def.id, 1)
  const data = generateTerrain(seed, currentTerrainSettings()); sealSeam(data)
  return data
}

describe('the signed distance to a cave threshold (#817)', () => {
  for (const [planet, seed] of [['archipelago', 1], ['alpine', 1], ['volcanic', 3]] as const) {
    it(`on ${planet} ${seed}: outside is negative, inside positive, and the floor crosses without a step`, () => {
      const data = world(planet, seed)
      const caverns = data.caverns ?? []
      if (caverns.length === 0) return
      const grids = buildAccessGrids(data)
      const w = { x: 0, z: 0 }
      caverns.forEach((c, k) => {
        const g = grids[k]
        // Every cell: within range, and never a negative passage distance for sky access.
        for (let i = 0; i < g.d.length; i++) {
          expect(Number.isFinite(g.d[i])).toBe(true)
          expect(g.d[i]).toBeGreaterThanOrEqual(-THRESHOLD_OUTSIDE)
        }
        // Along the floor from well outside the entry portal to well inside.
        // A spring cave (#819) has no centreline: it is walked from in front of its door to where its water
        // comes in, through air only: its valley and its passage bend, and a straight line goes through the hill.
        const cave = c.solved, long = cave ? Math.hypot(cave.feeder.x - cave.mouth.x, cave.feeder.z - cave.mouth.z) : 0
        const from = cave ? -THRESHOLD_OUTSIDE : c.portal - THRESHOLD_OUTSIDE - 6, to = cave ? long : Math.min(c.length - 1, c.portal + 20)
        let last = NaN, sawOutside = false, sawInside = false
        for (let s = from; s <= to; s += 0.25) {
          if (cave) {
            w.x = cave.mouth.x + (cave.feeder.x - cave.mouth.x) * s / long
            w.z = cave.mouth.z + (cave.feeder.z - cave.mouth.z) * s / long
          } else toWorld(c, s, centreline(c, s), w)
          const y = floorAt(c, s) + 0.5
          if (cave && solvedRockAt(cave, w.x, y, w.z) > 0) { last = NaN; continue }
          const t = gridThresholdAt(g, w.x, y, w.z)
          expect(t).toBeGreaterThanOrEqual(-THRESHOLD_OUTSIDE)
          // Sky access reads the same grid clamped at 0: open ground stays fully open.
          expect(gridDistanceAt(g, w.x, y, w.z)).toBeGreaterThanOrEqual(0)
          // A quarter metre along the floor never moves the field by more than a metre: no line to draw.
          if (Number.isFinite(last)) expect(Math.abs(t - last)).toBeLessThanOrEqual(1)
          last = t
          if (t < -1) sawOutside = true
          if (t > 1) sawInside = true
          // Under cover the field is the passage distance: the floor inside is never read as outside.
          if (gridDistanceAt(g, w.x, y, w.z) > 1.5) expect(t).toBeGreaterThan(0)
        }
        expect(sawOutside).toBe(true)
        expect(sawInside).toBe(true)
        // Far in front of the mouth and beyond the grid: fully outside.
        toWorld(c, c.portal - 60, 0, w)
        expect(gridThresholdAt(g, w.x, floorAt(c, -c.apron) + 1, w.z)).toBe(-THRESHOLD_OUTSIDE)
      })
    }, 120_000)
  }
})
