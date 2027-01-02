import { describe, expect, it, vi } from 'vitest'
import { BOT_ID_BASE } from '../../shared/protocol'
import { canonicalSeed } from '../../shared/publicWorldIdentity'
import { faunaRange } from '../../shared/faunaParams'
import { params, worldLavaAltitude } from '../../shared/params'
import type { System } from '../../src/core/Game'
import { initPhysics, RAPIER } from '../../src/core/physics'
import { decodeCreatureEvent, encodeCreatureEvent, VISIT_FAR, type CreatureEvent } from '../../shared/creatureEvents'
import { resetCreatureEvents, setCreatureRoom } from '../../src/world/creatures/events'
import { AdditiveBlending, GLSLNodeBuilder, Mesh, NodeBuilder, PerspectiveCamera, Raycaster, Scene, SkinnedMesh, Vector3, WGSLNodeBuilder } from 'three/webgpu'
import { HeadlightSpot } from '../../src/vehicles/effects/headlightSpot'
import { LAMP_DARK_GAIN_MAX } from '../../src/vehicles/effects/lampDarkGround'
import { buildStages, shaderScopeErrors } from '../lib/shaderScope'
import { trackedAcrossWater } from '../../src/world/water/acrossSurface'
import { forEachWildlife, forEachWildlifeNear, wildlifeCompanyAt, wildlifeSourceCount } from '../../src/world/wildlifeRegistry'
import { createCast } from '../../src/world/creatures/cast'
import { Arrival } from '../../src/world/creatures/arrival'
import { mireHome, planMire } from '../../src/world/creatures/mireFauna/bank'
import { mireBlooms, mirePlants } from '../../src/world/terrain/mireFlora/planting'
import { createWaftStudy } from '../../src/world/creatures/waft'
import { createBody } from '../../src/world/creatures/waft/body'
import { domeHeight } from '../../src/world/creatures/waft/cap'
import { planGarden } from '../../src/world/creatures/waft/route'
import { HEM_RADIUS } from '../../src/world/creatures/waft/rig'
import { createGardener } from '../../src/world/creatures/waft/garden'
import * as sky from '../../src/world/sky/dayCycle'
import { seaLevel, snapSeaLevel } from '../../src/world/seaLevel'
import type { WorldFaunaContext } from '../../src/world/creatures/worldFauna'
import { LOOK_MIRE } from '../../src/world/terrain/SucculentGroves'
import { settingsForRecipe } from '../../src/world/planetMap'
import { PLANETS } from '../../src/world/planetRecipes'
import { forestOccupancy } from '../../src/world/terrain/forest'
import { buildGrottoLayout, Grottos, worldGrottoDensity, worldGrottoSeed, worldGrottos } from '../../src/world/terrain/Grottos'
import { lavaSurfaceAt } from '../../src/world/terrain/lava'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { sharedTerrain } from './sharedTerrain'

const sites = [{ x: 0, z: 0, style: 0, species: 1, index: 0, plants: [-3, 3].map((x, i) => ({
  x, y: .2, z: 0, scale: .49, tone: .5, variant: i, yaw: .9,
})) }]

it('leaves an inaccessible grotto empty and admits a Buggy from the open side', () => {
  const ground = () => .2, water = () => -.2
  const blocked = (x: number, z: number, r: number) => Math.abs(z) + r < 6
  expect(planGarden(42, LOOK_MIRE, sites, ground, water, blocked)).toBeUndefined()
  expect(planGarden(42, LOOK_MIRE, sites, ground, (x, z) => Math.abs(z) > 7 ? .5 : -.2)).toBeUndefined()
  const crag = (x: number, z: number, r: number) => Math.hypot(x, z) > 1 + r
  expect(planGarden(42, LOOK_MIRE, sites, ground, water, crag)).toBeUndefined()
  const oneSide = (_x: number, z: number, r: number) => z + r < 5
  const plan = planGarden(42, LOOK_MIRE, sites, ground, water, oneSide)!
  expect(plan.entry.z).toBeLessThan(plan.eye.z)
  for (let t = 0; t < 1; t += .1) {
    expect(oneSide(plan.eye.x, plan.eye.z + (plan.entry.z - plan.eye.z) * t, 1.5)).toBe(true)
  }
})

it('finds the nearer garden across the world seam and skips it if the way in is blocked', () => {
  const world = { size: 1024, arrival: { x: 490, z: 0 }, roads: [] }
  const next = { ...sites[0], x: -470, plants: sites[0].plants.map(p => ({ ...p, x: p.x - 470 })) }
  for (const candidates of [[sites[0], next], [next, sites[0]]]) {
    const find = (clear = (_x: number) => true) =>
      planGarden(42, LOOK_MIRE, candidates, () => .2, () => -.2, clear, world)?.site
    expect(find()).toBe(next)
    expect(find(x => x > -400)).toBe(sites[0])
  }
})

it('admits a Buggy between trees when neither straight approach is open', () => {
  const clear = (x: number, z: number, radius: number) => Math.hypot(x, Math.abs(z) - 12) > 1 + radius
  const plan = planGarden(42, LOOK_MIRE, sites, () => .2, () => -.2, clear)!
  const { entry, eye } = plan
  for (let i = 0; i <= 20; i++) {
    const x = entry.x + (eye.x - entry.x) * i / 20, z = entry.z + (eye.z - entry.z) * i / 20
    expect(clear(x, z, 1.5)).toBe(true)
  }
})

it('finds the glade behind two close caps between tall mushrooms', () => {
  const plants = [-5.4, -1.61, 1.61, 5.4].map(x => ({
    ...sites[0].plants[0], x, scale: Math.abs(x) > 3 ? 1.75 : .86,
  }))
  const site = { ...sites[0], style: 1, plants }
  const plan = planGarden(42, LOOK_MIRE, [site], () => .2, () => -.2)!
  expect(new Set(plan.plants)).toEqual(new Set([plants[1], plants[2]]))
  const [a, b] = plan.pairAt(plan.meeting - plan.group.phase, [], 1024)
  expect(a.position.distanceTo(b.position)).toBeGreaterThan(1.6)
})

it('a tending gardener waves with one hand while the other stays on the cap', () => {
  const body = createBody(42, ['phone'])
  const pose = { cap: new Vector3(0, -.5, .7), tending: 1, look: 0, turn: 0, wave: 0 }
  try {
    const [left, right] = body.rig.arms
    body.rig.pose(7, pose)
    const working = left.chain.end.clone(), rest = right.chain.end.clone()
    pose.wave = 1
    body.rig.pose(7, pose)
    expect(right.chain.end.y).toBeGreaterThan(rest.y)
    expect(left.chain.end.distanceTo(working)).toBeLessThan(1e-5)
    pose.wave = 0
    body.rig.pose(7, pose)
    expect(right.chain.end.distanceTo(rest)).toBeLessThan(1e-5)
  } finally { body.dispose() }
})

it('keeps both gardeners within reach of their work beside a taller mushroom', () => {
  const low = sites[0].plants.map(p => ({ ...p, scale: .82 }))
  const plants = [...low, { ...low[0], x: -6.35, z: -.7, scale: 1.95 }]
  const plan = planGarden(90210, LOOK_MIRE, [{ ...sites[0], style: 1, plants }], () => .2, () => -.2)!
  const body = createBody(90210, ['near'])
  try {
    for (let t = 4; t <= 14; t += .5) {
      for (const pose of plan.pairAt(t - plan.group.phase, [], 1024)) {
        body.rig.pose(t - plan.group.phase, pose)
        const pad = body.rig.arms[0].chain.end
        const surface = pose.cap.y + domeHeight(pose.dome, pad.x, pad.z - pose.cap.z, pose.yaw)
        expect(Math.abs(pad.y - surface)).toBeLessThan(.035)
      }
    }
  } finally { body.dispose() }
})

it('keeps a fading trace on the same cap across a handover and a late join', () => {
  const make = () => planGarden(42, LOOK_MIRE, sites, () => .2, () => -.2)!
  const plan = make(), start = -plan.group.phase
  const leaving = plan.at(start + 16, [], 1024).warmth
  const arrival = start + plan.group.cycle / 2
  const before = plan.at(arrival - .01, [], 1024).patch.clone()
  const later = plan.pairAt(arrival + 1, [], 1024)[1]
  expect(later.warmth).toBeGreaterThan(0)
  expect(later.warmth).toBeLessThan(leaving)
  expect(later.patch.distanceTo(before)).toBeLessThan(.001)
  expect(later).toEqual(make().pairAt(arrival + 1, [], 1024)[1])
})

it('waits above a vehicle parked across the round and rejoins the room clock', () => {
  const route = planGarden(42, LOOK_MIRE, sites, () => .2, () => -.2)!
  const start = -route.group.phase, home = route.at(start + 8, [], 1024).position.clone()
  const parked = { id: 1, x: home.x, y: .74, z: home.z, hull: 1.95 }
  for (let t = start; t < start + route.group.cycle; t += .13) {
    const pair = route.pairAt(t, [parked], 1024)
    expect(pair[0].position.distanceTo(pair[1].position)).toBeGreaterThan(1.6)
    for (const { position: p } of pair) {
      if (Math.hypot(p.x - parked.x, p.z - parked.z) < parked.hull + 1) {
        expect(p.y - 1.35).toBeGreaterThan(parked.y + parked.hull)
      }
    }
  }
  expect(route.at(start + 8, [parked], 1024).waiting).toBe(1)
  expect(route.at(start + 8, [], 1024).position).toEqual(home)
})

it('follows the same two caps for a late joiner and gives room without missing a visit', () => {
  const plan = () => planGarden(42, LOOK_MIRE, sites, () => .2, () => -.2)!
  const route = plan(), guest = plan()
  const start = 8 - route.group.phase
  const home = route.at(start, [], 1024).position.clone()
  const visitor = { id: 2, x: home.x, y: 1, z: home.z }
  const giving = route.at(start, [visitor], 1024)
  expect(giving.position.distanceTo(home)).toBeGreaterThan(1)
  expect(giving.tending).toBe(1)
  const yaw = route.at(start, [], 1024).yaw
  for (const direction of [0, Math.PI / 2, Math.PI, -Math.PI / 2]) {
    const x = home.x + 2.5 * Math.sin(yaw + direction)
    const z = home.z + 2.5 * Math.cos(yaw + direction)
    const now = route.at(start, [{ ...visitor, x, z }], 1024)
    expect(Math.hypot(now.position.x - x, now.position.z - z)).toBeGreaterThan(2.5)
    expect(now.tending).toBe(1)
    const target = now.cap.clone().applyAxisAngle(new Vector3(0, 1, 0), now.yaw).add(now.position)
    expect(target.distanceTo(route.caps[0])).toBeLessThan(.00001)
  }
  expect(route.at(start, [], 1024).position).toEqual(home)
  const seen = new Set<number>()
  for (let t = start; t < start + route.group.cycle; t += .25) {
    const now = route.at(t, [], 1024)
    expect(now).toEqual(guest.at(t, [], 1024))
    expect(now.position.y - 1.6).toBeGreaterThan(.2)
    for (const [index, cap] of route.caps.entries()) {
      if (now.tending === 1 && now.position.distanceTo(cap) < 2) seen.add(index)
    }
  }
  expect(seen.size).toBe(2)
})

it('greets a driver who stops once, never a bot or a passing car', () => {
  const plan = planGarden(42, LOOK_MIRE, sites, () => .2, () => -.2)!
  const start = plan.group.cycle - plan.group.phase
  const driver = { id: 7, x: plan.eye.x, z: plan.eye.z, y: .8, vx: 0 }
  const bot = { ...driver, id: BOT_ID_BASE }
  const passing = { ...driver, id: 8, vx: 5 }
  for (let t = start; t <= start + 3; t += .25) {
    expect(plan.welcome(t, [bot, passing], 1024)).toBeUndefined()
  }
  const visitors = [bot, passing, driver]
  expect(plan.welcome(start + 3, visitors, 1024)).toBeUndefined()
  const visit = plan.welcome(start + 5.5, visitors, 1024)!
  expect(visit.who).toBe(driver.id)
  const t = (visit.start + visit.end) / 2
  const distance = (p: Vector3) => Math.hypot(p.x - driver.x, p.z - driver.z)
  const home = plan.at(t, visitors, 1024).position.clone()
  const [host, other] = plan.pairAt(t, visitors, 1024, visit)
  expect(distance(host.position)).toBeLessThan(distance(home))
  expect(host.wave).toBeGreaterThan(0)
  expect(other.wave).toBe(0)
  expect(other.tending).toBe(1)
  const rig = createBody(42, ['phone'])
  try {
    rig.rig.pose(t, host)
    const palm = rig.rig.arms[1].chain.end.y
    const back = plan.pairAt(visit.end, visitors, 1024, visit)[0]
    rig.rig.pose(visit.end, back)
    expect(palm).toBeGreaterThan(rig.rig.arms[1].chain.end.y)
    expect(back.tending).toBeGreaterThan(0)
    expect(back.position.clone()).toEqual(plan.at(visit.end, visitors, 1024).position)
  } finally { rig.dispose() }
  expect(plan.welcome(visit.start + plan.group.cycle * 2, visitors, 1024)).toBeUndefined()
})

it('waits for the room, then a late joiner sees the same welcome with the drivers in reverse order', () => {
  const make = () => planGarden(42, LOOK_MIRE, sites, () => .2, () => -.2)!
  const plan = make(), start = 2 - plan.group.phase + plan.group.cycle
  const car = { id: 8, x: plan.eye.x, z: plan.eye.z, y: .8 }
  const cars = [car, { ...car, id: 7, x: car.x + 2 }]
  const sent: CreatureEvent[] = []
  setCreatureRoom({ active: () => true, speaksFor: id => id === car.id, send: e => sent.push(e) })
  try {
    plan.welcome(start, cars, 1024)
    expect(plan.welcome(start + 3, cars, 1024)).toBeUndefined()
    expect(sent).toHaveLength(1)
    const record = decodeCreatureEvent(encodeCreatureEvent(sent[0]))!
    expect(record.who).toBe(car.id)
    const t = (record.start + record.end) / 2
    resetCreatureEvents([record])
    const visit = plan.welcome(record.start, cars, 1024)
    expect(visit).toEqual(record)
    const onTime = plan.pairAt(t, cars, 1024, visit)
    const guest = make(), others = [...cars].reverse()
    resetCreatureEvents([record])
    expect(guest.pairAt(t, others, 1024, guest.welcome(t, others, 1024))).toEqual(onTime)
  } finally { resetCreatureEvents(); setCreatureRoom(undefined) }
})

it('keeps daylight between the hems while exchanging caps', () => {
  const route = planGarden(42, LOOK_MIRE, sites, () => .2, () => -.2)!
  const start = -route.group.phase
  const meet = start + route.meeting
  const before = route.pairAt(start + 10, [], 1024).map(p => p.position.clone())
  const after = route.pairAt(start + 10 + route.group.cycle / 2, [], 1024)
  for (const [i, p] of after.entries()) {
    expect(p.tending).toBe(1)
    expect(Math.hypot(p.position.x - before[1 - i].x, p.position.z - before[1 - i].z)).toBeLessThan(.001)
  }
  for (let t = start; t < start + route.group.cycle; t += .1) {
    const [a, b] = route.pairAt(t, [], 1024)
    expect(a.position.distanceTo(b.position)).toBeGreaterThan(2 * HEM_RADIUS)
  }
  const poses = route.pairAt(meet, [], 1024)
  const towards = poses[1].position.clone().sub(poses[0].position).normalize()
  const up = new Vector3(0, 1, 0)
  for (const detail of ['near', 'phone', 'middle', 'far'] as const) {
    const rims = poses.map((pose, i) => {
      const body = createBody(i ? 42 ^ 0x71ad : 42, [detail])
      const mesh = body.mantle
      body.rig.pose(meet, pose)
      body.root.updateMatrixWorld(true)
      const p = new Vector3(), edge = new Vector3()
      let extent = -Infinity
      const positions = mesh.geometry.attributes.position
      for (let j = 0; j < positions.count; j++) {
        mesh.applyBoneTransform(j, p.fromBufferAttribute(positions, j)).applyAxisAngle(up, pose.yaw)
        const distance = p.dot(towards) * (i ? -1 : 1)
        if (distance > extent) { edge.copy(p); extent = distance }
      }
      body.dispose()
      return edge.add(pose.position)
    })
    // An unsigned distance would also pass if the two rims crossed.
    expect(rims[1].sub(rims[0]).dot(towards)).toBeGreaterThan(0)
  }
})

// The arrival bearing looks for the volcano and water even on this flat test ground.
function flatMire(padX = 0) {
  return { seed: 42, size: 1024, cell: 4, resolution: 257, heights: new Float32Array(257 * 257).fill(.2), settings: { look: LOOK_MIRE }, roads: [],
    trees: new Float32Array(0),
    layout: { spawns: [{ x: padX, z: 0 }], volcano: { x: 0, z: 400 } },
    lava: { lake: null, pools: [], rivers: [] } }
}

it('chooses the garden at the base entrance when the old pad is on the other side of the world', () => {
  const distant = { ...sites[0], x: 450, plants: sites[0].plants.map(p => ({ ...p, x: p.x + 450 })) }
  const data = { ...flatMire(450),
    spaceBases: [{ featured: { x: 0, z: 45, heading: 0, joined: true } }] }
  const grottos = [distant, sites[0]]
  const ctx = { data, sampler: { data, heightAt: () => .2, note() {} }, liquidHeightAt: () => -.2,
    game: { scene: new Scene(), camera: new PerspectiveCamera(), isPaused: false, add() {}, remove() {} },
    garden: { layout: () => grottos, tend() {}, lantern() {} },
  } as unknown as WorldFaunaContext
  const resident = createGardener(ctx)
  try { expect('route' in resident && resident.route?.site).toBe(sites[0]) } finally { resident.dispose() }
})

function mireWorld(seed: number) {
  const settings = settingsForRecipe(PLANETS.find(p => p.id === 'swamp')!)
  const data = sharedTerrain(seed, { ...settings, spaceBases: 2 })
  const sampler = new HeightSampler(data), normal = new Vector3(), trees = forestOccupancy(data)
  const height = (x: number, z: number) => sampler.heightAt(x, z)
  const water = (x: number, z: number) => lavaSurfaceAt(data.lava, x, z, 0)
  const clear = (x: number, z: number, r: number) => !trees.overlaps(x, z, r)
  let layout = buildGrottoLayout(data, height, (x, z) => 1 - sampler.normalAt(x, z, normal).y,
    water, (x, z) => height(x, z) <= water(x, z), worldGrottos.value, worldGrottoSeed.value, worldGrottoDensity.value)
  const game = { scene: new Scene(), camera: new PerspectiveCamera(), isPaused: false, add() {}, remove() {} }
  const ctx = { data, game, sampler, clear, liquidHeightAt: water, arrival: new Arrival(data, sampler, clear),
    grove: { waterAt: water, grottos: layout }, garden: { layout: () => layout, tend() {}, lantern() {} },
  } as unknown as WorldFaunaContext
  return { ctx, height, water, clearLayout() { layout = [] } }
}

it.each([canonicalSeed('swamp'), 90210, 4242, 373048, 1, 7, 17, 31])('keeps every bank plant and capybara route when planting seed %i', async seed => {
  await initPhysics()
  const { ctx, water, height } = mireWorld(seed)
  const { data, sampler, clear, game } = ctx
  const world = new RAPIER.World({ x: 0, y: -9.81, z: 0 })
  const garden = new Grottos(game.scene, world, sampler, game.camera, water, (x, z) => height(x, z) <= water(x, z), true)
  ctx.garden = garden
  ctx.grove = { waterAt: water, grottos: garden.layout() }
  const wild = () => ({
    mushrooms: garden.layout(),
    ...mirePlants(sampler, water, garden.layout()),
    blooms: mireBlooms(sampler, water, garden.layout()),
  })
  const before = structuredClone(wild())
  const alone = planMire({ ...ctx, garden: undefined, arrival: new Arrival(data, sampler, clear) })
  const resident = createGardener(ctx)
  try {
    const home = mireHome(ctx)
    expect(planMire(ctx)).toBe(home.plan)
    expect(home.plan).toEqual(alone)
    for (const p of [...before.plants, alone?.bank, alone?.lawn, alone?.rise]) {
      if (p) expect(home.free(p.x, p.z, 0)).toBe(false)
    }
    // Its bed and the way in stay out from under the lobed plants' leaves (#568).
    for (const p of before.lobes) expect(home.free(p.x + p.radius * .9, p.z, 0)).toBe(false)
    expect(wild()).toEqual(before)
    const site = resident.route?.site
    if (seed === canonicalSeed('swamp')) expect(site && !garden.layout().includes(site)).toBe(true)
    if (!site || garden.layout().includes(site)) return
    expect(site.plants).toHaveLength(7)
    expect(garden.grottoSites()).not.toContain(site)
    for (const p of site.plants) {
      expect(p.y).toBeGreaterThan(water(p.x, p.z))
      expect(home.free(p.x, p.z, 1)).toBe(true)
      expect(garden.footprints?.overlaps(p.x, p.z, .1)).toBe(true)
      expect(ctx.arrival!.sees(p.x, p.z, 6)).toBe(false)
    }
    const view = resident.whereabouts?.('waft', 42)?.about?.().view
    expect(view?.entry).toEqual(resident.route?.entry)
    expect(view?.eye.y).toBeCloseTo(height(view!.eye.x, view!.eye.z) + 1.63)
  } finally {
    resident.dispose()
    garden.dispose()
    world.free()
  }
})

it('plants the same seven caps after a slider settles as for a player joining then', () => {
  const seed = canonicalSeed('swamp'), level = worldLavaAltitude.value
  const { ctx } = mireWorld(seed)
  const wild = ctx.garden!.layout()
  const water = (x: number, z: number) => lavaSurfaceAt(ctx.data.lava, x, z, seaLevel())
  const mount = (initial: typeof wild) => {
    let layout = initial
    const placed = vi.fn(() => true)
    const here = { ...ctx, arrival: new Arrival(ctx.data, ctx.sampler, ctx.clear),
      grove: { waterAt: water, grottos: initial }, liquidHeightAt: water,
      garden: { ...ctx.garden!, layout: () => layout, plantGarden: placed } }
    const bank = planMire(here)
    const resident = createGardener(here)
    return { resident, here, bank, placed, replace(next: typeof wild) { layout = next } }
  }
  let now = 0
  const clock = vi.spyOn(performance, 'now').mockImplementation(() => now)
  let host: ReturnType<typeof mount> | undefined, guest: ReturnType<typeof mount> | undefined
  try {
    snapSeaLevel()
    guest = mount(wild)
    const bed = guest.resident.route!.site
    expect(guest.placed).toHaveBeenCalledOnce()
    // A wild stand occupied this clearing in the old layout. Its old
    // reservation would send the host to a different place.
    params.set(worldLavaAltitude.def.id, level + 1)
    snapSeaLevel()
    host = mount([...wild, bed])
    host.placed.mockClear()
    params.set(worldLavaAltitude.def.id, level)
    host.replace(wild.slice())
    expect(host.resident.whereabouts?.('waft', 42)).toBeUndefined()
    now += 500
    expect(host.resident.route).toBeUndefined()
    snapSeaLevel()
    host.replace(wild)
    expect(host.resident.route).toBeUndefined()
    expect(host.placed).not.toHaveBeenCalled()
    now += 500
    const joined = guest.resident.whereabouts?.('waft', 42)!
    const here = host.resident.whereabouts?.('waft', 42)!
    expect(host.placed).toHaveBeenCalledOnce()
    expect(host.resident.route!.site).toEqual(bed)
    expect(here.about!()).toEqual(joined.about!())
    expect(here).toMatchObject({ x: joined.x, y: joined.y, z: joined.z, herd: joined.herd })
    expect(planMire(host.here)).toBe(host.bank)
  } finally {
    host?.resident.dispose()
    guest?.resident.dispose()
    params.set(worldLavaAltitude.def.id, level)
    snapSeaLevel()
    clock.mockRestore()
  }
})

it('warms both body shaders on one hidden Waft and keeps both gardeners in the meeting view', () => {
  const { ctx } = mireWorld(canonicalSeed('swamp'))
  const systems: System[] = []
  ctx.game.add = system => { systems.push(system); return system }
  const cast = createCast(ctx)!
  try {
    const view = () => cast.whereabouts('waft', 42)!.about!().view!
    const before = view()
    const early = systems.flatMap(s => [...s.precompileLongestMeshes?.() ?? []])
    const mantles = ctx.game.scene.getObjectsByProperty('name', 'Waft folded mantle')
    const hands = ctx.game.scene.getObjectsByProperty('name', 'Waft eyes and hands')
    expect(early[0]?.name).toBe('Waft folded mantle')
    expect(early.filter(mesh => mantles.includes(mesh))).toHaveLength(1)
    expect(early.filter(mesh => hands.includes(mesh))).toHaveLength(1)
    expect(hands.map(mesh => mesh.visible)).toEqual([false, false])
    expect(mantles.map(mesh => mesh.visible)).toEqual([false, false])
    expect(view()).toEqual(before)

    const { x, y, z } = before.eye
    const group = systems.flatMap(s => [...s.farGroups?.() ?? []]).find(g => g.name === 'Waft gardeners')!
    const distant = { x: x + ctx.data.size / 2, y, z }
    ctx.game.camera.position.copy(distant)
    expect(group.unseenFrom([distant])).toBe(true)
    expect(group.unseenFrom([distant, { x: x + ctx.data.size, y, z }])).toBe(false)
    ctx.game.camera.position.set(x, y, z)
    expect(group.unseenFrom([distant])).toBe(false)
    ctx.game.camera.position.copy(distant)
    let ready!: () => void
    const held = group.leave((_, done) => { ready = done; return () => {} })
    for (const mantle of mantles) expect(held.some(mesh => mesh === mantle)).toBe(true)
    expect(held.filter(mesh => mesh.name === 'Waft eyes and hands')).toHaveLength(2)
    expect(held.filter(mesh => mesh.name === 'Waft ground light')).toHaveLength(2)
    cast.living.find(one => one.family.id === 'waft')!.member.update(42)
    expect(mantles.map(mesh => mesh.visible)).toEqual([false, false])
    ready()
    ctx.game.camera.position.set(x, y, z)
    cast.living.find(one => one.family.id === 'waft')!.member.update(42)
    expect(mantles.map(mesh => mesh.visible)).toEqual([true, true])
    expect(hands.map(mesh => mesh.visible)).toEqual([true, true])
  } finally { cast.dispose() }
})

it.each([canonicalSeed('swamp'), 90210, 4242])('locates both gardeners at the requested time before drawing seed %i', seed => {
  const { ctx, height, clearLayout } = mireWorld(seed)
  const cast = createCast(ctx)!
  try {
    const t = 1_800_000_000, first = cast.whereabouts('waft', t)!
    const { x, y, z, hx, hz, tall, herd } = first
    const { entry, eye, aim } = first.about!().view!
    expect([x, y, z, hx, hz, tall, herd![0].x, herd![0].z, entry.x, entry.z,
      eye.x, eye.y, eye.z, aim.x, aim.y, aim.z].every(Number.isFinite)).toBe(true)
    expect(Math.hypot(hx, hz)).toBeCloseTo(1)
    expect(y).toBe(height(x, z))
    expect(tall).toBeGreaterThan(0)
    expect(eye.y).toBeCloseTo(height(eye.x, eye.z) + 1.63)
    const saved = { x, z, companion: { ...herd![0] } }
    const later = cast.whereabouts('waft', t + 24)!
    expect([later.x, later.z]).not.toEqual([x, z])
    expect({ x: first.x, z: first.z, companion: first.herd![0] }).toEqual(saved)
    expect(cast.whereabouts('waft', t)).toMatchObject({ x, y, z, hx, hz, tall, herd })
    clearLayout()
    expect(cast.whereabouts('waft', t)).toBeUndefined()
  } finally { cast.dispose() }
})

it('keeps the live pair on the wildlife list across the seam while out of sight and removes both on disposal', () => {
  const before = wildlifeSourceCount()
  const data = flatMire()
  const game = { scene: new Scene(), camera: new PerspectiveCamera(), isPaused: false, add() {}, remove() {} }
  game.camera.position.z = 400
  let layout = sites
  const ctx = { data, game, sampler: { data, heightAt: () => .2, note() {} }, liquidHeightAt: () => -.2,
    garden: { layout: () => layout, tend() {}, lantern() {} },
  } as unknown as WorldFaunaContext
  const resident = createGardener(ctx)
  const clock = vi.spyOn(sky, 'dayNow')
  const range = faunaRange.value
  function nearby() {
    const seen: Vector3[] = []
    forEachWildlifeNear(data.size, 0, 12, (x, y, z, radius, buffer, id, label) => {
      if (id !== 'waft') return
      expect(radius).toBeGreaterThan(0)
      expect(buffer).toBeGreaterThan(radius)
      expect(label).toBeTruthy()
      seen.push(new Vector3(x, y, z))
    }, data.size)
    return seen
  }
  try {
    const route = planGarden(data.seed, LOOK_MIRE, sites, () => .2, () => -.2)!
    expect(resident.whereabouts?.('capybara', 4)).toBeUndefined()
    const ranges: number[] = []
    forEachWildlife((_x, _y, _z, _radius, _buffer, id, _label, _admirable, notices) => {
      if (id === 'waft') ranges.push(notices)
    })
    expect(ranges).toEqual([VISIT_FAR, VISIT_FAR])
    expect(wildlifeCompanyAt(data.size, 0, data.size)).toBe(true)
    for (const t of [4, route.meeting, 4 + route.group.cycle / 2]) {
      const time = t - route.group.phase
      clock.mockReturnValue(time)
      resident.update(t)
      const positions = route.pairAt(time, [], data.size).map(p => p.position.clone())
      expect(nearby()).toEqual(positions)
      expect(nearby()).toEqual(positions)
    }
    params.set(faunaRange.def.id, 0)
    expect(nearby()).toEqual([])
    expect(wildlifeCompanyAt(data.size, 0, data.size)).toBe(false)
    params.set(faunaRange.def.id, range)
    expect(nearby()).toHaveLength(2)
    layout = []
    expect(nearby()).toEqual([])
    expect(resident.whereabouts?.('waft', 4)).toBeUndefined()
    layout = sites
    expect(resident.whereabouts?.('waft', 4)).toBeDefined()
    expect(nearby()).toHaveLength(2)
  } finally {
    params.set(faunaRange.def.id, range)
    clock.mockRestore()
    resident.dispose()
  }
  expect(wildlifeSourceCount()).toBe(before)
  expect(resident.whereabouts?.('waft', 4)).toBeUndefined()
})

it('keeps both pools of light above a crease in the drawn ground', () => {
  const data = flatMire(), scene = new Scene()
  const ridge = (x: number, z: number) => .4 - Math.abs(x + z) * .08
  const resident = createGardener({
    data, game: { scene, camera: new PerspectiveCamera(), add() {}, remove() {} },
    sampler: { data, heightAt: () => .2, note() {} }, liquidHeightAt: () => -.2,
    drawnGround: { heightAt: ridge, patchAt: () => true },
    garden: { layout: () => sites, tend() {}, lantern() {} },
  } as unknown as WorldFaunaContext)
  try {
    resident.update(0)
    const pools = scene.children.filter(o => o.name === 'Waft ground light') as Mesh[]
    expect(pools).toHaveLength(2)
    for (const pool of pools) {
      expect(pool.material).toMatchObject({ blending: AdditiveBlending, depthWrite: false })
      const p = pool.geometry.getAttribute('position')
      pool.updateMatrixWorld()
      const point = new Vector3()
      for (let i = 0; i < p.count; i++) {
        point.fromBufferAttribute(p, i).applyMatrix4(pool.matrixWorld)
        expect(point.y).toBeGreaterThan(ridge(point.x, point.z))
      }
    }
  } finally { resident.dispose() }
})

it('holds the pose and light through a pause, then removes the gardener with the world', () => {
  const scene = new Scene(), game = { scene, camera: new PerspectiveCamera(), isPaused: false, add() {}, remove() {} }
  const lights = [new Vector3(), new Vector3()]
  const data = flatMire()
  const ctx = { data,
    game, sampler: { data, heightAt: () => .2, note() {} }, liquidHeightAt: () => -.2,
    garden: { layout: () => sites, tend() {}, lantern(x: number, y: number, z: number, _strength: number, index: number) { lights[index].set(x, y, z) } },
  } as unknown as WorldFaunaContext
  const resident = createGardener(ctx)
  const bodies = ['Waft', 'Waft companion'].map(name => scene.getObjectByName(name)!)
  const mantles = bodies.map(body => body.getObjectByName('Waft folded mantle') as SkinnedMesh)
  function snapshot() {
    scene.updateMatrixWorld(true)
    return {
      joints: mantles.flatMap(m => m.skeleton.bones.map(b => b.matrixWorld.toArray())),
      patches: lights.map(point => point.toArray()),
    }
  }
  const clock = vi.spyOn(sky, 'dayNow')
  try {
    for (const [range, time] of [[45, 220], [400, 280]]) {
      game.camera.position.set(0, 2, range)
      clock.mockReturnValue(time)
      resident.update(time)
      const before = snapshot()
      const distant = mantles.map(m => m.geometry)
      expect(mantles.every(m => m.visible)).toBe(range === 45)

      // The room runs on while this player brings the camera close.
      game.isPaused = true
      clock.mockReturnValue(time + 5)
      game.camera.position.z = 2
      resident.update(time)
      const paused = snapshot()
      const close = mantles.map(m => m.geometry)
      expect(mantles.every(m => m.visible)).toBe(true)
      if (range === 45) {
        expect(paused).toEqual(before)
        expect(close[0]).not.toBe(distant[0])
      }
      for (const patch of lights) {
        expect(sites[0].plants.some(p => Math.hypot(p.x - patch.x, p.z - patch.z) < .8)).toBe(true)
      }
      // Replaying the paused instant in play must give the same joints
      // and detail, even if the last minute was entirely out of sight.
      game.isPaused = false
      clock.mockReturnValue(time)
      resident.update(time + .001)
      expect(snapshot()).toEqual(paused)
      for (const [i, mantle] of mantles.entries()) expect(mantle.geometry).toBe(close[i])
    }
  } finally {
    clock.mockRestore()
    resident.dispose()
  }
  expect(scene.children).toHaveLength(0)
})

it('draws the eyes and translucent petals in headlights without turning the pupils grey', () => {
  const body = createBody(51, ['near'])
  // The offline builder has no device to ask how many joint matrices fit.
  const builder = NodeBuilder.prototype as NodeBuilder & { getUniformBufferLimit(): number }
  const limit = vi.spyOn(builder, 'getUniformBufferLimit').mockReturnValue(65536)
  try {
    const groundBoost = new RegExp('1\\.0, ' + LAMP_DARK_GAIN_MAX + '\\.0 \\)')
    for (const [name, Builder] of [['wgsl', WGSLNodeBuilder], ['glsl', GLSLNodeBuilder]] as const) {
      for (const mesh of [body.inner, body.mantle]) {
        const { vertex, fragment } = buildStages(mesh, Builder, [new HeadlightSpot(0xffffff, 1, 50)])
        expect(shaderScopeErrors(vertex, fragment, name), mesh.name).toEqual([])
        if (name === 'wgsl') expect(fragment).not.toMatch(groundBoost)
      }
    }
  } finally {
    limit.mockRestore()
    body.dispose()
  }
})

describe('the Waft on the stand', () => {
  it('keeps the steadying fingertip on the drawn cap while the other hand brushes', () => {
    const study = createWaftStudy(51, 'near')
    const cap = study.root.getObjectByName('Mushroom')!
    const steady = study.root.getObjectByName('Left hand')!.children[0]
    const brush = study.root.getObjectByName('Right hand')!.children[0]
    const ray = new Raycaster()
    ray.ray.direction.set(0, -1, 0)
    try {
      const gap = (pad: typeof steady) => {
        pad.getWorldPosition(ray.ray.origin)
        ray.ray.origin.y += .5
        const [hit] = ray.intersectObject(cap)
        expect(hit).toBeDefined()
        return hit.distance - .5
      }
      let touches = false, clears = false
      for (let t = 9; t <= 17; t += .25) {
        study.update(t)
        study.root.updateMatrixWorld(true)
        // A gap or penetration wider than the fingertip reads as a missed touch.
        expect(Math.abs(gap(steady))).toBeLessThan(.035)
        const distance = gap(brush)
        expect(distance).toBeGreaterThan(-.035)
        if (distance < .035) touches = true
        if (distance > .035) clears = true
      }
      expect(touches && clears).toBe(true)
    } finally { study.dispose() }
  })

  it('keeps the same body and working hands as detail changes and releases the mantle', () => {
    let expected: number[] | undefined
    for (const detail of ['near', 'phone', 'middle', 'far'] as const) {
      const study = createWaftStudy(51, detail)
      const mesh = study.root.getObjectByName('Waft eyes and hands') as SkinnedMesh
      const mantle = study.root.getObjectByName('Waft folded mantle') as SkinnedMesh
      try {
        expect(trackedAcrossWater().has(mantle)).toBe(true)
        for (const m of [mesh, mantle]) {
          const a = m.geometry.attributes
          for (let i = 0; i < a.position.count; i++) {
            let sum = 0
            for (let k = 0; k < 4; k++) {
              const index = a.skinIndex.getComponent(i, k)
              if (!m.skeleton.bones[index]) throw Error('Missing joint at ' + i)
              sum += a.skinWeight.getComponent(i, k)
            }
            if (!(Math.abs(sum - 1) < .00001)) throw Error('Detached skin at ' + i)
          }
        }
        const point = new Vector3()
        function read(t: number) {
          study.update(t)
          study.root.updateMatrixWorld(true)
          const joints = mesh.skeleton.bones.flatMap(b => b.matrixWorld.toArray())
          for (const m of [mesh, mantle]) {
            const a = m.geometry.attributes.position
            for (let i = 0; i < a.count; i++) {
              m.applyBoneTransform(i, point.fromBufferAttribute(a, i)).applyMatrix4(m.matrixWorld)
              if (!Number.isFinite(point.lengthSq()) || point.y < 0) throw Error('Broken pose at ' + t)
            }
          }
          return joints
        }
        const tending = read(12)
        if (expected) expect(tending).toEqual(expected)
        expected = tending
        expect(read(23)).not.toEqual(tending)
        expect(read(12)).toEqual(tending)
      } finally { study.dispose() }
      expect(trackedAcrossWater().has(mantle)).toBe(false)
    }
  })
})
