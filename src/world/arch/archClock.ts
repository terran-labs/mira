/**
 * World arch (#993): the hour of day on the far side of an arch.
 *
 * A world's clock is its room's own: an hour, the moment it held and the length of a day. Someone
 * who enters an empty room brings the hour with them. An arch uses the lobby globe's spin
 * for both its view and its crossing. A fresh lobby tap uses the landing hour instead (#1667).
 *
 * A room other people are in has a clock of its own, started by whoever entered first. A public one
 * tells it with its place in the directory, and that goes before the hour here (`ArchSeats.hour`).
 * Not known: the hour in a private room others are in, which may be some hours out.
 */
import { tileSize } from '../../../shared/protocol'
import { ALPINE_SIERRA_SETTINGS } from '../../../shared/alpineSierra'
import { params } from '../../../shared/params'
import { utcSolarHour } from '../../ui/galaxy/Galaxy'
import { solarCoordinates, SUMMER_DECLINATION, sunDirection, wrapHour, type Vec3 } from '../sky/skyMath'
import { dayNow, effectiveDayLength, hourAt } from '../sky/dayCycle'
import { sunAzimuth, sunDayEpoch, sunSpatialScale, sunTilt, sunTimeOfDay } from '../sky/skyParams'
import { archWorldRecipe, archWorldSettings } from './archGround'
import type { ArchDestination } from './contract'

/** The hour a world opens at for someone who enters it at `now` (room seconds) and finds nobody there. */
export function archHour(destination: ArchDestination, now: number): number {
  // An Alpine made today keeps its own morning (`applyPlanet` in planets.ts).
  const own = destination.recipe === 'alpine' ? ALPINE_SIERRA_SETTINGS['sun.timeOfDay'] : undefined
  return typeof own === 'number' ? own : utcSolarHour(destination.recipe, now)
}

/**
 * The hour of a public room as the opening showed it, brought there by the driver: its people may all have left
 * since. Most rooms then take it with the world. An Alpine the server has to make anew opens at its own morning
 * whatever is offered, so there the driver sets the hour once more, as the only player in it may.
 */
export class BroughtHour {
  private brought: { hour: number; at: number } | null = null

  /** `alone`: the driver hosts the room, with nobody else there. */
  constructor(private readonly alone: () => boolean) {}

  /** With the far world's settings in hand and the room not asked yet. Null: no room told its hour. */
  offer(hour: number | null): void {
    this.brought = null
    if (hour === null) return
    params.set(sunTimeOfDay.def.id, hour, 'preset')
    this.brought = { hour: sunTimeOfDay.value, at: sunDayEpoch.value }
  }

  /** The room has answered. One that was running has a clock counted from another moment, and keeps it. */
  welcomed(): void {
    const { brought } = this
    this.brought = null
    if (!brought || Math.abs(sunDayEpoch.value - brought.at) > 1e-3 || Math.abs(sunTimeOfDay.value - brought.hour) < 1e-6) return
    // Once the welcome is through: a setting changed in the middle of one never reaches the room.
    queueMicrotask(() => {
      if (this.alone()) params.set(sunTimeOfDay.def.id, hourAt(brought.hour, brought.at, effectiveDayLength(), dayNow()), 'local')
    })
  }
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
