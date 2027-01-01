/**
 * One weather (#954), what must stay true:
 *
 *  - Everyone in a room is told the same weather, whenever they joined and however fast they draw.
 *  - It is finite everywhere, and the world's edge is no edge: neither the map nor the drift steps there.
 *  - What a shader makes of a texel is what the CPU says stands there, and the cloud and its shadow agree.
 *  - A mountain's wet side faces the wind, whichever way it blows. Flat land has neither side.
 *  - A build spread over frames gives the bytes of one done at once, and nobody reads it half done.
 *  - `version` says the weather jumped, and nothing else does: a history is dropped for that alone.
 *  - Under cap cloud no rain falls that the cover over the place would not let fall. Turned off, cloud and rain are what they were.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { params } from '../../shared/params'
import { columnSpan } from '../../src/fx/post/cloudColumns'
import { MOIST_TOP, liftShare, localCover, strataFor } from '../../src/fx/post/cloudLook'
import { postCloudBase, postCloudBaseSpread, postCloudBillow, postCloudDepth, postCloudFogBridge, postCloudWeather } from '../../src/fx/post/params'
import { cloudCoverage } from '../../src/world/sky/skyParams'
import type { Terrain } from '../../src/world/Terrain'
import { snapSeaLevel } from '../../src/world/seaLevel'
import { createFogBanks } from '../../src/world/weather/fogBanks'
import { createFogCloudBridge } from '../../src/world/weather/fogBridge'
import { type FogMap, buildFogMap } from '../../src/world/weather/fogMap'
import {
  WEATHER_MAP_COARSE_CELLS, buildWeatherMap, computeWindTerrain, createWeatherMap, rainRule, sampleWeatherMap, weatherMapSteps,
} from '../../src/world/weather/weatherMap'
import {
  type DriftLaw, NUMBERS, type WeatherDeck, type WeatherFrame, type WeatherSource, DOME_TURN_REPEAT, cloudDriftAt, cloudTurnAt, createWeatherState, emptyWeather, fallAllowed, mapRain, rainLet, weatherAt, weatherColumn,
} from '../../src/world/weather/weatherState'
import { sharedTurn, viewColumnNode, weatherColumnNode } from '../../src/world/weather/weatherStateNodes'
import { createWorldWeather } from '../../src/world/weather/worldWeather'
import { adoptSharedWeather, atmosphereValue, weatherCapCloud, weatherOrographic, weatherShared, weatherWindTerrain } from '../../src/world/weather/params'
import { workFor } from '../../src/world/weather/steps'

const SIZE = 4000
const HEADINGS = [0, 0.7, Math.PI / 2, 2.4, Math.PI, 4, 5.5]
/** A long ridge across the middle of the world, square to a wind on `heading`, low ground either side. */
const ridge = (heading: number) => ({
  size: SIZE,
  heightAt: (x: number, z: number) => { const d = x * Math.cos(heading) + z * Math.sin(heading); return 4 + 400 * Math.exp(-(d * d) / (260 * 260)) * Math.exp(-(x * x + z * z) / (1500 * 1500)) },
})
/** Ground that meets itself at the edge, as a world's does. */
const hills = { size: SIZE, heightAt: (x: number, z: number) => 60 + 120 * Math.sin(x * 2 * Math.PI / SIZE * 2) * Math.cos(z * 2 * Math.PI / SIZE * 3), liquidAt: () => null }

const deck: WeatherDeck = { cover: 0.5, planetCover: 0.6, liftShare: 0.6, local: 0, amount: 1, usualKind: 0.5, spread: 0.95, base: 300, thickness: 160 }
function frameFor(seed: number, look: number, heading = 0.7): WeatherFrame {
  return {
    map: buildWeatherMap(hills, seed, look, 0, 128, undefined, true, 1, heading), fog: buildFogMap(hills, 0, seed, 64, [], undefined, heading), deck, air: 1,
    wind: { seed, wrap: SIZE, sea: 0, top: 180, storminess: 0.5, speed: 16, gustiness: 0.5, direction: 0, atmosphere: 1 },
    banks: { strength: 1, coast: 1, valley: 1, allDay: 0.5 }, hourAt: () => 6.5,
  }
}

/** Whether two maps hold the same bytes. */
const same = (a: ArrayBufferView, b: ArrayBufferView) => Buffer.from(a.buffer, a.byteOffset, a.byteLength).equals(Buffer.from(b.buffer, b.byteOffset, b.byteLength))
/** Change a setting as the game does. Writing its value tells nobody, and no build starts. Environment.ts adopts weather.shared. */
const set = (p: { def: { id: string } }, value: number) => { params.set(p.def.id, value); adoptSharedWeather() }
/** Go on until it is done, and say how often it was not. What never starts or never ends fails here instead of hanging the run. */
function until(done: () => boolean): number {
  for (let i = 0; i < 20000; i++) if (done()) return i
  throw new Error('still not done after 20,000 goes')
}

function world() {
  let cells = WEATHER_MAP_COARSE_CELLS, regenerate = () => {}
  const wm = createWeatherMap({ size: SIZE, heightAt: hills.heightAt, onRegenerate: (cb: () => void) => { regenerate = cb; return () => {} } } as never, () => cells)
  const law: DriftLaw = { speed: 0.000008, storminess: 0.5, heading: 0.9, seed: 7, cells: 17 }
  let now = 1.79e9
  const source: WeatherSource = { frame: () => ({ ...frame, map: wm.map }), law: () => law, now: () => now, weatherMap: wm }
  const frame = frameFor(7, 3)
  return { wm, law, state: createWeatherState(source), tick: (s: number) => { now += s }, grow: () => { cells = 256 }, regenerate: () => regenerate() }
}

const OWN = [postCloudWeather, postCloudBaseSpread, postCloudBase, postCloudDepth, postCloudBillow]
afterEach(() => { vi.restoreAllMocks(); for (const p of [weatherCapCloud, cloudCoverage, weatherShared, weatherWindTerrain, weatherOrographic, postCloudFogBridge, ...OWN]) p.value = p.def.default; adoptSharedWeather() })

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

  it('does not move with the cloud sliders a player keeps to themselves', () => {
    const wm = createWeatherMap({ size: SIZE, heightAt: hills.heightAt, onRegenerate: () => () => {} })
    const clouds = { coverage: 0.5, scale: 0.0002, elevation: 0.5, speed: 0.000008, atmosphere: 1, worldSize: SIZE, look: 2 }
    const state = createWorldWeather({ terrain: { size: SIZE, heightAt: hills.heightAt }, clouds, weatherMap: wm, fog: { map: buildFogMap(hills, 0, 7, 64) } })
    const ask = () => { state.update(1.79e9); return [[0, 0], [900, -400], [-1700, 1200]].map(([x, z]) => state.at(x, z)) }
    const before = ask(), version = state.version
    for (const p of OWN) { p.value = p.def.min!; expect(ask(), p.def.id).toEqual(before); p.value = p.def.max!; expect(ask(), p.def.id).toEqual(before) }
    expect(state.version).toBe(version)
    state.dispose(); wm.dispose()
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
    for (const column of [weatherColumnNode, viewColumnNode]) {
      const c = column(vec4(0.5, 0.5, 0.5, 0))
      for (const k of ['cover', 'solid', 'kind', 'base', 'top', 'rain'] as const) expect(c[k].isNode, k).toBe(true)
    }
  })
})

describe('cap cloud', () => {
  const steps = [0, 0.25, 0.5, 0.75, 1], PLANETS = [0, 0.05, 0.12, 0.15, 0.3, 0.45, 0.7, 1], LOW = [0, 0.55, 0.9, 1, 1.1]
  /** Every kind of place on every kind of planet, as worldWeather.ts lays its deck out. */
  function everywhere(look: (d: WeatherDeck, s: { coverage: number; kind: number; moisture: number; lift: number }) => void) {
    for (const planetCover of PLANETS) for (const low of LOW) {
      const cover = Math.min(1, planetCover * low), d = { ...deck, cover, planetCover, liftShare: liftShare(planetCover, cover), local: weatherCapCloud.value > 0 ? 1 : 0 }
      for (const coverage of steps) for (const kind of steps) for (const moisture of steps) for (const lift of steps) look(d, { coverage, kind, moisture, lift })
    }
  }

  it('Rain and snow fall only from cloud the sky draws; diamond dust and ash have their own sources.', () => {
    for (const cap of [0.05, 0.3, 0.6]) {
      weatherCapCloud.value = cap
      let over = 0, most = 0, bare = 0
      everywhere((d, s) => {
        const c = weatherColumn(s, d)
        over = Math.max(over, c.rain - fallAllowed(NUMBERS, c.cover)); most = Math.max(most, c.rain)
        if (c.cover <= 0.3) bare = Math.max(bare, c.rain)
        // Nor does a player who has the sky drawn otherwise change where it rains.
        expect(weatherColumn(s, { ...d, amount: 0 }).rain).toBe(c.rain)
      })
      expect(over, `cap ${cap}`).toBeLessThan(1e-12)
      expect(bare, `cap ${cap}`).toBe(0)
      expect(most, `cap ${cap}`).toBeGreaterThan(0.5)
    }
  })

  it('turned off, leaves the cloud and the rain as they were, to the bit', () => {
    everywhere((d, s) => {
      expect(d.liftShare).toBe(Math.min(1, d.planetCover))
      expect(weatherColumn(s, d).rain).toBe(mapRain(s.coverage, s.kind, s.moisture) * rainLet(NUMBERS, d.planetCover))
    })
  })

  it('never takes cloud away, and does not come to a planet without low cloud', () => {
    const planets = PLANETS.flatMap(planet => LOW.map(low => [planet, Math.min(1, planet * low)] as const))
    const before = planets.map(([planet, cover]) => liftShare(planet, cover))
    weatherCapCloud.value = 0.3
    planets.forEach(([planet, cover], i) => {
      const share = liftShare(planet, cover)
      expect(share).toBeGreaterThanOrEqual(before[i])
      if (cover === 0) expect(share).toBe(before[i])
    })
    expect(liftShare(0.15, 0.15)).toBeGreaterThan(liftShare(0.15, 0.15 * 0.55))
  })

  it('has the ground remember rain by the same deck the sky is drawn with, on every planet', () => {
    const look = params.get('terrain.look')!, usual = look.value
    weatherCapCloud.value = 0.3; cloudCoverage.value = 0.15
    for (let l = 0; l < 10; l++) {
      look.value = l
      const wm = createWeatherMap({ size: SIZE, heightAt: hills.heightAt, onRegenerate: () => () => {} })
      const clouds = { coverage: cloudCoverage.value, scale: 0.0002, elevation: 0.5, speed: 0.000008, atmosphere: atmosphereValue(), worldSize: SIZE, look: l }
      const state = createWorldWeather({ terrain: { size: SIZE, heightAt: hills.heightAt }, clouds, weatherMap: wm, fog: { map: null } })
      expect(state.frame.deck, `look ${l}`).toMatchObject(rainRule()!)
      expect(state.frame.deck.cover, `look ${l}`).toBeCloseTo(0.15 * strataFor(l, 1).cumulus, 12)
      state.dispose(); wm.dispose()
    }
    look.value = usual
  })
})

describe('cloud drift', () => {
  it('leaves a shader built with weather.shared off exactly as it was', () => {
    const today = { today: true }
    expect(sharedTurn(today, 0.004)).toBe(today)
    set(weatherShared, 1)
    expect(sharedTurn(today, 0.004)).not.toBe(today)
  })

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

  // The clouds of the lowest levels do not repeat over a world. Each time the drift came round, every one of them was another.
  it('comes round seldom, and never runs so far out that a shader can no longer tell two wisps apart', () => {
    let rounds = 0, before = { ...cloudDriftAt(law, 1.79e9) }
    for (let t = 10; t <= 86400; t += 10) {
      const now = { ...cloudDriftAt(law, 1.79e9 + t) }
      if (Math.abs(now.x - before.x) > 1 || Math.abs(now.z - before.z) > 1) rounds++
      // The sky takes it as a thousandth of itself, in single precision.
      for (const v of [now.x, now.z]) expect(Math.abs(v - Math.fround(v / 1000) * 1000)).toBeLessThan(0.001)
      before = now
    }
    // Once for each way at the very most in a day.
    expect(rounds).toBeLessThan(3)
  })

  // The dome's noise repeats over no turn, so each time its turn comes round every cloud of the lowest levels is another (#871).
  it('turns the dome\'s clouds as fast as the baked ones, and round no oftener than the drift', () => {
    const at = (t: number) => cloudTurnAt(law.speed, 1.79e9 + t, DOME_TURN_REPEAT), rate = cloudTurnAt(law.speed, 1.79e9 + 100) - cloudTurnAt(law.speed, 1.79e9)
    let turns = 0, drifts = 0, was = { ...cloudDriftAt(law, 1.79e9) }
    expect(at(100) - at(0)).toBeCloseTo(rate, 6)
    for (let t = 100; t <= 40 * 86400; t += 100) {
      if (at(t) < at(t - 100)) turns++
      const now = { ...cloudDriftAt(law, 1.79e9 + t) }
      if (Math.abs(now.x - was.x) > law.cells || Math.abs(now.z - was.z) > law.cells) drifts++
      was = now
    }
    expect(turns).toBeGreaterThan(0); expect(turns).toBeLessThan(drifts)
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
    set(weatherShared, 1)
    const wm = createWeatherMap({ size: SIZE, heightAt: hills.heightAt, onRegenerate: () => () => {} })
    const before = wm.map.data.slice(), version = wm.version
    set(weatherWindTerrain, 1)
    expect(wm.building).toBe(true)
    const frames = until(() => {
      if (wm.step(0)) return true
      expect(same(wm.map.data, before)).toBe(true); expect(wm.version).toBe(version)
      return false
    })
    expect(frames).toBeGreaterThan(20)
    expect(wm.version).toBe(version + 1)
    expect(Buffer.from(wm.map.data).equals(Buffer.from(before))).toBe(false)
    expect(wm.texture.image.data).toBe(wm.map.data)
    expect(wm.step()).toBe(false)
    wm.dispose()
  })

  it('stops after its share of a frame, even where the browser\'s timer stands still, and does nothing while held', () => {
    set(weatherShared, 1)
    const w = world(), before = w.wm.map.data.slice()
    set(weatherWindTerrain, 1)
    vi.spyOn(performance, 'now').mockReturnValue(5)
    for (let i = 0; i < 100; i++) expect(w.state.update(undefined, true)).toBe(false)
    const frames = until(() => {
      if (w.state.update()) return true
      expect(same(w.wm.map.data, before)).toBe(true)
      return false
    })
    expect(frames).toBeGreaterThan(3)
    w.wm.dispose()
  })

  it('starts no work that would not fit in what is left of a frame\'s share, but never stands still', () => {
    let now = 0
    vi.spyOn(performance, 'now').mockImplementation(() => now)
    const slices = function* (count: number, ms: number): Generator<void, void> { for (let i = 0; i < count; i++) { now += ms; yield } }
    const tally = { slices: 0, longest: 0 }
    const frame = (job: Generator<void, void>) => { const from = now, before = tally.slices; workFor(job, 1, tally); return [tally.slices - before, now - from] }
    const [done, took] = frame(slices(9, 0.4))
    expect(done).toBe(2); expect(took).toBeLessThanOrEqual(1)
    // Dearer than the whole share: one a frame, or a slow phone would never get its map.
    expect(frame(slices(9, 5))[0]).toBe(1)
    // And one long pause does not hold the work back for good.
    const quick = slices(999, 0.1)
    for (let i = 0; i < 20; i++) frame(quick)
    expect(frame(quick)[0]).toBeGreaterThan(5)
  })

  // A Pixel that drew 24 frames a second waited 10 to 14 s for weather that a phone drawing 60 had in five.
  it('takes about as long to lay weather out where few frames are drawn as where many are, and never holds a frame long', () => {
    const wait = (fps: number, hitch = 0) => {
      const { wm, state, tick } = world()
      let now = 0, longest = 0
      // Every slice takes a fifth of a millisecond by this clock.
      vi.spyOn(performance, 'now').mockImplementation(() => now += 0.2)
      set(weatherWindTerrain, weatherWindTerrain.value > 0 ? 0 : 1)
      expect(wm.building).toBe(true)
      const frames = until(() => { tick(hitch || 1 / fps); const from = now; state.update(); longest = Math.max(longest, now - from); return !wm.building })
      vi.restoreAllMocks()
      wm.dispose()
      return { seconds: frames / fps, longest }
    }
    const many = wait(60), few = wait(24)
    expect(few.seconds).toBeLessThan(many.seconds * 1.4)
    // However long the frame before was.
    expect(wait(24, 2).longest).toBeLessThan(5)
  })

  it('lays the fog out again under a turned wind a slice at a time, and both maps end as a world entered that way has them', () => {
    set(postCloudFogBridge, 1)
    const land = { size: SIZE, heightAt: hills.heightAt, liquidKindAt: () => null, onRegenerate: () => () => {} } as unknown as Terrain
    const enter = () => { const banks = createFogBanks(land), wm = createWeatherMap(land), bridge = createFogCloudBridge(banks, wm); bridge.update(); return { banks, wm, bridge, leave() { banks.dispose(); wm.dispose() } } }
    const played = enter(), fog = played.banks.map!, before = fog.data.slice()
    set(weatherWindTerrain, 1)
    const frames = until(() => {
      if (!played.banks.step(0)) return true
      if (played.banks.map === fog) expect(same(fog.data, before)).toBe(true)
      played.bridge.update()
      return false
    })
    expect(frames).toBeGreaterThan(20)
    until(() => { played.bridge.update(); return played.wm.step(0) })
    played.bridge.update()
    const entered = enter()
    expect(same(played.banks.map!.data, entered.banks.map!.data)).toBe(true)
    expect(same(played.banks.map!.data, before)).toBe(false)
    expect(same(played.wm.map.data, entered.wm.map.data)).toBe(true)
    played.leave(); entered.leave()
  })

  it('comes out of a build in play with the fog\'s share in it, once, as a world entered that way has it', () => {
    set(weatherShared, 1); set(postCloudFogBridge, 1)
    const land = { size: SIZE, heightAt: hills.heightAt, onRegenerate: () => () => {} }
    const banks = (): { map: FogMap; refreshMap(): void } => ({ map: buildFogMap(hills, 0, 7, 64), refreshMap() {} })
    const played = createWeatherMap(land), fog = banks(), bridge = createFogCloudBridge(fog, played)
    bridge.update()
    set(weatherWindTerrain, 1)
    until(() => { bridge.update(); return played.step(0) })
    bridge.update(); bridge.update()
    const entered = createWeatherMap(land), otherFog = { ...banks(), map: { ...fog.map, data: fog.map.data.slice() } }
    const unfed = entered.map.data.slice()
    createFogCloudBridge(otherFog, entered).update()
    expect(Buffer.from(entered.map.data).equals(Buffer.from(unfed))).toBe(false)
    expect(Buffer.from(played.map.data).equals(Buffer.from(entered.map.data))).toBe(true)
    expect(same(fog.map.data, otherFog.map.data)).toBe(true)
    // And it can still be taken back.
    set(postCloudFogBridge, 0); bridge.update()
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

  // The bug: a host raises the sea, the fog couples again, and the sky keeps the cloud of the old coast.
  it.each(['world.lavaAltitude', 'terrain.look', 'world.seed', 'ice on a lake'])('has the ground of today once the fog couples again after a move of %s', what => {
    let ice = -Infinity
    const land = { size: SIZE, heightAt: (x: number, z: number) => Math.max(hills.heightAt(x, z), ice), onRegenerate: () => () => {} }
    const enter = () => {
      const wm = createWeatherMap(land), bridge = createFogCloudBridge({ map: buildFogMap(hills, 0, 7, 64), refreshMap() {} }, wm)
      bridge.update()
      return { wm, bridge }
    }
    const setting = params.get(what), usual = setting?.value
    set(postCloudFogBridge, 1)
    const played = enter(), before = played.wm.map.data.slice(), version = played.wm.version
    if (setting) { params.set(what, what === 'world.lavaAltitude' ? 40 : 5); snapSeaLevel() } else ice = 30
    set(postCloudFogBridge, 0); played.bridge.update()
    set(postCloudFogBridge, 1); played.bridge.update()
    const entered = enter()
    if (setting) { params.set(what, usual!); snapSeaLevel() }
    expect(same(entered.wm.map.data, before)).toBe(false)
    expect(same(played.wm.map.data, entered.wm.map.data)).toBe(true)
    // Whoever keeps something made from the bytes by their version makes it again.
    expect(played.wm.version).toBeGreaterThan(version)
    played.wm.dispose(); entered.wm.dispose()
  })
})

describe('the version a history is keyed to', () => {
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
    once(() => { set(weatherOrographic, 0.5) })
    once(() => { set(weatherShared, 1) })
    once(() => { w.law.seed = 8 })
    once(() => { w.law.storminess = 0.9 })
    w.wm.dispose()
  })

  it('moves once when the clock is set right or a page comes back, and not for a frame, however slow', () => {
    set(weatherShared, 1)
    const w = world(); w.state.update()
    let version = w.state.version
    for (const s of [1 / 120, 1 / 30, 0.2, 0.7, 1.5]) { w.tick(s); w.state.update() }
    expect(w.state.version).toBe(version)
    for (const s of [600, -3]) { w.tick(s); w.state.update(); w.tick(1 / 60); w.state.update(); expect(w.state.version, `${s} s`).toBe(++version) }
    // A deck that stands still has nowhere to jump to.
    w.law.speed = 0; w.state.update(); version = w.state.version
    w.tick(600); w.state.update()
    expect(w.state.version).toBe(version)
    w.wm.dispose()
  })
})
