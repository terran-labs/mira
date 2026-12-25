/**
 * The bug this catches (#892, #1012, #1087): the frozen sea has holes in it now, and somebody has been put over one. A polar
 * bear stands on open water, the Yeti camp or a plant hangs over a crack, or a visit starts with its vehicle in the sea.
 */
import { afterEach, expect, it } from 'vitest'
import { wrapDelta } from '../../shared/wrap'
import { leadsMoveBears } from '../../src/world/creatures/glacialFauna/habitat'
import { planResidents } from '../../src/world/creatures/glacialFauna/residents'
import { meetFind, planWay, planWhereabouts, type MeetGround } from '../../src/world/creatures/meet'
import { applyPlanet } from '../../src/world/planets'
import { seaLevel, snapSeaLevel } from '../../src/world/seaLevel'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { currentTerrainSettings } from '../../src/world/terrain/settings'
import { emptyLeadPlan, iceTopAt, leadEdgeAt, leadPlanOf, LEAD_WATER_EPS, nearestLead, RAGGED_AMP } from '../../src/world/terrain/seaLeads'
import { LeadKeeper } from '../../src/world/terrain/leadKeeper'
import { planGlacialFlora } from '../../src/world/terrain/glacialFlora/glacialPlacement'
import { glacialFootprint } from '../../src/world/terrain/glacialFlora/plantFootprints'
import { arrivalPlacesOf, materializationPointOf, spawnPointAt } from '../../src/world/terrain/spawn'
import { sharedTerrain } from './sharedTerrain'

afterEach(() => { applyPlanet('volcanic', 1); snapSeaLevel() })

function world(seed: number) {
  applyPlanet('ice', seed)
  snapSeaLevel()
  const data = sharedTerrain(seed, currentTerrainSettings()), sampler = new HeightSampler(data), keeper = new LeadKeeper()
  keeper.sync(data, 1, true)
  const { plan: leads, tops } = keeper, sea = seaLevel()
  // What a vehicle meets, as ProceduralTerrain answers it: the land, the ice, or the bed under a lead.
  const top = (x: number, z: number) => {
    const h = tops ? iceTopAt(data, tops, x, z) : sea
    return h < sea - LEAD_WATER_EPS ? h : sea
  }
  const heightAt = (x: number, z: number) => Math.max(sampler.heightAt(x, z), top(x, z)), up = { x: 0, y: 1, z: 0 }
  const ground: MeetGround = {
    heightAt, size: data.size, lavaAt: () => false,
    liquidHeightAt: (x, z) => heightAt(x, z) < sea - LEAD_WATER_EPS ? sea : -Infinity,
    upAt: (x, z) => { sampler.normalAt(x, z, up); return sampler.heightAt(x, z) > sea ? up.y : 1 },
  }
  return { data, sampler, leads, ground, plants: planGlacialFlora(sampler).map(glacialFootprint) }
}

it('puts no camp, bear, plant or start of a visit over a crack or a pool, on forty frozen seas', () => {
  let bears = 0, camps = 0, starts = 0, cracked = 0
  for (let seed = 1; seed <= 40; seed++) {
    const { data, sampler, leads, ground, plants } = world(seed)
    if (leads.count) cracked++
    const plans = planResidents(data, sampler, 1, undefined, undefined, plants, leads)
    const dry = (what: string, x: number, z: number, room: number) => {
      // Whatever the ragged edge does there.
      const near = nearestLead(leads, x, z, room + RAGGED_AMP * leads.ragged, { x: 0, z: 0, hx: 1, hz: 0, edge: 0, open: 0 })
      if (near) expect.fail(`seed ${seed}: ${what} at ${x.toFixed(1)}, ${z.toFixed(1)} is ${near.edge.toFixed(1)} m from a crack, wants ${room.toFixed(1)}`)
    }
    if (plans.gathering) {
      const { hearth, parking, seats } = plans.gathering
      camps++
      dry('the camp', hearth.x, hearth.z, 9.5)
      dry('the camp\'s parking place', parking.x, parking.z, 3.3)
      for (const seat of seats) dry('a seat at the fire', seat.x, seat.z, 1)
    }
    for (const plant of plants) dry('a plant', plant.x, plant.z, plant.reach)
    for (const [g, group] of plans.bearPlan.groups.entries()) {
      if (!group.members.length) continue
      bears++
      for (const { x, z } of group.stops) dry('a bear stop', x, z, 1)
      for (const { spec, legs } of group.members) for (const { path } of legs) for (let i = 0; i < path.n; i++) {
        dry('a bear\'s walk', path.x[i], path.z[i], spec.species.radius * spec.scale)
      }
      const hole = plans.holes[g]
      if (hole) dry('a fishing hole', hole.x, hole.z, 1)
      for (const t of [0, .35, .7]) {
        const at = planWhereabouts(plans.bearPlan, g, 0, t * group.cycle, ground.heightAt)!
        const spot = meetFind(at, ground, undefined, undefined, { home: at.x, way: planWay(plans.bearPlan, g, t * group.cycle, ground.heightAt) })
        if (!spot) continue
        starts++
        // Nose, tail and both flanks.
        for (const [dx, dz] of [[0, 0], [2.6, 0], [-2.6, 0], [0, 2.6], [0, -2.6]]) {
          expect(ground.liquidHeightAt(spot.x + dx, spot.z + dz), `seed ${seed}: a visit starts at ${spot.x.toFixed(1)}, ${spot.z.toFixed(1)} in the water`).toBeLessThan(ground.heightAt(spot.x + dx, spot.z + dz) + .15)
        }
      }
    }
    const pad = materializationPointOf(sampler)
    for (const p of [pad, ...arrivalPlacesOf(sampler) ?? [], ...[0, 1, 2, 3, 4, 5, 6, 7].map(i => spawnPointAt(sampler, i))]) dry('an arrival', p.x, p.z, 4)
  }
  console.info('open water homes', { cracked, camps, bears, starts })
  expect(cracked, 'most of these seas have open water').toBeGreaterThan(30)
  expect(Math.min(camps, bears, starts), 'somebody lives there to be checked').toBeGreaterThan(20)
}, 240_000)

it('walks the bears round a crack that opens on their way, the same for whoever comes later', () => {
  const { data, sampler, plants } = world(1), solid = emptyLeadPlan(data.size, seaLevel(), 10)
  const before = planResidents(data, sampler, 1, undefined, undefined, plants, solid), hole = before.holes.find(Boolean)!
  expect(hole, 'a bear fishes on the sea ice').toBeDefined()
  // Open the ice exactly where they fish.
  const opened = leadPlanOf([hole.x, hole.z, hole.x, hole.z, 6], 10, data.size, seaLevel())
  expect(leadsMoveBears(before.shores, solid, opened)).toBe(true)
  expect(leadsMoveBears(before.shores, opened, leadPlanOf([hole.x, hole.z, hole.x, hole.z, 6], 10, data.size, seaLevel()))).toBe(false)
  const after = planResidents(data, sampler, 1, undefined, undefined, plants, opened)
  let walked = 0
  for (const group of after.bearPlan.groups) for (const { spec, legs } of group.members) for (const { path } of legs) {
    for (let i = 0; i < path.n; i++, walked++) expect(leadEdgeAt(opened, path.x[i], path.z[i])).toBeGreaterThan(spec.species.radius * spec.scale)
  }
  expect(walked, 'the bears still walk').toBeGreaterThan(0)
  // The camp is on land and does not move for it.
  expect(after.gathering).toEqual(before.gathering)
  // A crack no bear could reach makes nobody plan again.
  const far = { x: hole.x + data.size / 2, z: hole.z + data.size / 2 }
  if (before.shores.every(s => Math.hypot(wrapDelta(s.x, far.x, data.size), wrapDelta(s.z, far.z, data.size)) > 120)) {
    expect(leadsMoveBears(before.shores, solid, leadPlanOf([far.x, far.z, far.x, far.z, 6], 10, data.size, seaLevel()))).toBe(false)
  }
})
