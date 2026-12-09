/**
 * Issue 492: looking sideways from a low sun, a straight edge ran down the sky, lit on the sun's
 * side and darker and starry on the other. The sun's look (sky.sunLook, in the sky's shader) stopped
 * dead at 90 degrees from the sun and at a chord of 5.5, where dusty air's wide corona, lobe and
 * fans were still strong. The faulty term exists only in the shader; sunLookReach.ts is its CPU
 * mirror and holds the window the shader now uses. The rest of the sky (the march the shader
 * mirrors on the CPU) is checked for the same fault: no jump between neighbouring directions.
 */
import { afterEach, describe, expect, it } from 'vitest'
import { curveRadius } from '../../src/world/curve'
import { PLANETS, applyPlanet } from '../../src/world/planets'
import { createAtmoState, planetarySkyRadiance, updateAtmoState } from '../../src/world/sky/planetaryAtmo'
import { glowTint, type Vec3 } from '../../src/world/sky/skyMath'
import { cloudCoverage, currentSkyParams, fogDensity, skyAtmoDensity, skyAtmoHeight } from '../../src/world/sky/skyParams'
import { sunOptics } from '../../src/world/sky/sunOptics'
import { SUN_LOOK_FULL_COS, SUN_LOOK_GONE_COS, sunLookEnvelope, sunLookWindow, type SunLookTerms } from '../../src/world/sky/sunLookReach'

const D = Math.PI / 180
const R = curveRadius(2048, 0.75)
const dir = (el: number, az: number): Vec3 => [Math.cos(el * D) * Math.cos(az * D), Math.sin(el * D), Math.cos(el * D) * Math.sin(az * D)]
const lum = (c: number[]) => 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2]
const SUN_HEIGHTS = [-6, -3, -1, 0, 2, 5, 8, 12, 20, 30, 45, 60]

afterEach(() => { applyPlanet('volcanic', 1) })

/** The physical sun's terms for the planet now applied, as Environment hands them to the sky. */
function lookTerms(sunEl: number, sizeScale = 1): SunLookTerms {
  const sp = currentSkyParams()
  const air = Math.min(1, Math.max(0, sp.atmosphere ?? 1))
  const so = sunOptics({ air, rayleigh: sp.rayleigh, turbidity: sp.turbidity, mieCoefficient: sp.mieCoefficient, mieG: sp.mieDirectionalG, blueSunset: sp.blueSunset ?? 0, fogDensity: fogDensity.value, cloudCoverage: cloudCoverage.value, sunY: Math.sin(sunEl * D), ice: 0, tint: glowTint(sp) })
  const gain = 0.45 + 0.55 * (1 - air)
  return { lookW: 1 / sizeScale, physX: 1 / so.coronaWidth, corona: so.corona, lobe: so.lobe, glow: gain, rays: gain }
}

describe('the sun\'s look fades out round the sky', () => {
  it('on every world and sun height, its brightness never jumps between directions a tenth of a degree apart', () => {
    // The bug: a straight edge down the sky 90 degrees from the sun (the shipped step was 14 to 32
    // percent of the look's brightness 20 degrees from the sun, on every world).
    for (const p of PLANETS) {
      applyPlanet(p.id, 1)
      for (const el of SUN_HEIGHTS) for (const size of [0.5, 1, 2]) {
        const t = lookTerms(el, size)
        const ref = Math.max(sunLookEnvelope(Math.cos(20 * D), t), 1e-9)
        let last = sunLookEnvelope(Math.cos(20 * D), t)
        for (let a = 20.1; a <= 180; a += 0.1) {
          const now = sunLookEnvelope(Math.cos(a * D), t)
          expect(Math.abs(now - last) / ref).toBeLessThan(0.02)
          last = now
        }
      }
    }
  })
  it('is whole near the sun, as shipped, and none of it is left far round the sky', () => {
    expect(sunLookWindow(1)).toBe(1)
    expect(sunLookWindow(SUN_LOOK_FULL_COS)).toBe(1)
    expect(sunLookWindow(SUN_LOOK_GONE_COS)).toBe(0)
    expect(sunLookWindow(-1)).toBe(0)
    for (let c = -1; c <= 1; c += 0.001) { const w = sunLookWindow(c); expect(w).toBeGreaterThanOrEqual(0); expect(w).toBeLessThanOrEqual(1) }
    expect(SUN_LOOK_GONE_COS).toBeLessThan(0)
  })
})

describe('the planetary sky the shader mirrors', () => {
  it('has no jump between neighbouring directions in azimuth or elevation, on every world, sun from -6 to 60 degrees', () => {
    // The bug: any straight edge drawn by the march itself (the planet's shadow, the terminator, the floor).
    for (const p of PLANETS) {
      applyPlanet(p.id, 1)
      const sky = { ...currentSkyParams(), rayleighColor: [...currentSkyParams().rayleighColor] as [number, number, number] }
      for (const local of [0, 1]) {
        const a = updateAtmoState(createAtmoState(), sky, R, skyAtmoHeight.value, skyAtmoDensity.value, 8)
        a.local = local
        for (const el of [-6, -1, 2, 8, 12, 30, 60]) {
          const sun = dir(el, 0)
          // A seam is tens of percent within a fraction of a degree; the horizon's glow climbs up to about 6
          // percent a quarter degree by design. Away from the sun's own few degrees, where the glow climbs steeply.
          const away = (d: Vec3) => d[0] * sun[0] + d[1] * sun[1] + d[2] * sun[2] < Math.cos(8 * D)
          const step = (path: (s: number) => Vec3, from: number, to: number) => {
            let prev = -1
            for (let s = from; s <= to; s += 0.25) {
              const d = path(s)
              const l = lum(planetarySkyRadiance(d, sun, 2, a, sky))
              if (prev >= 0 && away(d)) expect(Math.abs(l - prev) / Math.max(l, prev, 1e-6)).toBeLessThan(0.15)
              prev = l
            }
          }
          for (const e of [3, 15, 40]) step(az => dir(e, az), 10, 180)
          for (const az of [60, 90, 120, 180]) step(e => dir(e, az), 1, 85)
        }
      }
    }
  }, 60_000)
})
