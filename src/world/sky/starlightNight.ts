/**
 * Moonlit night and monotonic dusk/dawn handover (issues #659, #808, #1844).
 *
 * One steady night on every world whatever its moons are doing: a silver-blue directional key 30 deg up
 * (decoupled from real moons, cross-lit from `sun.azimuth` with a gentle ~35 deg nocturnal drift) and a deep
 * cobalt sky fill. `sky.moonlight` is how many times the plain starlight key the moonlight is: from about 3.5 it
 * casts the land's shadow and the cascades', and the fill stays as dark as it was, so shade is deep and lit rock
 * shows its form. At 1 it is the shadowless starlight of #659.
 *
 * Strictly preserves #415's black directional-light swap window (-0.0403 to -0.045): the
 * starlight key starts from 0 only below `MOON_RISE` (-0.045), after sunlight has hit 0.
 *
 * Pure math with zero renderer imports so Environment.ts and tests share one definition.
 */
import { luminance, moonAmount, smoothstep, type RGB, type Vec3 } from './skyMath'

const DEG_TO_RAD = Math.PI / 180
/** Night key elevation: low enough to rake rock and snow, high enough that a valley is not all in one ridge's shadow (#808, #1844). */
export const NIGHT_KEY_ELEVATION_DEG = 30
export const NIGHT_SKY_DIR_Y = Math.sin(NIGHT_KEY_ELEVATION_DEG * DEG_TO_RAD)
const NIGHT_SKY_DIR_H = Math.cos(NIGHT_KEY_ELEVATION_DEG * DEG_TO_RAD)
/** Cross-light azimuth offset relative to the world's solar azimuth, plus slow nocturnal sweep amplitude (deg). */
export const NIGHT_KEY_AZIMUTH_OFFSET_DEG = 125
export const NIGHT_KEY_DRIFT_HALF_DEG = 17.5

const DEFAULT_AZIMUTH_RAD = NIGHT_KEY_AZIMUTH_OFFSET_DEG * DEG_TO_RAD
/** Default unit starlight key direction (30 deg elevation, azimuth 125 deg at midnight). */
export const NIGHT_SKY_DIR_X = Math.cos(DEFAULT_AZIMUTH_RAD) * NIGHT_SKY_DIR_H
export const NIGHT_SKY_DIR_Z = Math.sin(DEFAULT_AZIMUTH_RAD) * NIGHT_SKY_DIR_H

/**
 * Deterministic unit direction for the night key (#808).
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

/** Silver-blue of the night's directional light (#1844). */
export const STARLIGHT_KEY_TINT: Readonly<RGB> = [0.40, 0.64, 1.0]
/** Indigo of the fill through dusk, while it still carries all the ground's light (#808). */
export const STARLIGHT_AMBIENT_TINT: Readonly<RGB> = [0.26, 0.36, 0.62]
/** Cobalt the fill settles to once the moonlight has taken over: what colours the night's shade (#1844). */
export const MOONLIT_AMBIENT_TINT: Readonly<RGB> = [0.10, 0.22, 0.72]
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

/**
 * Calibrated exposed ground luminance at full starry night (`sky.starlightBrightness = 1`).
 * Lands cleanly in the owner's locked ~0.45..0.55 range while dedicating 78% of flat-ground
 * irradiance to the directional key before `sky.moonlight` multiplies it.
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

/** `sky.moonlight` where the air is this thick: thin Martian air takes all of it, and without air the night stays what it was, or it would outshine a low sun there. */
export function moonlightHere(setting: number, airVis: number): number {
  const strength = Number.isFinite(setting) ? Math.max(1, setting) : 1
  return 1 + (strength - 1) * smoothstep(0.02, 0.3, airVis)
}
/**
 * How many times brighter the night's haze is under this moonlight (#1844), so ridges stand apart. Under half of what
 * the ground gains, or the sky behind them pales with it. Fire and its obsidian country keep theirs: their nights had
 * too much fog already (#683).
 */
export function moonlitHaze(moonlight: number, moon: number, look: number): number {
  return look === 0 || look === 5 ? 1 : 1 + (Math.max(1, moonlight) - 1) * 0.4 * Math.max(0, Math.min(1, moon))
}
/** Share of a full shadow this moonlight casts: none for plain starlight, all of it from 3.5 times. */
export function moonShadowShare(moonlight: number): number {
  return Math.max(0, Math.min(1, (moonlight - 1) / 2.5))
}
/**
 * How much of the sky's own light is left in the shade of a moonlit night, where the plain night has 1 (#1844). The owner,
 * 31 December 2026: "What if we go as soft and we decrease the minimum brightness to add more relief for the terrain?"
 * The minimum alone hardly showed, because this light filled the shade before it.
 */
export const MOONLIT_SHADE = 0.7
export function moonlitShade(moonlight: number, night = 1): number {
  return 1 - (1 - MOONLIT_SHADE) * moonShadowShare(moonlight) * Math.max(0, Math.min(1, night))
}
/**
 * How much of the ground's least brightness (light.nightGroundMinimum) is left on a moonlit night. Whole, it is as bright
 * as dark turf in the moonlight itself, and a hill's shadow on a meadow did not show (#1844). The night is read by the
 * moon now, and the minimum only keeps its shade from black. A third of it, tried first, left Alpine's woods and meadows
 * black at 4 to 5 of 255; two thirds leaves them 8 to 10, where the plain night has 12.
 */
export const MOONLIT_LEAST = 2 / 3
/**
 * The share of the moon's light that foliage is credited with when its night minimum is worked out: the plain night's.
 * A crown is counted as level ground, and the side the moon does not reach has none of what moonlight adds there, so
 * with all of it counted the dark side of a wood stood at 3 of 255 (#1844).
 */
export const moonlitLeafShare = (moonlight: number): number => 1 / Math.max(1, moonlight)
export const moonlitLeast = (moonUp: number): number => 1 - (1 - MOONLIT_LEAST) * Math.max(0, Math.min(1, moonUp))
/**
 * What the moonlight adds to open level ground, in units of the plain night's whole light. Black glass is lit harder
 * already (`starlightAlbedoScale`) and takes that much less of it.
 */
function moonlightAdds(moonlight: number, nightSkyFill: number): number {
  return STARLIGHT_KEY_SHARE * Math.max(0, moonlight - 1) / starlightAlbedoScale(nightSkyFill)
}

/**
 * Linear RGB of the night's directional light, `moonlight` times the plain starlight key (`moonlightHere`).
 * Returns exact `[0, 0, 0]` whenever `moon <= 0` (`sunY >= MOON_RISE = -0.045`), preserving
 * #415's black directional-light swap window.
 */
export function starlightKeyColor(
  moon: number,
  brightness: number,
  nightExposure: number,
  nightSkyFill = DEFAULT_NIGHT_SKY_FILL,
  out: RGB = [0, 0, 0],
  moonlight = 1,
): RGB {
  if (!(moon > 0) || !(brightness > 0)) {
    out[0] = 0; out[1] = 0; out[2] = 0
    return out
  }
  const targetKey = STARLIGHT_EXPOSED_TARGET * brightness * (STARLIGHT_KEY_SHARE * starlightAlbedoScale(nightSkyFill) + moonlightAdds(moonlight, nightSkyFill))
  const scale = (targetKey * moon) / (Math.max(nightExposure, 0.05) * NIGHT_SKY_DIR_Y * STARLIGHT_KEY_LUM)
  out[0] = STARLIGHT_KEY_TINT[0] * scale
  out[1] = STARLIGHT_KEY_TINT[1] * scale
  out[2] = STARLIGHT_KEY_TINT[2] * scale
  return out
}

/**
 * Linear RGB hemisphere fill added through sunset, twilight and starry night so exposed
 * ground illumination (`liveExposure * (directGround + hemi)`) eases monotonically without
 * dipping during the -2.6 deg directional handover or rebounding into night. Until the moonlight is up it
 * holds the ground at the level the moonlight will reach, then gives way to it: the ground keeps its level and
 * the shade goes dark.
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
  moonlight = 1,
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
  const plain = starlightAlbedoScale(nightSkyFill), shade = 1 - (1 - moonlitShade(moonlight)) * (1 - STARLIGHT_KEY_SHARE)
  const baseTarget = STARLIGHT_EXPOSED_TARGET * brightness * (plain * shade + moonlightAdds(moonlight, nightSkyFill))
  const sunsetLift = 1 + 0.12 * smoothstep(-0.045, 0.04, sunY)
  const targetExposed = baseTarget * sunsetLift
  const gap = targetExposed - Math.max(0, naturalExposed)
  // Scale the C-infinity smoothing knee with brightness so moody low night levels (0.25) do not
  // inflate ambient fill and flatten the 78/22 key-to-fill contrast ratio (#808).
  const knee = TWILIGHT_KNEE * Math.min(1, Math.max(0.15, brightness))
  const deficit = 0.5 * (gap + Math.sqrt(gap * gap + knee * knee))
  const addedExposed = deficit * twilight
  const cobalt = moonAmount(sunY) * moonShadowShare(moonlight)
  for (let i = 0; i < 3; i++) out[i] = STARLIGHT_AMBIENT_TINT[i] + (MOONLIT_AMBIENT_TINT[i] - STARLIGHT_AMBIENT_TINT[i]) * cobalt
  const scale = addedExposed / (Math.max(liveExposure, 0.05) * luminance(out))
  out[0] *= scale
  out[1] *= scale
  out[2] *= scale
  return out
}
