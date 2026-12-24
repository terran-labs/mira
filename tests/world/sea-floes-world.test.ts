/**
 * Ice floes on the real Glacial worlds (#1019): the plan the game makes from the lead planner's water.
 *
 * Bugs these catch: a Glacial world with no floes at all (the first capture of this feature found
 * exactly that, on a lead plan with no basins); a slab adrift over the narwhals' water, so a
 * narwhal surfaces through ice; the floes' own copy of the narwhals' home drifting from the one the
 * animals use, which would put slabs over the real pod; a slab adrift across the line penguins swim
 * over a pool, so the birds pass through ice.
 */
import { afterEach, describe, expect, it } from 'vitest'
import { applyPlanet } from '../../src/world/planets'
import { seaLevel, snapSeaLevel } from '../../src/world/seaLevel'
import { currentTerrainSettings } from '../../src/world/terrain/settings'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { planLeads } from '../../src/world/terrain/seaLeads'
import { seaFloeBasinSize, seaFloeBasins, seaLeadCount, seaLeadGreatCount, seaLeadGreatLength, seaLeadGreatWidth, seaLeadLength, seaLeadPools, seaLeadRagged, seaLeadShelf, seaLeadWidth } from '../../shared/seaLeadParams'
import { iceWorldOf } from '../../src/world/creatures/iceFauna'
import { planNarwhals } from '../../src/world/creatures/iceFauna/narwhals'
import { planLeadCrossings } from '../../src/world/creatures/iceFauna/leadPenguins'
import { FLOE_POD_CLEAR, narwhalWater, planWorldFloes } from '../../src/world/terrain/floes/mount'
import { FLOE_CLEAR } from '../../src/world/terrain/floes/plan'
import { sharedTerrain } from './sharedTerrain'

const SEEDS = [373048, 1, 4242, 90210]

/** Metres from (px, pz) to the crossing's line: from (mx, mz), `r` each way along (nx, nz). */
const toCrossing = (cr: { mx: number; mz: number; nx: number; nz: number; r: number }, px: number, pz: number, size: number): number => {
  const wrap = (d: number): number => d - size * Math.round(d / size)
  const dx = wrap(px - cr.mx), dz = wrap(pz - cr.mz)
  const t = Math.min(cr.r, Math.max(-cr.r, dx * cr.nx + dz * cr.nz))
  return Math.hypot(dx - cr.nx * t, dz - cr.nz * t)
}

afterEach(() => { applyPlanet('volcanic', 1); snapSeaLevel() })

function glacial(seed: number) {
  applyPlanet('ice', seed)
  snapSeaLevel()
  const data = sharedTerrain(seed, currentTerrainSettings())
  const sea = seaLevel()
  const leads = planLeads(data, sea, { leads: seaLeadCount.value, pools: seaLeadPools.value, width: seaLeadWidth.value, length: seaLeadLength.value, shelf: seaLeadShelf.value,
    great: seaLeadGreatCount.value, greatLength: seaLeadGreatLength.value, greatWidth: seaLeadGreatWidth.value, basins: seaFloeBasins.value, basinSize: seaFloeBasinSize.value, ragged: seaLeadRagged.value })
  return { data, sea, leads }
}

describe('floes on the Glacial worlds', () => {
  for (const seed of SEEDS) it(`seed ${seed}: has floes, and none drifts over the narwhals' water`, () => {
    const { data, sea, leads } = glacial(seed)
    const water = narwhalWater(data, leads)
    // The same home the animals swim in.
    const world = iceWorldOf(data, new HeightSampler(data), sea, undefined, leads)
    const pod = planNarwhals(world, leads, data.cell)
    expect(water ? Array.from(water) : null).toEqual(pod ? Array.from(pod.line) : null)
    const plan = planWorldFloes(leads, seed, water)
    expect(plan.count).toBeGreaterThan(0)
    // Penguins swim across pools and narrow leads, spread 2.5 m either side of their line. A pool wide
    // enough to float a slab is wider than any they cross, so no slab should come near one.
    for (const cr of planLeadCrossings(world, leads)) for (let i = 0; i < plan.count; i++) {
      expect(toCrossing(cr, plan.homeX[i], plan.homeZ[i], data.size) - plan.radius[i] - plan.amp[i], `floe ${i} and a penguin crossing`).toBeGreaterThanOrEqual(5)
    }
    if (!pod) return
    const wrap = (d: number): number => d - data.size * Math.round(d / data.size)
    for (let i = 0; i < plan.count; i++) {
      let best = Infinity
      // The line is resampled every 2 m, so its points are within a metre of anywhere on it.
      for (let p = 0; p < pod.line.length; p += 2) best = Math.min(best, Math.hypot(wrap(pod.line[p] - plan.homeX[i]), wrap(pod.line[p + 1] - plan.homeZ[i])))
      // Rim, at the far end of its wander, to the pod's line.
      expect(best - plan.radius[i] - plan.amp[i], `floe ${i}`).toBeGreaterThanOrEqual(FLOE_CLEAR + FLOE_POD_CLEAR - 1.5)
    }
  })
})
