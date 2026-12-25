/**
 * The hour where the camera stands (#651): the planet's hour (sun.timeOfDay, shown as UTC) moved
 * by the camera's longitude when the round-planet light gives the sun a place on the planet
 * (sun.spatialScale). Environment.ts writes it each frame from the same value it draws the sun
 * for (Environment.hour, also in the Diagnostics report); the time slider's "Your local time"
 * line reads it. NaN until a world's sky has run, when the UI shows the planet's hour instead.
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
