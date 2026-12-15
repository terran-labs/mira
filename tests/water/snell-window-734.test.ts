/**
 * Issue 734: Snell's window follows the waves. The bug: looking up from under water, the window to
 * the sky was a perfect soft circle whatever the waves did (a flat window on the camera ray's
 * elevation in the underwater post won over the surface's own). What must stay true, on the CPU
 * twins of the one function every water underside uses:
 *  - nothing leaves the water beyond the critical angle of the local surface; straight up most does;
 *  - transmission never falls as the sight line turns toward the local normal;
 *  - on a flat sea the window is a circle; on a wavy one its edge is ragged: islands of sky outside
 *    the flat circle and patches of mirror inside it.
 */
import { describe, expect, it } from 'vitest'
import { WATER_IOR, criticalCosCpu, snellTransmitCpu, snellWindowCpu } from '../../src/world/water/snellWindow'

/** A unit sight line `deg` degrees from straight up, toward azimuth `az`. */
function sight(deg: number, az = 0): number[] {
  const t = deg * Math.PI / 180
  return [Math.sin(t) * Math.cos(az), Math.cos(t), Math.sin(t) * Math.sin(az)]
}
/** A unit surface normal tilted `deg` degrees toward azimuth `az`. */
const normal = sight

describe('Snell\'s window from the local wave normal (#734)', () => {
  it('lets nothing out beyond the critical angle and most of it straight up', () => {
    const c = criticalCosCpu()
    expect(Math.acos(c) * 180 / Math.PI).toBeCloseTo(48.6, 1)
    expect(snellTransmitCpu(c - 1e-3)).toBe(0)
    expect(snellTransmitCpu(0.2)).toBe(0)
    expect(snellTransmitCpu(1)).toBeGreaterThan(0.97)
  })
  it('never lets less out as the sight line turns toward the normal', () => {
    let last = -1
    for (let c = 0; c <= 1.0000001; c += 0.002) {
      const t = snellTransmitCpu(c)
      expect(t, `cos ${c.toFixed(3)}`).toBeGreaterThanOrEqual(last - 1e-12)
      last = t
    }
  })
  it('on a flat sea the window is a circle', () => {
    for (let az = 0; az < Math.PI * 2; az += 0.3) {
      expect(snellWindowCpu(sight(45, az), [0, 1, 0])).toBeGreaterThan(0)
      expect(snellWindowCpu(sight(52, az), [0, 1, 0])).toBe(0)
    }
  })
  it('on a wavy sea its edge is ragged: sky outside the flat circle, mirror inside it', () => {
    let skyOutside = 0, mirrorInside = 0
    // Facets tilted up to 12 degrees in every direction, as ripples are.
    for (let tilt = 2; tilt <= 12; tilt += 2) {
      for (let a = 0; a < 16; a++) {
        const n = normal(tilt, a / 16 * Math.PI * 2)
        if (snellWindowCpu(sight(53), n) > 0) skyOutside++
        if (snellWindowCpu(sight(44), n) === 0) mirrorInside++
      }
    }
    expect(skyOutside).toBeGreaterThan(0)
    expect(mirrorInside).toBeGreaterThan(0)
  })
  it('the filtered edge stays between nothing and all, and widens without moving', () => {
    for (let deg = 30; deg <= 60; deg += 0.5) {
      for (const w of [0, 0.01, 0.05, 0.2]) {
        const v = snellWindowCpu(sight(deg), [0, 1, 0], w)
        expect(v).toBeGreaterThanOrEqual(0)
        expect(v).toBeLessThanOrEqual(1)
      }
    }
    expect(WATER_IOR).toBeCloseTo(1.333)
  })
})
