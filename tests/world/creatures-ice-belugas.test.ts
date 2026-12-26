import { expect, it, afterEach } from 'vitest'
import { wrapDistance } from '../../shared/wrap'
import { iceWorldOf } from '../../src/world/creatures/iceFauna'
import { BELUGA_PERIOD, belugaAt, planBelugaSteps, planBelugas } from '../../src/world/creatures/iceFauna/belugas'
import { narwhalAt, planNarwhals } from '../../src/world/creatures/iceFauna/narwhals'
import { newBody, newWhalePose } from '../../src/world/creatures/iceFauna/pose'
import { applyPlanet } from '../../src/world/planets'
import { snapSeaLevel } from '../../src/world/seaLevel'
import { narwhalWater, planWorldFloes } from '../../src/world/terrain/floes/mount'
import { LeadKeeper } from '../../src/world/terrain/leadKeeper'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { iceTopAt, leadEdgeAt } from '../../src/world/terrain/seaLeads'
import { currentTerrainSettings } from '../../src/world/terrain/settings'
import { materializationPointOf } from '../../src/world/terrain/spawn'
import { sharedTerrain } from './sharedTerrain'

afterEach(() => { applyPlanet('volcanic', 1); snapSeaLevel() })

function replay(seed: number) {
  applyPlanet('ice', seed)
  snapSeaLevel()
  const data = sharedTerrain(seed, currentTerrainSettings()), sampler = new HeightSampler(data), keeper = new LeadKeeper()
  keeper.sync(data, 1, true)
  const { plan: leads, tops } = keeper, { size, sea } = leads
  const world = iceWorldOf(data, sampler, sea, undefined, leads)
  const pod = planNarwhals(world, leads, data.cell)
  const floes = planWorldFloes(leads, seed, narwhalWater(data, leads))
  const arrival = materializationPointOf(sampler)
  const args = [data, world, leads, pod, floes, arrival] as const
  const steps = planBelugaSteps(...args)
  let next = steps.next()
  while (!next.done) next = steps.next()
  const home = next.value
  if (!home) return null
  const late = planBelugas(...args)!
  expect(late).toEqual(home)
  const visitor = { id: 1, x: home.bankX, y: sea + 1, z: home.bankZ, hull: 2 }
  const b = [newBody(), newBody(), newBody()], p = b.map(() => newWhalePose())
  const car = { ...visitor, vx: 12 }
  const other = newBody(), q = newWhalePose()
  let shelf = Infinity, slab = Infinity, spacing = Infinity, horn = Infinity, hop = -Infinity, ring = 0
  for (let i = 0; i <= 4*BELUGA_PERIOD; i++) {
    const t = 1800000000 + i/4
    for (let m = 0; m < 3; m++) {
      const a = b[m]
      belugaAt(home, m, t, a, p[m], [visitor])
      belugaAt(late, m, t - (i === 1 ? 1000 : i*137 % 1001), other, q)
      belugaAt(late, m, t, other, q, [visitor])
      if (JSON.stringify([a,p[m]]) !== JSON.stringify([other,q])) throw Error('A late arrival saw another swim')
      belugaAt(home, m, t, other, q, [visitor], [{ ...visitor, x: a.x, z: a.z }])
      if (other.y + 2.5 >= sea) throw Error('Surfaced under a hull')
      const r = m === 2 ? 1.67 : 2.5
      for (let j = 0; j < m; j++) spacing = Math.min(spacing, wrapDistance(a.x, a.z, b[j].x, b[j].z, size) - r - 2.5)
      const bed = Math.max(iceTopAt(data, tops!, a.x, a.z), sampler.heightAt(a.x, a.z))
      shelf = Math.min(shelf, a.y - bed - r, -leadEdgeAt(leads, a.x, a.z) - r)
      for (let k = 0; k < floes.count; k++) slab = Math.min(slab,
        wrapDistance(a.x, a.z, floes.homeX[k], floes.homeZ[k], size) - floes.radius[k] - floes.amp[k] - r)
      if (!m) {
        hop = Math.max(hop, a.y + 1.29*Math.sin(a.pitch) - sea)
        if (a.act === 'spyhop') {
          belugaAt(home, 0, t, other, q, [car])
          if (!(other.y < a.y && wrapDistance(other.x, other.z, car.x, car.z, size) > wrapDistance(a.x, a.z, car.x, car.z, size)))
            throw Error('A noisy driver did not get a quieter, more distant look')
        }
        if (a.y < sea - 1) ring = Math.max(ring, p[0].purse)
      }
    }
  }
  // Cover the other pod's entire round as well, against the whole disc
  // the family uses, so a different relative clock cannot hide a crossing.
  if (pod) for (let t = 0; t < pod.period; t += .5) for (let m = 0; m < pod.members.length; m++) {
    narwhalAt(pod, m, leads, world, data.cell, t, other, q)
    horn = Math.min(horn, wrapDistance(other.x, other.z, home.x, home.z, size) - 20 - 4)
  }
  return { home, shelf, slab, spacing, horn, hop, ring }
}

it('keeps the calf, the bank and the other pod clear through the round, even for late arrivals', () => {
  for (const seed of [526290, 731459]) {
    const result = replay(seed)
    expect(result, 'a family on the open public ice').toBeTruthy()
    const { shelf, slab, spacing, horn, hop, ring } = result!
    expect(Math.min(shelf, slab, spacing, horn)).toBeGreaterThan(0)
    expect(hop).toBeGreaterThan(0)
    expect(ring).toBeGreaterThan(0)
  }
})
