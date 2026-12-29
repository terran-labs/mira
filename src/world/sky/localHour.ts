import { wrapHour } from './skyMath'

/**
 * The hour where the camera stands (#651): the planet's hour (sun.timeOfDay, shown as UTC) moved
 * by the camera's longitude when the round-planet light gives the sun a place on the planet
 * (sun.spatialScale). Environment.ts writes it each frame from the same value it draws the sun
 * for (Environment.hour, also in the Diagnostics report); the time slider's "Your local time"
 * line and the closed World row summary (#1192) read it. NaN until a world's sky has run, when
 * the UI shows the planet's hour instead.
 */
export const localSolarHour = { value: Number.NaN }

/**
 * The time this world's sky is drawn for, room seconds, and the planet's hour then (longitude 0): a little behind the room's clock while the sky catches up after a pause
 * (visualDayClock.ts). Written where `localSolarHour` is; NaN until a world's sky has run.
 */
export const skyClock = { now: Number.NaN, hour: Number.NaN }

/** The camera's local hour, or `fallback` (the planet's hour) where no world's sky has run yet. */
export function localHourOr(fallback: number): number {
  return Number.isFinite(localSolarHour.value) ? localSolarHour.value : fallback
}

/** Whole minute of the day in [0, 1440) for `hour`, matching the World card and lobby clocks. */
export function solarClockMinute(hour: number): number {
  const safe = wrapHour(hour)
  return (Math.floor(safe) % 24) * 60 + Math.floor((safe % 1) * 60)
}

/** Format an hour in [0, 24) as fixed-width two-digit `HH:MM`. */
export function formatSolarClock(hour: number): string {
  const min = solarClockMinute(hour)
  const h = Math.floor(min / 60)
  const m = min % 60
  return `${h < 10 ? '0' : ''}${h}:${m < 10 ? '0' : ''}${m}`
}

/**
 * Closed World row summary (`<world> · <planet> · HH:MM`) using the local solar hour where the
 * player stands (#1192), falling back to `planetHour` when no sky has run or round-planet light is off.
 */
export function formatWorldRowSummary(worldName: string, planetLabel: string, planetHour: number): string {
  return `${worldName} · ${planetLabel} · ${formatSolarClock(localHourOr(planetHour))}`
}
