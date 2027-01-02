/**
 * Brake and steer spins on ice (#2059). If this fails, a player who holds the brake and steers on
 * ice or snow swings part way round and sticks there, or a straight stop on ice slews sideways.
 *
 * Figures come from the registry: what must stay true is a full turn, a straight stop and a spin that
 * ends when it is let go. How fast each vehicle goes round is in the handling report.
 */
import { afterEach, beforeAll, describe, expect, it } from 'vitest'
import { initPhysics } from '../../src/core/physics'
import { params, surfaceIceGrip, surfaceSeaIceGrip, vehicleSpin, vehicleSpinMinSpeed, vehicleSpinRate } from '../../shared/params'
import { wetGrip } from '../../src/vehicles/surfaceGrip'
import { BrakeSpinState, spinSurface, type SpinTyreOut } from '../../src/vehicles/chassis/BrakeSpin'
import { SPIN_BUILDS, brakeSpin } from './brakeSpinScenarios'

beforeAll(initPhysics)
afterEach(() => { for (const p of params.all()) params.set(p.def.id, p.def.default) })

const SPEED = 20

describe.each(SPIN_BUILDS.map(b => [b.name, b] as const))('%s', (_name, b) => {
  it.each([['off the throttle', 0, 1], ['on the throttle', 1, 1], ['to the left', 0, -1]] as const)('turns full circles on the frozen sea, %s', async (_how, throttle, steer) => {
    const r = await brakeSpin(b, { surface: 'seaIce', speed: SPEED, steer, throttle })
    expect(r.finite).toBe(true)
    expect(r.turned).toBeGreaterThanOrEqual(360)
    expect(r.minUp).toBeGreaterThan(0.85)
    // The brake pedal never drives it forward, though motors help it turn.
    if (!throttle) expect(r.topSpeed).toBeLessThan(SPEED * 1.05)
    // Let go, it settles: well under the turn rate a held spin runs at.
    expect(r.releasedRate).toBeLessThan(vehicleSpinRate.value / 2)
  })

  // 28 m/s is over the Jet's stall speed, where its wings can tip it.
  it.each([['on Glacial snow', 'ice', SPEED], ['on the frozen sea at 28 m/s', 'seaIce', 28]] as const)('turns a full circle %s, off the throttle', async (_where, surface, speed) => {
    const r = await brakeSpin(b, { surface, speed, steer: 1 })
    expect(r.finite).toBe(true)
    expect(r.turned).toBeGreaterThanOrEqual(360)
    expect(r.minUp).toBeGreaterThan(0.85)
  })

  it('brakes straight to a stop on the frozen sea, on snow and on dry ground', async () => {
    for (const surface of ['seaIce', 'ice', 'dry'] as const) {
      const r = await brakeSpin(b, { surface, speed: SPEED, steer: 0, until: 0.5, hold: 20 })
      expect(r.finite).toBe(true)
      expect(r.turned).toBeLessThan(5)
      expect(r.endSpeed).toBeLessThan(1)
    }
  })
})

describe('the spin model', () => {
  it('is whole on sea ice and land ice, and absent on wet and dry ground', () => {
    expect(spinSurface(surfaceSeaIceGrip.value)).toBe(1)
    expect(spinSurface(surfaceIceGrip.value)).toBe(1)
    expect(spinSurface(wetGrip.value)).toBe(0)
    expect(spinSurface(1)).toBe(0)
    expect(spinSurface(NaN)).toBe(0)
  })

  const ready = (asked: boolean, steer: number, speed: number, grip: number) => {
    const s = new BrakeSpinState()
    for (let i = 0; i < 60; i++) { s.feel(grip); s.step(asked, steer, speed, 0, 1 / 60) }
    return s
  }
  it('takes over only for a braking driver who steers, above walking pace, on slippery ground', () => {
    const ice = surfaceSeaIceGrip.value
    expect(ready(true, 1, SPEED, ice).weight).toBeCloseTo(vehicleSpin.value)
    expect(ready(false, 1, SPEED, ice).weight).toBe(0)
    expect(ready(true, 0, SPEED, ice).weight).toBe(0)
    expect(ready(true, 1, vehicleSpinMinSpeed.value, ice).weight).toBe(0)
    expect(ready(true, 1, SPEED, 1).weight).toBe(0)
  })

  it('never asks a tyre for more than its grip, and a wheel without a motor never adds speed', () => {
    const s = ready(true, 1, SPEED, surfaceSeaIceGrip.value), out: SpinTyreOut = { side: 0, along: 0, drive: 0 }
    for (let n = 0; n < 2000; n++) {
      const r = (k: number) => (Math.sin(n * 12.9898 + k * 78.233) * 43758.5453) % 1
      const vs = r(1) * 30, va = r(2) * 30, yaw = r(3), cap = Math.abs(r(4)) * 200
      out.side = out.along = out.drive = 0
      s.tyre(out, r(5) * 2, r(6) * 3, Math.cos(yaw), Math.sin(yaw), vs, va, 20, 1 / 60, 0, cap, n % 2 === 0)
      expect(Math.hypot(out.side, out.along)).toBeLessThanOrEqual(cap + 1e-6)
      if (n % 2) expect(out.side * vs + out.along * va).toBeLessThanOrEqual(1e-6)
    }
  })
})
