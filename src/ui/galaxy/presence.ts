import { formatInt } from '../formatNumber'
import type { PresenceSnapshot } from '../../../shared/presence'
import { readLobbyPopulation, type LobbyPopulationSnapshot } from '../../../shared/lobbyPopulation'
import { lobbyTwinsEnabled } from '../../core/twinPreview'
export type { PresenceSnapshot } from '../../../shared/presence'

/**
 * Public recipe totals only. Room identities and joining stay outside the lobby feed.
 * `active`: players not paused, what the lobby shows; from an older server, all players.
 */
export interface Population { rooms: number; players: number; active: number }
export type Populations = ReadonlyMap<string, Population | null>
export const PRESENCE_TTL = 90_000
export const PRESENCE_POLL = 30_000

export function readPresence(value: unknown): PresenceSnapshot | null {
  if (!value || typeof value !== 'object') return null
  const v = value as PresenceSnapshot
  if (v.version !== 1 || v.ttlMs !== PRESENCE_TTL || !Number.isSafeInteger(v.generatedAt) || v.generatedAt < 0 || !Array.isArray(v.byRecipe)) return null
  const seen = new Set<string | null>()
  for (let i = 0; i < v.byRecipe.length; i++) {
    const row = v.byRecipe[i]
    if (!row || (row.recipeId !== null && typeof row.recipeId !== 'string') || seen.has(row.recipeId)) return null
    if (!Number.isSafeInteger(row.rooms) || row.rooms < 0 ||
      !Number.isSafeInteger(row.players) || row.players < 0 ||
      !Number.isSafeInteger(row.oldestReportAt) || row.oldestReportAt < 0 ||
      row.oldestReportAt > v.generatedAt) return null
    if (row.active !== undefined && !(Number.isSafeInteger(row.active) && row.active >= 0 && row.active <= row.players)) return null
    seen.add(row.recipeId)
  }
  const population = readLobbyPopulation(v.population)
  return { ...v, population: population ?? undefined }
}

export function lobbyPopulation(snapshot: PresenceSnapshot | null, now = Date.now()): LobbyPopulationSnapshot | null {
  return snapshot && snapshot.generatedAt <= now + 5000 && now - snapshot.generatedAt < PRESENCE_TTL
    ? snapshot.population ?? null
    : null
}

/** Report age, never receipt age. Missing rows in a fresh response mean zero. */
export function populations(snapshot: PresenceSnapshot | null, recipes: readonly string[], now = Date.now()): Populations {
  const out = new Map<string, Population | null>()
  const valid = snapshot !== null && snapshot.generatedAt <= now + 5000 && now - snapshot.generatedAt < PRESENCE_TTL
  if (!valid) {
    for (let i = 0; i < recipes.length; i++) out.set(recipes[i], null)
    return out
  }
  const byId = new Map<string | null, PresenceSnapshot['byRecipe'][number]>()
  const rows = snapshot.byRecipe
  for (let i = 0; i < rows.length; i++) byId.set(rows[i].recipeId, rows[i])
  for (let i = 0; i < recipes.length; i++) {
    const id = recipes[i]
    const row = byId.get(id)
    if (!row) out.set(id, { rooms: 0, players: 0, active: 0 })
    else out.set(id, now - row.oldestReportAt < PRESENCE_TTL ? { rooms: row.rooms, players: row.players, active: row.active ?? row.players } : null)
  }
  return out
}

/**
 * A planet's count in the lobby: "1 active player", "N active players". Active means
 * connected and not paused (the pause screen or a hidden page). The one wording for every
 * count of people shown beside a planet; zero is for the caller (the caption shows nothing).
 */
export function activePlayersLabel(active: number): string {
  return active === 1 ? '1 active player' : `${formatInt(active)} active players`
}

/**
 * The planet's tooltip and spoken label: its active players. No room count: rooms are
 * counted with paused players in them, so "1 active player across 2 rooms" misleads, and
 * with per-planet public rooms and private universes a room means little to a player.
 */
export function populationLabel(value: Population | null): string {
  if (!value) return 'Population unknown'
  return value.active === 0 ? 'No active players' : activePlayersLabel(value.active)
}

/** The caller supplies actual lobby/tab visibility. No background polling or overlapping fetches. */
export class PresenceFeed {
  private active = false
  private generation = 0
  private request: AbortController | null = null
  private pollTimer?: ReturnType<typeof setTimeout>
  private expiryTimer?: ReturnType<typeof setTimeout>
  private timeout?: ReturnType<typeof setTimeout>
  private snapshot: PresenceSnapshot | null = null
  constructor(private readonly recipes: readonly string[], private readonly changed: (values: Populations, total: LobbyPopulationSnapshot | null) => void, private readonly fetcher: typeof fetch = globalThis.fetch.bind(globalThis)) {}

  setActive(active: boolean): void {
    if (active === this.active) return
    this.active = active; this.generation++
    clearTimeout(this.pollTimer); clearTimeout(this.expiryTimer)
    // A request in flight is left to finish and its answer dropped (the generation has moved
    // on): aborting it was logged by the browser as a failed request every time a player
    // entered a world mid-poll. It is one small answer, bounded by the 10 s timeout. Coming
    // back before it lands, the next poll waits for it, so there is never a second in flight.
    this.snapshot = null
    if (active) { this.publish(); void this.poll() }
  }

  private publish(): void {
    if (!this.active) return
    clearTimeout(this.expiryTimer)
    const now = Date.now()
    this.changed(populations(this.snapshot, this.recipes, now), lobbyPopulation(this.snapshot, now))
    if (!this.snapshot || this.snapshot.generatedAt > now + 5000) return
    let earliest = Infinity
    const genDeadline = this.snapshot.generatedAt + PRESENCE_TTL
    if (genDeadline > now && genDeadline < earliest) earliest = genDeadline
    const rows = this.snapshot.byRecipe
    for (let i = 0; i < rows.length; i++) {
      const deadline = rows[i].oldestReportAt + PRESENCE_TTL
      if (deadline > now && deadline < earliest) earliest = deadline
    }
    if (earliest < Infinity) this.expiryTimer = setTimeout(() => this.publish(), earliest - now)
  }

  private async poll(): Promise<void> {
    if (!this.active || this.request) return
    const generation = this.generation, request = this.request = new AbortController()
    this.timeout = setTimeout(() => request.abort(), 10_000)
    try {
      const options: RequestInit = { signal: request.signal, cache: 'no-store', credentials: 'same-origin' }
      // The first poll can run before Shell removes the private invite from the lobby address.
      if (lobbyTwinsEnabled()) options.referrerPolicy = 'no-referrer'
      const response = await this.fetcher('/presence', options)
      if (!response.ok) throw new Error('Presence unavailable')
      const snapshot = readPresence(await response.json())
      if (generation !== this.generation) return
      this.snapshot = snapshot
    } catch {
      if (generation !== this.generation) return
      this.snapshot = null
    } finally {
      if (this.request === request) { clearTimeout(this.timeout); this.request = null }
      if (generation === this.generation) {
        this.publish()
        if (this.active) this.pollTimer = setTimeout(() => { void this.poll() }, PRESENCE_POLL)
      } else if (this.active) void this.poll()   // shown again while an old answer was in flight
    }
  }
  /** Stops for good: here an in-flight request is aborted, as the feed is going away. */
  dispose(): void { this.setActive(false); this.request?.abort(); this.request = null; clearTimeout(this.timeout) }
}
