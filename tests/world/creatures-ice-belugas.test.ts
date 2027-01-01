import { expect, it, afterEach } from 'vitest'
import type { Game } from '../../src/core/Game'
import { creatureFinds } from '../../src/world/guide/worldIndex'
import { setDayClock } from '../../src/world/sky/dayCycle'
import { setSeaLeads } from '../../src/world/terrain/seaIce'
import { forEachWildlifeMark } from '../../src/world/wildlifeMarks'
import { forEachWildlife } from '../../src/world/wildlifeRegistry'
import { Group, Object3D, PerspectiveCamera, Scene, SkinnedMesh, Vector3 } from 'three/webgpu'
import { AcrossSurface, trackedAcrossWater } from '../../src/world/water/acrossSurface'
import { WATER_RENDER_ORDER } from '../../src/world/terrain/volcanics'
import { buildBeluga } from '../../src/world/creatures/iceFauna/models/beluga'
import { FaunaBatch } from '../../src/world/creatures/worldFauna/batch'
import { materials, randomStream } from '../../src/world/creatures/worldFauna/sculpt'
import { BelugaRings } from '../../src/world/creatures/iceFauna/belugaRings'
import { wrapDelta, wrapDistance } from '../../shared/wrap'
import { seaFloesPerBasin } from '../../shared/seaFloeParams'
import { createIceFauna, iceWorldOf } from '../../src/world/creatures/iceFauna'
import { BELUGA_CALF, BELUGA_PERIOD, BELUGA_RADIUS, RING_TIMES, belugaAt, planBelugaSteps, planBelugas } from '../../src/world/creatures/iceFauna/belugas'
import { narwhalAt, planNarwhals } from '../../src/world/creatures/iceFauna/narwhals'
import { newBody, newWhalePose } from '../../src/world/creatures/iceFauna/pose'
import { applyPlanet } from '../../src/world/planets'
import { snapSeaLevel } from '../../src/world/seaLevel'
import { narwhalWater, planWorldFloes } from '../../src/world/terrain/floes/mount'
import { LeadKeeper } from '../../src/world/terrain/leadKeeper'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { iceTopAt, leadEdgeAt, shelfSampler } from '../../src/world/terrain/seaLeads'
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
  const top = shelfSampler(data, leads)
  let shelf = Infinity, slab = Infinity, spacing = Infinity, horn = Infinity, hop = -Infinity, ring = 0
  // A driver can arrive at any point in the round. Count only a raised
  // head or a breathing back inside the portrait ride camera's view.
  const halfWidth = Math.tan(35*Math.PI/180)*390/844
  let lastSign = 0, lastLook = 0
  for (let i = 0; i <= 8*BELUGA_PERIOD; i++) {
    const t = 1800000000 + i/4
    for (let m = 0; m < 3; m++) {
      const a = b[m]
      belugaAt(home, m, t, a, p[m], [visitor])
      const dx = wrapDelta(a.x, visitor.x, size), dz = wrapDelta(a.z, visitor.z, size)
      const ahead = dx*home.nx + dz*home.nz
      if (Math.abs(dx*home.nz - dz*home.nx) < ahead*halfWidth) {
        const scale = m === 2 ? BELUGA_CALF : 1
        const vent = a.y + scale*(1.12*Math.sin(a.pitch) + .328*Math.cos(a.pitch))
        if (vent > sea && a.act === 'breathe') lastSign = i
        if (a.act === 'spyhop' && a.y + 1.29*Math.sin(a.pitch) > sea) {
          lastSign = i
          if (a.pitch - p[m].headPitch < Math.PI/7 && !p[m].blink) lastLook = i
        }
      }
      belugaAt(late, m, t - (i === 1 ? 1000 : i*137 % 1001), other, q)
      belugaAt(late, m, t, other, q, [visitor])
      if (JSON.stringify([a,p[m]]) !== JSON.stringify([other,q])) throw Error('A late arrival saw another swim')
      belugaAt(home, m, t, other, q, [visitor], [{ ...visitor, x: a.x, z: a.z }])
      if (other.y + 2.5 >= sea) throw Error('Surfaced under a hull')
      const r = m === 2 ? 1.67 : 2.5
      for (let j = 0; j < m; j++) spacing = Math.min(spacing, wrapDistance(a.x, a.z, b[j].x, b[j].z, size) - r - 2.5)
      const ice = iceTopAt(data, tops!, a.x, a.z)
      if (top(a.x, a.z) !== ice) throw Error('The planner disagrees with the shelf collider')
      // On the slope her flukes trail out in deeper water. Test the
      // actual posed skin there below, and the whole sphere on the swim.
      const bed = Math.max(ice, sampler.heightAt(a.x, a.z))
      if (m || !p[m].shelfRise) shelf = Math.min(shelf, a.y - bed - r)
      shelf = Math.min(shelf, -leadEdgeAt(leads, a.x, a.z) - r)
      for (let k = 0; k < floes.count; k++) slab = Math.min(slab,
        wrapDistance(a.x, a.z, floes.homeX[k], floes.homeZ[k], size) - floes.radius[k] - floes.amp[k] - r)
      if (!m) {
        hop = Math.max(hop, a.y + 1.29*Math.sin(a.pitch) - sea)
        if (a.act === 'spyhop') {
          belugaAt(home, 0, t, other, q, [visitor], [car])
          if (!(other.y < a.y && wrapDistance(other.x, other.z, car.x, car.z, size) > wrapDistance(a.x, a.z, car.x, car.z, size)))
            throw Error('A noisy driver did not get a quieter, more distant look')
        }
        if (a.y < sea - 1) ring = Math.max(ring, p[0].purse)
      }
    }
    if ((i - lastSign)/4 >= 15 || (i - lastLook)/4 >= 40)
      throw Error(`Empty bank on ${seed} at ${t}, sign ${(i - lastSign)/4}s ago, face ${(i - lastLook)/4}s ago`)
  }
  const batch = new FaunaBatch(), palette = materials(false), group = new Group()
  try {
    const { root, model } = buildBeluga({ mobile: false, palette, batch, random: randomStream(1) })
    group.add(root)
    batch.build(group, palette.fur, palette.polished, false)
    root.userData.level = 0
    batch.sync()
    const skin = group.children.find((o): o is SkinnedMesh =>
      o instanceof SkinnedMesh && o.visible && o.material === palette.fur)!
    const pt = new Vector3(), pos = skin.geometry.attributes.position
    for (const lap of [0, 1]) for (let i = -20; i <= 48; i++) {
      const t = lap*BELUGA_PERIOD + i/4 - home.offset
      belugaAt(home, 0, t, other, q, [visitor])
      root.rotation.set(other.roll, other.yaw, other.pitch, 'YZX')
      model.pose(q, t)
      group.updateMatrixWorld(true)
      for (let j = 0; j < pos.count; j++) {
        skin.getVertexPosition(j, pt).applyMatrix4(skin.matrixWorld)
        const x = other.x + pt.x, z = other.z + pt.z, y = other.y + pt.y
        shelf = Math.min(shelf, y - Math.max(iceTopAt(data, tops!, x, z), sampler.heightAt(x, z)))
        if (pos.getX(j) > 0 && Math.abs(pos.getZ(j)) > .5 && y >= sea)
          throw Error('A flipper came out of the water')
      }
    }
  } finally { batch.dispose(); palette.dispose() }
  // Cover the other pod's entire round as well, against the whole disc
  // the family uses, so a different relative clock cannot hide a crossing.
  const reach = BELUGA_RADIUS + home.advance
  if (pod) for (let t = 0; t < pod.period; t += .5) for (let m = 0; m < pod.members.length; m++) {
    narwhalAt(pod, m, leads, world, data.cell, t, other, q)
    horn = Math.min(horn, wrapDistance(other.x, other.z, home.x, home.z, size) - BELUGA_RADIUS - 7,
      wrapDistance(other.x, other.z, home.x + home.nx*reach, home.z + home.nz*reach, size) - 7)
  }
  return { home, shelf, slab, spacing, horn, hop, ring }
}

it('keeps the calf, the bank and the other pod clear through the round, even for late arrivals', () => {
  for (const seed of [526290, 731459, 6]) {
    const result = replay(seed)
    expect(result, `a family on open ice in seed ${seed}`).toBeTruthy()
    const { home, shelf, slab, spacing, horn, hop, ring } = result!
    const gap = wrapDistance(home.x, home.z, home.bankX, home.bankZ, home.size) - BELUGA_RADIUS - home.advance
    expect(gap).toBeLessThanOrEqual(12.001)
    expect(Math.min(shelf, slab, spacing, horn)).toBeGreaterThan(0)
    expect(hop).toBeGreaterThan(0)
    expect(ring).toBeGreaterThan(0)
  }
})

it('shows a parked driver alternate cheeks on successive rises', () => {
  // Read the nose on the rig. A requested nod can exceed the neck's reach.
  const home = { x: 0, z: 0, nx: .6, nz: .8, size: 2048, sea: 0, offset: 0, advance: 9,
    bankX: .6*(BELUGA_RADIUS + 9 + 8), bankZ: .8*(BELUGA_RADIUS + 9 + 8) }
  const visitor = { id: 1, x: home.bankX, y: home.sea + 1, z: home.bankZ, hull: 2 }
  const palette = materials(false), batch = new FaunaBatch()
  const b = newBody(), p = newWhalePose()
  try {
    const { root, model } = buildBeluga({ mobile: false, palette, batch, random: randomStream(1) })
    const top = new Group()
    top.add(root)
    batch.build(top, palette.fur, palette.polished, false)
    for (const lap of [0, 1]) for (const s of [1.8, 3.1, 3.6, 5, 6.6]) {
      const t = lap*BELUGA_PERIOD + s - home.offset
      belugaAt(home, 0, t, b, p, [visitor])
      const gap = wrapDistance(home.bankX, home.bankZ, b.x, b.z, home.size)
      expect(gap).toBeLessThanOrEqual(8.001)
      expect(b.pitch).toBeGreaterThan(Math.PI/3)
      root.rotation.set(b.roll, b.yaw, b.pitch, 'YZX')
      model.pose(p, t)
      top.updateMatrixWorld(true)
      const nose = new Vector3(1,0,0).transformDirection(model.nose.matrixWorld)
      if (s < 2 || s > 6) expect(nose.y).toBeGreaterThan(Math.sin(Math.PI/3))
      else {
        expect(nose.y).toBeGreaterThan(0)
        expect(nose.y).toBeLessThan(Math.sin(Math.PI/7))
        const angle = Math.atan2(nose.x*home.nz - nose.z*home.nx, nose.x*home.nx + nose.z*home.nz)
        expect(angle*(lap ? -1 : 1)).toBeGreaterThan(Math.PI/4)
        expect(Math.abs(angle)).toBeLessThan(Math.PI/2)
      }
    }
  } finally { batch.dispose(); palette.dispose() }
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
    // Slow frames leave the drawn family behind the room's clock. A link's lens went by the clock, and she swam out of its picture.
    clock += 2
    fauna.update(55.1)
    const mother = fauna.whereabouts('beluga:1', clock)!, drawn = mother.drawn!()!, shown = fauna.animals().find(a => a.name === 'Beluga 1')!
    const off = (a: { x: number; z: number }) => Math.hypot(wrapDelta(a.x, shown.x, data.size), wrapDelta(a.z, shown.z, data.size))
    expect(off(drawn)).toBeLessThan(.01)
    expect(off(mother)).toBeGreaterThan(1)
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
