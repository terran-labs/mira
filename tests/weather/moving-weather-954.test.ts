/**
 * Weather systems that travel (#954), what must stay true:
 *
 *  - A player who joins late sees the sky, the mist and the wet ground everyone else sees.
 *  - The sky never steps, and nothing but another moment altogether counts as other weather.
 *  - The systems travel and the land's own cloud does not: a cap never leaves its peak.
 *  - Ground wets after the rain comes and dries after it has gone.
 *  - Turned off, the weather is the weather it was, to the byte.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { params } from '../../shared/params'
import { weatherSynoptic } from '../../shared/previewParams'
import { EXTREME_MARGIN, columnExtremes } from '../../src/fx/post/cloudColumns'
import { postCloudFogBridge } from '../../src/fx/post/params'
import { createFogCloudBridge } from '../../src/world/weather/fogBridge'
import { type FogMap, buildFogMap } from '../../src/world/weather/fogMap'
import { type ColumnTable, type MovingWeather, movingSteps } from '../../src/world/weather/movingWeather'
import { weatherOrographic, weatherSystemSpeed } from '../../src/world/weather/params'
import { runSteps } from '../../src/world/weather/steps'
import { placeSystems, sampleSystems } from '../../src/world/weather/synoptic'
import { createWeatherMap, weatherLayerSteps } from '../../src/world/weather/weatherMap'
import { mapRain } from '../../src/world/weather/weatherState'
import { setWeatherClock } from '../../src/world/weather/wind'

const SIZE = 4000, T0 = 1.79e9
const hills = { size: SIZE, heightAt: (x: number, z: number) => 60 + 120 * Math.sin(x * 2 * Math.PI / SIZE * 2) * Math.cos(z * 2 * Math.PI / SIZE * 3), liquidAt: () => null, onRegenerate: () => () => {} }
const same = (a: ArrayBufferView, b: ArrayBufferView) => Buffer.from(a.buffer, a.byteOffset, a.byteLength).equals(Buffer.from(b.buffer, b.byteOffset, b.byteLength))
/** Change a setting as the game does. Writing its value tells nobody, and no build starts. */
const set = (p: { def: { id: string } }, value: number) => params.set(p.def.id, value)
/** Go on until it is done, and say how often it was not. What never starts or never ends fails here instead of hanging the run. */
function until(done: () => boolean): number {
  for (let i = 0; i < 20000; i++) if (done()) return i
  throw new Error('still not done after 20,000 goes')
}

afterEach(() => { vi.restoreAllMocks(); for (const p of [weatherSystemSpeed, weatherSynoptic, weatherOrographic, postCloudFogBridge]) p.value = p.def.default })

/** Moving weather by itself, joined at `t`. Look 6 is storm cells, 3 a great spiral, 0 fronts and a volcano's plume. */
const CELLS = 128
function join(t: number, look = 6, speed = 4): { m: MovingWeather; data: Uint8Array } {
  const layers = runSteps(weatherLayerSteps(hills, 7, look, 0, CELLS, true, 1, 0.7))
  const m = runSteps(movingSteps(layers, { speed, heading: 0.7, wetting: 45, drying: 240 }, null, () => t)), data = new Uint8Array(CELLS * CELLS * 4)
  m.show(data)
  return { m, data }
}

describe('travelling systems', () => {
  it('show a late joiner what everyone else sees', () => {
    for (const look of [0, 3, 6]) for (const speed of [1.25, 4, 8]) {
      const early = join(T0, look, speed)
      let t = T0
      for (; t < T0 + 100; t += 0.125) expect(early.m.advance(t, Infinity, early.data)).not.toBe('lost')
      early.m.advance(t, Infinity, early.data)
      const late = join(t, look, speed)
      expect(same(early.data, late.data), `look ${look} at ${speed} m/s`).toBe(true)
      early.m.advance(t + 0.125, Infinity, early.data)
      expect(same(early.m.soak.data, late.m.soak.data), `soak, look ${look} at ${speed} m/s`).toBe(true)
    }
  })

  it('never step the sky, and leave the land its lift', () => {
    for (const look of [0, 3, 6]) {
      const w = join(T0, look), before = w.data.slice(), first = w.data.slice()
      let most = 0, lifted = false
      for (let t = T0; t < T0 + 60; t += 0.125) {
        if (w.m.advance(t, Infinity, w.data) !== 'shown') continue
        for (let i = 0; i < before.length; i++) most = Math.max(most, Math.abs(w.data[i] - before[i]))
        for (let i = 3; i < before.length; i += 4) lifted ||= w.data[i] !== first[i]
        before.set(w.data)
      }
      // A tenth of the whole range in one showing would be seen.
      expect(most, `look ${look}`).toBeLessThan(26)
      expect(lifted).toBe(false)
      expect(same(w.data, first)).toBe(false)
    }
  })

  it('do one thing a frame: show, or renew the mist and the soak, or work at the layout ahead', () => {
    const { m, data } = join(T0)
    let worked = 0, renewals = 0
    for (let t = T0; t < T0 + 20; t += 1 / 64) {
      const slices = m.tally.slices, revision = m.mistRevision, went = m.advance(t, 1, data), did = m.tally.slices - slices
      const renewed = m.mistRevision !== revision
      expect(Number(went === 'shown') + Number(renewed) + Number(did > 0)).toBeLessThanOrEqual(1)
      worked += did; renewals += Number(renewed)
    }
    expect(worked).toBeGreaterThan(0); expect(renewals).toBeGreaterThan(0)
  })

  it('hand over tables that bound every column shown, so no cloud is cut off at its base or top', () => {
    /** The slab of the pairs in these tables, each pair as two cells: its least lift and its most. */
    const slab = (tables: readonly ColumnTable[], spread: number, weather: number) => {
      const cells: number[] = []
      for (const { least, most } of tables) for (let p = 0; p < 65536; p++) if (least[p] <= most[p]) cells.push(0, p >> 8, p & 255, least[p], 0, p >> 8, p & 255, most[p])
      return columnExtremes(cells, spread, 0.5, weather)
    }
    for (const look of [0, 3, 6]) for (const speed of [4, 8]) {
      const { m, data } = join(T0, look, speed)
      let leg = -1, legs = 0
      const bounds: [number, number][] = []
      for (let t = T0; t < T0 + 24; t += 0.125) {
        if (m.advance(t, Infinity, data) !== 'shown') continue
        const sliders = [[1, 1], [0.4, 0.6]] as const
        if (m.leg !== leg) { leg = m.leg; legs++; sliders.forEach(([spread, weather], i) => { bounds[i] = slab(m.columns, spread, weather) }) }
        sliders.forEach(([spread, weather], i) => {
          const [low, high] = columnExtremes(data, spread, 0.5, weather)
          expect(low + EXTREME_MARGIN, `base, look ${look} at ${speed} m/s`).toBeGreaterThanOrEqual(bounds[i][0])
          expect(high - EXTREME_MARGIN, `top, look ${look} at ${speed} m/s`).toBeLessThanOrEqual(bounds[i][1])
        })
      }
      expect(legs).toBeGreaterThan(5)
    }
  })

  it('are carried whole, and leave a plume on its peak', () => {
    const still = placeSystems(7, 6), a = { cover: 0, clear: 0, tower: 0, background: 0 }, b = { ...a }
    const smoking = { ...still, lows: [], highs: [], fronts: [], cells: [], plume: { x: 0.3, z: 0.6, strength: 1, cos: 1, sin: 0 } }
    for (let i = 0; i < 200; i++) {
      const x = (i * 0.137) % 1, z = (i * 0.311) % 1
      sampleSystems(still, x, z, a); sampleSystems(still, x + 0.41, z + 0.77, b, 0.41, 0.77)
      for (const k of ['cover', 'clear', 'tower'] as const) expect(b[k]).toBeCloseTo(a[k], 9)
      expect({ ...sampleSystems(smoking, x, z, b, 0.41, 0.77) }).toEqual({ ...sampleSystems(smoking, x, z, a) })
    }
  })

  it('answer for one place at any time what the whole map shows there then', () => {
    const now = join(T0), later = join(T0 + 47.5), out = { coverage: 0, kind: 0, moisture: 0, lift: 0 }
    for (let i = 0; i < 200; i++) {
      const cx = (i * 37) % CELLS, cz = (i * 53) % CELLS, x = ((cx + 0.5) / CELLS - 0.5) * SIZE, z = ((cz + 0.5) / CELLS - 0.5) * SIZE
      now.m.sampleAt(x, z, T0 + 47.5, out)
      const o = (cz * CELLS + cx) * 4
      ;[out.coverage, out.kind, out.moisture, out.lift].forEach((v, k) => expect(v * 255).toBeCloseTo(later.data[o + k], 3))
    }
  })

  it('wet the ground behind the rain and leave it wet after', () => {
    const w = join(T0)
    let wetter = 0, drier = 0
    for (const { m, data } of [w, join(T0, 3)]) for (let i = 0; i < m.soak.data.length; i += 4) {
      const c = i / 4, ix = c % m.soak.cells, iz = (c - ix) / m.soak.cells, at = (iz * 2 + 1) * CELLS + ix * 2 + 1, o = at * 4
      const rain = mapRain(data[o] / 255, data[o + 1] / 255, data[o + 2] / 255), held = m.soak.data[i] / 255
      wetter = Math.max(wetter, held - rain); drier = Math.max(drier, rain - held)
    }
    // Somewhere the rain has gone and the ground is wet; somewhere it has come and the ground is not yet.
    expect(wetter).toBeGreaterThan(0.1); expect(drier).toBeGreaterThan(0.1)
    // And no place gets wet or dries in a moment.
    let last = w.m.soakAt(300, -200, T0)
    for (let t = T0 + 2; t < T0 + 240; t += 2) { const held = w.m.soakAt(300, -200, t); expect(Math.abs(held - last)).toBeLessThan(0.1); expect(held).toBeGreaterThanOrEqual(0); expect(held).toBeLessThanOrEqual(1); last = held }
  })
})

describe('the map in play while they travel', () => {
  const room = { now: T0 }
  setWeatherClock(() => room.now)
  // With the timer still, a frame's work is counted in slices: the same run on a busy machine as on a quiet one.
  beforeEach(() => { vi.spyOn(performance, 'now').mockReturnValue(5) })
  function enter() {
    const wm = createWeatherMap(hills), fog: { map: FogMap; refreshMap(): void } = { map: buildFogMap(hills, 0, 7, 64), refreshMap() {} }, bridge = createFogCloudBridge(fog, wm)
    bridge.update()
    const frame = (dt: number) => { room.now += dt; wm.move(room.now); wm.step(); bridge.update() }
    return { wm, fog, frame, play(seconds: number) { for (let i = 0; i < seconds * 64; i++) frame(1 / 64) },
      /** Play on until the build that was just asked for is in place. */
      settle() { expect(wm.building).toBe(true); until(() => { frame(1 / 64); return !wm.building }) } }
  }
  type Entered = ReturnType<typeof enter>
  const expectSame = (a: Entered, b: Entered) => {
    expect(same(a.wm.map.data, b.wm.map.data), 'cloud').toBe(true)
    expect(same(a.fog.map.data, b.fog.map.data), 'fog and mist').toBe(true)
    expect(same(a.wm.soakTexture.image.data as Uint8Array, b.wm.soakTexture.image.data as Uint8Array), 'soak').toBe(true)
  }

  it('moves its bytes and nothing else, through a slow frame too, and a newcomer sees the same sky, mist and wet ground', () => {
    room.now = T0; set(weatherSynoptic, 1); set(postCloudFogBridge, 1); set(weatherSystemSpeed, 4)
    const a = enter(), { version, layout, revision } = a.wm, before = a.wm.map.data.slice()
    a.play(10); a.frame(1); a.play(13)
    expect([a.wm.version, a.wm.layout]).toEqual([version, layout])
    expect(a.wm.revision).toBeGreaterThan(revision + 20); expect(a.wm.revision).toBeLessThan(revision + 60)
    expect(same(a.wm.map.data, before)).toBe(false)
    const b = enter()
    a.frame(0)
    expectSame(a, b)
    a.wm.dispose(); b.wm.dispose()
  })

  it('counts another moment as other weather, once, and comes out where the clock is', () => {
    room.now = T0; set(weatherSynoptic, 1); set(weatherSystemSpeed, 4)
    const a = enter(), layout = a.wm.layout
    a.play(1); a.frame(601)
    a.settle()
    // The key ahead of the new moment may still be on its way: the map waits for it and catches up.
    a.play(8)
    expect(a.wm.layout).toBe(layout + 1)
    do a.frame(1 / 64); while (room.now % 2 !== 0)
    a.frame(0)
    const b = enter()
    expectSame(a, b)
    a.wm.dispose(); b.wm.dispose()
  })

  // Laid out at once it is two maps and some thirty of past rain in one frame: a freeze for every tick of a slider.
  it('is never laid out whole in a frame of play, whichever weather setting is moved', () => {
    room.now = T0; set(weatherSynoptic, 1); set(weatherSystemSpeed, 4)
    const a = enter()
    for (const change of [() => set(weatherOrographic, 0.5), () => set(weatherOrographic, 0.4), () => set(weatherSynoptic, 0)]) {
      const { version } = a.wm
      change()
      expect([a.wm.building, a.wm.version]).toEqual([true, version])
      a.settle()
      expect(a.wm.version).toBe(version + 1)
    }
    expect(a.wm.moving).toBe(null)
    a.wm.dispose()
  })

  it('takes up and gives back the fog\'s share as it goes, and is the still weather again when turned off', () => {
    room.now = T0; set(weatherSynoptic, 1); set(postCloudFogBridge, 1)
    const a = enter(), still = a.wm.map.data.slice(), mist = a.fog.map.data.slice()
    set(weatherSystemSpeed, 4)
    a.settle(); a.play(3)
    set(postCloudFogBridge, 0)
    a.frame(1 / 64); a.settle(); a.play(2)
    for (let i = 3; i < a.fog.map.data.length; i += 4) expect(a.fog.map.data[i]).toBe(0)
    set(postCloudFogBridge, 1); set(weatherSystemSpeed, 0)
    a.settle(); a.frame(1 / 64)
    expect(a.wm.moving).toBe(null)
    expect(same(a.wm.map.data, still)).toBe(true)
    expect(same(a.fog.map.data, mist)).toBe(true)
    a.wm.dispose()
  })
})
