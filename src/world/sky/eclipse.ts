/**
 * Planetary solar-eclipse totality response curves (issue #1596).
 *
 * Pure maths with zero renderer imports so Environment.ts, PostChain.ts, AlienSkyMesh.ts,
 * and unit tests share one deterministic definition.
 *
 * Every curve satisfies strict midday invariance: when solar occultation `fraction === 0`,
 * every multiplicative scale is identically `1` and every additive reveal is identically `0`.
 */
import { clamp, luminance, smoothstep, type RGB } from './skyMath'
import { starlightAlbedoScale } from './starlightNight'

/** Minimum direct sunlight share at full totality (gentle coronal directional cue, never pitch black). */
export const ECLIPSE_DIRECT_FLOOR = 0.015
/** Minimum daytime scattered-sky share at full totality before zenith deepening and 360-degree horizon glow. */
export const ECLIPSE_SKY_FLOOR = 0.042
/** Deep twilight indigo multiplier applied to the upper zenith sky at totality (horizon stays warm). */
export const ECLIPSE_ZENITH_TINT: Readonly<RGB> = [0.20, 0.30, 0.65]
/** Omnidirectional 360-degree sunset-amber horizon ring colour (blended with each world's twilight tint). */
export const ECLIPSE_HORIZON_WARM: Readonly<RGB> = [1.35, 0.68, 0.30]
/** Peak linear radiance of the 360-degree warm eclipse horizon band at totality (full atmosphere). */
export const ECLIPSE_HORIZON_LEVEL = 0.22
/** Occultation thresholds for star, aurora, and pearly corona emergence. */
export const ECLIPSE_STAR_FROM = 0.65
export const ECLIPSE_STAR_TO = 0.98
export const ECLIPSE_AURORA_FROM = 0.65
export const ECLIPSE_AURORA_TO = 0.99
export const ECLIPSE_CORONA_FROM = 0.72
export const ECLIPSE_CORONA_TO = 0.99
/** Playable exposed ground irradiance target at totality: dramatically hushed yet cleanly readable. */
export const ECLIPSE_TWILIGHT_EXPOSED_TARGET = 0.34
/** Cool eclipse-twilight indigo fill tint for the playable ground floor at totality. */
export const ECLIPSE_TWILIGHT_TINT: Readonly<RGB> = [0.42, 0.54, 0.82]
const ECLIPSE_TWILIGHT_LUM = luminance(ECLIPSE_TWILIGHT_TINT as RGB)
/** Soft C-infinity knee width for the playable totality twilight fill. */
const ECLIPSE_TWILIGHT_KNEE = 0.03
/** Reference geomagnetic activity floor revealed during totality on auroral worlds (Glacial, Alpine, Obsidian). */
export const ECLIPSE_AURORA_ACTIVITY = 0.62

export interface EclipseResponse {
  /** Effective occultation fraction in [0, 1], gated by Sun visibility above the limb. Strictly 0 at midday. */
  fraction: number
  /** Direct sunlight multiplier in [ECLIPSE_DIRECT_FLOOR, 1]. Strictly 1 when fraction === 0. */
  directScale: number
  /** Sun shadow strength multiplier in [0, 1]. Strictly 1 when fraction === 0, 0 at totality. */
  shadowScale: number
  /** Midday solar glare / post shafts / flare / ice-halo multiplier in [0, 1]. Strictly 1 when fraction === 0. */
  glareScale: number
  /** Scattered daytime sky brightness multiplier in [ECLIPSE_SKY_FLOOR, 1]. Strictly 1 when fraction === 0. */
  skyScale: number
  /** Upper-sky zenith twilight deepening amount in [0, 1]. Strictly 0 when fraction === 0. */
  zenithDeepen: number
  /** 360-degree warm eclipse horizon ring intensity in [0, 1]. Strictly 0 when fraction === 0. */
  horizonRing: number
  /** Star and Milky Way reveal amount in [0, 1] (rises across 0.65..0.98). */
  starReveal: number
  /** World-appropriate aurora reveal amount in [0, 1] (rises across 0.65..0.99). */
  auroraReveal: number
  /** Pearly eclipse corona bloom strength in [0, 1] (rises across 0.72..0.99). */
  coronaStrength: number
  /** Diamond-ring limb sparkle boost in [0, 1] (peaks near 96%..99% occultation, 0 at 0 and 1.0). */
  diamondRing: number
  /** Playable twilight ambient floor weight in [0, 1]. */
  twilightFloor: number
  /** Drawn angular radius (radians) of the primary occulting disc, or 0 when fraction === 0. */
  occulterRadius: number
  /** ID of the primary occulting body, if any. */
  bodyId?: string
}

export function createEclipseResponse(): EclipseResponse {
  return {
    fraction: 0,
    directScale: 1,
    shadowScale: 1,
    glareScale: 1,
    skyScale: 1,
    zenithDeepen: 0,
    horizonRing: 0,
    starReveal: 0,
    auroraReveal: 0,
    coronaStrength: 0,
    diamondRing: 0,
    twilightFloor: 0,
    occulterRadius: 0,
    bodyId: undefined,
  }
}

/** Reset an EclipseResponse in place to exact zero-eclipse midday defaults. */
export function clearEclipseResponse(out: EclipseResponse): EclipseResponse {
  out.fraction = 0
  out.directScale = 1
  out.shadowScale = 1
  out.glareScale = 1
  out.skyScale = 1
  out.zenithDeepen = 0
  out.horizonRing = 0
  out.starReveal = 0
  out.auroraReveal = 0
  out.coronaStrength = 0
  out.diamondRing = 0
  out.twilightFloor = 0
  out.occulterRadius = 0
  out.bodyId = undefined
  return out
}

/**
 * Evaluate smooth, monotonic solar-eclipse totality curves from raw geometric occultation
 * fraction [0, 1], the Sun's angular clearance above the planet's limb (radians), and the
 * primary occulter's drawn angular radius (radians).
 *
 * When the Sun is below the planet's limb or no body overlaps it, returns exact midday defaults.
 */
export function evaluateSolarEclipse(
  rawFraction: number,
  sunClearance = 1,
  occulterRadius = 0,
  bodyId?: string,
  out: EclipseResponse = createEclipseResponse(),
): EclipseResponse {
  const raw = Number.isFinite(rawFraction) ? clamp(rawFraction, 0, 1) : 0
  const clearance = Number.isFinite(sunClearance) ? sunClearance : 1
  const sunVisible = smoothstep(-0.02, 0.03, clearance)
  const f = raw * sunVisible
  if (!(f > 1e-6)) return clearEclipseResponse(out)

  const open = 1 - f
  out.fraction = f
  out.directScale = ECLIPSE_DIRECT_FLOOR + (1 - ECLIPSE_DIRECT_FLOOR) * Math.pow(open, 1.35)
  out.shadowScale = (1 - smoothstep(0.75, 0.98, f)) * (0.25 + 0.75 * open)
  out.glareScale = Math.pow(open, 1.15) * (1 - smoothstep(0.92, 0.995, f))
  out.skyScale = ECLIPSE_SKY_FLOOR + (1 - ECLIPSE_SKY_FLOOR) * (0.35 * open + 0.65 * Math.pow(open, 2.4))
  out.zenithDeepen = smoothstep(0.30, 0.98, f)
  out.horizonRing = smoothstep(0.45, 0.98, f)
  out.starReveal = smoothstep(ECLIPSE_STAR_FROM, ECLIPSE_STAR_TO, f)
  out.auroraReveal = smoothstep(ECLIPSE_AURORA_FROM, ECLIPSE_AURORA_TO, f)
  out.coronaStrength = smoothstep(ECLIPSE_CORONA_FROM, ECLIPSE_CORONA_TO, f)
  out.diamondRing = smoothstep(0.86, 0.965, f) * (1 - smoothstep(0.988, 1.0, f))
  out.twilightFloor = smoothstep(0.55, 0.98, f)
  out.occulterRadius = Number.isFinite(occulterRadius) && occulterRadius > 0 ? occulterRadius : 0
  out.bodyId = bodyId
  return out
}

/**
 * Omnidirectional 360-degree warm eclipse horizon glow radiance (linear RGB), blended with
 * the world's twilight hue so alien atmospheres stay true while Earthlike/Glacial worlds ring
 * the horizon in warm golden-apricot twilight. Strictly [0, 0, 0] when horizonRing === 0 or air === 0.
 */
export function eclipseHorizonColor(
  horizonRing: number,
  airVis: number,
  worldTwilightTint: Readonly<RGB>,
  out: RGB = [0, 0, 0],
): RGB {
  const w = (Number.isFinite(horizonRing) ? clamp(horizonRing, 0, 1) : 0)
    * (Number.isFinite(airVis) ? clamp(airVis, 0, 1) : 0)
    * ECLIPSE_HORIZON_LEVEL
  if (!(w > 1e-6)) {
    out[0] = 0; out[1] = 0; out[2] = 0
    return out
  }
  for (let i = 0; i < 3; i++) {
    const tw = Number.isFinite(worldTwilightTint[i]) ? Math.max(0, worldTwilightTint[i]) : 1
    out[i] = (ECLIPSE_HORIZON_WARM[i] * 0.65 + tw * 0.35) * w
  }
  return out
}

/**
 * Playable eclipse-twilight hemisphere ambient fill (linear RGB) so totality remains deeply
 * atmospheric without crushing snow, terrain, or vehicles to unplayable pitch black.
 * Strictly [0, 0, 0] when twilightFloor <= 0.
 */
export function eclipseTwilightAmbientFill(
  twilightFloor: number,
  liveExposure: number,
  naturalExposed: number,
  nightSkyFill = 0.38,
  out: RGB = [0, 0, 0],
): RGB {
  const w = Number.isFinite(twilightFloor) ? clamp(twilightFloor, 0, 1) : 0
  if (!(w > 1e-6)) {
    out[0] = 0; out[1] = 0; out[2] = 0
    return out
  }
  const target = ECLIPSE_TWILIGHT_EXPOSED_TARGET * starlightAlbedoScale(nightSkyFill)
  const gap = target - Math.max(0, Number.isFinite(naturalExposed) ? naturalExposed : 0)
  const deficit = 0.5 * (gap + Math.sqrt(gap * gap + ECLIPSE_TWILIGHT_KNEE * ECLIPSE_TWILIGHT_KNEE))
  const scale = (deficit * w) / (Math.max(Number.isFinite(liveExposure) ? liveExposure : 0.3, 0.05) * ECLIPSE_TWILIGHT_LUM)
  out[0] = ECLIPSE_TWILIGHT_TINT[0] * scale
  out[1] = ECLIPSE_TWILIGHT_TINT[1] * scale
  out[2] = ECLIPSE_TWILIGHT_TINT[2] * scale
  return out
}

/** Live per-frame solar-eclipse state written by Environment.ts and read by PostChain.ts and tools. */
export const eclipseLive: EclipseResponse = createEclipseResponse()

export function resetEclipseLive(): void {
  clearEclipseResponse(eclipseLive)
}

if (typeof window !== 'undefined') Object.assign(window, { __miraEclipse: eclipseLive })
