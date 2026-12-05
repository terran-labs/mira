/**
 * The hovercraft's repulsor pads (Hovercraft.ts): what must stay true however they are tuned.
 * Handling (pitch, rocking, climbing, the cliff) is measured in tools/handling-report.ts.
 *
 * Bugs caught: a craft that sinks through the ground or a liquid; non-finite poses; brakes that
 * drive it backward; and a height hold or lift from anywhere but the pads (the owner, issue 98:
 * "not by magically floating its center point a fixed distance above whatever terrain").
 */
import { afterEach, beforeAll, describe, expect, it } from 'vitest'
import * as T from 'three/webgpu'
import { initPhysics, RAPIER, GROUP_ALL, GROUP_TERRAIN, groups } from '../../src/core/physics'
import { params } from '../../shared/params'
import { Hovercraft, hoverPadRange, hoverReverseSpeed, hoverTopSpeedParam } from '../../src/vehicles/Hovercraft'
import { harness } from './harness'

beforeAll(initPhysics)
afterEach(() => { for (const p of params.all()) params.set(p.def.id, p.def.default) })

const upOf = (v: Hovercraft) => new T.Vector3(0, 1, 0).applyQuaternion(new T.Quaternion().copy(v.body.rotation())).y
const pitchDeg = (v: Hovercraft) => Math.asin(T.MathUtils.clamp(new T.Vector3(0, 0, -1).applyQuaternion(new T.Quaternion().copy(v.body.rotation())).y, -1, 1)) * T.MathUtils.RAD2DEG
const rollDeg = (v: Hovercraft) => Math.asin(T.MathUtils.clamp(new T.Vector3(1, 0, 0).applyQuaternion(new T.Quaternion().copy(v.body.rotation())).y, -1, 1)) * T.MathUtils.RAD2DEG
const finite = (v: Hovercraft) => { const p = v.body.translation(), w = v.body.angvel(); return [p.x, p.y, p.z, w.x, w.y, w.z].every(Number.isFinite) }

describe('hovercraft repulsor pads', () => {
  it('rests upright on all four pads with its hull clear of the ground', () => {
    const h = harness(), v = new Hovercraft(h.game, h.terrain, new T.Vector3(0, 3, 0)); v.isLocal = false
    h.step(v, 300)
    expect(v.padForces.every(f => f > 0)).toBe(true)
    expect(upOf(v)).toBeGreaterThan(.99)
    const s = v.body.linvel(); expect(Math.hypot(s.x, s.y, s.z)).toBeLessThan(.1)
    // The hull's floor is above the ground: the pads carry it, not the collider.
    expect(v.body.translation().y).toBeGreaterThan(.5)
    v.dispose(); h.world.free()
  })

  it('has nothing holding it up out of the pads\' range: it falls freely', () => {
    const h = harness(), v = new Hovercraft(h.game, h.terrain, new T.Vector3(0, 100, 0)); v.isLocal = false
    h.step(v, 50)
    expect(v.padForces.every(f => f === 0)).toBe(true)
    // One second of free fall, less a little air drag.
    expect(v.body.linvel().y).toBeLessThan(-9)
    v.dispose(); h.world.free()
  })

  it('pushes harder at the pads nearer the ground', () => {
    const h = harness(), v = new Hovercraft(h.game, h.terrain, new T.Vector3(0, 3, 0)); v.isLocal = false
    // Ground rising toward the nose (forward is -Z).
    h.terrain.heightAt = (_x, z) => -z * .15
    v.body.setRotation(new T.Quaternion(), true)
    h.step(v)
    const [frontRight, frontLeft, rearRight, rearLeft] = v.padForces
    expect(frontRight).toBeGreaterThan(rearRight); expect(frontLeft).toBeGreaterThan(rearLeft)
    v.dispose(); h.world.free()
  })

  it('brakes never drive it backward', () => {
    const h = harness(), v = new Hovercraft(h.game, h.terrain, new T.Vector3(0, 3, 0)); v.isLocal = false
    h.step(v, 100); v.input.brakes = true; h.step(v, 150)
    const s = v.body.linvel(); expect(Math.hypot(s.x, s.z)).toBeLessThan(.5)
    v.dispose(); h.world.free()
  })

  it('rides over deep liquid on its pads, its hull clear of the surface', () => {
    params.set('hover.stunts', 1)
    const h = harness(9.81, false); h.terrain.heightAt = () => -30; h.terrain.liquidHeightAt = () => 5
    const v = new Hovercraft(h.game, h.terrain, new T.Vector3(0, 7, 0)); v.isLocal = false
    for (let i = 0; i < 500; i++) { h.step(v); expect(v.body.translation().y).toBeGreaterThan(5) }
    expect(finite(v)).toBe(true); expect(upOf(v)).toBeGreaterThan(.99)
    v.dispose(); h.world.free()
  })

  it('at its top speed over rolling ground it stays upright and on its pads', () => {
    // The owner, issue 98: it must hold together at its top speed, not porpoise or launch on bumps.
    params.set('hover.stunts', 1)
    const h = harness(9.81, false)
    h.terrain.heightAt = (x, z) => .6 + .35 * Math.sin(x / 1.7) * Math.sin(z / 2.3) + .25 * Math.sin(z / 1.9 + x / 3.1)
    const v = new Hovercraft(h.game, h.terrain, new T.Vector3(0, 4, 0)); v.isLocal = false
    h.step(v, 100); v.input.y = 1
    v.body.setLinvel({ x: 0, y: 0, z: -hoverTopSpeedParam.value }, true)
    for (let i = 0; i < 500; i++) {
      h.step(v)
      const p = v.body.translation()
      expect(upOf(v)).toBeGreaterThan(.7)
      expect(p.y - h.terrain.heightAt(p.x, p.z)).toBeLessThan(hoverPadRange.value)
    }
    expect(finite(v)).toBe(true)
    v.dispose(); h.world.free()
  })

  it('driven off a 30 m cliff, stays finite and never goes under the ground', () => {
    const h = harness(), edge = -40, drop = 30
    h.terrain.heightAt = (_x, z) => (z > edge ? drop : 0)
    h.world.createCollider(RAPIER.ColliderDesc.cuboid(200, drop / 2, 200).setTranslation(0, drop / 2, edge + 200).setCollisionGroups(groups(GROUP_TERRAIN, GROUP_ALL))); h.world.step()
    const v = new Hovercraft(h.game, h.terrain, new T.Vector3(0, drop + 3, edge + 60)); v.isLocal = false
    v.input.y = 1
    for (let i = 0; i < 1000; i++) {
      if (v.body.translation().z < edge) v.input.y = 0
      h.step(v)
      const p = v.body.translation()
      expect(p.y).toBeGreaterThan(h.terrain.heightAt(p.x, p.z) - .3)
    }
    expect(finite(v)).toBe(true)
    v.dispose(); h.world.free()
  })

  it('surfacing from deep water climbs cleanly without launching metres into the air', () => {
    params.set('hover.stunts', 1)
    const h = harness(9.81, false)
    h.terrain.heightAt = () => -20; h.terrain.liquidHeightAt = () => 5; h.terrain.liquidKindAt = () => 'water'
    const v = new Hovercraft(h.game, h.terrain, new T.Vector3(0, -7, 0)); v.isLocal = false
    let maxY = -Infinity
    for (let i = 0; i < 600; i++) {
      h.step(v)
      maxY = Math.max(maxY, v.body.translation().y)
    }
    expect(finite(v)).toBe(true)
    expect(upOf(v)).toBeGreaterThan(.95)
    expect(v.body.translation().y).toBeGreaterThan(5)
    expect(maxY).toBeLessThan(5 + hoverPadRange.value + 1.5)
    v.dispose(); h.world.free()
  })

  it('precision reverse tilts nose up and reaches smooth controlled reverse speed', () => {
    const h = harness(), v = new Hovercraft(h.game, h.terrain, new T.Vector3(0, 3, 0)); v.isLocal = false
    h.step(v, 180)
    v.input.y = -1; v.input.brakes = false
    let maxPitch = -Infinity, maxBack = 0
    for (let i = 0; i < 300; i++) {
      h.step(v)
      maxPitch = Math.max(maxPitch, pitchDeg(v))
      maxBack = Math.max(maxBack, v.body.linvel().z)
    }
    const backSpeed = v.body.linvel().z
    expect(maxPitch).toBeGreaterThan(8)
    expect(backSpeed).toBeGreaterThanOrEqual(6)
    expect(backSpeed).toBeLessThanOrEqual(15)
    expect(maxBack).toBeLessThan(hoverReverseSpeed.value + 2)
    expect(finite(v)).toBe(true)
    v.dispose(); h.world.free()
  })

  it('high-speed drive over bumpy crest terrain avoids forward cartwheeling while keeping pitch and roll motion', () => {
    params.set('hover.stunts', 1)
    const h = harness(9.81, false)
    h.terrain.heightAt = (x, z) => 1.8 * Math.exp(-(((z + 50) / 8) ** 2)) + .45 * Math.sin(z / 3.1) + .35 * Math.sin((x + .9) / 2.1) * Math.cos(z / 2.7)
    h.terrain.normalAt = (x, z, out) => {
      const e = .25, c = h.terrain.heightAt(x, z)
      return out.set(c - h.terrain.heightAt(x + e, z), e, c - h.terrain.heightAt(x, z + e)).normalize()
    }
    const v = new Hovercraft(h.game, h.terrain, new T.Vector3(0, 4, 0)); v.isLocal = false
    h.step(v, 120)
    v.input.y = 1
    v.body.setLinvel({ x: 0, y: 0, z: -hoverTopSpeedParam.value * .85 }, true)
    let minUp = 1, minPitch = Infinity, maxPitch = -Infinity, minRoll = Infinity, maxRoll = -Infinity
    for (let i = 0; i < 400; i++) {
      h.step(v)
      minUp = Math.min(minUp, upOf(v))
      const p = pitchDeg(v), r = rollDeg(v)
      minPitch = Math.min(minPitch, p); maxPitch = Math.max(maxPitch, p)
      minRoll = Math.min(minRoll, r); maxRoll = Math.max(maxRoll, r)
    }
    expect(minUp).toBeGreaterThan(.35)
    expect(maxPitch - minPitch).toBeGreaterThan(2)
    expect(maxRoll - minRoll).toBeGreaterThan(.5)
    expect(finite(v)).toBe(true)
    v.dispose(); h.world.free()
  })

  it('mid-air steering turns yaw cleanly', () => {
    const h = harness(), v = new Hovercraft(h.game, h.terrain, new T.Vector3(0, 80, 0)); v.isLocal = false
    v.input.x = 1
    h.step(v, 60)
    expect(v.padForces.every(f => f === 0)).toBe(true)
    expect(v.body.angvel().y).toBeLessThan(-.5)
    expect(finite(v)).toBe(true)
    v.dispose(); h.world.free()
  })

  it.each([0, 18])('held pitch flips off a cliff and recovers before touching a %i degree slope', degrees => {
    params.set('hover.stunts', 1)
    const h = harness(9.81, false), edge = 0, drop = 42, angle = degrees * T.MathUtils.DEG2RAD, slope = Math.tan(angle)
    h.terrain.heightAt = (x, z) => (z > edge ? drop : x * slope)
    h.terrain.normalAt = (x, z, out) => {
      const e = .25, c = h.terrain.heightAt(x, z)
      return out.set(c - h.terrain.heightAt(x + e, z), e, c - h.terrain.heightAt(x, z + e)).normalize()
    }
    h.world.createCollider(RAPIER.ColliderDesc.cuboid(200, drop / 2, 200).setTranslation(0, drop / 2, edge + 200).setCollisionGroups(groups(GROUP_TERRAIN, GROUP_ALL)))
    h.world.createCollider(RAPIER.ColliderDesc.cuboid(300, 1, 300)
      .setTranslation(Math.sin(angle), -Math.cos(angle), edge - 250)
      .setRotation(new T.Quaternion().setFromAxisAngle(new T.Vector3(0, 0, 1), angle))
      .setCollisionGroups(groups(GROUP_TERRAIN, GROUP_ALL)))
    h.world.step()
    const v = new Hovercraft(h.game, h.terrain, new T.Vector3(0, drop + 2.5, edge + 25)); v.isLocal = false
    h.step(v, 80)
    v.input.y = 1
    for (let i = 0; i < 300 && v.body.translation().z > edge; i++) h.step(v)
    v.input.y = 1
    v.body.setLinvel({ x: 0, y: 0, z: -22 }, true)
    const slopeNormal = new T.Vector3(-Math.sin(angle), Math.cos(angle), 0)
    const upVec = new T.Vector3()
    let minUp = 1, touchdownAlign = 0, airPitch = 0
    const right = new T.Vector3(), rotation = new T.Quaternion()
    for (let i = 0; i < 400; i++) {
      h.step(v)
      upVec.set(0, 1, 0).applyQuaternion(new T.Quaternion().copy(v.body.rotation()))
      if (!v.wheelsGrounded && v.body.translation().y - h.terrain.heightAt(v.body.translation().x, v.body.translation().z) > 12) {
        right.set(1, 0, 0).applyQuaternion(rotation.copy(v.body.rotation()))
        airPitch += right.dot(v.body.angvel()) * h.world.timestep
      }
      minUp = Math.min(minUp, upVec.y)
      if (airPitch < -Math.PI && v.wheelsGrounded > 0 && touchdownAlign === 0) touchdownAlign = upVec.dot(slopeNormal)
      if (v.wheelsGrounded >= 3 && i > 180) break
    }
    upVec.set(0, 1, 0).applyQuaternion(new T.Quaternion().copy(v.body.rotation()))
    expect(airPitch).toBeLessThan(-Math.PI)
    expect(minUp).toBeLessThan(-.95)
    expect(touchdownAlign).toBeGreaterThan(.85)
    expect(upVec.dot(slopeNormal)).toBeGreaterThan(.85)
    expect(finite(v)).toBe(true)
    v.dispose(); h.world.free()
  })
})
