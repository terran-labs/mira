import { expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import { canonicalNameSeed, canonicalSeed } from '../../shared/publicWorldIdentity'
import { GROUP_TERRAIN, GROUP_VEHICLE, initPhysics, RAPIER } from '../../src/core/physics'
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
import { floorAt, toWorld, type CavernPlacement } from '../../src/world/terrain/caves/cavernShape'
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
  const scene = new THREE.Scene(), world = new RAPIER.World({ x: 0, y: -9.81, z: 0 })
  const look = createTerrainMaterial(), rock = createCaveRock(look)
  const caves = new Caverns(scene, world, sampler, camera, look, rock)
  const vault = hallVault(c), foot = before.stone.feet[0]
  const seat = toWorld(c, vault.s, vault.t, { x: 0, z: 0 })
  const eye = floorAt(c, vault.s) + 2
  camera.position.set(seat.x, eye, seat.z)
  camera.lookAt(foot.x + c.centreX, eye, foot.z + c.centreZ)
  camera.updateMatrixWorld()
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

  function frame() {
    caves.syncColliders(seat.x, seat.z)
    caves.update(1 / 60)
    caves.afterCamera()
    let hit = false
    world.forEachCollider(col => {
      if (!col.isEnabled() || col.isSensor()) return
      const bits = col.collisionGroups()
      if (!(bits & GROUP_VEHICLE) || !((bits >>> 16) & GROUP_TERRAIN)) return
      const distance = col.castRay(ray, 6, false)
      if (distance >= 0 && Math.abs(distance - contact) < 0.01) hit = true
    })
    return hit
  }
  try {
    caves.fromWorker = before.page
    before.page.wantFull(old, c, null)
    before.send(1)
    expect(frame(), 'solid before the stroke').toBe(true)
    before.page.close()
    sampler.data = edited
    caves.fromWorker = after.page
    caves.rebuild(changed)
    expect(caves.remaking).toBe(true)
    const samples = [frame()]
    after.send(2)
    for (let i = 0; i < 4; i++) samples.push(frame())
    after.send(1)
    for (let i = 0; i < 60; i++) samples.push(frame())
    const missed = samples.flatMap((solid, i) => solid ? [] : [i])
    console.info('Hall contact', { contact, beforeReply: missed.filter(i => i < 5).length,
      afterReply: missed.filter(i => i >= 5).length, firstMiss: missed[0], lastMiss: missed.at(-1) })
    // A late hall is allowed to install when the camera leaves. Return to the
    // original seat to check that the replacement has the same drawing and contact.
    const origin = camera.position.clone()
    camera.position.y += 100
    camera.lookAt(seat.x, eye + 200, seat.z)
    camera.updateMatrixWorld()
    caves.afterCamera()
    camera.position.copy(origin)
    camera.lookAt(foot.x + c.centreX, eye, foot.z + c.centreZ)
    camera.updateMatrixWorld()
    expect(frame(), 'contact after looking away and back').toBe(true)
    expect(caves.remaking).toBe(false)
    expect(missed, 'frames with no column at chassis height').toEqual([])
  } finally {
    after.page.close()
    caves.dispose()
    world.free()
  }
}, 60_000)
