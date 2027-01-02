/**
 * The bug this catches (#892, #1012, #1087): the frozen sea has holes in it now, and somebody has been put over one. A polar
 * bear stands on open water, the Yeti camp or a plant hangs over a crack, or a visit starts with its vehicle in the sea.
 */
import { afterEach, expect, it } from 'vitest'
import { PerspectiveCamera, Scene } from 'three/webgpu'
import { canonicalSeed } from '../../shared/publicWorldIdentity'
import { seaFloeMoored } from '../../shared/seaFloeParams'
import { wrapDelta } from '../../shared/wrap'
import type { Game } from '../../src/core/Game'
import { drain } from '../../src/core/sliced'
import { besideResidents } from '../../src/world/creatures/cast'
import { leadsMoveBears } from '../../src/world/creatures/glacialFauna/habitat'
import type { GlacialResidentsHandle } from '../../src/world/creatures/glacialFauna'
import { createIceFauna, iceWorldOf } from '../../src/world/creatures/iceFauna'
import { crossingPenguinAt, planLeadCrossings } from '../../src/world/creatures/iceFauna/leadPenguins'
import { leadDepthAt, narwhalAt, narwhalShoreward, nextNarwhalBlow, nextNarwhalMeeting, planNarwhals } from '../../src/world/creatures/iceFauna/narwhals'
import { iceWays, planIce } from '../../src/world/creatures/iceFauna/plan'
import { foxAt, newBody, newFoxPose, newPenguinPose, newSealPose, newWhalePose, penguinAt, sealAt } from '../../src/world/creatures/iceFauna/pose'
import type { WorldFaunaContext } from '../../src/world/creatures/worldFauna'
import { planResidents } from '../../src/world/creatures/glacialFauna/residents'
import { meetFind, planWay, planWhereabouts, type MeetGround } from '../../src/world/creatures/meet'
import { applyPlanet } from '../../src/world/planets'
import { seaLevel, snapSeaLevel } from '../../src/world/seaLevel'
import { NotingSampler } from '../../src/world/terrain/groundTiles'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { currentTerrainSettings } from '../../src/world/terrain/settings'
import { floeHomesSteps } from '../../src/world/terrain/floes/mount'
import { onTongueWay } from '../../src/world/terrain/floes/plan'
import { TONGUE } from '../../src/world/terrain/floes/shape'
import { setSeaLeads } from '../../src/world/terrain/seaIce'
import { emptyLeadPlan, iceTopAt, leadEdgeAt, leadPlanOf, LEAD_WATER_EPS, nearestLead, RAGGED_AMP } from '../../src/world/terrain/seaLeads'
import { LeadKeeper } from '../../src/world/terrain/leadKeeper'
import { plantGround, plantGrottos } from '../../tools/lib/plantGround'
import { planGlacialFlora } from '../../src/world/terrain/glacialFlora/glacialPlacement'
import { glacialFootprint } from '../../src/world/terrain/glacialFlora/plantFootprints'
import { arrivalPlacesOf, materializationPointOf, spawnPointAt } from '../../src/world/terrain/spawn'
import { LONG_SWEEPS, sweepName } from '../longSweeps'
import { sharedTerrain } from './sharedTerrain'

afterEach(() => { applyPlanet('volcanic', 1); snapSeaLevel() })

const worldCache = new Map<number, ReturnType<typeof buildWorld>>()
function buildWorld(seed: number) {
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
  const grottos = plantGrottos(sampler, plantGround(sampler, sea).liquid)
  const plants = planGlacialFlora(sampler, { grottos }).map(glacialFootprint)
  const plans = planResidents(data, sampler, 1, undefined, undefined, plants, leads)
  return { data, sampler, leads, ground, plants, plans, sea }
}

function world(seed: number) {
  let entry = worldCache.get(seed)
  if (!entry) {
    entry = buildWorld(seed)
    worldCache.set(seed, entry)
  } else {
    applyPlanet('ice', seed)
    snapSeaLevel()
  }
  return entry
}

// 12 frozen seas (including 14 and public Glacial 526290) block every run; all 41 run under `npm run test:sweeps` (#1570).
const CORE_SEEDS = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 14]
const ALL_SEEDS = Array.from({ length: 40 }, (_, i) => i + 1)
const SEEDS = LONG_SWEEPS ? ALL_SEEDS : CORE_SEEDS

it(sweepName(false, 'puts no camp, bear, plant or start of a visit over a crack or a pool, on frozen seas'), () => {
  let bears = 0, camps = 0, starts = 0, cracked = 0
  for (const seed of SEEDS) {
    const { data, sampler, leads, ground, plants, plans } = world(seed)
    if (leads.count) cracked++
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
        const spot = meetFind(at, ground, undefined, { home: at.x, way: planWay(plans.bearPlan, g, t * group.cycle, ground.heightAt) })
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
  expect(cracked, 'most of these seas have open water').toBeGreaterThan(Math.floor(SEEDS.length * 0.75))
  expect(Math.min(camps, bears, starts), 'somebody lives there to be checked').toBeGreaterThan(Math.floor(SEEDS.length * 0.5))
}, 240_000)

it('keeps the penguins, seals and foxes on solid ice and off the bears\' and the Yetis\' ground, and the narwhals in open water, on frozen seas', () => {
  const lives = { files: 0, foxes: 0, seals: 0, crossings: 0, pods: 0 }, wrong: string[] = []
  for (const seed of SEEDS) {
    const { data, sampler, leads, plans } = world(seed)
    const homes = [plans.yeti, ...plans.bears]
    const { clear } = besideResidents({ data } as WorldFaunaContext, { plans } as GlacialResidentsHandle)
    const ice = iceWorldOf(data, sampler, seaLevel(), clear, leads), crossings = planLeadCrossings(ice, leads)
    const plan = planIce(ice, crossings), body = newBody(), said = new Set<string>()
    const say = (what: string, how: string) => { if (!said.has(what + how)) { said.add(what + how); wrong.push(`seed ${seed}: ${what} ${how} at ${body.x.toFixed(1)}, ${body.z.toFixed(1)} (${body.act})`) } }
    const off = (what: string) => {
      for (const home of homes) if (home && Math.hypot(wrapDelta(body.x, home.x, data.size), wrapDelta(body.z, home.z, data.size)) < home.spec.home.radius) say(what, 'on the residents\' ground')
    }
    const walks = (what: string) => { off(what); if (leadEdgeAt(leads, body.x, body.z) < 0) say(what, 'over open water') }
    lives.files += plan.files.length; lives.foxes += plan.foxes.length; lives.seals += plan.seals.length
    for (const file of plan.files) for (let m = 0; m < file.members.length; m++) for (let t = 0; t < file.period; t += .5) {
      penguinAt(file, m, ice, t, body, newPenguinPose()); walks('a penguin')
    }
    const shore = plan.seals.find(s => s.haulOut)
    for (const round of plan.foxes) for (const which of [0, 1] as const) for (let t = 0; t < plan.files[round.file].period; t += .5) {
      foxAt(round, plan.files[round.file], which, ice, t, body, newFoxPose()); walks('a fox')
      if (shore) for (const [x,z] of [shore.a, shore.b]) {
        if (Math.hypot(wrapDelta(body.x,x,data.size),wrapDelta(body.z,z,data.size)) < 2) say('a fox','through a resting seal')
      }
    }
    for (const [i, seal] of plan.seals.entries()) for (let t = 0; t < seal.period; t += .5) { sealAt(seal, i, ice, t, body, newSealPose()); walks('a seal') }
    lives.crossings += crossings.length
    for (const cr of crossings) for (let m = 0; m < cr.members.length; m++) for (let t = 0; t < 2 * cr.half; t += .5) {
      crossingPenguinAt(cr, m, ice, t, body, newPenguinPose()); off('a crossing penguin')
      if (body.act !== 'enter' && body.act !== 'swim' && body.act !== 'porpoise' && body.act !== 'exit' && leadEdgeAt(leads, body.x, body.z) < -1) say('a crossing penguin', 'stands on the water')
    }
    const pod = planNarwhals(ice, leads, data.cell)
    if (!pod) continue
    lives.pods++
    for (let m = 0; m < pod.members.length; m++) for (let t = 0; t < pod.period; t += .5) {
      narwhalAt(pod, m, leads, ice, data.cell, t, body, newWhalePose())
      if (!(leadEdgeAt(leads, body.x, body.z) < 0)) say('a narwhal', 'under closed ice')
      if (!(body.y < pod.sea)) say('a narwhal', 'above the water')
    }
  }
  console.info('ice animals on frozen seas', JSON.stringify(lives))
  expect(wrong).toEqual([])
  expect(Math.min(...Object.values(lives)), 'every kind lives somewhere to be checked').toBeGreaterThan(LONG_SWEEPS ? 5 : 1)
}, 240_000)

/** The bug this catches (#1019): a seal rests in the only way onto a moored slab, and its shield turns the car aside at the tongue. */
it('keeps seals and penguin routes off the approach to a moored slab on forty frozen seas', () => {
  const wrong: string[] = []
  let ways = 0
  for (const seed of [canonicalSeed('ice'), 1, 4242, 373048, ...Array.from({ length: 36 }, (_, k) => 7919 * (k + 3))]) {
    applyPlanet('ice', seed)
    snapSeaLevel()
    const data = sharedTerrain(seed, currentTerrainSettings()), sampler = new HeightSampler(data), keeper = new LeadKeeper()
    keeper.sync(data, 1, true)
    const leads = keeper.plan, ice = iceWorldOf(data, sampler, seaLevel(), undefined, leads), crossings = planLeadCrossings(ice, leads)
    const { plan: floes } = drain(floeHomesSteps(leads, seed, data))
    const bare = planIce(ice, crossings), plan = planIce(ice, crossings, undefined, [], floes)
    // On seed 95028 a file used the approach. Foxes follow the penguins,
    // so both routes can change when the original walk would block the driver.
    const blocked = (files: typeof plan.files) => {
      for (const { x, z, radius } of iceWays({ files, seals: [], foxes: [] })) {
        if (onTongueWay(floes, x, z, radius)) return true
      }
      return false
    }
    expect(blocked(plan.files), `penguins on the approach, seed ${seed}`).toBe(false)
    expect([plan.files.length, plan.foxes.length, plan.seals.length], `seed ${seed}`)
      .toEqual([bare.files.length, bare.foxes.length, bare.seals.length])
    if (!blocked(bare.files)) expect([plan.files, plan.foxes], `seed ${seed}`).toEqual([bare.files, bare.foxes])
    for (const m of floes.moorings ?? []) {
      ways++
      // Forty metres of firm ice and the tongue, as wide as the tongue and a seal's shield.
      for (const [i, { a, b }] of plan.seals.entries()) for (let u = 0; u <= 1; u += .1) {
        const dx = wrapDelta(floes.homeX[m.tongue], a[0] + (b[0] - a[0]) * u, data.size), dz = wrapDelta(floes.homeZ[m.tongue], a[1] + (b[1] - a[1]) * u, data.size)
        const out = dx * m.x + dz * m.z - TONGUE.hinge, side = dz * m.x - dx * m.z
        if (out > -40 && out < 28 && Math.abs(side) < TONGUE.half + 1.1) { wrong.push(`seed ${seed}: seal ${i} ${out.toFixed(1)} m out, ${side.toFixed(1)} m aside`); break }
      }
    }
    if (seed !== 190056) continue
    // In the game too, which plans the slabs and the animals itself, and again when a host takes the slab away.
    setSeaLeads(true, (x, z) => leadEdgeAt(leads, x, z), null, leads)
    const fauna = createIceFauna({ data, sampler, game: { scene: new Scene(), camera: new PerspectiveCamera() } as unknown as Game }), moored = seaFloeMoored.value
    try {
      expect(fauna.plan()).toEqual(plan)
      seaFloeMoored.value = 0
      expect(fauna.plan()).toEqual(bare)
    } finally {
      seaFloeMoored.value = moored
      fauna.dispose()
      setSeaLeads(false, () => Infinity, null)
    }
  }
  expect(ways, 'most basins have a moored slab').toBeGreaterThan(100)
  expect(wrong).toEqual([])
}, 240_000)

/**
 * The bug this catches (#1019): a narwhal pod that breathes in the middle of a great lead is a speck to a driver on the ice, or
 * one brought to the edge lies on the ice slope, slides sideways or races there, or its link puts the visitor in line with it.
 */
it('brings the narwhals to the ice edge to breathe and to greet, wherever the lead allows it', () => {
  const edge: number[] = [], middle: number[] = [], none: number[] = [], wrong: string[] = [], far = { near: Infinity, far: 0 }, most = { speed: 0, turn: 0 }
  let shown = 0, across = 0, starts = 0
  const waits: number[] = []
  const planning: number[] = []
  for (const seed of [...SEEDS, 526290]) {
    const { data, sampler, leads, ground, plans, sea } = world(seed)
    const { clear } = besideResidents({ data } as WorldFaunaContext, { plans } as GlacialResidentsHandle)
    const ice = iceWorldOf(data, sampler, sea, clear, leads), before = performance.now(), pod = planNarwhals(ice, leads, data.cell)
    planning.push(Math.round(performance.now() - before))
    if (!pod?.edge) { (pod ? middle : none).push(seed); continue }
    edge.push(seed)
    const body = newBody(), pose = newWhalePose(), said = new Set<string>()
    const say = (what: string, how: string) => { if (!said.has(what)) { said.add(what); wrong.push(`seed ${seed}: ${what}, ${how}`) } }
    const off = (x: number, z: number, what: string) => {
      const d = -leadEdgeAt(leads, x, z)
      far.near = Math.min(far.near, d); far.far = Math.max(far.far, d)
      // Someone standing at the edge can plainly see a breath or a crossing this far off (decided by the lane lead). Nearer than 11 m there is ice under the belly.
      if (!(d > 11 && d < 18)) say(what, `${d.toFixed(1)} m from the edge`)
    }
    const visit = (x: number, z: number, t: number, turn: { hx: number; hz: number }, what: string) => {
      const spot = meetFind({ x, y: sea - .5, z, hx: turn.hx, hz: turn.hz }, ground, 1.6)
      if (!spot) return say(what, 'has no start on the ice')
      starts++
      const dx = wrapDelta(spot.x, x, data.size), dz = wrapDelta(spot.z, z, data.size), l = Math.hypot(dx, dz)
      // Across the way the pod lies or swims, within 45 degrees.
      if (Math.abs(dx * -turn.hz + dz * turn.hx) / l < .71) across++
    }
    // How long a visitor waits for the next to come up, at 24 moments of the round.
    for (let k = 0; k < 24; k++) {
      const t = 1_800_000_000 + (k + .5) * pod.period / 24, wait = nextNarwhalBlow(pod, t).t - t
      waits.push(wait)
      if (!(wait < 52)) say('the wait', `${wait.toFixed(1)} s`)
    }
    // Every breath out of the rest, by whichever adult.
    for (let next = nextNarwhalBlow(pod, 0); next.t < pod.period; next = nextNarwhalBlow(pod, next.t + .01)) {
      const { m, t } = next
      narwhalAt(pod, m, leads, ice, data.cell, t, body, pose)
      if (body.act !== 'breathe') continue
      if (pose.blowhole > .5 && body.y > sea - .6) shown++; else say('a breath', `at ${body.y.toFixed(2)} over a sea at ${sea.toFixed(2)}`)
      off(body.x, body.z, 'a breath')
      if (!m) visit(body.x, body.z, t, narwhalShoreward(pod, t), 'a breath')
    }
    const meet = nextNarwhalMeeting(pod, data.size, 0)!
    off(meet.x, meet.z, 'the greeting')
    visit(meet.x, meet.z, meet.t, narwhalShoreward(pod, meet.t), 'the greeting')
    // The whole round: water under the body, nothing in the ice, no faster and no quicker round than an animal swims.
    for (let m = 0; m < pod.members.length; m++) {
      const { scale } = pod.members[m], step = .1
      let px = NaN, pz = NaN, pyaw = NaN
      for (let t = 0; t < pod.period; t += step) {
        narwhalAt(pod, m, leads, ice, data.cell, t, body, pose)
        const hx = Math.cos(body.yaw), hz = -Math.sin(body.yaw), when = `narwhal ${m} at ${t.toFixed(1)} s of ${pod.period.toFixed(0)}, ${body.act}, ${(((t + pod.offset) % pod.period) - pod.out).toFixed(1)} s from the rest`
        for (const reach of [3.8, -2.1]) if (leadEdgeAt(leads, body.x + hx * reach * scale, body.z + hz * reach * scale) > -1) say(`the ends of ${m}`, when)
        if (body.y - (sea - leadDepthAt(leads, ice, body.x, body.z, data.cell)) < 1.5 - 1e-6) say(`the depth under ${m}`, when)
        if (!(body.y < sea)) say(`the height of ${m}`, when)
        if (Number.isFinite(px)) {
          const dx = body.x - px, dz = body.z - pz, speed = Math.hypot(dx, dz) / step, turn = Math.abs(Math.atan2(Math.sin(body.yaw - pyaw), Math.cos(body.yaw - pyaw))) / step
          most.speed = Math.max(most.speed, speed); most.turn = Math.max(most.turn, turn)
          // The pod is planned at 1.5 m/s and 1.4 sideways. The one that swims wide in a turn covers nearly twice the ground, so up to
          // 3 m/s comes of the plan itself. A tenth over that nobody sees; past it a calf looks towed.
          if (speed > 3.1) say(`the speed of ${m}`, `${speed.toFixed(2)} m/s, ${when}`)
          if (turn > 1.2) say(`the turning of ${m}`, `${turn.toFixed(2)} a second, ${when}`)
          // Swimming, the nose leads: never more than 20 degrees off the way it goes.
          if (body.act === 'travel' && speed > .5 && (dx * hx + dz * hz) / step / speed < .94) say(`the way ${m} faces`, `${(Math.acos((dx * hx + dz * hz) / step / speed) * 57.3).toFixed(0)} degrees off its path, ${when}`)
        }
        px = body.x; pz = body.z; pyaw = body.yaw
      }
    }
  }
  waits.sort((a, b) => a - b)
  console.info('narwhals at the ice edge', JSON.stringify({ wait: [.5, .95, .999].map(q => +waits[Math.floor(waits.length * q)].toFixed(1)), worlds: edge.length, keepTheMiddle: middle, noPod: none, shown, starts, across, metresOff: far, most, planningMs: planning.sort((a, b) => a - b).filter((_, i, all) => i === all.length >> 1 || i > all.length - 4) }))
  expect(wrong).toEqual([])
  expect(edge).toEqual(expect.arrayContaining([14, 526290]))
  expect(across, 'a visitor looks across the pod').toBe(starts)
}, 240_000)

it('walks the bears round a crack that opens on their way, the same for whoever comes later', () => {
  const { data, sampler, plants } = world(1), solid = emptyLeadPlan(data.size, seaLevel(), 10)
  const before = planResidents(data, sampler, 1, undefined, undefined, plants, solid), hole = before.holes.find(Boolean)!
  expect(hole, 'a bear fishes on the sea ice').toBeDefined()
  // Open the ice exactly where they fish, wide enough that who stayed would stand in the water.
  const opened = leadPlanOf([hole.x, hole.z, hole.x, hole.z, 14], 10, data.size, seaLevel())
  expect(leadsMoveBears(before.shores, solid, opened)).toBe(true)
  expect(leadsMoveBears(before.shores, opened, leadPlanOf([hole.x, hole.z, hole.x, hole.z, 14], 10, data.size, seaLevel()))).toBe(false)
  const after = planResidents(data, sampler, 1, undefined, undefined, plants, opened)
  let walked = 0
  for (const group of after.bearPlan.groups) for (const { spec, legs } of group.members) for (const { path } of legs) {
    for (let i = 0; i < path.n; i++, walked++) expect(leadEdgeAt(opened, path.x[i], path.z[i])).toBeGreaterThan(spec.species.radius * spec.scale)
  }
  expect(walked, 'the bears still walk').toBeGreaterThan(0)
  // Somebody shaping land far off meanwhile (#542): the rounds they had are taken over, but none whose crack has moved.
  const walks = (of: typeof after) => [...of.yetiPlan.groups, ...of.bearPlan.groups].map(({ stops, members }) => ({ stops, ways: members.map(m => m.legs.map(({ path }) => [path.x, path.z])) }))
  const noting = new NotingSampler(data)
  noting.ask()
  const had = planResidents(data, noting, 1, undefined, undefined, plants, solid)
  expect(had.found.rounds.size, 'rounds to take over').toBeGreaterThan(0)
  expect(walks(planResidents(data, noting, 1, undefined, undefined, plants, opened, { plans: had, untouched: () => true }))).toEqual(walks(after))
  // The camp is on land and does not move for it.
  expect(after.gathering).toEqual(before.gathering)
  // A crack no bear could reach makes nobody plan again.
  const far = { x: hole.x + data.size / 2, z: hole.z + data.size / 2 }
  if (before.shores.every(s => Math.hypot(wrapDelta(s.x, far.x, data.size), wrapDelta(s.z, far.z, data.size)) > 120)) {
    expect(leadsMoveBears(before.shores, solid, leadPlanOf([far.x, far.z, far.x, far.z, 14], 10, data.size, seaLevel()))).toBe(false)
  }
})
