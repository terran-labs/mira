/**
 * Regression invariants for #1562: bright daylight horizons and haze across every world
 * must pass through clouds at exact linear `1 - opacity` (no grey-stone low clouds and no
 * #438 dark cloud edge outlines), while the direct solar disc (~24,700..60,800) stays
 * cleanly extinguished behind solid cumulus (#699).
 */
import { describe, expect, it } from 'vitest'
import { ALPINE_SIERRA_SETTINGS } from '../../shared/alpineSierra'
import { PLANETS } from '../../src/world/planetRecipes'
import { SUN_DISC_COS } from '../../src/world/sky/marsSky'
import { atmoDiscE, atmoMarch, createAtmoState, planetarySkyRadiance, updateAtmoState } from '../../src/world/sky/planetaryAtmo'
import { sunDirection, type RGB, type SkyParams, type Vec3 } from '../../src/world/sky/skyMath'
import {
  CLOUD_SUN_SOLID,
  CLOUD_SUN_THIN,
  CLOUD_SUN_TRIGGER_HI,
  CLOUD_SUN_TRIGGER_LO,
  cloudHdrBackgroundScaleCpu,
} from '../../src/fx/post/sunGlare'

const FOG_MAX = 8
const LUM: readonly [number, number, number] = [0.2126, 0.7152, 0.0722]
const maxChan = (c: RGB) => Math.max(c[0], c[1], c[2])

function capRgb(c: RGB, limit: number): RGB {
  const m = maxChan(c)
  if (m <= limit || !Number.isFinite(m)) return [c[0], c[1], c[2]]
  const s = limit / m
  return [c[0] * s, c[1] * s, c[2] * s]
}

function skyParamsOf(v: Record<string, number | boolean>): SkyParams {
  return {
    rayleighColor: [
      Number(v['sky.rayleighR'] ?? 24),
      Number(v['sky.rayleighG'] ?? 15),
      Number(v['sky.rayleighB'] ?? 5.5),
    ],
    rayleigh: Number(v['sky.rayleigh'] ?? 1),
    turbidity: Number(v['sky.turbidity'] ?? 6),
    mieCoefficient: Number(v['sky.mieCoefficient'] ?? 0.012),
    mieDirectionalG: Number(v['sky.mieDirectionalG'] ?? 0.75),
    nightBrightness: Number(v['sky.nightBrightness'] ?? 1),
    atmosphere: Number(v['world.atmosphere'] ?? 1),
    blueSunset: Number(v['sky.blueSunset'] ?? 0),
  }
}

describe('cloud compositing over bright daylight horizons (#1562, preserving #699 & #438)', () => {
  it('keeps CLOUD_SUN_TRIGGER_LO cleanly above the brightest measured non-disc sky and haze across every world', () => {
    const worlds: Array<{ name: string; values: Record<string, number | boolean> }> = [
      ...PLANETS.map(p => ({ name: p.id, values: { ...p.values } })),
      { name: 'alpine-sierra', values: { ...PLANETS.find(p => p.id === 'alpine')!.values, ...ALPINE_SIERRA_SETTINGS } },
    ]
    const atmo = createAtmoState()
    const sunElevsDeg = [2, 10, 30, 57, 85]
    const viewElevsDeg = [0.2, 2, 10, 30, 75]
    const viewAzOffsetsDeg = [0, 1.5, 10, 45, 180]

    let brightestRgb: RGB = [0, 0, 0]
    let brightestPeak = 0
    let dimmestSunDisc = Infinity

    for (const w of worlds) {
      const sp = skyParamsOf(w.values)
      const hazeTint: RGB = [
        Number(w.values['weather.hazeTintR'] ?? 1),
        Number(w.values['weather.hazeTintG'] ?? 1),
        Number(w.values['weather.hazeTintB'] ?? 1),
      ]
      const hazeTintLum = Math.max(hazeTint[0] * LUM[0] + hazeTint[1] * LUM[1] + hazeTint[2] * LUM[2], 0.05)
      const hazeTintAmount = Number(w.values['weather.hazeTintAmount'] ?? 0)

      for (const sunPath of [0, 1]) {
        updateAtmoState(atmo, sp, 770, 720, 1, 8, sunPath)
        for (const sDeg of sunElevsDeg) {
          const sr = (sDeg * Math.PI) / 180
          const sun: Vec3 = [0, Math.sin(sr), -Math.cos(sr)]

          if (sunPath === 1) {
            const sunRay = atmoMarch(sun, sun, 3, atmo)
            const discPeak = Math.min(atmoDiscE(sun[1], atmo.shape, 3) * maxChan(sunRay.through), 80) * 760
            if (discPeak > 0 && discPeak < dimmestSunDisc) dimmestSunDisc = discPeak
          }

          const horCap = capRgb(planetarySkyRadiance([0, 0.01, -0.99995], sun, 3, atmo, sp), FOG_MAX)
          const lumH = horCap[0] * LUM[0] + horCap[1] * LUM[1] + horCap[2] * LUM[2]
          const tintedH: RGB = [
            horCap[0] * (1 - hazeTintAmount) + (hazeTint[0] / hazeTintLum) * lumH * hazeTintAmount,
            horCap[1] * (1 - hazeTintAmount) + (hazeTint[1] / hazeTintLum) * lumH * hazeTintAmount,
            horCap[2] * (1 - hazeTintAmount) + (hazeTint[2] / hazeTintLum) * lumH * hazeTintAmount,
          ]
          if (maxChan(tintedH) > brightestPeak) {
            brightestPeak = maxChan(tintedH)
            brightestRgb = tintedH
          }

          for (const vDeg of viewElevsDeg) {
            const vr = (vDeg * Math.PI) / 180
            const cv = Math.cos(vr), sv = Math.sin(vr)
            for (const azDeg of viewAzOffsetsDeg) {
              const ar = (azDeg * Math.PI) / 180
              const dir: Vec3 = [Math.sin(ar) * cv, sv, -Math.cos(ar) * cv]
              const cosT = dir[0] * sun[0] + dir[1] * sun[1] + dir[2] * sun[2]
              if (cosT >= SUN_DISC_COS) continue
              const sky = planetarySkyRadiance(dir, sun, 3, atmo, sp)
              const peak = maxChan(sky)
              if (peak > brightestPeak) {
                brightestPeak = peak
                brightestRgb = [sky[0], sky[1], sky[2]]
              }
            }
          }
        }
      }
    }

    // Threshold sits cleanly above the brightest measured non-disc sky/haze across all worlds
    // and well below even the dimmest low-sun solar disc.
    expect(brightestPeak).toBeGreaterThan(10)
    expect(CLOUD_SUN_TRIGGER_LO).toBeGreaterThan(brightestPeak * 1.5)
    expect(CLOUD_SUN_TRIGGER_HI).toBeGreaterThan(CLOUD_SUN_TRIGGER_LO)
    expect(CLOUD_SUN_TRIGGER_HI).toBeLessThan(dimmestSunDisc * 0.05)

    // Brightest measured sky/haze across all worlds passes through a cloud at exact linear (1 - opacity).
    for (let op = 0; op <= 1.0001; op += 0.05) {
      const a = Math.min(1, op)
      expect(cloudHdrBackgroundScaleCpu(brightestRgb[0], brightestRgb[1], brightestRgb[2], a)).toBeCloseTo(1 - a, 12)
    }
  })

  it('keeps Tropic 14:00 bright sea horizon on exact linear (1 - opacity) across every cloud opacity (#1562, #438)', () => {
    const tropic = PLANETS.find(p => p.id === 'archipelago')!.values
    const sp = skyParamsOf(tropic)
    const atmo = createAtmoState()
    updateAtmoState(atmo, sp, 770, 720, 1, 8, 1)

    const sun = sunDirection(14, 50, 0, [0, 0, 0], (17 * Math.PI) / 180)
    const horizLen = Math.hypot(sun[0], sun[2])
    const sunX = sun[0] / horizLen, sunZ = sun[2] / horizLen
    const c22 = Math.cos((22 * Math.PI) / 180), s22 = Math.sin((22 * Math.PI) / 180)
    const sunwardHorizon: Vec3 = [sunX, 0.02, sunZ]
    const obliqueHorizon: Vec3 = [sunX * c22 - sunZ * s22, 0.02, sunX * s22 + sunZ * c22]
    const sideHorizon: Vec3 = [-sunZ, 0.02, sunX]

    // Verify Tropic's sunward & oblique 14:00 sea horizons exceed the old 6.0 trigger that caused #1562.
    expect(maxChan(planetarySkyRadiance(sunwardHorizon, sun, 3, atmo, sp))).toBeGreaterThan(10.0)
    expect(maxChan(planetarySkyRadiance(obliqueHorizon, sun, 3, atmo, sp))).toBeGreaterThan(10.0)

    for (const dir of [sunwardHorizon, obliqueHorizon, sideHorizon]) {
      const sky = planetarySkyRadiance(dir, sun, 3, atmo, sp)
      for (let op = 0; op <= 1.0001; op += 0.02) {
        const a = Math.min(1, op)
        const scale = cloudHdrBackgroundScaleCpu(sky[0], sky[1], sky[2], a)
        expect(scale).toBeCloseTo(1 - a, 12)
      }
    }
  })

  it('still blocks direct solar disc behind solid cloud at noon and low sun without breaking thin veils (#699)', () => {
    for (const discHdr of [24755, 42936, 60800]) {
      // Thin cirrus veils keep exact linear transmittance so the sun shines softly through.
      expect(cloudHdrBackgroundScaleCpu(discHdr, discHdr, discHdr, CLOUD_SUN_THIN)).toBeCloseTo(1 - CLOUD_SUN_THIN, 12)
      // Solid cumulus blocks the solar disc completely (no 1,200+ HDR punch-through).
      expect(discHdr * cloudHdrBackgroundScaleCpu(discHdr, discHdr, discHdr, CLOUD_SUN_SOLID)).toBeLessThan(0.65)
      expect(discHdr * cloudHdrBackgroundScaleCpu(discHdr, discHdr, discHdr, 0.98)).toBeLessThan(0.05)
      expect(discHdr * cloudHdrBackgroundScaleCpu(discHdr, discHdr, discHdr, 1)).toBe(0)
    }
  })
})
