import { afterEach, beforeAll, expect, it } from 'vitest'
import { Quaternion, Vector3 } from 'three/webgpu'
import { FIXED_DT, GROUP_ALL, GROUP_TERRAIN, RAPIER, groups, initPhysics } from '../../src/core/physics'
import { Cyber } from '../../src/vehicles/cyber/Cyber'
import {
  CYBER_CONFIG, cyberLandingReserve, cyberLandingSpeed, cyberLandingWindow, cyberThrusterBurn,
} from '../../src/vehicles/cyber/params'
import { harness } from './harness'

beforeAll(initPhysics)
const reserve = cyberLandingReserve.value
afterEach(() => { cyberLandingReserve.value = reserve })

function flight(height: number, config = 0, hill = 0) {
  const h = harness(9.81, !hill)
  if (hill) {
    // A flat approach followed by a rising catch at z = -5.
    const q = new Quaternion().setFromAxisAngle(new Vector3(1, 0, 0), hill)
    const centre = new Vector3(0, -1, -50).applyQuaternion(q)
    h.world.createCollider(RAPIER.ColliderDesc.cuboid(100, 1, 50).setRotation(q)
      .setTranslation(0, centre.y, centre.z - 5).setCollisionGroups(groups(GROUP_TERRAIN, GROUP_ALL)))
    h.world.createCollider(RAPIER.ColliderDesc.cuboid(100, 1, 50).setTranslation(0, -1, 45)
      .setCollisionGroups(groups(GROUP_TERRAIN, GROUP_ALL)))
    h.terrain.heightAt = (_, z) => Math.max(0, -5 - z) * Math.tan(hill)
    h.terrain.normalAt = (_, z, out) => z < -5 ? out.set(0, Math.cos(hill), Math.sin(hill)) : out.set(0, 1, 0)
    h.world.step()
  }
  const v = new Cyber(h.game, h.terrain, new Vector3(0, height, 0), 0, undefined, config)
  v.isLocal = false
  const up = () => {
    const q = v.body.rotation()
    return new Vector3(0, 1, 0).applyQuaternion(new Quaternion(q.x, q.y, q.z, q.w))
  }
  const step = () => {
    const before = v.body.translation(), speed = v.body.linvel()
    h.step(v)
    const distance = new Vector3().copy(v.body.translation()).distanceTo(before)
    // Includes movement of the origin about the offset centre of mass.
    expect(distance).toBeLessThan(FIXED_DT * (Math.hypot(speed.x, speed.y, speed.z) + 5))
    return v.object.userData.thrusterJets
  }
  return { h, v, up, step }
}

it('lets the driver complete a backflip and keeps the stick in charge through the catch window', () => {
  const { h, v, up, step } = flight(70)
  h.step(v, 25)
  v.input.y = -1
  let inverted = false, completed = false, near = false
  for (let t = 0; t < 5 && !v.wheelsGrounded; t += FIXED_DT) {
    const jets = step()
    inverted ||= up().y < -0.9
    completed ||= inverted && up().y > 0.9
    const gap = v.body.translation().y
    if (gap > 3 && gap < -v.body.linvel().y * cyberLandingWindow.value / 2) {
      near = true
      expect(jets?.pitch).toBeGreaterThan(0)
      expect(jets.belly).toBe(0)
    }
    if (gap < 3) break
  }
  expect(inverted && completed && near).toBe(true)
})

it('looks ahead from flat ground and lands with four wheels parallel to the 20 degree catch', () => {
  const hill = Math.PI / 9
  const { v, step, up } = flight(21, 0, hill)
  v.body.setLinvel({ x: 0, y: -8, z: -10 }, true)
  v.body.setRotation(new Quaternion().setFromAxisAngle(new Vector3(0, 0, 1), 0.38), true)
  v.input.x = 1
  step()
  v.input.x = 0
  let ahead = false, bank = false
  for (let t = 0; t < 3 && !v.wheelsGrounded; t += FIXED_DT) {
    const jets = step()
    ahead ||= v.body.translation().z > -5 && jets?.pitch > 0
    bank ||= jets?.roll < 0
  }
  expect(ahead && bank).toBe(true)
  expect(v.wheelsGrounded).toBeGreaterThan(0)
  const n = new Vector3(0, Math.cos(hill), Math.sin(hill))
  // The mismatch over the wheelbase must fit within suspension travel.
  expect(up().angleTo(n) * 2 * v.hubZ).toBeLessThan(v.build.travel)
  for (let i = 0; i < 5 && v.wheelsGrounded < 4; i++) step()
  expect(v.wheelsGrounded).toBe(4)
})

it('cannot save an inverted flip released a fraction of a second before impact', () => {
  const { v, step, up } = flight(5)
  v.body.setLinvel({ x: 0, y: -24, z: 0 }, true)
  v.body.setAngvel({ x: 3, y: 0, z: 0 }, true)
  v.body.setRotation(new Quaternion(1, 0, 0, 0), true)
  v.input.y = -1
  step()
  v.input.y = 0
  for (let t = 0; t < 0.15; t += FIXED_DT) step()
  expect(up().y).toBeLessThan(0)
  expect(v.wheelsGrounded).toBe(0)
})

function drop(config: number) {
  const { v, step, up } = flight(55, config)
  v.body.setLinvel({ x: 0, y: -1.5 * cyberLandingSpeed.value, z: 0 }, true)
  let burn = 0, first = Infinity
  for (let t = 0; t < 6 && !v.wheelsGrounded; t += FIXED_DT) {
    const jets = step()
    if (jets?.belly) {
      first = Math.min(first, t)
      burn += jets.belly * FIXED_DT
      expect(jets.pitch || jets.roll).toBe(0)
    }
    if (config !== CYBER_CONFIG.standard) expect(v.thrusterActive).toBe(0)
  }
  expect(v.wheelsGrounded).toBeGreaterThan(0)
  const impact = v.landingImpact
  let rebound = 0
  for (let i = 0; i < 40; i++) {
    step()
    rebound = Math.max(rebound, v.body.linvel().y)
    expect(up().y).toBeGreaterThan(0)
  }
  expect(rebound).toBeLessThan(impact)
  return { impact, burn, first }
}

it('spends a finite belly reserve late and cuts touchdown speed without reversing the descent', () => {
  const assisted = drop(CYBER_CONFIG.standard)
  expect(assisted.first).toBeGreaterThan(0)
  expect(assisted.burn).toBeGreaterThan(0)
  expect(assisted.burn).toBeLessThanOrEqual(reserve * cyberThrusterBurn.value + 1e-6)
  cyberLandingReserve.value = 0
  const coast = drop(CYBER_CONFIG.standard)
  expect(coast.burn).toBe(0)
  expect(assisted.impact).toBeLessThan(coast.impact)
})

it('never fires landing jets on Leviathan', () => {
  expect(drop(CYBER_CONFIG.leviathan).burn).toBe(0)
})

it.each(['lava', 'water'] as const)('stays quiet above %s', kind => {
  const { h, v, step } = flight(12)
  h.terrain.liquidKindAt = () => kind
  h.terrain.liquidHeightAt = () => 2
  v.body.setAngvel({ x: 1, y: 0, z: 1 }, true)
  v.body.setLinvel({ x: 0, y: -20, z: 0 }, true)
  for (let i = 0; i < 15; i++) {
    step()
    expect(v.thrusterActive).toBe(0)
  }
})
