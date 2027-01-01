/**
 * #570 Stage 4: Fleet completion — Jet and Rey wired onto src/vehicles/chassis/.
 *
 * Invariants verified:
 *  - Jet landing gear routes rays through shared WheelContact (castWheelGround, EXCLUDE_SENSORS),
 *    uses progressiveSuspensionLoad + BrushDrivetrain.frictionCircle on true surface normals to hold
 *    sloped ramps/hillsides without sideways slide, detects elevated bridges/ramps, and preserves
 *    flight aerodynamics, VTOL hover, REST_HEIGHT.jet, and underwater immersion invariants.
 *  - Rey routes ground and wall-shield rays through WheelContact (structure/ramp parity + sensor
 *    exclusion), drives hoverboard roll/pitch through Stage 3's ChassisStability (maglevPadBias +
 *    maglevRollTorque with REY_SPEEDER_MAGLEV), stays strictly isolated when zorbed/kinematic,
 *    clears transient state on resetForWorld(), and stays finite in water/lava with zero resets.
 *  - BodyWriter.applyImpulse updates velocity and invalidates the BodyState snapshot.
 */
import { afterEach, beforeAll, describe, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import { FIXED_DT, GROUP_ALL, GROUP_TERRAIN, RAPIER, groups, initPhysics } from '../../src/core/physics'
import { params } from '../../shared/params'
import { jetLiquidFloat } from '../../shared/jetLiquidParams'
import { Jet } from '../../src/vehicles/Jet'
import { jetScale } from '../../src/vehicles/jetgen/size'
import { REST_HEIGHT } from '../../src/vehicles/Vehicle'
import { BodyWriter } from '../../src/vehicles/bodyWrite'
import { Rey, REY_SPEEDER_MAGLEV } from '../../src/vehicles/rey/Rey'
import { REY_REST_HEIGHT, reyHoverHeight, reyMaglevFeel } from '../../src/vehicles/rey/params'
import { REY_SCULPT_SOLE_Y, REY_SCULPT_SOLE_Z } from '../../src/vehicles/rey/sculptForms'
import { maglevPadBias, maglevRollTorque } from '../../src/vehicles/chassis/ChassisStability'
import { harness } from './harness'

beforeAll(initPhysics)

afterEach(() => {
  for (const p of params.all()) params.set(p.def.id, p.def.default)
})

function bodyUpY(v: { body: RAPIER.RigidBody }): number {
  const q = v.body.rotation()
  return 1 - 2 * (q.x * q.x + q.z * q.z)
}

describe('#570 Stage 4: Jet on shared WheelContact, WheelSuspension & BrushDrivetrain', () => {
  it('holds a 16 deg cross-sloped ramp on gear without sideways slide and stays finite', () => {
    const slopeRad = 16 * (Math.PI / 180)
    const h = harness(9.81, false)
    h.terrain.heightAt = (x, _z) => -x * Math.tan(slopeRad)
    const qSlope = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 0, -1), slopeRad)
    h.world.createCollider(
      RAPIER.ColliderDesc.cuboid(120, 0.5, 120)
        .setTranslation(-0.5 * Math.sin(slopeRad), -0.5 * Math.cos(slopeRad), 0)
        .setRotation({ x: qSlope.x, y: qSlope.y, z: qSlope.z, w: qSlope.w })
        .setFriction(0.6)
        .setCollisionGroups(groups(GROUP_TERRAIN, GROUP_ALL)),
    )
    h.world.step()

    const s = jetScale()
    const jet = new Jet(h.game, h.terrain, new THREE.Vector3(0, 1.35 * s, 0), 0)
    jet.isLocal = false
    try {
      // Let gear deploy and settle onto the cross-slope.
      h.step(jet, 120)
      const p0 = jet.body.translation()
      h.step(jet, Math.round(2.0 / FIXED_DT))
      const p1 = jet.body.translation()
      expect(jet.wheelsGrounded).toBe(1)
      // Cross-slope sideways slide along +X must stay tightly arrested by frictionCircle + true normal.
      expect(Math.abs(p1.x - p0.x)).toBeLessThan(0.45)
      expect([p1.x, p1.y, p1.z].every(Number.isFinite)).toBe(true)
      // On-pad hover yaw turning with gear grounded stays responsive (no yaw lockup from strut traction).
      jet.input.special = false
      jet.input.brakes = false
      jet.input.z = 0
      jet.input.w = 1
      h.step(jet, 35)
      expect(Math.abs(jet.body.angvel().y)).toBeGreaterThan(0.35)
    } finally {
      jet.dispose()
      h.world.free()
    }
  })

  it('detects elevated ramp/bridge decks via castWheelGround, ignores sensor colliders, and rolls cleanly on gear', () => {
    const h = harness(9.81, true)
    // Solid elevated bridge deck at y = 6 m (terrain heightAt stays 0).
    h.world.createCollider(
      RAPIER.ColliderDesc.cuboid(40, 0.5, 80)
        .setTranslation(0, 5.5, 0)
        .setCollisionGroups(groups(GROUP_TERRAIN, GROUP_ALL)),
    )
    // Terrain-group sensor hovering above the bridge must be excluded by WheelContact (EXCLUDE_SENSORS).
    h.world.createCollider(
      RAPIER.ColliderDesc.cuboid(40, 0.25, 80)
        .setTranslation(0, 8.2, 0)
        .setSensor(true)
        .setCollisionGroups(groups(GROUP_TERRAIN, GROUP_ALL)),
    )
    h.world.step()

    const s = jetScale()
    const jet = new Jet(h.game, h.terrain, new THREE.Vector3(0, 6 + 1.45 * s, 0), 0)
    jet.isLocal = false
    jet.releaseHoverHold()
    try {
      h.step(jet, 180)
      const restY = jet.body.translation().y
      // Must pass straight through the sensor at y = 8.2 m and rest cleanly on the y = 6 m bridge deck.
      expect(restY).toBeGreaterThan(6 + REST_HEIGHT.jet * s - 0.15)
      expect(restY).toBeLessThan(6 + REST_HEIGHT.jet * s + 0.18)
      expect(jet.wheelsGrounded).toBe(1)

      // Flight-mode taxi rollout down the deck accelerates straight forward, and brakes arrest it cleanly.
      jet.input.special = true
      jet.input.z = 0.35
      h.step(jet, 60)
      const rolloutV = jet.body.linvel()
      expect(rolloutV.z).toBeLessThan(-2)
      expect(Math.abs(rolloutV.x)).toBeLessThan(0.5)

      jet.input.z = 0
      jet.input.brakes = true
      h.step(jet, 90)
      expect(Math.abs(jet.body.linvel().z)).toBeLessThan(Math.abs(rolloutV.z) * 0.4)
      // On-pad hover yaw turning with gear grounded stays responsive (no yaw lockup from strut traction).
      jet.input.special = false
      jet.input.brakes = false
      jet.input.z = 0
      jet.input.w = 1
      h.step(jet, 35)
      expect(Math.abs(jet.body.angvel().y)).toBeGreaterThan(0.35)
    } finally {
      jet.dispose()
      h.world.free()
    }
  })

  it('preserves flight aerodynamics, hover climb, and deep-water immersion invariants', () => {
    const h = harness(9.81, true)
    const jet = new Jet(h.game, h.terrain, new THREE.Vector3(0, 80, 0), 0)
    jet.isLocal = false
    try {
      jet.input.z = 1
      h.step(jet, 40)
      expect(jet.body.linvel().y).toBeGreaterThan(2)

      jet.input.special = true
      jet.body.setLinvel({ x: 0, y: 0, z: -45 }, true)
      h.step(jet, 40)
      expect(jet.stallFactor).toBeLessThan(0.2)
      expect(jet.body.linvel().z).toBeLessThan(-35)

      jetLiquidFloat.value = jetLiquidFloat.def.default
      h.terrain.liquidKindAt = () => 'water'
      h.terrain.liquidHeightAt = () => 12
      jet.teleport(new THREE.Vector3(0, 6, 0), 0)
      h.step(jet, 30)
      expect(jet.thrustMuted).toBe(true)
      const p = jet.body.translation()
      expect([p.x, p.y, p.z].every(Number.isFinite)).toBe(true)
    } finally {
      jet.dispose()
      h.world.free()
    }
  })
})

function raisedReyDeck(sensorHeightAboveDeck = 2.5) {
  const h = harness(9.81, true)
  const deckY = 6
  h.world.createCollider(
    RAPIER.ColliderDesc.cuboid(30, 0.5, 30)
      .setTranslation(0, deckY - 0.5, 0)
      .setCollisionGroups(groups(GROUP_TERRAIN, GROUP_ALL)),
  )
  h.world.createCollider(
    RAPIER.ColliderDesc.cuboid(30, 0.25, 30)
      .setTranslation(0, deckY + sensorHeightAboveDeck, 0)
      .setSensor(true)
      .setCollisionGroups(groups(GROUP_TERRAIN, GROUP_ALL)),
  )
  h.world.step()
  return { h, deckY }
}

describe('#570 Stage 4: Rey on shared WheelContact & ChassisStability speeder maglev model', () => {
  it('reuses Stage 3 ChassisStability pure maglev primitives with REY_SPEEDER_MAGLEV tuning', () => {
    const bias = maglevPadBias({
      throttle: 1, braking: 0, speedShare: 0.1, turnRoll: 1, strafeRight: 0, strafeFwd: 0, feel: 1,
    }, REY_SPEEDER_MAGLEV)
    expect(bias.pitchBias).toBeGreaterThan(0.2)
    expect(bias.rollBias).toBeGreaterThan(0.25)

    const tau = maglevRollTorque({
      turnRoll: 1, turnEnabled: 1, strafeRight: 0, lateralGripForce: 80, strafeForce: 0,
      bankRad: 0.1, rollRate: 0, rollInertia: 6.5, authority: 1, gravityScale: 1, driveScale: 1, feel: 1,
    }, REY_SPEEDER_MAGLEV)
    expect(tau).toBeGreaterThan(20)
  })

  it('rides elevated structure/ramp decks via WheelContact and excludes terrain sensors', () => {
    const { h, deckY } = raisedReyDeck()
    const rey = new Rey(h.game, h.terrain, new THREE.Vector3(0, 9.2, 0), 0)
    rey.isLocal = false
    rey.input.special = true
    try {
      h.step(rey, 180)
      const y = rey.body.translation().y
      const targetY = deckY + REY_REST_HEIGHT + reyHoverHeight.value
      expect(y).toBeGreaterThan(targetY - 0.35)
      expect(y).toBeLessThan(targetY + 0.35)
      expect(bodyUpY(rey)).toBeGreaterThan(0.95)
    } finally {
      rey.dispose()
      h.world.free()
    }
  })

  it.each([true, false])('plants and lifts both rendered boots when walking on a raised deck (local: %s)', isLocal => {
    // Put the sensor between the on-foot ray origin and the deck.
    const { h, deckY } = raisedReyDeck(0.28)
    const rey = new Rey(h.game, h.terrain, new THREE.Vector3(0, deckY + REY_REST_HEIGHT, 0), 0)
    rey.isLocal = isLocal
    const ankles = [rey.rig.leftLeg.ankle, rey.rig.rightLeg.ankle]
    const soles = () => ankles.map(ankle =>
      ankle.localToWorld(new THREE.Vector3(0, REY_SCULPT_SOLE_Y, REY_SCULPT_SOLE_Z)))
    const contactTolerance = 0.015
    const onDeck = (foot: THREE.Vector3) => Math.abs(foot.y - deckY) < contactTolerance

    try {
      h.step(rey, 60)
      rey.update(FIXED_DT, 1)
      let previous = soles()
      expect(previous.every(onDeck)).toBe(true)
      const startZ = rey.object.position.z
      let previousZ = startZ
      const planted = [false, false]
      const lifted = [false, false]

      // Exercise the ordinary local input copy and the replica's input through the same deck.
      if (isLocal) h.game.input.state.y = 0.4
      else rey.input.y = 0.4
      for (let frame = 0; frame < Math.ceil(2 / FIXED_DT); frame++) {
        h.step(rey, 1)
        rey.update(FIXED_DT, 1)
        expect(rey.isHoverboarding).toBe(false)
        expect(rey.rig.detail).toBe(0)
        const advance = previousZ - rey.object.position.z
        const feet = soles()
        for (const [i, foot] of feet.entries()) {
          expect(foot.y).toBeGreaterThan(deckY - contactTolerance)
          if (advance > 0.005 && onDeck(previous[i]) && onDeck(foot)
            && foot.distanceTo(previous[i]) < Math.min(advance / 2, 0.005)) planted[i] = true
          if (foot.y > deckY + contactTolerance) lifted[i] = true
        }
        previous = feet
        previousZ = rey.object.position.z
        if (planted.every(Boolean) && lifted.every(Boolean)) break
      }
      expect(startZ - rey.object.position.z).toBeGreaterThan(contactTolerance)
      expect(planted).toEqual([true, true])
      expect(lifted).toEqual([true, true])
    } finally {
      rey.dispose()
      h.world.free()
    }
  })

  it('banks expressively into carving and Q/E edge-cuts under unified default maglevFeel (1), restores legacy at 0, and stays bounded on Moon', () => {
    expect(reyMaglevFeel.def.default).toBe(1)

    const h = harness(9.81, true)
    const rey = new Rey(h.game, h.terrain, new THREE.Vector3(0, 1.6, 0), 0)
    rey.isLocal = false
    rey.input.special = true
    reyMaglevFeel.value = reyMaglevFeel.def.default
    try {
      h.step(rey, 60)

      // 1. Right carve bank vs mirrored left carve bank (bounded upright).
      rey.body.setLinvel({ x: 0, y: 0, z: -14 }, true)
      rey.input.x = 1
      h.step(rey, 35)
      const rightBank = rey.currentBankRad
      expect(rightBank).toBeGreaterThan(0.14)
      expect(bodyUpY(rey)).toBeGreaterThan(0.78)

      rey.teleport(new THREE.Vector3(0, 1.6, 0), 0)
      rey.body.setLinvel({ x: 0, y: 0, z: -14 }, true)
      rey.input.x = -1
      h.step(rey, 35)
      const leftBank = rey.currentBankRad
      expect(leftBank).toBeLessThan(-0.14)
      expect(Math.abs(rightBank + leftBank)).toBeLessThan(0.08)

      // 2. Q/E edge-cut bank with zero steering.
      rey.teleport(new THREE.Vector3(0, 1.6, 0), 0)
      rey.input.x = 0
      rey.input.w = 1
      h.step(rey, 35)
      expect(rey.currentBankRad).toBeGreaterThan(0.1)

      // 3. Surge pitch up vs grounded back-lean / brake pitch down (avoiding rising-edge Shift ollie pop).
      rey.teleport(new THREE.Vector3(0, 1.6, 0), 0)
      rey.input.w = 0
      rey.input.y = 1
      rey.input.brakes = false
      h.step(rey, 35)
      expect(rey.currentPitchRad).toBeGreaterThan(0.05)

      rey.teleport(new THREE.Vector3(0, 1.6, 0), 0)
      rey.body.setLinvel({ x: 0, y: 0, z: -14 }, true)
      rey.input.y = -1
      rey.input.brakes = false
      h.step(rey, 35)
      expect(rey.currentPitchRad).toBeLessThan(-0.04)

      // 4. Production default rey.maglevFeel = 0 restores legacy scripted turn bank with zero Q/E roll or pitch bias.
      reyMaglevFeel.value = 0
      rey.teleport(new THREE.Vector3(0, 1.6, 0), 0)
      rey.input.x = 0
      rey.input.w = 1
      rey.input.y = 1
      rey.input.brakes = false
      h.step(rey, 40)
      expect(Math.abs(rey.currentBankRad)).toBeLessThan(0.02)
      expect(Math.abs(rey.currentPitchRad)).toBeLessThan(0.02)
    } finally {
      rey.dispose()
      h.world.free()
    }

    // 5. Moon low-gravity carving (g = 1.62) stays expressive and strictly bounded upright without flipping.
    const mh = harness(1.62, true)
    const moonRey = new Rey(mh.game, mh.terrain, new THREE.Vector3(0, 1.6, 0), 0)
    moonRey.isLocal = false
    moonRey.input.special = true
    reyMaglevFeel.value = reyMaglevFeel.def.default
    try {
      mh.step(moonRey, 60)
      moonRey.body.setLinvel({ x: 0, y: 0, z: -14 }, true)
      moonRey.input.x = 1
      mh.step(moonRey, 60)
      expect(moonRey.currentBankRad).toBeGreaterThan(0.1)
      expect(bodyUpY(moonRey)).toBeGreaterThan(0.78)
      const mp = moonRey.body.translation()
      expect([mp.x, mp.y, mp.z].every(Number.isFinite)).toBe(true)
    } finally {
      moonRey.dispose()
      mh.world.free()
    }
  })

  it('stays isolated when zorbed, clears transient state on resetForWorld, and survives deep water/lava with zero resets', () => {
    const h = harness(9.81, true)
    const rey = new Rey(h.game, h.terrain, new THREE.Vector3(0, 2, 0), 0)
    rey.isLocal = false
    try {
      // Zorb isolation: hoverboard disengages and upright stabilizer stops fighting ball roll.
      rey.input.special = true
      h.step(rey, 30)
      expect(rey.isHoverboarding).toBe(true)
      rey.input.zorb = true
      h.step(rey, 20)
      expect(rey.zorbed).toBe(true)
      expect(rey.isHoverboarding).toBe(false)
      expect(rey.wheelsGrounded).toBe(0)

      // resetForWorld clears hoverboard, bank, pitch, and tow timers cleanly.
      rey.input.zorb = false
      rey.input.special = true
      rey.onWakeboardTow(0, 2, -10, 0, 0, -15, 200, true)
      h.step(rey, 10)
      rey.resetForWorld()
      expect(rey.isHoverboarding).toBe(false)
      expect(rey.isWakeboarding).toBe(false)
      expect(rey.currentBankRad).toBe(0)
      expect(rey.currentPitchRad).toBe(0)

      // Deep lava & water no-reset: stays finite and swims forward under own power.
      for (const kind of ['water', 'lava'] as const) {
        h.terrain.liquidKindAt = () => kind
        h.terrain.liquidHeightAt = () => 6
        rey.teleport(new THREE.Vector3(0, 3.5, 0), 0)
        rey.input.special = false
        rey.input.y = 1
        h.step(rey, 120)
        const p = rey.body.translation()
        expect([p.x, p.y, p.z].every(Number.isFinite)).toBe(true)
        expect(p.z).toBeLessThan(-3)
        if (kind === 'water') {
          // A forward stroke holds depth until the swimmer asks to rise.
          expect(p.y).toBeCloseTo(3.5, 1)
          rey.input.y = 0
          rey.input.z = 1
          h.step(rey, 120)
          rey.input.z = 0
          expect(rey.body.translation().y).toBeGreaterThan(4.5)
        } else {
          expect(p.y).toBeGreaterThan(4.5)
        }
      }
    } finally {
      rey.dispose()
      h.world.free()
    }
  })
})

describe('#570 Stage 4: BodyWriter.applyImpulse snapshot hygiene', () => {
  it('applies impulse through raw Rapier set and updates velocity cleanly', () => {
    const h = harness(0, false)
    const rey = new Rey(h.game, h.terrain, new THREE.Vector3(0, 5, 0), 0)
    rey.isLocal = false
    try {
      const before = rey.state.linvel().y
      const writer = new BodyWriter(rey.body, h.world, rey.state)
      writer.applyImpulse({ x: 0, y: 140, z: 0 }, true)
      h.world.step()
      const after = rey.state.linvel().y
      expect(after - before).toBeCloseTo(10, 1)
    } finally {
      rey.dispose()
      h.world.free()
    }
  })
})
