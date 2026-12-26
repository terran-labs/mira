import { expect, it, afterEach } from 'vitest'
import type { Game } from '../../src/core/Game'
import { creatureFinds } from '../../src/world/guide/worldIndex'
import { setDayClock } from '../../src/world/sky/dayCycle'
import { setSeaLeads } from '../../src/world/terrain/seaIce'
import { forEachWildlifeMark } from '../../src/world/wildlifeMarks'
import { forEachWildlife } from '../../src/world/wildlifeRegistry'
import { Group, Object3D, PerspectiveCamera, Scene } from 'three/webgpu'
import { AcrossSurface, trackedAcrossWater } from '../../src/world/water/acrossSurface'
import { WATER_RENDER_ORDER } from '../../src/world/terrain/volcanics'
import { BelugaRings } from '../../src/world/creatures/iceFauna/belugaRings'
import { wrapDistance } from '../../shared/wrap'
import { seaFloesPerBasin } from '../../shared/seaFloeParams'
import { createIceFauna, iceWorldOf } from '../../src/world/creatures/iceFauna'
import { BELUGA_PERIOD, RING_TIMES, belugaAt, planBelugaSteps, planBelugas } from '../../src/world/creatures/iceFauna/belugas'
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
  // A driver saw only a throat when the spyhop was far out in the lead.
  // She must stand before lowering her face and straighten before she dips.
  for (const s of [1.8, 3.1, 3.6, 5, 6.6]) {
    belugaAt(home, 0, s - home.offset, b[0], p[0], [visitor])
    const gap = wrapDistance(home.bankX, home.bankZ, b[0].x, b[0].z, size)
    expect(gap).toBeLessThanOrEqual(24.001)
    expect(b[0].pitch).toBeGreaterThan(Math.PI/3)
    const nose = b[0].pitch - p[0].headPitch
    if (s < 2 || s > 6) expect(nose).toBeGreaterThan(Math.PI/3)
    else {
      expect(nose).toBeGreaterThan(0)
      expect(nose).toBeLessThan(Math.PI/6)
    }
  }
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
    horn = Math.min(horn, wrapDistance(other.x, other.z, home.x, home.z, size) - 20 - 4,\n        wrapDistance(other.x, other.z, home.x + home.nx*(17 + home.advance), home.z + home.nz*(17 + home.advance), size) - 7)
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

it('keeps the rings under the lead, behind the surface from the bank and in front when diving', () => {
  const sort = new AcrossSurface(), group = new Group(), nose = new Object3D()
  const rings = new BelugaRings(group, true)
  const home = { advance: 0, size: 2048, x: 0, z: 0, nx: 1, nz: 0, bankX: 50, bankZ: 0, sea: 0, offset: 0 }
  nose.position.set(18.8, -1.87, 0)
  try {
    rings.draw(home, RING_TIMES[1] + .5, nose, 17, 0, 0, 1)
    for (const mesh of rings.meshes) {
      expect(mesh.visible).toBe(true)
      expect(trackedAcrossWater().get(mesh)).toBe('below')
      for (const below of [false, true]) {
        sort.begin(below, () => 0)
        sort.treeFixed(mesh, mesh.position.y, 0)
        expect(mesh.renderOrder > WATER_RENDER_ORDER).toBe(below)
      }
    }
    let top = -Infinity
    for (let s = 0; s < BELUGA_PERIOD; s += .1) {
      rings.draw(home, s, nose, 17, 0, 0, 1)
      for (const mesh of rings.meshes) if (mesh.visible) top = Math.max(top, mesh.position.y + 1.15*mesh.scale.x)
    }
    expect(top).toBeLessThan(0)
  } finally { rings.dispose() }
  for (const mesh of rings.meshes) expect(trackedAcrossWater().has(mesh)).toBe(false)
})

it('points the map and Search at the same beluga beyond the horizon and clears both with the lead', () => {
  const seed = 526290
  applyPlanet('ice', seed)
  snapSeaLevel()
  const data = sharedTerrain(seed, currentTerrainSettings()), sampler = new HeightSampler(data), keeper = new LeadKeeper()
  keeper.sync(data, 1, true)
  const leads = keeper.plan, camera = new PerspectiveCamera()
  camera.position.y = 10000
  const game = { scene: new Scene(), camera } as unknown as Game
  const marks = () => {
    const found: { x: number; z: number }[] = []
    forEachWildlifeMark(m => { if (m.kind === 'beluga') found.push({ x: m.x, z: m.z }) })
    return found
  }
  const results = () => creatureFinds([forEachWildlife], camera.position, data.size).filter(e => e.name === 'Beluga')
  let clock = 1800000000
  setDayClock(() => clock)
  setSeaLeads(true, (x,z) => leadEdgeAt(leads,x,z), null, leads)
  const fauna = createIceFauna({ data, game, sampler })
  const count = seaFloesPerBasin.value
  try {
    // A link can ask before the slab meshes exist. It must get the same
    // bank as a driver already there, even when the host changes the ice.
    const world = iceWorldOf(data, sampler, leads.sea, undefined, leads)
    const pod = planNarwhals(world, leads, data.cell)
    const reserve = narwhalWater(data, leads)
    for (const n of [count, 0, count]) {
      seaFloesPerBasin.value = n
      const floes = planWorldFloes(leads, seed, reserve)
      expect(fauna.belugaHome()).toEqual(planBelugas(data, world, leads, pod, floes))
    }
    for (const d of [0, 25, 55]) {
      clock = 1800000000 + d
      fauna.update(d)
      const at = fauna.whereabouts('beluga', clock)!
      expect(marks()).toEqual([{ x: at.x, z: at.z }])
      const found = results()
      expect(found).toHaveLength(1)
      expect(found[0]).toMatchObject({ x: at.x, z: at.z })
      expect(found[0].words).toContain('white whale')
    }
    setSeaLeads(false, () => Infinity, null)
    expect(marks()).toHaveLength(0)
    expect(results()).toHaveLength(0)
    expect(fauna.whereabouts('beluga', clock)).toBeUndefined()
  } finally {
    seaFloesPerBasin.value = count
    fauna.dispose()
    setSeaLeads(false, () => Infinity, null)
    setDayClock(() => Date.now()/1000)
  }
})
