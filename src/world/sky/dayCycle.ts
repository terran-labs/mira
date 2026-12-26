/** Shared solar time. Older rooms retain the orbital-distance default encoded as -1. */
import { params, type ParamSource } from '../../../shared/params'
import { currentPlanet, PLANETS } from '../planets'
import { orbitalPaths, solarDeclination } from '../../ui/galaxy/Galaxy'
import { sunDayEpoch, sunDayLength, sunTimeOfDay } from './skyParams'
import { dayCompression, dayFloor, spreadDays, sunNightShare, sunYearDays } from './dayParams'
import { wrapHour } from './skyMath'
import { roomSeconds } from '../../core/clock'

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
/** Last camera coordinates, used when the lobby camera lifts off the surface. */
export const surfaceObserver = { longitude: 0, latitude: 0 }
/**
 * The sun's declination on the current world at room time `now`: 0 (the equinox) with seasons
 * off, the default (sun.yearDays, #602); with them on, from where the world stands on its year.
 */
export function currentDeclination(now = dayNow()): number {
  if (!seasonsOn()) return 0
  const index = planetIndexByRef.get(currentPlanet())
  const places = layout()
  const orbit = index !== undefined ? places[index] : undefined
  if (!orbit) return 0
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
/**
 * The lobby orbit time in [0, one year) at which a planet's northward equinox falls: the Sun
 * crosses its equator going north (solarDeclination rises through 0). Found once per path.
 */
export function equinoxTime(path: SeasonPath): number {
  const cached = equinoxCache.get(path)
  if (cached !== undefined) return cached
  const rate = path.rate ?? 0
  let found = 0
  if (rate > 0) {
    const year = 2 * Math.PI / rate, step = year / EQUINOX_STEPS
    const at = (t: number) => solarDeclination(path.positionAt(t))
    let previous = at(0)
    for (let i = 1; i <= EQUINOX_STEPS; i++) {
      const t = i * step, value = at(t)
      if (previous < 0 && value >= 0) {
        let lo = t - step, hi = t
        for (let k = 0; k < 40; k++) { const mid = (lo + hi) * 0.5; if (at(mid) < 0) lo = mid; else hi = mid }
        found = (lo + hi) * 0.5
        break
      }
      previous = value
    }
  }
  equinoxCache.set(path, found)
  return found
}

/**
 * The orbit time the world's sky places the planets at (ephemeris.ts, surfaceSky), for room time
 * `now`. With seasons off it is the world's equinox, always: one sun geometry for each hour. With
 * them on, the equinox plus the share of a year of sun.yearDays game days that has passed. The
 * days are counted from shared settings alone (the room clock, sun.dayEpoch, sun.dayLength and
 * the recipe's day), so host, guests and a reload agree: up to the anchor at the recipe's own
 * pace, so re-anchoring the hour at the normal day length moves nothing, and since the anchor at
 * the day length in effect, so a stopped clock (sun.dayLength 0) holds the season still.
 */
export function seasonOrbitTime(now: number, path: SeasonPath, planetId: string = currentPlanet().id): number {
  const base = equinoxTime(path)
  const yearDays = sunYearDays.value, rate = path.rate ?? 0
  if (!(yearDays > 0) || !(rate > 0)) return base
  const recipeDay = Math.max(1, planetDayLength(planetId))
  const day = effectiveDayLength(sunDayLength.value, planetId)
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

/** Seconds per day in effect for a setting on a planet: 0 when the clock is stopped. */
export function effectiveDayLength(setting: number = sunDayLength.value, planetId: string = currentPlanet().id): number {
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

/** Twilight speed-transition half-width in solar-cycle fraction (1.5 h / 24 h = 1/16) around 06:00 and 18:00. */
const NIGHT_WARP_HALF_W = 1.5 / 24
/** Integral factor K = 1 - 4*w*(1 - 2/pi) so cyclePhaseFromSolarHour(18h) === 1 - nightShare exactly. */
const NIGHT_WARP_K = 1 - 4 * NIGHT_WARP_HALF_W * (1 - 2 / Math.PI)
const NIGHT_WARP_TWO_OVER_PI = 2 / Math.PI
const NIGHT_WARP_HALF_PI_OVER_W = Math.PI / (2 * NIGHT_WARP_HALF_W)

function clampNightShare(nightShare: number): number {
  if (!Number.isFinite(nightShare)) return 0.5
  return Math.min(0.5, Math.max(0.15, nightShare))
}

/**
 * Maps solar fraction `u` in [0, 1) (0 = 06:00 sunrise, 0.5 = 18:00 sunset) to real-time cycle
 * phase `p` in [0, 1), with C1-continuous cosine-blended transitions over ±1.5 h around sunrise
 * and sunset and exact day/night wall-time split `p(0.5) = 1 - nightShare` (#808).
 */
function phaseFromSolarFrac(u: number, delta: number): number {
  if (delta === 0) return u
  const w = NIGHT_WARP_HALF_W
  const k = NIGHT_WARP_HALF_PI_OVER_W
  const invK = 1 / k
  const pW = w + delta * w * NIGHT_WARP_TWO_OVER_PI
  if (u <= w) {
    return u + delta * invK * (1 - Math.cos(k * u))
  }
  const dayEnd = 0.5 - w
  const dayRate = 1 + delta
  if (u <= dayEnd) {
    return pW + (u - w) * dayRate
  }
  const pDayEnd = pW + (dayEnd - w) * dayRate
  const duskEnd = 0.5 + w
  if (u <= duskEnd) {
    const x = u - 0.5
    // Integral of (1 - delta * sin(k * t)) from -w to x
    return pDayEnd + (x + w) + delta * invK * Math.cos(k * x)
  }
  const pDuskEnd = pDayEnd + 2 * w
  const nightEnd = 1 - w
  const nightRate = 1 - delta
  if (u <= nightEnd) {
    return pDuskEnd + (u - duskEnd) * nightRate
  }
  const pNightEnd = pDuskEnd + (nightEnd - duskEnd) * nightRate
  const x = u - 1
  // Integral of (1 + delta * sin(k * t)) from -w to x
  return pNightEnd + (x + w) - delta * invK * Math.cos(k * x)
}

function phaseDerivAtSolarFrac(u: number, delta: number): number {
  const w = NIGHT_WARP_HALF_W
  const k = NIGHT_WARP_HALF_PI_OVER_W
  if (u <= w) return 1 + delta * Math.sin(k * u)
  if (u <= 0.5 - w) return 1 + delta
  if (u <= 0.5 + w) return 1 - delta * Math.sin(k * (u - 0.5))
  if (u <= 1 - w) return 1 - delta
  return 1 + delta * Math.sin(k * (u - 1))
}

/**
 * Exact C1-continuous map from solar hour `h` in [0, 24) to normalized real-time cycle phase
 * `p` in [0, 1) (with `p = 0` at 06:00 sunrise and `p = 1 - nightShare` at 18:00 sunset).
 * At `nightShare = 0.5`, reduces to exact linear pacing.
 */
export function cyclePhaseFromSolarHour(hour: number, nightShare: number = sunNightShare.value): number {
  const h = wrapHour(hour)
  const u = (((h - 6) % 24) + 24) % 24 / 24
  const ns = clampNightShare(nightShare)
  if (Math.abs(ns - 0.5) < 1e-9) return u
  const delta = (1 - 2 * ns) / NIGHT_WARP_K
  const p = phaseFromSolarFrac(u, delta)
  return p >= 1 ? p - 1 : p < 0 ? p + 1 : p
}

/**
 * Exact inverse of `cyclePhaseFromSolarHour`: maps normalized real-time cycle phase `p` in [0, 1)
 * back to solar hour `h` in [0, 24) (#808). Closed-form on the steady day/night interiors and
 * bracketed Newton-Raphson (< 1e-14 accuracy) on the ±1.5 h dawn/dusk arcs.
 */
export function solarHourFromCyclePhase(phase: number, nightShare: number = sunNightShare.value): number {
  const p = Number.isFinite(phase) ? ((phase % 1) + 1) % 1 : 0
  const ns = clampNightShare(nightShare)
  if (Math.abs(ns - 0.5) < 1e-9) return wrapHour(6 + p * 24)
  const delta = (1 - 2 * ns) / NIGHT_WARP_K
  const w = NIGHT_WARP_HALF_W
  const dayEnd = 0.5 - w
  const duskEnd = 0.5 + w
  const nightEnd = 1 - w
  const dayRate = 1 + delta
  const nightRate = 1 - delta
  const pW = w + delta * w * NIGHT_WARP_TWO_OVER_PI
  const pDayEnd = pW + (dayEnd - w) * dayRate
  const pDuskEnd = pDayEnd + 2 * w
  const pNightEnd = pDuskEnd + (nightEnd - duskEnd) * nightRate
  let u: number
  if (p >= pW && p <= pDayEnd) {
    u = w + (p - pW) / dayRate
  } else if (p >= pDuskEnd && p <= pNightEnd) {
    u = duskEnd + (p - pDuskEnd) / nightRate
  } else {
    let lo: number, hi: number, pLo: number, pHi: number
    if (p < pW) { lo = 0; hi = w; pLo = 0; pHi = pW }
    else if (p < pDuskEnd) { lo = dayEnd; hi = duskEnd; pLo = pDayEnd; pHi = pDuskEnd }
    else { lo = nightEnd; hi = 1; pLo = pNightEnd; pHi = 1 }
    u = lo + (hi - lo) * ((p - pLo) / Math.max(1e-12, pHi - pLo))
    for (let i = 0; i < 6; i++) {
      const err = phaseFromSolarFrac(u, delta) - p
      if (Math.abs(err) < 1e-14) break
      if (err < 0) lo = u; else hi = u
      const next = u - err / Math.max(1e-6, phaseDerivAtSolarFrac(u, delta))
      u = next > lo && next < hi ? next : 0.5 * (lo + hi)
    }
  }
  return wrapHour(6 + u * 24)
}

/** The hour at room time `now` given an anchor hour, the room time it held, the day length, and night share. */
export function hourAt(anchorHour: number, anchorTime: number, dayLength: number, now: number, nightShare: number = sunNightShare.value): number {
  const elapsed = now - anchorTime
  if (!(dayLength > 0) || !Number.isFinite(dayLength) || !Number.isFinite(elapsed)) return wrapHour(anchorHour)
  const anchorPhase = cyclePhaseFromSolarHour(anchorHour, nightShare)
  const phase = (((anchorPhase + (elapsed % dayLength) / dayLength) % 1) + 1) % 1
  return solarHourFromCyclePhase(phase, nightShare)
}

/**
 * Sidereal star-dome pacing (#1327): stars turn at one constant, slow rate decoupled from
 * `sun.nightShare`'s night-compression warp so pre-sunrise skies never accelerate or ramp.
 * Three times the solar day length with a 3600 s floor keeps every world at or below
 * 0.10 deg/s (Alpine: 3876 s -> 0.093 deg/s) while stopped clocks (`dayLength <= 0`) hold still.
 */
export const STAR_DAY_SCALE = 3
export const STAR_DAY_MIN_SECONDS = 3600

/** Real seconds per full 360 degree star-dome revolution for a solar `dayLength`, or 0 when stopped. */
export function starDayLength(dayLength: number): number {
  if (!(dayLength > 0) || !Number.isFinite(dayLength)) return 0
  return Math.max(dayLength * STAR_DAY_SCALE, STAR_DAY_MIN_SECONDS)
}

/**
 * Smooth, constant-rate sidereal hour in [0, 24) for `starFrame` (#1327), completely decoupled
 * from `sun.nightShare`. Anchored at `anchorHour` when `now === anchorTime`, so stopped clocks
 * and manual `sun.timeOfDay` scrubbing follow cleanly while live playback drifts steadily.
 */
export function siderealHourAt(anchorHour: number, anchorTime: number, dayLength: number, now: number): number {
  const safeAnchor = wrapHour(anchorHour)
  const starDay = starDayLength(dayLength)
  const elapsed = now - anchorTime
  if (!(starDay > 0) || !Number.isFinite(elapsed)) return safeAnchor
  return wrapHour(safeAnchor + ((elapsed % starDay) / starDay) * 24)
}

// ---------------------------------------------------------------------------------------
// The clock
// ---------------------------------------------------------------------------------------

/** Off line, the wall clock in Unix seconds: the same base as a room's server. */
let clock: () => number = roomSeconds
/** Follow the room's clock once networking has synced it (src/net, onRoomClock). */
export function setDayClock(now: () => number): void { clock = now }
/** Room seconds now, as the day reads them. */
export function dayNow(): number { return clock() }

/** The hour now, 0 to 24, from the shared settings and the room clock. */
export function currentHour(now: number = dayNow()): number {
  return hourAt(sunTimeOfDay.value, sunDayEpoch.value, effectiveDayLength(), now)
}

/** The star dome's constant-rate sidereal hour now, 0 to 24, from the shared settings and room clock. */
export function currentSiderealHour(now: number = dayNow()): number {
  return siderealHourAt(sunTimeOfDay.value, sunDayEpoch.value, effectiveDayLength(), now)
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

/**
 * Keep the anchor honest. Call once per page (the Environment does). When this client sets
 * the hour, it is anchored at now; when it changes the day length, or the planet changes the
 * orbit default, the anchor moves to the hour on screen first so only the pace changes; a new
 * planet starts at its recipe's hour. Settings arriving from the room are left as they are:
 * the host who sent them anchored them. Returns the unsubscribe.
 */
export function bindDayClock(): () => void {
  let anchoring = false
  let recipeDay = planetDayLength(currentPlanet().id)
  if (sunDayLength.value < 0 && sunDayEpoch.value === 0) params.set(sunDayLength.def.id, recipeDay, 'preset')
  let length = effectiveDayLength()
  let nightShare = sunNightShare.value
  const anchor = (hour: number, source: ParamSource) => {
    anchoring = true
    try { params.set(sunTimeOfDay.def.id, hour, source); params.set(sunDayEpoch.def.id, dayNow(), source) } finally { anchoring = false }
  }
  // A page that has never anchored starts its first world's day now, at that world's hour.
  if (sunDayEpoch.value === 0) anchor(sunTimeOfDay.value, 'preset')
  return params.onChange((id, value, source) => {
    if (anchoring) return
    if (id === sunTimeOfDay.def.id) {
      if (source !== 'remote') { anchoring = true; try { params.set(sunDayEpoch.def.id, dayNow(), source) } finally { anchoring = false } }
    } else if (id === sunDayEpoch.def.id) {
      // A local reset puts the anchor back to 0: start the day again from now.
      if (source !== 'remote' && value === 0) anchor(sunTimeOfDay.value, source)
    } else if (id === sunNightShare.def.id) {
      const beforeShare = nightShare
      nightShare = sunNightShare.value
      if (source !== 'remote' && beforeShare !== nightShare) {
        anchor(hourAt(sunTimeOfDay.value, sunDayEpoch.value, length, dayNow(), beforeShare), source)
      }
    } else if (id === sunDayLength.def.id || id === 'terrain.look' || id === dayFloor.def.id || id === dayCompression.def.id || id === spreadDays.def.id) {
      const before = length
      const previousRecipe = recipeDay
      recipeDay = planetDayLength(currentPlanet().id)
      if (source !== 'remote' && ((id === sunDayLength.def.id && value === ORBIT_DEFAULT)
        || (id !== sunDayLength.def.id && sunDayLength.value === previousRecipe))) {
        anchoring = true
        try { params.set(sunDayLength.def.id, recipeDay, source) } finally { anchoring = false }
      }
      length = effectiveDayLength()
      if (source === 'remote') return
      if (id === 'terrain.look') anchor(sunTimeOfDay.value, source)
      else if (before !== length) anchor(hourAt(sunTimeOfDay.value, sunDayEpoch.value, before, dayNow(), nightShare), source)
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
