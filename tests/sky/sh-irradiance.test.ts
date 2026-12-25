/**
 * Real-time 9-band L2 spherical harmonics atmospheric GI (src/world/sky/shIrradiance.ts).
 *
 * Invariants verified:
 *  - Zenith (0, 1, 0) and nadir (0, -1, 0) match hemiColor and groundColor exactly at every hour,
 *    preserving auto-exposure, #715 night floors and #1156 dim-light calibration.
 *  - Sunset/sunrise lights sunward vertical cliffs warmer and brighter than anti-solar faces.
 *  - Night aurora curtains tilt ambient irradiance toward the magnetic pole heading.
 *  - Cloud cover damps azimuthal sky contrast; atmosphericGI = 0 restores vertical hemisphere exactly.
 *  - Valley bounce is strictly 0 at night, non-negative and finite by day.
 *  - Parameters share identical defaults on beta and production (#680).
 */
import { describe, expect, it } from 'vitest'
import { defaultForChannel, lightAtmosphericGI, lightValleyBounce } from '../../shared/params'
import { EARTH_RAYLEIGH, luminance, type RGB, type SkyParams, type Vec3 } from '../../src/world/sky/skyMath'
import { createShIrradianceState, evaluateShIrradiance, resetShIrradiance, updateShIrradiance, type ShIrradianceInputs } from '../../src/world/sky/shIrradiance'

const EARTH_SKY: SkyParams = {
  rayleighColor: EARTH_RAYLEIGH,
  rayleigh: 1.4,
  turbidity: 2.5,
  mieCoefficient: 0.005,
  mieDirectionalG: 0.8,
  nightBrightness: 1,
  atmosphere: 1,
}

function makeInputs(overrides: Partial<ShIrradianceInputs> = {}): ShIrradianceInputs {
  const sun: Vec3 = [Math.cos(0.1), Math.sin(0.1), 0]
  return {
    sun,
    skyParams: EARTH_SKY,
    hemiColor: [0.35, 0.42, 0.65],
    groundColor: [0.22, 0.18, 0.14],
    sunColor: [1.0, 0.72, 0.42],
    bounceAlbedo: [0.42, 0.28, 0.16],
    cloudCoverage: 0,
    auroraStrength: 0,
    auroraColorA: [0.15, 0.95, 0.55],
    auroraColorB: [0.45, 0.25, 0.95],
    auroraHeading: 0,
    airVis: 1,
    night: 0,
    strength: 1,
    valleyBounceStrength: 1,
    ...overrides,
  }
}

describe('L2 SH atmospheric GI (shIrradiance.ts)', () => {
  it('anchors zenith and nadir exactly to hemiColor and groundColor across day, sunset, and night', () => {
    const cases: ShIrradianceInputs[] = [
      makeInputs({ sun: [0.4, 0.9, 0.16] }),
      makeInputs({ sun: [0.995, 0.05, 0] }),
      makeInputs({ sun: [0.99, -0.15, 0], night: 1, hemiColor: [0.02, 0.03, 0.07], groundColor: [0.005, 0.006, 0.012], auroraStrength: 0.12 }),
      makeInputs({ airVis: 0, hemiColor: [0.04, 0.04, 0.04], groundColor: [0.02, 0.02, 0.02] }),
    ]
    for (const inp of cases) {
      const state = createShIrradianceState()
      updateShIrradiance(inp, state)
      const up = evaluateShIrradiance(state, inp.hemiColor, inp.groundColor, 0, 1, 0)
      const down = evaluateShIrradiance(state, inp.hemiColor, inp.groundColor, 0, -1, 0)
      for (let i = 0; i < 3; i++) {
        expect(up[i]).toBeCloseTo(inp.hemiColor[i], 5)
        expect(down[i]).toBeCloseTo(inp.groundColor[i], 5)
      }
    }
  })

  it('lights sunward cliffs warmer and brighter than anti-solar cliffs at sunset', () => {
    const inp = makeInputs({ sun: [0.996, 0.08, 0] })
    const state = updateShIrradiance(inp, createShIrradianceState())
    const sunward = evaluateShIrradiance(state, inp.hemiColor, inp.groundColor, 1, 0, 0)
    const antiSolar = evaluateShIrradiance(state, inp.hemiColor, inp.groundColor, -1, 0, 0)
    expect(luminance(sunward)).toBeGreaterThan(luminance(antiSolar) * 1.1)
    // Sunward horizon carries a warmer R/B ratio than the cool anti-solar shadow sky.
    expect(sunward[0] / Math.max(sunward[2], 1e-4)).toBeGreaterThan(antiSolar[0] / Math.max(antiSolar[2], 1e-4))
  })

  it('tilts nocturnal aurora irradiance toward the magnetic pole heading', () => {
    // Heading = 0 means pole lies toward +X.
    const inp = makeInputs({
      sun: [0, -0.5, 1],
      hemiColor: [0.02, 0.035, 0.08],
      groundColor: [0.006, 0.008, 0.015],
      sunColor: [0.04, 0.05, 0.08],
      night: 1,
      auroraStrength: 0.14,
      auroraHeading: 0,
      auroraColorA: [0.1, 1.0, 0.55],
      auroraColorB: [0.4, 0.2, 0.95],
    })
    const state = updateShIrradiance(inp, createShIrradianceState())
    const towardPole = evaluateShIrradiance(state, inp.hemiColor, inp.groundColor, 0.9, 0.435, 0)
    const awayPole = evaluateShIrradiance(state, inp.hemiColor, inp.groundColor, -0.9, 0.435, 0)
    // Pole-facing slope catches visibly more green aurora radiance than the opposite slope.
    expect(towardPole[1]).toBeGreaterThan(awayPole[1] * 1.15)
    // Valley bounce stays strictly zero at night (#1156 night-floor safety).
    expect(state.valleyBounce).toEqual([0, 0, 0])
  })

  it('softens azimuthal contrast under heavy cloud cover and disables cleanly at strength 0', () => {
    const clear = updateShIrradiance(makeInputs({ cloudCoverage: 0 }), createShIrradianceState())
    const overcast = updateShIrradiance(makeInputs({ cloudCoverage: 1 }), createShIrradianceState())
    const clearDipole = Math.hypot(clear.c[0][0], clear.c[0][1], clear.c[0][2])
    const overcastDipole = Math.hypot(overcast.c[0][0], overcast.c[0][1], overcast.c[0][2])
    expect(overcastDipole).toBeLessThan(clearDipole)

    const off = updateShIrradiance(makeInputs({ strength: 0 }), createShIrradianceState())
    expect(off.active).toBe(0)
    expect(off.bentStrength).toBe(0)
    expect(off.valleyBounce).toEqual([0, 0, 0])
    const inp = makeInputs()
    const irr = evaluateShIrradiance(off, inp.hemiColor, inp.groundColor, 0.8, 0.2, 0.56)
    const w = 0.5 * 0.2 + 0.5
    for (let i = 0; i < 3; i++) {
      expect(irr[i]).toBeCloseTo(inp.groundColor[i] + (inp.hemiColor[i] - inp.groundColor[i]) * w, 6)
    }
    resetShIrradiance(clear)
    expect(clear.active).toBe(0)
  })

  it('produces strictly finite non-negative irradiance and channel-identical defaults (#680)', () => {
    const state = updateShIrradiance(makeInputs({ sun: [NaN, 0.3, 0], auroraHeading: NaN, strength: 1 }), createShIrradianceState())
    for (const c of state.c) for (const v of c) expect(Number.isFinite(v)).toBe(true)
    const out: RGB = [0, 0, 0]
    for (const [nx, ny, nz] of [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0.577, 0.577, 0.577]]) {
      evaluateShIrradiance(state, [0.3, 0.4, 0.6], [0.2, 0.15, 0.1], nx, ny, nz, out)
      for (const v of out) { expect(Number.isFinite(v)).toBe(true); expect(v).toBeGreaterThanOrEqual(0) }
    }
    expect(defaultForChannel(lightAtmosphericGI.def, 'beta')).toBe(defaultForChannel(lightAtmosphericGI.def, 'production'))
    expect(defaultForChannel(lightValleyBounce.def, 'beta')).toBe(defaultForChannel(lightValleyBounce.def, 'production'))
  })
})
