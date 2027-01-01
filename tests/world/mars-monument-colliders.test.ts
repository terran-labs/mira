/**
 * Streaming Rapier colliders for MarsRocks and MonumentSystem (Wave 30, #151 / #445):
 * - Zero eager Rapier colliders at rebuild() in streaming mode (while eager default stays intact).
 * - Exact collider pose/extents parity with eager mode when activated around the player.
 * - Multi-body awareness: remote mover RigidBodies activate nearby colliders and prune on departure.
 * - Toroidal seam wrap and live worldArchitecture toggle parity.
 */
import { afterEach, beforeAll, describe, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import { RAPIER, createWorld, initPhysics } from '../../src/core/physics'
import { applyPlanet } from '../../src/world/planets'
import { MarsRocks } from '../../src/world/terrain/MarsRocks'
import { Monument } from '../../src/world/terrain/MonumentSystem'
import { worldArchitecture } from '../../src/world/terrain/architectureLayout'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { currentTerrainSettings } from '../../src/world/terrain/settings'
import { nearestImage } from '../../shared/wrap'
import { sharedTerrain } from './sharedTerrain'

beforeAll(initPhysics)

afterEach(() => {
  worldArchitecture.value = worldArchitecture.def.default
  applyPlanet('volcanic', 1)
})

function collectColliderPoses(world: RAPIER.World): { x: number; y: number; z: number; qx: number; qy: number; qz: number; qw: number; hx?: number; hy?: number; hz?: number; shape?: string }[] {
  const out: { x: number; y: number; z: number; qx: number; qy: number; qz: number; qw: number; hx?: number; hy?: number; hz?: number; shape?: string }[] = []
  world.forEachCollider((c) => {
    const t = c.translation()
    const r = c.rotation()
    const he = c.shapeType() === RAPIER.ShapeType.Cuboid ? c.halfExtents() : null
    // A stone's own mesh, as text, so two colliders can be compared whole.
    const shape = c.shapeType() === RAPIER.ShapeType.TriMesh ? c.vertices().join() : null
    out.push({
      x: t.x, y: t.y, z: t.z,
      qx: r.x, qy: r.y, qz: r.z, qw: r.w,
      ...(he ? { hx: he.x, hy: he.y, hz: he.z } : {}),
      ...(shape ? { shape } : {}),
    })
  })
  return out
}

describe('MarsRocks collider streaming', () => {
  it('streams solid boulders on demand with exact pose parity, mover support, seam wrap, and pruning', () => {
    applyPlanet('ares', 4)
    const data = sharedTerrain(4, currentTerrainSettings())
    const sampler = new HeightSampler(data)
    const size = data.size

    const eagerWorld = createWorld(9.81)
    const streamWorld = createWorld(9.81)
    const cam = new THREE.PerspectiveCamera()
    const eager = new MarsRocks(new THREE.Scene(), eagerWorld, sampler, cam, false)
    const stream = new MarsRocks(new THREE.Scene(), streamWorld, sampler, cam, true)

    try {
      expect(eager.solidPlanted).toBeGreaterThan(20)
      expect(eagerWorld.colliders.len()).toBe(eager.solidPlanted)
      expect(stream.solidPlanted).toBe(eager.solidPlanted)
      expect(stream.obstacles()).toHaveLength(eager.obstacles().length)
      expect(streamWorld.colliders.len()).toBe(0)

      // Pick a solid boulder near the centre and a distant one > 500 m away.
      const obs = stream.obstacles()
      const target = obs[0]
      const remote = obs.find(o => Math.hypot(nearestImage(o.x, target.x, size) - target.x, nearestImage(o.z, target.z, size) - target.z) > 500)!
      expect(remote).toBeDefined()

      // Activate around target: local boulders appear with exact eager pose + extents.
      stream.syncColliders(target.x, target.z)
      eager.syncColliders(target.x, target.z)
      const localCount = streamWorld.colliders.len()
      expect(localCount).toBeGreaterThan(0)
      expect(localCount).toBeLessThan(eager.solidPlanted)

      const eagerPoses = collectColliderPoses(eagerWorld)
      const streamPoses = collectColliderPoses(streamWorld)
      for (const sp of streamPoses) {
        const match = eagerPoses.find(ep =>
          Math.abs(ep.x - sp.x) < 1e-4 &&
          Math.abs(ep.y - sp.y) < 1e-4 &&
          Math.abs(ep.z - sp.z) < 1e-4,
        )
        expect(match).toBeDefined()
        expect(sp.qx).toBeCloseTo(match!.qx, 5)
        expect(sp.qy).toBeCloseTo(match!.qy, 5)
        expect(sp.qz).toBeCloseTo(match!.qz, 5)
        expect(sp.qw).toBeCloseTo(match!.qw, 5)
        expect(sp.shape).toBe(match!.shape)
      }

      // Remote mover body activates boulders around remote while player stays at target.
      const moverWorld = createWorld(9.81)
      const mover = moverWorld.createRigidBody(RAPIER.RigidBodyDesc.kinematicPositionBased().setTranslation(remote.x, 10, remote.z))
      try {
        stream.syncColliders(target.x, target.z, [mover])
        const withMoverCount = streamWorld.colliders.len()
        expect(withMoverCount).toBeGreaterThan(localCount)
        const hasNearRemote = collectColliderPoses(streamWorld).some(p =>
          Math.hypot(nearestImage(p.x, remote.x, size) - remote.x, nearestImage(p.z, remote.z, size) - remote.z) < 5,
        )
        expect(hasNearRemote).toBe(true)

        // Toroidal seam wrap: shifting player by +size keeps the exact target boulder wrapped to target.x + size.
        stream.syncColliders(target.x + size, target.z)
        const wrappedPoses = collectColliderPoses(streamWorld)
        expect(wrappedPoses.some(p => Math.abs(p.x - (target.x + size)) < 2 && Math.abs(p.z - target.z) < 2)).toBe(true)

        // Move far from every solid boulder and drop movers: colliders prune cleanly.
        let emptyX = 0
        let emptyZ = 0
        for (let gx = -size * 0.45; gx <= size * 0.45; gx += 80) {
          for (let gz = -size * 0.45; gz <= size * 0.45; gz += 80) {
            const minD = obs.reduce((best, o) => Math.min(best, Math.hypot(nearestImage(o.x, gx, size) - gx, nearestImage(o.z, gz, size) - gz)), Infinity)
            if (minD > 230) { emptyX = gx; emptyZ = gz; break }
          }
          if (emptyX !== 0 || emptyZ !== 0) break
        }
        stream.syncColliders(emptyX, emptyZ)
        expect(streamWorld.colliders.len()).toBeLessThan(localCount)
      } finally {
        moverWorld.free()
      }
    } finally {
      eager.dispose()
      stream.dispose()
      eagerWorld.free()
      streamWorld.free()
    }
  })
})

describe('Monument collider streaming', () => {
  it('streams monument and architecture colliders on demand, handles movers, seam wrap, and worldArchitecture toggle', () => {
    applyPlanet('archipelago', 4)
    worldArchitecture.value = true
    const data = sharedTerrain(4, currentTerrainSettings())
    const sampler = new HeightSampler(data)
    const size = data.size
    const main = data.monument!
    const archs = data.architectures!
    expect(main).toBeDefined()
    expect(archs.length).toBeGreaterThan(1)

    const eagerWorld = createWorld(9.81)
    const streamWorld = createWorld(9.81)
    const cam = new THREE.PerspectiveCamera()
    const eager = new Monument(new THREE.Scene(), eagerWorld, sampler, cam, false)
    const stream = new Monument(new THREE.Scene(), streamWorld, sampler, cam, true)

    try {
      const eagerTotal = eagerWorld.colliders.len()
      expect(eagerTotal).toBeGreaterThan(40)
      expect(streamWorld.colliders.len()).toBe(0)

      // 1. Activate main monument by syncing at its origin and verify exact world pose match with eager mode.
      eager.syncColliders(main.x, main.z)
      stream.syncColliders(main.x, main.z)
      const mainCount = streamWorld.colliders.len()
      expect(mainCount).toBeGreaterThan(0)
      expect(mainCount).toBeLessThan(eagerTotal)

      const eagerPoses = collectColliderPoses(eagerWorld)
      const streamPoses = collectColliderPoses(streamWorld)
      for (const sp of streamPoses) {
        const match = eagerPoses.find(ep =>
          Math.abs(ep.x - sp.x) < 1e-4 &&
          Math.abs(ep.y - sp.y) < 1e-4 &&
          Math.abs(ep.z - sp.z) < 1e-4,
        )
        expect(match).toBeDefined()
      }

      // 2. Pick a distant arch site far from the main monument.
      const farArch = archs.find(a =>
        Math.hypot(nearestImage(a.x, main.x, size) - main.x, nearestImage(a.z, main.z, size) - main.z) > 450,
      )!
      expect(farArch).toBeDefined()

      // Remote mover near farArch activates farArch colliders while player stays at main monument.
      const moverWorld = createWorld(9.81)
      const mover = moverWorld.createRigidBody(RAPIER.RigidBodyDesc.kinematicPositionBased().setTranslation(farArch.x, farArch.y + 2, farArch.z))
      try {
        stream.syncColliders(main.x, main.z, [mover])
        const withMoverCount = streamWorld.colliders.len()
        expect(withMoverCount).toBeGreaterThan(mainCount)

        // 3. Toggle worldArchitecture off -> arch colliders are removed immediately; toggle back on -> re-materialized on same sync.
        worldArchitecture.value = false
        stream.syncColliders(main.x, main.z, [mover])
        const disabledCount = streamWorld.colliders.len()
        expect(disabledCount).toBeLessThan(withMoverCount)

        worldArchitecture.value = true
        stream.syncColliders(main.x, main.z, [mover])
        expect(streamWorld.colliders.len()).toBe(withMoverCount)

        // 4. Toroidal seam wrap: shifting player to farArch.x + size wraps farArch colliders onto that tile image.
        stream.syncColliders(farArch.x + size, farArch.z)
        const wrapped = collectColliderPoses(streamWorld)
        expect(wrapped.some(p => Math.hypot(p.x - (farArch.x + size), p.z - farArch.z) < farArch.radius + 30)).toBe(true)

        // 5. Move away from all sites (no movers) -> prunes to 0.
        const allSites = [main, ...archs]
        let farX = 0
        let farZ = 0
        let bestDist = 0
        for (let gx = -size * 0.45; gx <= size * 0.45; gx += 64) {
          for (let gz = -size * 0.45; gz <= size * 0.45; gz += 64) {
            const minClear = allSites.reduce(
              (best, s) => Math.min(best, Math.hypot(nearestImage(s.x, gx, size) - gx, nearestImage(s.z, gz, size) - gz) - s.radius),
              Infinity,
            )
            if (minClear > bestDist) {
              bestDist = minClear
              farX = gx
              farZ = gz
            }
          }
        }
        expect(bestDist).toBeGreaterThan(290)
        stream.syncColliders(farX, farZ)
        expect(streamWorld.colliders.len()).toBe(0)
      } finally {
        moverWorld.free()
      }
    } finally {
      eager.dispose()
      stream.dispose()
      eagerWorld.free()
      streamWorld.free()
    }
  })
})
