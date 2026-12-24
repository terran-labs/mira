/**
 * The no-reset rule for a reload (AGENTS.md, #830): scenery can change shape between a save and
 * the reload that restores it, and then a vehicle comes back inside something solid.
 *
 * Bugs caught: the solver throwing a parked vehicle out of a rock whose shape grew; a rock that
 * stays a ghost after the vehicle has left it; a vehicle dropped through the ground, a deck or a
 * cave tile because that was let go of too.
 */
import { afterEach, beforeAll, describe, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import { stepPhysicsWorld } from '../../src/core/Game'
import { FIXED_DT, GROUP_ALL, GROUP_TERRAIN, RAPIER, groups, initPhysics } from '../../src/core/physics'
import { endRestoredOverlap, holdRestoredOverlap, markGround, restoredOverlapCount } from '../../src/core/restoredOverlap'
import { createVehicle, VEHICLE_KINDS, type VehicleKind } from '../../src/vehicles'
import type { Vehicle } from '../../src/vehicles/Vehicle'
import { graniteSurface } from '../../src/world/terrain/graniteBoulders/collision'
import { buildWindRock } from '../../src/world/terrain/marsRockShapes'
import { harness } from './harness'

beforeAll(initPhysics)
afterEach(endRestoredOverlap)
const KINDS: VehicleKind[] = VEHICLE_KINDS.map(v => v.kind)
/** The deepest a level approach went into a new rock past the old box, metres, with a little over. */
const WORST = 1.3

type Bench = ReturnType<typeof harness>
const step = (h: Bench, v: Vehicle, n: number, each?: () => void) => {
  for (let i = 0; i < n; i++) { v.fixedUpdate(FIXED_DT); stepPhysicsWorld(h.world); v.postPhysics(FIXED_DT); each?.() }
}
const at = (v: Vehicle) => { const p = v.body.translation(); return new THREE.Vector3(p.x, p.y, p.z) }

function rockDesc(): RAPIER.ColliderDesc {
  const mesh = graniteSurface(buildWindRock(1, 3, 2), { sx: 2.6, sy: 1.9, sz: 2.4 })
  return RAPIER.ColliderDesc.trimesh(mesh.vertices, mesh.indices, RAPIER.TriMeshFlags.FIX_INTERNAL_EDGES).setFriction(0.85)
}
const touches = (c: RAPIER.Collider, v: Vehicle) => {
  for (let i = 0; i < v.body.numColliders(); i++) {
    const own = v.body.collider(i)
    if (own.isEnabled() && !own.isSensor() && c.intersectsShape(own.shape, own.translation(), own.rotation())) return true
  }
  return false
}
/** Settle a vehicle on open ground, then find where a rock ahead of it (-Z) goes WORST deep into its nose. */
function parked(kind: VehicleKind) {
  const h = harness(), v = createVehicle(h.game, h.terrain, kind, new THREE.Vector3(0, 1.5, 0))
  v.isLocal = true
  step(h, v, 200)
  const p = at(v), probe = h.world.createCollider(rockDesc())
  let z = p.z - 14
  do { z += 0.05; probe.setTranslation({ x: p.x, y: 0, z }) } while (!touches(probe, v) && z < p.z)
  h.world.removeCollider(probe, false)
  expect(z, 'the rock never reached the vehicle').toBeLessThan(p.z)
  return { h, v, rock: rockDesc().setTranslation(p.x, 0, z + WORST) }
}

describe('a vehicle restored inside a rock that changed shape', () => {
  it.each(KINDS)('%s stays where it was parked, drives out, and finds the rock solid', kind => {
    const alone = parked(kind), held = parked(kind)
    const rock = held.h.world.createCollider(held.rock)
    holdRestoredOverlap(held.h.world, held.v)
    expect(restoredOverlapCount()).toBe(1)
    // Hands off for four seconds: the rock might as well not be there.
    let apart = 0
    for (let i = 0; i < 200; i++) { step(alone.h, alone.v, 1); step(held.h, held.v, 1); apart = Math.max(apart, at(alone.v).distanceTo(at(held.v))) }
    expect(apart).toBeLessThan(0.01)
    expect(restoredOverlapCount()).toBe(1)

    // Back away. It goes solid behind the vehicle, once, with nothing shoved.
    const { h, v } = held
    let low = Infinity, fastest = 0
    const push = (z: number) => { const s = v.body.linvel(); v.body.setLinvel({ x: 0, y: s.y, z }, true); low = Math.min(low, at(v).y); fastest = Math.max(fastest, Math.abs(s.y)) }
    for (let i = 0; i < 250 && restoredOverlapCount(); i++) step(h, v, 1, () => push(4))
    expect(restoredOverlapCount()).toBe(0)
    expect(touches(rock, v)).toBe(false)
    expect(low).toBeGreaterThan(0)
    expect(fastest).toBeLessThan(3)

    // And back into it: something this size stops or lifts anything that meets it.
    let met = false
    for (let i = 0; i < 150; i++) step(h, v, 1, () => { push(-4); h.world.contactPairsWith(rock, () => { met = true }) })
    expect(met).toBe(true)
    alone.h.world.free(); held.h.world.free()
  }, 60_000)

  it('waits for a rock that streams in a few steps after the restore', () => {
    const { h, v, rock } = parked('buggy')
    holdRestoredOverlap(h.world, v)
    expect(restoredOverlapCount()).toBe(0)
    step(h, v, 20)
    const from = at(v)
    h.world.createCollider(rock)
    step(h, v, 100)
    expect(restoredOverlapCount()).toBe(1)
    expect(at(v).distanceTo(from)).toBeLessThan(0.02)
    h.world.free()
  })

  it('stays solid when nothing was restored', () => {
    const { h, v, rock } = parked('buggy')
    h.world.createCollider(rock)
    step(h, v, 100)
    expect(restoredOverlapCount()).toBe(0)
    h.world.free()
  })
})

describe('a restored vehicle is never let through what it stands on', () => {
  const slab = (y: number) => {
    const v = new Float32Array([-30, y, -30, 30, y, -30, 30, y, 30, -30, y, 30]), i = new Uint32Array([0, 2, 1, 0, 3, 2])
    return RAPIER.ColliderDesc.trimesh(v, i, RAPIER.TriMeshFlags.FIX_INTERNAL_EDGES).setFriction(1).setCollisionGroups(groups(GROUP_TERRAIN, GROUP_ALL))
  }
  // Sunk half a metre, far deeper than any car is saved, so only the guards keep the floor.
  it.each(['deck', 'cave tile'] as const)('a %s holds it up', what => {
    const h = harness(9.81, what === 'cave tile' ? false : true), top = what === 'deck' ? 12 : 0
    const floor = h.world.createCollider(slab(top))
    if (what === 'cave tile') markGround(floor)
    h.terrain.heightAt = () => 0
    h.world.step()
    const v = createVehicle(h.game, h.terrain, 'buggy', new THREE.Vector3(0, top + 1.5, 0))
    step(h, v, 200)
    const p = at(v)
    expect(p.y).toBeGreaterThan(top)
    holdRestoredOverlap(h.world, v)
    expect(restoredOverlapCount()).toBe(0)
    v.body.setTranslation({ x: p.x, y: p.y - 0.5, z: p.z }, true)
    holdRestoredOverlap(h.world, v)
    expect(restoredOverlapCount()).toBe(0)
    step(h, v, 200)
    expect(at(v).y).toBeGreaterThan(top - 0.5)
    h.world.free()
  })
})
