/** Shared solar time. Older rooms retain the orbital-distance default encoded as -1. */
import { params, type ParamSource } from '../../../shared/params'
import { currentPlanet, PLANETS } from '../planets'
import { orbitalPaths, solarDeclination } from '../../ui/galaxy/Galaxy'
import { sunDayEpoch, sunDayLength, sunTimeOfDay } from './skyParams'
import { CLOCK_PLANET, CLOCK_REAL, sunClock, dayCompression, dayFloor, spreadDays, sunYearDays } from './dayParams'
import { SUMMER_DECLINATION, wrapHour } from './skyMath'
import { registerWorldClock, roomSeconds } from '../../core/clock'

/** `sun.dayLength` value meaning "follow the planet's orbit". */
export const ORBIT_DEFAULT = -1
/** Full days at the innermost and outermost orbits of the system, in seconds (3x slower, #669). */
export const DAY_INNERMOST = 495, DAY_OUTERMOST = 1620
/** Safety clamp for nonsense input only: no world in the system comes near it. */
export const ORBIT_DAY_MIN = 60, ORBIT_DAY_MAX = 10800
const DAY_RATIO_LN = Math.log(DAY_OUTERMOST / DAY_INNERMOST)
const INV_24 = 1 / 24
const INV_REF_DENSITY = 1 / 2.7
const MOON_ROTATION_HOURS = 27.322 * 24
const SPREAD_SCALE = 300 / 90

let lanes: ReturnType<typeof orbitalPaths> | undefined
/**
 * The galaxy's layout of the recipe worlds (src/ui/galaxy/Galaxy.ts), with their ids so a moon
 * circles its planet there as in the lobby. A reordered system changes the days with it.
 */
function layout() {
  return lanes ??= orbitalPaths(PLANETS.map(planet => ({ ...(planet.body ?? { size: 1, heat: 0.5 }), id: planet.id })), true)
}
const planetIndexByRef = new Map(PLANETS.map((planet, index) => [planet, index]))
const planetIndexById = new Map(PLANETS.map((planet, index) => [planet.id, index]))
const planetById = new Map(PLANETS.map(planet => [planet.id, planet]))
/**
 * Mild fixed summer solar declination when `sun.yearDays === 0` (#1335): +17° (like early June on
 * Earth, inside Galaxy.ts's 21.77° axial obliquity so every planet's real orbit passes through it).
 * Paired with playable mid-latitudes (`sun.tilt` default 50°, 45°..55°N across a tile), this yields
 * ~60-64% geometric daylight (~61.9% at 50°N: sunrise ~04:35, sunset ~19:25) and long golden twilights
 * with strictly constant planet spin and zero polar-day bugs.
 */
export { SUMMER_DECLINATION, SUMMER_DECLINATION_DEG } from './skyMath'

/** Last camera coordinates, used when the lobby camera lifts off the surface. */
export const surfaceObserver = { longitude: 0, latitude: 0 }
/**
 * The sun's declination on the current world at room time `now`: fixed mild summer tilt (+17°,
 * #1335) with seasons off (sun.yearDays === 0, the default); with seasons on, from where the
 * world stands on its year.
 */
export function currentDeclination(now = dayNow()): number {
  if (!seasonsOn()) return SUMMER_DECLINATION
  const index = planetIndexByRef.get(currentPlanet())
  const places = layout()
  const orbit = index !== undefined ? places[index] : undefined
  if (!orbit) return SUMMER_DECLINATION
  const seasonal = sunPath(places, orbit)
  return solarDeclination(seasonal.positionAt(seasonOrbitTime(now, seasonal)))
}

// ---------------------------------------------------------------------------------------
// Seasons (#602)
// ---------------------------------------------------------------------------------------

/** What the season needs of a lobby orbit (Galaxy.ts, orbitalPaths). */
export interface SeasonPath {
  positionAt(time: number, orbitTime?: number): readonly [number, number, number]
  /** Radians a second round the Sun; absent for a moon. */
  rate?: number
  /** A moon's planet, as an index into the same paths. */
  parent?: number
}
/** True when sun.yearDays gives the worlds a year. Off by default on every channel. */
export function seasonsOn(): boolean { return sunYearDays.value > 0 }
/** The path whose place round the Sun sets a world's season: a moon's is its planet's. */
export function sunPath<P extends SeasonPath>(paths: readonly P[], path: P): P {
  return path.parent !== undefined ? paths[path.parent] ?? path : path
}

const EQUINOX_STEPS = 720
const equinoxCache = new WeakMap<object, number>()
const summerCache = new WeakMap<object, number>()

function findDeclinationTime(path: SeasonPath, targetDec: number): number {
  const rate = path.rate ?? 0
  if (!(rate > 0)) return 0
  const year = 2 * Math.PI / rate, step = year / EQUINOX_STEPS
  const at = (t: number) => solarDeclination(path.positionAt(t))
  let previous = at(0)
  let bestTime = 0, bestValue = previous
  for (let i = 1; i <= EQUINOX_STEPS; i++) {
    const t = i * step, value = at(t)
    if (value > bestValue) { bestValue = value; bestTime = t }
    if (previous < targetDec && value >= targetDec) {
      let lo = t - step, hi = t
      for (let k = 0; k < 40; k++) { const mid = (lo + hi) * 0.5; if (at(mid) < targetDec) lo = mid; else hi = mid }
      return (lo + hi) * 0.5
    }
    previous = value
  }
  return bestTime
}

/**
 * The lobby orbit time in [0, one year) at which a planet's northward equinox falls: the Sun
 * crosses its equator going north (solarDeclination rises through 0). Found once per path.
 */
export function equinoxTime(path: SeasonPath): number {
  const cached = equinoxCache.get(path)
  if (cached !== undefined) return cached
  const found = findDeclinationTime(path, 0)
  equinoxCache.set(path, found)
  return found
}

/**
 * The lobby orbit time in [0, one year) at which a planet reaches fixed mild summer declination
 * (`SUMMER_DECLINATION`, +17°, #1335) heading toward northern summer solstice. Found once per path.
 */
export function summerOrbitTime(path: SeasonPath): number {
  const cached = summerCache.get(path)
  if (cached !== undefined) return cached
  const found = findDeclinationTime(path, SUMMER_DECLINATION)
  summerCache.set(path, found)
  return found
}

/**
 * The orbit time the world's sky places the planets at (ephemeris.ts, surfaceSky), for room time
 * `now`. With seasons off it is the world's mild summer orbital position (`summerOrbitTime`, +17°
 * declination, #1335): one fixed summer sun geometry for each hour, matching every neighbour planet's
 * phase and position. With seasons on, it advances from that anchor by the share of a year of
 * sun.yearDays game days that has passed. The days are counted from shared settings alone (the room
 * clock, sun.dayEpoch, sun.dayLength and the recipe's day), so host, guests and a reload agree.
 */
export function seasonOrbitTime(now: number, path: SeasonPath, planetId: string = currentPlanet().id): number {
  const base = summerOrbitTime(path)
  const yearDays = sunYearDays.value, rate = path.rate ?? 0
  if (!(yearDays > 0) || !(rate > 0)) return base
  const recipeDay = Math.max(1, planetDayLength(planetId))
  const day = effectiveDayLength(undefined, planetId)
  const epoch = sunDayEpoch.value
  const sinceAnchor = day > 0 && Number.isFinite(now) ? (now - epoch) / day : 0
  // Whole years drop out before the sum so the share keeps its precision at Unix-sized clocks.
  const share = (epoch / recipeDay) / yearDays % 1 + sinceAnchor / yearDays % 1
  const year = share - Math.floor(share)
  return base + (Number.isFinite(year) ? year : 0) * 2 * Math.PI / rate
}

let cachedOrbitsRange: { inner: number; outer: number } | undefined
const orbitDayLengthCache = new Map<string, number>()
const planetOrbitCache = new Map<string, number>()

/** The innermost and outermost orbits round the sun, in lobby units. */
export function systemOrbits(): { inner: number; outer: number } {
  if (cachedOrbitsRange) return cachedOrbitsRange
  const places = layout()
  let inner = Infinity, outer = -Infinity
  for (let i = 0; i < places.length; i++) {
    const place = places[i]
    if (place && place.parent === undefined) {
      if (place.orbit < inner) inner = place.orbit
      if (place.orbit > outer) outer = place.orbit
    }
  }
  cachedOrbitsRange = inner <= outer ? { inner, outer } : { inner: 1, outer: 2 }
  return cachedOrbitsRange
}

/** A world's default full day and night, in whole seconds, from its orbit in lobby units. */
export function dayLengthForOrbit(orbit: number, range = systemOrbits()): number {
  const span = range.outer - range.inner
  const t = span > 0 ? (orbit - range.inner) / span : 0.5
  const day = DAY_INNERMOST * Math.exp(DAY_RATIO_LN * t)
  return Math.round(Math.min(ORBIT_DAY_MAX, Math.max(ORBIT_DAY_MIN, Number.isFinite(day) ? day : DAY_INNERMOST)))
}

/** A recipe's distance from the sun in lobby units: a moon's is its planet's. The middle for an unknown id. */
export function planetOrbit(id: string): number {
  const cached = planetOrbitCache.get(id)
  if (cached !== undefined) return cached
  const index = planetIndexById.get(id)
  const place = index !== undefined ? layout()[index] : undefined
  let value: number
  if (place) {
    value = place.orbit
  } else {
    const { inner, outer } = systemOrbits()
    value = (inner + outer) * 0.5
  }
  planetOrbitCache.set(id, value)
  return value
}
/** Model periods for fictional planets, in Earth hours. Equatorial speed scales with
 * sqrt(bulk density); circumference scales with radius. The reference rocky body takes
 * one terrestrial day. The satellite uses the Moon's 27.322-day orbital/rotation period. */
export function rotationHours(id: string): number {
  const cached = modelHours.get(id)
  if (cached !== undefined) return cached
  const body = planetById.get(id)?.body
  if (!body) return 24
  const hours = body.parent ? MOON_ROTATION_HOURS : 24 * body.size / Math.sqrt((body.density ?? 2.7) * INV_REF_DENSITY)
  modelHours.set(id, hours)
  return hours
}

const modelHours = new Map<string, number>()
let planetRange: { shortest: number; invShortest: number; invLogSpan: number } | undefined
function primaryRotationRange() {
  if (!planetRange) {
    let shortest = Infinity, longest = -Infinity
    for (let i = 0; i < PLANETS.length; i++) {
      const p = PLANETS[i]
      if (!p.body?.parent) {
        const h = rotationHours(p.id)
        if (h < shortest) shortest = h
        if (h > longest) longest = h
      }
    }
    planetRange = {
      shortest,
      invShortest: shortest > 0 ? 1 / shortest : 0,
      invLogSpan: longest > shortest ? SPREAD_SCALE / Math.log(longest / shortest) : 0,
    }
  }
  return planetRange
}

/** Strict compression includes the lunar month. For a more distinct pace on each
 * primary, spread their log periods across five minutes at the default settings. */
export function planetDayLength(id: string): number {
  const hours = rotationHours(id)
  let weight = Math.log2(1 + hours * INV_24)
  if (spreadDays.value && !planetById.get(id)?.body?.parent) {
    const range = primaryRotationRange()
    if (range.invLogSpan > 0) weight = Math.max(0, Math.log(hours * range.invShortest)) * range.invLogSpan
  }
  return Math.round(dayFloor.value + dayCompression.value * weight)
}

/** One day of Real time, in seconds. */
export const REAL_DAY = 86400
/** True while the world follows a real clock (#1002). */
export function realTimeOn(): boolean { return sunClock.value === CLOCK_REAL }

/**
 * Seconds per day in effect: 0 when the clock is stopped. Without a setting, this world's as it runs
 * now, Real time included; with one, what that planet time setting means on a planet.
 */
export function effectiveDayLength(setting?: number, planetId: string = currentPlanet().id): number {
  if (setting === undefined) {
    setting = sunDayLength.value
    if (setting !== 0 && realTimeOn()) return REAL_DAY
  }
  if (setting < 0) {
    let cached = orbitDayLengthCache.get(planetId)
    if (cached === undefined) {
      cached = dayLengthForOrbit(planetOrbit(planetId))
      orbitDayLengthCache.set(planetId, cached)
    }
    // Never under the floor (sun.dayFloor, "Minimum automatic day"): an inner world's orbit alone
    // gave 165 s, and the lobby turned a saved world on that clock faster than the floor allows.
    return Math.max(cached, dayFloor.value)
  }
  return setting > 0 ? setting : 0
}

/**
 * Strictly linear map from solar hour `h` in [0, 24) to normalized rotational cycle phase `p`
 * in [0, 1) (`p = 0` at 06:00, `p = 0.5` at 18:00). Constant angular velocity everywhere (#1335);
 * the optional `_nightShare` parameter is kept only for legacy call-site compatibility.
 */
export function cyclePhaseFromSolarHour(hour: number, _nightShare?: number): number {
  const h = wrapHour(hour)
  return ((((h - 6) % 24) + 24) % 24) * INV_24
}

/**
 * Exact linear inverse of `cyclePhaseFromSolarHour`: maps normalized rotational cycle phase `p`
 * in [0, 1) back to solar hour `h` in [0, 24) (#1335).
 */
export function solarHourFromCyclePhase(phase: number, _nightShare?: number): number {
  const p = Number.isFinite(phase) ? ((phase % 1) + 1) % 1 : 0
  return wrapHour(6 + p * 24)
}

/** The solar hour at room time `now` under strictly constant planet spin (#1335). */
export function hourAt(anchorHour: number, anchorTime: number, dayLength: number, now: number, _nightShare?: number): number {
  const elapsed = now - anchorTime
  if (!(dayLength > 0) || !Number.isFinite(dayLength) || !Number.isFinite(elapsed)) return wrapHour(anchorHour)
  return wrapHour(anchorHour + (elapsed % dayLength) / dayLength * 24)
}

// ---------------------------------------------------------------------------------------
// The clock
// ---------------------------------------------------------------------------------------

/** Off line, the wall clock in Unix seconds: the same base as a room's server. */
let clock: () => number = roomSeconds
let frozenDay: number | null = null
registerWorldClock(() => clock(), (at) => {
  const prev = frozenDay
  frozenDay = at !== null && Number.isFinite(at) ? at : null
  return prev
})
/** Follow the room's clock once networking has synced it (src/net, onRoomClock). */
export function setDayClock(now: () => number): void { clock = now }
/** Room seconds now, as the day reads them. */
export function dayNow(): number { return frozenDay ?? clock() }

/** The hour now, 0 to 24, from the shared settings and the room clock. */
export function currentHour(now: number = dayNow()): number {
  return hourAt(sunTimeOfDay.value, sunDayEpoch.value, effectiveDayLength(), now)
}

/**
 * Ease the hour shown toward the hour the clock gives. Unchanged while they agree (within a
 * few game minutes, the drift of a frame); across a step (a host's slider, a settings message
 * landing a frame before its partner, the clock's first sync) it glides the short way round
 * in about half a second rather than snapping the sky.
 */
let lastFollowDt = -1, lastFollowSec = -1, lastFollowK = 0

export function followHour(shown: number | undefined, target: number, dt: number, seconds = 0.35): number {
  const safeTarget = wrapHour(target)
  if (shown === undefined || !Number.isFinite(shown)) return safeTarget
  if (!Number.isFinite(target)) return wrapHour(shown)
  const diff = ((((safeTarget - shown) % 24) + 36) % 24) - 12
  if (Math.abs(diff) < 0.05 || !(dt > 0) || !Number.isFinite(dt) || !(seconds > 0) || !Number.isFinite(seconds)) return safeTarget
  if (dt !== lastFollowDt || seconds !== lastFollowSec) {
    lastFollowDt = dt; lastFollowSec = seconds
    lastFollowK = 1 - Math.exp(-dt / seconds)
  }
  return wrapHour(shown + diff * lastFollowK)
}

/** Hours the landing's local time runs ahead of the planet's hour; main.ts supplies it. */
let padHours: () => number = () => 0
export function setPadHours(hours: () => number): void { padHours = hours }
/** The hour at the landing now: what a real clock is set to, and what the World card shows. */
export function padHour(): number { return wrapHour(currentHour() + padHours()) }

/** True while this module moves the anchor itself, so its own changes are not taken for a player's. */
let anchoring = false
/** The planet's hour is `hour` from now on. */
export function anchorHour(hour: number, source: ParamSource): void {
  anchoring = true
  try { params.set(sunTimeOfDay.def.id, hour, source); params.set(sunDayEpoch.def.id, dayNow(), source) } finally { anchoring = false }
}

/** The hour on this computer's own clock, 0 to 24. */
export function wallHour(wall: Date = new Date()): number { return wall.getHours() + wall.getMinutes() / 60 + wall.getSeconds() / 3600 }
/** Set the world to this computer's own clock: the landing stands at the hour it says (#1002). */
export function anchorRealTime(source: ParamSource = 'local'): void { anchorHour(wrapHour(wallHour() - padHours()), source) }

/**
 * Keep the anchor honest. Call once per page (the Environment does). When this client sets
 * the hour, it is anchored at now; when it changes the day length, or the planet changes the
 * orbit default, the anchor moves to the hour on screen first so only the pace changes; a new
 * planet starts at its recipe's hour. Switching to Real time, or resuming it after a pause, sets the hour to
 * this player's clock; choosing an hour by hand goes back to planet time. Settings arriving from the room are left as they are:
 * the host who sent them anchored them. Returns the unsubscribe.
 */
export function bindDayClock(): () => void {
  let recipeDay = planetDayLength(currentPlanet().id)
  if (sunDayLength.value < 0 && sunDayEpoch.value === 0) params.set(sunDayLength.def.id, recipeDay, 'preset')
  let length = effectiveDayLength()
  // A page that has never anchored starts its first world's day now, at that world's hour.
  if (sunDayEpoch.value === 0) anchorHour(sunTimeOfDay.value, 'preset')
  /** The pace changed: keep the hour that was on screen, or take the real one. */
  const repace = (source: ParamSource) => {
    const before = length
    length = effectiveDayLength()
    if (source === 'remote' || before === length) return
    if (length > 0 && realTimeOn()) anchorRealTime(source)
    else anchorHour(hourAt(sunTimeOfDay.value, sunDayEpoch.value, before, dayNow()), source)
  }
  return params.onChange((id, value, source) => {
    if (anchoring) return
    if (id === sunTimeOfDay.def.id) {
      if (source !== 'remote') { anchoring = true; try { params.set(sunDayEpoch.def.id, dayNow(), source) } finally { anchoring = false } }
      // An hour chosen by hand ends Real time. One that came with a whole world's settings does not.
      if (source === 'local' && realTimeOn() && !params.snapshotting) {
        anchoring = true
        try { params.set(sunClock.def.id, CLOCK_PLANET, source) } finally { anchoring = false }
        length = effectiveDayLength()
      }
    } else if (id === sunDayEpoch.def.id) {
      // A local reset puts the anchor back to 0: start the day again from now.
      if (source !== 'remote' && value === 0) anchorHour(sunTimeOfDay.value, source)
    } else if (id === sunClock.def.id) {
      repace(source)
    } else if (id === sunDayLength.def.id || id === 'terrain.look' || id === dayFloor.def.id || id === dayCompression.def.id || id === spreadDays.def.id) {
      const previousRecipe = recipeDay
      recipeDay = planetDayLength(currentPlanet().id)
      if (source !== 'remote' && ((id === sunDayLength.def.id && value === ORBIT_DEFAULT)
        || (id !== sunDayLength.def.id && sunDayLength.value === previousRecipe))) {
        anchoring = true
        try { params.set(sunDayLength.def.id, recipeDay, source) } finally { anchoring = false }
      }
      if (id === 'terrain.look' && source !== 'remote') {
        length = effectiveDayLength()
        anchorHour(sunTimeOfDay.value, source)
      } else repace(source)
    }
  })
}

/** "4m 30s", "45s", "1h", or "stopped": a day length for a label. */
export function formatDayLength(seconds: number): string {
  if (!(seconds > 0)) return 'stopped'
  const s = Math.round(seconds)
  if (s >= 3600 && s % 3600 === 0) return `${s / 3600}h`
  const m = Math.floor(s / 60), r = s % 60
  return m ? (r ? `${m}m ${r}s` : `${m}m`) : `${r}s`
}
