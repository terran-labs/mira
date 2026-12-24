/**
 * The fault this catches: a driver turning onto the monument road meets a wall (#1060).
 *
 * On four of twelve shipped Alpine seeds (the owner's 349433 among them) the monument's causeway
 * left the road network over a step of 29 to 77 degrees within its first 26 m: the approach's
 * grading kept the network road's own bank across its mouth. Two things must stay true on every
 * Alpine world:
 *
 *  - walked from its junction to the monument, on its centre line and on both wheel lines 6 m
 *    out, the approach has no 4 m step (one terrain cell) steeper than a wheeled vehicle takes;
 *  - grading the approach moves no cell of a network road's own flat.
 *
 * Twelve worlds, each built once and only as far as the monument pass, which lays and grades the
 * approach: building them whole took the file to 14 s (24 December 2026) against the ten second
 * rule. So this holds the junction as the monument pass leaves it. What the passes after it do to
 * that ground is not held here; tools/approach-junction-steps.ts reads the finished world and
 * names any later pass that moves the approach or a road's flat (its JUNCTION and LATER lines).
 * The limit is ROAD_STEP_MOST_DEG, held beside the grader.
 *
 * The rule itself is read by readJunction (tests/world/roadJunction.ts), the one place it is
 * written. This file holds it for the classic straight approach, which is what a world lays
 * with terrain.roadArrivals 0. It does NOT cover the routed monument road that roads that arrive
 * lay in its place: that road has its own grader (monumentRoad.ts) and is held to the same rule,
 * through the same reader, in monument-road-slot-1009.test.ts.
 */
import { describe, expect, it } from 'vitest'
import { applyPlanet } from '../../src/world/planets'
import { ROAD_STEP_MOST_DEG } from '../../src/world/terrain/architectureLayout'
import { defaultPasses, generateTerrain, type TerrainData } from '../../src/world/terrain/generate'
import { currentTerrainSettings } from '../../src/world/terrain/settings'
import { readJunction } from './roadJunction'

const SEEDS = [349433, 894493, 4, 7, 42, 1337, 2024, 31415, 65537, 123456, 271828, 777777]

describe('monument approach junction (#1060)', () => {
  for (const seed of SEEDS) {
    it(`alpine ${seed}: the monument road leaves the network without a wall`, () => {
      applyPlanet('alpine', seed, { nameSeed: 0, fresh: true })
      // The ground and the road distances as the monument pass found them.
      // (Cast, not annotated: both are set inside the pass, which the checker does not follow.)
      let before = null as Float32Array | null, beside = null as Float32Array | null
      const all = defaultPasses()
      const passes = all.slice(0, all.findIndex(pass => pass.name === 'monument') + 1).map(pass => ({
        name: pass.name,
        run(data: TerrainData) {
          if (pass.name === 'monument') { before = data.heights.slice(); beside = data.roadDist.slice() }
          pass.run(data)
        },
      }))
      // The classic approach: roads that arrive lay a different road (see the note above).
      const data = generateTerrain(seed, { ...currentTerrainSettings(), roadArrivals: 0 }, { passes })
      const join = data.monumentJoin
      expect(join, 'an Alpine world lays a monument approach').toBeDefined()
      expect(before && beside, 'the monument pass ran').toBeTruthy()
      const read = readJunction(data, data.roads[join!.road], before!, beside!)
      expect(read.step, `alpine seed ${seed}: steepest 4 m step on the monument road, ${read.where}`).toBeLessThanOrEqual(ROAD_STEP_MOST_DEG)
      expect(read.flatsMoved, `alpine seed ${seed}: cells of a network road's flat the monument pass moved`).toBe(0)
    })
  }
})
