import { expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import { canonicalNameSeed, canonicalSeed } from '../../shared/publicWorldIdentity'
import { applyPlanet } from '../../src/world/planets'
import { snapSeaLevel } from '../../src/world/seaLevel'
import { currentTerrainSettings } from '../../src/world/terrain/settings'
import { generateTerrain } from '../../src/world/terrain/generate'
import { HeightSampler, sealSeam } from '../../src/world/terrain/sampler'
import { applyRealHoleOpenings } from '../../src/world/terrain/caves/realHoles'
import { CaveJob, type CaveFull } from '../../src/world/terrain/caves/caveWorkerJob'
import { WorkerCaves } from '../../src/world/terrain/caves/caveWorkerClient'
import { buildCavernVolume, nearVoxel } from '../../src/world/terrain/caves/cavernVolume'
import { CavernWondersObject, caveDripstoneDensity, planCavernWonders, wonderLodForCurrentQuality } from '../../src/world/terrain/caves/formations'
import { buildGreatHall, hallVault } from '../../src/world/terrain/caves/formations/greatHall'
import { waitForHalls } from '../../src/world/terrain/caves/formations/hallArrival'
import { canGrowHall, type HallVolume } from '../../src/world/terrain/caves/formations/hallStone'
import { buildSpeleothems } from '../../src/world/terrain/caves/formations/speleothems'
import { verticesReachClearLane, WonderBuilder } from '../../src/world/terrain/caves/formations/types'
import { GROUP_ALL, GROUP_TERRAIN, RAPIER, groups, initPhysics } from '../../src/core/physics'
import { createVehicle } from '../../src/vehicles'
import { harness } from '../vehicles2/harness'
import { PortalGun } from '../../src/gear/portal/PortalGun'
import { Caverns } from '../../src/world/terrain/caves/Caverns'
import { createCaveRock } from '../../src/world/terrain/caves/rockMaterial'
import { createTerrainMaterial } from '../../src/world/terrain/material'
import { floorAt, toLocal, toWorld } from '../../src/world/terrain/caves/cavernShape'

// Isolate the worker's stone on level ground so a cave wall cannot stop the buggy for it.
async function driveAtColumn(object: CavernWondersObject, hall: NonNullable<ReturnType<typeof buildGreatHall>>) {
  await initPhysics()
  const { x, z, floor } = hall.focus
  const h = harness(9.81, false)
  h.terrain.heightAt = () => floor.y
  h.world.createCollider(RAPIER.ColliderDesc.cuboid(50, 0.5, 50)
    .setTranslation(0, floor.y - 0.5, 0).setCollisionGroups(groups(GROUP_TERRAIN, GROUP_ALL)))
  const start = new THREE.Vector3(0, floor.y + 1, 10)
  const buggy = createVehicle(h.game, h.terrain, 'buggy', start)
  buggy.isLocal = true
  const before = h.world.colliders.len()
  // The tyres can stop on the apron without a rigid contact on the chassis.
  // First prove the identical approach crosses the centre without the stone.
  const ray = new THREE.Raycaster()
  const shaft = object.levelMeshes[0]
  function drive(yaw: number, solid = false) {
    h.game.input.state.y = 0
    buggy.teleport(start.set(10 * Math.sin(yaw), floor.y + 1, 10 * Math.cos(yaw)), yaw)
    h.step(buggy, 40)
    let closest = Infinity
    for (let tick = 0; tick < 180; tick++) {
      const v = buggy.body.linvel()
      h.game.input.state.y = Math.hypot(v.x, v.z) < 6 ? 1 : 0
      h.step(buggy)
      const p = buggy.body.translation()
      const distance = Math.hypot(p.x, p.z)
      closest = Math.min(closest, distance)
      // The shaft leans and has deep flutes. Its design radius is not
      // its surface. Test the visible stone at the actual chassis height.
      if (solid && distance < 2 * hall.width) {
        ray.ray.origin.set(x, p.y, z)
        ray.ray.direction.set(p.x, 0, p.z).normalize()
        const hit = ray.intersectObject(shaft, false)[0]
        expect(hit?.distance, `Inside column at ${yaw}, tick ${tick}`).toBeLessThan(distance)
      }
    }
    return closest
  }
  const directions = [0, Math.PI / 2, Math.PI, -Math.PI / 2]
  for (const yaw of directions) expect(drive(yaw), `Open floor at ${yaw}`).toBeLessThan(hall.width)
  object.attachStone(h.world, -x, -z)
  expect(h.world.colliders.len()).toBe(before + 1)
  for (const yaw of directions) {
    const closest = drive(yaw, true)
    expect(closest, `Approach at ${yaw}`).toBeLessThan(10)
  }
  object.dispose()
  expect(h.world.colliders.len()).toBe(before)
  buggy.dispose()
  h.world.free()
}

it('keeps the same rooted stones when a driver changes detail on the way to a hall', async () => {
  const seed = canonicalSeed('desert')
  applyPlanet('desert', seed, { fresh: true, resetWorld: true, nameSeed: canonicalNameSeed('desert') })
  snapSeaLevel()
  const data = generateTerrain(seed, currentTerrainSettings())
  sealSeam(data)
  applyRealHoleOpenings(data)
  const size = (c: NonNullable<typeof data.caverns>[number]) => c.chamberLong * c.chamberWide * c.chamberHeight
  const cave = data.caverns!.filter(canGrowHall).sort((a, b) => size(b) - size(a))[0]
  const index = data.caverns!.indexOf(cave)
  const lod = wonderLodForCurrentQuality(), density = caveDripstoneDensity.value
  const volume = buildCavernVolume(data, cave, nearVoxel(cave))
  const plan = planCavernWonders(data, cave, volume)
  // The worker and page place minerals on the same original rock. The
  // rounded wall is the one that stops a car, with its floor left intact.
  const attachments = volume.placementRock ?? volume.rock
  expect(plan.rock).toBe(attachments)
  const p = volume.rock.positions, anchorPositions = attachments.positions
  expect(volume.collider.vertices.every((n, i) => n === p[i])).toBe(true)
  const local = { s: 0, t: 0 }
  const ground = new HeightSampler(data)
  let lowest = Infinity, cover = Infinity
  for (let i = 0; i < p.length; i += 3) {
    if (p[i] === anchorPositions[i] && p[i + 1] === anchorPositions[i + 1] && p[i + 2] === anchorPositions[i + 2]) continue
    toLocal(cave, anchorPositions[i] + cave.centreX, anchorPositions[i + 2] + cave.centreZ, local)
    lowest = Math.min(lowest, anchorPositions[i + 1] - floorAt(cave, local.s))
    cover = Math.min(cover, ground.heightAt(p[i] + cave.centreX, p[i + 2] + cave.centreZ) - p[i + 1])
  }
  expect(Number.isFinite(lowest)).toBe(true)
  expect(lowest).toBeGreaterThan(1)
  expect(cover).toBeGreaterThanOrEqual(8.5)
  const bd = new WonderBuilder()
  buildSpeleothems(bd, cave, plan.speleothems, plan.palette, lod, attachments, plan.ground)
  const hall = buildGreatHall(bd, cave, plan.palette, lod, attachments, plan.ground!)!
  expect(hall).toBeTruthy()
  const want = bd.data()

  // The phone uses a separate profile for the shoulder, drops and curtain.
  // A longer fold must still fit above the drive and stay joined to the roof.
  for (const detail of [1, 2] as const) {
    const phone = new WonderBuilder()
    const reduced = buildGreatHall(phone, cave, plan.palette, detail, attachments, plan.ground!)
    expect(reduced).toBeDefined()
    if (detail === 1) expect(reduced?.pleats).toBe(true)
    expect(verticesReachClearLane(cave, phone.pos, 0, 0.45, plan.ground)).toBe(false)
    expect(phone.data().normals.every(Number.isFinite)).toBe(true)
  }

  const old = { lod, density: density / 2 }
  const port = new class extends EventTarget {
    sent?: CaveFull
    postMessage(message: CaveFull) { this.sent = message }
  }()
  const page = new WorkerCaves(port, 1, data)
  page.wantFull(data, cave, null)
  const emit = (data: unknown) => port.dispatchEvent(new MessageEvent('message', { data }))
  emit({ caves: 1, world: 'desert', voxel: 1, index, volume, hall: old })
  expect(page.hasFull(data, cave)).toBe(false)
  const detached = await new Promise<boolean>((resolve, reject) => {
    const job = new CaveJob((m, transfer) => {
      if (!('index' in m) || m.voxel !== 1) return
      job.end()
      if ('error' in m) { reject(new Error(m.error)); return }
      const src = m.volume.hall
      if (!src) { reject(new Error('Missing hall')); return }
      emit(structuredClone(m, { transfer }))
      resolve([src.positions, src.normals, src.indices, src.rockData, src.fill, src.mouth,
        src.sand, src.solid.vertices, src.solid.indices].every(a => a.byteLength === 0))
    })
    job.start(1, 'desert', data)
    job.full(1, index, old)
    job.full(1, index, port.sent!.hall)
  })
  expect(detached).toBe(true)
  const got = page.takeFull(data, cave) as HallVolume
  const stone = got.hall!
  expect([stone.lod, stone.density]).toEqual([lod, density])
  const material = new THREE.MeshBasicMaterial({ side: THREE.DoubleSide })
  const host = new THREE.Mesh(new THREE.BufferGeometry(), material)
  const object = new CavernWondersObject(planCavernWonders(data, cave, got), material, 0, 0, true, lod, [], got, host)
  const g = object.levelMeshes[0].geometry
  for (const [name, actual, expected] of [
    ['position', stone.positions, want.positions], ['normal', stone.normals, want.normals],
    ['index', stone.indices, want.indices], ['cavernData', stone.rockData, new Float32Array(bd.rockData)],
    ['caveFill', stone.fill, new Float32Array(bd.fill)], ['caveMouth', stone.mouth, new Float32Array(bd.mouth)],
  ] as const) {
    expect(Buffer.from(actual.buffer).equals(Buffer.from(expected.buffer)), name).toBe(true)
    expect((name === 'index' ? g.index! : g.getAttribute(name)).array).toBe(actual)
  }
  expect(verticesReachClearLane(cave, Array.from(stone.solid.vertices), 0, 0.45, plan.ground)).toBe(false)
  expect(verticesReachClearLane(cave, Array.from(stone.positions), 0, 0.45, plan.ground)).toBe(false)
  await driveAtColumn(object, hall)

  // A jump can put the driver in the hall before its stone arrives. Facing the
  // columns, or standing in their footprint, must never trigger the switch.
  const late = new CavernWondersObject(plan, material, 0, 0, true, lod, [], volume, host, page)
  const h = harness(9.81, false)
  late.attachStone(h.world, cave.centreX, cave.centreZ)
  const mesh = late.levelMeshes[0], before = mesh.geometry
  const reply = () => emit({ caves: 1, world: 'desert', voxel: 1, index, volume: got, hall: { lod, density } })
  reply()
  expect(mesh.geometry).toBe(before)
  const { x, z } = hall.focus
  const eye = new THREE.Vector3(cave.centreX + x, 0, cave.centreZ + z)
  const look = (visible: boolean, vehicleX: number) => late.hall!.afterCamera({ sees: () => visible }, eye, data.size, vehicleX, eye.z)
  look(true, eye.x - 60)
  look(false, eye.x)
  await late.hall!.covered(10, x, z)
  expect(mesh.geometry).toBe(before)
  expect(h.world.colliders.len()).toBe(0)
  look(false, eye.x - 60)
  expect(mesh.geometry.getAttribute('position').array).toBe(stone.positions)
  expect(h.world.colliders.len()).toBe(1)
  late.dispose()
  expect(h.world.colliders.len()).toBe(0)
  h.world.free()

  const entries = [{ placement: cave, near: null, wonders: null }]
  expect(waitForHalls(data, page, entries, cave.centreX + data.size / 2, cave.centreZ, 10)).toBeUndefined()
  const waiting = page.underCover(cave, 10)
  expect(waiting).toBeDefined()
  page.wantFull(data, null, null)
  reply()
  await waiting
  expect(page.takeFull(data, cave)).toBe(got)
  await page.underCover(cave, 1)
  expect(page.hasFull(data, cave)).toBe(false)
  reply()
  expect(page.takeFull(data, cave)).toBe(got)
  host.geometry.dispose()
  material.dispose()
  page.close()

  // A guest's portal reaches the hall before our driver approaches its streaming ring.
  // Use the transferred worker answer above, with only this cave in the scene.
  data.caverns = [cave]
  const visit = harness(9.81, false), camera = new THREE.PerspectiveCamera()
  Object.assign(visit.game, { camera, time: 1 })
  const terrainMaterial = createTerrainMaterial(), rock = createCaveRock(terrainMaterial)
  const caves = new Caverns(visit.game.scene, visit.world, new HeightSampler(data), camera, terrainMaterial, rock)
  const worker = new WorkerCaves(port, 2, data, false)
  caves.fromWorker = worker
  visit.terrain.preparePortalCave = (x, y, z) => caves.preparePortalCave(x, y, z)
  const gun = new PortalGun(visit.game, {
    self: () => 1, localVehicle: () => undefined, terrain: () => visit.terrain,
    wrapSize: () => data.size, inHand: () => false,
  })
  try {
    const room = hallVault(cave), exit = toWorld(cave, room.s, room.t, { x: 0, z: 0 })
    const y = floorAt(cave, room.s) + 2
    camera.position.set(cave.centreX - data.size * 0.45, y, cave.centreZ)
    const step = () => { caves.syncColliders(camera.position.x, camera.position.z); caves.update(1 / 60) }
    const place = (slot: 0 | 1, x: number, z: number) =>
      gun.applyRemote(2, { slot, p: [x, y, z], n: [0, 0, 1], up: [0, 1, 0] })
    port.sent = undefined
    place(0, camera.position.x, camera.position.z)
    place(1, camera.position.x + 10, camera.position.z)
    step()
    expect(port.sent).toBeUndefined()
    place(1, exit.x, exit.z)
    step()
    expect(port.sent).toMatchObject({ kind: 'caveFull', caves: 2, index: 0, hall: { density, lod } })
    emit({ caves: 2, world: 'desert', voxel: 1, index: 0, volume: got, hall: { lod, density } })
    for (let i = 0; i < 120 && !caves.nearBuiltCount; i++) step()
    expect(caves.wonderMeshes()[0]?.levelMeshes[0].geometry.getAttribute('position').array).toBe(stone.positions)
    expect(caves.solidCaves).toBe(1)
  } finally {
    gun.dispose()
    worker.close()
    caves.dispose()
    rock.dispose()
    terrainMaterial.dispose()
    visit.world.free()
  }
}, 30_000)
