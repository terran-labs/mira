/**
 * One weather (#954), what must stay true:
 *
 *  - Everyone in a room is told the same weather, whenever they joined and however fast they draw.
 *  - It is finite everywhere, and the world's edge is no edge: neither the map nor the drift steps there.
 *  - What a shader makes of a texel is what the CPU says stands there, and the cloud and its shadow agree.
 *  - A mountain's wet side faces the wind, whichever way it blows. Flat land has neither side.
 *  - A build spread over frames gives the bytes of one done at once, and nobody reads it half done.
 *  - `version` says the weather jumped, and nothing else does: a history is dropped for that alone.
 */
import { afterEach, describe, expect, it } from 'vitest'
import { columnSpan } from '../../src/fx/post/cloudColumns'
import { MOIST_TOP, localCover } from '../../src/fx/post/cloudLook'
import { postCloudFogBridge } from '../../src/fx/post/params'
import { createFogCloudBridge } from '../../src/world/weather/fogBridge'
import { type FogMap, buildFogMap } from '../../src/world/weather/fogMap'
import {
  WEATHER_MAP_COARSE_CELLS, buildWeatherMap, computeWindTerrain, createWeatherMap, sampleWeatherMap, weatherMapSteps,
} from '../../src/world/weather/weatherMap'
import {
  type DriftLaw, type WeatherDeck, type WeatherFrame, type WeatherSource, buildPace, cloudDriftAt, cloudTurnAt, createWeatherState, emptyWeather, weatherAt, weatherColumn, weatherColumnNode,
} from '../../src/world/weather/weatherState'
import { weatherOrographic, weatherShared, weatherWindTerrain } from '../../src/world/weather/params'

const SIZE = 4000
const HEADINGS = [0, 0.7, Math.PI / 2, 2.4, Math.PI, 4, 5.5]
/** A long ridge across the middle of the world, square to a wind on `heading`, low ground either side. */
const ridge = (heading: number) => ({
  size: SIZE,
  heightAt: (x: number, z: number) => { const d = x * Math.cos(heading) + z * Math.sin(heading); return 4 + 400 * Math.exp(-(d * d) / (260 * 260)) * Math.exp(-(x * x + z * z) / (1500 * 1500)) },
})
/** Ground that meets itself at the edge, as a world's does. */
const hills = { size: SIZE, heightAt: (x: number, z: number) => 60 + 120 * Math.sin(x * 2 * Math.PI / SIZE * 2) * Math.cos(z * 2 * Math.PI / SIZE * 3), liquidAt: () => null }

const deck: WeatherDeck = { cover: 0.5, planetCover: 0.6, amount: 1, usualKind: 0.5, spread: 0.95, base: 300, thickness: 160 }
function frameFor(seed: number, look: number, heading = 0.7): WeatherFrame {
  return {
    map: buildWeatherMap(hills, seed, look, 0, 128, undefined, true, 1, heading), fog: buildFogMap(hills, 0, seed, 64, [], undefined, heading), deck, air: 1,
    wind: { seed, wrap: SIZE, sea: 0, top: 180, storminess: 0.5, speed: 16, gustiness: 0.5, direction: 0, atmosphere: 1 },
    banks: { strength: 1, coast: 1, valley: 1, allDay: 0.5 }, hourAt: () => 6.5,
  }
}

afterEach(() => { for (const p of [weatherShared, weatherWindTerrain, weatherOrographic, postCloudFogBridge]) p.value = p.def.default })

describe('the weather at a place and time', () => {
  it('is the same for everyone who works it out, and finite and in range on every world', () => {
    for (const look of [0, 1, 2, 3, 4, 5, 6, 8, 9]) for (const seed of [1, 4242]) {
      const mine = frameFor(seed, look), theirs = frameFor(seed, look)
      for (let i = 0; i < 60; i++) {
        const x = (i * 733) % 9000 - 4500, z = (i * 1291) % 9000 - 4500, t = 1.79e9 + i * 977.3
        const w = weatherAt(mine, x, z, t)
        expect(weatherAt(theirs, x, z, t)).toEqual(w)
        for (const [k, v] of Object.entries(w)) expect(Number.isFinite(v), `${k} on look ${look}`).toBe(true)
        for (const k of ['cover', 'kind', 'rain', 'wetness', 'fog'] as const) { expect(w[k]).toBeGreaterThanOrEqual(0); expect(w[k]).toBeLessThanOrEqual(1) }
        expect(w.top).toBeGreaterThan(w.base)
      }
    }
  })

  it('is nothing without air, and answers a place or time that is not a number', () => {
    const f = frameFor(7, 2)
    for (const w of [weatherAt({ ...f, air: 0 }, 10, 10, 1.79e9), weatherAt(f, NaN, 0, 1.79e9), weatherAt(f, 0, 0, Infinity)]) {
      expect([w.cover, w.rain, w.wetness, w.windX, w.windZ, w.fog]).toEqual([0, 0, 0, 0, 0, 0])
      expect(Number.isFinite(w.base + w.top + w.fogTop)).toBe(true)
    }
  })

  it('has no seam at the world\'s edge', () => {
    for (const heading of HEADINGS) {
      const f = frameFor(11, 3, heading), a = emptyWeather(), b = emptyWeather()
      for (let i = 0; i < 80; i++) {
        const s = i * SIZE / 80 - SIZE / 2, t = 1.79e9
        for (const [p, q] of [[[SIZE / 2 - 0.01, s], [-SIZE / 2 + 0.01, s]], [[s, SIZE / 2 - 0.01], [s, -SIZE / 2 + 0.01]]]) {
          weatherAt(f, p[0], p[1], t, a); weatherAt(f, q[0], q[1], t, b)
          for (const k of ['cover', 'kind', 'rain', 'wetness', 'fog', 'windX', 'windZ'] as const) expect(Math.abs(a[k] - b[k]), `${k} heading ${heading}`).toBeLessThan(0.01)
          expect(Math.abs(a.base - b.base)).toBeLessThan(0.5)
        }
      }
    }
  })
})

describe('one formula for a column of cloud', () => {
  it('is the cover the shadows are cut from and the heights the march draws', () => {
    const steps = [0, 0.2, 0.5, 0.8, 1]
    for (const coverage of steps) for (const kind of steps) for (const moisture of steps) for (const lift of steps) for (const amount of [0, 0.4, 1]) {
      const d = { ...deck, amount }, c = weatherColumn({ coverage, kind, moisture, lift }, d)
      expect(c.cover).toBeCloseTo(localCover(d.cover, d.planetCover, coverage, lift, amount), 9)
      const span = columnSpan(d.usualKind + (kind - d.usualKind) * amount, moisture, d.spread, MOIST_TOP * amount, undefined, lift * amount)
      expect(c.base).toBeCloseTo(d.base + span.base * d.thickness, 6)
      expect(c.top).toBeCloseTo(d.base + span.top * d.thickness, 6)
    }
  })

  it('builds as shader nodes from a texel alone', async () => {
    const { vec4 } = await import('three/tsl')
    const c = weatherColumnNode(vec4(0.5, 0.5, 0.5, 0))
    for (const k of ['cover', 'kind', 'base', 'top', 'rain'] as const) expect(c[k].isNode, k).toBe(true)
  })
})

describe('cloud drift', () => {
  const law: DriftLaw = { speed: 0.000008, storminess: 0.5, heading: 0.9, seed: 7, cells: 17 }
  /** The short way between two places on the wrapping lattice. */
  const apart = (a: number, b: number) => { const d = a - b; return d - Math.round(d / law.cells) * law.cells }

  it('moves smoothly downwind on the room\'s clock, through every wrap', () => {
    const rate = Math.SQRT2 * 1000 * law.speed * 2
    let along = 0
    for (let i = 0; i < 4000; i++) {
      const t = 1.79e9 + i, a = { ...cloudDriftAt(law, t) }, b = cloudDriftAt(law, t + 1)
      const dx = apart(b.x, a.x), dz = apart(b.z, a.z)
      // Never still, never more than half as fast again: no jump at a wrap of the world or of the sway.
      expect(Math.hypot(dx, dz)).toBeGreaterThan(rate * 0.5); expect(Math.hypot(dx, dz)).toBeLessThan(rate * 1.5)
      along -= dx * Math.cos(law.heading) + dz * Math.sin(law.heading)
    }
    expect(along / (rate * 4000)).toBeCloseTo(1, 2)
  })

  it('stays finite for any law, and still with no speed', () => {
    for (const bad of [{ ...law, cells: 0 }, { ...law, speed: NaN }, { ...law, heading: Infinity }]) { const d = cloudDriftAt(bad, 1.79e9); expect(Number.isFinite(d.x + d.z)).toBe(true) }
    expect({ ...cloudDriftAt({ ...law, speed: 0 }, 5) }).toEqual({ ...cloudDriftAt({ ...law, speed: 0 }, 5000) })
    expect(Number.isFinite(cloudTurnAt(NaN, 1.79e9))).toBe(true)
  })
})

describe('mountain weather', () => {
  it('builds on the side that faces the wind and dries in the lee, from any quarter', () => {
    const n = 64, cell = SIZE / n
    for (const heading of HEADINGS) {
      const ground = ridge(heading), h = new Float32Array(n * n)
      for (let z = 0; z < n; z++) for (let x = 0; x < n; x++) h[z * n + x] = ground.heightAt((x + 0.5) * cell - SIZE / 2, (z + 0.5) * cell - SIZE / 2)
      const { windward, shadow } = computeWindTerrain(h, n, 404, heading)
      const at = (v: Float32Array, along: number) => v[Math.floor((along * Math.sin(heading) + SIZE / 2) / cell) * n + Math.floor((along * Math.cos(heading) + SIZE / 2) / cell)]
      expect(at(windward, -200), `climb, heading ${heading}`).toBeGreaterThan(at(windward, 200) + 0.1)
      expect(at(shadow, 500), `lee, heading ${heading}`).toBeGreaterThan(at(shadow, -500) + 0.2)
    }
  })

  it('leaves flat land alone', () => {
    const { windward, shadow } = computeWindTerrain(new Float32Array(256).fill(5), 16, 5, 1)
    expect(Math.max(...windward, ...shadow)).toBe(0)
  })
})

describe('the map at run time', () => {
  it('built a slice at a time is the map built at once', () => {
    for (const heading of [undefined, 2.4]) {
      const steps = weatherMapSteps(hills, 9, 3, 0, 128, undefined, true, 1, heading)
      let r = steps.next(), slices = 0
      while (!r.done) { slices++; r = steps.next() }
      expect(slices).toBeGreaterThan(20)
      expect(Buffer.from(r.value.data).equals(Buffer.from(buildWeatherMap(hills, 9, 3, 0, 128, undefined, true, 1, heading).data))).toBe(true)
    }
  })

  it('keeps the old map whole until a change in play is ready, and then the texture is what the CPU reads', () => {
    weatherShared.value = 1
    const wm = createWeatherMap({ size: SIZE, heightAt: hills.heightAt, onRegenerate: () => () => {} })
    const before = wm.map.data.slice(), version = wm.version
    weatherWindTerrain.value = 1
    expect(wm.building).toBe(true)
    let frames = 0
    while (!wm.step(0)) { expect(Buffer.from(wm.map.data).equals(Buffer.from(before))).toBe(true); expect(wm.version).toBe(version); frames++ }
    expect(frames).toBeGreaterThan(20)
    expect(wm.version).toBe(version + 1)
    expect(Buffer.from(wm.map.data).equals(Buffer.from(before))).toBe(false)
    expect(wm.texture.image.data).toBe(wm.map.data)
    expect(wm.step()).toBe(false)
    wm.dispose()
  })

  it('does no work on a frame that ran long, and is never starved by a device that is always slow', () => {
    const pace = buildPace()
    for (let i = 0; i < 30; i++) expect(pace(14)).toBeGreaterThan(0)
    expect(pace(40)).toBe(0)
    expect(pace(14)).toBeGreaterThan(0)
    // The device settles at half the speed: the build waits, then goes on.
    let waited = 0
    while (pace(28) === 0) waited++
    expect(waited).toBeGreaterThan(0); expect(waited).toBeLessThan(30)
    for (let i = 0; i < 100; i++) expect(pace(28)).toBeGreaterThan(0)
  })

  it('comes out of a build in play with the fog\'s share in it, once, as a world entered that way has it', () => {
    weatherShared.value = 1; postCloudFogBridge.value = 1
    const land = { size: SIZE, heightAt: hills.heightAt, onRegenerate: () => () => {} }
    const banks = (): { map: FogMap; refreshMap(): void } => ({ map: buildFogMap(hills, 0, 7, 64), refreshMap() {} })
    const played = createWeatherMap(land), fog = banks(), bridge = createFogCloudBridge(fog, played)
    bridge.update()
    weatherWindTerrain.value = 1
    while (!played.step(0)) bridge.update()
    bridge.update(); bridge.update()
    const entered = createWeatherMap(land), otherFog = { ...banks(), map: { ...fog.map, data: fog.map.data.slice() } }
    const unfed = entered.map.data.slice()
    createFogCloudBridge(otherFog, entered).update()
    expect(Buffer.from(entered.map.data).equals(Buffer.from(unfed))).toBe(false)
    expect(Buffer.from(played.map.data).equals(Buffer.from(entered.map.data))).toBe(true)
    expect(Array.from(fog.map.data)).toEqual(Array.from(otherFog.map.data))
    // And it can still be taken back.
    postCloudFogBridge.value = 0; bridge.update()
    expect(Buffer.from(played.map.data).equals(Buffer.from(unfed))).toBe(true)
    played.dispose(); entered.dispose()
  })

  it('takes back what the fog fed without a build', () => {
    const wm = createWeatherMap({ size: SIZE, heightAt: hills.heightAt, onRegenerate: () => () => {} })
    const built = wm.map.data.slice(), version = wm.version, revision = wm.revision
    wm.map.data.fill(9); wm.refresh(); wm.rebuild()
    expect(Buffer.from(wm.map.data).equals(Buffer.from(built))).toBe(true)
    expect(wm.version).toBe(version); expect(wm.revision).toBeGreaterThan(revision + 1)
    wm.dispose()
  })
})

describe('the version a history is keyed to', () => {
  function world() {
    let cells = WEATHER_MAP_COARSE_CELLS, regenerate = () => {}
    const wm = createWeatherMap({ size: SIZE, heightAt: hills.heightAt, onRegenerate: (cb: () => void) => { regenerate = cb; return () => {} } } as never, () => cells)
    const law: DriftLaw = { speed: 0.000008, storminess: 0.5, heading: 0.9, seed: 7, cells: 17 }
    let now = 1.79e9
    const source: WeatherSource = { frame: () => ({ ...frame, map: wm.map }), law: () => law, now: () => now, weatherMap: wm }
    const frame = frameFor(7, 3)
    return { wm, law, state: createWeatherState(source), tick: (s: number) => { now += s }, grow: () => { cells = 256 }, regenerate: () => regenerate() }
  }

  it('holds while the clock runs, the fog feeds the cloud and the map changes size', () => {
    const w = world(), version = w.state.version
    for (let i = 0; i < 5; i++) { w.tick(3600); w.state.update() }
    w.wm.refresh(); w.state.update()
    w.wm.rebuild(); w.state.update()
    w.grow(); expect(w.wm.ensureResolution()).toBe(true); w.state.update()
    expect(w.state.version).toBe(version)
    expect(sampleWeatherMap(w.state.frame.map, 0, 0).coverage).toBeGreaterThanOrEqual(0)
    w.wm.dispose()
  })

  it('moves once for another world, a new layout or a new drift', () => {
    const w = world()
    let version = w.state.version
    const once = (change: () => void) => { change(); w.state.update(); w.state.update(); expect(w.state.version).toBe(++version) }
    once(() => w.regenerate())
    // Another world that also wants another size of map is still another world.
    once(() => { w.grow(); w.regenerate() })
    expect(w.wm.map.cells).toBe(256)
    once(() => { weatherOrographic.value = 0.5 })
    once(() => { weatherShared.value = 1 })
    once(() => { w.law.seed = 8 })
    once(() => { w.law.storminess = 0.9 })
    w.wm.dispose()
  })
})
