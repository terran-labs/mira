import { readLobbyPopulation } from '../shared/lobbyPopulation'
import { LobbyPopulation } from './lobbyPopulation'

const REFRESH_MS = 60_000

/** Only the local room server reads the public count. Room reports and online stay local. */
export class DevLobbyPopulation extends LobbyPopulation {
  private readonly fetchPresence?: typeof fetch
  private remoteToday?: number
  private nextRead = Infinity
  private reading = false

  constructor(roomTtlMs: number, fetchPresence?: typeof fetch) {
    super(roomTtlMs)
    const env = process.env
    if (env.MIRA_DEV_MIRROR_PRESENCE === '0') return
    if (!fetchPresence && (env.VITEST || env.NODE_ENV === 'test' || env.NEXUS_PORT)) return
    this.fetchPresence = fetchPresence ?? fetch
    // Warm the first lobby view. After that only an active lobby triggers another read.
    void this.refresh(Date.now())
  }

  override snapshot(now: number) {
    const local = super.snapshot(now)
    if (now >= this.nextRead) {
      // Keep the last answer during a normal refresh, but discard it after a missed interval.
      if (now >= this.nextRead + REFRESH_MS) this.remoteToday = undefined
      void this.refresh(now)
    }
    return this.remoteToday === undefined ? local
      : { ...local, today: Math.max(local.today ?? 0, this.remoteToday) }
  }

  private async refresh(now: number): Promise<void> {
    if (!this.fetchPresence || this.reading) return
    this.reading = true
    this.nextRead = now + REFRESH_MS // Back off after failures, too.
    const controller = new AbortController()
    const timeout = setTimeout(() => controller.abort(), 3_000)
    try {
      const response = await this.fetchPresence('https://mira.cc/presence', {
        method: 'GET', credentials: 'omit', signal: controller.signal,
      })
      const body = response.ok ? await response.json() : null
      this.remoteToday = readLobbyPopulation(body?.population)?.today
    } catch {
      this.remoteToday = undefined
    } finally {
      clearTimeout(timeout)
      this.reading = false
    }
  }
}
