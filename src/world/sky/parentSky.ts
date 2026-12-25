/**
 * Where a moon's planet stands in the moon's own sky (#1100, #253).
 *
 * The one exception to #284, which stands every body where the lobby's orbits put it (the owner,
 * 24 December 2026, #1100: "Hold Alpine still"; orbital-phase2.test.ts guards the rest).
 *
 * A moon keeps one face to its planet, so from any one spot the planet never rises or sets. The
 * Sun and stars pass behind it while it waxes and wanes in place. Drive and it moves, as the Sun
 * does: overhead on the meridian the tile is centred on, setting about a fifth of the way round
 * (it is near, so the ground sees it lower than the moon's centre would), never up on the far half.
 * Pure, so the ground can be laid out by the same rule.
 */
import { sunDirection, type Vec3 } from './skyMath'

/**
 * How far north of the Sun's equinox path the planet stands, radians. A moon's orbit leans, as
 * ours does. Without it the Sun would go behind the planet at every noon.
 */
export const PARENT_LEAN = 12 * Math.PI / 180

/** Toward the planet from the moon's centre, for an observer at `longitude` (radians) and `latitude` (degrees). */
export function parentDirection(longitude: number, latitude: number, azimuth: number, out: Vec3 = [0, 0, 0]): Vec3 {
  return sunDirection(12 + longitude * 12 / Math.PI, latitude, azimuth, out, PARENT_LEAN)
}
