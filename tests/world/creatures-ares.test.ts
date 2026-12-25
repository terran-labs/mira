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
import { HeightSampler } from '../../src/world/terrain/sampler'
import { disturbanceListeners } from '../../src/world/disturbance'
import { wildlifeSourceCount, forEachWildlife } from '../../src/world/wildlifeRegistry'
import { ARES_CAST, aresKeepOut, createAresFauna } from '../../src/world/creatures/aresFauna'
import { ARES_SMALL, planAres, SKIMMERS, smallSite, TUMBLERS, type AresWorld } from '../../src/world/creatures/aresFauna/plan'
import { newSkimmerState, newTumblerState, skimmerPose, tumblerPose } from '../../src/world/creatures/aresFauna/pose'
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

// The playground in sight of the start is ringed by the pad, the road and the way a vehicle drives off (#863). The skimmers once
// reached 28 m from the middle of a ground that promised 17, and flew over a road's verge.
describe.each(SEEDS)('the small playground on seed %i', seed => {
  it('holds every animal, wing tips included, day and night, and no skimmer flies through a tumbler', () => {
    const { ground, world, pad } = worldOf(seed)
    // Anywhere the ground will have it: what is held is the round, not the place.
    let site: ReturnType<typeof smallSite>
    for (let i = 0; i < 400 && !site; i++) site = smallSite(world, pad.x + 60 + (i % 20) * 11, pad.z - 100 + Math.floor(i / 20) * 11)
    expect(site, 'room for one near the pad').toBeDefined()
    const plan = planAres(world, pad, site)!
    expect(plan.small).toBe(true)
    // Half a wing span, and a tumbler from its middle to its nose, metres, with a little over.
    const wing = 1.1, nose = .65
    const tumblers = Array.from({ length: TUMBLERS }, newTumblerState), skimmers = Array.from({ length: SKIMMERS }, newSkimmerState)
    const from = (s: { x: number; z: number }) => Math.hypot(s.x - plan.site.x, s.z - plan.site.z)
    for (let f = 0; f < 6000; f++) {
      const t = START + f * .25, sky = f % 3
      const hour = sky === 0 ? 12 : sky === 1 ? 1 : 17.5 + 1.5 * f / 6000
      tumblers.forEach((s, i) => tumblerPose(plan, i, t, ground, s))
      skimmers.forEach((s, j) => skimmerPose(plan, j, t, hour, ground, s))
      for (const s of tumblers) if (from(s) + nose > ARES_SMALL - 5) throw Error(`A tumbler ${from(s).toFixed(1)} m out at +${f / 4} s`)
      for (const s of skimmers) {
        if (from(s) + wing > ARES_SMALL) throw Error(`A skimmer ${from(s).toFixed(1)} m out at +${f / 4} s, hour ${hour.toFixed(1)}`)
        // Not at dusk: each then glides once across to where it settles.
        if (sky < 2) for (const other of tumblers) if (Math.hypot(s.x - other.x, s.z - other.z) < wing + nose) throw Error(`A skimmer through a tumbler at +${f / 4} s, hour ${hour}`)
      }
      for (let a = 0; a < SKIMMERS; a++) for (let b = 0; b < a; b++) if (sky < 2 && Math.hypot(skimmers[a].x - skimmers[b].x, skimmers[a].z - skimmers[b].z) < 2 * wing) throw Error(`Two skimmers touch at +${f / 4} s`)
      // Two whole tumblers never share a place either.
      for (let a = 0; a < TUMBLERS; a++) for (let b = 0; b < a; b++) if (Math.hypot(tumblers[a].x - tumblers[b].x, tumblers[a].z - tumblers[b].z) < .5) throw Error(`Tumblers ${a} and ${b} overlap at +${f / 4} s`)
    }
  })
})
