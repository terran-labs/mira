/**
 * Arriving in daylight (#1004). The owner, 24 December 2026: "We should also stop dropping
 * players into worlds at night. I know at one point I said we should figure out realistically
 * whether it was day or night on each planet, but it turns out night just isn't as fun to get
 * dropped into."
 *
 * The rule, in three parts:
 *  - The first person into a world sets its clock so the arrival pad stands at `sun.arrivalHour`
 *    (mid-morning by default). Nobody else is there to see the sun move.
 *  - A player joining an occupied room never moves the sun: it belongs to the room.
 *  - An arrival that names its own hour keeps it: a reload's saved pose, a saved world, a link
 *    with a time or a world in it. The caller says so (`keepsArrivalHour` in src/net).
 *
 * The hour varies round the planet (`sun.spatialScale` turns of the sun per tile), so the clock
 * is set for the pad's own longitude, not for the planet's hour. This module is the arithmetic
 * and the one predicate; src/net/index.ts calls it where the arriving vehicle is placed.
 */
import { params } from '../../../shared/params'
import { sunArrivalHour } from './dayParams'
import { anchorRealTime, currentDeclination, cyclePhaseFromSolarHour, dayNow, effectiveNightShare, realTimeOn } from './dayCycle'
import { sunAzimuth, sunSpatialScale, sunTilt, sunTimeOfDay } from './skyParams'
import { solarCoordinates, sunDirection, type Vec3, wrapHour } from './skyMath'

/** Solar sunrise and sunset, the hours the day clock's pacing is built round (dayCycle.ts). */
export const SUNRISE_HOUR = 6, SUNSET_HOUR = 18

/**
 * Hours the local clock at `x` runs ahead of the planet's hour: the same mapping the sky draws
 * with (skyMath.ts, solarCoordinates), a whole number of turns of the sun across one tile.
 */
export function longitudeHours(x: number, size: number, scale: number = sunSpatialScale.value): number {
  if (!(size > 0) || !Number.isFinite(size) || !Number.isFinite(scale) || !Number.isFinite(x)) return 0
  return 24 * Math.round(scale) * x / size
}

/** The local solar hour at `x` when the planet's hour is `planetHour`. */
export function localHourAt(planetHour: number, x: number, size: number, scale: number = sunSpatialScale.value): number {
  return wrapHour(planetHour + longitudeHours(x, size, scale))
}

const _solar = { longitude: 0, latitude: 0 }
/** Unit vector toward the sun from the ground at (x, z), as the sky there draws it (Environment.ts). */
export function sunToward(planetHour: number, x: number, z: number, size: number, out: Vec3 = [0, 0, 0]): Vec3 {
  solarCoordinates(x, z, size, sunSpatialScale.value, sunTilt.value, _solar)
  return sunDirection(localHourAt(planetHour, x, size), _solar.latitude * 180 / Math.PI, sunAzimuth.value, out, currentDeclination(dayNow()))
}

/** True while the sun is up at a local solar hour. */
export function isDaylight(localHour: number): boolean {
  const h = wrapHour(localHour)
  return h > SUNRISE_HOUR && h < SUNSET_HOUR
}

/**
 * Real seconds of daylight still ahead at a local solar hour, for a day of `dayLength` seconds:
 * 0 at night or with the clock stopped at night, Infinity with it stopped in the day.
 */
export function daylightLeft(localHour: number, dayLength: number, nightShare: number = effectiveNightShare()): number {
  if (!isDaylight(localHour)) return 0
  if (!(dayLength > 0)) return Infinity
  return (cyclePhaseFromSolarHour(SUNSET_HOUR, nightShare) - cyclePhaseFromSolarHour(localHour, nightShare)) * dayLength
}

/** The planet hour that puts the pad at `arrivalHour` local time. */
export function arrivalPlanetHour(padX: number, size: number, scale: number = sunSpatialScale.value, arrivalHour: number = sunArrivalHour.value): number {
  return wrapHour(arrivalHour - longitudeHours(padX, size, scale))
}

export interface ArrivalFacts {
  /** People in the room besides the one arriving. Bots do not count: they do not mind the sun. */
  others: number
  /** The arrival names its own hour (a saved world, a link with a time or a world). */
  keepsHour: boolean
}

/**
 * The one predicate: may this arrival set the room's clock? Only a first arrival that did not
 * bring its own hour. Under Real time (#1002) it sets the hour of its own clock instead.
 */
export function arrivalSetsClock(facts: ArrivalFacts): boolean {
  return facts.others === 0 && !facts.keepsHour
}

/**
 * Set the world's clock for a first arrival at a pad. A local change, so the day clock anchors
 * it at room time now (dayCycle.ts, bindDayClock) and a host's networking sends it to the room.
 * Returns the planet hour set, or null when this arrival leaves the clock alone. A world on Real
 * time takes the first player's own clock, night or not, also from a link or a saved world: that
 * is what the setting promises, and whose clock it is changes with who is first in the room.
 */
export function setArrivalClock(padX: number, size: number, facts: ArrivalFacts): number | null {
  if (realTimeOn() && facts.others === 0) {
    anchorRealTime()
    return sunTimeOfDay.value
  }
  if (!arrivalSetsClock(facts)) return null
  const hour = arrivalPlanetHour(padX, size)
  params.set(sunTimeOfDay.def.id, hour)
  return hour
}
