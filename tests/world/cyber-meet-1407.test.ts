import { afterEach, expect, it, vi } from 'vitest'
import { worldLavaAltitude, worldSeed } from '../../shared/params'
import { MEET_ROOM_SOFT_CAP } from '../../shared/publicRooms'
import { wrapDistance } from '../../shared/wrap'
import { joinRoom } from '../../src/core/publicWorlds'
import { applyStartWorld } from '../../src/core/startWorld'
import { roomWsUrl } from '../../src/net'
import { mayHold } from '../../src/ui/TapToBegin'
import { cyberBuildFor } from '../../src/vehicles/cyber/Cyber'
import { meetReply, type MeetGround } from '../../src/world/creatures/meet'
import { readLinkStart, type LinkWorld } from '../../src/world/linkStart'
import { currentPlanet } from '../../src/world/planets'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { currentTerrainSettings } from '../../src/world/terrain/settings'
import { plantMarsRocks } from '../../src/world/terrain/marsRockLayout'
import { HUMAN_CLEAR_RADIUS } from '../../src/world/terrain/spawn'
import { sharedTerrain } from './sharedTerrain'

afterEach(() => vi.unstubAllGlobals())

it('sends a fresh Cyber invite through public Mars assignment with Standard thrusters and no lobby tap', () => {
  const query = new URLSearchParams('meet=CYBER')
  const link = readLinkStart(query)
  expect(mayHold('?' + query, false)).toBe(false)
  expect(link.direct).toEqual({ planet: 'ares', vehicle: 'cyber', config: 0 })
  expect(cyberBuildFor(link.direct!.config).hasThrusters).toBe(true)
  const drawnSeed = 319639
  expect(applyStartWorld(query, null, () => drawnSeed).source).toBe('link')
  expect(currentPlanet().id).toBe('ares')
  expect(worldSeed.value).toBe(drawnSeed)
  vi.stubGlobal('location', { protocol: 'https:', host: 'mira.cc' })
  const { room } = joinRoom('lobby', currentPlanet().id)
  const route = new URL(roomWsUrl(room, null, null, link.asks))
  expect(Object.fromEntries(route.searchParams)).toMatchObject({ room: 'public-ares', assign: '1', meet: '1' })
  expect(readLinkStart(query, undefined, true).orSaved(() => true)).toBe(true)
  for (const suffix of ['room=private', 'planet=ice', 'seed=1', 'world=ice.7']) {
    expect(readLinkStart(new URLSearchParams('meet=cyber&' + suffix), () => {}).direct).toBeUndefined()
  }
})

it('parks a full room on dry, clear Mars ground before peers arrive and avoids late occupants', () => {
  const query = new URLSearchParams('meet=cyber')
  applyStartWorld(query, null)
  const data = sharedTerrain(worldSeed.value, currentTerrainSettings(), { sealed: true })
  const sampler = new HeightSampler(data), rocks = plantMarsRocks(data, sampler)
  const ground: MeetGround = {
    size: data.size, heightAt: (x, z) => sampler.heightAt(x, z),
    upAt: (x, z) => sampler.normalAt(x, z, { x: 0, y: 1, z: 0 }).y,
    liquidHeightAt: () => worldLavaAltitude.value, lavaAt: () => false,
    clear: (x, z, r) => rocks.every(b => wrapDistance(x, z, b.x, b.z, data.size) >= r + b.radius),
  }
  const setHour = vi.fn()
  const world: LinkWorld = {
    planet: currentPlanet().id, opens: true, setHour,
    terrain: { size: data.size, meetStart: (name, aspect, others, slot, mine) =>
      meetReply(name, () => undefined, 0, ground, aspect, others, slot, mine) },
  }
  const parked = []
  for (let slot = 0; slot < MEET_ROOM_SOFT_CAP; slot++) {
    const link = readLinkStart(query, () => {})
    const arrival = { ...world, slot, opens: slot === 0 }
    const start = link.take(arrival)!
    const { position, heading } = start
    expect(Number.isFinite(heading)).toBe(true)
    const { x, y, z } = position
    expect(y).toBe(sampler.heightAt(x, z))
    expect(y).toBeGreaterThan(worldLavaAltitude.value)
    expect(ground.clear!(x, z, 3)).toBe(true)
    for (const car of parked) expect(position.distanceTo(car)).toBeGreaterThanOrEqual(HUMAN_CLEAR_RADIUS)
    parked.push(position)
    expect(link.take(arrival)).toBeUndefined()
    const replacement = link.again({ ...arrival, others: [position], mine: position })!
    expect(replacement.position.distanceTo(position)).toBeGreaterThanOrEqual(HUMAN_CLEAR_RADIUS)
    if (!slot) { expect(setHour).toHaveBeenCalled(); setHour.mockClear() }
  }
  expect(setHour).not.toHaveBeenCalled()
})
