// The owner's atmosphere glow setting (sky.orbitGlow, #607, 12 December 2026): it must never change
// the sky seen from the ground, must reach its value from the air shell's top up, and must not jump.
import { describe, expect, it } from 'vitest'
import { NIGHT_GLOW_BASE, PLANETSHINE_REF, airglowTint, nightGlowColour, orbitGlowScale, planetshineColour, planetshineWeight } from '../../src/world/sky/planetaryAtmo'

const H = 720

describe('orbit glow scale', () => {
  it('is exactly 1 at its default, at any height', () => {
    for (const alt of [1, 100, 720, 8000]) expect(orbitGlowScale(1, alt, H)).toBe(1)
  })

  it('is exactly 1 from the ground up to a quarter of the shell, whatever the setting', () => {
    for (const glow of [0, 0.5, 2]) for (const alt of [1, 10, 100, 0.25 * H]) expect(orbitGlowScale(glow, alt, H)).toBe(1)
  })

  it('is the setting from the shell top up', () => {
    for (const glow of [0, 0.5, 2]) for (const alt of [H, 2000, 8000]) expect(orbitGlowScale(glow, alt, H)).toBeCloseTo(glow, 9)
  })

  it('changes smoothly with height', () => {
    let last = orbitGlowScale(0.4, 0, H)
    for (let alt = 1; alt <= 2000; alt += 1) {
      const v = orbitGlowScale(0.4, alt, H)
      expect(Math.abs(v - last)).toBeLessThan(0.01)
      last = v
    }
  })
})

describe('night-side glow (#607): airglow, starlight and planetshine', () => {
  const lum = (c: number[]) => 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2]
  const earth = airglowTint([5.8e-6, 13.5e-6, 30.2e-6])
  const rusty = airglowTint([19.9e-6, 13.6e-6, 5.75e-6])

  it('takes its colour from the world\'s air: teal over an Earth-like air, warmer over a red one', () => {
    expect(earth[1]).toBeGreaterThan(earth[0])
    expect(earth[2]).toBeGreaterThan(earth[0])
    expect(rusty[0] / rusty[2]).toBeGreaterThan(earth[0] / earth[2])
    expect(lum(earth)).toBeCloseTo(1, 9)
  })

  it('is nothing from the ground, at 0, or below a quarter of the shell', () => {
    for (const alt of [1, 50, 0.25 * H]) expect(lum(nightGlowColour(2, -1, earth, alt, H, [0, 0, 0]))).toBe(0)
    expect(lum(nightGlowColour(0, -1, earth, 5000, H, [0, 0, 0]))).toBe(0)
  })

  it('has the strength as its brightness, whichever colour, from the shell top up', () => {
    for (const hue of [-1, 0, 120, 240]) expect(lum(nightGlowColour(1.5, hue, earth, 3000, H, [0, 0, 0]))).toBeCloseTo(1.5 * NIGHT_GLOW_BASE, 9)
  })

  it('is a colour, not white, on its own air (the #607 frames of 12 December read cream-white)', () => {
    for (const air of [earth, rusty]) {
      const c = nightGlowColour(1, -1, air, 3000, H, [0, 0, 0])
      expect((Math.max(...c) - Math.min(...c)) / Math.max(...c)).toBeGreaterThan(0.6)
    }
  })

  it('follows the hue override when one is set', () => {
    const red = nightGlowColour(1, 0, earth, 3000, H, [0, 0, 0])
    expect(red[0]).toBeGreaterThan(red[2])
  })

  it('at 0 leaves both of its uniforms exactly 0, so the sky shader skips its branch entirely', () => {
    // The shader adds the night glow only inside If(nightGlow + planetshine > 0); with sky.nightGlow at 0
    // (its default on both channels while #607's strength is reworked) neither the airglow nor planetshine may leave anything behind.
    const blue: [number, number, number] = [0.3, 0.5, 1]
    for (const hue of [-1, 120]) expect(nightGlowColour(0, hue, earth, 5000, H, [9, 9, 9])).toEqual([0, 0, 0])
    expect(planetshineColour(0, 3, 1, blue, 5000, H, [9, 9, 9])).toEqual([0, 0, 0])
  })

  it('weighs a neighbour by its size, lit share and brightness, and caps at 1', () => {
    const grey: [number, number, number] = [0.6, 0.6, 0.6]
    expect(planetshineWeight(0, 1, grey)).toBe(0)
    expect(planetshineWeight(0.05, 0, grey)).toBe(0)
    expect(planetshineWeight(Math.sqrt(PLANETSHINE_REF / 0.6), 1, grey)).toBeCloseTo(1, 6)
    expect(planetshineWeight(0.2, 1, grey)).toBe(1)
    expect(planetshineWeight(0.02, 0.5, grey)).toBeLessThan(planetshineWeight(0.02, 1, grey))
  })

  it('adds planetshine in the neighbour\'s colour, scaled by its share, and none from the ground', () => {
    const blue: [number, number, number] = [0.3, 0.5, 1]
    const out = planetshineColour(1, 2, 0.5, blue, 3000, H, [0, 0, 0])
    expect(lum(out)).toBeCloseTo(NIGHT_GLOW_BASE, 9)
    expect(out[2]).toBeGreaterThan(out[0])
    expect(lum(planetshineColour(1, 2, 0.5, blue, 10, H, [0, 0, 0]))).toBe(0)
    expect(lum(planetshineColour(1, 0, 0.5, blue, 3000, H, [0, 0, 0]))).toBe(0)
  })
})
