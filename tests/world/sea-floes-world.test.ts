/**
 * Ice floes on the real Glacial worlds (#1019): the plan the game makes from the lead planner's water.
 *
 * Bugs these catch: a Glacial world with no floes at all (the first capture of this feature found
 * exactly that, on a lead plan with no basins); a slab adrift over the narwhals' water, so a
 * narwhal surfaces through ice; the floes' own copy of the narwhals' home drifting from the one the
 * animals use, which would put slabs over the real pod; a slab adrift across the line penguins swim
 * over a pool, so the birds pass through ice; a slab drifting through the trunk of a tree on the shore;
 * the slabs of the world behind the lobby left afloat in another one, and so over its land; Search
 * calling the firm ice beside a basin a floating sheet and sending the player there, as it did; a
 * basin with no slab that can be driven onto, or one whose tongue starts in the water; a slab moored
 * for good over the only water the belugas can live in, or over the sea angels.
 */
import * as THREE from 'three/webgpu'
import { afterEach, describe, expect, it } from 'vitest'
import { applyPlanet } from '../../src/world/planets'
import { seaLevel, snapSeaLevel } from '../../src/world/seaLevel'
import { registerSunCover, sunCoverAt, syncSunCover } from '../../src/world/water/sunCover'
import { currentTerrainSettings } from '../../src/world/terrain/settings'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { LEAD_KIND, emptyLeadPlan, leadEdgeAt, planLeads, type LeadPlan } from '../../src/world/terrain/seaLeads'
import { seaFloeBasinSize, seaFloeBasins, seaLeadCount, seaLeadGreatCount, seaLeadGreatLength, seaLeadGreatWidth, seaLeadLength, seaLeadPools, seaLeadRagged, seaLeadShelf, seaLeadWidth } from '../../shared/seaLeadParams'
import { canonicalSeed } from '../../shared/publicWorldIdentity'
import { params } from '../../shared/params'
import { wrapDistance } from '../../shared/wrap'
import { seaFloeMoored, seaFloesPerBasin, seaFloesPerLead } from '../../shared/seaFloeParams'
import type { Game } from '../../src/core/Game'
import { drain } from '../../src/core/sliced'
import { iceWorldOf } from '../../src/world/creatures/iceFauna'
import { narwhalAt, planNarwhals, type NarwhalPod } from '../../src/world/creatures/iceFauna/narwhals'
import { planBelugas } from '../../src/world/creatures/iceFauna/belugas'
import { planNursery } from '../../src/world/creatures/iceFauna/smallLife/nursery'
import { CROSS_MAX_OPEN, planLeadCrossings } from '../../src/world/creatures/iceFauna/leadPenguins'
import type { IceWorld } from '../../src/world/creatures/iceFauna/plan'
import { newBody, newWhalePose } from '../../src/world/creatures/iceFauna/pose'
import { planGlacialFlora } from '../../src/world/terrain/glacialFlora/glacialPlacement'
import { glacialFootprint } from '../../src/world/terrain/glacialFlora/plantFootprints'
import { Waypoint } from '../../src/world/guide/waypoint'
import { SLAB_KEY, eachLargeSlab, placeFinds, searchFinds, slabFinds, type FindTerrain } from '../../src/world/guide/worldIndex'
import { Floes } from '../../src/world/terrain/floes/Floes'
import { floeHomesSteps, floeSites, floeStartSteps, floesUnderWay, mountFloes, narwhalWater, planWorldFloes } from '../../src/world/terrain/floes/mount'
import { HELD, emptyFloePlan, floePoseAt, type FloePlan } from '../../src/world/terrain/floes/plan'
import { TONGUE } from '../../src/world/terrain/floes/shape'
import { insideFloe } from '../../src/world/terrain/floes/tilt'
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

afterEach(() => { applyPlanet('volcanic', 1); snapSeaLevel(); params.set(seaFloeMoored.def.id, seaFloeMoored.def.default) })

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

  for (const seed of SEEDS) it(`seed ${seed}: every basin has a slab to drive onto from firm ice, Search leads to it, and no animal lives under it`, () => {
    const { data, sea, leads } = glacial(seed), sampler = new HeightSampler(data)
    const { plan } = drain(floeHomesSteps(leads, seed, data)), moorings = plan.moorings!
    expect(moorings.length).toBe(Array.from(leads.kinds).filter(k => k === LEAD_KIND.basin).length)
    expect(moorings.length).toBeGreaterThan(0)
    for (const m of moorings) {
      const at = (out: number, side: number) => ({ x: plan.homeX[m.tongue] + (TONGUE.hinge + out) * m.x - side * m.z, z: plan.homeZ[m.tongue] + (TONGUE.hinge + out) * m.z + side * m.x })
      for (let back = 5; back <= 35; back += 5) for (const side of [-6, 0, 6]) { const p = at(-back, side); expect(leadEdgeAt(leads, p.x, p.z), `firm ice ${back} m behind the tongue`).toBeGreaterThan(0) }
      for (const side of [-4, 0, 4]) { const p = at(-1, side); expect(leadEdgeAt(leads, p.x, p.z), 'metres of water before the tongue').toBeGreaterThan(-3) }
      expect(leadEdgeAt(leads, plan.homeX[m.slab], plan.homeZ[m.slab]), 'the slab afloat').toBeLessThan(-plan.radius[m.slab])
    }
    const world = iceWorldOf(data, new HeightSampler(data), sea, undefined, leads), pod = planNarwhals(world, leads, data.cell)
    const held = (x: number, z: number): number => Math.min(...moorings.flatMap(m => [m.slab, m.tongue]).map(i => wrapDistance(x, z, plan.homeX[i], plan.homeZ[i], plan.size) - plan.radius[i]))
    const belugas = planBelugas(data, world, leads, pod, plan), nursery = planNursery(data, leads, undefined, pod, belugas, plan)
    if (belugas) expect(held(belugas.x, belugas.z), 'the belugas').toBeGreaterThan(17)
    if (nursery) expect(held(nursery.x, nursery.z), 'the sea angels').toBeGreaterThan(nursery.radius)

    const slabs = new Floes(new THREE.Scene(), { plan: () => plan, revision: () => 1, roomTime: () => 0, riders: () => [], view: out => out.set(0, 9, 0),
      tuning: () => ({ tipGiant: 8, tipSmall: 13, refMass: 30, period: 3.5, damping: 0.5, giantRadius: 40, gravity: 9.81 }) }, null)
    const terrain: FindTerrain = { size: data.size, heightAt: (x, z) => Math.max(sampler.heightAt(x, z), sea), seaLeads: () => leads, isSeaIceAt: (x, z) => leadEdgeAt(leads, x, z) > 0,
      seaFloes: () => slabs.view(), floeTopAt: (x, z) => slabs.topAt(x, z) }
    try {
      const from = data.layout.spawns[0], hits = searchFinds([...placeFinds(terrain), ...slabFinds(terrain, from)], 'ice slab', from, data.size)
      expect(hits.length).toBe(Math.min(3, moorings.length))
      for (const hit of hits) {
        const m = moorings.find(k => wrapDistance(hit.x, hit.z, plan.homeX[k.tongue], plan.homeZ[k.tongue], plan.size) < 1)!
        expect(plan.held![m.tongue]).toBe(HELD.tongue)
        // On the tongue, or on past it, is there; in the water beside it is not.
        for (const [out, side, there] of [[4, 0, true], [24, 3, true], [14, 10, false]] as const) {
          const x = plan.homeX[m.tongue] + (TONGUE.hinge + out) * m.x - side * m.z, z = plan.homeZ[m.tongue] + (TONGUE.hinge + out) * m.z + side * m.x
          const visit = new Waypoint((_key, look) => eachLargeSlab(terrain, look))
          visit.toggle(hit, data.size)
          for (let k = 0; k < 8; k++) visit.update(0.25, { x, y: there ? slabs.topAt(x, z) + 0.6 : sea - 1, z }, data.size)
          expect(visit.arrived, `${out} m out, ${side} m aside`).toBe(there)
        }
      }
    } finally { slabs.dispose() }
  })

  for (const seed of [canonicalSeed('ice'), 1, 4242]) it(`seed ${seed}: Search leads to a real slab by every word for floating ice, and its marker drifts with that slab`, () => {
    // The slabs adrift, which it leads to where none is moored.
    const { data, sea, leads } = glacial(seed, () => params.set(seaFloeMoored.def.id, 0)), sampler = new HeightSampler(data)
    let plan = planWorldFloes(leads, seed, narwhalWater(data, leads)), t = 0
    const slabs = new Floes(new THREE.Scene(), { plan: () => plan, revision: () => plan.count, roomTime: () => t, riders: () => [], view: out => out.set(0, 9, 0),
      tuning: () => ({ tipGiant: 8, tipSmall: 13, refMass: 30, period: 3.5, damping: 0.5, giantRadius: 40, gravity: 9.81 }) }, null)
    const terrain: FindTerrain = {
      size: data.size, heightAt: (x, z) => Math.max(sampler.heightAt(x, z), sea), seaLeads: () => leads,
      isSeaIceAt: (x, z) => leadEdgeAt(leads, x, z) > 0 && sampler.heightAt(x, z) < sea,
      seaFloes: () => plan.count ? slabs.view() : null, floeTopAt: (x, z) => slabs.topAt(x, z),
    }
    /** Metres of slab from (x, z) to the nearest rim, asked of the plan itself; negative off every slab. */
    const ice = (x: number, z: number): number => {
      let most = -Infinity
      for (let i = 0; i < plan.count; i++) most = Math.max(most, insideFloe(plan, i, floePoseAt(plan, i, t, { x: 0, z: 0, yaw: 0 }), x, z))
      return most
    }
    const marker = new Waypoint((key, visit) => { if (key === SLAB_KEY) eachLargeSlab(terrain, visit) })
    try {
      for (const from of [{ x: 0, z: 0 }, { x: 900, z: -700 }, { x: -770, z: 53 }]) {
        const finds = [...placeFinds(terrain), ...slabFinds(terrain, from)]
        expect(finds.some(f => f.id.startsWith('sea-ice:')), 'the firm ice is listed too').toBe(true)
        for (const f of finds) if (/slab|float|floe/i.test(`${f.name} ${f.kind} ${f.words}`)) {
          expect(ice(f.x, f.z), `${f.id}: ice under all of what counts as there`).toBeGreaterThan(f.radius - 0.01)
          expect(f.radius, `${f.id}: room for a car`).toBeGreaterThan(8)
        }
        for (const query of ['ice floe', 'ice floes', 'slab', 'ice slab', 'floating ice', 'sheet', 'ice sheets', 'floating ice sheet', 'glacier', 'pack ice', 'iceberg']) {
          const hits = searchFinds(finds, query, from, data.size)
          expect(hits.length, query).toBeGreaterThan(0)
          for (const hit of hits) expect(hit.live, query).toBe(SLAB_KEY)
        }
      }
      // A quarter of an hour, in which a slab goes round its whole wander: the large one that wanders most.
      const large = Array.from({ length: plan.count }, (_, i) => i).filter(i => plan.radius[i] > 0.7 * Math.max(...plan.radius))
      const most = large.reduce((a, b) => plan.amp[b] > plan.amp[a] ? b : a), wander = plan.amp[most]
      const [slab] = slabFinds(terrain, { x: plan.homeX[most], z: plan.homeZ[most] }), start = { x: slab.x, z: slab.z }
      const far = { x: slab.x + 500, y: 0, z: slab.z }
      marker.toggle(slab, data.size)
      let went = 0
      for (; t < 900; t += 0.25) {
        marker.update(0.25, far, data.size)
        expect(ice(marker.at.x, marker.at.z), `the marker is over its slab at ${t} s`).toBeGreaterThan(slab.radius - 1)
        went = Math.max(went, wrapDistance(marker.at.x, marker.at.z, start.x, start.z, data.size))
      }
      expect(wander).toBeGreaterThan(1)
      expect(went, 'it went along with the slab').toBeGreaterThan(wander / 2)
      // On the ice is there, on the low side of a slab leaning as far as one does too. On the sea bed under it is not.
      const state = (slabs as unknown as { state: Float64Array }).state
      state[most * state.length / plan.count + 1] = 0.2
      marker.update(0.25, far, data.size)
      const at = { ...marker.at }, tops: number[] = []
      for (const side of [-0.9, 0, 0.9]) {
        const x = at.x + side * slab.radius, top = slabs.topAt(x, at.z)
        tops.push(top)
        for (const [y, there] of [[sea - 11, false], [top - 3, false], [top + 0.6, true], [top + 40, true]] as const) {
          const visit = new Waypoint((_key, look) => eachLargeSlab(terrain, look))
          visit.toggle({ ...slab, ...at }, data.size)
          for (let k = 0; k < 8; k++) visit.update(0.25, { x, y, z: at.z }, data.size)
          expect(visit.arrived, `${(y - top).toFixed(1)} m over the ice, ${side} of the way out`).toBe(there)
        }
      }
      expect(Math.max(...tops) - Math.min(...tops), 'it leans').toBeGreaterThan(4)
      // The open water freezes over.
      plan = emptyFloePlan(data.size, sea)
      expect(slabFinds(terrain, { x: 0, z: 0 })).toEqual([])
      for (let k = 0; k < 40; k++) marker.update(0.25, far, data.size)
      expect(marker.target, 'no slab is left to point at').toBeNull()
    } finally { slabs.dispose() }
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

  it('shades the bed under the moored slab and its tongue until the world is closed', () => {
    const seed = canonicalSeed('ice'), { data, leads, sea } = glacial(seed)
    const world = { leads: () => leads, seed: () => seed, data: () => data }
    const start = drain(floeStartSteps(world))
    const camera = new THREE.PerspectiveCamera()
    const game = { scene: new THREE.Scene(), camera, world: null } as unknown as Game
    const { floes, dispose } = mountFloes(game, { ...world, riders: () => [] }, start)
    const { slab, tongue } = start.plan.moorings![0]
    const shade = (i: number) => {
      const x = start.plan.homeX[i], z = start.plan.homeZ[i]
      camera.position.set(x, sea - 4, z)
      syncSunCover(undefined, 0, x, z, sea, { x: 0, y: 1, z: 0 }, start.plan.size)
      return sunCoverAt(x, sea - 8, z)
    }
    try {
      floes.view()
      expect(shade(tongue)).toBe(1)
      expect(shade(slab)).toBe(1)
    } finally { dispose?.() }
    expect(shade(slab)).toBe(0)
    expect(shade(tongue)).toBe(0)
  })

  it('shades the bed as ice drifts, without redrawing distant decks or leaving shade after disposal', () => {
    const { data, leads, sea } = glacial(1)
    const world = { leads: () => leads, seed: () => 1, data: () => data }
    const start = drain(floeStartSteps(world))
    const plan = start.plan = structuredClone(start.plan)
    expect(plan.count).toBeGreaterThan(0)
    // Isolate one slab at the two ends of its drift, independent of the wall clock.
    plan.count = 1
    plan.radius[0] = 12
    plan.amp[0] = 15
    plan.rate[0] = plan.phaseB[0] = 0
    plan.phaseA[0] = -Math.PI / 2
    const camera = new THREE.PerspectiveCamera()
    const game = { scene: new THREE.Scene(), camera, world: null } as unknown as Game
    const { floes, dispose } = mountFloes(game, { ...world, riders: () => [] }, start)
    const x = plan.homeX[0], z = plan.homeZ[0], far = x + plan.size / 3
    const look = (eye: number, dt = 0) => {
      camera.position.set(eye, sea - 4, z)
      syncSunCover(undefined, dt, eye, z, sea, { x: 0, y: 1, z: 0 }, plan.size)
    }
    let draws = 0, right: number
    const release = registerSunCover({ pieces(add) { draws++; add([far, z], 8, sea + 2) } })
    try {
      const left = floes.view().x[0]
      look(far)
      expect(sunCoverAt(far, sea - 8, z)).toBe(1)
      look(far, 1)
      expect(draws).toBe(1)
      look(x)
      expect(sunCoverAt(left, sea - 8, z)).toBe(1)
      plan.phaseA[0] = Math.PI / 2
      right = floes.view().x[0]
      look(x, 0.125)
      expect(sunCoverAt(right, sea - 8, z)).toBe(0)
      look(x, 0.125)
      expect(sunCoverAt(left, sea - 8, z)).toBe(0)
      expect(sunCoverAt(right, sea - 8, z)).toBe(1)
    } finally { dispose?.(); release() }
    look(x, 1)
    expect(sunCoverAt(right, sea - 8, z)).toBe(0)
  })

  it('keeps the old slabs under everybody in play until those of a changed setting are planned', async () => {
    // The bugs: a world that stops for a quarter of a second when a host changes the slabs, and ice that goes from under a player meanwhile.
    const { data, leads } = glacial(1), world = { leads: () => leads, seed: () => 1, data: () => data }, was = seaFloesPerBasin.value
    applyPlanet('ice', 1)
    const start = drain(floeStartSteps(world))
    const game = { scene: new THREE.Scene(), camera: new THREE.PerspectiveCamera(), world: null, isPaused: false, worldInView: true } as unknown as Game
    const { floes, dispose } = mountFloes(game, { ...world, riders: () => [] }, start)
    try {
      seaFloesPerBasin.value = 3
      expect(floesUnderWay()).toBe(true)
      expect(floes.currentPlan(), 'the old ones stand').toBe(start.plan)
      while (floesUnderWay()) await new Promise(done => setTimeout(done, 1))
      floes.view()
      expect([...floes.currentPlan().homeX], 'the new ones').toEqual([...planWorldFloes(leads, 1, narwhalWater(data, leads)).homeX])
      expect(floes.currentPlan().count).toBeLessThan(start.plan.count)
    } finally { seaFloesPerBasin.value = was; dispose?.() }
  })

  it('floats no slab in a pool that penguins may swim across, whatever the shape of its edge', () => {
    const pool = (open: number): LeadPlan => ({ ...emptyLeadPlan(2048, 0, 6), shelf: 6, count: 1, caps: Float64Array.of(0, 0, 0, 0, open + 6), shapes: Int32Array.of(0, 1), kinds: Uint8Array.of(LEAD_KIND.pool) })
    expect(floeSites(pool(CROSS_MAX_OPEN / 2), 14, 3)).toEqual([])
    expect(floeSites(pool(CROSS_MAX_OPEN / 2 + 1), 14, 3)).toHaveLength(1)
  })
})
