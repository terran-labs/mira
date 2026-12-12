// The owner's atmosphere glow setting (sky.orbitGlow, #607, 12 December 2026): it must never change
// the sky seen from the ground, must reach its value from the air shell's top up, and must not jump.
import { describe, expect, it } from 'vitest'
import { NIGHT_GLOW_BASE, nightGlowColour, orbitGlowScale } from '../../src/world/sky/planetaryAtmo'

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

describe('night-side glow colour', () => {
  const lum = (c: number[]) => 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2]
  it('is nothing from the ground, at 0, or below a quarter of the shell', () => {
    for (const alt of [1, 50, 0.25 * H]) expect(lum(nightGlowColour(2, 170, alt, H, [0, 0, 0]))).toBe(0)
    expect(lum(nightGlowColour(0, 170, 5000, H, [0, 0, 0]))).toBe(0)
  })
  it('has the strength as its brightness at any hue, from the shell top up', () => {
    for (const hue of [0, 120, 170, 240, 359]) expect(lum(nightGlowColour(1.5, hue, 3000, H, [0, 0, 0]))).toBeCloseTo(1.5 * NIGHT_GLOW_BASE, 9)
  })
  it('changes colour with the hue', () => {
    const a = nightGlowColour(1, 170, 3000, H, [0, 0, 0]), b = nightGlowColour(1, 20, 3000, H, [0, 0, 0])
    expect(a[2] > a[0]).toBe(true)
    expect(b[0] > b[2]).toBe(true)
  })
})
