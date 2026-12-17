import type { LobbyPopulationSnapshot } from '../shared/lobbyPopulation'

export const LOBBY_POPULATION_DAY_MS = 24 * 60 * 60_000

interface RoomLease {
  active: Set<string>
  expiresAt: number
}

interface SavedPopulation {
  /** `unkeyed`: the room's players' browser keys are not known to have been saved (#759). */
  rooms: { room: string; expiresAt: number; unkeyed?: boolean }[]
  seen: { key: string; expiresAt: number }[]
}

/** In-memory aggregate for trusted room reports. Player keys must already be derived server-side. */
export class LobbyPopulation {
  private readonly rooms = new Map<string, RoomLease>()
  private readonly awaitingReports = new Map<string, number>()
  /** Awaited rooms whose players' browser keys are unknown (a legacy report): the day is unknown too. */
  private readonly keysUnknown = new Set<string>()
  private readonly activeRoomsByPlayer = new Map<string, number>()
  private readonly seenUntil = new Map<string, number>()
  private now = -Infinity

  constructor(private readonly roomTtlMs: number, saved?: SavedPopulation) {
    // A full runtime restart can disconnect rooms. A persisted lease alone proves only
    // that the room used to be active, so wait for a fresh report or the lease deadline.
    for (const row of saved?.rooms ?? []) {
      this.awaitingReports.set(row.room, row.expiresAt)
      if (row.unkeyed) this.keysUnknown.add(row.room)
    }
    for (const row of saved?.seen ?? []) this.seenUntil.set(row.key, row.expiresAt)
  }

  /** The room supplies its complete set of active humans, including an empty set on pause or exit. */
  report(room: string, activePlayerKeys: Iterable<string>, now: number): void {
    this.expire(now)
    this.awaitingReports.delete(room)
    this.keysUnknown.delete(room)
    this.removeRoom(room)
    const active = new Set(activePlayerKeys)
    if (active.size === 0) return

    this.addRoom(room, active, this.now + this.roomTtlMs)
    for (const key of active) {
      this.seenUntil.delete(key)
      this.seenUntil.set(key, this.now + LOBBY_POPULATION_DAY_MS)
    }
  }

  snapshot(now: number): LobbyPopulationSnapshot {
    this.expire(now)
    return { online: this.activeRoomsByPlayer.size, today: this.seenUntil.size }
  }

  /** Every browser still inside its day, with its expiry: what a shared count can take over (#759). */
  seenEntries(now: number): [string, number][] {
    this.expire(now)
    return [...this.seenUntil]
  }

  ready(now: number): boolean {
    this.expire(now)
    return this.awaitingReports.size === 0
  }

  /**
   * Only what can be stated exactly (#759). The live count once every room this registry
   * remembers has reported again or its lease has run out: after a wake, the saved leases wait
   * for fresh reports. The day's count unless a live room's players' keys are unknown: the day's
   * set is saved as each report arrives, so a wake alone does not lose any of it.
   */
  known(now: number): { online?: number; today?: number } {
    this.expire(now)
    return {
      ...(this.awaitingReports.size === 0 ? { online: this.activeRoomsByPlayer.size } : {}),
      ...(this.keysUnknown.size === 0 ? { today: this.seenUntil.size } : {}),
    }
  }

  awaitReport(room: string, now: number): void {
    this.expire(now)
    this.removeRoom(room)
    this.awaitingReports.delete(room)
    this.awaitingReports.set(room, this.now + this.roomTtlMs)
    this.keysUnknown.add(room)
  }

  private addRoom(room: string, active: Set<string>, expiresAt: number): void {
    this.rooms.set(room, { active, expiresAt })
    for (const key of active) this.activeRoomsByPlayer.set(key, (this.activeRoomsByPlayer.get(key) ?? 0) + 1)
  }

  private removeRoom(room: string): void {
    const previous = this.rooms.get(room)
    if (!previous) return
    this.rooms.delete(room)
    for (const key of previous.active) {
      const remaining = (this.activeRoomsByPlayer.get(key) ?? 1) - 1
      if (remaining === 0) this.activeRoomsByPlayer.delete(key)
      else this.activeRoomsByPlayer.set(key, remaining)
    }
  }

  private expire(now: number): void {
    this.now = Math.max(this.now, now)
    // Fixed lifetimes and delete-before-set keep deadlines in insertion order.
    for (const [room, lease] of this.rooms) {
      if (lease.expiresAt > this.now) break
      this.removeRoom(room)
    }
    for (const [room, expiresAt] of this.awaitingReports) {
      if (expiresAt > this.now) break
      this.awaitingReports.delete(room)
      this.keysUnknown.delete(room)
    }
    for (const [key, expiresAt] of this.seenUntil) {
      if (expiresAt > this.now) break
      this.seenUntil.delete(key)
    }
  }
}

/** Only the SQLite-backed registry uses these tables. Keys in both tables are derived digests. */
export interface PopulationSql {
  exec<T extends Record<string, string | number>>(query: string, ...bindings: (string | number)[]): Iterable<T>
}

/** Stored room-lease prefix for a lease whose browser keys were saved with it (#759). Internal. */
const KEYED = 'keyed:'

export class LobbyPopulationStore {
  constructor(private readonly sql: PopulationSql, private readonly roomTtlMs: number) {}

  exists(): boolean {
    return !this.sql.exec("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'lobby_population_seen'")[Symbol.iterator]().next().done
  }

  create(): void {
    this.sql.exec(`CREATE TABLE IF NOT EXISTS lobby_population_rooms (
      room TEXT PRIMARY KEY, expires_at INTEGER NOT NULL
    )`)
    this.sql.exec(`CREATE TABLE IF NOT EXISTS lobby_population_seen (
      player_key TEXT PRIMARY KEY, expires_at INTEGER NOT NULL
    )`)
    this.sql.exec('CREATE INDEX IF NOT EXISTS lobby_population_rooms_expiry ON lobby_population_rooms (expires_at)')
    this.sql.exec('CREATE INDEX IF NOT EXISTS lobby_population_seen_expiry ON lobby_population_seen (expires_at)')
  }

  load(now: number): LobbyPopulation {
    // A lease saved with its browser keys is stored as `keyed:<room>` (#759). Any other row, a
    // legacy report's or one saved before this marking existed, may lack its players' keys, so the
    // day's count stays unknown until that room reports again or the lease runs out. A room found in
    // both forms is taken as unknown, with the later expiry.
    const byRoom = new Map<string, { room: string; expiresAt: number; unkeyed: boolean }>()
    for (const row of this.sql.exec<{ room: string; expiresAt: number }>(
      'SELECT room, expires_at AS expiresAt FROM lobby_population_rooms WHERE expires_at > ? ORDER BY expires_at', now,
    )) {
      const keyed = row.room.startsWith(KEYED)
      const room = keyed ? row.room.slice(KEYED.length) : row.room
      const known = byRoom.get(room)
      byRoom.set(room, { room, expiresAt: Math.max(row.expiresAt, known?.expiresAt ?? -Infinity), unkeyed: !keyed || Boolean(known?.unkeyed) })
    }
    // Deadlines in order, as LobbyPopulation expects.
    const rooms = [...byRoom.values()].sort((a, b) => a.expiresAt - b.expiresAt)
    const seen = [...this.sql.exec<{ key: string; expiresAt: number }>(
      'SELECT player_key AS key, expires_at AS expiresAt FROM lobby_population_seen WHERE expires_at > ? ORDER BY expires_at', now,
    )]
    return new LobbyPopulation(this.roomTtlMs, { rooms, seen })
  }

  /** Call in a synchronous storage transaction so the room lease and day history commit together. */
  report(room: string, active: readonly string[] | null, now: number): void {
    // Both forms of the room's lease go on an empty report; a keyed report replaces an unmarked
    // lease and a keyless one replaces a keyed lease, so a room has one form at a time.
    if (active?.length === 0) {
      this.sql.exec('DELETE FROM lobby_population_rooms WHERE room IN (?, ?)', room, KEYED + room)
      return
    }
    this.sql.exec('DELETE FROM lobby_population_rooms WHERE room = ?', active ? room : KEYED + room)
    this.sql.exec(`INSERT INTO lobby_population_rooms (room, expires_at) VALUES (?, ?)
      ON CONFLICT(room) DO UPDATE SET expires_at = excluded.expires_at`, active ? KEYED + room : room, now + this.roomTtlMs)
    if (!active) return
    this.sql.exec(`INSERT INTO lobby_population_seen (player_key, expires_at)
      SELECT value, ? FROM json_each(?) WHERE true
      ON CONFLICT(player_key) DO UPDATE SET expires_at = MAX(expires_at, excluded.expires_at)`, now + LOBBY_POPULATION_DAY_MS, JSON.stringify(active))
  }

  nextExpiry(): number | null {
    const [room] = this.sql.exec<{ at: number }>('SELECT expires_at AS at FROM lobby_population_rooms ORDER BY expires_at LIMIT 1')
    const [seen] = this.sql.exec<{ at: number }>('SELECT expires_at AS at FROM lobby_population_seen ORDER BY expires_at LIMIT 1')
    const at = Math.min(room?.at ?? Infinity, seen?.at ?? Infinity)
    return Number.isFinite(at) ? at : null
  }

  expireBatch(now: number): void {
    this.sql.exec(`DELETE FROM lobby_population_rooms WHERE room IN (
      SELECT room FROM lobby_population_rooms WHERE expires_at <= ? ORDER BY expires_at LIMIT 512
    )`, now)
    this.sql.exec(`DELETE FROM lobby_population_seen WHERE player_key IN (
      SELECT player_key FROM lobby_population_seen WHERE expires_at <= ? ORDER BY expires_at LIMIT 512
    )`, now)
  }
}
