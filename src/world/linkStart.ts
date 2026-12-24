/**
 * What a link asks of the first start of a visit, beyond the place (#1065): the light.
 *
 * `?meet=<animal>` opens beside an animal, and whoever opens it has come to look at the animal.
 * The sun on this round planet is local: at the planet's noon one side of the world is dark, and
 * the first goat link opened at dusk. So the visitor who opens the room has the hour set to mid
 * morning by the sun WHERE THE ANIMAL IS. `&time=HH` in the link asks for another hour, also by
 * the sun at that place and not the planet's own. Somebody joining a room that already runs
 * changes nothing: the hour is the room's.
 */
import { currentHour, dayNow } from './sky/dayCycle'
import { hourWhere } from './sky/hourWhere'
import { wrapHour } from './sky/skyMath'

/** The hour by the sun, at the place, that a link's visit opens at when it names none. */
export const LINK_HOUR = 10

/** `&time=HH` as a link gives it: an hour by the sun at the place, 0 to 24. Undefined when absent or not an hour. */
export function linkHour(raw: string | null | undefined): number | undefined {
  if (raw === null || raw === undefined || raw.trim() === '') return undefined
  const hour = Number(raw)
  return Number.isFinite(hour) && hour >= 0 && hour <= 24 ? hour : undefined
}

/**
 * The planet's hour (`sun.timeOfDay`, set at room time `now`) that makes it `wanted` o'clock by
 * the sun at x on a world `size` metres round. The same arithmetic as `hourWhere`, turned about.
 */
export function planetHourFor(x: number, size: number, wanted: number, now: number = dayNow()): number {
  return wrapHour(currentHour(now) + wanted - hourWhere(x, size, now))
}

/** An hour as a clock shows it: 9.5 is 09:30. */
export function clockOf(hour: number): string {
  const minutes = Math.round(wrapHour(hour) * 60) % 1440
  return `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`
}
