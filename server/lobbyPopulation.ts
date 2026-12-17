import type { LobbyPopulationSnapshot } from '../shared/lobbyPopulation'

export const LOBBY_POPULATION_DAY_MS = 24 * 60 * 60_000

interface RoomLease {
  active: Set<string>
  expiresAt: number
}

interface SavedPopulation {
  rooms: { room: string; expiresAt: number }[]
  seen: { key: string; expiresAt: number }[]
}

/** In-memory aggregate for trusted room reports. Player keys must already be derived server-side. */
export class LobbyPopulation {
  private readonly rooms = new Map<string, RoomLease>()
  private readonly awaitingReports = new Map<string, number>()
  private readonly activeRoomsByPlayer = new Map<string, number>()
  private readonly seenUntil = new Map<string, number>()
  private now = -Infinity

  constructor(private readonly roomTtlMs: number, saved?: SavedPopulation) {
    // A full runtime restart can disconnect rooms. A persisted lease alone proves only
    // that the room used to be active, so wait for a fresh report or the lease deadline.
    for (const row of saved?.rooms ?? []) this.awaitingReports.set(row.room, row.expiresAt)
    for (const row of saved?.seen ?? []) this.seenUntil.set(row.key, row.expiresAt)
  }

  /** The room supplies its complete set of active humans, including an empty set on pause or exit. */
  report(room: string, activePlayerKeys: Iterable<string>, now: number): void {
    this.expire(now)
    this.awaitingReports.delete(room)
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

  awaitReport(room: string, now: number): void {
    this.expire(now)
    this.removeRoom(room)
    this.awaitingReports.delete(room)
    this.awaitingReports.set(room, this.now + this.roomTtlMs)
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
    const rooms = [...this.sql.exec<{ room: string; expiresAt: number }>(
      'SELECT room, expires_at AS expiresAt FROM lobby_population_rooms WHERE expires_at > ? ORDER BY expires_at', now,
    )]
    const seen = [...this.sql.exec<{ key: string; expiresAt: number }>(
      'SELECT player_key AS key, expires_at AS expiresAt FROM lobby_population_seen WHERE expires_at > ? ORDER BY expires_at', now,
    )]
    return new LobbyPopulation(this.roomTtlMs, { rooms, seen })
  }

  /** Call in a synchronous storage transaction so the room lease and day history commit together. */
  report(room: string, active: readonly string[] | null, now: number): void {
    if (active?.length === 0) {
      this.sql.exec('DELETE FROM lobby_population_rooms WHERE room = ?', room)
      return
    }
    this.sql.exec(`INSERT INTO lobby_population_rooms (room, expires_at) VALUES (?, ?)
      ON CONFLICT(room) DO UPDATE SET expires_at = excluded.expires_at`, room, now + this.roomTtlMs)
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
