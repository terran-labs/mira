/**
 * Shape and self-shadow of the low cloud deck (#954, after #859): the numbers behind five settings that
 * cloudStrata.ts reads, all 0 by default, and at 0 the deck is the deck it was.
 *
 * The owner, 23 December 2026, shown three looks tuned from the settings there were: "None is enough: build
 * real billow detail into the shapes". The deck read as flat for three reasons, none of them noise:
 *
 *   mist   Alpine's deck has a density of 0.16. A sight line went some 160 m into a cloud 200 m thick before
 *          it was mostly absorbed, so a fold 30 m deep was averaged with everything behind it. `cloudBody`
 *          makes the body of a thin deck solid enough to have a surface.
 *   fill   In Alpine's daylight an even cream floor was laid over whatever the march had shaded, up to
 *          64 percent of it inside a body, and the lit cloud above bled light into every base.
 *          `cloudSelfShadow` takes most of both away.
 *   taps   The nearest sun tap stood 40 m off, and cloud was all or nothing to it. With `cloudSelfShadow`
 *          it stands 18 m off and sees how deep it is, so shade grades over a head.
 *
 * `cloudBillowDomes` and `cloudBillowLumps` move the surface itself. Both use the channels of the one shape
 * read a sample already makes, so the sun taps see the same heads and lumps the eye does and they shade each
 * other. No setting here adds a texture read, a step, a pass or a texture.
 */

/** Density a cloud's body is raised to with cloudBody at 1: a sight line is mostly absorbed in about 25 m. */
export const BODY_DENSITY = 1
/** A deck thinner than this is on its way to no cloud at all, and takes only its share of the body. */
const BODY_FADE = 0.1

/**
 * The deck's density with `body` (0 to 1) of post.cloudBody. Never less than the deck had, so a planet whose
 * air already makes heavy cloud (Mire) gets no heavier, and none where there is none.
 */
export function cloudBodyDensity(density: number, body: number, air = 1): number {
  if (!(density > 0) || !(body > 0)) return density
  const solid = BODY_DENSITY * Math.max(0, Math.min(1, air)) * Math.min(1, density / BODY_FADE)
  return density + Math.max(0, solid - density) * Math.min(1, body)
}

/**
 * How far the settings move what a sample must clear to be cloud. The shape rises about 0.1 in 7 m, and
 * nearly all of each cell channel lies between 0.33 and 0.65, so these are heads and lumps of 10 to 20 m.
 * DOME_MIDDLE: a cell value over this grows a head, under it sinks a fold. BASE_FILL widens a cloud's foot
 * so its base is one flat floor under the heads.
 */
export const DOME_CUT = 1.3, DOME_MIDDLE = 0.6, BASE_FILL = 0.1, LUMP_CUT = 1.6, LUMP_MIDDLE = 0.48
/** The two finer cell sizes (60 m and 30 m) in a lump. */
export const LUMP_WEIGHTS = [0.6, 0.4] as const

/** Cell sizes that make a fold, and the values between which a sample goes from the bottom of one to open. */
export const FOLD_WEIGHTS = [0.45, 0.35, 0.2] as const, FOLD_FROM = 0.38, FOLD_TO = 0.6

/** With self-shadow, how much deeper than its own edge a sun tap must be to count in full. */
export const SHADE_SOFT = 0.2
/** Two sun taps, [how far, how much of the way it stands for], with self-shadow at 0 and at 1. Each pair sums to 3. */
export const TAPS_TWO = [[0.6, 1.2], [2.1, 1.8]] as const, TAPS_TWO_NEAR = [[0.28, 0.8], [1.5, 2.2]] as const
/** Most that self-shadow takes: the sky's and the sun's light in a fold, the light in a base, the lit body's
 * bleed into it, the ground's glow, and the even daylight fill. And what it gives a sunlit head. */
export const FOLD_SKY = 0.6, FOLD_SUN = 0.55, BASE_DARK = 0.5, BLEED_LESS = 0.8, UNDER_LESS = 0.35, FILL_LESS = 0.9, HEAD_GAIN = 0.5

/** The silver edge: how forward its light is, its cap and its strength against the sun's. */
export const RIM_PHASE = 0.72, RIM_CAP = 8, RIM_GAIN = 0.07
