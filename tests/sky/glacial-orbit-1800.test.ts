import { describe, expect, it } from 'vitest'
import {
  AURORA_TOP, campFadeFactor, contactShadowFade, hearthPulse, hearthVisibility, localFireFade,
  orbitalSea, orbitalShare, polarEmission, shoreVisibility,
} from '../../src/world/sky/glacialOrbit'
import { flightBlend } from '../../src/world/terrain/limbEase'
import {
  GLACIAL_RING_SCALE, GLACIAL_SKY_RING_INNER, GLACIAL_SKY_RING_OUTER, GLACIAL_SKY_RING_CASSINI,
  GLACIAL_SKY_RING_ENCKE, glacialRingRadius, glacialSkyRingDensity, glacialSkyRingState, sampleGlacialSkyRing,
} from '../../src/world/sky/glacialSkyRing'

describe('Glacial pullback', () => {
  const axis = glacialSkyRingState(4, 180)
  const radius = glacialRingRadius(1.72)
  const xz = radius * axis[1], y = radius * axis[2]
  const along = (height: number) => {
    const dy = y - 1 - height, d = Math.hypot(xz, dy)
    return sampleGlacialSkyRing([0, dy / d, -xz / d], [1, 0, 0], axis, height)
  }

  it('follows one sunlit ringlet through horizontal and downward rays without an altitude gate', () => {
    const inner = glacialRingRadius(GLACIAL_SKY_RING_INNER)
    const outer = glacialRingRadius(GLACIAL_SKY_RING_OUTER)
    expect(outer - inner).toBeCloseTo((GLACIAL_SKY_RING_OUTER - GLACIAL_SKY_RING_INNER) * GLACIAL_RING_SCALE)
    expect(inner).toBeGreaterThan(AURORA_TOP)
    expect(inner * axis[1]).toBeGreaterThan(1)
    expect(along(y - 1).hit).toBe(true)
    let previous = along(0).alpha
    for (let step = 0; step <= 2400; step++) {
      const hit = along(step / 100)
      if (!hit.hit || Math.abs(hit.rNorm - 1.72) > 1e-6 || Math.abs(hit.alpha - previous) > 0.01)
        throw Error('Lost or popped ring at altitude ' + step / 100)
      previous = hit.alpha
    }
    expect(sampleGlacialSkyRing([0, -1, 0], [1, 0, 0], axis, 8).hit).toBe(false)
    expect(glacialSkyRingDensity(1.72, 0, -1)).not.toBe(glacialSkyRingDensity(1.72, 0, 1))
  })

  it('leaves the pole fixed and transmits the sky through resolved gaps and both edges', () => {
    const on = glacialSkyRingState(4, 0, 1, 83)
    const off = glacialSkyRingState(4, 0, 1, 83, 0)
    expect(off.slice(0, 3)).toEqual(on.slice(0, 3))
    expect(off[3]).toBe(0)
    for (const r of [GLACIAL_SKY_RING_CASSINI, GLACIAL_SKY_RING_ENCKE]) {
      expect(glacialSkyRingDensity(r, 0.003)).toBe(0)
    }
    for (const width of [0.0001, 0.003, 0.01, 0.04]) {
      expect(glacialSkyRingDensity(GLACIAL_SKY_RING_INNER + 1e-6, width)).toBeCloseTo(0, 6)
      expect(glacialSkyRingDensity(GLACIAL_SKY_RING_OUTER - 1e-6, width)).toBeCloseTo(0, 6)
      for (let i = 0; i <= 2000; i++) {
        const density = glacialSkyRingDensity(GLACIAL_SKY_RING_INNER + i / 2000, width)
        if (!(density >= 0 && density <= 1)) throw Error('Invalid ring opacity')
      }
    }
  })

  it('preserves driveable leads and never reopens them as the flight radius changes', () => {
    for (const road of [0, 200, 800]) expect(shoreVisibility(flightBlend(road + 5, road))).toBe(1)
    let last = 1
    for (let height = 0; height <= 3200; height++) {
      const visible = shoreVisibility(flightBlend(height, 0))
      if (!(visible >= 0 && visible <= last)) throw Error('Lead reappeared at ' + height)
      if (height >= 400 && visible !== 0) throw Error('Lead rim visible during pullback at ' + height)
      last = visible
    }
  })

  it('keeps twilight smooth, open water blue and readable, and the polar glow bounded', () => {
    let last = 0
    for (let i = -100; i <= 100; i++) {
      const [r, g, b] = orbitalSea(i / 100)
      const luminance = 0.2126 * r + 0.7152 * g + 0.0722 * b
      expect(r < g && g < b && luminance > 0.01 && luminance < 0.3).toBe(true)
      if (i > -100) expect(luminance >= last && luminance - last < 0.01).toBe(true)
      last = luminance
      const light = polarEmission(i / 100, 3, 1)
      expect(light >= 0 && light < 0.15).toBe(true)
    }
    expect(polarEmission(1, 1, 1)).toBeGreaterThan(0)
    expect(orbitalShare(0, 1200)).toBe(0)
    expect(orbitalShare(900, 580, 0)).toBe(0) // on a high ridge
    expect(orbitalShare(5000, 1200)).toBe(1)
  })

  it('keeps the distant ember out of driving views and lit through both resident cutoffs', () => {
    expect(hearthVisibility(2, 300)).toBe(0)
    for (const distance of [449, 450, 451, 799, 800, 801, 16000])
      expect(hearthVisibility(distance, distance)).toBe(1)
  })

  it('replays a lively multi-frequency hearth flicker at film cadence without flickering on the ground', () => {
    for (const start of [0, 1_800_000_000]) {
      const frames = Array.from({ length: 144 }, (_, i) => hearthPulse(start + i / 24, 1))
      expect(Math.min(...frames)).toBeGreaterThan(0.55)
      expect(Math.min(...frames)).toBeLessThan(0.88)
      expect(Math.max(...frames)).toBeGreaterThan(1.18)
      const quarterSteps = Array.from({ length: 6 }, (_, i) => hearthPulse(start + i * 0.25, 1))
      expect(Math.max(...quarterSteps) - Math.min(...quarterSteps)).toBeGreaterThan(0.18)
      for (let i = frames.length - 1; i > 0; i--) {
        const time = start + i / 24
        expect(hearthPulse(time, 0)).toBe(1)
        expect(hearthPulse(time, 1)).toBe(frames[i])
        expect(Math.abs(frames[i] - frames[i - 1])).toBeLessThan(0.20)
      }
    }
  })

  it('fades camp structures, lampposts, shadows, and local fire smoothly to zero before hard culls', () => {
    for (const cutoff of [450, 800, 850]) {
      expect(campFadeFactor(0, cutoff)).toBe(1)
      expect(campFadeFactor(cutoff * 0.42, cutoff)).toBe(1)
      expect(campFadeFactor(cutoff * 0.98, cutoff)).toBe(0)
      expect(campFadeFactor(cutoff - 5, cutoff)).toBe(0)
      expect(campFadeFactor(cutoff + 5, cutoff)).toBe(0)
      let prev = 1
      for (let d = 0; d <= cutoff + 20; d += 5) {
        const f = campFadeFactor(d, cutoff)
        expect(f).toBeGreaterThanOrEqual(0)
        expect(f).toBeLessThanOrEqual(prev + 1e-12)
        expect(prev - f).toBeLessThan(0.05)
        prev = f
      }
    }

    // Contact shadows reach zero cleanly across 50 m -> 75 m before cull.
    expect(contactShadowFade(40)).toBe(1)
    expect(contactShadowFade(50)).toBe(1)
    expect(contactShadowFade(62.5)).toBeCloseTo(0.5, 4)
    expect(contactShadowFade(75)).toBe(0)
    expect(contactShadowFade(80)).toBe(0)

    // Local campfire crossfades smoothly as the orbital hearth takes over on ascent, and fades before 800 m on ground.
    expect(localFireFade(2, 10, 800)).toBe(1)
    expect(localFireFade(2, 790, 800)).toBe(0)
    let prevFire = 1
    for (let h = 0; h <= 900; h += 5) {
      const f = localFireFade(h, h, 800)
      expect(f).toBeGreaterThanOrEqual(0)
      expect(f).toBeLessThanOrEqual(prevFire + 1e-12)
      prevFire = f
    }
    expect(localFireFade(70, 70, 800)).toBe(1)
    expect(localFireFade(150, 150, 800)).toBeGreaterThan(0.3)
    expect(localFireFade(150, 150, 800)).toBeLessThan(0.8)
    expect(localFireFade(260, 260, 800)).toBe(0)
    expect(localFireFade(795, 795, 800)).toBe(0)
    expect(localFireFade(805, 805, 800)).toBe(0)
  })
})
