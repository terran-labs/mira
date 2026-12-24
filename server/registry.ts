import { cleanRecipeId, type RecipeId } from '../shared/recipes'
import type { PresenceSnapshot } from '../shared/presence'
import { REJOIN_GRACE } from '../src/modes/params'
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
 * A report that changed only a room's active count is saved to storage at most once per this
 * long for the whole registry, ms: the counts in memory are current at once, and /status, the
 * reason the counts are stored, never reads `active`. With reports of active-only changes
 * bounded per room (server/presenceReporter.ts ACTIVE_REPORT_MS), pausing and resuming
 * anywhere costs the shared registry at most two storage writes a minute. Cost: after an
 * eviction, a planet's active count may be up to this old until its rooms report again.
 * Known limit, accepted: if a pause is acknowledged as 'later', the paused page then freezes
 * (sending nothing more) and the registry is evicted before this save, the reloaded counts
 * show that player as active until the room's silent socket closes (SILENT_MS, 3 min).
 */
export const ACTIVE_SAVE_MS = 30_000
/** What a report means for the stored counts: write now, write within ACTIVE_SAVE_MS, nothing. */
export type Durability = 'save' | 'later' | 'none'
export const PRESENCE_TTL_MS = 90_000
export interface RegistryEntry {
  players: number
  at: number
  recipeId?: RecipeId | null
  /** Of `players`, those not paused; absent from rooms that do not report it (read as all). */
  active?: number
  /** Places held for dropped players (game.rejoin): they occupy seats but are not playing. */
  held?: number
}

export interface Totals {
  /** Rooms with at least one connected player. */
  rooms: number
  /** Connected players in all of them. */
  players: number
}

export class RoomRegistry {
  /** Room name to its last reported count and when (ms). */
  private readonly entries = new Map<string, RegistryEntry>()

  constructor(saved?: Record<string, RegistryEntry>) {
    for (const [room, e] of Object.entries(saved ?? {})) {
      if (e && Number.isInteger(e.players) && e.players >= 0 && Number.isFinite(e.at) && e.players + cleanHeld(e.held) > 0) {
        this.entries.set(room, {
          players: e.players,
          at: e.at,
          recipeId: cleanRecipeId(e.recipeId),
          ...activeOf(e.active, e.players),
          ...(cleanHeld(e.held) ? { held: cleanHeld(e.held) } : {}),
        })
      }
    }
  }

  /**
   * A room says how many players are connected, how many of them are not paused (`active`,
   * optional: older rooms do not say, and then all count as active), and how many places it
   * holds for dropped players (`held`). Nobody either way forgets the room. A room held only for
   * absent players is kept for seat assignment (`assign`) but counts as nobody playing in totals
   * and presence.
   */
  report(room: string, players: number, now: number, recipeId?: unknown, active?: unknown, held?: unknown): Durability {
    if (typeof room !== 'string' || !room || room.length > 128) return 'none'
    const h = cleanHeld(held)
    if (!Number.isInteger(players) || players < 0 || players + h <= 0) {
      const deleted = this.entries.delete(room)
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
    }
    this.entries.set(room, next)
    this.seats?.reported(room, before ? before.players + (before.held ?? 0) : 0, next.players + h)
    // Only the active count moved: nothing /status or overflow seating depends on. See ACTIVE_SAVE_MS.
    const activeOnly = before !== undefined && before.players === next.players && (before.held ?? 0) === h &&
      before.recipeId === next.recipeId && before.active !== next.active && now - before.at < REFRESH_MS
    return activeOnly ? 'later' : 'save'
  }

  /** Seat assignment for public rooms (see PublicSeats); created on first use. */
  private seats: PublicSeats | null = null

  /** Pick the public room a new arrival should join: see PublicSeats.assign. */
  assign(request: AssignRequest, now: number): string {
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
    let rooms = 0
    let players = 0
    for (const [room, e] of this.entries) {
      if (now - e.at > STALE_MS) {
        this.entries.delete(room)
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
    for (const e of this.entries.values()) {
      if (now - e.at >= PRESENCE_TTL_MS || e.at > now || e.players <= 0) continue
      const id = cleanRecipeId(e.recipeId)
      const g = groups.get(id) ?? { recipeId: id, rooms: 0, players: 0, active: 0, oldestReportAt: e.at }
      g.rooms++; g.players += e.players; g.active = (g.active ?? 0) + (e.active ?? e.players); g.oldestReportAt = Math.min(g.oldestReportAt, e.at)
      groups.set(id, g)
    }
    return { version: 1, generatedAt: now, ttlMs: PRESENCE_TTL_MS,
      byRecipe: [...groups.values()].sort((a, b) => (a.recipeId ?? '').localeCompare(b.recipeId ?? '')) }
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
/** Public rooms per base: base plus base#2 ... base#64, about 1,000 players. */
export const MAX_PUBLIC_ROOMS = 64
/** The request header in which the Worker names an assigned overflow room to its object. */
export const PUBLIC_ROOM_HEADER = 'x-mira-public-room'
/**
 * Same release, same room (#836). The room server runs one release (server/worker.ts, ownVersion). A client that
 * names another one in /ws?rel= (a tab left open across a release, a pinned ?v= page, a store
 * app that carries an older build) is routed to a room object of its own, keyed by the room's
 * name and that release, so it meets players on its release and nobody else. "@" and "." cannot
 * occur in a room name (server/util.ts, roomName), so these never collide with a player's room or the registry.
 *
 * Clients on the current release, and builds from before this rule that send no release, keep
 * the plain name: the room's stored world follows the current release across deployments. An
 * off-release room starts empty and seeds its world from its first arrival, as any new room.
 * Public overflow is not offered there; the release's base room is its only public room.
 *
 * The Worker tells the room object in RELEASE_HEADER ("<theirs> <current>"), which it strips
 * from every incoming request, and the object tells the client the current release.
 */
export const RELEASE_HEADER = 'x-mira-release'
export function releaseRoomId(name: string, release: string): string { return `${name}@${release}` }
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
  return Array.from({ length: MAX_PUBLIC_ROOMS }, (_, i) => (i === 0 ? base : `${base}#${i + 1}`))
}

/** True for a name assign could have handed out for `base`. */
export function isPublicRoom(name: unknown, base = PUBLIC_BASE): name is string {
  if (typeof name !== 'string') return false
  if (name === base) return true
  const m = name.startsWith(`${base}#`) ? /^([2-9]|[1-9][0-9])$/.exec(name.slice(base.length + 1)) : null
  return !!m && Number(m[1]) <= MAX_PUBLIC_ROOMS
}

/** True for a canonical public base room ("lobby" or "public-<recipe>"). */
export function isPublicBase(name: unknown): name is string {
  return typeof name === 'string' && (name === PUBLIC_BASE || (name.startsWith('public-') && cleanRecipeId(name.slice('public-'.length)) !== null))
}

/** True for any public room or overflow room belonging to a canonical public base. */
export function isAnyPublicRoom(name: unknown): name is string {
  if (typeof name !== 'string') return false
  const hash = name.indexOf('#')
  const base = hash >= 0 ? name.slice(0, hash) : name
  return isPublicBase(base) && isPublicRoom(name, base)
}

class PublicSeats {
  /** Room to the times (ms) of its live reservations, oldest first. */
  private readonly reserved = new Map<string, number[]>()
  /** Rooms a client reported full, to when that stops being believed (ms). */
  private readonly refused = new Map<string, number>()

  /** A room reported: it overrides any hint, and a rise in occupancy uses up reservations. */
  reported(room: string, before: number, after: number): void {
    this.refused.delete(room)
    const r = this.reserved.get(room)
    if (!r) return
    if (after === 0) { this.reserved.delete(room); return }
    if (after > before) r.splice(0, after - before)
    if (!r.length) this.reserved.delete(room)
  }

  assign(request: AssignRequest, now: number, entry: (room: string) => RegistryEntry | null): string {
    const base = request.base ?? PUBLIC_BASE
    const cap = request.cap
    const live = (room: string): number => {
      const r = this.reserved.get(room)
      if (!r) return 0
      while (r.length && now - r[0] >= RESERVE_MS) r.shift()
      if (!r.length) this.reserved.delete(room)
      return r.length
    }
    const reported = (room: string): number => {
      const e = entry(room)
      return e ? e.players + (now - e.at < HELD_TTL_MS ? e.held ?? 0 : 0) : 0
    }
    const occupied = (room: string): number => reported(room) + live(room)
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
    if (full && reported(full) >= cap - FULL_HINT_SLACK) this.refused.set(full, now + FULL_HINT_MS)
    if (prefer) return take(prefer)
    for (const room of publicRooms(base)) {
      if (room !== full && !refused(room) && occupied(room) < cap) return take(room)
    }
    // Every public room is full: today's behaviour, the room refuses and the client copes.
    return base
  }
}
