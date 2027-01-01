/**
 * A rebuild of the same world leaves the player's vehicle as it is (#945, under the owner's
 * rule of 18 November 2026 in AGENTS.md: nothing but physics moves a player).
 *
 * The bug caught: any player in an unlocked room nudges a terrain slider, every client rebuilds
 * its terrain, and the rebuild teleported the local vehicle to the ground or the liquid's
 * surface, level, at rest. A jet at 200 m was parked on the ground, a moving vehicle stopped
 * dead, one on a base deck ended under the deck, one sunk on a sea bed was lifted to the
 * surface. Only a vehicle the new ground would bury may be moved, and then straight up, just
 * far enough, keeping its rotation and velocity.
 */
import { afterEach, beforeAll, describe, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import { GROUP_ALL, GROUP_TERRAIN, groups, initPhysics, RAPIER } from '../../src/core/physics'
import { Input } from '../../src/core/Input'
import { params } from '../../shared/params'
import { createVehicle, VEHICLE_KINDS, type VehicleKind } from '../../src/vehicles'
import type { Vehicle } from '../../src/vehicles/Vehicle'
import { reseatLift, seatAfterRebuild } from '../../src/core/worldEntry'
import { harness } from './harness'

beforeAll(initPhysics)
afterEach(() => { for (const p of params.all()) params.set(p.def.id, p.def.default) })

function world() {
  const h = harness()
  const game = h.game as unknown as { input: Input; time: number }
  game.input = new Input(new EventTarget() as unknown as Window)
  game.time = 0
  return h
}

function make(h: ReturnType<typeof harness>, kind: VehicleKind, y: number): Vehicle {
  const v = createVehicle(h.game, h.terrain, kind, new THREE.Vector3(0, y, 0))
  v.isLocal = true
  return v
}

/** Position, rotation and both velocities, as plain numbers. */
function pose(v: Vehicle): number[] {
  const t = v.body.translation(), r = v.body.rotation(), l = v.body.linvel(), a = v.body.angvel()
  return [t.x, t.y, t.z, r.x, r.y, r.z, r.w, l.x, l.y, l.z, a.x, a.y, a.z]
}

/** The same world rebuilt under the vehicle, as main.ts and net/index.ts do it. */
const rebuild = (h: ReturnType<typeof harness>, v: Vehicle) => seatAfterRebuild(v, h.terrain, false, 0)

describe('a same-world rebuild leaves the player as they are (#945)', () => {
  for (const { kind } of VEHICLE_KINDS) {
    it(`${kind}: 200 m up, banked and moving, keeps its height, attitude and velocity`, () => {
      const h = world()
      const v = make(h, kind, 200)
      // Banked and nose down a little, at speed, turning: nothing a level, resting re-seat would leave.
      const q = new THREE.Quaternion().setFromEuler(new THREE.Euler(-0.2, 0.7, 0.5))
      v.body.setRotation({ x: q.x, y: q.y, z: q.z, w: q.w }, true)
      v.body.setLinvel({ x: 30, y: -4, z: -60 }, true)
      v.body.setAngvel({ x: 0.1, y: 0.4, z: -0.2 }, true)
      const before = pose(v)
      rebuild(h, v)
      expect(pose(v)).toEqual(before)
    })
  }

  it('a buggy driving at speed is not stopped or set level', () => {
    const h = world()
    const v = make(h, 'buggy', 1.5)
    h.step(v, 150)
    const input = (h.game as unknown as { input: Input }).input
    Object.assign(input.state, { z: 1 })
    h.step(v, 150)
    const before = pose(v)
    expect(Math.hypot(before[7], before[9])).toBeGreaterThan(3)
    rebuild(h, v)
    expect(pose(v)).toEqual(before)
  })

  it('a vehicle parked on a deck above the ground stays on the deck', () => {
    const h = world()
    // A base deck: a collider that is not terrain height, its top 30 m over the ground.
    h.world.createCollider(RAPIER.ColliderDesc.cuboid(20, 0.5, 20).setTranslation(0, 29.5, 0).setCollisionGroups(groups(GROUP_TERRAIN, GROUP_ALL)))
    h.world.step()
    const v = make(h, 'buggy', 30 + 1.5)
    h.step(v, 150)
    const before = pose(v)
    expect(before[1]).toBeGreaterThan(30)
    rebuild(h, v)
    expect(pose(v)).toEqual(before)
    h.step(v, 100)
    expect(v.body.translation().y).toBeGreaterThan(30)
  })

  it('a vehicle on the bed of a deep pool is not teleported to the surface (the rebuild alone, no physics step)', () => {
    const h = world()
    h.terrain.liquidHeightAt = () => 20
    h.terrain.liquidKindAt = () => 'water'
    const v = make(h, 'tank', 1.5)
    const before = pose(v)
    rebuild(h, v)
    expect(pose(v)).toEqual(before)
  })

  it('a vehicle on a cavern floor stays under the roof', () => {
    const h = world()
    // A hill 105 m high with a cavern floor at ground level under it.
    h.terrain.heightAt = () => 105
    h.terrain.supportBelow = (_x: number, y: number) => (y < 40 ? 0 : 105)
    const v = make(h, 'buggy', 1.5)
    const before = pose(v)
    rebuild(h, v)
    expect(pose(v)).toEqual(before)
  })

  // The raised ground through both height queries: `supportBelow` is the one ProceduralTerrain
  // always has, so it is the path players are on; a stand-in terrain has only `heightAt`.
  // Standard and big tyres: the lift is to the configured resting height (#947's vehicles).
  for (const query of ['heightAt', 'supportBelow'] as const) for (const tyreSize of [1, 1.5]) {
    it(`ground rebuilt above a buggy (tyre size ${tyreSize}, ${query}) raises it just onto that ground, keeping heading and velocity`, () => {
      const h = world()
      params.set('buggy.tyreSize', tyreSize)
      const v = make(h, 'buggy', 3)
      h.step(v, 150)
      const q = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), 1.1)
      v.body.setRotation({ x: q.x, y: q.y, z: q.z, w: q.w }, true)
      v.body.setLinvel({ x: 6, y: 0, z: -2 }, true)
      const before = pose(v)
      // The slider raised the ground here by 5 m.
      h.terrain.heightAt = () => 5
      if (query === 'supportBelow') h.terrain.supportBelow = () => 5
      rebuild(h, v)
      const after = pose(v)
      // Straight up, to its resting height on the new ground and no higher.
      expect(after[1]).toBeGreaterThanOrEqual(5 + v.restHeight() - 1e-6)
      expect(after[1]).toBeLessThan(5 + v.restHeight() + 0.01)
      expect([after[0], after[2]]).toEqual([before[0], before[2]])
      expect(after.slice(3)).toEqual(before.slice(3))
    })
  }

  it('big tyres rest higher, so the lift above follows the configured stance', () => {
    const h = world()
    const standard = make(h, 'buggy', 3).restHeight()
    params.set('buggy.tyreSize', 1.5)
    const big = make(h, 'buggy', 3)
    h.step(big, 5)
    expect(big.restHeight()).toBeGreaterThan(standard)
  })

  it('ground that drops away under a parked, sleeping vehicle lets it fall onto the new ground', () => {
    const h = harness(9.81, false)
    const game = h.game as unknown as { input: Input; time: number }
    game.input = new Input(new EventTarget() as unknown as Window)
    game.time = 0
    const slab = (top: number) => h.world.createCollider(RAPIER.ColliderDesc.cuboid(500, 0.5, 500).setTranslation(0, top - 0.5, 0).setCollisionGroups(groups(GROUP_TERRAIN, GROUP_ALL)))
    const old = slab(0)
    h.world.step()
    const v = make(h, 'buggy', 1.5)
    // Parked for ten seconds, then put to sleep outright so the case does not depend on when
    // the physics would have let it doze off.
    h.step(v, 500)
    v.body.sleep()
    // The slider lowered the ground here by 5 m. Removing the old collider without waking
    // anything is the worst case: only the rebuild can wake the vehicle.
    h.world.removeCollider(old, false)
    slab(-5)
    h.terrain.heightAt = () => -5
    rebuild(h, v)
    h.step(v, 300)
    const y = v.body.translation().y
    expect(y).toBeGreaterThan(-5)
    expect(y).toBeLessThan(-5 + v.restHeight() + 0.5)
  })

  it('a vehicle buried while falling fast is raised onto the ground and lands on it', () => {
    const h = world()
    const v = make(h, 'buggy', 1.5)
    h.step(v, 150)
    v.body.setLinvel({ x: 0, y: -20, z: 0 }, true)
    // The slider raised the ground here by 5 m, collider and heights together.
    h.world.createCollider(RAPIER.ColliderDesc.cuboid(500, 0.5, 500).setTranslation(0, 4.5, 0).setCollisionGroups(groups(GROUP_TERRAIN, GROUP_ALL)))
    h.terrain.heightAt = () => 5
    rebuild(h, v)
    h.step(v, 100)
    expect(pose(v).every(Number.isFinite)).toBe(true)
    expect(v.body.translation().y).toBeGreaterThan(5)
    // The lift alone put it clear: the swept ground net never had to catch it.
    expect(v.groundGuardHits).toBe(0)
  })

  it('reseatLift: clear of the ground is no lift at all, buried is the least lift that stands', () => {
    const level = { x: 0, y: 0, z: 0, w: 1 }
    const flat = { heightAt: () => 4 }
    // At rest, squatting a little on its springs, in the air: all clear.
    expect(reseatLift({ x: 0, y: 5, z: 0 }, level, flat, 1)).toBe(0)
    expect(reseatLift({ x: 0, y: 4.9, z: 0 }, level, flat, 1)).toBe(0)
    expect(reseatLift({ x: 0, y: 300, z: 0 }, level, flat, 1)).toBe(0)
    // Buried: up to its resting height.
    expect(reseatLift({ x: 0, y: 1, z: 0 }, level, flat, 1)).toBeCloseTo(4, 6)
    // On its roof at rest it sits lower than its resting height and is still clear.
    const roof = { x: 1, y: 0, z: 0, w: 0 }
    expect(reseatLift({ x: 0, y: 4.5, z: 0 }, roof, flat, 1)).toBe(0)
    // A broken pose moves nothing here; the fall nets own that.
    expect(reseatLift({ x: NaN, y: 1, z: 0 }, level, flat, 1)).toBe(0)
  })
})
