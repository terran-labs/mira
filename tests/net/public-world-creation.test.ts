import { describe, expect, it } from 'vitest'
import { CLOSE_ROOM_UNAVAILABLE, MAX_ROOM_PLAYERS, PROTOCOL_VERSION } from '../../shared/protocol'
import { ALPINE_SIERRA_SETTINGS } from '../../shared/alpineSierra'
import { createdPublicRoom, exactPublicRoom, MAX_PUBLIC_ROOMS, publicRoomAddress, type CreatedPublicWorld } from '../../shared/publicRooms'
import { REJOIN_GRACE } from '../../src/modes/params'
import { PublicWorldClaims, publicWorldReservation, type PublicWorldClaim } from '../../server/publicWorldCreation'
import { RoomRegistry } from '../../server/registry'
import { IDLE_RESET_MS, Room } from '../../server/room'
import worker, { RoomDO } from '../../server/worker'
import { parseRequestUrl } from '../../server/util'

const attempt = (number: number) => `9808ab44-ad88-46ac-a408-${String(number).padStart(12, '0')}`
const proposal = { recipeId: 'alpine' as const, seed: 42318, nameSeed: 88432, attempt: attempt(1) }
const rejoinSecret = 'e'.repeat(32)

function peer() {
  const sent: Record<string, unknown>[] = []
  const closed: number[] = []
  return {
    sent, closed,
    send(data: string | Uint8Array) { if (typeof data === 'string') sent.push(JSON.parse(data)) },
    close(code: number) { closed.push(code) },
  }
}

function hello(name: string, resume?: string): string {
  return JSON.stringify({
    type: 'hello', v: PROTOCOL_VERSION, name, resume, sparseWorld: true, modes: 2, alpineRelief4: true,
    terrainRevision: ALPINE_SIERRA_SETTINGS['terrain.alpineRevision'],
    params: { 'world.seed': 1, 'world.nameSeed': 2, 'terrain.look': 0 },
  })
}

function worldOf(result: Awaited<ReturnType<PublicWorldClaims['reserve']>>): CreatedPublicWorld {
  if (typeof result === 'string') throw new Error(result)
  return result
}

function fixture() {
  const registry = new RoomRegistry()
  const persisted = new Map<string, PublicWorldClaim>()
  const wake = () => new PublicWorldClaims(
    room => registry.entry(room), (room, now) => registry.publicInUse(room, now),
    (recipe, now) => registry.publicWorldsInBiome(recipe, now), {
      put: async claim => { persisted.set(claim.room, structuredClone(claim)) },
      remove: async room => { persisted.delete(room) },
    }, persisted.values(),
  )
  return { registry, wake }
}

describe('player-created public worlds', () => {
  it('keeps spring cuts on reset and rejects a guest that cannot build them', () => {
    const room = new Room('p-abcdefghijklmnopqrstuv')
    const host = peer(), guest = peer(), old = peer()
    room.connect(host)
    room.receive(host, JSON.stringify({ ...JSON.parse(hello('Host')), springRevision: 1,
      params: { 'terrain.springRevision': 1, 'world.seed': 11 } }))
    expect(room.snapshot().params['terrain.springRevision']).toBe(1)
    room.receive(host, JSON.stringify({ type: 'reset' }))
    expect(room.snapshot().params['terrain.springRevision']).toBe(1)
    room.connect(old)
    room.receive(old, hello('Old'))
    expect(old.closed).toEqual([4000])
    room.connect(guest)
    room.receive(guest, JSON.stringify({ ...JSON.parse(hello('Guest')), springRevision: 1 }))
    expect(guest.sent.some(m => m.type === 'welcome')).toBe(true)
    expect(room.capabilitiesOf(guest).springRevision).toBe(1)
  })

  it('accepts stale relief on non-Alpine terrain but blocks live edits that would activate Sierra around an older guest', () => {
    const room = new Room('p-abcdefghijklmnopqrstuv'), driver = peer()
    const { alpineRelief4: _capability, ...old } = JSON.parse(hello('Frozen driver'))
    room.connect(driver)
    room.receive(driver, JSON.stringify({ ...old, params: {
      'terrain.kind': 1, 'terrain.look': 2, 'terrain.alpineAscent': 1, 'terrain.alpineRelief': 4, 'world.seed': 82341,
    } }))
    expect(driver.sent.some(message => message.type === 'welcome')).toBe(true)
    const change = (id: string, value: number) => room.receive(driver, JSON.stringify({ type: 'param', id, value }))
    change('terrain.kind', 2)
    expect(room.snapshot().params['terrain.kind']).toBe(1)
    change('terrain.alpineAscent', 0)
    change('terrain.kind', 2)
    change('terrain.alpineAscent', 1)
    expect(room.snapshot().params).toMatchObject({ 'terrain.kind': 2, 'terrain.alpineAscent': 0, 'terrain.alpineRelief': 4 })
    room.receive(driver, JSON.stringify({ type: 'reset' }))
    expect(room.snapshot().params['terrain.alpineRelief']).toBe(0)
  })

  it.each([5, '4'])('checks normalized Sierra relief %j before admitting an older client', raw => {
    function connect(room: Room, capability?: true) {
      const guest = peer()
      room.connect(guest)
      room.receive(guest, JSON.stringify({ ...JSON.parse(hello('Driver')), alpineRelief4: capability,
        params: { 'terrain.kind': '2', 'terrain.alpineAscent': '1', 'terrain.alpineRelief': raw } }))
      return guest
    }
    const old = connect(new Room('p-abcdefghijklmnopqrstuv'))
    expect(old.closed).toEqual([4000])
    expect(old.sent.some(message => message.type === 'welcome')).toBe(false)
    const room = new Room('public-alpine')
    const canonical = connect(room, true)
    // A sparse welcome omits registered defaults. The room still stores them.
    expect(canonical.sent.find(message => message.type === 'welcome')).toMatchObject({
      params: { 'terrain.kind': 2, 'terrain.alpineAscent': 1, 'terrain.alpineRelief': 4 },
    })
    expect(room.snapshot().params).toMatchObject(ALPINE_SIERRA_SETTINGS)
  })

  it.each([1, 2, 3])('preserves legacy Ascent terrain %i while resetting edited weather', version => {
    const room = new Room('p-abcdefghijklmnopqrstuv'), driver = peer()
    room.connect(driver)
    room.receive(driver, JSON.stringify({ ...JSON.parse(hello('Legacy driver')), params: {
      'terrain.kind': 2, 'terrain.look': 2, 'terrain.alpineAscent': 1, 'terrain.alpineRelief': version,
      'terrain.snowLine': .52, 'weather.hazeDensity': .002, 'sun.dayLength': 0, 'world.seed': 82341,
    } }))
    room.receive(driver, JSON.stringify({ type: 'reset' }))
    const values = room.snapshot().params
    expect(values).toMatchObject({ 'terrain.alpineRelief': version, 'terrain.alpineAscent': 1,
      'terrain.kind': 2, 'terrain.snowLine': .52, 'world.seed': 82341 })
    expect(values['weather.hazeDensity']).not.toBe(.002)
    expect(values['sun.dayLength']).not.toBe(0)
  })

  it('allows frozen clients in legacy Alpine and sends the upgrade path for a Sierra room', () => {
    const { alpineRelief4: _capability, ...old } = JSON.parse(hello('Frozen client'))
    const legacy = new Room('public-alpine'), host = peer()
    legacy.connect(host)
    legacy.receive(host, JSON.stringify({ ...old, params: { ...old.params, 'terrain.alpineRelief': 0 } }))
    expect(host.sent.some(message => message.type === 'welcome')).toBe(true)
    expect(legacy.snapshot().params['terrain.alpineRelief']).toBe(0)
    const modernGuest = peer()
    legacy.connect(modernGuest)
    legacy.receive(modernGuest, JSON.stringify({ ...JSON.parse(hello('Sierra preview')), params: ALPINE_SIERRA_SETTINGS }))
    expect(modernGuest.sent.find(message => message.type === 'welcome')).toMatchObject({ alpineRelief4: true })
    expect(legacy.snapshot().params['terrain.alpineRelief']).toBe(0)
    legacy.receive(modernGuest, JSON.stringify({ type: 'param', id: 'terrain.alpineRelief', value: 4 }))
    expect(legacy.snapshot().params['terrain.alpineRelief']).toBe(0)
    expect(modernGuest.sent.at(-1)).toMatchObject({ type: 'param', id: 'terrain.alpineRelief', value: 0, from: 0 })
    legacy.receive(host, JSON.stringify({ type: 'leave' }))
    legacy.receive(modernGuest, JSON.stringify({ type: 'param', id: 'terrain.alpineRelief', value: 4 }))
    expect(legacy.snapshot().params['terrain.alpineRelief']).toBe(4)

    const sierra = new Room('public-alpine'), driver = peer(), guest = peer()
    sierra.connect(driver); sierra.receive(driver, hello('Driver'))
    sierra.connect(guest); sierra.receive(guest, JSON.stringify(old))
    expect(guest.sent).toContainEqual(expect.objectContaining({ type: 'error', message: expect.stringContaining('protocol') }))
    expect(guest.closed).toEqual([4000])
    expect(guest.sent.some(message => message.type === 'welcome')).toBe(false)
  })

  it.each(['public-alpine', 'p-abcdefghijklmnopqrstuv'])('resets Sierra controls while retaining terrain in %s', address => {
    const room = new Room(address), driver = peer()
    room.connect(driver)
    room.receive(driver, JSON.stringify({ ...JSON.parse(hello('Driver')),
      params: { ...ALPINE_SIERRA_SETTINGS, 'terrain.look': 2, 'terrain.kind': 2, 'world.seed': 82341, 'world.nameSeed': 913 } }))
    for (const [id, value] of Object.entries({ 'terrain.snowLine': .52, 'sun.dayLength': 0, 'weather.hazeDensity': .002 })) {
      room.receive(driver, JSON.stringify({ type: 'param', id, value }))
    }
    const before = room.snapshot().params
    expect(before).toMatchObject({ 'terrain.alpineRelief': 4, 'terrain.snowLine': .52, 'sun.dayLength': 0, 'weather.hazeDensity': .002 })
    room.receive(driver, JSON.stringify({ type: 'reset' }))
    expect(room.snapshot().params).toMatchObject({
      'terrain.alpineRelief': 4, 'world.seed': before['world.seed'], 'world.nameSeed': before['world.nameSeed'],
      'terrain.snowLine': before['terrain.snowLine'], 'weather.hazeDensity': ALPINE_SIERRA_SETTINGS['weather.hazeDensity'],
    })
    expect(room.snapshot().params['sun.dayLength']).not.toBe(0)
  })

  it('keeps a private Sierra terrain after idle reset and a stale returning hello', () => {
    let now = 100_000
    const room = new Room('p-abcdefghijklmnopqrstuv', { now: () => now }), host = peer()
    room.connect(host)
    room.receive(host, JSON.stringify({ ...JSON.parse(hello('Host')),
      params: { ...ALPINE_SIERRA_SETTINGS, 'terrain.look': 2, 'terrain.kind': 2, 'world.seed': 82341 } }))
    room.receive(host, JSON.stringify({ type: 'param', id: 'sun.dayLength', value: 0 }))
    room.receive(host, JSON.stringify({ type: 'leave' }))
    now += IDLE_RESET_MS + 1
    room.tick()
    expect(room.snapshot().params).toMatchObject({ 'world.seed': 82341, 'terrain.alpineRelief': 4 })
    expect(room.snapshot().params['sun.dayLength']).not.toBe(0)
    const returning = peer()
    room.connect(returning); room.receive(returning, hello('Returning'))
    expect(room.snapshot().params).toMatchObject({ 'world.seed': 82341, 'terrain.alpineRelief': 4 })
  })

  it('uses the server Sierra recipe for a new claim and keeps its version on sparse rejoin', async () => {
    const now = 100_000, { wake } = fixture()
    const claims = wake()
    const created = worldOf(await claims.reserve(proposal, now))
    expect(await claims.consume(created.room, proposal.attempt, now)).toBe(true)
    const room = new Room(created.room, { now: () => now, createdWorld: created })
    const creator = peer()
    room.connect(creator)
    const stale = JSON.parse(hello('Creator'))
    room.receive(creator, JSON.stringify({ ...stale, claim: proposal.attempt,
      params: { ...stale.params, 'terrain.alpineRelief': 4, 'sun.dayLength': 0, 'terrain.treeCover': .02 } }))
    expect(room.snapshot().params).toMatchObject({ ...ALPINE_SIERRA_SETTINGS,
      'world.seed': proposal.seed, 'world.nameSeed': proposal.nameSeed, 'terrain.look': 2 })
    expect(room.snapshot().params['sun.dayLength']).not.toBe(0)
    const restored = new Room(created.room, { now: () => now, createdWorld: created })
    restored.restore(room.snapshot())
    const guest = peer()
    restored.connect(guest); restored.receive(guest, hello('Guest'))
    expect(restored.snapshot().params).toMatchObject(ALPINE_SIERRA_SETTINGS)
  })

  it.each([{}, { 'terrain.alpineRelief': 4 }])('selects the authoritative recipe for a new canonical Alpine room with %j', options => {
    const address = 'public-alpine', creator = peer()
    const first = new Room(address)
    const stale = JSON.parse(hello('Creator'))
    first.connect(creator)
    first.receive(creator, JSON.stringify({ ...stale, params: { ...stale.params, ...options, 'sun.dayLength': 0, 'terrain.treeCover': .02 } }))
    expect(first.snapshot().params).toMatchObject({ ...ALPINE_SIERRA_SETTINGS, 'terrain.look': 2 })
    expect(first.snapshot().params['sun.dayLength']).not.toBe(0)
  })

  it('keeps the river banks an Alpine room was saved with, through a restart and an idle reset (#816)', () => {
    let now = 100_000
    const banks = 'terrain.alpineRiverBanks', saved = new Room('public-alpine', { now: () => now }), first = peer()
    saved.connect(first); saved.receive(first, hello('First'))
    expect(saved.snapshot().params[banks]).toBe(1)
    // A room saved before the setting existed has no value for it.
    const snapshot = saved.snapshot()
    delete snapshot.params[banks]
    const room = new Room('public-alpine', { now: () => now })
    room.restore(snapshot)
    const guest = peer()
    room.connect(guest); room.receive(guest, hello('Guest'))
    expect(room.snapshot().params[banks] ?? 0).toBe(0)
    room.disconnect(guest); now += IDLE_RESET_MS + 1; room.tick()
    const next = peer()
    room.connect(next); room.receive(next, hello('Next'))
    expect(room.snapshot().params[banks] ?? 0).toBe(0)
  })

  it('starts the new basin when the first public visitor sends no world settings', () => {
    const room = new Room('public-alpine')
    const visitor = peer()
    room.connect(visitor)
    room.receive(visitor, JSON.stringify({ ...JSON.parse(hello('Visitor')), params: undefined }))
    expect(room.snapshot().params).toMatchObject(ALPINE_SIERRA_SETTINGS)
  })

  it.each([undefined, 0, 1])('keeps a previously established Alpine room and its saved sky (%s) when a Sierra client arrives', visibility => {
    const address = 'public-alpine'
    const legacy = new Room(address), snapshot = legacy.snapshot()
    delete snapshot.params['terrain.alpineRelief']
    if (visibility === undefined) delete snapshot.params['sky.neighbourWorlds']
    else snapshot.params['sky.neighbourWorlds'] = visibility
    snapshot.params['sun.dayLength'] = 900
    legacy.restore(snapshot)
    const guest = peer()
    legacy.connect(guest)
    legacy.receive(guest, JSON.stringify({ ...JSON.parse(hello('Guest')), params: ALPINE_SIERRA_SETTINGS }))
    expect(legacy.snapshot().params['terrain.alpineRelief']).toBe(0)
    expect(legacy.snapshot().params['terrain.treeCover']).toBe(0)
    expect(legacy.snapshot().params['sun.dayLength']).toBe(900)
    expect(legacy.snapshot().params['sky.neighbourWorlds']).toBe(visibility ?? 1)
    const welcome = guest.sent.find(message => message.type === 'welcome')
    expect(welcome).toBeDefined()
    if (visibility === 0) expect(welcome?.params).toMatchObject({ 'sky.neighbourWorlds': 0 })
    else expect(welcome?.params).not.toHaveProperty(['sky.neighbourWorlds'])
  })

  it('adopts the Alpine proposal in a new named room', () => {
    const room = new Room('snowline-friends'), creator = peer()
    const offer = { ...ALPINE_SIERRA_SETTINGS, 'terrain.kind': 2, 'terrain.look': 2, 'world.seed': 82341 }
    room.connect(creator)
    room.receive(creator, JSON.stringify({ ...JSON.parse(hello('Creator')), params: undefined, alpineCreation: offer }))
    expect(creator.sent.find(message => message.type === 'welcome')).toMatchObject({
      alpineRelief4: true, params: { 'terrain.alpineRelief': 4, 'terrain.alpineAscent': 1, 'world.seed': 82341 },
    })
    expect(room.snapshot().params).toMatchObject(offer)
  })

  it.each([0, 2])('keeps an established named room of terrain kind %i when an Alpine preview joins', kind => {
    const address = 'snowline-friends', room = new Room(address), guest = peer()
    const saved = room.snapshot()
    saved.params = { 'terrain.kind': kind, 'terrain.look': kind, 'world.seed': 44752, 'sun.dayLength': 900 }
    room.restore(saved)
    const offer = { ...ALPINE_SIERRA_SETTINGS, 'terrain.kind': 2, 'terrain.look': 2, 'world.seed': 82341 }
    room.connect(guest)
    room.receive(guest, JSON.stringify({ ...JSON.parse(hello('Visitor')), params: undefined, alpineCreation: offer }))
    const welcome = guest.sent.find(message => message.type === 'welcome')
    expect(welcome).toMatchObject({ alpineRelief4: true, params: { 'world.seed': 44752, 'sun.dayLength': 900 } })
    expect(welcome?.params).not.toHaveProperty(['terrain.alpineRelief'])
    expect(room.snapshot().params).toMatchObject({ ...saved.params, 'terrain.alpineRelief': 0, 'terrain.alpineAscent': 0 })
  })

  it('arbitrates competing creators, replays the same attempt and admits one bootstrap', async () => {
    const { registry, wake } = fixture()
    const now = 100_000
    let worlds = wake()
    const race = await Promise.all([
      worlds.reserve(proposal, now),
      worlds.reserve({ ...proposal, attempt: attempt(2) }, now),
    ])
    const created = worldOf(race[0])
    expect(race[1]).toBe('proposal-conflict')
    expect(createdPublicRoom(created.room)).toEqual({ recipeId: 'alpine', slot: MAX_PUBLIC_ROOMS + 1 })
    expect(exactPublicRoom(created.room)).toBe(created.room)
    expect(publicRoomAddress(created.room)).toBe(created.room)
    expect(registry.assign({ base: 'public-alpine', cap: MAX_ROOM_PLAYERS, open: true }, now)).toBe('public-alpine')
    expect(worlds.forGuest(created.room, now)).toBeNull()
    expect(worlds.canReport(created.room, 1, 0, now)).toBe(false)
    worlds = wake()
    expect(await worlds.reserve(proposal, now)).toEqual(created)
    expect(publicWorldReservation(created, created.expiresAt - 10_000).ttlMs).toBe(10_000)
    expect(publicWorldReservation(created, created.expiresAt + 1000).ttlMs).toBe(0)
    expect(await worlds.reserve({ ...proposal, seed: proposal.seed + 1 }, now)).toBe('attempt-mismatch')
    expect(await worlds.consume(created.room, attempt(2), now)).toBe(false)
    expect(await Promise.all([
      worlds.consume(created.room, proposal.attempt, now),
      worlds.consume(created.room, proposal.attempt, now),
    ])).toEqual([true, false])
    expect(worlds.forSocket(created.room, now)).toBe('joining')
  })

  it('lists only admitted humans, pins the seeds and keeps an occupied room on host transfer', async () => {
    const { registry, wake } = fixture()
    let now = 100_000
    let worlds = wake()
    const created = worldOf(await worlds.reserve(proposal, now))
    expect(await worlds.consume(created.room, proposal.attempt, now)).toBe(true)
    const room = new Room(created.room, { now: () => now, createdWorld: created })
    const first = peer(), guest = peer()
    const report = async () => {
      const presence = room.presence()
      if (!worlds.canReport(room.name, presence.players, presence.held, now)) return
      registry.report(room.name, presence.players, now, presence.recipeId, presence.active, presence.held, presence.seed, room.worldNameSeed)
      if (!registry.entry(room.name)) await worlds.retire(room.name)
    }
    room.connect(first); room.receive(first, hello('Creator', rejoinSecret))
    await report()
    expect(worlds.forGuest(created.room, now)).toMatchObject({ seed: proposal.seed, nameSeed: proposal.nameSeed })
    expect(registry.publicDirectory(new URLSearchParams('recipe=alpine&order=recommended'), now, MAX_ROOM_PLAYERS))
      .toMatchObject({ rows: [{ room: created.room, players: 1, name: expect.any(String) }] })
    room.connect(guest); room.receive(guest, hello('Guest'), true)
    expect(guest.sent.find(message => message.type === 'welcome')).toMatchObject({
      room: created.room, params: { 'world.seed': proposal.seed, 'world.nameSeed': proposal.nameSeed },
    })
    room.receive(first, JSON.stringify({ type: 'leave' }))
    await report()
    expect(room.snapshot().host).toBe(room.info(guest)?.id)
    expect(room.presence()).toMatchObject({ players: 1, seed: proposal.seed })
    room.receive(guest, JSON.stringify({ type: 'leave' }))
    await report()
    worlds = wake()
    expect(worlds.forGuest(created.room, now)).toBeNull()
    expect(registry.publicDirectory(new URLSearchParams('recipe=alpine&order=recommended'), now + 5000, MAX_ROOM_PLAYERS))
      .toMatchObject({ rows: [], total: 0 })
    now++
    const replacement = worldOf(await worlds.reserve({ ...proposal, attempt: attempt(2) }, now))
    expect(createdPublicRoom(replacement.room)?.slot).toBe(createdPublicRoom(created.room)?.slot)
    expect(replacement.room).not.toBe(created.room)
    expect(worlds.forSocket(created.room, now)).toBeNull()
  })

  it('keeps two concurrent creations and their exact guests on separate terrain', async () => {
    const { registry, wake } = fixture()
    const worlds = wake()
    const now = 100_000
    const other = { ...proposal, attempt: attempt(2), seed: 84362, nameSeed: 472983 }
    const worldsByCreator = (await Promise.all([worlds.reserve(proposal, now), worlds.reserve(other, now)])).map(worldOf)
    expect(new Set(worldsByCreator.map(world => world.room)).size).toBe(2)
    await Promise.all(worldsByCreator.map(async (world, index) => {
      const creator = peer(), visitor = peer()
      const room = new Room(world.room, { now: () => now, createdWorld: world })
      expect(await worlds.consume(world.room, index === 0 ? proposal.attempt : other.attempt, now)).toBe(true)
      room.connect(creator); room.receive(creator, hello('Creator'))
      registry.report(world.room, 1, now, 'alpine', 1, 0, room.presence().seed, room.worldNameSeed)
      room.connect(visitor); room.receive(visitor, hello('Visitor'), true)
      expect(visitor.sent.find(message => message.type === 'welcome')).toMatchObject({
        room: world.room, params: { 'world.seed': world.seed, 'world.nameSeed': world.nameSeed },
      })
    }))
    expect(registry.publicDirectory(new URLSearchParams('recipe=alpine&order=recommended'), now, MAX_ROOM_PLAYERS))
      .toMatchObject({ total: 2 })
  })

  it('keeps a held seat for its reconnect secret, without admitting a stranger into the empty room', async () => {
    const { registry, wake } = fixture()
    let now = 100_000
    const worlds = wake()
    const created = worldOf(await worlds.reserve(proposal, now))
    expect(await worlds.consume(created.room, proposal.attempt, now)).toBe(true)
    const room = new Room(created.room, { now: () => now, createdWorld: created })
    const first = peer()
    room.connect(first); room.receive(first, hello('Creator', rejoinSecret))
    const originalId = room.info(first)?.id
    registry.report(room.name, 1, now, 'alpine', 1, 0, proposal.seed, proposal.nameSeed)
    room.disconnect(first)
    registry.report(room.name, 0, now, 'alpine', 0, room.heldCount, proposal.seed, proposal.nameSeed)
    expect(worlds.forSocket(created.room, now)).toMatchObject({ pending: false })
    expect(registry.publicDirectory(new URLSearchParams('recipe=alpine&order=recommended'), now, MAX_ROOM_PLAYERS))
      .toMatchObject({ rows: [], total: 0 })
    const stranger = peer()
    room.connect(stranger); room.receive(stranger, hello('Stranger'), true)
    expect(stranger.closed).toEqual([CLOSE_ROOM_UNAVAILABLE])
    now += (REJOIN_GRACE - 1) * 1000
    const returning = peer()
    room.connect(returning); room.receive(returning, hello('Creator', rejoinSecret), true)
    expect(room.info(returning)?.id).toBe(originalId)
    expect(room.presence().seed).toBe(proposal.seed)
  })

  it('expires abandoned claims and cannot route an old address to a replacement', async () => {
    const { wake } = fixture()
    const worlds = wake()
    const created = worldOf(await worlds.reserve(proposal, 100_000))
    expect(worlds.forSocket(created.room, created.expiresAt)).toBeNull()
    expect(await worlds.consume(created.room, proposal.attempt, created.expiresAt)).toBe(false)
    const replacement = worldOf(await worlds.reserve({ ...proposal, attempt: attempt(2) }, created.expiresAt))
    expect(createdPublicRoom(replacement.room)?.slot).toBe(createdPublicRoom(created.room)?.slot)
    expect(replacement.room).not.toBe(created.room)
    expect(worlds.forSocket(created.room, created.expiresAt)).toBeNull()
  })

  it('returns JSON on the public Worker route and exposes metadata only after a claimed admission', async () => {
    const stored = new Map<string, unknown>()
    const registry = new RoomDO({
      storage: {
        get: async (key: string) => stored.get(key),
        put: async (key: string, value: unknown) => { stored.set(key, structuredClone(value)) },
        list: async () => new Map(),
      },
      blockConcurrencyWhile: async (callback: () => Promise<void>) => callback(),
    } as never, {} as never)
    const env = {
      ROOMS: { idFromName: (room: string) => room, get: () => ({ fetch: (request: Request) => registry.fetch(request) }) },
    } as never
    const endpoint = 'https://mira.cc/public-worlds'
    const createdResponse = await worker.fetch(new Request(endpoint, {
      method: 'POST', headers: { origin: 'https://mira.cc', 'content-type': 'application/json' }, body: JSON.stringify(proposal),
    }), env)
    expect(createdResponse.status).toBe(200)
    expect(createdResponse.headers.get('content-type')).toContain('application/json')
    const { ttlMs, ...created } = await createdResponse.json() as CreatedPublicWorld & { ttlMs: number }
    expect(ttlMs).toBeGreaterThan(0)
    expect(ttlMs).toBeLessThanOrEqual(90_000)
    expect(created).not.toHaveProperty('attempt')
    const room = encodeURIComponent(created.room)
    const lookup = () => worker.fetch(new Request(`${endpoint}?room=${room}`), env)
    expect((await lookup()).status).toBe(404)
    const proof = await registry.fetch(new Request(`https://registry/public-world-claim?room=${room}`, { method: 'POST', body: proposal.attempt }))
    expect(proof.status).toBe(204)
    expect((await lookup()).status).toBe(404)
    const report = (players: number) => registry.fetch(new Request('https://registry/report', {
      method: 'POST', body: JSON.stringify({ room: created.room, players, seed: proposal.seed, nameSeed: proposal.nameSeed }),
    }))
    await report(1)
    const live = await lookup()
    expect(live.status).toBe(200)
    expect(live.headers.get('content-type')).toContain('application/json')
    expect(await live.json()).toEqual(created)
    await report(0)
    expect((await lookup()).status).toBe(404)
  })

  it('returns 400 on POST /public-worlds when the request body stream aborts, and parseRequestUrl rejects malformed targets', async () => {
    const env = {
      ROOMS: { idFromName: (room: string) => room, get: () => ({ fetch: async () => new Response('unexpected', { status: 500 }) }) },
    } as never
    const brokenBody = new ReadableStream<Uint8Array>({
      pull(controller) { controller.error(new Error('client disconnected')) },
    })
    const req = new Request('https://mira.cc/public-worlds', {
      method: 'POST',
      headers: { origin: 'https://mira.cc', 'content-type': 'application/json' },
      body: brokenBody,
      duplex: 'half',
    } as RequestInit)
    const res = await worker.fetch(req, env)
    expect(res.status).toBe(400)
    expect(res.headers.get('x-content-type-options')).toBe('nosniff')
    expect(parseRequestUrl('//[::1/ws')).toBeNull()
    expect(parseRequestUrl('/ws?room=public-alpine')?.pathname).toBe('/ws')
  })
})

// #762: the terrain revision travels with the room's world as relief does. A world is stamped at creation no
// later than its creator can build, kept while anyone is there, and a client below it is sent to update.
describe('terrain revision capability (#762)', () => {
  const REVISION = 'terrain.alpineRevision'
  const current = ALPINE_SIERRA_SETTINGS[REVISION]
  const older = () => {
    const { terrainRevision: _revision, ...rest } = JSON.parse(hello('Older client'))
    return rest
  }

  it('stamps a fresh public Alpine room at the current revision for a current client', () => {
    expect(current).toBe(2)
    const room = new Room('public-alpine'), visitor = peer()
    room.connect(visitor)
    room.receive(visitor, JSON.stringify({ ...JSON.parse(hello('Visitor')), params: undefined }))
    expect(room.snapshot().params[REVISION]).toBe(current)
    expect(room.snapshot().params['terrain.alpineRelief']).toBe(4)
  })

  it.each([0, 1])('stamps a fresh room no later than an older rev-%i creating client can build', clientRev => {
    const room = new Room('public-alpine'), visitor = peer()
    room.connect(visitor)
    const msg = clientRev === 0 ? older() : { ...JSON.parse(hello('Rev 1 client')), terrainRevision: clientRev }
    room.receive(visitor, JSON.stringify({ ...msg, params: undefined }))
    expect(visitor.sent.some(message => message.type === 'welcome')).toBe(true)
    expect(room.snapshot().params['terrain.alpineRelief']).toBe(4)
    expect(room.snapshot().params[REVISION] ?? 0).toBe(clientRev)
  })

  it.each([0, 1])('refuses an older rev-%i client from a room stamped at a later revision, with the update close', clientRev => {
    const room = new Room('public-alpine'), driver = peer(), guest = peer()
    room.connect(driver); room.receive(driver, hello('Driver'))
    expect(room.snapshot().params[REVISION]).toBe(current)
    const msg = clientRev === 0 ? older() : { ...JSON.parse(hello('Rev 1 guest')), terrainRevision: clientRev }
    room.connect(guest); room.receive(guest, JSON.stringify(msg))
    expect(guest.sent).toContainEqual(expect.objectContaining({ type: 'error', message: expect.stringContaining('protocol') }))
    expect(guest.closed).toEqual([4000])
    expect(guest.sent.some(message => message.type === 'welcome')).toBe(false)
  })

  it('keeps a revision 0 room at 0 while anyone is there, and a forgotten room starts fresh at the current revision', () => {
    const room = new Room('public-alpine'), first = peer(), later = peer()
    room.connect(first); room.receive(first, JSON.stringify({ ...older(), params: undefined }))
    room.connect(later); room.receive(later, hello('Current client'))
    expect(later.sent.some(message => message.type === 'welcome')).toBe(true)
    expect(room.snapshot().params[REVISION] ?? 0).toBe(0)
    // Raising it under the older player is refused and snapped back.
    room.receive(later, JSON.stringify({ type: 'param', id: REVISION, value: current }))
    expect(room.snapshot().params[REVISION] ?? 0).toBe(0)
    // An idle reset keeps the terrain, revision included, under anyone parked there.
    room.receive(later, JSON.stringify({ type: 'reset' }))
    expect(room.snapshot().params[REVISION] ?? 0).toBe(0)
    // Empty, the room's storage is forgotten (worker.ts drop): the next first arrival creates afresh.
    const fresh = new Room('public-alpine'), arrival = peer()
    fresh.connect(arrival); fresh.receive(arrival, hello('Next visitor'))
    expect(fresh.snapshot().params[REVISION]).toBe(current)
  })
})

