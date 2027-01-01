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
 * Legacy #808 night-share parameter retained for backward-compatible room/link deserialization.
 * Planet rotation is strictly constant-speed (#1335); natural ~62/38 day/night comes from mild
 * fixed summer axial tilt and playable mid-latitudes instead of clock warping.
 * Identical default on beta and production (#680).
 */
export const sunNightShare = defineParam({ id: 'sun.nightShare', label: 'Night share of day', group: 'Sun', scope: w, default: 0.50, min: 0.15, max: 0.50, step: 0.01 })
/** `sun.clock` values. */
export const CLOCK_PLANET = 0, CLOCK_REAL = 1
/**
 * Which clock the sun follows (#1002). Planet time is the planet's own quick day, at the length above.
 * Real time is one turn in 24 hours, set to the clock of the room's first player (dayCycle.ts,
 * anchorRealTime); the length above is kept for the way back. The owner, 24 December 2026, on who
 * shares it: "Shared per room". Off by default everywhere (#680).
 */
export const sunClock = defineParam({ id: 'sun.clock', label: 'Clock (0 planet time, 1 real time)', group: 'Sun', scope: w, default: CLOCK_PLANET, min: 0, max: 1, step: 1 })
/**
 * Room clock seconds (Unix time on the room's server) at which the hour was `sun.timeOfDay`.
 * Set with the hour, never by hand; the inspector hides it.
 */
export const sunDayEpoch = defineParam({ id: 'sun.dayEpoch', label: 'Day clock anchor (s)', group: 'Sun', scope: w, default: 0, min: 0, max: 1e11, hidden: true })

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
