/**
 * Dim light: one rule for how every natural surface shows the sky's light from sunset to dawn (#1156).
 *
 * The owner, 24 December 2026, of Alpine at sunset and twilight: broadleaf trees glowed green in front
 * of conifers crushed to black, beside a cliff that stayed bright. All three stood in the same light.
 * What split them was the display. At dusk everything outdoors sits in the toe of the tone curve and
 * under the shoulder of the world's contrast grade, where a difference in paint is raised to about
 * its square: on Alpine, surfaces reflecting 4% and 30% show about 3 to 1 at noon and 19 to 1 at sunset.
 *
 * So as the light goes, a surface's own paint is drawn toward the world's ground by a power. For a
 * reflectance `c` and the ground's, `ref`, the light it receives is multiplied by (ref / c) ^ exponent.
 * Ground stays at the night level the owner chose (#715), pale leaves and rock come down and dark needles
 * come up. Hue and order are kept: what is paler by day is paler at night. The power also evens out the
 * grain inside one surface, so rock and ground, whose look is their grain, take half of it.
 *
 * It is on the sky's light and the sun's or the starlight key's only (terminatorNodes.ts), so headlights,
 * lamps, lava and anything that glows still show true colours. By day the exponent is 0.
 *
 * Plain numbers here, shared by Environment.ts, the shader nodes and the tests.
 */
import { defineParam } from '../../../shared/params'
import { luminance, smoothstep, type RGB } from './skyMath'

export const lightDimContrast = defineParam({
  id: 'light.dimContrast', label: 'Dusk and night: how far paint contrast is evened out', group: 'Light', scope: 'client',
  default: 0.5, min: 0, max: 0.8, step: 0.05,
})
/**
 * How much of the outdoor ground minimum stays on by day (#1080): dark grass in a hill's shade was nearly black under
 * a bright morning sky, and darker than the same grass at dusk. It is a least brightness and the sun counts toward it,
 * so sunlit ground does not move. 0 is the light before this, by the same shaders.
 */
export const lightDayShade = defineParam({
  id: 'light.dayShade', label: 'Day: least brightness of ground in a hill\'s shade', group: 'Light', scope: 'client',
  default: 0, min: 0, max: 1, step: 0.05,
})

/** Sun heights (sine) between which the rule fades in: none above about 11.5 degrees, all of it at sunset. */
export const DIM_FROM = 0.2
export const DIM_FULL = 0
/**
 * Sun heights (sine) over which the outdoor ground minimum arrives where there is air (#1151):
 * light.dayShade above ~20 degrees (at 0 noon and afternoon stay untouched and daytime shaders skip the floor
 * branch), full strength by ~9.2 degrees so hill shadows never drop a dark meadow below its 21:00 night level.
 */
export const DUSK_FLOOR_FROM = 0.34
export const DUSK_FLOOR_FULL = 0.16
/**
 * Gentle twilight carry above the 21:00 night floor while the sun is still near or above the horizon
 * under a bright sky, easing smoothly to 1.0 by -4.6 deg (civil twilight) so 21:00 night stays
 * bit-for-bit identical (#715, #1151).
 */
export const DUSK_FLOOR_SKY_CARRY = 0.16
/** Sun height (sine) below which the twilight sky carry finishes easing back to 1.0 (-4.6 deg). */
export const DUSK_FLOOR_CARRY_END = -0.08
/** The most and least a surface's light is multiplied by, so black paint does not turn grey nor snow go dull. */
export const DIM_GAIN_MAX = 3
export const DIM_GAIN_MIN = 0.5
/** The part of the setting that rock, ground and low cover take, to keep their grain. */
export const DIM_GROUND_PART = 0.5
/** The least reflectance the rule reads, so pure black stays black. */
export const DIM_LEAST = 1 / 256

/** How much of the dim-light rule applies at a sun height: 0 by day, 1 from sunset through the night. */
export function dimAmount(sunY: number): number {
  return Number.isFinite(sunY) ? smoothstep(DIM_FROM, DIM_FULL, sunY) : 0
}

/**
 * Multiplier for the outdoor dusk-to-night ground minimum (`openGroundMinimumRadiance` and
 * `standingMinimumRadiance`, #1151). On airless worlds (`airVis = 0`), follows `dimAmount(sunY)` so
 * daytime crater shadows stay crisp. Where air scatters sky light, arrives before hill shadows
 * can crush dark turf below night and eases monotonically to 1.0 before the -2.6 deg handover.
 * `day` is light.dayShade, the part of it that a high sun leaves on: the minimum only grows from there to dusk.
 */
export function duskGroundFloor(sunY: number, airVis = 1, day = 0): number {
  const night = dimAmount(sunY)
  if (!Number.isFinite(sunY) || !Number.isFinite(airVis)) return night
  const air = smoothstep(0.05, 0.25, airVis)
  if (!(air > 0)) return night
  const arrive = smoothstep(DUSK_FLOOR_FROM, DUSK_FLOOR_FULL, sunY)
  const carry = 1 + DUSK_FLOOR_SKY_CARRY * smoothstep(DUSK_FLOOR_CARRY_END, 0.12, sunY)
  const byDay = day > 0 ? Math.min(1, day) : 0
  return Math.max(night, air * (byDay + (carry - byDay) * arrive))
}

/**
 * How much of the sun counts toward the ground minimum: all of it while the minimum is light.dayShade's, none once
 * dusk has brought its own (#1151), which sunlit ground takes too. 0 with the setting off.
 */
export function daySunCounted(sunY: number, day: number): number {
  return day > 0 && Number.isFinite(sunY) ? 1 - smoothstep(DUSK_FLOOR_FROM, DUSK_FLOOR_FULL, sunY) : 0
}

/** What the light on a surface of this reflectance is multiplied by. */
export function dimGain(reflectance: number, reference: number, exponent: number): number {
  if (!(exponent > 0) || !(reference > 0) || !Number.isFinite(reflectance)) return 1
  const g = Math.pow(reference / Math.max(reflectance, DIM_LEAST), exponent)
  return Math.min(DIM_GAIN_MAX, Math.max(DIM_GAIN_MIN, g))
}

/** A linear colour as the dim light shows it. */
export function dimAlbedo(c: Readonly<RGB>, reference: number, exponent: number): RGB {
  const g = dimGain(luminance(c as RGB), reference, exponent)
  return [c[0] * g, c[1] * g, c[2] * g]
}

/**
 * The share of a world's palette mean that its drawn ground reflects, cover, grain and hollows included.
 * It sets the tone that holds still.
 */
export const DIM_GROUND_SHARE = 0.5

/** The world's reference reflectance from its ground palette (linear colours). */
export function dimReference(groundLight: Readonly<RGB>, groundDark: Readonly<RGB>): number {
  return Math.max(0.01, DIM_GROUND_SHARE * 0.5 * (luminance(groundLight as RGB) + luminance(groundDark as RGB)))
}

/**
 * The radiance a matt surface standing on the ground shows of the sky's light: its paint under the rule in
 * `light` (radiance per reflectance), and never less than its share of `minimum`, the radiance of the ground's
 * night minimum seen edge-on. The same arithmetic as dimMinimumLight (dimLightNodes.ts).
 */
export function dimShown(reflectance: number, light: number, minimum: number, reference: number, exponent: number): number {
  const paint = reflectance * dimGain(reflectance, reference, exponent)
  return paint * Math.max(light, minimum / Math.max(paint, reference))
}

/** Set once a frame by Environment.ts; read by dimLightNodes.ts. */
export const dimLight = { exponent: 0, reference: 0.1 }
