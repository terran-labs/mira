/**
 * Issue 863, the Rust tumblers and Dust skimmers of Ares. What a player would see as a bug: an
 * animal on a road, a pad or a base, in the sea or under the sand; one that jumps from place to
 * place; a ball that spins while half open or opens with its feet in the air; a skimmer with a
 * wing tip in the dune; an animal that is somewhere else for another player; animals that keep
 * moving in a paused game; and a world left holding animals after it is torn down.
 */
import { afterEach, describe, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import { CREATURE_PLANS, ESCORT_SECONDS, decodeCreatureEvent, encodeCreatureEvent, type CreatureEvent } from '../../shared/creatureEvents'
import { receiveCreatureEvent, resetCreatureEvents, setCreatureRoom, takeCreatureEvent } from '../../src/world/creatures/events'
import { canonicalSeed } from '../../shared/publicWorldIdentity'
import { WildlifeAvoidBuffer } from '../../src/bots/mind/wildlifeSteer'
import { forEachWildlifeMark, wildlifeMarkSourceCount } from '../../src/world/wildlifeMarks'
import { SceneryOccupancy } from '../../src/world/terrain/sceneryOccupancy'
import { plantMarsRocks } from '../../src/world/terrain/marsRockLayout'
import { Arrival } from '../../src/world/creatures/arrival'
import type { Game, System } from '../../src/core/Game'
import { qualityProfile } from '../../src/core/quality'
import { faunaDetail, faunaRange } from '../../shared/faunaParams'
import { params } from '../../shared/params'
import { settingsForRecipe } from '../../src/world/planetMap'
import { PLANETS } from '../../src/world/planetRecipes'
import { effectiveDayLength, setDayClock } from '../../src/world/sky/dayCycle'
import { setVehicleDeflector, setWorldVehicles } from '../../src/world/people'
import { hourWhere } from '../../src/world/sky/hourWhere'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { disturbanceListeners } from '../../src/world/disturbance'
import { wildlifeClearanceRay, wildlifeSourceCount, forEachWildlife } from '../../src/world/wildlifeRegistry'
import { ARES_CAST, aresKeepOut, createAresFauna } from '../../src/world/creatures/aresFauna'
import { ARES, planAres, SKIMMERS, TUMBLERS, type AresWorld } from '../../src/world/creatures/aresFauna/plan'
import { newSkimmerState, newTumblerState, skimmerPose, tumblerPose } from '../../src/world/creatures/aresFauna/pose'
import { overfly } from '../../src/world/creatures/aresFauna/traffic'
import { sharedTerrain } from './sharedTerrain'

const SEEDS = [canonicalSeed('ares'), 1, 4242, 90210]
const START = 1_800_000_000
const ares = PLANETS.find(recipe => recipe.id === 'ares')!

const sea = Number(ares.values['world.lavaAltitude'])

afterEach(() => { setDayClock(() => Date.now() / 1000); params.set(qualityProfile.def.id, 0) })

function worldOf(seed: number) {
  const data = sharedTerrain(seed, settingsForRecipe(ares)), sampler = new HeightSampler(data)
  const ground = (x: number, z: number) => sampler.heightAt(x, z)
  const pad = new Arrival(data, sampler)
  const clear = aresKeepOut(data, (x, z, r) => pad.open(x, z, r))
  const world: AresWorld = { seed, ground, liquid: () => sea, clear, windX: data.layout.windX, windZ: data.layout.windZ }
  return { data, sampler, ground, clear, world, pad }
}

/** The family built with the room clock at `at`. Profile 1 is the phone's, 2 the desktop's. */
function build(seed: number, profile = 2, at = START) {
  const { data, sampler, ground } = worldOf(seed)
  params.set(qualityProfile.def.id, profile)
  const scene = new THREE.Scene(), camera = new THREE.PerspectiveCamera()
  const game = { scene, camera, isPaused: false }
  const clock = { now: at }
  setDayClock(() => clock.now)
  const fauna = createAresFauna({ data, game: game as unknown as Game, sampler, liquidHeightAt: () => sea })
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
    expect(plan.cycle).toBeGreaterThan(0)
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
        if (!(s.y > sea)) throw Error(`In or at the sea, ${label}`)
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

it('finds all eight in public Mars before drawing and keeps them out of traffic and the railhead', async () => {
  const { data, sampler } = worldOf(canonicalSeed('ares'))
  const rocks = new SceneryOccupancy(data.size)
  for (const r of plantMarsRocks(data, sampler)) if (r.solid) {
    rocks.register({ x: r.x, z: r.z, radius: r.radius + .45, clearance: 0, category: 'rock' })
  }
  const clear = (x: number, z: number, radius: number) => !rocks.overlaps(x, z, radius)
  const marks = wildlifeMarkSourceCount()
  setDayClock(() => START)
  let prior: ReturnType<typeof planAres>
  for (const profile of [2, 1]) {
    params.set(qualityProfile.def.id, profile)
    const systems: System[] = [], scene = new THREE.Scene(), camera = new THREE.PerspectiveCamera()
    const game = { scene, camera, add(s: System) { systems.push(s) }, remove() {} } as unknown as Game
    // The live cast already owns the arrival survey when the Mars family starts.
    const arrival = new Arrival(data, sampler, clear)
    const steps = ARES_CAST.create({ data, sampler, game, clear, arrival, liquidHeightAt: () => sea })
    const begin = performance.now()
    let before = begin, longest = 0, next = steps.next()
    while (!next.done) {
      const now = performance.now()
      longest = Math.max(longest, now - before)
      before = now
      next = steps.next()
    }
    const planned = performance.now(), fauna = next.value
    try {
      expect(fauna.plan).toBeDefined()
      if (prior) expect(fauna.plan).toEqual(prior)
      prior = fauna.plan
      const registered: number[][] = [], marked: number[][] = []
      const guard = new WildlifeAvoidBuffer()
      forEachWildlife((x, y, z) => {
        registered.push([x, z])
        expect(clear(x, z, 1)).toBe(true)
        guard.collect(x, y, z, 3, 1, data.size)
        expect(guard.evaluateGuard(1, 0, 1, 0, .75).intruding).toBe(true)
      })
      forEachWildlifeMark(m => marked.push([m.x, m.z]))
      expect(marked).toHaveLength(TUMBLERS + SKIMMERS)
      expect(marked).toEqual(registered)
      for (const name of ['rust-tumbler', 'dust-skimmer']) {
        const p = fauna.whereabouts!(name, START)!
        expect(registered).toContainEqual([p.x, p.z])
        expect(p.about!().hour).toBe(13)
      }
      const meshes = () => (scene.getObjectsByProperty('isSkinnedMesh', true) as THREE.SkinnedMesh[]).filter(m => m.name !== 'Wildlife warm-up')
      expect(meshes()).toHaveLength(0)
      const start = performance.now()
      let split = start, piece = 0
      const measure = async () => {
        const now = performance.now()
        piece = Math.max(piece, now - split)
        split = now
      }
      for (const s of systems) await s.warmCpuDuringBatch?.(measure)
      await measure()
      const coats = meshes()
      expect(coats.length).toBeGreaterThan(0)
      // Medium used to jump straight from the near body to a faceless silhouette.
      if (profile === 1) {
        const detail = faunaDetail.value, range = faunaRange.value
        try {
          params.set(faunaDetail.def.id, 0)
          params.set(faunaRange.def.id, .6)
          const { x, z } = prior!.site
          camera.position.set(x, sampler.heightAt(x, z) + 2, z)
          fauna.update(0)
          let frame = 0
          for (const name of ['Rust tumbler leader', 'Dust skimmer']) {
            const root = scene.getObjectByName(name)!
            const levels = new Set<number>()
            for (let d = 1; d <= 30; d++) {
              camera.position.copy(root.position).y += d
              fauna.update(++frame / 60)
              levels.add(root.userData.level)
            }
            expect(levels, name).toEqual(new Set([0, 1, 2]))
          }
        } finally {
          params.set(faunaDetail.def.id, detail)
          params.set(faunaRange.def.id, range)
        }
      }
      const sizes = new Set(coats.map(m => m.skeleton.bones.length))
      const warm = scene.getObjectByName('Wildlife warm-up') as THREE.SkinnedMesh
      expect(sizes).toEqual(new Set([warm.skeleton.bones.length]))
      const draws = ['near', 'middle', 'far'].map(level => coats.filter(m => m.name.includes(', ' + level + ' ')).length)
      console.log('MARS', JSON.stringify({ profile, site: prior!.site, triangles: fauna.triangles, bones: [...sizes], draws,
        planMs: planned - begin, longestPlanMs: Math.max(longest, planned - before), bodiesMs: split - start, longestBodySliceMs: piece }))
    } finally { fauna.dispose() }
    expect(wildlifeMarkSourceCount()).toBe(marks)
  }
})

it('rolls around a parked Buggy and flies over its roof without moving it', () => {
  const { camera, clock, data, fauna, ground, roots } = build(canonicalSeed('ares'))
  const plan = fauna.plan!, animals = roots()
  const car = { id: 1, x: 0, y: 0, z: 0, vx: 0, vz: 0, beam: 1.37, long: 2.17 }
  const roof = 1.072
  let nudges = 0
  setWorldVehicles(() => [car])
  setVehicleDeflector(() => { nudges++; return true })
  try {
    const noon = clock.now + (12 - hourWhere(plan.site.x, data.size, clock.now)) * effectiveDayLength() / 24
    const roll = plan.segments.find(s => s.kind === 'roll')!
    const middle = (Math.floor(noon / plan.cycle) + 1) * plan.cycle + roll.start + roll.duration / 2
    const wing = skimmerPose(plan, 0, noon, 12, ground, newSkimmerState())
    let over = 0
    for (const [t, x, z] of [[noon, wing.x, wing.z], [middle, (roll.ax[0] + roll.bx[0]) / 2, (roll.az[0] + roll.bz[0]) / 2]]) {
      car.x = x; car.z = z; car.y = ground(x, z) + .7
      camera.position.set(x, car.y + 3, z + 6)
      for (let k = -80; k <= 80; k++) {
        clock.now = t + k / 20
        fauna.update(clock.now - noon + 10)
        for (const animal of animals) {
          const p = animal.position
          if (Math.abs(p.x - x) > car.beam + .4 || Math.abs(p.z - z) > car.long + .4) continue
          if (p.y < car.y + roof + .5) throw Error(animal.name + ' crossed the Buggy')
          over++
        }
      }
    }
    expect(over).toBeGreaterThan(0)
    expect(nudges).toBe(0)
  } finally {
    setVehicleDeflector(() => false)
    setWorldVehicles(() => [])
    fauna.dispose()
  }
})

/** The most any animal's heading passes the turn it may make in a frame, over a run of frames. */
function turnWatch(animals: THREE.Object3D[]) {
  const was = animals.map(a => a.rotation.y)
  return (dt: number, when: string) => animals.forEach((animal, i) => {
    const turn = Math.abs(Math.atan2(Math.sin(animal.rotation.y - was[i]), Math.cos(animal.rotation.y - was[i])))
    if (turn > (i < TUMBLERS ? ARES.tumbleTurn : ARES.flightTurn) * dt + 1e-6) throw Error(`${animal.name} turned ${(turn * 180 / Math.PI).toFixed(0)} degrees in one frame, ${when}`)
    was[i] = animal.rotation.y
  })
}

// Seed 373048, the moments of #1148: a skimmer's way of flying passes opposite to its way of resting as it lands
// (second 71), and by day it all but stands still and flies back (second 949). The body turned round in one frame.
it.each([68, 946])('turns a skimmer no faster than it can as it lands or doubles back, from second %i', from => {
  const { camera, clock, fauna, ground, roots } = build(373048, 2, START + from)
  try {
    const { site } = fauna.plan!, dt = 1 / 60
    camera.position.set(site.x, ground(site.x, site.z) + 6, site.z + 20)
    fauna.update(1)
    const turned = turnWatch(roots())
    for (let frame = 1; frame <= 6 / dt; frame++) {
      clock.now = START + from + frame * dt
      fauna.update(1 + frame * dt)
      turned(dt, `second ${(from + frame * dt).toFixed(2)}`)
    }
  } finally { fauna.dispose() }
})

// The existing checks on the unimpeded round allow 1 and 3 m in 0.1 s.
// Hold those same limits in three dimensions at every frame around a car.
it.each(['brakes', 'leaves', 'lands', 'lifts'] as const)('keeps moving continuously as a Buggy %s', action => {
  const { camera, clock, data, fauna, ground, roots } = build(canonicalSeed('ares'))
  const plan = fauna.plan!, animals = roots()
  const car = { id: 1, x: 0, y: 0, z: 0, vx: 0, vy: 0, vz: 0, beam: 1.37, long: 2.17 }
  setWorldVehicles(() => [car])
  try {
    const roll = plan.segments.find(s => s.kind === 'roll' && s.travel > 6)!
    const air = action === 'lands' || action === 'lifts'
    const noon = clock.now + (12 - hourWhere(plan.site.x, data.size, clock.now)) * effectiveDayLength() / 24
    const mid = Math.ceil(noon / plan.cycle) * plan.cycle + roll.start + roll.delay[2] + ARES.furl + roll.travel / 2
    const previous = animals.map(a => a.position.clone())
    const dt = 1 / 60
    let turned: ReturnType<typeof turnWatch> | undefined
    for (let frame = 0; frame <= 6 / dt; frame++) {
      const elapsed = frame * dt, t = elapsed - 3
      clock.now = air ? noon + elapsed : mid + t
      if (air) {
        const wing = skimmerPose(plan, 0, clock.now, 12, ground, newSkimmerState())
        car.x = wing.x + 5; car.z = wing.z
        car.vy = action === 'lands' ? -2 : 2
        car.y = ground(car.x, car.z) + 6.7 + t * car.vy
      } else {
        const v = action === 'brakes' ? Math.min(6, Math.max(0, -5 * t)) : Math.max(0, 3 * t)
        const s = action === 'brakes' ? (t < -1.2 ? 6 * (t + .6) : -v * v / 10) : v * v / 6
        car.x = (roll.ax[2] + roll.bx[2]) / 2 - 2 * roll.ez + roll.ex * s
        car.z = (roll.az[2] + roll.bz[2]) / 2 + 2 * roll.ex + roll.ez * s
        car.vx = roll.ex * v; car.vz = roll.ez * v
        car.y = ground(car.x, car.z) + .7
      }
      camera.position.set(car.x - 6, car.y + 4, car.z)
      fauna.update(1 + elapsed)
      if (turned) turned(dt, `${t.toFixed(2)} s from the middle`)
      else turned = turnWatch(animals)
      for (const [i, animal] of animals.entries()) {
        const travel = animal.position.distanceTo(previous[i]), limit = i < TUMBLERS ? 10 : 30
        if (frame && travel > limit * dt + 1e-6) throw Error(animal.name + ' jumped ' + travel.toFixed(3) + ' m in one frame')
        previous[i].copy(animal.position)
      }
    }
  } finally { setWorldVehicles(() => []); fauna.dispose() }
})

it('clears a rising roof and stays below a descending Buggy with room underneath', () => {
  for (const vy of [4, -2.25]) {
    const dt = 1 / 60
    const car = { id: 1, x: 0, y: 0, z: 0, vy, beam: 1.37, long: 2.17 }
    let last = { x: -18, y: .25, z: 0 }
    for (let frame = 1; frame <= 90; frame++) {
      const t = frame * dt
      car.y = (vy > 0 ? .7 : 6.3) + t * vy
      const wing = { x: -18 + 24 * t, y: .25, z: 0, settle: 0, amplitude: 0 }
      overfly(wing, [car], 2048, dt, () => 0, last)
      expect(Math.hypot(wing.x - last.x, wing.y - last.y)).toBeLessThanOrEqual(ARES.flightLimit * dt + 1e-8)
      if (Math.abs(wing.x) < car.beam + 1) {
        if (vy > 0) expect(wing.y).toBeGreaterThan(car.y + 1.5)
        else expect(wing.y).toBeLessThan(car.y - 1)
      }
      last = wing
    }
  }
})

it('lands on clear sand with a visitor beside the night ring', () => {
  const { camera, clock, data, fauna, ground, roots } = build(canonicalSeed('ares'))
  try {
    const { site, skimmers } = fauna.plan!
    clock.now += (22 - hourWhere(site.x, data.size, clock.now)) * effectiveDayLength() / 24
    // The first night arrival parks eight metres from the centre, outside the ring.
    const x = site.x + 8, z = site.z, y = ground(x, z) + .7
    const car = { id: 1, x, y, z, vx: 0, vz: 0, beam: 1.37, long: 2.17 }
    setWorldVehicles(() => [car])
    camera.position.set(x + 7, y + 3, z)
    for (let i = 0; i < 100; i++) { clock.now += .1; fauna.update(1 + i * .1) }
    for (const [j, { ringX, ringZ }] of skimmers.entries()) {
      if (Math.hypot(ringX - x, ringZ - z) <= Math.hypot(car.beam, car.long) + 1.1) continue
      const p = roots()[TUMBLERS + j].position
      expect(p.y).toBeCloseTo(ground(p.x, p.z), 4)
    }
  } finally { setWorldVehicles(() => []); fauna.dispose() }
})

it('keeps a detour clear of both cars when the space between them is narrower than one tumbler', () => {
  const { camera, clock, fauna, ground, roots } = build(canonicalSeed('ares'))
  try {
    const plan = fauna.plan!, roll = plan.segments.find(s => s.kind === 'roll' && s.travel > 6)!
    const x = (roll.ax[2] + roll.bx[2]) / 2, z = (roll.az[2] + roll.bz[2]) / 2
    const cars = [-4.5, 4.5].map((d, i) => ({ id: i + 1, x: x + roll.ex * d, z: z + roll.ez * d, y: ground(x, z) + .7, vx: 0, vz: 0, radius: 2.6 }))
    setWorldVehicles(() => cars)
    camera.position.set(x, ground(x, z) + 5, z)
    const from = Math.ceil(clock.now / plan.cycle) * plan.cycle + roll.start
    const movers = roots().slice(0, TUMBLERS)
    for (let k = 0; k < roll.duration * 60; k++) {
      clock.now = from + k / 60
      fauna.update(1 + k / 60)
      for (const { position: p } of movers) for (const car of cars) {
        if (Math.hypot(p.x - car.x, p.z - car.z) < car.radius + .25) throw Error('Second detour entered a parked car')
      }
    }
  } finally { setWorldVehicles(() => []); fauna.dispose() }
})

it('keeps a rolling tumbler on one side as a Buggy creeps across its line', () => {
  const { camera, clock, fauna, ground, roots } = build(canonicalSeed('ares'))
  try {
    const plan = fauna.plan!, roll = plan.segments.find(s => s.kind === 'roll')!
    const t = Math.floor(clock.now / plan.cycle) * plan.cycle + roll.start + roll.delay[0] + ARES.furl + roll.travel / 2
    const x = (roll.ax[0] + roll.bx[0]) / 2, z = (roll.az[0] + roll.bz[0]) / 2
    const car = { id: 1, x, z, y: ground(x, z) + .7, vx: -.3 * roll.ez, vz: .3 * roll.ex, beam: 1.37, long: 2.17 }
    setWorldVehicles(() => [car])
    camera.position.set(x, car.y + 4, z + 5)
    const point = roots()[0].position, last = point.clone()
    for (let k = -840; k <= 240; k++) {
      clock.now = t + k / 60
      car.x = x + car.vx * (k / 60 + 7); car.z = z + car.vz * (k / 60 + 7)
      fauna.update(15 + k / 60)
      if (k > -840 && last.distanceTo(point) > 10 / 60 + 1e-6) throw Error('Tumbler switched sides during the pass')
      if (Math.hypot(point.x - car.x, point.z - car.z) < Math.hypot(car.beam, car.long)) throw Error('Tumbler crossed a wheel')
      last.copy(point)
    }
  } finally { setWorldVehicles(() => []); fauna.dispose() }
})

it('replays the same detour and one escort from a room record, including a late arrival', () => {
  const agreed: CreatureEvent[] = []
  // Offset the local copies of the vehicles in opposite directions on either side of the track.
  function screen(offset: number, late: boolean) {
    const { camera, scene, clock, data, fauna, ground, roots } = build(canonicalSeed('ares'), offset > 0 ? 1 : 2)
    try {
      const plan = fauna.plan!, { site } = plan, roll = plan.segments.find(s => s.kind === 'roll')!
      const noon = clock.now + (12 - hourWhere(site.x, data.size, clock.now)) * effectiveDayLength() / 24
      const t = Math.round(noon / plan.cycle) * plan.cycle + roll.start + roll.delay[0] + ARES.furl + roll.travel / 2
      const x = (roll.ax[0] + roll.bx[0]) / 2, z = (roll.az[0] + roll.bz[0]) / 2
      const car = { id: 1, x: x - offset * roll.ez, z: z + offset * roll.ex, y: ground(x, z) + .7, vx: late ? .46 : .44, vz: 0 }
      const driver = { id: 2, x, z: z + 12 + offset, y: car.y, vx: 5, vz: 0 }
      const points = roots(), group = scene.getObjectByName('Ares wildlife')!
      camera.position.set(x, car.y + 3, z + 6)
      setWorldVehicles(() => late ? [] : [car, driver])
      resetCreatureEvents(late ? agreed : [])
      // The previous family took both records before a quality change rebuilt it.
      if (late) for (const e of agreed) takeCreatureEvent(e.plan, e.group, e.member, t)
      setCreatureRoom({
        active: () => true, speaksFor: id => offset === 0 && (id === car.id || id === driver.id),
        send: e => {
          const event = decodeCreatureEvent(encodeCreatureEvent(e))!
          agreed.push(event)
          receiveCreatureEvent(event)
        },
      })
      const frames: number[] = [], offscreen: number[] = []
      if (late) {
        clock.now = t
        camera.position.set(x + 800, 1, z)
        fauna.update(2)
        forEachWildlifeMark(m => offscreen.push(m.x, m.z))
        const places = ['rust-tumbler', 'dust-skimmer'].flatMap(name => {
          const leader = fauna.whereabouts!(name, t)!
          return [leader, ...leader.herd!].flatMap(p => [p.x, p.z])
        })
        expect(places).toEqual(offscreen)
        camera.position.set(x, car.y + 3, z + 6)
      }
      for (let k = late ? 0 : -16; k <= 8; k++) {
        clock.now = t + k / 8
        driver.x = x + driver.vx * k / 8 + offset
        // The second observer hears the records three frames after their proposal.
        if (late && k === 1) setWorldVehicles(() => [car, driver])
        if (offset && !late && k === -12) for (const event of agreed) receiveCreatureEvent(event)
        fauna.update(3 + k / 8)
        if (k < 0) continue
        expect(group.userData.escort?.who).toBe(driver.id)
        for (const { position: p } of points) frames.push(p.x, p.z)
        if (k === 0) expect(Math.hypot(points[0].position.x - x, points[0].position.z - z)).toBeGreaterThan(3)
      }
      if (late) expect(offscreen).toEqual(frames.slice(0, offscreen.length))
      camera.position.set(x + 800, 1, z)
      setWorldVehicles(() => [driver])
      clock.now = t + 1.125
      fauna.update(4.125)
      const free = tumblerPose(plan, 0, clock.now, ground, newTumblerState())
      expect(fauna.whereabouts!('rust-tumbler', clock.now)!.x).toBeCloseTo(free.x, 6)
      const marks: number[] = []
      forEachWildlifeMark(m => marks.push(m.x, m.z))
      expect(marks.slice(0, 2)).toEqual([free.x, free.z])
      camera.position.set(x, car.y + 3, z + 6)
      // A welcome from an empty room must release both the dust trail and the
      // parked anchor, even when the network adapter stays in place.
      setWorldVehicles(() => [])
      resetCreatureEvents()
      clock.now = t + 1.25
      fauna.update(4.25)
      expect(group.userData.escort).toBeUndefined()
      const straight = tumblerPose(plan, 0, clock.now, ground, newTumblerState())
      expect(points[0].position.x).toBeCloseTo(straight.x, 5)
      expect(points[0].position.z).toBeCloseTo(straight.z, 5)
      return frames
    } finally {
      resetCreatureEvents(); setCreatureRoom(undefined); setWorldVehicles(() => []); fauna.dispose()
    }
  }
  const first = screen(0, false)
  expect(agreed.map(e => e.plan).sort()).toEqual([CREATURE_PLANS.aresFauna, CREATURE_PLANS.aresTumblers])
  expect(screen(.08, false)).toEqual(first)
  expect(screen(-.08, true)).toEqual(first)
})

it('bots give every resident room except the skimmer currently escorting the car', () => {
  const { camera, clock, data, fauna, ground, roots, scene } = build(canonicalSeed('ares'))
  try {
    const { site } = fauna.plan!
    clock.now += (12 - hourWhere(site.x, data.size, clock.now)) * effectiveDayLength() / 24
    const animals = roots(), group = scene.getObjectByName('Ares wildlife')!
    const guard = new WildlifeAvoidBuffer()
    const check = (escort?: THREE.Object3D) => {
      // Neighbours may also be in braking range. Check each animal at its own centre.
      for (const animal of animals) {
        const { x, y, z } = animal.position
        guard.collect(x, y, z, 3, 1, data.size)
        expect(guard.hasWithin(.001), animal.name).toBe(animal !== escort)
      }
    }
    // Drive in from open sand. An escort cannot start beside a wing that
    // is already inside the clearance it has to keep.
    const car = { id: 1, x: site.x - 60, z: site.z + 12, y: 0, vx: 10, vz: 0 }
    setWorldVehicles(() => [car])
    const noon = clock.now
    const drive = (elapsed: number) => {
      car.x = site.x - 60 + car.vx * elapsed
      car.y = ground(car.x, car.z) + .7
      camera.position.set(car.x - 6, car.y + 3, car.z)
      clock.now = noon + elapsed
      fauna.update(1 + elapsed)
    }
    drive(0)
    check()
    let start = 0
    while (!group.userData.escort && start < 12) drive(start += .125)
    expect(group.userData.escort).toBeDefined()
    const escort = animals[TUMBLERS + group.userData.escort.by]
    check(escort)
    expect(Math.hypot(escort.position.x - car.x, escort.position.z - car.z)).toBeGreaterThanOrEqual(8)
    const { x, y, z } = escort.position
    expect(wildlifeClearanceRay(x - 5, y, z, 1, 0, 0, 5)).toBe(false)
    const last = escort.position.clone()
    for (let k = 1; k <= ESCORT_SECONDS * 60; k++) {
      drive(start + k / 60)
      const p = escort.position
      if (Math.hypot(p.x - last.x, p.z - last.z) > 1) throw Error('The skimmer jumped around the nose of a car')
      if (Math.hypot(p.x - car.x, p.z - car.z) < 8) throw Error('The escort cut into the car’s path')
      last.copy(p)
    }
    drive(start + ESCORT_SECONDS + 1)
    expect(group.userData.escort).toBeUndefined()
    check()
  } finally { setWorldVehicles(() => []); fauna.dispose() }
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
      expect(seen, 'registered animals').toBe(TUMBLERS + SKIMMERS)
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
      // A vehicle crossing the playground at 8 m/s.
      setWorldVehicles(() => [{ id: 1, ...world.camera.position, vx: 8, vz: 0 }])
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
    } finally { setWorldVehicles(() => []); world.fauna.dispose() }
  })
})
