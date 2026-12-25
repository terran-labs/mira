/**
 * Fog and cloud as one body of moist air (issue 438, stage 3; preview `post.cloudFogBridge`).
 *
 * The fog banks (fogMap.ts) and the cloud deck's weather (weatherMap.ts) were each laid out from
 * the ground alone and knew nothing of the other: a valley brimming with fog under a clear sky,
 * a front pressed against a mountain with dry air at its foot. Here each reads the other once,
 * on the CPU, when a world's maps are built:
 *
 *   fog to cloud   a foggy valley or coast is moist air, so the weather over it carries more
 *                  cover, more moisture and a flatter, lower kind of cloud. With stage 2's
 *                  heights (cloudColumns.ts) that is a low sheet dipping toward the fog.
 *   cloud to fog   where cloud stands over fog, and where a front meets ground that lifts the
 *                  air, mist rises off the valley's lake and up the flank toward the deck. That
 *                  is the fog map's fourth channel, which the scene fog (fog.ts) draws as a
 *                  tall, thin column over the bank's top.
 *
 * Nothing is added to a shader's textures: the fog reads a channel of the map it already has,
 * and the clouds read the weather map they already have. With the preview off the bridge is
 * all zeros and the weather is the map as built.
 */
import { postCloudFogBridge } from '../../fx/post/params'
import { atmosphereValue } from './params'
import { type FogMap, sampleFogMap } from './fogMap'
import { SLICE_ROWS, runSteps } from './steps'
import { type WeatherFeeder, type WeatherMapData, sampleWeatherMap } from './weatherMap'
import { FEED_COVER, FEED_MOISTURE, FEED_SHEET } from './weatherMix'

const clamp01 = (x: number): number => Math.max(0, Math.min(1, x))

/** A coastal bank feeds the deck this share of what a valley's lake does: sea fog is shallower. */
export const COAST_FEED = 0.6
/** The rising mist's density at its foot as a share of a valley bank's, and the share of it that stays through the day under cloud. */
export const BRIDGE_DENSITY = 0.3, BRIDGE_DAY = 0.4
/** The mist thins to a third over this share of the way from the fog's top to the cloud's base, never under BRIDGE_REACH_LEAST metres. */
export const BRIDGE_REACH = 0.4, BRIDGE_REACH_LEAST = 40

/** How much moist air a fog map cell holds, 0 to 1: what it feeds the cloud over it. */
export function fogFeed(valley: number, coast: number): number {
  return clamp01(Math.max(valley, COAST_FEED * coast))
}

/**
 * The rising mist at a place, 0 to 1. `valley` and `coast` are the fog map there; `coverage`,
 * `moisture` and `lift` the weather map (before any feed). `air` is the world's atmosphere: an
 * airless world has no mist.
 */
export function bridgeAt(valley: number, coast: number, coverage: number, moisture: number, lift: number, air: number): number {
  if (!(air > 0)) return 0
  const cover = clamp01(coverage), wet = clamp01(moisture)
  // A lake of fog under cloud, or under moist air, steams up toward it.
  const rising = fogFeed(valley, coast) * clamp01(0.7 * cover + 0.6 * wet)
  // A front against ground that lifts the air drags mist up the flank, fog below or not.
  const flank = clamp01(lift) * cover * 0.9
  return clamp01(Math.max(rising, flank)) * Math.min(1, air)
}

/** The rising mist of every fog cell, into every `stride`th place of `out` from `first`, a few rows at a time. */
function* mistSteps(fog: FogMap, weather: WeatherMapData, air: number, out: Float32Array, stride: number, first: number): Generator<void, void> {
  const n = fog.cells, d = fog.data, cell = fog.size / n, half = fog.size * 0.5
  const w = { coverage: 0, kind: 0, moisture: 0, lift: 0 }
  for (let z = 0; z < n; z++) {
    const wz = -half + (z + 0.5) * cell
    for (let x = 0; x < n; x++) {
      const i = z * n + x
      sampleWeatherMap(weather, -half + (x + 0.5) * cell, wz, w)
      out[i * stride + first] = bridgeAt(d[i * 4 + 1], d[i * 4], w.coverage, w.moisture, w.lift, air)
    }
    if (z % SLICE_ROWS === SLICE_ROWS - 1) yield
  }
}

/** Write the rising mist into the fog map's fourth channel from the weather over it. `weather` null or `on` false clears it. */
export function writeFogBridge(fog: FogMap, weather: WeatherMapData | null, air: number, on: boolean): void {
  const d = fog.data
  if (!on || !weather || !(air > 0)) {
    for (let i = 3; i < d.length; i += 4) d[i] = 0
    return
  }
  runSteps(mistSteps(fog, weather, air, d, 4, 3))
}

/** What a place's weather becomes over `feed` of moist air (fogFeed): [coverage, kind, moisture], each 0 to 1. */
export function fedWeather(coverage: number, kind: number, moisture: number, feed: number, out: [number, number, number] = [0, 0, 0]): [number, number, number] {
  const f = clamp01(feed)
  out[0] = clamp01(coverage + FEED_COVER * f)
  out[1] = clamp01(kind * (1 - FEED_SHEET * f))
  out[2] = clamp01(moisture + FEED_MOISTURE * f)
  return out
}

/** Feed a freshly built weather map from the fog under it, in place. The lift channel is the ground's and is left alone. */
export function feedWeatherFromFog(weather: WeatherMapData, fog: FogMap, air: number): void {
  if (air > 0) runSteps(feedSteps(weather, fog))
}

const _at = { coast: 0, valley: 0, top: 0 }, _fed: [number, number, number] = [0, 0, 0]
/** What the fog at world (x, z) feeds the cloud over it, 0 to 1. */
function feedAt(fog: FogMap, x: number, z: number): number {
  sampleFogMap(fog, x, z, _at)
  return fogFeed(_at.valley, _at.coast)
}
/** One cell's bytes, at `o` in `d`, given the share of the fog under it at world (x, z). */
function feedCell(d: Uint8Array, o: number, fog: FogMap, x: number, z: number): void {
  const feed = feedAt(fog, x, z)
  if (feed < 0.004) return
  fedWeather(d[o] / 255, d[o + 1] / 255, d[o + 2] / 255, feed, _fed)
  d[o] = Math.round(255 * _fed[0]); d[o + 1] = Math.round(255 * _fed[1]); d[o + 2] = Math.round(255 * _fed[2])
}

/** feedWeatherFromFog on a world with air, a few rows at a time. */
function* feedSteps(weather: WeatherMapData, fog: FogMap): Generator<void, void> {
  const n = weather.cells, cell = weather.size / n, half = weather.size * 0.5
  for (let z = 0; z < n; z++) {
    const wz = -half + (z + 0.5) * cell
    for (let x = 0; x < n; x++) feedCell(weather.data, (z * n + x) * 4, fog, -half + (x + 0.5) * cell, wz)
    if (z % SLICE_ROWS === SLICE_ROWS - 1) yield
  }
}

/** Metres over which the rising mist thins to a third, for a cloud base `cloudBase` metres over the sea and a fog top `fogTop`. */
export function bridgeReach(cloudBase: number, fogTop: number): number {
  const gap = Number.isFinite(cloudBase - fogTop) ? cloudBase - fogTop : 0
  return Math.max(BRIDGE_REACH_LEAST, BRIDGE_REACH * gap)
}

/** How much of the rising mist the hour shows, given the valley fog's own share of its dawn peak: it never drops under BRIDGE_DAY, because cloud keeps it. */
export function bridgeHourShare(valleyShare: number): number {
  return Math.max(BRIDGE_DAY, clamp01(valleyShare))
}

/** What the bridge needs of the two maps' owners. */
export interface BridgeFog {
  readonly map: FogMap | null
  /** Upload the map again after its fourth channel changed. */
  refreshMap(): void
}
export interface BridgeWeather {
  readonly map: WeatherMapData
  /** Counts builds: a new number means the bytes are the map as built, unfed unless `fed` says so. */
  readonly version: number
  /** Put the map back as the ground alone gives it. */
  rebuild(): void
  /** Upload the bytes again after they were changed in place. */
  refresh(): void
  /** What the fog gives a build done over several frames, whether the bytes came with it, and the mist that goes with them (weatherMap.ts). */
  feeder?: WeatherFeeder | null
  readonly fed?: boolean
  readonly mist?: Float32Array | null
  /** A build asked for in play is not in place yet. */
  readonly building?: boolean
  /** The systems travel: the map takes its share of the fog as it goes, and its mist changes with this count. */
  readonly moving?: object | null
  readonly mistRevision?: number
  /** Lay moving weather out again, for other fog. */
  refeed?(atOnce: boolean): void
}

/**
 * Keeps the two maps in step. Call `update()` once a frame: it does nothing until a map was
 * rebuilt or the preview changed, then it re-couples them (a few milliseconds, at world build or
 * on the settings change, never in steady play). A map built over several frames in play comes with its
 * share of the fog already in it, and only the mist worked out beside it is copied here; until it is in
 * place the maps stay as they are, whatever changed, so a change never costs a frame the whole coupling.
 * While the weather's systems travel (movingWeather.ts) the map feeds itself as it goes, and all that is left
 * to do here is to copy its mist when that has changed.
 */
export function createFogCloudBridge(fog: BridgeFog, weather: BridgeWeather): { update(): void; readonly on: boolean } {
  let seenFog: FogMap | null = null, seenVersion = -1, seenOn = false, seenAir = NaN
  /** The fog the last map fed as it was built took its share from. */
  let source: FogMap | null = null, seenMist = -1
  const giving = () => postCloudFogBridge.value > 0 && atmosphereValue() > 0 ? fog.map : null
  weather.feeder = {
    *map(next) {
      const map = source = giving()
      if (!map) return null
      const mist = new Float32Array(map.cells * map.cells)
      yield* mistSteps(map, next, Math.max(0, atmosphereValue()), mist, 1, 0)
      yield* feedSteps(next, map)
      return mist
    },
    feed(x, z) { const map = giving(); return map ? feedAt(map, x, z) : 0 },
  }
  const showMist = (map: FogMap, mist: Float32Array | null) => {
    for (let i = 0, o = 3; o < map.data.length; i++, o += 4) map.data[o] = mist ? mist[i] : 0
    fog.refreshMap()
  }
  return {
    get on() { return seenOn },
    update() {
      const on = postCloudFogBridge.value > 0, air = Math.max(0, atmosphereValue())
      const map = fog.map
      if (weather.moving) {
        const other = map !== seenFog || on !== seenOn || (air > 0) !== (seenAir > 0)
        const served = weather.version !== seenVersion && source === giving()
        // The first fog there is comes as the world is entered, all at once. After that, a slice a frame.
        if (map && other && !served) weather.refeed?.(seenFog === null)
        seenFog = map; seenVersion = weather.version; seenOn = on; seenAir = air
        // Undefined: the weather's own mist is still being laid out, and what is there stands until it comes.
        const revision = weather.mistRevision ?? 0, mist = weather.mist
        if (map && mist !== undefined && seenMist !== revision) { seenMist = revision; showMist(map, mist) }
        return
      }
      seenMist = -1
      if (map === seenFog && weather.version === seenVersion && on === seenOn && (air > 0) === (seenAir > 0)) return
      if (weather.building && seenFog && map) return
      const ready = weather.fed && map && source === map && on && air > 0 ? weather.mist : null
      // Weather that was fed must be the ground's own again before it is read or fed a second time.
      const wasFed = weather.fed || (seenOn && seenAir > 0 && weather.version === seenVersion)
      if (wasFed && !ready) weather.rebuild()
      if (ready && map) showMist(map, ready)
      else if (map) {
        // The mist reads the weather as built; then the weather takes the fog's moisture.
        writeFogBridge(map, weather.map, air, on)
        fog.refreshMap()
        if (on && air > 0) { feedWeatherFromFog(weather.map, map, air); weather.refresh() }
      }
      seenFog = map; seenVersion = weather.version; seenOn = on; seenAir = air
    },
  }
}
