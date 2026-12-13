// The owner's atmosphere glow setting (sky.orbitGlow, #607, 12 December 2026): it must never change
// the sky seen from the ground, must reach its value from the air shell's top up, and must not jump.
import { describe, expect, it } from 'vitest'
import { skyNightGlow } from '../../shared/previewParams'
import {
  NIGHT_GLOW_BASE,
  NIGHT_GLOW_SUN_SUPPRESS,
  PLANETSHINE_REF,
  airglowTint,
  atmoLive,
  nightGlowColour,
  nightGlowLimbWeight,
  nightGlowSunGate,
  orbitGlowScale,
  planetshineColour,
  planetshineWeight,
} from '../../src/world/sky/planetaryAtmo'
import { SKY_VIEW_STATE_FLOATS, captureSkyViewState, skyViewStateMatches } from '../../src/world/sky/SkyViewLut'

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

  it('keeps production default at 0 (zero cost) and enables subtle betaDefault in client scope', () => {
    expect(skyNightGlow.def.scope).toBe('client')
    expect(skyNightGlow.def.default).toBe(0)
    expect(skyNightGlow.def.betaDefault).toBeGreaterThan(0)
    expect(skyNightGlow.def.betaDefault).toBeLessThan(skyNightGlow.def.max!)
  })

  it('holds sunlit arc delta at exact 0 and fades smoothly from terminator to antisolar limb', () => {
    for (const sunUp of [0.35, 0.5, 0.9, 1]) {
      const w = nightGlowLimbWeight(sunUp)
      expect(w.dayCut).toBe(0)
      expect(w.towardDusk).toBe(0)
    }
    const atTerm = nightGlowLimbWeight(0)
    const atMid = nightGlowLimbWeight(-0.35)
    const atAnti = nightGlowLimbWeight(-0.7)
    const farAnti = nightGlowLimbWeight(-1)
    expect(atTerm.dayCut).toBe(1)
    expect(atTerm.towardDusk).toBeCloseTo(1, 9)
    expect(atMid.towardDusk).toBeGreaterThan(atAnti.towardDusk)
    expect(atMid.towardDusk).toBeLessThan(atTerm.towardDusk)
    expect(atAnti.towardDusk).toBeCloseTo(0.25, 9)
    expect(farAnti.towardDusk).toBeCloseTo(0.25, 9)
  })

  it('suppresses night glow against a fixed sunlit reference independent of slider strength', () => {
    const desertLightScale = 812.2
    const ref = desertLightScale * NIGHT_GLOW_SUN_SUPPRESS
    // Deep night and faint twilight tail stay 100% open regardless of slider value.
    expect(nightGlowSunGate(0, desertLightScale)).toBe(1)
    expect(nightGlowSunGate(0.05, desertLightScale)).toBe(1)
    expect(nightGlowSunGate(ref * 0.25, desertLightScale)).toBe(1)
    // Bright sunlit limb is completely suppressed.
    expect(nightGlowSunGate(ref, desertLightScale)).toBe(0)
    expect(nightGlowSunGate(12.8, desertLightScale)).toBe(0)
    // Monotonic handover across the terminator.
    const mid = nightGlowSunGate(ref * 0.6, desertLightScale)
    expect(mid).toBeGreaterThan(0)
    expect(mid).toBeLessThan(1)
    // Safe when orbital sun scale is zero (e.g. sky.orbitGlow = 0).
    expect(nightGlowSunGate(0, 0)).toBe(1)
  })

  it('calibrates betaDefault and max slider through AgX and ACESFilmic without clipping to cream or white', () => {
    const linToSrgb255 = (c: number) => {
      const cl = Math.max(0, Math.min(1, c))
      return (cl <= 0.0031308 ? cl * 12.92 : 1.055 * Math.pow(cl, 1 / 2.4) - 0.055) * 255
    }
    const mulMat3Cols = (m: readonly [readonly [number, number, number], readonly [number, number, number], readonly [number, number, number]], v: readonly [number, number, number]): [number, number, number] => [
      m[0][0] * v[0] + m[1][0] * v[1] + m[2][0] * v[2],
      m[0][1] * v[0] + m[1][1] * v[1] + m[2][1] * v[2],
      m[0][2] * v[0] + m[1][2] * v[1] + m[2][2] * v[2],
    ]
    const srgbTo2020 = [[0.6274, 0.0691, 0.0164], [0.3293, 0.9195, 0.0880], [0.0433, 0.0113, 0.8956]] as const
    const rec2020ToSrgb = [[1.6605, -0.1246, -0.0182], [-0.5876, 1.1329, -0.1006], [-0.0728, -0.0083, 1.1187]] as const
    const agxInset = [[0.856627153315983, 0.137318972929847, 0.11189821299995], [0.0951212405381588, 0.761241990602591, 0.0767994186031903], [0.0482516061458583, 0.101439036467562, 0.811302368396859]] as const
    const agxOutset = [[1.1271005818144368, -0.1413297634984383, -0.14132976349843826], [-0.11060664309660323, 1.157823702216272, -0.11060664309660294], [-0.016493938717834573, -0.016493938717834257, 1.2519364065950405]] as const
    const agx255 = (rgb: readonly [number, number, number], exp: number): [number, number, number] => {
      const inset = mulMat3Cols(agxInset, mulMat3Cols(srgbTo2020, [Math.max(0, rgb[0] * exp), Math.max(0, rgb[1] * exp), Math.max(0, rgb[2] * exp)]))
      const mapped = inset.map(v => {
        const x = Math.max(0, Math.min(1, (Math.log2(Math.max(1e-10, v)) + 12.47393) / (4.026069 + 12.47393)))
        const x2 = x * x, x4 = x2 * x2
        return 15.5 * x4 * x2 - 40.14 * x4 * x + 31.96 * x4 - 6.868 * x2 * x + 0.4298 * x2 + 0.1191 * x - 0.00232
      }) as [number, number, number]
      const out = mulMat3Cols(agxOutset, mapped).map(v => Math.pow(Math.max(0, v), 2.2)) as [number, number, number]
      const lin = mulMat3Cols(rec2020ToSrgb, out)
      return [linToSrgb255(lin[0]), linToSrgb255(lin[1]), linToSrgb255(lin[2])]
    }
    const aces255 = (rgb: readonly [number, number, number], exp: number): [number, number, number] => {
      const c = [Math.max(0, rgb[0] * exp / 0.6), Math.max(0, rgb[1] * exp / 0.6), Math.max(0, rgb[2] * exp / 0.6)] as const
      const m = [
        0.59719 * c[0] + 0.35458 * c[1] + 0.04823 * c[2],
        0.07600 * c[0] + 0.90834 * c[1] + 0.01566 * c[2],
        0.02840 * c[0] + 0.13383 * c[1] + 0.83777 * c[2],
      ]
      const r = m.map(v => (v * (v + 0.0245786) - 0.000090537) / (v * (v * 0.983729 + 0.4329510) + 0.238081))
      return [
        linToSrgb255(1.60475 * r[0] - 0.53108 * r[1] - 0.07367 * r[2]),
        linToSrgb255(-0.10208 * r[0] + 1.10813 * r[1] - 0.00605 * r[2]),
        linToSrgb255(-0.00327 * r[0] - 0.07276 * r[1] + 1.07602 * r[2]),
      ]
    }
    const sat = (c: readonly [number, number, number]) => (Math.max(...c) - Math.min(...c)) / Math.max(1e-6, Math.max(...c))
    const beta = skyNightGlow.def.betaDefault!
    const maxS = skyNightGlow.def.max!
    const grazingShape = (6.2 * 6.2) / (6.2 * 6.2 + 16)

    // Representative orbital worlds: Desert (Earth-like air) and Volcanic (brightest sunScale * exp).
    const cases = [
      { air: earth, sunScale: 812.2, exp: 0.17 },
      { air: rusty, sunScale: 1055.3, exp: 0.153 },
    ]
    for (const w of cases) {
      const evalLimb = (strength: number, sunUp: number) => {
        const base = nightGlowColour(strength, -1, w.air, 2000, H, [0, 0, 0])
        const { towardDusk } = nightGlowLimbWeight(sunUp)
        const scale = w.sunScale * grazingShape * towardDusk
        const lin: [number, number, number] = [base[0] * scale, base[1] * scale, base[2] * scale]
        return { lin, agx: agx255(lin, w.exp), aces: aces255(lin, w.exp), expLum: lum(lin) * w.exp }
      }
      // Sunlit arc: exact 0 delta even at max slider.
      expect(evalLimb(maxS, 0.5).lin).toEqual([0, 0, 0])

      // Beta default: subtle tinted halo beside terminator, dimmer at 90 deg, soft tinted antisolar limb.
      const betaTerm = evalLimb(beta, 0)
      const betaMid = evalLimb(beta, -0.35)
      const betaAnti = evalLimb(beta, -0.8)
      expect(Math.max(...betaTerm.agx)).toBeGreaterThan(50)
      expect(Math.max(...betaTerm.agx)).toBeLessThan(95)
      expect(sat(betaTerm.agx)).toBeGreaterThan(0.4)
      expect(Math.max(...betaMid.agx)).toBeLessThan(Math.max(...betaTerm.agx))
      expect(Math.max(...betaAnti.agx)).toBeLessThan(Math.max(...betaMid.agx))
      expect(Math.max(...betaAnti.agx)).toBeGreaterThan(18)

      // Max slider: noticeably luminous while preserving chroma without cream/white clip or bloom blow-out.
      const maxTerm = evalLimb(maxS, 0)
      expect(Math.max(...maxTerm.agx)).toBeGreaterThan(120)
      expect(Math.max(...maxTerm.agx)).toBeLessThan(185)
      expect(sat(maxTerm.agx)).toBeGreaterThan(0.22)
      expect(sat(maxTerm.aces)).toBeGreaterThan(0.35)
      expect(maxTerm.expLum).toBeLessThan(0.5)
    }
  })

  it('invalidates the cached Sky-View LUT when nightGlow, planetshine, or active planetshineDir changes', () => {
    const savedGlow = [...atmoLive.nightGlow] as [number, number, number]
    const savedShine = [...atmoLive.planetshine] as [number, number, number]
    const savedDir = [...atmoLive.planetshineDir] as [number, number, number]
    const sd = { x: 0, y: 0.5, z: 0.866 }, gt = { x: 1, y: 1, z: 1 }, dt = { x: 1, y: 1, z: 1 }
    const base = new Float64Array(SKY_VIEW_STATE_FLOATS)
    const next = new Float64Array(SKY_VIEW_STATE_FLOATS)
    try {
      atmoLive.nightGlow[0] = 0; atmoLive.nightGlow[1] = 0; atmoLive.nightGlow[2] = 0
      atmoLive.planetshine[0] = 0; atmoLive.planetshine[1] = 0; atmoLive.planetshine[2] = 0
      atmoLive.planetshineDir[0] = 0; atmoLive.planetshineDir[1] = 1; atmoLive.planetshineDir[2] = 0
      captureSkyViewState(base, sd, 0.8, gt, dt)

      // When planetshine is off, moving planetshineDir must not invalidate the cached LUT.
      atmoLive.planetshineDir[0] = 1; atmoLive.planetshineDir[1] = 0; atmoLive.planetshineDir[2] = 0
      captureSkyViewState(next, sd, 0.8, gt, dt)
      expect(skyViewStateMatches(next, base)).toBe(true)

      // Live slider change on sky.nightGlow or sky.nightGlowHue must dirty the LUT immediately.
      atmoLive.nightGlow[0] = 0.08; atmoLive.nightGlow[1] = 0.36; atmoLive.nightGlow[2] = 0.23
      captureSkyViewState(next, sd, 0.8, gt, dt)
      expect(skyViewStateMatches(next, base)).toBe(false)
      base.set(next)

      // Changing hue at equal luminance still dirties the LUT.
      atmoLive.nightGlow[0] = 0.36; atmoLive.nightGlow[1] = 0.08; atmoLive.nightGlow[2] = 0.23
      captureSkyViewState(next, sd, 0.8, gt, dt)
      expect(skyViewStateMatches(next, base)).toBe(false)
      base.set(next)

      // Enabling planetshine dirties the LUT, and moving active planetshineDir > 0.002 dirties it too.
      atmoLive.planetshine[0] = 0.05; atmoLive.planetshine[1] = 0.08; atmoLive.planetshine[2] = 0.14
      captureSkyViewState(next, sd, 0.8, gt, dt)
      expect(skyViewStateMatches(next, base)).toBe(false)
      base.set(next)

      atmoLive.planetshineDir[0] = 0.9; atmoLive.planetshineDir[1] = 0.4359; atmoLive.planetshineDir[2] = 0
      captureSkyViewState(next, sd, 0.8, gt, dt)
      expect(skyViewStateMatches(next, base)).toBe(false)
    } finally {
      atmoLive.nightGlow[0] = savedGlow[0]; atmoLive.nightGlow[1] = savedGlow[1]; atmoLive.nightGlow[2] = savedGlow[2]
      atmoLive.planetshine[0] = savedShine[0]; atmoLive.planetshine[1] = savedShine[1]; atmoLive.planetshine[2] = savedShine[2]
      atmoLive.planetshineDir[0] = savedDir[0]; atmoLive.planetshineDir[1] = savedDir[1]; atmoLive.planetshineDir[2] = savedDir[2]
    }
  })
})
