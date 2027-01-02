/**
 * Daily 24-hour public worlds (Midnight UTC seed rotation, #2063).
 *
 * Verifies deterministic per-biome UTC daily seeds, 24-hour empty-room continuity past 15 s,
 * zero disruption to occupied rooms crossing midnight UTC, midnight rollover once empty,
 * lobby/registry/World Arch/startup alignment, custom "+ New world" independence, and
 * backwards compatibility with legacy clients and snapshots.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  canonicalNameSeed, canonicalSeed, dailyNameSeed, dailyPublicPlanet, dailySeed,
  msUntilNextUtcDay, nextUtcMidnightMs, randomPublicPlanet, UTC_DAY_MS, utcDayKey,
} from '../../shared/publicWorldIdentity'
import { PUBLIC_EMPTY_MS, type PublicRoomSummary } from '../../shared/publicRooms'
import { RECIPE_IDS } from '../../shared/recipes'
import { PROTOCOL_VERSION, encodeState, type ServerMessage, type WireState } from '../../shared/protocol'
import { params, worldNameSeed, worldSeed } from '../../shared/params'
import { PublicPreviews } from '../../src/core/publicWorlds'
import { applyStartWorld } from '../../src/core/startWorld'
import { publicOffer } from '../../src/net/publicWorlds'
import { currentPlanet, planetById } from '../../src/world/planets'
import { worldName } from '../../src/world/worldName'
import { ArchSeats } from '../../src/world/arch/archSeats'
import { ArchPreviews } from '../../src/world/arch/archPreviews'
import type { ArchDestination } from '../../src/world/arch/contract'
import { RoomRegistry } from '../../server/registry'
import { PublicWorldClaims } from '../../server/publicWorldCreation'
import { IDLE_RESET_MS, LEFT_RESET_MS, Room, type Peer } from '../../server/room'
import { REJOIN_GRACE } from '../../src/modes/params'
import { linkedWorld } from '../../server/linkPreview'
import { emptyInputLike } from './helpers'
import { knownParams } from './known-params'

class FakePeer implements Peer {
  json: ServerMessage[] = []
  bin: Uint8Array[] = []
  closed = false
  send(data: string | Uint8Array): void {
    if (typeof data === 'string') this.json.push(JSON.parse(data))
    else this.bin.push(data)
  }
  close(): void { this.closed = true }
  last<T extends ServerMessage['type']>(type: T): Extract<ServerMessage, { type: T }> | undefined {
    for (let i = this.json.length - 1; i >= 0; i--) if (this.json[i].type === type) return this.json[i] as never
    return undefined
  }
}

function joinRoom(room: Room, name: string, offerParams: Record<string, number | boolean> = {}, extra: object = {}) {
  const peer = new FakePeer()
  room.connect(peer)
  room.receive(peer, JSON.stringify({
    type: 'hello', v: PROTOCOL_VERSION, modes: 2, largeWelcome: true, sparseWorld: true, alpineRelief4: true,
    name, params: offerParams, ...extra,
  }))
  const welcome = peer.last('welcome')!
  return { peer, id: welcome.id, params: knownParams(peer.json) }
}

function driveState(clockMs: number, paused = false): Uint8Array {
  const s: WireState = {
    id: 0, t: clockMs / 1000, p: [10, 2, 10], q: [0, 0, 0, 1], v: [0, 0, 0], w: [0, 0, 0],
    input: emptyInputLike(), paused,
  }
  return encodeState(s)
}

afterEach(() => {
  vi.useRealTimers()
  params.set(worldSeed.def.id, 1, 'preset')
  params.set(worldNameSeed.def.id, 0, 'preset')
})

describe('deterministic UTC daily public planet identity (#2063)', () => {
  it('computes exact UTC day keys and next midnight boundaries', () => {
    const start = Date.UTC(2027, 0, 1, 0, 0, 0, 0)
    const end = Date.UTC(2027, 0, 1, 23, 59, 59, 999)
    const next = Date.UTC(2027, 0, 2, 0, 0, 0, 0)
    expect(utcDayKey(start)).toBe('2027-01-01')
    expect(utcDayKey(end)).toBe('2027-01-01')
    expect(utcDayKey(next)).toBe('2027-01-02')
    expect(nextUtcMidnightMs(start)).toBe(next)
    expect(nextUtcMidnightMs(end)).toBe(next)
    expect(nextUtcMidnightMs(next)).toBe(next + UTC_DAY_MS)
    expect(msUntilNextUtcDay(start)).toBe(UTC_DAY_MS)
    expect(msUntilNextUtcDay(end)).toBe(1)
    expect(msUntilNextUtcDay(start + UTC_DAY_MS / 2)).toBe(UTC_DAY_MS / 2)
  })

  it('produces valid, deterministic, per-biome seeds that rotate cleanly at 00:00 UTC', () => {
    const day1Start = Date.UTC(2027, 0, 1, 0, 0, 0, 0)
    const day1End = Date.UTC(2027, 0, 1, 23, 59, 59, 999)
    const day2Start = Date.UTC(2027, 0, 2, 0, 0, 0, 0)
    const day3Start = Date.UTC(2027, 0, 3, 0, 0, 0, 0)

    const day1Seeds = new Set<number>()
    for (const recipe of RECIPE_IDS) {
      const a = dailyPublicPlanet(recipe, day1Start)
      const b = dailyPublicPlanet(recipe, day1End)
      const c = dailyPublicPlanet(recipe, day2Start)
      const d = dailyPublicPlanet(recipe, day3Start)

      expect(a).toEqual(b)
      expect(a.seed).toBe(dailySeed(recipe, day1Start))
      expect(a.nameSeed).toBe(dailyNameSeed(recipe, day1Start))
      expect(a.seed).toBeGreaterThanOrEqual(1)
      expect(a.seed).toBeLessThanOrEqual(999998)
      expect(a.nameSeed).toBeGreaterThanOrEqual(1)
      expect(a.nameSeed).toBeLessThanOrEqual(999999998)

      expect(c).not.toEqual(a)
      expect(d).not.toEqual(c)
      day1Seeds.add(a.seed)
    }
    expect(day1Seeds.size).toBe(RECIPE_IDS.length)

    // Legacy canonical seeds and explicit randomPublicPlanet remain intact.
    expect(canonicalSeed('ice')).toBe(526290)
    expect(canonicalNameSeed('volcanic')).toBeGreaterThanOrEqual(1)
    const rand = randomPublicPlanet()
    expect(rand.seed).toBeGreaterThanOrEqual(1)
    expect(rand.seed).toBeLessThanOrEqual(999998)
    expect(rand.nameSeed).toBeGreaterThanOrEqual(1)
    expect(rand.nameSeed).toBeLessThanOrEqual(999999998)
  })
})

describe('24-hour continuity and midnight UTC rollover in Room', () => {
  it.each(['alpine', 'ice', 'volcanic'] as const)('keeps empty %s on today\'s daily planet past 15 s and across hours', recipe => {
    let clock = Date.UTC(2027, 0, 1, 8, 0, 0)
    const expected = dailyPublicPlanet(recipe, clock)
    const room = new Room(`public-${recipe}`, { now: () => clock })

    // First visitor arrives with an older/random seed proposal; server enforces today's daily planet.
    const first = joinRoom(room, 'Visitor1', { ...planetById(recipe)!.values, 'world.seed': 12345, 'world.nameSeed': 67890 })
    expect(first.params).toMatchObject({ 'world.seed': expected.seed, 'world.nameSeed': expected.nameSeed })
    room.receive(first.peer, JSON.stringify({ type: 'param', id: 'world.gravity', value: 4 }))
    room.receive(first.peer, JSON.stringify({ type: 'leave' }))
    room.disconnect(first.peer)

    // Advance 6 hours within the same UTC day (well past LEFT_RESET_MS = 15 s).
    clock += 6 * 3600_000
    room.tick()

    // Second visitor arrives (both on the same Room instance and on a freshly recreated Room).
    const second = joinRoom(room, 'Visitor2', { ...planetById(recipe)!.values, 'world.seed': 54321, 'world.nameSeed': 98765 })
    expect(second.params).toMatchObject({ 'world.seed': expected.seed, 'world.nameSeed': expected.nameSeed })
    expect(second.params['world.gravity']).not.toBe(4)

    const recreated = new Room(`public-${recipe}`, { now: () => clock })
    const third = joinRoom(recreated, 'Visitor3')
    expect(third.params).toMatchObject({ 'world.seed': expected.seed, 'world.nameSeed': expected.nameSeed })
  })

  it.each(['alpine', 'ice'] as const)('never kicks or resets an occupied %s room across midnight UTC, then rolls over once empty', recipe => {
    let clock = Date.UTC(2027, 0, 1, 23, 55, 0)
    const day1 = dailyPublicPlanet(recipe, clock)
    const room = new Room(`public-${recipe}`, { now: () => clock })

    const alice = joinRoom(room, 'Alice')
    expect(alice.params).toMatchObject({ 'world.seed': day1.seed, 'world.nameSeed': day1.nameSeed })

    // Cross midnight UTC while Alice is actively driving in the room (periodic state updates so idle reset never trips).
    for (let minute = 1; minute <= 10; minute++) {
      clock = Date.UTC(2027, 0, 1, 23, 55, 0) + minute * 60_000
      room.receive(alice.peer, driveState(clock))
      room.tick()
    }
    expect(clock).toBe(Date.UTC(2027, 0, 2, 0, 5, 0))
    expect(alice.peer.closed).toBe(false)
    expect(alice.peer.last('reset')).toBeUndefined()
    expect(room.snapshot().params).toMatchObject({ 'world.seed': day1.seed, 'world.nameSeed': day1.nameSeed })

    // Even if Alice stays paused past IDLE_RESET_MS after midnight, her occupied room keeps Day 1's planet.
    for (let s = 0; s <= IDLE_RESET_MS / 1000 + 5; s++) {
      clock += 1000
      room.receive(alice.peer, driveState(clock, true))
    }
    expect(alice.peer.closed).toBe(false)
    expect(room.snapshot().params).toMatchObject({ 'world.seed': day1.seed, 'world.nameSeed': day1.nameSeed })

    // Bob joins while Alice is still present: Bob meets Alice on Day 1's planet.
    const bob = joinRoom(room, 'Bob')
    expect(bob.params).toMatchObject({ 'world.seed': day1.seed, 'world.nameSeed': day1.nameSeed })

    // Both leave cleanly after midnight UTC: publicEmptyUntil drops immediately to 0 and next visit wakes on Day 2.
    room.receive(alice.peer, JSON.stringify({ type: 'leave' }))
    room.disconnect(alice.peer)
    room.receive(bob.peer, JSON.stringify({ type: 'leave' }))
    room.disconnect(bob.peer)
    expect(room.publicEmptyUntil).toBe(0)

    const day2 = dailyPublicPlanet(recipe, clock)
    expect(day2).not.toEqual(day1)
    const charlie = joinRoom(room, 'Charlie')
    expect(charlie.params).toMatchObject({ 'world.seed': day2.seed, 'world.nameSeed': day2.nameSeed })
  })

  it('preserves a dropped player\'s held seat across midnight UTC and rolls to Day 2 once the hold expires', () => {
    let clock = Date.UTC(2027, 0, 1, 23, 59, 50)
    const day1 = dailyPublicPlanet('ice', clock)
    const day2 = dailyPublicPlanet('ice', Date.UTC(2027, 0, 2, 0, 1, 0))
    const resume = 'r'.repeat(32)
    const room = new Room('public-ice', { now: () => clock })

    const alice = joinRoom(room, 'Alice', {}, { resume })
    room.receive(alice.peer, driveState(clock))
    // Unclean disconnect 10 s before midnight: seat is held.
    room.disconnect(alice.peer)
    expect(room.heldCount).toBe(1)
    // publicEmptyUntil clamps to exact midnight UTC rather than leaking into Day 2.
    expect(room.publicEmptyUntil).toBe(Date.UTC(2027, 0, 2, 0, 0, 0))

    // Reconnecting 2 s after midnight with the resume secret recovers Alice's Day 1 seat undisturbed.
    clock = Date.UTC(2027, 0, 2, 0, 0, 2)
    const rejoined = joinRoom(room, 'Alice', {}, { resume })
    expect(rejoined.id).toBe(alice.id)
    expect(rejoined.params).toMatchObject({ 'world.seed': day1.seed, 'world.nameSeed': day1.nameSeed })

    // Dropping again after midnight and letting REJOIN_GRACE expire empties the room and rolls onto Day 2.
    room.disconnect(rejoined.peer)
    clock += (REJOIN_GRACE + 2) * 1000
    room.tick()
    expect(room.heldCount).toBe(0)
    const newcomer = joinRoom(room, 'Newcomer')
    expect(newcomer.params).toMatchObject({ 'world.seed': day2.seed, 'world.nameSeed': day2.nameSeed })
  })

  it('handles legacy snapshots without publicDayKey cleanly across restore and midnight rollover', () => {
    let clock = Date.UTC(2027, 0, 1, 23, 50, 0)
    const original = new Room('public-volcanic', { now: () => clock })
    const alice = joinRoom(original, 'Alice')
    const saved = original.snapshot()
    delete saved.publicDayKey
    original.receive(alice.peer, JSON.stringify({ type: 'leave' }))
    original.disconnect(alice.peer)

    // Restoring the legacy snapshot on Day 2 (with no live players) rolls cleanly onto Day 2's daily planet.
    clock = Date.UTC(2027, 0, 2, 0, 5, 0)
    const restored = new Room('public-volcanic', { now: () => clock })
    restored.restore({ ...saved, roster: [] })
    const bob = joinRoom(restored, 'Bob')
    const day2 = dailyPublicPlanet('volcanic', clock)
    expect(bob.params).toMatchObject({ 'world.seed': day2.seed, 'world.nameSeed': day2.nameSeed })
  })
})

describe('lobby, World Arch, registry, startup, and custom-world alignment', () => {
  it('aligns PublicPreviews, ArchPreviews, RoomRegistry, startWorld, linkPreview, and Room on today\'s daily planet', async () => {
    vi.useFakeTimers()
    const day1 = Date.UTC(2027, 0, 1, 15, 0, 0)
    const day2 = Date.UTC(2027, 0, 2, 0, 1, 0)
    vi.setSystemTime(day1)

    const expected1 = dailyPublicPlanet('alpine', day1)
    const expected2 = dailyPublicPlanet('alpine', day2)
    const name1 = worldName(expected1.nameSeed, expected1.seed)
    const name2 = worldName(expected2.nameSeed, expected2.seed)

    // 1. Server room
    const room = new Room('public-alpine', { now: () => Date.now() })
    expect(room.snapshot().params).toMatchObject({ 'world.seed': expected1.seed, 'world.nameSeed': expected1.nameSeed })

    // 2. Lobby previews & World Arch previews
    const previews = new PublicPreviews()
    expect(previews.get('public-alpine', day1)).toEqual(expected1)
    const shown: ArchDestination[] = []
    const arch = new ArchPreviews(new ArchSeats(previews, () => null), d => shown.push(d), async (): Promise<PublicRoomSummary> => ({
      version: 1, generatedAt: Date.now(), ttlMs: 1000, byRecipe: [],
    }))
    arch.select('alpine')
    await vi.advanceTimersByTimeAsync(0)
    expect(shown.at(-1)).toEqual({ recipe: 'alpine', ...expected1 })

    // 3. Registry Spotlight search & Open Graph link preview
    const registry = new RoomRegistry()
    expect(registry.searchPublicWorlds(name1.toLowerCase(), day1, 12)[0]?.room.room).toBe('public-alpine')
    expect(linkedWorld(new URL('https://mira.cc/?planet=alpine'), day1)?.name).toBe(name1)

    // 4. Client startup & publicOffer
    applyStartWorld(new URLSearchParams('planet=alpine'), null)
    expect(currentPlanet().id).toBe('alpine')
    expect(worldSeed.value).toBe(expected1.seed)
    expect(worldNameSeed.value).toBe(expected1.nameSeed)
    expect(publicOffer(expected1, LEFT_RESET_MS + 60_000, false, 'alpine', day1)).toEqual(expected1)

    // Roll clock past midnight UTC -> every empty surface agrees on Day 2!
    vi.setSystemTime(day2)
    expect(previews.get('public-alpine', day2)).toEqual(expected2)
    expect(registry.searchPublicWorlds(name2.toLowerCase(), day2, 12)[0]?.room.room).toBe('public-alpine')
    expect(linkedWorld(new URL('https://mira.cc/?planet=alpine'), day2)?.name).toBe(name2)
    applyStartWorld(new URLSearchParams('planet=alpine'), null)
    expect(worldSeed.value).toBe(expected2.seed)
    expect(worldNameSeed.value).toBe(expected2.nameSeed)
    expect(publicOffer(expected1, LEFT_RESET_MS + 1, false, 'alpine', day2)).toEqual(expected2)
    arch.approach(true)
    await vi.advanceTimersByTimeAsync(0)
    expect(shown.at(-1)).toEqual({ recipe: 'alpine', ...expected2 })
    arch.close()
  })

  it('keeps explicit "+ New world" custom public worlds independent and avoids colliding with today\'s daily planet', async () => {
    const day1 = Date.UTC(2027, 0, 1, 12, 0, 0)
    const day2 = day1 + UTC_DAY_MS
    const daily = dailyPublicPlanet('alpine', day1)
    const registry = new RoomRegistry()
    const claims = new PublicWorldClaims(
      r => registry.entry(r),
      (r, now) => registry.publicInUse(r, now),
      (recipe, now) => registry.publicWorldsInBiome(recipe, now),
    )

    // Proposing today's daily planet as a new custom world is rejected as a conflict.
    const conflict = await claims.reserve({
      recipeId: 'alpine', seed: daily.seed, nameSeed: daily.nameSeed,
      attempt: '9808ab44-ad88-46ac-a408-000000000001',
    }, day1)
    expect(conflict).toBe('proposal-conflict')

    // A distinct custom world keeps its own seeds across empty periods and across midnight UTC.
    const custom = { seed: (daily.seed % 999998) + 1, nameSeed: (daily.nameSeed % 999999998) + 1 }
    const reserved = await claims.reserve({
      recipeId: 'alpine', ...custom, attempt: '9808ab44-ad88-46ac-a408-000000000002',
    }, day1)
    expect(typeof reserved).toBe('object')
    if (typeof reserved === 'string') return

    let clock = day1
    const room = new Room(reserved.room, { now: () => clock, createdWorld: reserved })
    const host = joinRoom(room, 'Creator', {}, { claim: '9808ab44-ad88-46ac-a408-000000000002' })
    expect(host.params).toMatchObject({ 'world.seed': custom.seed, 'world.nameSeed': custom.nameSeed })
    room.receive(host.peer, JSON.stringify({ type: 'leave' }))
    room.disconnect(host.peer)
    clock = day2
    room.tick()
    const guest = joinRoom(room, 'Guest')
    expect(guest.params).toMatchObject({ 'world.seed': custom.seed, 'world.nameSeed': custom.nameSeed })
  })

  it('never leaks yesterday\'s daily planet in registry returning summaries after midnight UTC', () => {
    const day1 = Date.UTC(2027, 0, 1, 23, 59, 55)
    const day2 = Date.UTC(2027, 0, 2, 0, 0, 2)
    const planet1 = dailyPublicPlanet('ice', day1)
    const registry = new RoomRegistry()

    registry.report('public-ice', 1, day1, 'ice', 1, 0, planet1.seed, planet1.nameSeed)
    // Room empties 2 seconds after midnight UTC: must NOT publish stale Day 1 in `returning`.
    registry.report('public-ice', 0, day2, 'ice', 0, 0, planet1.seed, planet1.nameSeed)
    const summary = registry.publicSummary(day2, 12)
    expect(summary.returning).toBeUndefined()

    // Same-day empty clamps `returning.until` to midnight UTC when within 15 s of midnight.
    registry.report('public-ice', 1, day1, 'ice', 1, 0, planet1.seed, planet1.nameSeed)
    registry.report('public-ice', 0, day1 + 1000, 'ice', 0, 0, planet1.seed, planet1.nameSeed)
    const nearMidnight = registry.publicSummary(day1 + 1000, 12)
    expect(nearMidnight.returning?.[0]?.until).toBe(Date.UTC(2027, 0, 2, 0, 0, 0))
    expect(PUBLIC_EMPTY_MS).toBe(15_000)
  })
})
