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
  if (!inFront || !Number.isFinite(u) || !Number.isFinite(v)) return 0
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
  if (!Number.isFinite(sunY) || sunY <= -0.03) return 0
  const boost = Number.isFinite(lowSun) ? Math.max(0, lowSun) : 0
  let up: number
  if (sunY >= 0.04) {
    up = 1
  } else {
    const t = (sunY + 0.03) * INV_HORIZON_SPAN
    up = t * t * (3 - 2 * t)
  }
  return boost === 0 ? up : up * (1 + boost * lowSunAmount(sunY))
}

/**
 * How much of the sun rays and lens flare to draw for the scene fog's under-surface blend
 * (src/world/water/underwater.ts: 0 in air, 1 in water or lava, eased across the crossing).
 * Rays are light through air: 1 in air, 0 once the blend reaches `fadeBy`, smooth between.
 */
export function rayDryness(underwater: number, fadeBy = 0.5): number {
  if (!Number.isFinite(underwater) || underwater <= 0) return 1
  const span = Number.isFinite(fadeBy) && fadeBy > 0 ? fadeBy : 0.5
  if (underwater >= span) return 0
  const t = underwater / span
  return 1 - t * t * (3 - 2 * t)
}

/** 1 for a sun near the horizon, 0 once it is high (sin of elevation above about 0.55). */
export function lowSunAmount(sunY: number): number {
  if (!Number.isFinite(sunY)) return 0
  if (sunY <= 0.08) return 1
  if (sunY >= 0.55) return 0
  const t = (sunY - 0.08) * INV_LOW_SUN_SPAN
  return 1 - t * t * (3 - 2 * t)
}

/** How a graph anti-aliases its scene and at what share of the canvas it draws it. */
export interface Antialiasing {
  /** 0 none, 1 temporal upscaling, 2 edge smoothing, 3 the level's own upscaler (post.taauPreset). */
  aaMode: number
  /** The scene's render scale, each way: 1 the whole canvas. */
  taauScale: number
  /** A temporal pass runs. */
  temporalOn: boolean
}

/**
 * The anti-aliasing of a graph. `effects` is whether its tier draws effects; `shedOfEffects` that
 * it is a level's effects shed by the governor (tier 'base' on a level whose own tier draws them).
 *
 * A shed keeps the level's anti-aliasing and render scale (issue 445). They used to go with the
 * effects: a phone drawing its scene at 0.75 of the canvas through the upscaler was sent, by the
 * very step meant to relieve it, to the whole canvas with no anti-aliasing at all: 78% more pixels
 * shaded, and every edge a staircase. A shed must never shade more pixels than what it sheds from.
 */
export function antialiasFor(input: { effects: boolean; shedOfEffects: boolean; debug: number; aaMode: number; temporal: boolean; taauPreset: boolean; taauScale: number; upscaleAlone?: boolean }): Antialiasing {
  const on = (input.effects || input.shedOfEffects) && input.debug === 0
  const raw = on ? Math.max(0, Math.min(3, Math.round(Number(input.aaMode) || 0))) : 0
  // A level with no effects of its own may still draw small and upscale (post.upscaleAlone, #1041).
  const alone = input.upscaleAlone === true && input.debug === 0
  const presetTaau = raw === 0 && (on || alone) && !input.temporal && input.taauPreset
  const aaMode = presetTaau ? 3 : raw
  const isTaau = aaMode === 1 || aaMode === 3
  const scale = Number(input.taauScale)
  const taauScale = isTaau ? Math.max(0.5, Math.min(1, Math.round((Number.isFinite(scale) ? scale : 1) * 20) / 20)) : 1
  return { aaMode, taauScale, temporalOn: isTaau || (on && aaMode === 0 && input.temporal) }
}

/** Pixels the scene pass shades, as a share of the canvas's: the render scale squared. */
export const scenePixelShare = (aa: Antialiasing): number => aa.taauScale * aa.taauScale
