import type { LobbyPopulationSnapshot } from '../shared/lobbyPopulation'

export const LOBBY_POPULATION_DAY_MS = 24 * 60 * 60_000

interface RoomLease {
  active: Set<string>
  expiresAt: number
}

/** In-memory aggregate for trusted room reports. Player keys must already be derived server-side. */
export class LobbyPopulation {
  private readonly rooms = new Map<string, RoomLease>()
  private readonly activeRoomsByPlayer = new Map<string, number>()
  private readonly seenUntil = new Map<string, number>()
  private now = -Infinity

  constructor(private readonly roomTtlMs: number) {}

  /** The room supplies its complete set of active humans, including an empty set on pause or exit. */
  report(room: string, activePlayerKeys: Iterable<string>, now: number): void {
    this.expire(now)
    this.removeRoom(room)
    const active = new Set(activePlayerKeys)
    if (active.size === 0) return

    this.rooms.set(room, { active, expiresAt: this.now + this.roomTtlMs })
    for (const key of active) {
      this.activeRoomsByPlayer.set(key, (this.activeRoomsByPlayer.get(key) ?? 0) + 1)
      this.seenUntil.delete(key)
      this.seenUntil.set(key, this.now + LOBBY_POPULATION_DAY_MS)
    }
  }

  snapshot(now: number): LobbyPopulationSnapshot {
    this.expire(now)
    return { online: this.activeRoomsByPlayer.size, today: this.seenUntil.size }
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
    for (const [key, expiresAt] of this.seenUntil) {
      if (expiresAt > this.now) break
      this.seenUntil.delete(key)
    }
  }
}
