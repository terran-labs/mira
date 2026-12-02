/**
 * Flight follows the planet's air (world.atmosphere). Bugs caught: a jet or a winged buggy
 * gliding and braking on the airless Moon; a Moon jet that can no longer climb or steer.
 */
import * as THREE from 'three/webgpu'
import { afterEach, beforeAll, describe, expect, it } from 'vitest'
import { params } from '../../shared/params'
import { FIXED_DT, initPhysics } from '../../src/core/physics'
import { worldAtmosphere } from '../../src/world/terrain/settings'
import { jetSpeed, withJet } from './jetScenarios'
import { deploy, resetParams } from '../vehicles/miraScenarios'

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
  it('keeps its sideways motion without air, and is turned toward its nose with air', async () => {
    air(0)
    expect((await deploy(1, 1)).off).toBeGreaterThan(80)
    air(1)
    expect((await deploy(1, 1)).off).toBeLessThan(45)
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
