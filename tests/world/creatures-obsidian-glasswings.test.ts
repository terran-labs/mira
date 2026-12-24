/**
 * Issue 863, the Glasswings. What a player would see as a bug: a glider flying through the
 * glass or the lava, one that is somewhere else for another player, or one roosting in mid air.
 */
import { describe, expect, it } from 'vitest'
import { settingsForRecipe } from '../../src/world/planetMap'
import { PLANETS } from '../../src/world/planetRecipes'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { lavaSurfaceAt } from '../../src/world/terrain/lava'
import { MODE_PERCH, requiredClearance } from '../../src/world/creatures/flight/plan'
import { flightPose, newFlightPose } from '../../src/world/creatures/flight/pose'
import {
  GLASSWING_CAST, GLASSWING_CLEARANCE, glasswingPoseFrom, newGlasswingPose, planGlasswings, roostAt, surveyGlass, type Roost,
} from '../../src/world/creatures/obsidianFauna/glasswings'
import { emberWorld, emberlingHome } from '../../src/world/creatures/obsidianFauna/species'
import { sharedTerrain } from './sharedTerrain'

const SEEDS = [373048, 1, 4242, 90210]
const obsidian = PLANETS.find(recipe => recipe.id === 'obsidian')!

describe.each(SEEDS)('the Glasswings on the old Obsidian look, seed %i', seed => {
  const terrain = sharedTerrain(seed, settingsForRecipe(obsidian)), sampler = new HeightSampler(terrain)
  const ground = (x: number, z: number) => sampler.heightAt(x, z)
  const water = (x: number, z: number) => Math.max(0, lavaSurfaceAt(terrain.lava, x, z, -Infinity))
  const surface = (x: number, z: number) => Math.max(ground(x, z), water(x, z))
  const pad = terrain.layout.spawns[0]
  const home = emberlingHome(seed, pad, emberWorld(seed, ground, water, 0)) ?? pad
  const world = () => ({ seed, ground, water, canopy: GLASSWING_CLEARANCE })
  const plan = planGlasswings(world(), home), again = planGlasswings(world(), home)

  it('gives every Glasswing a circuit that closes', () => {
    expect(plan.paths.length).toBe(GLASSWING_CAST.length)
    for (const path of plan.paths) {
      expect(path.period, 'period').toBeGreaterThan(60)
      expect(Number.isFinite(path.period)).toBe(true)
    }
  })

  it('finds its warm air over lava and its roosts on dry glass', () => {
    const air = surveyGlass(world(), home)
    for (const t of air.thermals) if (water(t.x, t.z) <= ground(t.x, t.z)) throw Error(`A thermal stands over glass at ${t.x.toFixed(0)}, ${t.z.toFixed(0)}, seed ${seed}`)
    for (const p of air.perches) if (water(p.x, p.z) > ground(p.x, p.z) - 1) throw Error(`A roost is in or at the lava at ${p.x.toFixed(0)}, ${p.z.toFixed(0)}, seed ${seed}`)
  })

  it('flies clear of glass and lava, the same for two clients, and roosts on the ground', () => {
    const a = newFlightPose(), b = newFlightPose(), look = newGlasswingPose()
    const roost: Roost = { x: 0, y: 0, z: 0, outX: 1, outZ: 0, steep: 0, hang: 0 }
    for (const [i, path] of plan.paths.entries()) {
      const other = again.paths[i]
      for (let t = 0; t < path.period; t += .25) {
        const label = `Glasswing ${i}, seed ${seed}, t ${t.toFixed(2)}`
        flightPose(path, t - path.phase, a); flightPose(other, t - other.phase, b)
        if (!Number.isFinite(a.x + a.y + a.z + a.yaw + a.pitch + a.roll + a.speed)) throw Error(`Non-finite flight, ${label}`)
        if (a.x !== b.x || a.y !== b.y || a.z !== b.z || a.yaw !== b.yaw) throw Error(`Two clients disagree, ${label}`)
        const above = a.y - surface(a.x, a.z)
        if (above < -.05) throw Error(`Inside the world by ${(-above).toFixed(2)} m, ${label}`)
        // Away from its roosts it keeps real air under it.
        const need = requiredClearance(plan.canopy, path.perches, a.x, a.z)
        if (need > 6 && above < need * .5) throw Error(`Only ${above.toFixed(1)} m of air where ${need.toFixed(1)} is asked, ${label}`)
        glasswingPoseFrom(a, path, t - path.phase, GLASSWING_CAST[i].beat, .37, .5, look)
        for (const value of Object.values(look)) if (!Number.isFinite(value)) throw Error(`Non-finite look, ${label}`)
      }
      // Wherever it sits, its grip is on solid, dry glass within a wingspan of the perch.
      for (const knot of path.knots) {
        if (knot.mode !== MODE_PERCH || !knot.still) continue
        roostAt(ground, knot.x, knot.z, roost)
        expect(Number.isFinite(roost.x + roost.y + roost.z + roost.outX + roost.outZ + roost.steep + roost.hang)).toBe(true)
        expect(Math.hypot(roost.x - knot.x, roost.z - knot.z), 'roost near its perch').toBeLessThan(2.6)
        expect(roost.y, 'roost on the ground').toBeCloseTo(ground(roost.x, roost.z), 6)
        expect(roost.hang).toBeGreaterThanOrEqual(0)
        expect(roost.hang).toBeLessThanOrEqual(1)
        expect(roost.y - water(roost.x, roost.z), 'roost above the lava').toBeGreaterThan(.5)
      }
    }
  })
})
