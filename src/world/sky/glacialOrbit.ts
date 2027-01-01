/** Glacial's distant light and high ice clouds. All lengths here are in drawn planet radii. */
import { smoothstep } from './skyMath'

export const TWILIGHT_START = -0.47
export const TWILIGHT_END = 0.52
export const SEA_NIGHT = [0.013, 0.037, 0.096] as const
export const SEA_DAY = [0.052, 0.119, 0.205] as const
export const AURORA_TOP = 1.085

/** Start above tall terrain. Flight changes the drawn radius as the camera climbs. */
export function orbitalShare(height: number, radius: number): number {
  return radius > 0 ? smoothstep(0.35, 1.35, height / radius) : 0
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
