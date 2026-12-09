/** Keep star radiance steady at the eye when ground exposure changes in vacuum. */
export function starRadiance(stars: number, night: number, air: number, exposure: number) {
  return stars * (night * air + (1 - air) / exposure)
}

/** Hemisphere illumination from unresolved stars and reflected sunlight. */
export function nightAmbient(starlight: number, moon: number, intensity: number, visibleBody: number) {
  return starlight + moon * intensity * 0.04 * (0.08 + 0.92 * visibleBody)
}

type RGB = [number, number, number]
/** Unresolved stars: very faintly cool. */
const STARLIGHT_TINT: Readonly<RGB> = [0.86, 0.92, 1]
/** A lit body's light on the ground: warmer than starlight (owner playtest, 5 December 2026, #326). */
const PLANETSHINE_TINT: Readonly<RGB> = [1, 0.86, 0.7]

export interface AirlessFloorInput {
  /** world.atmosphere, clamped to 0 to 1. */
  air: number
  /** Height of the sun's direction, -1 to 1. */
  sunY: number
  /** The sun's irradiance colour on a face turned to it, 0 at night. */
  sunlight: Readonly<RGB>
  /** The ground's mean albedo, linear. */
  albedo: Readonly<RGB>
  /** Strength of the brightest body in the sky, 0 to 1, 0 when there is none. */
  parent: number
  /** How far night has taken over the direct light, 0 by day to 1 (skyMath moonAmount). */
  moon: number
}
export interface AirlessFloorTune { on: number; starlight: number; bounce: number; planetshine: number }
export interface AirlessFloor { sky: RGB; ground: RGB }

/**
 * A floor of light for shadow on a world without air (#510): unresolved starlight, sunlit
 * regolith reflecting into nearby shadow, and the light of a body in the sky. Added to the
 * hemisphere light: `sky` to what upward faces see, `ground` to what downward faces see.
 * Gone with any real air (by 5% of Earth's), so worlds with a sky are untouched, and handed
 * over to the existing night fill (`sun.starlight`) as night takes the direct light, so nights
 * are as before. It is a floor, not fill: on the Moon a shadow reads about 6 to 14 of 255.
 */
export function airlessFloor(i: AirlessFloorInput, t: AirlessFloorTune, out: AirlessFloor = { sky: [0, 0, 0], ground: [0, 0, 0] }): AirlessFloor {
  const vacuum = Math.min(1, Math.max(0, 1 - i.air * 20)) * (t.on > 0 ? 1 : 0)
  const day = 1 - Math.min(1, Math.max(0, i.moon))
  const star = t.starlight * day, planet = t.planetshine * Math.max(0, i.parent) * day
  const lift = Math.max(0, i.sunY) * t.bounce
  for (let c = 0; c < 3; c++) {
    const bounce = Math.max(0, i.albedo[c] * i.sunlight[c]) * lift
    const sky = vacuum * (STARLIGHT_TINT[c] * star + bounce + PLANETSHINE_TINT[c] * planet)
    out.sky[c] = Number.isFinite(sky) ? sky : 0
    const ground = vacuum * STARLIGHT_TINT[c] * star * i.albedo[c]
    out.ground[c] = Number.isFinite(ground) ? ground : 0
  }
  return out
}
