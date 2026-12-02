/**
 * Weather sliders. All world scope: wind changes physics, so every client in a room must
 * hold the same values.
 *
 * `weather.storminess` is the master control, calm (0) to gale (1). It scales the wind speed
 * and the gustiness below, which stay available for people who want to tune them apart.
 * Air itself is Terrain Lab's `world.atmosphere` (0 vacuum to 1, set by each planet recipe),
 * read through `atmosphereValue`: 0 turns off wind, its sound and fog together.
 */
import { defineParam, params } from '../../../shared/params'

const w = 'world' as const
const group = 'Weather'

/**
 * Storminess at which the wind speed slider is the summit's mean wind exactly. Above it the
 * wind is stronger, below it calmer, linearly: a gale at 1 is twice the slider.
 */
export const STORMINESS_REFERENCE = 0.5

/**
 * The default: clearly felt near the summit and in a zorb ball, while road-level driving is
 * unchanged (tests/weather/climb.test.ts and steering.test.ts hold it to that). On by default
 * by the owner's wish, relayed by the Foreman on 14 November.
 */
export const RECOMMENDED_STORMINESS = 0.5

export const storminess = defineParam({
  id: 'weather.storminess', label: 'Storminess (calm to gale)', group, scope: w,
  default: RECOMMENDED_STORMINESS, min: 0, max: 1, step: 0.01,
})

/** Mean wind at the summit, m/s, at the reference storminess. */
export const windSpeed = defineParam({
  id: 'weather.windSpeed', label: 'Summit wind (m/s)', group, scope: w,
  default: 16, min: 0, max: 40, step: 0.5,
})

/** 0 steady, 1 very gusty. Scaled up a little by storminess. */
export const gustiness = defineParam({
  id: 'weather.gustiness', label: 'Gustiness', group, scope: w,
  default: 0.5, min: 0, max: 1, step: 0.01,
})

/** Degrees added to the seed's prevailing direction, which also drifts slowly by itself. */
export const windDirection = defineParam({
  id: 'weather.windDirection', label: 'Wind direction (degrees)', group, scope: w,
  default: 0, min: 0, max: 360, step: 1,
})

/** Brightness and moonlit scattering of clouds at night (0 off, 1 default, 2 strong). */
export const nightClouds = defineParam({
  id: 'post.nightClouds', label: 'Night cloud glow', group, scope: w,
  default: 1, min: 0, max: 2, step: 0.05,
})

/** Maximum atmosphere density multiplier supported by `world.atmosphere`. */
export const MAX_ATMOSPHERE = 3

/**
 * The planet's air, 0 vacuum to MAX_ATMOSPHERE dense (1 Earthlike). Terrain Lab
 * registers `world.atmosphere`; until that is on trunk this reads as 1, Earthlike.
 */
export function atmosphereValue(): number {
  const v = params.get('world.atmosphere')?.value
  return typeof v === 'number' ? v : 1
}
