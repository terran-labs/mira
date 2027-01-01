import { describe, expect, it } from 'vitest'
import { applyPlanet } from '../../src/world/planets'
import { currentSkyParams, skyAutoExposure, skyExposure, sunAmbient, sunIntensity, sunMoonIntensity, sunStarlight } from '../../src/world/sky/skyParams'
import { params, sunNightSkyFill } from '../../shared/params'
import { skyMoonlight, skyStarlightBrightness, skyStarlightNight } from '../../shared/previewParams'
import {
  MOON_RISE, autoExposure, diffuseSkyLevel, horizonColors, lowSunGrade, luminance,
  moonAmount, nightAmount, nightTint, sanitizeRGB, smoothstep, sunE, sunlightColor, type RGB, type Vec3,
} from '../../src/world/sky/skyMath'
import { SUN_SET_HEIGHT } from '../../src/world/sky/terminator'
import { nightAmbient } from '../../src/world/sky/airlessLighting'
import {
  NIGHT_SKY_DIR_X, NIGHT_SKY_DIR_Y, NIGHT_SKY_DIR_Z,
  STARLIGHT_EXPOSED_TARGET, STARLIGHT_KEY_SHARE,
  moonShadowShare, moonlightHere, moonlitHaze, moonlitShade, starlightAmbientFill, starlightKeyColor,
} from '../../src/world/sky/starlightNight'
import { fogLighting, lightValleyMist } from '../../src/world/weather/fog'
import { atmosphereValue } from '../../src/world/weather/params'
import { fireClearFillBoost, fireLowSunFillScale } from '../../src/world/weather/volcanicSky'
import { sunShadowFade } from '../../src/world/lowSunShadow'
import { auroraWeatherFade } from '../../src/world/sky/aurora'

const MOON_TINT: RGB = [0.55, 0.65, 1.0]
const LOW_SUN_FILL = 0.45
const SUNWARD_ADAPT = 0.1

/** Steady-state exposed level-ground illumination matching Environment.ts's exact lighting path. */
function evaluateGroundAt(
  sunY: number,
  starlightOn: boolean,
  brightness: number,
  brightestMoon: number,
  celestial = true,
  moonlight = 1,
): {
  exposed: number
  directGround: number
  hemiLum: number
  exposure: number
  directLum: number
  horizonShadowFade: number
} {
  const sp = currentSkyParams()
  const airVis = Math.max(0, Math.min(1, atmosphereValue()))
  const c = Math.sqrt(Math.max(0, 1 - sunY * sunY))
  const sun: Vec3 = [c, sunY, 0]
  const moon = moonAmount(sunY)
  const hc = horizonColors(sun, sp)
  const z = sanitizeRGB([...hc.zenith] as RGB, 50)
  const m = sanitizeRGB([...hc.mean] as RGB, 50)
  const toward = sanitizeRGB([...hc.toward] as RGB, 50)
  const low = lowSunGrade(sunY)
  const glowShare = low * SUNWARD_ADAPT
  const avgSky: RGB = [
    (1 - glowShare) * (0.5 * z[0] + 0.5 * hc.side[0]) + glowShare * toward[0],
    (1 - glowShare) * (0.5 * z[1] + 0.5 * hc.side[1]) + glowShare * toward[1],
    (1 - glowShare) * (0.5 * z[2] + 0.5 * hc.side[2]) + glowShare * toward[2],
  ]
  const vacStar = moon * (1 - airVis) * sunStarlight.value
  const skyFill = celestial ? moon * airVis * sunNightSkyFill.value : 0
  const starlight = vacStar + skyFill
  const exposure = skyExposure.value * autoExposure(luminance(avgSky), skyAutoExposure.value) * (1 + 5 * vacStar)
  const nt = nightTint(sp)
  const nightSkyLum = diffuseSkyLevel(-1, sp) * luminance(nt)
  const nightRefExp = skyExposure.value * autoExposure(nightSkyLum, skyAutoExposure.value) * (1 + 5 * (1 - airVis) * sunStarlight.value)

  let direct: RGB
  let directY: number
  if (moon <= 0) {
    const sl = sanitizeRGB(sunlightColor(sun, sp), 1)
    const k = sunIntensity.value
    direct = [sl[0] * k, sl[1] * k, sl[2] * k]
    directY = Math.max(0, sunY)
  } else if (starlightOn) {
    direct = starlightKeyColor(moon, brightness, nightRefExp, sunNightSkyFill.value, undefined, moonlight)
    directY = NIGHT_SKY_DIR_Y
  } else {
    const k = moon * sunMoonIntensity.value * (celestial ? brightestMoon : 1) * (2 - airVis)
    const parent = celestial ? (1 - airVis) * k : 0
    direct = [
      MOON_TINT[0] * k + 0.36 * parent + 0.52 * starlight,
      MOON_TINT[1] * k + 0.15 * parent + 0.68 * starlight,
      MOON_TINT[2] * k + starlight,
    ]
    directY = NIGHT_SKY_DIR_Y
  }

  const look = Math.round(Number(params.get('terrain.look')?.value ?? 2))
  const fireVault = look === 0 && airVis > 0 ? airVis : 0
  const amb = Math.PI * sunAmbient.value
  const fill = low * LOW_SUN_FILL * amb * (1 + (fireLowSunFillScale(look, sunY) - 1) * fireVault)
  // The night level scales the sky's own light by the night's share too (Environment.ts, #715),
  // and Fire's daytime clear fill boost matches Environment.ts's exact sky fill (#1695).
  const clearBoost = 1 + (fireClearFillBoost(look, sunY) - 1) * fireVault
  const level = (starlightOn ? (1 + (brightness - 1) * nightAmount(sunY)) * moonlitShade(moonlight, nightAmount(sunY)) : 1) * clearBoost
  const natHemi: RGB = [(z[0] * amb + m[0] * fill) * level, (z[1] * amb + m[1] * fill) * level, (z[2] * amb + m[2] * fill) * level]
  const directLum = luminance(direct)
  const directGround = directLum * directY

  let hemi: RGB
  if (starlightOn) {
    const natExposed = exposure * (directGround + luminance(natHemi))
    const starAmb = starlightAmbientFill(sunY, airVis, brightness, exposure, natExposed, sunNightSkyFill.value, undefined, moonlight)
    hemi = [natHemi[0] + starAmb[0], natHemi[1] + starAmb[1], natHemi[2] + starAmb[2]]
  } else {
    const moonAmb = nightAmbient(starlight, moon, sunMoonIntensity.value, celestial ? brightestMoon : 1)
    hemi = [
      natHemi[0] + MOON_TINT[0] * moonAmb,
      natHemi[1] + MOON_TINT[1] * moonAmb,
      natHemi[2] + MOON_TINT[2] * moonAmb,
    ]
  }

  const hemiLum = luminance(hemi)
  const exposed = exposure * (directGround + hemiLum)
  const sunFade = sunShadowFade(sunY)
  const horizonShadowFade = starlightOn ? Math.max(sunFade, moon * moonShadowShare(moonlight)) : Math.max(sunFade, moon * brightestMoon)
  return { exposed, directGround, hemiLum, exposure, directLum, horizonShadowFade }
}

describe('moonlit mist (#1844)', () => {
  it('comes up with the moon, is gone by day and under plain starlight, and never adds to the night fog of Fire (#683)', () => {
    expect(moonlitHaze(3.5, 1, 2)).toBeGreaterThan(1)
    for (const look of [0, 5]) expect(moonlitHaze(3.5, 1, look)).toBe(1)
    for (const look of [0, 1, 2, 3, 4, 5, 7, 8, 9]) { expect(moonlitHaze(3.5, 0, look)).toBe(1); expect(moonlitHaze(1, 1, look)).toBe(1) }
    lightValleyMist({ r: 0.2, g: 0.3, b: 0.45 }, 1)
    expect(fogLighting.moonMist.z).toBeGreaterThan(fogLighting.moonMist.x)
    // It scatters the light on it and makes none of its own.
    expect(fogLighting.moonMist.z).toBeLessThan(0.45 / Math.PI)
    lightValleyMist({ r: 3, g: 3, b: 3 }, 0)
    expect(fogLighting.moonMist.length()).toBe(0)
    expect(fogLighting.moonUp).toBe(0)
  })
})

describe('uniform starlight night and monotonic twilight handover (issue #659)', () => {
  it('enables uniform starlight night by default across channels (#680)', () => {
    expect(skyStarlightNight.def.default).toBe(1)
    // The night level is the owner's to tune (0.25 since 15 December 2026, #715): not pinned here.
    expect(skyStarlightBrightness.def.default).toBeGreaterThan(0)
    expect(Math.hypot(NIGHT_SKY_DIR_X, NIGHT_SKY_DIR_Y, NIGHT_SKY_DIR_Z)).toBeCloseTo(1, 6)
    // Low enough to rake rock and snow, high enough that a valley is not all in one ridge's shadow (#1844).
    expect(NIGHT_SKY_DIR_Y).toBeGreaterThan(0.25)
    expect(NIGHT_SKY_DIR_Y).toBeLessThan(0.75)
  })

  it('reproduces the legacy -2.6 deg blackout trough when off and eliminates it across worlds when on', () => {
    try {
      // Sanity: legacy mode on Alpine has the exact ~12x drop from -12 deg (~1.87) to -2.6 deg (~0.155).
      applyPlanet('alpine', 373048)
      const legacyTrough = evaluateGroundAt(MOON_RISE, false, 1, 1)
      const legacyNight = evaluateGroundAt(Math.sin(-12 * Math.PI / 180), false, 1, 1)
      expect(legacyTrough.exposed).toBeLessThan(0.22)
      expect(legacyNight.exposed).toBeGreaterThan(1.1)

      for (const planet of ['alpine', 'archipelago', 'volcanic', 'desert', 'moon'] as const) {
        applyPlanet(planet, 7)
        const night15 = evaluateGroundAt(Math.sin(-15 * Math.PI / 180), true, 1, 0)
        // Calibrated moody starry night in ~0.45..0.55 range.
        expect(night15.exposed, `${planet} night exposed`).toBeGreaterThanOrEqual(0.45)
        expect(night15.exposed, `${planet} night exposed`).toBeLessThanOrEqual(0.56)
        // Non-zero directional key for 3D terrain relief (~50% of night budget) with zero night shadows.
        const nightDirectShare = (night15.exposure * night15.directGround) / night15.exposed
        expect(nightDirectShare, `${planet} 3D key share`).toBeGreaterThan(STARLIGHT_KEY_SHARE * 0.75)
        expect(nightDirectShare, `${planet} 3D key share`).toBeLessThan(STARLIGHT_KEY_SHARE * 1.25)
        expect(night15.horizonShadowFade, `${planet} night shadow fade`).toBe(0)

        // Sweep from +10 deg down to -15 deg in 0.5 deg steps: no blackout trough, smooth steps.
        let minBelow5 = Infinity
        let prev = evaluateGroundAt(Math.sin(10 * Math.PI / 180), true, 1, 0).exposed
        for (let deg = 9.5; deg >= -15; deg -= 0.5) {
          const sunY = Math.sin(deg * Math.PI / 180)
          const cur = evaluateGroundAt(sunY, true, 1, 0)
          expect(Number.isFinite(cur.exposed), `${planet} ${deg} deg finite`).toBe(true)
          if (deg <= 5) minBelow5 = Math.min(minBelow5, cur.exposed)
          // Smooth step-to-step change (no flashes or cliffs) and never rebounds upward during dusk/twilight/night.
          expect(Math.abs(cur.exposed - prev), `${planet} step at ${deg} deg`).toBeLessThan(0.12)
          expect(cur.exposed - prev, `${planet} monotonic dusk at ${deg} deg`).toBeLessThan(0.015)
          prev = cur.exposed
        }
        // Zero blackout trough: minimum across -15..+5 deg stays at least 95% of full starry night.
        expect(minBelow5, `${planet} min exposed (-15..+5 deg)`).toBeGreaterThanOrEqual(0.95 * night15.exposed)
      }
    } finally {
      applyPlanet('volcanic', 1)
    }
  })

  it('has zero variance between 0 moons and a bright moon under uniform starlight mode', () => {
    try {
      for (const planet of ['alpine', 'desert', 'moon'] as const) {
        applyPlanet(planet, 7)
        for (const deg of [2, 0, -2.6, -6, -12]) {
          const sunY = Math.sin(deg * Math.PI / 180)
          const dark = evaluateGroundAt(sunY, true, 1, 0)
          const bright = evaluateGroundAt(sunY, true, 1, 1)
          expect(dark.exposed, `${planet} ${deg} deg`).toBeCloseTo(bright.exposed, 12)
          expect(dark.directLum, `${planet} ${deg} deg direct`).toBeCloseTo(bright.directLum, 12)
          expect(dark.hemiLum, `${planet} ${deg} deg hemi`).toBeCloseTo(bright.hemiLum, 12)
          expect(dark.horizonShadowFade, `${planet} ${deg} deg shadow`).toBeCloseTo(bright.horizonShadowFade, 12)
        }
      }
    } finally {
      applyPlanet('volcanic', 1)
    }
  })

  it('preserves #415 black directional handover (-0.0403 to -0.045) and exact daytime parity', () => {
    try {
      applyPlanet('alpine', 373048)
      // Inside #415's swap window, both sunlight and starlight key are strictly 0 while hemi carries twilight.
      const swapMid = (SUN_SET_HEIGHT + MOON_RISE) * 0.5
      expect(sunE(swapMid)).toBe(0)
      const atSwap = evaluateGroundAt(swapMid, true, 1, 0)
      expect(atSwap.directLum).toBe(0)
      expect(atSwap.exposed).toBeGreaterThanOrEqual(0.45)

      // Daytime (+10 deg and +45 deg): starlight mode is bit-for-bit identical to legacy.
      for (const deg of [10, 45]) {
        const sunY = Math.sin(deg * Math.PI / 180)
        const base = evaluateGroundAt(sunY, false, 1, 1)
        const star = evaluateGroundAt(sunY, true, 1, 0)
        expect(star.exposed).toBeCloseTo(base.exposed, 12)
        expect(star.directLum).toBeCloseTo(base.directLum, 12)
        expect(star.hemiLum).toBeCloseTo(base.hemiLum, 12)
      }

      // Live starlight brightness slider scales full night cleanly and stays symmetric for dawn/dusk.
      const dim = evaluateGroundAt(Math.sin(-12 * Math.PI / 180), true, 0.5, 0)
      const mid = evaluateGroundAt(Math.sin(-12 * Math.PI / 180), true, 1.0, 0)
      const hi = evaluateGroundAt(Math.sin(-12 * Math.PI / 180), true, 1.5, 0)
      expect(dim.exposed).toBeLessThan(mid.exposed)
      expect(mid.exposed).toBeLessThan(hi.exposed)
      expect(mid.exposed).toBeCloseTo(STARLIGHT_EXPOSED_TARGET, 1)
      // Under uniform starlight (moon washout = 0), quiet-style aurora keeps its full clear-sky brightness.
      expect(auroraWeatherFade(0, 0.2)).toBe(1)
      expect(auroraWeatherFade(0, 0.2)).toBeGreaterThan(auroraWeatherFade(1, 0.2))
    } finally {
      applyPlanet('volcanic', 1)
    }
  })

  it('lights the night by the moon: clear shadows, and a shade deeper than plain starlight leaves it (#1844)', () => {
    try {
      const level = skyStarlightBrightness.def.default
      for (const planet of ['alpine', 'desert', 'swamp', 'ice', 'obsidian'] as const) {
        applyPlanet(planet, 7)
        const at = (moonlight: number) => evaluateGroundAt(Math.sin(-15 * Math.PI / 180), true, level, 0, true, moonlightHere(moonlight, atmosphereValue()))
        const plain = at(1), moonlit = at(4)
        expect(plain.horizonShadowFade, planet).toBe(0)
        expect(moonlit.horizonShadowFade, planet).toBe(1)
        expect(moonlit.exposed, planet).toBeGreaterThan(plain.exposed)
        expect(moonlit.exposure * moonlit.hemiLum, `${planet} shade`).toBeLessThan(0.75 * plain.exposure * plain.hemiLum)
      }
      // Without air the night would outshine a low sun: it stays as it was.
      expect(moonlightHere(7, 0)).toBe(1)
      expect(moonlightHere(NaN, 1)).toBe(1)
    } finally {
      applyPlanet('volcanic', 1)
    }
  })

  it('keeps dusk monotonic with no trough at the shipped night level, whatever it is tuned to (#715)', () => {
    try {
      for (const [level, moonlight] of [[skyStarlightBrightness.def.default, skyMoonlight.def.default], [skyStarlightBrightness.def.default, 1], [skyStarlightBrightness.def.min ?? 0.05, skyMoonlight.def.max ?? 1]]) {
        for (const planet of ['alpine', 'archipelago', 'volcanic', 'obsidian', 'moon', 'swamp', 'ice'] as const) {
          applyPlanet(planet, 7)
          const strength = moonlightHere(moonlight, atmosphereValue())
          const night = evaluateGroundAt(Math.sin(-15 * Math.PI / 180), true, level, 0, true, strength).exposed
          expect(night, `${planet} night at level ${level}`).toBeGreaterThan(0)
          let prev = evaluateGroundAt(Math.sin(10 * Math.PI / 180), true, level, 0, true, strength).exposed
          let least = Infinity
          for (let deg = 9.5; deg >= -15; deg -= 0.5) {
            const cur = evaluateGroundAt(Math.sin(deg * Math.PI / 180), true, level, 0, true, strength).exposed
            expect(Number.isFinite(cur), `${planet} ${deg} deg`).toBe(true)
            // Never brighter again as the sun goes down through dusk/twilight/night (a dusk that rebounds reads as a flash).
            // A hazy world's low sun is brightest near 6 deg by day: dusk begins under that.
            if (deg < 5) expect(cur - prev, `${planet} level ${level} moonlight ${moonlight} monotonic at ${deg} deg`).toBeLessThan(0.015)
            least = Math.min(least, cur)
            prev = cur
          }
          // No trough below the night it settles into.
          expect(least, `${planet} level ${level} trough`).toBeGreaterThanOrEqual(0.95 * night)
        }
      }
    } finally {
      applyPlanet('volcanic', 1)
    }
  })
})
