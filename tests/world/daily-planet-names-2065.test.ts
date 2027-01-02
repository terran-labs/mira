import { describe, expect, it } from 'vitest'
import { MAX_PUBLIC_ROOMS, type PublicRoomRow } from '../../shared/publicRooms'
import {
  UTC_DAY_MS, canonicalNameSeed, canonicalSeed, dailyPublicPlanet, nextUtcMidnightMs, publicRoomSlot, utcDayKey,
} from '../../shared/publicWorldIdentity'
import { dailyPublicPlanetFor, dailyPublicPlanetName } from '../../shared/dailyPublicNames'
import { publicPlanetIdentity } from '../../shared/publicPlanetNames'
import { WORLD_IDS } from '../../shared/recipes'
import { PublicPreviews } from '../../src/core/publicWorlds'
import { generatedWorldName, worldName, worldNameCore } from '../../src/world/worldName'
import { proposeNewWorld } from '../../src/ui/galaxy/newWorldForMe'
import { nextPlanetLine } from '../../src/ui/parallelUniverse'
import { Shell, planetLabelText } from '../../src/ui/Shell'
import { PublicWorldClaims } from '../../server/publicWorldCreation'
import { RoomRegistry } from '../../server/registry'
import { Room } from '../../server/room'
import { PROTOCOL_VERSION } from '../../shared/protocol'
import { planetById } from '../../src/world/planetRecipes'

describe('#2065 daily public planet naming, overflow consistency, and generator quality', () => {
  it('produces zero same-day exact or core duplicates across all 8 lobby biomes over 10 full UTC years', () => {
    const startMs = Date.UTC(2026, 0, 1, 12, 0, 0)
    for (let day = 0; day < 3650; day++) {
      const now = startMs + day * UTC_DAY_MS
      const names = new Set<string>()
      const cores = new Set<string>()
      for (const recipe of WORLD_IDS) {
        const pair = dailyPublicPlanetFor(recipe, now, 1)
        const name = worldName(pair.nameSeed, pair.seed)
        const core = worldNameCore(name)
        expect(names.has(name), `${utcDayKey(now)} duplicate name ${name} on ${recipe}`).toBe(false)
        expect(cores.has(core), `${utcDayKey(now)} duplicate core ${core} on ${recipe}`).toBe(false)
        names.add(name)
        cores.add(core)
      }
    }
  })

  it('rotates primary daily planet names cleanly across 00:00 UTC and stays compatible with #2063 base hash', () => {
    const beforeMidnight = Date.UTC(2027, 0, 1, 23, 59, 59, 999)
    const afterMidnight = Date.UTC(2027, 0, 2, 0, 0, 0, 0)
    expect(nextUtcMidnightMs(beforeMidnight)).toBe(afterMidnight)
    for (const recipe of WORLD_IDS) {
      const day1 = dailyPublicPlanetFor(recipe, beforeMidnight, 1)
      const day2 = dailyPublicPlanetFor(recipe, afterMidnight, 1)
      expect(day1).toEqual(dailyPublicPlanet(recipe, beforeMidnight, 1))
      expect(day2).toEqual(dailyPublicPlanet(recipe, afterMidnight, 1))
      expect(worldName(day1.nameSeed, day1.seed)).not.toBe(worldName(day2.nameSeed, day2.seed))
    }
  })

  it('gives successive overflow slots (#2..#16) distinct seeds, names, and cores from slot 1 and each other', () => {
    const now = Date.UTC(2027, 0, 1, 18, 0, 0)
    for (const recipe of WORLD_IDS) {
      const seeds = new Set<number>()
      const names = new Set<string>()
      const cores = new Set<string>()
      for (let slot = 1; slot <= 16; slot++) {
        const pair = dailyPublicPlanetFor(recipe, now, slot)
        const name = worldName(pair.nameSeed, pair.seed)
        const core = worldNameCore(name)
        expect(seeds.has(pair.seed), `${recipe}#${slot} seed collision`).toBe(false)
        expect(names.has(name), `${recipe}#${slot} name collision (${name})`).toBe(false)
        expect(cores.has(core), `${recipe}#${slot} core collision (${core})`).toBe(false)
        seeds.add(pair.seed)
        names.add(name)
        cores.add(core)
      }
    }
    expect(publicRoomSlot('public-alpine')).toBe(1)
    expect(publicRoomSlot('public-alpine#1')).toBe(1)
    expect(publicRoomSlot('public-alpine#2')).toBe(2)
    expect(publicRoomSlot('public-alpine#1025~d3a7594c-474f-42ef-a68a-136e4c73317d')).toBeNull()
  })

  it('prevents an overflowing player carrying slot 1 seeds from cloning slot 1 onto public-<recipe>#2', () => {
    const now = Date.UTC(2027, 0, 1, 18, 0, 0)
    const slot1 = dailyPublicPlanetFor('alpine', now, 1)
    const slot2 = dailyPublicPlanetFor('alpine', now, 2)
    const room = new Room('public-alpine#2', { now: () => now })
    const sent: Record<string, unknown>[] = []
    const peer = {
      send(data: string | Uint8Array) { if (typeof data === 'string') sent.push(JSON.parse(data)) },
      close() {},
    }
    room.connect(peer)
    room.receive(peer, JSON.stringify({
      type: 'hello', v: PROTOCOL_VERSION, modes: 2, alpineRelief4: true, sparseWorld: true, name: 'OverflowDriver',
      params: { ...planetById('alpine')!.values, 'world.seed': slot1.seed, 'world.nameSeed': slot1.nameSeed },
    }))
    const params = room.snapshot().params
    expect(params['world.seed']).toBe(slot2.seed)
    expect(params['world.nameSeed']).toBe(slot2.nameSeed)
    expect(worldName(Number(params['world.nameSeed']), Number(params['world.seed']))).not.toBe(
      worldName(slot1.nameSeed, slot1.seed),
    )
  })

  it('schedules PublicPreviews expiry for UTC midnight and resolves distinct daily previews per slot', () => {
    const previews = new PublicPreviews()
    const before = Date.UTC(2027, 0, 1, 23, 59, 50)
    const midnight = Date.UTC(2027, 0, 2, 0, 0, 0)
    const slot1Day1 = previews.get('public-alpine', before)
    const slot2Day1 = previews.get('public-alpine#2', before)
    expect(slot1Day1).not.toEqual(slot2Day1)
    expect(previews.nextExpiry(before)).toBe(midnight)
    const slot1Day2 = previews.get('public-alpine', midnight)
    expect(slot1Day2).toEqual(dailyPublicPlanetFor('alpine', midnight, 1))
    expect(slot1Day2).not.toEqual(slot1Day1)
  })

  it('keeps New World for Me proposals and PublicWorldClaims conflict-free across daily, overflow, live, and renamed worlds', async () => {
    const now = Date.UTC(2027, 0, 1, 18, 0, 0)
    const slot1 = dailyPublicPlanetFor('alpine', now, 1)
    const slot2 = dailyPublicPlanetFor('alpine', now, 2)
    const slot2Name = worldName(slot2.nameSeed, slot2.seed)
    const proposal = proposeNewWorld(slot1, () => 12345, () => slot2.nameSeed, undefined, [slot2Name])
    expect(proposal.name).not.toBe(slot2Name)
    expect(worldNameCore(proposal.name)).not.toBe(worldNameCore(slot2Name))

    const registry = new RoomRegistry()
    const claims = new PublicWorldClaims(
      room => registry.entry(room),
      (room, at) => registry.publicInUse(room, at),
      (recipe, at) => registry.publicWorldsInBiome(recipe, at),
    )
    const attempt = (n: number) => `9808ab44-ad88-46ac-a408-${String(n).padStart(12, '0')}`
    // Rejects colliding with today's primary daily world or imminent overflow slot #2.
    expect(await claims.reserve({ recipeId: 'alpine', seed: 11111, nameSeed: slot1.nameSeed, attempt: attempt(1) }, now))
      .toBe('proposal-conflict')
    expect(await claims.reserve({ recipeId: 'alpine', seed: 11112, nameSeed: slot2.nameSeed, attempt: attempt(2) }, now))
      .toBe('proposal-conflict')

    // Rejects colliding with a host-renamed active created world (`claim.renamed`).
    const fresh = proposeNewWorld(slot1, () => 55555, () => 777777, undefined, [slot2Name])
    const created = await claims.reserve({ recipeId: 'alpine', seed: fresh.seed, nameSeed: fresh.nameSeed, attempt: attempt(3) }, now)
    expect(typeof created).toBe('object')
    if (typeof created === 'string') return
    expect(await claims.consume(created.room, attempt(3), now)).toBe(true)
    const renamedSeed = 888888
    await claims.seen(created.room, now, renamedSeed)
    registry.report(created.room, 1, now, 'alpine', 1, 0, created.seed, renamedSeed)
    expect(await claims.reserve({ recipeId: 'alpine', seed: 55556, nameSeed: renamedSeed, attempt: attempt(4) }, now))
      .toBe('proposal-conflict')
  })

  it('never leaks legacy overflow slugs onto player-created rooms and formats overflow arrival notices cleanly', () => {
    const shell = { previews: new PublicPreviews() } as unknown as Shell
    const publicPlanetName = (row: PublicRoomRow) => Shell.prototype['publicPlanetName'].call(shell, row)
    const createdRow: PublicRoomRow = {
      recipeId: 'alpine',
      room: `public-alpine#${MAX_PUBLIC_ROOMS + 1}~1c9095e2-dc2d-4a40-ad0c-ec3f90cd611c`,
      slot: MAX_PUBLIC_ROOMS + 1,
      players: 1, active: 1, held: 0, capacity: 12, joinable: true,
      seed: 42318, nameSeed: 88432,
    }
    expect(publicPlanetName(createdRow)).toBe(worldName(88432, 42318))
    const createdNoSeeds: PublicRoomRow = { ...createdRow, seed: undefined, nameSeed: undefined }
    expect(publicPlanetName(createdNoSeeds)).not.toBe(publicPlanetIdentity('alpine', MAX_PUBLIC_ROOMS + 1)?.name)

    const primary = dailyPublicPlanetName('alpine', Date.UTC(2027, 0, 1, 12), 1)
    const second = dailyPublicPlanetName('alpine', Date.UTC(2027, 0, 1, 12), 2)
    const line = nextPlanetLine('public-alpine#2', { id: 'alpine', label: 'Alpine' }, primary, 123456, second)
    expect(line).toBe(`${primary} is full, so you're on ${second}, the next Alpine planet.`)
  })

  it('keeps generatedWorldName free of accidental profanity, 4-consonant pileups, and doubled-syllable stutters across 10,000 rolls', () => {
    const seen = new Set<string>()
    for (let i = 0; i < 10_000; i++) {
      const seed = 1 + ((Math.imul(i + 1, 2654435761) >>> 0) % 999_999_998)
      const name = generatedWorldName(seed)
      const core = worldNameCore(name)
      seen.add(name)
      expect(core.startsWith('ass'), name).toBe(false)
      expect(/[bcdfghjklmnpqrstvwxz]{4,}/.test(core), name).toBe(false)
      expect(/(?:th|ph|st)(?:th|ph|dr|br|qu)/.test(core), name).toBe(false)
      expect(/([a-z]{2,3})\1/.test(core), name).toBe(false)
      expect(/(?:[wrlne]y|i)ys$/.test(core), name).toBe(false)
    }
    expect(seen.size).toBeGreaterThan(9500)
    expect(generatedWorldName(canonicalNameSeed('volcanic'))).toBe('Kalraith')
  })

  it('returns two-line daily planet name + biome labels for all 8 lobby worlds', () => {
    const now = Date.UTC(2027, 0, 1, 12, 0, 0)
    const captionText = (world: Parameters<typeof planetLabelText>[0] & { land: number; sea: number; glow: boolean }) =>
      Shell.prototype['galaxyCaptionText'].call({}, world)
    const names = new Set<string>()
    for (const recipeId of WORLD_IDS) {
      const recipe = planetById(recipeId)!
      const pair = dailyPublicPlanetFor(recipeId, now, 1)
      const caption = captionText({
        id: recipeId, recipe: recipeId, label: recipe.label,
        land: recipe.swatch[0], sea: recipe.swatch[1], glow: recipe.values['world.seaKind'] === 0,
        ...pair,
      })
      expect(caption.name).toBe(worldName(pair.nameSeed, pair.seed))
      expect(caption.biome).toBe(recipe.label.toLowerCase())
      expect(caption.name.toLowerCase()).not.toBe(caption.biome)
      names.add(caption.name)
    }
    expect(names.size).toBe(WORLD_IDS.length)
  })
})
