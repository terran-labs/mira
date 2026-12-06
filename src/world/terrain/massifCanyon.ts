import { perlin } from './noise'

/** Lateral wander in metres, measured to the left of the caldera's downstream axis. */
export function canyonOffset(distance: number, radius: number, seed: number): number {
  const t = distance / radius
  return Math.min(distance, radius) * (0.12 * perlin(t * 2.8, 0.37, seed) + 0.04 * perlin(t * 6, 0.73, seed))
}
