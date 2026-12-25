/**
 * Ice floes on the real Glacial worlds (#1019): the plan the game makes from the lead planner's water.
 *
 * Bugs these catch: a Glacial world with no floes at all (the first capture of this feature found
 * exactly that, on a lead plan with no basins); a slab adrift over the narwhals' water, so a
 * narwhal surfaces through ice; the floes' own copy of the narwhals' home drifting from the one the
 * animals use, which would put slabs over the real pod; a slab adrift across the line penguins swim
 * over a pool, so the birds pass through ice; a slab drifting through the trunk of a tree on the shore;
 * the slabs of the world behind the lobby left afloat in another one, and so over its land.
 */
import * as THREE from 'three/webgpu'
import { afterEach, describe, expect, it } from 'vitest'
import { applyPlanet } from '../../src/world/planets'
import { seaLevel, snapSeaLevel } from '../../src/world/seaLevel'
import { currentTerrainSettings } from '../../src/world/terrain/settings'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { LEAD_KIND, emptyLeadPlan, planLeads, type LeadPlan } from '../../src/world/terrain/seaLeads'
import { seaFloeBasinSize, seaFloeBasins, seaLeadCount, seaLeadGreatCount, seaLeadGreatLength, seaLeadGreatWidth, seaLeadLength, seaLeadPools, seaLeadRagged, seaLeadShelf, seaLeadWidth } from '../../shared/seaLeadParams'
import { canonicalSeed } from '../../shared/publicWorldIdentity'
import { seaFloesPerLead } from '../../shared/seaFloeParams'
import type { Game } from '../../src/core/Game'
import { drain } from '../../src/core/sliced'
import { iceWorldOf } from '../../src/world/creatures/iceFauna'
import { narwhalAt, planNarwhals, type NarwhalPod } from '../../src/world/creatures/iceFauna/narwhals'
import { CROSS_MAX_OPEN, planLeadCrossings } from '../../src/world/creatures/iceFauna/leadPenguins'
import type { IceWorld } from '../../src/world/creatures/iceFauna/plan'
import { newBody, newWhalePose } from '../../src/world/creatures/iceFauna/pose'
import { planGlacialFlora } from '../../src/world/terrain/glacialFlora/glacialPlacement'
import { glacialFootprint } from '../../src/world/terrain/glacialFlora/plantFootprints'
import { floeSites, floeStartSteps, mountFloes, narwhalWater, planWorldFloes } from '../../src/world/terrain/floes/mount'
import type { FloePlan } from '../../src/world/terrain/floes/plan'
import { sharedTerrain } from './sharedTerrain'

/** The public Glacial, where most players meet the slabs, and three others. */
const SEEDS = [canonicalSeed('ice'), 373048, 1, 4242]

/** Metres from (px, pz) to the crossing's line: from (mx, mz), `r` each way along (nx, nz). */
const toCrossing = (cr: { mx: number; mz: number; nx: number; nz: number; r: number }, px: number, pz: number, size: number): number => {
  const wrap = (d: number): number => d - size * Math.round(d / size)
  const dx = wrap(px - cr.mx), dz = wrap(pz - cr.mz)
  const t = Math.min(cr.r, Math.max(-cr.r, dx * cr.nx + dz * cr.nz))
  return Math.hypot(dx - cr.nx * t, dz - cr.nz * t)
}

afterEach(() => { applyPlanet('volcanic', 1); snapSeaLevel() })

function glacial(seed: number, tune?: () => void) {
  applyPlanet('ice', seed)
  tune?.()
  snapSeaLevel()
  const data = sharedTerrain(seed, currentTerrainSettings())
  const sea = seaLevel()
  const leads = planLeads(data, sea, { leads: seaLeadCount.value, pools: seaLeadPools.value, width: seaLeadWidth.value, length: seaLeadLength.value, shelf: seaLeadShelf.value,
    great: seaLeadGreatCount.value, greatLength: seaLeadGreatLength.value, greatWidth: seaLeadGreatWidth.value, basins: seaFloeBasins.value, basinSize: seaFloeBasinSize.value, ragged: seaLeadRagged.value })
  return { data, sea, leads }
}

/** Metres from the nearest slab's rim, at the far end of its wander, to (x, z); negative under the ice. */
const toSlab = (plan: FloePlan, x: number, z: number): number => {
  const wrap = (d: number): number => d - plan.size * Math.round(d / plan.size)
  let best = Infinity
  for (let i = 0; i < plan.count; i++) best = Math.min(best, Math.hypot(wrap(x - plan.homeX[i]), wrap(z - plan.homeZ[i])) - plan.radius[i] - plan.amp[i])
  return best
}

/** The nearest any narwhal's body or tusk comes to a slab in one whole round of the pod, metres. */
function nearestNarwhal(pod: NarwhalPod, leads: LeadPlan, world: IceWorld, cell: number, plan: FloePlan): number {
  const body = newBody(), pose = newWhalePose()
  let best = Infinity
  for (let m = 0; m < pod.members.length; m++) for (let t = 0; t < pod.period; t += 1) {
    narwhalAt(pod, m, leads, world, cell, t, body, pose)
    const tusk = 3.8 * pod.members[m].scale
    best = Math.min(best, toSlab(plan, body.x, body.z), toSlab(plan, body.x + Math.cos(body.yaw) * tusk, body.z - Math.sin(body.yaw) * tusk))
  }
  return best
}

describe('floes on the Glacial worlds', () => {
  for (const seed of SEEDS) it(`seed ${seed}: has floes, and none drifts over the water the penguins and narwhals swim in, or into a plant`, () => {
    const { data, sea, leads } = glacial(seed)
    const world = iceWorldOf(data, new HeightSampler(data), sea, undefined, leads)
    const plan = planWorldFloes(leads, seed, narwhalWater(data, leads))
    expect(plan.count).toBeGreaterThan(0)
    // Penguins swim across pools and narrow leads, spread 2.5 m either side of their line.
    for (const cr of planLeadCrossings(world, leads)) for (let i = 0; i < plan.count; i++) {
      expect(toCrossing(cr, plan.homeX[i], plan.homeZ[i], data.size) - plan.radius[i] - plan.amp[i], `floe ${i} and a penguin crossing`).toBeGreaterThanOrEqual(5)
    }
    const pod = planNarwhals(world, leads, data.cell)
    if (pod) expect(nearestNarwhal(pod, leads, world, data.cell, plan)).toBeGreaterThan(2)
    const plants = planGlacialFlora(new HeightSampler(data)).map(glacialFootprint)
    expect(plants.length).toBeGreaterThan(0)
    expect(Math.min(...plants.map(p => toSlab(plan, p.x, p.z) - p.trunkRadius)), 'metres from a trunk to the nearest slab').toBeGreaterThan(0)
  })

  // Wide enough for the pod and slabs in one crack. The bug: slabs kept off the pod's middle line only, and it swims to a shore to breathe.
  it('keeps slabs off the narwhals\' way to either shore of a crack as wide as the settings allow', () => {
    const wide: [{ value: number }, number][] = [[seaLeadGreatWidth, 120], [seaLeadRagged, 0], [seaLeadShelf, 6], [seaFloesPerLead, 8]]
    const was = wide.map(([p]) => p.value)
    try {
      const { data, sea, leads } = glacial(14, () => { for (const [p, v] of wide) p.value = v })
      const world = iceWorldOf(data, new HeightSampler(data), sea, undefined, leads)
      const plan = planWorldFloes(leads, 14, narwhalWater(data, leads)), pod = planNarwhals(world, leads, data.cell)!
      expect(pod.edge, 'this pod comes to a shore').not.toBeNull()
      // Something built or grown all along that shore, which the slabs' planner cannot see, sends the pod to the other one.
      const near = pod.edge!.line, wrap = (d: number): number => d - data.size * Math.round(d / data.size)
      const taken: IceWorld = { ...world, clear: (x, z) => { for (let i = 0; i < near.length; i += 2) if (Math.hypot(wrap(x - near[i]), wrap(z - near[i + 1])) < 45) return false; return true } }
      const other = planNarwhals(taken, leads, data.cell)!
      expect(other.edge && other.hand, 'and so does the other').toBe(-pod.hand)
      for (const one of [pod, other]) expect(nearestNarwhal(one, leads, world, data.cell, plan), `shore ${one.hand}`).toBeGreaterThan(2)
    } finally { wide.forEach(([p], i) => { p.value = was[i] }) }
  })

  it('takes the slabs planned behind the lobby into the game, and plans again for any other world', () => {
    const { data, leads } = glacial(1), other = glacial(4242)
    let now = { leads, seed: 1, data }
    const world = { leads: () => now.leads, seed: () => now.seed, data: () => now.data }
    applyPlanet('ice', 1)
    const start = drain(floeStartSteps(world))
    expect(start.plan.count).toBeGreaterThan(0)
    const game = { scene: new THREE.Scene(), camera: new THREE.PerspectiveCamera(), world: null, isPaused: false } as unknown as Game
    const { floes, dispose } = mountFloes(game, { ...world, riders: () => [] }, start)
    const homes = (plan: FloePlan): number[][] => [[...plan.homeX], [...plan.homeZ], [...plan.radius]]
    try {
      floes.view()
      expect(floes.currentPlan(), 'planned once').toBe(start.plan)
      expect(homes(start.plan)).toEqual(homes(planWorldFloes(leads, 1, narwhalWater(data, leads))))
      now = { leads: other.leads, seed: 4242, data: other.data }
      floes.view()
      expect(homes(floes.currentPlan())).toEqual(homes(planWorldFloes(other.leads, 4242, narwhalWater(other.data, other.leads))))
    } finally { dispose?.() }
  })

  it('floats no slab in a pool that penguins may swim across, whatever the shape of its edge', () => {
    const pool = (open: number): LeadPlan => ({ ...emptyLeadPlan(2048, 0, 6), shelf: 6, count: 1, caps: Float64Array.of(0, 0, 0, 0, open + 6), shapes: Int32Array.of(0, 1), kinds: Uint8Array.of(LEAD_KIND.pool) })
    expect(floeSites(pool(CROSS_MAX_OPEN / 2), 14, 3)).toEqual([])
    expect(floeSites(pool(CROSS_MAX_OPEN / 2 + 1), 14, 3)).toHaveLength(1)
  })
})
