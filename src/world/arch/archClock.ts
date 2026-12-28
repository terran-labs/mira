/**
 * World arch (#993): the hour of day on the far side of an arch.
 *
 * A world's clock is its room's own: an hour, the moment it held and the length of a day. Someone
 * who enters an empty room brings the hour with them, and the lobby turns every world on one
 * shared formula of the time now (`utcSolarHour`), which is the hour a player who picks a world
 * there arrives in. An arch uses the same formula for the picture in its opening and for the
 * world its driver enters, so the two agree in a room nobody is in, and with the lobby.
 *
 * Not known here: the hour in a room other people are in. Its clock was started by whoever
 * entered first and a night passes quicker than a day there (`hourAt`), so the formula may be some
 * hours out. Only the server could say.
 */
import { tileSize } from '../../../shared/protocol'
import { ALPINE_SIERRA_SETTINGS } from '../../../shared/alpineSierra'
import { utcSolarHour } from '../../ui/galaxy/Galaxy'
import { solarCoordinates, SUMMER_DECLINATION, sunDirection, wrapHour, type Vec3 } from '../sky/skyMath'
import { sunAzimuth, sunSpatialScale, sunTilt } from '../sky/skyParams'
import { archWorldRecipe, archWorldSettings } from './archGround'
import type { ArchDestination } from './contract'

/** The hour a world opens at for someone who enters it at `now` (room seconds) and finds nobody there. */
export function archHour(destination: ArchDestination, now: number): number {
  // An Alpine made today keeps its own morning (`applyPlanet` in planets.ts).
  const own = destination.recipe === 'alpine' ? ALPINE_SIERRA_SETTINGS['sun.timeOfDay'] : undefined
  return typeof own === 'number' ? own : utcSolarHour(destination.recipe, now)
}

/**
 * Toward that world's sun at an hour of its day, from a place on it, as the game finds it for a
 * player standing there (Environment.ts): the hour moves on with the longitude, and the height of
 * its path with the latitude. With seasons off, as they are by default, every world has the same mild
 * summer (#1335); a year of seasons is left out.
 */
export function archSun(destination: ArchDestination, hour: number, at: readonly number[]): Vec3 {
  const { values } = archWorldRecipe(destination)
  const of = (def: { id: string; default: unknown }): number => Number(values[def.id] ?? def.default)
  const place = { longitude: 0, latitude: 0 }
  solarCoordinates(at[0], at[2], tileSize(archWorldSettings(destination).planetSize), of(sunSpatialScale.def), of(sunTilt.def), place)
  return sunDirection(wrapHour(hour + place.longitude * 12 / Math.PI), place.latitude * 180 / Math.PI, of(sunAzimuth.def), [0, 0, 0], SUMMER_DECLINATION)
}
