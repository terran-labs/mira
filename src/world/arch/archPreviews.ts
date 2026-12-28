import type { PublicRoomSummary } from '../../../shared/publicRooms'
import { publicRoomFor, type PublicPreviews } from '../../core/publicWorlds'
import { fetchPublicDirectory } from '../../ui/galaxy/publicDirectory'
import type { ArchDestination } from './contract'

/** While a public ring is showing a planet, keep one copy of its pair for the picture and the drive.
 * Look once when the view opens, then on a fresh approach if the directory has expired. */
export class ArchPreviews {
  private request?: AbortController
  private until = 0
  private near = false
  private recipe = ''

  constructor(
    private readonly previews: PublicPreviews,
    private readonly show: (planet: ArchDestination) => void,
    private readonly read = (signal: AbortSignal) => fetchPublicDirectory<PublicRoomSummary>(new URLSearchParams(), signal),
  ) {}

  select(recipe: string): void {
    const changed = this.recipe !== recipe
    this.recipe = recipe
    this.paint()
    if (changed) this.refresh()
  }

  approach(near: boolean): void {
    if (this.near === near) return
    this.near = near
    if (near) {
      // A returning planet can expire before the directory does.
      this.paint()
      this.refresh()
    }
  }

  private paint(): void {
    const recipe = this.recipe
    const { seed, nameSeed } = this.previews.get(publicRoomFor(recipe))
    this.show({ recipe, seed, nameSeed })
  }

  private refresh(): void {
    if (this.request || Date.now() < this.until) return
    const request = this.request = new AbortController()
    void this.read(request.signal).then(summary => {
      if (request.signal.aborted) return
      this.until = summary.generatedAt + summary.ttlMs
      this.previews.update(summary)
      this.paint()
    }).catch(() => {
      // Offline or stale. The room still has the last word at welcome.
    }).finally(() => { if (this.request === request) this.request = undefined })
  }

  /** Before the hold starts, or when the arch goes away. */
  close(): void {
    this.request?.abort()
    this.request = undefined
  }
}
