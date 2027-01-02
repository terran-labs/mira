/**
 * The two weather maps as numbers: what a cell of each holds, the value at a place, and how much of the fog
 * the hour shows. The half of weatherMap.ts and fogMap.ts that needs no renderer, kept apart so
 * weatherState.ts can answer without loading one (#954). Both files hand these on under their old names.
 */
import { DEFAULT_DAYLIGHT, wrapHour } from '../sky/skyMath'
import { fogNightBankShare } from '../../../shared/previewParams'

const smooth = (e0: number, e1: number, x: number) => { const t = Math.min(1, Math.max(0, (x - e0) / (e1 - e0))); return t * t * (3 - 2 * t) }

export interface WeatherMapData {
  /** coverage, kind, moisture, lift; one byte each per cell, row major (z rows). */
  data: Uint8Array
  cells: number
  /** World tile side (m), centred on the origin; the map wraps with it. */
  size: number
}

export interface WeatherSample { coverage: number; kind: number; moisture: number; lift: number }

/** The map at a world position, bilinear and wrapping, each channel 0..1. Pass `out` to reuse an object each frame. */
export function sampleWeatherMap(map: WeatherMapData, x: number, z: number, out: WeatherSample = { coverage: 0, kind: 0, moisture: 0, lift: 0 }): WeatherSample {
  if (!Number.isFinite(x) || !Number.isFinite(z) || !(map.size > 0) || !(map.cells > 0)) {
    out.coverage = 0; out.kind = 0; out.moisture = 0; out.lift = 0
    return out
  }
  const n = map.cells, fx = (x / map.size + 0.5) * n - 0.5, fz = (z / map.size + 0.5) * n - 0.5
  const ix = Math.floor(fx), iz = Math.floor(fz), tx = fx - ix, tz = fz - iz
  let x0: number, x1: number, z0: number, z1: number
  if ((n & (n - 1)) === 0) {
    const mask = n - 1
    x0 = ix & mask; x1 = (x0 + 1) & mask
    z0 = (iz & mask) * n; z1 = ((iz + 1) & mask) * n
  } else {
    x0 = ((ix % n) + n) % n; x1 = x0 + 1 < n ? x0 + 1 : 0
    z0 = (((iz % n) + n) % n) * n; z1 = z0 + n < n * n ? z0 + n : 0
  }
  const i00 = (z0 + x0) * 4, i10 = (z0 + x1) * 4, i01 = (z1 + x0) * 4, i11 = (z1 + x1) * 4
  const d = map.data
  const inv255 = 1 / 255
  const w00 = (1 - tx) * (1 - tz) * inv255
  const w10 = tx * (1 - tz) * inv255
  const w01 = (1 - tx) * tz * inv255
  const w11 = tx * tz * inv255
  out.coverage = d[i00] * w00 + d[i10] * w10 + d[i01] * w01 + d[i11] * w11
  out.kind = d[i00 + 1] * w00 + d[i10 + 1] * w10 + d[i01 + 1] * w01 + d[i11 + 1] * w11
  out.moisture = d[i00 + 2] * w00 + d[i10 + 2] * w10 + d[i01 + 2] * w01 + d[i11 + 2] * w11
  out.lift = d[i00 + 3] * w00 + d[i10 + 3] * w10 + d[i01 + 3] * w01 + d[i11 + 3] * w11
  return out
}

export interface FogMap {
  /**
   * coast, valley, valley fog top (m above the sea), rising mist; per cell, row major (z rows).
   * The fourth is the fog-to-cloud bridge (fogBridge.ts): 0 as built, written once the weather is known.
   */
  data: Float32Array
  cells: number
  /** World tile side (m), centred on the origin; the map wraps with it. */
  size: number
  sea: number
}

/** The reference window for reports. In play the peak follows local sunrise. */
const peak = DEFAULT_DAYLIGHT.sunrise
export const FOG_DAWN = { peak, spread: 0.7, from: peak - 1.25, to: peak + 1.25 }

/** The map's value (coast, valley, floor) at world (x, z), bilinear and wrapping, for the CPU. */
export function sampleFogMap(map: FogMap, x: number, z: number, out: { coast: number; valley: number; top: number; bridge?: number } = { coast: 0, valley: 0, top: 0 }) {
  if (!Number.isFinite(x) || !Number.isFinite(z) || !(map.size > 0) || !(map.cells > 0)) {
    out.coast = 0; out.valley = 0; out.top = 0
    if (out.bridge !== undefined) out.bridge = 0
    return out
  }
  const n = map.cells, fx = (x / map.size + 0.5) * n - 0.5, fz = (z / map.size + 0.5) * n - 0.5
  const ix = Math.floor(fx), iz = Math.floor(fz), tx = fx - ix, tz = fz - iz
  let x0: number, x1: number, z0: number, z1: number
  if ((n & (n - 1)) === 0) {
    const mask = n - 1
    x0 = ix & mask
    x1 = (x0 + 1) & mask
    z0 = (iz & mask) * n
    z1 = ((iz + 1) & mask) * n
  } else {
    x0 = ((ix % n) + n) % n; x1 = x0 + 1 < n ? x0 + 1 : 0
    z0 = (((iz % n) + n) % n) * n; z1 = z0 + n < n * n ? z0 + n : 0
  }
  const i00 = (z0 + x0) * 4, i10 = (z0 + x1) * 4, i01 = (z1 + x0) * 4, i11 = (z1 + x1) * 4
  const d = map.data
  const w00 = (1 - tx) * (1 - tz), w10 = tx * (1 - tz), w01 = (1 - tx) * tz, w11 = tx * tz
  out.coast = d[i00] * w00 + d[i10] * w10 + d[i01] * w01 + d[i11] * w11
  out.valley = d[i00 + 1] * w00 + d[i10 + 1] * w10 + d[i01 + 1] * w01 + d[i11 + 1] * w11
  out.top = d[i00 + 2] * w00 + d[i10 + 2] * w10 + d[i01 + 2] * w01 + d[i11 + 2] * w11
  // The rising mist (fogBridge.ts), for a caller that asks for it.
  if (out.bridge !== undefined) out.bridge = d[i00 + 3] * w00 + d[i10 + 3] * w10 + d[i01 + 3] * w01 + d[i11 + 3] * w11
  return out
}

const INV_DAWN_2W2 = -1 / (2 * FOG_DAWN.spread * FOG_DAWN.spread)
const INV_EVE_2W2 = -1 / (2 * 1.5 * 1.5)
let lastFogHour = NaN, lastSunrise = NaN, lastFogAllDay = NaN, lastFogNightShare = NaN, lastFogCoast = 0, lastFogValley = 0

/** Mire keeps its morning and evening mist. Local solar time can cross midnight at the map seam. */
export function mireFogScale(hour: number): number {
  if (!Number.isFinite(hour)) return 1
  const h = wrapHour(hour)
  return 1 - 0.65 * smooth(8, 11.5, h) * (1 - smooth(15, 18, h))
}

/**
 * How much of each kind of fog the hour shows, 0 to 1 of the dawn peak. Both peak briefly at
 * dawn (FOG_DAWN: about an hour of thick fog around sunrise), the show. Outside the dawn window
 * the night bank setting determines how far the coast's fog returns in the evening, and the
 * valleys hold that much through the night, lifting by about 10 h. Midday is clear. `allDay`
 * keeps that share of the peak at any hour (a marsh).
 */
export function fogHourWeights(hour: number, allDay = 0, out?: { coast: number; valley: number }, sunrise = FOG_DAWN.peak): { coast: number; valley: number } {
  const res = out ?? { coast: 0, valley: 0 }
  if (!Number.isFinite(hour)) {
    res.coast = 0; res.valley = 0
    return res
  }
  const safeAllDay = Number.isFinite(allDay) ? allDay : 0
  const nightShare = fogNightBankShare.value
  if (hour === lastFogHour && sunrise === lastSunrise && safeAllDay === lastFogAllDay && nightShare === lastFogNightShare) {
    res.coast = lastFogCoast
    res.valley = lastFogValley
    return res
  }
  allDay = safeAllDay
  const h = ((hour % 24) + 24) % 24
  let dDawn = Math.abs(h - sunrise)
  if (dDawn > 12) dDawn = 24 - dDawn
  // Night: from 21 h to 7.5 h, easing out by 10 h and in from 18.5 h.
  const night = h >= 21 || h <= 7.5 ? 1 : h < 10 ? 1 - smooth(7.5, 10, h) : h > 18.5 ? smooth(18.5, 21, h) : 0
  const dawn = dDawn > 3.5 && night > 0.001 ? 0 : Math.exp(dDawn * dDawn * INV_DAWN_2W2)
  let dEve = Math.abs(h - 20.5)
  if (dEve > 12) dEve = 24 - dEve
  const coastNight = night === 1 && dEve > 1.2 ? 0.75 : Math.max(Math.exp(dEve * dEve * INV_EVE_2W2), 0.75 * night)
  const coast = Math.max(dawn, nightShare * coastNight)
  const valley = Math.max(dawn, nightShare * night)
  res.coast = lastFogCoast = allDay + (1 - allDay) * coast
  res.valley = lastFogValley = allDay + (1 - allDay) * valley
  lastSunrise = sunrise
  lastFogHour = hour
  lastFogAllDay = allDay
  lastFogNightShare = nightShare
  return res
}
