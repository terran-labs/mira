/**
 * Arriving in daylight (#1004, src/world/sky/arrival.ts). The owner, 24 December 2026: "We
 * should also stop dropping players into worlds at night."
 *
 * The bugs these catch: the first player into a world is set down at its pad in the dark, or
 * with dusk minutes away; a second player joining a room moves the sun for the first; a reload
 * or a link that names its hour has that hour replaced.
 *
 * Nothing here pins an hour. The window comes from the registry: `sun.arrivalHour` and its
 * range, `sun.nightShare` and the day length in effect, so retuning any of them moves the
 * expectation with it.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { params } from '../../shared/params'
import { worldSpaceBases } from '../../shared/previewParams'
import { canonicalSeed } from '../../shared/publicWorldIdentity'
import { PROTOCOL_VERSION, type ServerMessage, encodeState } from '../../shared/protocol'
import { emptyInputLike } from '../net/helpers'
import { type Peer, Room } from '../../server/room'
import { applyPlanet, PLANETS } from '../../src/world/planets'
import {
  SUNRISE_HOUR, SUNSET_HOUR, arrivalSetsClock, daylightLeft, isDaylight, localHourAt, setArrivalClock,
} from '../../src/world/sky/arrival'
import { bindDayClock, currentHour, effectiveDayLength, setDayClock } from '../../src/world/sky/dayCycle'
import { sunArrivalHour } from '../../src/world/sky/dayParams'
import { sunNightShare, sunSpatialScale, sunTimeOfDay } from '../../src/world/sky/skyParams'
import { generateTerrain } from '../../src/world/terrain/generate'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { currentTerrainSettings } from '../../src/world/terrain/settings'
import { materializationPointOf } from '../../src/world/terrain/spawn'

let now = 1_800_000_000
let unbind: () => void = () => {}
beforeEach(() => {
  now = 1_800_000_000
  setDayClock(() => now)
  unbind = bindDayClock()
})
afterEach(() => {
  unbind()
  setDayClock(() => Date.now() / 1000)
  for (const p of [sunArrivalHour, sunNightShare, sunSpatialScale]) params.set(p.def.id, p.def.default, 'remote')
})

/** Real seconds of daylight in one day: what is left of the cycle after night's share. */
const daylightSeconds = () => (1 - sunNightShare.value) * effectiveDayLength()
const alone = { others: 0, keepsHour: false }

/** The pad a fresh drop onto this planet and seed arrives at, and the tile's size. */
function padOf(planet: string, seed: number): { x: number; size: number } {
  applyPlanet(planet, seed, { source: 'preset', resetWorld: true })
  // A fresh galaxy drop arrives at the planet's featured landing (src/main.ts, join).
  params.set(worldSpaceBases.def.id, 2, 'preset')
  const data = generateTerrain(seed, currentTerrainSettings())
  return { x: materializationPointOf(new HeightSampler(data)).x, size: data.size }
}

describe('the first player into a world arrives in daylight', () => {
  // The canonical world everyone meets first and a rolled one, on every planet. Each builds a
  // terrain to find its real pad, which is the slow part; the sweep below covers every pad
  // position without one.
  for (const planet of PLANETS) {
    it(`${planet.id}: daylight at the pad with at least half the day ahead`, () => {
      for (const seed of [canonicalSeed(planet.id), 4042]) {
        const pad = padOf(planet.id, seed)
        // Whatever hour the lobby or the recipe left behind, night included.
        params.set(sunTimeOfDay.def.id, 23, 'preset')
        expect(setArrivalClock(pad.x, pad.size, alone), `${planet.id} seed ${seed}`).not.toBeNull()
        const local = localHourAt(currentHour(), pad.x, pad.size)
        expect(isDaylight(local), `${planet.id} seed ${seed}: local hour ${local}`).toBe(true)
        expect(daylightLeft(local, effectiveDayLength())).toBeGreaterThanOrEqual(daylightSeconds() * 0.5 - 1e-6)
      }
    })
  }

  it('holds wherever the pad is, across the whole range of each setting the hour depends on', () => {
    const size = 2048
    for (const arrival of [sunArrivalHour.def.min!, sunArrivalHour.def.default, sunArrivalHour.def.max!]) {
      for (const share of [sunNightShare.def.min!, sunNightShare.def.default, sunNightShare.def.max!]) {
        for (let scale = sunSpatialScale.def.min!; scale <= sunSpatialScale.def.max!; scale++) {
          params.set(sunArrivalHour.def.id, arrival, 'remote')
          params.set(sunNightShare.def.id, share, 'remote')
          params.set(sunSpatialScale.def.id, scale, 'remote')
          for (let i = 0; i <= 32; i++) {
            const x = -size / 2 + size * i / 32
            params.set(sunTimeOfDay.def.id, (i * 7) % 24, 'preset')
            setArrivalClock(x, size, alone)
            const local = localHourAt(currentHour(), x, size)
            expect(local).toBeGreaterThan(SUNRISE_HOUR)
            expect(local).toBeLessThan(SUNSET_HOUR)
            expect(daylightLeft(local, effectiveDayLength())).toBeGreaterThanOrEqual(daylightSeconds() * 0.5 - 1e-6)
          }
        }
      }
    }
  })
})

describe('an arrival that is not the first, or that names its hour, leaves the sun alone', () => {
  it('a joiner, a saved world and a link with its own hour do not set the clock', () => {
    params.set(sunTimeOfDay.def.id, 22, 'preset')
    const before = currentHour()
    expect(arrivalSetsClock({ others: 1, keepsHour: false })).toBe(false)
    expect(setArrivalClock(300, 2048, { others: 1, keepsHour: false })).toBeNull()
    expect(setArrivalClock(300, 2048, { others: 0, keepsHour: true })).toBeNull()
    expect(currentHour()).toBe(before)
  })

  class FakePeer implements Peer {
    json: ServerMessage[] = []
    send(data: string | Uint8Array): void { if (typeof data === 'string') this.json.push(JSON.parse(data)) }
    close(): void {}
    welcome(): Extract<ServerMessage, { type: 'welcome' }> { return this.json.find(m => m.type === 'welcome') as never }
  }
  const hello = (name: string, world: Record<string, number>) =>
    JSON.stringify({ type: 'hello', v: PROTOCOL_VERSION, modes: 2, largeWelcome: true, name, params: world })

  it('the room keeps the first player\'s clock when a second arrives with another', () => {
    const room = new Room('daylight', { now: () => now * 1000 })
    const first = new FakePeer(), second = new FakePeer()
    room.connect(first)
    room.receive(first, hello('A', { 'sun.timeOfDay': 9.5, 'sun.dayEpoch': now }))
    const clock = { hour: room.snapshot().params['sun.timeOfDay'], epoch: room.snapshot().params['sun.dayEpoch'] }
    expect(clock).toEqual({ hour: 9.5, epoch: now })

    // The first player drives for a minute (a room nobody has played in for five minutes is
    // vacated, and a vacated room is an empty one: the next arrival brings its world).
    const driving = () => room.receive(first, encodeState({
      id: 0, t: now, p: [0, 0, 0], q: [0, 0, 0, 1], v: [0, 0, 0], w: [0, 0, 0], input: emptyInputLike(),
    }))
    for (let i = 0; i < 60; i++) { driving(); now += 1 }
    driving()
    // Then a second player whose own page thinks it is the middle of the night, anchored now.
    room.connect(second)
    room.receive(second, hello('B', { 'sun.timeOfDay': 1, 'sun.dayEpoch': now }))
    const params2 = room.snapshot().params
    expect({ hour: params2['sun.timeOfDay'], epoch: params2['sun.dayEpoch'] }).toEqual(clock)
    // The joiner is handed the room's clock, and the first player is sent no change to it.
    expect(second.welcome().params['sun.timeOfDay']).toBe(clock.hour)
    expect(second.welcome().params['sun.dayEpoch']).toBe(clock.epoch)
    expect(first.json.some(m => m.type === 'param' && (m.id === 'sun.timeOfDay' || m.id === 'sun.dayEpoch'))).toBe(false)
    expect(first.json.some(m => m.type === 'reset')).toBe(false)
  })
})
