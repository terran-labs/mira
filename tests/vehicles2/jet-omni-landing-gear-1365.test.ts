/**
 * Jet tricycle landing gear on shared #1270 OmniTireContact (#1365).
 *
 * Invariants verified:
 *   1. Flat touchdown and static rest: deployed gear catches via OmniTireContact, settles near
 *      REST_HEIGHT.jet without bounce explosions or hands-off creep, and preserves on-pad hover yaw.
 *   2. Angled 20-deg dune landing and touch-and-go in flight mode: nose and main wheels catch the
 *      upslope cleanly on their rounded tire shoulders without snagging, flipping, or dead bounces,
 *      and climb cleanly back into flight under throttle.
 *   3. 20-deg cross-slope touchdown: upslope main wheel cushions smoothly into slope alignment and
 *      holds the slope without tipping over or sliding away.
 *   4. Steeply banked (80-deg) rough landing with gear down: omni-angle contacts prevent deployed
 *      gear wheels from clipping into terrain with finite, settled motion.
 *   5. Gear-retracted belly safety, Zorb isolation, ice-slab gear extension (#1019), and liquid
 *      immersion (#632) remain completely clean and unregressed.
 */
import { afterEach, beforeAll, describe, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import { FIXED_DT, GROUP_ALL, GROUP_TERRAIN, RAPIER, groups, initPhysics } from '../../src/core/physics'
import { params, vehicleOmniTireCollision } from '../../shared/params'
import { Jet } from '../../src/vehicles/Jet'
import { jetScale } from '../../src/vehicles/jetgen/size'
import { REST_HEIGHT } from '../../src/vehicles/Vehicle'
import { harness } from './harness'

beforeAll(initPhysics)

afterEach(() => {
  for (const p of params.all()) params.set(p.def.id, p.def.default)
})

function finiteBody(v: Jet): boolean {
  const p = v.body.translation(), r = v.body.rotation(), lv = v.body.linvel(), av = v.body.angvel()
  return [p.x, p.y, p.z, r.x, r.y, r.z, r.w, lv.x, lv.y, lv.z, av.x, av.y, av.z].every(Number.isFinite)
}

function bodyUpY(v: Jet): number {
  const r = v.body.rotation()
  return 1 - 2 * (r.x * r.x + r.z * r.z)
}

/** Add a large fixed tilted terrain plane passing through the origin with unit normal rotated by `qPlane`. */
function addTiltedGround(
  h: ReturnType<typeof harness>,
  qPlane: THREE.Quaternion,
  heightAt: (x: number, z: number) => number,
): void {
  const down = new THREE.Vector3(0, -0.5, 0).applyQuaternion(qPlane)
  h.world.createCollider(
    RAPIER.ColliderDesc.cuboid(200, 0.5, 200)
      .setTranslation(down.x, down.y, down.z)
      .setRotation({ x: qPlane.x, y: qPlane.y, z: qPlane.z, w: qPlane.w })
      .setFriction(0.9)
      .setCollisionGroups(groups(GROUP_TERRAIN, GROUP_ALL)),
  )
  h.terrain.heightAt = heightAt
  h.world.step()
}

describe('Jet omni-angle landing gear collision (#1365)', () => {
  it('settles onto flat ground via OmniTireContact near REST_HEIGHT.jet with zero creep and crisp hover yaw', () => {
    const h = harness(9.81, true)
    const s = jetScale()
    const jet = new Jet(h.game, h.terrain, new THREE.Vector3(0, 2.2 * s, 0), 0)
    jet.isLocal = false
    jet.releaseHoverHold()
    try {
      let sawOmni = false
      for (let i = 0; i < 240; i++) {
        h.step(jet, 1)
        if (jet.omniTireContacts > 0) sawOmni = true
      }
      const p0 = jet.body.translation()
      const lv0 = jet.body.linvel()
      expect(sawOmni).toBe(true)
      expect(jet.omniTireContacts).toBeGreaterThanOrEqual(3)
      expect(jet.wheelsGrounded).toBe(1)
      expect(finiteBody(jet)).toBe(true)
      expect(p0.y).toBeGreaterThan(REST_HEIGHT.jet * s - 0.10)
      expect(p0.y).toBeLessThan(REST_HEIGHT.jet * s + 0.10)
      expect(Math.abs(lv0.y)).toBeLessThan(0.08)

      // Hands-off stability: zero phantom creep.
      h.step(jet, 120)
      const p1 = jet.body.translation()
      expect(Math.hypot(p1.x - p0.x, p1.z - p0.z)).toBeLessThan(0.05)

      // On-pad hover yaw turning remains crisp (freeRolling skips yaw-fighting drag).
      jet.input.w = 1
      h.step(jet, 35)
      expect(Math.abs(jet.body.angvel().y)).toBeGreaterThan(0.35)
      expect(finiteBody(jet)).toBe(true)
    } finally {
      jet.dispose()
      h.world.free()
    }
  })

  it('catches a 20-deg angled dune landing smoothly in flight mode and executes a clean touch-and-go', () => {
    const slopeRad = 20 * (Math.PI / 180)
    const h = harness(9.81, false)
    // Upslope rising along -Z: y = -z * tan(20 deg), normal = (0, cos 20, sin 20).
    const qDune = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), slopeRad)
    addTiltedGround(h, qDune, (_x, z) => -z * Math.tan(slopeRad))

    const s = jetScale()
    // Start above the dune at z = 20 (ground y = -7.28 m), let gear deploy cleanly first.
    const startZ = 20
    const groundAtStart = -startZ * Math.tan(slopeRad)
    const jet = new Jet(h.game, h.terrain, new THREE.Vector3(0, groundAtStart + 2.4 * s, startZ), 0)
    jet.isLocal = false
    try {
      // Pre-deploy gear in low hover so we test the actual deployed-gear angled dune touchdown.
      h.step(jet, 70)
      expect((jet as unknown as { gearAmount: number }).gearAmount).toBeGreaterThan(0.95)

      // Set up a 30 m/s flight approach descending at -3.5 m/s onto the 20-deg upslope dune.
      const touchZ = 10
      const groundTouch = -touchZ * Math.tan(slopeRad)
      jet.body.setTranslation({ x: 0, y: groundTouch + 2.2 * s, z: touchZ }, true)
      jet.body.setRotation({ x: 0, y: 0, z: 0, w: 1 }, true)
      jet.body.setLinvel({ x: 0, y: -3.5, z: -30 }, true)
      jet.body.setAngvel({ x: 0, y: 0, z: 0 }, true)
      jet.input.special = true
      jet.input.z = 0.75
      jet.input.y = 0

      let sawOmniContact = false
      let minUpY = 1
      let maxPen = 0
      let maxPitchRate = 0
      // Phase 1: Touchdown and rollout onto the 20-deg upslope (~1.5 s).
      for (let i = 0; i < 90; i++) {
        h.step(jet, 1)
        expect(finiteBody(jet)).toBe(true)
        if (jet.omniTireContacts > 0) sawOmniContact = true
        if (jet.omniTireDepth > maxPen) maxPen = jet.omniTireDepth
        minUpY = Math.min(minUpY, bodyUpY(jet))
        maxPitchRate = Math.max(maxPitchRate, Math.abs(jet.body.angvel().x))
      }
      expect(sawOmniContact).toBe(true)
      expect(minUpY).toBeGreaterThan(0.65)
      expect(maxPitchRate).toBeLessThan(6.0)
      expect(maxPen).toBeLessThan(0.35)
      // Still driving forward up the dune without snagging to a stop or reversing.
      expect(jet.body.linvel().z).toBeLessThan(-10)

      // Phase 2: Touch-and-go climb off the infinite 20-deg upslope with full throttle + rotate then level out.
      jet.input.z = 1
      jet.input.y = -0.55
      h.step(jet, 50)
      jet.input.y = 0
      h.step(jet, 45)
      const pAfter = jet.body.translation()
      const aglAfter = pAfter.y - h.terrain.heightAt(pAfter.x, pAfter.z)
      expect(finiteBody(jet)).toBe(true)
      expect(aglAfter).toBeGreaterThan(3.0)
      expect(bodyUpY(jet)).toBeGreaterThan(0.3)
    } finally {
      jet.dispose()
      h.world.free()
    }
  })

  it('catches a 20-deg cross-slope touchdown smoothly on the upslope tire shoulder without tipping or sliding away', () => {
    const slopeRad = 20 * (Math.PI / 180)
    const h = harness(9.81, false)
    // Cross-slope rising along -X: y = -x * tan(20 deg), normal = (sin 20, cos 20, 0).
    const qSlope = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 0, -1), slopeRad)
    addTiltedGround(h, qSlope, (x, _z) => -x * Math.tan(slopeRad))

    const s = jetScale()
    const jet = new Jet(h.game, h.terrain, new THREE.Vector3(0, 2.2 * s, 0), 0)
    jet.isLocal = false
    jet.releaseHoverHold()
    try {
      // Pre-deploy gear, then drop level with -2.5 m/s sink onto the 20-deg cross-slope.
      h.step(jet, 70)
      jet.body.setTranslation({ x: 0, y: 2.0 * s, z: 0 }, true)
      jet.body.setRotation({ x: 0, y: 0, z: 0, w: 1 }, true)
      jet.body.setLinvel({ x: 0, y: -2.5, z: 0 }, true)
      jet.body.setAngvel({ x: 0, y: 0, z: 0 }, true)
      jet.releaseHoverHold()

      let sawOmni = false
      let minUpY = 1
      for (let i = 0; i < 150; i++) {
        h.step(jet, 1)
        expect(finiteBody(jet)).toBe(true)
        if (jet.omniTireContacts > 0) sawOmni = true
        minUpY = Math.min(minUpY, bodyUpY(jet))
      }
      expect(sawOmni).toBe(true)
      expect(jet.wheelsGrounded).toBe(1)
      expect(minUpY).toBeGreaterThan(0.80)

      // Hold position on the 20-deg cross-slope without sideways runaway.
      const p0 = jet.body.translation()
      h.step(jet, Math.round(2.0 / FIXED_DT))
      const p1 = jet.body.translation()
      expect(Math.abs(p1.x - p0.x)).toBeLessThan(0.55)
      expect(finiteBody(jet)).toBe(true)
    } finally {
      jet.dispose()
      h.world.free()
    }
  })

  it('prevents steeply banked (80-deg) deployed gear wheels from clipping underground and stays settled', () => {
    const h = harness(9.81, true)
    const s = jetScale()
    const jet = new Jet(h.game, h.terrain, new THREE.Vector3(0, 2.0 * s, 0), 0)
    jet.isLocal = false
    jet.releaseHoverHold()
    try {
      h.step(jet, 70)
      // Bank 80 deg in flight mode with brakes held (so hover righting does not mask wheel contact).
      const bankRad = 80 * (Math.PI / 180)
      jet.input.special = true
      jet.input.z = 0
      jet.input.brakes = true
      jet.body.setTranslation({ x: 0, y: 1.75 * s, z: 0 }, true)
      jet.body.setRotation(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 0, 1), bankRad), true)
      jet.body.setLinvel({ x: 0, y: -1.5, z: 0 }, true)
      jet.body.setAngvel({ x: 0, y: 0, z: 0 }, true)

      let sawOmni = false
      for (let i = 0; i < 150; i++) {
        h.step(jet, 1)
        expect(finiteBody(jet)).toBe(true)
        if (jet.omniTireContacts > 0) sawOmni = true
      }
      expect(sawOmni).toBe(true)
      expect(jet.omniTireDepth).toBeLessThan(0.12)
      expect(Math.abs(jet.body.linvel().y)).toBeLessThan(0.35)
    } finally {
      jet.dispose()
      h.world.free()
    }
  })

  it('keeps omni-tire contacts silent when gear is retracted, inside Zorb, or immersed in water, and supports ice slabs (#1019, #632)', () => {
    const h = harness(9.81, true)
    const s = jetScale()
    const jet = new Jet(h.game, h.terrain, new THREE.Vector3(0, 80, 0), 0)
    jet.isLocal = false
    try {
      // Gear retracted in level flight aloft and during belly touch: omni contacts stay strictly 0 and belly hull stays safe.
      jet.input.special = true
      jet.input.z = 0.5
      jet.body.setLinvel({ x: 0, y: 0, z: -45 }, true)
      h.step(jet, 60)
      expect((jet as unknown as { gearAmount: number }).gearAmount).toBeLessThan(0.05)
      jet.body.setTranslation({ x: 0, y: 0.72 * s, z: 0 }, true)
      jet.body.setLinvel({ x: 0, y: -2, z: -25 }, true)
      h.step(jet, 15)
      expect(jet.omniTireContacts).toBe(0)
      expect(jet.body.translation().y).toBeGreaterThan(0.25 * s)
      expect(finiteBody(jet)).toBe(true)

      // Ice slab (#1019) at y = 4 m: gear deploys via footing.floeTopAt and omni-tire catches cleanly.
      h.world.createCollider(
        RAPIER.ColliderDesc.cuboid(40, 0.5, 40)
          .setTranslation(0, 3.5, 0)
          .setCollisionGroups(groups(GROUP_TERRAIN, GROUP_ALL)),
      )
      h.world.step()
      ;(h.terrain as unknown as { floeTopAt: (x: number, z: number) => number }).floeTopAt = () => 4
      jet.input.special = false
      jet.input.z = 0
      jet.teleport(new THREE.Vector3(0, 4 + 2.0 * s, 0), 0)
      jet.releaseHoverHold()
      h.step(jet, 180)
      expect(jet.omniTireContacts).toBeGreaterThanOrEqual(3)
      expect(jet.body.translation().y).toBeGreaterThan(4 + REST_HEIGHT.jet * s - 0.12)
      expect(jet.body.translation().y).toBeLessThan(4 + REST_HEIGHT.jet * s + 0.12)

      // Zorb stows gear and clears omni contacts cleanly.
      jet.input.zorb = true
      h.step(jet, 90)
      expect(jet.omniTireContacts).toBe(0)
      jet.input.zorb = false

      // Underwater immersion (#632): omni contacts stay 0 even with gear deployed.
      h.terrain.liquidKindAt = () => 'water'
      h.terrain.liquidHeightAt = () => 20
      h.step(jet, 30)
      expect(jet.omniTireContacts).toBe(0)
      expect(finiteBody(jet)).toBe(true)

      // Toggling vehicle.omniTireCollision = 0 falls back cleanly to legacy gearCollider.
      h.terrain.liquidKindAt = () => null
      params.set(vehicleOmniTireCollision.def.id, 0)
      jet.teleport(new THREE.Vector3(0, 4 + 2.0 * s, 0), 0)
      jet.releaseHoverHold()
      h.step(jet, 150)
      expect(jet.omniTireContacts).toBe(0)
      expect(jet.wheelsGrounded).toBe(1)
    } finally {
      jet.dispose()
      h.world.free()
    }
  })
})
