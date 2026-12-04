/**
 * The quiet aurora treatments (sky.auroraStyle 1 to 3). What must stay true: the default sky
 * is the one players already have; an aurora is an event of some nights, the same for
 * everyone in a world; and a device that cannot afford it draws none.
 */
import { describe, expect, it } from 'vitest'
import { AlienSkyMesh } from '../../src/world/sky/AlienSkyMesh'
import { AURORA_STYLE_STRENGTH, AURORA_LOOKS, AURORA_MIN_LEVEL, auroraPoleHeading, turnToward, auroraSeed, auroraStyleFor, auroraTonight, auroraWeatherFade, nightNumber, skyAuroraStyle } from '../../src/world/sky/aurora'

describe('aurora treatments', () => {
  it('leaves the sky as it was by default, on every world and at every level', () => {
    expect(skyAuroraStyle.def.default).toBe(0)
    for (let look = 0; look <= 8; look++) for (let level = 0; level <= 5; level++) {
      expect(auroraStyleFor(look, 0, level)).toEqual({ style: 0, drawn: true })
    }
    const sky = new AlienSkyMesh()
    try {
      expect(sky.aurora.style.value).toBe(0)
      expect(sky.aurora.gate.value).toBe(0)
    } finally { sky.geometry.dispose(); (sky.material as { dispose(): void }).dispose() }
  })

  it('leaves the old curtains and the tall curtains at the planets\' strength, and never amplifies one', () => {
    expect(AURORA_STYLE_STRENGTH[0]).toBe(1)
    expect(AURORA_STYLE_STRENGTH[2]).toBe(1)
    expect(AURORA_STYLE_STRENGTH.length).toBe(4)
    for (const k of AURORA_STYLE_STRENGTH) { expect(k).toBeGreaterThan(0); expect(k).toBeLessThanOrEqual(1) }
  })

  it('offers the treatments on the cold worlds only, and not at the lowest levels', () => {
    for (let look = 0; look <= 8; look++) for (const style of [1, 2, 3]) {
      const cold = AURORA_LOOKS.includes(look)
      expect(auroraStyleFor(look, style, 5).style).toBe(cold ? style : 0)
      if (cold) {
        expect(auroraStyleFor(look, style, AURORA_MIN_LEVEL - 1).drawn).toBe(false)
        expect(auroraStyleFor(look, style, AURORA_MIN_LEVEL).drawn).toBe(true)
      }
    }
  })

  it('decides each night from the world and the night alone, at about the chance asked for', () => {
    let nights = 0
    for (let night = 0; night < 4000; night++) {
      const out = auroraTonight(1234, night, 0.2)
      expect(auroraTonight(1234, night, 0.2)).toBe(out)
      expect(auroraTonight(1234, night, 0)).toBe(false)
      expect(auroraTonight(1234, night, 1)).toBe(true)
      if (out) nights++
    }
    expect(nights).toBeGreaterThan(4000 * 0.15)
    expect(nights).toBeLessThan(4000 * 0.25)
    // Two worlds do not share their nights.
    let same = 0
    for (let night = 0; night < 400; night++) if (auroraTonight(1, night, 0.5) === auroraTonight(2, night, 0.5)) same++
    expect(same).toBeGreaterThan(120)
    expect(same).toBeLessThan(280)
    expect(auroraSeed(1)).not.toBe(auroraSeed(2))
  })

  it('holds one answer from dusk to dawn: the night changes at noon, not at midnight', () => {
    // Day 3.6 (after sunset) to day 4.4 (before the next noon) is one night.
    expect(nightNumber(3.6)).toBe(nightNumber(4.4))
    expect(nightNumber(4.6)).toBe(nightNumber(3.6) + 1)
    expect(nightNumber(Number.NaN)).toBe(0)
  })

  it('turns to the other pole the short way and never jumps across the sky', () => {
    // From due north to due south is half a turn: each step moves by its share and no more.
    let heading = -Math.PI / 2
    for (let i = 0; i < 400; i++) {
      const next = turnToward(heading, Math.PI / 2, 1 / 60 / 20)
      expect(Math.abs(next - heading)).toBeLessThan(0.01)
      heading = next
    }
    expect(turnToward(3, -3, 1)).toBeCloseTo(-3 + 2 * Math.PI, 6)
    expect(auroraPoleHeading(0, 0, 1.2)).toBe(1.2)
    expect(auroraPoleHeading(0, -1, 0)).toBeCloseTo(-Math.PI / 2, 6)
  })

  it('never brightens under moon or cloud, and stays within 0 and 1', () => {
    let last = 2
    for (let c = 0; c <= 1.0001; c += 0.05) {
      const f = auroraWeatherFade(0.5, c)
      expect(f).toBeGreaterThanOrEqual(0)
      expect(f).toBeLessThanOrEqual(1)
      expect(f).toBeLessThanOrEqual(last + 1e-9)
      last = f
    }
    expect(auroraWeatherFade(1, 0)).toBeLessThan(auroraWeatherFade(0, 0))
    expect(auroraWeatherFade(0, 0)).toBe(1)
  })
})
