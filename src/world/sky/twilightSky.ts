/**
 * The sky's colour round sunset and sunrise, as plain numbers: what the ozone takes and the planet's shadow shows.
 * Shared by the dome's shader nodes (atmoOptics.ts) and by a far world's sky, which is worked out without a renderer
 * (arch/farWorld.ts, #993). No three.js here.
 */
type RGB = readonly [number, number, number]
const rgb = (component: (i: 0 | 1 | 2) => number): RGB => [component(0), component(1), component(2)]
export const clamp01 = (x: number) => Math.max(0, Math.min(1, x))
export function smooth(a: number, b: number, x: number): number {
  const t = clamp01((x - a) / (b - a))
  return t * t * (3 - 2 * t)
}
export const TW = [-0.26, -0.14, 0.025, 0.19] as const
export const twilightOpticsWeight = (sunY: number) => smooth(TW[0], TW[1], sunY) * (1 - smooth(TW[2], TW[3], sunY))

// Broad linear RGB approximation to Chappuis absorption in the orange/yellow.
// The finite thickness of the ozone layer bounds the grazing column at the horizon.
export const OZONE: RGB = [1.02, 0.84, 0.095]
export const SHADOW: RGB = [0.45, 0.50, 0.75]
// Even where the underlying antisolar sky is almost black, the shadow contains
// scattered blue skylight. Warm backscatter emerges gradually at its upper edge.
export const INDIGO: RGB = [0.009, 0.014, 0.040]
export const ROSE: RGB = [0.108, 0.045, 0.060]
export const BELT = [-0.063, 0.033, 0.32] as const
export function twilightSky(base: RGB, ray: RGB, sun: RGB, strength: number): RGB {
  const w = clamp01(strength) * twilightOpticsWeight(sun[1])
  if (!w) return base
  const horizon = smooth(-0.045, 0.018, ray[1])
  const az = ray[0] * sun[0] + ray[2] * sun[2]
  const sunward = smooth(0, 0.85, az) * (1 - smooth(0.03, 0.50, ray[1]))
  const path = 0.14 / Math.sqrt(sun[1] ** 2 + 0.017) * (0.18 + 0.82 * smooth(0.01, 0.78, ray[1])) * (1 - 0.86 * sunward)
  const anti = smooth(0.10, 0.88, -az)
  const dep = Math.max(0, -sun[1])
  const top = 0.016 + 1.42 * dep * anti
  const dusk = w * horizon * anti * smooth(-0.015, 0.028, -sun[1])
  const height = ray[1] - top
  const shadow = dusk * (1 - smooth(-0.048, 0.095, height))
  const rose = dusk * smooth(BELT[0], BELT[1], height) * (1 - smooth(BELT[1], BELT[2], height))
  return rgb(i => base[i] * Math.exp(-OZONE[i] * w * horizon * path) * (1 - (1 - SHADOW[i]) * shadow) + INDIGO[i] * shadow + ROSE[i] * rose)
}
