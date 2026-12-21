/**
 * Whole-codebase precompileMeshes and live NodeBuilder audit regressions (#408, #151):
 * - MiraBuggy.precompileMeshes() must include coveredWingMeshes and coveredExtraMeshes
 *   so first wing deploy or Cyber plasma plume never triggers a live NodeBuilder build.
 * - warmZorbShields() must pool and warm a real ZorbShield (mesh, beyond, morph, morphBeyond)
 *   that acquireZorbShield/releaseZorbShield reuses across activations.
 * - PortalGun must warm and reuse its real Portal A/B meshes across place and re-place cycles.
 */
import * as THREE from 'three/webgpu'
import { describe, expect, it } from 'vitest'
import { FIXED_DT, RAPIER, initPhysics } from '../../src/core/physics'
import type { Game } from '../../src/core/Game'
import { MiraBuggy } from '../../src/vehicles/MiraBuggy'
import type { BuggySkin } from '../../src/vehicles/skins/BuggySkin'
import { ZorbShield, acquireZorbShield, releaseZorbShield, warmZorbShields } from '../../src/vehicles/zorb'
import { PortalGun, type PortalVehicle } from '../../src/weapons/portal/PortalGun'
import type { Terrain } from '../../src/world/Terrain'

function makeMinimalTerrain(world: RAPIER.World): Terrain {
  world.createCollider(RAPIER.ColliderDesc.cuboid(256, 1, 256).setTranslation(0, -1, 0))
  return {
    size: 512,
    heightAt: () => 0,
    normalAt: () => new THREE.Vector3(0, 1, 0),
    surfaceAt: () => 'rock',
    spawnPoint: () => ({ position: new THREE.Vector3(0, 1, 0), heading: 0 }),
    liquidHeightAt: () => -100,
    liquidKindAt: () => null,
    update: () => {},
    dispose: () => {},
  } as unknown as Terrain
}

describe('Precompile variant coverage and mesh reuse (#408)', () => {
  it('MiraBuggy.precompileMeshes yields coveredWingMeshes and coveredExtraMeshes on view=all', async () => {
    await initPhysics()
    const world = new RAPIER.World({ x: 0, y: -22, z: 0 })
    const scene = new THREE.Scene()
    const camera = new THREE.PerspectiveCamera()
    const game = {
      scene,
      camera,
      world,
      time: 0,
      input: { state: {}, external: {}, suspended: false },
    } as unknown as Game
    const terrain = makeMinimalTerrain(world)
    const buggy = new MiraBuggy(game, terrain, new THREE.Vector3(0, 1.2, 0))

    const sparkMesh = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshBasicMaterial())
    const wingA = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshBasicMaterial())
    const wingB = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshBasicMaterial())
    const extraA = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshBasicMaterial())
    const fakeSkin = {
      motorSparksMesh: sparkMesh,
      coveredWingMeshes: [wingA, wingB],
      coveredExtraMeshes: [extraA],
      dispose() {},
    } as unknown as BuggySkin

    try {
      ;(buggy as unknown as { skin: BuggySkin }).skin = fakeSkin
      const all = [...buggy.precompileMeshes()]
      const quality = [...buggy.precompileQualityMeshes()]
      const first = [...buggy.precompileFirstMeshes()]
      expect(all).toEqual([sparkMesh, wingA, wingB, extraA])
      expect(quality).toEqual(all)
      expect(first).toEqual(all)
    } finally {
      ;(buggy as unknown as { skin: BuggySkin | null }).skin = null
      buggy.dispose()
      sparkMesh.geometry.dispose(); (sparkMesh.material as THREE.Material).dispose()
      wingA.geometry.dispose(); (wingA.material as THREE.Material).dispose()
      wingB.geometry.dispose(); (wingB.material as THREE.Material).dispose()
      extraA.geometry.dispose(); (extraA.material as THREE.Material).dispose()
      world.free()
    }
  })

  it('warmZorbShields warms and pools a real ZorbShield reused by acquireZorbShield/releaseZorbShield', () => {
    const scene = new THREE.Scene()
    const camera = new THREE.PerspectiveCamera()
    const game = { scene, camera } as unknown as Game
    const warm = warmZorbShields(game)
    try {
      // Scene stays clean right after initialization.
      expect(scene.children).toEqual([])

      const warmed = [...warm.precompileMeshes!()]
      expect(warmed).toHaveLength(1)
      const warmedMesh = warmed[0]
      expect(warmedMesh.name).toBe('zorb-shield')
      expect(warmedMesh.userData.zorbShield).toBeInstanceOf(ZorbShield)
      const warmedShield = warmedMesh.userData.zorbShield as ZorbShield
      // Real water-half and morph children live under the warmed root mesh.
      expect(warmedMesh.children).toContain(warmedShield.beyond)
      expect(warmedMesh.children).toContain(warmedShield.morph)
      expect(warmedShield.morph.children).toContain(warmedShield.morphBeyond)

      // Acquiring a ZorbShield returns that exact prewarmed instance.
      const acquired = acquireZorbShield(scene)
      expect(acquired).toBe(warmedShield)
      expect(acquired.mesh).toBe(warmedMesh)
      expect(acquired.mesh.visible).toBe(true)
      expect(acquired.mesh.parent).toBe(scene)

      // Releasing returns it off-scene and resets state so a second Zorb reuses it too.
      acquired.alpha = 0.75
      acquired.fold = 0.9
      releaseZorbShield(acquired)
      expect(acquired.isDisposed).toBe(false)
      expect(acquired.mesh.visible).toBe(false)
      expect(acquired.mesh.parent).toBeNull()
      expect(acquired.alpha).toBe(0)
      expect(acquired.fold).toBe(0)

      const reacquired = acquireZorbShield(scene)
      expect(reacquired).toBe(warmedShield)
      releaseZorbShield(reacquired)
    } finally {
      warm.dispose?.()
    }
    // After warmZorbShields disposes, no pool remains and release disposes cleanly.
    const standalone = acquireZorbShield(scene)
    releaseZorbShield(standalone)
    expect(standalone.isDisposed).toBe(true)
    expect(scene.children).toEqual([])
  })

  it('PortalGun precompiles and reuses its real Portal A/B meshes across clear and re-place', async () => {
    await initPhysics()
    const world = new RAPIER.World({ x: 0, y: -22, z: 0 })
    const scene = new THREE.Scene()
    const camera = new THREE.PerspectiveCamera()
    const terrain = makeMinimalTerrain(world)
    const game = {
      scene,
      camera,
      world,
      time: 10,
      input: { state: { fire: false }, external: { fire: false }, suspended: false },
    } as unknown as Game
    const body = world.createRigidBody(RAPIER.RigidBodyDesc.dynamic().setTranslation(0, 1, 0))
    const fakeVehicle = {
      body,
      bottomOffset: 0.9,
      teleportPose: () => {},
    } as unknown as PortalVehicle

    const gun = new PortalGun(game, {
      self: () => 1,
      localVehicle: () => fakeVehicle,
      terrain: () => terrain,
      wrapSize: () => 512,
      inHand: () => true,
    })

    try {
      const pre = [...gun.precompileMeshes()]
      expect(pre).toHaveLength(3)
      const [warmMeshA, warmMeshB] = pre
      expect(warmMeshA.visible).toBe(false)
      expect(warmMeshB.visible).toBe(false)
      expect([...gun.precompileQualityMeshes()]).toEqual(pre)

      // First placement reuses the exact prewarmed meshes and materials.
      expect(gun.placeLocalPose(0, { p: [0, 2.6, 0], n: [0, 0, 1], up: [0, 1, 0] })).toBe(true)
      expect(gun.placeLocalPose(1, { p: [20, 2.6, 0], n: [1, 0, 0], up: [0, 1, 0] })).toBe(true)
      expect(warmMeshA.visible).toBe(true)
      expect(warmMeshB.visible).toBe(true)
      expect(gun.activeCount).toBe(2)

      // A simultaneous remote player gets overflow meshes without disturbing local pooled meshes.
      gun.applyRemote(2, { slot: 0, p: [60, 2.6, 0], n: [0, 0, 1], up: [0, 1, 0] })
      expect(gun.activeCount).toBe(3)

      // Clearing own pair hides pooled meshes without removing or disposing them.
      gun.clearOwn()
      expect(warmMeshA.visible).toBe(false)
      expect(warmMeshB.visible).toBe(false)
      expect(warmMeshA.parent).not.toBeNull()
      expect(warmMeshB.parent).not.toBeNull()

      // Re-placing reuses the exact same warmed meshes again.
      expect(gun.placeLocalPose(0, { p: [5, 2.6, 0], n: [0, 0, 1], up: [0, 1, 0] })).toBe(true)
      expect(gun.placeLocalPose(1, { p: [25, 2.6, 0], n: [1, 0, 0], up: [0, 1, 0] })).toBe(true)
      expect(warmMeshA.visible).toBe(true)
      expect(warmMeshB.visible).toBe(true)
      gun.update(FIXED_DT)
    } finally {
      gun.dispose()
      world.free()
    }
  })
})
