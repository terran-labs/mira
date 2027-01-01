/**
 * Players today across Mira's public hosts (#759). The owner, 16 December 2026: "Players today
 * should count all players in all environments, not just distinctive to beta or prod. It should of
 * course be unique players though." The counting decision on #759: count active human play on the
 * public hosts, deduplicate the same browser across beta and production through a first-party
 * identifier, and accept separate counts on unrelated domains.
 *
 * - Identity: an opaque random id in an HttpOnly cookie (`mira_pt`), used for this count only. On
 *   the cookie domain (mira.cc by default) it is scoped to the domain, so mira.cc and beta.mira.cc
 *   share it; any other host gets a host-only cookie and counts on its own.
 * - Trust: only the Worker reads the cookie. It hands a room the id's one-way digest in a header it
 *   sets itself (PLAYERS_TODAY_HEADER), discarding any copy a client sends. Rooms, registries and the
 *   counter hold digests and expiries only: no names, addresses, rooms or raw ids.
 * - Count: a rolling 24 hours from each digest's latest active report. The counter (PlayersTodayDO)
 *   accepts digests with their expiries and answers the total; nothing can list or export what it
 *   holds. A report carries each digest's own expiry (at most a day ahead), so a registry that joins
 *   late can send what it already counted without extending any visit.
 */
import { sha256Hex } from './log'
import type { PopulationSql } from './lobbyPopulation'

export const PLAYERS_TODAY_COOKIE = 'mira_pt'
/** Worker-set header carrying a socket's digest into its room; a client's copy is always stripped. */
export const PLAYERS_TODAY_HEADER = 'x-mira-players-today'
/** The domain whose hosts share one id, when the Worker's PLAYERS_COOKIE_DOMAIN is unset. */
export const DEFAULT_PLAYERS_COOKIE_DOMAIN = 'mira.cc'
export const PLAYERS_TODAY_DAY_MS = 24 * 60 * 60_000
/**
 * The id is needed only while its browser could still be inside the rolling day, so the cookie lasts
 * the day and an hour, and is set afresh on every page load and every room connection. A browser
 * away for longer comes back as a new id, as it would be a new player in the count anyway.
 */
export const COOKIE_MAX_AGE_S = 25 * 60 * 60
const ID = /^[0-9a-f]{32}$/
const DIGEST = /^[0-9a-f]{64}$/
/** The most digests one report may carry: far above any registry's live humans in a minute. */
export const MAX_REPORT_KEYS = 4096

/** The player id in a Cookie header, if it holds a well-formed one. */
export function readPlayerId(cookieHeader: string | null | undefined): string | null {
  if (!cookieHeader) return null
  for (const part of cookieHeader.split(';')) {
    const eq = part.indexOf('=')
    if (eq < 0 || part.slice(0, eq).trim() !== PLAYERS_TODAY_COOKIE) continue
    const value = part.slice(eq + 1).trim()
    return ID.test(value) ? value : null
  }
  return null
}

export function newPlayerId(): string {
  const bytes = new Uint8Array(16)
  crypto.getRandomValues(bytes)
  return [...bytes].map(b => b.toString(16).padStart(2, '0')).join('')
}

/** The Set-Cookie value for `id` served on `url`: domain-wide on the cookie domain, else host-only. */
export function playerCookie(id: string, url: URL, cookieDomain = DEFAULT_PLAYERS_COOKIE_DOMAIN): string {
  const host = url.hostname.toLowerCase().replace(/\.$/, '')
  const domain = cookieDomain.toLowerCase().replace(/^\./, '')
  const shared = domain !== '' && (host === domain || host.endsWith('.' + domain))
  return [
    `${PLAYERS_TODAY_COOKIE}=${id}`, 'Path=/', `Max-Age=${COOKIE_MAX_AGE_S}`, 'HttpOnly', 'SameSite=Lax',
    ...(shared ? [`Domain=${domain}`] : []), ...(url.protocol === 'https:' ? ['Secure'] : []),
  ].join('; ')
}

/** The one-way digest a room and the counter know a browser by. */
export function playersTodayDigest(id: string): string {
  return sha256Hex(`players-today:${id}`)
}

/** A digest as a room may accept it from the Worker's header. */
export function readPlayersTodayDigest(value: string | null | undefined): string | null {
  return value && DIGEST.test(value) ? value : null
}

/** Digests and their expiries in a Durable Object's SQLite storage. */
export class PlayersTodayStore {
  constructor(private readonly sql: PopulationSql) {
    this.sql.exec(`CREATE TABLE IF NOT EXISTS players_today (
      player_key TEXT PRIMARY KEY, expires_at INTEGER NOT NULL
    )`)
    this.sql.exec('CREATE INDEX IF NOT EXISTS players_today_expiry ON players_today (expires_at)')
  }

  /**
   * Record each digest until its own expiry, clamped to a day from `now`; an expiry already past is
   * ignored. A digest keeps the later of what it had and what is reported, so the same browser
   * reported from two hosts is one row.
   */
  report(entries: readonly (readonly [string, number])[], now: number): void {
    const rows = entries.filter(([, at]) => at > now).map(([key, at]) => [key, Math.min(at, now + PLAYERS_TODAY_DAY_MS)])
    if (!rows.length) return
    this.sql.exec(`INSERT INTO players_today (player_key, expires_at)
      SELECT json_extract(value, '$[0]'), json_extract(value, '$[1]') FROM json_each(?) WHERE true
      ON CONFLICT(player_key) DO UPDATE SET expires_at = MAX(expires_at, excluded.expires_at)`, JSON.stringify(rows))
  }

  count(now: number): number {
    const [row] = this.sql.exec<{ n: number }>('SELECT COUNT(*) AS n FROM players_today WHERE expires_at > ?', now)
    return row?.n ?? 0
  }

  /** The earliest stored expiry, or null when nothing is stored. */
  nextExpiry(): number | null {
    const [next] = this.sql.exec<{ at: number }>('SELECT expires_at AS at FROM players_today ORDER BY expires_at LIMIT 1')
    return next?.at ?? null
  }

  /** Drop expired digests, a batch at a time; the next expiry, or null when none remain. */
  expire(now: number): number | null {
    this.sql.exec(`DELETE FROM players_today WHERE player_key IN (
      SELECT player_key FROM players_today WHERE expires_at <= ? ORDER BY expires_at LIMIT 512
    )`, now)
    return this.nextExpiry()
  }
}

/** A report's `[digest, expiresAt]` entries, or null when the report is malformed. */
export function readReportEntries(value: unknown): [string, number][] | null {
  const entries = (value as { entries?: unknown } | null)?.entries
  if (!Array.isArray(entries) || entries.length > MAX_REPORT_KEYS) return null
  for (const e of entries) {
    if (!Array.isArray(e) || e.length !== 2 || typeof e[0] !== 'string' || !DIGEST.test(e[0]) || !Number.isSafeInteger(e[1])) return null
  }
  return entries as [string, number][]
}

interface CounterState {
  storage: { sql?: PopulationSql; setAlarm(at: number): Promise<void>; getAlarm?(): Promise<number | null> }
}

/**
 * The shared counter. Its whole interface: POST /report with `{ entries: [digest, expiresAt][] }`
 * records them and answers `{ today }`; GET /count answers `{ today }`. It has no public route: only registries reach
 * it, through a Durable Object binding.
 */
export class PlayersTodayDO {
  private store: PlayersTodayStore | null = null
  constructor(private readonly state: CounterState) {}

  private open(): PlayersTodayStore {
    const sql = this.state.storage.sql
    if (!sql) throw new Error('players today needs SQLite storage')
    return this.store ??= new PlayersTodayStore(sql)
  }

  async fetch(req: Request): Promise<Response> {
    const url = new URL(req.url)
    const now = Date.now()
    const store = this.open()
    if (req.method === 'POST' && url.pathname === '/report') {
      let body: unknown = null
      try { body = await req.json() } catch { /* malformed */ }
      const entries = readReportEntries(body)
      if (!entries) return new Response('bad report', { status: 400 })
      store.report(entries, now)
      // Clean up at the earliest stored expiry: a visit handed over with minutes left is deleted
      // then, not kept until a day after it arrived.
      const next = store.nextExpiry()
      if (next !== null) await this.schedule(next)
      return Response.json({ today: store.count(now) })
    }
    if (req.method === 'GET' && url.pathname === '/count') return Response.json({ today: store.count(now) })
    return new Response('not found', { status: 404 })
  }

  async alarm(): Promise<void> {
    const next = this.open().expire(Date.now())
    if (next !== null) await this.state.storage.setAlarm(Math.max(Date.now() + 1000, next))
  }

  private async schedule(at: number): Promise<void> {
    const current = await this.state.storage.getAlarm?.()
    if (current == null || at < current) await this.state.storage.setAlarm(at)
  }
}

/** The counter's one instance name. */
export const PLAYERS_TODAY_ID = 'players-today'
/** How often a registry sends renewals, and how long a total it read stays good for the lobby. */
export const PLAYERS_TODAY_PUSH_MS = 60_000
/** How often a registry with nothing to send asks for the total, so another host's players show soon. */
export const PLAYERS_TODAY_READ_MS = 20_000
export const PLAYERS_TODAY_FRESH_MS = 3 * 60_000
/** A send that has not answered in this long has failed, and is tried again later. */
export const PLAYERS_TODAY_TIMEOUT_MS = 2000
/** Maximum time a cold `/presence` request waits on the shared counter before omitting `today`. */
export const PLAYERS_TODAY_PRESENCE_WAIT_MS = 500
/** The most digests a registry holds waiting to be sent; the oldest give way. */
const MAX_PENDING = 20_000

/**
 * A registry's side of the shared count. It gathers the digests its rooms report as active, each
 * with its expiry. A browser it has not sent before goes at once, so the day's count does not lag
 * the live one; renewals wait for the next push. Rooms and `/report` never wait on it; `/presence`
 * awaits a bounded coalesced read only when no fresh total is cached.
 */
export class SharedPlayersToday {
  private pending = new Map<string, number>()
  /** Digests sent, and the expiry they were sent with. */
  private sent = new Map<string, number>()
  private urgent = false
  private lastPush = -Infinity
  private inFlight = false
  private failed = false
  private total: { today: number; at: number } | null = null

  /** Digests active now, or kept from earlier (`expiresAt`), to send. */
  note(entries: Iterable<readonly [string, number]>, now: number): void {
    for (const [key, expiresAt] of entries) {
      if (expiresAt <= now) continue
      const was = this.sent.get(key)
      if (was !== undefined && was > now && expiresAt <= was) continue
      if (was === undefined || was <= now) this.urgent = true
      this.pending.delete(key)
      this.pending.set(key, expiresAt)
    }
    while (this.pending.size > MAX_PENDING) this.pending.delete(this.pending.keys().next().value as string)
  }

  /**
   * Whether a background flush is due at `now`: after a failure, a push interval later; a browser
   * not sent before, within a second; renewals, a push interval apart; with nothing to send, to
   * refresh a total older than PLAYERS_TODAY_READ_MS.
   */
  due(now: number): boolean {
    if (this.inFlight) return false
    const since = now - this.lastPush
    if (this.failed) return since >= PLAYERS_TODAY_PUSH_MS
    if (this.urgent) return since >= 1000
    if (this.pending.size) return since >= PLAYERS_TODAY_PUSH_MS
    return !this.total || now - this.total.at >= PLAYERS_TODAY_READ_MS
  }

  /** Send what is gathered (or ask for the total) through `send`; a failure keeps it for later. */
  async flush(now: number, send: (entries: [string, number][] | null) => Promise<number>): Promise<void> {
    if (this.inFlight) return
    this.inFlight = true
    const batch: [string, number][] = []
    for (const entry of this.pending) {
      if (batch.length >= MAX_REPORT_KEYS) break
      batch.push(entry)
    }
    for (const [key] of batch) this.pending.delete(key)
    const wasUrgent = this.urgent
    this.urgent = false
    this.lastPush = now
    try {
      const today = await send(batch.length ? batch : null)
      if (!Number.isSafeInteger(today) || today < 0) throw new Error('bad total')
      this.total = { today, at: now }
      this.failed = false
      for (const [key, at] of batch) this.sent.set(key, at)
      for (const [key, at] of this.sent) if (at <= now) this.sent.delete(key)
    } catch {
      for (const [key, at] of batch) if (!this.pending.has(key)) this.pending.set(key, at)
      this.urgent = wasUrgent
      this.failed = true
      // Only the last answer stands: a counter that cannot be reached is not reported as current.
      if (this.total && now - this.total.at >= PLAYERS_TODAY_FRESH_MS) this.total = null
    } finally {
      this.inFlight = false
    }
  }

  /** The shared total if one was heard recently, else null: the lobby then shows no day count. */
  today(now: number): number | null {
    return this.total && now - this.total.at < PLAYERS_TODAY_FRESH_MS ? this.total.today : null
  }
}
