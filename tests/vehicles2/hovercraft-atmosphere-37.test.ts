/**
 * Hovercraft per-planet atmospheric density invariants (#37).
 *
 * What must stay true:
 *  - Grounded maglev cushion drive keeps its exact behavior on the Moon (`world.atmosphere = 0`):
 *    hovers, accelerates, steers, and stays upright with zero regression.
 *  - Airborne aerodynamic drag and `hover.finArm` weathervane restoring torque scale smoothly and
 *    monotonically across Moon (0), Mars/Ares (0.32), Earth (1.0), Mire (1.65), and MAX_ATMOSPHERE (3.0)
 *    with strictly finite values and zero instability.
 */
import { afterEach, beforeAll, describe, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import { initPhysics } from '../../src/core/physics'
import { Input } from '../../src/core/Input'
import { params } from '../../shared/params'
import {
  Hovercraft,
  hoverAirDragScale,
  hoverFinTorqueScale,
  hoverTopSpeedParam,
} from '../../src/vehicles/Hovercraft'
import { worldAtmosphere } from '../../src/world/terrain/settings'
import { MAX_ATMOSPHERE } from '../../src/world/weather/params'
import { harness } from './harness'

beforeAll(initPhysics)
afterEach(() => {
  for (const p of params.all()) params.set(p.def.id, p.def.default)
})

const MOON_G = 1.62
const EARTH_G = 9.81

function finiteCraft(v: Hovercraft): boolean {
  const p = v.body.translation(), l = v.body.linvel(), w = v.body.angvel(), r = v.body.rotation()
  return [p.x, p.y, p.z, l.x, l.y, l.z, w.x, w.y, w.z, r.x, r.y, r.z, r.w].every(Number.isFinite)
}

function makeCraft(gravity: number, air: number, y = 2) {
  params.set(worldAtmosphere.def.id, air)
  const h = harness(gravity)
  const input = new Input(new EventTarget() as unknown as Window)
  const game = h.game as unknown as { input: Input; time: number }
  game.input = input
  game.time = 0
  const v = new Hovercraft(h.game, h.terrain, new THREE.Vector3(0, y, 0), 0)
  v.isLocal = true
  const up = () => { const r = v.body.rotation(); return 1 - 2 * (r.x * r.x + r.z * r.z) }
  const speed = () => { const l = v.body.linvel(); return Math.hypot(l.x, l.z) }
  const heading = () => {
    const q = v.body.rotation()
    return Math.atan2(2 * (q.w * q.y + q.x * q.z), 1 - 2 * (q.y * q.y + q.x * q.x))
  }
  return { h, v, input, up, speed, heading }
}

function glideSample(air: number, sidewaysVel = 0) {
  // High altitude launch so the craft stays fully airborne (airBlend -> 1) throughout the sample.
  const t = makeCraft(EARTH_G, air, 160)
  t.v.body.setLinvel({ x: sidewaysVel, y: 0, z: -60 }, true)
  let lowestUp = 1
  let maxYawRate = 0
  for (let k = 0; k < 150; k++) {
    t.h.step(t.v, 1)
    expect(finiteCraft(t.v)).toBe(true)
    lowestUp = Math.min(lowestUp, t.up())
    maxYawRate = Math.max(maxYawRate, Math.abs(t.v.body.angvel().y))
  }
  const endSpeed = t.speed()
  const endHeading = t.heading()
  const airBlend = t.v.airTransitionBlend
  t.v.dispose()
  t.h.world.free()
  return { endSpeed, endHeading, lowestUp, maxYawRate, airBlend }
}

describe('Hovercraft per-planet atmospheric density (#37)', () => {
  it('scales airborne drag and fin torque monotonically from vacuum to MAX_ATMOSPHERE while keeping grounded drag at 1', () => {
    const samples = [0, 0.32, 1.0, 1.65, MAX_ATMOSPHERE]
    const finScales = samples.map(a => hoverFinTorqueScale(a))
    const airScales = samples.map(a => hoverAirDragScale(a, 1))
    const groundScales = samples.map(a => hoverAirDragScale(a, 0))

    expect(finScales[0]).toBe(0)
    expect(finScales[2]).toBe(1)
    expect(airScales[2]).toBe(1)
    expect(airScales[0]).toBeGreaterThan(0)
    expect(airScales[0]).toBeLessThan(airScales[1])
    for (const g of groundScales) expect(g).toBe(1)

    for (let i = 1; i < samples.length; i++) {
      expect(finScales[i]).toBeGreaterThan(finScales[i - 1])
      expect(airScales[i]).toBeGreaterThan(airScales[i - 1])
    }

    // Extreme or non-finite inputs clamp cleanly without NaN or runaway scaling.
    expect(hoverFinTorqueScale(99)).toBe(hoverFinTorqueScale(MAX_ATMOSPHERE))
    expect(hoverAirDragScale(99, 1)).toBe(hoverAirDragScale(MAX_ATMOSPHERE, 1))
    expect(hoverFinTorqueScale(-5)).toBe(0)
    expect(hoverAirDragScale(NaN, NaN)).toBe(1)
    expect(hoverFinTorqueScale(NaN)).toBe(1)
  })

  it('on the Moon (atmosphere 0) hovers, accelerates, turns, and stays upright with zero regression', () => {
    const t = makeCraft(MOON_G, 0, 2)
    t.h.step(t.v, 180)
    expect(finiteCraft(t.v)).toBe(true)
    expect(t.up()).toBeGreaterThan(0.95)
    expect(t.v.body.translation().y).toBeGreaterThan(0.2)

    // Accelerate cleanly under full throttle without flipping or exceeding top speed cap.
    Object.assign(t.input.state, { y: 1, x: 0 })
    let fastest = 0
    let lowestUp = 1
    for (let k = 0; k < 20 * 60; k++) {
      t.h.step(t.v, 1)
      expect(finiteCraft(t.v)).toBe(true)
      fastest = Math.max(fastest, t.speed())
      lowestUp = Math.min(lowestUp, t.up())
    }
    expect(fastest).toBeGreaterThan(25)
    expect(fastest).toBeLessThan(hoverTopSpeedParam.value * 1.1)
    expect(lowestUp).toBeGreaterThan(0.8)

    // Turns cleanly on the Moon under steering input.
    const h0 = t.heading()
    Object.assign(t.input.state, { y: 0.6, x: 1 })
    for (let k = 0; k < 120; k++) {
      t.h.step(t.v, 1)
      expect(finiteCraft(t.v)).toBe(true)
    }
    expect(Math.abs(t.heading() - h0)).toBeGreaterThan(0.3)
    expect(t.up()).toBeGreaterThan(0.5)
    t.v.dispose()
    t.h.world.free()
  })

  it('produces monotonic airborne drag deceleration across Mars (0.32), Earth (1.0), Mire (1.65), and dense (3.0)', () => {
    const mars = glideSample(0.32)
    const earth = glideSample(1.0)
    const mire = glideSample(1.65)
    const dense = glideSample(MAX_ATMOSPHERE)

    expect(mars.airBlend).toBeGreaterThan(0.9)
    expect(earth.airBlend).toBeGreaterThan(0.9)
    expect(mire.airBlend).toBeGreaterThan(0.9)
    expect(dense.airBlend).toBeGreaterThan(0.9)

    // Thinner air loses less speed in an airborne glide; denser air slows more smoothly.
    expect(mars.endSpeed).toBeGreaterThan(earth.endSpeed)
    expect(earth.endSpeed).toBeGreaterThan(mire.endSpeed)
    expect(mire.endSpeed).toBeGreaterThan(dense.endSpeed)
    expect(dense.endSpeed).toBeGreaterThan(10)
    expect(dense.lowestUp).toBeGreaterThan(0.8)
  })

  it('scales tail-fin weathervane alignment smoothly from vacuum (0) through Mars, Earth, Mire, and dense (3.0)', () => {
    // Launch with lateral airflow slip so the rear fin arm weathervanes the nose into the velocity vector.
    const moon = glideSample(0, 22)
    const mars = glideSample(0.32, 22)
    const earth = glideSample(1.0, 22)
    const mire = glideSample(1.65, 22)
    const dense = glideSample(MAX_ATMOSPHERE, 22)

    expect(Math.abs(moon.endHeading)).toBeLessThan(0.01)
    expect(Math.abs(mars.endHeading)).toBeGreaterThan(Math.abs(moon.endHeading))
    expect(Math.abs(earth.endHeading)).toBeGreaterThan(Math.abs(mars.endHeading))
    expect(Math.abs(mire.endHeading)).toBeGreaterThan(Math.abs(earth.endHeading))
    expect(Math.abs(dense.endHeading)).toBeGreaterThan(Math.abs(mire.endHeading))
    // Stable even at MAX_ATMOSPHERE = 3.0 (no wild spin or tumble).
    expect(dense.lowestUp).toBeGreaterThan(0.75)
    expect(dense.maxYawRate).toBeLessThan(3.0)
  })
})
