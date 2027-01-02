import type { Color, Scene } from 'three/webgpu'

/** Baseline production thresholds. */
const BASE_SUN_FULL = 0.025
const BASE_SUN_START = 0.125
const BASE_GROUND_FULL = 0.04
const BASE_GROUND_START = 0.16

/**
 * Earlier dusk auto-on thresholds (#549 Option B, calibrated for #659 uniform starlight night):
 * ramps smoothly from +11.5 deg (0.20) to full output at +3.4 deg (0.06), right as #659's
 * monotonic twilight handover begins.
 */
const TWILIGHT_SUN_FULL = 0.06
const TWILIGHT_SUN_START = 0.20
const TWILIGHT_GROUND_FULL = 0.09
const TWILIGHT_GROUND_START = 0.25

function luminance(color: Color): number {
  return 0.2126 * color.r + 0.7152 * color.g + 0.0722 * color.b
}

/** Exposed irradiance on level ground. The horizon guard makes twilight sky glow
 * unable to hold the lamps off after the sun sets, including on airless worlds. */
export function daylightToHeadlights(
  sunY: number,
  direct: Color,
  ambient: Color,
  exposure: number,
  twilightReadability = 0,
): number {
  if (!Number.isFinite(sunY) || !Number.isFinite(exposure)) return 0
  const t = Number.isFinite(twilightReadability) && twilightReadability > 0 ? (twilightReadability < 1 ? twilightReadability : 1) : 0
  const sunFull = BASE_SUN_FULL + (TWILIGHT_SUN_FULL - BASE_SUN_FULL) * t
  const sunStart = BASE_SUN_START + (TWILIGHT_SUN_START - BASE_SUN_START) * t
  const groundFull = BASE_GROUND_FULL + (TWILIGHT_GROUND_FULL - BASE_GROUND_FULL) * t
  const groundStart = BASE_GROUND_START + (TWILIGHT_GROUND_START - BASE_GROUND_START) * t
  if (sunY <= sunFull) return 1
  const sunTerm = (sunY - sunFull) / (sunStart - sunFull)
  const ground = (luminance(direct) * sunY + luminance(ambient)) * exposure
  if (!Number.isFinite(ground)) return 0
  const groundTerm = (ground - groundFull) / (groundStart - groundFull)
  if (groundTerm <= 0) return 1
  const minTerm = groundTerm < sunTerm ? groundTerm : sunTerm
  if (minTerm >= 1) return 0
  return 1 - minTerm * minTerm * (3 - 2 * minTerm)
}

/**
 * Headlights for the dark of a cave (#715): full once the sky access where the camera is has fallen
 * to `CAVE_LAMPS_FULL`, none above `CAVE_LAMPS_START`, so lamps come on walking into a deep cave at
 * noon and go off again at its mouth. The level used is the larger of this and the daylight's.
 */
export const CAVE_LAMPS_START = 0.7
export const CAVE_LAMPS_FULL = 0.35
export function caveToHeadlights(access: number): number {
  if (!Number.isFinite(access)) return 0
  const t = Math.min(1, Math.max(0, (CAVE_LAMPS_START - access) / (CAVE_LAMPS_START - CAVE_LAMPS_FULL)))
  return t * t * (3 - 2 * t)
}

export function headlightLevel(scene: Scene): number {
  return scene.userData.headlightLevel ?? 0
}

/**
 * Live local solar elevation `sin(altitude)` in `[-1, 1]` published by `Environment`,
 * or `null` when no sky or environment is mounted on `scene` (e.g. headless physics tests).
 */
export function solarElevation(scene?: Scene | null): number | null {
  const y = scene?.userData?.sunY
  if (typeof y === 'number' && Number.isFinite(y)) return y
  const children = scene?.children
  if (children) {
    for (let i = 0; i < children.length; i++) {
      const child = children[i] as { sunDirection?: { value?: { y?: number } } }
      const sy = child.sunDirection?.value?.y
      if (typeof sy === 'number' && Number.isFinite(sy)) return sy
    }
  }
  return null
}
