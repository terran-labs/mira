/**
 * Jets need air for lift and automatic leveling. Deployed Buggy wings can
 * steer and catch a fall even when the player selects vacuum.
 */
import * as THREE from 'three/webgpu'
import { afterEach, beforeAll, describe, expect, it } from 'vitest'
import { params } from '../../shared/params'
import { FIXED_DT, initPhysics } from '../../src/core/physics'
import { worldAtmosphere } from '../../src/world/terrain/settings'
import { jetSpeed, withJet } from './jetScenarios'
import { axis, deploy, flying, resetParams } from '../vehicles/miraScenarios'

beforeAll(initPhysics)
afterEach(resetParams)
const air = (value: number) => params.set(worldAtmosphere.def.id, value)

/** Flight mode at 60 m/s, no thrust (brakes), for one second: horizontal speed lost and pitch rate under full stick. */
const coast = (pitch: number) => withJet(1500, (v, h) => {
  v.input.special = true
  h.step(v)
  v.body.setLinvel({ x: 0, y: 0, z: -60 }, true); v.body.setAngvel({ x: 0, y: 0, z: 0 }, true)
  v.input.brakes = true; v.input.y = pitch
  const vy0 = v.body.linvel().y
  h.step(v, Math.round(1 / FIXED_DT))
  const l = v.body.linvel(), w = v.body.angvel()
  return { horizontalLoss: 60 - Math.hypot(l.x, l.z), vertical: l.y - vy0, turn: Math.hypot(w.x, w.y, w.z), speed: jetSpeed(v) }
})

describe('jet', () => {
  it.each(['hover', 'handover', 'cruise'])('reduces automatic bank correction in thin air during %s', mode => {
    const correction = (density: number) => {
      air(density)
      return withJet(200, v => {
        v.input.special = mode !== 'hover'
        v.input.z = mode === 'handover' ? 1 : 0
        v.body.setRotation(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 0, 1), 0.5), true)
        if (mode === 'cruise') v.body.setLinvel({ x: 0, y: 0, z: -60 }, true)
        // Measure commanded roll torque before the solver integrates thrust.
        v.fixedUpdate(FIXED_DT)
        return -v.body.userTorque().z
      })
    }
    const earth = correction(1), thin = correction(0.32)
    expect(earth).toBeGreaterThan(0)
    expect(thin).toBeGreaterThan(0)
    expect(thin).toBeLessThan(earth)
    expect(correction(0)).toBeCloseTo(0, 5)
  })
  it('feels no lift or drag without air: one second of coasting changes only the fall', () => {
    air(0)
    const c = coast(0)
    expect(Math.abs(c.horizontalLoss)).toBeLessThan(0.05)
    expect(c.vertical).toBeCloseTo(-9.81, 0)
  })
  it('loses speed to drag with air', () => {
    air(1)
    expect(coast(0).horizontalLoss).toBeGreaterThan(1)
  })
  it('can still climb in hover and pitch in flight without air', () => {
    air(0)
    const climb = withJet(100, (v, h) => { v.input.z = 1; h.step(v, Math.round(1 / FIXED_DT)); return v.body.linvel().y })
    expect(climb).toBeGreaterThan(0)
    expect(coast(-1).turn).toBeGreaterThan(0.1)
  })
  it('gains drag, low-speed lift, and control stability in dense atmospheres without sign reversal', () => {
    air(1)
    const c1 = coast(0)
    air(1.65)
    const c165 = coast(0)
    const t165 = coast(-1)
    air(3)
    const c3 = coast(0)
    const t3 = coast(-1)
    for (const c of [c165, t165, c3, t3]) {
      expect(Number.isFinite(c.horizontalLoss)).toBe(true)
      expect(Number.isFinite(c.vertical)).toBe(true)
      expect(Number.isFinite(c.turn)).toBe(true)
      expect(Number.isFinite(c.speed)).toBe(true)
    }
    expect(c165.horizontalLoss).toBeGreaterThan(c1.horizontalLoss)
    expect(c3.horizontalLoss).toBeGreaterThan(c165.horizontalLoss)
    expect(t165.turn).toBeGreaterThan(0.1)
    expect(t3.turn).toBeGreaterThan(0.1)

    // Sub-stall 17 m/s pitched 12 deg nose up with throttle off: dense air stalls lower and holds more lift.
    const slowDrop = () => withJet(1500, (v, h) => {
      v.input.special = true
      v.input.z = 0
      h.step(v)
      const pitch = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), 12 * Math.PI / 180)
      v.body.setRotation(pitch, true)
      v.body.setLinvel({ x: 0, y: 0, z: -17 }, true)
      h.step(v, Math.round(0.5 / FIXED_DT))
      return v.body.linvel().y
    })
    air(1)
    const vy1 = slowDrop()
    air(3)
    const vy3 = slowDrop()
    expect(Number.isFinite(vy3)).toBe(true)
    expect(vy3).toBeGreaterThan(vy1)
  })
})

describe('winged buggy', () => {
  it.each([[0, 1.62], [0.32, 3.72], [1, 9.81]])('catches a fall, banks and changes course at density %s and gravity %s', async (density, gravity) => {
    air(density)
    const { bed, b } = await flying(200)
    try {
      bed.game.world.gravity = { x: 0, y: -gravity, z: 0 }
      b.body.setLinvel({ x: 0, y: -6, z: -35 }, true)
      bed.run(0.6)
      expect(b.body.linvel().y).toBeGreaterThan(-6)
      b.input.x = 1
      bed.run(0.4)
      expect(axis(b, 1, 0, 0).y).toBeLessThan(0)
      b.input.x = 0
      b.input.y = -1
      bed.run(0.6)
      expect(axis(b, 0, 0, -1).y).toBeGreaterThan(0)
      expect(b.body.linvel().x).toBeGreaterThan(0)
      expect(b.body.linvel().y).toBeGreaterThan(0)
    } finally { b.dispose(); bed.game.world.free() }
  })
  it('turns cleanly with higher drag and finite response in dense air', async () => {
    air(1)
    const d1 = await deploy(1, 1)
    air(1.65)
    const d165 = await deploy(1, 1)
    air(3)
    const d3 = await deploy(1, 1)
    expect(Number.isFinite(d165.speed) && Number.isFinite(d3.speed)).toBe(true)
    expect(d165.off).toBeLessThan(45)
    expect(d3.off).toBeLessThan(45)
    expect(d165.speed).toBeLessThan(d1.speed)
    expect(d3.speed).toBeLessThan(d165.speed)
  })
})
