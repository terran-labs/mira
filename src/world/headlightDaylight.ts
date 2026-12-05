import type { Color, Scene } from 'three/webgpu'

function luminance(color: Color): number {
  return 0.2126 * color.r + 0.7152 * color.g + 0.0722 * color.b
}

/** Exposed irradiance on level ground. The horizon guard makes twilight sky glow
 * unable to hold the lamps off after the sun sets, including on airless worlds. */
export function daylightToHeadlights(sunY: number, direct: Color, ambient: Color, exposure: number): number {
  const ground = (luminance(direct) * Math.max(0, sunY) + luminance(ambient)) * exposure
  const day = Math.max(0, Math.min(1, (ground - 0.04) / 0.12, (sunY - 0.025) / 0.1))
  return 1 - day * day * (3 - 2 * day)
}

export function headlightLevel(scene: Scene): number {
  return scene.userData.headlightLevel ?? 0
}
