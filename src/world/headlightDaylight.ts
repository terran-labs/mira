import type { Color, Scene } from 'three/webgpu'

/** Twilight auto-on thresholds (#549 Option B): lamps ramp in smoothly across golden hour / dusk. */
const SUN_FULL = 0.068
const SUN_START = 0.215
const GROUND_FULL = 0.09
const GROUND_START = 0.25

function luminance(color: Color): number {
  return 0.2126 * color.r + 0.7152 * color.g + 0.0722 * color.b
}

/** Exposed irradiance on level ground. The horizon guard makes twilight sky glow
 * unable to hold the lamps off after the sun sets, including on airless worlds. */
export function daylightToHeadlights(sunY: number, direct: Color, ambient: Color, exposure: number): number {
  if (sunY <= SUN_FULL) return 1
  const sunTerm = (sunY - SUN_FULL) / (SUN_START - SUN_FULL)
  const ground = (luminance(direct) * sunY + luminance(ambient)) * exposure
  const groundTerm = (ground - GROUND_FULL) / (GROUND_START - GROUND_FULL)
  if (groundTerm <= 0) return 1
  const minTerm = groundTerm < sunTerm ? groundTerm : sunTerm
  if (minTerm >= 1) return 0
  return 1 - minTerm * minTerm * (3 - 2 * minTerm)
}

export function headlightLevel(scene: Scene): number {
  return scene.userData.headlightLevel ?? 0
}
