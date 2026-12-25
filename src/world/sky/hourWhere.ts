import { currentHour, dayNow } from './dayCycle'
import { solarCoordinates, wrapHour } from './skyMath'
import { sunSpatialScale } from '../../../shared/params'

const place = { longitude: 0, latitude: 0 }

/**
 * The local solar hour at a place on the world, at room time `now` (#863): the planet's hour moved
 * by the place's longitude, by the mapping the sky itself uses (Environment.ts, `solarCoordinates`).
 *
 * `currentHour` is the planet's hour, the same everywhere; the sun over an animal's head is not. An
 * animal that sleeps, wakes, glows or walks to water by the hour must ask here with where it LIVES
 * (its home, not where it stands this second, so its day does not drift as it walks), or it sleeps
 * in the dark on one side of the world and in sunshine on the other. Room clock and world settings
 * only, so every player gets the same answer.
 */
export function hourWhere(x: number, size: number, now: number = dayNow()): number {
  solarCoordinates(x, 0, size, sunSpatialScale.value, 0, place)
  return wrapHour(currentHour(now) + place.longitude * 12 / Math.PI)
}
