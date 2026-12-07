import type { Color, Scene } from 'three/webgpu'

function luminance(color: Color): number {
  return 0.2126 * color.r + 0.7152 * color.g + 0.0722 * color.b
}

/** Exposed irradiance on level ground. The horizon guard makes twilight sky glow
 * unable to hold the lamps off after the sun sets, including on airless worlds. */
export function daylightToHeadlights(sunY: number, direct: Color, ambient: Color, exposure: number): number {
  if (sunY <= 0.025) return 1
  const sunTerm = (sunY - 0.025) / 0.1
  const ground = (luminance(direct) * sunY + luminance(ambient)) * exposure
  const groundTerm = (ground - 0.04) / 0.12
  if (groundTerm <= 0) return 1
  const minTerm = groundTerm < sunTerm ? groundTerm : sunTerm
  if (minTerm >= 1) return 0
  return 1 - minTerm * minTerm * (3 - 2 * minTerm)
}

export function headlightLevel(scene: Scene): number {
  return scene.userData.headlightLevel ?? 0
}
