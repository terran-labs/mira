/**
 * Which post pipeline a frame gets. Pure, so tests can drive it.
 *
 *   off   plain renderer.render: post effects switched off, or a quality level without
 *         them. Nothing allocated.
 *   base  colour look, vignette and grain only: one full-screen pass. The level that asks
 *         for it, and where every level lands when the governor's post budget reaches 0.
 *   lite  the look plus whichever effects have a strength above 0, sun shafts at half taps.
 *   full  the same with full shaft taps.
 *
 * The quality level (src/core/quality.ts) decides the tier and, through each effect's
 * strength, which effects exist: a strength of 0 removes that effect from the pipeline. The
 * chain does not second-guess it by device class. Inside a level the governor's eased
 * budget only fades strengths; it creates no pipeline until it reaches 0 and the chain
 * falls to base.
 */
export type PostTier = 'off' | 'base' | 'lite' | 'full'

export interface PostGateInput {
  on: boolean
  /** The tier the current quality level allows (quality.postTier). */
  tier: PostTier
  /** 1 minus the governor's post budget: 0 keeps post effects, 1 has shed them. */
  shed: number
}

export function postTier(input: PostGateInput): PostTier {
  if (!input.on || input.tier === 'off') return 'off'
  if (input.tier === 'base' || input.shed >= 1) return 'base'
  return input.tier === 'lite' ? 'lite' : 'full'
}

/** Whether a tier draws effects at all, beyond the colour look. */
export function drawsEffects(tier: PostTier): boolean {
  return tier === 'lite' || tier === 'full'
}

/** Sun shaft march taps per tier. Quarter resolution, so even 32 is cheap. */
export function shaftTaps(tier: PostTier): number {
  return tier === 'full' ? 48 : tier === 'lite' ? 24 : 0
}

const INV_SCREEN_SPAN = 1 / (1.1 - 0.5)
const INV_HORIZON_SPAN = 1 / (0.04 - -0.03)
const INV_LOW_SUN_SPAN = 1 / (0.55 - 0.08)

/**
 * How visible the sun is for shafts and flare, 0 to 1, from where it lands on screen.
 * `uv` is the sun's position in 0..1 screen space and `inFront` whether it is in front of
 * the camera. Shafts still fan in from a sun just off screen, so the fade runs past the edge.
 */
export function sunScreenFade(u: number, v: number, inFront: boolean): number {
  if (!inFront) return 0
  const du = u - 0.5, dv = v - 0.5
  const au = du < 0 ? -du : du, av = dv < 0 ? -dv : dv
  const edge = au > av ? au : av
  if (edge <= 0.5) return 1
  if (edge >= 1.1) return 0
  const t = (edge - 0.5) * INV_SCREEN_SPAN
  return 1 - t * t * (3 - 2 * t)
}

/**
 * Sun height factor: 0 below the horizon, rising to 1 just above it, then boosted at low
 * sun by `lowSun` (0 none) so golden hour gets the strongest rays.
 */
export function sunHeightFactor(sunY: number, lowSun: number): number {
  if (sunY <= -0.03) return 0
  let up: number
  if (sunY >= 0.04) {
    up = 1
  } else {
    const t = (sunY + 0.03) * INV_HORIZON_SPAN
    up = t * t * (3 - 2 * t)
  }
  return lowSun === 0 ? up : up * (1 + lowSun * lowSunAmount(sunY))
}

/**
 * How much of the sun rays and lens flare to draw for the scene fog's under-surface blend
 * (src/world/water/underwater.ts: 0 in air, 1 in water or lava, eased across the crossing).
 * Rays are light through air: 1 in air, 0 once the blend reaches `fadeBy`, smooth between.
 */
export function rayDryness(underwater: number, fadeBy = 0.5): number {
  if (underwater <= 0) return 1
  if (underwater >= fadeBy) return 0
  const t = underwater / fadeBy
  return 1 - t * t * (3 - 2 * t)
}

/** 1 for a sun near the horizon, 0 once it is high (sin of elevation above about 0.55). */
export function lowSunAmount(sunY: number): number {
  if (sunY <= 0.08) return 1
  if (sunY >= 0.55) return 0
  const t = (sunY - 0.08) * INV_LOW_SUN_SPAN
  return 1 - t * t * (3 - 2 * t)
}
