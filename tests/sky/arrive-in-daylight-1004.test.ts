/**
 * Arriving in daylight (#1004, src/world/sky/arrival.ts). The owner, 24 December 2026: "We
 * should also stop dropping players into worlds at night."
 *
 * The bugs these catch: the first player into a world is set down at its pad in the dark, or
 * with dusk minutes away; a second player joining a room moves the sun for the first; a reload
 * or a link that names its hour has that hour replaced; a player joining a public world while its
 * pad is in night starts in the dark, in water, off the road or in a canyon's shade; an invited
 * friend is sent away from the player who invited them, or set down in the dark beside nobody,
 * because everyone there has dropped and the room only keeps their places; a second newcomer is
 * sent back to the dark pad because the first still stands on the seat they would both have had.
 *
 * Nothing here pins an hour. The window comes from the registry: `sun.arrivalHour` and its
 * range, `sun.nightShare` and the day length in effect, so retuning any of them moves the
 * expectation with it.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import * as THREE from 'three/webgpu'
import { params, worldLavaAltitude } from '../../shared/params'
import { worldSpaceBases } from '../../shared/previewParams'
import { canonicalSeed } from '../../shared/publicWorldIdentity'
import { PROTOCOL_VERSION, type ServerMessage, encodeState } from '../../shared/protocol'
import { emptyInputLike } from '../net/helpers'
import { type Peer, Room } from '../../server/room'
import { applyPlanet, PLANETS } from '../../src/world/planets'
import {
  SUNRISE_HOUR, SUNSET_HOUR, arrivalSetsClock, daylightLeft, isDaylight, localHourAt, setArrivalClock, sunToward,
} from '../../src/world/sky/arrival'
import { bindDayClock, currentHour, effectiveDayLength, setDayClock } from '../../src/world/sky/dayCycle'
import { sunArrivalHour } from '../../src/world/sky/dayParams'
import { sunNightShare, sunSpatialScale, sunTimeOfDay } from '../../src/world/sky/skyParams'
import { generateTerrain } from '../../src/world/terrain/generate'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { currentTerrainSettings } from '../../src/world/terrain/settings'
import { arrivalPlacesOf, HUMAN_CLEAR_RADIUS, materializationPointOf } from '../../src/world/terrain/spawn'
import { lavaSurfaceAt } from '../../src/world/terrain/lava'
import { nearCavern } from '../../src/world/terrain/caves/cavernLayout'
import { sunReaches } from '../../src/world/terrain/daySeat'
import { wrapDistance } from '../../shared/wrap'
import { linkInvitesTo } from '../../src/core/roomAddress'
import { MEET } from '../../src/world/creatures/meet'
import { readLinkStart } from '../../src/world/linkStart'
import { inviteAddress } from '../../src/ui/LobbyAddress'
import { NetClient } from '../../src/net'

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

/** The pad a fresh drop onto this planet and seed arrives at, the tile's size and the ground. */
function padOf(planet: string, seed: number) {
  applyPlanet(planet, seed, { source: 'preset', resetWorld: true })
  // A fresh galaxy drop arrives at the planet's featured landing (src/main.ts, join).
  params.set(worldSpaceBases.def.id, 2, 'preset')
  const data = generateTerrain(seed, currentTerrainSettings())
  const sampler = new HeightSampler(data), pad = materializationPointOf(sampler)
  return { x: pad.x, size: data.size, pad, data, sampler }
}

/**
 * Joins a room through the real placement code, on this ground, and says where the player was set down. `first` is where the
 * other player stands; `late`, they are heard from only once this one has been placed.
 */
function joinRoomOn(world: ReturnType<typeof padOf>, roomKind: 'public' | 'universe' | 'private', invited = false, dropped?: number[], first?: { x: number; y: number; z: number }, late = false) {
  const { pad, data, sampler } = world, sea = worldLavaAltitude.value
  const teleport = vi.fn()
  const wet = (x: number, z: number) => lavaSurfaceAt(data.lava, x, z, sea) > sampler.heightAt(x, z)
  const net = Object.create(NetClient.prototype)
  Object.assign(net, {
    id: 2, slot: 0, kind: 'buggy', roomKind, game: { host: 1 }, conn: { state: 'open' }, welcomed: true,
    arrivalSpawnNeeded: true, pendingPadStack: null, spotNormal: new THREE.Vector3(),
    players: new Map([[1, { id: 1 }], [2, { id: 2 }]]), dropped: dropped && new Set(dropped), bots: null,
    remotes: new Map(first && !late ? [[1, { vehicle: { body: { translation: () => first } } }]] : []), heartbeat: { paused: false }, sendState: () => {},
    ctx: {
      player: { teleport, restHeight: () => 1, body: { setLinvel: vi.fn() } }, game: { time: 1 },
      terrain: {
        size: data.size, wrapSize: data.size,
        heightAt: (x: number, z: number) => sampler.heightAt(x, z),
        liquidHeightAt: (x: number, z: number) => lavaSurfaceAt(data.lava, x, z, sea),
        liquidKindAt: (x: number, z: number) => wet(x, z) ? 'water' : null,
        isInsideCavernAt: (x: number, y: number, z: number) => nearCavern(data, x, z, 0, y),
        roadPaths: () => data.roads,
        arrivalPlaces: () => arrivalPlacesOf(sampler),
        materializationPoint: () => ({ position: new THREE.Vector3(pad.x, pad.y, pad.z), heading: pad.heading }),
        spawnPoint: () => ({ position: new THREE.Vector3(pad.x, pad.y, pad.z), heading: pad.heading }),
      },
      restoreArrivalPose: () => false, onFreshArrival: () => {}, invitedArrival: () => invited,
    },
  })
  net.placeArrivalAfterWelcome()
  if (first && late) {
    net.pendingPadStack.occupants.push({ ...first, human: true })
    net.finishPadStack()
  }
  const at = teleport.mock.calls.at(-1)![0] as THREE.Vector3
  return { at, wet: wet(at.x, at.z), fromPad: wrapDistance(at.x, at.z, pad.x, pad.z, data.size) }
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

        // The same world, occupied, as night passes over its pad.
        for (const night of [19, 0, 5]) {
          const hour = night - (localHourAt(0, pad.x, pad.size))
          params.set(sunTimeOfDay.def.id, ((hour % 24) + 24) % 24, 'preset')
          const sun = currentHour(), what = `${planet.id} seed ${seed}, pad at ${night}:00`
          expect(isDaylight(localHourAt(sun, pad.x, pad.size)), what).toBe(false)
          const joiner = joinRoomOn(pad, 'public')
          expect(isDaylight(localHourAt(sun, joiner.at.x, pad.size)), what).toBe(true)
          expect(joiner.wet, what).toBe(false)
          const height = (x: number, z: number) => pad.sampler.heightAt(x, z)
          expect(sunReaches(height, joiner.at.x, joiner.at.z, sunToward(sun, joiner.at.x, joiner.at.z, pad.size), pad.size), `${what}: sun on the seat`).toBe(true)
          // The next one along, while the first still stands there, has a seat as good: heard from before they are placed, or after.
          if (night === 0) for (const late of [false, true]) {
            const next = joinRoomOn(pad, 'public', false, undefined, { x: joiner.at.x, y: joiner.at.y, z: joiner.at.z }, late), who = `${what}, seat taken${late ? ', heard late' : ''}`
            expect(wrapDistance(next.at.x, next.at.z, joiner.at.x, joiner.at.z, pad.size), who).toBeGreaterThan(HUMAN_CLEAR_RADIUS)
            expect(isDaylight(localHourAt(sun, next.at.x, pad.size)), who).toBe(true)
            expect(next.wet, who).toBe(false)
            expect(sunReaches(height, next.at.x, next.at.z, sunToward(sun, next.at.x, next.at.z, pad.size), pad.size), who).toBe(true)
          }
          // With friends: the invited, and anyone in a room that is not public, start by the pad.
          expect(joinRoomOn(pad, 'public', true).fromPad, what).toBeLessThan(30)
          expect(joinRoomOn(pad, 'private').fromPad, what).toBeLessThan(30)
          expect(joinRoomOn(pad, 'universe').fromPad, what).toBeLessThan(30)
          // Unless the room said everyone there has dropped (an older room says nothing, as above):
          // then there is nobody to start beside in the dark.
          expect(isDaylight(localHourAt(sun, joinRoomOn(pad, 'public', true, [1]).at.x, pad.size)), what).toBe(true)
          expect(currentHour(), what).toBe(sun)
        }
        // By day everyone starts at the pad.
        params.set(sunTimeOfDay.def.id, (((12 - localHourAt(0, pad.x, pad.size)) % 24) + 24) % 24, 'preset')
        expect(joinRoomOn(pad, 'public').fromPad, `${planet.id} seed ${seed} by day`).toBeLessThan(30)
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

  // The bug: a link to the Yetis at their evening fire opens at mid-morning, or its dive shows another hour.
  it('a link to an animal keeps the hour it sets there, which its dive shows too', () => {
    const planet = MEET.yeti.planet
    applyPlanet(planet, canonicalSeed(planet), { source: 'preset', resetWorld: true })
    /** The first player into a room, by a link that starts at x and sets its own planet hour, or by none. */
    const arrive = (start?: { x: number; planetHour: number }) => {
      const at = (x: number) => ({ position: new THREE.Vector3(x, 0, 0), heading: 0 })
      const net = Object.create(NetClient.prototype)
      Object.assign(net, {
        id: 1, game: { host: 1 }, conn: { state: 'open' }, welcomed: true, arrivalSpawnNeeded: true,
        players: new Map([[1, { id: 1 }]]), remotes: new Map(), bots: null, placePlayerAtMaterialization: vi.fn(),
        ctx: {
          terrain: { size: 2048, wrapSize: 2048, materializationPoint: () => at(-300) },
          restoreArrivalPose: () => false, onFreshArrival: () => {},
          // Asked again as the cover lifts, the animal has walked on; the link sets its hour the first time only.
          arrivalStart: (_others: unknown, again?: boolean | 'lifting') => {
            if (start && !again) params.set(sunTimeOfDay.def.id, start.planetHour)
            return start && at(start.x + (again ? 40 : 0))
          },
        },
      })
      net.placeArrivalAfterWelcome()
      const placed = currentHour()
      net.placeAsCoverLifts()
      expect(currentHour(), 'the cover lifts and the sun stays').toBe(placed)
      expect(net.placePlayerAtMaterialization).toHaveBeenCalledTimes(start ? 2 : 1)
      return placed
    }
    expect(arrive({ x: 500, planetHour: 23 })).toBeCloseTo(23)
    // Without a link the same player, in the same night, has the morning set for them.
    expect(isDaylight(localHourAt(currentHour(), -300, 2048))).toBe(false)
    expect(isDaylight(localHourAt(arrive(), -300, 2048))).toBe(true)

    const link = (query: string) => readLinkStart(new URLSearchParams(query), () => {})
    expect(link('meet=yeti').lands(planet)).toBe(MEET.yeti.hour)
    expect(link('meet=yeti&time=5').lands(planet)).toBe(5)
    expect(link('meet=yeti').lands('desert')).toBeUndefined()
    // A link with a room or a seed of its own names the planet that world is on, or means the animal's.
    expect(link('meet=yeti&seed=7').lands(planet)).toBe(MEET.yeti.hour)
    expect(link('meet=yeti&seed=7').lands('desert')).toBeUndefined()
    expect(link('meet=yeti&seed=7&planet=desert').lands('desert')).toBe(MEET.yeti.hour)
    expect(link(`planet=${planet}`).lands(planet)).toBeUndefined()
    const used = link('meet=yeti')
    used.take({ terrain: { size: 2048, meetStart: () => undefined }, opens: true, setHour: () => {}, planet })
    expect(used.lands(planet)).toBeUndefined()
  })

  it('a link counts as an invite only to the room it leads to', () => {
    const entry = new URL('https://mira.cc/')
    const link = (room: string) => new URL(inviteAddress(entry, room, 'alpine-1')).searchParams
    expect(linkInvitesTo(link('friends'), 'friends', 'alpine')).toBe(true)
    expect(linkInvitesTo(link('friends'), 'public-alpine', 'alpine')).toBe(false)
    expect(linkInvitesTo(link('public-alpine#2'), 'public-alpine#2', 'alpine')).toBe(true)
    expect(linkInvitesTo(new URLSearchParams('planet=alpine'), 'public-alpine', 'alpine')).toBe(true)
    expect(linkInvitesTo(new URLSearchParams('planet=alpine'), 'public-volcanic', 'volcanic')).toBe(false)
    // The page's own reload, and no link at all.
    expect(linkInvitesTo(new URLSearchParams('planet=alpine&autoplay=1'), 'public-alpine', 'alpine')).toBe(false)
    expect(linkInvitesTo(new URLSearchParams(), 'public-alpine', 'alpine')).toBe(false)
  })

  class FakePeer implements Peer {
    json: ServerMessage[] = []
    send(data: string | Uint8Array): void { if (typeof data === 'string') this.json.push(JSON.parse(data)) }
    close(): void {}
    welcome(): Extract<ServerMessage, { type: 'welcome' }> { return this.json.find(m => m.type === 'welcome') as never }
  }
  const hello = (name: string, world: Record<string, number>) =>
    JSON.stringify({ type: 'hello', v: PROTOCOL_VERSION, modes: 2, largeWelcome: true, name, params: world })

  it('the room tells a newcomer whose places it is only keeping', () => {
    const room = new Room('held', { now: () => now * 1000 })
    const first = new FakePeer(), second = new FakePeer(), third = new FakePeer()
    room.connect(first)
    room.receive(first, JSON.stringify({ ...JSON.parse(hello('A', {})), resume: '0123456789abcdef0123456789abcdef' }))
    room.connect(second)
    room.receive(second, hello('B', {}))
    expect(second.welcome().held).toBeUndefined()
    room.disconnect(first)
    room.connect(third)
    room.receive(third, hello('C', {}))
    expect(third.welcome().held).toEqual([first.welcome().id])
  })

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
