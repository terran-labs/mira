import { Vector3 } from 'three/webgpu'
import { beforeAll, expect, it } from 'vitest'
import { FIXED_DT, initPhysics } from '../../../src/core/physics'
import { Cyber } from '../../../src/vehicles/cyber/Cyber'
import { createCyberAirPilot } from '../../../src/bots/pilot/cyberAir'
import { testWorld } from './world'

beforeAll(initPhysics)

it.each(['pitch', 'roll'] as const)('uses cold gas to %s through an inversion and land upright off a ridge', axis => {
  const w = testWorld((_, z) => Math.max(0, Math.min(12, 12 + z)), 480)
  const truck = new Cyber(w.game, w.terrain, new Vector3(0, 13.5, 36))
  truck.botDriven = true
  truck.isLocal = false
  const pilot = createCyberAirPilot(truck, w.terrain, axis === 'roll' ? 1 : 0)
  let thrust = false, inverted = false, landed = false, rate = 0, up = 1, height = 0
  try {
    for (let i = 0; i < 16 / FIXED_DT; i++) {
      truck.state.invalidate()
      truck.input.y = i * FIXED_DT > 1 ? 1 : 0
      pilot.step(FIXED_DT, truck.input, true)
      truck.fixedUpdate(FIXED_DT)
      w.world.step()
      truck.postPhysics(FIXED_DT)
      const q = truck.body.rotation(), spin = truck.body.angvel()
      up = 1 - 2 * (q.x * q.x + q.z * q.z)
      height = Math.max(height, truck.body.translation().y)
      if (truck.thrusterMode === 'attitude' && !truck.wheelsGrounded) {
        thrust = true
        rate = Math.max(rate, Math.abs(axis === 'pitch' ? spin.x : spin.z))
      }
      if (up < 0) inverted = true
      if (thrust && truck.wheelsGrounded) { landed = true; break }
    }
    console.log('Rift jump', { axis, thrust, inverted, landed, up, rate, height, fuel: truck.thrusterFuel })
    expect(thrust).toBe(true)
    expect(truck.thrusterFuel).toBeLessThan(1)
    expect(rate).toBeGreaterThan(1)
    expect(inverted).toBe(true)
    expect(landed).toBe(true)
    expect(up).toBeGreaterThan(0.85)
  } finally { truck.dispose(); w.free() }
})

it('leaves a human, a tow and a truck without a gas pack alone', () => {
  const w = testWorld()
  try {
    for (const config of [0, 1, 3]) {
      const truck = new Cyber(w.game, w.terrain, new Vector3(0, 50, 0), 0, undefined, config)
      const pilot = createCyberAirPilot(truck, w.terrain, 0)
      truck.input.y = 0.75
      expect(pilot.step(0.2, truck.input, true)).toBe(false)
      truck.botDriven = true
      truck.isLocal = false
      expect(pilot.step(0.2, truck.input, config !== 0)).toBe(false)
      expect(truck.input.y).toBe(0.75)
      truck.dispose()
    }
  } finally { w.free() }
})
