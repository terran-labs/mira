/**
 * The weather at one place for the things near the player (#954).
 *
 * A stand-in for `weatherAt` in weatherState.ts, with its field names, until that module is on this
 * branch. To swap: read `activeWeather()?.at(x, z, undefined, out, y)` in `weatherHere`, and delete the
 * rest of this file. Rain is worked out from the same weather map by the same rule; the ground's wetness
 * waits for that module, so here it is where steady rain would leave it.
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
    // weatherState.ts: heavy, heaped, moist cloud, on a world that has cloud.
    out.rain = smooth(0.55, 0.95, sample.coverage) * smooth(0.5, 0.85, sample.kind) * (0.35 + 0.65 * sample.moisture) * smooth(0.05, 0.3, planet)
  } else { out.cover = planet; out.rain = 0 }
  const dry = 1 - out.rain
  out.wetness = 1 - dry * dry * dry
  return out
}

/** The fall on this screen now, for the sound: how hard, and what. Amount 0 whenever none is drawn. */
export const fallNow: { amount: number; look: FallLook | null; built: boolean } = { amount: 0, look: null, built: false }
