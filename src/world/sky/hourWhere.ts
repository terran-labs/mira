import { currentDeclination, currentHour, dayNow, effectiveDayLength, seasonsOn } from './dayCycle'
import { sunTilt } from './skyParams'
import { daylightWindow, solarCoordinates, wrapHour } from './skyMath'
import { sunSpatialScale } from '../../../shared/params'

const place = { longitude: 0, latitude: 0 }

/** The sky's local horizon. Longitude is already accounted for by hourWhere. */
export function daylightWhere(z: number, size: number, now = dayNow()) {
  solarCoordinates(0, z, size, sunSpatialScale.value, sunTilt.value, place)
  return daylightWindow(place.latitude * 180 / Math.PI, currentDeclination(now))
}

/** Keep the day's walking routes stable as the season advances. Every observer
 * samples the same local noon, including one joining halfway through a walk. */
export function dailyLightAt(home: { x: number; z: number }, size: number) {
  const now = dayNow()
  const noon = seasonsOn() ? now + (12 - hourWhere(home.x, size, now)) * effectiveDayLength() / 24 : now
  return daylightWhere(home.z, size, Math.round(noon * 1000) / 1000)
}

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
