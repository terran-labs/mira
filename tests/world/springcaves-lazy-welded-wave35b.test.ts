/**
 * Lazy welded hood + FIX_INTERNAL_EDGES trimesh materialization for SpringCaves
 * (Wave 35B, #151):
 * - Default eager mode (`lazyWelded = false`) preserves immediate build of every cave.
 * - Lazy mode (`lazyWelded = true`) builds only the single cave nearest spawn at boot
 *   (warming the welded cave-rock pipeline via precompileMeshes() and keeping boot colliders at 1),
 *   defers distant caves across pre-spawn lobby/aerial camera passes, and materializes deferred
 *   caves seamlessly on player approach, toroidal mover approach, or in-play camera approach.
 */
import { afterEach, beforeAll, describe, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import { params } from '../../shared/params'
import { terrainCaves } from '../../shared/previewParams'
import '../../src/world/terrain/settings'
import '../../src/core/quality'
import { RAPIER, createWorld, initPhysics } from '../../src/core/physics'
import { applyPlanet } from '../../src/world/planets'
import { currentTerrainSettings } from '../../src/world/terrain/settings'
import { generateTerrain } from '../../src/world/terrain/generate'
import { HeightSampler, sealSeam } from '../../src/world/terrain/sampler'
import { createTerrainMaterial } from '../../src/world/terrain/material'
import { createCaveRock } from '../../src/world/terrain/caves/rockMaterial'
import { SpringCaves } from '../../src/world/terrain/SpringCaves'
import { worldSpringCaves } from '../../src/world/terrain/springCaveLayout'
import { horizonSky } from '../../src/world/sky/horizonSky'

beforeAll(initPhysics)

afterEach(() => {
  applyPlanet('volcanic', 1, { nameSeed: 0 })
  params.set(terrainCaves.def.id, terrainCaves.def.default)
  params.set(worldSpringCaves.def.id, worldSpringCaves.def.default)
})

function torusDist(ax: number, az: number, bx: number, bz: number, size: number): number {
  const half = size * 0.5
  let dx = ax - bx, dz = az - bz
  if (dx > half) dx -= size; else if (dx < -half) dx += size
  if (dz > half) dz -= size; else if (dz < -half) dz += size
  return Math.hypot(dx, dz)
}

describe('SpringCaves lazy welded materialization (Wave 35B, #151)', () => {
  it('keeps eager default (lazyWelded = false) building every welded cave immediately', () => {
    applyPlanet('volcanic', 4, { nameSeed: 1 })
    params.set(terrainCaves.def.id, 1)
    const data = generateTerrain(4, currentTerrainSettings()); sealSeam(data)
    const caves = data.caves ?? []
    expect(caves.length).toBeGreaterThanOrEqual(2)

    const sampler = new HeightSampler(data)
    const scene = new THREE.Scene()
    const world = createWorld(9.81)
    const look = createTerrainMaterial()
    const rock = createCaveRock(look)
    try {
      const sys = new SpringCaves(scene, world, sampler, undefined, look, rock)
      expect(sys.siteCount).toBe(caves.length)
      expect(sys.builtCount).toBe(caves.length)
      expect(world.colliders.len()).toBe(caves.length)
      expect([...sys.precompileMeshes()]).toHaveLength(caves.length)
      sys.dispose()
      expect(world.colliders.len()).toBe(0)
    } finally {
      rock.dispose()
      look.dispose()
      world.free()
    }
  })

  it('builds only the nearest cave at boot in lazyWelded mode and materializes distant caves on player or toroidal mover approach', () => {
    applyPlanet('volcanic', 4, { nameSeed: 1 })
    params.set(terrainCaves.def.id, 1)
    const data = generateTerrain(4, currentTerrainSettings()); sealSeam(data)
    const caves = data.caves ?? []
    expect(caves.length).toBeGreaterThanOrEqual(3)
    const spawn = data.layout.spawns?.[0] ?? { x: 0, z: 0 }
    const sorted = [...caves].sort(
      (a, b) => torusDist(a.x, a.z, spawn.x, spawn.z, data.size) - torusDist(b.x, b.z, spawn.x, spawn.z, data.size),
    )
    const nearest = sorted[0]
    const farPlayerCave = sorted[1]
    const farMoverCave = sorted[2]

    const sampler = new HeightSampler(data)
    const scene = new THREE.Scene()
    const world = createWorld(9.81)
    const look = createTerrainMaterial()
    const rock = createCaveRock(look)
    const cam = new THREE.PerspectiveCamera()
    // Pre-spawn lobby/aerial camera hovering right over a distant cave must not trigger lazy build before syncColliders.
    cam.position.set(farPlayerCave.x, farPlayerCave.y + 30, farPlayerCave.z)

    try {
      const sys = new SpringCaves(scene, world, sampler, cam, look, rock, true)
      expect(sys.siteCount).toBe(caves.length)
      expect(sys.builtCount).toBe(1)
      expect(world.colliders.len()).toBe(1)

      const bootMeshes = [...sys.precompileMeshes()]
      expect(bootMeshes).toHaveLength(1)
      expect(bootMeshes[0].name).toBe('spring-cave')
      expect(bootMeshes[0].position.x).toBeCloseTo(nearest.x, 2)
      expect(bootMeshes[0].position.z).toBeCloseTo(nearest.z, 2)

      // Pre-spawn update with camera over distant cave stays lazy (Wave 31A lesson).
      sys.update(1 / 60)
      expect(sys.builtCount).toBe(1)
      expect(world.colliders.len()).toBe(1)

      // Sync player at spawn (both far caves > 600 m away): still 1 built.
      cam.position.set(spawn.x, 20, spawn.z)
      sys.syncColliders(spawn.x, spawn.z)
      sys.update(1 / 60)
      expect(sys.builtCount).toBe(1)
      expect(world.colliders.len()).toBe(1)

      // Approach farPlayerCave at wrapped tile image (+data.size in X): hood + FIX_INTERNAL_EDGES trimesh materialize.
      const wrappedPlayerX = farPlayerCave.x + data.size
      const wrappedPlayerZ = farPlayerCave.z
      sys.syncColliders(wrappedPlayerX + 60, wrappedPlayerZ)
      expect(sys.builtCount).toBe(2)
      expect(world.colliders.len()).toBe(2)

      world.step()
      const rayX = wrappedPlayerX + farPlayerCave.dirX * (farPlayerCave.depthFront * 0.35)
      const rayZ = wrappedPlayerZ + farPlayerCave.dirZ * (farPlayerCave.depthFront * 0.35)
      const roofHit = world.castRay(
        new RAPIER.Ray({ x: rayX, y: farPlayerCave.y + farPlayerCave.archHeight + 25, z: rayZ }, { x: 0, y: -1, z: 0 }),
        45,
        true,
      )
      expect(roofHit, 'lazily built welded cave roof trimesh must catch downward ray').not.toBeNull()

      // Keep player stationary far from farMoverCave, move a toroidal remote mover within clearRadius + 240 m.
      const stayX = spawn.x
      const stayZ = spawn.z
      sys.syncColliders(stayX, stayZ)
      const mover = world.createRigidBody(
        RAPIER.RigidBodyDesc.kinematicPositionBased().setTranslation(stayX + 10, 10, stayZ),
      )
      sys.syncColliders(stayX, stayZ, [mover])
      expect(sys.builtCount).toBe(2)

      const wrappedMoverX = farMoverCave.x - data.size
      const wrappedMoverZ = farMoverCave.z
      mover.setTranslation({ x: wrappedMoverX + 80, y: farMoverCave.y + 5, z: wrappedMoverZ }, true)
      for (let tick = 0; tick < 16; tick++) {
        sys.syncColliders(stayX, stayZ, [mover])
      }
      expect(sys.builtCount).toBe(3)
      expect(world.colliders.len()).toBe(3)

      world.step()
      const mRayX = wrappedMoverX + farMoverCave.dirX * (farMoverCave.depthFront * 0.35)
      const mRayZ = wrappedMoverZ + farMoverCave.dirZ * (farMoverCave.depthFront * 0.35)
      const moverHit = world.castRay(
        new RAPIER.Ray({ x: mRayX, y: farMoverCave.y + farMoverCave.archHeight + 25, z: mRayZ }, { x: 0, y: -1, z: 0 }),
        45,
        true,
      )
      expect(moverHit, 'mover-triggered welded cave trimesh must sit at mover wrapped tile').not.toBeNull()

      // Rebuild resets cleanly back to 1 eager cave + 1 collider, and dispose frees all colliders.
      cam.position.set(spawn.x, 20, spawn.z)
      sys.rebuild()
      expect(sys.builtCount).toBe(1)
      expect(world.colliders.len()).toBe(1)

      sys.dispose()
      expect(world.colliders.len()).toBe(0)
      expect(scene.children).toHaveLength(0)
    } finally {
      rock.dispose()
      look.dispose()
      world.free()
    }
  })

  it('applies cached caveMouthSky and springWaterBounce immediately when deferred cold caves materialize', () => {
    applyPlanet('alpine', 4, { nameSeed: 1 })
    params.set(terrainCaves.def.id, 1)
    const data = generateTerrain(4, currentTerrainSettings()); sealSeam(data)
    const caves = data.caves ?? []
    expect(caves.length).toBeGreaterThanOrEqual(2)
    const spawn = data.layout.spawns?.[0] ?? { x: 0, z: 0 }
    const farCave = [...caves].sort(
      (a, b) => torusDist(b.x, b.z, spawn.x, spawn.z, data.size) - torusDist(a.x, a.z, spawn.x, spawn.z, data.size),
    )[0]
    expect(farCave.hot).toBe(false)

    const sampler = new HeightSampler(data)
    const scene = new THREE.Scene()
    const world = createWorld(9.81)
    const look = createTerrainMaterial()
    const rock = createCaveRock(look)
    const cam = new THREE.PerspectiveCamera()
    cam.position.set(spawn.x, 20, spawn.z)

    try {
      const sys = new SpringCaves(scene, world, sampler, cam, look, rock, true)
      expect(sys.builtCount).toBe(1)

      const prevValid = horizonSky.valid
      horizonSky.valid = true
      try {
        sys.setMouthSky()
      } finally {
        horizonSky.valid = prevValid
      }

      // Now trigger lazy visual build via in-play camera approach after syncColliders.
      sys.syncColliders(spawn.x, spawn.z)
      cam.position.set(farCave.x + 120, farCave.y + 15, farCave.z)
      // At most one cave is built a frame, and others may stand near this one (#1009).
      for (let i = 0; i < caves.length; i++) sys.update(1 / 60)
      expect(sys.builtCount).toBeGreaterThanOrEqual(2)

      const meshes = [...sys.precompileMeshes()]
      const builtFar = meshes.find(
        m => torusDist(m.position.x, m.position.z, farCave.x, farCave.z, data.size) < 1e-2,
      )
      expect(builtFar).toBeDefined()
      expect(builtFar!.userData.springWaterBounce).toBe(1)
      expect(builtFar!.userData.caveMouthSky).toBeDefined()

      sys.dispose()
      expect(world.colliders.len()).toBe(0)
    } finally {
      rock.dispose()
      look.dispose()
      world.free()
    }
  })
})
