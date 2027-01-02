/** Glacial's distant light and high ice clouds. All lengths here are in drawn planet radii. */
import { smoothstep } from './skyMath'

export const TWILIGHT_START = -0.72
export const TWILIGHT_END = 0.57
export const SEA_NIGHT = [0.004, 0.012, 0.048] as const
export const SEA_DAY = [0.018, 0.068, 0.17] as const
export const AURORA_TOP = 1.055

/** Measure height against the surface radius. The drawn flight radius can grow
 * faster than altitude while climbing. Keep local shading on high roads. */
export function orbitalShare(height: number, surfaceRadius: number, flight = 1): number {
  return surfaceRadius > 0 ? smoothstep(0, 0.20, flight) * smoothstep(0.22, 2.13, height / surfaceRadius) : 0
}

/** The lead lips stop resolving during initial ascent, well before orbital light.
 * Flight progress includes clearance above local ground, even on a high road. */
export function shoreVisibility(flight: number): number {
  return 1 - smoothstep(0.003, 0.075, flight)
}

export function polarEmission(activity: number, strength: number, orbit: number): number {
  return 0.095 * smoothstep(0.06, 1, activity) * Math.min(1, Math.max(0, strength * orbit))
}

export function orbitalSea(sunHeight: number) {
  const day = smoothstep(TWILIGHT_START, TWILIGHT_END, sunHeight)
  return SEA_NIGHT.map((v, i) => v + (SEA_DAY[i] - v) * day)
}

/** The flame takes over a smaller fraction of a pixel as the camera leaves camp. */
export function hearthVisibility(height: number, distance: number) {
  return smoothstep(40, 145, height) * smoothstep(0.20, 0.65, height / Math.max(distance, 1))
}

/** Smooth continuous fade (1 -> 0) for Yeti camp structures, lampposts, and festive lights
 * strictly before their hard visibility cutoff (336 m -> 780 m desktop, 189 m -> 439 m mobile). */
export function campFadeFactor(distance: number, cutoff: number): number {
  if (!(cutoff > 0) || !Number.isFinite(distance)) return 0
  return 1 - smoothstep(cutoff * 0.42, cutoff * 0.975, distance)
}

/** Smooth continuous fade (1 -> 0) for camp contact shadows across 50 m -> 75 m before cull. */
export function contactShadowFade(distance: number): number {
  if (!Number.isFinite(distance)) return 0
  return 1 - smoothstep(50, 75, distance)
}

/** Crossfade local campfire snow-spill and wisps (1 -> 0) smoothly across the ascent band
 * where the orbital giant campfire fades in, and before the horizontal camp cutoff. */
export function localFireFade(height: number, distance: number, cutoff: number): number {
  const camp = campFadeFactor(distance, cutoff)
  if (!(camp > 0)) return 0
  const aerial = smoothstep(70, 260, height) * smoothstep(0.20, 0.65, height / Math.max(distance, 1))
  return camp * (1 - aerial)
}

/** Reduce room seconds to a phase before sending a float to the shader. Multi-harmonic
 * convective swell, flame-lick oscillation, and fast crackle with asymmetric upward
 * flares give a lively 24 fps bonfire pulse that replays deterministically at any epoch. */
export function hearthPulse(seconds: number, orbit: number): number {
  if (!(orbit > 0.58) || !Number.isFinite(seconds)) return 1
  const phase = (period: number) => 2 * Math.PI * ((seconds % period) / period)
  const swell = Math.sin(phase(1.51) + 0.29 * Math.sin(phase(3.73)))
  const dance = Math.sin(phase(0.57) + 0.41 * Math.sin(phase(1.29)))
  const crackle = Math.sin(phase(0.31) + 0.37 * Math.sin(phase(0.73)))
  // Real bonfires flare upward more sharply than they dip.
  const raw = 0.5 + 0.5 * (0.44 * swell + 0.38 * dance + 0.18 * crackle)
  const flare = raw * raw * 0.24 - 0.065
  const wave = 0.14 * swell + 0.14 * dance + 0.08 * crackle + flare
  return Math.max(0.62, 1 + smoothstep(0.58, 1, orbit) * wave)
}
