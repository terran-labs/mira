/**
 * The weather at one place for the things near the player (#954).
 *
 * A stand-in for `weatherAt` in weatherState.ts, with its field names, until that module is on this
 * branch. To swap: read `activeWeather()?.at(x, z, undefined, out, y)` in `weatherHere`, and delete the
 * rest of this file but `fallNow`. The two rules copied from there are `rainFromMap` and `wetnessUnder`.
 */
import { postCloudBase } from '../../../fx/post/params'
import type { CloudInputs } from '../../Environment'
import { atmosphereValue } from '../params'
import { type WeatherSample, sampleWeatherMap } from '../weatherMap'
import { windDrift } from '../wind'
import type { FallLook } from './looks'

export interface WeatherHere {
  /** 0 dry to 1 a downpour. */
  rain: number
  wetness: number
  /** Metres a second. */
  windX: number; windZ: number
  /** The planet's cloud over the place, 0 to 1, and the height of its base in the world, metres. */
  cover: number; base: number
}

export const emptyWeatherHere = (): WeatherHere => ({ rain: 0, wetness: 0, windX: 0, windZ: 0, cover: 0, base: 0 })

const sample: WeatherSample = { coverage: 0, kind: 0, moisture: 0, lift: 0 }
const wind = { x: 0, y: 0, z: 0 }
const smooth = (lo: number, hi: number, v: number) => { const t = Math.min(1, Math.max(0, (v - lo) / (hi - lo))); return t * t * (3 - 2 * t) }

/**
 * COPY of the rain line of `column` in weatherState.ts (RAIN_COVER, RAIN_KIND, RAIN_DRY, RAIN_PLANET there): heavy,
 * heaped, moist cloud on a world that has cloud. Tune rain there, never here. This goes when that module lands.
 */
const rainFromMap = (s: WeatherSample, planetCover: number) =>
  smooth(0.55, 0.95, s.coverage) * smooth(0.5, 0.85, s.kind) * (0.35 + 0.65 * s.moisture) * smooth(0.05, 0.3, planetCover)
/** COPY of `wetnessUnder` in weatherState.ts. Goes with it. */
const wetnessUnder = (rain: number) => 1 - (1 - rain) ** 3

export function weatherHere(clouds: CloudInputs, x: number, y: number, z: number, out: WeatherHere): WeatherHere {
  out.base = postCloudBase.value * (0.5 + clouds.elevation)
  if (!(atmosphereValue() > 0) || !Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) {
    out.rain = out.wetness = out.windX = out.windZ = out.cover = 0
    return out
  }
  windDrift(x, y, z, wind)
  out.windX = wind.x; out.windZ = wind.z
  const planet = clouds.coverage
  if (clouds.weatherMap) {
    sampleWeatherMap(clouds.weatherMap.map, x, z, sample)
    out.cover = Math.min(1, planet * (0.1 + 1.8 * sample.coverage))
    out.rain = rainFromMap(sample, planet)
  } else { out.cover = planet; out.rain = 0 }
  out.wetness = wetnessUnder(out.rain)
  return out
}

/** The fall on this screen now, for the sound: how hard, and what. Amount 0 whenever none is drawn. */
export const fallNow: { amount: number; look: FallLook | null; built: boolean } = { amount: 0, look: null, built: false }
