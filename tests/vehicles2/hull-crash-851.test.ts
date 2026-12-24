/** A crash with no wheel on the ground (#851): found from the hull's own contacts, on every vehicle. */
import { beforeAll, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import { CrashWatcher } from '../../src/audio/Impacts'
import { FIXED_DT, GROUP_ALL, GROUP_TERRAIN, groups, initPhysics, RAPIER } from '../../src/core/physics'
import { createVehicle, VEHICLE_KINDS, type VehicleKind } from '../../src/vehicles'
import { harness } from './harness'

beforeAll(initPhysics)

/** Fly `kind` along x at 25 m/s, high over nothing, and report the first blow it takes. */
function fly(kind: VehicleKind, wall: boolean) {
  const h = harness(9.81, false), v = createVehicle(h.game, h.terrain, kind, new THREE.Vector3(0, 60, 0)), crashes = new CrashWatcher()
  v.isLocal = true
  if (wall) h.world.createCollider(RAPIER.ColliderDesc.cuboid(1, 100, 100).setTranslation(16, 60, 0).setCollisionGroups(groups(GROUP_TERRAIN, GROUP_ALL)))
  v.body.setLinvel({ x: 25, y: 0, z: 0 }, true)
  for (let step = 0; step < 100; step++) {
    // A tow line, or anything else that is not a collision.
    if (!wall && step === 20) v.body.setLinvel({ x: 5, y: 0, z: 0 }, true)
    const lost = crashes.step(v.body.translation(), v.body.linvel(), FIXED_DT)
    if (lost) return { step, crash: v.wheelsGrounded > 0 || (crashes.slowed && v.touchingSolid()) }
    h.step(v)
  }
  return null
}

const kinds = VEHICLE_KINDS.map(v => v.kind)
// Not Rey: the shield turns the board back from a wall before anything touches.
it.each(kinds.filter(kind => kind !== 'rey'))('%s hits a wall in the air and it is a crash', kind => {
  expect(fly(kind, true)?.crash).toBe(true)
})
it.each(kinds)('%s is jerked by a tow in the open and it is not a crash', kind => {
  expect(fly(kind, false)).toEqual({ step: 20, crash: false })
})
