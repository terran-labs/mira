/**
 * Issue 863, the Rust tumblers and Dust skimmers of Ares. What a player would see as a bug: an
 * animal on a road, a pad or a base, in the sea or under the sand; one that jumps from place to
 * place; a ball that spins while half open or opens with its feet in the air; a skimmer with a
 * wing tip in the dune; an animal that is somewhere else for another player; animals that keep
 * moving in a paused game; and a world left holding animals after it is torn down.
 */
import { afterEach, describe, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import type { Game } from '../../src/core/Game'
import { qualityProfile } from '../../src/core/quality'
import { params } from '../../shared/params'
import { settingsForRecipe } from '../../src/world/planetMap'
import { PLANETS } from '../../src/world/planetRecipes'
import { setDayClock } from '../../src/world/sky/dayCycle'
import { SPAWN_FLAT_RADIUS } from '../../src/world/terrain/generate'
import { ROAD_FLAT_HALF } from '../../src/world/terrain/roadConstants'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { disturbanceListeners } from '../../src/world/disturbance'
import { wildlifeSourceCount, forEachWildlife } from '../../src/world/wildlifeRegistry'
import { Arrival } from '../../src/world/creatures/arrival'
import { ARES_CAST, aresKeepOut, createAresFauna } from '../../src/world/creatures/aresFauna'
import { planAres, SKIMMERS, TUMBLERS, type AresWorld } from '../../src/world/creatures/aresFauna/plan'
import { newSkimmerState, newTumblerState, skimmerPose, tumblerPose } from '../../src/world/creatures/aresFauna/pose'
import { wrapDelta } from '../../shared/wrap'
import { sharedTerrain } from './sharedTerrain'

const SEEDS = [373048, 1, 4242, 90210]
const START = 1_800_000_000
const ares = PLANETS.find(recipe => recipe.id === 'ares')!

afterEach(() => { setDayClock(() => Date.now() / 1000); params.set(qualityProfile.def.id, 0) })

function worldOf(seed: number) {
  const data = sharedTerrain(seed, settingsForRecipe(ares)), sampler = new HeightSampler(data)
  const ground = (x: number, z: number) => sampler.heightAt(x, z)
  const clear = aresKeepOut(data)
  const world: AresWorld = { seed, ground, liquid: () => 0, clear, windX: data.layout.windX, windZ: data.layout.windZ }
  return { data, sampler, ground, clear, world, pad: data.layout.spawns[0] }
}

/** The family built with the room clock at `at`. Profile 1 is the phone's, 2 the desktop's. */
function build(seed: number, profile = 2, at = START) {
  const { data, sampler, ground } = worldOf(seed)
  params.set(qualityProfile.def.id, profile)
  const scene = new THREE.Scene(), camera = new THREE.PerspectiveCamera()
  const game = { scene, camera, isPaused: false }
  const clock = { now: at }
  setDayClock(() => clock.now)
  const fauna = createAresFauna({ data, game: game as unknown as Game, sampler, liquidHeightAt: () => 0 })
  const roots = () => scene.getObjectByName('Ares wildlife')!.children.filter(node => !(node as THREE.Mesh).isMesh && /tumbler|skimmer/.test(node.name))
  /** Every bone matrix of every animal, as drawn. */
  const drawn = () => {
    scene.updateMatrixWorld(true)
    const out: number[] = []
    for (const mesh of scene.getObjectsByProperty('isSkinnedMesh', true) as THREE.SkinnedMesh[]) {
      if (mesh.name === 'Wildlife warm-up') continue
      for (const bone of mesh.skeleton.bones) out.push(...bone.matrixWorld.elements)
    }
    return out
  }
  return { data, scene, camera, game, clock, fauna, ground, roots, drawn }
}

describe.each(SEEDS)('the Ares residents planned on seed %i', seed => {
  const { ground, clear, world, pad } = worldOf(seed)
  const plan = planAres(world, pad)!, again = planAres(world, pad)!

  it('finds open desert to live on, the same for two clients', () => {
    expect(plan, 'a playground near the pad').toBeDefined()
    expect(JSON.stringify(again)).toBe(JSON.stringify(plan))
    expect(plan.cycle).toBeGreaterThan(60)
    expect(Number.isFinite(plan.cycle)).toBe(true)
  })

  it('moves every tumbler without a jump, on dry sand, off roads, pads and bases, a ball only while it rolls', () => {
    const dt = .1, steps = Math.ceil(plan.cycle / dt) + 20
    const now = Array.from({ length: TUMBLERS }, newTumblerState), twin = newTumblerState()
    const was = now.map(() => ({ x: 0, z: 0, roll: 0, set: false }))
    for (let f = 0; f < steps; f++) {
      const t = START + f * dt
      for (let i = 0; i < TUMBLERS; i++) {
        const s = tumblerPose(plan, i, t, ground, now[i]), label = `tumbler ${i}, seed ${seed}, t +${(f * dt).toFixed(1)} (step ${s.segment})`
        for (const value of Object.values(s)) if (!Number.isFinite(value)) throw Error(`Non-finite pose, ${label}`)
        tumblerPose(again, i, t, ground, twin)
        if (twin.x !== s.x || twin.z !== s.z || twin.roll !== s.roll || twin.curl !== s.curl || twin.yaw !== s.yaw) throw Error(`Two clients disagree, ${label}`)
        if (s.y !== ground(s.x, s.z)) throw Error(`Off the ground, ${label}`)
        if (!(s.y > 1)) throw Error(`In or at the sea, ${label}`)
        if (!clear(s.x, s.z, 0)) throw Error(`On a road, a pad or a base at ${s.x.toFixed(1)}, ${s.z.toFixed(1)}, ${label}`)
        if (Math.hypot(s.x - plan.site.x, s.z - plan.site.z) > plan.site.radius) throw Error(`Outside its playground, ${label}`)
        const before = was[i]
        if (before.set) {
          const moved = Math.hypot(s.x - before.x, s.z - before.z)
          if (moved > 1) throw Error(`Jumped ${moved.toFixed(2)} m in a tenth of a second, ${label}`)
          // It spins only as a whole ball.
          if (Math.abs(s.roll - before.roll) > 1e-6 && Math.abs(s.roll - before.roll) < 3 && s.curl < .999) throw Error(`Spinning while open (curl ${s.curl.toFixed(3)}), ${label}`)
        }
        // It opens only on a whole turn, so its feet unfold under it.
        if (s.curl < .98) {
          const off = Math.abs(Math.atan2(Math.sin(s.roll), Math.cos(s.roll)))
          if (off > 1e-6) throw Error(`Opening ${off.toFixed(4)} rad off a whole turn, ${label}`)
        }
        before.x = s.x; before.z = s.z; before.roll = s.roll; before.set = true
      }
      // Balls at rest in the pile touch; they never overlap.
      for (let a = 0; a < TUMBLERS; a++) for (let b = a + 1; b < TUMBLERS; b++) {
        if (now[a].piled < .99 || now[b].piled < .99) continue
        const apart = Math.hypot(now[a].x - now[b].x, now[a].z - now[b].z)
        if (apart < .49) throw Error(`Balls ${a} and ${b} lie ${apart.toFixed(2)} m apart in the pile, seed ${seed}, t +${(f * dt).toFixed(1)}`)
      }
    }
  })

  it('flies every skimmer without a jump, clear of the sand, and rings them at night all facing in', () => {
    const dt = .1, steps = Math.ceil(plan.cycle / dt) + 20
    const s = newSkimmerState(), twin = newSkimmerState()
    for (let j = 0; j < SKIMMERS; j++) {
      // By day, through dusk (the hour sweeping from 17.5 to 19 over the round), and at night.
      for (const sky of ['day', 'dusk', 'night'] as const) {
        let bx = 0, bz = 0, set = false
        for (let f = 0; f < steps; f++) {
          const t = START + f * dt
          const hour = sky === 'day' ? 12 : sky === 'night' ? 1 : 17.5 + 1.5 * f / steps
          skimmerPose(plan, j, t, hour, ground, s)
          const label = `skimmer ${j}, ${sky}, seed ${seed}, t +${(f * dt).toFixed(1)}`
          for (const value of Object.values(s)) if (!Number.isFinite(value)) throw Error(`Non-finite pose, ${label}`)
          skimmerPose(again, j, t, hour, ground, twin)
          if (twin.x !== s.x || twin.y !== s.y || twin.z !== s.z || twin.yaw !== s.yaw) throw Error(`Two clients disagree, ${label}`)
          if (Math.hypot(s.x - plan.site.x, s.z - plan.site.z) > plan.site.radius) throw Error(`Outside its playground, ${label}`)
          if (!clear(s.x, s.z, 0)) throw Error(`Over a road, a pad or a base, ${label}`)
          const under = s.y - ground(s.x, s.z)
          if (under < -1e-6) throw Error(`Under the sand by ${(-under).toFixed(2)} m, ${label}`)
          // The low wing tip, a metre out, stays above the sand under the body.
          if (s.settle < 1 && under < Math.abs(Math.sin(s.bank)) * 1.01 + .1 * (1 - s.settle)) throw Error(`A wing tip in the sand (bank ${s.bank.toFixed(2)}, ${under.toFixed(2)} m up), ${label}`)
          if (set && Math.hypot(s.x - bx, s.z - bz) > 3) throw Error(`Jumped ${Math.hypot(s.x - bx, s.z - bz).toFixed(2)} m in a tenth of a second, ${label}`)
          bx = s.x; bz = s.z; set = true
        }
      }
    }
    const ring = Array.from({ length: SKIMMERS }, (_, j) => ({ ...skimmerPose(plan, j, START, 1, ground, newSkimmerState()) }))
    for (const [j, one] of ring.entries()) {
      expect(one.settle, `skimmer ${j} settled`).toBe(1)
      const inX = plan.site.x - one.x, inZ = plan.site.z - one.z, d = Math.hypot(inX, inZ)
      // Local +X is forward: the heading's own direction, against the way to the middle.
      expect((Math.cos(one.yaw) * inX - Math.sin(one.yaw) * inZ) / d, `skimmer ${j} faces in`).toBeGreaterThan(.99)
      for (const other of ring.slice(j + 1)) expect(Math.hypot(one.x - other.x, one.z - other.z), 'room between settled skimmers').toBeGreaterThan(2.1)
    }
  })
})

describe.each(SEEDS)('the Ares residents drawn on seed %i', seed => {
  it('is offered only to Ares, within its budgets, and leaves nothing behind', () => {
    const sources = wildlifeSourceCount(), listeners = disturbanceListeners()
    const { data, scene, camera, fauna, roots, clock } = build(seed)
    try {
      expect(ARES_CAST.matches(data)).toBe(true)
      expect(ARES_CAST.matches({ settings: { ...data.settings, look: 0 } })).toBe(false)
      expect(fauna.plan, 'a plan').toBeDefined()
      const animals = roots()
      expect(animals.length).toBe(TUMBLERS + SKIMMERS)
      for (const kind of ['tumbler', 'skimmer'] as const) {
        expect(fauna.triangles[kind][0], `${kind} near triangles`).toBeLessThanOrEqual(6000)
        expect(fauna.triangles[kind][1], `${kind} middle triangles`).toBeLessThanOrEqual(1600)
        expect(fauna.triangles[kind][2], `${kind} far triangles`).toBeLessThanOrEqual(400)
        expect(fauna.triangles[kind][2], `${kind} far triangles`).toBeGreaterThan(0)
      }
      camera.position.copy(animals[0].position).add(new THREE.Vector3(0, 1, 2))
      fauna.update(1); clock.now += .1; fauna.update(1.1)
      const visible = (scene.getObjectsByProperty('isSkinnedMesh', true) as THREE.SkinnedMesh[]).filter(mesh => mesh.visible)
      expect(visible.length, 'draws').toBeGreaterThan(0)
      // Eight animals at two draws each at most.
      expect(visible.length, 'draws').toBeLessThanOrEqual(16)
      let seen = 0
      forEachWildlife((x, y, z) => { if (Number.isFinite(x + y + z)) seen++ })
      expect(seen, 'animals the bots are told of').toBe(TUMBLERS + SKIMMERS)
      expect(wildlifeSourceCount()).toBe(sources + 1)
    } finally { fauna.dispose() }
    expect(wildlifeSourceCount(), 'wildlife sources after dispose').toBe(sources)
    expect(disturbanceListeners(), 'listeners after dispose').toBe(listeners)
    expect(scene.getObjectByName('Ares wildlife'), 'scene after dispose').toBeUndefined()
    expect(scene.getObjectsByProperty('isSkinnedMesh', true).length, 'meshes after dispose').toBe(0)
  })

  it('puts every animal in the same place for a phone and a desktop looking from different sides', () => {
    const places = (profile: number, side: number) => {
      const world = build(seed, profile)
      try {
        const site = world.fauna.plan!.site
        world.camera.position.set(site.x + side * 30, world.ground(site.x, site.z) + 6, site.z - side * 20)
        let seconds = 1
        for (let i = 0; i < 30; i++) { world.fauna.update(seconds += .1); world.clock.now += .1 }
        return world.roots().map(node => [node.position.x, node.position.y, node.position.z, node.rotation.y])
      } finally { world.fauna.dispose() }
    }
    expect(places(1, 1)).toEqual(places(2, -1))
  })

  it('holds perfectly still while the game is paused or the clock is stopped', () => {
    const { camera, game, clock, fauna, roots, drawn } = build(seed)
    try {
      camera.position.copy(roots()[0].position).add(new THREE.Vector3(3, 1.5, 3))
      let seconds = 1
      for (let i = 0; i < 20; i++) { fauna.update(seconds += .05); clock.now += .05 }
      const before = drawn()
      for (const value of before) if (!Number.isFinite(value)) throw Error(`Non-finite bone matrix, seed ${seed}`)
      // An Ultra Shot redraw: game time stands still while the room clock runs on.
      for (let i = 0; i < 5; i++) { clock.now += 1.7; fauna.update(seconds) }
      expect(drawn(), 'clock stopped').toEqual(before)
      game.isPaused = true
      for (let i = 0; i < 5; i++) { clock.now += 1.7; fauna.update(seconds += .05) }
      expect(drawn(), 'paused').toEqual(before)
      game.isPaused = false
      for (let i = 0; i < 3; i++) { fauna.update(seconds += .05); clock.now += .05 }
      expect(drawn(), 'moving again').not.toEqual(before)
    } finally { fauna.dispose() }
  })

  it('never lets a look or an escort move a tumbler, and keeps an escorting skimmer on its own ground', () => {
    const world = build(seed)
    try {
      const plan = world.fauna.plan!, site = plan.site
      // A vehicle crossing the playground at 8 m/s, which the camera stands in for.
      let seconds = 1
      const state = newTumblerState()
      for (let i = 0; i < 300; i++) {
        const along = -40 + i * .8
        world.camera.position.set(site.x + along, world.ground(site.x + along, site.z + 6) + 1.2, site.z + 6)
        world.fauna.update(seconds += .1); world.clock.now += .1
        const animals = world.roots()
        for (let m = 0; m < TUMBLERS; m++) {
          tumblerPose(plan, m, world.clock.now - .1, world.ground, state)
          const node = animals[m]
          if (Math.hypot(node.position.x - state.x, node.position.z - state.z) > .6) throw Error(`A passing vehicle moved tumbler ${m} by ${Math.hypot(node.position.x - state.x, node.position.z - state.z).toFixed(2)} m, seed ${seed}`)
        }
        for (let j = 0; j < SKIMMERS; j++) {
          const p = animals[TUMBLERS + j].position
          if (!Number.isFinite(p.x + p.y + p.z)) throw Error(`Non-finite skimmer ${j}, seed ${seed}`)
          if (Math.hypot(p.x - site.x, p.z - site.z) > site.radius) throw Error(`Escorting skimmer ${j} left its playground, seed ${seed}`)
          if (p.y < world.ground(p.x, p.z) - 1e-6) throw Error(`Escorting skimmer ${j} under the sand, seed ${seed}`)
        }
      }
    } finally { world.fauna.dispose() }
  })
})

// The home in the first view (#863) lies between the pad, the roads and the way a vehicle drives off. The tumblers kept to their
// 17 m, but the skimmers circle the tumblers' line and not the middle, so they reached 28 m: at two of these starts they flew
// over a road's verge. A choice that read the distance to the road at the middle of the home alone took seven more such places: the
// world knows that distance only beside a road. Two hours of each, because their circles and the round never line up twice.
it('keeps every animal of the home in the first view off the pads, the verges and the way ahead, wing tips included', () => {
  const faults: string[] = []
  let homes = 0
  for (const seed of [373048, 4242, 90210, 1, 2, 7, 13, 41, 77, 1009, 349433, 894493]) {
    const { data, sampler, ground } = worldOf(seed), { size } = data, arrival = new Arrival(data, sampler)
    setDayClock(() => START)
    const fauna = createAresFauna({ data, arrival, sampler, liquidHeightAt: () => 0, game: { scene: new THREE.Scene(), camera: new THREE.PerspectiveCamera(), isPaused: false } as unknown as Game })
    const plan = fauna.plan
    fauna.dispose()
    if (!arrival.taken || !plan) continue
    homes++
    const n = data.resolution, half = size / 2
    const roadAt = (x: number, z: number) => {
      const u = (wrapDelta(0, x, size) + half) / data.cell, v = (wrapDelta(0, z, size) + half) / data.cell, i = Math.floor(u), j = Math.floor(v), a = u - i, b = v - j
      const at = (p: number, q: number) => data.roadDist[Math.min(n - 1, q) * n + Math.min(n - 1, p)]
      return (at(i, j) * (1 - a) + at(i + 1, j) * a) * (1 - b) + (at(i, j + 1) * (1 - a) + at(i + 1, j + 1) * a) * b
    }
    const pads = [arrival, ...data.layout.spawns], tumbler = newTumblerState(), skimmer = newSkimmerState()
    const least = { verge: Infinity, pad: Infinity, 'first path': Infinity }
    // Half a wing span, and a tumbler from its middle to its nose, metres.
    const look = (x: number, z: number, body: number) => {
      least.verge = Math.min(least.verge, roadAt(x, z) - body - ROAD_FLAT_HALF)
      for (const pad of pads) least.pad = Math.min(least.pad, Math.hypot(wrapDelta(pad.x, x, size), wrapDelta(pad.z, z, size)) - body - SPAWN_FLAT_RADIUS)
      const dx = wrapDelta(arrival.x, x, size), dz = wrapDelta(arrival.z, z, size)
      if (dx * arrival.hx + dz * arrival.hz > 0) least['first path'] = Math.min(least['first path'], Math.abs(dz * arrival.hx - dx * arrival.hz) - body - 4)
    }
    for (let t = START; t < START + 7200; t += .5) {
      for (let i = 0; i < TUMBLERS; i++) { tumblerPose(plan, i, t, ground, tumbler); look(tumbler.x, tumbler.z, .65) }
      for (let j = 0; j < SKIMMERS; j++) { skimmerPose(plan, j, t, 12, ground, skimmer); look(skimmer.x, skimmer.z, 1.07) }
    }
    for (const [what, spare] of Object.entries(least)) if (spare < 0) faults.push(`seed ${seed}: ${(-spare).toFixed(1)} m over the ${what}`)
  }
  expect(faults).toEqual([])
  expect(homes, 'starts with a home in the first view').toBeGreaterThanOrEqual(4)
}, 60_000)
