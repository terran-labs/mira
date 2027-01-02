import { afterEach, expect, it } from 'vitest'
import { params } from '../../shared/params'
import { presetFor, type QualityLevel } from '../../src/core/quality'
import { ColdGas, Valve } from '../../src/vehicles/cyber/coldGas'
import { cyberVapor } from '../../src/vehicles/cyber/params'
import { CyberSkin } from '../../src/vehicles/cyber/CyberSkin'
import { CYBER_WHEELS } from '../../src/vehicles/cyber/Cyber'
import { CYBER_SHAPE } from '../../src/vehicles/cyber/shape'
import { trackedAcrossWater, waterSortOf } from '../../src/world/water/acrossSurface'
import { submergedThrusters } from '../../src/vehicles/thrusterOutlets'

const fire = { boost: 1, belly: 1, yaw: 1, retro: 1, roll: 0, pitch: 0 }
const id = cyberVapor.def.id
afterEach(() => { params.set(id, cyberVapor.def.default) })

it('extends and retracts continuously, holds full pressure and recovers from invalid input', () => {
  for (const hz of [30, 60, 144]) {
    const v = new Valve()
    for (const goal of [1, 0, 1, 0]) {
      let between = false
      for (let i = 0; i < hz; i++) {
        const before = v.pressure
        v.step(goal, 1 / hz)
        expect(v.pressure).toBeGreaterThanOrEqual(Math.min(goal, before))
        expect(v.pressure).toBeLessThanOrEqual(Math.max(goal, before))
        if (v.pressure > 0 && v.pressure < 1) between = true
      }
      expect(between).toBe(true)
      expect(v.pressure).toBe(goal)
    }
    v.step(NaN, NaN)
    expect(v.pressure).toBe(0)
    v.step(1, 1 / hz)
    expect(v.pressure).toBeGreaterThan(0)
  }
})

it('keeps condensation off the cheapest presets and scales within one fixed pool', () => {
  for (const profile of ['desktop', 'mobile'] as const) {
    const limits = [0,1,2,3,4,5].map(l => Number(presetFor(l as QualityLevel, profile)[id]))
    expect(limits.slice(0, 2)).toEqual([0, 0])
    expect(limits[3]).toBeGreaterThan(0)
    expect(limits[5]).toBeLessThanOrEqual(cyberVapor.def.max!)
    expect(limits).toEqual([...limits].sort((a, b) => a - b))
  }
})

it('recycles the same wisps and GPU buffers through bursts, live quality drops and shutdown', () => {
  const skin = new CyberSkin(CYBER_WHEELS, CYBER_SHAPE, 0)
  const gas = (skin as unknown as { gas: ColdGas }).gas
  const pool = new Set(gas.pool)
  const vectors = new Set(gas.pool.flatMap(p => [p.position, p.velocity]))
  const g = gas.mesh.geometry, balls = g.getAttribute('gasBall'), state = g.getAttribute('gasState')
  expect(waterSortOf(gas.mesh)).toBe('tracked')
  let peak = 0
  for (let i = 0; i < 720; i++) {
    if (i % 120 === 0) params.set(id, i % 240 ? 8 : cyberVapor.def.max!)
    skin.object.position.z -= .4
    skin.setThrusters(i % 90 < 60 ? fire : null, 1 / 60)
    peak = Math.max(peak, gas.count)
    expect(gas.count).toBeLessThanOrEqual(cyberVapor.value)
    expect(g.instanceCount).toBeLessThanOrEqual(balls.count)
    expect(g.getAttribute('gasBall')).toBe(balls)
    expect(g.getAttribute('gasState')).toBe(state)
  }
  expect(peak).toBeGreaterThan(0)
  expect(new Set(gas.pool).size).toBe(pool.size)
  for (const p of gas.pool) {
    expect(pool.has(p) && vectors.has(p.position) && vectors.has(p.velocity)).toBe(true)
  }
  expect(balls.array).toBe(state.array)
  expect(balls.array.every(Number.isFinite)).toBe(true)
  params.set(id, 0)
  skin.setThrusters(fire, 1 / 60)
  expect(gas.count).toBe(0)
  expect(gas.mesh.visible).toBe(true)
  skin.setThrusters(null, 0)
  expect(gas.mesh.visible).toBe(false)
  skin.dispose()
  expect(trackedAcrossWater().has(gas.mesh)).toBe(false)
  expect(gas.mesh.parent).toBeNull()
})

it('passes submerged outlets to the water bubble system and releases them on disposal', () => {
  const skin = new CyberSkin(CYBER_WHEELS, CYBER_SHAPE, 0)
  const before = new Set(submergedThrusters)
  for (let i = 0; i < 60; i++) {
    skin.setThrusters(fire, 1 / 60, { liquidKindAt: () => 'water', liquidHeightAt: () => 10 })
  }
  expect(submergedThrusters.size).toBeGreaterThan(before.size)
  expect(skin.coveredExtraMeshes[0].visible).toBe(true)
  skin.dispose()
  expect(submergedThrusters).toEqual(before)
})
