import { expect, it } from 'vitest'
import { cascadeFar, cascadeNormalBias, casterHeight, fadeEnd, fadeStart, lowSunShadow, shadowFloor, sunShadowFade } from '../../src/world/lowSunShadow'

const radians = Math.PI / 180

it('keeps the shadow floor confined to the beta preview', () => {
  expect(lowSunShadow.def.default).toBe(false)
  expect(lowSunShadow.def.betaDefault).toBe(true)
  for (let pitch = 0; pitch <= 90; pitch++) {
    const height = Math.sin(pitch * radians), horizontal = Math.cos(pitch * radians)
    const caster = casterHeight(height, horizontal, shadowFloor.value)
    expect(Math.atan2(caster, horizontal) / radians).toBeCloseTo(Math.max(pitch, shadowFloor.value))
  }
})

it('fades continuously from dark to fully lit across the registered interval', () => {
  let last = 0
  for (let i = 0; i <= 100; i++) {
    const pitch = fadeStart.value + (fadeEnd.value - fadeStart.value) * i / 100
    const fade = sunShadowFade(Math.sin(pitch * radians))
    expect(fade).toBeGreaterThanOrEqual(last)
    expect(fade - last).toBeLessThan(0.02)
    last = fade
  }
  expect(sunShadowFade(0)).toBe(0)
  expect(last).toBeCloseTo(1)
})

it('retains the receiving frustum and upstream caster margin at grazing angles', () => {
  for (let i = 0; i <= 90; i++) {
    const grazing = Math.cos(i * radians)
    const far = cascadeFar(3000, 500, 600, grazing)
    const bias = cascadeNormalBias(0.25, grazing)
    expect(Number.isFinite(bias)).toBe(true)
    expect(bias).toBeGreaterThanOrEqual(cascadeNormalBias(0.25, 0))
    expect(bias).toBeGreaterThan(0)
    expect(far).toBeGreaterThanOrEqual(1100)
    expect(far).toBeLessThanOrEqual(3000)
  }
})
