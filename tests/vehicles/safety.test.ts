/** Owner-side safety nets in the Vehicle base, exercised on the Mira buggy. */
import { describe, expect, test } from 'vitest'
import * as THREE from 'three/webgpu'
import { RAPIER } from '../../src/core/physics'
import { MiraBuggy } from '../../src/vehicles/MiraBuggy'
import { makeBed } from './harness'

async function local() {
  const bed = await makeBed()
  const b = bed.add(new MiraBuggy(bed.game, bed.terrain, new THREE.Vector3(0, 1.5, 0)))
  b.isLocal = true
  return { bed, b }
}

describe('vehicle safety', () => {
  test('falling below -300 returns to a spawn point keeping only the direction of travel', async () => {
    const { bed, b } = await local()
    b.body.setTranslation({ x: 5000, y: -301, z: 0 }, true)
    b.body.setLinvel({ x: 0, y: -80, z: 0 }, true)
    bed.run(0.02)
    const p = b.body.translation()
    const s = bed.terrain.spawnPoint(0).position
    expect(Math.hypot(p.x - s.x, p.z - s.z)).toBeLessThan(0.1)
    expect(Math.hypot(b.body.linvel().x, b.body.linvel().y, b.body.linvel().z)).toBeLessThan(1.5)
  })

  test('a vehicle trapped under the ground is put back on top', async () => {
    const { bed, b } = await local()
    b.body.setTranslation({ x: 3, y: -5, z: 3 }, true)
    b.body.setLinvel({ x: 0, y: 0, z: 0 }, true)
    bed.run(0.02)
    expect(b.body.translation().y).toBeGreaterThan(2)
    bed.run(3)
    expect(b.wheelsGrounded).toBe(4)
  })

  test('speeds above 500 m/s are halved', async () => {
    const { bed, b } = await local()
    b.body.setTranslation({ x: 0, y: 200, z: 0 }, true)
    b.body.setLinvel({ x: 0, y: 0, z: -900 }, true)
    bed.run(0.02)
    expect(Math.abs(b.body.linvel().z)).toBeLessThan(500)
  })

  test('remote copies are left alone by the owner-side nets', async () => {
    // The respawn, underground rescue, speed clamp and upright rescue belong to the client
    // that owns a vehicle. A copy simulated here (a bot, a remote player) gets none of them.
    const { bed, b } = await local()
    b.isLocal = false
    b.body.setTranslation({ x: 3, y: -400, z: 3 }, true)
    bed.run(0.02)
    // Not respawned from below -300. (A jump that long is a teleport to the ground guard.)
    expect(b.body.translation().y).toBeLessThan(-390)
  })

  test('any vehicle found just under the terrain is put back on it, remote copies included', async () => {
    // The terrain collider has no inside, so a body under it is never pushed out. The swept
    // ground guard (Vehicle.guardGround) is physics integrity, not an owner-side net: it
    // covers bots and remote players near enough to be dynamic, in place, without respawning.
    const { bed, b } = await local()
    b.isLocal = false
    b.body.setTranslation({ x: 3, y: -5, z: 3 }, true)
    bed.run(0.02)
    const t = b.body.translation()
    expect(t.y).toBeGreaterThan(0)
    // Put back where its path crossed the surface, between where it was and where it was
    // written to: not sent to a spawn point.
    expect(Math.hypot(t.x, t.z)).toBeLessThan(Math.hypot(3, 3) + 0.01)
  })
})

describe('upright rescue', () => {
  const makers = [
    ['Mira', (bed: Awaited<ReturnType<typeof makeBed>>) => new MiraBuggy(bed.game, bed.terrain, new THREE.Vector3(0, 1.2, 0))],
  ] as const

  test.each(makers)('%s buggy stuck on its roof for 3 s is set upright in place, keeping its heading', async (_n, make) => {
    const bed = await makeBed()
    const b = bed.add(make(bed))
    b.isLocal = true
    const heading = 0.9
    const yaw = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), heading)
    const roof = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 0, 1), Math.PI * 0.97)
    b.body.setRotation(yaw.multiply(roof), true)
    b.body.setTranslation({ x: 0, y: 0.6, z: 0 }, true)
    // Lying still on its roof for just under 3 s (the native self righting may also act, so
    // drive the timer directly to test the fallback itself). Since #514, upright rescue pops
    // the vehicle back onto its wheels via a gentle physics flip impulse rather than teleporting.
    b.stuckSteps = 149
    bed.run(0.02)
    expect(b.body.linvel().y).toBeGreaterThan(1)
    bed.run(2.5)
    const q = b.body.rotation()
    const quat = new THREE.Quaternion(q.x, q.y, q.z, q.w)
    expect(new THREE.Vector3(0, 1, 0).applyQuaternion(quat).y).toBeGreaterThan(0.95)
    const f = new THREE.Vector3(0, 0, -1).applyQuaternion(quat)
    expect(Math.abs(Math.atan2(-f.x, -f.z) - heading)).toBeLessThan(0.25)
    expect(Math.hypot(b.body.translation().x, b.body.translation().z)).toBeLessThan(3)
    expect(b.wheelsGrounded).toBe(4)
  })

  test.each(makers)('%s buggy dropped on its roof is upright within 5 s either way', async (_n, make) => {
    const bed = await makeBed()
    const b = bed.add(make(bed))
    b.isLocal = true
    b.body.setRotation(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 0, 1), Math.PI), true)
    bed.run(5)
    const r = b.body.rotation()
    expect(1 - 2 * (r.x * r.x + r.z * r.z)).toBeGreaterThan(0.95)
  })

  test('seconds on its roof while something holds it do not count: let go, it has the full time to right itself (#993)', async () => {
    const { bed, b } = await local()
    b.body.setRotation(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 0, 1), Math.PI), true)
    b.body.setTranslation({ x: 0, y: 0.6, z: 0 }, true)
    b.body.setBodyType(RAPIER.RigidBodyType.KinematicPositionBased, true)
    bed.run(MiraBuggy.STUCK_SECONDS - 0.1)
    expect(b.stuckSteps).toBe(0)
    b.body.setBodyType(RAPIER.RigidBodyType.Dynamic, true)
    bed.run(0.02)
    expect(b.stuckSteps).toBeLessThanOrEqual(1)
  })

  test('a buggy sliding fast on its roof is not reset yet', async () => {
    const bed = await makeBed()
    const b = bed.add(new MiraBuggy(bed.game, bed.terrain, new THREE.Vector3(0, 1.2, 0)))
    b.isLocal = true
    b.body.setRotation(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 0, 1), Math.PI), true)
    bed.run(0.5)
    expect(b.stuckSteps).toBeGreaterThan(0)
    b.body.setLinvel({ x: 0, y: 0, z: -20 }, true)
    bed.run(0.02)
    expect(b.stuckSteps).toBe(0)
  })
})
