/**
 * The two day clock settings, apart from the rest of the sky so the room server can import
 * them alone: it validates the anchor (a Unix time, beyond its limit for unknown settings) and
 * reads an old room's day length (server/room.ts). See dayCycle.ts for how they are used.
 */
import { defineParam } from '../../../shared/params'
import './nocturnalParams'

const w = 'world' as const
/**
 * Real seconds per full day and night. ORBIT_DEFAULT (-1) follows the planet's distance from
 * the sun (dayCycle.ts); 0 stops the clock. Rooms and links that stored nothing get the orbit.
 */
export const sunDayLength = defineParam({ id: 'sun.dayLength', label: 'Day length (s)', group: 'Sun', scope: w, default: -1, min: -1, max: 10800, step: 1 })
/**
 * Share of each real-time cycle spent in solar night (18:00 to 06:00), C1-smooth across dawn and
 * dusk (#808). 0.24 gives stylized shorter nights (~24% night / ~76% day); 0.50 is linear 1:1.
 * Identical default on beta and production (#680). The range holds
 * every pair of the World card's Day and Night sliders (#1002): 1 minute of night in a 31 minute
 * cycle, and the reverse.
 */
export const sunNightShare = defineParam({ id: 'sun.nightShare', label: 'Night share of day', group: 'Sun', scope: w, default: 0.24, min: 1 / 31, max: 30 / 31, step: 0.001 })
/** `sun.clock` values. */
export const CLOCK_PLANET = 0, CLOCK_REAL = 1
/**
 * Which clock the sun follows (#1002). Planet time is the planet's own quick day, paced by the two
 * settings above. Real time is one day in 24 hours, set to the clock of the room's first player
 * (sky/dayCycle.ts, anchorRealTime); the two settings above are kept for the way back. The owner,
 * 24 December 2026, on who shares it: "Shared per room". Off by default everywhere (#680).
 */
export const sunClock = defineParam({ id: 'sun.clock', label: 'Clock (0 planet time, 1 real time)', group: 'Sun', scope: w, default: CLOCK_PLANET, min: 0, max: 1, step: 1 })
/**
 * Room clock seconds (Unix time on the room's server) at which the hour was `sun.timeOfDay`.
 * Set with the hour, never by hand; the inspector hides it.
 */
export const sunDayEpoch = defineParam({ id: 'sun.dayEpoch', label: 'Day clock anchor (s)', group: 'Sun', scope: w, default: 0, min: 0, max: 1e11, hidden: true })

/**
 * The local solar hour at the arrival pad when a player is the first into a world (#1004). The
 * owner, 24 December 2026: "We should also stop dropping players into worlds at night." The first
 * arrival sets the room's clock to this hour at the pad (sky/arrival.ts); a later joiner never
 * moves it. The range keeps it in the morning, so at least half the daylight is always ahead.
 * Here, with the clock's other settings, so the room server validates it. Same default on beta
 * and production (#680).
 */
export const sunArrivalHour = defineParam({ id: 'sun.arrivalHour', label: 'First arrival: local hour at the pad (h)', group: 'Sun', scope: w, default: 9.5, min: 7.5, max: 12, step: 0.25 })

/** Keep a moon's primary meridian facing its parent throughout the orbit. */
export const lunarLock = defineParam({ id: 'sun.lunarLock', label: 'Tidal locking', group: 'Sun', scope: w, default: false })

/** Compression of physical hours into a playable automatic solar day, in real seconds (3x slower, #669). */
export const dayFloor = defineParam({ id: 'sun.dayFloor', label: 'Minimum automatic day (s)', group: 'Sun', scope: w, default: 720, min: 720, max: 2700, step: 1 })
export const dayCompression = defineParam({ id: 'sun.dayCompression', label: 'Seconds per doubling', group: 'Sun', scope: w, default: 270, min: 10, max: 900, step: 1 })
export const spreadDays = defineParam({ id: 'sun.spreadDays', label: 'Wider planetary day range', group: 'Sun', scope: w, default: true })

/**
 * Seasons (#602). The owner, 11 December 2026: "Switch seasons back to an optional only feature
 * disabled by default. They're more confusing than they are fun at the moment". 0, the default on
 * every channel, is off: the sun stands at the equinox (declination 0) on every world, as it did
 * before seasons arrived on 3 December 2026, so a given hour always gives the same sun. Above 0,
 * a planet's year lasts this many of its game days (dayCycle.ts, seasonOrbitTime). World scope,
 * and here for the room server, so every player in a room sees the same sun.
 */
export const sunYearDays = defineParam({ id: 'sun.yearDays', label: 'Seasons: year length (game days, 0 off)', group: 'Sun', scope: w, default: 0, min: 0, max: 1000, step: 1 })
