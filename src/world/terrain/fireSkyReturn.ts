/**
 * How much of its sky Fire's black glass gives back. The game's ground takes it from the light round the
 * player (fireReflection.ts), the ring's picture from the far world's (arch/farLight.ts). Plain numbers, no renderer.
 */

/** SkyEnvironmentMap scales the scene map by .15. Restore its radiance for the glass reflection only. The diffuse sky keeps the scene intensity. */
export const FIRE_REFLECTION = 1 / .15

/** The night's or the day's light as `skyAccessLight` counts it: luminances over pi, and `night` from 0 to 1. */
export interface FireSky { sky: number; bounce: number; night: number; groundLight: number }

/** At low sun the shaded side sees mostly the opposite bank in the mirror direction. Unresolved facets still catch the open hemisphere. */
export const fireSkyReturn = ({ sky, bounce, night, groundLight }: FireSky): number =>
  Math.min(.25, sky + bounce) * (1 - night) + groundLight * 1.58 * night

/**
 * One channel of what the sky map holds below Fire's horizon by day (`lightRig.ts` `mirroredGround`, #1813): the light its
 * ground sends back of the sun and the sky on it, and `day` 0 the fill that the hemisphere light has there. `up`: the sun's height.
 */
export const mirroredGroundLight = (fill: number, albedo: number, sun: number, up: number, sky: number, day: number): number =>
  fill + (albedo * (sun * up + sky) / Math.PI - fill) * day
