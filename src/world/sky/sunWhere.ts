import { currentDeclination, currentHour, dayNow } from './dayCycle'
import { solarCoordinates, sunDirection, wrapHour, type Vec3 } from './skyMath'
import { sunSpatialScale } from '../../../shared/params'
import { sunAzimuth, sunTilt } from './skyParams'

const place = { longitude: 0, latitude: 0 }, sun: Vec3 = [0, 0, 0]
/** The least the sun stands over the horizon to light one flank (the sine of its height), and the least it leans from straight overhead. */
const LOW = .1, LEAN = .2

/** Toward the sun along the ground, a unit vector, and how steeply it stands: its height over its distance along the ground. */
export interface SunWhere { x: number; z: number; rise: number }

/**
 * Which way the sun is from a place on the world at room time `now`, by the mapping the sky itself
 * uses (Environment.ts: `solarCoordinates` for the place, then `sunDirection` for its hour and
 * latitude). Undefined when the sun is down, or so near overhead that neither flank of an animal
 * is the lit one.
 *
 * For choosing where to look at a thing from (#1065: a link's first picture shows the lit side
 * of the animal). The season is the room's own (`currentDeclination`); a planet whose sky sets
 * its season from its orbit may have the sun a few degrees off this, which a choice between two
 * sides of an animal does not feel. Room clock and world settings only.
 */
export function sunWhere(x: number, z: number, size: number, now: number = dayNow()): SunWhere | undefined {
  solarCoordinates(x, z, size, sunSpatialScale.value, sunTilt.value, place)
  const hour = wrapHour(currentHour(now) + place.longitude * 12 / Math.PI)
  sunDirection(hour, place.latitude * 180 / Math.PI, sunAzimuth.value, sun, currentDeclination(now))
  const along = Math.hypot(sun[0], sun[2])
  if (!(sun[1] > LOW) || !(along > LEAN)) return undefined
  return { x: sun[0] / along, z: sun[2] / along, rise: sun[1] / along }
}
