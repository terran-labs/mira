/**
 * What a player's clouds do with the room's record of them (#871, src/world/weather/roomClouds.ts):
 *
 *  - Nobody's clouds jump when a slider moves, in a room that keeps a record or in a game with no room at all.
 *  - Until a room's record arrives they go on as they were: nobody sees the new speed from the old start.
 *  - In a room from before the record they do what they always did, or its players would see different clouds.
 *  - The server's idea of the three sliders is the settings' own.
 */
import { afterEach, describe, expect, it } from 'vitest'
import { CLOUD_SLIDERS, type CloudLaw, type CloudMotion, cloudPlaceAt, nextCloudRecord, windBaseHeading } from '../../shared/cloudMotion'
import { params } from '../../shared/params'
import { cloudCoverage } from '../../src/world/sky/skyParams'
import { buildFogMap } from '../../src/world/weather/fogMap'
import { adoptSharedWeather, storminess, weatherShared } from '../../src/world/weather/params'
import { cloudMotion, cloudsAlone, cloudsOfRoom, forgetClouds, takeRoomClouds } from '../../src/world/weather/roomClouds'
import { createWeatherMap } from '../../src/world/weather/weatherMap'
import { createWeatherState, type DriftLaw, type WeatherFrame } from '../../src/world/weather/weatherState'

const START = 1.79e9, SIZE = 4000
const law = (speed = 8e-6, storm = 0.5, direction = 0, seed = 7): CloudLaw => ({ seed, speed, storminess: storm, heading: windBaseHeading(seed, direction) })
const apart = (a: CloudMotion, b: CloudMotion, t: number) => {
  const p = { ...cloudPlaceAt(a, t) }, q = cloudPlaceAt(b, t)
  return Math.max(Math.hypot(p.x - q.x, p.z - q.z), Math.abs(p.turn - q.turn))
}
afterEach(() => { forgetClouds(); cloudsAlone(); weatherShared.value = weatherShared.def.default; adoptSharedWeather() })

it('the server knows the three sliders as the settings have them', () => {
  expect([cloudCoverage, storminess].every(Boolean)).toBe(true)
  for (const s of Object.values(CLOUD_SLIDERS)) {
    const def = params.get(s.id)!.def as { default: number; min: number; max: number }
    expect([def.default, def.min, def.max], s.id).toEqual([s.default, s.min, s.max])
  }
})

describe('a player\'s clouds', () => {
  it('stay where they are when a slider moves in a game with no room', () => {
    let was = cloudMotion(law(), START)
    for (let i = 1; i <= 50; i++) {
      const t = START + i / 60, now = cloudMotion(law(i * 4e-6, i / 50, i * 7), t)
      expect(apart(was, now, t)).toBeLessThan(1e-3)
      was = now
    }
    expect(was).toMatchObject(law(50 * 4e-6, 1, 350))
  })

  it('go on as they were until the room\'s record arrives, then by the record', () => {
    cloudsOfRoom(null)
    const before = cloudMotion(law(), START)
    expect(apart(cloudMotion(law(1e-4), START + 0.2), before, START + 0.2)).toBe(0)
    const record = nextCloudRecord(law(), law(1e-4), START + 0.1)
    takeRoomClouds(record)
    const now = cloudMotion(law(1e-4), START + 0.3)
    expect(now).toEqual(record)
    expect(apart(now, before, START + 0.3)).toBeLessThan(0.1)
    // The next change waits for its record too.
    expect(cloudMotion(law(2e-5), START + 0.4)).toEqual(record)
  })

  it('are the room\'s from the first frame for whoever joins later, and go on alone when it is gone', () => {
    const record = nextCloudRecord(law(), law(1e-4), START - 3600)
    cloudsOfRoom(record)
    expect(cloudMotion(law(1e-4), START, true)).toEqual(record)
    cloudsAlone()
    expect(cloudMotion(law(1e-4), START + 1)).toEqual(record)
    expect(apart(cloudMotion(law(3e-5), START + 2), record, START + 2)).toBeLessThan(1e-3)
  })

  it('do what they always did in a room from before the record', () => {
    cloudsOfRoom(undefined)
    cloudMotion(law(), START)
    expect(apart(cloudMotion(law(9e-6), START + 1), law(9e-6), START + 1)).toBe(0)
  })

  it('drop a record of another world, and keep the one they have when a message is damaged', () => {
    const record = nextCloudRecord(law(), law(1e-4), START)
    cloudsOfRoom(record)
    for (const bad of [undefined, 5, {}, { ...record, z: null }, { ...record, speed: 1 }]) takeRoomClouds(bad)
    expect(cloudMotion(law(1e-4), START + 1)).toEqual(record)
    expect(apart(cloudMotion(law(1e-4, 0.5, 0, 8), START + 2), law(1e-4, 0.5, 0, 8), START + 2)).toBe(0)
  })
})

it('a player\'s clouds go by the whole formula when the room says it has no record', () => {
  cloudsOfRoom(null)
  cloudMotion(law(), START)
  // Half the settings of a new world: in a room that keeps records nothing else would ever put this right.
  expect(cloudMotion(law(1e-4), START + 1)).toEqual(law())
  takeRoomClouds(null)
  expect(cloudMotion(law(1e-4, 0.9, 200), START + 2)).toEqual(law(1e-4, 0.9, 200))
})

describe('the weather a frame draws', () => {
  const ground = { size: SIZE, heightAt: (x: number, z: number) => 60 + 20 * Math.sin(x * 2 * Math.PI / SIZE) * Math.cos(z * 2 * Math.PI / SIZE), liquidAt: () => null }
  function game() {
    const map = createWeatherMap({ ...ground, onRegenerate: () => () => {} } as never)
    const sliders: DriftLaw = { ...law(), cells: 17 }
    const frame = {
      map: map.map, fog: buildFogMap(ground, 0, 7, 64), air: 1, hourAt: () => 6.5, banks: { strength: 1, coast: 1, valley: 1, allDay: 0.5 },
      deck: { cover: 0.5, planetCover: 0.6, liftShare: 0.6, local: 0, amount: 1, usualKind: 0.5, spread: 0.95, base: 300, thickness: 160 },
      wind: { seed: 7, wrap: SIZE, sea: 0, top: 180, storminess: 0.5, speed: 16, gustiness: 0.5, direction: 0, atmosphere: 1 },
    } as WeatherFrame
    let now = START
    const state = createWeatherState({ frame: () => ({ ...frame, map: map.map }), law: () => sliders, now: () => now, motion: cloudMotion, weatherMap: map })
    return { state, sliders, map, step: (s = 1 / 60) => { now += s; state.update() }, now: () => now }
  }
  const short = (d: number) => d - Math.round(d / 17) * 17

  it('does not move at a slider, and says so: no history is dropped', () => {
    params.set(weatherShared.def.id, 1); adoptSharedWeather()
    cloudsOfRoom(null)
    const g = game()
    g.step(); g.step()
    const version = g.state.version
    let was = { ...g.state.drift }, sent: CloudLaw & Partial<{ at: number }> = law()
    for (let i = 1; i <= 120; i++) {
      const next = law(8e-6 + i * 1e-6, 0.5, i * 3)
      Object.assign(g.sliders, next)
      // The room answers every sixth frame, a little late.
      if (i % 6 === 0) { const record = nextCloudRecord(sent, next, g.now() - 0.05); takeRoomClouds(record); sent = record }
      g.step()
      expect(Math.hypot(short(g.state.drift.x - was.x), short(g.state.drift.z - was.z)), `frame ${i}`).toBeLessThan(0.05)
      was = { ...g.state.drift }
    }
    expect(g.state.version).toBe(version)
    g.state.dispose(); g.map.dispose()
  })
})
