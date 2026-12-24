/**
 * Wave 33C (#151): SpaceBaseSystem lazy distant LOD1/LOD2 + mover-aware streaming Rapier colliders.
 */
import * as THREE from 'three/webgpu'
import { beforeAll, describe, expect, it } from 'vitest'
import { GROUP_ALL, GROUP_TERRAIN, RAPIER, groups, initPhysics } from '../../src/core/physics'
import { SpaceBaseSystem } from '../../src/world/architecture/SpaceBaseSystem'
import { generateWorldSpaceBase } from '../../src/world/architecture/archetypes'
import { buildArrivalCourtPlan } from '../../src/world/architecture/arrivalCourt'
import { buildSpaceBaseGeometry, type ColliderMeshData } from '../../src/world/architecture/meshBuilder'
import { applyPlanet } from '../../src/world/planets'
import { generateTerrain } from '../../src/world/terrain/generate'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { currentTerrainSettings } from '../../src/world/terrain/settings'
import { materializationPointOf, SPAWN_CLEARANCE } from '../../src/world/terrain/spawn'

beforeAll(initPhysics)

const GROUP_BASE_GUARD = 0x0010

function collidersAt(world: RAPIER.World, x: number, y: number, z: number): RAPIER.Collider[] {
  const colliders: RAPIER.Collider[] = []
  world.forEachCollider(collider => {
    const pos = collider.translation()
    if (Math.hypot(pos.x - x, pos.y - y, pos.z - z) < 0.01) colliders.push(collider)
  })
  return colliders
}

function membershipsAt(world: RAPIER.World, x: number, y: number, z: number): number[] {
  return collidersAt(world, x, y, z).map(collider => collider.collisionGroups()).sort()
}

function expectLoadedWrap(
  world: RAPIER.World, system: SpaceBaseSystem, origin: { x: number; y: number; z: number; yaw: number },
  size: number, collider: ColliderMeshData,
): void {
  const guards = collider.guards
  const { x, y, z, yaw } = origin
  const handlesAt = (wx: number, wz: number) => collidersAt(world, wx, y, wz).map(collider => collider.handle).sort()
  const handles = handlesAt(x, z)
  expect(membershipsAt(world, x, y, z)).toEqual(expectedLayers(collider))
  expect(guards).toBeDefined()
  const { vertices, indices } = guards!
  const corner = (axis: number) => (vertices[indices[0] * 3 + axis] + vertices[indices[1] * 3 + axis] + vertices[indices[2] * 3 + axis]) / 3
  const gx = corner(0) * Math.cos(yaw) + corner(2) * Math.sin(yaw)
  const gz = corner(2) * Math.cos(yaw) - corner(0) * Math.sin(yaw)
  const probe = new RAPIER.Ball(0.04)
  const guardAt = (wx: number, wz: number) => world.intersectionWithShape(
    { x: wx + gx, y: y + corner(1), z: wz + gz }, { x: 0, y: 0, z: 0, w: 1 },
    probe, undefined, groups(GROUP_ALL, GROUP_BASE_GUARD),
  )?.handle
  const guardHandle = collidersAt(world, x, y, z).find(c => c.collisionGroups() === groups(GROUP_BASE_GUARD, GROUP_ALL))!.handle
  for (const [wx, wz] of [[x + size, z], [x, z - size]]) {
    system.syncColliders(wx, wz)
    world.step()
    expect(handlesAt(wx, wz)).toEqual(handles)
    expect(handlesAt(x, z)).toEqual([])
    expect(guardAt(wx, wz)).toBe(guardHandle)
    expect(guardAt(x, z)).toBeUndefined()
    system.syncColliders(x, z)
    world.step()
    expect(handlesAt(x, z)).toEqual(handles)
    expect(handlesAt(wx, wz)).toEqual([])
    expect(guardAt(x, z)).toBe(guardHandle)
    expect(guardAt(wx, wz)).toBeUndefined()
  }
}

/** The surface, its guard rail when it has one, and its dome glass shell when it has one (#542). */
function expectedLayers(collider: ColliderMeshData): number[] {
  return [
    groups(GROUP_TERRAIN, GROUP_ALL),
    ...(collider.guards ? [groups(GROUP_BASE_GUARD, GROUP_ALL)] : []),
    ...(collider.shell ? [groups(GROUP_TERRAIN, GROUP_ALL)] : []),
  ].sort()
}

describe('SpaceBaseSystem lazy distant LOD1/LOD2 & mover-aware collider streaming (#151)', () => {
  it('defers distant non-arrival LOD1/LOD2 + colliders while keeping Arrival Court eager and all 4 precompile materials', () => {
    applyPlanet('archipelago', 4)
    const data = generateTerrain(4, { ...currentTerrainSettings(), spaceBases: 1, arrivalCourt: 1 })
    const sampler = new HeightSampler(data)
    const bases = data.spaceBases ?? []
    expect(bases.length).toBeGreaterThanOrEqual(2)
    const pad = materializationPointOf(sampler)

    const scene = new THREE.Scene()
    const world = new RAPIER.World({ x: 0, y: -9.81, z: 0 })
    const camera = new THREE.PerspectiveCamera()
    camera.position.set(pad.x, pad.y + 4, pad.z)

    const system = new SpaceBaseSystem(scene, world, sampler, camera, true)
    const group = scene.getObjectByName('space-bases')!
    try {
      // Only Arrival Court has eager collision layers when distant bases are far from Spawn Pad 0.
      const distantBases = bases.filter(b => Math.hypot(b.x - pad.x, b.z - pad.z) > 640 + b.footprintRadius)
      expect(distantBases.length).toBeGreaterThanOrEqual(1)
      const y = pad.y - SPAWN_CLEARANCE
      const cos = Math.cos(pad.heading), sin = Math.sin(pad.heading)
      const arrivalPlan = buildArrivalCourtPlan(data.settings.look, data.seed, (x, z) =>
        sampler.heightAt(pad.x + x * cos + z * sin, pad.z - x * sin + z * cos) - y,
      )
      const arrivalCollider = buildSpaceBaseGeometry(arrivalPlan, 1, true).collider
      const arrivalLayers = expectedLayers(arrivalCollider)
      expect(membershipsAt(world, pad.x, y, pad.z)).toEqual(arrivalLayers)
      expect(world.colliders.len()).toBe(arrivalLayers.length)
      expectLoadedWrap(world, system, { x: pad.x, y, z: pad.z, yaw: pad.heading }, data.size, arrivalCollider)

      // Arrival Court has eager LOD1/LOD2/LOD3; distant non-arrival stations have only LOD3 at boot.
      const arrival = group.getObjectByName('arrival-court')!
      expect(arrival).toBeDefined()
      expect(arrival.getObjectByName('arrival-court-solid-lod1')).toBeInstanceOf(THREE.Mesh)

      const firstDistantIdx = bases.indexOf(distantBases[0])
      const target = bases[firstDistantIdx]
      const targetName = `space-base-${target.archetype}-${firstDistantIdx}`
      const targetRoot = group.getObjectByName(targetName)!
      expect(targetRoot).toBeDefined()
      expect(targetRoot.getObjectByName(`${targetName}-solid-lod3`)).toBeInstanceOf(THREE.Mesh)
      expect(targetRoot.getObjectByName(`${targetName}-solid-lod2`)).toBeUndefined()
      expect(targetRoot.getObjectByName(`${targetName}-solid-lod1`)).toBeUndefined()
      expect(targetRoot.getObjectByName(`${targetName}-solid-lod0`)).toBeUndefined()

      // Covered entry precompile yields all 4 shared materials even while distant bases are LOD3-only.
      expect([...system.precompileMeshes()]).toHaveLength(4)
      expect(system.triangleCount()).toBeGreaterThan(0)

      // Approaching into LOD2 range lazily builds LOD2 (and NOT LOD1/LOD0).
      camera.position.set(target.x + target.footprintRadius * 0.5 + 400, target.y + 20, target.z)
      system.update(0.016)
      expect(system.entryLods()[firstDistantIdx]).toBe(2)
      expect(targetRoot.getObjectByName(`${targetName}-solid-lod2`)).toBeInstanceOf(THREE.Mesh)
      expect(targetRoot.getObjectByName(`${targetName}-solid-lod1`)).toBeUndefined()
      expect(targetRoot.getObjectByName(`${targetName}-solid-lod0`)).toBeUndefined()

      // Approaching into LOD1 range lazily builds LOD1, and into LOD0 range builds LOD0.
      camera.position.set(target.x + target.footprintRadius * 0.5 + 150, target.y + 15, target.z)
      system.update(0.016)
      expect(system.entryLods()[firstDistantIdx]).toBe(1)
      expect(targetRoot.getObjectByName(`${targetName}-solid-lod1`)).toBeInstanceOf(THREE.Mesh)
      expect(targetRoot.getObjectByName(`${targetName}-solid-lod0`)).toBeUndefined()

      camera.position.set(target.x + 15, target.y + 8, target.z)
      system.update(0.016)
      expect(system.entryLods()[firstDistantIdx]).toBe(0)
      expect(targetRoot.getObjectByName(`${targetName}-solid-lod0`)).toBeInstanceOf(THREE.Mesh)

      // lodTriangleCounts() lazily realizes any remaining LODs on another distant station and stays monotonic.
      const otherIdx = bases.findIndex((_, idx) => idx !== firstDistantIdx)
      const counts = system.lodTriangleCounts(otherIdx)!
      expect(counts[0]).toBeGreaterThan(counts[1])
      expect(counts[1]).toBeGreaterThan(counts[2])
      expect(counts[2]).toBeGreaterThan(counts[3])
      expect(counts[3]).toBeGreaterThan(0)
    } finally {
      system.dispose()
      expect(world.colliders.len()).toBe(0)
      world.free()
      applyPlanet('volcanic', 1)
    }
  })

  it('streams non-arrival colliders with player hysteresis, mover awareness, toroidal wrap, and clean rebuild/dispose', () => {
    applyPlanet('archipelago', 4)
    const data = generateTerrain(4, { ...currentTerrainSettings(), spaceBases: 1, arrivalCourt: 0 })
    const sampler = new HeightSampler(data)
    const bases = data.spaceBases ?? []
    expect(bases.length).toBeGreaterThanOrEqual(2)
    const target = bases[0]
    const size = data.size
    const cos = Math.cos(target.yaw), sin = Math.sin(target.yaw)
    const targetPlan = target.plan ?? generateWorldSpaceBase(target.archetype, target.look, target.seed)
    const targetCollider = buildSpaceBaseGeometry(targetPlan, 1, true, (x, z) =>
      sampler.heightAt(target.x + x * cos + z * sin, target.z - x * sin + z * cos) - target.y,
    ).collider
    const targetLayers = expectedLayers(targetCollider)

    const scene = new THREE.Scene()
    const world = new RAPIER.World({ x: 0, y: -9.81, z: 0 })
    const camera = new THREE.PerspectiveCamera()
    // Start far from target (opposite side of world tile).
    const farX = target.x + size * 0.5
    const farZ = target.z + size * 0.5
    camera.position.set(farX, target.y + 20, farZ)

    const system = new SpaceBaseSystem(scene, world, sampler, camera, true)
    const botBody = world.createRigidBody(RAPIER.RigidBodyDesc.kinematicPositionBased().setTranslation(farX, target.y + 10, farZ))
    const rayHitsTarget = (wx: number, wz: number): boolean => {
      world.step()
      const ray = new RAPIER.Ray({ x: wx, y: target.y + 45, z: wz }, { x: 0, y: -1, z: 0 })
      const hit = world.castRay(ray, 60, true, undefined, groups(GROUP_ALL, GROUP_TERRAIN))
      return hit !== null
    }

    try {
      // 1. Far away: zero active colliders in Rapier broadphase.
      expect(world.colliders.len()).toBe(0)
      system.syncColliders(farX, farZ, [botBody])
      const activeFar = world.colliders.len()
      expect(rayHitsTarget(target.x, target.z)).toBe(false)
      expect(membershipsAt(world, target.x, target.y, target.z)).toEqual([])

      // 2. Player enters activation radius (<= 260 + r): collider activates and intercepts raycast.
      const actX = target.x + target.footprintRadius + 180
      system.syncColliders(actX, target.z)
      expect(membershipsAt(world, target.x, target.y, target.z)).toEqual(targetLayers)
      expect(rayHitsTarget(target.x, target.z)).toBe(true)

      // 3. Player moves into hysteresis band (between 260 + r and 340 + r): collider stays active.
      const hystX = target.x + target.footprintRadius + 300
      system.syncColliders(hystX, target.z)
      expect(rayHitsTarget(target.x, target.z)).toBe(true)
      expect(membershipsAt(world, target.x, target.y, target.z)).toEqual(targetLayers)

      // 4. Player moves past prune radius (> 340 + r): target collider is pruned.
      system.syncColliders(farX, farZ)
      expect(rayHitsTarget(target.x, target.z)).toBe(false)
      expect(membershipsAt(world, target.x, target.y, target.z)).toEqual([])
      expect(world.colliders.len()).toBe(activeFar)

      // 5. Player stays stationary far away while a mover (bot) drives near the toroidal image of target:
      // polling cadence activates target's collider at the mover's toroidal tile image!
      const wrappedX = target.x + size
      botBody.setTranslation({ x: wrappedX + target.footprintRadius + 80, y: target.y + 5, z: target.z }, true)
      for (let tick = 0; tick < 20; tick++) system.syncColliders(farX, farZ, [botBody])
      expect(rayHitsTarget(wrappedX, target.z)).toBe(true)
      expect(membershipsAt(world, wrappedX, target.y, target.z)).toEqual(targetLayers)
      expect(membershipsAt(world, target.x, target.y, target.z)).toEqual([])

      // 6. Mover leaves beyond mover prune radius (> 220 + r): collider prunes cleanly.
      botBody.setTranslation({ x: farX, y: target.y + 10, z: farZ }, true)
      for (let tick = 0; tick < 20; tick++) system.syncColliders(farX, farZ, [botBody])
      expect(rayHitsTarget(wrappedX, target.z)).toBe(false)
      expect(membershipsAt(world, wrappedX, target.y, target.z)).toEqual([])

      // 7. Re-entering reuses cached colliderData and re-attaches cleanly; rebuild() clears all colliders.
      system.syncColliders(target.x, target.z)
      expect(rayHitsTarget(target.x, target.z)).toBe(true)
      system.syncColliders(target.x + 10, target.z)
      expect(membershipsAt(world, target.x, target.y, target.z)).toEqual(targetLayers)
      expect(membershipsAt(world, wrappedX, target.y, target.z)).toEqual([])
      expectLoadedWrap(world, system, target, size, targetCollider)
      system.rebuild()
      expect(membershipsAt(world, target.x, target.y, target.z)).toEqual([])
      expect(world.colliders.len()).toBe(0)
    } finally {
      system.dispose()
      expect(world.colliders.len()).toBe(0)
      world.free()
      applyPlanet('volcanic', 1)
    }
  })
})
