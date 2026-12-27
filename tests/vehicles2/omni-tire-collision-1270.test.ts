/**
 * Omni-angle tire-to-terrain collision and rotational self-righting torque (#1270).
 *
 * Invariants verified across Buggy, Omega Road, Omega Behemoth, Cyber Standard, Cyber Behemoth,
 * and Cyber Leviathan 6x6:
 *   1. Parameter parity (#680) and Inspector descriptions for `vehicle.omniTireCollision`,
 *      `vehicle.omniTireTorque`, and `vehicle.omniTireStiffness`.
 *   2. Side-lying (90 deg) on flat and sloped (20 deg) terrain: overhanging tires rest physically
 *      ON the terrain with zero clipping penetration below pneumatic tolerance (finite, settled,
 *      no bounce explosion) — contrasted against `vehicle.omniTireCollision = 0` where Omega
 *      Behemoth's overhanging tires bury ~39 cm underground.
 *   3. Side-lying self-righting purely via contact-plane spinning-tread `r x F` torque (with
 *      `uprightRescue` disabled AND `omega.rollAssist = 0`): holding throttle + steering into the
 *      ground rolls every wheeled vehicle cleanly back upright onto its wheels with zero teleports.
 *   4. Normal upright driving, bumps, cliff-wall scrapes, and zero phantom motion hands-off.
 */
import { afterEach, beforeAll, describe, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import {
  defaultForChannel, params, vehicleOmniTireCollision, vehicleOmniTireStiffness, vehicleOmniTireTorque,
} from '../../shared/params'
import { omegaRollAssist } from '../../shared/omegaParams'
import { DESCRIPTIONS } from '../../src/ui/inspector/descriptions'
import { GROUP_ALL, GROUP_TERRAIN, RAPIER, groups, initPhysics } from '../../src/core/physics'
import { Input } from '../../src/core/Input'
import { MiraBuggy } from '../../src/vehicles/MiraBuggy'
import { Omega } from '../../src/vehicles/omega/Omega'
import { Cyber } from '../../src/vehicles/cyber/Cyber'
import { CYBER_CONFIG } from '../../src/vehicles/cyber/params'
import { wheelCylinderDimensions } from '../../src/vehicles/chassis/WheelContact'
import { buggyTyreSize } from '../../src/vehicles/buggyParams'
import { harness } from './harness'

beforeAll(initPhysics)
afterEach(() => {
  for (const p of params.all()) params.set(p.def.id, p.def.default)
})

type TestVehicle = MiraBuggy | Omega | Cyber

interface FleetEntry {
  readonly label: string
  readonly build: (h: ReturnType<typeof harness>, pos: THREE.Vector3) => TestVehicle
}

const FLEET: readonly FleetEntry[] = [
  { label: 'Buggy', build: (h, p) => new MiraBuggy(h.game, h.terrain, p, 0, 'buggy') },
  { label: 'Omega Road', build: (h, p) => new Omega(h.game, h.terrain, p, 0, 0) },
  { label: 'Omega Behemoth', build: (h, p) => new Omega(h.game, h.terrain, p, 0, 1) },
  { label: 'Cyber Standard', build: (h, p) => new Cyber(h.game, h.terrain, p, 0, undefined, CYBER_CONFIG.standard) },
  { label: 'Cyber Behemoth', build: (h, p) => new Cyber(h.game, h.terrain, p, 0, undefined, CYBER_CONFIG.knobby) },
  { label: 'Cyber Leviathan', build: (h, p) => new Cyber(h.game, h.terrain, p, 0, undefined, CYBER_CONFIG.leviathan) },
]

function spawnFleet(
  entry: FleetEntry,
  opts: { y?: number; floor?: boolean; setup?: (h: ReturnType<typeof harness>) => void } = {},
) {
  const h = harness(9.81, opts.floor ?? true)
  opts.setup?.(h)
  const input = new Input(new EventTarget() as unknown as Window)
  const game = h.game as unknown as { input: Input; time: number }
  game.input = input
  game.time = 0
  const v = entry.build(h, new THREE.Vector3(0, opts.y ?? 2.0, 0))
  v.isLocal = true
  // Disable timed uprightRescue so ONLY physical collision and tire torque act.
  ;(v as unknown as { uprightRescue: () => boolean }).uprightRescue = () => false
  const upY = () => {
    const r = v.body.rotation()
    return 1 - 2 * (r.x * r.x + r.z * r.z)
  }
  const finiteBody = () => {
    const p = v.body.translation(), r = v.body.rotation(), lv = v.body.linvel(), av = v.body.angvel()
    return [p.x, p.y, p.z, r.x, r.y, r.z, r.w, lv.x, lv.y, lv.z, av.x, av.y, av.z].every(Number.isFinite)
  }
  return { h, v, input, upY, finiteBody }
}

/**
 * Exact minimum signed clearance (m) of every wheel's true steered RoundCylinder volume above an
 * oriented plane passing through `planeOrigin` with unit outward normal `planeNormal`.
 * Negative values measure true tire clipping into the terrain plane.
 */
function minTirePlaneClearance(v: TestVehicle, planeNormal: THREE.Vector3, planeOriginY = 0): number {
  const p = v.body.translation()
  const r = v.body.rotation()
  const q = new THREE.Quaternion(r.x, r.y, r.z, r.w)
  const wheels = v.getWaterWheels()
  const dims = { coreHalfHeight: 0, coreRadius: 0, bevel: 0 }
  const hubW = new THREE.Vector3()
  const axleW = new THREE.Vector3()
  let worst = Infinity
  for (let i = 0; i < wheels.length; i++) {
    const w = wheels[i]
    const steer = v.steer[i] ?? 0
    hubW.set(w.x, w.y, w.z).applyQuaternion(q).add(new THREE.Vector3(p.x, p.y, p.z))
    axleW.set(Math.cos(steer), 0, -Math.sin(steer)).applyQuaternion(q).normalize()
    wheelCylinderDimensions(w.radius, w.width * 0.5, dims)
    const an = Math.min(1, Math.abs(axleW.dot(planeNormal)))
    const support = dims.coreRadius * Math.sqrt(Math.max(0, 1 - an * an))
      + dims.coreHalfHeight * an
      + dims.bevel
    const centerDist = hubW.x * planeNormal.x + (hubW.y - planeOriginY) * planeNormal.y + hubW.z * planeNormal.z
    worst = Math.min(worst, centerDist - support)
  }
  return worst
}

describe('Omni-angle tire-to-terrain collision and rotational self-righting (#1270)', () => {
  it('registers unified beta/production params with Inspector descriptions', () => {
    for (const p of [vehicleOmniTireCollision, vehicleOmniTireTorque, vehicleOmniTireStiffness]) {
      expect('betaDefault' in p.def, p.def.id).toBe(false)
      expect(defaultForChannel(p.def, 'production')).toBe(p.def.default)
      expect(defaultForChannel(p.def, 'beta')).toBe(p.def.default)
      expect(typeof DESCRIPTIONS[p.def.id], p.def.id).toBe('string')
      expect(DESCRIPTIONS[p.def.id].length, p.def.id).toBeGreaterThan(20)
    }
    expect(vehicleOmniTireCollision.def.default).toBe(1)
    expect(vehicleOmniTireTorque.def.default).toBe(1)
    expect(vehicleOmniTireStiffness.def.default).toBe(1)
  })

  it('reproduces severe side-lying tire clipping on Omega Behemoth when omni collision is disabled, and eliminates it when enabled', () => {
    const behemoth = FLEET.find(f => f.label === 'Omega Behemoth')!
    const up = new THREE.Vector3(0, 1, 0)

    params.set(vehicleOmniTireCollision.def.id, 0)
    const off = spawnFleet(behemoth, { y: 1.6 })
    off.v.body.setRotation(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 0, 1), Math.PI / 2), true)
    off.h.step(off.v, 180)
    const clipOff = minTirePlaneClearance(off.v, up)
    off.v.dispose()
    // Without omni tire collision, Behemoth's overhanging tires bury ~39 cm into the ground.
    expect(clipOff).toBeLessThan(-0.25)

    params.set(vehicleOmniTireCollision.def.id, 1)
    const on = spawnFleet(behemoth, { y: 1.6 })
    on.v.body.setRotation(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 0, 1), Math.PI / 2), true)
    on.h.step(on.v, 180)
    const clipOn = minTirePlaneClearance(on.v, up)
    const lv = on.v.body.linvel()
    expect(on.finiteBody()).toBe(true)
    expect(clipOn).toBeGreaterThan(-0.055)
    expect(Math.abs(lv.y)).toBeLessThan(0.25)
    on.v.dispose()
  })

  it.each(FLEET)('$label rolled 90 deg on flat terrain rests cleanly on its tires with zero clipping and stays still hands-off', (entry) => {
    const up = new THREE.Vector3(0, 1, 0)
    for (const side of [1, -1] as const) {
      const { h, v, finiteBody } = spawnFleet(entry, { y: 1.7 })
      v.body.setRotation(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 0, 1), side * Math.PI / 2), true)
      h.step(v, 180)
      const p0 = v.body.translation()
      const clearance = minTirePlaneClearance(v, up)
      expect(finiteBody()).toBe(true)
      expect(clearance, `${entry.label} side ${side} clearance`).toBeGreaterThan(-0.06)
      expect(Math.abs(v.body.linvel().y)).toBeLessThan(0.3)

      // Hands-off stability: stays still without phantom drift or magic self-righting.
      h.step(v, 90)
      const p1 = v.body.translation()
      expect(Math.hypot(p1.x - p0.x, p1.z - p0.z)).toBeLessThan(0.12)
      expect(finiteBody()).toBe(true)
      v.dispose()
    }
  })

  it.each(FLEET)('$label rolled 90 deg on a 20 deg slope rests on its tires with zero clipping penetration', (entry) => {
    const slopeRad = 20 * (Math.PI / 180)
    const slopeNormal = new THREE.Vector3(-Math.sin(slopeRad), Math.cos(slopeRad), 0).normalize()
    const { h, v, finiteBody } = spawnFleet(entry, {
      y: 2.2,
      floor: false,
      setup: (har) => {
        // Large tilted planar ramp rotated +20 deg about +Z (rises toward +X).
        const qRamp = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 0, 1), slopeRad)
        const body = har.world.createRigidBody(
          RAPIER.RigidBodyDesc.fixed()
            .setTranslation(0, -1 / Math.cos(slopeRad), 0)
            .setRotation({ x: qRamp.x, y: qRamp.y, z: qRamp.z, w: qRamp.w }),
        )
        har.world.createCollider(
          RAPIER.ColliderDesc.cuboid(120, 1, 120).setFriction(0.9).setCollisionGroups(groups(GROUP_TERRAIN, GROUP_ALL)),
          body,
        )
        har.terrain.heightAt = (x) => x * Math.tan(slopeRad)
        har.world.step()
      },
    })
    v.body.setRotation(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 0, 1), Math.PI / 2 + slopeRad), true)
    h.step(v, 150)
    const clearance = minTirePlaneClearance(v, slopeNormal, 0)
    expect(finiteBody()).toBe(true)
    expect(clearance, `${entry.label} 20-deg slope clearance`).toBeGreaterThan(-0.075)
    v.dispose()
  })

  it('keeps wide Buggy tires (buggy.tyreSize = 1.5) completely clear of ground when rolled 90 deg', () => {
    params.set(buggyTyreSize.def.id, 1.5)
    const up = new THREE.Vector3(0, 1, 0)
    const { h, v, finiteBody } = spawnFleet(FLEET[0], { y: 2.0 })
    v.body.setRotation(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 0, 1), Math.PI / 2), true)
    h.step(v, 180)
    expect(finiteBody()).toBe(true)
    expect(minTirePlaneClearance(v, up)).toBeGreaterThan(-0.06)
    v.dispose()
  })

  it.each(FLEET)('$label physically rolls itself upright from 90 deg side-lying purely via omni-tire r x F traction (rollAssist = 0, zero teleports)', (entry) => {
    // Explicitly zero artificial rollAssist on Omega to prove pure physical r x F tire torque does the work!
    params.set(omegaRollAssist.def.id, 0)
    const { h, v, input, upY, finiteBody } = spawnFleet(entry, { y: 1.7 })
    v.body.setRotation(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 0, 1), Math.PI / 2), true)
    h.step(v, 120)
    expect(upY()).toBeLessThan(0.25)

    // Watch for any non-physics teleport / setTranslation cheat (AGENTS.md Game Principle).
    const writes: string[] = []
    const origSet = v.body.setTranslation.bind(v.body)
    v.body.setTranslation = (p, wake) => { writes.push('setTranslation'); origSet(p, wake) }

    // Lying on left side (+90 deg about +Z): steer left (-1, into ground) + forward throttle (+1).
    Object.assign(input.state, { y: 1, x: -1 })
    let uprightAt = -1
    for (let step = 0; step < 300; step++) {
      h.step(v, 1)
      if (uprightAt < 0 && upY() > 0.85) uprightAt = step
    }
    expect(writes).toEqual([])
    expect(finiteBody()).toBe(true)
    expect(uprightAt, `${entry.label} failed to roll upright via tire torque`).toBeGreaterThan(-1)

    // Release controls and verify it stays stably planted on its wheels.
    Object.assign(input.state, { y: 0, x: 0 })
    h.step(v, 90)
    expect(upY()).toBeGreaterThan(0.85)
    expect(v.wheelsGrounded).toBeGreaterThanOrEqual(2)
    expect(finiteBody()).toBe(true)
    v.dispose()
  })

  it('Omega Behemoth also rights cleanly via reverse throttle + steering away from ground (rollAssist = 0)', () => {
    params.set(omegaRollAssist.def.id, 0)
    const behemoth = FLEET.find(f => f.label === 'Omega Behemoth')!
    const { h, v, input, upY, finiteBody } = spawnFleet(behemoth, { y: 1.7 })
    v.body.setRotation(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 0, 1), Math.PI / 2), true)
    h.step(v, 120)
    // Lying on left side: steering right (+1, away from ground) dips rear tire edge; reverse (-1) pushes upright.
    Object.assign(input.state, { y: -1, x: 1 })
    let uprightAt = -1
    for (let step = 0; step < 300; step++) {
      h.step(v, 1)
      if (uprightAt < 0 && upY() > 0.85) uprightAt = step
    }
    expect(finiteBody()).toBe(true)
    expect(uprightAt).toBeGreaterThan(-1)
    v.dispose()
  })

  it('prevents upright overhanging Omega Behemoth tires from clipping into a vertical cliff wall', () => {
    const behemoth = FLEET.find(f => f.label === 'Omega Behemoth')!
    const wallX = 2.0
    const wallNormal = new THREE.Vector3(-1, 0, 0)
    const { h, v, input, finiteBody } = spawnFleet(behemoth, {
      y: 1.4,
      setup: (har) => {
        const wall = har.world.createRigidBody(RAPIER.RigidBodyDesc.fixed().setTranslation(wallX + 0.5, 2, 0))
        har.world.createCollider(
          RAPIER.ColliderDesc.cuboid(0.5, 2, 40).setCollisionGroups(groups(GROUP_TERRAIN, GROUP_ALL)),
          wall,
        )
        har.world.step()
      },
    })
    h.step(v, 80)
    // Push gently right into the vertical cliff wall.
    v.body.setLinvel({ x: 3.5, y: 0, z: 0 }, true)
    Object.assign(input.state, { y: 0.3, x: 0.5 })
    let worstWallPen = Infinity
    for (let k = 0; k < 100; k++) {
      h.step(v, 1)
      const p = v.body.translation()
      const r = v.body.rotation()
      const q = new THREE.Quaternion(r.x, r.y, r.z, r.w)
      const wheels = v.getWaterWheels()
      for (let i = 0; i < wheels.length; i++) {
        const w = wheels[i]
        const hubW = new THREE.Vector3(w.x, w.y, w.z).applyQuaternion(q).add(new THREE.Vector3(p.x, p.y, p.z))
        const outerX = hubW.x + w.width * 0.5
        worstWallPen = Math.min(worstWallPen, wallX - outerX)
      }
    }
    expect(finiteBody()).toBe(true)
    expect(worstWallPen).toBeGreaterThan(-0.08)
    expect(wallNormal.x).toBe(-1)
    v.dispose()
  })

  it.each(FLEET)('$label normal upright driving and bump traversal have zero wheel-snag explosions and zero flat-ground omni interference', (entry) => {
    const { h, v, input, upY, finiteBody } = spawnFleet(entry, {
      y: 1.5,
      setup: (har) => {
        // Gentle speed bump at z = -12 to verify high-speed traversal without snags.
        const bump = har.world.createRigidBody(RAPIER.RigidBodyDesc.fixed().setTranslation(0, 0.12, -12))
        har.world.createCollider(
          RAPIER.ColliderDesc.cuboid(6, 0.12, 0.5).setCollisionGroups(groups(GROUP_TERRAIN, GROUP_ALL)),
          bump,
        )
        har.world.step()
      },
    })
    h.step(v, 80)
    // On flat open ground while upright, omni tire contact stays completely silent.
    expect(v.omniTireContacts).toBe(0)
    Object.assign(input.state, { y: 1, x: 0 })
    for (let k = 0; k < 120; k++) {
      h.step(v, 1)
      expect(finiteBody()).toBe(true)
      const lv = v.body.linvel()
      expect(Math.hypot(lv.x, lv.y, lv.z)).toBeLessThan(80)
    }
    expect(upY()).toBeGreaterThan(0.85)
    expect(v.body.translation().z).toBeLessThan(-14)
    v.dispose()
  })
})
