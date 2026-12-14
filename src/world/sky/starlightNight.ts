/**
 * Uniform starlight night and monotonic dusk/dawn handover (issue #659, beta preview).
 *
 * Replaces variable moonlight (`brightest` moon lottery) with smooth, planet-independent
 * starlight: a gentle, fixed-angle shadowless starlight key (`NIGHT_SKY_DIR`, ~28.5 deg
 * elevation) paired with uniform cool-indigo hemisphere fill that catches twilight as the
 * sun sets so exposed ground luminance eases monotonically from afternoon -> sunset ->
 * twilight -> starry night, and reverses cleanly at dawn with zero blackout trough.
 *
 * Strictly preserves #415's black directional-light swap window (-0.0403 to -0.045): the
 * starlight key starts from 0 only below `MOON_RISE` (-0.045), after sunlight has hit 0.
 *
 * Pure math with zero renderer imports so Environment.ts and tests share one definition.
 */
import { luminance, smoothstep, type RGB } from './skyMath'

const NIGHT_SKY_DIR_LEN = Math.hypot(0.58, 0.48, -0.66)
/** Fixed shadowless starlight key direction (~28.45 deg elevation) for crisp 3D relief at night. */
export const NIGHT_SKY_DIR_X = 0.58 / NIGHT_SKY_DIR_LEN
export const NIGHT_SKY_DIR_Y = 0.48 / NIGHT_SKY_DIR_LEN
export const NIGHT_SKY_DIR_Z = -0.66 / NIGHT_SKY_DIR_LEN

/** Crisp silver-blue directional starlight key tint. */
export const STARLIGHT_KEY_TINT: Readonly<RGB> = [0.68, 0.78, 1.0]
/** Deeper nocturnal blue-indigo starlight sky fill tint for shadow contrast. */
export const STARLIGHT_AMBIENT_TINT: Readonly<RGB> = [0.58, 0.70, 1.0]

export const STARLIGHT_KEY_LUM = luminance(STARLIGHT_KEY_TINT as RGB)
export const STARLIGHT_AMBIENT_LUM = luminance(STARLIGHT_AMBIENT_TINT as RGB)

/**
 * Calibrated exposed ground luminance at full starry night (`sky.starlightBrightness = 1`).
 * Lands cleanly in the owner's locked ~0.45..0.55 range: moody enough for headlights, lava,
 * campfires, aurora and bioluminescence to shine, yet ~3x brighter than the old 0.155 trough
 * and ~3.8x darker than the old 1.87 over-bright moonlight.
 */
export const STARLIGHT_EXPOSED_TARGET = 0.48
/** Half of the full-night ground budget comes from the directional key for 3D terrain relief. */
export const STARLIGHT_KEY_SHARE = 0.50
/** Reference `sun.nightSkyFill` on ordinary worlds (Obsidian raises it for black glass). */
const DEFAULT_NIGHT_SKY_FILL = 0.38
/** Smooth knee width (in exposed ground units) when the twilight fill engages. */
const TWILIGHT_KNEE = 0.035

/** Albedo compensation for dark volcanic-glass worlds like Obsidian (#659, #696); exact 1 on standard worlds. */
export function starlightAlbedoScale(nightSkyFill: number): number {
  const extra = Math.max(0, Math.min(4, nightSkyFill / DEFAULT_NIGHT_SKY_FILL - 1))
  return 1 + 0.55 * extra
}

/**
 * Linear RGB of the fixed-angle shadowless starlight key at night.
 * Returns exact `[0, 0, 0]` whenever `moon <= 0` (`sunY >= MOON_RISE = -0.045`), preserving
 * #415's black directional-light swap window.
 */
export function starlightKeyColor(
  moon: number,
  brightness: number,
  nightExposure: number,
  nightSkyFill = DEFAULT_NIGHT_SKY_FILL,
  out: RGB = [0, 0, 0],
): RGB {
  if (!(moon > 0) || !(brightness > 0)) {
    out[0] = 0; out[1] = 0; out[2] = 0
    return out
  }
  const targetKey = STARLIGHT_EXPOSED_TARGET * STARLIGHT_KEY_SHARE * brightness * starlightAlbedoScale(nightSkyFill)
  const scale = (targetKey * moon) / (Math.max(nightExposure, 0.05) * NIGHT_SKY_DIR_Y * STARLIGHT_KEY_LUM)
  out[0] = STARLIGHT_KEY_TINT[0] * scale
  out[1] = STARLIGHT_KEY_TINT[1] * scale
  out[2] = STARLIGHT_KEY_TINT[2] * scale
  return out
}

/**
 * Linear RGB hemisphere fill added through sunset, twilight and starry night so exposed
 * ground illumination (`liveExposure * (directGround + hemi)`) eases monotonically without
 * dipping during the -2.6 deg directional handover or rebounding into night.
 *
 * Returns exact `[0, 0, 0]` in daytime (above +4.6 deg with air, +12.7 deg in vacuum).
 */
export function starlightAmbientFill(
  sunY: number,
  airVis: number,
  brightness: number,
  liveExposure: number,
  naturalExposed: number,
  nightSkyFill = DEFAULT_NIGHT_SKY_FILL,
  out: RGB = [0, 0, 0],
): RGB {
  if (!(brightness > 0)) {
    out[0] = 0; out[1] = 0; out[2] = 0
    return out
  }
  const air = Math.max(0, Math.min(1, airVis))
  // With air, Preetham sky sustains daylight past +4.6 deg; in vacuum, fixed-exposure sunlight
  // approaches the starlight floor around +11.5 deg so the bridge is already ready by then.
  const startY = 0.08 + 0.24 * (1 - air)
  const endY = -0.035 * air + 0.20 * (1 - air)
  const twilight = smoothstep(startY, endY, sunY)
  if (!(twilight > 0)) {
    out[0] = 0; out[1] = 0; out[2] = 0
    return out
  }
  // Gently slope the floor from ~1.12x at sunset (+2.3 deg) to 1.00x at twilight/night (-2.6 deg)
  // so 0 deg (~0.51) never dips below full starry night (~0.48).
  const baseTarget = STARLIGHT_EXPOSED_TARGET * brightness * starlightAlbedoScale(nightSkyFill)
  const sunsetLift = 1 + 0.12 * smoothstep(-0.045, 0.04, sunY)
  const targetExposed = baseTarget * sunsetLift
  const gap = targetExposed - Math.max(0, naturalExposed)
  // Smooth C-infinity knee avoids any brightness kink as natural sky light meets the floor.
  const deficit = 0.5 * (gap + Math.sqrt(gap * gap + TWILIGHT_KNEE * TWILIGHT_KNEE))
  const addedExposed = deficit * twilight
  const scale = addedExposed / (Math.max(liveExposure, 0.05) * STARLIGHT_AMBIENT_LUM)
  out[0] = STARLIGHT_AMBIENT_TINT[0] * scale
  out[1] = STARLIGHT_AMBIENT_TINT[1] * scale
  out[2] = STARLIGHT_AMBIENT_TINT[2] * scale
  return out
}
