/**
 * Fog and cloud as one body of moist air (issue 438, stage 3), what must stay true:
 *
 *  - With the preview off nothing changes: no rising mist, and the weather is the map as built.
 *    Turning it on and off again leaves the weather exactly as it was.
 *  - An airless world (the Moon) has no mist and its weather is never fed.
 *  - Fog feeds the cloud over it and never dries it; cloud and lifting ground raise mist and
 *    clear dry sky raises none.
 *  - The cloud march's slab holds every column the world's weather has, or a cloud would be cut flat.
 */
import { afterEach, describe, expect, it } from 'vitest'
import {
  BRIDGE_DAY, BRIDGE_REACH_LEAST, bridgeAt, bridgeHourShare, bridgeReach, createFogCloudBridge, fedWeather, feedWeatherFromFog, fogFeed, writeFogBridge,
} from '../../src/world/weather/fogBridge'
import type { FogMap } from '../../src/world/weather/fogMap'
import type { WeatherMapData } from '../../src/world/weather/weatherMap'
import { postCloudFogBridge } from '../../src/fx/post/params'
import { atmosphereValue } from '../../src/world/weather/params'
import { columnExtremes, columnSpan, deckSlab } from '../../src/fx/post/cloudColumns'
import { MOIST_TOP } from '../../src/fx/post/cloudLook'

const steps = (n: number): number[] => Array.from({ length: n + 1 }, (_, i) => i / n)

/** A fog map with a valley lake in one quarter and a coastal bank in another. */
function fogWith(cells = 16): FogMap {
  const data = new Float32Array(cells * cells * 4)
  for (let z = 0; z < cells; z++) for (let x = 0; x < cells; x++) {
    const o = (z * cells + x) * 4
    data[o] = x >= cells / 2 && z < cells / 2 ? 0.8 : 0
    data[o + 1] = x < cells / 2 && z < cells / 2 ? 0.9 : 0
    data[o + 2] = 12
  }
  return { data, cells, size: 1600, sea: 0 }
}
/** Even weather: some cover, cumulus, little moisture, with lifting ground along one edge. */
function weatherWith(cells = 32): WeatherMapData {
  const data = new Uint8Array(cells * cells * 4)
  for (let z = 0; z < cells; z++) for (let x = 0; x < cells; x++) {
    const o = (z * cells + x) * 4
    data[o] = 110; data[o + 1] = 128; data[o + 2] = 60; data[o + 3] = z >= cells - 4 ? 200 : 0
  }
  return { data, cells, size: 1600 }
}

afterEach(() => { postCloudFogBridge.value = postCloudFogBridge.def.default })

describe('the mist that rises toward the cloud', () => {
  it('needs air: none on an airless world, whatever the maps hold', () => {
    for (const v of steps(4)) for (const c of steps(4)) expect(bridgeAt(v, 1 - v, c, 1, c, 0)).toBe(0)
    expect(bridgeAt(1, 1, 1, 1, 1, -1)).toBe(0)
    expect(bridgeAt(1, 1, 1, 1, 1, Number.NaN)).toBe(0)
  })

  it('rises off fog under cloud and up a flank under a front, and not under clear dry sky', () => {
    expect(bridgeAt(0.9, 0, 0, 0, 0, 1)).toBe(0)
    expect(bridgeAt(0, 0, 0, 0, 1, 1)).toBe(0)
    expect(bridgeAt(0, 0, 0.8, 0.8, 0, 1)).toBe(0)
    expect(bridgeAt(0.9, 0, 0.8, 0.5, 0, 1)).toBeGreaterThan(0.5)
    expect(bridgeAt(0, 0, 0.8, 0, 0.7, 1)).toBeGreaterThan(0.4)
    // More cloud over the same fog raises more of it.
    expect(bridgeAt(0.6, 0, 0.9, 0.2, 0, 1)).toBeGreaterThan(bridgeAt(0.6, 0, 0.3, 0.2, 0, 1))
  })

  it('is a share between 0 and 1 for anything the maps could hold', () => {
    for (const a of steps(4)) for (const b of steps(4)) for (const c of steps(4)) for (const air of [0.2, 1, 2.2]) {
      const m = bridgeAt(a, b, c, a, b, air)
      expect(m).toBeGreaterThanOrEqual(0); expect(m).toBeLessThanOrEqual(1)
    }
    expect(bridgeAt(7, -3, 9, 9, 9, 5)).toBeLessThanOrEqual(1)
  })

  it('is written where fog lies under cloud and on the lifting edge, and cleared when off', () => {
    const fog = fogWith(), weather = weatherWith()
    writeFogBridge(fog, weather, 1, true)
    const at = (x: number, z: number) => fog.data[(z * fog.cells + x) * 4 + 3]
    expect(at(2, 2)).toBeGreaterThan(0.2)   // the valley lake
    expect(at(12, 2)).toBeGreaterThan(0.1)  // the coastal bank
    expect(at(4, 10)).toBe(0)               // no fog, no lift
    expect(at(8, 15)).toBeGreaterThan(0.2)  // lifting ground under cover
    for (let i = 0; i < fog.data.length; i += 4) expect(Number.isFinite(fog.data[i + 3])).toBe(true)
    writeFogBridge(fog, weather, 1, false)
    for (let i = 3; i < fog.data.length; i += 4) expect(fog.data[i]).toBe(0)
    writeFogBridge(fog, weather, 1, true)
    writeFogBridge(fog, weather, 0, true)
    for (let i = 3; i < fog.data.length; i += 4) expect(fog.data[i]).toBe(0)
  })

  it('reaches toward the cloud base, and keeps a share through the day', () => {
    expect(bridgeReach(300, 20)).toBeGreaterThan(bridgeReach(120, 20))
    expect(bridgeReach(10, 60)).toBe(BRIDGE_REACH_LEAST)
    expect(bridgeReach(Number.NaN, 0)).toBe(BRIDGE_REACH_LEAST)
    expect(bridgeHourShare(0)).toBe(BRIDGE_DAY)
    expect(bridgeHourShare(1)).toBe(1)
    expect(bridgeHourShare(0.7)).toBeCloseTo(0.7, 12)
  })
})

describe('the cloud over fog', () => {
  it('gains cover and moisture and flattens toward a sheet, and is untouched over dry ground', () => {
    expect(fedWeather(0.4, 0.5, 0.2, 0)).toEqual([0.4, 0.5, 0.2])
    for (const cover of steps(4)) for (const kind of steps(4)) for (const wet of steps(4)) {
      let last = fedWeather(cover, kind, wet, 0)
      for (const feed of steps(5)) {
        const now = fedWeather(cover, kind, wet, feed)
        expect(now[0]).toBeGreaterThanOrEqual(last[0]); expect(now[2]).toBeGreaterThanOrEqual(last[2]); expect(now[1]).toBeLessThanOrEqual(last[1])
        for (const v of now) { expect(v).toBeGreaterThanOrEqual(0); expect(v).toBeLessThanOrEqual(1) }
        last = [...now]
      }
    }
    expect(fogFeed(0, 1)).toBeLessThan(fogFeed(1, 0))
  })

  it('is fed only where the fog lies, and the ground\'s lift is never changed', () => {
    const fog = fogWith(), weather = weatherWith(), before = weather.data.slice()
    feedWeatherFromFog(weather, fog, 1)
    const n = weather.cells, o = (x: number, z: number) => (z * n + x) * 4
    expect(weather.data[o(4, 4)]).toBeGreaterThan(before[o(4, 4)])
    expect(weather.data[o(4, 4) + 2]).toBeGreaterThan(before[o(4, 4) + 2])
    expect(weather.data[o(4, 4) + 1]).toBeLessThan(before[o(4, 4) + 1])
    for (const c of [0, 1, 2]) expect(weather.data[o(8, 22) + c]).toBe(before[o(8, 22) + c])
    for (let i = 3; i < before.length; i += 4) expect(weather.data[i]).toBe(before[i])
  })

  it('is never fed on an airless world', () => {
    const fog = fogWith(), weather = weatherWith(), before = weather.data.slice()
    feedWeatherFromFog(weather, fog, 0)
    expect(Array.from(weather.data)).toEqual(Array.from(before))
  })
})

describe('keeping the two maps in step', () => {
  /** The owners as the Environment has them: a weather map that can be built again, and a fog map. */
  function owners() {
    const built = weatherWith()
    const weather = {
      map: { data: built.data.slice(), cells: built.cells, size: built.size } as WeatherMapData,
      version: 1, refreshed: 0,
      rebuild() { this.map.data.set(built.data); this.version++ },
      refresh() { this.refreshed++ },
    }
    const fog = { map: fogWith() as FogMap | null, refreshed: 0, refreshMap() { this.refreshed++ } }
    return { weather, fog, built }
  }

  it('off: no mist, and the weather is the map as built', () => {
    const { weather, fog, built } = owners()
    postCloudFogBridge.value = 0
    const bridge = createFogCloudBridge(fog, weather)
    bridge.update()
    expect(Array.from(weather.map.data)).toEqual(Array.from(built.data))
    for (let i = 3; i < fog.map!.data.length; i += 4) expect(fog.map!.data[i]).toBe(0)
  })

  it('on, then off again, leaves the weather exactly as it was built', () => {
    expect(atmosphereValue()).toBeGreaterThan(0)
    const { weather, fog, built } = owners()
    postCloudFogBridge.value = 1
    const bridge = createFogCloudBridge(fog, weather)
    bridge.update()
    expect(Array.from(weather.map.data)).not.toEqual(Array.from(built.data))
    let mist = 0
    for (let i = 3; i < fog.map!.data.length; i += 4) mist += fog.map!.data[i]
    expect(mist).toBeGreaterThan(0)
    // Steady: a second frame changes and uploads nothing.
    const fed = weather.map.data.slice(), uploads = weather.refreshed + fog.refreshed
    bridge.update()
    expect(Array.from(weather.map.data)).toEqual(Array.from(fed))
    expect(weather.refreshed + fog.refreshed).toBe(uploads)
    postCloudFogBridge.value = 0
    bridge.update()
    expect(Array.from(weather.map.data)).toEqual(Array.from(built.data))
    for (let i = 3; i < fog.map!.data.length; i += 4) expect(fog.map!.data[i]).toBe(0)
  })

  it('never feeds the weather twice: a rebuilt fog map starts from the weather as built', () => {
    const { weather, fog } = owners()
    postCloudFogBridge.value = 1
    const bridge = createFogCloudBridge(fog, weather)
    bridge.update()
    const once = weather.map.data.slice()
    fog.map = fogWith()
    bridge.update()
    expect(Array.from(weather.map.data)).toEqual(Array.from(once))
  })
})

describe('the slab the cloud march covers', () => {
  it('holds every column the weather has, and never leaves the widest slab', () => {
    for (const spread of [0, 0.65, 1]) for (const usual of [0.2, 0.6]) for (const share of [0, 0.5, 1]) {
      const data = new Uint8Array(64 * 4)
      for (let i = 0; i < 64; i++) { data[i * 4 + 1] = (i * 37) % 256; data[i * 4 + 2] = (i * 91) % 256 }
      const [low, high] = columnExtremes(data, spread, usual, share), widest = deckSlab(spread)
      expect(low).toBeGreaterThanOrEqual(widest[0]); expect(high).toBeLessThanOrEqual(widest[1])
      expect(high).toBeGreaterThan(low)
      for (let i = 0; i < 64; i++) {
        const span = columnSpan(usual + (data[i * 4 + 1] / 255 - usual) * share, data[i * 4 + 2] / 255, spread, MOIST_TOP * share)
        expect(span.base).toBeGreaterThanOrEqual(low); expect(span.top).toBeLessThanOrEqual(high)
      }
    }
  })

  it('holds what the shader reads between two cells', () => {
    // Bilinear reads between a dry sheet and a moist tower: every blend of the two lies inside.
    const data = new Uint8Array([0, 20, 10, 0, 0, 250, 240, 0])
    const [low, high] = columnExtremes(data, 1, 0.5, 1)
    for (const t of steps(50)) {
      const span = columnSpan((20 + (250 - 20) * t) / 255, (10 + (240 - 10) * t) / 255, 1)
      expect(span.base, `blend ${t}`).toBeGreaterThanOrEqual(low)
      expect(span.top, `blend ${t}`).toBeLessThanOrEqual(high)
    }
  })

  it('is lower for a world with no towers, which is the air the march no longer steps through', () => {
    const calm = new Uint8Array([0, 120, 80, 0, 0, 90, 140, 0]), stormy = new Uint8Array([0, 120, 80, 0, 0, 255, 200, 0])
    expect(columnExtremes(calm, 0.65, 0.5, 1)[1]).toBeLessThan(columnExtremes(stormy, 0.65, 0.5, 1)[1] - 0.2)
    expect(columnExtremes(calm, 0.65, 0.5, 1)[1]).toBeLessThan(1)
  })

  it('falls back to the widest slab for an empty map', () => {
    expect(columnExtremes(new Uint8Array(0), 0.65, 0.5, 1)).toEqual(deckSlab(0.65))
  })
})
