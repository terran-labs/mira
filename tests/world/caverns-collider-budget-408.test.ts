/**
 * Urgent vs time-sliced non-urgent cavern collider budgeting (#408, #151):
 * - Incremental volume stepping produces bit-identical ground, rock, and collider arrays.
 * - Distant non-urgent caverns (outside `clearRadius + URGENT_COLLIDER_MARGIN`) slice volume
 *   construction across frames instead of blocking a single frame for 40..80+ ms.
 * - Player-imminent or mover-imminent caverns (within `clearRadius + URGENT_COLLIDER_MARGIN`)
 *   always materialize synchronously on the exact frame of approach so no vehicle can clip
 *   or fall through an unbuilt cavern collider.
 */
import { afterEach, beforeAll, describe, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import { params } from '../../shared/params'
import { terrainCaves } from '../../shared/previewParams'
import '../../src/world/terrain/settings'
import '../../src/core/quality'
import { createWorld, initPhysics, RAPIER } from '../../src/core/physics'
import { applyPlanet } from '../../src/world/planets'
import { snapSeaLevel } from '../../src/world/seaLevel'
import { currentTerrainSettings } from '../../src/world/terrain/settings'
import { generateTerrain } from '../../src/world/terrain/generate'
import { HeightSampler, sealSeam } from '../../src/world/terrain/sampler'
import { createTerrainMaterial } from '../../src/world/terrain/material'
import { createCaveRock } from '../../src/world/terrain/caves/rockMaterial'
import { buildCavernVolume, createCavernVolumeStepper } from '../../src/world/terrain/caves/cavernVolume'
import { Caverns, URGENT_COLLIDER_MARGIN } from '../../src/world/terrain/caves/Caverns'
import { materializationPointOf } from '../../src/world/terrain/spawn'
import { wrapDistance } from '../../shared/wrap'

beforeAll(initPhysics)

afterEach(() => {
  applyPlanet('volcanic', 1, { nameSeed: 0 })
  snapSeaLevel()
  params.set(terrainCaves.def.id, terrainCaves.def.default)
})

describe('Caverns frame-budgeted non-urgent collider streaming (#408)', () => {
  it('sliced cavern volume construction matches synchronous buildCavernVolume bit-for-bit', () => {
    applyPlanet('archipelago', 42, { nameSeed: 1 })
    snapSeaLevel()
    params.set(terrainCaves.def.id, 1)
    const data = generateTerrain(42, currentTerrainSettings()); sealSeam(data)
    const c = data.caverns![5]
    expect(c).toBeDefined()

    const sync = buildCavernVolume(data, c, 1)
    const stepper = createCavernVolumeStepper(data, c, 1)
    let sliced = null
    let steps = 0
    while (!sliced && steps < 200) {
      sliced = stepper.step(2)
      steps++
    }
    expect(sliced).not.toBeNull()
    expect(steps).toBeGreaterThan(2)
    expect(sliced!.ground.positions).toEqual(sync.ground.positions)
    expect(sliced!.ground.indices).toEqual(sync.ground.indices)
    expect(sliced!.rock.positions).toEqual(sync.rock.positions)
    expect(sliced!.rock.indices).toEqual(sync.rock.indices)
    expect(sliced!.collider.vertices).toEqual(sync.collider.vertices)
    expect(sliced!.collider.indices).toEqual(sync.collider.indices)
  })

  it('slices distant non-urgent caverns across frames on archipelago.42 while finishing synchronously when player enters urgent range', () => {
    applyPlanet('archipelago', 42, { nameSeed: 1 })
    snapSeaLevel()
    params.set(terrainCaves.def.id, 1)
    const data = generateTerrain(42, currentTerrainSettings()); sealSeam(data)
    const ground = new HeightSampler(data)
    const spawn = materializationPointOf(ground)
    const target = (data.caverns ?? [])
      .map(c => ({ c, dist: wrapDistance(spawn.x, spawn.z, c.centreX, c.centreZ, data.size) }))
      .filter(({ c, dist }) => dist > c.clearRadius + URGENT_COLLIDER_MARGIN && dist < 240 + c.clearRadius + 40)
      .sort((a, b) => a.dist - b.dist)[0]
    expect(target, 'archipelago.42 has a cavern in the non-urgent pre-warm band from spawn').toBeDefined()
    const c5 = target!.c
    const dist = target!.dist
    // Verify the chosen cavern sits in the non-urgent pre-warm band from spawn (outside urgent margin, inside nearBuildD).
    expect(dist).toBeGreaterThan(c5.clearRadius + URGENT_COLLIDER_MARGIN)
    expect(dist).toBeLessThan(240 + c5.clearRadius + 40)

    const scene = new THREE.Scene()
    const physics = createWorld(9.81)
    const look = createTerrainMaterial()
    const rock = createCaveRock(look)
    const cam = new THREE.PerspectiveCamera()
    cam.position.set(spawn.x, 20, spawn.z)

    const caverns = new Caverns(scene, physics, ground, cam, look, rock, true, false)
    try {
      // First syncColliders at spawn starts an incremental non-urgent build instead of blocking for the whole cavern.
      caverns.syncColliders(spawn.x, spawn.z)
      expect(caverns.hasPendingNearBuild).toBe(true)
      expect(physics.colliders.len()).toBe(0)

      // Advancing while stationary drains the pending slice cleanly to completion.
      let ticks = 1
      while (physics.colliders.len() === 0 && ticks < 120) {
        caverns.syncColliders(spawn.x, spawn.z)
        ticks++
      }
      expect(physics.colliders.len()).toBe(1)
      expect(caverns.hasPendingNearBuild).toBe(false)
      expect(ticks).toBeGreaterThan(2)

      // Now test urgent escalation: rebuild, start 1 non-urgent slice at spawn, then jump player into urgent range.
      caverns.rebuild()
      expect(physics.colliders.len()).toBe(0)
      caverns.syncColliders(spawn.x, spawn.z)
      expect(caverns.hasPendingNearBuild).toBe(true)
      expect(physics.colliders.len()).toBe(0)

      // Moving player into the urgent approach ring outside the cavity attaches the prebuilt
      // 2 m fallback collider immediately on that exact call without freezing on 1 m meshing,
      // then completes the 1 m upgrade cleanly across subsequent frames (atomically swapping
      // the collider with zero duplicate or leaked colliders).
      caverns.syncColliders(c5.centreX + c5.clearRadius + 10, c5.centreZ)
      expect(physics.colliders.len()).toBe(1)
      expect(caverns.hasPendingNearBuild).toBe(true)
      expect(caverns.nearBuiltCount).toBe(0)

      let upgradeTicks = 0
      while (caverns.hasPendingNearBuild && upgradeTicks < 120) {
        caverns.syncColliders(c5.centreX + c5.clearRadius + 10, c5.centreZ)
        expect(physics.colliders.len()).toBe(1)
        upgradeTicks++
      }
      expect(caverns.hasPendingNearBuild).toBe(false)
      expect(caverns.nearBuiltCount).toBe(1)
      expect(physics.colliders.len()).toBe(1)

      // Leaving urgent approach range before the 1 m upgrade completes releases the temporary 2 m collider cleanly.
      caverns.rebuild()
      caverns.syncColliders(c5.centreX + c5.clearRadius + 10, c5.centreZ)
      expect(physics.colliders.len()).toBe(1)
      caverns.syncColliders(c5.centreX + 900, c5.centreZ + 900)
      expect(physics.colliders.len()).toBe(0)
      expect(caverns.hasPendingNearBuild).toBe(false)

      // Preempting an in-flight non-urgent slice by jumping to a different cavern's urgent approach
      // attaches its 2 m fallback immediately and starts/drains its 1 m upgrade on the next tick.
      const other = (data.caverns ?? []).find(c => c !== c5 && wrapDistance(c.centreX, c.centreZ, c5.centreX, c5.centreZ, data.size) > 400)
      if (other) {
        caverns.rebuild()
        caverns.syncColliders(spawn.x, spawn.z)
        expect(caverns.hasPendingNearBuild).toBe(true)
        const ox = other.centreX + other.clearRadius + 10, oz = other.centreZ
        caverns.syncColliders(ox, oz)
        expect(physics.colliders.len()).toBe(1)
        caverns.syncColliders(ox, oz)
        expect(caverns.hasPendingNearBuild).toBe(true)
        let preemptTicks = 0
        while (caverns.hasPendingNearBuild && preemptTicks < 120) {
          caverns.syncColliders(ox, oz)
          expect(physics.colliders.len()).toBe(1)
          preemptTicks++
        }
        expect(caverns.hasPendingNearBuild).toBe(false)
        expect(caverns.nearBuiltCount).toBe(1)
      }
    } finally {
      caverns.dispose()
      rock.dispose()
      look.dispose()
      physics.free()
    }
  })

  it('budgets multiple distant bot-triggered caverns to one non-urgent build at a time while keeping player-imminent caverns immediate', () => {
    applyPlanet('archipelago', 42, { nameSeed: 1 })
    snapSeaLevel()
    params.set(terrainCaves.def.id, 1)
    const data = generateTerrain(42, currentTerrainSettings()); sealSeam(data)
    const ground = new HeightSampler(data)
    const c0 = data.caverns![0]
    const c1 = data.caverns![1]
    const c5 = data.caverns![5]
    expect(c0 && c1 && c5).toBeTruthy()

    const scene = new THREE.Scene()
    const physics = createWorld(9.81)
    const look = createTerrainMaterial()
    const rock = createCaveRock(look)
    const cam = new THREE.PerspectiveCamera()
    cam.position.set(5000, 30, 5000)

    const caverns = new Caverns(scene, physics, ground, cam, look, rock, true, false)
    try {
      // Place two bots in the non-urgent outer ring (clearRadius + 100 m) of two separate caverns.
      const bot0 = physics.createRigidBody(RAPIER.RigidBodyDesc.kinematicPositionBased().setTranslation(c0.centreX + c0.clearRadius + 100, c0.y + 5, c0.centreZ))
      const bot1 = physics.createRigidBody(RAPIER.RigidBodyDesc.kinematicPositionBased().setTranslation(c1.centreX + c1.clearRadius + 100, c1.y + 5, c1.centreZ))

      caverns.syncColliders(5000, 5000, [bot0, bot1])
      expect(caverns.hasPendingNearBuild).toBe(true)
      expect(physics.colliders.len()).toBe(0)

      // Player jumps straight to a third cavern's mouth (urgent): player's cavern materializes immediately!
      caverns.syncColliders(c5.centreX + 15, c5.centreZ, [bot0, bot1])
      expect(physics.colliders.len()).toBe(1)

      // Subsequent ticks drain both distant bot caverns incrementally one at a time.
      let ticks = 0
      while (physics.colliders.len() < 3 && ticks < 240) {
        caverns.syncColliders(c5.centreX + 15, c5.centreZ, [bot0, bot1])
        ticks++
      }
      expect(physics.colliders.len()).toBe(3)
      expect(caverns.hasPendingNearBuild).toBe(false)
    } finally {
      caverns.dispose()
      rock.dispose()
      look.dispose()
      physics.free()
    }
  })

  it('caps non-urgent slices to one per rendered update() frame even across multiple physics substeps', () => {
    applyPlanet('archipelago', 42, { nameSeed: 1 })
    snapSeaLevel()
    params.set(terrainCaves.def.id, 1)
    const data = generateTerrain(42, currentTerrainSettings()); sealSeam(data)
    const ground = new HeightSampler(data)
    const spawn = materializationPointOf(ground)
    const scene = new THREE.Scene()
    const physics = createWorld(9.81)
    const look = createTerrainMaterial()
    const rock = createCaveRock(look)
    const cam = new THREE.PerspectiveCamera()
    cam.position.set(spawn.x, 20, spawn.z)

    const caverns = new Caverns(scene, physics, ground, cam, look, rock, true, false)
    try {
      // Simulate live game: update() runs once per visual frame while fixedUpdate calls syncColliders 4x.
      caverns.update(1 / 60)
      for (let sub = 0; sub < 50; sub++) {
        caverns.syncColliders(spawn.x, spawn.z)
      }
      // Even after 50 physics substeps inside the same visual frame, only 1 non-urgent slice ran -> collider not built yet!
      expect(caverns.hasPendingNearBuild).toBe(true)
      expect(physics.colliders.len()).toBe(0)

      // Advancing visual frames (update + syncColliders) finishes the build cleanly.
      let frames = 0
      while (physics.colliders.len() === 0 && frames < 120) {
        caverns.update(1 / 60)
        caverns.syncColliders(spawn.x, spawn.z)
        frames++
      }
      expect(physics.colliders.len()).toBe(1)
      expect(caverns.hasPendingNearBuild).toBe(false)
    } finally {
      caverns.dispose()
      rock.dispose()
      look.dispose()
      physics.free()
    }
  })

  it('precompiles both instanced logs and non-instanced beaver lodge meshes on Alpine rev-2 lakes (#408)', async () => {
    const { LakeFloorScenery } = await import('../../src/world/terrain/LakeFloorScenery')
    applyPlanet('alpine', 4, { nameSeed: 0 })
    params.set('terrain.alpineAscent', 1)
    params.set('terrain.alpineRelief', 4)
    params.set('terrain.alpineRevision', 2)
    snapSeaLevel()
    params.set(terrainCaves.def.id, 1)
    const data = generateTerrain(4, currentTerrainSettings()); sealSeam(data)
    const ground = new HeightSampler(data)
    const scene = new THREE.Scene()
    const physics = createWorld(9.81)
    const cam = new THREE.PerspectiveCamera()
    const scenery = new LakeFloorScenery(scene, physics, ground, cam)
    try {
      const warmed = [...scenery.precompileMeshes()]
      const hasInstancedLogs = warmed.some(m => (m as THREE.InstancedMesh).isInstancedMesh && (m.material as THREE.Material).name === 'Lake floor timber')
      const hasNonInstancedLodge = warmed.some(m => !(m as THREE.InstancedMesh).isInstancedMesh && (m.material as THREE.Material).name === 'Lake floor timber')
      expect(hasInstancedLogs, 'warms instanced Lake floor timber logs').toBe(true)
      expect(hasNonInstancedLodge, 'warms non-instanced Lake floor timber beaver lodge').toBe(true)
    } finally {
      scenery.dispose()
      physics.free()
    }
  })
})
