import { expect, it, vi } from 'vitest'
import * as curve from '../../src/world/curve'
import { linkCameraHold, LINK_POSE_CLEAR, LINK_POSE_FAR } from '../../src/core/linkCamera'
import { camFov } from '../../src/core/ChaseCamera'
import { readLinkStart } from '../../src/world/linkStart'
import { meetReply } from '../../src/world/creatures/meet'
import type { MeetPose, Terrain } from '../../src/world/Terrain'
import { roomSeconds } from '../../src/core/clock'
import { setDayClock } from '../../src/world/sky/dayCycle'
import { setSeaClock, snapSeaLevel, GLIDE_SECONDS } from '../../src/world/seaLevel'
import * as T from 'three/webgpu'
import { wrapDistance } from '../../shared/wrap'
import type { Game, System } from '../../src/core/Game'
import { CREATURE_PLANS, decodeCreatureEvent, encodeCreatureEvent, type CreatureEvent } from '../../shared/creatureEvents'
import { receiveCreatureEvent, resetCreatureEvents, setCreatureRoom, takeCreatureEvent } from '../../src/world/creatures/events'
import { manateeSteps } from '../../src/world/creatures/mireFauna/manatees'
import { manateeVisitor } from '../../src/world/creatures/mireFauna/manateeVisitor'
import { forEachWildlife, wildlifeSourceCount } from '../../src/world/wildlifeRegistry'
import { forEachWildlifeMark } from '../../src/world/wildlifeMarks'
import { creatureFinds } from '../../src/world/guide/worldIndex'
import { worldSeaKind } from '../../src/world/terrain/settings'
import { params, worldLavaAltitude } from '../../shared/params'
import { Arrival } from '../../src/world/creatures/arrival'
import { planMire } from '../../src/world/creatures/mireFauna/bank'
import { animateManatee, CIRCUIT, poolTraffic, swim, swimmer, SWIM_SPEED } from '../../src/world/creatures/mireFauna/manateeRound'
import type { WorldPerson } from '../../src/world/people'
import * as people from '../../src/world/people'
import { poolSteps } from '../../src/world/creatures/mireFauna/manateeSite'
import { plantBedSteps } from '../../src/world/creatures/waft/plant'
import { gardenRoute, planGarden } from '../../src/world/creatures/waft/route'
import { settingsForRecipe } from '../../src/world/planetMap'
import { PLANETS } from '../../src/world/planetRecipes'
import { buildGrottoLayout } from '../../src/world/terrain/Grottos'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { sharedTerrain } from './sharedTerrain'
import { drain } from '../../src/core/sliced'
import { FaunaBatch } from '../../src/world/creatures/worldFauna/batch'
import { skinPlacer } from '../../src/world/creatures/worldFauna/skin'
import { FAMILY_BONES, lengths, manateeBody, manateeSkeleton } from '../../src/world/creatures/mireFauna/manateeBody'

function rig(mobile: boolean) {
  const top = new T.Group(), far = new T.Group(), batch = new FaunaBatch()
  const animals = lengths.map((_, i) => manateeSkeleton(i))
  const material = new T.MeshStandardMaterial()
  top.add(far, ...animals.map(m => m.root))
  batch.standIn(top, material, material, false, FAMILY_BONES)
  for (const m of animals) drain(manateeBody(batch, far, m, mobile))
  batch.build(top, material, material, false)
  const meshes = top.children.filter((m): m is T.SkinnedMesh => m instanceof T.SkinnedMesh)
  function show(level: number) {
    far.userData.level = 2
    far.visible = level === 2
    for (const m of animals) m.root.userData.level = level
    batch.sync()
    top.updateMatrixWorld(true)
    return meshes.filter(m => m.visible)
  }
  return { animals, batch, show, dispose() { batch.dispose(); material.dispose() } }
}

it.each([true, false])('keeps four distinct bodies, paddle tips and flippers when changing detail, phone %s', mobile => {
  const family = rig(mobile)
  try {
    const p = new T.Vector3()
    family.animals.forEach(({root}, i) => { root.position.z = i * 5 })
    for (const level of [0, 1, 2]) {
      const boxes = lengths.map(() => new T.Box3())
      const visible = family.show(level)
      expect(visible.length).toBe(level === 2 ? 1 : 4)
      for (const mesh of visible) {
        expect(mesh.skeleton.bones.length).toBeLessThanOrEqual(32)
        const at = skinPlacer(mesh, new T.Matrix4())
        for (let i = 0; i < mesh.geometry.attributes.position.count; i++) {
          at(i, p)
          boxes[Math.round(p.z / 5)].expandByPoint(p)
        }
      }
      boxes.forEach((box, i) => {
        const size = box.getSize(p)
        expect(Math.abs(size.x - lengths[i])).toBeLessThan(.08)
        expect(size.z / lengths[i]).toBeGreaterThan(.335)
        expect(size.y / lengths[i]).toBeGreaterThan(.29)
      })
    }
    console.info('Mire family', { mobile, triangles: family.batch.triangles, bones: FAMILY_BONES })
  } finally { family.dispose() }
})

const settings = settingsForRecipe(PLANETS.find(p => p.id === 'swamp')!)
function marsh(seed: number) {
  const sampler = new HeightSampler(sharedTerrain(seed, settings))
  const { data } = sampler, n = new T.Vector3()
  const ground = (x: number, z: number) => sampler.heightAt(x, z)
  const level = () => 0
  const wild = buildGrottoLayout(data, ground, (x,z) => 1 - sampler.normalAt(x,z,n).y,
    level, (x,z) => ground(x,z) <= 0, 1, 0, .5)
  const garden = { layout: () => wild, plantGarden: () => true, tend() {}, lantern() {} }
  const ctx = { data, sampler, arrival: new Arrival(data, sampler), game: {} as Game, liquidHeightAt: level,
    grove: { waterAt: level, grottos: wild }, garden }
  const bed = drain(plantBedSteps(ctx, wild))
  const waft = bed ? gardenRoute(seed, settings.look, bed, ground, level) : planGarden(seed, settings.look, wild, ground, level)
  return { ctx, ground, waft }
}

it.each([562949, 373048, 1, 4242])('swims only in deep water away from the bank and garden on Mire %i', seed => {
  const { ctx, ground, waft } = marsh(seed)
  const bank = planMire(ctx)?.bank
  const start = performance.now()
  const home = drain(poolSteps(ctx, waft))
  if (!home) throw Error('no deep pool')
  const elapsed = performance.now() - start
  const at = swimmer()
  let water = Infinity, clear = Infinity
  for (let i = 0; i < lengths.length; i++) for (let t = 0; t < CIRCUIT; t += .25) {
    swim(at, home, i, t, [])
    const x = home.x + at.x, z = home.z + at.z
    water = Math.min(water, home.water - ground(x, z))
    for (const site of [bank, waft?.site, ...(waft?.caps ?? [])]) {
      if (site) clear = Math.min(clear, wrapDistance(x, z, site.x, site.z, home.size) - lengths[i] * .61)
    }
  }
  console.info('Feeding bed', { seed, ...home, water, clear, bank: !!bank, garden: !!waft, elapsed })
  expect(water).toBeGreaterThan(2)
  expect(clear).toBeGreaterThanOrEqual(25)
})

it('keeps the calf below its mother’s moving flipper and opens the valves at the surface', () => {
  const family = rig(false), { animals } = family
  const home = { x: 0, z: 0, water: 0, size: 2000, phase: 0 }
  const pose = swimmer(), at = new T.Vector3(), into = new T.Matrix4()
  let least = Infinity
  try {
    const [parent,,, calf] = family.show(0)
    const joints = parent.skeleton.bones
    const indices = parent.geometry.attributes.skinIndex
    const fin = Array.from({ length: indices.count }, (_, i) => i).filter(i =>
      [indices.getX(i), indices.getY(i)].some(j => ['arm1', 'elbow1', 'palm1'].includes(joints[j].name)))
    expect(fin.length).toBeGreaterThan(0)
    for (let frame = 0; frame <= 64; frame++) {
      const time = 12 + frame / 8
      for (const m of [animals[0], animals[3]]) {
        animateManatee(m, swim(pose, home, m.age, time, []), home, () => -4, () => 0)
        m.root.updateMatrixWorld(true)
      }
      const finAt = skinPlacer(parent, into), calfAt = skinPlacer(calf, into)
      let low = Infinity, high = -Infinity
      for (const i of fin) low = Math.min(low, finAt(i, at).y)
      for (let i = 0; i < calf.geometry.attributes.position.count; i++) high = Math.max(high, calfAt(i, at).y)
      least = Math.min(least, low - high)
    }
    console.info('Minimum flipper clearance', least)
    expect(least).toBeGreaterThan(0)
    const mother = animals[0]
    animateManatee(mother, swim(pose, home, 0, 48, []), home, () => -4, () => 0)
    mother.root.updateMatrixWorld(true)
    const bent = skinPlacer(parent, into)
    let top = -Infinity
    for (let i = 0; i < indices.count; i++) top = Math.max(top, bent(i, at).y)
    expect(top).toBeGreaterThan(0)
    expect(top).toBeLessThan(.09)
  } finally { family.dispose() }
})

it('waits for the room before swimming over and gives a late arrival the same destination', () => {
  const calls: CreatureEvent[] = []
  setCreatureRoom({ active: () => true, speaksFor: () => true, send: e => calls.push(e) })
  const home = { x: 0, z: 0, size: 2048, phase: 0, water: 0 }
  const visitor = manateeVisitor()
  const guests = [{ id: 1, x: -10, y: 0, z: 4 }]
  try {
    expect(visitor(home, -4, 7, 960, guests)).toBeUndefined()
    expect(calls).toHaveLength(1)
    expect(calls[0].plan).toBe(CREATURE_PLANS.mireManatees)
    const echoed = decodeCreatureEvent(encodeCreatureEvent(calls[0]))!
    receiveCreatureEvent(echoed)
    const visit = visitor(home, -4, 7, 963, guests)
    expect(visit).toBeDefined()
    // A rebuilt family sees the active record even after a consuming
    // reader has taken it. An empty room welcome cancels it at once.
    takeCreatureEvent(calls[0].plan, 0, 0, 964)
    expect(manateeVisitor()(home, -4, 7, 967, guests)).toEqual(visit)
    resetCreatureEvents()
    expect(visitor(home, -4, 7, 968, [])).toBeUndefined()
    resetCreatureEvents([echoed])
    expect(manateeVisitor()(home, -4, 7, 978, guests)).toEqual(visit)
  } finally { setCreatureRoom(undefined); resetCreatureEvents() }
})

it.each(['camera', 'saved car'])('finishes nearby manatees before the first frame from the %s', async start => {
  const { ctx, waft } = marsh(562949)
  const scene = new T.Scene(), camera = new T.PerspectiveCamera(), warm = new Set<System>()
  const game = { scene, camera, worldInView: false, landingSettled: false, isPaused: false,
    add: (s: System) => warm.add(s), remove: (s: System) => warm.delete(s) }
  ctx.game = game as unknown as Game
  const sea = worldSeaKind.value
  params.set(worldSeaKind.def.id, 1)
  const family = drain(manateeSteps(ctx, { route: waft, update() {}, dispose() {}, round: () => undefined }))
  const clients = vi.spyOn(people, 'worldPeople')
  try {
    const { x, z, water } = family.home!
    const car = { id: 1, x: x + ctx.data.size, y: water, z }
    clients.mockReturnValue(start === 'saved car' ? [car] : [])
    camera.position.set(start === 'camera' ? x : x + ctx.data.size / 3, water, z)
    const immediate = vi.spyOn(family.bodies, 'now')
    expect(family.bodies.done).toBe(false)
    for (const system of warm) await system.warmCpuDuringBatch?.(async () => {})
    expect(family.bodies.done).toBe(true)
    game.worldInView = true
    camera.position.set(x, water, z)
    family.update(1)
    expect(immediate).not.toHaveBeenCalled()
    expect(family.roots[0].parent!.visible).toBe(true)
  } finally {
    family.dispose()
    clients.mockRestore()
    params.set(worldSeaKind.def.id, sea)
  }
})

it('warms the skin before play, builds after entry, and releases the whole family on departure', () => {
  const { ctx, waft } = marsh(562949)
  const scene = new T.Scene(), camera = new T.PerspectiveCamera()
  const warm = new Set<System>()
  const game = { scene, camera, worldInView: false, isPaused: false, add: (s: System) => warm.add(s), remove: (s: System) => warm.delete(s) }
  ctx.game = game as unknown as Game
  const before = wildlifeSourceCount(), sea = worldSeaKind.value
  params.set(worldSeaKind.def.id, 1)
  const start = performance.now()
  const family = drain(manateeSteps(ctx, { route: waft, update() {}, dispose() {}, round: () => undefined }))
  const released = new Set<T.BufferGeometry>()
  try {
    const opening = performance.now() - start
    expect(family.bodies.done).toBe(false)
    expect(wildlifeSourceCount()).toBe(before + 1)
    const warmed = [...warm].flatMap(w => [...w.precompileMeshes!()])
    const ready = new Set(warmed.flatMap(mesh => mesh instanceof T.Mesh ? [mesh.material] : []))
    expect(ready.size).toBe(1)
    const build = family.bodies.steps()
    let longest = 0, steps = 0
    while (!family.bodies.done) {
      const t = performance.now()
      build.next()
      longest = Math.max(longest, performance.now() - t)
      steps++
    }
    // Without an explicit tangent on either the warm-up or the final
    // geometry Three falls back to a derivative frame on the skin.
    let bodies = 0
    scene.traverse(mesh => {
      if (!(mesh instanceof T.SkinnedMesh) || !ready.has(mesh.material)) return
      const { position, tangent } = mesh.geometry.attributes
      expect(tangent?.count).toBe(position.count)
      expect(tangent.getX(0)).toBe(1)
      if (!warmed.includes(mesh)) bodies++
    })
    expect(bodies).toBeGreaterThan(0)
    const { x, z } = family.home!
    const names = creatureFinds([forEachWildlife], { x, z }, ctx.data.size).filter(f => f.live === 'manatee')
    expect(names).toHaveLength(1)
    expect(names[0].words).toContain('sea cow')
    const marks: number[] = []
    forEachWildlifeMark(mark => {
      if (mark.kind === 'manatee') marks.push(wrapDistance(mark.x, mark.z, names[0].x, names[0].z, ctx.data.size))
    })
    expect(marks).toHaveLength(1)
    expect(marks[0]).toBeLessThan(.001)
    // The leaves share the mother's draw but must stay on the surveyed
    // bed as she swims. Look for them at her lips in both draws.
    const site = family.home!, grazing = manateeSkeleton(0)
    const meal = swim(swimmer(), site, 0, CIRCUIT + 79 - site.phase, [])
    animateManatee(grazing, meal, site, (x, z) => ctx.sampler.heightAt(x, z), ctx.liquidHeightAt)
    const mouth = grazing.ids.lip1.localToWorld(new T.Vector3(0, -.07, 0)).add(new T.Vector3(x, 0, z))
    for (const distance of [0, 50]) {
      camera.position.set(x + distance, -1, z)
      family.update(1)
      scene.updateMatrixWorld(true)
      let draws = 0, closest = Infinity
      scene.traverseVisible(m => {
        if (m instanceof T.SkinnedMesh) {
          expect(ready.has(m.material)).toBe(true)
          const leaf = m.skeleton.bones.map(b => b instanceof T.Bone && b.parent === family.roots[0].parent)
          if (leaf.some(Boolean)) {
            const geometry = m.geometry, p = new T.Vector3(), vertex = skinPlacer(m, new T.Matrix4())
            released.add(geometry)
            geometry.addEventListener('dispose', () => released.delete(geometry))
            const slots = geometry.getAttribute('skinIndex')
            for (let i = 0; i < slots.count; i++) {
              if (leaf[slots.getX(i)]) closest = Math.min(closest, mouth.distanceTo(vertex(i, p)))
            }
          }
          draws++
        }
      })
      console.info('Water plants at the muzzle', { distance, closest })
      expect(closest).toBeLessThan(.3)
      expect(draws).toBe(distance ? 1 : 4)
    }
    console.info('Mire mounting on test host', { opening, longest, steps, triangles: family.triangles })
  } finally {
    family.dispose()
    params.set(worldSeaKind.def.id, sea)
  }
  expect(wildlifeSourceCount()).toBe(before)
  expect(warm.size).toBe(0)
  expect(released.size).toBe(0)
  expect(scene.children).toHaveLength(0)
})

it('keeps the whole family clear through every interval, including a drifting hull and two arrivals in either order', () => {
  const home = { x: 0, z: 0, size: 2048, water: 0, phase: 0 }
  const car = (x: number, z: number, id = 1) => ({ x, z, y: 0, id, hull: 2.6 })
  const { ctx, ground, waft } = marsh(562949)
  const site = drain(poolSteps(ctx, waft))!
  const bed = (x: number, z: number) => ground(site.x + x, site.z + z)
  const models = lengths.map((_, i) => manateeSkeleton(i))
  const traffic: WorldPerson[] = []
  const hz = 30, frames = hz * CIRCUIT
  const peaks = lengths.map(() => 0), faults: string[] = []
  for (const mode of ['parked', 'drifting', 'pair', 'overlap', 'stop', 'landing', 'centre', 'west', 'east', 'inward', 'outward'] as const) {
    const double = mode === 'inward' || mode === 'outward'
    let checks = 0, entries = 0, swept = 0, crossed = 0, step = 0, familyError = 0
    const starts = mode === 'parked' ? [0, 24, 48, 72] : [0]
    for (const at of starts) {
      const poses = lengths.map(swimmer), reversed = lengths.map(swimmer)
      const path = swim(swimmer(), home, 0, at, [])
      const cars = double ? [car(-2.03, 0), car(5.5, 0, 2)] : mode === 'pair' ? [car(7, 0), car(0, 7, 2)] :
        mode === 'overlap' ? [car(5.5, 0), car(0, 0, 2)] : [car(path.x, path.z)]
      const fixed = structuredClone(cars)
      const prev = poses.map(() => cars.map(() => ({ x: 0, z: 0, active: false })))
      const visitor = manateeVisitor()
      for (let f = 0; f <= frames; f++) {
        // Cross the inner lane at phase zero, once each way, with a
        // continuous swimmer for half a circuit before and after.
        const t = f / hz + (double ? CIRCUIT / 2 : 0)
        if (double) cars[0].x = -2.03 + (mode === 'inward' ? 1 : -1) * (f < frames / 2 ? -.001 : .001)
        if (mode === 'centre') cars[0].x = .01 * (t / 48 - 1)
        if (mode === 'west' || mode === 'east') {
          cars[0].x = -2.5
          cars[0].z = (mode === 'west' ? 1 : -1) * T.MathUtils.clamp((f - 24 * hz + .5) * .002, -.001, .001)
        }
        if (mode === 'drifting') cars[0].x = 3.5 + .7 * Math.sin(2 * Math.PI * (t - .02) / 12)
        if (mode === 'stop') {
          cars[0].x = 0
          cars[0].z = 6 + Math.max(0, 18 - t, t - 48) * .65
        }
        if (mode === 'landing') {
          cars[0].x = 0
          cars[0].z = 7
          cars[0].y = Math.min(20, Math.max(0, 21 - t, t - 52))
        }
        const before = cars.map(v => [v.x, v.y, v.z])
        const trip = visitor(home, poses[1].x, poses[1].z, t, cars)
        poolTraffic(home, cars, traffic)
        for (const [age, pose] of poses.entries()) {
          const root = models[age].root, previous = root.position.clone()
          swim(pose, home, age, t, traffic, trip)
          if (!pose.clear) throw Error('No safe lane through the boats')
          if ((double || mode === 'centre' || mode === 'west' || mode === 'east') && (age === 0 || age === 3)) {
            const late = swim(swimmer(), home, age, t, traffic, trip)
            const parked = swim(swimmer(), home, age, t - 2, traffic, trip)
            swim(parked, home, age, t, traffic, trip)
            for (const other of [late, parked]) {
              familyError = Math.max(familyError, Math.hypot(other.x - pose.x, other.z - pose.z))
            }
          }
          if (!animateManatee(models[age], pose, home, bed, ctx.liquidHeightAt)) throw Error('Invalid swim')
          if (f) {
            const travel = root.position.distanceTo(previous)
            step = Math.max(step, travel)
            peaks[age] = Math.max(peaks[age], travel)
            if (travel > SWIM_SPEED / hz + 1e-7) faults.push(mode + ' ' + age + ' at ' + t + ': ' + travel * hz)
          }
          for (const [j, v] of cars.entries()) {
            const last = prev[age][j]
            if (v.y > 3) { last.active = false; continue }
            const dx = pose.x - v.x, dz = pose.z - v.z
            // Circumscribe the bent body, including the very tip of its paddle.
            const keep = v.hull + .60 * lengths[age]
            checks++
            if (Math.hypot(dx, dz) < keep) entries++
            if (last.active) {
              const u = dx - last.x, w = dz - last.z
              const k = T.MathUtils.clamp(-(last.x * u + last.z * w) / (u * u + w * w || 1), 0, 1)
              swept++
              if (Math.hypot(last.x + k * u, last.z + k * w) < keep) crossed++
            }
            last.x = dx
            last.z = dz
            last.active = true
          }
        }
        if (cars.length > 1) {
          poolTraffic(home, [cars[1], cars[0]], traffic)
          reversed.forEach((p, i) => {
            swim(p, home, i, t, traffic, trip)
            familyError = Math.max(familyError, Math.hypot(poses[i].x - p.x, poses[i].z - p.z))
          })
        }
        const dx = poses[3].x - poses[0].x, dz = poses[3].z - poses[0].z
        if (dx * poses[0].hz - dz * poses[0].hx < .58) throw Error('calf pressed into adult')
        if (cars.some((v,i) => v.x !== before[i][0] || v.y !== before[i][1] || v.z !== before[i][2])) throw Error('Vehicle moved')
      }
      if (mode === 'parked' || mode === 'pair' || mode === 'overlap') expect(cars).toEqual(fixed)
    }
    console.info('Manatee passage', { mode, entries, checks, crossed, swept, step, familyError })
    expect(entries + crossed).toBe(0)
    expect(familyError).toBeLessThan(1e-6)
  }
  console.info('Manatee speed', { hz, peaks, limit: SWIM_SPEED, violations: faults.length })
  expect(faults.slice(0, 5)).toEqual([])
})

it('gives a late visitor the same side of a slow detour', () => {
  const home = { x: 0, z: 0, size: 2048, water: 0, phase: 0 }
  const hull = 2.6
  const crossing = 9.7 - (hull + 2.19 + .08)
  for (const direction of [-1, 1]) {
    const veteran = swimmer()
    for (let i = -120; i <= 120; i++) {
      const t = CIRCUIT + i / 30
      const visitors = [{ id: 1, x: crossing + direction * i * .002, y: 0, z: 0, hull }]
      swim(veteran, home, 0, t, visitors)
      if (i < 0) continue
      const arrival = swim(swimmer(), home, 0, t, visitors)
      expect(Math.hypot(arrival.x - veteran.x, arrival.z - veteran.z)).toBeLessThan(.001)
    }
  }
})

it('returns from behind the horizon on the same side as a fresh swimmer while the hull drifts through five metres', () => {
  const home = { x: 0, z: 0, size: 2048, water: 0, phase: 0 }
  const poses = lengths.map(swimmer)
  for (let i = 0; i <= 15; i++) {
    const t = 95.75 + i / 60
    const hull = [{ id: 1, x: 4.8 + .2 * i / 15, y: 0, z: 0, hull: 2.6 }]
    for (const age of [0, 3]) {
      const old = swim(poses[age], home, age, t, hull)
      const late = swim(swimmer(), home, age, t, hull)
      expect(Math.hypot(old.x - late.x, old.z - late.z)).toBeLessThan(.001)
    }
  }
})

it('cancels a local visit on an empty welcome and refuses a visitor on dry ground', () => {
  const visitor = manateeVisitor(), home = { x: 0, z: 0, size: 2048, water: 0, phase: 0 }
  const guests = [{ id: 1, x: -10, y: 0, z: 4 }]
  expect(visitor(home, -4, 7, 959, guests, () => false)).toBeUndefined()
  expect(visitor(home, -4, 7, 960, guests, () => true)).toBeDefined()
  resetCreatureEvents()
  expect(visitor(home, -4, 7, 961, [])).toBeUndefined()
})

it('keeps the far skin together across a tile seam and holds a paused visitor through a garden survey', async () => {
  const { ctx, waft, ground } = marsh(562949)
  if (!waft) throw Error('Missing garden')
  const gardeners = { route: waft, update() {}, dispose() {}, round: () => undefined }
  const scene = new T.Scene(), camera = new T.PerspectiveCamera()
  const game = { scene, camera, worldInView: false, isPaused: false, landingSettled: false }
  ctx.game = game as unknown as Game
  const kind = worldSeaKind.value, altitude = worldLavaAltitude.value
  let t = 960 - 85, clock = 0, frozen = false
  ctx.liquidHeightAt = () => frozen ? -Infinity : worldLavaAltitude.value
  params.set(worldSeaKind.def.id, 1)
  setDayClock(() => t)
  setSeaClock(() => clock)
  snapSeaLevel()
  const calls: CreatureEvent[] = []
  setCreatureRoom({ active: () => true, speaksFor: () => true, send: e => calls.push(e) })
  const family = drain(manateeSteps(ctx, gardeners))
  const horizon = vi.spyOn(curve, 'overHorizon')
  try {
    const home = family.home!, root = family.roots[1]
    const top = root.parent!
    const start = vi.spyOn(family.bodies, 'sliced')
    game.worldInView = true
    camera.position.set(home.x + ctx.data.size / 3, home.water, home.z)
    family.update(0)
    expect(start).not.toHaveBeenCalled()
    expect(family.bodies.done).toBe(false)
    camera.position.set(home.x, home.water, home.z)
    family.update(0)
    expect(family.bodies.done).toBe(true)
    expect(top.visible).toBe(true)
    start.mockRestore()
    game.worldInView = false
    const v = { id: 1, x: home.x - 8, y: 0, z: home.z + 4 }
    manateeVisitor()(home, home.x - 4, home.z + 7, t, [v])
    const event = calls[0]
    receiveCreatureEvent(event)
    t = event.start + 14
    camera.position.set(home.x + 45, -1, home.z)
    family.update(1)
    scene.updateMatrixWorld(true)
    const held = root.position.clone()
    const expected = manateeSkeleton(1)
    const trip = { ...event, x: event.x / 4, z: event.z / 4 }
    animateManatee(expected, swim(swimmer(), home, 1, t, [], trip), home, ground, ctx.liquidHeightAt)
    expect(held.distanceTo(expected.root.position)).toBeLessThan(.001)
    takeCreatureEvent(event.plan, 0, 0, t)
    game.isPaused = true
    camera.position.x += home.size
    horizon.mockImplementation((x, z) => x !== top.position.x || z !== top.position.z)
    family.update(2)
    scene.updateMatrixWorld(true)
    const far = top.children.find((m): m is T.SkinnedMesh => m instanceof T.SkinnedMesh && m.visible)!
    for (const bone of far.skeleton.bones) {
      const p = new T.Vector3().setFromMatrixPosition(bone.matrixWorld)
      expect(p.distanceTo(top.position)).toBeLessThan(14)
    }
    horizon.mockReturnValue(false)
    t += 1
    gardeners.route = { ...waft }
    family.update(3)
    // The survey runs in slices between timers: a busy machine takes longer than waitFor's one second.
    await vi.waitFor(() => expect(family.home).toBeDefined(), { timeout: 20_000 })
    family.update(4)
    expect(root.position.equals(held)).toBe(true)
    expect(calls).toHaveLength(1)
    game.isPaused = false
    family.update(5)
    animateManatee(expected, swim(swimmer(), home, 1, t, [], trip), home, ground, ctx.liquidHeightAt)
    expect(root.position.distanceTo(expected.root.position)).toBeLessThan(.001)
    frozen = true
    family.update(6)
    expect(top.visible).toBe(false)
    expect(animateManatee(expected, swimmer(), home, ground, ctx.liquidHeightAt)).toBe(false)
    expect(expected.root.position.toArray().every(Number.isFinite)).toBe(true)
    frozen = false
    clock = 1
    params.set(worldLavaAltitude.def.id, altitude + 1, 'remote')
    family.update(7)
    expect(top.visible).toBe(false)
    clock += GLIDE_SECONDS + .1
    family.update(8)
    await vi.waitFor(() => expect(family.home?.water).toBe(altitude + 1), { timeout: 20_000 })
    family.update(9)
    expect(family.roots.every(m => m.position.toArray().every(Number.isFinite))).toBe(true)
  } finally {
    horizon.mockRestore()
    family.dispose()
    setCreatureRoom(undefined)
    resetCreatureEvents()
    setDayClock(roomSeconds)
    params.set(worldLavaAltitude.def.id, altitude, 'local')
    snapSeaLevel()
    setSeaClock()
    params.set(worldSeaKind.def.id, kind)
  }
})

it('leaves the Buggy on dry ground while the manatee lens dives, then releases it on the first input', () => {
  const { ctx, waft, ground } = marsh(562949)
  const scene = new T.Scene(), camera = new T.PerspectiveCamera()
  ctx.game = { scene, camera } as Game
  const kind = worldSeaKind.value
  params.set(worldSeaKind.def.id, 1)
  const family = drain(manateeSteps(ctx, { route: waft, update() {}, dispose() {}, round: () => undefined }))
  try {
    const size = ctx.data.size, time = 960 + 15 - family.home!.phase
    const land = { size, heightAt: ground, liquidHeightAt: ctx.liquidHeightAt, lavaAt: () => false,
      upAt: (x: number, z: number) => ctx.sampler.normalAt(x, z, new T.Vector3()).y }
    const ask = (t: number) => family.whereabouts('manatee', t)
    const url = new URLSearchParams('planet=swamp&seed=562949&meet=manatee')
    const terrain: Pick<Terrain, 'size' | 'meetStart'> = { size, meetStart: (name, aspect, others, slot, mine) =>
      meetReply(name, ask, time, land, aspect, others, slot, mine) }
    for (const [still, aspect] of [[false, 1.6], [false, 390 / 844], [true, 390 / 844]] as const) {
      const world = { terrain, aspect, opens: false, setHour() {} }
      const link = readLinkStart(url, () => {}, false, () => 0)
      const placed = link.take(world)
      if (!placed) throw Error('No shore parking')
      const start = link.again({ ...world, lifting: true, mine: placed.position })
      if (!start?.pose || start.follow !== 'manatee') throw Error('No underwater view')
      expect(start.position.distanceTo(placed.position)).toBeLessThan(.001)
      const { position, pose } = start
      const back = wrapDistance(position.x, position.z, pose.x, pose.z, size)
      console.info('Mire shore', { still, back, height: position.y, lens: pose.y })
      expect(position.y).toBeGreaterThan(family.home!.water)
      expect(back).toBeLessThanOrEqual(LINK_POSE_FAR)
      let eye: MeetPose | undefined, released = false
      const hold = linkCameraHold({ armHeld: true, holdArm() {}, holdLine() {}, holdPose: p => { eye = p },
        releaseArm: () => { released = true } }, () => size, { ground, still: () => still })
      hold.take(start, 0)
      const frame = (t: number, drive = false) => hold.step(1/60, 1, position.x, position.z, drive, ask(t))
      frame(time)
      // A still lens aimed ten seconds ahead held steady on an empty
      // bed. Project both swimmers at the instant the cover lifts.
      const lens = new T.PerspectiveCamera(camFov.value, aspect, .1, 100)
      lens.position.set(eye!.x, eye!.y, eye!.z)
      lens.rotation.set(eye!.pitch, eye!.yaw, 0, 'YXZ')
      lens.updateMatrixWorld()
      for (const elapsed of still ? [0, 2, 4] : [0]) {
        const here = ask(time + elapsed)!
        for (const animal of [here, here.herd![2]]) {
          const centre = new T.Vector3(animal.x, animal.y! + animal.tall! / 2, animal.z).project(lens)
          expect(Math.max(Math.abs(centre.x), Math.abs(centre.y), Math.abs(centre.z))).toBeLessThan(1)
        }
      }
      frame(time + 1)
      expect(hold.posed).toBe(true)
      expect(eye!.y).toBeLessThan(family.home!.water)
      expect(eye!.y).toBeGreaterThanOrEqual(ground(eye!.x, eye!.z) + LINK_POSE_CLEAR)
      // It goes along with her, also for who asked for less motion: she would swim out of a picture that stands. There it does not turn.
      expect(Math.hypot(eye!.x - pose.x, eye!.z - pose.z)).toBeGreaterThan(.05)
      frame(time + 1, true)
      expect(released && !hold.held).toBe(true)
      const reload = readLinkStart(url, () => {}, true, () => 0)
      expect(reload.orSaved(() => true)).toBe(true)
      expect(reload.take(world)).toBeUndefined()
    }
  } finally {
    family.dispose()
    params.set(worldSeaKind.def.id, kind)
  }
})
