/** A crash with no wheel on the ground (#851): found from the hull's own contacts, on every vehicle. */
import { beforeAll, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import { CrashWatcher } from '../../src/audio/Impacts'
import { FIXED_DT, GROUP_ALL, GROUP_TERRAIN, groups, initPhysics, RAPIER } from '../../src/core/physics'
import { createVehicle, VEHICLE_KINDS, type VehicleKind } from '../../src/vehicles'
import { createTerrainCollider } from '../../src/world/terrain/collider'
import type { TerrainData } from '../../src/world/terrain/generate'
import { sampleGrid } from '../../src/world/terrain/surface'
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

/** Drop `kind` upside down from about 6 m up, already falling at 12 m/s, onto rolling ground, the heightfield the game drives on, and report the first blow. */
function fallOnRoof(kind: VehicleKind) {
  const h = harness(9.81, false), resolution = 65, cell = 4, size = (resolution - 1) * cell
  const heights = new Float32Array(resolution * resolution)
  for (let iz = 0; iz < resolution; iz++) for (let ix = 0; ix < resolution; ix++) heights[iz * resolution + ix] = Math.sin(ix * Math.PI / 8) * Math.cos(iz * Math.PI / 8)
  const data = { resolution, cell, size, heights } as unknown as TerrainData
  createTerrainCollider(h.world, data)
  h.terrain.heightAt = (x, z) => sampleGrid(data, heights, x, z)
  h.world.step()
  const v = createVehicle(h.game, h.terrain, kind, new THREE.Vector3(3, 6, 5)), crashes = new CrashWatcher()
  v.isLocal = true
  v.body.setRotation({ x: 0, y: 0, z: 1, w: 0 }, true)
  v.body.setLinvel({ x: 0, y: -12, z: 0 }, true)
  for (let step = 0; step < 100; step++) {
    if (v.landedThisStep) crashes.suppress()
    if (crashes.step(v.body.translation(), v.body.linvel(), FIXED_DT)) return { wheels: v.wheelsGrounded, crash: crashes.slowed && v.touchingSolid() }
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
// Not Rey: his board turns him level before the ground (the owner, 31 December 2026, #1753).
it.each(kinds.filter(kind => kind !== 'rey'))('%s comes down on its roof on open ground and it is a crash', kind => {
  expect(fallOnRoof(kind)).toEqual({ wheels: 0, crash: true })
})
it('rey, dropped upside down, is level before the ground and it is no crash', () => {
  expect(fallOnRoof('rey')?.crash ?? false).toBe(false)
})
