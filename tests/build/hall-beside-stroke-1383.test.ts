import { expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import { canonicalNameSeed, canonicalSeed } from '../../shared/publicWorldIdentity'
import { GROUP_TERRAIN, GROUP_VEHICLE, initPhysics, RAPIER } from '../../src/core/physics'
import { harness } from '../vehicles2/harness'
import { createVehicle } from '../../src/vehicles'
import { applyPlanet } from '../../src/world/planets'
import { snapSeaLevel } from '../../src/world/seaLevel'
import { currentTerrainSettings } from '../../src/world/terrain/settings'
import { generateTerrain, type TerrainData } from '../../src/world/terrain/generate'
import { changedGround } from '../../src/world/terrain/groundTiles'
import { HeightSampler, sealSeam } from '../../src/world/terrain/sampler'
import { SCULPT, type SculptStamp } from '../../src/world/terrain/sculpt'
import { createTerrainMaterial } from '../../src/world/terrain/material'
import { Caverns } from '../../src/world/terrain/caves/Caverns'
import { WorkerCaves } from '../../src/world/terrain/caves/caveWorkerClient'
import { centreline, floorAt, toWorld, type CavernPlacement } from '../../src/world/terrain/caves/cavernShape'
import { buildCavernVolume, nearVoxel } from '../../src/world/terrain/caves/cavernVolume'
import { applyRealHoleOpenings } from '../../src/world/terrain/caves/realHoles'
import { createCaveRock } from '../../src/world/terrain/caves/rockMaterial'
import { caveDripstoneDensity, wonderLodForCurrentQuality } from '../../src/world/terrain/caves/formations'
import { hallVault } from '../../src/world/terrain/caves/formations/greatHall'
import { canGrowHall, growHallStone } from '../../src/world/terrain/caves/formations/hallStone'

// Deliver real worker geometry in a controlled order. The distant surface can arrive
// several frames before the near stone even when both requests finish successfully.
function replies(data: TerrainData, c: CavernPlacement, caves: number) {
  const port = new class extends EventTarget { postMessage() {} }()
  const page = new WorkerCaves(port, caves, data)
  const index = data.caverns!.indexOf(c)
  const volume = buildCavernVolume(data, c, nearVoxel(c))
  const hall = { density: caveDripstoneDensity.value, lod: wonderLodForCurrentQuality() }
  const stone = growHallStone(data, c, volume, hall)!
  expect(stone).toBeDefined()
  function send(voxel: 1 | 2) {
    const reply = voxel === 1 ? { ...volume, hall: stone } : buildCavernVolume(data, c, 2)
    port.dispatchEvent(new MessageEvent('message', { data: { caves, index, voxel, hall, volume: reply } }))
  }
  return { page, stone, send }
}

it('keeps the main column solid throughout a wide stroke beside the Desert hall', async () => {
  await initPhysics()
  const seed = canonicalSeed('desert')
  applyPlanet('desert', seed, { fresh: true, resetWorld: true, nameSeed: canonicalNameSeed('desert') })
  snapSeaLevel()
  function ground(sculpt?: SculptStamp[]) {
    const data = generateTerrain(seed, currentTerrainSettings(), { sculpt })
    sealSeam(data)
    applyRealHoleOpenings(data)
    return data
  }
  const old = ground()
  const size = (c: CavernPlacement) => c.chamberLong * c.chamberWide * c.chamberHeight
  const c = old.caverns!.filter(canGrowHall).sort((a, b) => size(b) - size(a))[0]
  const edited = ground([{ t: SCULPT.raise, x: c.centreX + c.clearRadius + 12, z: c.centreZ, r: 80, a: 6 }])
  const now = edited.caverns![old.caverns!.indexOf(c)]
  const changed = changedGround(old, edited)!
  expect(changed).toBeTruthy()
  // Keep only the hall's network in the scene.
  old.caverns = [c]
  edited.caverns = [now]
  const before = replies(old, c, 1), after = replies(edited, now, 2)
  const sampler = new HeightSampler(old), camera = new THREE.PerspectiveCamera(70, 1, 0.1, 1000)
  const h = harness(9.81, false), { world } = h
  h.terrain.heightAt = () => floorAt(c, vault.s)
  const look = createTerrainMaterial(), rock = createCaveRock(look)
  const caves = new Caverns(h.game.scene, world, sampler, camera, look, rock)
  const vault = hallVault(c), foot = before.stone.feet[0]
  const seat = toWorld(c, vault.s, vault.t, { x: 0, z: 0 })
  const eye = floorAt(c, vault.s) + 2
  // Probe from the lane towards the first shaft at chassis height. The physics
  // engine can weld vertices, so compare contact distances, not vertex order.
  const centre = new THREE.Vector3(c.centreX + foot.x, before.stone.solid.vertices[1] + 1.6, c.centreZ + foot.z)
  const dir = new THREE.Vector3(centre.x - seat.x, 0, centre.z - seat.z).normalize()
  const ray = new RAPIER.Ray(centre.clone().addScaledVector(dir, -6), dir)
  const { vertices, indices } = before.stone.solid
  const reference = world.createCollider(RAPIER.ColliderDesc.trimesh(vertices, indices, RAPIER.TriMeshFlags.FIX_INTERNAL_EDGES)
    .setTranslation(c.centreX, 0, c.centreZ))
  const contact = reference.castRay(ray, 6, false)
  world.removeCollider(reference, false)
  expect(contact).toBeGreaterThan(0)
  expect(contact).toBeLessThan(6)

  function frame(p = seat) {
    camera.position.set(p.x, eye, p.z)
    camera.lookAt(centre.x, eye, centre.z)
    camera.updateMatrixWorld()
    caves.syncColliders(p.x, p.z)
    caves.update(1 / 60)
    caves.afterCamera()
  }

  function checkSeat() {
    frame()
    const wonders = caves.wonderMeshes()
    expect(wonders).toHaveLength(1)
    expect(wonders[0].visible).toBe(true)
    let hits = 0
    world.forEachCollider(col => {
      if (!col.isEnabled() || col.isSensor()) return
      const bits = col.collisionGroups()
      if (!(bits & GROUP_VEHICLE) || !((bits >>> 16) & GROUP_TERRAIN)) return
      const distance = col.castRay(ray, 6, false)
      if (distance >= 0 && Math.abs(distance - contact) < 0.01) hits++
    })
    expect(hits, 'one solid shaft at chassis height').toBe(1)
    return wonders[0].levelMeshes[0].geometry.getAttribute('position').array
  }

  // Move the driver and camera together along the passage and beyond the
  // approach range. Looking up from the same seat would never leave the hall.
  function returnDrive(expected: Float32Array) {
    const route = []
    for (let s = vault.s; s > -650; s -= 4) {
      route.push(toWorld(c, s, centreline(c, Math.max(0, s)), { x: 0, z: 0 }))
    }
    for (const p of route) frame(p)
    for (const p of route.reverse()) frame(p)
    expect(checkSeat() === expected).toBe(true)

    const start = centre.clone().addScaledVector(dir, -9)
    start.y = eye - 1
    const buggy = createVehicle(h.game, h.terrain, 'buggy', start)
    buggy.isLocal = true
    h.game.input.state.y = 0
    buggy.teleport(start, Math.atan2(-dir.x, -dir.z))
    h.step(buggy, 40)
    let closest = Infinity
    for (let i = 0; i < 180; i++) {
      const v = buggy.body.linvel()
      h.game.input.state.y = Math.hypot(v.x, v.z) < 6 ? 1 : 0
      h.step(buggy)
      const p = buggy.body.translation()
      frame(p)
      closest = Math.min(closest, Math.hypot(p.x - centre.x, p.z - centre.z))
    }
    buggy.dispose()
    expect(closest).toBeLessThan(6)
    expect(closest).toBeGreaterThan(6 - contact)
    expect(checkSeat() === expected).toBe(true)
  }

  try {
    caves.fromWorker = before.page
    before.page.wantFull(old, c, null)
    before.send(1)
    expect(checkSeat() === before.stone.positions).toBe(true)
    returnDrive(before.stone.positions)
    before.page.close()
    sampler.data = edited
    caves.fromWorker = after.page
    caves.rebuild(changed)
    expect(caves.remaking).toBe(true)
    expect(checkSeat() === before.stone.positions).toBe(true)
    after.send(2)
    for (let i = 0; i < 4; i++) expect(checkSeat() === before.stone.positions).toBe(true)
    after.send(1)
    after.page.wantFull(edited, null, null)
    for (let i = 0; i < 240 && caves.remaking; i++) {
      const positions = checkSeat()
      expect(positions === (caves.remaking ? before : after).stone.positions).toBe(true)
    }
    expect(caves.remaking).toBe(false)
    expect(after.stone.positions).toEqual(before.stone.positions)
    returnDrive(after.stone.positions)
  } finally {
    after.page.close()
    caves.dispose()
    world.free()
  }
}, 60_000)
