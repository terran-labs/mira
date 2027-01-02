import { BIOME_NAMES, RECIPE_IDS, cleanRecipeId, isMergedWorld, type RecipeId } from '../shared/recipes'
import { publicPlanetIdentity } from '../shared/publicPlanetNames'
import { nextUtcMidnightMs, UTC_DAY_MS, utcDayKey } from '../shared/publicWorldIdentity'
import { dailyPublicPlanetFor } from '../shared/dailyPublicNames'
import { worldName } from '../src/world/worldName'
import { MAX_NAME_LENGTH } from '../shared/protocol'
import type { PresenceSnapshot } from '../shared/presence'
import {
  foldPublicSearch, PUBLIC_SEARCH_LIMIT, publicPlayerQuery, publicSearchPrefix, type PublicSearchHit,
} from '../shared/publicSearch'
import { cleanSearchPrefixes, PublicPrefixIndex, searchPlayerHint } from './publicSearch'
import { REJOIN_GRACE } from '../src/modes/params'
import {
  createdPublicRoom, PUBLIC_EMPTY_MS, MAX_PUBLIC_DIRECTORY_SLOT, MAX_PUBLIC_ROOMS, PUBLIC_ROOM_PAGE_SIZE, PUBLIC_ROOM_TTL_MS,
  exactPublicRoom, PUBLIC_ROOM_AVAILABILITY_TTL_MS, publicAvailabilitySlot, publicDirectorySlot, publicRoomId, publicSlot,
  type PublicRankedRoomPage, type PublicRoomAvailability, type PublicRoomPage, type PublicRoomRow, type PublicRoomSummary,
} from '../shared/publicRooms'
export { MAX_PUBLIC_ROOMS } from '../shared/publicRooms'
/**
 * How many people are playing, across every room: the answer /status gives, so a release is
 * not deployed under anyone (a deploy resets occupied rooms; see docs/CUTOVER.md).
 *
 * Each room reports its number of connected players when it changes, and again every couple
 * of minutes while it has traffic. Only counts are kept: no player names, and room names
 * never leave the server. Reading the totals never wakes a room.
 *
 * How wrong it can be, and in which direction:
 *  - Too high, for up to STALE_MS: a room whose object was reset or evicted (a deploy, a
 *    crash) never said its players left. Its last count stays until the room speaks again or
 *    the entry goes stale. This is the safe direction: /status says "occupied" a little long.
 *  - Too low: only for a room that has had no traffic at all for STALE_MS (every tab frozen
 *    in the background) yet still holds sockets. Nobody in it is playing.
 *  - A report in flight when the totals are read: milliseconds.
 */

/** A room that has not reported for this long is forgotten, ms. */
export const STALE_MS = 10 * 60_000
/** A room with traffic repeats its count at least this often, ms. */
export const REFRESH_MS = 2 * 60_000

export const PRESENCE_REFRESH_MS = 30_000
/**
 * A report that changed only a room's active count updates memory immediately.
 * The count is persisted on the next regular occupancy report, normally after 30 seconds
 * of traffic. After eviction, active counts may lag until a room reports again.
 */
/** What a report means for the stored counts: write now, defer to refresh, or nothing. */
export type Durability = 'save' | 'later' | 'none'
export const PRESENCE_TTL_MS = 90_000
const DIRECTORY_CACHE_MS = 5000
const RANKING_TTL_MS = 30_000
const RANKING_CURSOR = /^([a-z0-9]+):([0-9a-f-]{36}):([1-9][0-9]{0,3})$/

type RankedRoom = PublicRankedRoomPage['rows'][number]
interface RankedSnapshot {
  id: string
  at: number
  rooms: { slot: number; room: string }[]
}

function rankedGroup(room: RankedRoom): number {
  if (!room.joinable) return 3
  if (room.active > 0) return room.availableSeats >= 2 ? 0 : 1
  return 2
}

function compareRankedRooms(a: RankedRoom, b: RankedRoom): number {
  return rankedGroup(a) - rankedGroup(b) || b.active - a.active
    || b.availableSeats - a.availableSeats || a.slot - b.slot
}
export interface RegistryEntry {
  players: number
  at: number
  recipeId?: RecipeId | null
  /** Of `players`, those not paused; absent from rooms that do not report it (read as all). */
  active?: number
  /** Places held for dropped players (game.rejoin): they occupy seats but are not playing. */
  held?: number
  seed?: number
  nameSeed?: number
}

export interface Totals {
  /** Rooms with at least one connected player. */
  rooms: number
  /** Connected players in all of them. */
  players: number
}

const SEARCH_BUCKET_SCAN = 64
const SEARCH_LIVE_ROOMS = 4

function publicWorldAliases(recipe: RecipeId, slot: number, entry?: RegistryEntry, now = Date.now()): string[] {
  const identity = slot <= MAX_PUBLIC_ROOMS ? publicPlanetIdentity(recipe, slot) : null
  if (slot === 1) {
    const daily = entry?.seed !== undefined && entry.nameSeed !== undefined ? null : dailyPublicPlanetFor(recipe, now, 1)
    const name = daily ? worldName(daily.nameSeed, daily.seed) : worldName(entry!.nameSeed!, entry!.seed!)
    // A merged world's public room still opens from an old link (#1093). Search does not offer
    // it as a world of its own: it is found by its own name, and only while someone is there.
    if (isMergedWorld(recipe)) return entry?.players ? [name] : []
    return recipe === 'ares'
      ? [name, BIOME_NAMES[RECIPE_IDS.indexOf(recipe)], 'Mars']
      : [name, BIOME_NAMES[RECIPE_IDS.indexOf(recipe)]]
  }
  if (slot > MAX_PUBLIC_ROOMS || entry?.seed !== undefined) {
    if (entry?.seed === undefined || entry.nameSeed === undefined) return []
    const name = worldName(entry.nameSeed, entry.seed)
    return identity ? [name, identity.code] : [name]
  }
  return identity ? [identity.name, identity.code] : []
}

function worldSearchKeys(aliases: readonly string[]): string[] {
  return aliases.flatMap(alias => {
    const folded = foldPublicSearch(alias)
    return [`=${folded}`, publicSearchPrefix(folded)]
  })
}

export class RoomRegistry {
  /** Room name to its last reported count and when (ms). */
  private readonly entries = new Map<string, RegistryEntry>()
  private readonly publicEntries = new Map<RecipeId, Map<number, { room: string; entry: RegistryEntry }>>()
  private readonly returning = new Map<RecipeId, { seed: number; nameSeed: number; until: number }>()
  private directory: PublicRoomSummary | null = null
  private directoryCapacity = -1
  private readonly rankings = new Map<RecipeId, RankedSnapshot[]>()
  private readonly worldSearch = new PublicPrefixIndex()
  private worldSearchDay = ''
  private readonly playerSearch = new PublicPrefixIndex()

  constructor(saved?: Record<string, RegistryEntry>) {
    this.syncDailySearch(Date.now())
    for (const [room, e] of Object.entries(saved ?? {})) {
      if (e && Number.isInteger(e.players) && e.players >= 0 && Number.isFinite(e.at) && e.players + cleanHeld(e.held) > 0) {
        this.setEntry(room, {
          players: e.players,
          at: e.at,
          recipeId: cleanRecipeId(e.recipeId),
          ...activeOf(e.active, e.players),
          ...(cleanHeld(e.held) ? { held: cleanHeld(e.held) } : {}),
          ...worldSeeds(e.seed, e.nameSeed),
        }, e.at)
      }
    }
  }

  private syncDailySearch(now: number): void {
    const day = utcDayKey(now)
    if (this.worldSearchDay === day) return
    this.worldSearchDay = day
    for (const recipe of RECIPE_IDS) {
      const existing = this.publicEntries.get(recipe)?.get(1)
      if (!existing?.entry.players) {
        this.worldSearch.replace(`public-${recipe}`, worldSearchKeys(publicWorldAliases(recipe, 1, undefined, now)))
      }
    }
  }

  private setEntry(room: string, entry: RegistryEntry | null, now = Date.now()): void {
    if (entry) this.entries.set(room, entry)
    else this.entries.delete(room)
    const created = createdPublicRoom(room)
    const [base, suffix] = room.split('#', 2)
    if (!base.startsWith('public-')) return
    const recipeName = base.slice(7)
    const recipe = cleanRecipeId(recipeName)
    const slot = created?.slot ?? (suffix === undefined ? 1 : publicSlot(suffix))
    if (recipe !== recipeName || !slot || (!created && publicRoomId(base, slot) !== room)) return
    let rooms = this.publicEntries.get(recipe)
    if (entry) {
      if (!rooms) this.publicEntries.set(recipe, rooms = new Map())
      const previous = rooms.get(slot)
      if (previous && previous.room !== room && previous.entry.at > entry.at) return
      rooms.set(slot, { room, entry })
      if (previous && previous.room !== room) {
        this.worldSearch.replace(previous.room, [])
        this.playerSearch.replace(previous.room, [])
      }
    } else if (rooms?.get(slot)?.room === room) rooms.delete(slot)
    const aliases = entry?.players || slot === 1 ? publicWorldAliases(recipe, slot, entry ?? undefined, now) : []
    this.worldSearch.replace(room, worldSearchKeys(aliases))
    if (!entry?.players) this.playerSearch.replace(room, [])
  }

  reportPublicSearch(room: string, prefixes: unknown, now: number, playerCap: number): void {
    this.playerSearch.replace(room, this.searchDestination(room, now, playerCap, true)
      ? cleanSearchPrefixes(prefixes, playerCap) : [])
  }

  private searchDestination(room: string, now: number, capacity: number, occupied: boolean) {
    const created = createdPublicRoom(room)
    const [base, suffix] = room.split('#', 2)
    const recipeId = base.startsWith('public-') ? cleanRecipeId(base.slice(7)) : null
    const slot = created?.slot ?? (suffix === undefined ? 1 : publicSlot(suffix))
    if (!recipeId || base !== `public-${recipeId}` || !slot || (!created && publicRoomId(base, slot) !== room)) return null
    const entry = this.freshPublicEntry(recipeId, slot, now)
    if (entry?.room !== room && (occupied || slot !== 1)) return null
    const row = this.publicRow(recipeId, slot, now, capacity)
    if (occupied && !row?.active) return null
    const aliases = publicWorldAliases(recipeId, slot, entry?.entry, now)
    if (!aliases.length) return null
    return { aliases, room: { room, recipeId, slot, joinable: row?.joinable ?? slot === 1 } }
  }

  searchPublicWorlds(query: string, now: number, capacity: number): PublicSearchHit[] {
    this.syncDailySearch(now)
    const hits: PublicSearchHit[] = []
    const seen = new Set<string>()
    const keys = publicPlayerQuery(query) ? [`=${query}`, publicSearchPrefix(query)] : [`=${query}`]
    // An exact name or code still works when a broad prefix bucket is crowded.
    let examined = 0
    for (const key of keys) for (const room of this.worldSearch.matching(key)) {
      if (seen.has(room)) continue
      if (++examined > SEARCH_BUCKET_SCAN || hits.length >= PUBLIC_SEARCH_LIMIT) return hits
      seen.add(room)
      const destination = this.searchDestination(room, now, capacity, false)
      if (!destination) {
        this.worldSearch.replace(room, [])
        continue
      }
      const matches = destination.aliases.map(foldPublicSearch)
      if (!matches.includes(query) && (!publicPlayerQuery(query) || !matches.some(alias => alias.startsWith(query)))) continue
      hits.push({ kind: 'world', label: destination.aliases[0], world: destination.aliases[0], room: destination.room })
    }
    return hits
  }

  publicPlayerCandidates(query: string, now: number, capacity: number): string[] {
    if (!publicPlayerQuery(query)) return []
    const rooms: string[] = []
    const seen = new Set<string>()
    let examined = 0
    const keys = [searchPlayerHint('exact', query), searchPlayerHint('prefix', query)]
    for (const key of keys) for (const room of this.playerSearch.matching(key)) {
      if (seen.has(room)) continue
      if (++examined > SEARCH_BUCKET_SCAN || rooms.length >= SEARCH_LIVE_ROOMS) return rooms
      seen.add(room)
      if (this.searchDestination(room, now, capacity, true)) rooms.push(room)
      else this.playerSearch.replace(room, [])
    }
    return rooms
  }

  publicPlayerHits(room: string, query: string, names: unknown, now: number, capacity: number): PublicSearchHit[] {
    const destination = this.searchDestination(room, now, capacity, true)
    if (!destination || !publicPlayerQuery(query) || !Array.isArray(names) || names.length > PUBLIC_SEARCH_LIMIT) return []
    const exact: PublicSearchHit[] = [], partial: PublicSearchHit[] = []
    for (const name of new Set(names)) {
      if (typeof name !== 'string' || name.length > MAX_NAME_LENGTH) continue
      const folded = foldPublicSearch(name)
      if (/^player \d+(?: \d+)?$/u.test(folded) || !folded.startsWith(query)) continue
      const hit: PublicSearchHit = { kind: 'player', label: name, world: destination.aliases[0], room: destination.room }
      const group = folded === query ? exact : partial
      group.push(hit)
    }
    return [...exact, ...partial]
  }

  /**
   * A room says how many players are connected, how many of them are not paused (`active`,
   * optional: older rooms do not say, and then all count as active), and how many places it
   * holds for dropped players (`held`). Nobody either way forgets the room. A room held only for
   * absent players is kept for seat assignment (`assign`) but counts as nobody playing in totals
   * and presence.
   */
  report(room: string, players: number, now: number, recipeId?: unknown, active?: unknown, held?: unknown, seed?: unknown, nameSeed?: unknown): Durability {
    if (typeof room !== 'string' || !room || room.length > 128 || !Number.isFinite(now)) return 'none'
    const h = cleanHeld(held)
    const recipe = room.startsWith('public-') && cleanRecipeId(room.slice(7))
    const prior = this.entries.get(room)
    if (recipe && room === 'public-' + recipe) {
      if (players > 0) this.returning.delete(recipe)
      else if (players === 0 && prior?.players && prior.seed !== undefined && prior.nameSeed !== undefined) {
        const today = dailyPublicPlanetFor(recipe, now, 1)
        const yesterday = dailyPublicPlanetFor(recipe, now - UTC_DAY_MS, 1)
        const staleYesterday = prior.seed === yesterday.seed && prior.nameSeed === yesterday.nameSeed
          && (prior.seed !== today.seed || prior.nameSeed !== today.nameSeed)
        const until = Math.min(now + PUBLIC_EMPTY_MS, nextUtcMidnightMs(now))
        if (!staleYesterday && until > now) {
          this.returning.set(recipe, { seed: prior.seed, nameSeed: prior.nameSeed, until })
        } else {
          this.returning.delete(recipe)
        }
      }
      if (!prior || prior.players !== players || prior.seed !== seed || prior.nameSeed !== nameSeed) this.directory = null
    }
    if (!Number.isInteger(players) || players < 0 || players + h <= 0) {
      const deleted = this.entries.has(room)
      this.setEntry(room, null, now)
      this.seats?.reported(room, Infinity, 0)
      return deleted ? 'save' : 'none'
    }
    const n = Math.min(players, 1000)
    const before = this.entries.get(room)
    const next: RegistryEntry = {
      players: n,
      at: now,
      recipeId: cleanRecipeId(recipeId),
      ...activeOf(active, n),
      ...(h ? { held: h } : {}),
      ...worldSeeds(seed, nameSeed),
    }
    this.setEntry(room, next, now)
    this.seats?.reported(room, before ? before.players + (before.held ?? 0) : 0, next.players + h)
    // Only the active count moved. Status and overflow seating depend on occupancy.
    const activeOnly = before !== undefined && before.players === next.players && (before.held ?? 0) === h &&
      before.recipeId === next.recipeId && before.seed === next.seed && before.nameSeed === next.nameSeed
      && before.active !== next.active && now - before.at < REFRESH_MS
    return activeOnly ? 'later' : 'save'
  }

  /** Seat assignment for public rooms (see PublicSeats); created on first use. */
  private seats: PublicSeats | null = null

  /** Pick the public room a new arrival should join: see PublicSeats.assign. */
  assign(request: AssignRequest, now: number): string | null {
    this.seats ??= new PublicSeats()
    return this.seats.assign(request, now, (room) => this.fresh(room, now))
  }

  /** A room's entry if it reported recently enough to trust for seating, else null. */
  private fresh(room: string, now: number): RegistryEntry | null {
    const e = this.entries.get(room)
    return e && now - e.at < ASSIGN_TTL_MS && e.at <= now ? e : null
  }

  /** Rooms with a report younger than the presence TTL, for launch analytics. */
  live(now: number): [string, RegistryEntry][] {
    return [...this.entries].filter(([, e]) => now - e.at < PRESENCE_TTL_MS && e.at <= now && e.players > 0)
  }

  has(room: string): boolean {
    return this.entries.has(room)
  }

  totals(now: number): Totals {
    if (!Number.isFinite(now)) return { rooms: 0, players: 0 }
    let rooms = 0
    let players = 0
    for (const [room, e] of this.entries) {
      if (!Number.isFinite(e.at) || now - e.at > STALE_MS) {
        this.setEntry(room, null)
        continue
      }
      if (e.players <= 0) continue // Only held places: nobody is playing there.
      rooms++
      players += e.players
    }
    return { rooms, players }
  }

  /** Presence expires independently; do not shorten the conservative release status TTL. */
  presence(now: number): PresenceSnapshot {
    this.totals(now) // Prune only after the longer status TTL.
    const groups = new Map<RecipeId | null, PresenceSnapshot['byRecipe'][number]>()
    for (const [room, e] of this.entries) {
      if (now - e.at >= PRESENCE_TTL_MS || e.at > now || e.players <= 0) continue
      // The lobby shows who can be joined. A room of another release cannot be, from the release
      // this deployment serves (#893). totals() still counts it: a deploy disconnects those players.
      if (isReleaseRoom(room)) continue
      const id = cleanRecipeId(e.recipeId)
      const g = groups.get(id) ?? { recipeId: id, rooms: 0, players: 0, active: 0, oldestReportAt: e.at }
      g.rooms++; g.players += e.players; g.active = (g.active ?? 0) + (e.active ?? e.players); g.oldestReportAt = Math.min(g.oldestReportAt, e.at)
      groups.set(id, g)
    }
    return { version: 1, generatedAt: now, ttlMs: PRESENCE_TTL_MS,
      byRecipe: [...groups.values()].sort((a, b) => (a.recipeId ?? '').localeCompare(b.recipeId ?? '')) }
  }

  private publicRow(recipeId: RecipeId, slot: number, now: number, capacity: number): PublicRoomRow | null {
    return this.publicRoomState(recipeId, slot, now, capacity)?.row ?? null
  }

  private freshPublicEntry(recipeId: RecipeId, slot: number, now: number) {
    const row = this.publicEntries.get(recipeId)?.get(slot)
    if (!row || row.entry.players === 0 || now < row.entry.at || now - row.entry.at >= PRESENCE_TTL_MS) return null
    return row
  }

  private publicRoomState(recipeId: RecipeId, slot: number, now: number, capacity: number) {
    const record = this.freshPublicEntry(recipeId, slot, now)
    if (!record) return null
    const { room, entry } = record
    const players = entry.players
    const held = now - entry.at < HELD_TTL_MS ? entry.held ?? 0 : 0
    const availableSeats = Math.max(0, capacity - players - held - (this.seats?.pending(room, now) ?? 0))
    return {
      row: { room, recipeId, slot, players, active: entry.active ?? players, held, capacity, joinable: availableSeats > 0,
        ...(entry.seed !== undefined && entry.nameSeed !== undefined
          ? { name: worldName(entry.nameSeed, entry.seed), seed: entry.seed, nameSeed: entry.nameSeed } : {}) },
      availableSeats,
    }
  }

  private rankedRoom(recipe: RecipeId, slot: number, now: number, capacity: number): RankedRoom | null {
    const state = this.publicRoomState(recipe, slot, now, capacity)
    return state ? { ...state.row, availableSeats: state.availableSeats } : null
  }

  private rankedPage(recipe: RecipeId, now: number, capacity: number, cursor: string | null): PublicRankedRoomPage | 'expired' | null {
    const match = cursor === null ? null : RANKING_CURSOR.exec(cursor)
    if (cursor !== null && (!match || match[1] !== recipe || Number(match[3]) >= MAX_PUBLIC_DIRECTORY_SLOT)) return null
    const snapshots = (this.rankings.get(recipe) ?? []).filter(snapshot => now >= snapshot.at && now - snapshot.at < RANKING_TTL_MS)
    this.rankings.set(recipe, snapshots)
    let snapshot = match ? snapshots.find(candidate => candidate.id === match[2]) : snapshots.at(-1)
    if (match && !snapshot) return 'expired'
    if (!snapshot || (!match && now - snapshot.at >= DIRECTORY_CACHE_MS)) {
      const rooms: RankedRoom[] = []
      for (const slot of this.publicEntries.get(recipe)?.keys() ?? []) {
        const room = this.rankedRoom(recipe, slot, now, capacity)
        if (room) rooms.push(room)
      }
      snapshot = { id: crypto.randomUUID(), at: now, rooms: rooms.sort(compareRankedRooms).map(({ slot, room }) => ({ slot, room })) }
      snapshots.push(snapshot)
      if (snapshots.length > 16) snapshots.splice(0, snapshots.length - 16)
    }

    // Pin order for this traversal. Refresh availability and omit retired slots when serving a page.
    const offset = match ? Number(match[3]) : 0
    if (match && offset >= snapshot.rooms.length) return null
    let nextCursor: string | null = null
    let total = 0
    const rows: RankedRoom[] = []
    for (const [index, { slot, room: exact }] of snapshot.rooms.entries()) {
      if (this.freshPublicEntry(recipe, slot, now)?.room !== exact) continue
      total++
      if (index < offset) continue
      if (rows.length < PUBLIC_ROOM_PAGE_SIZE) {
        const room = this.rankedRoom(recipe, slot, now, capacity)
        if (room) rows.push(room)
      } else nextCursor ??= `${recipe}:${snapshot.id}:${index}`
    }
    return {
      version: 1, generatedAt: now, ttlMs: RANKING_TTL_MS - (now - snapshot.at),
      total, rows, next: null, nextCursor,
    }
  }

  publicSummary(now: number, capacity: number): PublicRoomSummary {
    if (
      this.directory && this.directoryCapacity === capacity
      && now >= this.directory.generatedAt && now - this.directory.generatedAt < DIRECTORY_CACHE_MS
    ) return this.directory
    const byRecipe: PublicRoomSummary['byRecipe'] = []
    for (const [recipeId, rooms] of this.publicEntries) {
      let total = 0
      const sample: PublicRoomRow[] = []
      for (const slot of rooms.keys()) {
        const row = this.publicRow(recipeId, slot, now, capacity)
        if (!row) continue
        total++
        const index = sample.findIndex(existing => existing.slot > slot)
        if (index < 0) {
          if (sample.length < 3) sample.push(row)
        } else {
          sample.splice(index, 0, row)
          if (sample.length > 3) sample.pop()
        }
      }
      if (total) byRecipe.push({ recipeId, total, sample })
    }
    const returning = [...this.returning].flatMap(([recipeId, pair]) => pair.until > now ? [{ recipeId, ...pair }] : [])
    this.directoryCapacity = capacity
    return this.directory = { version: 1, generatedAt: now, ttlMs: PUBLIC_ROOM_TTL_MS, byRecipe,
      ...(returning.length ? { returning } : {}) }
  }

  publicDirectory(query: URLSearchParams, now: number, capacity: number): PublicRoomPage | PublicRoomSummary | PublicRoomAvailability | 'expired' | null {
    const recipe = cleanRecipeId(query.get('recipe'))
    if (query.get('order') === 'availability') {
      if (!recipe || query.get('recipe') !== recipe || query.has('after') || query.has('slot') || query.has('q') || query.has('cursor')) return null
      const addresses = query.getAll('room')
      if (addresses.length === 0 || addresses.length > PUBLIC_ROOM_PAGE_SIZE || new Set(addresses).size !== addresses.length) return null
      const rows: RankedRoom[] = []
      for (const address of addresses) {
        const slot = publicAvailabilitySlot(recipe, address)
        if (slot === null) return null
        const row = this.rankedRoom(recipe, slot, now, capacity)
        if (row && row.room === exactPublicRoom(address)) rows.push(row)
      }
      return { version: 1, kind: 'availability', recipeId: recipe, generatedAt: now,
        ttlMs: PUBLIC_ROOM_AVAILABILITY_TTL_MS, addresses, rows }
    }
    if (query.get('order') === 'recommended') {
      if (!recipe || query.has('after') || query.has('slot') || query.has('q')) return null
      return this.rankedPage(recipe, now, capacity, query.get('cursor'))
    }
    if (query.has('order') || query.has('cursor')) return null
    const afterValue = query.get('after')
    const after = afterValue === null || afterValue === '0' ? 0 : publicDirectorySlot(afterValue)
    const slot = publicDirectorySlot(query.get('slot'))
    const search = (query.get('q') ?? '').trim().toLowerCase()
    if ((query.has('recipe') && !recipe) || after === null || search.length > 64
        || (query.has('slot') && (slot === null || after > 0 || search))
        || (!recipe && (after > 0 || slot !== null || search))) return null
    return recipe ? this.publicPage(recipe, now, capacity, after, slot, search) : this.publicSummary(now, capacity)
  }

  private publicPage(recipe: RecipeId, now: number, capacity: number, after: number, slot: number | null, search: string): PublicRoomPage {
    let total = search ? 0 : this.publicSummary(now, capacity).byRecipe.find(row => row.recipeId === recipe)?.total ?? 0
    const rows: PublicRoomRow[] = []
    if (slot !== null) {
      const row = this.publicRow(recipe, slot, now, capacity)
      if (row) rows.push(row)
    } else if (this.publicEntries.has(recipe)) {
      for (let index = search ? 1 : after + 1; index <= MAX_PUBLIC_DIRECTORY_SLOT; index++) {
        const row = this.publicRow(recipe, index, now, capacity)
        if (!row) continue
        if (search) {
          const identity = index <= MAX_PUBLIC_ROOMS ? publicPlanetIdentity(recipe, index) : null
          const fallbackDaily = dailyPublicPlanetFor(recipe, now, index <= MAX_PUBLIC_ROOMS ? index : 1)
          const name = row.name ?? identity?.name ?? worldName(fallbackDaily.nameSeed, fallbackDaily.seed)
          if (!name.toLowerCase().includes(search) && !identity?.code.toLowerCase().includes(search)) continue
          total++
          if (index <= after || rows.length > PUBLIC_ROOM_PAGE_SIZE) continue
        }
        rows.push(row)
        if (!search && rows.length > PUBLIC_ROOM_PAGE_SIZE) break
      }
    }
    const hasMore = rows.length > PUBLIC_ROOM_PAGE_SIZE
    if (hasMore) rows.pop()
    return { version: 1, generatedAt: now, ttlMs: PUBLIC_ROOM_TTL_MS, total, rows, next: hasMore ? rows[rows.length - 1].slot : null }
  }

  entry(room: string): RegistryEntry | null {
    return this.entries.get(room) ?? null
  }

  publicWorldsInBiome(recipe: RecipeId, now: number): RegistryEntry[] {
    const worlds: RegistryEntry[] = []
    for (const { room, entry } of this.publicEntries.get(recipe)?.values() ?? []) {
      if (this.publicInUse(room, now)) worlds.push(entry)
    }
    return worlds
  }

  publicInUse(room: string, now: number): boolean {
    const entry = this.fresh(room, now)
    return !!entry && (entry.players > 0 || (entry.held ?? 0) > 0 && now - entry.at < HELD_TTL_MS)
  }

  /** For storage, so the counts survive the registry object being evicted. */
  save(): Record<string, RegistryEntry> {
    return Object.fromEntries(this.entries)
  }
}

/** A reported active count, kept only when it is a whole number from 0 to `players`. */
function activeOf(raw: unknown, players: number): { active?: number } {
  return Number.isInteger(raw) && (raw as number) >= 0 ? { active: Math.min(raw as number, players) } : {}
}

function cleanHeld(raw: unknown): number {
  return Number.isInteger(raw) && (raw as number) > 0 ? Math.min(raw as number, 1000) : 0
}

function worldSeeds(seed: unknown, nameSeed: unknown): { seed?: number; nameSeed?: number } {
  return typeof seed === 'number' && Number.isSafeInteger(seed) && typeof nameSeed === 'number' && Number.isSafeInteger(nameSeed)
    ? { seed, nameSeed } : {}
}

/**
 * Public room overflow ("lobby", then "lobby#2", "lobby#3" ... and per-planet public bases).
 * When a public room is full, the next new arrival is sent to the lowest numbered overflow room
 * with a free seat, so they meet real people instead of being refused. Off unless the Worker
 * asks (server/worker.ts, PUBLIC_OVERFLOW and the runtime flag); with it off every public arrival
 * goes to its base room.
 *
 * Overflow rooms live in their own namespace: their names contain "#", which no /ws?room=
 * value can produce (roomName keeps only a-z, 0-9, _ and -). So a room someone named "lobby-2"
 * stays theirs, and an overflow room is reached only through assignment. The Worker tells the
 * room object its name in PUBLIC_ROOM_HEADER, which it strips from every incoming request.
 */
export const PUBLIC_BASE = 'lobby'
/** The request header in which the Worker names an assigned overflow room to its object. */
export const PUBLIC_ROOM_HEADER = 'x-mira-public-room'
/**
 * Same release, same room (#836). The room server runs one release (server/worker.ts, ownVersion). A client that
 * names another one in /ws?rel= (a tab left open across a release, a pinned ?v= page, a store
 * app that carries an older build) is routed to a room object of its own, keyed by the room's
 * name and that release, so it meets players on its release and nobody else. "@" and "." cannot
 * occur in a room name (server/util.ts, roomName), so these never collide with a player's room or the registry.
 *
 * Clients on the current release keep the plain name: the room's stored world follows the
 * current release across deployments. A build from before this rule sends no release; it is on
 * some older release, so it is seated under UNNAMED_RELEASE with the others like it, never with
 * the current release. An off-release room starts empty and seeds its world from its first arrival, as any new room.
 * New arrivals are not offered public overflow there. Players already on a numbered or made planet
 * keep that same planet, under their own release (#1443): the room keeps its full name, so a tab
 * left open across a release is welcomed back to the address it asked for.
 *
 * The Worker tells the room object in RELEASE_HEADER ("<theirs> <current>"), which it strips
 * from every incoming request, and the object tells the client the current release.
 */
export const RELEASE_HEADER = 'x-mira-release'
/** The release a client is taken to be on when it names none. No real release has this number. */
export const UNNAMED_RELEASE = '0.0.0'
export function releaseRoomId(name: string, release: string): string { return `${name}@${release}` }
/** True for a key made by releaseRoomId. A room name never holds an @ (roomName, server/util.ts). */
export function isReleaseRoom(room: string): boolean { return room.includes('@') }
/** The room's own name, without the release releaseRoomId put after it. */
export function plainRoomName(room: string): string { return room.split('@', 1)[0] }
/** A seat handed out is held for its arrival this long, ms. */
export const RESERVE_MS = 10_000
/** Counts older than this are not trusted for seating, ms (rooms with traffic refresh every 30 s). */
export const ASSIGN_TTL_MS = PRESENCE_TTL_MS
/**
 * Held places in a report count as taken only this long after it, ms: a hold lasts
 * REJOIN_GRACE, and a room whose holds run out while it hibernates may not report again.
 */
export const HELD_TTL_MS = (REJOIN_GRACE + 5) * 1000
/** A client's "that room refused me" is believed for at most this long, ms. */
export const FULL_HINT_MS = 5_000
/** ... and only for a room reported within this many seats of the cap. */
export const FULL_HINT_SLACK = 4
/**
 * How long a public arrival is willing to wait for the registry, ms. Best effort, not a
 * deadline: a timer and the registry's answer race, and under load a timer can fire late, so
 * a valid seat that arrives first is used even after this long (a seat beats a bounce; the
 * log says "late"). If the timer wins, an arrival with overflow known to be on is closed with
 * CLOSE_BUSY and retries once, never sent to the base blind.
 */
export const ASSIGN_PATIENCE_MS = 1000
/** An isolate trusts the last flag the registry told it (on: busy on failure) this long, ms. */
export const FLAG_TRUST_MS = 60_000
/** An assignment slower than this is logged (assign_slow), ms. */
export const ASSIGN_SLOW_MS = 250
/**
 * After the registry says overflow is off, a Worker isolate sends public arrivals to the base
 * room without asking again for this long, ms.
 */
export const OFF_CACHE_MS = 15_000

export interface AssignRequest {
  /** The room this tab was assigned before (a reconnect, a reload): it goes back there. */
  prefer?: string | null
  /** A room that just refused this tab as full: skipped for a few seconds (FULL_HINT_MS). */
  full?: string | null
  /** Seats per room (the room's own cap). */
  cap: number
  /**
   * Optional soft fill target strictly below `cap` (for `?meet=` viral waves, #1274).
   * Seat assignment fills rooms up to `softCap` first, then falls back to `cap` only if
   * every public room has already reached `softCap`.
   */
  softCap?: number
  /** Family of public rooms, default PUBLIC_BASE. */
  base?: string
  /**
   * False while overflow is switched off: draining. No new arrival is assigned anywhere but
   * the base room, yet a returning player still goes back to an overflow room that exists,
   * so people already there keep their seats. Default true.
   */
  open?: boolean
}

/** The public room names of a base, in fill order. */
export function publicRooms(base = PUBLIC_BASE): string[] {
  return Array.from({ length: MAX_PUBLIC_ROOMS }, (_, i) => publicRoomId(base, i + 1))
}

/** True for a name assign could have handed out for `base`. */
export function isPublicRoom(name: unknown, base = PUBLIC_BASE): name is string {
  if (typeof name !== 'string') return false
  if (name === base) return true
  const slot = name.startsWith(`${base}#`) ? publicSlot(name.slice(base.length + 1)) : null
  return slot !== null && slot > 1
}

/** True for a canonical public base room ("lobby" or "public-<recipe>"). */
export function isPublicBase(name: unknown): name is string {
  if (typeof name !== 'string') return false
  if (name === PUBLIC_BASE) return true
  const recipe = name.slice(7)
  return name.startsWith('public-') && cleanRecipeId(recipe) === recipe
}

/** True for any public room or overflow room belonging to a canonical public base. */
export function isAnyPublicRoom(name: unknown): name is string {
  if (typeof name !== 'string') return false
  if (createdPublicRoom(name)) return true
  const hash = name.indexOf('#')
  const base = hash >= 0 ? name.slice(0, hash) : name
  return isPublicBase(base) && isPublicRoom(name, base)
}

class PublicSeats {
  /** A full block stays full until a report arrives or its first expiry. Keyed by base -> targetCap -> expiry[]. */
  private readonly fullBlocks = new Map<string, Map<number, number[]>>()
  private static readonly blockSize = 32
  /** Room to the times (ms) of its live reservations, oldest first. */
  private readonly reserved = new Map<string, number[]>()
  /** Rooms a client reported full, to when that stops being believed (ms). */
  private readonly refused = new Map<string, number>()

  /** A room reported: it overrides any hint, and a rise in occupancy uses up reservations. */
  reported(room: string, before: number, after: number): void {
    const [base, suffix] = room.split('#', 2)
    const slot = suffix === undefined ? 1 : publicSlot(suffix)
    const byCap = slot ? this.fullBlocks.get(base) : undefined
    if (slot && byCap) {
      const block = Math.floor((slot - 1) / PublicSeats.blockSize)
      for (const until of byCap.values()) until[block] = 0
    }
    this.refused.delete(room)
    const r = this.reserved.get(room)
    if (!r) return
    if (after > before) r.splice(0, after - before)
    if (!r.length) this.reserved.delete(room)
  }

  pending(room: string, now: number): number {
    const r = this.reserved.get(room)
    if (!r) return 0
    while (r.length && now - r[0] >= RESERVE_MS) r.shift()
    if (!r.length) this.reserved.delete(room)
    return r.length
  }

  assign(request: AssignRequest, now: number, entry: (room: string) => RegistryEntry | null): string | null {
    const base = request.base ?? PUBLIC_BASE
    const cap = request.cap
    if (!isPublicBase(base) || !Number.isFinite(cap) || cap <= 0 || !Number.isFinite(now)) return null
    const softCap = typeof request.softCap === 'number' && Number.isInteger(request.softCap) && request.softCap > 0 && request.softCap < cap
      ? request.softCap : null
    const reported = (room: string): number => {
      const e = entry(room)
      return e ? e.players + (now - e.at < HELD_TTL_MS ? e.held ?? 0 : 0) : 0
    }
    const occupied = (room: string): number => reported(room) + this.pending(room, now)
    const refused = (room: string): boolean => {
      const until = this.refused.get(room)
      if (until === undefined) return false
      if (now < until) return true
      this.refused.delete(room)
      return false
    }
    const take = (room: string): string => {
      if (occupied(room) < cap) {
        const r = this.reserved.get(room) ?? []
        r.push(now)
        this.reserved.set(room, r)
      }
      return room
    }
    const full = isPublicRoom(request.full, base) ? request.full : null
    // Coming back to a room that is still live (a fresh report of players, or of holds that can
    // still be held; counts survive a restart in storage): the room decides (its cap, the
    // player's secret). A room that has emptied, or holds only expired places, is not
    // recreated for one player: a fresh assignment instead. Same presence test as occupancy.
    const prefer = isPublicRoom(request.prefer, base) && request.prefer !== full && (request.prefer === base || reported(request.prefer) > 0) ? request.prefer : null
    if (request.open === false) return prefer ?? base
    // Check total occupied (reported + pending reservations) so a freshly bursting overflow room
    // whose first report is still in flight still accepts a full hint, while hostile hints on
    // empty/lightly loaded rooms remain ignored.
    if (full && occupied(full) >= cap - FULL_HINT_SLACK) this.refused.set(full, now + FULL_HINT_MS)
    if (prefer) return take(prefer)
    let byCap = this.fullBlocks.get(base)
    if (!byCap) this.fullBlocks.set(base, byCap = new Map())
    const findSeat = (targetCap: number): string | null => {
      let cached = byCap!.get(targetCap)
      if (!cached) byCap!.set(targetCap, cached = [])
      const blockSize = PublicSeats.blockSize
      for (let first = 1; first <= MAX_PUBLIC_ROOMS; first += blockSize) {
        const block = Math.floor((first - 1) / blockSize)
        if ((cached[block] ?? 0) > now) continue
        let until = Infinity
        const end = Math.min(first + blockSize, MAX_PUBLIC_ROOMS + 1)
        for (let slot = first; slot < end; slot++) {
          const room = publicRoomId(base, slot)
          if (!refused(room) && occupied(room) < targetCap) {
            if (room !== full) return take(room)
            until = now
            continue
          }
          const report = entry(room)
          const oldestReservation = this.reserved.get(room)?.[0]
          if (report) {
            until = Math.min(until, report.at + ASSIGN_TTL_MS)
            if (report.held && now - report.at < HELD_TTL_MS) until = Math.min(until, report.at + HELD_TTL_MS)
          }
          if (oldestReservation !== undefined) until = Math.min(until, oldestReservation + RESERVE_MS)
          until = Math.min(until, this.refused.get(room) ?? Infinity)
        }
        cached[block] = until
      }
      return null
    }
    return (softCap !== null ? findSeat(softCap) : null) ?? findSeat(cap)
  }
}
