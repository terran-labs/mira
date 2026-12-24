/**
 * Uniform starlight night and monotonic dusk/dawn handover (issues #659, #808).
 *
 * Replaces variable moonlight (`brightest` moon lottery) with shadowless stylized starlight:
 * a raking 19 deg directional key (decoupled from real moons, cross-lit from `sun.azimuth`
 * with a gentle ~35 deg nocturnal drift) paired with deep nocturnal indigo hemisphere fill.
 *
 * Strictly preserves #415's black directional-light swap window (-0.0403 to -0.045): the
 * starlight key starts from 0 only below `MOON_RISE` (-0.045), after sunlight has hit 0.
 *
 * Pure math with zero renderer imports so Environment.ts and tests share one definition.
 */
import { luminance, smoothstep, type RGB, type Vec3 } from './skyMath'

const DEG_TO_RAD = Math.PI / 180
/** Raking night key elevation (19 deg) to carve crisp 3D relief across ridges and cliffs without cast shadows (#808). */
export const NIGHT_KEY_ELEVATION_DEG = 19
export const NIGHT_SKY_DIR_Y = Math.sin(NIGHT_KEY_ELEVATION_DEG * DEG_TO_RAD)
const NIGHT_SKY_DIR_H = Math.cos(NIGHT_KEY_ELEVATION_DEG * DEG_TO_RAD)
/** Cross-light azimuth offset relative to the world's solar azimuth, plus slow nocturnal sweep amplitude (deg). */
export const NIGHT_KEY_AZIMUTH_OFFSET_DEG = 125
export const NIGHT_KEY_DRIFT_HALF_DEG = 17.5

const DEFAULT_AZIMUTH_RAD = NIGHT_KEY_AZIMUTH_OFFSET_DEG * DEG_TO_RAD
/** Default unit starlight key direction (19 deg elevation, azimuth 125 deg at midnight). */
export const NIGHT_SKY_DIR_X = Math.cos(DEFAULT_AZIMUTH_RAD) * NIGHT_SKY_DIR_H
export const NIGHT_SKY_DIR_Z = Math.sin(DEFAULT_AZIMUTH_RAD) * NIGHT_SKY_DIR_H

/**
 * Deterministic unit direction for the shadowless stylized night key (#808).
 * Anchored 125 deg across from `sunAzimuthDeg` with a smooth, 24 h periodic ±17.5 deg
 * (~35 deg total) drift from dusk (18 h) through midnight (0 h) to dawn (6 h).
 */
export function starlightKeyDirection(sunAzimuthDeg: number, hour: number, out: Vec3 = [0, 0, 0]): Vec3 {
  const safeAz = Number.isFinite(sunAzimuthDeg) ? sunAzimuthDeg : 0
  const safeHour = Number.isFinite(hour) ? hour : 0
  const drift = NIGHT_KEY_DRIFT_HALF_DEG * Math.sin(safeHour * (Math.PI / 12))
  const rad = (safeAz + NIGHT_KEY_AZIMUTH_OFFSET_DEG + drift) * DEG_TO_RAD
  out[0] = Math.cos(rad) * NIGHT_SKY_DIR_H
  out[1] = NIGHT_SKY_DIR_Y
  out[2] = Math.sin(rad) * NIGHT_SKY_DIR_H
  return out
}

/** Crisp silver-white directional starlight key tint for sunlit-style nocturnal relief (#808). */
export const STARLIGHT_KEY_TINT: Readonly<RGB> = [0.82, 0.88, 1.0]
/** Deep nocturnal indigo hemisphere fill tint for cool shadow separation (#808). */
export const STARLIGHT_AMBIENT_TINT: Readonly<RGB> = [0.26, 0.36, 0.62]
/** Reduced night hemisphere ground-bounce share so shadows stay grounded instead of flat (#808). */
export const STARLIGHT_GROUND_SHARE = 0.16

/** Subtle biome undertone for the nocturnal hemisphere ground bounce, indexed by `terrain.look`. */
const BIOME_NIGHT_GROUND_TINT: readonly Readonly<RGB>[] = [
  [1.35, 0.72, 0.62], // 0 volcanic: subtle warm ember-basalt under-bounce
  [1.12, 0.96, 0.86], // 1 desert: dusty warm sandstone
  [0.86, 0.94, 1.10], // 2 alpine: crisp slate-blue granite/snow
  [0.84, 1.00, 1.06], // 3 archipelago: marine teal-indigo
  [0.82, 0.96, 1.12], // 4 ice: cold polar ice
  [1.22, 0.72, 0.96], // 5 obsidian: faint magma-violet glass undertone
  [1.14, 0.92, 0.82], // 6 badlands: muted canyon clay
  [0.88, 0.90, 0.96], // 7 moon: neutral dark charcoal regolith
  [0.82, 1.08, 0.90], // 8 swamp: cool moss-jade mist
  [1.16, 0.88, 0.82], // 9 ares: cold rust-slate dust
]

export function starlightGroundTint(look: number): Readonly<RGB> {
  return BIOME_NIGHT_GROUND_TINT[look] ?? BIOME_NIGHT_GROUND_TINT[2]
}

export const STARLIGHT_KEY_LUM = luminance(STARLIGHT_KEY_TINT as RGB)
export const STARLIGHT_AMBIENT_LUM = luminance(STARLIGHT_AMBIENT_TINT as RGB)

/**
 * Calibrated exposed ground luminance at full starry night (`sky.starlightBrightness = 1`).
 * Lands cleanly in the owner's locked ~0.45..0.55 range while dedicating 78% of flat-ground
 * irradiance to the raking directional key (~3.6:1 key-to-fill on level ground, ~10:1 on
 * slopes) so mountains, snow drifts, craters, and vehicles sculpt crisply with zero shadows.
 */
export const STARLIGHT_EXPOSED_TARGET = 0.50
/** Dominant directional key share (78% key / 22% indigo sky fill) for strong 3D nocturnal relief (#808). */
export const STARLIGHT_KEY_SHARE = 0.78
/** Reference `sun.nightSkyFill` on ordinary worlds (Obsidian raises it for black glass). */
const DEFAULT_NIGHT_SKY_FILL = 0.38
/** Smooth knee width (in exposed ground units at brightness = 1) when the twilight fill engages. */
const TWILIGHT_KNEE = 0.035

/** Albedo compensation for dark volcanic-glass worlds like Obsidian (#659, #696); exact 1 on standard worlds. */
export function starlightAlbedoScale(nightSkyFill: number): number {
  const extra = Math.max(0, Math.min(4, nightSkyFill / DEFAULT_NIGHT_SKY_FILL - 1))
  return 1 + 0.55 * extra
}

/**
 * Linear RGB of the shadowless stylized starlight key at night.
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
  // so 0 deg never dips below full starry night.
  const baseTarget = STARLIGHT_EXPOSED_TARGET * brightness * starlightAlbedoScale(nightSkyFill)
  const sunsetLift = 1 + 0.12 * smoothstep(-0.045, 0.04, sunY)
  const targetExposed = baseTarget * sunsetLift
  const gap = targetExposed - Math.max(0, naturalExposed)
  // Scale the C-infinity smoothing knee with brightness so moody low night levels (0.25) do not
  // inflate ambient fill and flatten the 78/22 key-to-fill contrast ratio (#808).
  const knee = TWILIGHT_KNEE * Math.min(1, Math.max(0.15, brightness))
  const deficit = 0.5 * (gap + Math.sqrt(gap * gap + knee * knee))
  const addedExposed = deficit * twilight
  const scale = addedExposed / (Math.max(liveExposure, 0.05) * STARLIGHT_AMBIENT_LUM)
  out[0] = STARLIGHT_AMBIENT_TINT[0] * scale
  out[1] = STARLIGHT_AMBIENT_TINT[1] * scale
  out[2] = STARLIGHT_AMBIENT_TINT[2] * scale
  return out
}
