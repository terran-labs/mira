import type { PublicRoomPage, PublicRoomSummary } from '../../../shared/publicRooms'

const POLL_MS = 30_000
const TIMEOUT_MS = 10_000

export async function fetchPublicDirectory<T extends PublicRoomSummary | PublicRoomPage>(query: URLSearchParams, signal: AbortSignal): Promise<T> {
  const response = await fetch(`/public-rooms?${query}`, {
    cache: 'no-store', credentials: 'same-origin', referrerPolicy: 'no-referrer',
    signal: AbortSignal.any([signal, AbortSignal.timeout(TIMEOUT_MS)]),
  })
  if (!response.ok) throw new Error('Public planets are unavailable')
  const result: T = await response.json()
  if (result.version !== 1 || !Number.isFinite(result.generatedAt) || result.generatedAt > Date.now() + 5000 ||
      !Number.isFinite(result.ttlMs) || result.ttlMs <= 0 || Date.now() >= result.generatedAt + result.ttlMs) {
    throw new Error('Public planet directory has expired')
  }
  return result
}

/** Summary polling follows the visible Galaxy. The list has its own on-demand page request. */
export class PublicDirectoryFeed {
  private active = false
  private request?: AbortController
  private poll?: ReturnType<typeof setTimeout>
  private expiry?: ReturnType<typeof setTimeout>

  constructor(private readonly changed: (summary: PublicRoomSummary | null) => void) {}

  setActive(active: boolean): void {
    if (active === this.active) return
    this.active = active
    if (active) void this.refresh()
    else {
      clearTimeout(this.poll)
      clearTimeout(this.expiry)
      this.request?.abort()
      this.request = undefined
      this.changed(null)
    }
  }

  private async refresh(): Promise<void> {
    const request = this.request = new AbortController()
    try {
      const summary = await fetchPublicDirectory<PublicRoomSummary>(new URLSearchParams(), request.signal)
      if (this.request !== request || !Array.isArray(summary.byRecipe)) return
      clearTimeout(this.expiry)
      this.changed(summary)
      this.expiry = setTimeout(() => this.changed(null), Math.max(0, summary.generatedAt + summary.ttlMs - Date.now()))
    } catch {
      // A temporary network failure keeps the previous snapshot until it expires.
    } finally {
      if (this.request === request) {
        this.request = undefined
        this.poll = setTimeout(() => { void this.refresh() }, POLL_MS)
      }
    }
  }
}
